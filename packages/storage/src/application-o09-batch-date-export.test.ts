import { expect, test } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID, createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { ExecutionReply } from '@xtea/model';
import reference from '../../../docs/inventory/driver-batch-date-export-1118-reference.json';
import { batchDateModel, type BatchDateCase } from '../../../tests/fixtures/o09-batch-date-export';
import { inspectO09Xlsx } from '../../../tests/fixtures/o09-output-inspection';
import { provenanceErrors } from '../../../tools/o09-comparison';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as q } from './application-store';
import { exactDecimalOperation } from './application-decimal';
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export function batchDateEn01(day: string) {
  const date = new Date(day + 'T00:00:00Z');
  return (
    ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][date.getUTCDay()] +
    ',' +
    day.slice(5, 7) +
    '/' +
    day.slice(8, 10) +
    '/' +
    day.slice(2, 4)
  );
}
function nativeSheet(item: BatchDateCase) {
  const alias = reference.o09Provenance.artifacts.find((a) => a.sha256 === item.artifact.sha256);
  if (!alias) throw Error('Missing immutable original XLSX');
  const bytes = readFileSync(alias.file);
  expect(hash(bytes)).toBe(alias.sha256);
  expect(bytes.length).toBe(alias.bytes);
  return inspectO09Xlsx(bytes);
}
test('W07 BatchField DATE original BC JDBC writer and artifacts qualify independently of Web expected-native alarms', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  expect(reference.o09Provenance.artifacts).toHaveLength(6);
  for (const side of ['binary', 'pinned'] as const)
    for (const item of reference[side].batchDateExports) {
      const sheet = nativeSheet(item);
      expect(item.beforeRows).toEqual(item.afterRows);
      expect(item.beforeBatch).toEqual(item.afterBatch);
      expect(item.clockBefore).toBe(item.clockAfter);
      expect(item.hydrated).toHaveLength(2);
      expect(item.getters.basicType).toBe('DATE');
      expect(item.script).toContain("op.getValueOf('BATCH_DAY')");
      expect(sheet.cells.C1).toMatchObject({
        type: 'string',
        format: '@',
        value:
          item.case === 'sql-date' ? batchDateEn01('2026-03-04') : batchDateEn01(item.clockBefore),
      });
      // XF110_SubList:2229–2261: the field-label and column-heading styles set no
      // data format, so the original's label cells are General, not text (@).
      expect(sheet.cells.A1).toMatchObject({ type: 'string', format: 'General' });
      expect(sheet.cells.B1).toMatchObject({ type: 'blank', format: 'General' });
      expect(sheet.cells.A3).toMatchObject({ type: 'string', value: 'No.', format: 'General' });
      // The SubList sequence cell (:2370) uses styleDataInteger (#,##0).
      expect(sheet.cells.A4).toMatchObject({ type: 'number', value: '1.0', format: '#,##0' });
      expect(sheet.cells.D4).toMatchObject({ type: 'string', value: '', format: '@' });
      expect(sheet.cells.D5).toMatchObject({
        type: 'string',
        value: batchDateEn01('2026-03-04'),
        format: '@',
      });
      expect([sheet.cells.E4!.value, sheet.cells.E5!.value]).toEqual(item.selectedIDs);
      if (item.case === 'sql-null') expect(item.beforeBatch[0]!.BATCH_DAY).toBeNull();
      if (item.case === 'cleared-date') {
        expect(item.beforeBatch[0]!.BATCH_DAY).toBe('2026-03-04');
        expect(item.script).toContain("DATE_BATCH_BATCH_DAY.value=''");
      }
      expect(item.getters.internal).toBe(item.case === 'sql-date' ? '2026-03-04' : null);
    }
  for (const item of reference.binary.batchDateExports)
    expect(nativeSheet(item).cells).toEqual(
      nativeSheet(reference.pinned.batchDateExports.find((c) => c.case === item.case)!).cells,
    );
});
async function observe(imported: boolean, item: BatchDateCase) {
  const f = batchDateModel(imported, item),
    path = mkdtempSync(join(tmpdir(), 'o09-batch-date-')),
    store = new ProjectStore(path),
    id = store.create({ name: 'Actual BatchField date export' }).id;
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    // Native input is seeded by JDBC before BC, not by invoking the self-reading BC rule on CREATE.
    const seed = new DatabaseSync(join(path, id, 'data.sqlite3'));
    try {
      for (const [table, rows] of [
        ['DATE_ROWS', item.beforeRows],
        ['DATE_BATCH', item.beforeBatch],
      ] as const)
        for (const row of rows) {
          const fields = Object.keys(row);
          seed
            .prepare(
              `INSERT INTO ${q(physicalTable(seed, f.document.id, table))}(${fields.map(q).join(',')}) VALUES(${fields.map(() => '?').join(',')})`,
            )
            .run(...Object.values(row));
        }
    } finally {
      seed.close();
    }
    const snapshot = () => {
      const db = new DatabaseSync(join(path, id, 'data.sqlite3'));
      try {
        return {
          rows: db
            .prepare(
              `SELECT ID,TITLE,AMOUNT,DAY,SECRET FROM ${q(physicalTable(db, f.document.id, 'DATE_ROWS'))} ORDER BY ID`,
            )
            .all(),
          batch: db
            .prepare(
              `SELECT ID,BATCH_DAY FROM ${q(physicalTable(db, f.document.id, 'DATE_BATCH'))} ORDER BY ID`,
            )
            .all(),
        };
      } finally {
        db.close();
      }
    };
    const before = snapshot();
    let state = await store.startExecution(
      id,
      f.root,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(state.status, state.error).toBe('waiting');
    const reply = async (input: Partial<ExecutionReply>) => {
      state = await store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
        'owner',
      );
      expect(state.status, state.error).toBe('waiting');
    };
    await reply({
      action: 'batchQuery',
      query: {
        search: 'keep',
        sort: 'DATE_ROWS.ID',
        direction: 'desc',
        filters: '{}',
        offset: 0,
        refresh: randomUUID(),
      },
    });
    const main = state.pending!.dialog;
    if (main.kind !== 'batch' || !main.page)
      throw Error('Original selected-set counterpart missing');
    expect(main.page.records.map((r) => r.key.ID)).toEqual(item.selectedIDs);
    await reply({
      action: 'batchSelect',
      selectionDelta: {
        select: true,
        rows: main.page.records.map((r) => ({ key: r.key, revision: r.revision })),
      },
    });
    await reply({ action: 'batchButton', source: '1' });
    const edit = state.pending!.dialog;
    if (edit.kind !== 'batch' || edit.stage !== 'edit')
      throw Error('Original edit-stage counterpart missing');
    expect(edit.rows.map((r) => r.key.ID)).toEqual(item.selectedIDs);
    const offered = structuredClone(state),
      output = store.outputExecutionExcel(
        id,
        state.id,
        { stepId: state.pending!.stepId, source: '0', values: {} },
        'owner',
      );
    expect(output.warnings).toEqual([]);
    expect(
      store.outputExecutionExcel(
        id,
        state.id,
        { stepId: state.pending!.stepId, source: '0', values: {} },
        'owner',
      ).bytes,
    ).toEqual(output.bytes);
    expect(store.executionState(id, state.id, 'owner')).toEqual(offered);
    expect(state.commits).toBe(0);
    expect(snapshot()).toEqual(before);
    const web = inspectO09Xlsx(output.bytes),
      native = nativeSheet(item),
      shape = (cell: (typeof native.cells)[string]) => ({
        type: cell.type,
        value: cell.value,
        format: cell.format,
      });
    // Labels and headings keep the original's General format; data cells keep
    // their own per-type formats (XF110_SubList:2229–2261, :2370).
    for (const at of ['A1', 'B1', 'A3', 'B3', 'C3', 'D3', 'E3'])
      expect(shape(web.cells[at]!)).toEqual(shape(native.cells[at]!));
    for (const at of ['A4', 'A5', 'B4', 'C4', 'D4', 'E4', 'B5', 'C5', 'D5', 'E5']) {
      const w = shape(web.cells[at]!),
        n = shape(native.cells[at]!);
      expect(w.type, at).toBe(n.type);
      expect(w.format, at).toBe(n.format);
      if (n.type === 'number') expect(exactDecimalOperation('cmp', w.value, n.value)).toBe(0);
      else expect(w.value, at).toBe(n.value);
    }
    const header = shape(web.cells.C1!),
      nativeHeader = shape(native.cells.C1!);
    if (item.case === 'sql-date') expect(header).toEqual(nativeHeader);
    else {
      expect(header).toEqual({ type: 'string', value: '', format: '@' });
      const explicitNull = store.outputExecutionExcel(
        id,
        state.id,
        {
          stepId: state.pending!.stepId,
          source: '0',
          values: {},
          batchValues: { 'DATE_BATCH.BATCH_DAY': null },
        },
        'owner',
      );
      expect(inspectO09Xlsx(explicitNull.bytes).cells.C1).toMatchObject({
        type: 'blank',
        value: '',
        format: '@',
      });
      expect(store.executionState(id, state.id, 'owner')).toEqual(offered);
      expect(snapshot()).toEqual(before);
    }
    expect(before.rows).toEqual(item.beforeRows);
    expect(before.batch).toEqual(item.beforeBatch);
    await store.cancelExecution(id, state.id, 'owner');
    expect(snapshot()).toEqual(before);
    return { header, nativeHeader, clockDay: item.clockBefore };
  } finally {
    await store.closeExecutions();
    rmSync(path, { recursive: true, force: true });
  }
}
const observations = new Map<string, ReturnType<typeof observe>>();
function observed(imported: boolean, item: BatchDateCase) {
  const key = imported + item.case;
  if (!observations.has(key)) observations.set(key, observe(imported, item));
  return observations.get(key)!;
}
for (const item of reference.binary.batchDateExports) {
  test.each([false, true])(
    `W07 BatchField date stable controls ${item.case} imported=%s`,
    async (imported) => {
      await observed(imported, item);
    },
  );
  if (item.case !== 'sql-date')
    test.each([false, true])(
      `O09-1113B-33 Web preserves empty BatchField DATE under ADR0009 ${item.case} imported=%s`,
      async (imported) => {
        const result = await observed(imported, item);
        expect(result.header).toEqual({ type: 'string', value: '', format: '@' });
        // Independent original-value check remains: this is an intentional
        // D18(a) difference, not an empty-date native match.
        expect(result.nativeHeader).toEqual({
          type: 'string',
          value: batchDateEn01(result.clockDay),
          format: '@',
        });
      },
    );
}
