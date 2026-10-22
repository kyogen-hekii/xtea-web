import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { FunctionPreparation, type AggregateDialog, type BatchDialog } from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { runtimePreloadTablesFixture } from '../../../tests/fixtures/runtime-preload-tables';

test('RV-04 imported distinct-table preparations are reused on actual XF310/XF110 activation without preload effects or writes', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'xtea-preload-owners-'));
  const calls = vi.spyOn(FunctionPreparation.prototype, 'prepare');
  const store = new ProjectStore(directory);
  try {
    const id = store.create({ name: 'Native preload owners' }).id;
    const f = runtimePreloadTablesFixture();
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const db = openDatabase(join(directory, id, 'data.sqlite3'));
    try {
      db.prepare(
        'INSERT INTO ' +
          quote(physicalTable(db, f.document.id, 'HEADERS')) +
          ' ("KEY",TITLE) VALUES (?,?)',
      ).run('one', 'header before');
      db.prepare(
        'INSERT INTO ' +
          quote(physicalTable(db, f.document.id, 'LINES')) +
          ' (OWNER,SEQ,TEXT) VALUES (?,?,?)',
      ).run('one', 1, 'detail before');
    } finally {
      db.close();
    }
    const snapshot = () => {
      const db = openDatabase(join(directory, id, 'data.sqlite3'));
      try {
        return {
          rows: f.document.tables.map((table) =>
            db.prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, table.id))).all(),
          ),
          history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
          versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
        };
      } finally {
        db.close();
      }
    };
    const before = snapshot();
    const active = store.activeApplication(id, 'owner');
    expect(active.preload.diagnostics).toEqual([]);
    expect(active.preload.prepared).toEqual([
      { functionId: 'SHEET', type: 'XF310' },
      { functionId: 'BATCH', type: 'XF110' },
    ]);
    expect(active.session.attributes).toEqual({}); // AR script was not evaluated
    expect(snapshot()).toEqual(before);
    const registry = calls.mock.contexts[0] as FunctionPreparation;
    for (const fn of [f.sheet, f.batch]) {
      const plan = registry.prepare(fn.id);
      expect(plan).toHaveProperty('fn.id', fn.id);
      calls.mockClear();
      let state = await store.startExecution(
        id,
        fn.id,
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: fn.type === 'XF310' ? { KEY: 'one' } : {},
        },
        'owner',
      );
      expect(state.status, state.error).toBe('waiting');
      expect(state.pending!.dialog.kind).toBe(fn.type === 'XF310' ? 'aggregate' : 'batch');
      if (state.pending!.dialog.kind === 'aggregate') {
        const dialog = state.pending!.dialog as AggregateDialog;
        expect(dialog.snapshot.header.values['HEADERS.TITLE']).toBe('header before');
        expect(dialog.snapshot.rows[0]!.values['LINES.TEXT']).toBe('detail before');
      }
      const activationCalls = calls.mock.calls.flatMap(([functionId], index) =>
        functionId === fn.id ? [index] : [],
      );
      expect(activationCalls.length).toBeGreaterThan(0);
      for (const index of activationCalls) {
        expect(calls.mock.contexts[index]).toBe(registry);
        expect(calls.mock.results[index]!.value).toBe(plan);
      }
      if (fn.type === 'XF110') {
        state = await store.replyExecution(
          id,
          state.id,
          {
            stepId: state.pending!.stepId,
            cancel: false,
            values: {},
            action: 'batchQuery',
            query: { search: '', offset: 0, direction: 'asc', refresh: randomUUID() },
          },
          'owner',
        );
        expect(state.status, state.error).toBe('waiting');
        const main = state.pending!.dialog as BatchDialog;
        expect(main.page!.records).toHaveLength(1);
        const row = main.page!.records[0]!;
        state = await store.replyExecution(
          id,
          state.id,
          {
            stepId: state.pending!.stepId,
            cancel: false,
            values: {},
            action: 'batchButton',
            source: main.buttons.find((button) => button.action === 'NEXT')!.id,
            selections: [{ key: row.key, revision: row.revision }],
          },
          'owner',
        );
        expect(state.status, state.error).toBe('waiting');
        const edit = state.pending!.dialog as BatchDialog;
        expect(edit.stage).toBe('edit');
        expect(edit.batch!.values).toEqual({ 'BATCHES.GROUP_KEY': 'one', 'BATCHES.COMMENT': null });
      }
      await store.cancelExecution(id, state.id, 'owner');
      expect(snapshot()).toEqual(before);
    }
    expect(store.activeApplication(id, 'owner').preload.diagnostics).toEqual([]);
  } finally {
    await store.closeExecutions();
    calls.mockRestore();
    rmSync(directory, { recursive: true, force: true });
  }
});
