import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newDocument,
  newTable,
  newField,
  newFunction,
  listButtons,
  listCallTarget,
  listLinkedCall,
  listLinkedParameters,
  listChildMessage,
  type ModelDocument,
  type ExecutionReply,
  type ExecutionState,
} from '@xtea/model';
import { ProjectStore } from './index';

function setup(configure: (doc: ModelDocument) => void = () => {}, prefix = 'Odd') {
  const doc = newDocument('runtime', prefix, 'List actions');
  const table = newTable(prefix + 'Rows', 'rows');
  table.fields = [
    { ...newField('PART', 'Part'), type: 'INTEGER', nullable: false },
    { ...newField('TAG', 'Tag'), type: 'CHAR', size: 8, nullable: false },
    newField('LABEL', 'Label'),
    { ...newField('EXACT', 'Exact'), type: 'BIGINT' },
    { ...newField('AMOUNT', 'Amount'), type: 'DECIMAL', size: 20, scale: 2 },
  ];
  table.keys = [{ type: 'PK', fields: ['PART', 'TAG'] }];
  const list = newFunction(prefix + 'List', table, 'XF100');
  list.attributes = {
    DetailFunction: prefix + 'Child',
    InitialListing: 'T',
    ParmAdditional: 'EXTRA:additional',
  };
  list.scripts = [
    {
      id: 'reads',
      name: 'reads',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `var n=(instance.getVariant('reads')||0)+1;instance.setVariant('reads',n);${table.id}_LABEL.value='read'+n;`,
    },
  ];
  list.buttons = [
    { caption: 'Exit', action: 'EXIT', number: '2', position: 6 },
    { caption: 'Add', action: 'ADD', number: '6', position: 0 },
    { caption: 'Call', action: `CALL(${prefix}Child,TEXT:explicit)`, number: '8', position: 1 },
    { caption: 'Null', action: 'NULL', number: '3', position: 2 },
    { caption: 'Rows', action: 'RETURN_ROWS', number: '4', position: 3 },
    { caption: 'Output', action: 'OUTPUT', number: '5', position: 4 },
    { caption: 'Unknown', action: 'UNKNOWN', position: 5 },
  ];
  const child = newFunction(prefix + 'Child', table, 'XF000');
  child.table = '';
  child.scripts = [
    {
      id: 'child',
      name: 'child',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.returnMap.put('RETURN_MESSAGE','child:'+instance.parmMap.size());`,
    },
  ];
  const edit = newFunction(prefix + 'Edit', table, 'XF200');
  const wrapper = newFunction(prefix + 'Start', table, 'XF000');
  wrapper.table = '';
  wrapper.scripts = [
    {
      id: 'start',
      name: 'start',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.callFunction('${list.id}',instance.parmMap);`,
    },
  ];
  doc.tables = [table];
  doc.functions = [list, child, edit, wrapper];
  configure(doc);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-r08-')));
  const id = store.create({ name: 'R08' }).id;
  store.saveApplication(id, 0, { formatVersion: 2, documents: [doc], mappings: [] });
  store.applyApplication(id, 1, doc.id);
  for (const tag of ['A', 'B'])
    store.writeApplicationRecord(id, edit.id, 'create', {
      definitionRevision: 1,
      values: { PART: '2028', TAG: tag, LABEL: tag, EXACT: '9007199254740993', AMOUNT: '12.50' },
    });
  const start = (parameters: Record<string, unknown> = {}, nested = false) =>
    store.startExecution(
      id,
      nested ? wrapper.id : list.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  const query = (state: ExecutionState) =>
    store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
  const button = (state: ExecutionState, source: string) =>
    reply(state, { action: 'selectionButton', source });
  return { doc, table, list, child, edit, store, id, start, reply, query, button };
}

const script = (text: string) => [
  { id: 'child', name: 'child', event: 'execute', phase: '', attributes: {}, text },
];

test('source action inventory, slot resolution, CALL tokenizer and visible R32 dependency', () => {
  const f = setup();
  expect(listButtons(f.doc, f.list).map((button) => button.id)).toEqual([
    '1',
    '2',
    '3',
    '4',
    '5',
    '6',
    '0',
  ]);
  expect(listButtons(f.doc, f.list).find((button) => button.action === 'OUTPUT')).toMatchObject({
    enabled: false,
    reason: expect.stringContaining('R32'),
  });
  expect(listCallTarget('CALL(Other,,A:one;;A:two;BAD:x:y;EMPTY:;:kept:yes,IGNORED:x)')).toEqual({
    functionId: 'Other',
    parameters: { A: 'two', kept: 'yes' },
  });
  expect(() => listCallTarget('CALL()')).toThrow();
  expect(listChildMessage({ RETURN_CODE: '11' })).toContain('登録処理');
  expect(listChildMessage({ RETURN_CODE: '20', RETURN_MESSAGE: '' })).toBe('');
  f.list.buttons.push({ caption: 'Replacement', action: 'NULL', position: 0 });
  expect(listButtons(f.doc, f.list).some((button) => button.action === 'ADD')).toBe(false);
});

test.each([false, true])(
  'direct/nested %s ADD is empty, CALL explicit, EXIT retains parent map; Number restrictions do not apply to XF100',
  async (nested) => {
    const f = setup();
    let state = await f.start(
      { LEAK: 'parent', RETURN_TO: 'stay', DISABLED_BUTTON_LIST: '6,8,2' },
      nested,
    );
    f.query(state);
    state = await f.button(state, '1');
    expect(state.pending?.dialog.message).toBe('child:0');
    state = await f.button(state, '2');
    expect(state.pending?.dialog.message).toBe('child:1');
    const done = await f.button(state, '0');
    expect(done.status, done.error).toBe('completed');
    if (!nested)
      expect(done.result).toMatchObject({ LEAK: 'parent', RETURN_TO: 'stay', RETURN_CODE: '00' });
  },
);

test.each(['10', '20', '30', '00', '01', '11', '21', '99'])(
  'CALL code %s refreshes only 10/20/30 in the retained read VM',
  async (code) => {
    const f = setup((doc) => {
      doc.functions[1]!.scripts = script(`instance.returnMap.put('RETURN_CODE','${code}');`);
    });
    let state = await f.start();
    const before = f.query(state);
    state = await f.button(state, '2');
    if (state.pending?.dialog.kind !== 'selection') throw Error(state.error);
    if (['10', '20', '30'].includes(code)) {
      expect(state.pending.dialog.page).toBeUndefined();
      const after = f.query(state);
      expect(after.records[0]!.replyValues?.[f.table.id + '.LABEL']).toBe('read3');
    } else expect(state.pending.dialog.page).toEqual(before);
    const done = await f.button(state, '0');
    expect(done.status, done.error).toBe('completed');
    expect(done.result?.RETURN_CODE).toBe('00');
  },
);

test.each(['ADD', 'CALL'])(
  '%s exception closes the list and rolls back pending child writes',
  async (kind) => {
    const f = setup((doc) => {
      doc.functions[1]!.scripts = script(
        `var op=instance.createTableOperator('Update','${doc.tables[0]!.id}');op.addKeyValue('PART',2028);op.addKeyValue('TAG','A');op.setValueOf('LABEL','uncommitted');op.execute();throw Error('child exception');`,
      );
    });
    let state = await f.start();
    f.query(state);
    state = await f.button(state, kind === 'ADD' ? '1' : '2');
    expect(state.status).toBe('failed');
    expect(state.error).toContain('child exception');
    expect(
      f.store.applicationRecord(f.id, f.edit.id, { PART: '2028', TAG: 'A' }).values[
        f.table.id + '.LABEL'
      ],
    ).toBe('A');
  },
);

test('ADD opens XF200 with empty values, cancellation retains offers, committed create relists and survives outer abort', async () => {
  const f = setup((doc) => {
    doc.functions[0]!.attributes.DetailFunction = doc.functions[2]!.id;
  });
  let state = await f.start({ PART: 'leak', TAG: 'leak' });
  const page = f.query(state);
  state = await f.button(state, '1');
  expect(state.pending?.dialog).toMatchObject({
    kind: 'record',
    mode: 'ADD',
    values: { [f.table.id + '.PART']: null, [f.table.id + '.TAG']: null },
  });
  state = await f.reply(state, { cancel: true });
  expect(state.pending?.dialog.kind === 'selection' && state.pending.dialog.page).toEqual(page);
  state = await f.button(state, '1');
  state = await f.reply(state, {
    action: 'save',
    values: {
      [f.table.id + '.PART']: '2028',
      [f.table.id + '.TAG']: 'C',
      [f.table.id + '.LABEL']: 'created',
    },
  });
  expect(state.pending?.dialog.kind).toBe('selection');
  expect(f.query(state).records).toHaveLength(3);
  const done = await f.store.cancelExecution(f.id, state.id, 'owner');
  expect(done.status).toBe('cancelled');
  expect(
    f.store.applicationRecord(f.id, f.edit.id, { PART: '2028', TAG: 'C' }).values[
      f.table.id + '.LABEL'
    ],
  ).toBe('created');
});

test.each(['Odd', 'DifferentIds'])(
  'LINKED %s sends only typed offered mappings, dot aliases, no relist/message replacement on code20',
  async (prefix) => {
    const f = setup((doc) => {
      const list = doc.functions[0]!,
        child = doc.functions[1]!,
        table = doc.tables[0]!;
      list.columns.find((column) =>
        column.source.endsWith('.LABEL'),
      )!.options = `LINKED_CALL(${child.id}),LINKED_CALL_TO_PUT(${table.id}.PART;${table.id}.EXACT;${table.id}.AMOUNT;${table.id}.LABEL),LINKED_CALL_TO_PUT_TO(target.P;N;F;TEXT)`;
      child.scripts = script(
        `if(instance.parmMap.size()!==5 || instance.parmMap.get('target.P')!==2028 || instance.parmMap.get('.P')!==2028 || String(instance.parmMap.get('N'))!=='9007199254740993' || typeof instance.parmMap.get('N')!=='object' || instance.parmMap.get('F')!==12.5 || instance.parmMap.get('TEXT')!=='read1') throw Error('mapping lost');instance.returnMap.put('RETURN_CODE','20');instance.returnMap.put('RETURN_MESSAGE','must not replace');`,
      );
    }, prefix);
    let state = await f.start({ LEAK: 'parent' });
    const page = f.query(state),
      row = page.records[0]!;
    state = await f.reply(state, {
      action: 'selectionLink',
      source: f.table.id + '.LABEL',
      selection: { key: row.key, revision: row.revision },
      values: {},
    });
    expect(state.status, state.error).toBe('waiting');
    if (state.pending?.dialog.kind !== 'selection') throw Error(state.error);
    expect(state.pending.dialog.page).toEqual(page);
    expect(state.pending.dialog.message).toBe('');
    await f.button(state, '0');
  },
);

test.each(['row', 'link', 'button'] as const)(
  '%s return routing uses source map adoption differences',
  async (kind) => {
    const f = setup((doc) => {
      const list = doc.functions[0]!,
        child = doc.functions[1]!;
      list.columns[2]!.options = `LINKED_CALL(${child.id})`;
      child.scripts = script(
        `instance.returnMap.put('CHILD','payload');instance.returnMap.put('RETURN_TO','OTHER');instance.returnMap.put('RETURN_CODE','20');`,
      );
    });
    let state = await f.start({ PARENT: 'kept', RETURN_TO: 'original' });
    const row = f.query(state).records[0]!;
    state =
      kind === 'button'
        ? await f.button(state, '2')
        : await f.reply(state, {
            ...(kind === 'link'
              ? { action: 'selectionLink' as const, source: f.list.columns[2]!.source }
              : {}),
            selection: { key: row.key, revision: row.revision },
          });
    expect(state.status, state.error).toBe('completed');
    expect(state.result).toMatchObject({
      PARENT: 'kept',
      RETURN_TO: kind === 'row' ? 'OTHER' : 'original',
      RETURN_CODE: kind === 'row' ? '20' : '00',
    });
    if (kind === 'row') expect(state.result?.CHILD).toBe('payload');
    else expect(state.result).not.toHaveProperty('CHILD');
  },
);

test.each(['row', 'link'] as const)(
  '%s child exception leaves list/offers usable',
  async (kind) => {
    const f = setup((doc) => {
      doc.functions[0]!.columns[2]!.options = `LINKED_CALL(${doc.functions[1]!.id})`;
      doc.functions[1]!.scripts = script(`throw Error('recoverable child');`);
    });
    let state = await f.start();
    const page = f.query(state),
      row = page.records[0]!;
    state = await f.reply(state, {
      ...(kind === 'link'
        ? { action: 'selectionLink' as const, source: f.list.columns[2]!.source }
        : {}),
      selection: { key: row.key, revision: row.revision },
    });
    expect(state.status, state.error).toBe('waiting');
    expect(state.pending?.dialog.kind === 'selection' && state.pending.dialog.page).toEqual(page);
    expect(
      state.pending?.dialog.kind === 'selection' &&
        (kind === 'link' ? state.pending.dialog.actionError : state.pending.dialog.message),
    ).toContain('recoverable child');
    if (kind === 'link') expect(state.pending?.dialog.message).toBe('');
    expect((await f.button(state, '0')).status).toBe('completed');
  },
);

test('forged actions/offers/owner/step are rejected, exact retries never repeat child writes', async () => {
  const f = setup((doc) => {
    doc.functions[0]!.columns[2]!.options = `LINKED_CALL(${doc.functions[1]!.id})`;
    doc.functions[1]!.scripts = script(
      `var op=instance.createTableOperator('Update','${doc.tables[0]!.id}');op.addKeyValue('PART',2028);op.addKeyValue('TAG','A');op.setValueOf('LABEL','once');op.execute();instance.commit();`,
    );
  });
  const state = await f.start(),
    row = f.query(state).records[0]!;
  for (const source of ['5', '6', 'missing']) expect(() => f.button(state, source)).toThrow();
  expect(() => f.reply(state, { action: 'save' })).toThrow('操作');
  expect(() =>
    f.reply(state, {
      action: 'selectionLink',
      source: f.list.columns[2]!.source,
      selection: { key: row.key, revision: row.revision },
      values: { N: 'forged' },
    }),
  ).toThrow('引数が不正');
  expect(() =>
    f.reply(state, {
      action: 'selectionLink',
      source: f.list.columns[2]!.source,
      selection: { key: row.key, revision: 'forged' },
    }),
  ).toThrow('再検索');
  expect(() =>
    f.reply(state, {
      action: 'selectionLink',
      source: f.list.columns[1]!.source,
      selection: { key: row.key, revision: row.revision },
    }),
  ).toThrow('リンク');
  expect(() =>
    f.store.replyExecution(
      f.id,
      state.id,
      {
        stepId: state.pending!.stepId,
        action: 'selectionButton',
        source: '2',
        values: {},
        cancel: false,
      },
      'intruder',
    ),
  ).toThrow();
  expect(() =>
    f.reply(state, { stepId: randomUUID(), action: 'selectionButton', source: '2' }),
  ).toThrow('終了');
  const after = await f.button(state, '2');
  const replay = await f.button(state, '2');
  expect(replay).toEqual(after);
  expect(after.commits).toBe(1);
  expect(() => f.button(state, '1')).toThrow('同じ入力ID');
  await f.button(after, '0');
});

test.each(['00', '01', '10', '20', '30'])(
  'CALL code %s retains unconfirmed offered checks unless it relists',
  async (code) => {
    const f = setup((doc) => {
      doc.functions[0]!.attributes.DetailFunction = '';
      doc.functions[1]!.scripts = script(`instance.returnMap.put('RETURN_CODE','${code}');`);
    });
    let state = await f.start();
    const row = f.query(state).records[1]!;
    const checks = [{ key: row.key, revision: row.revision }];
    state = await f.reply(state, { action: 'selectionButton', source: '2', selections: checks });
    if (state.pending?.dialog.kind !== 'selection') throw Error(state.error);
    expect(state.pending.dialog.selected).toEqual(['10', '20', '30'].includes(code) ? [] : checks);
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
    await f.button(state, '0');
  },
);

test('CALL child cancellation keeps unconfirmed checks without populating the return map', async () => {
  const f = setup((doc) => {
    doc.functions[0]!.attributes.DetailFunction = '';
    doc.functions[1] = newFunction(doc.functions[1]!.id, doc.tables[0]!, 'XF200');
  });
  let state = await f.start();
  const row = f.query(state).records[0]!;
  const checks = [{ key: row.key, revision: row.revision }];
  state = await f.reply(state, { action: 'selectionButton', source: '2', selections: checks });
  expect(state.pending?.dialog.kind).toBe('record');
  state = await f.reply(state, { cancel: true });
  if (state.pending?.dialog.kind !== 'selection') throw Error(state.error);
  expect(state.pending.dialog.selected).toEqual(checks);
  const done = await f.button(state, '0');
  expect(done.result).not.toHaveProperty(f.table.id + '.TAG');
});

test.each(['20', 'exception'])(
  'LINKED %s retains changed checks rather than restoring the last RETURN_ROWS set',
  async (outcome) => {
    const f = setup((doc) => {
      doc.functions[0]!.attributes.DetailFunction = '';
      const linked = newFunction('CheckedLinkChild', doc.tables[0]!, 'XF000');
      linked.table = '';
      linked.scripts = script(
        outcome === 'exception'
          ? "throw Error('linked failure');"
          : "instance.returnMap.put('RETURN_CODE','20');",
      );
      doc.functions[0]!.columns[2]!.options = `LINKED_CALL(${linked.id})`;
      doc.functions.push(linked);
    });
    let state = await f.start();
    const rows = f.query(state).records;
    const check = (index: number) => ({ key: rows[index]!.key, revision: rows[index]!.revision });
    state = await f.reply(state, { action: 'returnRows', selections: [check(0)] });
    state = await f.reply(state, {
      action: 'selectionLink',
      source: f.list.columns[2]!.source,
      selection: check(0),
      selections: [check(1)],
    });
    if (state.pending?.dialog.kind !== 'selection') throw Error(state.error);
    expect(state.pending.dialog.selected).toEqual([check(1)]);
    expect(state.pending.dialog.page?.records).toEqual(rows);
    // Omission preserves the retained set; an explicit empty set clears it.
    state = await f.button(state, '2');
    expect(state.pending?.dialog.kind === 'selection' && state.pending.dialog.selected).toEqual([
      check(1),
    ]);
    state = await f.reply(state, { action: 'selectionButton', source: '2', selections: [] });
    expect(state.pending?.dialog.kind === 'selection' && state.pending.dialog.selected).toEqual([]);
    const done = await f.button(state, '0');
    expect(done.result?.[f.table.id + '.TAG']).toBe('A');
  },
);

test.each(['selectionButton', 'selectionLink'] as const)(
  '%s rejects forged, duplicate and stale checked rows before accepting the child step',
  async (action) => {
    const f = setup((doc) => {
      doc.functions[0]!.attributes.DetailFunction = '';
      doc.functions[0]!.columns[2]!.options = `LINKED_CALL(${doc.functions[1]!.id})`;
    });
    const state = await f.start();
    const row = f.query(state).records[0]!;
    const check = { key: row.key, revision: row.revision };
    const input = {
      action,
      source: action === 'selectionButton' ? '2' : f.list.columns[2]!.source,
      selection: check,
    };
    const before = f.store.executionState(f.id, state.id, 'owner');
    expect(() =>
      f.reply(state, {
        ...input,
        selections: [{ ...check, key: { PART: '2028', TAG: 'not offered' } }],
      }),
    ).toThrow('再検索');
    expect(() =>
      f.reply(state, { ...input, selections: [{ ...check, revision: 'stale' }] }),
    ).toThrow('再検索');
    expect(() => f.reply(state, { ...input, selections: [check, check] })).toThrow('重複');
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(before);
    await f.button(state, '0');
  },
);

test('LINKED validates lengths, preserves read-null strings and omits explicit null, never shares parent parameters', () => {
  const f = setup();
  const options = `LINKED_CALL(${f.child.id}),LINKED_CALL_TO_PUT(${f.table.id}.AMOUNT;${f.table.id}.LABEL),LINKED_CALL_TO_PUT_TO(A;B)`;
  expect(
    listLinkedParameters(f.doc, f.table, options, {
      key: {},
      revision: 'x',
      values: {},
      replyValues: { [f.table.id + '.AMOUNT']: '0.0', [f.table.id + '.LABEL']: null },
      replyReadNulls: [f.table.id + '.AMOUNT'],
    }),
  ).toEqual({ A: '0.0' });
  expect(() =>
    listLinkedCall('LINKED_CALL(X),LINKED_CALL_TO_PUT(A;B),LINKED_CALL_TO_PUT_TO(C)'),
  ).toThrow('一致');
});
