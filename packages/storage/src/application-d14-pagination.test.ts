import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { executeQuerySchema, type ApplicationDefinition, type ExecutionState } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { capacityDefinition } from '../../../tools/capacity-workload';
import { ProjectStore } from './index';
import { openDatabase, transaction } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';
import { LIST_READ_SCAN_LIMIT, listSnapshotRetention } from './application-list-read-snapshot';

function setup(type: string, imported: boolean, every = 100, rows = 1203) {
  let definition: ApplicationDefinition = capacityDefinition(true, 'filtered');
  const doc = definition.documents[0]!,
    table = doc.tables[0]!;
  table.scripts.unshift({
    id: 'query',
    name: 'query',
    event: 'BR',
    phase: '',
    attributes: { ReadScope: 'QUERY' },
    text: "globalThis.trace='';instance.returnMap.put('QUERIES',Number(instance.returnMap.get('QUERIES')||0)+1);",
  });
  table.scripts[1]!.text += `\nITEMS_READ_SCORE.value=ITEMS_ID.value%${every}===0?ITEMS_ID.value:0;globalThis.trace+=ITEMS_ID.value+',';session.setAttribute('TRACE',trace);instance.returnMap.put('TRACE',trace);`;
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: 'Sparse imported',
      files: [
        {
          name: 'sparse.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(doc)).toString('base64'),
        },
      ],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    );
  }
  const document = definition.documents[0]!,
    fn = document.functions.find((f) => f.type === type)!;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-d14-')));
  const id = store.create({ name: 'Sparse list' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  const physical = quoteIdentifier(physicalTable(db, document.id, 'ITEMS'));
  try {
    transaction(db, () => {
      const insert = db.prepare(`INSERT INTO ${physical} (ID,TITLE,AMOUNT) VALUES (?,?,?)`);
      for (let i = 1; i <= rows; i++) insert.run(i, 'row ' + i, '1.00');
    });
  } finally {
    db.close();
  }
  return { store, id, fn, physical };
}
function page(state: ExecutionState) {
  expect(state.status, state.error).toBe('waiting');
  const dialog = state.pending!.dialog;
  if (dialog.kind !== 'selection' && dialog.kind !== 'batch') throw Error(JSON.stringify(state));
  return dialog.page!;
}

for (const type of ['XF100', 'XF110'])
  for (const imported of [false, true])
    for (const native of [false, true])
      test(`D14 ${type} ${imported ? 'imported' : 'authored'} ${native ? 'retained' : 'HTTP'} bounded partial pages, EOF, fresh search and read-all`, async () => {
        const before = listSnapshotRetention(),
          f = setup(type, imported);
        let state: ExecutionState | undefined;
        let refresh = randomUUID();
        let initialQueries = 0;
        const query = async (
          input: { offset?: number; more?: boolean; readAll?: boolean } = {},
        ) => {
          if (!native)
            return f.store.applicationList(f.id, f.fn.id, { refresh, ...input }, 'owner');
          state = await f.store.replyExecution(
            f.id,
            state!.id,
            {
              stepId: state!.pending!.stepId,
              cancel: false,
              values: {},
              action: type === 'XF110' ? 'batchQuery' : 'selectionQuery',
              query: executeQuerySchema.parse({ refresh, ...input }),
            },
            'owner',
          );
          return page(state);
        };
        try {
          // The shared unit fixture stops the scan clock. This tests the real
          // 500-slot policy independently of elapsed time (covered in d14-time).
          expect(LIST_READ_SCAN_LIMIT).toBe(500);
          if (native)
            state = await f.store.startExecution(
              f.id,
              f.fn.id,
              {
                requestId: randomUUID(),
                definitionRevision: 1,
                parameters: {},
              },
              'owner',
            );
          if (native && page(state!)) initialQueries = 1;
          let p = await query();
          expect(p.readCount).toBeGreaterThan(0);
          expect(p.readCount).toBeLessThanOrEqual(LIST_READ_SCAN_LIMIT);
          expect(p).toMatchObject({
            loadedCount: Math.floor(p.readCount! / 100),
            total: 1203,
            hasMore: true,
            pagedRead: true,
          });
          expect(p.records.map((r) => r.key.ID)).toEqual(
            Array.from({ length: Math.floor(p.readCount! / 100) }, (_, i) => String((i + 1) * 100)),
          );
          expect(await query({ offset: 0 })).toEqual(p);
          const reads: number[] = [p.readCount!];
          while (p.hasMore) {
            const previous = p.readCount!;
            p = await query({ offset: previous, more: true });
            expect(p.readCount! - previous).toBeGreaterThan(0);
            expect(p.readCount! - previous).toBeLessThanOrEqual(LIST_READ_SCAN_LIMIT);
            reads.push(p.readCount!);
          }
          expect(reads.at(-1)).toBe(1203);
          expect(p).toMatchObject({ loadedCount: 12, total: 12, hasMore: false });
          const keys = Array.from({ length: 12 }, (_, i) => String((i + 1) * 100));
          expect(p.records.map((r) => r.key.ID)).toEqual(keys);
          const trace = () =>
            String(f.store.activeApplication(f.id, 'owner').session.attributes.TRACE);
          if (!native)
            expect(trace().split(',').filter(Boolean).map(Number)).toEqual(
              Array.from({ length: 1203 }, (_, i) => i + 1),
            );
          // New search replaces both the cursor and accepted-row cache. Read-all
          // must resume this partial snapshot, rather than replaying its first window.
          refresh = randomUUID();
          p = await query();
          expect(p.readCount).toBeGreaterThan(0);
          expect(p.readCount).toBeLessThanOrEqual(LIST_READ_SCAN_LIMIT);
          expect(p).toMatchObject({
            loadedCount: Math.floor(p.readCount! / 100),
            offset: 0,
            hasMore: true,
          });
          p = await query({ readAll: true });
          expect(p).toMatchObject({ readCount: 1203, loadedCount: 12, hasMore: false });
          expect(p.records.map((r) => r.key.ID)).toEqual(keys);
          await query({ offset: 0 });
          await query({ readAll: true });
          let actualTrace: string;
          if (native) {
            const done = await f.store.replyExecution(
              f.id,
              state!.id,
              { stepId: state!.pending!.stepId, cancel: true, values: {} },
              'owner',
            );
            actualTrace = String(done.result?.TRACE);
            // A function may list on launch before the explicit search identity.
            // Neither continuation nor cached display adds a query.
            expect(done.result?.QUERIES).toBe(2 + initialQueries);
          } else actualTrace = trace();
          expect(actualTrace.split(',').filter(Boolean).map(Number)).toEqual(
            Array.from({ length: 1203 }, (_, i) => i + 1),
          );
        } finally {
          await f.store.closeExecutions();
          expect(listSnapshotRetention()).toEqual(before);
          rmSync(f.store.root, { recursive: true, force: true });
        }
      });

for (const native of [false, true])
  test(`D14 ${native ? 'retained' : 'HTTP'} empty partial page redraw and continuation do not complete or replay the reader`, async () => {
    const before = listSnapshotRetention(),
      f = setup('XF100', false, 1000);
    let state: ExecutionState | undefined;
    const query = async (input: { offset?: number; more?: boolean } = {}) => {
      if (!native) return f.store.applicationList(f.id, f.fn.id, input, 'owner');
      state = await f.store.replyExecution(
        f.id,
        state!.id,
        {
          stepId: state!.pending!.stepId,
          cancel: false,
          values: {},
          action: 'selectionQuery',
          query: executeQuerySchema.parse(input),
        },
        'owner',
      );
      return page(state);
    };
    try {
      if (native)
        state = await f.store.startExecution(
          f.id,
          f.fn.id,
          { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
          'owner',
        );
      const first = (native ? page(state!) : undefined) ?? (await query());
      expect(first.readCount).toBeGreaterThan(0);
      expect(first.readCount).toBeLessThanOrEqual(LIST_READ_SCAN_LIMIT);
      expect(first).toMatchObject({ loadedCount: 0, records: [], hasMore: true });
      expect(await query({ offset: 0 })).toEqual(first);
      let next = first;
      while (next.readCount! < 1000) next = await query({ more: true, offset: next.readCount });
      expect(next.loadedCount).toBe(1);
      expect(next.records.map((r) => r.key.ID)).toEqual(['1000']);
      if (native) await f.store.cancelExecution(f.id, state!.id, 'owner');
      else f.store.endApplicationSession(f.id, 'owner');
      expect(listSnapshotRetention()).toEqual(before);
    } finally {
      await f.store.closeExecutions();
      rmSync(f.store.root, { recursive: true, force: true });
    }
  });

for (const native of [false, true])
  test(`D14 ${native ? 'retained' : 'HTTP'} partial windows retain each accepted row once across the 50-row display boundary`, async () => {
    const before = listSnapshotRetention(),
      f = setup('XF100', false, 20);
    let state: ExecutionState | undefined;
    const query = async (input: { offset?: number; more?: boolean } = {}) => {
      if (!native) return f.store.applicationList(f.id, f.fn.id, input, 'owner');
      state = await f.store.replyExecution(
        f.id,
        state!.id,
        {
          stepId: state!.pending!.stepId,
          cancel: false,
          values: {},
          action: 'selectionQuery',
          query: executeQuerySchema.parse(input),
        },
        'owner',
      );
      return page(state);
    };
    try {
      if (native)
        state = await f.store.startExecution(
          f.id,
          f.fn.id,
          { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
          'owner',
        );
      let p = await query();
      const scanned: number[] = [],
        loaded: number[] = [];
      for (;;) {
        scanned.push(p.readCount!);
        loaded.push(p.loadedCount!);
        if (!p.hasMore) break;
        p = await query({ more: true, offset: p.readCount });
      }
      expect(scanned).toEqual([500, 1000, 1203]);
      expect(loaded).toEqual([25, 50, 60]);
      expect(p).toMatchObject({ loadedCount: 60, total: 60, offset: 50, hasMore: false });
      // Continuation may extend the same display page until it contains 50
      // matches. The retained set, not concatenated display snapshots, is unique.
      const head = await query({ offset: 0 });
      const tail = await query({ offset: 50 });
      expect([...head.records, ...tail.records].map((r) => r.key.ID)).toEqual(
        Array.from({ length: 60 }, (_, i) => String((i + 1) * 20)),
      );
    } finally {
      await f.store.closeExecutions();
      expect(listSnapshotRetention()).toEqual(before);
      rmSync(f.store.root, { recursive: true, force: true });
    }
  });

test('D14 missing frozen slots count against the bound, and an accept-all filter still offers 50', async () => {
  const before = listSnapshotRetention(),
    f = setup('XF100', false, 1, 1203);
  try {
    const first = f.store.applicationList(f.id, f.fn.id, {}, 'owner');
    expect(first).toMatchObject({ readCount: 50, loadedCount: 50, hasMore: true });
    const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
    try {
      db.exec(`DELETE FROM ${f.physical} WHERE ID BETWEEN 51 AND 1050`);
    } finally {
      db.close();
    }
    let p = f.store.applicationList(f.id, f.fn.id, { more: true, offset: 50 }, 'owner');
    expect(p).toMatchObject({ readCount: 550, loadedCount: 50, missingCount: 500, hasMore: true });
    p = f.store.applicationList(f.id, f.fn.id, { more: true, offset: 550 }, 'owner');
    expect(p).toMatchObject({
      readCount: 1050,
      loadedCount: 50,
      missingCount: 1000,
      hasMore: true,
    });
    p = f.store.applicationList(f.id, f.fn.id, { readAll: true }, 'owner');
    expect(p).toMatchObject({
      readCount: 1203,
      loadedCount: 203,
      missingCount: 1000,
      hasMore: false,
    });
    const trace = String(f.store.activeApplication(f.id, 'owner').session.attributes.TRACE)
      .split(',')
      .filter(Boolean)
      .map(Number);
    expect(trace).toEqual([
      ...Array.from({ length: 50 }, (_, i) => i + 1),
      ...Array.from({ length: 153 }, (_, i) => i + 1051),
    ]);
  } finally {
    await f.store.closeExecutions();
    expect(listSnapshotRetention()).toEqual(before);
    rmSync(f.store.root, { recursive: true, force: true });
  }
});
