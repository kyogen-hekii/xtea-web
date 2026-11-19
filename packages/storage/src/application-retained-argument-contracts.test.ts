import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BatchDialog, ExecutionReply, ExecutionState, ScriptParameters } from '@xtea/model';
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
