import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { FunctionPreparation } from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';
import { runtimePreloadFixture } from '../../../tests/fixtures/runtime-preload';

test('C7–C11 applied preparation is reused by menu/direct/child callers, version/project safe, read-only and recoverable', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'xtea-preparation-'));
  const calls = vi.spyOn(FunctionPreparation.prototype, 'prepare');
  try {
    const store = new ProjectStore(directory);
    const id = store.create({ name: 'Preload' }).id;
    const f = runtimePreloadFixture();
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const rows = () => {
      const db = openDatabase(join(directory, id, 'data.sqlite3'));
      try {
        return {
          rows: db
            .prepare(
              'SELECT ID FROM ' + quoteIdentifier(physicalTable(db, f.document.id, f.table.id)),
            )
            .all(),
          history: db.prepare('SELECT * FROM xtea_app_history').all(),
        };
      } finally {
        db.close();
      }
    };
    const before = rows();
    const active = store.activeApplication(id, 'owner');
    expect(active.preload.prepared.map((entry) => entry.functionId)).toEqual([
      'ROOT',
      'CHILD',
      'LIST',
    ]);
    expect(active.preload.diagnostics.map((entry) => entry.status)).toEqual([
      'missing',
      'failed',
      'unsupported',
    ]);
    expect(active.session.attributes.PreloadEffect).toBeUndefined();
    expect(rows()).toEqual(before);
    const registry = calls.mock.contexts[0] as FunctionPreparation;
    const prepared = registry.prepare('ROOT');
    store.activeApplication(id, 'other');
    store.applicationList(id, 'LIST', { offset: 0 }, 'owner');
    expect(calls.mock.contexts.every((context) => context === registry)).toBe(true);
    // Public store snapshots are caller-owned, not the prepared immutable document.
    active.document.functions[0]!.scripts[0]!.text = 'throw new Error("poisoned")';
    active.preload.diagnostics.length = 0;
    const result = await store.startExecution(
      id,
      'ROOT',
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      },
      'owner',
    );
    expect(result.status, result.error).toBe('completed');
    expect(result.result).toMatchObject({ VERSION: 'first', CHILD: 'called' });
    expect(rows().rows).toEqual([{ ID: 'first' }]);
    expect(calls.mock.contexts.at(-1)).toBe(registry);
    expect(calls.mock.results.some((entry) => entry.value === prepared)).toBe(true);
    expect(registry.prepare('ROOT')).toBe(prepared);
    expect(store.activeApplication(id).preload.diagnostics).toHaveLength(3);
    expect(store.activeApplication(id, 'owner').session.attributes.PreloadEffect).toBe('first');

    const next = runtimePreloadFixture('second');
    store.saveApplication(id, 1, next.definition);
    // Draft saves do NOT change the immutable applied runtime or its preparation.
    store.activeApplication(id);
    expect(calls.mock.contexts.at(-1)).toBe(registry);
    store.applyApplication(id, 2, next.document.id);
    const newActive = store.activeApplication(id, 'owner');
    expect(newActive.revision).toBe(2);
    const nextRegistry = calls.mock.contexts.at(-1) as FunctionPreparation;
    expect(nextRegistry).not.toBe(registry);
    expect(nextRegistry.prepare('ROOT')).not.toBe(prepared);
    expect(newActive.session.attributes.PreloadEffect).toBeUndefined();
    const changed = await store.startExecution(
      id,
      'ROOT',
      {
        requestId: randomUUID(),
        definitionRevision: 2,
        parameters: {},
      },
      'owner',
    );
    expect(changed.result).toMatchObject({ VERSION: 'second', CHILD: 'called' });
    expect(rows().rows).toEqual([{ ID: 'first' }, { ID: 'second' }]);

    const other = store.create({ name: 'Same IDs, other project' }).id;
    const otherDefinition = runtimePreloadFixture('other');
    otherDefinition.document.attributes.WebSkipPreload = 'T';
    store.saveApplication(other, 0, otherDefinition.definition);
    store.applyApplication(other, 1, otherDefinition.document.id);
    const otherActive = store.activeApplication(other, 'owner');
    expect(otherActive.preload).toMatchObject({ skipped: true, prepared: [], diagnostics: [] });
    expect(
      (
        await store.startExecution(
          other,
          'ROOT',
          {
            requestId: randomUUID(),
            definitionRevision: 1,
            parameters: {},
          },
          'owner',
        )
      ).result,
    ).toMatchObject({ VERSION: 'other' });
    expect(calls.mock.contexts.at(-1)).not.toBe(registry);
    expect(calls.mock.contexts.at(-1)).not.toBe(nextRegistry);
    // Restart reads the stored configuration/definitions, not another project's cache.
    const restarted = new ProjectStore(directory);
    expect(restarted.activeApplication(other).preload.skipped).toBe(true);
    expect(restarted.activeApplication(id).document.functions[0]!.scripts[0]!.text).toContain(
      "'second'",
    );
    expect(restarted.activeApplication(id).preload.diagnostics).toEqual(
      newActive.preload.diagnostics,
    );
  } finally {
    calls.mockRestore();
    rmSync(directory, { recursive: true, force: true });
  }
});
