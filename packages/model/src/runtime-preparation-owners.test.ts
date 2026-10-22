import { expect, test } from 'vitest';
import { batchConfiguration } from './batch-grouping';
import { FunctionPreparation } from './runtime-preparation';
import { runtimePreloadTablesFixture } from '../../../tests/fixtures/runtime-preload-tables';

test('RV-04 imported XF310 detail twins and independent XF110 BatchFields prepare on their real owners without changing definitions', () => {
  const { document, sheet, batch } = runtimePreloadTablesFixture();
  expect(sheet.table).toBe('HEADERS');
  expect(sheet.columns.map((field) => field.source)).toEqual([
    'LINES.OWNER',
    'LINES.SEQ',
    'LINES.TEXT',
  ]);
  expect(sheet.details[0]!.table).toBe('LINES');
  expect(sheet.details[0]!.columns).toEqual(sheet.columns);
  expect(batch.table).toBe('LINES');
  expect(batch.attributes.BatchTable).toBe('BATCHES');
  expect(batch.batchFields!.map((field) => field.source)).toEqual([
    'BATCHES.GROUP_KEY',
    'BATCHES.COMMENT',
  ]);
  expect(batchConfiguration(document, batch)!.links).toEqual([]);
  const before = structuredClone(document);
  const preparation = new FunctionPreparation(document);
  expect(preparation.summary.diagnostics).toEqual([]);
  expect(preparation.summary.prepared).toEqual([
    { functionId: 'SHEET', type: 'XF310' },
    { functionId: 'BATCH', type: 'XF110' },
  ]);
  for (const fn of [sheet, batch]) {
    const plan = preparation.prepare(fn.id);
    expect(preparation.prepare(fn.id)).toBe(plan);
    expect(preparation.resolve(fn.id)).toBe(fn);
  }
  expect(document).toEqual(before);
});

test('RV-04 BatchTable validation uses native fallback when batchFields is absent; explicit authored deletion wins', () => {
  const { document, batch } = runtimePreloadTablesFixture();
  delete batch.batchFields;
  expect(new FunctionPreparation(document).summary.diagnostics).toEqual([]);
  // The retained native fields must still be validated, not simply skipped.
  document.tables.find((table) => table.id === 'BATCHES')!.fields.pop();
  expect(new FunctionPreparation(document).summary.diagnostics).toMatchObject([
    { functionId: 'BATCH', status: 'failed', message: expect.stringContaining('BATCHES.COMMENT') },
  ]);
  batch.batchFields = [];
  expect(new FunctionPreparation(document).summary.diagnostics).toEqual([]);
});

test('RV-04 malformed header/detail/batch references remain explicit failures on their own tables', () => {
  for (const owner of ['header', 'detail', 'batch', 'primary-column', 'primary-filter'] as const) {
    const { document, sheet, batch } = runtimePreloadTablesFixture();
    const missing = { source: 'MISSING.VALUE', caption: '', options: '', visible: true };
    if (owner === 'header') sheet.fields.push(missing);
    if (owner === 'detail') sheet.details[0]!.columns.push(missing);
    if (owner === 'batch') batch.batchFields!.push(missing);
    if (owner === 'primary-column') batch.columns.push(missing);
    if (owner === 'primary-filter') batch.filters.push(missing);
    expect(new FunctionPreparation(document).summary.diagnostics).toMatchObject([
      {
        functionId: ['header', 'detail'].includes(owner) ? 'SHEET' : 'BATCH',
        status: 'failed',
        message: expect.stringContaining(missing.source),
      },
    ]);
  }
});
