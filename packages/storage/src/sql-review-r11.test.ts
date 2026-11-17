import { expect, test } from 'vitest';
import { orderedBinaryFixture } from '../../../tests/fixtures/sql-binary-boundary';
import { computedBinaryFixture } from '../../../tests/fixtures/sql-computed-binary';
import { newDocument, newField, newTable, type SqlNativeContext } from '@xtea/model';
import { incompatibleBlobCases } from '../../../tests/fixtures/sql-r11-cases';
import { openDatabase } from './sqlite';
import { compileFixedWhere } from './application-fixed-where';
import { runBoundedOperatorRead } from './application-operator-isolate';
import { __sqliteHelperTest as helper } from './sqlite-helper';
import { sqlNativeConcat } from './sql-native-functions';

const context: SqlNativeContext = {
  calendarProfile: { kind: 'fixed-offset', offsetMilliseconds: 0 },
  currentDateSQL: "'2028-02-29'",
};
function fixture(strings?: [string | null, string | null]) {
  helper.reset();
  const db = openDatabase(':memory:');
  const table = newTable('F', 'F');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 10 },
    { ...newField('S', 'S'), type: 'VARCHAR', size: 20000 },
    { ...newField('N', 'N'), type: 'VARCHAR', size: 20000 },
    { ...newField('B', 'B'), type: 'VARBINARY', size: 4 },
  ];
  const document = newDocument('runtime', 'R11', 'R11');
  document.tables = [table];
  db.exec('CREATE TABLE F(ID INTEGER PRIMARY KEY,S TEXT,N TEXT,B BLOB)');
  const insert = db.prepare('INSERT INTO F VALUES(?,?,?,?)');
  if (strings) insert.run(1, ...strings, Buffer.from([1, 32]));
  else {
    insert.run(1, '2028-02-29 03:00:00', 'one', Buffer.from([1, 32]));
    insert.run(2, '2030-03-01 04:00:00', 'two', Buffer.from([1, 0]));
    insert.run(3, null, null, null);
  }
  const rows = db.prepare('SELECT * FROM F ORDER BY ID').all();
  function compile(where: string, nativeContext?: SqlNativeContext) {
    return compileFixedWhere(db, table, where, 'r', { nativeContext }, document);
  }
  function replay(where: string, ids: string[], error = '') {
    if (computedBinaryFixture(where)) {
      refuse(where, 'D16(a)区分3');
      return;
    }
    if (orderedBinaryFixture(where)) {
      refuse(where, 'D16(a)区分1');
      return;
    }
    const compiled = compile(where, context);
    const sql = 'SELECT ID FROM F r WHERE ' + compiled.sql + ' ORDER BY ID';
    const expected = ids.map((ID) => ({ ID }));
    const main = () =>
      db
        .prepare(sql)
        .all(...compiled.params)
        .map((row) => ({ ID: String(row.ID) }));
    const child = () => runBoundedOperatorRead(db, sql, compiled.params);
    if (error) {
      const counts = helper.counts();
      expect(main).toThrow(error);
      expect(child).toThrow(error);
      expect(helper.counts().fallbacks).toBe(counts.fallbacks);
      helper.fallbackOnce();
      expect(child).toThrow(error);
      expect(helper.counts().fallbacks).toBe(counts.fallbacks + 1);
    } else {
      expect(main(), where).toEqual(expected);
      const counts = helper.counts();
      expect(child(), where).toEqual(expected);
      expect(helper.counts().fallbacks).toBe(counts.fallbacks);
      helper.fallbackOnce();
      expect(child(), where).toEqual(expected);
      expect(helper.counts().fallbacks).toBe(counts.fallbacks + 1);
    }
    expect(db.prepare('SELECT * FROM F ORDER BY ID').all()).toEqual(rows);
  }
  function refuse(where: string, reason: string) {
    const counts = helper.counts();
    expect(() => compile(where)).toThrow(computedBinaryFixture(where) ? 'D16(a)区分3' : reason);
    expect(helper.counts()).toEqual(counts);
    expect(db.prepare('SELECT * FROM F ORDER BY ID').all()).toEqual(rows);
  }
  return {
    db,
    replay,
    refuse,
    close: () => {
      db.close();
      helper.reset();
    },
  };
}

// SQLBinary:1194–1228: the original common prefix is compared before extras.
// Equality keys are intentionally NOT used as ordering keys.
test.each([
  "X'0120'>X'0100'",
  "X'0100'<X'0120'",
  "X'01'<X'0100'",
  "X'0120' BETWEEN X'0100' AND X'0121'",
  "X'0120'>ALL(VALUES(X'0100'),(X'011f'))",
  "X'0120'<ANY(VALUES(X'0100'),(X'0121'))",
  "X'0120'=X'01'",
  "X'0120' IN(X'01')",
  "CAST('a' AS VARCHAR(3))>CAST('a\u0001' AS VARCHAR(3))",
])('RV02 comparator source result on main/both children: %s', (where) => {
  const f = fixture();
  try {
    f.replay(where, ['1', '2', '3']);
  } finally {
    f.close();
  }
});
test.each([
  "X'0120'<X'0100'",
  "X'0120' NOT BETWEEN X'0100' AND X'0121'",
  "X'0120'>ALL(VALUES(X'0100'),(CAST(NULL AS VARCHAR(2) FOR BIT DATA)))",
  "CAST(NULL AS VARCHAR(2) FOR BIT DATA)>X'0100'",
])('RV02 false/UNKNOWN stays false on main/both children: %s', (where) => {
  const f = fixture();
  try {
    f.replay(where, []);
  } finally {
    f.close();
  }
});

test.each([
  "B>X'0100'",
  "CAST(B AS VARCHAR(4) FOR BIT DATA)>X'0100'",
  "B BETWEEN X'0100' AND X'0120' AND B<>X'0100'",
  "B>ALL(VALUES(X'0100'),(X'011f'))",
])('RV02 field/computed/quantified original bytes: %s', (where) => {
  const f = fixture();
  try {
    f.replay(where, ['1']);
  } finally {
    f.close();
  }
});

test.each(incompatibleBlobCases)(
  'RV03 type-family refusal is pre-dispatch even in cold/NULL arms: %s',
  (expression) => {
    const f = fixture();
    try {
      f.refuse('LENGTH(' + expression + ')=1', 'BLOB(java.sql.Blob)');
    } finally {
      f.close();
    }
  },
);
test('RV04/05 same-family BLOB and bit CASE now refuse computed binary', () => {
  const f = fixture();
  try {
    f.replay(
      "LENGTH(CASE WHEN ID=1 THEN CAST(X'ff' AS BLOB(1)) ELSE CAST(NULL AS BLOB(1)) END)=1",
      ['1'],
    );
    f.replay("LENGTH(CASE WHEN ID=1 THEN X'ff' ELSE X'00' END)=1", ['1', '2', '3']);
  } finally {
    f.close();
  }
});

test('RV04 catalog static boundary, UTF-16 units, NULL, CLOB and legacy no-guess guard', () => {
  expect(sqlNativeConcat('LONG VARCHAR', 'x'.repeat(32700), '')).toHaveLength(32700);
  expect(() => sqlNativeConcat('LONG VARCHAR', 'x'.repeat(32700), 'a')).toThrow('32700');
  expect(sqlNativeConcat('LONG VARCHAR', '😀'.repeat(16350), '')).toHaveLength(32700);
  expect(() => sqlNativeConcat('LONG VARCHAR', '😀'.repeat(16350), 'x')).toThrow('32700');
  expect(sqlNativeConcat('LONG VARCHAR', null, 'x'.repeat(40000))).toBeNull();
  expect(sqlNativeConcat('LONG VARCHAR', 'x'.repeat(40000), null)).toBeNull();
  expect(sqlNativeConcat('CLOB', 'x'.repeat(20000), 'y'.repeat(20000))).toHaveLength(40000);
  expect(() => sqlNativeConcat('legacy', 'x'.repeat(20000), 'y'.repeat(20000))).toThrow('D16(a)');
  expect(() =>
    sqlNativeConcat('unverified LONG VARCHAR', 'x'.repeat(20000), 'y'.repeat(20000)),
  ).toThrow('区分3');
});
for (const [size, accepted] of [
  [32700, true],
  [32701, false],
] as const)
  test(`RV04 dynamic LONG boundary ${size} main/both children`, () => {
    const f = fixture(['x'.repeat(16350), 'y'.repeat(size - 16350)]);
    try {
      f.replay(
        'LENGTH(CAST(S AS LONG VARCHAR)||CAST(N AS LONG VARCHAR))=' + size,
        accepted ? ['1'] : [],
        accepted ? '' : '32700',
      );
    } finally {
      f.close();
    }
  });
test('RV04 oversized inferred LONG visibly refuses uncertain DVD lineage; CLOB/NULL controls remain', () => {
  const f = fixture(['x'.repeat(20000), 'y'.repeat(20000)]);
  try {
    f.replay('LENGTH(CAST(S AS VARCHAR(20000))||CAST(N AS VARCHAR(20000)))=40000', [], '区分3');
    f.replay('LENGTH(CAST(S AS CLOB(40000))||CAST(N AS LONG VARCHAR))=40000', ['1']);
    f.replay('LENGTH(CAST(NULL AS LONG VARCHAR)||CAST(N AS LONG VARCHAR)) IS NULL', ['1']);
    f.replay('LENGTH(CAST(S AS LONG VARCHAR)||CAST(NULL AS LONG VARCHAR)) IS NULL', ['1']);
    f.refuse('CAST((CAST(S AS VARCHAR(20000))||N) AS INTEGER)=1', 'LONG VARCHAR');
  } finally {
    f.close();
  }
});
test.each([
  'CASE WHEN TRUE THEN TRUE ELSE CAST(S AS LONG VARCHAR) END IS NULL',
  "CASE WHEN FALSE THEN DATE('2028-01-01') ELSE (CAST(S AS VARCHAR(20000))||N) END IS NULL",
  'CASE WHEN FALSE THEN TRUE ELSE (CAST(S AS VARCHAR(20000))||N) END IS NULL',
])('audit CASE preserves pre-cast LONG/Java family checks: %s', (where) => {
  const f = fixture();
  try {
    f.refuse(where, 'LONG VARCHAR');
  } finally {
    f.close();
  }
});

test('RV04 inferred LONG small values stay supported on all readers', () => {
  const f = fixture(['x'.repeat(1000), 'y'.repeat(2000)]);
  try {
    f.replay('LENGTH(CAST(S AS VARCHAR(20000))||N)=3000', ['1']);
  } finally {
    f.close();
  }
});
test('RV04 dynamic UTF-16 boundary is shared by main and both children', () => {
  const f = fixture(['😀'.repeat(8175), '😀'.repeat(8175)]);
  try {
    f.replay('LENGTH(CAST(S AS LONG VARCHAR)||CAST(N AS LONG VARCHAR))=32700', ['1']);
  } finally {
    f.close();
  }
});
test('RV04 persisted two-argument CONCAT refuses uncertain oversized results in every reader', () => {
  const f = fixture(['x'.repeat(20000), 'y'.repeat(20000)]);
  const sql = 'SELECT xtea_sql_concat(S,N) AS v FROM F';
  try {
    const counts = helper.counts();
    expect(() => f.db.prepare(sql).all()).toThrow('区分3');
    expect(() => runBoundedOperatorRead(f.db, sql, [])).toThrow('区分3');
    expect(helper.counts().fallbacks).toBe(counts.fallbacks);
    helper.fallbackOnce();
    expect(() => runBoundedOperatorRead(f.db, sql, [])).toThrow('区分3');
    expect(helper.counts().fallbacks).toBe(counts.fallbacks + 1);
  } finally {
    f.close();
  }
});

test.each(['😀', 'a\0b', '\ud800'])(
  'RV04 compact text keeps lossless UTF-8 or exact raw UTF-16 fallback: %j',
  (value) => {
    const f = fixture();
    try {
      f.replay(
        "LENGTH(COALESCE(CASE WHEN ID=1 THEN N ELSE CAST(NULL AS VARCHAR(10)) END,'" +
          value +
          "'))=" +
          value.length,
        value.length === 3 ? ['1', '2', '3'] : ['2', '3'],
      );
    } finally {
      f.close();
    }
  },
);

test('RV04 CHAR+CHAR promotion does not synthesize an invalid CHAR width', () => {
  const f = fixture();
  try {
    f.replay(
      "LENGTH(COALESCE(CAST('a' AS CHAR(200))||CAST('b' AS CHAR(200)),CAST(NULL AS VARCHAR(500))))=400",
      ['1', '2', '3'],
    );
  } finally {
    f.close();
  }
});

test.each([
  ["CASE WHEN ID=1 THEN TIMESTAMP('2028-02-29 03:00:00') ELSE S END IS NOT NULL", ['1', '2']],
  [
    "COALESCE(CASE WHEN ID=1 THEN TIMESTAMP('2028-02-29 03:00:00') ELSE S END,TIMESTAMP('2028-01-01 00:00:00')) IS NOT NULL",
    ['1', '2', '3'],
  ],
  [
    "NULLIF(CASE WHEN ID=1 THEN TIMESTAMP('2028-02-29 03:00:00') ELSE S END,TIMESTAMP('2028-02-29 03:00:00')) IS NOT NULL",
    ['2'],
  ],
] as [string, string[]][])('RV05 synthesized CASE casts retain context: %s', (where, ids) => {
  const f = fixture();
  try {
    f.replay(where, ids);
    f.refuse(where, 'D15');
  } finally {
    f.close();
  }
});
