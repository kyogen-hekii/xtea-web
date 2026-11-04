import { expect, test } from 'vitest';
import { newField, newTable } from './application';
import { parseCreateTable, parseSqlExpression, parseSqlPredicate, SqlParseError } from './sql-ddl';

const table = newTable('記録', 'records');
table.fields = [
  { ...newField('ID', 'ID'), type: 'INTEGER' },
  { ...newField('AMOUNT', 'amount'), type: 'DECIMAL', scale: 2 },
  { ...newField('OTHER', 'other'), type: 'DECIMAL', scale: 3 },
  newField('TEXT', 'text'),
  { ...newField('VIRTUAL', 'virtual'), virtual: true },
];
const scope = { table };

test.each([
  '',
  'ID = 1',
  'ID <> -0',
  'ID != +002',
  'ID <= 1.5 AND ID >= 0',
  'ID > 0 OR ID < 0',
  'NOT (ID = 1 OR ID = 2) AND ID = 3',
  'ID IS NULL',
  'ID IS NOT NULL',
  'ID IN (1,3,NULL)',
  'ID NOT IN (1,NULL)',
  'ID BETWEEN +002 AND 3',
  'ID NOT BETWEEN 2 AND 3',
  "TEXT LIKE 'Alpha!%!_' ESCAPE '!'",
  "TEXT NOT LIKE 'alpha%'",
  'TEXT = "T"',
  "TEXT = 'x'' OR ID > 0 --'",
  "TEXT = 'SESSION_ATTRIBUTE:Text'",
  "TEXT = 'USER_ATTRIBUTE:Scope'",
  'ID = USER_ATTRIBUTE:EmployeeNo',
  'ID >= SESSION_ATTRIBUTE:Minimum',
  'AMOUNT < OTHER',
  'AMOUNT > ID',
  'ID = TRUE',
  'ID = FALSE',
  '記録.id = 1',
])('parse-only runtime predicate: %s', (text) => {
  expect(() => parseSqlPredicate(text, scope)).not.toThrow();
});

test.each([
  'ID = 1; DELETE FROM records',
  'ID = 1 -- comment',
  'ID = 1 /* comment */',
  'ID IN (SELECT ID FROM records)',
  'ID = ABS(1)',
  'ID + 1 > 2',
  'ID = 1 OR',
  'ID IN ()',
  'ID BETWEEN 1 OR 2',
  'other.ID = 1',
  'VIRTUAL = 1',
  "TEXT = 'open",
  'ID = 1 UNION SELECT 2',
  'AMOUNT = TEXT',
  'ID LIKE 1',
  "TEXT LIKE 'a!' ESCAPE '!'",
  "TEXT LIKE 'a' ESCAPE ''",
  'ID = 1e2',
  'ID NOT = 1',
  'ID = ?',
  'ID = :param',
  '('.repeat(33) + 'ID = 1' + ')'.repeat(33),
  'ID=1 '.repeat(4000),
  Array(200).fill('ID=1').join(' OR '),
])('refuses runtime-unsupported or malformed syntax with original position: %s', (text) => {
  try {
    parseSqlPredicate(text, scope);
    expect.fail('accepted');
  } catch (error) {
    expect(error).toBeInstanceOf(SqlParseError);
    const diagnostic = error as SqlParseError;
    expect(diagnostic.position.start).toBeGreaterThanOrEqual(0);
    expect(diagnostic.position.end).toBeLessThanOrEqual(text.length);
    expect(diagnostic.message).toContain('位置');
  }
});

test('AST keeps precedence, exact literals, parameter references and original Unicode offsets without resolving values', () => {
  const text = "TEXT = '😀' OR ID = SESSION_ATTRIBUTE:Minimum AND NOT ID = 2";
  const parsed = parseSqlPredicate(text, scope)!;
  expect(parsed).toMatchObject({ kind: 'or', operands: [{ kind: 'comparison' }, { kind: 'and' }] });
  expect(parseSqlExpression('999999999999999999.12', scope)).toMatchObject({
    kind: 'literal',
    value: '999999999999999999.12',
  });
  expect(parseSqlExpression('SESSION_ATTRIBUTE:未設定', scope)).toMatchObject({
    kind: 'attribute',
    name: '未設定',
  });
  expect(parseSqlExpression("'USER_ATTRIBUTE:Scope'", scope)).toMatchObject({
    kind: 'attribute',
    source: 'USER_ATTRIBUTE',
  });
  const broken = "TEXT = '😀' OR missing = 1";
  try {
    parseSqlPredicate(broken, scope);
    expect.fail('accepted');
  } catch (error) {
    expect(error).toMatchObject({
      category: 'reference',
      position: { start: broken.indexOf('missing') },
    });
  }
});

test('aliases/parameters are explicit pure-parser capabilities, never enabled by FixedWhere callers', () => {
  expect(parseSqlExpression('r.id', { table, aliases: ['r'] })).toMatchObject({
    kind: 'field',
    field: 'ID',
  });
  expect(() => parseSqlExpression('r.id', scope)).toThrow('別名');
  for (const name of ['?', ':name', '@name', '$name'])
    expect(parseSqlPredicate('ID=' + name, { table, parameters: true })).toMatchObject({
      kind: 'comparison',
      right: { kind: 'parameter', name },
    });
  expect(() => parseSqlPredicate('ID=:name', scope)).toThrow('未対応');
  expect(() =>
    parseSqlPredicate('id=1', {
      table: { ...table, fields: [...table.fields, newField('id', 'ambiguous')] },
    }),
  ).toThrow('特定');
  expect(() => parseSqlExpression('ID + 1', scope)).toThrow('未対応');
  expect(
    parseCreateTable('CREATE TABLE T (ID INTEGER PRIMARY KEY, LABEL VARCHAR(20))').table.id,
  ).toBe('T');
});
