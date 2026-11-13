import { test, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecutionReply, ExecutionState } from '@xtea/model';
import { optionDialogFixture } from '../../../tests/fixtures/option-dialog';
import interactiveReference from '../../../docs/inventory/driver-interactive-1113a-reference.json';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

function setup(prefix = 'Options', text?: string, distinct = false) {
  const m = optionDialogFixture(prefix, distinct);
  if (text) m.root.scripts[0]!.text = text;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-options-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, m.definition);
  store.applyApplication(id, 1, m.document.id);
  const start = () =>
    store.startExecution(
      id,
      m.root.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      },
      'owner',
    );
  const reply = (s: ExecutionState, patch: Partial<ExecutionReply> = {}) =>
    store.replyExecution(
      id,
      s.id,
      {
        stepId: s.pending!.stepId,
        cancel: false,
        values: {},
        ...patch,
      },
      'owner',
    );
  const rows = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return db
        .prepare('SELECT * FROM ' + quoteIdentifier(physicalTable(db, m.document.id, m.table.id)))
        .all();
    } finally {
      db.close();
    }
  };
  return { m, store, id, start, reply, rows };
}

function option(state: ExecutionState) {
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending?.dialog.kind).toBe('option');
  const dialog = state.pending!.dialog;
  if (dialog.kind !== 'option') throw Error('not option');
  return dialog;
}

test.each([
  { prefix: 'Options', distinct: false },
  { prefix: 'AlternativeGraph', distinct: true },
])(
  'OptionDialog complete API, duplicates, same VM and repeated requests: $prefix',
  async ({ prefix, distinct }) => {
    const f = setup(prefix, undefined, distinct);
    let state = await f.start();
    expect(option(state)).toMatchObject({ options: ['Same', 'Same', 'Tail'], width: 62 });
    expect(option(state).options).toEqual(
      interactiveReference.binary.optionRequests[0]!.presented.options,
    );
    expect(f.rows()).toEqual([]);
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
    expect(f.store.activeApplication(f.id, 'owner').execution).toEqual(state);
    state = await f.reply(state, { choice: 1 });
    expect(option(state).options).toEqual(
      interactiveReference.binary.optionRequests[1]!.presented.options,
    );
    expect(option(state).width).toBe(62); // automatic width freezes at the first request
    state = await f.reply(state, { choice: 3 });
    expect(option(state).width).toBe(620);
    state = await f.reply(state, { cancel: true });
    expect(option(state)).toMatchObject({ options: [], width: 30 });
    expect(() => f.reply(state, { choice: 0 })).toThrow('選択肢');
    state = await f.reply(state, { cancel: true });
    expect(state.status, state.error).toBe('completed');
    const native = interactiveReference.binary.optionRequests;
    expect(state.result).toMatchObject({
      FIRST: native[0]!.reply,
      SECOND: native[1]!.reply,
      THIRD: native[2]!.reply,
      EMPTY: native[3]!.reply,
      COUNT: native[2]!.countAfter,
    });
    expect(state.commits).toBe(1);
    expect(f.rows()).toHaveLength(1);
    expect(f.store.activeApplication(f.id, 'owner').session.attributes.OptionRuns).toBe('1');
  },
);

test('invalid, forged, stale and cross-owner option replies do not consume a step or replay writes', async () => {
  const f = setup();
  const first = await f.start();
  const payload = { stepId: first.pending!.stepId, cancel: false, choice: 1, values: {} };
  for (const patch of [
    { choice: undefined },
    { choice: -1 },
    { choice: 0.5 },
    { choice: 3 },
    { action: 'save' as const },
    { source: 'forged' },
    { values: { forged: 'value' } },
    { checked: [] },
    { query: { search: '', offset: 0, direction: 'asc' as const } },
    { selections: [] },
    { cancel: true, choice: 0 },
  ]) {
    expect(() => f.reply(first, { choice: 1, ...patch })).toThrow();
    expect(f.store.executionState(f.id, first.id, 'owner')).toEqual(first);
  }
  expect(() => f.store.replyExecution(f.id, first.id, payload, 'intruder')).toThrow(
    '見つかりません',
  );
  expect(() => f.store.executionState(f.id, first.id, 'intruder')).toThrow('見つかりません');
  expect(() => f.reply(first, { stepId: randomUUID(), choice: 1 })).toThrow('終了');
  const second = await f.reply(first, { choice: 1 });
  expect(await f.reply(first, { choice: 1 })).toEqual(second);
  expect(() => f.reply(first, { choice: 2 })).toThrow('異なる内容');
  expect(f.rows()).toEqual([]);
  await f.store.cancelExecution(f.id, first.id, 'owner');
  expect(f.rows()).toEqual([]);
  expect(() => f.reply(second, { choice: 0 })).toThrow('終了');
});

test('setWidth(0) recalculates default width while preserving options and numeric cancellation', async () => {
  const f = setup(
    'Widths',
    `
    var d=session.getOptionDialog();d.addOption('A');d.setWidth(410);
    instance.returnMap.put('A',d.request('Explicit'));
    d.addOption('Wide word');d.setWidth(0);
    instance.returnMap.put('B',d.request('Automatic'));
    d.setWidth(720);instance.returnMap.put('C',d.request('Changed'));
  `,
  );
  let state = await f.start();
  expect(option(state).width).toBe(410);
  state = await f.reply(state, { cancel: true });
  expect(option(state).width).toBe(102);
  state = await f.reply(state, { choice: 1 });
  expect(option(state).width).toBe(720);
  state = await f.reply(state, { choice: 0 });
  expect(state.status, state.error).toBe('completed');
  expect(state.result).toMatchObject({ A: -1, B: 1, C: 0 });
});
