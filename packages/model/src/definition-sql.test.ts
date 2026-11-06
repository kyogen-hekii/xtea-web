import { expect, test } from 'vitest';
import {
  newDetail,
  newDocument,
  newField,
  newFunction,
  newTable,
  validateApplication,
} from './application';
import {
  applyDefinitionScan,
  definitionScanEntries,
  editDefinitionScanEntry,
  previewDefinitionScan,
} from './definition-scan';
import { changedDefinitionSqlProblems, definitionSqlProblems } from './definition-sql';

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
    'ID=UNSUPPORTED(1)',
    'ID=:input',
  ]) {
    const diagnostics: string[] = [];
    expect(
      editDefinitionScanEntry(doc, entry, text, (message) => diagnostics.push(message)),
    ).toBeNull();
    expect(diagnostics[0]).toContain('位置');
  }
  expect(editDefinitionScanEntry(doc, entry, "LABEL='SESSION_ATTRIBUTE:unset'")).not.toBeNull();
  doc.functions[0]!.attributes.HeaderFixedWhere = 'ID=UNSUPPORTED(1)';
  const name = definitionScanEntries(doc).find(
    (row) => row.path[0] === 'tables' && row.path.at(-1) === 'name',
  )!;
  expect(editDefinitionScanEntry(doc, name, 'renamed')).not.toBeNull();
  const fieldName = definitionScanEntries(doc).find(
    (row) => row.path.includes('fields') && row.path.at(-1) === 'name',
  )!;
  expect(editDefinitionScanEntry(doc, fieldName, 'renamed field')).not.toBeNull();
  const sql = definitionScanEntries(doc).find((row) => row.attribute === 'HeaderFixedWhere')!;
  expect(editDefinitionScanEntry(doc, sql, 'ID=UNSUPPORTED(2)')).toBeNull();
  expect(editDefinitionScanEntry(doc, sql, 'ID=2')).not.toBeNull();
});

test('subqueries use the same editor scope for header/detail/reference and revalidate changed target columns', () => {
  const doc = fixture();
  for (const [attribute, sql] of [
    ['HeaderFixedWhere', 'ID IN (SELECT QID FROM Q q WHERE q.QID = P.ID)'],
    ['DetailFixedWhere', 'QID IN (SELECT ID FROM P)'],
  ]) {
    const entry = definitionScanEntries(doc).find(
      (entry) => entry.owner === 'function:F' && entry.attribute === attribute,
    )!;
    const next = editDefinitionScanEntry(doc, entry, sql!)!;
    expect(next).not.toBeNull();
    expect(next.functions[0]!.attributes[attribute!]).toBe(sql);
  }
  doc.functions[0]!.attributes.HeaderFixedWhere = 'ID IN (SELECT QID FROM Q)';
  const next = structuredClone(doc);
  next.tables[1]!.fields = next.tables[1]!.fields.filter((field) => field.id !== 'QID');
  expect(changedDefinitionSqlProblems(doc, next)).toEqual([
    expect.objectContaining({
      owner: 'function:F',
      error: expect.objectContaining({ category: 'reference' }),
    }),
  ]);
  expect(doc.functions[0]!.attributes.HeaderFixedWhere).toBe('ID IN (SELECT QID FROM Q)');
});

test('RV-S30-1106C-03/04 E14 edits/scans retain joined comma operands and literal parentheses', () => {
  const doc = fixture();
  const text =
    "ID=(SELECT COUNT(*) FROM P a, Q b RIGHT JOIN Q c ON b.QID=c.QID) AND EXISTS (SELECT ')' FROM Q q)";
  doc.functions[0]!.attributes.HeaderFixedWhere = text;
  const entry = definitionScanEntries(doc).find((row) => row.attribute === 'HeaderFixedWhere')!;
  const before = structuredClone(doc);
  expect(editDefinitionScanEntry(doc, entry, text)).not.toBeNull();
  expect(editDefinitionScanEntry(doc, entry, text.replace('b.QID=c.QID', 'a.ID=c.QID'))).toBeNull();
  const next = applyDefinitionScan(doc, previewDefinitionScan(doc, "SELECT ')'", "SELECT '('"))!;
  expect(next.functions[0]!.attributes.HeaderFixedWhere).toBe(
    text.replace("SELECT ')'", "SELECT '('"),
  );
  expect(definitionSqlProblems(next)).toEqual([]);
  expect(doc).toEqual(before);
});

test('RV-S30-1106C-08/09/10 E14 derived MOD, duplicate aliases and correlation use the shared scope rules', () => {
  const doc = fixture();
  const entry = definitionScanEntries(doc).find((row) => row.attribute === 'HeaderFixedWhere')!;
  const valid = 'ID=(SELECT MOD(d.N,2) FROM (SELECT ID+1 AS N FROM P WHERE ID=2) d)';
  expect(editDefinitionScanEntry(doc, entry, valid)).not.toBeNull();
  doc.functions[0]!.attributes.HeaderFixedWhere = valid;
  expect(definitionSqlProblems(doc)).toEqual([]);
  const next = applyDefinitionScan(doc, previewDefinitionScan(doc, 'ID+1', 'ID+3'))!;
  expect(next.functions[0]!.attributes.HeaderFixedWhere).toContain('ID+3');
  for (const sql of [
    'ID=(SELECT d.K FROM (VALUES (1)) d(K) CROSS JOIN (VALUES (2)) D(K))',
    'ID IN (SELECT d.K FROM (SELECT P.ID AS K FROM Q q) d)',
    'ID IN (SELECT d.K FROM P s CROSS JOIN (SELECT s.ID AS K FROM Q q) d)',
  ])
    expect(editDefinitionScanEntry(doc, entry, sql), sql).toBeNull();
  expect(doc.functions[0]!.attributes.HeaderFixedWhere).toBe(valid);
});

test('ordinary editing diagnoses every scope through E14, including retained invalid text, without resolving attributes', () => {
  const doc = fixture();
  doc.functions[0]!.attributes.HeaderFixedWhere = 'ID = USER';
  doc.functions[0]!.attributes.DetailFixedWhere = 'QID = CURRENT_USER';
  doc.functions[0]!.details[0]!.attributes.FixedWhere = 'QID = SESSION_USER';
  doc.functions[0]!.addRowList!.fixedWhere = 'QID = CURRENT SCHEMA';
  doc.tables[0]!.references[0]!.attributes.FixedWhere = 'QID = CURRENT_ROLE';
  const before = JSON.stringify(doc);
  const errors = definitionSqlProblems(doc);
  expect(errors).toHaveLength(5);
  expect(
    errors.every(
      (problem) => problem.error.category === 'unsupported' && problem.message.includes('D15'),
    ),
  ).toBe(true);
  const state = { formatVersion: 2 as const, documents: [doc], mappings: [] };
  const issues = validateApplication(state).filter((issue) => issue.code === 'sql-predicate');
  expect(issues).toHaveLength(5);
  expect(issues.every((issue) => issue.document === doc.id && issue.severity === 'error')).toBe(
    true,
  );
  expect(changedDefinitionSqlProblems(doc, structuredClone(doc))).toEqual([]);
  expect(JSON.stringify(doc)).toBe(before);
  for (const fn of doc.functions) {
    fn.attributes.HeaderFixedWhere = 'ID >= SESSION_ATTRIBUTE:Minimum';
    fn.attributes.DetailFixedWhere = '';
    fn.details[0]!.attributes.FixedWhere = '';
    fn.addRowList!.fixedWhere = '';
  }
  doc.tables[0]!.references[0]!.attributes.FixedWhere = '';
  expect(definitionSqlProblems(doc)).toEqual([]);
  doc.kind = 'design';
  doc.functions[0]!.attributes.HeaderFixedWhere = 'invalid preserved design metadata';
  expect(definitionSqlProblems(doc)).toEqual([]);
});

test('RV-S30-1106B-07 ordinary register-named columns remain valid in every definition predicate scope', () => {
  const doc = fixture();
  for (const table of doc.tables)
    table.fields.push(
      ...['USER', 'CURRENT_USER', 'SESSION_USER', 'CURRENT_ROLE', 'SQLID', 'CURRENT_SCHEMA'].map(
        (id) => newField(id, id),
      ),
    );
  const before = structuredClone(doc);
  const fn = doc.functions[0]!;
  fn.attributes.FixedWhere = "P.USER = 'A' AND SQLID = 'column' AND CURRENT_SCHEMA = 'ordinary'";
  fn.attributes.HeaderFixedWhere = "P.CURRENT_ROLE = 'staff'";
  fn.attributes.DetailFixedWhere = "Q.CURRENT_USER = 'A'";
  fn.details[0]!.attributes.FixedWhere =
    'Q.SESSION_USER = (SELECT p.USER FROM P p WHERE p.CURRENT_ROLE=Q.CURRENT_ROLE)';
  fn.addRowList!.fixedWhere =
    'SQLID = (SELECT SQLID FROM P p WHERE p.CURRENT_SCHEMA=Q.CURRENT_SCHEMA)';
  doc.tables[0]!.references[0]!.attributes.FixedWhere =
    'Q.USER = (SELECT p.CURRENT_USER FROM P p WHERE p.CURRENT_ROLE=Q.CURRENT_ROLE)';
  expect(definitionSqlProblems(doc)).toEqual([]);
  expect(changedDefinitionSqlProblems(before, doc)).toEqual([]);
  expect(
    validateApplication({ formatVersion: 2, documents: [doc], mappings: [] }).filter(
      (issue) => issue.code === 'sql-predicate',
    ),
  ).toEqual([]);
});

test('RV-S30-1106B-07 real registers still produce D15 at their original position in all six definition scopes', () => {
  const doc = fixture();
  for (const table of doc.tables)
    table.fields.push(
      ...['USER', 'CURRENT_USER', 'SESSION_USER', 'CURRENT_ROLE', 'SQLID', 'CURRENT_SCHEMA'].map(
        (id) => newField(id, id),
      ),
    );
  for (const register of [
    'USER',
    'CURRENT_USER',
    'SESSION_USER',
    'CURRENT_ROLE',
    'CURRENT SCHEMA',
    'CURRENT SQLID',
    '{fn USER()}',
    '{fn CURRENT_USER()}',
    '{fn SESSION_USER()}',
  ]) {
    for (const text of [
      `1 = ${register}`,
      `EXISTS (SELECT ${register} FROM P p)`,
      `EXISTS (SELECT 1 FROM Q q WHERE q.SQLID=${register})`,
      `LENGTH(COALESCE('A', ${register})) = 1`,
    ]) {
      const fn = doc.functions[0]!;
      fn.attributes = { FixedWhere: text, HeaderFixedWhere: text, DetailFixedWhere: text };
      fn.details[0]!.attributes.FixedWhere = text;
      fn.addRowList!.fixedWhere = text;
      doc.tables[0]!.references[0]!.attributes.FixedWhere = text;
      const errors = definitionSqlProblems(doc);
      expect(errors, text).toHaveLength(6);
      const start = text.indexOf(register) + (register.startsWith('{fn ') ? 4 : 0);
      for (const problem of errors) {
        expect(problem.error.position.start, problem.message).toBe(start);
        expect(problem.message).toContain('D15');
        expect(problem.message).toContain(problem.owner);
      }
    }
  }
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
