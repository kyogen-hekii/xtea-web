import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  executeQuerySchema,
  newField,
  type ApplicationDefinition,
  type AppPage,
  type ExecutionState,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { capacityDefinition } from '../../../tools/capacity-workload';
import { ProjectStore } from './index';
import { openDatabase, transaction } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';
import { listReadScanClock } from './application-list-scan-clock';
import {
  LIST_READ_SCAN_BUDGET_MS,
  LIST_READ_SCAN_LIMIT,
  listSnapshotRetention,
} from './application-list-read-snapshot';

const ROWS = 20;
// Simulate elapsed scan time only; BR/AR run normally. No real waiting or host
// load can change which complete row reaches the boundary.
function setup(type: string, imported: boolean) {
  let definition: ApplicationDefinition = capacityDefinition(true);
  const doc = definition.documents[0]!,
    fn = doc.functions.find((f) => f.type === type)!,
    table = doc.tables[type === 'XF300' ? 1 : 0]!,
    key = type === 'XF300' ? 'SEQ' : 'ID';
  table.fields.push({
    ...newField('SCORE', 'Score'),
    type: 'INTEGER',
    size: 10,
    virtual: true,
    attributes: { TypeOptions: 'VIRTUAL' },
  });
  const reader = type === 'XF300' ? fn.details[0]! : fn;
  reader.attributes.InitialListing = 'T';
  reader.attributes.InitialReadCount = '0';
  reader.filters = [
    { source: table.id + '.SCORE', caption: 'Score', visible: true, options: 'GE,VALUE(1)' },
  ];
  reader.scripts.push(
    {
      id: 'initialize',
      name: 'initialize',
      event: 'BR',
      phase: '',
      attributes: { ReadScope: 'QUERY' },
      text: "if(globalThis.trace)instance.returnMap.put('PREVIOUS_TRACE',trace);globalThis.trace='';",
    },
    {
      id: 'row-br',
      name: 'row BR',
      event: 'BR',
      phase: '',
      attributes: { ReadScope: 'ROW' },
      text: "globalThis.trace+='B,';",
    },
    {
      id: 'row-ar',
      name: 'row AR',
      event: 'AR',
      phase: 'BR()',
      attributes: {},
      text:
        `${table.id}_SCORE.value=${table.id}_${key}.value%3===0?${table.id}_${key}.value:0;` +
        `globalThis.trace+='A'+${table.id}_${key}.value+',';` +
        "session.setAttribute('TIME_TRACE',trace);instance.returnMap.put('TIME_TRACE',trace);",
    },
  );
  if (type === 'XF300')
    fn.scripts.push({
      id: 'summary',
      name: 'summary',
      event: 'AR',
      phase: 'AS()',
      attributes: {},
      text: "instance.returnMap.put('SUMMARIES',Number(instance.returnMap.get('SUMMARIES')||0)+1);",
    });
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: 'Slow imported',
      files: [
        {
          name: 'slow.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(doc)).toString('base64'),
        },
      ],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    );
  }
  const document = definition.documents[0]!;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-d14-time-')));
  const id = store.create({ name: 'Slow rules' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  try {
    transaction(db, () => {
      const items = quoteIdentifier(physicalTable(db, document.id, 'ITEMS'));
      const insert = db.prepare(`INSERT INTO ${items} (ID,TITLE,AMOUNT) VALUES (?,?,?)`);
      for (let n = 1; n <= (type === 'XF300' ? 1 : ROWS); n++) insert.run(n, 'row ' + n, '1.00');
      if (type === 'XF300') {
        const lines = quoteIdentifier(physicalTable(db, document.id, 'LINES'));
        const insert = db.prepare(`INSERT INTO ${lines} (OWNER,SEQ,LABEL) VALUES (?,?,?)`);
        for (let n = 1; n <= ROWS; n++) insert.run(1, n, 'row ' + n);
      }
    });
  } finally {
    db.close();
  }
  return { store, id, key, fn: document.functions.find((f) => f.type === type)! };
}
function page(state: ExecutionState): AppPage {
  expect(state.status, state.error).toBe('waiting');
  const dialog = state.pending!.dialog;
  if (!['selection', 'batch', 'header'].includes(dialog.kind) || !('page' in dialog))
    throw Error(JSON.stringify(state));
  return dialog.page!;
}

for (const type of ['XF100', 'XF110', 'XF300'])
  for (const imported of [false, true])
    for (const native of type === 'XF300' ? [true] : [false, true])
      for (const stepMs of [200, 5000])
        test(`D14 time ${type} ${imported ? 'imported' : 'authored'} ${native ? 'retained' : 'HTTP'} fake ${stepMs}ms clock stops complete BR/AR rows, continues without gaps and read-all bypasses time`, async () => {
          let clockCalls = 0;
          listReadScanClock.now = () => clockCalls++ * stepMs;
          const rowsPerRead = Math.max(1, Math.ceil(LIST_READ_SCAN_BUDGET_MS / stepMs));
          const before = listSnapshotRetention(),
            f = setup(type, imported);
          let state: ExecutionState | undefined;
          let refresh = randomUUID();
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
                action:
                  type === 'XF300'
                    ? 'headerQuery'
                    : type === 'XF110'
                      ? 'batchQuery'
                      : 'selectionQuery',
                query: executeQuerySchema.parse({ refresh, ...input }),
              },
              'owner',
            );
            return page(state);
          };
          const trace = () =>
            String(f.store.activeApplication(f.id, 'owner').session.attributes.TIME_TRACE)
              .split(',')
              .filter(Boolean);
          const expectedTrace = Array.from({ length: ROWS }, (_, i) => ['B', 'A' + (i + 1)]).flat();
          const expectedKeys = Array.from({ length: Math.floor(ROWS / 3) }, (_, i) =>
            String((i + 1) * 3),
          );
          try {
            expect(LIST_READ_SCAN_BUDGET_MS).toBe(1200);
            if (native)
              state = await f.store.startExecution(
                f.id,
                f.fn.id,
                {
                  requestId: randomUUID(),
                  definitionRevision: 1,
                  parameters: type === 'XF300' ? { ID: 1 } : {},
                },
                'owner',
              );
            let p = await query();
            // Fewer than 50 matches and 500 slots: only the time cap can stop this
            // tiny source before EOF. readCount is the actual fully processed count.
            expect(p.readCount).toBe(rowsPerRead);
            expect(p.readCount).toBeLessThan(Math.min(ROWS, LIST_READ_SCAN_LIMIT));
            expect(p).toMatchObject({
              loadedCount: Math.floor(p.readCount! / 3),
              total: ROWS,
              hasMore: true,
              pagedRead: true,
            });
            if (!native) expect(trace()).toEqual(expectedTrace.slice(0, p.readCount! * 2));
            const cachedClockCalls = clockCalls;
            expect(await query({ offset: 0 })).toEqual(p);
            expect(clockCalls).toBe(cachedClockCalls);
            if (!native) expect(trace()).toEqual(expectedTrace.slice(0, p.readCount! * 2));
            while (p.hasMore) {
              const previous = p.readCount!;
              p = await query({ more: true, offset: previous });
              expect(p.readCount).toBe(Math.min(ROWS, previous + rowsPerRead));
            }
            expect(p).toMatchObject({ readCount: ROWS, loadedCount: 6, total: 6, hasMore: false });
            expect(p.records.map((r) => r.key[f.key])).toEqual(expectedKeys);
            if (!native) expect(trace()).toEqual(expectedTrace);
            // A fresh search starts the clock/cursor again. Remaining work exceeds
            // 1,200 ms, but one explicit read-all must finish every remaining row.
            refresh = randomUUID();
            p = await query();
            expect(p.readCount).toBe(rowsPerRead);
            expect(p.hasMore).toBe(true);
            const beforeAll = clockCalls;
            p = await query({ readAll: true });
            // Only the start timestamp is taken: read-all never checks elapsed time.
            expect(clockCalls - beforeAll).toBe(1);
            expect(p).toMatchObject({ readCount: ROWS, loadedCount: 6, total: 6, hasMore: false });
            expect(p.records.map((r) => r.key[f.key])).toEqual(expectedKeys);
            if (!native) expect(trace()).toEqual(expectedTrace);
            if (native) {
              const done = await f.store.replyExecution(
                f.id,
                state!.id,
                { stepId: state!.pending!.stepId, cancel: true, values: {} },
                'owner',
              );
              expect(String(done.result?.TIME_TRACE).split(',').filter(Boolean)).toEqual(
                expectedTrace,
              );
              expect(String(done.result?.PREVIOUS_TRACE).split(',').filter(Boolean)).toEqual(
                expectedTrace,
              );
              if (type === 'XF300') expect(done.result?.SUMMARIES).toBe(2);
            }
          } finally {
            await f.store.closeExecutions();
            if (!native) f.store.endApplicationSession(f.id, 'owner');
            expect(listSnapshotRetention()).toEqual(before);
            rmSync(f.store.root, { recursive: true, force: true });
          }
        });
