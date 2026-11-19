import { expect, test } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  headerRestrictions,
  newField,
  newFunction,
  headerButtons,
  headerCallTarget,
  headerRowCall,
  javaDoubleString,
  executeQuerySchema,
  type ExecuteQuery,
  type ExecutionState,
  type ExecutionReply,
  type ModelDetail,
} from '@xtea/model';
import { headerExecutionFixture, headerRule } from '../../../tests/fixtures/header-execution';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { HeaderInvocation } from './application-runtime';
import { bindSession, newRuntimeSession } from './application-session';

function setup(
  change?: (model: ReturnType<typeof headerExecutionFixture>) => void,
  prefix = 'HeaderTest',
) {
  const model = headerExecutionFixture(prefix);
  change?.(model);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-header-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  store.writeApplicationRecord(id, model.edit.id, 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'before' },
  });
  const start = (parameters: Record<string, unknown> = {}, functionId = model.header.id) =>
    store.startExecution(
      id,
      functionId,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { TENANT: 2026, CODE: 'A', ...parameters },
      },
      'owner',
    );
  const reply = (
    state: ExecutionState,
    input: Omit<Partial<ExecutionReply>, 'query'> & { query?: ExecuteQuery },
  ) =>
    store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        ...input,
        query: input.query ? executeQuerySchema.parse(input.query) : undefined,
      },
      'owner',
    );
  const snapshot = () => store.applicationList(id, prefix + '_LIST', {}, 'owner').records;
  return { ...model, store, id, start, reply, snapshot };
}
function dialog(state: ExecutionState) {
  expect(state.status, state.error).toBe('waiting');
  if (state.pending?.dialog.kind !== 'header') throw new Error('Expected header');
  return state.pending.dialog;
}
test('retained XF300 prompt exchanges 10 and NULL, preserves tab and rejects replay, forged/locked fields', async () => {
  const f = setup((m) => {
    const lookup = newFunction(m.document.id + '_LOOKUP', m.table, 'XF100');
    lookup.attributes.ParmType = 'COLUMNS';
    lookup.filters = [
      { source: m.table.id + '.TENANT', caption: '年度', visible: true, options: 'NON_EDITABLE' },
    ];
    lookup.buttons.push(
      { caption: '複数を返信', action: 'RETURN_ROWS' },
      { caption: '空値', action: 'NULL' },
    );
    m.document.functions.push(lookup);
    m.header.details[0]!.filters = [
      {
        source: m.rows.id + '.YEAR',
        caption: '年度',
        visible: false,
        options: 'HIDDEN,VALUE(2026)',
      },
      {
        source: m.rows.id + '.LABEL',
        caption: '作業名',
        visible: true,
        options: `PROMPT_CALL(${lookup.id}),PROMPT_CALL_TO_PUT(${m.rows.id}.YEAR),PROMPT_CALL_TO_PUT_TO(${m.table.id}.TENANT),PROMPT_CALL_TO_GET(${m.table.id}.CODE),PROMPT_CALL_TO_GET_TO(${m.rows.id}.LABEL)`,
      },
    ];
  });
  let state = await f.start();
  state = await f.reply(state, {
    action: 'headerQuery',
    query: { filters: '{"0":"2026","1":""}' },
  });
  const initial = dialog(state);
  const offeredPage = initial.page;
  const source = f.rows.id + '.LABEL';
  expect(() =>
    f.reply(state, { action: 'headerQuery', query: { filters: '{"0":"2027"}' } }),
  ).toThrow('変更できない');
  const input = { action: 'headerPrompt' as const, source, values: { '0': '2026', '1': '' } };
  expect(() => f.reply(state, { ...input, source: f.rows.id + '.YEAR' })).toThrow('呼び出せません');
  expect(() => f.reply(state, { ...input, values: { '0': '2027', '1': '' } })).toThrow(
    '変更できない',
  );
  expect(() => f.reply(state, { ...input, values: { '2': 'forged' } })).toThrow('不正');
  const parentStep = state.pending!.stepId;
  state = await f.reply(state, input);
  expect(state.pending?.dialog.kind).toBe('selection');
  expect(() =>
    f.store.replyExecution(
      f.id,
      state.id,
      {
        stepId: parentStep,
        cancel: false,
        action: 'headerPrompt',
        source,
        values: { '0': '2026', '1': 'forged' },
      },
      'owner',
    ),
  ).toThrow('異なる');
  const page = f.store.queryExecution(f.id, state.id, state.pending!.stepId, {}, 'owner');
  expect(page.records).toHaveLength(1);
  state = await f.reply(state, {
    action: 'returnRows',
    selections: [{ key: page.records[0]!.key, revision: page.records[0]!.revision }],
    values: {},
  });
  expect(dialog(state).tab).toBe(initial.tab);
  expect(JSON.parse(dialog(state).query.filters ?? '{}')['1']).toBe('A');
  expect(dialog(state).header.key).toEqual(initial.header.key);
  state = await f.reply(state, {
    action: 'headerPrompt',
    source,
    values: { '0': '2026', '1': 'unsearched draft' },
  });
  expect(state.pending?.dialog.kind).toBe('selection');
  state = await f.reply(state, { cancel: true });
  expect(JSON.parse(dialog(state).query.filters ?? '{}')['1']).toBe('unsearched draft');
  expect(dialog(state).page).toEqual(offeredPage);
  state = await f.reply(state, {
    action: 'headerPrompt',
    source,
    values: { '0': '2026', '1': 'unsearched draft' },
  });
  state = await f.reply(state, { action: 'returnNull', values: {} });
  expect(dialog(state).tab).toBe(initial.tab);
  expect(JSON.parse(dialog(state).query.filters ?? '{}')['1']).toBe('');
  state = await f.reply(state, { cancel: true });
  expect(state.status, state.error).toBe('completed');
});

test('XF300 retains an unsearched filter draft and offered page after a child mapping exception', async () => {
  const f = setup((m) => {
    const lookup = newFunction(m.document.id + '_FAIL_LOOKUP', m.table, 'XF100');
    lookup.attributes.ParmType = 'COLUMNS';
    lookup.attributes.DetailFunction = m.child.id;
    m.child.scripts[0]!.text += `instance.returnMap.put('RETURN_TO','${m.header.id}');
      instance.returnMap.put('${m.table.id}.CODE',{invalid:'type'});`;
    m.document.functions.push(lookup);
    m.header.details[0]!.filters = [
      {
        source: m.rows.id + '.LABEL',
        caption: '作業名',
        visible: true,
        options: `PROMPT_CALL(${lookup.id}),PROMPT_CALL_TO_GET(${m.table.id}.CODE),PROMPT_CALL_TO_GET_TO(${m.rows.id}.LABEL)`,
      },
    ];
  }, 'HeaderFailDraft');
  let state = await f.start();
  state = await f.reply(state, { action: 'headerQuery', query: { filters: '{"0":"searched"}' } });
  const before = dialog(state);
  state = await f.reply(state, {
    action: 'headerPrompt',
    source: f.rows.id + '.LABEL',
    values: { '0': 'unsent draft' },
  });
  const page = f.store.queryExecution(f.id, state.id, state.pending!.stepId, {}, 'owner');
  state = await f.reply(state, {
    selection: { key: page.records[0]!.key, revision: page.records[0]!.revision },
  });
  expect(dialog(state).message).toContain('受け取る項目の値を確認してください');
  expect(JSON.parse(dialog(state).query.filters ?? '{}')['0']).toBe('unsent draft');
  expect(dialog(state).page).toEqual(before.page);
  expect(dialog(state).tab).toBe(before.tab);
  state = await f.reply(state, { cancel: true });
  expect(state.status, state.error).toBe('completed');
});

test('XF300 filter prompt 99 does not exchange but forwards child MENU route', async () => {
  const f = setup((m) => {
    const lookup = newFunction(m.document.id + '_MENU_LOOKUP', m.table, 'XF100');
    lookup.attributes.DetailFunction = m.child.id;
    lookup.attributes.ParmType = 'COLUMNS';
    lookup.attributes.ParmAdditional = 'CHILD_CODE:99';
    m.child.scripts[0]!.text += "instance.returnMap.put('RETURN_TO','MENU');";
    m.document.functions.push(lookup);
    m.header.details[0]!.filters = [
      {
        source: m.rows.id + '.LABEL',
        caption: '作業名',
        visible: true,
        options: `PROMPT_CALL(${lookup.id}),PROMPT_CALL_TO_GET(${m.table.id}.CODE),PROMPT_CALL_TO_GET_TO(${m.rows.id}.LABEL)`,
      },
    ];
  }, 'HeaderRoute');
  let state = await f.start();
  state = await f.reply(state, { action: 'headerQuery', query: { filters: '{"0":"draft"}' } });
  expect(state.status, state.error).toBe('waiting');
  state = await f.reply(state, {
    action: 'headerPrompt',
    source: f.rows.id + '.LABEL',
    values: { '0': 'draft' },
  });
  const page = f.store.queryExecution(f.id, state.id, state.pending!.stepId, {}, 'owner');
  state = await f.reply(state, {
    selection: { key: page.records[0]!.key, revision: page.records[0]!.revision },
  });
  expect(state.status, state.error).toBe('completed');
  expect(state.result?.RETURN_TO).toBe('MENU');
  expect(state.result?.[f.rows.id + '.LABEL']).toBeUndefined();
});

test('XF300 filter prompt consumes self, copies MENU and preserves parent map for other routes', async () => {
  const f = setup((m) => {
    const lookup = newFunction(m.document.id + '_LOOKUP', m.table, 'XF100');
    lookup.attributes.ParmType = 'COLUMNS';
    m.document.functions.push(lookup);
    m.header.details[0]!.filters = [
      {
        source: m.rows.id + '.LABEL',
        caption: '作業名',
        visible: true,
        options: `PROMPT_CALL(${lookup.id}),PROMPT_CALL_TO_GET(${m.table.id}.CODE),PROMPT_CALL_TO_GET_TO(${m.rows.id}.LABEL)`,
      },
    ];
  }, 'HeaderPromptRoutes');
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  bindSession(db, newRuntimeSession(db, f.document, 1), f.document);
  const frame = new HeaderInvocation(db, f.header.id, {
    TENANT: 2026,
    CODE: 'A',
    RETURN_TO: 'incoming',
  });
  try {
    await frame.rules.enableAsync(async () => null);
    await frame.open();
    const target = frame.filterPrompt(f.rows.id + '.LABEL', { '0': 'draft' });
    frame.retainFilterInput(target);
    for (const [route, expected, closes] of [
      ['', 'incoming', false],
      ['other-function', 'incoming', true],
      [f.header.id, undefined, false],
      ['MENU', 'MENU', true],
    ] as const) {
      frame.rules.removeMapKeys('returnMap', ['TENANT', 'CODE']);
      frame.rules.mergeReturnMap({ RETURN_CODE: '20', RETURN_TO: 'incoming', KEEP: 'parent' });
      expect(frame.applyFilterPrompt(target, { RETURN_CODE: '10', RETURN_TO: route })).toBe(closes);
      expect(frame.rules.returnMap()).toEqual({
        RETURN_CODE: '20',
        KEEP: 'parent',
        ...(expected === undefined ? {} : { RETURN_TO: expected }),
      });
    }
  } finally {
    frame.rules.close();
    db.close();
  }
});

test.each([false, true])(
  'XF300 Evaluator preview, close/99 boundary, history and revision (RETURN_CODE=99: %s)',
  async (abort) => {
    const f = setup((m) =>
      m.header.scripts.push(
        headerRule(`
    var ev=instance.createTableEvaluator('${m.table.id}');ev.addKeyValue('TENANT',2026);ev.addKeyValue('CODE','A');
    if (!ev.next()) throw new Error('missing'); ev.setValueOf('${m.table.id}_TITLE','pending');
    if (ev.update(true)!==0 || ev.update()!==1) throw new Error('preview/write');
    ${abort ? "instance.returnMap.put('RETURN_CODE','99');" : ''}
  `),
      ),
    );
    const before = f.snapshot();
    const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
    const history = () => Number(db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n);
    try {
      const initial = history();
      let state = await f.start();
      dialog(state);
      expect(state.commits).toBe(0);
      state = await f.reply(state, { cancel: true });
      expect(state.status, state.error).toBe(abort ? 'failed' : 'completed');
      expect(history()).toBe(initial + (abort ? 0 : 1));
      if (abort) expect(f.snapshot()).toEqual(before);
      else {
        expect(f.snapshot()[0]!.values[f.table.id + '.TITLE']).toBe('pending');
        expect(f.snapshot()[0]!.revision).not.toBe(before[0]!.revision);
      }
    } finally {
      db.close();
    }
  },
);

test.each([false, true])(
  '99 close never commits pending read-rule writes (EXIT=%s)',
  async (exit) => {
    const f = setup((m) =>
      m.header.scripts.push(
        headerRule(`
    var op=instance.createTableOperator('UPDATE','${m.table.id}');
    op.addValue('TITLE','pending'); op.addKeyValue('TENANT',2026); op.addKeyValue('CODE','A'); op.execute();
    instance.returnMap.put('RETURN_CODE','99');
  `),
      ),
    );
    const before = f.snapshot();
    const state = await f.start();
    dialog(state);
    const done = await f.reply(
      state,
      exit ? { action: 'headerButton', source: '3' } : { cancel: true },
    );
    expect(done.status).toBe('failed');
    expect(done.commits).toBe(0);
    expect(f.snapshot()).toEqual(before);
  },
);

test('tab consumption and numbered slots match the 45 original control cases', () => {
  const original = JSON.parse(
    readFileSync(
      new URL('../../../docs/inventory/driver-header-reference.json', import.meta.url),
      'utf8',
    ),
  );
  expect(original.binary.xf300Controls).toEqual(original.pinned.xf300Controls);
  const m = headerExecutionFixture();
  m.header.details.push({ ...structuredClone(m.header.details[0]!), id: 'third' });
  for (const detail of m.header.details)
    detail.buttons = [
      { action: 'EXIT', caption: 'Exit', number: '10', position: 6 },
      { action: 'HEADER', caption: 'Header', number: '2', position: 4 },
      { action: 'ADD', caption: 'Add', number: '3', position: 1 },
      { action: 'CALL(CHILD)', caption: 'Other', number: '8', position: 3 },
    ];
  for (const row of original.binary.xf300Controls) {
    const parameters = {
      KEEP: 'context',
      FOCUS_TAB: 2,
      ...(row.disabledTabs == null ? {} : { DISABLED_TAB_LIST: row.disabledTabs }),
      ...(row.disabledButtons == null ? {} : { DISABLED_BUTTON_LIST: row.disabledButtons }),
    };
    if (row.error) {
      expect(() => headerRestrictions(m.header, parameters)).toThrow();
      continue;
    }
    const first = headerRestrictions(m.header, parameters);
    for (const [index, expected] of row.afterFirstRead.entries()) {
      expect(first.tabs.map((tab) => tab.enabled)).toEqual(expected.tabs);
      expect(first.parameters).toEqual(expected.parameters);
      const buttons = headerButtons(
        m.document,
        m.header,
        m.header.details[index]!.id,
        first.disabledButtons,
      );
      expect(buttons.map(({ action, enabled }) => ({ action, enabled }))).toEqual(
        expected.buttons.map(({ action, enabled }: { action: string; enabled: boolean }) => ({
          action,
          enabled,
        })),
      );
    }
    const second = headerRestrictions(m.header, first.parameters);
    expect(second.tabs.map((tab) => tab.enabled)).toEqual(row.afterSecondRead.tabs);
    expect(second.disabledButtons.size).toBe(0);
  }
  expect(
    headerCallTarget('CHILD,EXTRA:yes;EMPTY:;BAD:a:b;;', { INSTANCE_MODE: 'INQ' }, true),
  ).toEqual({ functionId: 'CHILD', parameters: { EXTRA: 'yes' } });
});

test.each(['HeaderTest', 'UnrelatedIds'])(
  'retains tab/search, rejects forged and stale replies, and shares the parent transaction: %s',
  async (prefix) => {
    const f = setup((m) => {
      m.root.scripts = [
        headerRule(
          `
      var op=instance.createTableOperator('UPDATE','${m.table.id}');
      op.addValue('TITLE','parent pending');op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.execute();
      instance.parmMap.put('DISABLED_BUTTON_LIST','3');
      instance.callFunction('${m.header.id}');
    `,
          'execute',
        ),
      ];
    }, prefix);
    let state = await f.start({}, f.root.id);
    expect(dialog(state).header.values[f.table.id + '.TITLE']).toBe('parent pending');
    expect(() => f.reply(state, { action: 'headerButton', source: '1' })).toThrow(
      '実行できない操作',
    );
    expect(() => f.reply(state, { action: 'headerTab', source: 'forged' })).toThrow(
      '選択できません',
    );
    const old = state;
    state = await f.reply(state, { action: 'headerQuery', query: { search: 'memo', offset: 50 } });
    expect(dialog(state).query.search).toBe('memo');
    expect(() => f.reply(old, { cancel: true })).toThrow('異なる');
    state = await f.reply(state, { action: 'headerTab', source: 'notes' });
    expect(dialog(state).tab).toBe('notes');
    state = await f.reply(state, { action: 'headerTab', source: 'tasks' });
    expect(dialog(state).query).toMatchObject({ search: 'memo', offset: 50 });
    state = await f.reply(state, { action: 'headerButton', source: '0' });
    expect(state.pending?.dialog.kind).toBe('record');
    state = await f.reply(state, { action: 'edit' });
    state = await f.reply(state, {
      action: 'save',
      values: { [f.table.id + '.TITLE']: 'child saved' },
    });
    expect(dialog(state).header.values[f.table.id + '.TITLE']).toBe('child saved');
    expect(state.commits).toBe(1);
    expect(dialog(state).query.search).toBe('memo');
    const beforeClose = state;
    const done = await f.reply(state, { cancel: true });
    expect(done.status, done.error).toBe('completed');
    expect(await f.reply(beforeClose, { cancel: true })).toEqual(done);
    expect(f.snapshot()[0]!.values[f.table.id + '.TITLE']).toBe('child saved');
  },
);

test.each(['HEADER', 'ADD', 'CALL'])(
  'child codes, map isolation and reread timing: %s',
  async (action) => {
    for (const code of ['00', '10', '20', '30', '99']) {
      const f = setup((m) => {
        m.header.attributes.HeaderFunction = m.child.id;
        m.header.scripts.push(
          headerRule(
            `instance.returnMap.put('READS', (instance.getVariant('reads') || 0) + 1); instance.setVariant('reads', instance.returnMap.get('READS'));`,
          ),
        );
        m.header.details[0]!.scripts.push(
          headerRule(
            "instance.returnMap.put('SHARED',instance.parmMap.get('CHILD_CHANGED') || 'absent');",
            'BR',
          ),
        );
      });
      let state = await f.start({ CHILD_CODE: code, INSTANCE_MODE: 'INQ' });
      const source = action === 'HEADER' ? '0' : action === 'ADD' ? '1' : '2';
      state = await f.reply(state, { action: 'headerButton', source });
      if (code === '30' && action !== 'ADD') {
        expect(state.status, state.error).toBe('completed');
        expect(state.result?.RETURN_CODE).toBe('30');
      } else {
        dialog(state);
        state = await f.reply(state, { action: 'headerQuery', query: { refresh: randomUUID() } });
        state = await f.reply(state, { cancel: true });
        expect(state.status, state.error).toBe('completed');
        const reread =
          (action === 'HEADER' && code === '20') ||
          (action === 'CALL' && ['10', '20'].includes(code));
        expect(state.result?.READS).toBe(reread ? 2 : 1);
        expect(state.result?.RETURN_CODE).toBe(
          reread || (action === 'ADD' && code === '10') ? code : '00',
        );
        expect(state.result?.SHARED).toBe(action === 'ADD' ? 'yes' : 'absent');
      }
    }
  },
);

test.each([false, true])(
  'child exceptions preserve the parent and only roll back uncommitted child work (commit=%s)',
  async (committed) => {
    const f = setup((m) => {
      m.child.scripts = [
        headerRule(
          `
      var op=instance.createTableOperator('UPDATE','${m.table.id}');op.addValue('TITLE','durable');op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.execute();
      ${committed ? 'instance.commit();' : ''}
      op.addValue('TITLE','discarded');op.execute();throw new Error('child failed');
    `,
          'execute',
        ),
      ];
    });
    let state = await f.start();
    state = await f.reply(state, { action: 'headerButton', source: '2' });
    // XF000.java:349–357,579–627 returns Map99 without inventing RETURN_MESSAGE.
    expect(dialog(state).message).toContain('子の処理');
    expect(state.logs.join(' ')).toContain('child failed');
    expect(state.commits).toBe(committed ? 1 : 0);
    state = await f.reply(state, { cancel: true });
    expect(state.status, state.error).toBe('completed');
    expect(f.snapshot()[0]!.values[f.table.id + '.TITLE']).toBe(committed ? 'durable' : 'before');
  },
);

test('header and detail rules suspend through input and child calls, retaining one VM across queries', async () => {
  const f = setup((m) => {
    m.header.scripts.push(
      headerRule(`
      var input=session.getInputDialog();var field=input.addField('名前','KANJI');field.setValue('before');input.request('見出しの入力');
      instance.setVariant('answer',field.getValue());
      instance.callFunction('${m.child.id}');
      ${m.table.id}_TITLE.value=instance.getVariant('answer');
    `),
    );
    m.header.details[0]!.scripts.push(
      headerRule(
        `
      var count=(instance.getVariant('queries') || 0) + 1;instance.setVariant('queries',count);
      session.getInputDialog().request('明細検索 ' + count);
      instance.returnMap.put('READ_COUNT', count);
    `,
        'BR',
      ),
    );
  });
  let state = await f.start();
  expect(state.pending?.dialog.title).toBe('見出しの入力');
  state = await f.reply(state, { values: { [state.pending!.dialog.fields[0]!.key]: 'typed' } });
  expect(state.pending?.dialog.title).toBe('明細検索 1');
  state = await f.reply(state, {});
  expect(dialog(state).header.values[f.table.id + '.TITLE']).toBe('typed');
  state = await f.reply(state, { action: 'headerQuery', query: { search: 'different' } });
  expect(state.pending?.dialog.title).toBe('明細検索 2');
  state = await f.reply(state, {});
  expect(dialog(state).query.search).toBe('different');
  state = await f.reply(state, { cancel: true });
  expect(state.status, state.error).toBe('completed');
  expect(state.result?.READ_COUNT).toBe(2);
});

test('XF300 AR/AS input pauses after summary and resumes once per search', async () => {
  const f = setup((m) =>
    m.header.scripts.push(
      headerRule(
        `
    var n=(instance.getVariant('summaryCount')||0)+1;
    instance.setVariant('summaryCount',n);
    session.getInputDialog().request('summary '+n);
    instance.returnMap.put('SUMMARY_COUNT',n);
  `,
        'AR',
        'AS()',
      ),
    ),
  );
  let state = await f.start();
  expect(state.pending?.dialog.title).toBe('summary 1');
  state = await f.reply(state, {});
  dialog(state);
  state = await f.reply(state, { action: 'headerQuery', query: { search: 'missing' } });
  expect(state.pending?.dialog.title).toBe('summary 2');
  state = await f.reply(state, {});
  dialog(state);
  state = await f.reply(state, { cancel: true });
  expect(state.result?.SUMMARY_COUNT).toBe(2);
});

test('a failing detail rule aborts the frame and rolls back writes instead of reusing a partially mutated VM', async () => {
  const f = setup((m) =>
    m.header.details[0]!.scripts.push(
      headerRule(
        `
    if(instance.getVariant('read')) {
      var op=instance.createTableOperator('UPDATE','${m.table.id}');op.addValue('TITLE','bad');op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.execute();throw new Error('query failed');
    } instance.setVariant('read',true);
  `,
        'BR',
      ),
    ),
  );
  const before = f.snapshot();
  let state = await f.start();
  dialog(state);
  state = await f.reply(state, { action: 'headerQuery', query: { refresh: randomUUID() } });
  expect(state.status).toBe('completed');
  expect(state.result?.RETURN_CODE).toBe('99');
  expect(state.logs.join('\n')).toContain('query failed');
  expect(f.snapshot()).toEqual(before);
  state = await f.start();
  dialog(state);
  await f.reply(state, { cancel: true });
});

test('qualified composite keys, initial message, all tabs disabled and initial listing limits are explicit', async () => {
  const f = setup();
  let state = await f.start({
    TENANT: null,
    CODE: null,
    [f.table.id + '.TENANT']: 2026,
    [f.table.id + '.CODE']: 'A',
    INITIAL_MESSAGE: 'hello',
    DISABLED_TAB_LIST: '0,1',
  });
  expect(dialog(state)).toMatchObject({ tab: '', message: 'hello', buttons: [] });
  expect(() => f.reply(state, { action: 'headerQuery', query: {} })).toThrow('選択できません');
  state = await f.reply(state, { cancel: true });
  expect(state.status).toBe('completed');
  const missing = await f.start({ CODE: null });
  expect(missing.error).toContain('見出しキー');
  const limited = setup((m) => {
    m.header.details[0]!.attributes.InitialReadCount = '10';
  });
  expect(dialog(await limited.start()).page?.records).toHaveLength(0);
  const deferred = setup((m) => {
    m.header.details[0]!.filters = [
      { source: m.rows.id + '.LABEL', caption: '作業', options: 'SCAN', visible: true },
    ];
  });
  state = await deferred.start();
  expect(dialog(state).page).toBeUndefined();
  state = await deferred.reply(state, { action: 'headerQuery', query: {} });
  expect(dialog(state).page?.records).toEqual([]);
  await deferred.reply(state, { cancel: true });
});

test('a retained XF200 rule opens XF300 and resumes with its own field object and old value', async () => {
  const f = setup((m) =>
    m.edit.scripts.push(
      headerRule(
        `
    if(!instance.getVariant('opened')) {
      instance.setVariant('opened',true); var held=${m.table.id}_TITLE;
      instance.callFunction('${m.header.id}');
      if(held!==${m.table.id}_TITLE || held.oldValue!=='before') throw new Error('parent field lost');
    }
  `,
        'BU',
        'BR()',
      ),
    ),
  );
  let state = await f.start({}, f.edit.id);
  state = await f.reply(state, { action: 'edit' });
  dialog(state);
  state = await f.reply(state, { cancel: true });
  expect(state.pending?.dialog.kind).toBe('record');
  state = await f.reply(state, { action: 'save', values: { [f.table.id + '.TITLE']: 'resumed' } });
  expect(state.status, state.error).toBe('completed');
  expect(f.snapshot()[0]!.values[f.table.id + '.TITLE']).toBe('resumed');
});

test('physical detail rows keep header bindings and old values across an AR input wait', async () => {
  const f = setup((m) =>
    m.header.details[0]!.scripts.push(
      headerRule(`
    var held=${m.rows.id}_LABEL;
    session.getInputDialog().request('明細行を確認');
    if(held!==${m.rows.id}_LABEL || held.oldValue!=='task' || ${m.table.id}_TITLE.value!=='before') throw new Error('detail scope lost');
    held.value=held.value+' checked';
  `),
    ),
  );
  f.store.writeApplicationRecord(f.id, f.document.id + '_TASK_EDIT', 'create', {
    definitionRevision: 1,
    values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'task' },
  });
  let state = await f.start();
  expect(state.pending?.dialog.title).toBe('明細行を確認');
  state = await f.reply(state, {});
  expect(dialog(state).page?.records[0]?.values[f.rows.id + '.LABEL']).toBe('task checked');
  await f.reply(state, { cancel: true });
});

test.each(['self', 'MENU', 'ancestor'])(
  'child RETURN_TO routing follows original XF300 close semantics: %s',
  async (target) => {
    const f = setup((m) => {
      m.child.scripts = [
        headerRule(
          `instance.returnMap.put('RETURN_TO','${target === 'self' ? m.header.id : target}');`,
          'execute',
        ),
      ];
    });
    let state = await f.start();
    state = await f.reply(state, { action: 'headerButton', source: '2' });
    if (target === 'self') {
      dialog(state);
      state = await f.reply(state, { cancel: true });
    }
    expect(state.status, state.error).toBe('completed');
    expect(state.result?.RETURN_TO).toBe(target === 'MENU' ? 'MENU' : undefined);
  },
);

test.each(['00', '10', '20', '30', '99'])(
  'a detail row calls its function like the original processRow (%s)',
  async (code) => {
    const f = setup((m) => {
      m.child.scripts = [
        headerRule(
          `\n      instance.returnMap.put('RECEIVED', JSON.stringify(instance.parmMap));\n      instance.returnMap.put('RETURN_TO', instance.parmMap.get('RETURN_TARGET') || '');\n      instance.returnMap.put('RETURN_CODE', instance.parmMap.get('CHILD_CODE') || '00');\n    `,
          'execute',
        ),
      ];
      m.header.scripts.push(
        headerRule(
          "instance.setVariant('reads',(instance.getVariant('reads')||0)+1); instance.returnMap.put('READS', instance.getVariant('reads'));",
        ),
      );
      m.header.details[0]!.scripts.push(
        headerRule(
          "instance.setVariant('taskReads',(instance.getVariant('taskReads')||0)+1);",
          'BR',
        ),
      );
      m.header.details[1]!.scripts.push(
        headerRule(
          "instance.setVariant('noteReads',(instance.getVariant('noteReads')||0)+1);",
          'BR',
        ),
      );
    });
    f.store.writeApplicationRecord(f.id, f.document.id + '_TASK_EDIT', 'create', {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'task' },
    });
    f.store.writeApplicationRecord(f.id, f.document.id + '_NOTE_EDIT', 'create', {
      definitionRevision: 1,
      values: { DAY: '2026-09-20', REF: 'A', TEXT: 'memo' },
    });
    let state = await f.start({
      INSTANCE_MODE: 'INQ',
      RETURN_TARGET: f.header.id,
      CHILD_CODE: code,
    });
    const row = dialog(state).page!.records[0]!;
    expect(row.values[f.rows.id + '.LABEL']).toBe('task');
    state = await f.reply(state, { action: 'headerTab', source: 'notes' });
    state = await f.reply(state, { action: 'headerTab', source: 'tasks' });
    state = await f.reply(state, {
      action: 'headerRow',
      selection: { key: row.key, revision: row.revision },
    });
    const reread = ['10', '20', '30'].includes(code);
    expect(state.pending?.dialog.kind).toBe('header');
    state = await f.reply(state, { cancel: true });
    expect(state.status, state.error).toBe('completed');
    expect(state.result?.READS).toBe(reread ? 2 : 1);
    // A failed child (99) discards its return map instead of merging it into the parent.
    const received = JSON.parse(String(state.result?.RECEIVED ?? '{}'));
    const original = JSON.parse(
      readFileSync(
        new URL('../../../docs/inventory/driver-header-execution-reference.json', import.meta.url),
        'utf8',
      ),
    ) as {
      binary: { xf300RowActions: Array<Record<string, unknown>> };
      pinned: { xf300RowActions: Array<Record<string, unknown>> };
    };
    expect(original.binary.xf300RowActions).toEqual(original.pinned.xf300RowActions);
    const observed = original.binary.xf300RowActions.find(
      (row) => row.action === 'processRow' && row.parmType === 'KEYS' && row.childCode === code,
    ) as { child: { parameters: Record<string, unknown> } } | undefined;
    // Same child-call shape as the original: INSTANCE_MODE stays in a row call's parameters.
    if (observed && code !== '99') {
      expect(received.INSTANCE_MODE).toBe(observed.child.parameters.INSTANCE_MODE);
    }
    if (code !== '99') {
      // INTEGER columns reach the child as numbers, like the original boxed Long values.
      expect(received.YEAR).toBe(2026);
      expect(received.SEQ).toBe(1);
      expect(received.INSTANCE_MODE).toBe('INQ');
      expect(received.RETURN_TARGET).toBe(f.header.id);
    }
  },
);

test('a COLUMNS detail row passes row columns plus underscore header keys, like the original', async () => {
  const f = setup((m) => {
    m.header.details[0]!.attributes.ParmType = 'COLUMNS';
    m.header.details[0]!.attributes.ParmAdditional = 'ADDED:yes;EMPTY:;BAD:a:b';

    m.child.scripts = [
      headerRule(
        `\n      instance.returnMap.put('RECEIVED', JSON.stringify(instance.parmMap));\n      instance.returnMap.put('RETURN_TO', '${m.header.id}');\n      instance.returnMap.put('RETURN_CODE', '00');\n    `,
        'execute',
      ),
    ];
  });
  f.store.writeApplicationRecord(f.id, f.document.id + '_TASK_EDIT', 'create', {
    definitionRevision: 1,
    values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'task' },
  });
  let state = await f.start();
  const row = dialog(state).page!.records[0]!;
  state = await f.reply(state, {
    action: 'headerRow',
    selection: { key: row.key, revision: row.revision },
  });
  state = await f.reply(state, { cancel: true });
  expect(state.status, state.error).toBe('completed');
  const received = JSON.parse(String(state.result?.RECEIVED));
  expect(received[f.rows.id + '.LABEL']).toBe('task');
  expect(received[f.rows.id + '.SEQ']).toBe(1);
  // NULL DECIMAL reaches the child as the string "0.0", like the original boxed-column contract.
  expect(received[f.rows.id + '.COST']).toBe('0.0');
  expect(received[f.table.id + '_TENANT']).toBe('2026');
  expect(received[f.table.id + '_TITLE']).toBe('before');
  expect(received.ADDED).toBe('yes');
  expect(received).not.toHaveProperty('EMPTY');
  expect(received).not.toHaveProperty('BAD');
  expect(received[f.table.id + '.TENANT']).toBeUndefined();
});

test('a row without a detail function returns the row to the caller and closes the frame', async () => {
  const f = setup((m) => {
    delete m.header.details[1]!.attributes.DetailFunction;
  });
  f.store.writeApplicationRecord(f.id, f.document.id + '_NOTE_EDIT', 'create', {
    definitionRevision: 1,
    values: { DAY: '2026-09-20', REF: 'A', TEXT: 'memo' },
  });
  const note = f.document.tables[2]!.id;
  let state = await f.start();
  state = await f.reply(state, { action: 'headerTab', source: 'notes' });
  const row = dialog(state).page!.records[0]!;
  const done = await f.reply(state, {
    action: 'headerRow',
    selection: { key: row.key, revision: row.revision },
  });
  expect(done.status, done.error).toBe('completed');
  expect(done.result?.RETURN_CODE).toBe('00');
  expect(done.result?.[note + '.TEXT']).toBe('memo');
  expect(done.result?.[f.table.id + '.TITLE']).toBe('before');
  expect(done.commits).toBe(1);
});

test('NONE disables row selection explicitly and RETURN_ROWS returns checked rows with code 10', async () => {
  const f = setup((m) => {
    delete m.header.details[1]!.attributes.DetailFunction;
    m.header.details[1]!.buttons = [
      { caption: '選択行を返す', action: 'RETURN_ROWS', number: '5', position: 2 },
    ];
  });
  for (const [day, text] of [
    ['2026-09-20', 'memo1'],
    ['2026-09-21', 'memo2'],
  ] as const) {
    f.store.writeApplicationRecord(f.id, f.document.id + '_NOTE_EDIT', 'create', {
      definitionRevision: 1,
      values: { DAY: day, REF: 'A', TEXT: text },
    });
  }
  const note = f.document.tables[2]!.id;
  let state = await f.start();
  state = await f.reply(state, { action: 'headerTab', source: 'notes' });
  const records = dialog(state).page!.records;
  const selection = records.map((row) => ({ key: row.key, revision: row.revision }));
  // Checkbox marks are toggled inside the invocation, like the original row models.
  for (const item of selection)
    state = await f.reply(state, { action: 'headerCheck', selection: item });
  expect(dialog(state).checkedKeys).toEqual(selection.map((row) => JSON.stringify(row.key)));
  state = await f.reply(state, { action: 'headerRows', selections: selection });
  expect(dialog(state).message).toContain('返信しました');
  expect(state.commits).toBe(0);
  const done = await f.reply(state, { cancel: true });
  expect(done.status, done.error).toBe('completed');
  expect(done.result?.RETURN_CODE).toBe('10');
  expect(done.result?.[note + '.TEXT']).toBe('memo1<ListSeparator>memo2');
  expect(done.result?.[note + '.DAY']).toBe('2026-09-20<ListSeparator>2026-09-21');
  expect(done.result?.[f.table.id + '.CODE']).toBe('A');
  let forged = await f.start();
  forged = await f.reply(forged, { action: 'headerTab', source: 'notes' });
  expect(() =>
    f.reply(forged, {
      action: 'headerRows',
      selections: [{ key: records[0]!.key, revision: 'forged' }],
    }),
  ).toThrow('選び直し');
  expect(() =>
    f.reply(forged, { action: 'headerRows', selections: [selection[0]!, selection[1]!] }),
  ).toThrow('チェックボックスで選んでいない');
  state = await f.reply(forged, { action: 'headerCheck', selection: selection[0]! });
  expect(() =>
    f.reply(state, { action: 'headerCheck', selection: { key: { DAY: 'nope' }, revision: 'x' } }),
  ).toThrow('選び直し');
  expect(() =>
    f.reply(state, { action: 'headerRows', selections: [selection[0]!, selection[0]!] }),
  ).toThrow('重複');
  state = await f.reply(state, { action: 'headerCheck', selection: selection[0]! });
  expect(dialog(state).checkedKeys).toEqual([]);
  expect(() => f.reply(state, { action: 'headerRows', selections: selection })).toThrow(
    'チェックボックスで選んでいない',
  );
  await f.reply(state, { cancel: true });
});

test('row replies reject NONE rows and rows from a page that never existed', async () => {
  const f = setup((m) => {
    m.header.details[0]!.attributes.DetailFunction = 'NONE';
  });
  f.store.writeApplicationRecord(f.id, f.document.id + '_TASK_EDIT', 'create', {
    definitionRevision: 1,
    values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'task' },
  });
  let state = await f.start();
  const row = dialog(state).page!.records[0]!;
  expect(() =>
    f.reply(state, { action: 'headerRow', selection: { key: row.key, revision: row.revision } }),
  ).toThrow('行を選択できません');
  expect(() =>
    f.reply(state, {
      action: 'headerRow',
      selection: { key: { DAY: '2026-09-20' }, revision: 'x' },
    }),
  ).toThrow();
  await f.reply(state, { cancel: true });
});

test.each(['MENU', 'self'])(
  'RETURN_ROWS closes only when RETURN_TO was set (%s)',
  async (target) => {
    const f = setup((m) => {
      delete m.header.details[1]!.attributes.DetailFunction;
      m.header.details[1]!.buttons = [
        { caption: '選択行を返す', action: 'RETURN_ROWS', number: '5', position: 2 },
      ];
    });
    f.store.writeApplicationRecord(f.id, f.document.id + '_NOTE_EDIT', 'create', {
      definitionRevision: 1,
      values: { DAY: '2026-09-20', REF: 'A', TEXT: 'memo' },
    });
    const note = f.document.tables[2]!.id;
    let state = await f.start({ RETURN_TO: target === 'MENU' ? 'MENU' : f.header.id });
    state = await f.reply(state, { action: 'headerTab', source: 'notes' });
    const row = dialog(state).page!.records[0]!;
    state = await f.reply(state, {
      action: 'headerCheck',
      selection: { key: row.key, revision: row.revision },
    });
    state = await f.reply(state, {
      action: 'headerRows',
      selections: [{ key: row.key, revision: row.revision }],
    });
    if (target === 'MENU') {
      expect(state.status, state.error).toBe('completed');
      expect(state.result?.RETURN_TO).toBe('MENU');
      expect(state.result?.RETURN_CODE).toBe('10');
    } else {
      const done = await f.reply(state, { cancel: true });
      expect(done.result?.RETURN_TO).toBeUndefined();
      expect(done.result?.RETURN_CODE).toBe('10');
      expect(done.result?.[note + '.TEXT']).toBe('memo');
    }
  },
);

test('explicit INSTANCE_MODE in button extra parms reaches the child after the copy is cleaned', () => {
  const extra = headerCallTarget(
    'CHILD,INSTANCE_MODE:EDIT;OTHER:x',
    { INSTANCE_MODE: 'INQ', KEEP: 'y' },
    true,
  );
  // The original removes INSTANCE_MODE from the copied frame map, then applies extra parms.
  expect(extra.parameters).toEqual({ INSTANCE_MODE: 'EDIT', KEEP: 'y', OTHER: 'x' });
  expect(headerCallTarget('CHILD', { INSTANCE_MODE: 'INQ' }, true).parameters).toEqual({});
  expect(
    headerCallTarget('ADD_TARGET', { INSTANCE_MODE: 'INQ' }, false).parameters.INSTANCE_MODE,
  ).toBe('INQ');
});

test('a child that returns an empty RETURN_TO still merges its map and keeps the frame open', async () => {
  const f = setup((m) => {
    m.child.scripts = [
      headerRule(
        `
      instance.returnMap.put('RECEIVED', JSON.stringify(instance.parmMap));
      instance.returnMap.put('RETURN_TO', '');
      instance.returnMap.put('RETURN_CODE', instance.parmMap.get('CHILD_CODE') || '00');
    `,
        'execute',
      ),
    ];
  });
  f.store.writeApplicationRecord(f.id, f.document.id + '_TASK_EDIT', 'create', {
    definitionRevision: 1,
    values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'task' },
  });
  let state = await f.start({ RETURN_TARGET: '' });
  const row = dialog(state).page!.records[0]!;
  state = await f.reply(state, {
    action: 'headerRow',
    selection: { key: row.key, revision: row.revision },
  });
  expect(state.pending?.dialog.kind).toBe('header');
  state = await f.reply(state, { cancel: true });
  expect(state.status, state.error).toBe('completed');
  const received = JSON.parse(String(state.result?.RECEIVED));
  expect(received.RETURN_TARGET).toBe('');
  // An empty RETURN_TO survives the merge: the original only removes it when routing to itself.
  expect(state.result?.RETURN_TO).toBe('');
});

test('checkbox tabs reject single-row replies instead of closing through the API', async () => {
  const f = setup((m) => {
    delete m.header.details[1]!.attributes.DetailFunction;
    m.header.details[1]!.buttons = [
      { caption: '選択行を返す', action: 'RETURN_ROWS', number: '5', position: 2 },
    ];
  });
  f.store.writeApplicationRecord(f.id, f.document.id + '_NOTE_EDIT', 'create', {
    definitionRevision: 1,
    values: { DAY: '2026-09-20', REF: 'A', TEXT: 'memo' },
  });
  let state = await f.start();
  state = await f.reply(state, { action: 'headerTab', source: 'notes' });
  const row = dialog(state).page!.records[0]!;
  expect(() =>
    f.reply(state, { action: 'headerRow', selection: { key: row.key, revision: row.revision } }),
  ).toThrow('チェックボックスで選んで返信');
  const disabled = setup((m) => {
    delete m.header.details[1]!.attributes.DetailFunction;
    m.header.details[1]!.buttons = [
      { caption: '選択行を返す', action: 'RETURN_ROWS', number: '5', position: 2 },
    ];
    // The caller disables the RETURN_ROWS button number; restrictions are consumed at the read.
    m.header.scripts.push(headerRule("instance.parmMap.put('DISABLED_BUTTON_LIST','5');"));
  });
  disabled.store.writeApplicationRecord(
    disabled.id,
    disabled.document.id + '_NOTE_EDIT',
    'create',
    {
      definitionRevision: 1,
      values: { DAY: '2026-09-20', REF: 'A', TEXT: 'memo' },
    },
  );
  let limited = await disabled.start();
  limited = await disabled.reply(limited, { action: 'headerTab', source: 'notes' });
  const limitedRow = dialog(limited).page!.records[0]!;
  expect(() =>
    disabled.reply(limited, {
      action: 'headerRows',
      selections: [{ key: limitedRow.key, revision: limitedRow.revision }],
    }),
  ).toThrow('無効にしています');
  await disabled.reply(limited, { cancel: true });
});

test('COLUMNS keeps underscore header entries even when a row column shares the header source', () => {
  const f = setup();
  const detail: ModelDetail = {
    ...structuredClone(f.header.details[0]!),
    attributes: { ParmType: 'COLUMNS', DetailFunction: f.child.id },
    columns: [{ source: f.table.id + '.TENANT', caption: '', options: '', visible: true }],
  };
  const detailTable = f.document.tables[1]!;
  const result = headerRowCall(
    detail,
    f.document,
    detailTable,
    { key: { SEQ: '1' }, values: { [f.table.id + '.TENANT']: '2026' } },
    f.header,
    {},
    { [f.table.id + '.TENANT']: '2026', [f.table.id + '.TITLE']: 'before' },
  );
  // The original checks containsKey on the underscore data source ID, not on the row's dotted key.
  expect(result.parameters[f.table.id + '.TENANT']).toBe('2026');
  expect(result.parameters[f.table.id + '_TENANT']).toBe('2026');
  expect(result.parameters[f.table.id + '_TITLE']).toBe('before');
});

test('RETURN_ROWS stringifies floating point values like Java Double.toString', async () => {
  // Java Double.toString keeps a fraction digit and switches to E-notation outside 1e-3..1e7.
  expect(javaDoubleString(1)).toBe('1.0');
  expect(javaDoubleString(0)).toBe('0.0');
  expect(javaDoubleString(-0)).toBe('-0.0');
  expect(javaDoubleString(15.5)).toBe('15.5');
  expect(javaDoubleString(1e21)).toBe('1.0E21');
  expect(javaDoubleString(1.5e-7)).toBe('1.5E-7');
  // Boundaries where JavaScript itself stays in plain decimal but Java does not.
  expect(javaDoubleString(1e7)).toBe('1.0E7');
  expect(javaDoubleString(1e-4)).toBe('1.0E-4');
  expect(javaDoubleString(1e-6)).toBe('1.0E-6');
  expect(javaDoubleString(-1e7)).toBe('-1.0E7');
  expect(javaDoubleString(0.001)).toBe('0.001');
  // Documented deviation (open-questions U16): Java 8 picks 16 digits for the double nearest
  // 1e23 ("9.999999999999999E22"); the Web keeps the shortest digits ("1.0E23"). Same value.
  expect(javaDoubleString(1e23)).toBe('1.0E23');
  const f = setup((m) => {
    delete m.header.details[0]!.attributes.DetailFunction;
    m.header.details[0]!.buttons = [
      { caption: '選択行を返す', action: 'RETURN_ROWS', number: '5', position: 2 },
    ];
  });
  for (const [seq, cost] of [
    ['1', '1.0'],
    ['3', '35.5'],
  ] as const) {
    f.store.writeApplicationRecord(f.id, f.document.id + '_TASK_EDIT', 'create', {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: seq, LABEL: 'task' + seq, COST: cost },
    });
  }
  let state = await f.start();
  const records = dialog(state).page!.records;
  for (const item of records)
    state = await f.reply(state, {
      action: 'headerCheck',
      selection: { key: item.key, revision: item.revision },
    });
  state = await f.reply(state, {
    action: 'headerRows',
    selections: records.map((row) => ({ key: row.key, revision: row.revision })),
  });
  const done = await f.reply(state, { cancel: true });
  expect(done.status, done.error).toBe('completed');
  expect(done.result?.RETURN_CODE).toBe('10');
  // The original concatenates Double.toString(): 1.0 stays "1.0" instead of JS "1",
  // while integer columns stay plain ("7", not "7.0").
  expect(done.result?.[f.rows.id + '.COST']).toBe('1.0<ListSeparator>35.5');
  expect(done.result?.[f.rows.id + '.SEQ']).toBe('1<ListSeparator>3');
  expect(done.result?.[f.rows.id + '.YEAR']).toBe('2026<ListSeparator>2026');
});

test('ADD shares insertion/removal in parmMap while HEADER and CALL isolate them, as observed in the original', async () => {
  const original = JSON.parse(
    readFileSync(
      new URL('../../../docs/inventory/driver-header-execution-reference.json', import.meta.url),
      'utf8',
    ),
  );
  expect(original.binary.xf300Actions).toEqual(original.pinned.xf300Actions);
  for (const row of original.binary.xf300Actions.filter(
    (row: { mutateParameters?: boolean }) => row.mutateParameters,
  )) {
    const f = setup((m) => {
      m.header.attributes.HeaderFunction = m.child.id;
      m.child.scripts = [
        headerRule(
          "instance.parmMap.put('CHILD_CHANGED','yes');instance.parmMap.remove('REMOVE_ME');",
          'execute',
        ),
      ];
      m.header.details[0]!.scripts.push(
        headerRule("instance.returnMap.put('PARAMETERS',JSON.stringify(instance.parmMap));", 'BR'),
      );
    });
    let state = await f.start({ REMOVE_ME: 'present' });
    state = await f.reply(state, {
      action: 'headerButton',
      source: row.action === 'ADD' ? '1' : row.action === 'HEADER' ? '0' : '2',
    });
    state = await f.reply(state, { action: 'headerQuery', query: { refresh: randomUUID() } });
    state = await f.reply(state, { cancel: true });
    const parameters = JSON.parse(String(state.result?.PARAMETERS));
    expect(parameters.CHILD_CHANGED).toBe(row.state.parameters.CHILD_CHANGED);
    expect(parameters.REMOVE_ME).toBe(row.state.parameters.REMOVE_ME);
    expect(state.result?.REMOVE_ME).toBe(row.state.returned.REMOVE_ME);
  }
});

test.each(['unchanged', 'replaced', 'deleted'])(
  'RV-05 XF300 detail ADD reconciles diagnostic slot: %s',
  async (mutation) => {
    const f = setup((m) => {
      m.table.fields.push({ ...newField('AMOUNT', 'Amount'), type: 'DECIMAL', size: 12, scale: 2 });
      m.header.scripts.push(
        headerRule(
          `
        const ev=instance.createTableEvaluator('${m.table.id}');
        ev.addKeyValue('AMOUNT >','0.1');
        instance.setVariant('ORIGINAL_SQL',ev.getSQLToSelect());
        instance.parmMap.put('SQL',instance.getVariant('ORIGINAL_SQL'));
      `,
          'AR',
        ),
      );
      m.child.scripts = [
        headerRule(
          `
        const p=instance.parmMap, sql=p.get('SQL');
        if(typeof sql!=='string' || !sql.includes('xtea_number_key')) throw Error('Child must see only display text');
        p.put('ADD_DONE',true);
        ${mutation === 'replaced' ? "p.put('SQL',sql);" : mutation === 'deleted' ? "p.remove('SQL');" : ''}
      `,
          'execute',
        ),
      ];
      m.header.details[0]!.scripts.push(
        headerRule(
          `
        const p=instance.parmMap, value=p.get('SQL');
        if(p.get('ADD_DONE')) {
          const result=!p.containsKey('SQL')?'deleted':value===instance.getVariant('ORIGINAL_SQL')?'unchanged':typeof value==='string'?'replaced':'unexpected';
          if(result==='unchanged' && instance.createTableOperator(value).execute()!==0) throw Error('Wrong diagnostic result');
          instance.returnMap.put('SQL_SLOT',result);
        }
      `,
          'BR',
        ),
      );
    });
    try {
      let state = await f.start();
      state = await f.reply(state, { action: 'headerButton', source: '1' });
      dialog(state);
      state = await f.reply(state, { action: 'headerQuery', query: { refresh: randomUUID() } });
      dialog(state);
      state = await f.reply(state, { cancel: true });
      expect(state.status, state.error).toBe('completed');
      expect(state.result?.SQL_SLOT).toBe(mutation);
    } finally {
      await f.store.closeExecutions();
    }
  },
);

test('RETURN_ROWS joins rows in listing order even when the reply checks them out of order', async () => {
  const f = setup((m) => {
    delete m.header.details[1]!.attributes.DetailFunction;
    m.header.details[1]!.buttons = [
      { caption: '選択行を返す', action: 'RETURN_ROWS', number: '5', position: 2 },
    ];
  });
  for (const [day, text] of [
    ['2026-09-20', 'memo1'],
    ['2026-09-21', 'memo2'],
  ] as const) {
    f.store.writeApplicationRecord(f.id, f.document.id + '_NOTE_EDIT', 'create', {
      definitionRevision: 1,
      values: { DAY: day, REF: 'A', TEXT: text },
    });
  }
  let state = await f.start();
  state = await f.reply(state, { action: 'headerTab', source: 'notes' });
  const records = dialog(state).page!.records;
  const reversed = [...records].reverse().map((row) => ({ key: row.key, revision: row.revision }));
  for (const item of reversed)
    state = await f.reply(state, { action: 'headerCheck', selection: item });
  state = await f.reply(state, { action: 'headerRows', selections: reversed });
  const done = await f.reply(state, { cancel: true });
  expect(done.status, done.error).toBe('completed');
  const note = f.document.tables[2]!.id;
  expect(done.result?.[note + '.TEXT']).toBe('memo1<ListSeparator>memo2');
});
