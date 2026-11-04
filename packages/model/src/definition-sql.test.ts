import { expect, test } from 'vitest';
import { newDetail, newDocument, newField, newFunction, newTable } from './application';
import {
  applyDefinitionScan,
  definitionScanEntries,
  editDefinitionScanEntry,
  previewDefinitionScan,
} from './definition-scan';
import { changedDefinitionSqlProblems } from './definition-sql';

function fixture() {
  const doc = newDocument('runtime', 'grammar', '東京');
  const table = newTable('P', '東京');
  table.fields = [{ ...newField('ID', '番号'), type: 'INTEGER' }, newField('LABEL', '東京')];
  const target = newTable('Q', '参照先');
  target.fields = [{ ...newField('QID', '番号'), type: 'INTEGER' }, newField('TITLE', '参照')];
  table.references = [
    {
      id: 'ref',
      target: 'Q',
      alias: 'q',
      fields: ['ID'],
      targetFields: ['QID'],
      displayFields: [],
      enforce: false,
      attributes: { FixedWhere: "TITLE = '東京'" },
    },
  ];
  doc.tables = [table, target];
  const fn = newFunction('F', table, 'XF310');
  fn.attributes = { HeaderFixedWhere: "LABEL = '東京'", DetailFixedWhere: "TITLE = '東京'" };
  const detail = newDetail('D', table, target);
  detail.attributes.FixedWhere = "TITLE = '東京'";
  fn.details = [detail];
  fn.addRowList = {
    table: 'Q',
    columns: [],
    filters: [],
    buttons: [],
    mapping: [],
    headerMapping: [],
    fixedWhere: "TITLE = '東京'",
    orderBy: '',
    attributes: {},
  };
  doc.functions = [fn];
  return doc;
}

test('selected literal replacement validates actual header/detail/candidate/reference table scopes atomically', () => {
  const doc = fixture();
  const next = applyDefinitionScan(doc, previewDefinitionScan(doc, '東京', '京都'))!;
  expect(next).not.toBeNull();
  expect(next.functions[0]!.attributes.HeaderFixedWhere).toBe("LABEL = '京都'");
  expect(next.functions[0]!.details[0]!.attributes.FixedWhere).toBe("TITLE = '京都'");
  expect(next.functions[0]!.addRowList!.fixedWhere).toBe("TITLE = '京都'");
  expect(next.tables[0]!.references[0]!.attributes.FixedWhere).toBe("TITLE = '京都'");
  const snapshot = JSON.stringify(doc),
    diagnostics: string[] = [];
  // TITLE exists only on Q: root context must not accidentally use the first detail table.
  expect(
    applyDefinitionScan(doc, previewDefinitionScan(doc, 'LABEL', 'TITLE'), (message) =>
      diagnostics.push(message),
    ),
  ).toBeNull();
  expect(diagnostics[0]).toContain('位置 1');
  expect(diagnostics[0]).toContain('function:F');
  expect(JSON.stringify(doc)).toBe(snapshot);
  expect(applyDefinitionScan(doc, previewDefinitionScan(doc, 'TITLE', 'MISSING'))).toBeNull();
});

test('direct SQL edits reject malformed SQL/unknown alias and retain unchanged imported unsupported text', () => {
  const doc = fixture();
  const entry = definitionScanEntries(doc).find((row) => row.attribute === 'HeaderFixedWhere')!;
  for (const text of [
    'LABEL =',
    'LABEL IN ()',
    'missing.ID=1',
    'q.QID=1',
    'ID=ABS(1)',
    'ID=:input',
  ]) {
    const diagnostics: string[] = [];
    expect(
      editDefinitionScanEntry(doc, entry, text, (message) => diagnostics.push(message)),
    ).toBeNull();
    expect(diagnostics[0]).toContain('位置');
  }
  expect(editDefinitionScanEntry(doc, entry, "LABEL='SESSION_ATTRIBUTE:unset'")).not.toBeNull();
  doc.functions[0]!.attributes.HeaderFixedWhere = 'ID=ABS(1)';
  const name = definitionScanEntries(doc).find(
    (row) => row.path[0] === 'tables' && row.path.at(-1) === 'name',
  )!;
  expect(editDefinitionScanEntry(doc, name, 'renamed')).not.toBeNull();
  const fieldName = definitionScanEntries(doc).find(
    (row) => row.path.includes('fields') && row.path.at(-1) === 'name',
  )!;
  expect(editDefinitionScanEntry(doc, fieldName, 'renamed field')).not.toBeNull();
  const sql = definitionScanEntries(doc).find((row) => row.attribute === 'HeaderFixedWhere')!;
  expect(editDefinitionScanEntry(doc, sql, 'ID=ABS(2)')).toBeNull();
  expect(editDefinitionScanEntry(doc, sql, 'ID=2')).not.toBeNull();
});

test('normal definition edits can reuse the same pure validator, including context changes and reference target changes', () => {
  const before = fixture(),
    next = structuredClone(before);
  next.tables[0]!.references[0]!.target = 'P';
  expect(changedDefinitionSqlProblems(before, next)[0]).toMatchObject({
    table: 'P',
    error: { category: 'reference' },
  });
  next.tables[0]!.references[0]!.attributes.FixedWhere = "LABEL='東京'";
  expect(changedDefinitionSqlProblems(before, next)).toEqual([]);
  next.functions[0]!.table = 'missing';
  expect(changedDefinitionSqlProblems(before, next)[0]!.message).toContain('一次テーブル');
});
