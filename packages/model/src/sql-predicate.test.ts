import { expect, test } from 'vitest';
import { computedBinaryFixture } from '../../../tests/fixtures/sql-computed-binary';
import { binaryWildcardRefusals } from '../../../tests/fixtures/sql-binary-boundary';
import {
  wildcardOrderFields,
  wildcardOrderRefusals,
  wildcardOrderControls,
} from '../../../tests/fixtures/sql-wildcard-order';
import {
  multipleVolatilePredicates,
  singleVolatilePredicates,
} from '../../../tests/fixtures/sql-volatile-order';
import {
  regenerableQueryCases,
  regenerationPayloads,
} from '../../../tests/fixtures/sql-regeneration';
import { newField, newTable } from './application';
import {
  parseCreateTable,
  parseSqlExpression,
  parseSqlPredicate,
  SqlParseError,
  sqlTypeFamily,
  sqlTypeBinary,
  sqlPredicateComparable,
} from './sql-ddl';

const orderTables = Object.entries(wildcardOrderFields).map(([id, fields]) => {
  const table = newTable(id, id);
  table.fields = fields.map(([name, type]) => ({ ...newField(name, name), type }));
  return table;
});
const orderScope = { table: orderTables[0]!, tables: orderTables };
test.each(wildcardOrderRefusals)(
  'RV12/13 parser $reason refuses before ordinal/name binding can hide it: $sql',
  ({ sql, reason }) => {
    expect(() => parseSqlPredicate(sql, orderScope)).toThrow(SqlParseError);
    expect(() => parseSqlPredicate(sql, orderScope)).toThrow(
      reason === 'binary' ? /D16\(a\).*区分1.*位置/s : /ORDER BY.*曖昧.*位置/s,
    );
  },
);
test('RV12/13 USING/NATURAL keys precede each side remainder; qualified stars exclude shared keys', () => {
  const minimalTables = orderTables.map((table) => ({
    ...table,
    fields: table.fields.filter((field) =>
      table.id === 'F' ? ['B', 'ID'].includes(field.id) : field.id === 'ID',
    ),
  }));
  for (const item of [wildcardOrderRefusals[0]!, wildcardOrderRefusals[11]!])
    expect(() =>
      parseSqlPredicate(item.sql, { table: minimalTables[0]!, tables: minimalTables }),
    ).toThrow(item.reason === 'binary' ? /D16\(a\).*区分1.*位置/s : /ORDER BY.*曖昧.*位置/s);
  for (const [sql, names, source] of [
    ['EXISTS(SELECT * FROM F JOIN G USING(ID) ORDER BY 1)', ['ID', 'B', 'K', 'A', 'K', 'Z'], 'F'],
    [
      'EXISTS(SELECT * FROM F RIGHT JOIN G USING(ID) ORDER BY 1)',
      ['ID', 'B', 'K', 'A', 'K', 'Z'],
      'G',
    ],
    ['EXISTS(SELECT * FROM F JOIN G USING(K,ID) ORDER BY 1)', ['K', 'ID', 'B', 'A', 'Z'], 'F'],
    ['EXISTS(SELECT * FROM F NATURAL JOIN G ORDER BY 1)', ['ID', 'K', 'B', 'A', 'Z'], 'F'],
    [
      'EXISTS(SELECT * FROM F JOIN G USING(ID,K) JOIN H USING(K) ORDER BY 1)',
      ['K', 'ID', 'B', 'A', 'Z', 'W'],
      'F',
    ],
    [
      'EXISTS(SELECT * FROM F f,G g JOIN H h USING(K) ORDER BY 2)',
      ['B', 'ID', 'K', 'A', 'K', 'ID', 'Z', 'W'],
      'F',
    ],
    ['EXISTS(SELECT F.* FROM F JOIN G USING(ID,K) ORDER BY 2)', ['B', 'A'], 'F'],
  ] as const) {
    const parsed = parseSqlPredicate(sql, orderScope);
    if (parsed?.kind !== 'exists') throw Error('expected EXISTS');
    expect(
      parsed.query.outputs!.map((output) => output.name),
      sql,
    ).toEqual(names);
    expect(parsed.query.outputs![0]!.value).toMatchObject({ kind: 'field', table: source });
  }
  expect(() =>
    parseSqlPredicate('EXISTS(SELECT * FROM F JOIN G USING(ID,ID) ORDER BY 1)', orderScope),
  ).toThrow(/重複.*位置/);
});
test('RV12/13 qualified ORDER and truly equivalent repeated outputs keep their meaning', () => {
  for (const sql of wildcardOrderControls)
    expect(() => parseSqlPredicate(sql, orderScope), sql).not.toThrow();
});

const wildcardTable = newTable('F', 'Wildcard fields');
wildcardTable.fields = [
  { ...newField('ID', 'ID'), type: 'INTEGER' },
  { ...newField('B', 'B'), type: 'BINARY' },
  { ...newField('VIRTUAL', 'Virtual'), virtual: true },
];
test.each(binaryWildcardRefusals)(
  'RV10 wildcard $reason stays positioned before EXISTS compaction: $sql',
  ({ sql, reason }) => {
    const parse = () => parseSqlPredicate(sql, { table: wildcardTable, tables: [wildcardTable] });
    expect(parse).toThrow(SqlParseError);
    expect(parse).toThrow(
      reason === 'binary' ? /D16\(a\).*区分1.*位置/s : /複数列の集合演算にはtuple型adapter.*位置/s,
    );
  },
);
test('RV10 only plain EXISTS compacts; DISTINCT/group/order/paging preserve wildcard fields and count', () => {
  const table = {
    ...wildcardTable,
    fields: wildcardTable.fields.map((field) =>
      field.id === 'B' ? { ...field, type: 'VARCHAR' } : field,
    ),
  };
  for (const suffix of [
    '',
    ' GROUP BY ID,B',
    ' ORDER BY ID',
    ' OFFSET 1 ROW',
    ' FETCH FIRST ROW ONLY',
  ]) {
    for (const distinct of [false, true]) {
      const result = parseSqlPredicate(
        'EXISTS(SELECT ' + (distinct ? 'DISTINCT ' : '') + '* FROM F' + suffix + ')',
        { table, tables: [table] },
      );
      if (result?.kind !== 'exists') throw Error('expected EXISTS');
      const outputs = result.query.outputs!;
      if (!distinct && !suffix)
        expect(outputs).toEqual([
          { name: '1', value: expect.objectContaining({ kind: 'literal', value: '1' }) },
        ]);
      else expect(outputs.map((output) => output.name)).toEqual(['ID', 'B']);
    }
  }
  expect(() =>
    parseSqlPredicate('EXISTS(SELECT * FROM (SELECT * FROM F a JOIN F b USING(ID)) d)', {
      table,
      tables: [table],
    }),
  ).toThrow(/派生wildcard列順.*位置/s);
  const wrapped = parseSqlPredicate('EXISTS((SELECT f.* FROM F f))', { table, tables: [table] });
  expect(wrapped).toMatchObject({
    kind: 'exists',
    query: { outputs: [{ name: '1' }], wrapped: { outputs: [{ name: '1' }] } },
  });
  for (const sql of [
    'EXISTS(SELECT * FROM F UNION SELECT * FROM F)',
    'EXISTS(SELECT * FROM F UNION ALL SELECT * FROM F)',
    'ID IN(SELECT * FROM F)',
  ])
    expect(() => parseSqlPredicate(sql, { table, tables: [table] })).toThrow(/tuple|1列/);
  expect(() =>
    parseSqlPredicate('EXISTS(SELECT missing.* FROM F)', { table, tables: [table] }),
  ).toThrow(/wildcard.*位置/);
});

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
  ['CHAR FOR BIT DATA', 'BINARY', true],
  ['VARCHAR FOR BIT DATA', 'VARBINARY', true],
  ['LONG VARCHAR FOR BIT DATA', 'LONGVARBINARY', false],
  [' long   varchar for bit data ', 'LONGVARBINARY', false],
  ['LONG VARCHAR', 'LONGVARCHAR', false],
] as const)('RV-S30-1111A-01 %s normalizes family before legality', (name, family, comparable) => {
  expect(sqlTypeFamily(name)).toBe(family);
  expect(sqlPredicateComparable(name)).toBe(comparable);
  expect(sqlPredicateComparable(family)).toBe(comparable);
  expect(sqlTypeBinary(name)).toBe(family !== 'LONGVARCHAR');
});
test.each([
  'CLOB',
  'BLOB',
  'LONGVARCHAR',
  'LONG VARCHAR',
  'LONGVARBINARY',
  'LONG VARCHAR FOR BIT DATA',
])('S30 final %s comparison/null/count policy is explicit', (type) => {
  const table = newTable('LOB_ROWS', 'LOB rows');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER' },
    { ...newField('V', 'V'), type },
  ];
  const scope = { table, tables: [table] };
  for (const sql of [
    'V=V',
    'V<>V',
    'V=NULL',
    'NULLIF(V,V) IS NULL',
    'V IN(V)',
    'V BETWEEN V AND V',
    'V=ALL(SELECT V FROM LOB_ROWS)',
    'ID=(SELECT COUNT(DISTINCT V) FROM LOB_ROWS)',
    'V=(SELECT MIN(V) FROM LOB_ROWS)',
    'V=(SELECT MAX(V) FROM LOB_ROWS)',
    'EXISTS(SELECT V FROM LOB_ROWS ORDER BY V)',
    'EXISTS(SELECT V FROM LOB_ROWS GROUP BY V)',
    'EXISTS(SELECT DISTINCT V FROM LOB_ROWS)',
    'EXISTS(SELECT V FROM LOB_ROWS UNION SELECT V FROM LOB_ROWS)',
    'EXISTS(SELECT V FROM LOB_ROWS INTERSECT SELECT V FROM LOB_ROWS)',
    'EXISTS(SELECT V FROM LOB_ROWS EXCEPT SELECT V FROM LOB_ROWS)',
    'ID=(SELECT COUNT(DISTINCT d.V) FROM (SELECT V FROM LOB_ROWS) d)',
    'ID=(SELECT COUNT(DISTINCT CASE WHEN TRUE THEN V ELSE V END) FROM LOB_ROWS)',
    'ID=(SELECT MIN(COALESCE(V,V)) FROM LOB_ROWS)',
  ]) {
    for (const text of [sql, 'NOT (' + sql + ')'])
      if (
        ['BLOB', 'LONGVARBINARY', 'LONG VARCHAR FOR BIT DATA'].includes(type) &&
        ['V=V', 'V<>V', 'V=NULL', 'V IN(V)', 'V=ALL(SELECT V FROM LOB_ROWS)'].includes(sql)
      )
        expect(() => parseSqlPredicate(text, scope), text).not.toThrow();
      else expect(() => parseSqlPredicate(text, scope), text).toThrow(/原本|LOB/);
  }
  for (const text of [
    'V IS NULL',
    'V IS NOT NULL',
    'ID=(SELECT COUNT(V) FROM LOB_ROWS)',
    'ID=(SELECT COUNT(ALL V) FROM LOB_ROWS)',
    'ID=(SELECT COUNT(ALL d.V) FROM (SELECT V FROM LOB_ROWS) d)',
  ])
    expect(parseSqlPredicate(text, scope), text).toBeTruthy();
});
test.each(['VAR_POP', 'VAR_SAMP', 'STDDEV_POP', 'STDDEV_SAMP'])(
  'S30 1111a %s is a typed DOUBLE modern aggregate, never an uncatalogued scalar',
  (name) => {
    const context = { table, tables: [table] };
    expect(parseSqlPredicate(`ID=(SELECT ${name}(AMOUNT) FROM 記録)`, context)).toMatchObject({
      kind: 'comparison',
      right: { kind: 'subquery', query: { value: { kind: 'aggregate', name, type: 'DOUBLE' } } },
    });
    expect(parseSqlPredicate(`ID=(SELECT ABS(${name}(ID)) FROM 記録)`, context)).toBeTruthy();
    for (const text of [
      `ID=(SELECT ${name}(DISTINCT ID) FROM 記録)`,
      `ID=(SELECT ${name}(TEXT) FROM 記録)`,
      `ID=(SELECT ${name}(SUM(ID)) FROM 記録)`,
      `${name}(ID)=1`,
    ])
      expect(() => parseSqlPredicate(text, context), text).toThrow();
  },
);
test.each([
  "{t '1.02'}=TIME('01:02:00')",
  "TIME '1.02'=TIME('01:02:00')",
  "{d '02/29/2028'}=DATE('2028-02-29')",
])('merged literal precheck retains JDBC separators without a profile: %s', (text) => {
  expect(() => parseSqlPredicate(text, scope)).toThrow('D15');
  expect(() => parseSqlPredicate("TIME('1.02')=TIME('01:02:00')", scope)).not.toThrow();
});
test.each(multipleVolatilePredicates)(
  'RV06 whole predicate multi-call check precedes execution: %s',
  (text) => {
    const before = structuredClone(table);
    for (const value of [text, 'NOT (' + text + ')', 'NOT NOT (' + text + ')']) {
      expect(() => parseSqlPredicate(value, scope)).toThrow(
        computedBinaryFixture(text)
          ? /D16\(a\).*区分3.*位置/s
          : /複数volatile呼出し.*D16\(a\).*位置/s,
      );
    }
    expect(table).toEqual(before);
  },
);
test.each(singleVolatilePredicates)(
  'RV06 single-call predicates/independent parses remain accepted: %s',
  (text) => {
    if (computedBinaryFixture(text)) {
      expect(() => parseSqlPredicate(text, scope)).toThrow(/D16\(a\).*区分3.*位置/s);
      return;
    }
    expect(parseSqlPredicate(text, scope)).not.toBeNull();
    expect(parseSqlPredicate(text, scope)).not.toBeNull();
  },
);
test('RV06 value-expression entry and statement-stable clocks share the policy', () => {
  expect(() => parseSqlExpression('SYSFUN.RANDOM()+SYSFUN.RAND(1)', scope)).toThrow(
    '複数volatile呼出し',
  );
  expect(
    parseSqlExpression('SYSFUN.RANDOM()+YEAR(CURRENT_DATE)-YEAR(CURRENT_DATE)', scope),
  ).toBeTruthy();
});
for (const [payloadKind, payload] of Object.entries(regenerationPayloads))
  test.each(regenerableQueryCases('BOUND', payload))(
    'RV-O02-1111A-01 ' + payloadKind + ' query path %s preserves its model',
    (_path, text) => {
      const bound = newTable('BOUND', 'Bound');
      bound.fields = ['K', 'ID'].map((id) => ({ ...newField(id, id), type: 'INTEGER', size: 10 }));
      bound.keys = [{ type: 'PK', fields: ['K', 'ID'] }];
      const before = structuredClone(bound);
      for (const candidate of [
        text,
        'NOT (' + text + ')',
        'NOT NOT (' + text + ')',
        'NOT ((' + text + ') AND K>0)',
        'NOT ((' + text + ') OR K<0)',
      ]) {
        if (payloadKind === 'cleared' || payloadKind === 'volatile')
          expect(() => parseSqlPredicate(candidate, { table: bound }), candidate).toThrow(
            /D16\(a\).*位置/s,
          );
        else expect(parseSqlPredicate(candidate, { table: bound }), candidate).not.toBeNull();
        expect(bound).toEqual(before);
      }
    },
  );
test.each([
  'ID IN (WITH d(N) AS (VALUES(1)) SELECT N FROM d)',
  'EXISTS (SELECT 1 FROM LATERAL (VALUES(1)) d(N))',
  'EXISTS (SELECT 1 FROM TABLE(APP.F()))',
  'ID=(VALUES(1,2))',
])(
  'query shapes outside the validated AST remain rejected before regeneration or SQL dispatch: %s',
  (text) => {
    const before = structuredClone(table);
    expect(() => parseSqlPredicate(text, scope)).toThrow(SqlParseError);
    expect(table).toEqual(before);
  },
);
const cacheSelector = 'CASE ID WHEN ID THEN 2 ELSE 3 END';
test.each(
  [
    '(' + cacheSelector + ') IN (0,1)',
    '(' + cacheSelector + ') NOT IN (0,1)',
    '(' + cacheSelector + ') BETWEEN 1 AND 3',
    '(' + cacheSelector + ') NOT BETWEEN 1 AND 3',
    'COALESCE(' + cacheSelector + ',4)=2',
    '(' + cacheSelector + ')=ALL(VALUES(2))',
    '(' + cacheSelector + ')=ANY(VALUES(2))',
    '(' + cacheSelector + ')=SOME(VALUES(2))',
    '(' + cacheSelector + ') IN (SELECT ID FROM 記録 s)',
    'SYSFUN.RANDOM() IN (0,1)',
    'ID=SYSFUN.RAND(0)',
    'ID<>(CASE 2 WHEN 2 THEN 3 ELSE 4 END)',
    '(CASE 2 WHEN 2 THEN 2 ELSE 3 END) IN (ID)',
    'ID=ALL(SELECT SYSFUN.RANDOM() FROM 記録 s)',
    'ID=ANY(SELECT SYSFUN.RANDOM() FROM 記録 s)',
    'ID=SOME(SELECT SYSFUN.RANDOM() FROM 記録 s)',
  ].flatMap((text) => [
    text,
    'NOT (' + text + ')',
    'NOT NOT (' + text + ')',
    'NOT ((' + text + ') AND ID>0)',
    'NOT ((' + text + ') OR ID<0)',
  ]),
)(
  'D16 RV08 editor/publication parser refuses polarity-sensitive forms with source position: %s',
  (text) => {
    const before = structuredClone(table);
    try {
      parseSqlPredicate(text, scope);
      throw new Error('D16 refusal was bypassed');
    } catch (error) {
      expect(error).toBeInstanceOf(SqlParseError);
      const issue = error as SqlParseError;
      expect(issue.category).toBe('unsupported');
      expect(issue.message).toContain('D16(a)');
      expect(issue.position.start).toBeGreaterThanOrEqual(0);
      expect(issue.position.end).toBeLessThanOrEqual(text.length);
      expect(issue.position.end).toBeGreaterThan(issue.position.start);
    }
    expect(table).toEqual(before);
  },
);
test.each([
  'ID IN (SELECT ID FROM 記録 WHERE NOT ((' + cacheSelector + ') IN (0,1)))',
  'ID IN (SELECT CASE WHEN NOT ((' + cacheSelector + ') IN (0,1)) THEN ID ELSE ID END FROM 記録)',
  'EXISTS (SELECT s.ID FROM 記録 s JOIN 記録 t ON NOT ((CASE s.ID WHEN s.ID THEN 2 ELSE 3 END) IN (0,1)))',
])('D16 inspection also traverses subquery WHERE, projected CASE and JOIN ON: %s', (text) => {
  expect(() => parseSqlPredicate(text, scope)).toThrow(/D16\(a\).*位置/s);
});

test('RV-S30-1106C-08/09/10 derived typing waits for binding; aliases and correlation respect query boundaries', () => {
  const other = {
    ...newTable('AUX', 'Auxiliary'),
    fields: [{ ...newField('K', 'K'), type: 'INTEGER' }],
  };
  const scoped = { table, tables: [table, other] };
  for (const text of [
    'ID=(SELECT MOD(d.N,2) FROM (SELECT ID+1 AS N FROM 記録 WHERE ID=2) d)',
    'ID=(SELECT SUM(d.N) FROM (SELECT (SELECT K FROM AUX) AS N FROM 記録 WHERE ID=2) d)',
    'ID IN (SELECT d.K FROM (SELECT ID AS K FROM 記録 i WHERE EXISTS (SELECT K FROM AUX a WHERE a.K=i.ID)) d)',
    'ID IN (SELECT d.K FROM (SELECT ID AS K FROM 記録 d) d)',
    'ID IN (SELECT d.K FROM (VALUES (1)) d(K) UNION SELECT d.K FROM (VALUES (2)) d(K))',
    'ID IN (SELECT i.ID FROM 記録 i WHERE i.ID=記録.ID)',
  ])
    expect(parseSqlPredicate(text, scoped), text).not.toBeNull();
  for (const text of [
    'ID=(SELECT d.K FROM (VALUES (1)) d(K) CROSS JOIN (VALUES (2)) D(K))',
    'ID=(SELECT d.ID FROM 記録 d CROSS JOIN (VALUES (2)) d(K))',
    'ID=(SELECT d.K FROM (VALUES (1)) d(K), 記録 d)',
    'ID=(SELECT d.K FROM ((VALUES (1)) d(K) CROSS JOIN (VALUES (2)) d(K)))',
    'ID IN (SELECT d.K FROM (SELECT 記録.ID AS K FROM 記録 i WHERE i.ID=1) d)',
    'ID IN (SELECT d.K FROM 記録 s CROSS JOIN (SELECT s.ID AS K FROM 記録 i) d)',
    'ID IN (SELECT d.K FROM (SELECT AMOUNT AS K FROM AUX) d)',
    'ID IN (SELECT d.K FROM (SELECT ID AS K FROM 記録 i WHERE EXISTS (SELECT K FROM AUX a WHERE a.K=記録.ID)) d)',
  ])
    expect(() => parseSqlPredicate(text, scoped), text).toThrow(SqlParseError);
});

test('AUDIT-S30-1106C-01/02 E14 retains CLOB projection lineage and checks known implicit floating casts', () => {
  const scoped = {
    table: {
      ...table,
      fields: [
        ...table.fields,
        { ...newField('C', 'CLOB'), type: 'CLOB', size: 20 },
        { ...newField('V', 'VARCHAR'), type: 'VARCHAR', size: 20 },
      ],
    },
  };
  for (const text of [
    'LENGTH(C)=1',
    'CAST(C AS VARCHAR(20))+ID=2',
    'DOUBLE(V)+ID=2',
    'ID=(SELECT LENGTH(d.C) FROM (SELECT SUBSTR(C,1) AS C FROM 記録) d)',
  ])
    expect(parseSqlPredicate(text, scoped), text).not.toBeNull();
  expect(parseSqlExpression('COALESCE(C,CAST(NULL AS CLOB(20)))', scoped)).toMatchObject({
    type: 'CLOB',
  });
  for (const text of [
    'C+ID=2',
    'ID=(SELECT d.C+0 FROM (SELECT CAST(C AS CLOB(20)) AS C FROM 記録) d)',
    'ID=(SELECT d.C+0 FROM (SELECT TRIM(C) AS C FROM 記録) d)',
    'V+CAST(ID AS REAL)=2',
    'CAST(ID AS DOUBLE)+V=2',
    'CAST(NULL AS VARCHAR(20))+CAST(ID AS REAL) IS NULL',
    'CASE WHEN FALSE THEN V+CAST(ID AS DOUBLE) ELSE 1 END=1',
  ])
    expect(() => parseSqlPredicate(text, scoped), text).toThrow(
      /CLOBから数値|文字からREAL\/DOUBLE/,
    );
});

test.each([
  "EXISTS (SELECT ')' FROM 記録 q)",
  "EXISTS (SELECT '(' FROM 記録 q)",
  "ID IN (SELECT LENGTH(')') FROM 記録 q)",
  "ID IN (SELECT LENGTH('(') FROM 記録 q)",
  "TEXT IN (SELECT '(literal)' FROM 記録 q)",
  "TEXT IN (SELECT 'a'')(' FROM 記録 q)",
])('RV-S30-1106C-04 projection string contents are not nesting tokens: %s', (text) => {
  expect(parseSqlPredicate(text, scope)).not.toBeNull();
});

test('RV-S30-1106C-03 comma operands own their JOIN trees and ON scope', () => {
  expect(
    parseSqlPredicate(
      'ID=(SELECT COUNT(*) FROM 記録 a, 記録 b RIGHT JOIN 記録 c ON b.ID=c.ID)',
      scope,
    ),
  ).toMatchObject({
    kind: 'comparison',
    right: {
      kind: 'subquery',
      query: {
        alias: 'a',
        joins: [
          {
            type: 'CROSS',
            groupedFrom: {
              first: { alias: 'b' },
              joins: [{ type: 'RIGHT', alias: 'c' }],
            },
          },
        ],
      },
    },
  });
  for (const text of [
    'EXISTS (SELECT 1 FROM 記録 a, 記録 b RIGHT JOIN 記録 c ON b.ID=c.ID AND c.ID=記録.ID)',
    'ID IN (SELECT a.ID FROM 記録 a JOIN 記録 b USING(ID), 記録 c JOIN 記録 d USING(ID))',
    'ID IN (SELECT ID FROM 記録 a LEFT JOIN 記録 b USING(ID) RIGHT JOIN 記録 c USING(ID))',
    'ID IN (SELECT ID FROM (SELECT ID FROM 記録 d) a JOIN 記録 b USING(ID))',
  ])
    expect(parseSqlPredicate(text, scope), text).not.toBeNull();
  for (const text of [
    'EXISTS (SELECT 1 FROM 記録 a, 記録 b RIGHT JOIN 記録 c ON a.ID=c.ID)',
    'EXISTS (SELECT 1 FROM 記録 a, 記録 b RIGHT JOIN 記録 c ON EXISTS (SELECT 1 FROM 記録 d WHERE d.ID=a.ID))',
    'EXISTS (SELECT 1 FROM 記録 a, (記録 b JOIN 記録 c ON a.ID=c.ID))',
    'ID IN (SELECT ID FROM 記録 a JOIN 記録 b USING(ID), 記録 c JOIN 記録 d USING(ID))',
    'ID IN (SELECT a.ID FROM 記録 a JOIN 記録 b USING(ID) JOIN 記録 c ON ID=c.ID)',
    'ID IN (SELECT a.ID FROM 記録 a JOIN (記録 b JOIN 記録 c ON b.ID=c.ID) USING(ID))',
  ])
    expect(() => parseSqlPredicate(text, scope), text).toThrow(SqlParseError);
});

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

test('S30 K3 untyped NULL keeps contextual typing while derived/set output names and bound parameters retain syntax', () => {
  expect(parseSqlPredicate('ID IN (SELECT NULL FROM 記録)', scope)).toMatchObject({ kind: 'in' });
  expect(parseSqlPredicate('ID IN (VALUES (NULL),(1))', scope)).toMatchObject({ kind: 'in' });
  expect(
    parseSqlPredicate(
      'ID IN (SELECT d.N FROM (SELECT ID AS N,TEXT AS T FROM 記録) d ORDER BY d.N FETCH FIRST ROW ONLY)',
      scope,
    ),
  ).toMatchObject({ kind: 'in' });
  expect(
    parseSqlPredicate(
      'ID IN (SELECT ID AS N FROM 記録 UNION SELECT ID AS M FROM 記録 ORDER BY N OFFSET ? ROWS FETCH FIRST ? ROWS ONLY)',
      { ...scope, parameters: true },
    ),
  ).toMatchObject({ kind: 'in' });
  expect(() => parseSqlPredicate('ID IN (SELECT ID FROM 記録 OFFSET 1+1 ROWS)', scope)).toThrow(
    SqlParseError,
  );
  for (const register of ['USER', 'CURRENT_USER', 'SESSION_USER', 'CURRENT_ROLE'])
    expect(() =>
      parseSqlPredicate(`ID IN (SELECT ID AS ${register} FROM 記録 ORDER BY ${register})`, scope),
    ).toThrow('D15');
});

test('typed character projection keeps its own type rather than borrowing the outer field', () => {
  expect(parseSqlPredicate("TEXT IN (SELECT 'true' FROM 記録)", scope)).toMatchObject({
    kind: 'in',
  });
  expect(() => parseSqlPredicate("ID IN (SELECT 'true' FROM 記録)", scope)).toThrow(SqlParseError);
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
