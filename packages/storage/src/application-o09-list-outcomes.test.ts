import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { o09ListOutcomes } from '../../../tests/fixtures/o09-list-outcomes';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

function setup(route: 'Web' | 'imported', multiple: boolean, readCount = 1, handle99 = false) {
  const f = o09ListOutcomes(route === 'imported', multiple);
  f.document.functions.find((fn) => fn.id === f.list)!.attributes.InitialReadCount =
    String(readCount);
  if (handle99)
    f.document.functions.find((fn) => fn.id === f.root)!.scripts[0]!.text = f.document.functions
      .find((fn) => fn.id === f.root)!
      .scripts[0]!.text.replace(
        "if(instance.returnMap.get('RETURN_CODE')==='99') throw Error('O09 failed list closed');",
        "instance.returnMap.put('ObservedCode',instance.returnMap.get('RETURN_CODE'));instance.returnMap.put('RETURN_CODE','00');instance.returnMap.put('RETURN_MESSAGE','parent handled the return');",
      );
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-o09-list-')));
  const id = store.create({ name: route }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const snapshot = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        rows: db
          .prepare('SELECT * FROM ' + quoteIdentifier(physicalTable(db, f.document.id, f.table)))
          .all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      db.close();
    }
  };
  const start = (parameters = {}) =>
    store.startExecution(
      id,
      f.root,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  return { f, store, id, snapshot, start };
}

test.each(['Web', 'imported'] as const)(
  'O09 list %s normal blocks return authoritative single and multiple rows',
  async (route) => {
    for (const multiple of [false, true]) {
      const f = setup(route, multiple);
      const state = await f.start();
      expect(state.status, state.error).toBe('waiting');
      const step = state.pending!.stepId;
      const first = f.store.queryExecution(f.id, state.id, step, {}, 'owner');
      expect(first.readCount).toBe(1);
      expect(first.hasMore).toBe(true);
      const second = f.store.queryExecution(
        f.id,
        state.id,
        step,
        { more: true, offset: 1 },
        'owner',
      );
      expect(second.readCount).toBe(2);
      const page = f.store.queryExecution(f.id, state.id, step, { more: true, offset: 2 }, 'owner');
      expect(page.records).toHaveLength(3);
      expect(page.hasMore).toBe(false);
      const selection = (index: number) => ({
        key: page.records[index]!.key,
        revision: page.records[index]!.revision,
      });
      const done = await f.store.replyExecution(
        f.id,
        state.id,
        {
          stepId: step,
          cancel: false,
          values: {},
          ...(multiple
            ? { action: 'returnRows' as const, selections: [selection(2), selection(0)] }
            : { selection: selection(0) }),
        },
        'owner',
      );
      expect(done.status, done.error).toBe('completed');
      expect(done.result?.RETURN_CODE).toBe(multiple ? '10' : '00');
      expect(multiple ? done.result?.[f.f.table + '.ID'] : done.result?.ID).toBe(
        multiple ? '1<ListSeparator>3' : '1',
      );
      expect(f.snapshot().rows).toHaveLength(3);
    }
  },
);

test.each(['Web', 'imported'] as const)(
  'O09 filter %s malformed numeric condition preserves the wait and valid recovery',
  async (route) => {
    const f = setup(route, true),
      before = f.snapshot();
    const state = await f.start();
    const step = state.pending!.stepId;
    const page = f.store.queryExecution(
      f.id,
      state.id,
      step,
      { filters: '{"1":"0"}', readAll: true },
      'owner',
    );
    expect(page.records).toHaveLength(1); // InitialReadCount=1 remains authoritative for this held block.
    expect(page.hasMore).toBe(true);
    expect(() =>
      f.store.queryExecution(f.id, state.id, step, { filters: '{"1":"bad-number"}' }, 'owner'),
    ).toThrow();
    expect(f.store.executionState(f.id, state.id, 'owner').status).toBe('waiting');
    const recovered = f.store.queryExecution(
      f.id,
      state.id,
      step,
      { filters: '{"1":"999999999999999999.99"}', readAll: true },
      'owner',
    );
    expect(recovered.records.map((row) => row.key.ID)).toEqual(['1']);
    await f.store.cancelExecution(f.id, state.id, 'owner');
    expect(f.snapshot()).toEqual(before);
  },
);

// O09-1106C-02: original XF100 cancels/returns 99 on a read-rule error.
test.each(['Web', 'imported'] as const)(
  'O09-1106C-02 list %s read failure must close the child and fail its explicit parent guard',
  async (route) => {
    const f = setup(route, true),
      before = f.snapshot();
    const state = await f.start({ FAIL_READ: true });
    const step = state.pending!.stepId;
    const first = f.store.queryExecution(f.id, state.id, step, {}, 'owner');
    expect(first.records).toHaveLength(1);
    expect(() =>
      f.store.queryExecution(f.id, state.id, step, { more: true, offset: 1 }, 'owner'),
    ).toThrow('O09 injected second-row failure');
    try {
      await vi.waitFor(() =>
        expect(f.store.executionState(f.id, state.id, 'owner').status).toBe('completed'),
      );
      const done = f.store.executionState(f.id, state.id, 'owner');
      expect(done.result?.RETURN_CODE).toBe('99');
      expect(done.logs.join('\n')).toContain('O09 failed list closed'); // parent explicitly throws on99
      expect(done.pending).toBeUndefined();
      expect(done.logs.join('\n')).toContain('O09 injected second-row failure');
      expect(f.snapshot()).toEqual(before);
    } finally {
      await f.store.cancelExecution(f.id, state.id, 'owner');
    }
  },
);

test.each(['Web', 'imported'] as const)(
  'XF100 %s initial read failure resumes a parent that handles 99 without poisoning it',
  async (route) => {
    const f = setup(route, true, 2, true),
      before = f.snapshot();
    const state = await f.start({ FAIL_READ: true });
    expect(() =>
      f.store.queryExecution(f.id, state.id, state.pending!.stepId, {}, 'owner'),
    ).toThrow('O09 injected second-row failure');
    await vi.waitFor(() =>
      expect(f.store.executionState(f.id, state.id, 'owner').status).toBe('completed'),
    );
    expect(f.store.executionState(f.id, state.id, 'owner').result).toMatchObject({
      ObservedCode: '99',
      RETURN_CODE: '99',
      RETURN_MESSAGE: 'parent handled the return',
    }); // XF000 retains the source sticky 99, but the parent resumed.
    // Native cancelWithScriptException displays its diagnostic before the parent
    // resumes (XF100.java:855–867). Parent Map replacement cannot hide that log.
    expect(
      f.store
        .executionState(f.id, state.id, 'owner')
        .logs.some((line) => line.includes('O09 injected second-row failure')),
    ).toBe(true);
    expect(f.snapshot()).toEqual(before);
  },
);

test.each(['Web', 'imported'] as const)(
  'XF100 %s async continued and read-all failures unwind the same terminal owner',
  async (route) => {
    for (const readCount of [1, 0]) {
      const f = setup(route, true, readCount),
        before = f.snapshot();
      let state = await f.start({ FAIL_READ: true });
      if (readCount === 1) {
        state = await f.store.replyExecution(
          f.id,
          state.id,
          {
            stepId: state.pending!.stepId,
            cancel: false,
            values: {},
            action: 'selectionQuery',
            query: { search: '', offset: 0, direction: 'asc' },
          },
          'owner',
        );
        expect(state.status).toBe('waiting');
      }
      const done = await f.store.replyExecution(
        f.id,
        state.id,
        {
          stepId: state.pending!.stepId,
          cancel: false,
          values: {},
          action: 'selectionQuery',
          query: {
            search: '',
            offset: readCount ? 1 : 0,
            direction: 'asc',
            ...(readCount ? { more: true } : { readAll: true }),
          },
        },
        'owner',
      );
      expect(done.status).toBe('completed');
      expect(done.result?.RETURN_CODE).toBe('99');
      expect(done.logs.join('\n')).toContain('O09 failed list closed');
      expect(f.snapshot()).toEqual(before);
    }
  },
);

test.each(['Web', 'imported'] as const)(
  'O09 list %s cancel after a real read discards all provisional SQL state',
  async (route) => {
    const f = setup(route, true),
      before = f.snapshot();
    const state = await f.start();
    const page = f.store.queryExecution(f.id, state.id, state.pending!.stepId, {}, 'owner');
    expect(page.records).toHaveLength(1);
    const done = await f.store.cancelExecution(f.id, state.id, 'owner');
    expect(done.status).toBe('cancelled');
    expect(f.snapshot()).toEqual(before);
  },
);

test.each(['Web', 'imported'] as const)(
  'O09 list %s conflicting cached offers cannot overwrite a later read-rule write',
  async (route) => {
    for (const multiple of [false, true]) {
      const f = setup(route, multiple),
        before = f.snapshot();
      const state = await f.start({ CONFLICT: true });
      const step = state.pending!.stepId;
      const first = f.store.queryExecution(f.id, state.id, step, {}, 'owner');
      const held = { key: first.records[0]!.key, revision: first.records[0]!.revision };
      const page = f.store.queryExecution(f.id, state.id, step, { more: true, offset: 1 }, 'owner');
      expect(page.records).toHaveLength(2);
      expect(() =>
        f.store.replyExecution(
          f.id,
          state.id,
          {
            stepId: step,
            cancel: false,
            values: {},
            ...(multiple
              ? { action: 'returnRows' as const, selections: [held] }
              : { selection: held }),
          },
          'owner',
        ),
      ).toThrow(/選び直|再検索/);
      expect(f.store.executionState(f.id, state.id, 'owner').status).toBe('waiting');
      const done = await f.store.cancelExecution(f.id, state.id, 'owner');
      expect(done.status).toBe('cancelled');
      expect(f.snapshot()).toEqual(before);
    }
  },
);
