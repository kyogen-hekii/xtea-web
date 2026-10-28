import { expect, test } from 'vitest';
import { headerDetailReportDefinition } from './header-detail-report';
import { definitionDiagnostics } from './definition-diagnostics';
import { headerDetailReportFixture } from '../../../tests/fixtures/header-detail-report';

test('RV-01/02: the report plan qualifies accepted sources and honors canonical caption edits/removal without changing imported snapshots', () => {
  const f = headerDetailReportFixture('Different');
  const column = f.first.columns[0]!;
  column.source = 'TEXT';
  column.options = 'CAPTION(Old)';
  column.caption = 'New';
  const plan = () => headerDetailReportDefinition(f.document, f.report).blocks[0]!;
  expect(plan().columns[0]).toMatchObject({ source: f.lines.id + '.TEXT', caption: 'New' });
  expect(plan().columns[1]!.source).toBe('unit.LABEL');
  column.caption = '';
  const field = f.lines.fields.find((field) => field.id === 'TEXT')!;
  field.attributes.ColumnName = 'Default heading';
  expect(plan().columns[0]!.caption).toBe('Default heading');
  expect(column).toMatchObject({ source: 'TEXT', caption: '', options: 'CAPTION(Old)' });
});

test('S08 report planning ignores opaque detail attributes and permits routed sub-DB details', () => {
  const f = headerDetailReportFixture('OpaquePlan');
  const plain = headerDetailReportDefinition(f.document, f.report);
  f.lines.attributes.ActiveWhere = "STATE = 'unterminated";
  f.lines.attributes.RangeKey = ';';
  const annotated = headerDetailReportDefinition(f.document, f.report);
  expect(annotated.blocks.map((block) => ({ ...block, table: block.table.id }))).toEqual(
    plain.blocks.map((block) => ({ ...block, table: block.table.id })),
  );
  f.lines.attributes.DB = 'remote';
  const remote = headerDetailReportDefinition(f.document, f.report);
  expect(remote.blocks.map((block) => ({ ...block, table: block.table.id }))).toEqual(
    plain.blocks.map((block) => ({ ...block, table: block.table.id })),
  );
});

test('R23 validates source-independent table layouts, key relations, ordering, options, styles and fonts without mutating drafts', () => {
  const f = headerDetailReportFixture('Unrelated', true);
  const plan = () => headerDetailReportDefinition(f.document, f.report);
  expect(plan().blocks[0]).toMatchObject({
    headerFields: ['TENANT', 'KEY'],
    keyFields: ['ORG', 'OWNER', 'SEQ'],
    rowNoWidth: 7,
  });
  f.first.columns[0]!.attributes!.Width = '-1';
  expect(plan).toThrow('幅');
  expect(definitionDiagnostics(f.document)).toContainEqual(
    expect.objectContaining({ path: 'runtime.PDF', message: expect.stringContaining('幅') }),
  );
  f.first.columns[0]!.attributes!.Width = '20';
  f.first.columns[0]!.options = 'WITH_TOTAL';
  expect(plan).toThrow('数値');
  f.first.columns[0]!.options = 'UNSUPPORTED_OPTION';
  expect(plan).toThrow('未対応');
  f.first.columns[0]!.options = '';
  f.first.attributes.OrderBy = 'MISSING.FIELD(D)';
  expect(plan).toThrow('一覧順');
  f.first.attributes.OrderBy = '';
  f.first.attributes.FontStyle = 'unsupported';
  expect(plan).toThrow('字体');
  f.first.attributes.FontStyle = 'NORMAL';
  f.first.headerFields = ['MISSING'];
  expect(plan).toThrow('キー対応');
});
