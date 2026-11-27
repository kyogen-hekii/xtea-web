import { test, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newField, newFunction } from '@xtea/model';
import { initialListingFixture } from '../../../tests/fixtures/initial-listing';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

function setup(prefix: string, count: number) {
  const f = initialListingFixture(prefix, count);
  const directory = mkdtempSync(join(tmpdir(), 'xtea-read-state-'));
  const store = new ProjectStore(directory);
  const id = store.create({ name: prefix }).id;
  const persist = () => {
    const revision = store.application(id).revision;
    store.saveApplication(id, revision, f.definition);
    store.applyApplication(id, revision + 1, f.document.id);
    return revision + 1;
  };
  const start = (functionId: string, revision: number) =>
    store.startExecution(
      id,
      functionId,
      { requestId: randomUUID(), definitionRevision: revision, parameters: {} },
      'owner',
    );
  return { f, store, id, directory, persist, start };
}

test('one rule VM survives all XF100 blocks and accumulated computed ordering is global', async () => {
  const { f, store, id, persist, start } = setup('CarryRows', 3);
  f.table.fields.push({ ...newField('RANK', 'rule rank'), type: 'INTEGER', virtual: true });
  f.selection.columns.push({
    source: f.table.id + '.RANK',
    caption: 'rank',
    options: '',
    visible: true,
  });
  f.selection.filters = [];
  f.selection.attributes.InitialReadCount = '1';
  f.selection.attributes.OrderBy = f.table.id + '.RANK(A)';
  f.selection.scripts = [
    {
      id: 'state',
      name: 'state',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `globalThis.xteaRowReads = (globalThis.xteaRowReads || 0) + 1;
      ${f.table.id}_RANK.value = ({1:30,2:10,3:20})[Number(${f.table.id}_ID.value)];
      if (globalThis.xteaRowReads === 2) ${f.table.id}_LABEL.value = 'retained VM';`,
    },
  ];
  const revision = persist();
  const state = await start(f.root.id, revision);
  const step = state.pending!.stepId;
  const first = store.queryExecution(id, state.id, step, {}, 'owner');
  expect(first.records.map((row) => row.key.ID)).toEqual(['1']);
  const second = store.queryExecution(id, state.id, step, { offset: 1, more: true }, 'owner');
  expect(second.records.map((row) => row.key.ID)).toEqual(['2', '1']);
  expect(second.records[0]!.values[f.table.id + '.LABEL']).toBe('retained VM');
  const third = store.queryExecution(id, state.id, step, { offset: 2, more: true }, 'owner');
  expect(third.records.map((row) => row.key.ID)).toEqual(['2', '3', '1']);
  expect(third.readCount).toBe(3);
  expect(store.executionState(id, state.id, 'owner').pending?.dialog.kind).toBe('selection');
  await store.replyExecution(id, state.id, { stepId: step, cancel: true, values: {} }, 'owner');
});

test('1001 source rows continue without XF310 batch ceiling; zero reads them all without confirmation', async () => {
  const { f, store, id, directory, persist, start } = setup('BoundaryRows', 0);
  f.selection.buttons = [];
  f.selection.attributes.InitialReadCount = '1000';
  f.selection.scripts = [
    {
      id: 'last',
      name: 'last',
      event: 'AR',
      phase: 'BR()',
      attributes: {},
      text: `if (Number(${f.table.id}_ID.value) === 1001) session.setAttribute('LastRead','yes');`,
    },
  ];
  const revision = persist();
  const db = openDatabase(join(directory, id, 'data.sqlite3'));
  try {
    const table = quoteIdentifier(physicalTable(db, f.document.id, f.table.id));
    const insert = db.prepare('INSERT INTO ' + table + ' (ID,LABEL,AMOUNT) VALUES (?,?,?)');
    db.exec('BEGIN');
    for (let index = 1; index <= 1001; index++) insert.run(index, 'row' + index, '0.00');
    db.exec('COMMIT');
  } finally {
    db.close();
  }
  const state = await start(f.selection.id, revision);
  const step = state.pending!.stepId;
  const first = store.queryExecution(id, state.id, step, {}, 'owner');
  expect(first.records).toHaveLength(1000);
  expect(first.readCount).toBe(1000);
  expect(first.hasMore).toBe(true);
  const full = store.queryExecution(id, state.id, step, { offset: 1000, more: true }, 'owner');
  expect(full.records).toHaveLength(1001);
  expect(full.records[1000]!.key.ID).toBe('1001');
  expect(full.hasMore).toBe(false);
  await store.replyExecution(id, state.id, { stepId: step, cancel: true, values: {} }, 'owner');
  expect(store.activeApplication(id, 'owner').session.attributes.LastRead).toBe('yes');
  f.selection.attributes.InitialReadCount = '1001';
  const exactRevision = persist();
  const exactRun = await start(f.selection.id, exactRevision);
  const exact = store.queryExecution(id, exactRun.id, exactRun.pending!.stepId, {}, 'owner');
  expect(exact.records).toHaveLength(1001);
  expect(exact.hasMore).toBe(false);
  await store.replyExecution(
    id,
    exactRun.id,
    { stepId: exactRun.pending!.stepId, cancel: true, values: {} },
    'owner',
  );
  f.selection.attributes.InitialReadCount = '0';
  persist();
  const all = store.applicationList(id, f.selection.id, { readAll: true }, 'owner');
  expect(all.readCount).toBe(1001);
  expect(all.records).toHaveLength(50); // Full read, paged presentation.
  expect(all.total).toBe(1001);
  expect(all.hasMore).toBe(false);
  expect(
    store.applicationList(id, f.selection.id, { offset: 1000 }, 'owner').records[0]!.key.ID,
  ).toBe('1001');
}, 60000);

test('direct zero-count pages a full read without repeating its rules until explicit refresh', async () => {
  const { f, store, id, persist, start } = setup('DirectAllPages', 52);
  f.observer.scripts = [
    {
      id: 'count',
      name: 'count',
      event: 'AR',
      phase: 'BR()',
      attributes: {},
      text: `if (Number(${f.table.id}_ID.value) === 1) session.setAttribute('ReadTimes',
      String(Number(session.getAttribute('ReadTimes') || 0) + 1));`,
    },
  ];
  const revision = persist();
  const seed = await start(f.root.id, revision);
  await store.replyExecution(
    id,
    seed.id,
    { stepId: seed.pending!.stepId, cancel: true, values: {} },
    'owner',
  );
  const refresh = randomUUID();
  const first = store.applicationList(id, f.observer.id, { refresh }, 'owner');
  expect(first.readCount).toBe(50);
  expect(first.records).toHaveLength(50);
  const second = store.applicationList(
    id,
    f.observer.id,
    { refresh, offset: 50, more: true },
    'owner',
  );
  expect(second.records.map((record) => record.key.ID)).toEqual(['51', '52']);
  expect(store.activeApplication(id, 'owner').session.attributes.ReadTimes).toBe('1');
  expect(store.applicationList(id, f.observer.id, { refresh }, 'owner').records).toEqual(
    first.records,
  );
  expect(first.readCount).toBe(50); // an earlier response remains immutable
  store.applicationList(id, f.observer.id, { refresh: randomUUID() }, 'owner');
  expect(store.activeApplication(id, 'owner').session.attributes.ReadTimes).toBe('2');
});

test('same-request replay is idempotent but a new explicit refresh rereads the same filters', async () => {
  const { f, store, id, persist, start } = setup('ReloadRows', 1);
  f.selection.buttons = [];
  const revision = persist();
  const state = await start(f.root.id, revision);
  const step = state.pending!.stepId;
  const query = { refresh: randomUUID() };
  const first = store.queryExecution(id, state.id, step, query, 'owner');
  expect(first.records[0]!.values[f.table.id + '.LABEL']).toBe('row1');
  expect(store.queryExecution(id, state.id, step, query, 'owner')).toEqual(first);
  expect(store.executionState(id, state.id, 'owner').pending?.dialog.kind).toBe('selection');
  const fresh = store.queryExecution(id, state.id, step, { refresh: randomUUID() }, 'owner');
  expect(fresh.records[0]!.values[f.table.id + '.LABEL']).toBe('read');
  await store.replyExecution(id, state.id, { stepId: step, cancel: true, values: {} }, 'owner');
});

test('post-write CALL relists with stored filters once even when initial listing is deferred', async () => {
  const { f, store, id, persist, start } = setup('CallRelist', 1);
  f.selection.buttons = [];
  f.selection.attributes.ProcessRowIfOnlyOne = 'T';
  f.selection.scripts = [];
  f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
    "instance.parmMap.put('RETURN_TO',instance.getFunctionID());",
    '',
  );
  const child = newFunction('CallRelist_Child', f.table, 'XF000');
  child.table = '';
  child.scripts = [
    {
      id: 'save',
      name: 'save',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `session.setAttribute('ChildCalls',String(Number(session.getAttribute('ChildCalls')||0)+1));
      var change=instance.createTableOperator('Update','${f.table.id}');
      change.addKeyValue('ID',1);change.setValueOf('LABEL','row1 updated');change.execute();
      instance.commit();instance.returnMap.put('RETURN_CODE','20');`,
    },
  ];
  f.document.functions.push(child);
  f.selection.attributes.DetailFunction = child.id;
  const revision = persist();
  const state = await start(f.root.id, revision);
  const firstQuery = { filters: '{"0":"row1"}', refresh: randomUUID() };
  store.queryExecution(id, state.id, state.pending!.stepId, firstQuery, 'owner');
  const after = await store.awaitExecutionState(id, state.id, 'owner');
  if (after.pending?.dialog.kind !== 'selection') throw new Error(JSON.stringify(after));
  expect(after.pending.dialog.page).toBeUndefined();
  expect(after.pending.dialog.lastQuery).toMatchObject({ filters: firstQuery.filters, offset: 0 });
  const relisted = store.queryExecution(
    id,
    state.id,
    after.pending.stepId,
    { ...after.pending.dialog.lastQuery!, offset: 0, more: undefined },
    'owner',
  );
  expect(relisted.records[0]!.values[f.table.id + '.LABEL']).toBe('row1 updated');
  expect(store.executionState(id, state.id, 'owner').pending?.stepId).toBe(after.pending.stepId);
  await store.replyExecution(
    id,
    state.id,
    { stepId: after.pending.stepId, cancel: true, values: {} },
    'owner',
  );
  expect(store.activeApplication(id, 'owner').session.attributes.ChildCalls).toBe('1');
});

test.each([false, true])(
  'S12f workspace preserves the accepted page and next source key (sparse=%s)',
  async (sparse) => {
    const { f, store, id, directory, persist, start } = setup('RetainedWindow', 0);
    try {
      store.enableSessionWorkspaceRoots();
      f.selection.attributes.InitialListing = 'T';
      f.selection.attributes.InitialReadCount = '0';
      f.selection.filters = [];
      f.selection.scripts = [
        {
          id: 'once',
          name: 'once',
          event: 'AR',
          phase: 'AR()',
          attributes: {},
          text: `
      const id = Number(${f.table.id}_ID.value);
      if (id === 1) {
        const op = instance.createTableOperator('Delete','${f.table.id}');
        op.addKeyValue('ID',40); op.execute();
      }
      if (id === 50) {
        const op = instance.createTableOperator('Insert','${f.table.id}');
        op.addValue('ID',40); op.addValue('LABEL','reinserted'); op.addValue('AMOUNT','1'); op.execute();
      }
    `,
        },
      ];
      if (sparse) {
        f.table.fields.push({ ...newField('EVEN', 'Even'), type: 'INTEGER', virtual: true });
        f.selection.filters = [
          { source: f.table.id + '.EVEN', caption: 'Even', visible: true, options: 'VALUE(1)' },
        ];
        f.selection.scripts[0]!.text += `${f.table.id}_EVEN.value = id % 2;`;
      }
      const revision = persist();
      const db = openDatabase(join(directory, id, 'data.sqlite3'));
      try {
        const table = quoteIdentifier(physicalTable(db, f.document.id, f.table.id));
        const insert = db.prepare('INSERT INTO ' + table + ' (ID,LABEL,AMOUNT) VALUES (?,?,?)');
        for (let key = 1; key <= 223; key++) insert.run(key, String(key), '1');
      } finally {
        db.close();
      }
      let state = await start(f.selection.id, revision);
      const page = () => {
        if (state.pending?.dialog.kind !== 'selection' || !state.pending.dialog.page)
          throw new Error(JSON.stringify(state));
        return state.pending.dialog.page;
      };
      const query = async (offset: number, more?: boolean) => {
        state = await store.replyExecution(
          id,
          state.id,
          {
            stepId: state.pending!.stepId,
            action: 'selectionQuery',
            query: { search: '', direction: 'asc', offset, more },
            cancel: false,
            values: {},
          },
          'owner',
        );
        return page();
      };
      const first = page();
      expect(first.missingCount).toBe(1);
      expect(first.records).toHaveLength(50);
      expect(first.readCount).toBeGreaterThan(50);
      const next = await query(first.readCount!, true);
      expect(next.offset).toBe(50);
      expect(next.loadedCount).toBe(100);
      expect(next.records[0]!.key.ID).not.toBe(first.records[0]!.key.ID);
      const back = await query(0);
      expect(back).toMatchObject({
        offset: 0,
        loadedCount: 100,
        readCount: next.readCount,
        missingCount: 1,
      });
      expect(back.records).toEqual(first.records);
      expect(state.commits).toBe(0);
    } finally {
      await store.closeExecutions();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test('workspace single-row auto-selection does not close a row deleted by its initial read', async () => {
  const { f, store, id, persist, start } = setup('DeletedAutoSelection', 1);
  store.enableSessionWorkspaceRoots();
  f.selection.attributes.InitialListing = 'T';
  f.selection.attributes.ProcessRowIfOnlyOne = 'T';
  delete f.selection.attributes.DetailFunction;
  f.selection.buttons = [];
  f.selection.scripts[0]!.text =
    "var remove = instance.createTableOperator('Delete', '" +
    f.table.id +
    "'); remove.addKeyValue('ID', 1); remove.execute();";
  const revision = persist();
  const state = await start(f.root.id, revision);
  if (state.pending?.dialog.kind !== 'selection') throw new Error(JSON.stringify(state));
  const waiting = await store.replyExecution(
    id,
    state.id,
    {
      stepId: state.pending.stepId,
      action: 'selectionQuery',
      query: { search: '', offset: 0, direction: 'asc' },
      cancel: false,
      values: {},
    },
    'owner',
  );
  expect(waiting.status).toBe('waiting');
  const pending = waiting.pending;
  if (pending?.dialog.kind !== 'selection') throw new Error(JSON.stringify(waiting));
  const page = pending.dialog.page;
  if (!page) throw new Error(JSON.stringify(waiting));
  expect(page.records).toHaveLength(1);
  expect(() =>
    store.replyExecution(
      id,
      state.id,
      {
        stepId: pending.stepId,
        cancel: false,
        values: {},
        selection: { key: page.records[0]!.key, revision: page.records[0]!.revision },
      },
      'owner',
    ),
  ).toThrow();
  expect(store.executionState(id, state.id, 'owner')).toEqual(waiting);
  await store.replyExecution(
    id,
    state.id,
    { stepId: pending.stepId, cancel: true, values: {} },
    'owner',
  );
});

test('auto-CALL with a nested XF100 prompt restores the outer listing page and offers', async () => {
  const { f, store, id, persist, start } = setup('NestedListing', 1);
  f.selection.buttons = [];
  f.selection.attributes.ProcessRowIfOnlyOne = 'T';
  f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
    "instance.parmMap.put('RETURN_TO',instance.getFunctionID());",
    '',
  );
  const child = newFunction('NestedListing_Child', f.table, 'XF000');
  child.table = '';
  child.scripts = [
    {
      id: 'nested',
      name: 'nested',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.callFunction('${f.observer.id}');
      session.setAttribute('NestedCalls',String(Number(session.getAttribute('NestedCalls')||0)+1));`,
    },
  ];
  f.document.functions.push(child);
  f.selection.attributes.DetailFunction = child.id;
  const revision = persist();
  const state = await start(f.root.id, revision);
  const outer = store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
  const nested = await store.awaitExecutionState(id, state.id, 'owner');
  if (nested.pending?.dialog.kind !== 'selection') throw new Error(JSON.stringify(nested));
  expect(nested.pending.dialog.functionId).toBe(f.observer.id);
  const nestedPage = store.queryExecution(id, state.id, nested.pending.stepId, {}, 'owner');
  const returned = await store.replyExecution(
    id,
    state.id,
    {
      stepId: nested.pending.stepId,
      cancel: false,
      values: {},
      selection: { key: nestedPage.records[0]!.key, revision: nestedPage.records[0]!.revision },
    },
    'owner',
  );
  if (returned.pending?.dialog.kind !== 'selection') throw new Error(JSON.stringify(returned));
  expect(returned.pending.dialog.functionId).toBe(f.selection.id);
  expect(returned.pending.dialog.page).toEqual(outer);
  await store.replyExecution(
    id,
    state.id,
    { stepId: returned.pending.stepId, cancel: true, values: {} },
    'owner',
  );
  expect(store.activeApplication(id, 'owner').session.attributes.NestedCalls).toBe('1');
});

test('sorted continuation offers the new row and only still-current old revisions after a read write', async () => {
  const { f, store, id, persist, start } = setup('SortedWriteOffers', 3);
  f.table.fields.push({ ...newField('RANK', 'sort rank'), type: 'INTEGER', virtual: true });
  f.selection.columns.push({
    source: f.table.id + '.RANK',
    caption: 'rank',
    options: '',
    visible: true,
  });
  f.selection.filters = [];
  f.selection.buttons = [];
  f.selection.attributes.InitialReadCount = '1';
  f.selection.attributes.OrderBy = f.table.id + '.RANK(A)';
  f.selection.scripts = [
    {
      id: 'sorted-write',
      name: 'sorted-write',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `${f.table.id}_RANK.value = ({1:30,2:10,3:20})[Number(${f.table.id}_ID.value)];
      session.setAttribute('ReadTimes',String(Number(session.getAttribute('ReadTimes')||0)+1));
      if (Number(${f.table.id}_ID.value) === 2) {
        var op = instance.createTableOperator('Update','${f.table.id}');
        op.addKeyValue('ID',1); op.setValueOf('LABEL','changed by next block'); op.execute();
      }`,
    },
  ];
  const revision = persist();
  const run = await start(f.root.id, revision);
  const step = run.pending!.stepId;
  const refresh = randomUUID();
  const first = store.queryExecution(id, run.id, step, { refresh }, 'owner');
  const second = store.queryExecution(
    id,
    run.id,
    step,
    {
      offset: 1,
      more: true,
      refresh,
    },
    'owner',
  );
  expect(second.records.map((row) => row.key.ID)).toEqual(['2', '1']);
  expect(second.hasMore).toBe(true);
  const stale = second.records[1]!;
  const third = store.queryExecution(id, run.id, step, { refresh, offset: 2, more: true }, 'owner');
  expect(third.records.map((row) => row.key.ID)).toEqual(['2', '3', '1']);
  expect(third.hasMore).toBe(false);
  expect(() =>
    store.replyExecution(
      id,
      run.id,
      {
        stepId: step,
        cancel: false,
        values: {},
        selection: { key: stale.key, revision: stale.revision },
      },
      'owner',
    ),
  ).toThrow('選び直してください');
  const selected = await store.replyExecution(
    id,
    run.id,
    {
      stepId: step,
      cancel: false,
      values: {},
      selection: { key: third.records[1]!.key, revision: third.records[1]!.revision },
    },
    'owner',
  );
  expect(selected.status).toBe('completed');
  expect(store.activeApplication(id, 'owner').session.attributes.ReadTimes).toBe('3');
  expect(first.records[0]!.revision).toBe(stale.revision);
});

test('old-generation continuation and decline reject before touching the newer list, VM or DB', async () => {
  const { f, store, id, directory, persist, start } = setup('GenerationGuard', 2);
  f.selection.buttons = [];
  f.selection.attributes.InitialReadCount = '1';
  f.selection.scripts = [
    {
      id: 'read-count',
      name: 'read-count',
      event: 'AR',
      phase: 'BR()',
      attributes: {},
      text: `session.setAttribute('ReadTimes',String(Number(session.getAttribute('ReadTimes')||0)+1));
      if (Number(${f.table.id}_ID.value) === 2) {
        var op=instance.createTableOperator('Update','${f.table.id}');
        op.addKeyValue('ID',2);op.setValueOf('LABEL','read second');op.execute();
      }`,
    },
  ];
  const revision = persist();
  const run = await start(f.root.id, revision);
  const step = run.pending!.stepId;
  const old = randomUUID(),
    current = randomUUID();
  store.queryExecution(id, run.id, step, { refresh: old }, 'owner');
  const currentPage = store.queryExecution(id, run.id, step, { refresh: current }, 'owner');
  const before = store.executionState(id, run.id, 'owner');
  for (const more of [true, false]) {
    expect(() =>
      store.queryExecution(id, run.id, step, { refresh: old, offset: 1, more }, 'owner'),
    ).toThrow('読取位置');
    expect(store.executionState(id, run.id, 'owner')).toEqual(before);
  }
  const next = store.queryExecution(
    id,
    run.id,
    step,
    { refresh: current, offset: 1, more: true },
    'owner',
  );
  expect(next.records).toHaveLength(2);
  expect(next.records[1]!.key.ID).toBe('2');
  await store.replyExecution(id, run.id, { stepId: step, cancel: true, values: {} }, 'owner');
  expect(store.activeApplication(id, 'owner').session.attributes.ReadTimes).toBe('3');
  const db = openDatabase(join(directory, id, 'data.sqlite3'));
  try {
    const table = quoteIdentifier(physicalTable(db, f.document.id, f.table.id));
    expect(db.prepare('SELECT LABEL FROM ' + table + ' WHERE ID=2').get()!.LABEL).toBe(
      'read second',
    );
  } finally {
    db.close();
  }
  expect(currentPage.hasMore).toBe(true);
});

test('stale and wrong-position declines never become reads; valid decline replays without VM writes', async () => {
  const { f, store, id, directory, persist, start } = setup('DeclineOffsetGuard', 3);
  f.selection.buttons = [];
  f.selection.attributes.InitialReadCount = '1';
  f.selection.scripts = [
    {
      id: 'read-trace',
      name: 'read-trace',
      event: 'AR',
      phase: 'BR()',
      attributes: {},
      text: `session.setAttribute('ReadTimes', String(Number(session.getAttribute('ReadTimes')||0)+1));
      if (Number(${f.table.id}_ID.value) === 3) {
        var op=instance.createTableOperator('Update','${f.table.id}');
        op.addKeyValue('ID',3);op.setValueOf('LABEL','unexpected read');op.execute();
      }`,
    },
  ];
  const revision = persist();
  const run = await start(f.root.id, revision);
  const step = run.pending!.stepId;
  const old = randomUUID(),
    current = randomUUID();
  store.queryExecution(id, run.id, step, { refresh: old }, 'owner');
  store.queryExecution(id, run.id, step, { refresh: old, offset: 1, more: true }, 'owner');
  const currentPage = store.queryExecution(id, run.id, step, { refresh: current }, 'owner');
  expect(currentPage.readCount).toBe(1);
  const before = store.executionState(id, run.id, 'owner');
  for (const query of [
    { refresh: old, offset: 2, more: false }, // A offered offset 2; B offers offset 1.
    { refresh: old, offset: 2, more: true },
    { refresh: current, offset: 2, more: false },
    { refresh: current, offset: 0, more: false },
  ]) {
    expect(() => store.queryExecution(id, run.id, step, query, 'owner')).toThrow('読取位置');
    expect(store.executionState(id, run.id, 'owner')).toEqual(before);
  }
  const second = store.queryExecution(
    id,
    run.id,
    step,
    { refresh: current, offset: 1, more: true },
    'owner',
  );
  expect(second.readCount).toBe(2);
  expect(second.hasMore).toBe(true);
  expect(
    store.queryExecution(id, run.id, step, { refresh: current, offset: 1, more: true }, 'owner'),
  ).toEqual(second);
  const decline = { refresh: current, offset: 2, more: false };
  const declined = store.queryExecution(id, run.id, step, decline, 'owner');
  expect(declined.records.map((row) => row.key.ID)).toEqual(['1', '2']);
  expect(declined.hasMore).toBe(false);
  expect(store.queryExecution(id, run.id, step, decline, 'owner')).toEqual(declined);
  await store.replyExecution(id, run.id, { stepId: step, cancel: true, values: {} }, 'owner');
  expect(store.activeApplication(id, 'owner').session.attributes.ReadTimes).toBe('4');
  const db = openDatabase(join(directory, id, 'data.sqlite3'));
  try {
    const table = quoteIdentifier(physicalTable(db, f.document.id, f.table.id));
    expect(db.prepare('SELECT LABEL FROM ' + table + ' WHERE ID=3').get()!.LABEL).toBe('row3');
  } finally {
    db.close();
  }
});

test('post-child-update relist starts at source zero after continuation, keeping filters and order', async () => {
  const { f, store, id, persist, start } = setup('ContinuedRelist', 2);
  f.selection.attributes.InitialReadCount = '1';
  f.selection.scripts = [];
  f.selection.buttons = [];
  const child = newFunction('ContinuedRelist_Child', f.table, 'XF000');
  child.table = '';
  child.scripts = [
    {
      id: 'update',
      name: 'update',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `var op=instance.createTableOperator('Update','${f.table.id}');
      op.addKeyValue('ID',2);op.setValueOf('LABEL','row2 child updated');op.execute();
      instance.commit();instance.returnMap.put('RETURN_CODE','20');`,
    },
  ];
  f.document.functions.push(child);
  f.selection.attributes.DetailFunction = child.id;
  f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
    "instance.parmMap.put('RETURN_TO',instance.getFunctionID());",
    '',
  );
  const revision = persist();
  const run = await start(f.root.id, revision);
  const step = run.pending!.stepId;
  const refresh = randomUUID();
  const filters = '{"0":"row"}';
  store.queryExecution(id, run.id, step, { refresh, filters, sort: f.table.id + '.ID' }, 'owner');
  const continued = store.queryExecution(
    id,
    run.id,
    step,
    { refresh, filters, sort: f.table.id + '.ID', offset: 1, more: true },
    'owner',
  );
  const after = await store.replyExecution(
    id,
    run.id,
    {
      stepId: step,
      cancel: false,
      values: {},
      selection: { key: continued.records[1]!.key, revision: continued.records[1]!.revision },
    },
    'owner',
  );
  if (after.pending?.dialog.kind !== 'selection') throw new Error(JSON.stringify(after));
  expect(after.pending.dialog.page).toBeUndefined();
  const relistQuery = after.pending.dialog.lastQuery!;
  expect(relistQuery).toMatchObject({ offset: 0, filters, sort: f.table.id + '.ID' });
  expect(relistQuery.more).toBeUndefined();
  expect(relistQuery.refresh).not.toBe(refresh);
  const first = store.queryExecution(
    id,
    run.id,
    after.pending.stepId,
    { ...relistQuery, offset: 0, more: undefined },
    'owner',
  );
  expect(first.records.map((row) => row.key.ID)).toEqual(['1']);
  expect(first.hasMore).toBe(true);
  const rest = store.queryExecution(
    id,
    run.id,
    after.pending.stepId,
    { ...relistQuery, offset: 1, more: true },
    'owner',
  );
  expect(rest.records.map((row) => row.key.ID)).toEqual(['1', '2']);
  expect(rest.records[1]!.values[f.table.id + '.LABEL']).toBe('row2 child updated');
  await store.replyExecution(
    id,
    run.id,
    { stepId: after.pending.stepId, cancel: true, values: {} },
    'owner',
  );
});

test('normal auto-CALL keeps its list and one child invocation; explicit return closes without reread', async () => {
  const { f, store, id, persist, start } = setup('CallStable', 1);
  f.selection.buttons = [];
  f.selection.attributes.InitialListing = 'T';
  f.selection.attributes.ProcessRowIfOnlyOne = 'T';
  const child = newFunction('CallStable_Detail', f.table, 'XF000');
  child.table = '';
  child.scripts = [
    {
      id: 'return',
      name: 'return',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `const times = Number(session.getAttribute('ChildCalls') || 0) + 1;
      session.setAttribute('ChildCalls',String(times));
      instance.returnMap.put('RETURN_MESSAGE','child ' + times);`,
    },
  ];
  f.document.functions.push(child);
  f.selection.attributes.DetailFunction = child.id;
  f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
    "instance.parmMap.put('RETURN_TO',instance.getFunctionID());",
    '',
  );
  const revision = persist();
  const state = await start(f.root.id, revision);
  const firstStep = state.pending!.stepId;
  const page = store.queryExecution(id, state.id, firstStep, {}, 'owner');
  expect(page.records).toHaveLength(1);
  const after = await store.awaitExecutionState(id, state.id, 'owner');
  if (after.pending?.dialog.kind !== 'selection') throw new Error(JSON.stringify(after));
  expect(after.pending.stepId).not.toBe(firstStep);
  expect(after.pending.dialog.page).toEqual(page);
  expect(after.pending.dialog.message).toBe('child 1');
  expect(store.executionState(id, state.id, 'owner').pending?.stepId).toBe(after.pending.stepId);
  const done = await store.replyExecution(
    id,
    state.id,
    { stepId: after.pending.stepId, cancel: true, values: {} },
    'owner',
  );
  expect(done.status).toBe('completed');
  expect(store.activeApplication(id, 'owner').session.attributes.ChildCalls).toBe('1');
});
