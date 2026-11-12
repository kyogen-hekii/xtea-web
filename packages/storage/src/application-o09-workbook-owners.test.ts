import { afterEach, expect, test } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ExecutionReply } from '@xtea/model';
import reference from '../../../docs/inventory/driver-workbook-owners-1113a-reference.json';
import {
  workbookOwnerModel,
  type WorkbookOwnerCase,
} from '../../../tests/fixtures/o09-workbook-owners';
import { inspectO09Xlsx } from '../../../tests/fixtures/o09-output-inspection';
import { exactDecimalOperation } from './application-decimal';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';
const entries: { store: ProjectStore; path: string }[] = [];
afterEach(async () => {
  for (const { store, path } of entries.splice(0)) {
    await store.closeExecutions();
    rmSync(path, { recursive: true, force: true });
  }
});
const hash = (v: Uint8Array | string) => createHash('sha256').update(v).digest('hex');
function artifact(a: { sha256: string; bytes: number }) {
  const alias = reference.o09Provenance.artifacts.find((x) => x.sha256 === a.sha256);
  if (!alias) throw Error('Missing alias');
  const b = readFileSync(alias.file);
  expect(hash(b)).toBe(a.sha256);
  expect(b.length).toBe(a.bytes);
  return b;
}
type Sheet = ReturnType<typeof inspectO09Xlsx>;
type Cell = Sheet['cells'][string];
function logical(sheet: Sheet, type: string, order: string[]) {
  const cells = sheet.cells,
    shape = (cell: Cell) => ({ type: cell.type, value: cell.value, format: cell.format });
  if (type === 'XF200') {
    const fields = Object.entries(cells)
      .filter(([at, c]) => /^A\d+$/.test(at) && c.type === 'string' && order.includes(c.value))
      .map(([at, c]) => ({
        field: c.value,
        at: 'C' + at.slice(1),
        ...shape(cells['C' + at.slice(1)]!),
      }));
    expect(fields.map((f) => f.field)).toEqual(order);
    return { order, records: [fields] };
  }
  const columns = ['B', 'C', 'D', 'E'];
  const header = Object.entries(cells).find(
    ([at, c]) =>
      /^B\d+$/.test(at) &&
      c.value === order[0] &&
      columns.every((col, i) => cells[col + at.slice(1)]?.value === order[i]),
  );
  if (!header) throw Error('Missing actual ordered grid header');
  const headerRow = Number(header[0].slice(1)),
    rows = [...new Set(Object.keys(cells).map((at) => Number(at.replace(/^[A-Z]+/, ''))))]
      .filter((r) => r > headerRow && cells['E' + r]?.value)
      .sort((a, b) => a - b);
  const records = rows.map((r) =>
    columns.map((col, i) => ({ field: order[i]!, at: col + r, ...shape(cells[col + r]!) })),
  );
  return { order, records };
}
async function observe(imported: boolean, item: WorkbookOwnerCase) {
  const model = workbookOwnerModel(imported, item),
    path = mkdtempSync(join(tmpdir(), 'o09-owner-sheet-')),
    store = new ProjectStore(path);
  entries.push({ store, path });
  const id = store.create({ name: 'Owner workbook' }).id;
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  for (const values of model.rows)
    store.writeApplicationRecord(id, model.form, 'create', { definitionRevision: 1, values });
  // Public record reads correctly refuse an unrelated request while this frame
  // waits. Observe only this owned fixture's physical rows through a read connection.
  const snapshot = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return db
        .prepare(
          'SELECT * FROM ' + q(physicalTable(db, model.document.id, model.table)) + ' ORDER BY ID',
        )
        .all();
    } finally {
      db.close();
    }
  };
  const before = snapshot();
  let state = await store.startExecution(
    id,
    model.root,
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
  if (model.type === 'XF110') {
    await reply({
      action: 'batchQuery',
      query: {
        search: 'keep',
        sort: model.table + '.ID',
        direction: 'desc',
        filters: '{}',
        offset: 0,
        refresh: randomUUID(),
      },
    });
    const dialog = state.pending!.dialog;
    if (dialog.kind !== 'batch' || !dialog.page) throw Error('Missing main list');
    expect(dialog.page.records.map((r) => r.key.ID)).toEqual(['002', '001']);
    await reply({
      action: 'batchSelect',
      selectionDelta: {
        select: true,
        rows: dialog.page.records.map((r) => ({ key: r.key, revision: r.revision })),
      },
    });
    await reply({ action: 'batchButton', source: '1' });
    const edit = state.pending!.dialog;
    if (edit.kind !== 'batch') throw Error('Missing edit stage');
    expect(edit.stage).toBe('edit');
    expect(edit.rows.map((r) => r.key.ID)).toEqual(['002', '001']);
  } else {
    const record = state.pending!.dialog;
    if (record.kind !== 'record') throw Error('Missing retained record');
    expect(record.values[model.table + '.ID']).toBe(item.parameters.ID);
  }
  const offered = structuredClone(state),
    webClockBefore = localDay();
  const output = store.outputExecutionExcel(
    id,
    state.id,
    {
      stepId: state.pending!.stepId,
      source: model.type === 'XF200' ? 'definition-0' : '0',
      values: {},
    },
    'owner',
  );
  expect(snapshot()).toEqual(before);
  expect(store.executionState(id, state.id, 'owner')).toEqual(offered);
  expect(output.warnings).toEqual([]);
  expect(
    store.outputExecutionExcel(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        source: model.type === 'XF200' ? 'definition-0' : '0',
        values: {},
      },
      'owner',
    ).bytes,
  ).toEqual(output.bytes);
  const web = inspectO09Xlsx(output.bytes),
    native = inspectO09Xlsx(artifact(item.artifact)),
    pinned = inspectO09Xlsx(
      artifact(reference.pinned.excelOutputs.find((p) => p.case === item.case)!.artifact),
    );
  const project = (p: Sheet) => logical(p, model.type, item.columnOrder);
  expect(project(pinned)).toEqual(project(native));
  expect(item.rowsAfter).toEqual(item.rowsBefore);
  const observed = {
    case: item.case,
    web: project(web),
    native: project(native),
    nativeClockDay: item.clockDay,
    webClockDay: localDay(),
    dbBefore: before,
    dbAfter: snapshot(),
  };
  expect(observed.webClockDay).toBe(webClockBefore);
  const directory =
    '.scratch/o09-native/web-owner-workbooks/' +
    item.case +
    '-' +
    (imported ? 'imported' : 'authored');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'actual.xlsx'), output.bytes);
  writeFileSync(join(directory, 'definition.json'), JSON.stringify(model.definition));
  writeFileSync(join(directory, 'observation.json'), JSON.stringify(observed, null, 2));
  writeFileSync(
    join(directory, 'manifest.json'),
    JSON.stringify({
      kind: 'diagnostic-not-verdict',
      capture: hash(readFileSync('docs/inventory/driver-workbook-owners-1113a-reference.json')),
      definition: hash(JSON.stringify(model.definition)),
      output: hash(output.bytes),
    }),
  );
  await store.cancelExecution(id, state.id, 'owner');
  expect(snapshot()).toEqual(before);
  return observed;
}
for (const item of reference.binary.excelOutputs)
  test.each([false, true])(
    `O09 1113a workbook owner control ${item.case} imported=%s`,
    async (imported) => {
      const observed = await observe(imported, item);
      expect(observed.web.records.length).toBe(item.case === 'XF110-selected' ? 2 : 1);
      if (item.case === 'XF200-two')
        expect(
          en01Day(
            observed.native.records[0]!.find((c) => c.field === 'DAY')!.value,
            observed.nativeClockDay,
          ),
        ).toBe(observed.nativeClockDay);
    },
  );
function localDay() {
  const now = new Date();
  return (
    now.getFullYear() +
    '-' +
    String(now.getMonth() + 1).padStart(2, '0') +
    '-' +
    String(now.getDate()).padStart(2, '0')
  );
}
// Decode the actual en01 payload independently, relative to each run's clock.
// Raw native/Web strings remain untouched; no fixed historical day is substituted.
function en01Day(text: string, context: string) {
  const m = /^[A-Za-z]{3},(\d{2})\/(\d{2})\/(\d{2})$/.exec(text);
  return m ? context.slice(0, 2) + m[3] + '-' + m[1] + '-' + m[2] : null;
}
for (const item of reference.binary.excelOutputs)
  test.each([false, true])(
    `O09 1113a workbook values formats order ${item.case} imported=%s`,
    async (imported) => {
      const r = await observe(imported, item);
      expect(r.web.order).toEqual(r.native.order);
      expect(r.web.records).toHaveLength(r.native.records.length);
      for (const [i, row] of r.native.records.entries())
        for (const n of row) {
          if (n.field === 'DAY' && (n.value === '' || item.case === 'XF200-two')) continue;
          const w = r.web.records[i]!.find((c) => c.field === n.field)!;
          expect(w.field).toBe(n.field);
          expect(w.type).toBe(n.type);
          expect(w.format).toBe(n.format);
          if (n.type === 'number') expect(exactDecimalOperation('cmp', w.value, n.value)).toBe(0);
          else expect(w.value).toBe(n.value);
        }
    },
  );
test.fails.each([false, true])(
  'O09-1113A-06 XF110 NULL DATE exports native string cell type imported=%s',
  async (imported) => {
    const item = reference.binary.excelOutputs.find((p) => p.case === 'XF110-selected')!,
      r = await observe(imported, item),
      native = r.native.records[0]!.find((c) => c.field === 'DAY')!,
      web = r.web.records[0]!.find((c) => c.field === 'DAY')!;
    expect({ type: web.type, value: web.value, format: web.format }).toEqual({
      type: native.type,
      value: native.value,
      format: native.format,
    });
  },
);
test.fails.each([false, true])(
  'O09-1113A-07 XF200 NULL DATE has the native export-clock day imported=%s',
  async (imported) => {
    const item = reference.binary.excelOutputs.find((p) => p.case === 'XF200-two')!,
      r = await observe(imported, item),
      native = r.native.records[0]!.find((c) => c.field === 'DAY')!,
      web = r.web.records[0]!.find((c) => c.field === 'DAY')!;
    expect({
      type: web.type,
      format: web.format,
      isExportClockDay: en01Day(web.value, r.webClockDay) === r.webClockDay,
    }).toEqual({
      type: native.type,
      format: native.format,
      isExportClockDay: en01Day(native.value, r.nativeClockDay) === r.nativeClockDay,
    });
  },
);
