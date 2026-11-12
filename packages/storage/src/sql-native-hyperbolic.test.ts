import { expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import golden from '../../../tests/fixtures/derby/math-golden.json';
import {
  sqlNativeSinh,
  sqlNativeCosh,
  sqlNativeTanh,
  sqlNativeExpm1,
  sqlNativeSysfun,
  bindSqlNativeFunctions,
  type SqlNativeSysfun,
} from './sql-native-functions';
const hex = (text: string) => {
  const m = /^([+-]?)0x([\da-f]+)\.([\da-f]+)p([+-]?\d+)$/.exec(text)!;
  return (
    (m[1] === '-' ? -1 : 1) *
    (parseInt(m[2]!, 16) + parseInt(m[3]!, 16) / 16 ** m[3]!.length) *
    2 ** Number(m[4])
  );
};
const functions = {
  SINH: sqlNativeSinh,
  COSH: sqlNativeCosh,
  TANH: sqlNativeTanh,
  EXPM1: sqlNativeExpm1,
};
test.each(golden.cases)('%s exact source mathematical fact %s', (name, input, output) => {
  expect(functions[name as keyof typeof functions](hex(input!))).toBe(hex(output!));
});
test('hyperbolic source IEEE endpoints and internal expm1 boundaries', () => {
  for (const operation of Object.values(functions)) expect(Number.isNaN(operation(NaN))).toBe(true);
  expect(Object.is(sqlNativeExpm1(-0), -0)).toBe(true);
  expect(sqlNativeExpm1(Number.MIN_VALUE)).toBe(Number.MIN_VALUE);
  expect(sqlNativeExpm1(-Infinity)).toBe(-1);
  expect(sqlNativeExpm1(Infinity)).toBe(Infinity);
  expect(sqlNativeExpm1(1000)).toBe(Infinity);
  expect(sqlNativeExpm1(-1000)).toBe(-1);
  expect(Object.is(sqlNativeSinh(-0), -0)).toBe(true);
  expect(Object.is(sqlNativeTanh(-0), -0)).toBe(true);
  expect(sqlNativeSinh(Number.MIN_VALUE)).toBe(Number.MIN_VALUE);
  expect(sqlNativeCosh(Number.MIN_VALUE)).toBe(1);
  expect(sqlNativeTanh(Number.MIN_VALUE)).toBe(Number.MIN_VALUE);
  expect(sqlNativeSinh(Infinity)).toBe(Infinity);
  expect(sqlNativeSinh(-Infinity)).toBe(-Infinity);
  expect(sqlNativeCosh(-Infinity)).toBe(Infinity);
  expect(sqlNativeTanh(Infinity)).toBe(1);
  expect(sqlNativeTanh(-Infinity)).toBe(-1);
  for (const operation of [sqlNativeSinh, sqlNativeCosh]) {
    expect(Number.isFinite(operation(710))).toBe(true);
    expect(operation(711)).toBe(Infinity);
  }
  expect(sqlNativeTanh(1000)).toBe(1);
  expect(sqlNativeTanh(-1000)).toBe(-1);
});
test.each(['SINH', 'COSH', 'TANH'] as SqlNativeSysfun[])(
  '%s catalog and registered NULL/finite/range contract',
  (name) => {
    const db = new DatabaseSync(':memory:');
    try {
      bindSqlNativeFunctions(db);
      for (const value of ['0', '-0.0', '0.1', '-1', '22', '710', null]) {
        const result = sqlNativeSysfun(name, [value]);
        expect(db.prepare('SELECT xtea_sql_sysfun(?,?) AS v').get(name, value)!.v).toBe(result);
      }
      expect(sqlNativeSysfun(name, [null])).toBeNull();
      expect(() => sqlNativeSysfun(name, [])).toThrow('引数数');
      expect(() => sqlNativeSysfun(name, ['Infinity'])).toThrow('DOUBLE引数');
      if (name !== 'TANH') expect(() => sqlNativeSysfun(name, ['1000'])).toThrow('DOUBLE結果');
    } finally {
      db.close();
    }
  },
);
