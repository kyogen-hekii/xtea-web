import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newField,
  type BatchDialog,
  type ExecutionReply,
  type ExecutionState,
  type ScriptParameters,
} from '@xtea/model';
import { physicalTable, quoteIdentifier } from './application-store';
import { openDatabase } from './sqlite';
import { retainedArgumentsFixture } from '../../../tests/fixtures/retained-arguments';
import { headerRule } from '../../../tests/fixtures/header-execution';
import { ProjectStore } from './index';

async function setup(configure?: (m: ReturnType<typeof retainedArgumentsFixture>) => void) {
  const m = retainedArgumentsFixture();
  configure?.(m);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-retained-arguments-')));
  const id = store.create({ name: 'retained contracts' }).id;
  store.saveApplication(id, 0, m.definition);
  store.applyApplication(id, 1, m.document.id);
  const start = (functionId: string, parameters: ScriptParameters = {}) =>
    store.startExecution(
      id,
      functionId,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  expect((await start(m.seed.id)).status).toBe('completed');
  store.writeApplicationRecord(id, m.headerEdit.id, 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'parent' },
  });
  const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  const query = (state: ExecutionState) =>
    reply(state, {
      action: 'batchQuery',
      query: { search: '', offset: 0, direction: 'asc', filters: '{}', refresh: randomUUID() },
    });
  const durable = () =>
    store.applicationRecord(id, m.headerEdit.id, { TENANT: '2026', CODE: 'A' }, 'owner');
  return { ...m, store, id, start, reply, query, durable };
}

for (const type of ['XF110', 'XF310'] as const)
  test(`${type} nested shared arguments, adopted zero/empty/null return and deletion survive recovery and replay`, async () => {
    const f = await setup();
    const before = f.durable();
    const root = type === 'XF110' ? f.root : f.aggregateRoot;
    let state = await f.start(root.id, {
      TENANT: 2026,
      CODE: 'A',
      INITIAL_MESSAGE: 'start message',
      INSTANCE_MODE: 'not-a-panel-mode',
      DISABLED_BUTTON_LIST: '8',
      DISABLED_TAB_LIST: '2',
      OBJECT: { value: 1 },
      REMOVE_ME: 'remove',
      ZERO: 0,
      EMPTY: '',
      NULL_VALUE: null,
    });
    expect(state.status, state.error).toBe('waiting');
    if (type === 'XF110') state = await f.query(state);
    expect(state.pending!.dialog.message).toBe(type === 'XF310' ? 'read supplied message' : '');
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
    const result = await f.reply(state, { cancel: true });
    expect(result.status, result.error).toBe('completed');
    expect(result.result).toEqual({
      RETURN_CODE: 0,
      RETURN_MESSAGE: '',
      ZERO: 0,
      EMPTY: '',
      NULL_VALUE: null,
      PARENT_STATE: 'retained',
      ARG_HAS_MESSAGE: type === 'XF110',
      ARG_MESSAGE: type === 'XF110' ? 'read supplied message' : null,
    });
    expect(result.commits).toBe(0);
    expect(await f.reply(state, { cancel: true })).toEqual(result);
    expect(f.durable()).toEqual(before);
  });

for (const type of ['XF110', 'XF310'] as const)
  for (const message of [null, '', 'initial'] as const)
    test(`${type} consumes ${JSON.stringify(message)} only from arguments and retains reserved return copies`, async () => {
      const f = await setup((m) => {
        m.batch.scripts = [];
        m.aggregate.scripts = [];
      });
      const fn = type === 'XF110' ? f.batch : f.aggregate;
      const parms = {
        TENANT: 2026,
        CODE: 'A',
        INITIAL_MESSAGE: message,
        INSTANCE_MODE: '',
        DISABLED_BUTTON_LIST: null,
        DISABLED_TAB_LIST: '',
        ZERO: 0,
        EMPTY: '',
        NULL_VALUE: null,
      };
      let state = await f.start(fn.id, structuredClone(parms));
      expect(state.status, state.error).toBe('waiting');
      expect(state.pending!.dialog.message).toBe(message ?? '');
      if (type === 'XF110') state = await f.query(state);
      const result = await f.reply(state, { cancel: true });
      expect(result.status, result.error).toBe('completed');
      expect(result.result).toEqual({ ...parms, RETURN_CODE: '21' });
      expect(result.commits).toBe(0);
    });

test('XF110 seeds the first list VM after a pre-search self-addressed filter prompt', async () => {
  const source = 'category.NAME';
  const f = await setup((m) => {
    delete m.batch.attributes.InitialListing;
    const filter = m.batch.filters.find((field) => field.source === source)!;
    filter.options = `PROMPT_CALL(${m.child.id}),PROMPT_CALL_TO_GET(VALUE),PROMPT_CALL_TO_GET_TO(${source})`;
    m.child.scripts = [
      headerRule(`instance.returnMap.put('RETURN_TO','${m.batch.id}');`, 'execute'),
    ];
    m.batch.scripts = [
      headerRule(
        `
      if(instance.parmMap.get('RETURN_TO')!=='prior' || instance.returnMap.containsKey('RETURN_TO'))
        throw Error('first list VM revived consumed return routing');
      if(instance.parmMap.containsKey('INITIAL_MESSAGE') || instance.returnMap.get('INITIAL_MESSAGE')!=='first')
        throw Error('first list VM lost the original return message');
      instance.returnMap.put('FIRST_SEARCH_RAN',true);
    `,
        'AR',
      ),
    ];
    m.batch.scripts[0]!.phase = 'AR()';
  });
  try {
    let state = await f.start(f.batch.id, { RETURN_TO: 'prior', INITIAL_MESSAGE: 'first' });
    const opening = state.pending?.dialog as BatchDialog;
    expect(opening?.kind).toBe('batch');
    expect(opening.page).toBeUndefined();
    state = await f.reply(state, { action: 'batchPrompt', source });
    const prompted = state.pending?.dialog as BatchDialog;
    expect(prompted?.kind).toBe('batch');
    expect(prompted.page).toBeUndefined();
    state = await f.query(state);
    expect(
      (state.pending?.dialog as BatchDialog | undefined)?.page?.records.length,
    ).toBeGreaterThan(0);
    const result = await f.reply(state, { cancel: true });
    expect(result.status, result.error).toBe('completed');
    expect(result.result).toEqual({
      INITIAL_MESSAGE: 'first',
      RETURN_CODE: '21',
      FIRST_SEARCH_RAN: true,
    });
  } finally {
    await f.store.closeExecutions();
  }
});

test.each(['direct', 'instance', 'session'] as const)(
  'RV-08 %s XF200 displays a SQL diagnostic and consumes only the argument key',
  async (api) => {
    const f = await setup((m) => {
      const table = m.document.tables.find((table) => table.id === m.headerEdit.table)!;
      table.fields.push({ ...newField('AMOUNT', 'Amount'), type: 'DECIMAL', size: 12, scale: 2 });
      const diagnostic = `const ev=instance.createTableEvaluator('${table.id}');
        ev.addKeyValue('AMOUNT >','0.1'); const sql=ev.getSQLToSelect();`;
      m.headerEdit.scripts.push(
        headerRule(
          `
        const p=instance.parmMap,r=instance.returnMap;
        if(p.get('CHECK_DIAGNOSTIC')) {
          ${api === 'direct' ? `${diagnostic}p.put('INITIAL_MESSAGE',sql);r.put('INITIAL_MESSAGE',String(sql));` : "if(typeof p.get('INITIAL_MESSAGE')!=='string') throw Error('Expected display argument');"}
          if(typeof r.get('INITIAL_MESSAGE')!=='string') throw Error('Expected display copy');
          if(p.get('TRY_COPY')) instance.createTableOperator(r.get('INITIAL_MESSAGE')).execute();
          if(p.get('TRY_GETTER')) Object.defineProperty(p.data,'INITIAL_MESSAGE',{
            enumerable:false,configurable:true,get(){throw Error('Guest getter ran');},set:undefined,
          });
        }
      `,
          'AR',
        ),
      );
      m.root.scripts = [
        headerRule(
          `
        ${diagnostic}
        const p=instance.parmMap;p.put('INITIAL_MESSAGE',sql);p.put('KEEP_SQL',sql);
        ${api === 'session' ? `const result=session.executeFunction('${m.headerEdit.id}',p);` : `instance.callFunction('${m.headerEdit.id}'); const result=instance.returnMap;`}
        if(p.containsKey('INITIAL_MESSAGE') || result.get('INITIAL_MESSAGE')!==String(sql)) throw Error('Wrong message ownership');
        if(p.get('KEEP_SQL')!==sql || instance.createTableOperator(p.get('KEEP_SQL')).execute()!==0) throw Error('Lost issuing replay');
        instance.returnMap.put('INITIAL_MESSAGE',result.get('INITIAL_MESSAGE'));
        instance.returnMap.put('REPLAY_CHECKED',true);
      `,
          'execute',
        ),
      ];
    });
    try {
      const owner = api === 'direct' ? f.headerEdit.id : f.root.id;
      const keys = { TENANT: '2026', CODE: 'A', INSTANCE_MODE: 'INQ', CHECK_DIAGNOSTIC: true };
      const before = f.durable();
      const state = await f.start(owner, keys);
      expect(state.pending?.dialog.kind, state.error).toBe('record');
      const message = state.pending!.dialog.message;
      expect(message).toContain('xtea_number_key');
      expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
      const done = await f.reply(state, { cancel: true });
      expect(done.status, done.error).toBe('completed');
      expect(done.result?.INITIAL_MESSAGE).toBe(message);
      if (api !== 'direct') expect(done.result?.REPLAY_CHECKED).toBe(true);
      const copied = await f.start(owner, { ...keys, TRY_COPY: true });
      expect(copied).toMatchObject({
        status: 'failed',
        commits: 0,
        error: expect.stringContaining('xtea_number_key'),
      });
      const getter = await f.start(owner, { ...keys, TRY_GETTER: true });
      expect(getter).toMatchObject({
        status: 'failed',
        commits: 0,
        error: expect.stringContaining('INITIAL_MESSAGE accessor'),
      });
      expect(getter.error).not.toContain('Guest getter ran');
      expect(f.durable()).toEqual(before);
    } finally {
      await f.store.closeExecutions();
    }
  },
);

test.each([
  ['XF110', 'instance', 1, false, undefined],
  ['XF110', 'session', 1, false, 'business'],
  ['XF110', 'instance', 2, false, ''],
  ['XF110', 'session', 2, false, null],
  ['XF110', 'instance', 2, true, undefined],
  ['XF100', 'instance', 1, false, 'business'],
  ['XF100', 'session', 2, false, undefined],
] as const)(
  '%s %s search %i error returns current Map or refuses an unexportable Map (%s; message %s)',
  async (type, api, failingSearch, unexportable, businessMessage) => {
    const f = await setup((m) => {
      const table = m.document.tables.find((table) => table.id === m.headerEdit.table)!;
      table.fields.push({ ...newField('AMOUNT', 'Amount'), type: 'DECIMAL', size: 12, scale: 2 });
      const owner = type === 'XF100' ? m.list : m.batch;
      m.headerEdit.scripts.push(
        headerRule(
          `
      const p=instance.parmMap, ev=instance.createTableEvaluator('${table.id}');
      ev.addKeyValue('AMOUNT >','0.1'); const sql=ev.getSQLToSelect();
      for(const key of ['KEEP_SQL','REPLACE_SQL','DELETE_SQL']) p.put(key,sql);
      ${api === 'instance' ? `instance.callFunction('${owner.id}'); const result=instance.returnMap;` : `const result=session.executeFunction('${owner.id}',p);`}
      if(result.get('RETURN_CODE')!=='99' || result.get('READ_MARK')!=='current') throw Error('Expected current child Map with code 99');
      ${businessMessage === undefined ? "if(result.containsKey('RETURN_MESSAGE')) throw Error('Read exception created business message');" : `if(!result.containsKey('RETURN_MESSAGE') || result.get('RETURN_MESSAGE')!==${JSON.stringify(businessMessage)}) throw Error('Read exception replaced business message');`}
      if(p.containsKey('DELETE_SQL') || p.get('REPLACE_SQL')!==String(sql) || p.get('KEEP_SQL')!==sql) throw Error('Read failure returned stale arguments');
      if(instance.createTableOperator(p.get('KEEP_SQL')).execute()!==0) throw Error('Wrong diagnostic result');
      instance.returnMap.put('REPLAY_CHECKED',true);
    `,
          'AR',
        ),
      );
      const read = headerRule(
        `
      if(${m.table.id}_ID.getValue()===3) {
        const searches=(instance.getVariant('SEARCHES')||0)+1;
        instance.setVariant('SEARCHES',searches);
        if(searches===${failingSearch}) {
        const p=instance.parmMap;
        p.put('REPLACE_SQL',p.get('REPLACE_SQL')); p.remove('DELETE_SQL');
        instance.returnMap.put('READ_MARK','current');
        ${businessMessage === undefined ? '' : `instance.returnMap.put('RETURN_MESSAGE',${JSON.stringify(businessMessage)});`}
        const op=instance.createTableOperator('Update','${table.id}');
        op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.addValue('TITLE','pending');op.execute();
        ${unexportable ? "const cycle={};cycle.self=cycle;p.put('CYCLE',cycle);" : ''}
          throw Error('read failure after mutation');
        }
      }
    `,
        'AR',
      );
      read.phase = 'AR()';
      owner.scripts = [read];
    });
    const snapshot = () => {
      const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
      try {
        const table = quoteIdentifier(physicalTable(db, f.document.id, f.headerEdit.table));
        return [table, 'xtea_app_history', 'xtea_app_versions'].map((name) =>
          db.prepare('SELECT * FROM ' + name + ' ORDER BY rowid').all(),
        );
      } finally {
        db.close();
      }
    };
    try {
      const before = snapshot();
      let state = await f.start(f.headerEdit.id, { TENANT: 2026, CODE: 'A', INSTANCE_MODE: 'INQ' });
      for (let i = 0; i < failingSearch; i++) {
        expect(state.pending?.dialog.kind, state.error).toBe(
          type === 'XF100' ? 'selection' : 'batch',
        );
        state =
          type === 'XF110'
            ? await f.query(state)
            : await f.reply(state, {
                action: 'selectionQuery',
                query: { search: '', direction: 'asc', offset: 0, refresh: randomUUID() },
              });
      }
      if (unexportable) {
        expect(state).toMatchObject({
          status: 'failed',
          commits: 0,
          error: expect.stringContaining('Map value cannot be serialized (cycle)'),
        });
      } else {
        expect(state.pending?.dialog.kind, state.error).toBe('record');
        const done = await f.reply(state, { cancel: true });
        expect(done.status, done.error).toBe('completed');
        expect(done.result?.REPLAY_CHECKED).toBe(true);
        expect(done.logs.join('\n')).toContain('read failure after mutation');
        expect(done.commits).toBe(0);
      }
      expect(snapshot()).toEqual(before);
    } finally {
      await f.store.closeExecutions();
    }
  },
);

test.each([
  ['query', true],
  ['reply', true],
  ['reply', false],
] as const)(
  'XF100 %s refusal preserves live Maps through cancel (re-search=%s)',
  async (transport, reSearch) => {
    const f = await setup((m) => {
      const table = m.document.tables.find((item) => item.id === m.headerEdit.table)!;
      table.fields.push({ ...newField('AMOUNT', 'Amount'), type: 'DECIMAL', size: 12, scale: 2 });
      m.list.scripts = [
        headerRule(
          `
      const p=instance.parmMap,r=instance.returnMap;
      if(!instance.getVariant('FIRST')) {
        instance.setVariant('FIRST',true);p.remove('DELETE_SQL');p.put('REPLACE_SQL',p.get('REPLACE_SQL'));
        r.put('BUSINESS','kept');
        const ev=instance.createTableEvaluator('${table.id}');ev.addKeyValue('AMOUNT >','0.1');
        const own=ev.getSQLToSelect();r.put('LOCAL_SQL',own);instance.setVariant('LOCAL_SQL',own);
      } else {
        if(r.get('LOCAL_SQL')!==instance.getVariant('LOCAL_SQL') || !r.get('LOCAL_SQL').includes('xtea_number_key')) throw Error('Lost live return Map');
        instance.createTableOperator(r.get('LOCAL_SQL')).execute();
        p.remove('INITIAL_MESSAGE');r.put('RECOVERED',true);
      }
    `,
          'BR',
        ),
      ];
      m.list.scripts[0]!.phase = 'BR()';
      m.root.scripts = [
        headerRule(
          `
      const p=instance.parmMap,ev=instance.createTableEvaluator('${table.id}');ev.addKeyValue('AMOUNT >','0.1');
      const sql=ev.getSQLToSelect();for(const key of ['KEEP_SQL','REPLACE_SQL','DELETE_SQL'])p.put(key,sql);
      instance.callFunction('${m.list.id}');
      if(p.containsKey('DELETE_SQL') || p.get('REPLACE_SQL')!==String(sql) || p.get('KEEP_SQL')!==sql) throw Error('Lost caller argument slots');
      instance.createTableOperator(p.get('KEEP_SQL')).execute();
      instance.returnMap.put('REPLAY_CHECKED',true);
    `,
          'execute',
        ),
      ];
    });
    try {
      let state = await f.start(f.root.id, { INITIAL_MESSAGE: null });
      expect(state.pending?.dialog.kind).toBe('selection');
      const query = () => ({
        search: '',
        direction: 'asc' as const,
        offset: 0,
        refresh: randomUUID(),
      });
      if (transport === 'query') {
        expect(() =>
          f.store.queryExecution(f.id, state.id, state.pending!.stepId, query(), 'owner'),
        ).toThrow('non-null string for XF100');
        expect(
          f.store.queryExecution(f.id, state.id, state.pending!.stepId, query(), 'owner').records
            .length,
        ).toBeGreaterThan(0);
      } else {
        state = await f.reply(state, { action: 'selectionQuery', query: query() });
        expect(state.status, state.error).toBe('waiting');
        expect(state.pending?.dialog).toMatchObject({
          kind: 'selection',
          actionError: expect.stringContaining('non-null string for XF100'),
        });
        if (reSearch) {
          state = await f.reply(state, { action: 'selectionQuery', query: query() });
          expect(state.pending?.dialog).toMatchObject({
            kind: 'selection',
            actionError: '',
            page: { records: expect.any(Array) },
          });
        }
      }
      state = await f.reply(state, { cancel: true });
      expect(state.status, state.error).toBe('completed');
      expect(state.result).toMatchObject({
        BUSINESS: 'kept',
        REPLAY_CHECKED: true,
      });
      expect(state.result?.RECOVERED).toBe(reSearch ? true : undefined);
    } finally {
      await f.store.closeExecutions();
    }
  },
);

test('XF110 no editable filter retains INITIAL_MESSAGE even when its value is not a String', async () => {
  const f = await setup((m) => {
    m.batch.scripts = [];
    m.batch.filters = [];
  });
  const state = await f.start(f.batch.id, { INITIAL_MESSAGE: { ordinary: 0 } });
  expect(state.status, state.error).toBe('waiting');
  const result = await f.reply(state, { cancel: true });
  expect(result.result).toEqual({ INITIAL_MESSAGE: { ordinary: 0 }, RETURN_CODE: '21' });
});

for (const type of ['XF110', 'XF310'] as const)
  test(`${type} invalid consumed message is visible and rolls back nested pending rows/session`, async () => {
    const f = await setup((m) => {
      m.batch.scripts = [];
      m.aggregate.scripts = [];
      m.root.scripts = [
        headerRule(
          `
        session.setAttribute('pending','discard');
        var op=instance.createTableOperator('Update','${m.headerEdit.table}');
        op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.setValueOf('TITLE','pending');op.execute();
        instance.callFunction('${type === 'XF110' ? m.batch.id : m.aggregate.id}');
      `,
          'execute',
        ),
      ];
    });
    const before = f.durable();
    const result = await f.start(f.root.id, { TENANT: 2026, CODE: 'A', INITIAL_MESSAGE: 0 });
    expect(['failed', 'completed']).toContain(result.status);
    expect(result.error ?? result.result?.RETURN_MESSAGE ?? result.logs.join('\n')).toContain(
      'INITIAL_MESSAGE',
    );
    expect(result.commits).toBe(0);
    expect(f.durable()).toEqual(before);
    expect(f.store.activeApplication(f.id, 'owner').session.attributes.pending).toBe('discard');
  });

for (const code of ['missing', 'null', 'object'] as const)
  test(`XF310 does not repair ${code} RETURN_CODE on close or commit caller writes`, async () => {
    const f = await setup((m) => {
      m.aggregate.scripts = [
        headerRule(
          `
        var op=instance.createTableOperator('Update','${m.headerEdit.table}');op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.setValueOf('TITLE','pending');op.execute();
        ${code === 'missing' ? "instance.returnMap.remove('RETURN_CODE');" : `instance.returnMap.put('RETURN_CODE',${code === 'null' ? 'null' : '{}'});`}
      `,
          'AR',
        ),
      ];
    });
    const before = f.durable();
    const state = await f.start(f.aggregate.id, { TENANT: 2026, CODE: 'A' });
    expect(state.status, state.error).toBe('waiting');
    const result = await f.reply(state, { cancel: true });
    expect(result.status).toBe('failed');
    expect(result.error).toContain('RETURN_CODE');
    expect(result.commits).toBe(0);
    expect(await f.reply(state, { cancel: true })).toEqual(result);
    expect(f.durable()).toEqual(before);
  });

test('XF110 native UPDATE returns 20 and its count message without adopting batch follow-up results', async () => {
  const f = await setup((m) => {
    m.batch.scripts = [];
  });
  let state = await f.start(f.batch.id, {
    INITIAL_MESSAGE: null,
    ZERO: 0,
    EMPTY: '',
    NULL_VALUE: null,
  });
  state = await f.query(state);
  let d = state.pending!.dialog as BatchDialog;
  const row = d.page!.records[0]!;
  state = await f.reply(state, {
    action: 'batchButton',
    source: d.buttons.find((b) => b.action === 'NEXT')!.id,
    selections: [{ key: row.key, revision: row.revision }],
  });
  d = state.pending!.dialog as BatchDialog;
  const result = await f.reply(state, {
    action: 'batchButton',
    source: d.buttons.find((b) => b.action === 'UPDATE')!.id,
  });
  expect(result.status, result.error).toBe('completed');
  expect(result.result).toMatchObject({
    RETURN_CODE: '20',
    INITIAL_MESSAGE: null,
    ZERO: 0,
    EMPTY: '',
    NULL_VALUE: null,
  });
  expect(result.result?.RETURN_MESSAGE).toContain('1件');
  expect(result.commits).toBe(1);
});

for (const code of ['00', '10', '01', '99'])
  test(`retained CALL_TO_ADD code ${code} isolates mapped child arguments and returns`, async () => {
    const f = await setup((m) => {
      m.aggregate.scripts = [];
      const detail = m.document.tables.find((t) => t.id === m.aggregate.details[0]!.table)!;
      m.aggregate.buttons.push({
        caption: 'Mapped child',
        action: `CALL_TO_ADD(${m.child.id}) PUT_FROM(${m.aggregate.table}.TITLE) PUT_TO(TITLE) GET_FROM(SEQ;LABEL;COST) GET_TO(${detail.id}.SEQ;${detail.id}.LABEL;${detail.id}.COST)`,
      });
      m.child.scripts[0]!.text = `
        if(instance.parmMap.size()!==2 || instance.parmMap.get('TITLE')!=='draft title' || instance.parmMap.get('RETURN_TO')!=='${m.aggregate.id}') throw Error('mapped arguments');
        instance.parmMap.clear();instance.parmMap.put('LEAK',true);
        instance.returnMap.put('RETURN_CODE','${code}');instance.returnMap.put('SEQ','1<ListSeparator>2');instance.returnMap.put('LABEL','constant');instance.returnMap.put('COST',0);instance.returnMap.put('RETURN_MESSAGE','child only');
      `;
    });
    const before = f.durable();
    const state = await f.start(f.aggregate.id, {
      TENANT: 2026,
      CODE: 'A',
      INITIAL_MESSAGE: '',
      ZERO: 0,
      EMPTY: '',
      NULL_VALUE: null,
    });
    expect(state.status, state.error).toBe('waiting');
    if (state.pending!.dialog.kind !== 'aggregate') throw Error('aggregate expected');
    const snapshot = state.pending!.dialog.snapshot;
    const request: Partial<ExecutionReply> = {
      action: 'aggregateAddition',
      aggregateAddition: {
        action: 'call',
        key: snapshot.header.key,
        revision: snapshot.revision,
        button: 2,
        draft: { header: { TITLE: 'draft title' }, rows: [] },
      },
    };
    const called = await f.reply(state, request);
    expect(called.status, called.error).toBe('waiting');
    expect(called.pending!.dialog.kind).toBe('aggregate');
    if (called.pending!.dialog.kind !== 'aggregate') throw Error('aggregate expected');
    const input = called.pending!.dialog.input!;
    expect(input.header.TITLE).toBe('draft title');
    expect(input.rows).toHaveLength(['00', '10'].includes(code) ? 2 : 0);
    for (const row of input.rows)
      expect(row.values).toMatchObject({ LABEL: 'constant', COST: '0.00' });
    expect(await f.reply(state, request)).toEqual(called);
    const done = await f.reply(called, { cancel: true });
    expect(done.status, done.error).toBe('completed');
    expect(done.result).toEqual({
      TENANT: 2026,
      CODE: 'A',
      INITIAL_MESSAGE: '',
      ZERO: 0,
      EMPTY: '',
      NULL_VALUE: null,
      RETURN_CODE: '21',
    });
    expect(done.commits).toBe(0);
    expect(f.durable()).toEqual(before);
  });

for (const via of ['instance', 'session'] as const)
  for (const type of ['XF110', 'XF310'] as const)
    test(`RV11 ordinary-script ${type} search/read and close preserves Date aliases via ${via}`, async () => {
      const f = await setup((m) => {
        const owner = type === 'XF110' ? m.batch : m.aggregate;
        const root = type === 'XF110' ? m.root : m.aggregateRoot;
        owner.scripts = [
          headerRule(
            `
          var p=instance.parmMap, r=instance.returnMap;
          if(p.get('DATE')!==r.get('DATE') || !Object.is(p.get('ZERO'),-0) || !Object.is(r.get('ZERO'),-0)) throw Error('initial shallow copy');
          r.put('READ',true);
        `,
            'AR',
          ),
        ];
        owner.scripts[0]!.phase = 'AR()';
        root.scripts = [
          headerRule(
            `
          var p=instance.parmMap, member={n:-0}, date=new Date(42); date.member=member;
          p.put('DATE',date);p.put('MEMBER',member);p.put('ZERO',-0);
          ${via === 'instance' ? `instance.callFunction('${owner.id}');var r=instance.returnMap;` : `var r=session.executeFunction('${owner.id}',p);`}
          if(instance.parmMap!==p || p.containsKey('INITIAL_MESSAGE') || r.get('INITIAL_MESSAGE')!=='initial' || r.get('READ')!==true) throw Error('owned keys/read');
          for(var map of [p,r]) if(map.get('DATE')!==date || map.get('MEMBER')!==member || !Object.is(map.get('ZERO'),-0)) throw Error('owner Map identity or signed zero');
          if(date.getTime()!==42 || date.member!==member || !Object.is(member.n,-0)) throw Error('owner Date state');
          instance.returnMap.put('MATCH',true);
        `,
            'execute',
          ),
        ];
      });
      try {
        let state = await f.start(type === 'XF110' ? f.root.id : f.aggregateRoot.id, {
          TENANT: 2026,
          CODE: 'A',
          INITIAL_MESSAGE: 'initial',
        });
        expect(state.pending?.dialog, state.error).toMatchObject({
          kind: type === 'XF110' ? 'batch' : 'aggregate',
        });
        if (type === 'XF110') state = await f.query(state);
        const done = await f.reply(state, { cancel: true });
        expect(done.status, done.error ?? done.logs.join('\n')).toBe('completed');
        expect(done.result, done.logs.join('\n')).toMatchObject({ MATCH: true });
      } finally {
        await f.store.closeExecutions();
      }
    });
