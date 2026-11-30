import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  executeQuerySchema,
  excelOutputSchema,
  type AppPage,
  type ApplicationDefinition,
  type ExecutionState,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { readXlsxStrings } from '../../../tests/fixtures/read-xlsx';
import { capacityDefinition, capacityRow } from '../../../tools/capacity-workload';
import { ProjectStore } from './index';
import { openDatabase, transaction } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

test('XF100 100,000 source keys retain ordered windows and do not admit later inserts', async () => {
  const definition = capacityDefinition(true);
  const document = definition.documents[0]!;
  const table = document.tables[0]!;
  const fn = document.functions.find(({ type }) => type === 'XF100')!;
  fn.attributes.OrderBy = 'ID(D)';
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-d13-volume-')));
  const id = store.create({ name: 'volume windows' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  const name = quoteIdentifier(physicalTable(db, document.id, table.id));
  try {
    db.exec(`WITH RECURSIVE seed(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seed WHERE n<100000)
      INSERT INTO ${name}(ID,TITLE,AMOUNT) SELECT n,'item','1.00' FROM seed`);
    const first = store.applicationList(id, fn.id, {});
    expect(first).toMatchObject({ total: 100000, hasMore: true, pagedRead: true });
    expect(first.records.map(({ key }) => Number(key.ID))).toEqual(
      Array.from({ length: 50 }, (_, i) => 100000 - i),
    );
    db.exec(`INSERT INTO ${name} (ID,TITLE,AMOUNT) VALUES (100001,'late','1.00')`);
    const next = store.applicationList(id, fn.id, { more: true, offset: first.readCount });
    expect(next.total).toBe(100000);
    expect(next.records.map(({ key }) => Number(key.ID))).toEqual(
      Array.from({ length: 50 }, (_, i) => 99950 - i),
    );
    expect(store.applicationList(id, fn.id, { refresh: randomUUID() }).records[0]?.key.ID).toBe(
      '100001',
    );
  } finally {
    db.close();
    await store.closeExecutions();
  }
}, 20000);

for (const type of ['XF100', 'XF110'])
  for (const imported of [false, true])
    for (const mode of ['plain', 'even', 'first'] as const)
      test(`D13 ${type} ${imported ? 'imported' : 'authored'} ${mode} retains state across accepted-row pages and explicit read-all`, async () => {
        const filtered = mode !== 'plain',
          sparse = mode === 'even';
        let definition: ApplicationDefinition = capacityDefinition(
          true,
          filtered ? 'filtered' : 'scripted',
        );
        const doc = definition.documents[0]!;
        const row = doc.tables[0]!.scripts[0]!;
        doc.tables[0]!.scripts.unshift({
          id: 'query',
          name: 'Query initialization',
          event: 'BR',
          phase: '',
          attributes: { ReadScope: 'QUERY' },
          text: "globalThis.visits=0;instance.returnMap.put('QUERY_COUNT',Number(instance.returnMap.get('QUERY_COUNT')||0)+1);",
        });
        row.text += `\nglobalThis.visits=(globalThis.visits||0)+1;instance.returnMap.put('VISITS',visits);`;
        if (filtered)
          row.text += sparse
            ? '\nITEMS_READ_SCORE.value=ITEMS_ID.value%2===0?ITEMS_ID.value:0;'
            : '\nITEMS_READ_SCORE.value=ITEMS_ID.value<=50?ITEMS_ID.value:0;';
        for (const fn of doc.functions.filter((fn) => ['XF100', 'XF110'].includes(fn.type))) {
          fn.attributes.InitialListing = 'T';
          fn.buttons.push({ action: 'OUTPUT', caption: 'Excel', number: '8', position: 6 });
        }
        if (imported) {
          const { bundle, sources } = importLegacyFiles({
            name: 'D13 imported',
            files: [
              {
                name: 'pages.xeaf',
                base64: Buffer.from(exportRuntimeFunctionsXml(doc)).toString('base64'),
              },
            ],
          });
          definition = applicationFromLegacy(
            bundle,
            Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
          );
        }
        const document = definition.documents[0]!,
          table = document.tables[0]!,
          fn = document.functions.find((fn) => fn.type === type)!;
        const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-d13-')));
        const id = store.create({ name: 'D13 pagination' }).id;
        store.saveApplication(id, 0, definition);
        store.applyApplication(id, 1, document.id);
        const db = openDatabase(join(store.root, id, 'data.sqlite3'));
        try {
          const insert = db.prepare(
            `INSERT INTO ${quoteIdentifier(physicalTable(db, document.id, table.id))} (ID,TITLE,AMOUNT) VALUES (?,?,?)`,
          );
          transaction(db, () => {
            for (let i = 0; i < 323; i++) {
              const row = capacityRow(i);
              insert.run(BigInt(row.ID), row.TITLE, row.AMOUNT);
            }
          });
        } finally {
          db.close();
        }
        let state = await store.startExecution(
          id,
          fn.id,
          { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
          'owner',
        );
        const pageOf = (state: ExecutionState): AppPage => {
          const dialog = state.pending!.dialog;
          if (dialog.kind !== 'selection' && dialog.kind !== 'batch')
            throw Error(JSON.stringify(state));
          return dialog.page!;
        };
        const query = async (query: { offset?: number; more?: boolean; readAll?: boolean }) => {
          state = await store.replyExecution(
            id,
            state.id,
            {
              stepId: state.pending!.stepId,
              cancel: false,
              values: {},
              action: type === 'XF110' ? 'batchQuery' : 'selectionQuery',
              query: executeQuerySchema.parse(query),
            },
            'owner',
          );
          expect(state.status, state.error).toBe('waiting');
          return pageOf(state);
        };
        const output = () => {
          const dialog = state.pending!.dialog;
          if (dialog.kind !== 'selection' && dialog.kind !== 'batch') throw Error('No list');
          const file = store.outputExecutionExcel(
            id,
            state.id,
            excelOutputSchema.parse({
              stepId: state.pending!.stepId,
              source: dialog.buttons!.find((b) => b.action === 'OUTPUT')!.id,
              values: {},
            }),
            'owner',
          );
          return Object.values(readXlsxStrings(file.bytes));
        };
        try {
          const first = pageOf(state) ?? (await query({}));
          expect(first.records).toHaveLength(50);
          expect(first.pagedRead).toBe(true);
          expect(first.hasMore).toBe(true);
          expect(first.loadedCount).toBe(50);
          expect(first.readCount).toBe(sparse ? 100 : 50);
          expect(first.records.map((row) => row.key.ID)).toEqual(
            Array.from({ length: 50 }, (_, i) => String((i + 1) * (sparse ? 2 : 1))),
          );
          if (mode !== 'first')
            expect(output()).not.toContain(capacityRow(sparse ? 321 : 322).TITLE);
          expect(await query({})).toEqual(first); // cached redraw never replays BR/AR
          const second = await query({ offset: first.readCount, more: true });
          expect(second.offset).toBe(mode === 'first' ? 0 : 50);
          expect(second.loadedCount).toBe(mode === 'first' ? 50 : 100);
          expect(second.records.map((row) => row.key.ID)).toEqual(
            mode === 'first'
              ? first.records.map((row) => row.key.ID)
              : sparse
                ? Array.from({ length: 50 }, (_, i) => String(102 + 2 * i))
                : Array.from({ length: 50 }, (_, i) => String(51 + i)),
          );
          const back = await query({ offset: 0 });
          expect(back.records).toEqual(first.records);
          const all = await query({ readAll: true });
          expect(all.hasMore).toBe(false);
          expect(all.loadedCount).toBe(mode === 'first' ? 50 : sparse ? 161 : 323);
          expect(all.readCount).toBe(323);
          expect(output()).toContain(capacityRow(mode === 'first' ? 49 : sparse ? 321 : 322).TITLE);
          // Every source row ran once, including rejected rows; no duplicated first page.
          const done = await store.replyExecution(
            id,
            state.id,
            { stepId: state.pending!.stepId, cancel: true, values: {} },
            'owner',
          );
          expect(done.result?.VISITS).toBe(323);
          expect(done.result?.QUERY_COUNT).toBe(1);
        } finally {
          await store.closeExecutions();
        }
      });
