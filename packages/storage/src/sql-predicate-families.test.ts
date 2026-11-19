import { expect, test } from 'vitest';
import { computedBinaryFixture } from '../../../tests/fixtures/sql-computed-binary';
import { newDocument, newField, newTable, sqlAggregateNames, parseSqlPredicate } from '@xtea/model';
import { compileFixedWhere } from './application-fixed-where';
import { runBoundedOperatorRead } from './application-operator-isolate';
import { __sqliteHelperTest as helper } from './sqlite-helper';
import { openDatabase } from './sqlite';
import { sqlQueryAggregateNames } from './sql-query-aggregates';

test('S30 1111a every model aggregate has a registered shared query provider', () => {
  expect(sqlAggregateNames).toEqual([
    'COUNT',
    'SUM',
    'AVG',
    'MIN',
    'MAX',
    'VAR_POP',
    'VAR_SAMP',
    'STDDEV_POP',
    'STDDEV_SAMP',
  ]);
  expect(
    sqlQueryAggregateNames.filter(
      (name) =>
        ![
          'xtea_query_result',
          'xtea_query_order',
          'xtea_query_bound',
          'xtea_query_distinct_count',
        ].includes(name),
    ),
  ).toEqual(sqlAggregateNames.map((name) => 'xtea_query_' + name.toLowerCase()));
});

// Derby 10.12.1.1 source oracles (not queried Web results): SQLBinary:269–308,
// 956–984; SQLChar:2375–2400,2450–2487,2582–2610; TernaryOperatorNode:730–740,
// 780–877; DB2LengthOperatorNode:130–184; ConditionalNode:537–567.
const rows = [
  { ID: 1, S: ' ab ', C: '😀xy ', B: new Uint8Array([255, 0, 128]), D: '2028-02-29' },
  { ID: 2, S: '', C: '', B: new Uint8Array(), D: '2001-01-01' },
  { ID: 3, S: null, C: null, B: null, D: null },
  { ID: 4, S: 'z', C: 'abc', B: new Uint8Array([1, 32]), D: '1999-12-31' },
];
const wire = (row: (typeof rows)[number]) => ({
  ...row,
  ID: String(row.ID),
  B: row.B === null ? null : Buffer.from(row.B).toString('base64'),
});
function fixture(binaryType = 'VARBINARY') {
  helper.reset();
  const db = openDatabase(':memory:');
  const table = newTable('F', 'Family rows');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 10 },
    { ...newField('S', 'S'), type: 'VARCHAR', size: 12 },
    { ...newField('C', 'C'), type: 'CLOB', size: 24 },
    { ...newField('B', 'B'), type: binaryType, size: 8 },
    { ...newField('D', 'D'), type: 'DATE', size: 10 },
  ];
  const document = newDocument('runtime', 'FamilyDocument', 'Family document');
  document.tables = [table];
  db.exec('CREATE TABLE F(ID INTEGER PRIMARY KEY,S TEXT,C TEXT,B BLOB,D TEXT)');
  for (const row of rows)
    db.prepare('INSERT INTO F VALUES(?,?,?,?,?)').run(row.ID, row.S, row.C, row.B, row.D);
  const snapshot = () => db.prepare('SELECT * FROM F ORDER BY ID').all();
  const before = snapshot();
  const compile = (where: string) =>
    compileFixedWhere(db, table, where, 'r', { logicalTables: true }, document);
  function replay(where: string, ids: number[], failure?: string) {
    if (computedBinaryFixture(where)) {
      const counts = helper.counts();
      expect(() => compile(where), where).toThrow('D16(a)区分3');
      expect(helper.counts()).toEqual(counts);
      expect(snapshot()).toEqual(before);
      return;
    }
    const compiled = compile(where);
    const sql = 'SELECT r.* FROM F r WHERE ' + compiled.sql + ' ORDER BY ID';
    const counts = helper.counts();
    const main = () => db.prepare(sql).all(...compiled.params);
    const child = () => runBoundedOperatorRead(db, sql, compiled.params);
    if (failure) {
      expect(main, where).toThrow(failure);
      expect(child, where).toThrow(failure);
      expect(helper.counts().fallbacks).toBe(counts.fallbacks);
      helper.fallbackOnce();
      expect(child, where).toThrow(failure);
    } else {
      const expected = rows.filter((row) => ids.includes(row.ID));
      expect(main(), where).toEqual(expected);
      expect(child(), where).toEqual(expected.map(wire));
      expect(helper.counts().fallbacks).toBe(counts.fallbacks);
      helper.fallbackOnce();
      expect(child(), where).toEqual(expected.map(wire));
    }
    expect(helper.counts().fallbacks).toBe(counts.fallbacks + 1);
    expect(snapshot()).toEqual(before);
  }
  function refuse(where: string, reason: string | RegExp) {
    const counts = helper.counts();
    expect(() => compile(where), where).toThrow(reason);
    expect(helper.counts()).toEqual(counts);
    expect(snapshot()).toEqual(before);
  }
  return {
    replay,
    refuse,
    db,
    table,
    document,
    close() {
      db.close();
      helper.reset();
    },
  };
}

test.each(['LONG VARCHAR FOR BIT DATA', 'LONGVARBINARY'])(
  'RV07 %s keeps equality but refuses binary ordering/reductions',
  (type) => {
    const f = fixture(type);
    try {
      for (const expression of [
        'B<B',
        'B BETWEEN B AND B',
        'ID=(SELECT COUNT(DISTINCT B) FROM F)',
        'B=(SELECT MIN(B) FROM F)',
        'B=(SELECT MAX(B) FROM F)',
        'EXISTS(SELECT B FROM F ORDER BY B)',
        'EXISTS(SELECT B FROM F GROUP BY B)',
        'EXISTS(SELECT DISTINCT B FROM F)',
        'EXISTS(SELECT B FROM F UNION SELECT B FROM F)',
        'EXISTS(SELECT B FROM F INTERSECT ALL SELECT B FROM F)',
        'EXISTS(SELECT B FROM F EXCEPT ALL SELECT B FROM F)',
        'ID=(SELECT COUNT(DISTINCT d.B) FROM (SELECT B FROM F) d)',
        'ID=(SELECT COUNT(DISTINCT CASE WHEN TRUE THEN B ELSE B END) FROM F)',
        'ID=(SELECT COUNT(DISTINCT CAST(NULL AS LONG VARCHAR FOR BIT DATA)) FROM F)',
      ])
        f.refuse(expression, /原本|LOB/);
      for (const [expression, ids] of [
        ['B=B', [1, 2, 4]],
        ['B=NULL', []],
        ['B IN(B)', [1, 2, 4]],
        ['B=ANY(SELECT B FROM F)', [1, 2, 4]],
        ['B IS NULL', [3]],
        ['B IS NOT NULL', [1, 2, 4]],
        ['LENGTH(B)=3', [1]],
        ['ID=(SELECT COUNT(ALL B) FROM F)', [3]],
        ['ID=(SELECT COUNT(ALL d.B) FROM (SELECT B FROM F) d)', [3]],
        ['ID=(SELECT COUNT(ALL CAST(NULL AS LONG VARCHAR FOR BIT DATA)) FROM F)', []],
      ] as [string, number[]][])
        f.replay(expression, ids);
      // No width-promotion inference is attempted: computed binary refuses
      // structurally, including a NULL-only relation.
      const promoted =
        'ID=(SELECT COUNT(DISTINCT CAST(B AS VARCHAR(20000) FOR BIT DATA)||CAST(B AS VARCHAR(20000) FOR BIT DATA)) FROM F WHERE B IS NULL)';
      expect(() => parseSqlPredicate(promoted, { table: f.table, tables: [f.table] })).toThrow(
        'D16(a)区分3',
      );
      f.refuse(promoted, 'D16(a)区分3');
      // Direct provider ABI also recognizes canonical descriptors before NULL
      // handling and never decodes an odd-byte carrier to UTF-16.
      const descriptor = JSON.stringify({ kind: type, distinct: false });
      const sql = 'SELECT xtea_query_result(xtea_query_count(?,B)) AS N FROM F';
      expect(f.db.prepare(sql).all(descriptor)).toEqual([{ N: '3' }]);
      expect(runBoundedOperatorRead(f.db, sql, [descriptor])).toEqual([{ N: '3' }]);
      helper.fallbackOnce();
      expect(runBoundedOperatorRead(f.db, sql, [descriptor])).toEqual([{ N: '3' }]);
      const odd =
        "SELECT xtea_query_result(xtea_query_count(?,B)) AS N FROM (SELECT X'FF' AS B UNION ALL SELECT X'FE' AS B)";
      expect(f.db.prepare(odd).all(descriptor)).toEqual([{ N: '2' }]);
      expect(runBoundedOperatorRead(f.db, odd, [descriptor])).toEqual([{ N: '2' }]);
      helper.fallbackOnce();
      expect(runBoundedOperatorRead(f.db, odd, [descriptor])).toEqual([{ N: '2' }]);
      for (const bad of [odd, 'SELECT xtea_query_result(xtea_query_count(?,NULL)) AS N']) {
        const args = [JSON.stringify({ kind: type, distinct: true })];
        expect(() => f.db.prepare(bad).all(...args)).toThrow('D16(a)');
        expect(() => runBoundedOperatorRead(f.db, bad, args)).toThrow('D16(a)');
        helper.fallbackOnce();
        expect(() => runBoundedOperatorRead(f.db, bad, args)).toThrow('D16(a)');
      }
    } finally {
      f.close();
    }
  },
);

// Every case asserts count/order/every returned field including unchanged raw
// bytes, trailing blanks, NULL and empty strings in all three actual readers.
// The existing 24 SYSFUN/all-nine calendar/REAL matrices are separate consumers.
test.each<[string, number[]]>([
  ['LENGTH(B)=3', [1]],
  ['LENGTH(B)=0', [2]],
  ['LENGTH(B) IS NULL', [3]],
  ['LENGTH(B||B)=6', [1]],
  ["LENGTH({fn CONCAT(B,X'ff')})=1", [2]],
  ['LENGTH(CAST(B AS CHAR(5) FOR BIT DATA))=5', [1, 2, 4]],
  ["LENGTH(B||X'')=LENGTH(B)", [1, 2, 4]],
  ["B||X'00'=X'ff008000'", [1]],
  ["B||X'00'=X'00'", [2]],
  ["B||X'00' IS NULL", [3]],
  ["LENGTH(CAST(B AS BLOB(8))||X'00')=4", [1]],
  ['LENGTH(C)=5', [1]],
  ['LENGTH(SUBSTR(C,1,1))=1', [1, 4]], // one UTF-16 code unit, even half a surrogate
  ['LENGTH({fn SUBSTRING(C,2,2)})=2', [1, 4]],
  ['LENGTH(TRIM(C))=4', [1]],
  ["LOCATE('x',C)=3", [1]],
  ["LENGTH(COALESCE(C,CAST('fallback' AS CLOB(24))))=8", [3]],
  ["CAST(SUBSTR(C,3,2) AS VARCHAR(2))='xy'", [1]],
  ["LENGTH(C||CAST('!' AS CLOB(1)))=1", [2]],
  ['ID=(SELECT COUNT(C) FROM F)', [3]],
  ['ID=(SELECT COUNT(CAST(B AS BLOB(8))) FROM F)', [3]],
  ['ID=(SELECT COUNT(B) FROM F WHERE ID<0)', []],
  ['ID=(SELECT COUNT(CAST(B AS LONG VARCHAR FOR BIT DATA)) FROM F)', [3]],
  ['B=(SELECT MIN(CAST(B AS CHAR(8) FOR BIT DATA)) FROM F)', [4]],
  ['B=(SELECT MAX(CAST(B AS CHAR(8) FOR BIT DATA)) FROM F)', [1]],
  ['LENGTH(B)=(SELECT LENGTH(MIN(CAST(B AS CHAR(8) FOR BIT DATA))) FROM F)', []],
  ['B=(SELECT MIN(CAST(B AS CHAR(8) FOR BIT DATA)) FROM F WHERE ID=2)', [2]],
  ['ID=(SELECT COUNT(DISTINCT CAST(B AS CHAR(8) FOR BIT DATA)) FROM F)', [3]],
  [
    "ID=(SELECT COUNT(DISTINCT CAST(CASE WHEN ID=1 THEN X'01' WHEN ID=2 THEN X'0120' ELSE CAST(NULL AS VARCHAR(2) FOR BIT DATA) END AS CHAR(2) FOR BIT DATA)) FROM F)",
    [1],
  ],
  [
    "X'0100'=(SELECT MIN(CAST(CASE WHEN ID=1 THEN X'0120' ELSE X'0100' END AS CHAR(2) FOR BIT DATA)) FROM F)",
    [1, 2, 3, 4],
  ],
  [
    "X'0120'=(SELECT MAX(CAST(CASE WHEN ID=1 THEN X'0120' ELSE X'0100' END AS CHAR(2) FOR BIT DATA)) FROM F)",
    [1, 2, 3, 4],
  ],
  ['ID=(SELECT COALESCE(LENGTH(MIN(CAST(NULL AS CHAR(1) FOR BIT DATA))),3) FROM F)', [3]],
  ['ID=(SELECT COALESCE(LENGTH(MAX(CAST(B AS CHAR(8) FOR BIT DATA))),3) FROM F WHERE ID<0)', [3]],
  ["RTRIM(LTRIM(S))='ab'", [1]],
  ["TRIM(TRUE)='true'", [1, 2, 3, 4]],
  ["LTRIM(FALSE)='false'", [1, 2, 3, 4]],
  ["RTRIM(D)='2028-02-29'", [1]],
  ["TRIM(TIME('24:00:00'))='24:00:00'", [1, 2, 3, 4]],
  ['TRIM(CAST(NULL AS BOOLEAN)) IS NULL', [1, 2, 3, 4]],
  ["TRIM(BOTH ' ' FROM S)='ab'", [1]],
  ['{fn LENGTH(S)}=3', [1]], // escaped LENGTH trims trailing spaces only: leading blank remains
  ['LENGTH(S)=4', [1]],
  ["NULLIF(S,' ab') IS NULL", [1, 3]], // padded SQL equality
  ["VALUE(S,'missing')='missing'", [3]],
  ["CASE WHEN S IS NULL THEN 'none' ELSE S END='none'", [3]],
  ['CASE WHEN TRUE THEN ID ELSE 1/(ID-ID) END=1', [1]],
  ['ABS(-ID)+MOD(ID,2)=2', [1, 2]],
  ['SQRT(ID)=2', [4]],
  ['CAST(ID AS DECIMAL(6,2))/2=0.50', [1]],
  ['CAST(CAST(ID AS REAL) AS DECIMAL(4,1))=4.0', [4]],
  ['YEAR(D)=2028 AND MONTH(D)=2 AND DAY(D)=29', [1]],
  ["SECOND(TIMESTAMP '2028-02-29 01:02:03.5')=3.5", [1, 2, 3, 4]],
  ["TIME('01:02:03')=TIME '01:02:03'", [1, 2, 3, 4]],
  ["TIMESTAMP(20280229010203)=TIMESTAMP '2028-02-29 01:02:03'", [1, 2, 3, 4]],
  ["LOCATE('',S,CAST(NULL AS INTEGER))=1", [1, 2, 4]],
  ["LOCATE('b',S,INTEGER(2))=3", [1]],
  [
    "ID=(SELECT LOCATE('b',' ab ',d.N) FROM (SELECT CAST(ID AS INTEGER) AS N FROM F WHERE ID=1) d)",
    [3],
  ],
])('S30 1111a source-defined family/LOB rows: %s', (where, ids) => {
  const f = fixture();
  try {
    f.replay(where, ids);
  } finally {
    f.close();
  }
});

test.each([
  ["LOCATE('x',CAST(NULL AS VARCHAR(5)),0) IS NULL", [1, 2, 3, 4]],
  ['SUBSTR(C,CAST(NULL AS INTEGER),-1) IS NULL', [1, 2, 3, 4]],
] as [string, number[]][])('S30 1111a native NULL-before-domain checks: %s', (where, ids) => {
  const f = fixture();
  try {
    f.replay(where, ids);
  } finally {
    f.close();
  }
});
test.each([
  ["LOCATE('x',S,0)=0", '開始位置'],
  ['SUBSTR(C,0,1) IS NULL', '位置/長さ'],
  ['COALESCE(S,CAST(1/(ID-ID) AS CHAR(10))) IS NULL', 'ゼロ除算'],
  ['TRIM(CAST(NULL AS VARCHAR(4)) FROM S) IS NULL', ''],
] as const)('S30 1111a native reached error/NULL: %s', (where, failure) => {
  const f = fixture();
  try {
    if (failure) f.replay(where, [], failure);
    else f.replay(where, [1, 2, 3, 4]);
  } finally {
    f.close();
  }
});

// TernaryOperatorNode:730–740 checks JDBC INTEGER, including cold/NULL operands;
// a value that could be read with getInt is not enough. Both ordinary columns
// and resolved derived projections reach this one shared capability check.
for (const offset of [
  'CAST(1 AS SMALLINT)',
  'CAST(1 AS BIGINT)',
  'CAST(1 AS DECIMAL(4,0))',
  'CAST(1 AS REAL)',
  'CAST(1 AS DOUBLE)',
  '1.0',
])
  test(`S30 1111a LOCATE rejects non-INTEGER offset ${offset} before dispatch`, () => {
    const f = fixture();
    try {
      f.refuse(`LOCATE('x',S,${offset})=1`, 'LOCATEのoffsetはINTEGER');
      f.refuse(`LOCATE('x',CAST(NULL AS VARCHAR(5)),${offset}) IS NULL`, 'LOCATEのoffsetはINTEGER');
      f.refuse(
        `CASE WHEN TRUE THEN 1 ELSE LOCATE('x',S,${offset}) END=1`,
        'LOCATEのoffsetはINTEGER',
      );
      f.refuse(
        `ID=(SELECT LOCATE('x',S,d.N) FROM (SELECT ${offset} AS N FROM F) d)`,
        'LOCATEのoffsetはINTEGER',
      );
    } finally {
      f.close();
    }
  });

// Source legality, not D16 differences: DataTypeDescriptor:1336–1344,
// TernaryOperatorNode:826–843 and LOBTypeCompiler:44–57.
test.each([
  "C='abc'",
  "C IN(CAST('abc' AS CLOB(24)))",
  "C BETWEEN CAST('a' AS CLOB(24)) AND CAST('z' AS CLOB(24))",
  'NULLIF(C,C) IS NULL',
  'CAST(B AS BLOB(8))=CAST(B AS BLOB(8))',
  'SUBSTR(CAST(B AS BLOB(8)),1,1) IS NULL',
  'SUBSTR(B,1,1) IS NULL',
  'TRIM(ID) IS NULL',
  'TRIM(B) IS NULL',
  'CAST(CAST(NULL AS BLOB(8)) AS VARCHAR(8) FOR BIT DATA) IS NULL',
  'ID=(SELECT MIN(C) FROM F)',
  'ID=(SELECT MAX(CAST(B AS BLOB(8))) FROM F)',
  'ID=(SELECT COUNT(DISTINCT C) FROM F)',
  'ID=(SELECT COUNT(DISTINCT CAST(B AS BLOB(8))) FROM F)',
  'EXISTS(SELECT C FROM F GROUP BY C)',
  'EXISTS(SELECT C FROM F ORDER BY C)',
  'EXISTS(SELECT C FROM F ORDER BY 1)',
  'EXISTS(SELECT DISTINCT C FROM F)',
  'ID=(SELECT d.N FROM (SELECT CAST(C AS CLOB(24)) AS N FROM F) d)',
  "EXISTS(SELECT C FROM F i ORDER BY COALESCE(i.C,CAST('' AS CLOB(24))))",
])('S30 1111a native-illegal LOB/bit form stays refused: %s', (where) => {
  const f = fixture();
  try {
    f.refuse(where, '固定検索条件');
  } finally {
    f.close();
  }
});

test.each([
  'IDENTITY_VAL_LOCAL() IS NULL',
  '{fn IDENTITY_VAL_LOCAL()} IS NULL',
  "CURRENT ISOLATION='CS'",
  'LENGTH(CURRENT ISOLATION)=2',
  'LENGTH(IDENTITY_VAL_LOCAL()) IS NULL',
  'IDENTITY_VAL_LOCAL()+1 IS NULL',
  'ID=COALESCE(IDENTITY_VAL_LOCAL(),ID)',
  "CASE WHEN TRUE THEN CURRENT ISOLATION ELSE 'XX' END='CS'",
])('S30 continuation reachable Driver connection state: %s', (where) => {
  const f = fixture();
  try {
    f.replay(where, [1, 2, 3, 4]);
  } finally {
    f.close();
  }
});

test('S30 1111a bare SUBSTRING is not silently substituted for the JDBC builtin', () => {
  const f = fixture();
  try {
    f.refuse("SUBSTRING(S,1,1)='a'", 'SUBSTRINGはJDBC');
  } finally {
    f.close();
  }
});

test.each([
  "XMLPARSE(DOCUMENT '<a/>' PRESERVE WHITESPACE) IS NULL",
  "XMLSERIALIZE(XMLPARSE(DOCUMENT '<a/>' PRESERVE WHITESPACE) AS VARCHAR(20)) IS NULL",
  "XMLEXISTS('/a' PASSING BY REF XMLPARSE(DOCUMENT '<a/>' PRESERVE WHITESPACE)) IS NULL",
  "XMLQUERY('/a' PASSING BY REF XMLPARSE(DOCUMENT '<a/>' PRESERVE WHITESPACE) EMPTY ON EMPTY) IS NULL",
])('S30 1111a SQL XML stays a visible category-3 refusal: %s', (where) => {
  const f = fixture();
  try {
    f.refuse(where, 'D16(a)区分3');
  } finally {
    f.close();
  }
});

// AggregateNode:74–103 and VarP/VarS/StdDevP/StdDevS source formulae.
// These expected constants are elementary binary64 source results, not values
// read from this catalog. The shifted pair deliberately loses variance: do not
// replace Derby's two-sum algorithm with a more stable/Welford computation.
test.each([
  ['VAR_POP', '1', false],
  ['VAR_SAMP', '2', true],
  ['STDDEV_POP', '1', false],
  ['STDDEV_SAMP', '1.4142135623730951', true],
] as const)(
  'S30 1111a standard statistical family %s uses one shared provider',
  (name, pair, sample) => {
    const f = fixture();
    try {
      const all = [1, 2, 3, 4];
      f.replay(`CAST(${pair} AS DOUBLE)=(SELECT ${name}(ID) FROM F WHERE ID IN(1,3))`, all);
      f.replay(
        `CAST(${pair} AS DOUBLE)=(SELECT ${name}(CAST(ID AS REAL)) FROM F WHERE ID IN(1,3))`,
        all,
      );
      f.replay(
        `CAST(7 AS DOUBLE)=(SELECT COALESCE(${name}(ID),CAST(7 AS DOUBLE)) FROM F WHERE ID<0)`,
        all,
      );
      f.replay(
        `CAST(7 AS DOUBLE)=(SELECT COALESCE(${name}(CAST(NULL AS DOUBLE)),CAST(7 AS DOUBLE)) FROM F)`,
        all,
      );
      f.replay(
        sample
          ? `CAST(7 AS DOUBLE)=(SELECT COALESCE(${name}(ID),CAST(7 AS DOUBLE)) FROM F WHERE ID=2)`
          : `CAST(0 AS DOUBLE)=(SELECT ${name}(ID) FROM F WHERE ID=2)`,
        all,
      );
      f.replay(
        `ID IN(SELECT COUNT(*) FROM F GROUP BY CASE WHEN ID<=2 THEN 1 ELSE 2 END HAVING ${name}(ID)>=0)`,
        [2],
      );
      f.replay(
        `CAST(0 AS DOUBLE)=(SELECT ${name}(DOUBLE(ID+100000000)) FROM F WHERE ID IN(1,2))`,
        all,
      );
      f.refuse(`ID=(SELECT ${name}(DISTINCT ID) FROM F)`, 'DISTINCTは原本');
      f.refuse(`ID=(SELECT ${name}(C) FROM F)`, '型付き数値式');
      // IEEE overflowing sums survive the state wire; sample singleton NULL is
      // checked before those sums, unlike an eager intermediate-overflow guard.
      if (sample)
        f.replay(
          `CAST(7 AS DOUBLE)=(SELECT COALESCE(${name}(DOUBLE('1e200')),CAST(7 AS DOUBLE)) FROM F WHERE ID=1)`,
          all,
        );
      f.replay(
        `CAST(0 AS DOUBLE)=(SELECT ${name}(DOUBLE('1e200')) FROM F)`,
        [],
        'DOUBLE結果が範囲外',
      );
    } finally {
      f.close();
    }
  },
);

test.each([
  "UPPER(S)='Z'",
  "LOWER(S)='z'",
  "UCASE(S)='Z'",
  "LCASE(S)='z'",
  "DATE('February 29, 2028')=D",
])('S30 1111a unconfigured locale belongs to D15, not D16: %s', (where) => {
  const f = fixture();
  try {
    f.refuse(where, 'D15');
  } finally {
    f.close();
  }
});
