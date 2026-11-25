import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import reference from '../../../docs/inventory/driver-automatic-owner-endings-1118-reference.json';
import {
  automaticOwnerModel,
  automaticDataKeys,
  type AutomaticOwnerCase,
} from '../../../tests/fixtures/o09-automatic-owner-endings';
import { provenanceErrors } from '../../../tools/o09-comparison';
import { newDetail, newFunction, type ModelScript } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { testApplicationWorkspacePort } from '../../../tests/fixtures/application-workspace-test-port';
import { ProjectStore } from './index';
import { BorrowedXf000Execution } from './application-execution';
import { bindSession, newRuntimeSession } from './application-session';
import {
  classifyTableOperatorConstruction,
  executeTableOperator,
} from './application-table-operator';
import { ApplicationTransactionCoordinator } from './application-transaction-coordinator';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';
test('W03 actual five owner read entry and automatic ending bodies qualify', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  const semantic = (cases: typeof reference.binary.automaticOwnerEndings) =>
    cases.map(({ exceptionTrace, rootException, notificationStacks, ...v }) => {
      expect(typeof exceptionTrace).toBe('string');
      expect(rootException).toBe('');
      expect(Array.isArray(notificationStacks)).toBe(true);
      return v;
    });
  expect(semantic(reference.binary.automaticOwnerEndings)).toEqual(
    semantic(reference.pinned.automaticOwnerEndings),
  );
  expect(reference.binary.automaticOwnerEndings).toHaveLength(40);
  for (const c of reference.binary.automaticOwnerEndings) {
    expect(c.callerReturn.CALLER_AFTER).toBe('yes');
    expect(c.childReturn.BODY_BEFORE).toBe('yes');
    expect(c.durable.rows).toEqual(c.before.rows);
    expect(c.durable.header).toEqual(c.before.header);
    if (c.action === 'script-error') {
      expect(c.notifications).toBeGreaterThan(0);
      expect(c.childReturn.RETURN_CODE).toBe('99');
      expect(c.exceptionTrace).toContain('ScriptException');
    }
  }
});
async function observe(imported: boolean, item: AutomaticOwnerCase) {
  const f = automaticOwnerModel(imported, item),
    path = mkdtempSync(join(tmpdir(), 'o09-auto-owner-')),
    store = new ProjectStore(path),
    id = store.create({ name: 'Automatic owner endings' }).id;
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const db = new DatabaseSync(join(path, id, 'data.sqlite3'));
    try {
      for (const table of f.document.tables) {
        const key = automaticDataKeys[table.id as keyof typeof automaticDataKeys];
        if (!key) throw Error('Unmapped captured input');
        for (const row of item.before[key]) {
          const fields = Object.keys(row),
            source = row as Record<string, string | number | null>;
          db.prepare(
            `INSERT INTO ${q(physicalTable(db, f.document.id, table.id))}(${fields.map(q).join(',')}) VALUES(${fields.map(() => '?').join(',')})`,
          ).run(...fields.map((field) => source[field]!));
        }
      }
    } finally {
      db.close();
    }
    const snapshot = () => {
      const db = new DatabaseSync(join(path, id, 'data.sqlite3'));
      try {
        return Object.fromEntries(
          f.document.tables.map((table) => [
            automaticDataKeys[table.id as keyof typeof automaticDataKeys],
            db
              .prepare(`SELECT * FROM ${q(physicalTable(db, f.document.id, table.id))} ORDER BY 1`)
              .all(),
          ]),
        );
      } finally {
        db.close();
      }
    };
    const before = snapshot();
    let state = await store.startExecution(
      id,
      'AE_ROOT',
      { requestId: randomUUID(), definitionRevision: 1, parameters: item.parameters },
      'owner',
    );
    if (state.status === 'waiting' && state.pending!.dialog.kind === 'selection') {
      try {
        store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
      } catch {}
      state = await store.awaitExecutionState(id, state.id, 'owner');
    }
    if (state.status === 'waiting')
      state = await store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: true, values: {} },
        'owner',
      );
    const after = snapshot();
    for (const key of Object.keys(before).filter((k) => !['pending', 'audit'].includes(k)))
      expect(after[key]).toEqual(before[key]);
    expect(after.pending).toEqual(item.durable.pending);
    expect(after.audit).toEqual(item.durable.audit);
    expect(state.status, JSON.stringify(state)).toBe('completed');
    expect(state.result).toEqual(item.callerReturn);
    if (item.action === 'script-error')
      expect(state.logs.join('\n')).toContain('automatic owner BR failure');
    return { state, after };
  } finally {
    await store.closeExecutions();
    rmSync(path, { recursive: true, force: true });
  }
}
function lostPending(item: AutomaticOwnerCase) {
  return (
    item.action === 'return99' ||
    (['XF200', 'XF310'].includes(item.owner) && ['normal', 'cancel'].includes(item.action))
  );
}
const observations = new Map<string, ReturnType<typeof observe>>();
function observed(imported: boolean, item: AutomaticOwnerCase) {
  const key = imported + item.case;
  if (!observations.has(key)) observations.set(key, observe(imported, item));
  return observations.get(key)!;
}
for (const item of reference.binary.automaticOwnerEndings) {
  test.each([false, true])(
    `W03 automatic owner common controls ${item.case} imported=%s`,
    async (imported) => {
      await observed(imported, item);
    },
  );
  if (item.action === 'script-error' && item.owner !== 'XF100')
    test.each([false, true])(
      `O09-1113B-27 automatic read catch returns99 and caller continues ${item.case} imported=%s`,
      async (imported) => {
        const result = await observed(imported, item);
        expect(result.state.status).toBe('completed');
        expect(result.state.result).toEqual(item.callerReturn);
      },
    );
  if (item.action === 'script-error' && item.owner === 'XF100')
    test.each([false, true])(
      `O09-1113B-49 original fatal list preserves live return members ${item.case} imported=%s`,
      async (imported) => {
        expect((await observed(imported, item)).state.result).toEqual(item.callerReturn);
      },
    );
  if (lostPending(item))
    test.each([false, true])(
      `O09-1113B-48 original noncommitting close retains pending read effects ${item.case} imported=%s`,
      async (imported) => {
        const result = await observed(imported, item);
        expect(JSON.parse(String(result.state.result!.CALLER_INSIDE)).audit).toEqual(
          JSON.parse(item.callerReturn.CALLER_INSIDE).audit,
        );
      },
    );
  if (item.owner === 'XF310' && item.action === 'cancel')
    test.each([false, true])(
      `O09-1113B-50 original closing header skips detail AS ${item.case} imported=%s`,
      async (imported) => {
        expect((await observed(imported, item)).state.result!.TRACE).toBe(item.callerReturn.TRACE);
      },
    );
}

const headerRule = (name: string, event: string, phase: string, text: string): ModelScript => ({
  id: name,
  name,
  event,
  phase,
  text,
  attributes: {},
});

for (const imported of [false, true]) {
  test.each([
    ['direct', 'constructor'],
    ['direct', 'throw'],
    ['instance', 'throw'],
    ['session', 'constructor'],
    ['direct', 'recover'],
    ['instance', 'healthy'],
    ['direct', 'tab-throw'],
    ['direct', 'ordinary99'],
    ['direct', 'cancel'],
    ['direct', 'cell'],
    ['direct', 'route99'],
    ['direct', 'route20'],
    ['direct', 'frozen'],
    ['direct', 'frozen-count'],
    ['direct', 'oracle'],
    ['direct', 'refusal'],
  ] as const)('8a private XF300 %s/%s imported=' + imported, async (route, mode) => {
    const prefix = 'HCLOSE';
    const main = prefix + '_PROJECT',
      detail = prefix + '_TASK',
      note = prefix + '_NOTE';
    let definition = headerDetailFixture(prefix);
    let document = definition.documents[0]!;
    const fn = document.functions.find((fn) => fn.type === 'XF300')!;
    const tab = fn.details[0]!,
      other = fn.details[1]!;
    other.attributes.InitialListing = 'T';
    const frozen = mode === 'frozen' || mode === 'frozen-count';
    if (mode === 'frozen-count') tab.attributes.InitialReadCount = '3';
    if (mode === 'cell') {
      const self = newDetail('self', document.tables[0]!, document.tables[0]!);
      self.attributes.InitialListing = 'T';
      self.scripts = [
        headerRule(
          'shadow',
          'AR',
          'AR()',
          `
        instance.returnMap.put('SHADOW_BEFORE',${main}_TITLE.value);
        ${main}_TITLE.value='detail-only';
        instance.returnMap.put('SHADOW_AFTER',${main}_TITLE.value);`,
        ),
      ];
      fn.details.push(self);
    }
    const add = (day: string, text: string) =>
      `instance.createTableOperator("INSERT INTO ${note} (DAY,REF,TEXT) VALUES ('2026-11-${day}','A','${text}')").execute();`;
    const count = (key: string, day: string) => `
      var check=instance.createTableOperator("SELECT * FROM ${note} WHERE DAY='2026-11-${day}'");
      instance.returnMap.put('${key}',check.execute());`;
    const mark = (text: string) => `instance.returnMap.put('${text}',${main}_TITLE.value);`;
    const sql = (text: string) =>
      `instance.createTableOperator(${JSON.stringify(text)}).execute();`;
    const probeImage = (where: string) => sql(`SELECT * FROM ${note} WHERE TEXT='${where}'`);
    const missing = "instance.createTableOperator('SELECT','HCLOSE_ABSENT');";
    const child = newFunction('HClose_CHILD', document.tables[0]!, 'XF000');
    child.table = '';
    child.scripts = [
      headerRule(
        'child',
        'execute',
        '',
        "instance.returnMap.put('CHILD','yes');" +
          (mode === 'route99' || mode === 'route20'
            ? `instance.returnMap.put('RETURN_CODE','${mode.slice(-2)}');instance.returnMap.put('RETURN_TO','MENU');`
            : ''),
      ),
    ];
    tab.buttons = [{ caption: 'Child', action: 'CALL(HClose_CHILD)' }];
    other.buttons = [...tab.buttons];
    const root = newFunction('HClose_ROOT', document.tables[0]!, 'XF000');
    root.table = '';
    root.scripts = [
      headerRule(
        'root',
        'execute',
        '',
        `
      ${route === 'session' ? `var ret=session.executeFunction('${fn.id}',instance.parmMap);` : `instance.callFunction('${fn.id}'); var ret=instance.returnMap;`}
      instance.returnMap.put('CHILD_CODE',ret.get('RETURN_CODE'));
      instance.returnMap.put('CHILD_PHASE',ret.get('SUMMARY'));
      instance.returnMap.put('CALLER_AFTER','yes');
      ${count('B_VISIBLE', '02')}
      ${route === 'session' ? 'instance.commit();' : ''}
    `,
      ),
    ];
    document.functions.push(child, root);
    const hasEntryClose = ['throw', 'constructor', 'recover'].includes(mode);
    fn.scripts = [
      headerRule(
        'fetched',
        'AR',
        'BR()',
        `
        ${mark('FETCHED')} ${hasEntryClose ? add('01', 'A') : ''}
        ${mode === 'throw' ? "throw Error('header fetched exception');" : ''}
        ${
          mode === 'oracle'
            ? `
          instance.parmMap.put('DISABLED_TAB_LIST','0');
          ${sql(`UPDATE ${note} SET TEXT='pending update' WHERE DAY='2026-11-11'`)}
          ${sql(`DELETE FROM ${note} WHERE DAY='2026-11-12'`)}
          ${probeImage('BEFORE_SIGNAL')}
          throw Error('oracle fetched catch');`
            : ''
        }
        ${
          mode === 'constructor' || mode === 'recover'
            ? `
          var bad=instance.createTableOperator('SELECT','HClose_ABSENT');
          instance.returnMap.put('FACTORY_NULL',bad===null);
          ${count('A_AFTER', '01')}`
            : ''
        }
      `,
      ),
      headerRule(
        'after-header',
        'AR',
        'AR()',
        mark('HEADER_TAIL') +
          (mode === 'ordinary99'
            ? "instance.returnMap.put('RETURN_CODE','99');"
            : mode === 'cancel'
              ? add('01', 'A') + "instance.cancelWithMessage('');"
              : mode === 'refusal'
                ? add('01', 'A') +
                  probeImage('BEFORE_REFUSAL') +
                  `try { instance.createTableOperator('SELECT','${note}').setSqlText('SELECT * FROM ${note}'); } catch (e) { instance.commit(); }`
                : mode === 'route20'
                  ? `if(instance.getVariant('reread')) { ${missing} } instance.setVariant('reread',true);`
                  : ''),
      ),
      headerRule(
        'summary',
        'AR',
        'AS()',
        mark('SUMMARY') +
          (mode === 'oracle'
            ? `${add('13', 'B')} instance.commit(); ${probeImage('AFTER_COMMIT')} ${add('14', 'C')}`
            : ''),
      ),
    ];
    tab.scripts = [
      {
        ...headerRule(
          'query',
          'BR',
          '',
          `${mark('QUERY_0')} ${count('A_IN_TAB', '01')} ${mode === 'oracle' ? probeImage('AFTER_SIGNAL') : ''}
          ${frozen ? sql(`UPDATE ${detail} SET LABEL='frozen detail' WHERE SEQ=2`) + sql(`INSERT INTO ${detail} (YEAR,OWNER,SEQ,LABEL) VALUES (2026,'A',3,'frozen insert')`) : mode === 'oracle' || mode === 'route20' ? '' : add('02', 'B')}`,
        ),
        attributes: { ReadScope: 'QUERY' },
      },
      headerRule(
        'detail-row',
        'AR',
        'AR()',
        `
        instance.returnMap.put('ROW_0',${detail}_LABEL.value);
        ${mode === 'recover' ? "instance.callFunction('HClose_CHILD');" : ''}
        ${mode === 'cell' ? `${main}_TITLE.value='edited header';` : ''}
        ${mode === 'route20' ? `if(instance.returnMap.get('RETURN_CODE')==='99') { ${add('02', 'B')} }` : ''}
        ${
          frozen
            ? `var seq=String(${detail}_SEQ.value); if(seq==='1'){ ${missing} }
          instance.returnMap.put('FROZEN_'+seq,${detail}_LABEL.value);`
            : ''
        }
      `,
      ),
    ];
    other.scripts = [
      {
        ...headerRule(
          'query-other',
          'BR',
          '',
          `${mark('QUERY_1')}
        ${mode === 'tab-throw' ? "throw Error('selected tab exception');" : ''}`,
        ),
        attributes: { ReadScope: 'QUERY' },
      },
    ];
    if (imported) {
      const { bundle, sources } = importLegacyFiles({
        name: prefix,
        files: [
          {
            name: '8a.xeaf',
            base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
          },
        ],
      });
      definition = applicationFromLegacy(
        bundle,
        Object.fromEntries(sources.map(({ document, tree }) => [document.id, tree])),
      );
      document = definition.documents[0]!;
    }
    const dir = mkdtempSync(join(tmpdir(), 'xtea-header-close-'));
    const store = new ProjectStore(dir);
    try {
      const projectId = store.create({ name: prefix }).id;
      store.saveApplication(projectId, 0, definition);
      store.applyApplication(projectId, 1, document.id);
      const key = { TENANT: '2026', CODE: 'A' };
      store.writeApplicationRecord(projectId, prefix + '_PROJECT_EDIT', 'create', {
        definitionRevision: 1,
        values: { ...key, TITLE: 'initialized' },
      });
      store.writeApplicationRecord(projectId, prefix + '_TASK_EDIT', 'create', {
        definitionRevision: 1,
        values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'detail' },
      });
      if (frozen)
        store.writeApplicationRecord(projectId, prefix + '_TASK_EDIT', 'create', {
          definitionRevision: 1,
          values: { YEAR: '2026', OWNER: 'A', SEQ: '2', LABEL: 'original detail' },
        });
      const path = join(dir, projectId, 'data.sqlite3');
      using db = openDatabase(path);
      using observer = new DatabaseSync(path, { readOnly: true });
      const session = newRuntimeSession(db, document, 1);
      bindSession(db, session, document);
      const identity = {
        projectId,
        sessionId: session.id,
        definitionId: document.id,
        definitionRevision: 1,
      };
      if (mode === 'oracle') {
        db.exec('BEGIN IMMEDIATE');
        for (const [day, text] of [
          ['10', 'P'],
          ['11', 'original update'],
          ['12', 'original delete'],
        ]) {
          executeTableOperator(
            db,
            document,
            {
              operation: 'insert',
              table: note,
              keys: [],
              order: '',
              fields: '',
              distinct: false,
              sqlConstructor: true,
              sqlText: `INSERT INTO ${note} (DAY,REF,TEXT) VALUES ('2026-11-${day}','A','${text}')`,
            },
            fn.id,
          );
        }
        db.exec('COMMIT');
      }
      const workspace = testApplicationWorkspacePort(db, identity);
      const tx = new ApplicationTransactionCoordinator(workspace.port, identity);
      const physical = q(physicalTable(db, document.id, note));
      const image = (view: DatabaseSync) => ({
        rows: view.prepare(`SELECT DAY,REF,TEXT FROM ${physical} ORDER BY DAY`).all(),
        audit: view
          .prepare(
            'SELECT function_id,operation,before_json,after_json FROM xtea_app_history WHERE function_id=? ORDER BY rowid',
          )
          .all(fn.id),
        versions: view
          .prepare(
            'SELECT record_key,token FROM xtea_app_versions WHERE table_id=? ORDER BY record_key',
          )
          .all(note),
      });
      const empty = { rows: [], audit: [], versions: [] };
      const B = { DAY: '2026-11-02', REF: 'A', TEXT: 'B' };
      const offers: string[] = [];
      let reachedButton = false;
      const baseline = image(observer);
      const samples = new Map<string, [ReturnType<typeof image>, ReturnType<typeof image>]>();
      const run = new BorrowedXf000Execution(
        {
          document,
          coordinator: tx,
          classifyOperator: (view, doc, request) => {
            if ((mode === 'oracle' || mode === 'refusal') && request.form.kind === 'sql') {
              const marker = /'(BEFORE_SIGNAL|AFTER_SIGNAL|AFTER_COMMIT|BEFORE_REFUSAL)'$/.exec(
                request.form.text,
              )?.[1];
              if (marker) samples.set(marker, [image(view), image(observer)]);
            }
            return classifyTableOperatorConstruction(view, doc, request);
          },
          authorize: () => {},
          header: async ({ stepId, dialog }) => {
            if (frozen && dialog.kind === 'headerRead') {
              offers.push('read-more');
              return { stepId, cancel: true, values: {} };
            }
            if (dialog.kind !== 'header') throw Error('Unexpected offer: ' + dialog.kind);
            expect(dialog.header.values[main + '.TITLE']).toBe(
              mode === 'cell' ? 'edited header' : 'initialized',
            );
            expect(image(observer)).toEqual(empty);
            const { tab: active } = dialog;
            offers.push(active);
            if (mode === 'route99' || mode === 'route20') {
              return {
                stepId,
                cancel: false,
                action: 'headerButton',
                source: dialog.buttons[0]!.id,
                values: {},
              };
            }
            if (mode === 'cell') {
              const next = dialog.tabs[offers.length];
              return next
                ? { stepId, cancel: false, action: 'headerTab', source: next.id, values: {} }
                : { stepId, cancel: true, values: {} };
            }
            const selected = dialog.tabs[1]!.id;
            if (active !== selected)
              return { stepId, cancel: false, action: 'headerTab', source: selected, values: {} };
            if (!reachedButton) {
              reachedButton = true;
              return {
                stepId,
                cancel: false,
                action: 'headerButton',
                source: dialog.buttons.find((button) => button.action === 'CALL(HClose_CHILD)')!.id,
                values: {},
              };
            }
            return { stepId, cancel: true, values: {} };
          },
        },
        route === 'direct' ? fn.id : root.id,
        key,
      );
      const result = await run.start();
      if (mode === 'refusal') {
        expect(result).toMatchObject({
          kind: 'failed',
          error: { message: expect.stringContaining('SQL replacement') },
          receipts: [],
        });
        expect(offers).toEqual([]);
        expect(image(observer)).toEqual(empty);
        expect(image(db)).toEqual(empty);
        const [written, durable] = samples.get('BEFORE_REFUSAL')!;
        expect(written.rows).toEqual([{ DAY: '2026-11-01', REF: 'A       ', TEXT: 'A' }]);
        expect(written.audit).toHaveLength(1);
        expect(written.versions).toHaveLength(1);
        expect(durable).toEqual(empty);
        expect(workspace.calls).not.toContain('commit');
        const draft = structuredClone(definition);
        draft.documents[0]!.functions.find((item) => item.id === fn.id)!.name =
          'Editable after refusal';
        expect(() => store.saveApplication(projectId, 1, draft)).not.toThrow();
        return;
      }
      expect(result.kind, result.kind === 'failed' ? result.error.stack : '').toBe('returned');
      if (result.kind !== 'returned') throw Error('Unexpected execution outcome');
      const maps = result.result;
      if (
        ['cancel', 'cell', 'route99', 'route20', 'frozen', 'frozen-count', 'oracle'].includes(mode)
      ) {
        const probe = tx.borrow('review probe');
        if (probe.kind !== 'owned') throw Error('Borrow not released');
        const local = tx.manual(probe.owner, image);
        if (mode === 'cancel') {
          expect(maps.returnMap).toMatchObject({ RETURN_CODE: '01', HEADER_TAIL: 'initialized' });
          expect(offers).toEqual([]);
          expect(result.receipts).toEqual([]);
          expect(local.rows).toEqual([{ DAY: '2026-11-01', REF: 'A       ', TEXT: 'A' }]);
          expect(local.audit).toHaveLength(1);
          expect(local.versions).toHaveLength(1);
          expect(image(observer)).toEqual(empty);
        } else if (mode === 'cell') {
          expect(offers).toHaveLength(3);
          expect(maps.returnMap).toMatchObject({
            SUMMARY: 'edited header',
            QUERY_1: 'edited header',
            SHADOW_BEFORE: 'initialized',
            SHADOW_AFTER: 'detail-only',
          });
        } else if (mode === 'route99' || mode === 'route20') {
          expect(offers).toHaveLength(1);
          expect(maps.returnMap).toMatchObject({
            RETURN_CODE: mode === 'route20' ? '20' : '00',
            RETURN_TO: 'MENU',
          });
          expect(result.receipts).toHaveLength(1);
          // XF000's own sticky99 rewound the shared pending B in the first case.
          expect(local.rows).toEqual(
            mode === 'route20' ? [{ DAY: '2026-11-02', REF: 'A       ', TEXT: 'B' }] : [],
          );
          expect(image(observer)).toEqual(local);
        } else if (frozen) {
          expect(offers).toEqual(mode === 'frozen-count' ? ['read-more'] : []);
          expect(maps.returnMap).toMatchObject({
            RETURN_CODE: '99',
            FROZEN_1: 'detail',
            FROZEN_2: 'frozen detail',
            FROZEN_3: 'frozen insert',
            SUMMARY: 'initialized',
          });
          expect(
            observer
              .prepare(
                `SELECT LABEL FROM ${q(physicalTable(db, document.id, detail))} ORDER BY SEQ`,
              )
              .all(),
          ).toEqual([{ LABEL: 'detail' }, { LABEL: 'original detail' }]);
          expect(result.receipts).toEqual([]);
        } else {
          expect(offers).toEqual([]);
          expect(maps.returnMap).toMatchObject({
            RETURN_CODE: '99',
            QUERY_0: 'initialized',
            ROW_0: 'detail',
            SUMMARY: 'initialized',
          });
          expect(maps.returnMap).not.toHaveProperty('QUERY_1');
          expect(maps.parameters.DISABLED_TAB_LIST).toBe('0'); // fetched exception exited before applying restrictions
          expect(samples.get('AFTER_SIGNAL')).toEqual([baseline, baseline]);
          const [beforeSignal, oldDurable] = samples.get('BEFORE_SIGNAL')!;
          expect(oldDurable).toEqual(baseline);
          expect(beforeSignal.rows.map((row) => row.TEXT)).toEqual(['P', 'pending update']);
          expect(
            beforeSignal.audit.slice(baseline.audit.length).map((row) => row.operation),
          ).toEqual(['operator-update', 'operator-delete']);
          expect(beforeSignal.versions.slice(1).map(({ token }) => token)).not.toEqual(
            baseline.versions.slice(1).map(({ token }) => token),
          );
          const [committed, durable] = samples.get('AFTER_COMMIT')!;
          expect(durable).toEqual(committed);
          expect(image(observer)).toEqual(committed);
          const assertInsert = (
            before: typeof local,
            after: typeof local,
            day: string,
            text: string,
          ) => {
            const row = { DAY: '2026-11-' + day, REF: 'A       ', TEXT: text };
            expect(after.rows).toEqual([...before.rows, row]);
            expect(after.audit).toEqual([
              ...before.audit,
              {
                function_id: fn.id,
                operation: 'operator-insert',
                before_json: JSON.stringify({ table: note, rows: [] }),
                after_json: JSON.stringify({ table: note, rows: [{ ...row, UPDCOUNTER: '0' }] }),
              },
            ]);
            expect(after.versions).toEqual([
              ...before.versions,
              { record_key: JSON.stringify([row.DAY]), token: expect.any(String) },
            ]);
          };
          assertInsert(baseline, committed, '13', 'B');
          assertInsert(committed, local, '14', 'C');
          expect(result.receipts).toHaveLength(1);
        }
        expect(tx.retire(probe.owner).kind).toBe('returned');
        return;
      }
      const expected99 = ['throw', 'constructor', 'tab-throw', 'ordinary99'].includes(mode);
      const expectB = mode !== 'tab-throw' && !(route === 'instance' && expected99);
      const durableB = expectB && (route === 'session' || !expected99);
      expect(
        maps.normalErrorReturn,
        JSON.stringify({ maps: maps.returnMap, diagnostics: result.diagnostics }),
      ).toBe(route !== 'session' && expected99);
      expect(maps.returnMap.RETURN_CODE).toBe(route !== 'session' && expected99 ? '99' : '00');
      if (route !== 'direct') {
        expect(maps.returnMap).toMatchObject({
          CHILD_CODE: expected99 ? '99' : '00',
          CHILD_PHASE: 'initialized',
          CALLER_AFTER: 'yes',
          B_VISIBLE: 1,
        });
      }
      if (route === 'direct') {
        expect(maps.returnMap, result.diagnostics.join('\n')).toMatchObject({
          SUMMARY: 'initialized',
        });
        if (mode !== 'recover')
          expect(maps.returnMap).toMatchObject({
            FETCHED: 'initialized',
            QUERY_0: 'initialized',
            ROW_0: 'detail',
            A_IN_TAB: 0,
          });
        else expect(maps.returnMap).not.toHaveProperty('FETCHED'); // exact child Map adopted
        if (mode === 'constructor')
          expect(maps.returnMap).toMatchObject({
            FACTORY_NULL: true,
            A_AFTER: 0,
            HEADER_TAIL: 'initialized',
          });
        if (mode === 'throw') expect(maps.returnMap).not.toHaveProperty('HEADER_TAIL');
        if (mode === 'recover')
          expect(maps.returnMap).toMatchObject({
            CHILD: 'yes',
            QUERY_1: 'initialized',
            RETURN_TO: '',
          });
      }
      const rewinds = workspace.calls.filter((call) => call === 'rewind');
      expect(rewinds).toHaveLength(
        (mode === 'throw' || mode === 'tab-throw' ? 2 : hasEntryClose ? 1 : 0) +
          (route === 'instance' && expected99 ? 1 : 0),
      );
      if (mode === 'throw' || mode === 'tab-throw')
        expect(result.diagnostics.join(' ')).toContain('exception');
      const proceedsToExit = ['healthy', 'recover', 'ordinary99'].includes(mode);
      expect(offers).toHaveLength(proceedsToExit ? 3 : mode === 'tab-throw' ? 1 : 0);
      expect(new Set(offers).size).toBe(proceedsToExit ? 2 : offers.length);
      const probe = tx.borrow('8a retained work probe');
      if (probe.kind !== 'owned') throw Error('Header did not return its borrow');
      const pending = tx.manual(probe.owner, image);
      expect(pending.rows).toEqual(expectB ? [{ ...B, REF: 'A       ' }] : []);
      if (!expectB) expect(pending).toEqual(empty);
      else {
        expect(pending.audit).toEqual([
          {
            function_id: fn.id,
            operation: 'operator-insert',
            before_json: JSON.stringify({ table: note, rows: [] }),
            after_json: JSON.stringify({
              table: note,
              rows: [{ ...B, REF: 'A       ', UPDCOUNTER: '0' }],
            }),
          },
        ]);
        expect(pending.versions).toEqual([
          { record_key: JSON.stringify([B.DAY]), token: expect.any(String) },
        ]);
      }
      expect(image(observer)).toEqual(durableB ? pending : empty);
      expect(result.receipts).toHaveLength(durableB ? 1 : 0);
      expect(tx.retire(probe.owner).kind).toBe('returned');
    } finally {
      await store.closeExecutions();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
