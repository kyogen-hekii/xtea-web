import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { newFunction, type ExecutionState, type ExecutionReply } from '@xtea/model';
import { promptFixture } from '../../../tests/fixtures/prompt';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { ProjectStore } from './index';

function fixture(kind: 'selection' | 'deferred') {
  const definition = promptFixture('Action');
  const doc = definition.documents[0]!,
    fn = doc.functions[0]!,
    table = doc.tables[0]!;
  fn.filters = [{ source: table.id + '.CODE', caption: 'code', options: '', visible: true }];
  fn.attributes = kind === 'selection' ? {} : { DetailFunction: 'CallChild', InitialListing: 'F' };
  fn.buttons =
    kind === 'selection'
      ? [
          { caption: 'rows', action: 'RETURN_ROWS', position: 1, number: '4' },
          { caption: 'null', action: 'NULL', position: 2, number: '3' },
        ]
      : [{ caption: 'call', action: 'CALL(CallChild,TEXT:explicit)', number: '8', position: 0 }];
  const child = newFunction('CallChild', table, 'XF000');
  child.table = '';
  child.scripts = [
    {
      id: 'call',
      name: 'call',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `if(instance.parmMap.size()!==1 || instance.parmMap.get('TEXT')!=='explicit') throw Error('filter leak');instance.returnMap.put('RETURN_CODE','10');`,
    },
  ];
  doc.functions.push(child);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-r08-extra-'))),
    id = store.create({ name: 'actions' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  for (const code of ['A', 'B'])
    store.writeApplicationRecord(id, 'Action_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: code, TITLE: code },
    });
  const start = (parameters: Record<string, string> = {}) =>
    store.startExecution(
      id,
      fn.id,
      { definitionRevision: 1, requestId: randomUUID(), parameters },
      'owner',
    );
  const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  return { store, id, fn, table, start, reply };
}

test.each(['ADD', 'CALL'])(
  '%s can invoke the already-supported XF310 through the same list continuation',
  async (action) => {
    const definition = headerDetailFixture('ListAggregate');
    const doc = definition.documents[0]!,
      list = doc.functions[0]!,
      child = doc.functions[5]!;
    list.attributes = { DetailFunction: child.id, InitialListing: 'T' };
    list.buttons = [
      {
        caption: 'Child',
        action: action === 'ADD' ? 'ADD' : `CALL(${child.id},TENANT:2026;CODE:A)`,
        position: 0,
      },
      { caption: 'Exit', action: 'EXIT', position: 6 },
    ];
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-r08-aggregate-')));
    const id = store.create({ name: 'list aggregate' }).id;
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, doc.id);
    store.writeApplicationRecord(id, doc.functions[2]!.id, 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: 'A', TITLE: 'retained' },
    });
    let state = await store.startExecution(
      id,
      list.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { TENANT: 'leak', CODE: 'leak' },
      },
      'owner',
    );
    const reply = (input: Partial<ExecutionReply>) =>
      store.replyExecution(
        id,
        state.id,
        {
          stepId: state.pending!.stepId,
          values: {},
          cancel: false,
          ...input,
        },
        'owner',
      );
    const page = store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
    state = await reply({ action: 'selectionButton', source: '0' });
    if (action === 'ADD') {
      expect(state.pending?.dialog.kind).toBe('input');
      if (state.pending?.dialog.kind !== 'input') throw Error(state.error);
      expect(state.pending.dialog.fields.map((field) => field.value)).toEqual(['', '']);
    } else expect(state.pending?.dialog.kind, state.error).toBe('aggregate');
    state = await reply({ cancel: true });
    expect(state.pending?.dialog.kind === 'selection' && state.pending.dialog.page).toEqual(page);
    state = await reply({ action: 'selectionButton', source: '1' });
    expect(state.status, state.error).toBe('completed');
  },
);

test('configured RETURN_ROWS and NULL use the existing authoritative return contract, not client values', async () => {
  const f = fixture('selection');
  let state = await f.start({ RETURN_TO: f.fn.id, KEEP: 'parent' });
  const page = f.store.queryExecution(f.id, state.id, state.pending!.stepId, {}, 'owner');
  expect(() => f.reply(state, { action: 'selectionButton', source: '0', selections: [] })).toThrow(
    '選んで',
  );
  state = await f.reply(state, {
    action: 'selectionButton',
    source: '0',
    selections: [...page.records]
      .reverse()
      .map((row) => ({ key: row.key, revision: row.revision })),
    values: { FORGED: 'ignored' },
  });
  expect(state.status).toBe('waiting');
  const done = await f.reply(state, {
    action: 'selectionButton',
    source: '1',
    values: { FORGED: 'ignored' },
  });
  expect(done.status, done.error).toBe('completed');
  expect(done.result).toMatchObject({
    RETURN_CODE: '10',
    KEEP: 'parent',
    TENANT: 0,
    CODE: '',
    [f.table.id + '.CODE']: 'A<ListSeparator>B',
  });
  expect(done.result).not.toHaveProperty('RETURN_TO');
  expect(done.result).not.toHaveProperty('FORGED');
});

test('CALL before first listing retains live filter input without passing it, and code10 forces the deferred relist', async () => {
  const f = fixture('deferred');
  let state = await f.start({ LEAK: 'parent' });
  state = await f.reply(state, { action: 'selectionButton', source: '0', values: { '0': 'A' } });
  if (state.pending?.dialog.kind !== 'selection') throw Error(state.error);
  expect(state.pending.dialog.lastQuery).toMatchObject({
    offset: 0,
    refresh: expect.any(String),
    filters: '{"0":"A"}',
  });
  expect(state.pending.dialog.filterDraft).toEqual({ '0': 'A' });
  const page = f.store.queryExecution(
    f.id,
    state.id,
    state.pending.stepId,
    {
      filters: state.pending.dialog.lastQuery!.filters,
      refresh: state.pending.dialog.lastQuery!.refresh,
      offset: 0,
    },
    'owner',
  );
  expect(page.records.map((row) => row.key.CODE)).toEqual(['A']);
  await f.reply(state, { cancel: true });
});
