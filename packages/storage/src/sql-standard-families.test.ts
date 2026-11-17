import { expect, test } from 'vitest';
import { computedBinaryFixture } from '../../../tests/fixtures/sql-computed-binary';
import {
  newDocument,
  newField,
  newTable,
  parseSqlDefault,
  sqlSysfunNames,
  type SqlNativeContext,
} from '@xtea/model';
import { openDatabase } from './sqlite';
import { compileFixedWhere } from './application-fixed-where';
import { runBoundedOperatorRead } from './application-operator-isolate';
import { __sqliteHelperTest as helper } from './sqlite-helper';

const context: SqlNativeContext = {
  calendarProfile: { kind: 'fixed-offset', offsetMilliseconds: 0 },
  currentDateSQL: "'2028-02-29'",
};
function fixture() {
  helper.reset();
  const db = openDatabase(':memory:');
  const table = newTable('F', 'F');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 10 },
    { ...newField('N', 'N'), type: 'VARCHAR', size: 40 },
    { ...newField('S', 'S'), type: 'VARCHAR', size: 40 },
    { ...newField('D', 'D'), type: 'DATE', size: 10 },
    { ...newField('T', 'T'), type: 'TIME', size: 8 },
    { ...newField('R', 'R'), type: 'REAL', size: 7 },
  ];
  const document = newDocument('runtime', 'families', 'families');
  document.tables = [table];
  db.exec('CREATE TABLE F(ID INTEGER PRIMARY KEY,N TEXT,S TEXT,D TEXT,T TEXT,R REAL)');
  const insert = db.prepare('INSERT INTO F VALUES(?,?,?,?,?,?)');
  insert.run(1, '02/29/2028', '2028-02-29 3.', '1582-10-10', '24:00:00', Math.fround(1.2));
  insert.run(2, '29.02.2028', '2028-02-29-4:', '2028-02-29', '01:02:03', Math.fround(2.3));
  insert.run(3, '２０２８-２-２９', '2028-02-29 5:06.', '0001-01-01', null, null);
  const snapshot = db.prepare('SELECT * FROM F ORDER BY ID').all();
  function compile(where: string, nativeContext?: SqlNativeContext) {
    return compileFixedWhere(db, table, where, 'r', { nativeContext }, document);
  }
  function replay(
    where: string,
    ids: string[],
    nativeContext: SqlNativeContext | undefined = context,
  ) {
    if (computedBinaryFixture(where)) {
      const counts = helper.counts();
      expect(() => compile(where, nativeContext)).toThrow(/D16\(a\).*区分3.*位置/s);
      expect(helper.counts()).toEqual(counts);
      expect(db.prepare('SELECT * FROM F ORDER BY ID').all()).toEqual(snapshot);
      return;
    }
    const compiled = compile(where, nativeContext);
    const sql = 'SELECT ID FROM F r WHERE ' + compiled.sql + ' ORDER BY ID';
    const expected = ids.map((ID) => ({ ID }));
    expect(
      db
        .prepare(sql)
        .all(...compiled.params)
        .map((row) => ({ ID: String(row.ID) })),
      where,
    ).toEqual(expected);
    const before = helper.counts();
    expect(runBoundedOperatorRead(db, sql, compiled.params), where).toEqual(expected);
    expect(helper.counts().fallbacks).toBe(before.fallbacks);
    helper.fallbackOnce();
    expect(runBoundedOperatorRead(db, sql, compiled.params), where).toEqual(expected);
    expect(helper.counts().fallbacks).toBe(before.fallbacks + 1);
    expect(db.prepare('SELECT * FROM F ORDER BY ID').all()).toEqual(snapshot);
  }
  function rejectAtUse(where: string, reason: string) {
    const compiled = compile(where, context);
    const sql = 'SELECT ID FROM F r WHERE ' + compiled.sql;
    expect(() => db.prepare(sql).all(...compiled.params)).toThrow(reason);
    expect(() => runBoundedOperatorRead(db, sql, compiled.params)).toThrow(reason);
    helper.fallbackOnce();
    expect(() => runBoundedOperatorRead(db, sql, compiled.params)).toThrow(reason);
    expect(db.prepare('SELECT * FROM F ORDER BY ID').all()).toEqual(snapshot);
  }
  return {
    db,
    compile,
    replay,
    rejectAtUse,
    close: () => {
      db.close();
      helper.reset();
    },
  };
}

// DataDictionaryImpl:231–255, SystemProcedures PI/SIGN/RAND/COT and the
// already source-audited fdlibm providers. These are independent expectations,
// not nativeNumber or the current runtime queried as an oracle.
const aliases = [
  ['PI', '', '>3 AND PI()<4'],
  ['SIGN', '-2', '=-1'],
  ['CEIL', '-1.2', '=-1'],
  ['CEILING', '1.2', '=2'],
  ['FLOOR', '-1.2', '=-2'],
  ['DEGREES', '0', '=0'],
  ['RADIANS', '0', '=0'],
  ['RAND', '1', '=0.7308781907032909'],
  ['EXP', '0', '=1'],
  ['LN', '1', '=0'],
  ['LOG', '1', '=0'],
  ['LOG10', '10', '=1'],
  ['ACOS', '1', '=0'],
  ['ASIN', '0', '=0'],
  ['ATAN', '0', '=0'],
  ['ATAN2', '0,1', '=0'],
  ['SINH', '0', '=0'],
  ['COSH', '0', '=1'],
  ['TANH', '0', '=0'],
  ['SIN', '0', '=0'],
  ['COS', '0', '=1'],
  ['TAN', '0', '=0'],
  ['COT', '1', '=0.6420926159343306'],
  ['RANDOM', '', '>=0'],
] as const;
test('public alias inventory is exactly the pinned 24-name catalog', () => {
  expect(aliases.map(([name]) => name).sort()).toEqual([...sqlSysfunNames].sort());
});
test.each(aliases)(
  'bare SYSFUN %s reaches the generic S30 bridge and both children',
  (name, args, expected) => {
    const f = fixture();
    try {
      const expression = name + '(' + args + ')';
      expect(parseSqlDefault('DATE(' + expression + ')').sql).toContain('SYSFUN.' + name);
      f.replay(expression + expected, ['1', '2', '3']);
      // RV06: a second independent statement, not a second call in one predicate.
      if (name === 'RANDOM') f.replay(expression + '<1', ['1', '2', '3']);
    } finally {
      f.close();
    }
  },
);

const intervals = [
  ['FRAC_SECOND', '2028-01-31 00:00:00.000000001', '39495845000000006'],
  ['SECOND', '2028-01-31 00:00:01', '39495845'],
  ['MINUTE', '2028-01-31 00:01:00', '658264'],
  ['HOUR', '2028-01-31 01:00:00', '10971'],
  ['DAY', '2028-02-01 00:00:00', '457'],
  ['WEEK', '2028-02-07 00:00:00', '65'],
  ['MONTH', '2028-02-29 00:00:00', '15'],
  ['QUARTER', '2028-04-30 00:00:00', '5'],
  ['YEAR', '2029-01-31 00:00:00', '1'],
] as const;
for (const [interval, add, diff] of intervals)
  test(`public JDBC ${interval} ADD/DIFF uses S30 with explicit execution profile`, () => {
    const f = fixture();
    try {
      f.replay(
        `{fn TIMESTAMPADD(SQL_TSI_${interval},1,TIMESTAMP('2028-01-31 00:00:00'))}=TIMESTAMP '${add}'`,
        ['1', '2', '3'],
      );
      f.replay(
        `{fn TIMESTAMPDIFF(SQL_TSI_${interval},TIMESTAMP('2028-01-01 00:00:00'),TIMESTAMP('2029-04-02 03:04:05.000000006'))}=${diff}`,
        ['1', '2', '3'],
      );
    } finally {
      f.close();
    }
  });

test.each([
  ["DATE(N)=DATE '2028-02-29'", ['1', '2', '3']],
  ["LENGTH(CAST(X'ff0020' AS BLOB(2)))=2", ['1', '2', '3']],
  ["LENGTH(CAST('abc' AS LONG VARCHAR))=3", ['1', '2', '3']],
  ['LENGTH(CAST(TRUE AS LONG VARCHAR))=4', ['1', '2', '3']],
  ["CAST(CAST('abc' AS LONG VARCHAR) AS VARCHAR(3))='abc'", ['1', '2', '3']],
  ["LENGTH(CAST(X'ff0020' AS LONG VARCHAR FOR BIT DATA))=3", ['1', '2', '3']],
  ["LENGTH(CAST(X'ff' AS BLOB(2))||X'0020')=3", ['1', '2', '3']],
  ["LENGTH(COALESCE(CAST(NULL AS BLOB(1)),CAST(X'ff' AS BLOB(2))))=1", ['1', '2', '3']],
  ["CAST(X'ff' AS CHAR(3) FOR BIT DATA)=X'ff'", ['1', '2', '3']],
  ["X'ff0020'||X'20'=X'ff00'", ['1', '2', '3']],
  ["LENGTH(X'ff0020')=3", ['1', '2', '3']],
  ["TIMESTAMP(S)=TIMESTAMP '2028-02-29 03:00:00'", ['1']],
  ["TIME('2028-02-29 3.')=TIME '03:00:00'", ['1', '2', '3']],
  ["RTRIM(CHAR(R))='1.2'", ['1']],
  ["CHAR(D)='1582-10-10'", ['1']], // runtime SQLDate.getString, not bind-folded JDBC toString
  ["VARCHAR(D)='1582-10-10'", ['1']],
  ["CHAR(T)='24:00:00'", ['1']],
  ['CAST(ID AS FLOAT(23))=1', ['1']],
  ['CAST(ID AS FLOAT(24))=2', ['2']],
  ['CAST(ID AS FLOAT)=3', ['3']],
  [
    "CAST(TIMESTAMP('2028-02-29 24:00:00.120') AS VARCHAR(29))='2028-03-01 00:00:00.12'",
    ['1', '2', '3'],
  ],
  ["CAST(DATE('1582-10-10') AS CHAR(10))='1582-10-20'", ['1', '2', '3']],
  ["CAST(TIME('24:00:00') AS CHAR(8))='00:00:00'", ['1', '2', '3']],
  ["CAST(S AS TIMESTAMP)=TIMESTAMP '2028-02-29 04:00:00'", ['2']],
  [
    '{fn TIMESTAMPADD(SQL_TSI_DAY,CAST(2147483648 AS BIGINT),CAST(NULL AS TIMESTAMP))} IS NULL',
    ['1', '2', '3'],
  ],
  [
    '{fn TIMESTAMPDIFF(SQL_TSI_DAY,CAST(NULL AS TIME),CAST(NULL AS TIME))} IS NULL',
    ['1', '2', '3'],
  ],
  [
    "{fn TIMESTAMPADD(SQL_TSI_SECOND,0,CAST(NULL AS TIME))}=TIMESTAMP '2028-03-10 19:19:15'",
    ['1', '2', '3'],
  ],
] as [string, string[]][])(
  'standard-family predicate and source-derived value: %s',
  (where, ids) => {
    const f = fixture();
    try {
      f.replay(where, ids);
    } finally {
      f.close();
    }
  },
);

test.each([
  "{fn TIMESTAMPADD(SQL_TSI_MONTH,1,D)}=TIMESTAMP '2028-03-29 00:00:00'",
  '{fn TIMESTAMPDIFF(SQL_TSI_DAY,D,D)}=0',
  "CAST(S AS TIMESTAMP)=TIMESTAMP '2028-02-29 03:00:00'",
  "CAST(TIMESTAMP('2028-02-29 24:00:00') AS VARCHAR(29))='2028-03-01 00:00:00.0'",
  'CASE WHEN TRUE THEN 1 ELSE YEAR({fn TIMESTAMPADD(SQL_TSI_DAY,1,D)}) END=1',
])(
  'unconfigured profile refuses before SQL/child dispatch, including dead branches: %s',
  (where) => {
    const f = fixture();
    try {
      const before = helper.counts();
      expect(() => f.compile(where, undefined)).toThrow('D15');
      expect(helper.counts()).toEqual(before);
    } finally {
      f.close();
    }
  },
);

test('calendar count binding precedes NULL; getInt is inside the NULL-checked method', () => {
  const f = fixture();
  try {
    expect(() =>
      f.compile('{fn TIMESTAMPADD(SQL_TSI_DAY,1.0,CAST(NULL AS TIMESTAMP))} IS NULL', context),
    ).toThrow('countは整数型');
    f.replay(
      "{fn TIMESTAMPADD(SQL_TSI_DAY,CAST(NULL AS INTEGER),TIMESTAMP('2028-02-29 00:00:00'))} IS NULL",
      ['1', '2', '3'],
    );
    f.rejectAtUse(
      "{fn TIMESTAMPADD(SQL_TSI_FRAC_SECOND,-1000000000,TIMESTAMP('2028-02-29 00:00:00'))} IS NULL",
      'D16(a)',
    );
    f.rejectAtUse(
      'ID=1 AND {fn TIMESTAMPADD(SQL_TSI_DAY,1/(ID-1),DATE(ID-1))} IS NULL',
      'DATE(number)',
    );
  } finally {
    f.close();
  }
});
