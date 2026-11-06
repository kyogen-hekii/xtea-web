import { expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { newDocument, newTable, newField } from '@xtea/model';
import { transformTypedOperatorSql } from './application-operator-typed-sql';
import { registerDerbyQueryAggregates } from './sql-query-aggregates';
import {
  divideExactDecimalAtScale,
  exactDecimalCanonical,
  exactDecimalKey,
  exactDecimalIs,
  exactDecimalOperation,
  registerExactDecimalFunctions,
  evaluateDerbyNumeric,
  registerDerbyNumericFunctions,
  type DerbyNumericType,
} from './application-decimal';

test('S30 K3 bounded LIMIT grammar preserves DECIMAL typing, source literals and private-call boundaries', () => {
  const db = new DatabaseSync(':memory:'),
    document = newDocument('runtime', 'TypedBounds', 'typed bounds'),
    table = newTable('Q', 'Q');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 10 },
    { ...newField('N', 'N'), type: 'DECIMAL', size: 20, scale: 2 },
  ];
  document.tables = [table];
  db.exec(
    "CREATE TABLE Q(ID INTEGER,N TEXT); INSERT INTO Q VALUES(1,'999999999999999999.12'),(2,'999999999999999999.13')",
  );
  registerExactDecimalFunctions(db);
  registerDerbyQueryAggregates(db);
  try {
    const sql = transformTypedOperatorSql(
      document,
      "SELECT ID,N,1.9e9 AS markerValue,'1900000001' AS label FROM Q WHERE N>999999999999999999.12 ORDER BY N LIMIT xtea_query_bound(0,1,0,1,1) OFFSET xtea_query_bound(0,1,0,0,1)",
      new Map([['Q', table]]),
    );
    expect(db.prepare(sql).all()).toEqual([
      { ID: 2, N: '999999999999999999.13', markerValue: 1900000000, label: '1900000001' },
    ]);
    const ordinary = transformTypedOperatorSql(
      document,
      'SELECT xtea_query_bound(0,2,0,1,1) AS N FROM Q LIMIT 1',
      new Map([['Q', table]]),
    );
    expect(db.prepare(ordinary).all()).toEqual([{ N: 2 }]);
    expect(() =>
      transformTypedOperatorSql(
        document,
        'SELECT N FROM Q LIMIT xtea_query_bound(0,(SELECT ID FROM Q),0,1,1)',
        new Map([['Q', table]]),
      ),
    ).toThrow();
  } finally {
    db.close();
  }
});

test('base-ten arithmetic compares, orders and aggregates beyond IEEE-754 exactly', () => {
  expect(exactDecimalOperation('cmp', '999999999999999999.13', '999999999999999999.12')).toBe(1);
  expect(exactDecimalOperation('cmp', '-0.00', '0')).toBe(0);
  expect(exactDecimalIs(null, null)).toBe(1);
  expect(exactDecimalIs(null, '0')).toBe(0);
  expect(exactDecimalIs('-0.00', '0')).toBe(1);
  expect(exactDecimalIs('999999999999999999.12', '999999999999999999.13')).toBe(0);
  expect(exactDecimalOperation('+', '999999999999999999.12', '0.01')).toBe('999999999999999999.13');
  expect(exactDecimalOperation('*', '-2.01', '3.5')).toBe('-7.035');
  expect(exactDecimalOperation('/', '999999999999999999.12', '4')).toBe('249999999999999999.78');
  expect(() => exactDecimalOperation('/', '1', '3')).toThrow('循環小数');
  expect(exactDecimalCanonical('-0.00', 2)).toBe('0.00');
  expect(exactDecimalKey('-999999999999999999.13')! < exactDecimalKey('-2')!).toBe(true);
  expect(
    exactDecimalKey('999999999999999999.12')! < exactDecimalKey('999999999999999999.13')!,
  ).toBe(true);
});

test.each([
  ['4', '3', 0, '1'],
  ['4.0', '3', 30, '1.' + '3'.repeat(30)],
  ['-4', '3', 4, '-1.3333'],
  ['4', '-3', 4, '-1.3333'],
  ['1', '1000', 2, '0.00'],
  ['-1', '1000', 2, '0.00'],
  ['999999999999999999.12', '4', 2, '249999999999999999.78'],
] as const)(
  'explicit scaled division %s/%s at %s places truncates to %s',
  (a, b, scale, expected) => {
    expect(divideExactDecimalAtScale(a, b, scale)).toBe(expected);
  },
);
test('bounded division refuses zero/bad scale without widening the lossless default arithmetic policy', () => {
  expect(() => divideExactDecimalAtScale('1', '0', 2)).toThrow(/ゼロ/);
  for (const scale of [-1, 257, 1.5])
    expect(() => divideExactDecimalAtScale('1', '3', scale)).toThrow();
  expect(() => exactDecimalOperation('/', '1', '3')).toThrow(/循環小数/);
});

test('single Derby executor retains O02 DECIMAL operator width and DOUBLE zero/underflow boundaries', () => {
  const decimal: DerbyNumericType = { family: 'decimal', precision: 31, scale: 31 };
  const args = (type: DerbyNumericType, values: string[]) =>
    values.map((text) => ({
      ...type,
      text,
      numericKind: type.family === 'double' ? ('approximate' as const) : ('exact' as const),
    }));
  expect(
    evaluateDerbyNumeric('*', decimal, args(decimal, ['0.1234567890123456789012345678901', '0.1']))
      .text,
  ).toBe('0.0123456789012345678901234567890');
  expect(() => evaluateDerbyNumeric('*', decimal, args(decimal, ['0.1', '1000']))).toThrow(
    '範囲外',
  );
  const double: DerbyNumericType = { family: 'double', precision: 15, scale: 0 };
  for (const [operator, values] of [
    ['NEGATE', ['0']],
    ['*', ['-1', '0']],
    ['/', ['0', '-1']],
    ['+', ['-0', '-0']],
  ] as [string, string[]][])
    expect(evaluateDerbyNumeric(operator, double, args(double, values)).text).toBe('0.0');
  expect(() => evaluateDerbyNumeric('*', double, args(double, ['5e-324', '0.1']))).toThrow(
    '範囲外',
  );
  expect(() => evaluateDerbyNumeric('/', double, args(double, ['0', '0']))).toThrow('ゼロ除算');
  const db = new DatabaseSync(':memory:');
  try {
    registerDerbyNumericFunctions(db);
    const metadata = JSON.stringify({ operator: 'NEGATE', descriptor: double, operands: [double] });
    expect(
      Object.is(db.prepare('SELECT xtea_derby_double(?,0,NULL) AS v').get(metadata)!.v, -0),
    ).toBe(false);
  } finally {
    db.close();
  }
});

test('SQLite scalar, distinct aggregate and sliding window share the exact decimal functions', () => {
  const db = new DatabaseSync(':memory:');
  try {
    registerExactDecimalFunctions(db);
    db.exec(
      "CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('0.00'),('-0.00'),('999999999999999999.13')",
    );
    const sum = db.prepare('SELECT xtea_decimal_sum(v) AS n FROM t').get()!.n;
    expect(sum).toBe('999999999999999999.13');
    const distinct = db
      .prepare('SELECT count(DISTINCT xtea_decimal_canonical(v,-1)) AS n FROM t')
      .get()!.n;
    expect(distinct).toBe(2);
    const frames = db
      .prepare(
        'SELECT xtea_decimal_sum(v) OVER (ORDER BY rowid ROWS BETWEEN 1 PRECEDING AND CURRENT ROW) AS n FROM t',
      )
      .all();
    expect(frames.map((row) => row.n)).toEqual(['0', '0', '999999999999999999.13']);
  } finally {
    db.close();
  }
});
