import { expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import {
  exactDecimalCanonical,
  exactDecimalKey,
  exactDecimalIs,
  exactDecimalOperation,
  registerExactDecimalFunctions,
} from './application-decimal';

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
