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
  'FLAG IN (SELECT TRUE FROM 記録)',
  'FLAG NOT IN (SELECT false FROM 記録)',
  'FLAG = (SELECT TRUE FROM 記録 WHERE ID=1)',
  'FLAG = (SELECT DISTINCT FALSE FROM 記録)',
  'FLAG = (SELECT (SELECT TRUE FROM 記録 b WHERE b.ID=1) FROM 記録 a WHERE a.ID=1)',
])('Boolean projection has its own intrinsic type: %s', (text) => {
  const boolScope = {
    table: {
      ...table,
      fields: [...table.fields, { ...newField('FLAG', 'Flag'), type: 'BOOLEAN', size: 5 }],
    },
  };
  expect(parseSqlPredicate(text, boolScope)).not.toBeNull();
});
test.each([
  'ID IN (SELECT TRUE FROM 記録)',
  'TEXT = (SELECT FALSE FROM 記録)',
  'ID IN (SELECT NULL FROM 記録)',
  "TEXT IN (SELECT 'true' FROM 記録)",
  'ID IN (SELECT SESSION_ATTRIBUTE:Dynamic FROM 記録)',
])('projected literal types are never borrowed from the compared field: %s', (text) => {
  expect(() => parseSqlPredicate(text, scope)).toThrow(SqlParseError);
});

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
  "TEXT LIKE 'a!' ESCAPE '!'",
  'TEXT LIKE NULL',
  'TEXT LIKE NULL ESCAPE NULL',
  'TEXT = "T"',
  "TEXT = 'x'' OR ID > 0 --'",
  "TEXT = 'SESSION_ATTRIBUTE:Text'",
  "TEXT = 'USER_ATTRIBUTE:Scope'",
  'ID = USER_ATTRIBUTE:EmployeeNo',
  'ID >= SESSION_ATTRIBUTE:Minimum',
  'AMOUNT < OTHER',
  'AMOUNT > ID',
  'ID = ABS(1)',
  'ID + 1 > 2',
  '(ID + 1) * 2 = 6',
  'LENGTH(TEXT) > 0',
  'ID IN (SELECT 1 FROM 記録)',
  '記録.id = 1',
  'ID IN (SELECT ID FROM 記録)',
  'ID IN (SELECT DISTINCT ID FROM 記録)',
  'ID = (SELECT DISTINCT ID FROM 記録)',
  'ID IN (SELECT ALL ID FROM 記録)',
  'EXISTS (SELECT DISTINCT ID FROM 記録)',
  'ID NOT IN (SELECT ID FROM 記録 x WHERE x.ID = 記録.ID)',
  'EXISTS (SELECT * FROM 記録 x WHERE x.ID = 記録.ID)',
  'NOT EXISTS (SELECT 1 FROM 記録 x WHERE x.ID > 1)',
  'ID = (SELECT ID FROM 記録 x WHERE x.ID = 記録.ID)',
])('parse-only runtime predicate: %s', (text) => {
  expect(() => parseSqlPredicate(text, scope)).not.toThrow();
});

test.each([
  'ID = 1; DELETE FROM records',
  'ID = 1 -- comment',
  'ID = 1 /* comment */',
  'ID IN (SELECT ID FROM records)',
  'ID = TRUE',
  'ID = FALSE',
  "ID = (SELECT '1' FROM 記録)",
  'TEXT = (SELECT 1 FROM 記録)',
  'ID = UNSUPPORTED(1)',
  'ID ** 1 > 2',
  'ID = 1 OR',
  'ID IN ()',
  'ID BETWEEN 1 OR 2',
  'other.ID = 1',
  'VIRTUAL = 1',
  "TEXT = 'open",
  'ID = 1 UNION SELECT 2',
  'AMOUNT = TEXT',
  'ID LIKE 1',
  "TEXT LIKE 'a' ESCAPE ''",
  "TEXT LIKE 'a' ESCAPE 'ab'",
  "TEXT LIKE 'a' ESCAPE '😀'",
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

test.each([
  'USER',
  'CURRENT_USER',
  'SESSION_USER',
  'CURRENT_ROLE',
  'CURRENT SCHEMA',
  'CURRENT SQLID',
  '{fn USER()}',
  '{fn CURRENT_USER()}',
])('D15 rejects SQL connection register %s before resolving any row/identity', (register) => {
  for (const text of [
    `TEXT = ${register}`,
    `EXISTS (SELECT ${register} FROM 記録 x WHERE x.ID = 記録.ID)`,
    `ID = COALESCE(NULL, ${register})`,
  ]) {
    expect(() => parseSqlPredicate(text, scope), text).toThrow('D15');
    expect(() => parseSqlPredicate(text, scope), text).toThrow('位置');
  }
  expect(() => parseSqlPredicate(`TEXT = '${register}'`, scope)).not.toThrow();
});

test('RV-S30-1106B-07 register-named columns resolve by expression syntax and SQL identifier scope', () => {
  const names = ['USER', 'CURRENT_USER', 'SESSION_USER', 'CURRENT_ROLE', 'SQLID', 'CURRENT_SCHEMA'];
  const outer = { ...newTable('T', 'Outer'), fields: names.map((id) => newField(id, id)) };
  const inner = { ...newTable('Q', 'Inner'), fields: names.map((id) => newField(id, id)) };
  const scoped = { table: outer, tables: [outer, inner] };
  for (const name of names) {
    expect(parseSqlPredicate(`T.${name} = 'A'`, scoped), name).toMatchObject({
      kind: 'comparison',
      left: { kind: 'field', table: 'T', field: name },
    });
    expect(
      parseSqlPredicate(`EXISTS (SELECT q.${name} FROM Q q WHERE q.${name}=T.${name})`, scoped),
      name,
    ).toMatchObject({ kind: 'exists', query: { value: { field: name, binding: 1 } } });
    expect(parseSqlPredicate(`LENGTH(T.${name}) > 0`, scoped), name).not.toBeNull();
  }
  // Derby columnReference:8022–8058 and internalIdentifier:14505–14540;
  // SQLID is a nonReservedKeyword (14975). CURRENT_SCHEMA is an identifier,
  // unlike the two-token CURRENT SCHEMA register. Bare USER et al are reserved.
  for (const name of ['SQLID', 'CURRENT_SCHEMA']) {
    expect(parseSqlPredicate(`${name} = 'A'`, scoped)).toMatchObject({
      left: { kind: 'field', table: 'T', field: name },
    });
    expect(parseSqlPredicate(`T.${name} IN (SELECT ${name} FROM Q)`, scoped)).toMatchObject({
      values: [{ query: { value: { table: 'Q', field: name, binding: 1 } } }],
    });
    expect(
      parseSqlPredicate(`EXISTS (SELECT ${name} FROM Q q WHERE ${name}=T.${name})`, {
        table: outer,
        tables: [outer, { ...inner, fields: [] }],
      }),
    ).toMatchObject({ query: { value: { table: 'T', field: name } } });
  }
  // Names in FROM/alias declarations are not value expressions under the Web
  // identifier profile; they must not trigger a global name-only D15 scan.
  expect(
    parseSqlPredicate("EXISTS (SELECT 1 FROM USER CURRENT_ROLE WHERE CURRENT_ROLE.SQLID='A')", {
      table: outer,
      tables: [outer, { ...inner, id: 'USER' }],
    }),
  ).not.toBeNull();
  expect(() => parseSqlPredicate("missing.USER = 'A'", scoped)).toThrow('別名');
  expect(() => parseSqlPredicate("T.SQLID = 'A'", { table: inner })).toThrow('別名');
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
      `T.SQLID = ${register}`,
      `EXISTS (SELECT ${register} FROM Q q)`,
      `EXISTS (SELECT 1 FROM Q q WHERE q.SQLID=${register})`,
      `EXISTS (SELECT 1 FROM Q q WHERE EXISTS (SELECT ${register} FROM Q nested))`,
      `LENGTH(COALESCE('A', ${register})) > 0`,
    ]) {
      try {
        parseSqlPredicate(text, scoped);
        expect.fail('accepted SQL register');
      } catch (error) {
        const start = text.indexOf(register) + (register.startsWith('{fn ') ? 4 : 0);
        expect(error, text).toMatchObject({ category: 'unsupported', position: { start } });
        expect((error as Error).message, text).toContain('D15');
      }
    }
  }
});

test('D15 temporal strings share the DEFAULT format boundary, while ordinary character data stays opaque', () => {
  const temporal = {
    ...table,
    fields: [
      ...table.fields,
      { ...newField('DAY', 'Day'), type: 'DATE' },
      { ...newField('CLOCK', 'Clock'), type: 'TIME' },
    ],
  };
  for (const text of [
    "DAY = 'November 6, 2026'",
    "DAY IN ('6 November 2026')",
    "DAY BETWEEN '2026-11-06' AND '6 November 2026'",
    "CLOCK = '午前10時'",
    "ID = DATE('6 November 2026')",
    "TEXT = CHAR({d '6 November 2026'})",
  ])
    expect(() => parseSqlPredicate(text, { table: temporal }), text).toThrow('D15');
  for (const text of [
    "DAY = '2026-11-06'",
    "DAY IN ('11/06/2026','06.11.2026')",
    "CLOCK = '24:00:00'",
    "TEXT = '6 November 2026'",
    'DAY = SESSION_ATTRIBUTE:Locale',
  ])
    expect(() => parseSqlPredicate(text, { table: temporal }), text).not.toThrow();
});

test('subquery scopes resolve project tables, SQL aliases, shadowing and outer references without IO', () => {
  const other = {
    ...newTable('Other', 'other'),
    fields: [{ ...newField('K', 'key'), type: 'INTEGER' }],
  };
  const tree = parseSqlPredicate('EXISTS (SELECT K FROM Other x WHERE x.K = 記録.ID)', {
    table,
    tables: [table, other],
  });
  expect(tree).toMatchObject({
    kind: 'exists',
    query: {
      table: 'Other',
      alias: 'x',
      binding: 1,
      value: { kind: 'field', table: 'Other', field: 'K', binding: 1 },
      where: {
        kind: 'comparison',
        left: { binding: 1, field: 'K' },
        right: { table: '記録', field: 'ID' },
      },
    },
  });
  for (const text of [
    'ID IN (SELECT K FROM missing)',
    'ID IN (SELECT K FROM Other x WHERE Other.K = 1)',
    'ID IN (SELECT x.K FROM Other x WHERE x.missing = 1)',
    'EXISTS (SELECT VIRTUAL FROM 記録)',
    'ID IN (SELECT * FROM Other)',
  ])
    expect(() => parseSqlPredicate(text, { table, tables: [table, other] }), text).toThrow(
      SqlParseError,
    );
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
  expect(parseSqlExpression('ID + 1', scope)).toMatchObject({
    kind: 'computed',
    expression: { kind: 'numeric', operator: '+' },
    inputs: [{ kind: 'field', field: 'ID' }],
  });
  expect(
    parseCreateTable('CREATE TABLE T (ID INTEGER PRIMARY KEY, LABEL VARCHAR(20))').table.id,
  ).toBe('T');
});
