import { test, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import {
  sqlNativeAcos,
  sqlNativeAsin,
  sqlNativeAtan,
  sqlNativeAtan2,
  sqlNativeLog10,
  sqlNativeSysfun,
  bindSqlNativeFunctions,
  type SqlNativeSysfun,
} from './sql-native-functions';

const hex = (text: string): number => {
  const m = /^([+-]?)0x([\da-f]+)\.([\da-f]+)p([+-]?\d+)$/.exec(text)!;
  return (
    (m[1] === '-' ? -1 : 1) *
    (parseInt(m[2]!, 16) + parseInt(m[3]!, 16) / 16 ** m[3]!.length) *
    2 ** Number(m[4])
  );
};
// Mathematical golden input/output facts only, not Java implementation text:
// OpenJDK StrictMath InverseTrigTests and Log10Tests (URLs/hashes in O02.md).
test.each([
  ['ASIN', '-0x1.00d44cccfa99p-1', '-0x1.0d0a6a0e79e15p-1'],
  ['ASIN', '-0x1.0239000439deep-1', '-0x1.0ea71ea2a7cd7p-1'],
  ['ASIN', '+0x1.0479b37d95e5cp-1', '0x1.1143fafdc5b2cp-1'],
  ['ASIN', '-0x1.2ef2481799c7cp-1', '-0x1.442d10aa50906p-1'],
  ['ACOS', '+0x1.35b03e336a82bp-1', '0x1.d7a84ec2f6707p-1'],
  ['ACOS', '-0x1.8d313198a2e03p-53', '0x1.921fb54442d19p0'],
  ['ACOS', '-0x1.010fd0ad6aa41p-1', '0x1.0c63a8cd23befp1'],
  ['ACOS', '+0x1.251869c3f7881p-1', '0x1.ec2ff0c102684p-1'],
  ['ACOS', '+0x1.266637a3d2bbcp-1', '0x1.ea98637533648p-1'],
  ['ATAN', '+0x1.0103fc4ebaaa8p+1', '0x1.1bd5c375c97b5p0'],
  ['ATAN', '+0x1.01e0be37af68fp+1', '0x1.1c2d45ec82765p0'],
  ['ATAN', '-0x1.60370d15396b7p-1', '-0x1.348461c347fd9p-1'],
  ['ATAN', '+0x1.032b4811f3dc5p+0', '0x1.9545fd233ee14p-1'],
  ['ATAN', '+0x1.52184b1b9bd9bp+0', '0x1.d86de33c93814p-1'],
  ['ATAN', '-0x1.0684fa9fa7481p+0', '-0x1.988f9da70b11ap-1'],
  ['LOG10', '0x1.3fffffffffec1p-297', '-0x1.653c6a27ae2f8p6'],
  ['LOG10', '0x1.4000000000000p-297', '-0x1.653c6a27ae2f7p6'],
  ['LOG10', '0x1.3fffffffffbe1p-296', '-0x1.640828f2a4382p6'],
  ['LOG10', '0x1.4000000000000p-296', '-0x1.640828f2a437dp6'],
] as const)('%s source binary64 fact %s', (name, input, output) => {
  const operation = {
    ASIN: sqlNativeAsin,
    ACOS: sqlNativeAcos,
    ATAN: sqlNativeAtan,
    LOG10: sqlNativeLog10,
  }[name];
  expect(operation(hex(input))).toBe(hex(output));
});

test.each([
  ['ASIN', ['0.5'], 0.5235987755982989],
  ['ACOS', ['0.5'], 1.0471975511965979],
  ['ATAN', ['1'], Math.PI / 4],
  ['ATAN2', ['1', '-1'], (3 * Math.PI) / 4],
  ['ATAN2', ['-1', '-1'], (-3 * Math.PI) / 4],
  ['ATAN2', ['1e300', '1e-300'], Math.PI / 2],
  ['ATAN2', ['1e-300', '-1e300'], Math.PI],
  ['LOG10', ['100'], 2],
] as const)('%s pure catalog and registered callback agree', (name, values, expected) => {
  const args = [...values];
  const result = sqlNativeSysfun(name, args);
  expect(Number(result)).toBe(expected);
  const db = new DatabaseSync(':memory:');
  try {
    bindSqlNativeFunctions(db);
    expect(
      db
        .prepare(
          'SELECT xtea_sql_sysfun(' +
            Array(args.length + 1)
              .fill('?')
              .join(',') +
            ') AS v',
        )
        .get(name, ...args)!.v,
    ).toBe(result);
  } finally {
    db.close();
  }
});

test('pure IEEE domains, signed zero, infinities and source endpoint branches', () => {
  for (const op of [sqlNativeAsin, sqlNativeAcos, sqlNativeAtan, sqlNativeLog10])
    expect(Number.isNaN(op(NaN))).toBe(true);
  for (const op of [sqlNativeAsin, sqlNativeAcos]) {
    for (const x of [-Infinity, -1.0000000000000002, 1.0000000000000002, Infinity])
      expect(Number.isNaN(op(x))).toBe(true);
  }
  expect(sqlNativeAsin(1)).toBe(Math.PI / 2);
  expect(sqlNativeAsin(-1)).toBe(-Math.PI / 2);
  expect(sqlNativeAcos(1)).toBe(0);
  expect(sqlNativeAcos(-1)).toBe(Math.PI);
  expect(sqlNativeAcos(0)).toBe(Math.PI / 2);
  expect(Object.is(sqlNativeAsin(-0), -0)).toBe(true);
  expect(Object.is(sqlNativeAtan(-0), -0)).toBe(true);
  expect(sqlNativeAtan(Number.MIN_VALUE)).toBe(Number.MIN_VALUE);
  expect(sqlNativeAtan(Infinity)).toBe(Math.PI / 2);
  expect(sqlNativeAtan(-Infinity)).toBe(-Math.PI / 2);
  expect(sqlNativeLog10(Number.MIN_VALUE)).toBe(-323.3062153431158);
  expect(sqlNativeLog10(0)).toBe(-Infinity);
  expect(sqlNativeLog10(-0)).toBe(-Infinity);
  expect(sqlNativeLog10(Infinity)).toBe(Infinity);
  expect(Number.isNaN(sqlNativeLog10(-1))).toBe(true);
  for (let n = 0; n <= 22; n++) expect(sqlNativeLog10(Number('1e' + n))).toBe(n);
});

test('SQLDouble parameter ingress normalizes negative zero before ATAN2', () => {
  expect(sqlNativeSysfun('ATAN2', ['-0.0', '-1'])).toBe('3.141592653589793');
  expect(sqlNativeSysfun('ATAN2', ['0', '-0.0'])).toBe('0.0');
});

test('ATAN2 retains Java argument order, quadrants and IEEE special cases', () => {
  expect(Number.isNaN(sqlNativeAtan2(NaN, 1))).toBe(true);
  expect(Number.isNaN(sqlNativeAtan2(1, NaN))).toBe(true);
  expect(Object.is(sqlNativeAtan2(-0, 1), -0)).toBe(true);
  expect(sqlNativeAtan2(0, -0)).toBe(Math.PI);
  expect(sqlNativeAtan2(-0, -0)).toBe(-Math.PI);
  expect(sqlNativeAtan2(2, 0)).toBe(Math.PI / 2);
  expect(sqlNativeAtan2(-2, 0)).toBe(-Math.PI / 2);
  expect(sqlNativeAtan2(Infinity, Infinity)).toBe(Math.PI / 4);
  expect(sqlNativeAtan2(-Infinity, Infinity)).toBe(-Math.PI / 4);
  expect(sqlNativeAtan2(Infinity, -Infinity)).toBe((3 * Math.PI) / 4);
  expect(sqlNativeAtan2(-Infinity, -Infinity)).toBe((-3 * Math.PI) / 4);
  expect(sqlNativeAtan2(1, Infinity)).toBe(0);
  expect(Object.is(sqlNativeAtan2(-1, Infinity), -0)).toBe(true);
  expect(sqlNativeAtan2(1, -Infinity)).toBe(Math.PI);
  expect(sqlNativeAtan2(-1, -Infinity)).toBe(-Math.PI);
  expect(sqlNativeAtan2(Infinity, 2)).toBe(Math.PI / 2);
  expect(sqlNativeAtan2(-Infinity, 2)).toBe(-Math.PI / 2);
});

test.each(['ASIN', 'ACOS', 'ATAN', 'ATAN2', 'LOG10'] as SqlNativeSysfun[])(
  '%s SQL NULL/arity/domain contract',
  (name) => {
    expect(sqlNativeSysfun(name, name === 'ATAN2' ? [null, '1'] : [null])).toBeNull();
    if (name === 'ATAN2') expect(sqlNativeSysfun(name, ['1', null])).toBeNull();
    expect(() => sqlNativeSysfun(name, [])).toThrow('引数数');
    expect(() =>
      sqlNativeSysfun(name, name === 'ATAN2' ? ['1', 'Infinity'] : ['Infinity']),
    ).toThrow('DOUBLE引数');
    if (name === 'ASIN' || name === 'ACOS')
      expect(() => sqlNativeSysfun(name, ['2'])).toThrow('DOUBLE結果');
    if (name === 'LOG10') expect(() => sqlNativeSysfun(name, ['0'])).toThrow('DOUBLE結果');
  },
);
