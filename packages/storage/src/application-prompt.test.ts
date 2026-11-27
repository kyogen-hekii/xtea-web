import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  applyFormPrompt,
  PromptValidationError,
  promptCall,
  promptParameters,
  promptResult,
  promptTarget,
  selectionReturn,
  isLongTransfer,
  xf100ReturnColumn,
  newFunction,
  type ExecutionReply,
  type ExecutionState,
} from '@xtea/model';
import { promptFixture } from '../../../tests/fixtures/prompt';
import { ProjectStore } from './index';

function setup(prefix = 'LOOKUP') {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-prompt-')));
  const id = store.create({ name: prefix }).id;
  const definition = promptFixture(prefix);
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, prefix);
  for (const [year, code] of [
    ['2026', 'A'],
    ['2026', 'B'],
    ['2027', 'C'],
    ['2026', 'EXCLUDE'],
  ])
    store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { TENANT: year!, CODE: code!, TITLE: code + '計画' },
    });
  return { store, id, document: definition.documents[0]! };
}

test('renamed applications exchange qualified columns, hidden values, composite keys and reference display state without writing rows', () => {
  const { store, id, document } = setup('RENAMED');
  const form = document.functions.find((fn) => fn.id === 'RENAMED_TASK_EDIT')!;
  const call = promptCall(form.fields[1]!.options)!;
  const { fn, table } = promptTarget(document, call);
  const parameters = promptParameters(call, (source) =>
    source === 'RENAMED_TASK.YEAR' ? '2026' : undefined,
  );
  const result = store.applicationList(id, fn.id, { parameters: JSON.stringify(parameters) });
  expect(result.records.map((record) => record.key.CODE)).toEqual(['A', 'B']);
  expect(result.filterDefaults?.['0']).toBe('2026');
  const returned = selectionReturn(fn, table, result.records[1]!, parameters);
  expect(returned).toMatchObject({
    'RENAMED_PROJECT.TENANT': 2026,
    'RENAMED_PROJECT.CODE': 'B',
    RETURN_CODE: '00',
  });
  const mapped = promptResult(call, returned);
  const original = { YEAR: '2026', SEQ: '1', LABEL: '未保存' };
  expect(applyFormPrompt(document, document.tables[1]!, original, mapped, [])).toEqual({
    ...original,
    OWNER: 'B',
    LABEL: 'B計画',
    'project.TITLE': 'B計画',
  });
  expect(original.LABEL).toBe('未保存');
  expect(promptResult(call, { ...returned, RETURN_CODE: '99' })).toEqual({});
  expect(store.applicationList(id, form.id, {}).total).toBe(0);
});

test('prompt exchange retains exact boxed Long transfer, 00 NULL and native 10 no-apply semantics', () => {
  const f = setup('PROMPT_LONG');
  const fn = f.document.functions.find((entry) => entry.id === 'PROMPT_LONG_SELECT')!;
  fn.attributes.DetailFunction = 'PROMPT_LONG_TASK_EDIT';
  fn.buttons.push({ caption: '選択行を返信', action: 'RETURN_ROWS' });
  fn.buttons.push({ caption: '空値', action: 'NULL' });
  const call = promptCall(
    f.document.functions.find((entry) => entry.id === 'PROMPT_LONG_TASK_EDIT')!.fields[1]!.options,
  )!;
  expect(promptTarget(f.document, call).fn).toBe(fn);
  const long = xf100ReturnColumn('BIGINT', '9007199254740993');
  expect(isLongTransfer(long)).toBe(true);
  expect(
    promptResult(
      { functionId: fn.id, put: [], get: [{ from: 'VALUE', to: 'TARGET' }] },
      { VALUE: long, RETURN_CODE: '00' },
    ),
  ).toEqual({ TARGET: '9007199254740993' });
  expect(
    promptResult(
      { functionId: fn.id, put: [], get: [{ from: 'VALUE', to: 'TARGET' }] },
      { VALUE: 'a<ListSeparator>b', RETURN_CODE: '10' },
    ),
  ).toEqual({});
  // XF100/XF300 filters exchange any normal non-99 return, unlike XF200 fields.
  const map = { functionId: fn.id, put: [], get: [{ from: 'VALUE', to: 'TARGET' }] };
  expect(
    promptResult(
      map,
      { VALUE: 'a<ListSeparator>b', RETURN_CODE: '10' },
      undefined,
      undefined,
      'non99',
    ),
  ).toEqual({ TARGET: 'a<ListSeparator>b' });
  expect(
    promptResult(map, { VALUE: 'keep', RETURN_CODE: '01' }, undefined, undefined, 'non99'),
  ).toEqual({ TARGET: 'keep' });
  expect(
    promptResult(map, { VALUE: 'ignore', RETURN_CODE: '99' }, undefined, undefined, 'non99'),
  ).toEqual({});
  expect(
    promptResult(
      { functionId: fn.id, put: [], get: [{ from: 'VALUE', to: 'TARGET' }] },
      { VALUE: 0, RETURN_CODE: '00' },
    ),
  ).toEqual({ TARGET: '0' });
});

test('KEYS prompt with RETURN_ROWS validates both unqualified NULL keys and qualified return columns', () => {
  const f = setup('KeysMulti');
  const lookup = f.document.functions.find((fn) => fn.id === 'KeysMulti_SELECT')!;
  lookup.attributes.ParmType = 'KEYS';
  lookup.buttons.push({ action: 'RETURN_ROWS', caption: '返信' });
  const call = {
    functionId: lookup.id,
    put: [],
    get: [
      { from: 'CODE', to: 'KEY' },
      { from: 'KeysMulti_PROJECT.TITLE', to: 'LABEL' },
    ],
  };
  expect(promptTarget(f.document, call).fn).toBe(lookup);
  expect(() =>
    promptTarget(f.document, { ...call, get: [{ from: 'ABSENT', to: 'LABEL' }] }),
  ).toThrow('返信されない');
});

test('root XF100 filter prompt retains the parent VM, validates source, and cannot replay or cross clients', async () => {
  const f = setup('RootNested');
  const definition = f.store.application(f.id).definition;
  const list = definition.documents[0]!.functions[0]!;
  list.scripts.push({
    id: 'retained-prompt-vm',
    name: 'retained-prompt-vm',
    event: 'AR',
    phase: 'AR()',
    attributes: {},
    text: `
      var reads=(instance.getVariant('reads')||0)+1;
      if(reads===1) instance.executeScript("var promptParentGlobal=17");
      if(promptParentGlobal!==17) throw Error('lost prompt parent VM');
      instance.setVariant('reads',reads);
      RootNested_PROJECT_TITLE.setValue(String(reads));
    `,
  });
  f.store.saveApplication(f.id, 1, definition);
  f.store.applyApplication(f.id, 2, f.document.id);
  const state = await f.store.startExecution(
    f.id,
    list.id,
    {
      requestId: randomUUID(),
      definitionRevision: 2,
      parameters: {},
    },
    'owner',
  );
  const page = f.store.queryExecution(f.id, state.id, state.pending!.stepId, {}, 'owner');
  expect(page.records.length).toBeGreaterThan(1);
  const input = {
    stepId: state.pending!.stepId,
    cancel: false,
    action: 'selectionPrompt' as const,
    source: list.filters[1]!.source,
    values: { '0': '2026', '1': '' },
  };
  expect(() =>
    f.store.replyExecution(f.id, state.id, { ...input, source: list.filters[0]!.source }, 'owner'),
  ).toThrow('呼び出せません');
  expect(() =>
    f.store.replyExecution(f.id, state.id, { ...input, values: { '2': 'forged' } }, 'owner'),
  ).toThrow('不正');
  expect(() => f.store.replyExecution(f.id, state.id, input, 'intruder')).toThrow();
  const child = await f.store.replyExecution(f.id, state.id, input, 'owner');
  expect(child.pending?.dialog.kind).toBe('selection');
  expect(child.pending?.dialog.kind === 'selection' && child.pending.dialog.functionId).toBe(
    'RootNested_SELECT',
  );
  expect(() =>
    f.store.replyExecution(
      f.id,
      state.id,
      { ...input, values: { ...input.values, '1': 'A' } },
      'owner',
    ),
  ).toThrow('異なる');
  const choices = f.store.queryExecution(f.id, state.id, child.pending!.stepId, {}, 'owner');
  const chosen = choices.records.find((record) => record.key.CODE === 'B')!;
  const parent = await f.store.replyExecution(
    f.id,
    state.id,
    {
      stepId: child.pending!.stepId,
      cancel: false,
      values: {},
      selection: { key: chosen.key, revision: chosen.revision },
    },
    'owner',
  );
  expect(parent.pending?.dialog.kind).toBe('selection');
  expect(parent.pending?.dialog.kind === 'selection' && parent.pending.dialog.functionId).toBe(
    list.id,
  );
  expect(
    parent.pending?.dialog.kind === 'selection' &&
      JSON.parse(parent.pending.dialog.lastQuery!.filters!)['1'],
  ).toBe('B');
  const restored = f.store.queryExecution(
    f.id,
    state.id,
    parent.pending!.stepId,
    {
      filters:
        parent.pending?.dialog.kind === 'selection'
          ? parent.pending.dialog.lastQuery?.filters
          : undefined,
    },
    'owner',
  ).records;
  expect(restored).toHaveLength(1);
  expect(restored[0]!.replyValues?.['RootNested_PROJECT.TITLE']).toBe(
    String(page.records.length + 1),
  );
  expect(
    (
      await f.store.replyExecution(
        f.id,
        state.id,
        { stepId: parent.pending!.stepId, cancel: true, values: {} },
        'owner',
      )
    ).status,
  ).toBe('completed');
});

test.each(['cancel', 'code99', 'exception', 'mapping-error', 'no-values'] as const)(
  'root XF100 retains unsent filters, its offered page and VM after prompt %s',
  async (outcome) => {
    const f = setup('DraftRoot');
    const definition = f.store.application(f.id).definition;
    const doc = definition.documents[0]!;
    const list = doc.functions[0]!;
    const lookup = doc.functions.find((fn) => fn.id === 'DraftRoot_SELECT')!;
    list.scripts = [
      {
        id: 'retain',
        name: 'retain',
        event: 'AR',
        phase: 'AR()',
        attributes: {},
        text: `
          var n=(instance.getVariant('readCount')||0)+1;
          if(n===1) {
            instance.executeScript("var parentBinding=17");
            DraftRoot_PROJECT_TITLE.marker=17;
            instance.setVariant('field',DraftRoot_PROJECT_TITLE);
          }
          if(parentBinding!==17 || instance.getVariant('field').marker!==17)
            throw Error('parent VM or field recreated');
          instance.setVariant('readCount',n);
          DraftRoot_PROJECT_TITLE.value=String(n);
        `,
      },
    ];
    if (outcome !== 'cancel') {
      const child = newFunction('DraftRoot_INVALID', doc.tables[0]!, 'XF000');
      child.scripts = [
        {
          id: 'invalid',
          name: 'invalid',
          event: 'execute',
          phase: '',
          attributes: {},
          text:
            outcome === 'exception'
              ? "throw Error('prompt child exception');"
              : `instance.returnMap.put('RETURN_TO','${list.id}');
            instance.returnMap.put('RETURN_CODE','${outcome === 'code99' ? '99' : '00'}');
            instance.returnMap.put('DraftRoot_PROJECT.CODE',${outcome === 'mapping-error' ? "{invalid:'value'}" : outcome === 'no-values' ? 'null' : "'B'"});`,
        },
      ];
      lookup.attributes.DetailFunction = child.id;
      doc.functions.push(child);
    }
    f.store.saveApplication(f.id, 1, definition);
    f.store.applyApplication(f.id, 2, doc.id);
    const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
      f.store.replyExecution(
        f.id,
        state.id,
        {
          stepId: state.pending!.stepId,
          cancel: false,
          values: {},
          ...input,
        },
        'owner',
      );
    let state = await f.store.startExecution(
      f.id,
      list.id,
      {
        requestId: randomUUID(),
        definitionRevision: 2,
        parameters: {},
      },
      'owner',
    );
    const query = { filters: '{"0":"2026","1":""}', refresh: 'before-prompt' };
    const offered = f.store.queryExecution(f.id, state.id, state.pending!.stepId, query, 'owner');
    expect(offered.records).toHaveLength(3);
    state = await reply(state, {
      action: 'selectionPrompt',
      source: list.filters[1]!.source,
      values: { '0': '2026', '1': 'unsearched draft' },
    });
    if (outcome !== 'cancel') {
      const page = f.store.queryExecution(f.id, state.id, state.pending!.stepId, {}, 'owner');
      const row = { key: page.records[0]!.key, revision: page.records[0]!.revision };
      state = await reply(state, { selection: row });
      if (outcome === 'exception') {
        // XF000:349–357,579–627 returns99; XF100:2141–2165 still routes
        // RETURN_TO from the detail Map. The lookup is already closed.
        expect(state.logs.join('\n')).toContain('prompt child exception');
      }
    } else state = await reply(state, { cancel: true });
    if (state.pending?.dialog.kind !== 'selection') throw Error(state.error);
    expect(state.pending.dialog.functionId).toBe(list.id);
    expect(state.pending.dialog.filterDraft).toEqual({ '0': '2026', '1': 'unsearched draft' });
    expect(state.pending.dialog.lastQuery).toEqual(query); // The draft was never searched.
    expect(state.pending.dialog.page).toBe(offered); // Neither recreated nor re-read.
    expect(f.store.executionState(f.id, state.id, 'owner').pending?.dialog).toBe(
      state.pending.dialog,
    );
    if (outcome === 'mapping-error')
      expect(state.pending.dialog.message).toContain('候補の呼出を終了しました');
    const reread = f.store.queryExecution(
      f.id,
      state.id,
      state.pending.stepId,
      { ...query, refresh: 'explicit-new-search' },
      'owner',
    );
    expect(reread.records.map((row) => row.replyValues?.['DraftRoot_PROJECT.TITLE'])).toEqual([
      '4',
      '5',
      '6',
    ]); // Retained global/variant/field reference, new row scopes/read generation.
    expect(state.pending.dialog.filterDraft).toBeUndefined();
    await f.store.cancelExecution(f.id, state.id, 'owner');
  },
);

test('call arguments initialize filters; locked conditions, fixed scope, reset, injection and unknown arguments are enforced', () => {
  const { store, id } = setup();
  const parameters = JSON.stringify({
    'LOOKUP_PROJECT.TENANT': '2026',
    'LOOKUP_PROJECT.TITLE': 'B',
  });
  const query = { parameters };
  expect(
    store.applicationList(id, 'LOOKUP_SELECT', query).records.map((record) => record.key.CODE),
  ).toEqual(['B']);
  expect(
    store.applicationList(id, 'LOOKUP_SELECT', { ...query, filters: '{"1":"A"}' }).records[0]?.key
      .CODE,
  ).toBe('A');
  expect(store.applicationList(id, 'LOOKUP_SELECT', query).records[0]?.key.CODE).toBe('B');
  expect(() =>
    store.applicationList(id, 'LOOKUP_SELECT', { ...query, filters: '{"0":"2027"}' }),
  ).toThrow('変更不可');
  expect(
    store.applicationList(id, 'LOOKUP_SELECT', { ...query, filters: '{"1":"EXCLUDE"}' }).total,
  ).toBe(0);
  expect(
    store.applicationList(id, 'LOOKUP_SELECT', { ...query, filters: '{"1":"\' OR 1=1 --"}' }).total,
  ).toBe(0);
  expect(() =>
    store.applicationList(id, 'LOOKUP_SELECT', { parameters: '{"INSTANCE_MODE":"EDIT"}' }),
  ).toThrow('未対応');
  expect(() =>
    store.applicationList(id, 'LOOKUP_SELECT', { parameters: '{"LOOKUP_PROJECT.TENANT":{}}' }),
  ).toThrow('形式');
});

test('invalid or unsupported prompt definitions fail visibly, and changing an existing composite key applies no partial result', () => {
  const { document } = setup();
  expect(() =>
    promptCall('PROMPT_CALL(X),PROMPT_CALL_TO_GET(A;B),PROMPT_CALL_TO_GET_TO(C)'),
  ).toThrow('項目数');
  expect(() => promptCall('PROMPT_CALL(X),PROMPT_CALL(X)')).toThrow('指定');
  expect(() => promptCall('PROMPT_CALL_EXTRA(X)')).toThrow('指定');
  expect(() => promptTarget(document, promptCall('PROMPT_CALL(missing)')!)).toThrow('ありません');
  expect(() => promptTarget(document, promptCall('PROMPT_CALL(LOOKUP_TASK_EDIT)')!)).toThrow(
    'XF200',
  );
  const call = promptCall(
    'PROMPT_CALL(LOOKUP_SELECT),PROMPT_CALL_TO_GET(ID),PROMPT_CALL_TO_GET_TO(LOOKUP_TASK.OWNER)',
  )!;
  expect(() => promptTarget(document, call)).toThrow('返信されない');
  const values = { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: '未保存' };
  expect(() =>
    applyFormPrompt(
      document,
      document.tables[1]!,
      values,
      { 'LOOKUP_TASK.LABEL': '新名称', 'LOOKUP_TASK.OWNER': 'B' },
      ['YEAR', 'OWNER', 'SEQ'],
    ),
  ).toThrow('キー項目');
  expect(() =>
    applyFormPrompt(document, document.tables[1]!, values, { 'LOOKUP_TASK.OWNER': 'B' }, [
      'YEAR',
      'OWNER',
      'SEQ',
    ]),
  ).toThrow(PromptValidationError);
  expect(values).toEqual({ YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: '未保存' });
  const fn = document.functions.find((fn) => fn.id === 'LOOKUP_SELECT')!;
  fn.attributes.ParmType = 'KEYS';
  const record = {
    key: { TENANT: '2026', CODE: 'A' },
    revision: 'test',
    values: {
      'LOOKUP_PROJECT.TENANT': '2026',
      'LOOKUP_PROJECT.CODE': 'A',
      'LOOKUP_PROJECT.TITLE': 'A計画',
    },
  };
  expect(selectionReturn(fn, document.tables[0]!, record)).toEqual({
    TENANT: '2026',
    CODE: 'A',
    RETURN_CODE: '00',
  });
  fn.attributes.KeyFields = 'CODE';
  expect(selectionReturn(fn, document.tables[0]!, record)).toEqual({
    CODE: 'A',
    RETURN_CODE: '00',
  });
});
