import { test, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newFunction, xf100ListsOnOpen } from '@xtea/model';
import { fieldOptionsFixture } from '../../../tests/fixtures/field-options';
import { initialListingFixture } from '../../../tests/fixtures/initial-listing';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

test('original first-editable-filter condition: default, explicit T, hidden and non-editable filters', () => {
  const f = initialListingFixture();
  const fn = f.selection;
  expect(xf100ListsOnOpen(fn)).toBe(false);
  fn.attributes.InitialListing = 'F';
  expect(xf100ListsOnOpen(fn)).toBe(false);
  fn.attributes.InitialListing = 'T';
  expect(xf100ListsOnOpen(fn)).toBe(true);
  delete fn.attributes.InitialListing;
  fn.filters[0]!.options = 'SCAN,NON_EDITABLE';
  expect(xf100ListsOnOpen(fn)).toBe(true);
  fn.filters[0]!.options = 'HIDDEN';
  expect(xf100ListsOnOpen(fn)).toBe(true);
  fn.filters = [];
  expect(xf100ListsOnOpen(fn)).toBe(true);
});

test('direct and held filter preparation resolves session defaults and KUBUN/BOOLEAN before any list read', async () => {
  const f = fieldOptionsFixture('Preflight');
  f.list.filters[0]!.options = 'EQ,VALUE(SESSION_ATTRIBUTE:InitialState)';
  f.document.scripts = [
    {
      id: 'login',
      name: 'login',
      event: 'LoginScript',
      phase: '',
      attributes: {},
      text: "session.setAttribute('InitialState','A');",
    },
  ];
  const root = newFunction('Preflight_Start', f.table, 'XF000');
  root.table = '';
  root.scripts = [
    {
      id: 'call',
      name: 'call',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.callFunction('${f.list.id}');`,
    },
  ];
  f.document.functions.push(root);
  const dir = mkdtempSync(join(tmpdir(), 'xtea-preflight-'));
  const store = new ProjectStore(dir);
  const id = store.create({ name: '候補と既定値' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const db = openDatabase(join(dir, id, 'data.sqlite3'));
  try {
    const codes = quoteIdentifier(physicalTable(db, f.document.id, f.variants.id));
    const addCode = db.prepare(
      'INSERT INTO ' + codes + ' (IDUSERKUBUN,KBUSERKUBUN,TXUSERKUBUN,SQLIST) VALUES (?,?,?,?)',
    );
    addCode.run('STATUS', 'A', '受付', 1);
    addCode.run('STATUS', 'Z', '最後', 2);
    store.writeApplicationRecord(id, f.edit.id, 'create', {
      definitionRevision: 1,
      values: {
        ID: 'ONE',
        STATE: 'A',
        CHANNEL: 'email',
        CONFIRM: '',
        AMOUNT: '1.5',
      },
    });
    const table = quoteIdentifier(physicalTable(db, f.document.id, f.table.id));
    const before = Number(db.prepare('SELECT total_changes() AS n').get()!.n);
    const direct = store.applicationFieldOptions(id, f.list.id);
    expect(direct.filterMetadata?.filterDefaults['0']).toBe('A');
    expect(
      store.applicationFieldOptions(
        id,
        f.list.id,
        'owner',
        JSON.stringify({ [f.table.id + '.STATE']: 'Z' }),
      ).filterMetadata?.filterDefaults['0'],
    ).toBe('Z');
    expect(() => store.applicationFieldOptions(id, f.list.id, 'owner', '{"UNKNOWN":"Z"}')).toThrow(
      '検索条件以外',
    );
    expect(direct.filterMetadata?.fieldChoices[f.table.id + '.STATE']?.items[0]?.label).toBe(
      '受付',
    );
    expect(
      direct.filterMetadata?.fieldChoices[f.table.id + '.CONFIRM']?.items.map((row) => row.value),
    ).toEqual(['Y', '']);
    expect(Number(db.prepare('SELECT total_changes() AS n').get()!.n)).toBe(before);
    expect(db.prepare('SELECT ID FROM ' + table).all()).toHaveLength(1);
    const state = await store.startExecution(
      id,
      root.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      },
      'owner',
    );
    if (state.pending?.dialog.kind !== 'selection') throw new Error('selection expected');
    expect(state.pending.dialog.metadata).toMatchObject(direct.filterMetadata!);
    expect(state.pending.dialog.page).toBeUndefined();
    expect(Number(db.prepare('SELECT total_changes() AS n').get()!.n)).toBe(before);
    const page = store.queryExecution(
      id,
      state.id,
      state.pending.stepId,
      { filters: JSON.stringify({ 1: '' }) },
      'owner',
    );
    expect(page.records.map((row) => row.key.ID)).toEqual(['ONE']);
    await store.cancelExecution(id, state.id, 'owner');
  } finally {
    db.close();
  }
});

test('unavailable USER_ATTRIBUTE defaults remain explicit errors, not silent empty filters', () => {
  const f = initialListingFixture('UserDefault');
  f.selection.filters[0]!.options = 'EQ,VALUE(USER_ATTRIBUTE:ID)';
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-user-filter-')));
  const id = store.create({ name: '利用者属性' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  expect(store.applicationFieldOptions(id, f.selection.id).filterMetadata?.diagnostic).toContain(
    '利用者の選択・認証',
  );
});

test('unresolved editable default stays diagnosed on held launch and manual input recovers', async () => {
  const f = initialListingFixture('HeldRecovery');
  f.selection.filters[0]!.options = 'EQ,VALUE(USER_ATTRIBUTE:ID)';
  const root = newFunction('HeldRecovery_Start', f.table, 'XF000');
  root.table = '';
  root.scripts = [
    {
      id: 'call',
      name: 'call',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.callFunction('${f.selection.id}');`,
    },
  ];
  // Replace the existing start function, not a second function with the same ID.
  f.document.functions = f.document.functions.map((fn) => (fn.id === root.id ? root : fn));
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-recover-')));
  const id = store.create({ name: 'recover' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const state = await store.startExecution(
    id,
    root.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  if (state.pending?.dialog.kind !== 'selection') throw new Error('selection expected');
  expect(state.pending.dialog.metadata?.diagnostic).toContain('利用者の選択・認証');
  expect(() => store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner')).toThrow(
    '利用者の選択・認証',
  );
  const page = store.queryExecution(
    id,
    state.id,
    state.pending.stepId,
    { filters: '{"0":"MANUAL"}' },
    'owner',
  );
  expect(page.total).toBe(0);
  await store.cancelExecution(id, state.id, 'owner');
});

test('a principal without the named attribute gets the same held recovery, not a failed launch', async () => {
  const f = initialListingFixture('HeldMissingName');
  f.selection.filters[0]!.options = 'EQ,VALUE(USER_ATTRIBUTE:Name)';
  const root = newFunction('HeldMissingName_Start', f.table, 'XF000');
  root.table = '';
  root.scripts = [
    {
      id: 'call',
      name: 'call',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.callFunction('${f.selection.id}');`,
    },
  ];
  f.document.functions = f.document.functions.map((fn) => (fn.id === root.id ? root : fn));
  // Like an authenticated owner: an ID, but no Name or EmployeeNo.
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-missing-name-')), () => ({
    ID: 'owner-id',
  }));
  const id = store.create({ name: 'missing name' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const state = await store.startExecution(
    id,
    root.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  if (state.pending?.dialog.kind !== 'selection') throw new Error('selection expected');
  expect(state.pending.dialog.metadata?.diagnostic).toContain('利用者属性が初期化されていません');
  expect(() => store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner')).toThrow(
    '利用者属性が初期化されていません',
  );
  const page = store.queryExecution(
    id,
    state.id,
    state.pending.stepId,
    { filters: '{"0":"MANUAL"}' },
    'owner',
  );
  expect(page.total).toBe(0);
  await store.cancelExecution(id, state.id, 'owner');
});

test('InitialReadCount validates invalid and boundary values; zero retains unblocked listing', () => {
  const f = initialListingFixture('ReadBoundaries', 3);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-read-boundaries-')));
  const id = store.create({ name: 'count' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  for (const value of ['-1', '1.5', 'x', '9007199254740992']) {
    f.selection.attributes.InitialReadCount = value;
    const revision = store.application(id).revision;
    store.saveApplication(id, revision, f.definition);
    // Invalid drafts stay editable, but cannot replace the working active list.
    expect(() => store.applyApplication(id, revision + 1, f.document.id)).toThrow(
      'InitialReadCount',
    );
    expect(store.application(id).activeRevision).toBe(1);
    expect(store.applicationList(id, f.selection.id, {}).limit).toBe(50);
  }
  for (const [value, expected] of [
    ['0', 50],
    ['1', 1],
    ['1000', 1000],
  ] as const) {
    f.selection.attributes.InitialReadCount = value;
    const revision = store.application(id).revision;
    store.saveApplication(id, revision, f.definition);
    store.applyApplication(id, revision + 1, f.document.id);
    expect(store.applicationList(id, f.selection.id, {}).limit).toBe(expected);
  }
});

test('InitialReadCount retains read position and rows across held confirmations without repeating reads', async () => {
  const f = initialListingFixture('ReadBlocks', 3);
  f.selection.attributes.InitialReadCount = '1';
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-read-blocks-')));
  const id = store.create({ name: 'blocks' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const state = await store.startExecution(
    id,
    f.root.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  if (state.pending?.dialog.kind !== 'selection') throw new Error('selection expected');
  const step = state.pending.stepId;
  const first = store.queryExecution(id, state.id, step, {}, 'owner');
  expect(first.records).toHaveLength(1);
  expect(first.readCount).toBe(1);
  expect(first.hasMore).toBe(true);
  expect(store.queryExecution(id, state.id, step, {}, 'owner')).toEqual(first);
  expect(() =>
    store.queryExecution(id, state.id, step, { offset: 2, more: true }, 'owner'),
  ).toThrow('読取位置');
  const second = store.queryExecution(id, state.id, step, { offset: 1, more: true }, 'owner');
  expect(second.records).toHaveLength(2);
  expect(second.readCount).toBe(2);
  const third = store.queryExecution(id, state.id, step, { offset: 2, more: true }, 'owner');
  expect(third.records).toHaveLength(3);
  expect(third.hasMore).toBe(false);
  expect(() =>
    store.queryExecution(id, state.id, step, { offset: 3, more: true }, 'owner'),
  ).toThrow('読取位置');
  await store.cancelExecution(id, state.id, 'owner');
});

test('direct XF100 starts the same held selector and auto-returns its only row', async () => {
  const f = initialListingFixture('DirectAuto', 1);
  f.selection.buttons = [];
  f.selection.attributes.ProcessRowIfOnlyOne = 'T';
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-direct-auto-')));
  const id = store.create({ name: 'direct' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  // Direct listing does not create business data; seed it via the root once.
  const seeded = await store.startExecution(
    id,
    f.root.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  if (!seeded.pending) throw new Error('selection expected');
  await store.replyExecution(
    id,
    seeded.id,
    { stepId: seeded.pending.stepId, cancel: true, values: {} },
    'owner',
  );
  const state = await store.startExecution(
    id,
    f.selection.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  if (state.pending?.dialog.kind !== 'selection') throw new Error('selection expected');
  expect(state.pending.dialog.page).toBeUndefined();
  const page = store.queryExecution(id, state.id, state.pending.stepId, {}, 'owner');
  expect(page.records).toHaveLength(1);
  expect((await store.awaitExecutionState(id, state.id, 'owner')).status).toBe('completed');
});

test('one-row automatic return consumes selection step once, zero/multiple do not', async () => {
  for (const count of [0, 1, 2]) {
    const f = initialListingFixture('AutoRows' + count, count);
    f.selection.buttons = [];
    f.selection.attributes.ProcessRowIfOnlyOne = 'T';
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-auto-row-')));
    const id = store.create({ name: 'auto' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const state = await store.startExecution(
      id,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    if (state.pending?.dialog.kind !== 'selection') throw new Error('selection expected');
    const page = store.queryExecution(id, state.id, state.pending.stepId, {}, 'owner');
    expect(page.records).toHaveLength(count);
    if (count === 1) {
      const result = await store.awaitExecutionState(id, state.id, 'owner');
      expect(result.status).toBe('completed');
      expect(result.result?.RETURN_CODE).toBeDefined();
      expect(() => store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner')).toThrow(
        '終了',
      );
    } else {
      expect(store.executionState(id, state.id, 'owner').pending?.stepId).toBe(
        state.pending.stepId,
      );
      await store.cancelExecution(id, state.id, 'owner');
    }
  }
});

test('one-row checkbox mode marks only its row without sending RETURN_ROWS automatically', async () => {
  const f = initialListingFixture('AutoCheck', 1);
  f.selection.attributes.ProcessRowIfOnlyOne = 'T';
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-auto-check-')));
  const id = store.create({ name: 'check' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const state = await store.startExecution(
    id,
    f.root.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  const page = store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
  const current = store.executionState(id, state.id, 'owner');
  expect(current.pending?.stepId).toBe(state.pending!.stepId);
  if (current.pending?.dialog.kind !== 'selection') throw new Error('selection expected');
  expect(current.pending.dialog.selected?.[0]?.key).toEqual(page.records[0]!.key);
  await store.cancelExecution(id, state.id, 'owner');
});

test('one-row DetailFunction calls child once, handles cancellation and RETURN_TO without recursion', async () => {
  for (const cancelled of [true, false]) {
    const f = initialListingFixture('ChildAuto' + cancelled, 1);
    f.selection.buttons = [];
    f.selection.attributes.ProcessRowIfOnlyOne = 'T';
    const child = newFunction('ChildAuto_Action', f.table, 'XF000');
    child.table = '';
    child.scripts = [
      {
        id: 'act',
        name: 'act',
        event: 'execute',
        phase: '',
        attributes: {},
        text: cancelled
          ? "instance.cancelWithMessage('child cancelled');"
          : "instance.returnMap.put('RETURN_TO','EXTERNAL');",
      },
    ];
    f.document.functions.push(child);
    f.selection.attributes.DetailFunction = child.id;
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-child-auto-')));
    const id = store.create({ name: 'child' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const state = await store.startExecution(
      id,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    if (state.pending?.dialog.kind !== 'selection')
      throw new Error('selection expected: ' + JSON.stringify(state));
    store.queryExecution(id, state.id, state.pending.stepId, {}, 'owner');
    const next = await store.awaitExecutionState(id, state.id, 'owner');
    if (cancelled) {
      expect(next.pending?.dialog.kind).toBe('selection');
      expect(next.pending?.stepId).not.toBe(state.pending.stepId);
      expect(next.logs.join(' ')).toContain('child cancelled');
      const closed = await store.replyExecution(
        id,
        state.id,
        { stepId: next.pending!.stepId, cancel: true, values: {} },
        'owner',
      );
      expect(closed.status).toBe('completed');
    } else {
      expect(next.status).toBe('completed');
      expect(next.result?.RETURN_TO).toBe('EXTERNAL');
    }
  }
});

test('incomplete one-row block defers automatic action until read-more or decline', async () => {
  const f = initialListingFixture('DeferredAuto', 2);
  f.selection.buttons = [];
  f.selection.attributes.ProcessRowIfOnlyOne = 'T';
  f.selection.attributes.InitialReadCount = '1';
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-auto-block-')));
  const id = store.create({ name: 'block' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const start = () =>
    store.startExecution(
      id,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
  let state = await start();
  const first = store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
  expect(first.hasMore).toBe(true);
  expect(store.executionState(id, state.id, 'owner').pending?.stepId).toBe(state.pending!.stepId);
  const both = store.queryExecution(
    id,
    state.id,
    state.pending!.stepId,
    { offset: 1, more: true },
    'owner',
  );
  expect(both.records).toHaveLength(2);
  expect(store.executionState(id, state.id, 'owner').pending?.stepId).toBe(state.pending!.stepId);
  await store.replyExecution(
    id,
    state.id,
    { stepId: state.pending!.stepId, cancel: true, values: {} },
    'owner',
  );
  state = await start();
  store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
  const declined = store.queryExecution(
    id,
    state.id,
    state.pending!.stepId,
    { offset: 1 },
    'owner',
  );
  expect(declined.records).toHaveLength(1);
  expect(declined.hasMore).toBe(false);
  expect((await store.awaitExecutionState(id, state.id, 'owner')).status).toBe('completed');
});

test('nested and direct XF100 start without list rules; explicit query retains page and server offers', async () => {
  const f = initialListingFixture('InitialTest');
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-initial-')));
  const id = store.create({ name: '初期一覧' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const start = (functionId: string) =>
    store.startExecution(
      id,
      functionId,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      },
      'owner',
    );
  const snapshot = () =>
    store.applicationList(id, f.observer.id, {}, 'owner').records[0]?.values[f.table.id + '.LABEL'];
  let state = await start(f.root.id);
  expect(state.pending?.dialog.kind).toBe('selection');
  state = await store.replyExecution(
    id,
    state.id,
    { stepId: state.pending!.stepId, cancel: true, values: {} },
    'owner',
  );
  expect(state.status).toBe('completed');
  expect(snapshot()).toBe('row1'); // Closing without searching did not invoke BR().
  state = await start(f.root.id);
  const step = state.pending!.stepId;
  expect(() =>
    store.replyExecution(
      id,
      state.id,
      {
        stepId: step,
        cancel: false,
        action: 'returnRows',
        values: {},
        selections: [{ key: { ID: '1' }, revision: 'forged' }],
      },
      'owner',
    ),
  ).toThrow('選び直して');
  const page = store.queryExecution(id, state.id, step, {}, 'owner');
  expect(page.total).toBe(3);
  const recovered = store.executionState(id, state.id, 'owner');
  if (recovered.pending?.dialog.kind !== 'selection') throw new Error('selection expected');
  expect(recovered.pending.dialog.page).toEqual(page);
  expect(recovered.pending.dialog.lastQuery).toEqual({});
  // Re-reading the state is not another query or read-rule invocation.
  expect(store.executionState(id, state.id, 'owner').pending).toEqual(recovered.pending);
  const first = page.records[0]!;
  store.queryExecution(id, state.id, step, { filters: JSON.stringify({ 0: 'row2' }) }, 'owner');
  const filtered = store.executionState(id, state.id, 'owner').pending?.dialog;
  if (filtered?.kind !== 'selection') throw new Error('selection expected');
  expect(filtered.lastQuery?.filters).toBe('{"0":"row2"}');
  expect(() =>
    store.replyExecution(
      id,
      state.id,
      {
        stepId: step,
        cancel: false,
        action: 'returnRows',
        selections: [{ key: first.key, revision: first.revision }],
        values: {},
      },
      'owner',
    ),
  ).toThrow('選び直して');
  state = await store.replyExecution(
    id,
    state.id,
    { stepId: step, cancel: true, values: {} },
    'owner',
  );
  expect(state.status).toBe('completed');
  expect(snapshot()).toBe('read');
  // The direct /records endpoint is itself an explicit read; startExecution currently admits
  // XF000/200/300 only, so direct XF100 start remains an independent routing dependency.
  expect(store.applicationList(id, f.observer.id, {}, 'owner').total).toBe(3);
});
