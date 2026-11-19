import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newDocument,
  newField,
  newFunction,
  newTable,
  type ExecutionState,
  type ExecutionReply,
  type ModelScript,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportLegacyDocumentXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { exhaustQuickJSHeap } from '../../../tests/fixtures/quickjs-exhaustion';
import {
  poisonGuestIntrinsics,
  poisonGuestProtocols,
  retainedScriptBoundaries,
  retainedScriptBoundaryResult,
} from '../../../tests/fixtures/retained-script-boundaries';
import { ProjectStore } from './index';
import { ScriptExecution } from './application-execution';
import { newRuntimeSession } from './application-session';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';

function setup(
  imported: boolean,
  failure: 'ordinary' | 'vm' | 'terminal' | 'none',
  source: {
    body?: string | null;
    shared?: string;
    console?: boolean;
    scheduled?: boolean;
    previouslyApplied?: boolean;
    startRules?: { text: string; hold?: boolean }[];
    callerBefore?: string;
    evaluatorRules?: ModelScript[];
    evaluatorReference?: boolean;
    byteaReference?: boolean;
    callerApi?: 'session';
    callerAfter?: string;
  } = {},
) {
  let document = newDocument('runtime', 'SharedExitReview', 'Shared exit review');
  const table = newTable('REVIEW_ROWS', 'Rows');
  table.fields = [{ ...newField('ID', 'ID'), type: 'INTEGER', size: 9, nullable: false }];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  document.groups = [{ id: 'MAIN', name: 'Main' }];
  table.group = 'MAIN';
  document.tables = [table];
  if (source.byteaReference)
    table.fields.push({ ...newField('RAW', 'Raw'), type: 'BYTEA', nullable: true });
  if (source.evaluatorReference || source.byteaReference) {
    const lookup = newTable('REVIEW_LOOKUP', 'Lookup');
    lookup.group = 'MAIN';
    lookup.fields = [
      { ...newField('ID', 'ID'), type: 'INTEGER', nullable: false },
      newField('LABEL', 'Label'),
    ];
    lookup.keys = [{ type: 'PK', fields: ['ID'] }];
    if (source.byteaReference)
      lookup.fields.push({ ...newField('RAW', 'Raw'), type: 'BYTEA', nullable: true });
    document.tables.push(lookup);
    table.references = [
      {
        id: 'lookup',
        alias: 'lookup',
        target: lookup.id,
        fields: [source.byteaReference ? 'RAW' : 'ID'],
        targetFields: [source.byteaReference ? 'RAW' : 'ID'],
        displayFields: ['LABEL'],
        enforce: false,
        attributes: { Optional: 'T' },
      },
    ];
  }
  const script = (text: string, event = 'execute') => ({
    id: event,
    name: event,
    event,
    phase: '',
    attributes: {},
    text,
  });
  const target = newFunction('SHARED_TARGET', table, 'XF000');
  const caller = newFunction('SHARED_CALLER', table, 'XF000');
  for (const fn of [target, caller])
    Object.assign(fn, { group: 'MAIN', table: '', fields: [], columns: [], filters: [] });
  target.scripts =
    source.body === null
      ? []
      : [
          script(
            source.body ??
              (failure === 'none'
                ? `var op=instance.createTableOperator('Insert','${table.id}');op.addValue('ID',1);if(op.execute()!==1)throw Error('setup INSERT failed');session.setAttribute('marker','pending');`
                : failure === 'ordinary'
                  ? `instance.returnMap.put('BODY',sharedBodyValue());session.setAttribute('BODY',sharedBodyValue());
             var prefix=instance.createTableOperator('Insert','${table.id}');prefix.addValue('ID',1);if(prefix.execute()!==1)throw Error('prefix INSERT failed');instance.commit();
             var tail=instance.createTableOperator('Insert','${table.id}');tail.addValue('ID',2);if(tail.execute()!==1)throw Error('tail INSERT failed');session.setAttribute('BODY_TAIL','kept');`
                  : 'void 0;'),
          ),
        ];
  if (source.console) target.attributes.TimerOption = 'CONSOLE';
  if (source.scheduled) target.attributes.TimerOption = 'REPEAT(00:00,23:59,60)';
  caller.scripts = [
    script(
      `${source.callerBefore ?? ''}${source.callerApi === 'session' ? `var result=session.executeFunction('${target.id}',instance.parmMap);instance.returnMap.put('CHILD',result);` : `instance.callFunction('${target.id}');`}${source.callerAfter ?? ''}instance.returnMap.put('CALLER_AFTER',true);`,
    ),
  ];
  // The same shared code is used for direct and actual nested execution. The
  // caller must reach the target rather than fail in its own initialization.
  document.scripts =
    source.shared !== undefined
      ? [script(source.shared, 'ScriptFunctions')]
      : failure === 'none'
        ? []
        : [
            script(
              `
    if(instance.getFunctionID()==='${target.id}') {
      instance.returnMap.put('SHARED_BEFORE','kept');
      session.setAttribute('SharedReached','yes');
      ${failure === 'ordinary' ? "throw Error('shared failure');" : failure === 'vm' ? exhaustQuickJSHeap : 'instance.commit();'}
    }
    function sharedBodyValue(){return 'yes';}
  `,
              'ScriptFunctions',
            ),
          ];
  document.functions = [target, caller];
  document.menus = [{ id: 'MAIN', name: 'Main', functions: [target.id, caller.id] }];
  const shared = document.scripts.map(({ event, text }) => ({ event, text }));
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: 'Imported shared exit',
      files: [
        {
          name: 'shared-exit.xeaf',
          base64: Buffer.from(exportLegacyDocumentXml(document)).toString('base64'),
        },
      ],
    });
    document = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    ).documents[0]!;
  }
  // Function-only export omits System scripts; prove the imported route runs
  // the same actual ScriptFunctions text, not a silently empty shared slot.
  expect(document.scripts.map(({ event, text }) => ({ event, text }))).toEqual(shared);
  if (source.startRules) {
    const editable = document.functions.find((fn) => fn.id === target.id)!;
    editable.scripts = source.startRules.map(({ text, hold }, index) => {
      const attributes: ModelScript['attributes'] = {};
      if (hold) attributes.Hold = 'T';
      return { ...script(text), id: 'start-' + index, attributes };
    });
  }
  let now = Date.parse('2028-01-15T12:00:10.000Z');
  const store = new ProjectStore(
    mkdtempSync(join(tmpdir(), 'fix-1113c-review-')),
    undefined,
    {},
    () => now,
  );
  const id = store.create({ name: 'Shared exit review' }).id;
  const definition = { formatVersion: 2 as const, documents: [document], mappings: [] };
  const path = join(store.root, id, 'data.sqlite3');
  if (source.previouslyApplied) {
    const safe = structuredClone(definition);
    safe.documents[0]!.functions.find((fn) => fn.id === target.id)!.scripts = [script('void 0;')];
    store.saveApplication(id, 0, safe);
    store.applyApplication(id, 1, document.id);
  } else {
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, document.id);
  }
  if (source.evaluatorRules) {
    const saved = structuredClone(definition);
    saved.documents[0]!.tables[0]!.scripts = source.evaluatorRules;
    const db = openDatabase(path);
    try {
      db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=1').run(
        JSON.stringify(saved),
      );
    } finally {
      db.close();
    }
  }
  const reply = (state: ExecutionState, choice: number, values: ExecutionReply['values'] = {}) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, choice, values },
      'owner',
    );
  const finishTimer = async (state: ExecutionState, ticks = 1) => {
    expect(state.status, state.error).toBe('waiting');
    if (source.scheduled) {
      const armed = await reply(state, 0, {
        time: 'REPEAT(00:00,23:59,60)',
        repeat: true,
        runNow: false,
        runOnOffDays: true,
      });
      state = armed;
      for (let tick = 0; tick < ticks; tick++) {
        const schedule = state.console!.schedule!;
        now = schedule.target!;
        state = await reply(state, 2, { generation: schedule.generation, target: schedule.target });
        expect(state.status, state.error).toBe('waiting');
        expect(state.console?.schedule?.armed).toBe(true);
      }
      state = await store.stopTimer(id, state.id, state.console!.schedule!.generation, 'owner');
    } else state = await reply(state, 0);
    expect(state.status, state.error).toBe('waiting');
    return reply(state, 1);
  };
  const snapshot = () => {
    const db = openDatabase(path);
    try {
      return {
        rows: db.prepare(`SELECT * FROM ${q(physicalTable(db, document.id, table.id))}`).all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      db.close();
    }
  };
  const parameters = { KEEP: 'input', ID: 1 };
  const start = (nested: boolean) =>
    store.startExecution(
      id,
      nested ? caller.id : target.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  return {
    store,
    id,
    document,
    definition,
    path,
    target,
    caller,
    parameters,
    start,
    snapshot,
    finishTimer,
  };
}

for (const nested of [false, true]) {
  for (const allEmpty of [false, true]) {
    test(`RV-FIX-1113c-1111A-05 saved Web start rules keep line boundaries and append shared once allEmpty=${allEmpty} nested=${nested}`, async () => {
      const f = setup(false, 'none', {
        startRules: [
          { text: allEmpty ? '' : '// comment' },
          { text: 'throw Error("held body ran");', hold: true },
          { text: '' },
          ...(!allEmpty
            ? [
                {
                  text: "instance.returnMap.put('RAN',true);instance.returnMap.put('HELPER',sharedValue());",
                },
                { text: "instance.returnMap.put('SEEN',instance.returnMap.get('RAN'));" },
              ]
            : []),
        ],
        shared:
          "if(instance.getFunctionID()==='SHARED_TARGET'){var count=Number(session.getAttribute('SHARED')||0)+1;session.setAttribute('SHARED',count);instance.returnMap.put('SHARED_COUNT',count);}function sharedValue(){return 'ready';}",
      });
      try {
        const before = f.snapshot();
        const state = await f.start(nested);
        expect(state.status, state.error).toBe('completed');
        expect(state.result).toEqual({
          ...f.parameters,
          RETURN_CODE: '00',
          ...(!allEmpty ? { RAN: true, HELPER: 'ready', SEEN: true, SHARED_COUNT: 1 } : {}),
          ...(nested ? { CALLER_AFTER: true } : {}),
        });
        expect(f.store.activeApplication(f.id, 'owner').session.attributes).toEqual(
          allEmpty ? {} : { SHARED: '1' },
        );
        expect(state.commits).toBe(0);
        expect(state.pending).toBeUndefined();
        expect(f.snapshot()).toEqual(before);
      } finally {
        await f.store.closeExecutions();
      }
    });
  }
}

for (const route of ['authored', 'native single slot', 'imported then edited into rules']) {
  for (const entry of ['direct', 'child', 'console']) {
    for (const scenario of ['two rules', 'middle comment', 'last comment', 'first throws']) {
      test(`RV-FIX-1113c-1111A-07 ${route} / ${entry} / ${scenario}`, async () => {
        const lastComment = scenario === 'last comment';
        const throws = scenario === 'first throws';
        const helper = lastComment ? 'typeof sharedValue' : 'sharedValue()';
        const bodies = [
          `const first = ${helper};instance.returnMap.put('FIRST',first);session.setAttribute('FIRST',first);${throws ? "throw Error('first-rule exception');" : ''}`,
          `instance.returnMap.put('SECOND',${helper}+':'+first);session.setAttribute('SECOND','yes');${scenario === 'middle comment' ? '// middle' : ''}`,
          ...(scenario === 'middle comment' || lastComment
            ? [`instance.returnMap.put('THIRD',${helper});${lastComment ? '// last' : ''}`]
            : []),
        ];
        const f = setup(route !== 'authored', 'none', {
          body: route === 'native single slot' ? bodies.join('\n') : bodies[0],
          startRules: route === 'native single slot' ? undefined : bodies.map((text) => ({ text })),
          console: entry === 'console',
          shared:
            `const marker=1;let step=2;class Marker { value(){return marker+step;} }` +
            `function sharedValue(){return 'hoisted';}` +
            `if(instance.getFunctionID()==='SHARED_TARGET'){` +
            `if(!instance.returnMap.containsKey('SECOND'))throw Error('shared ran before bodies');` +
            `session.setAttribute('marker',new Marker().value());instance.returnMap.put('TAIL','once');}`,
        });
        try {
          const expectedBodies = route === 'native single slot' ? [bodies.join('\n')] : bodies;
          expect(
            f.document.functions.find((fn) => fn.id === f.target.id)!.scripts.map((s) => s.text),
          ).toEqual(expectedBodies);
          const before = f.snapshot();
          let state = await f.start(entry === 'child');
          const reply = (choice: number) =>
            f.store.replyExecution(
              f.id,
              state.id,
              {
                stepId: state.pending!.stepId,
                cancel: false,
                choice,
                values: {},
              },
              'owner',
            );
          if (entry === 'console') {
            expect(state.status, state.error).toBe('waiting');
            state = await reply(0);
            if (!throws) {
              expect(state.status, state.error).toBe('waiting');
              state = await reply(1);
            }
          }
          const value = lastComment ? 'undefined' : 'hoisted';
          if (throws && entry === 'console') {
            expect(state.status).toBe('failed');
            expect(state.error).toContain('first-rule exception');
            expect(state.result).toBeUndefined();
          } else {
            expect(state.status, state.error).toBe('completed');
            expect(state.result).toEqual({
              ...f.parameters,
              RETURN_CODE: throws ? '99' : '00',
              FIRST: value,
              ...(!throws ? { SECOND: `${value}:${value}` } : {}),
              ...(bodies.length === 3 ? { THIRD: value } : {}),
              ...(!throws && !lastComment ? { TAIL: 'once' } : {}),
              ...(entry === 'child' ? { CALLER_AFTER: true } : {}),
            });
            if (throws) expect(state.logs.join('\n')).toContain('first-rule exception');
          }
          expect(f.store.activeApplication(f.id, 'owner').session.attributes).toEqual({
            FIRST: value,
            ...(!throws ? { SECOND: 'yes' } : {}),
            ...(!throws && !lastComment ? { marker: '3' } : {}),
          });
          expect(state.pending).toBeUndefined();
          expect(state.commits).toBe(0);
          expect(f.snapshot()).toEqual(before);
        } finally {
          await f.store.closeExecutions();
        }
      });
    }
  }
}

// RV-FIX-1113c-1111A-08: separate saved Web rules never merge into one expression,
// while the native single slot keeps the original's line-continuation meaning.
for (const route of ['authored', 'native single slot', 'imported then edited into rules']) {
  for (const entry of ['direct', 'child', 'console', 'scheduled']) {
    test(`RV-FIX-1113c-1111A-08 ${route} / ${entry} / expression boundary`, async () => {
      const bodies = ['var amount = 1', "+2;instance.returnMap.put('AMOUNT',amount);"];
      const f = setup(route !== 'authored', 'none', {
        body: route === 'native single slot' ? bodies.join('\n') : bodies[0],
        startRules: route === 'native single slot' ? undefined : bodies.map((text) => ({ text })),
        console: entry === 'console',
        scheduled: entry === 'scheduled',
        shared: "function sharedValue(){return 'hoisted';}",
      });
      try {
        const before = f.snapshot();
        let state = await f.start(entry === 'child');
        if (entry === 'console' || entry === 'scheduled') state = await f.finishTimer(state);
        expect(state.status, state.error).toBe('completed');
        // Native single slot: one script whose second line continues the expression.
        expect(state.result!.AMOUNT).toBe(route === 'native single slot' ? 3 : 1);
        expect(state.commits).toBe(0);
        expect(f.snapshot()).toEqual(before);
      } finally {
        await f.store.closeExecutions();
      }
    });
  }
}

for (const imported of [false, true]) {
  for (const entry of ['direct', 'child', 'console', 'scheduled']) {
    for (const scenario of [
      'incomplete first',
      'incomplete middle',
      'directive second',
      'strict first',
    ]) {
      test(`RV08 standalone guard ${scenario} / ${entry} / imported=${imported}`, async () => {
        const write =
          "var op=instance.createTableOperator('Insert','REVIEW_ROWS');op.addValue('ID',7);op.execute();session.setAttribute('BODY','ran');instance.commit();";
        const valid = scenario === 'strict first';
        const bodies =
          scenario === 'incomplete first'
            ? ['if (false)', write]
            : scenario === 'incomplete middle'
              ? [write, 'if (false)', 'void 0;']
              : scenario === 'directive second'
                ? ['// note', "/* prologue */\n'use strict';" + write]
                : [
                    "'use strict';",
                    "instance.returnMap.put('STRICT',(function(){return this===undefined;})());",
                  ];
        const f = setup(imported, 'none', {
          body: 'void 0;',
          startRules: bodies.map((text) => ({ text })),
          shared:
            "if(instance.getFunctionID()==='SHARED_TARGET') instance.returnMap.put('SHARED',true);",
          console: entry === 'console',
          scheduled: entry === 'scheduled',
          previouslyApplied: !valid,
        });
        try {
          const before = f.snapshot();
          if (!valid) {
            const position = scenario === 'incomplete first' ? 1 : 2;
            const reason = scenario === 'directive second' ? /2:1: D16\(a\)/ : /SyntaxError/;
            const draft = f.store.saveApplication(f.id, 1, f.definition);
            expect(draft.issues.some((item) => item.code === 'start-script')).toBe(false);
            const inspection = await f.store.inspectApplicationPlan(f.id, f.document.id);
            const issue = inspection.blockingIssues.find((item) => item.code === 'start-script')!;
            expect(issue.target).toBe(f.target.id);
            expect(issue.message).toContain(`起動ルール ${position}`);
            expect(issue.message).toMatch(reason);
            expect(inspection.issues).toContainEqual(issue);
            expect(() => f.store.applyApplication(f.id, 2, f.document.id)).toThrow(issue.message);
            expect(f.store.application(f.id)).toMatchObject({ activeRevision: 1, revision: 2 });
            expect(
              f.store
                .application(f.id)
                .definition.documents[0]!.functions.find((fn) => fn.id === f.target.id)!
                .scripts.map((rule) => rule.text),
            ).toEqual(bodies);
            expect(f.snapshot()).toEqual(before);
            // A revision applied by an earlier server must be rechecked at entry.
            const db = openDatabase(f.path);
            try {
              db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=1').run(
                JSON.stringify(f.definition),
              );
            } finally {
              db.close();
            }
            const state = await f.start(entry === 'child');
            expect(state.status).toBe('failed');
            expect(state.error).toContain(issue.message);
            expect(state.result).toBeUndefined();
            expect(state.pending).toBeUndefined();
            expect(state.console).toBeUndefined();
            expect(state.commits).toBe(0);
            expect(f.store.activeApplication(f.id, 'owner').session.attributes).toEqual({});
          } else {
            let state = await f.start(entry === 'child');
            if (entry === 'console' || entry === 'scheduled') state = await f.finishTimer(state);
            expect(state.status, state.error).toBe('completed');
            expect(state.result).toMatchObject({ STRICT: true, SHARED: true, RETURN_CODE: '00' });
            expect(state.commits).toBe(0);
          }
          expect(f.snapshot()).toEqual(before);
        } finally {
          await f.store.closeExecutions();
        }
      });
    }
  }
}

for (const entry of ['direct', 'child', 'console', 'scheduled']) {
  for (const where of ['later rule', 'shared suffix', 'lexical collision']) {
    test(`RV08 checks the assembled program before effects: ${where} / ${entry}`, async () => {
      const withStatement = "with ({n: 1}) { instance.returnMap.put('N', n); }";
      const f = setup(false, 'none', {
        startRules: [
          { text: where === 'lexical collision' ? 'let n = 1;' : "'use strict';\r\n" },
          { text: 'var unfinished =', hold: true },
          { text: '' },
          {
            text:
              where === 'later rule'
                ? `// 😀\r\n  ${withStatement}`
                : where === 'lexical collision'
                  ? 'let n = 2;'
                  : 'void 0;',
          },
        ],
        shared: where === 'shared suffix' ? `/* 😀\u2028 */ ${withStatement}` : '',
        console: entry === 'console',
        scheduled: entry === 'scheduled',
        previouslyApplied: true,
        callerBefore: `function insert(id) {
          var op=instance.createTableOperator('Insert','REVIEW_ROWS'); op.addValue('ID', id);
          if(op.execute()!==1) throw Error('parent INSERT failed');
        }
        insert(41); instance.commit(); insert(42); session.setAttribute('PENDING','written');`,
      });
      try {
        const before = f.snapshot();
        const draft = f.store.saveApplication(f.id, 1, f.definition);
        expect(draft.issues.some((issue) => issue.code === 'start-script')).toBe(false);
        const plan = await f.store.inspectApplicationPlan(f.id, f.document.id);
        const issue = plan.blockingIssues.find((issue) => issue.code === 'start-script')!;
        expect(issue.target).toBe(f.target.id);
        expect(issue.message).toMatch(
          where === 'shared suffix'
            ? /共通スクリプト \(ScriptFunctions\) 2:5: SyntaxError: .*with/
            : where === 'later rule'
              ? /起動ルール 4 \(execute\) 2:3: SyntaxError: .*with/
              : /起動ルール 4 \(execute\) 1:7: SyntaxError: .*lexical identifier/,
        );
        expect(() => f.store.applyApplication(f.id, 2, f.document.id)).toThrow(issue.message);
        expect(f.store.application(f.id)).toMatchObject({ activeRevision: 1, revision: 2 });
        expect(f.snapshot()).toEqual(before);
        // Simulate a version that passed the former fragment-only admission.
        const db = openDatabase(f.path);
        try {
          db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=1').run(
            JSON.stringify(f.definition),
          );
        } finally {
          db.close();
        }
        const state = await f.start(entry === 'child');
        expect(state.status).toBe('failed');
        expect(state.error).toContain(issue.message);
        expect(state.result).toBeUndefined();
        expect(state.pending).toBeUndefined();
        expect(state.console).toBeUndefined();
        const after = f.snapshot();
        if (entry === 'child') {
          expect(state.commits).toBe(1);
          expect(f.store.activeApplication(f.id, 'owner').session.attributes.PENDING).toBe(
            'written',
          );
          expect(after.rows).toEqual([{ ID: 41, UPDCOUNTER: 0 }]);
          expect(after.history).toHaveLength(before.history.length + 1);
          expect(JSON.parse(String(after.history.at(-1)!.after_json)).rows).toEqual([
            { ID: '41', UPDCOUNTER: '0' },
          ]);
          expect(after.versions).toHaveLength(before.versions.length + 1);
          expect(after.versions.at(-1)!.record_key).toBe('["41"]');
        } else {
          expect(state.commits).toBe(0);
          expect(after).toEqual(before);
        }
      } finally {
        await f.store.closeExecutions();
      }
    });
  }
}

test('RV10 ordinary-script physical BYTEA reference skips BU alias phases until explicit byte[] assignment', async () => {
  const evaluatorRules: ModelScript[] = ['BR()', 'BR(lookup)', 'AR(lookup)', 'AR()'].map(
    (phase, index) => ({
      id: 'byte-phase-' + index,
      name: 'byte-phase-' + index,
      event: 'BU',
      phase,
      attributes: {},
      text: `trace.push(${JSON.stringify(phase)});`,
    }),
  );
  const f = setup(false, 'none', {
    byteaReference: true,
    evaluatorRules,
    body: `
    var trace=[];
    var ev=instance.createTableEvaluator('REVIEW_ROWS');ev.next();
    var field=ev.getFieldOf('REVIEW_ROWS_RAW');
    instance.returnMap.put('PHYSICAL_COMPONENT',typeof field.getValue());
    instance.returnMap.put('CHECK1',ev.update(true));
    instance.returnMap.put('PHYSICAL_TRACE',trace.join('/'));
    trace.length=0;
    var op=instance.createTableOperator('Select','REVIEW_ROWS');op.next();
    field.setValue(op.getValueOf('RAW'));
    instance.returnMap.put('ASSIGNED_COMPONENT',field.getValue() instanceof Int8Array);
    instance.returnMap.put('CHECK2',ev.update(true));
    instance.returnMap.put('ASSIGNED_TRACE',trace.join('/'));
  `,
  });
  try {
    const db = openDatabase(f.path);
    try {
      for (const name of ['REVIEW_ROWS', 'REVIEW_LOOKUP'])
        db.prepare(
          'INSERT INTO ' + q(physicalTable(db, f.document.id, name)) + ' (ID, RAW) VALUES (?, ?)',
        ).run(1, Buffer.from([1, 2]));
    } finally {
      db.close();
    }
    const before = f.snapshot(),
      state = await f.start(false);
    expect(state.status, state.error).toBe('completed');
    expect(state.result).toMatchObject({
      RETURN_CODE: '00',
      CHECK1: 0,
      CHECK2: 0,
      PHYSICAL_COMPONENT: 'string',
      ASSIGNED_COMPONENT: true,
      PHYSICAL_TRACE: 'BR()/AR()',
      ASSIGNED_TRACE: 'BR()/BR(lookup)/AR(lookup)/AR()',
    });
    expect(state.commits).toBe(0);
    expect(f.snapshot()).toEqual(before);
  } finally {
    await f.store.closeExecutions();
  }
});

test('RV10 hostile-hook Evaluator registration does not consult a numeric prototype setter', async () => {
  const f = setup(false, 'none', {
    body: `
    var calls=0;
    Object.defineProperty(Array.prototype,'0',{set(value){calls++;},configurable:true});
    var ev;
    try { ev=instance.createTableEvaluator('REVIEW_ROWS'); }
    finally { delete Array.prototype[0]; }
    ev.setValueOf('REVIEW_ROWS_ID',1);
    instance.returnMap.put('FIELDS',ev.getFieldCount());
    instance.returnMap.put('CALLS',calls);
    instance.returnMap.put('PREVIEW',ev.insert(true));
  `,
  });
  try {
    const before = f.snapshot(),
      state = await f.start(false);
    expect(state.result).toMatchObject({ RETURN_CODE: '00', FIELDS: 1, CALLS: 0, PREVIEW: 0 });
    expect(f.snapshot()).toEqual(before);
  } finally {
    await f.store.closeExecutions();
  }
});

test.each(['direct', 'instance', 'session'] as const)(
  'RV11 ordinary-script Date wire and identity via %s',
  async (via) => {
    const f = setup(false, 'none', {
      callerApi: via === 'session' ? 'session' : undefined,
      callerBefore: `var date=new Date('2024-02-01T00:00:00Z');var note={text:'before'};var held={date,note};date.note=note;date.removeMe=true;instance.parmMap.put('DATE',date);instance.parmMap.put('HELD',held);`,
      callerAfter: `var reply=${via === 'session' ? 'result' : 'instance.returnMap'};instance.returnMap.put('IDENTITY',reply.get('DATE')===date && held.date===date && date.getUTCDate()===3 && date.note===note && note.text==='after' && date.added===note && !Object.hasOwn(date,'removeMe'));`,
      body:
        via === 'direct'
          ? `instance.returnMap.put('DATE',new Date('2024-02-03T00:00:00Z'));instance.returnMap.put('INVALID',new Date(NaN));`
          : `
      var date=instance.parmMap.get('DATE');
      var held=instance.parmMap.get('HELD');
      if(!(date instanceof Date) || held.date!==date || date.note!==held.note || date.note.text!=='before' || date.removeMe!==true) throw Error('Date identity or own data missing');
      date.note.text='after'; date.added=date.note; delete date.removeMe;
      date.setUTCDate(3);instance.returnMap.put('DATE',date);
    `,
    });
    try {
      const state = await f.start(via !== 'direct');
      expect(state.status, state.error).toBe('completed');
      const result = via === 'session' ? state.result!.CHILD : state.result;
      expect(result).toMatchObject({ RETURN_CODE: '00', DATE: '2024-02-03T00:00:00.000Z' });
      if (via === 'direct') expect(result).toHaveProperty('INVALID', null);
      else expect(state.result!.IDENTITY).toBe(true);
    } finally {
      await f.store.closeExecutions();
    }
  },
);

test('RV11 ordinary-script unsupported Map value refuses atomically', async () => {
  const f = setup(false, 'none', {
    body: `
    var op=instance.createTableOperator('Insert','REVIEW_ROWS');op.addValue('ID',7);op.execute();
    instance.returnMap.put('UNSUPPORTED',new Set());
  `,
  });
  try {
    const before = f.snapshot(),
      state = await f.start(false);
    expect(state).toMatchObject({
      status: 'failed',
      commits: 0,
      error: expect.stringContaining('Map storage / unsupported object'),
    });
    expect(f.snapshot()).toEqual(before);
  } finally {
    await f.store.closeExecutions();
  }
});

const transportTagKeys = [
  '$xteaLong',
  '$xteaBytes',
  '$xteaByteArray',
  '$xteaBlob',
  '$xteaClob',
  '$xteaField',
  '$xteaNativeBytes',
  '$xteaNativeClob',
  '$ref',
  't',
  'v',
];

test.each(['instance', 'session'] as const)(
  'RV11 ordinary-script %s preserves Date and plain own keys named after transport tags',
  async (via) => {
    const tags = JSON.stringify(transportTagKeys);
    const f = setup(false, 'none', {
      callerApi: via === 'session' ? 'session' : undefined,
      callerBefore: `
      var keys=${tags}, dates=keys.map(()=>new Date(0)), invalid=new Date(NaN);
      var regular={$xteaLong:'42'};
      keys.forEach((key,i)=>{dates[i][key]='42';});
      invalid.$xteaLong='42';
      instance.parmMap.put('DATES',dates);instance.parmMap.put('ALIAS',dates[0]);
      instance.parmMap.put('INVALID',invalid);instance.parmMap.put('REGULAR',regular);
    `,
      callerAfter: `
      var reply=${via === 'session' ? 'result' : 'instance.returnMap'};
      instance.returnMap.put('IDENTITY',reply.get('DATES')===dates && reply.get('ALIAS')===dates[0] && reply.get('INVALID')===invalid && reply.get('REGULAR')===regular && keys.every((key,i)=>Object.keys(dates[i]).length===1 && dates[i][key]==='43') && invalid.$xteaLong==='43' && regular.$xteaLong==='43');
    `,
      body: `
      var keys=${tags}, dates=instance.parmMap.get('DATES'), invalid=instance.parmMap.get('INVALID'), regular=instance.parmMap.get('REGULAR');
      if(dates[0]!==instance.parmMap.get('ALIAS') || !(invalid instanceof Date) || invalid.$xteaLong!=='42' || Object.keys(regular).join()!=='$xteaLong' || regular.$xteaLong!=='42') throw Error('tag key or alias changed');
      keys.forEach((key,i)=>{var date=dates[i];if(!(date instanceof Date) || Object.keys(date).join()!==key || date[key]!=='42') throw Error('Date tag key changed');date[key]='43';});
      invalid.$xteaLong='43';regular.$xteaLong='43';
    `,
    });
    try {
      const state = await f.start(true);
      expect(state.status, state.error).toBe('completed');
      expect(state.result).toMatchObject({ RETURN_CODE: '00', IDENTITY: true });
      const result = via === 'session' ? state.result!.CHILD : state.result;
      expect(result).toMatchObject({
        DATES: transportTagKeys.map(() => '1970-01-01T00:00:00.000Z'),
        ALIAS: '1970-01-01T00:00:00.000Z',
        INVALID: null,
        REGULAR: { $xteaLong: '43' },
      });
    } finally {
      await f.store.closeExecutions();
    }
  },
);

const supportedCallValues = [
  ['string', `'text'`, `v==='text'`],
  ['number', `1.25`, `Object.is(v,1.25)`],
  ['negative zero', `-0`, `Object.is(v,-0)`],
  ['NaN', `NaN`, `Number.isNaN(v)`],
  ['positive infinity', `Infinity`, `v===Infinity`],
  ['negative infinity', `-Infinity`, `v===-Infinity`],
  ['true', `true`, `v===true`],
  ['false', `false`, `v===false`],
  ['null', `null`, `v===null`],
  [
    'Long',
    `new (globalThis['Long'+'Box'])('9223372036854775807')`,
    `String(v)==='9223372036854775807'`,
  ],
  [
    'bytes',
    `new (globalThis['Native'+'ByteArray'])([-128,0,127])`,
    `v.length===3 && v[0]===-128 && v[1]===0 && v[2]===127`,
  ],
  [
    'Date',
    `Object.assign(new Date(0),{negative:-0,invalid:NaN,member:shared})`,
    `Date.prototype.getTime.call(v)===0 && Object.is(v.negative,-0) && Number.isNaN(v.invalid) && v.member===shared`,
  ],
  ['invalid Date', `new Date(NaN)`, `Number.isNaN(Date.prototype.getTime.call(v))`],
  [
    'array',
    `[,-0,shared]`,
    `v.length===3 && !Object.hasOwn(v,0) && Object.is(v[1],-0) && v[2]===shared`,
  ],
  [
    'ScriptMap',
    `new instance.parmMap.constructor({x:shared,negative:-0})`,
    `v.get('x')===shared && Object.is(v.get('negative'),-0)`,
  ],
  [
    'plain object',
    `{t:'number',v:'-0',negative:-0,value:shared}`,
    `Object.getPrototypeOf(v)===Object.prototype && v.t==='number' && v.v==='-0' && Object.is(v.negative,-0) && v.value===shared`,
  ],
  ['BYTEA', `new (globalThis['XF'+'ByteArray'])(listBytes)`, `v.getInternalValue()[0]===-128`],
  [
    'BLOB',
    `new (globalThis['Native'+'Blob'])(listBytes)`,
    `v.length()===3 && v.getBytes(1,1)[0]===-128`,
  ],
  [
    'CLOB',
    `new (globalThis['Native'+'Clob'])('text')`,
    `v.length()===4 && v.getSubString(1,4)==='text'`,
  ],
] as const;

test.each(['instance', 'session'] as const)(
  'RV11/RV13 hostile-hook %s round-trips the closed value set without Symbol.hasInstance',
  async (via) => {
    const check = supportedCallValues
      .map(
        ([name, , assertion], i) => `{
      var v=map.get('V${i}');
      if(!(${assertion}) || !Object.is(v,list[${i}])) throw Error(${JSON.stringify(name)}+' changed');
    }`,
      )
      .join('');
    const verify = `function verify(map){var shared=map.get('SHARED'),list=map.get('VALUES');${check}}`;
    const poison = `Object.defineProperty(instance.parmMap.constructor,Symbol.hasInstance,{value:()=>{throw Error('unexpected hasInstance');}});`;
    const f = setup(false, 'none', {
      callerApi: via === 'session' ? 'session' : undefined,
      callerBefore: `${verify} var shared={message:'shared'}, listBytes=new (globalThis['Native'+'ByteArray'])([-128,0,127]), list=[${supportedCallValues.map(([, init]) => init).join(',')}];
        instance.parmMap.put('SHARED',shared);instance.parmMap.put('VALUES',list);
        for(var i=0;i<list.length;i++) instance.parmMap.put('V'+i,list[i]);
        ${poison}`,
      callerAfter: `var reply=${via === 'session' ? 'result' : 'instance.returnMap'};verify(reply);
        if(reply.get('VALUES')!==list || reply.get('SHARED')!==shared || !Object.is(reply.get('CHILD_NEW').number,-0)) throw Error('caller identities or returned number changed');
        instance.returnMap.put('MATCH',true);`,
      body: `${verify}${poison}verify(instance.parmMap);
        instance.returnMap.put('CHILD_NEW',Object.assign(new Date(1),{number:-0}));`,
    });
    try {
      const state = await f.start(true);
      expect(state.status, state.error ?? JSON.stringify(state.logs)).toBe('completed');
      expect(state.result, JSON.stringify(state.logs)).toMatchObject({
        RETURN_CODE: '00',
        MATCH: true,
      });
      const reply = via === 'session' ? state.result!.CHILD : state.result;
      expect(reply).toMatchObject({
        V11: '1970-01-01T00:00:00.000Z',
        V12: null,
        CHILD_NEW: '1970-01-01T00:00:00.001Z',
      });
    } finally {
      await f.store.closeExecutions();
    }
  },
);

test.each(
  (['instance', 'session'] as const).flatMap(
    (via) =>
      [
        [via, 'null prototype', `Object.create(null)`],
        [via, 're-prototyped Set', `Object.setPrototypeOf(new Set([1]),Object.prototype)`],
        [via, 'forged BLOB', `Object.create(globalThis['Native'+'Blob'].prototype)`],
        [via, 'named array member', `Object.assign([1],{label:'kept'})`],
      ] as const,
  ),
)(
  'RV13 ordinary-script %s refuses a child return with %s before resuming the caller',
  async (via, _shape, expression) => {
    const f = setup(false, 'none', {
      callerApi: via === 'session' ? 'session' : undefined,
      callerBefore: `try {`,
      callerAfter: `instance.setProcessLog('unexpected continuation');} catch(error) {} try {instance.commit();} catch(error) {}`,
      body: `var op=instance.createTableOperator('Insert','REVIEW_ROWS');op.addValue('ID',9);op.execute();
        instance.returnMap.put('ARG',${expression});`,
    });
    try {
      const before = f.snapshot(),
        state = await f.start(true);
      expect(state).toMatchObject({
        status: 'failed',
        commits: 0,
        error: expect.stringMatching(
          _shape === 'named array member'
            ? /named array member.*D16/
            : /Call wire: unsupported object prototype or carrier/,
        ),
      });
      expect(state.logs.join('\n')).not.toContain('unexpected continuation');
      expect(f.snapshot()).toEqual(before);
    } finally {
      await f.store.closeExecutions();
    }
  },
);

test.each(['instance', 'session'] as const)(
  'RV14 ordinary-script %s retains literal __proto__ keys both ways',
  async (via) => {
    const f = setup(false, 'none', {
      callerApi: via === 'session' ? 'session' : undefined,
      callerBefore: `var p=instance.parmMap, nested=JSON.parse('{"__proto__":"nested argument"}');p.put('__proto__','argument');p.put('NESTED',nested);`,
      body: `var p=instance.parmMap, r=instance.returnMap, nested=p.get('NESTED');
      if(!p.containsKey('__proto__') || p.get('__proto__')!=='argument' || !Object.hasOwn(nested,'__proto__') || nested.__proto__!=='nested argument') throw Error('missing literal input key');
      p.put('__proto__','argument changed');r.put('__proto__','returned');nested.__proto__='nested returned';`,
      callerAfter: `var r=${via === 'instance' ? 'instance.returnMap' : 'result'};
      if(!p.containsKey('__proto__') || p.get('__proto__')!=='argument changed' || !r.containsKey('__proto__') || r.get('__proto__')!=='returned' || r.get('NESTED')!==nested || nested.__proto__!=='nested returned' || Object.getPrototypeOf(nested)!==Object.prototype) throw Error('missing literal result key');
      instance.returnMap.put('CHECK',true);`,
    });
    try {
      const done = await f.start(true);
      expect(done.result, done.error ?? done.logs.join('\n')).toMatchObject({ CHECK: true });
      const result = via === 'instance' ? done.result : done.result!.CHILD;
      expect(Object.hasOwn(result as object, '__proto__')).toBe(true);
      expect((result as Record<string, unknown>).__proto__).toBe('returned');
    } finally {
      await f.store.closeExecutions();
    }
  },
);

test('RV15 ordinary-script refuses a named array member before launcher publication', async () => {
  const f = setup(false, 'none', {
    body: `
    var op=instance.createTableOperator('Insert','REVIEW_ROWS');op.addValue('ID',9);op.execute();
    var date=new Date(0);date.note=Object.assign([1],{label:'kept'});
    instance.returnMap.put('NESTED',date);
  `,
  });
  try {
    const before = f.snapshot(),
      done = await f.start(false);
    expect(done).toMatchObject({
      status: 'failed',
      commits: 0,
      error: expect.stringMatching(/named array member.*D16/),
    });
    expect(f.snapshot()).toEqual(before);
  } finally {
    await f.store.closeExecutions();
  }
});

const refusedArguments = [
  ['cycle', `var arg={}; arg.self=arg;`, /cannot be serialized \(cycle\)/],
  [
    'undefined value',
    `var arg={value:undefined};`,
    /Call wire: property value has an unsupported value/,
  ],
  [
    'null prototype',
    `var arg=Object.create(null);arg.x=1;`,
    /Call wire: unsupported object prototype or carrier/,
  ],
  [
    'custom prototype',
    `var arg=Object.create({x:1});`,
    /Call wire: unsupported object prototype or carrier/,
  ],
  [
    'class instance',
    `var arg=new (class {constructor(){this.x=1;}})();`,
    /Call wire: unsupported object prototype or carrier/,
  ],
  ['boxed number', `var arg=new Number(1);`, /Call wire: unsupported object prototype or carrier/],
  ['built-in Map', `var arg=new Map();`, /Call wire: unsupported object prototype or carrier/],
  [
    'typed array',
    `var arg=new Uint8Array(1);`,
    /Call wire: unsupported object prototype or carrier/,
  ],
  [
    'non-extensible object',
    `var arg=Object.preventExtensions({x:1});`,
    /Call wire: non-extensible object/,
  ],
  [
    'non-configurable member',
    `var arg={};Object.defineProperty(arg,'x',{value:1,writable:true,enumerable:true});`,
    /Call wire: (?:property .* is not writable, configurable, enumerable data|non-writable array length|symbol key)/,
  ],
  [
    'read-only array length',
    `var arg=[1];Object.defineProperty(arg,'length',{writable:false});`,
    /Call wire: (?:property .* is not writable, configurable, enumerable data|non-writable array length|symbol key)/,
  ],
  [
    'function value',
    `var arg={value:function(){}};`,
    /Call wire: property value has an unsupported value/,
  ],
  [
    'symbol value',
    `var arg={value:Symbol('value')};`,
    /Call wire: property value has an unsupported value/,
  ],
  ['BigInt value', `var arg={value:1n};`, /Call wire: property value has an unsupported value/],
  ['non-string Map key', `var arg=instance.parmMap.clone();arg.put(1,'x');`, /require string keys/],
  ['unsupported object', `var arg=new Set();`, /unsupported object prototype or carrier/],
  [
    'named array member',
    `var arg={nested:Object.assign([1],{label:'kept'})};`,
    /named array member.*D16/,
  ],
  ['noncanonical array index', `var arg=[1];arg['01']='named';`, /named array member.*D16/],
  [
    're-prototyped Set',
    `var arg=Object.setPrototypeOf(new Set([1]),Object.prototype);`,
    /Call wire: unsupported object prototype or carrier/,
  ],
  [
    're-prototyped Map',
    `var arg=Object.setPrototypeOf(new Map([['x',1]]),Object.prototype);`,
    /Call wire: unsupported object prototype or carrier/,
  ],
  [
    're-prototyped Date',
    `var arg=Object.setPrototypeOf(new Date(1),Object.prototype);`,
    /Call wire: unsupported object prototype or carrier/,
  ],
  [
    'forged BLOB',
    `var arg=Object.create(globalThis['Native'+'Blob'].prototype);`,
    /Call wire: unsupported object prototype or carrier/,
  ],
  [
    'forged Long',
    `var arg=Object.assign(Object.create(globalThis['Long'+'Box'].prototype),{text:'1'});`,
    /Call wire: unsupported object prototype or carrier/,
  ],
  [
    'non-enumerable member',
    `var arg={};Object.defineProperty(arg,'label',{value:'kept'});`,
    /Call wire: (?:property .* is not writable, configurable, enumerable data|non-writable array length|symbol key)/,
  ],
  [
    'accessor member',
    `var arg={get label(){instance.setProcessLog('unexpected getter');return 'kept';}};`,
    /Call wire: (?:property .* is not writable, configurable, enumerable data|non-writable array length|symbol key)/,
  ],
  [
    'symbol member',
    `var arg={[Symbol('label')]:'kept'};`,
    /Call wire: (?:property .* is not writable, configurable, enumerable data|non-writable array length|symbol key)/,
  ],
  [
    'non-writable member',
    `var arg={};Object.defineProperty(arg,'label',{value:'kept',enumerable:true,configurable:true});`,
    /Call wire: (?:property .* is not writable, configurable, enumerable data|non-writable array length|symbol key)/,
  ],
  [
    'Date undefined member',
    `var arg=new Date(0);arg.note=undefined;`,
    /Date: (?:property note (?:has an unsupported value|is not writable, configurable, enumerable data)|symbol key)/,
  ],
  [
    'Date non-configurable member',
    `var arg=new Date(0);Object.defineProperty(arg,'note',{value:1,enumerable:true,writable:true});`,
    /Date: (?:property note (?:has an unsupported value|is not writable, configurable, enumerable data)|symbol key)/,
  ],
  [
    'Date non-writable member',
    `var arg=new Date(0);Object.defineProperty(arg,'note',{value:1,enumerable:true,configurable:true});`,
    /Date: (?:property note (?:has an unsupported value|is not writable, configurable, enumerable data)|symbol key)/,
  ],
  [
    'Date non-enumerable member',
    `var arg=new Date(0);Object.defineProperty(arg,'note',{value:1,writable:true,configurable:true});`,
    /Date: (?:property note (?:has an unsupported value|is not writable, configurable, enumerable data)|symbol key)/,
  ],
  [
    'Date accessor',
    `var arg=new Date(0);Object.defineProperty(arg,'note',{get(){instance.setProcessLog('unexpected getter');return 1;},enumerable:true,configurable:true});`,
    /Date: (?:property note (?:has an unsupported value|is not writable, configurable, enumerable data)|symbol key)/,
  ],
  [
    'Date symbol member',
    `var arg=new Date(0);arg[Symbol('note')]=1;`,
    /Date: (?:property note (?:has an unsupported value|is not writable, configurable, enumerable data)|symbol key)/,
  ],
] as const;

for (const via of ['instance', 'session'] as const) {
  test.each(refusedArguments)(
    'RV11/RV13 ordinary-script ' +
      via +
      ' rejects %s before the child and remains terminal after catch',
    async (_name, init, diagnostic) => {
      const f = setup(false, 'none', {
        callerApi: via === 'session' ? 'session' : undefined,
        callerBefore: `
        var op=instance.createTableOperator('Insert','REVIEW_ROWS');op.addValue('ID',9);
        if(op.execute()!==1) throw Error('fixture write failed');
        ${init}
        instance.parmMap.put('ARG',arg);
        try {
      `,
        callerAfter: `} catch(error) { instance.parmMap.remove('ARG'); }
        try {instance.commit();} catch(error) {}`,
        body: `instance.setProcessLog('unexpected child');`,
      });
      try {
        const before = f.snapshot(),
          state = await f.start(true);
        expect(state).toMatchObject({
          status: 'failed',
          commits: 0,
          error: expect.stringMatching(diagnostic),
        });
        expect(state.logs.join('\n')).not.toMatch(/unexpected (child|getter)/);
        expect(f.snapshot()).toEqual(before);
      } finally {
        await f.store.closeExecutions();
      }
    },
  );
}

test.each(['instance', 'session'] as const)(
  'RV13 hostile-hook %s refuses a Proxy before reflection',
  async (via) => {
    const f = setup(false, 'none', {
      callerApi: via === 'session' ? 'session' : undefined,
      callerBefore: `
      var op=instance.createTableOperator('Insert','REVIEW_ROWS');op.addValue('ID',9);op.execute();
      var calls=0;
      var observe=()=>{calls++;instance.setProcessLog('unexpected proxy reflection');throw Error('unexpected proxy reflection');};
      var arg=new Proxy({label:'value'},{getPrototypeOf:observe,ownKeys:observe,getOwnPropertyDescriptor:observe});
      instance.parmMap.put('ARG',arg);
      try {
    `,
      callerAfter: `} catch(error) {instance.parmMap.remove('ARG');if(calls!==0) throw Error('unexpected proxy reflection');}
    try {instance.commit();} catch(error) {}`,
      body: `instance.setProcessLog('unexpected child');`,
    });
    try {
      const before = f.snapshot(),
        state = await f.start(true);
      expect(state).toMatchObject({
        status: 'failed',
        commits: 0,
        error: expect.stringMatching(/読み取れません: Proxy/),
      });
      expect(state.logs.join('\n')).not.toMatch(/unexpected (child|proxy reflection)/);
      expect(f.snapshot()).toEqual(before);
    } finally {
      await f.store.closeExecutions();
    }
  },
);

const hostileWireHooks = `
function unexpectedSerialization(){throw Error('guest serialization hook was called');}
Object.prototype.toJSON=unexpectedSerialization;
Array.prototype.toJSON=unexpectedSerialization;
`;

test.each(['ordinary-script', 'hostile-hook'] as const)(
  'RV10 %s Evaluator check-only keeps row, audit and versions unchanged and runs both reached reference phases',
  async (mode) => {
    const evaluatorRules: ModelScript[] = ['BR(lookup)', 'AR(lookup)', ''].map((phase, index) => ({
      id: 'phase-' + index,
      name: 'phase-' + index,
      event: phase ? 'BC' : 'AC',
      phase,
      attributes: {},
      text: `instance.returnMap.put('PHASE${index}',true);`,
    }));
    const f = setup(false, 'none', {
      evaluatorReference: true,
      evaluatorRules,
      body: `
      var ev=instance.createTableEvaluator('REVIEW_ROWS');
      ev.setValueOf('REVIEW_ROWS_ID',1);
      ${
        mode === 'hostile-hook'
          ? `${hostileWireHooks}
      var probe=ev.getFieldOf('REVIEW_ROWS_ID');
      probe.definition.nullable=true;
      probe.isNull=()=>{throw Error('public null predicate was called');};`
          : ''
      }
      instance.returnMap.put('COUNT',ev.insert(true));
      instance.commit();
    `,
    });
    try {
      const before = f.snapshot(),
        state = await f.start(false);
      expect(state.status, state.error).toBe('completed');
      expect(state.result).toMatchObject({
        RETURN_CODE: '00',
        COUNT: 0,
        PHASE0: true,
        PHASE1: true,
      });
      expect(state.result).not.toHaveProperty('PHASE2');
      expect(f.snapshot()).toEqual(before);
    } finally {
      await f.store.closeExecutions();
    }
  },
);

test('RV10 hostile-hook Evaluator refusal caught before commit cannot publish pending work', async () => {
  const f = setup(false, 'none', {
    body: `
    ${hostileWireHooks}
    var op=instance.createTableOperator('Insert','REVIEW_ROWS');
    op.addValue('ID',9);
    if(op.execute()!==1) throw Error('pending write fixture failed');
    var ev=instance.createTableEvaluator('REVIEW_ROWS');
    try { ev.evalScript('refusal','arguments;'); } catch(error) {}
    try { instance.commit(); } catch(error) {}
  `,
  });
  try {
    const before = f.snapshot(),
      state = await f.start(false);
    expect(state).toMatchObject({
      status: 'failed',
      commits: 0,
      error: expect.stringMatching(/TableEvaluator\.evalScript.*D16\(a\)/),
    });
    expect(f.snapshot()).toEqual(before);
  } finally {
    await f.store.closeExecutions();
  }
});

test.each([false, true])(
  'RV10 Evaluator saved BC validation and AC run under protocol replacement=%s',
  async (poison) => {
    const rules: ModelScript[] = [
      {
        id: 'held',
        name: 'held',
        event: 'BC',
        phase: 'AR()',
        attributes: { Hold: 'T' },
        text: "throw Error('held must not run');",
      },
      {
        id: 'check',
        name: 'check',
        event: ' AR ; BC, BU ',
        phase: 'AR()',
        attributes: {},
        text: `
      instance.returnMap.put('BC',(instance.returnMap.get('BC')||0)+1);
      if(REVIEW_ROWS_ID.value===7) REVIEW_ROWS_ID.setError('seven is rejected');
    `,
      },
      {
        id: 'saved',
        name: 'saved',
        event: 'AC',
        phase: '',
        attributes: {},
        text: "instance.returnMap.put('AC',(instance.returnMap.get('AC')||0)+1);",
      },
    ];
    const f = setup(false, 'none', {
      evaluatorRules: rules,
      body: `
    var ev=instance.createTableEvaluator('REVIEW_ROWS');
    ev.table.scripts=[];
    ${poison ? poisonGuestProtocols : ''}
    ev.setValueOf('REVIEW_ROWS_ID',7);
    instance.returnMap.put('REJECTED',ev.insert());
    ev.setValueOf('REVIEW_ROWS_ID',8);
    instance.returnMap.put('SAVED',ev.insert());
    instance.commit();
  `,
    });
    try {
      const before = f.snapshot(),
        state = await f.start(false),
        after = f.snapshot();
      expect(state.status, state.error).toBe('completed');
      expect(state.result).toMatchObject({
        RETURN_CODE: '00',
        BC: 2,
        AC: 1,
        REJECTED: 0,
        SAVED: 1,
      });
      expect(state.commits).toBe(1);
      expect(after.rows.map(({ ID }) => ID)).toEqual([8]);
      expect(after.history).toHaveLength(before.history.length + 1);
      expect(after.versions).toHaveLength(before.versions.length + 1);
    } finally {
      await f.store.closeExecutions();
    }
  },
);

test.each([false, true])(
  'RV10 scheduled selected program survives protocol replacement=%s across ticks',
  async (poison) => {
    const f = setup(false, 'none', {
      scheduled: true,
      body: `
    ${poison ? poisonGuestProtocols : ''}
    var count=(count||0)+1;
    instance.returnMap.put('COUNT',count);
    instance.executeScript("instance.returnMap.put('DYNAMIC',true);");
  `,
    });
    try {
      const before = f.snapshot(),
        state = await f.finishTimer(await f.start(false), 2);
      expect(state.status, state.error).toBe('completed');
      expect(state.result).toMatchObject({ COUNT: 2, DYNAMIC: true });
      expect(state.commits).toBe(0);
      expect(f.snapshot()).toEqual(before);
    } finally {
      await f.store.closeExecutions();
    }
  },
);

test.each(['ordinary', 'scheduled', 'TableEvaluator'] as const)(
  'RV08 %s preserves statement boundaries and the ordinary guest scope',
  async (entry) => {
    const f = setup(false, 'none', {
      body:
        entry === 'TableEvaluator'
          ? `${poisonGuestIntrinsics}\ninstance.createTableEvaluator('REVIEW_ROWS').evalScript('scope', ${JSON.stringify(retainedScriptBoundaries)});`
          : retainedScriptBoundaries,
      scheduled: entry === 'scheduled',
    });
    try {
      let state = await f.start(false);
      if (entry === 'scheduled') state = await f.finishTimer(state, 2);
      expect(state.status, state.error).toBe('completed');
      expect(state.result).toEqual({
        ...f.parameters,
        RETURN_CODE: '00',
        ...retainedScriptBoundaryResult,
      });
      expect(state.commits).toBe(0);
    } finally {
      await f.store.closeExecutions();
    }
  },
);

test.each([
  'arguments',
  '(() => arguments)()',
  'new.target',
  'eval("typeof new.target")',
  'eval(String(1))',
  'function nested(code) { eval(code); }',
  '__evaluatorSource',
  'typeof globalThis[`__control`]',
  `eval('eval("__reportSource")')`,
  'this.x',
  '(() => this.x)()',
])('RV08 %s is refused before apply and old-active start', async (source) => {
  const f = setup(false, 'none', {
    previouslyApplied: true,
    scheduled: source.startsWith('this'),
    startRules: [{ text: 'var x = 1;' }, { text: `// saved\n${source};` }],
  });
  try {
    const before = f.snapshot();
    const saved = f.store.saveApplication(f.id, 1, f.definition);
    expect(saved.issues.some(({ code }) => code === 'start-script')).toBe(false);
    const issue = (await f.store.inspectApplicationPlan(f.id, f.document.id)).blockingIssues.find(
      ({ code }) => code === 'start-script',
    )!;
    expect(issue.message).toMatch(/起動ルール 2 \(execute\) 2:\d+: D16\(a\)/);
    expect(() => f.store.applyApplication(f.id, 2, f.document.id)).toThrow(issue.message);
    expect(f.store.application(f.id)).toMatchObject({ activeRevision: 1, revision: 2 });
    const db = openDatabase(f.path);
    try {
      db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=1').run(
        JSON.stringify(f.definition),
      );
    } finally {
      db.close();
    }
    const state = await f.start(false);
    expect(state).toMatchObject({
      status: 'failed',
      commits: 0,
      error: expect.stringContaining('D16(a)'),
    });
    expect(state.console).toBeUndefined();
    expect(state.result).toBeUndefined();
    expect(f.snapshot()).toEqual(before);
  } finally {
    await f.store.closeExecutions();
  }
});

test.each([
  ['evalScript', 'arguments;'],
  ['evalScript', 'eval(String(1));'],
  ['evalScript', 'eval("__evaluatorSource");'],
  ['evalScript', 'typeof globalThis[`__evaluator`];'],
  ['runScript', 'eval("__bindingTypeof");'],
])(
  'RV08 TableEvaluator %s %s refusal remains terminal after catch and commit',
  async (entry, dynamicText) => {
    const f = setup(false, 'none', {
      body: `
    var op=instance.createTableOperator('Insert','REVIEW_ROWS');op.addValue('ID',7);op.execute();
    var ev=instance.createTableEvaluator('REVIEW_ROWS');
    ev.binding={bindings:{},run:function(){return 'unreachable';}};
    ev.compiledScripts=new Map();
    ev.request=function(){return {text:'0;',names:[]};};
    ${poisonGuestIntrinsics}
    ${poisonGuestProtocols}
    try {${entry === 'runScript' ? `ev.runScript('AR','');` : `ev.evalScript('scope',${JSON.stringify('\n' + dynamicText)});`}} catch (error) {}
    try {instance.commit();} catch (error) {}
  `,
      evaluatorRules:
        entry === 'runScript'
          ? [
              {
                id: 'refusal',
                name: 'refusal',
                event: 'AR',
                phase: '',
                text: '\n' + dynamicText,
                attributes: {},
              },
            ]
          : undefined,
    });
    try {
      const before = f.snapshot();
      const state = await f.start(false);
      expect(state).toMatchObject({
        status: 'failed',
        commits: 0,
        error: expect.stringMatching(/TableEvaluator\.evalScript 2:\d+: D16\(a\)/),
      });
      expect(f.snapshot()).toEqual(before);
    } finally {
      await f.store.closeExecutions();
    }
  },
);

test.each(['var', 'function', 'ordinary error'])(
  'RV08 XF000 guest %s bindings do not collide with injected APIs in a child',
  async (kind) => {
    const f = setup(false, 'none', {
      startRules: [
        {
          text:
            kind === 'function'
              ? "instance.returnMap.put('N', session()); instance.session.setAttribute('SAFE','host');"
              : "instance.returnMap.put('N',1); session.setAttribute('SAFE','host');",
        },
        {
          text:
            kind === 'function'
              ? 'function session(){return 1;}'
              : `var session;var instance;${kind === 'ordinary error' ? "throw Error('business failure');" : ''}`,
        },
      ],
    });
    try {
      expect((await f.store.inspectApplicationPlan(f.id, f.document.id)).blockingIssues).toEqual(
        [],
      );
      const before = f.snapshot();
      const state = await f.start(true);
      expect(state.status, state.error).toBe('completed');
      expect(state.result).toMatchObject({
        N: 1,
        CALLER_AFTER: true,
        RETURN_CODE: kind === 'ordinary error' ? '99' : '00',
      });
      expect(f.store.activeApplication(f.id, 'owner').session.attributes.SAFE).toBe('host');
      if (kind === 'ordinary error') expect(state.logs.join('\n')).toContain('business failure');
      expect(f.snapshot()).toEqual(before);
    } finally {
      await f.store.closeExecutions();
    }
  },
);

for (const scheduled of [false, true]) {
  for (const edited of [false, true]) {
    test(`RV08 raw shared sequence initializer gives N=2 native=${!edited} scheduled=${scheduled}`, async () => {
      const f = setup(true, 'none', {
        body: 'var n =',
        startRules: edited
          ? [
              {
                text: "'use strict'; let before = typeof previous === 'undefined' ? 0 : previous; var previous = before + 1; instance.returnMap.put('TICKS', previous);",
              },
              { text: 'var n =' },
            ]
          : undefined,
        shared: "(1, 2); instance.returnMap.put('N', n);",
        scheduled,
      });
      try {
        expect(f.store.application(f.id).activeRevision).toBe(1);
        expect((await f.store.inspectApplicationPlan(f.id, f.document.id)).blockingIssues).toEqual(
          [],
        );
        let state = await f.start(false);
        if (scheduled) state = await f.finishTimer(state, 2);
        expect(state.status, state.error).toBe('completed');
        expect(state.result).toMatchObject({
          RETURN_CODE: '00',
          N: 2,
          ...(edited ? { TICKS: scheduled ? 2 : 1 } : {}),
        });
        expect(state.commits).toBe(0);
      } finally {
        await f.store.closeExecutions();
      }
    });
    test(`RV08 raw shared code completes ${edited ? 'the final Web rule' : 'the imported native slot'} scheduled=${scheduled}`, async () => {
      const first = "instance.returnMap.put('FIRST',true);";
      const f = setup(true, 'none', {
        body: 'var n =',
        startRules: edited
          ? [
              { text: first },
              { text: 'var n =' },
              { text: '' },
              { text: 'var garbage =', hold: true },
            ]
          : undefined,
        shared: "1; instance.returnMap.put('N', n);",
        scheduled,
      });
      try {
        expect(f.store.application(f.id).activeRevision).toBe(1);
        const before = f.snapshot();
        let state = await f.start(false);
        if (scheduled) state = await f.finishTimer(state);
        expect(state.status, state.error).toBe('completed');
        expect(state.result).toEqual({
          ...f.parameters,
          RETURN_CODE: '00',
          N: 1,
          ...(edited ? { FIRST: true } : {}),
        });
        expect(state.commits).toBe(0);
        expect(f.snapshot()).toEqual(before);
      } finally {
        await f.store.closeExecutions();
      }
    });
  }
}

for (const imported of [false, true]) {
  for (const nested of [false, true]) {
    for (const [name, body, runsShared] of [
      ['zero definitions', null, false],
      ['empty string', '', false],
      ['whitespace', ' ', true],
      ['trailing comment', '// body', false],
      ['terminated comment', '// body\n', true],
    ] as const) {
      test(`RV-FIX-1113c-1111A-04 ${name} preserves raw boundary imported=${imported} nested=${nested}`, async () => {
        const f = setup(imported, 'none', {
          body,
          shared:
            "if(instance.getFunctionID()==='SHARED_TARGET'){instance.returnMap.put('BOUNDARY','yes');session.setAttribute('BOUNDARY','yes');}",
        });
        try {
          expect(
            f.document.functions
              .find((fn) => fn.id === f.target.id)!
              .scripts.map((s) => s.text)
              .join(''),
          ).toBe(body ?? '');
          const before = f.snapshot();
          const state = await f.start(nested);
          expect(state.status, state.error).toBe('completed');
          expect(state.result).toEqual({
            ...f.parameters,
            RETURN_CODE: '00',
            ...(runsShared ? { BOUNDARY: 'yes' } : {}),
            ...(nested ? { CALLER_AFTER: true } : {}),
          });
          expect(f.store.activeApplication(f.id, 'owner').session.attributes).toEqual(
            runsShared ? { BOUNDARY: 'yes' } : {},
          );
          expect(state.commits).toBe(0);
          expect(state.pending).toBeUndefined();
          expect(f.snapshot()).toEqual(before);
        } finally {
          await f.store.closeExecutions();
        }
      });
    }
    test(`RV-FIX-1113c-1111A-03 body/shared hoisting preserves Map Session committed prefix and caller continuation imported=${imported} nested=${nested}`, async () => {
      const f = setup(imported, 'ordinary');
      try {
        const before = f.snapshot();
        const state = await f.start(nested);
        expect(state.status, state.error).toBe('completed');
        expect(state.result).toEqual({
          ...f.parameters,
          RETURN_CODE: '99',
          SHARED_BEFORE: 'kept',
          BODY: 'yes',
          ...(nested ? { CALLER_AFTER: true } : {}),
        });
        expect(state.pending).toBeUndefined();
        expect(state.logs.join('\n')).toContain('shared failure');
        expect(f.store.activeApplication(f.id, 'owner').session.attributes).toMatchObject({
          SharedReached: 'yes',
          BODY: 'yes',
          BODY_TAIL: 'kept',
        });
        expect(state.commits).toBe(1);
        const after = f.snapshot();
        expect(after.rows).toEqual([{ ID: 1, UPDCOUNTER: 0 }]);
        expect(after.history).toHaveLength(before.history.length + 1);
        expect(after.versions).toHaveLength(before.versions.length + 1);
        // Audit/version keys use the operator's string wire representation;
        // only the committed prefix has metadata, never the pending tail.
        expect(JSON.parse(String(after.history.at(-1)!.after_json)).rows).toEqual([
          { ID: '1', UPDCOUNTER: '0' },
        ]);
        expect(after.versions.at(-1)!.record_key).toBe('["1"]');
      } finally {
        await f.store.closeExecutions();
      }
    });
    test(`RV-FIX-1113c-1111A-01 shared VM exhaustion remains terminal imported=${imported} nested=${nested}`, async () => {
      const f = setup(imported, 'vm');
      try {
        const before = f.snapshot();
        const state = await f.start(nested);
        expect(state.status).toBe('failed');
        expect(state.error).toContain('memory');
        expect(state.result).toBeUndefined();
        expect(state.pending).toBeUndefined();
        expect(f.snapshot()).toEqual(before);
      } finally {
        await f.store.closeExecutions();
      }
    });
    test(`RV-FIX-1113c-1111A-01 shared trusted host denial remains terminal imported=${imported} nested=${nested}`, async () => {
      const f = setup(imported, 'terminal');
      const db = openDatabase(f.path);
      let denials = 0;
      try {
        const before = f.snapshot();
        const execution = new ScriptExecution(
          db,
          f.document,
          newRuntimeSession(db, f.document, 1),
          nested ? f.caller.id : f.target.id,
          f.parameters,
          () => {},
          () => {},
          undefined,
          undefined,
          undefined,
          false,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          (phase) => {
            if (phase === 'commit') {
              denials++;
              throw Error('trusted shared refusal');
            }
          },
        );
        const state = await execution.start();
        expect(state.status).toBe('failed');
        expect(state.error).toContain('trusted shared refusal');
        expect(state.result).toBeUndefined();
        expect(denials).toBe(1);
        expect(f.snapshot()).toEqual(before);
      } finally {
        if (db.isOpen) db.close();
        await f.store.closeExecutions();
      }
    });
  }
  test(`RV-FIX-1113c-1111A-02 normal00 discards SQL audit versions but keeps Session attributes imported=${imported}`, async () => {
    const f = setup(imported, 'none');
    try {
      const before = f.snapshot();
      const state = await f.start(false);
      expect(state.status, state.error).toBe('completed');
      expect(state.result).toEqual({ ...f.parameters, RETURN_CODE: '00' });
      expect(state.commits).toBe(0);
      expect(f.snapshot()).toEqual(before);
      expect(f.store.activeApplication(f.id, 'owner').session.attributes.marker).toBe('pending');
    } finally {
      await f.store.closeExecutions();
    }
  });
}
