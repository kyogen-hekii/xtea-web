import { test, expect, vi } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import { RuleExecution } from './application-rule-execution';
import { systemVariantsFixture } from '../../../tests/fixtures/system-variants';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newFunction,
  newField,
  newDetail,
  type AggregateDialog,
  type AggregateWrite,
  type ExecutionState,
} from '@xtea/model';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { filterHistoryFixture } from '../../../tests/fixtures/filter-history';
import { bindSession, newRuntimeSession } from './application-session';
import { getFilterValueMap } from './application-filter-history';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

function setup(prefix = 'Atomic', authenticated = false) {
  const definition = headerDetailFixture(prefix);
  const document = definition.documents[0]!;
  const fn = document.functions.find((fn) => fn.type === 'XF310')!;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-aggregate-run-')), () => ({
    ID: 'owner',
    Name: 'Render owner',
    EmployeeNo: '',
  }));
  const id = store.create({ name: prefix }).id;
  const apply = () => {
    const revision = store.application(id).revision;
    store.saveApplication(id, revision, definition);
    store.applyApplication(id, revision + 1, prefix);
    return revision + 1;
  };
  const revision = apply();
  store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
    definitionRevision: revision,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'before' },
  });
  for (const seq of ['1', '2'])
    store.writeApplicationRecord(id, prefix + '_TASK_EDIT', 'create', {
      definitionRevision: revision,
      values: { YEAR: '2026', OWNER: 'A', SEQ: seq, LABEL: 'before ' + seq },
    });
  const raw = (live?: DatabaseSync) => {
    const db = live ?? openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        header: db
          .prepare('SELECT * FROM ' + quote(physicalTable(db, prefix, document.tables[0]!.id)))
          .all(),
        rows: db
          .prepare(
            'SELECT * FROM ' +
              quote(physicalTable(db, prefix, document.tables[1]!.id)) +
              ' ORDER BY SEQ',
          )
          .all(),
        notes: db
          .prepare(
            'SELECT * FROM ' +
              quote(physicalTable(db, prefix, document.tables[2]!.id)) +
              ' ORDER BY DAY',
          )
          .all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      if (!live) db.close();
    }
  };
  const start = (functionId = fn.id, rev = store.application(id).activeRevision!) =>
    store.startExecution(
      id,
      functionId,
      {
        requestId: randomUUID(),
        definitionRevision: rev,
        parameters: { TENANT: '2026', CODE: 'A' },
      },
      'owner',
    );
  const send = (
    state: ExecutionState,
    aggregate: AggregateWrite,
    action: 'save' | 'check' = 'save',
  ) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, action, aggregate, values: {} },
      'owner',
    );
  return { store, id, prefix, definition, document, fn, apply, raw, start, send };
}
function dialog(state: ExecutionState): AggregateDialog {
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending!.dialog.kind).toBe('aggregate');
  return state.pending!.dialog as AggregateDialog;
}
function input(state: ExecutionState): AggregateWrite {
  const snapshot = dialog(state).snapshot;
  return {
    key: snapshot.header.key,
    revision: snapshot.revision,
    definitionRevision: snapshot.definitionRevision,
    header: {},
    rows: snapshot.rows.map((row) => ({
      operation: 'update',
      key: row.key,
      revision: row.revision,
      values: {},
    })),
  };
}

const script = (id: string, event: string, phase: string, text: string) => ({
  id,
  name: id,
  event,
  phase,
  text,
  attributes: {},
});
const note = (table: string, day: number, marker: string) => `{
  const op=instance.createTableOperator('Insert','${table}');
  op.setValueOf('DAY','2026-01-${String(day).padStart(2, '0')}');
  op.setValueOf('REF','A');op.setValueOf('TEXT','${marker}');op.execute();
}`;
test.each(['fault', 'fault-with-errors', 'normal'] as const)(
  'RV-15 nested XF310 CHECK %s runs the source-ordered validation tail',
  async (ending) => {
    const h = setup('CheckBeforeUpdate');
    const [header, detail, audit] = h.document.tables;
    const fault = ending !== 'normal';
    h.fn.scripts.push(
      script(
        'header-bu',
        'BU',
        'BR()',
        `
        if (${header!.id}_TITLE.value==='checked') {
          ${note(audit!.id, 3, 'header BU')}
          ${fault ? "throw new Error('header BU rejected CHECK');" : ''}
        }
      `,
      ),
      script(
        'header-ar',
        'BU',
        'AR()',
        `
        if (${header!.id}_TITLE.value==='checked') instance.setProcessLog('header AR');
      `,
      ),
      script(
        'header-as',
        'BU',
        'AS()',
        `
        if (${header!.id}_TITLE.value==='checked') {
          instance.setProcessLog('header AS');
          instance.getReturnMap().put('SUMMARY_STATUS','checked');
          ${note(audit!.id, 4, 'header AS')}
          ${ending === 'fault-with-errors' ? `${header!.id}_TITLE.setError('header AS veto');` : ''}
        }
      `,
      ),
    );
    detail!.scripts.push(
      script(
        'detail-br',
        'BU',
        'BR()',
        `
        if (instance.getReturnMap().get('RETURN_CODE')==='99') {
          const seq=Number(${detail!.id}_SEQ.value);
          instance.setProcessLog('detail BR '+seq);
          // A duplicate key would throw if the parent or failed BR had not rolled back yet.
          if (seq===1) ${note(audit!.id, 2, 'tail replaces parent')}
          if (seq===2) ${note(audit!.id, 3, 'tail replaces header BU')}
        }
      `,
      ),
      script(
        'detail-as',
        'BU',
        'AS()',
        `
        if (instance.getReturnMap().get('RETURN_CODE')==='99') {
          const seq=Number(${detail!.id}_SEQ.value);
          instance.setProcessLog('detail AS '+seq);
          if (seq===1) ${note(audit!.id, 5, 'first detail AS')}
          if (seq===2) ${note(audit!.id, 6, 'second detail AS')}
        }
      `,
      ),
    );
    const parent = newFunction('CheckCaller', header!, 'XF000');
    parent.table = '';
    parent.scripts = [
      script(
        'call',
        'execute',
        '',
        `
      ${note(audit!.id, 1, 'checkpoint')} instance.commit();
      ${note(audit!.id, 2, 'pending parent')}
      ${
        ending === 'fault-with-errors'
          ? `{
        const op=instance.createTableOperator('UPDATE','${detail!.id}');
        op.addKeyValue('YEAR','2026'); op.addKeyValue('OWNER','A'); op.addKeyValue('SEQ','1');
        op.setValueOf('LABEL','pending offered detail');
        if (op.execute()!==1) throw new Error('could not stage detail edit');
      }`
          : ''
      }
      const result=session.executeFunction('${h.fn.id}',instance.parmMap);
      instance.returnMap.put('CHILD_CODE',result.get('RETURN_CODE'));
      instance.returnMap.put('SUMMARY_STATUS',result.get('SUMMARY_STATUS'));
      instance.returnMap.put('RESUMED','yes');
      instance.commit();
    `,
      ),
    ];
    h.document.functions.push(parent);
    const revision = h.apply();
    const before = h.raw();
    try {
      const waiting = await h.start(parent.id, revision);
      const checkpoint = h.raw();
      expect(waiting.commits).toBe(1);
      expect(checkpoint.notes.map((row) => row.TEXT)).toEqual(['checkpoint']);
      expect(checkpoint.history).toHaveLength(before.history.length + 1);
      expect(checkpoint.versions).toHaveLength(before.versions.length + 1);
      const draft = input(waiting);
      if (ending === 'fault-with-errors')
        expect(dialog(waiting).snapshot.rows[0]!.values[detail!.id + '.LABEL']).toBe(
          'pending offered detail',
        );
      draft.header.TITLE = 'checked';
      const checked = await h.send(waiting, draft, 'check');
      if (fault) {
        expect(checked.status, checked.error).toBe('completed');
        expect(checked.pending).toBeUndefined();
        expect(checked.result).toMatchObject({
          CHILD_CODE: '99',
          SUMMARY_STATUS: 'checked',
          RESUMED: 'yes',
        });
        const diagnostic = expect.stringContaining('header BU rejected CHECK');
        expect(checked.errorDiagnostics).toEqual([diagnostic]);
        expect(checked.logs).toEqual([
          diagnostic,
          'detail BR 1',
          'detail BR 2',
          'header AS',
          ...(ending === 'fault' ? ['detail AS 1', 'detail AS 2'] : []),
        ]);
        expect(checked.commits).toBe(2); // the earlier checkpoint and the resumed caller's explicit commit
        expect(h.raw()).toEqual(checkpoint);
      } else {
        expect(dialog(checked).message).toContain('まだ保存していません');
        expect(checked.commits).toBe(2);
        const published = h.raw();
        expect(published.header).toEqual(checkpoint.header);
        expect(published.rows).toEqual(checkpoint.rows);
        expect(published.notes.map((row) => row.TEXT)).toEqual([
          'checkpoint',
          'pending parent',
          'header BU',
          'header AS',
        ]);
        expect(published.history.slice(0, checkpoint.history.length)).toEqual(checkpoint.history);
        expect(published.versions.slice(0, checkpoint.versions.length)).toEqual(
          checkpoint.versions,
        );
        expect(published.history).toHaveLength(checkpoint.history.length + 3);
        expect(published.versions).toHaveLength(checkpoint.versions.length + 3);
        expect(
          await h.store.replyExecution(
            h.id,
            checked.id,
            {
              stepId: checked.pending!.stepId,
              cancel: true,
              values: {},
            },
            'owner',
          ),
        ).toMatchObject({ status: 'completed', commits: 3, result: { RESUMED: 'yes' } });
        expect(h.raw()).toEqual(published);
      }
    } finally {
      await h.store.closeExecutions();
    }
  },
);

function observeOwner() {
  let live: DatabaseSync | undefined;
  const states = RuleExecution.prototype.states;
  const spy = vi.spyOn(RuleExecution.prototype, 'states').mockImplementation(function (
    this: RuleExecution,
    ...args
  ) {
    live = (this as unknown as { db: DatabaseSync }).db;
    return states.apply(this, args);
  });
  return { live: () => live!, close: () => spy.mockRestore() };
}

test.each(['prompt', 'check', 'save'] as const)(
  'RV-05 first field collection after %s discards getter SQL only',
  async (action) => {
    const h = setup('RenderCollection');
    const [header, , notes] = h.document.tables;
    const title = header!.id + '_TITLE';
    const lookup = newFunction('RenderPrompt', header!, 'XF000');
    lookup.table = '';
    lookup.scripts = [
      script(
        'prompt',
        'execute',
        '',
        `${note(notes!.id, 1, 'rule')} instance.setProcessLog('Prompt child committing');
        instance.commit(); instance.returnMap.put('PICK','chosen');`,
      ),
    ];
    h.document.functions.push(lookup);
    h.fn.fields.find((field) => field.source === header!.id + '.TITLE')!.options =
      `PROMPT_CALL(${lookup.id}),PROMPT_CALL_TO_GET(PICK),PROMPT_CALL_TO_GET_TO(${header!.id}.TITLE)`;
    h.fn.scripts.push(
      script(
        'offer-getter',
        'AR',
        'AR()',
        `
    var once=false, field=${title}, warning=field.warning;
    Object.defineProperty(field,'warning',{get:function(){
      if (!once && field.value==='chosen') {
        once=true;${note(notes!.id, 2, 'getter')}instance.setProcessLog('Field getter ran');return 'getter ran';
      }
      return once?'getter ran':warning;
    },set:function(value){warning=value;}});
  `,
      ),
      script(
        'before-save',
        'BU',
        'AR()',
        `
    if (${title}.value==='chosen' && !instance.getVariant('marked')) {
      instance.setVariant('marked',true); ${action === 'prompt' ? '' : note(notes!.id, 1, 'rule')}
    }
  `,
      ),
      script(
        'after-save',
        'AU',
        '',
        `
    var op=instance.createTableOperator('Select','${notes!.id}');
    if (!op.next() || op.getValueOf('TEXT')!=='rule' || op.next()) throw Error('bad owning SQL');
    let output={}; Object.defineProperty(output,'result',{enumerable:true,get:function(){
      if(!instance.getVariant('outputRead')){instance.setVariant('outputRead',true);${note(notes!.id, 3, 'output getter')}}
      return 'collected';
    }}); instance.returnMap.put('SAVE_OUTPUT',output);
  `,
      ),
    );
    const revision = h.apply();
    const before = h.raw();
    const owner = observeOwner();
    try {
      let state = await h.start(h.fn.id, revision);
      let write = input(state);
      if (action === 'prompt') {
        write.header.TITLE = 'chosen'; // The getter runs before the child can commit.
        state = await h.store.replyExecution(
          h.id,
          state.id,
          {
            stepId: state.pending!.stepId,
            cancel: false,
            values: {},
            action: 'prompt',
            source: header!.id + '.TITLE',
            aggregate: write,
          },
          'owner',
        );
        expect(dialog(state).input!.header.TITLE).toBe('chosen');
        const live = h.raw(owner.live());
        expect(live.notes.map((row) => row.TEXT)).toEqual(['rule']);
        expect(live.history).toHaveLength(before.history.length + 1);
        expect(live.versions).toHaveLength(before.versions.length + 1);
        expect(state.commits).toBe(1);
        expect(
          state.logs.filter((entry) =>
            ['Field getter ran', 'Prompt child committing'].includes(entry),
          ),
        ).toEqual(['Field getter ran', 'Prompt child committing']);
        expect(h.raw()).toEqual(live);
        write = dialog(state).input!;
      } else write.header.TITLE = 'chosen';
      if (action === 'check') {
        state = await h.send(state, write, 'check');
        expect(dialog(state).message).toContain('まだ保存');
        expect(h.raw(owner.live())).toEqual(before);
        expect(h.raw()).toEqual(before);
        // Start a fresh owner for the SAVE control: CHECK consumed its VM flag.
        await h.store.cancelExecution(h.id, state.id, 'owner');
        state = await h.start(h.fn.id, revision);
        write = input(state);
        write.header.TITLE = 'chosen';
      }
      state = await h.send(state, write);
      expect(state.status, state.error ?? state.logs.join(' ')).toBe('completed');
      expect(state.aggregateSaved).toBe(true);
      expect(state.result?.SAVE_OUTPUT).toEqual({ result: 'collected' });
      const after = h.raw();
      expect(after.header[0]!.TITLE).toBe('chosen');
      expect(after.notes.map((row) => row.TEXT)).toEqual(['rule']);
      expect(after.history).toHaveLength(before.history.length + 4);
      expect(after.versions).toHaveLength(before.versions.length + 1);
    } finally {
      owner.close();
      await h.store.closeExecutions();
    }
  },
);

const rendererRefusals = [
  ['variant', "session.setSystemVariant('RENDER_VARIANT','bad');", '独立した更新'],
  ['file', "session.deleteFile('checkpoint.txt');", 'workspace.delete'],
  [
    'history',
    "session.setFilterValue('RenderHistory_List','RenderHistory_Rows.NOTE','bad');",
    'setFilterValue',
  ],
  ['external', "session.executeProgram('unlisted');", 'executeProgram'],
  [
    'http',
    "session.createWebServiceRequest('https://example.invalid').execute();",
    'createWebServiceRequest',
  ],
] as const;
const transportCases = (['object', 'json', 'proxy'] as const).flatMap((kind) =>
  (['check', 'save', 'prompt'] as const).map(
    (action) =>
      [
        kind,
        '',
        kind === 'object' ? '文字列' : kind === 'json' ? 'JSON.stringify' : 'Proxy',
        action,
      ] as const,
  ),
);
test.each([...rendererRefusals.map((item) => [...item, 'check'] as const), ...transportCases])(
  'RV-05/06 %s (%s / %s) from %s is terminal before side effects',
  async (mode, operation, diagnostic, action) => {
    const h = setup('RenderRefusal', true);
    const [header, , notes] = h.document.tables;
    const title = header!.id + '_TITLE';
    const variants = systemVariantsFixture('RenderVariant');
    h.document.tables.push(variants.table);
    h.document.functions.push(...variants.document.functions);
    h.document.attributes.VariantsTable = variants.table.id;
    const history = filterHistoryFixture('RenderHistory');
    h.document.tables.push(history.history, history.table);
    h.document.functions.push(history.list);
    h.document.attributes.UserFilterValueTable = history.history.id;
    const filter = `${history.table.id}.NOTE`;
    const changeHistory = `session.setFilterValue('${history.list.id}','${filter}','bad');`;
    const injection = `instance.setProcessLog('transport hook entered');${note(notes!.id, 4, 'getter')}
      try { session.setSystemVariant('RENDER_VARIANT','bad'); } catch(e) {}
      try { session.deleteFile('checkpoint.txt'); } catch(e) {}
      try { ${changeHistory} } catch(e) {}
      try { instance.commit(); } catch(e) {}`;
    const attack =
      mode === 'json'
        ? `JSON.stringify=function(){instance.setProcessLog('transport hook entered');return {toString(){${injection} return '{}';}};};`
        : mode === 'object'
          ? `Object.defineProperty(${title},'warning',{value:{toString(){${injection}return 'fake';}}});`
          : mode === 'proxy'
            ? `Object.defineProperty(${title},'warning',{value:new Proxy({}, {get(){${injection}},ownKeys(){${injection}return [];}})});`
            : '';
    const caller = newFunction('RenderCaller', header!, 'XF000');
    caller.table = '';
    caller.scripts = [
      script(
        'caller',
        'execute',
        '',
        `
    ${note(notes!.id, 1, 'checkpoint')} session.copyFile('checkpoint.txt','real-rule.txt');
    session.copyFile('checkpoint.txt','delete-in-rule.txt');
    if (!session.deleteFile('delete-in-rule.txt')) throw Error('rule delete failed');
    session.setFilterValue('${history.list.id}','${filter}','preserve');
    instance.commit(); ${note(notes!.id, 2, 'pending')}
    try { instance.callFunction('${h.fn.id}'); } catch(e) {}
    try { instance.commit(); } catch(e) {}
  `,
      ),
    ];
    h.document.functions.push(caller);
    if (action === 'prompt') {
      const lookup = newFunction('RefusalPrompt', header!, 'XF000');
      lookup.table = '';
      lookup.scripts = [script('pick', 'execute', '', "instance.returnMap.put('PICK','trigger');")];
      h.document.functions.push(lookup);
      h.fn.fields.find((field) => field.source === header!.id + '.TITLE')!.options =
        `PROMPT_CALL(${lookup.id}),PROMPT_CALL_TO_GET(PICK),PROMPT_CALL_TO_GET_TO(${header!.id}.TITLE)`;
      // The lookup mapping writes the retained component through applyInput.
      // Arm the transport value from its normal field assignment, not a child hook.
      h.fn.scripts.push(
        script(
          'arm',
          'AR',
          'AR()',
          `
        var cell=${title}, assign=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(cell),'value').set;
        var original=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(cell),'value').get;
        Object.defineProperty(cell,'value',{get(){return original.call(this);},set(value){assign.call(this,value);if(value==='trigger'){${attack}}}});
        var load=cell.load;
        cell.load=function(value,read){load.call(this,value,read);if(value==='trigger'){${attack}}};
      `,
        ),
      );
    }
    h.fn.scripts.push(
      script(
        'bu',
        'BU',
        'AR()',
        `
    if (${title}.value==='trigger') {
      ${note(notes!.id, 3, 'rule')}
      ${
        attack ||
        `var field=${title}, warning=field.warning, armed=true;
      Object.defineProperty(field,'warning',{get:function(){
        if (armed) { armed=false; ${note(notes!.id, 4, 'getter')}
          try { ${operation} } catch(e) { try { instance.commit(); } catch(ignored) {} }
        } return warning;
      },set:function(value){warning=value;}});`
      }
    }
  `,
      ),
    );
    const revision = h.apply();
    h.store.writeApplicationRecord(h.id, variants.document.functions[0]!.id, 'create', {
      definitionRevision: revision,
      values: {
        IDVARIANT: 'RENDER_VARIANT',
        TXNAME: 'Render',
        TXTYPE: 'STRING',
        TXVALUE: 'before',
      },
    });
    const file = join(h.store.root, h.id, 'data.sqlite3');
    h.store.putWorkspaceFile(h.id, 0, 'checkpoint.txt', Buffer.from('preserve').toString('base64'));
    const variantsSnapshot = () => {
      const db = openDatabase(file);
      try {
        return db
          .prepare('SELECT * FROM ' + quote(physicalTable(db, h.prefix, variants.table.id)))
          .all();
      } finally {
        db.close();
      }
    };
    const readHistory = () => {
      const db = openDatabase(file);
      try {
        const session = newRuntimeSession(db, h.document, revision);
        session.user = { ID: 'owner' };
        // ProjectStore's legacy trusted-user resolver uses the runtime namespace.
        bindSession(db, session, h.document);
        return getFilterValueMap(db, h.document, history.list.id);
      } finally {
        db.close();
      }
    };
    try {
      const state = await h.start(caller.id, revision);
      expect(state.commits).toBe(1);
      expect(readHistory()).toEqual({ [filter]: 'preserve' });
      const filters = readFileSync(file + '.filters');
      expect(Buffer.from(h.store.readWorkspaceFile(h.id, 'real-rule.txt').bytes).toString()).toBe(
        'preserve',
      );
      const checkpoint = h.raw(),
        controls = variantsSnapshot();
      const journal = readFileSync(file + '.numbers'),
        workspace = readFileSync(file + '.workspace');
      expect(checkpoint.notes.map((row) => row.TEXT)).toEqual(['checkpoint']);
      const write = input(state);
      if (action !== 'prompt') write.header.TITLE = 'trigger';
      const result =
        action === 'prompt'
          ? await h.store.replyExecution(
              h.id,
              state.id,
              {
                stepId: state.pending!.stepId,
                cancel: false,
                values: {},
                action: 'prompt',
                source: header!.id + '.TITLE',
                aggregate: write,
              },
              'owner',
            )
          : await h.send(state, write, action);
      expect(result).toMatchObject({
        status: 'failed',
        commits: 1,
        error: expect.stringContaining(diagnostic),
      });
      expect(result.pending).toBeUndefined();
      expect(result.logs).not.toContain('transport hook entered');
      expect(h.raw()).toEqual(checkpoint);
      expect(variantsSnapshot()).toEqual(controls);
      expect(readFileSync(file + '.numbers')).toEqual(journal);
      expect(readFileSync(file + '.workspace')).toEqual(workspace);
      expect(readFileSync(file + '.filters')).toEqual(filters);
      expect(readHistory()).toEqual({ [filter]: 'preserve' });
      expect(h.apply()).toBe(revision + 1);
    } finally {
      await h.store.closeExecutions();
    }
  },
);

test('RV-08 ordinary XF310 rule and getter share the rolling log and diagnostic indices', async () => {
  const h = setup('RenderLog');
  const header = h.document.tables[0]!;
  const child = newFunction('RenderLogChild', header, 'XF000');
  child.table = '';
  child.scripts = [script('diagnostic', 'execute', '', "throw Error('tracked diagnostic');")];
  h.document.functions.push(child);
  h.fn.scripts.push(
    script(
      'logger',
      'AR',
      'AR()',
      `
    for (let i=0;i<205;i++) instance.setProcessLog('rule '+i);
    try { session.executeFunction('${child.id}',instance.parmMap); } catch(e) {}
    var field=${header.id}_TITLE, warning=field.warning, armed=true;
    Object.defineProperty(field,'warning',{get:function(){
      if (armed) {armed=false;for(let i=0;i<5;i++)instance.setProcessLog('getter '+i);}return warning;
    },set:function(value){warning=value;}});
  `,
    ),
  );
  const revision = h.apply();
  try {
    const state = await h.start(h.fn.id, revision);
    expect(state.logs).toHaveLength(200);
    expect(state.logs[0]).toBe('rule 11');
    expect(state.logs.slice(-5)).toEqual([
      'getter 0',
      'getter 1',
      'getter 2',
      'getter 3',
      'getter 4',
    ]);
    expect(state.errorLogIndices).toEqual([194]);
    expect(state.logs[194]).toContain('tracked diagnostic');
    expect(state.errorDiagnostics).toContain(state.logs[194]);
  } finally {
    await h.store.closeExecutions();
  }
});

test('ordinary XF310 and common child retain CHECK, interactive rule waits, old values and reply replay with mixed changes', async () => {
  for (const prefix of ['Atomic', 'Unrelated']) {
    const f = setup(prefix);
    f.fn.scripts.push({
      id: 'wait',
      name: '',
      event: 'BU',
      phase: 'AR()',
      attributes: {},
      text: `
      if(${prefix}_PROJECT_TITLE.oldValue!=='before') throw Error('old header changed');
      if(${prefix}_PROJECT_TITLE.value==='after' && !instance.getVariant('confirmed')) {
        var option=session.getOptionDialog(); option.addOption('Continue');
        if(option.request('Rule confirmation')!==0) ${prefix}_PROJECT_TITLE.setError('confirmation declined');
        else instance.setVariant('confirmed',true);
      }`,
    });
    const root = newFunction(prefix + '_ROOT', f.document.tables[0]!, 'XF000');
    root.scripts = [
      {
        id: 'call',
        name: '',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `instance.callFunction('${f.fn.id}');`,
      },
    ];
    f.document.functions.push(root);
    const rev = f.apply();
    const before = f.raw();
    const state = await f.start(prefix === 'Atomic' ? f.fn.id : root.id, rev);
    const request = input(state);
    request.header = { TITLE: 'after' };
    request.rows[0]!.values = { LABEL: 'changed' };
    request.rows[1]!.operation = 'delete';
    request.rows.push({ operation: 'create', values: { SEQ: '3', LABEL: 'new' } });
    const waiting = await f.send(state, request, 'check');
    expect(waiting.pending!.dialog.kind, waiting.pending!.dialog.message).toBe('option');
    const checked = await f.store.replyExecution(
      f.id,
      waiting.id,
      { stepId: waiting.pending!.stepId, cancel: false, choice: 0, values: {} },
      'owner',
    );
    expect(dialog(checked).message).toContain('まだ保存していません');
    expect(dialog(checked).input).toEqual(request);
    expect(f.raw()).toEqual(before);
    expect(() => f.store.executionState(f.id, state.id, 'stranger')).toThrow('見つかりません');
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(checked);
    const saved = await f.send(checked, request);
    expect(saved.status, saved.error).toBe('completed');
    expect(saved.result!.RETURN_CODE).toBe('20');
    const after = f.raw();
    expect(after.header[0]!.TITLE).toBe('after');
    expect(after.rows.map((row) => [String(row.SEQ), row.LABEL])).toEqual([
      ['1', 'changed'],
      ['3', 'new'],
    ]);
    expect(after.history.length - before.history.length).toBe(4);
    expect(await f.send(checked, request)).toEqual(saved);
    expect(f.raw()).toEqual(after);
  }
});

test('detail AU exception closes with 99 and rolls back the aggregate tail after a child save', async () => {
  const f = setup('Children');
  const child = newFunction('ChildEdit', f.document.tables[2]!, 'XF200');
  f.document.functions.push(child);
  f.fn.scripts.push({
    id: 'child',
    name: '',
    event: 'BU',
    phase: 'AR()',
    attributes: {},
    text: `if(Children_PROJECT_TITLE.value==='with child') { instance.callFunction('ChildEdit'); }`,
  });
  f.fn.details[0]!.scripts.push({
    id: 'later',
    name: '',
    event: 'AU',
    phase: '',
    attributes: {},
    text: `if(String(Children_TASK_SEQ.value)==='2' && Children_TASK_LABEL.value==='reject') throw Error('later row failure');`,
  });
  f.apply();
  const before = f.raw();
  const state = await f.start();
  const request = input(state);
  request.header = { TITLE: 'with child' };
  request.rows[1]!.values = { LABEL: 'reject' };
  const waiting = await f.send(state, request);
  expect(waiting.status, waiting.error || JSON.stringify(waiting.result)).toBe('waiting');
  expect(waiting.pending!.dialog.kind, waiting.pending!.dialog.message || waiting.error).toBe(
    'record',
  );
  const rejected = await f.store.replyExecution(
    f.id,
    waiting.id,
    {
      stepId: waiting.pending!.stepId,
      cancel: false,
      action: 'save',
      values: {
        'Children_NOTE.DAY': '2026-10-01',
        'Children_NOTE.REF': 'A',
        'Children_NOTE.TEXT': 'child checkpoint',
      },
    },
    'owner',
  );
  expect(rejected.status, rejected.error).toBe('completed');
  expect(rejected.result?.RETURN_CODE).toBe('99');
  expect(rejected.pending).toBeUndefined();
  expect(rejected.logs.join('\n')).toContain('later row failure');
  expect(rejected.commits).toBe(1);
  const checkpoint = f.raw();
  expect(checkpoint.header).toEqual(before.header);
  expect(checkpoint.rows).toEqual(before.rows);
  expect(checkpoint.notes.map((row) => [row.DAY, String(row.REF).trimEnd(), row.TEXT])).toEqual([
    ['2026-10-01', 'A', 'child checkpoint'],
  ]);
  expect(checkpoint.history.slice(0, before.history.length)).toEqual(before.history);
  expect(checkpoint.history.slice(before.history.length)).toMatchObject([
    { function_id: child.id, operation: 'create' },
  ]);
  expect(checkpoint.versions.slice(0, before.versions.length)).toEqual(before.versions);
  expect(checkpoint.versions.slice(before.versions.length)).toMatchObject([
    { table_id: child.table, record_key: '["2026-10-01"]' },
  ]);
});

test('parked ordinary aggregate detects collection races and reload/cancel restores the current baseline', async () => {
  const f = setup('Race');
  const first = await f.start();
  const request = input(first);
  request.header = { TITLE: 'unsaved' };
  f.store.writeApplicationRecord(
    f.id,
    'Race_TASK_EDIT',
    'create',
    {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: '3', LABEL: 'other editor' },
    },
    'other',
  );
  const conflict = await f.send(first, request);
  expect(dialog(conflict).message).toContain('別の画面');
  expect(dialog(conflict).input!.header.TITLE).toBe('unsaved');
  const reloaded = await f.store.replyExecution(
    f.id,
    conflict.id,
    { stepId: conflict.pending!.stepId, cancel: false, action: 'aggregateReload', values: {} },
    'owner',
  );
  expect(dialog(reloaded).snapshot.rows).toHaveLength(3);
  expect(dialog(reloaded).input).toBeUndefined();
  const before = f.raw();
  const cancelled = await f.store.replyExecution(
    f.id,
    reloaded.id,
    { stepId: reloaded.pending!.stepId, cancel: true, values: {} },
    'owner',
  );
  expect(cancelled.status, cancelled.error).toBe('completed');
  expect(cancelled.result!.RETURN_CODE).toBe('21');
  expect(f.raw()).toEqual(before);
});

test('source validation checks every current row before header AS and defers detail AS until the clean boundary', async () => {
  const f = setup('Order');
  f.fn.scripts.push(
    {
      id: 'header-first',
      name: '',
      event: 'BU',
      phase: 'BR()',
      attributes: {},
      text: `instance.setVariant('order','H;');`,
    },
    {
      id: 'header-summary',
      name: '',
      event: 'BU',
      phase: 'AS()',
      attributes: {},
      text: `Order_PROJECT_TITLE.setWarning(instance.getVariant('order'));`,
    },
  );
  f.fn.details[0]!.scripts.push(
    {
      id: 'row-check',
      name: '',
      event: 'BU',
      phase: 'BR()',
      attributes: {},
      text: `instance.setVariant('order',instance.getVariant('order')+'R'+Order_TASK_SEQ.value+';'); if(Order_TASK_LABEL.value==='bad') Order_TASK_LABEL.setError('row error');`,
    },
    {
      id: 'row-summary',
      name: '',
      event: 'BU',
      phase: 'AS()',
      attributes: {},
      text: `Order_TASK_COST.setWarning('detail AS ran');`,
    },
  );
  f.apply();
  const state = await f.start();
  const request = input(state);
  request.rows[0]!.values = { LABEL: 'bad' };
  const rejected = await f.send(state, request, 'check');
  expect(dialog(rejected).message).toContain('row error');
  expect(dialog(rejected).snapshot.header.fieldStates!['Order_PROJECT.TITLE']!.warning).toBe(
    'H;R1;R2;',
  );
  expect(
    dialog(rejected).snapshot.rows.every(
      (row) => row.fieldStates!['Order_TASK.COST']!.warning === '',
    ),
  ).toBe(true);
  request.rows[0]!.values = { LABEL: 'good' };
  const checked = await f.send(rejected, request, 'check');
  expect(
    dialog(checked).snapshot.rows.every(
      (row) => row.fieldStates!['Order_TASK.COST']!.warning === 'detail AS ran',
    ),
  ).toBe(true);
  await f.store.cancelExecution(f.id, checked.id, 'owner');
});

test('post-summary composite unique checks reject collisions and permit replacement of a removed detail; sync CHECK leaves rows/audit/revisions unchanged', () => {
  const f = setup('Unique');
  f.document.tables[1]!.keys.push({ type: 'SK', fields: ['YEAR', 'OWNER', 'LABEL'] });
  f.fn.details[0]!.scripts.push({
    id: 'collision',
    name: '',
    event: 'BC',
    phase: 'AS()',
    attributes: {},
    text: `if(Unique_TASK_LABEL.value==='collision one' || Unique_TASK_LABEL.value==='collision two') Unique_TASK_LABEL.value='collision';`,
  });
  const rev = f.apply();
  const snapshot = f.store.applicationAggregate(f.id, f.fn.id, { TENANT: '2026', CODE: 'A' });
  const request: AggregateWrite = {
    definitionRevision: rev,
    key: snapshot.header.key,
    revision: snapshot.revision,
    header: {},
    rows: snapshot.rows.map((row) => ({
      operation: 'update',
      key: row.key,
      revision: row.revision,
      values: {},
    })),
  };
  request.rows.push(
    { operation: 'create', values: { SEQ: '3', LABEL: 'collision one' } },
    { operation: 'create', values: { SEQ: '4', LABEL: 'collision two' } },
  );
  const before = f.raw();
  expect(() => f.store.writeApplicationAggregate(f.id, f.fn.id, request, undefined, true)).toThrow(
    '重複',
  );
  expect(f.raw()).toEqual(before);
  request.rows.splice(2);
  request.rows[1]!.operation = 'delete';
  request.rows.push({ operation: 'create', values: { SEQ: '3', LABEL: 'before 2' } });
  expect(f.store.writeApplicationAggregate(f.id, f.fn.id, request, undefined, true)).toEqual({
    checked: true,
  });
  expect(f.raw()).toEqual(before);
  expect(f.store.writeApplicationAggregate(f.id, f.fn.id, request).updated).toBe(true);
  expect(f.raw().rows.map((row) => String(row.SEQ))).toEqual(['1', '3']);
});

test('evaluated reference predicate membership is guarded without replaying read rules', () => {
  const f = setup('Predicate');
  const tasks = f.document.tables[1]!;
  tasks.fields.push({ ...newField('LOOKUP', '分類日'), type: 'DATE', size: 10 });
  tasks.references.push({
    id: 'lookup',
    alias: 'lookup',
    target: f.document.tables[2]!.id,
    fields: ['LOOKUP'],
    targetFields: ['DAY'],
    displayFields: ['TEXT'],
    enforce: false,
    attributes: {},
  });
  const field = { source: tasks.id + '.LOOKUP', caption: '', options: '', visible: true };
  f.document.functions.find((fn) => fn.id === 'Predicate_TASK_EDIT')!.fields.push(field);
  f.fn.details[0]!.columns.push(field, {
    source: 'lookup.TEXT',
    caption: '',
    options: '',
    visible: true,
  });
  f.fn.details[0]!.filters = [
    { source: 'lookup.TEXT', caption: '', options: 'EQ,VALUE(visible)', visible: true },
  ];
  const rev = f.apply();
  for (const seq of ['1', '2']) {
    const day = '2026-10-0' + seq;
    f.store.writeApplicationRecord(f.id, 'Predicate_NOTE_EDIT', 'create', {
      definitionRevision: rev,
      values: { DAY: day, REF: 'A', TEXT: seq === '1' ? 'visible' : 'hidden' },
    });
    const row = f.store.applicationRecord(f.id, 'Predicate_TASK_EDIT', {
      YEAR: '2026',
      OWNER: 'A',
      SEQ: seq,
    });
    f.store.writeApplicationRecord(f.id, 'Predicate_TASK_EDIT', 'update', {
      definitionRevision: rev,
      key: row.key,
      revision: row.revision,
      values: { LOOKUP: day },
    });
  }
  const offered = f.store.applicationAggregate(f.id, f.fn.id, { TENANT: '2026', CODE: 'A' });
  expect(offered.rows.map((row) => row.key.SEQ)).toEqual(['1']);
  const note = f.store.applicationRecord(f.id, 'Predicate_NOTE_EDIT', { DAY: '2026-10-02' });
  f.store.writeApplicationRecord(f.id, 'Predicate_NOTE_EDIT', 'update', {
    definitionRevision: rev,
    key: note.key,
    revision: note.revision,
    values: { TEXT: 'visible' },
  });
  const request: AggregateWrite = {
    definitionRevision: rev,
    key: offered.header.key,
    revision: offered.revision,
    header: {},
    rows: offered.rows.map((row) => ({
      operation: 'update',
      key: row.key,
      revision: row.revision,
      values: {},
    })),
  };
  expect(() => f.store.writeApplicationAggregate(f.id, f.fn.id, request)).toThrow('別の画面');
  const fresh = f.store.applicationAggregate(f.id, f.fn.id, offered.header.key);
  expect(fresh.rows).toHaveLength(2);
});

test('shared CHECK rolls back rule business/session effects and a successful save publishes them exactly once', async () => {
  const f = setup('Effects');
  f.fn.scripts.push({
    id: 'effect',
    name: '',
    event: 'BU',
    phase: 'AR()',
    attributes: {},
    text: `
    if(Effects_PROJECT_TITLE.value==='saved') { session.setAttribute('AggregateSaved','yes');
    var op=instance.createTableOperator('Insert','Effects_NOTE'); op.addValue('DAY','2026-10-01'); op.addValue('REF','A'); op.addValue('TEXT','side effect'); op.execute(); }`,
  });
  f.apply();
  const state = await f.start();
  const request = input(state);
  request.header = { TITLE: 'saved' };
  const before = f.raw();
  const checked = await f.send(state, request, 'check');
  expect(dialog(checked).message).toContain('まだ保存していません');
  expect(f.raw()).toEqual(before);
  expect(
    f.store.activeApplication(f.id, 'owner').session.attributes.AggregateSaved,
  ).toBeUndefined();
  const saved = await f.send(checked, request);
  expect(saved.status, saved.error).toBe('completed');
  expect(f.store.activeApplication(f.id, 'owner').session.attributes.AggregateSaved).toBe('yes');
  expect(
    f.store.applicationRecord(f.id, 'Effects_NOTE_EDIT', { DAY: '2026-10-01' }).values[
      'Effects_NOTE.TEXT'
    ],
  ).toBe('side effect');
});

test('the same aggregate engine edits a heterogeneous date-key detail and enforces length/type/link/PK constraints', async () => {
  const f = setup('DateSchema');
  const notes = f.document.tables[2]!;
  f.fn.details = [
    {
      ...newDetail('notes', f.document.tables[0]!, notes),
      headerFields: ['CODE'],
      keyFields: ['REF', 'DAY'],
    },
  ];
  const rev = f.apply();
  f.store.writeApplicationRecord(f.id, 'DateSchema_NOTE_EDIT', 'create', {
    definitionRevision: rev,
    values: { DAY: '2026-10-01', REF: 'A', TEXT: 'before' },
  });
  const state = await f.start();
  const request = input(state);
  request.rows[0]!.values = { TEXT: 'after' };
  request.rows.push({ operation: 'create', values: { DAY: 'not-a-date', TEXT: 'new' } });
  const invalidType = await f.send(state, request, 'check');
  expect(dialog(invalidType).message).toMatch(/型|形式/);
  request.rows[1]!.values = { DAY: '2026-10-02', TEXT: 'x'.repeat(501) };
  const invalidLength = await f.send(invalidType, request, 'check');
  expect(dialog(invalidLength).message).toMatch(/桁|長|文字/);
  request.rows[1]!.values = { DAY: '2026-10-02', REF: 'B', TEXT: 'new' };
  const invalidLink = await f.send(invalidLength, request, 'check');
  expect(dialog(invalidLink).message).toMatch(/見出し|対応/);
  request.rows[1]!.values = { DAY: '2026-10-02', TEXT: 'new' };
  request.rows[0]!.values = { DAY: '2026-10-03' };
  const invalidKey = await f.send(invalidLink, request, 'check');
  expect(dialog(invalidKey).message).toMatch(/変更できない|主キー/);
  request.rows[0]!.values = { TEXT: 'after' };
  const saved = await f.send(invalidKey, request);
  expect(saved.status, saved.error).toBe('completed');
  expect(
    f.store.applicationRecord(f.id, 'DateSchema_NOTE_EDIT', { DAY: '2026-10-01' }).values[
      'DateSchema_NOTE.TEXT'
    ],
  ).toBe('after');
  expect(
    f.store.applicationRecord(f.id, 'DateSchema_NOTE_EDIT', { DAY: '2026-10-02' }).values[
      'DateSchema_NOTE.REF'
    ],
  ).toBe('A');
});

test('the compatibility row-preview adapter never commits BC business/session effects before the atomic save', () => {
  const f = setup('PreviewEffects');
  f.fn.details[0]!.scripts.push({
    id: 'preview-effect',
    name: '',
    event: 'BC',
    phase: 'AR()',
    attributes: {},
    text: `session.setAttribute('PreviewEffect','saved'); var op=instance.createTableOperator('Insert','PreviewEffects_NOTE'); op.addValue('DAY','2026-10-03'); op.addValue('REF','A'); op.addValue('TEXT','BC effect'); op.execute();`,
  });
  const rev = f.apply();
  const snapshot = f.store.applicationAggregate(
    f.id,
    f.fn.id,
    { TENANT: '2026', CODE: 'A' },
    'owner',
  );
  const before = f.raw();
  const rowId = randomUUID();
  f.store.previewAggregateRow(
    f.id,
    f.fn.id,
    {
      key: snapshot.header.key,
      revision: snapshot.revision,
      rowId,
      version: 1,
      values: { SEQ: '3', LABEL: 'new' },
    },
    'owner',
  );
  expect(f.raw()).toEqual(before);
  expect(f.store.activeApplication(f.id, 'owner').session.attributes.PreviewEffect).toBeUndefined();
  const request: AggregateWrite = {
    key: snapshot.header.key,
    revision: snapshot.revision,
    definitionRevision: rev,
    header: {},
    rows: [
      ...snapshot.rows.map((row) => ({
        operation: 'update' as const,
        key: row.key,
        revision: row.revision,
        values: {},
      })),
      { operation: 'create', rowId, values: { SEQ: '3', LABEL: 'new' } },
    ],
  };
  expect(f.store.writeApplicationAggregate(f.id, f.fn.id, request, 'owner', true)).toEqual({
    checked: true,
  });
  expect(f.raw()).toEqual(before);
  expect(f.store.writeApplicationAggregate(f.id, f.fn.id, request, 'owner').updated).toBe(true);
  expect(f.raw().notes).toHaveLength(1);
  expect(f.store.activeApplication(f.id, 'owner').session.attributes.PreviewEffect).toBe('saved');
});

test('a parked aggregate cannot overwrite concurrent session attributes; cancel preserves them and reload rebases before saving', async () => {
  for (const action of ['cancel', 'reload']) {
    const f = setup('SessionRace');
    f.document.tables[2]!.scripts.push({
      id: 'external',
      name: '',
      event: 'AC',
      phase: '',
      attributes: {},
      text: `session.setAttribute('External','yes');`,
    });
    f.fn.scripts.push({
      id: 'own',
      name: '',
      event: 'BU',
      phase: 'AR()',
      attributes: {},
      text: `if(SessionRace_PROJECT_TITLE.value==='saved') session.setAttribute('AggregateSaved','yes');`,
    });
    const rev = f.apply();
    const first = await f.start();
    f.store.writeApplicationRecord(
      f.id,
      'SessionRace_NOTE_EDIT',
      'create',
      { definitionRevision: rev, values: { DAY: '2026-10-01', REF: 'A', TEXT: 'concurrent' } },
      'owner',
    );
    const request = input(first);
    request.header = { TITLE: 'saved' };
    const conflict = await f.send(first, request);
    expect(dialog(conflict).message).toContain('セッション');
    expect(f.raw().header[0]!.TITLE).toBe('before');
    if (action === 'cancel') {
      await f.store.cancelExecution(f.id, conflict.id, 'owner');
      expect(f.store.activeApplication(f.id, 'owner').session.attributes).toMatchObject({
        External: 'yes',
      });
      expect(
        f.store.activeApplication(f.id, 'owner').session.attributes.AggregateSaved,
      ).toBeUndefined();
    } else {
      const reloaded = await f.store.replyExecution(
        f.id,
        conflict.id,
        { stepId: conflict.pending!.stepId, cancel: false, action: 'aggregateReload', values: {} },
        'owner',
      );
      const corrected = input(reloaded);
      corrected.header = { TITLE: 'saved' };
      const saved = await f.send(reloaded, corrected);
      expect(saved.status, saved.error).toBe('completed');
      expect(f.store.activeApplication(f.id, 'owner').session.attributes).toMatchObject({
        External: 'yes',
        AggregateSaved: 'yes',
      });
    }
  }
});
