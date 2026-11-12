import { expect, test, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import golden from '../../../tests/fixtures/derby/trig-golden.json';
import {
  sqlNativeSin,
  sqlNativeCos,
  sqlNativeTan,
  sqlNativeCot,
  sqlNativeSysfun,
  sqlNativeRandomSeed,
  sqlNativeRandomStep,
  bindSqlNativeFunctions,
  type SqlNativeSysfun,
} from './sql-native-functions';
const hex = (s: string) => {
  const m = /^([+-]?)0x([\da-f]+)(?:\.([\da-f]+))?p([+-]?\d+)$/.exec(s)!;
  return (
    (m[1] === '-' ? -1 : 1) *
    (parseInt(m[2]!, 16) + (m[3] ? parseInt(m[3], 16) / 16 ** m[3].length : 0)) *
    2 ** Number(m[4])
  );
};
const operations = { SIN: sqlNativeSin, COS: sqlNativeCos, TAN: sqlNativeTan };
test.each(golden.cases)('%s exact source golden %s', (name, input, output) => {
  const op = operations[name as keyof typeof operations];
  expect(op(hex(input!))).toBe(hex(output!));
  expect(op(-hex(input!))).toBe(name === 'COS' ? hex(output!) : -hex(output!));
});
test('source IEEE endpoints, subnormal and cancellation reduction', () => {
  for (const op of Object.values(operations)) {
    for (const x of [NaN, Infinity, -Infinity]) expect(Number.isNaN(op(x))).toBe(true);
    expect(Number.isFinite(op(Number.MAX_VALUE))).toBe(true);
  }
  expect(Object.is(sqlNativeSin(-0), -0)).toBe(true);
  expect(Object.is(sqlNativeTan(-0), -0)).toBe(true);
  expect(sqlNativeCos(-0)).toBe(1);
  expect(sqlNativeSin(Number.MIN_VALUE)).toBe(Number.MIN_VALUE);
  expect(sqlNativeTan(Number.MIN_VALUE)).toBe(Number.MIN_VALUE);
  expect(sqlNativeCos(Number.MIN_VALUE)).toBe(1);
  expect(sqlNativeCot(0)).toBe(Infinity);
  expect(sqlNativeCot(-0)).toBe(-Infinity);
  expect(sqlNativeTan(Math.PI / 2)).toBe(16331239353195370);
  expect(sqlNativeSin(Math.PI)).toBe(1.2246467991473532e-16);
  expect(sqlNativeCos(Math.PI / 2)).toBe(6.123233995736766e-17);
  // Adjacent words exercise all medium cancellation iterations and huge
  // argument chunks; exact independent golden vectors above cover outputs.
  for (const x of [
    0.3,
    0.6744,
    Math.PI / 4,
    Math.PI / 2,
    (3 * Math.PI) / 4,
    (31 * Math.PI) / 2,
    (2 ** 19 * Math.PI) / 2,
    2 ** 1023,
  ]) {
    expect(Number.isFinite(sqlNativeSin(x))).toBe(true);
    expect(Number.isFinite(sqlNativeCos(x))).toBe(true);
    expect(Number.isFinite(sqlNativeTan(x))).toBe(true);
  }
});
test.each(['SIN', 'COS', 'TAN', 'COT'] as SqlNativeSysfun[])(
  '%s shared catalog and registered finite/NULL/error contract',
  (name) => {
    const db = new DatabaseSync(':memory:');
    try {
      bindSqlNativeFunctions(db);
      for (const value of ['0.1', '1', '-1', '1e300', null]) {
        const result = sqlNativeSysfun(name, [value]);
        expect(db.prepare('SELECT xtea_sql_sysfun(?,?) AS v').get(name, value)!.v).toBe(result);
      }
      expect(() => sqlNativeSysfun(name, [])).toThrow('引数数');
      expect(() => sqlNativeSysfun(name, ['Infinity'])).toThrow('DOUBLE引数');
      if (name === 'COT') {
        expect(() => sqlNativeSysfun(name, ['-0.0'])).toThrow('DOUBLE結果');
        expect(() => sqlNativeSysfun(name, ['5e-324'])).toThrow('DOUBLE結果');
      }
    } finally {
      db.close();
    }
  },
);
test('finite exponent/word sampling agrees with independent host trig within the allowed rounding envelope', () => {
  // This is not the source-exact oracle: the golden file above supplies it.
  // This independent sweep detects bad huge-quadrant/recomputation branches.
  const bytes = new DataView(new ArrayBuffer(8));
  let state = 0x12345678;
  for (let i = 0; i < 3000; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    bytes.setUint32(0, state & 0xffefffff, false);
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    bytes.setUint32(4, state, false);
    const x = bytes.getFloat64(0, false);
    for (const [ours, host] of [
      [sqlNativeSin, Math.sin],
      [sqlNativeCos, Math.cos],
      [sqlNativeTan, Math.tan],
    ] as const) {
      const expected = host(x),
        actual = ours(x);
      const ulp = Math.max(Number.MIN_VALUE, 2 ** (Math.floor(Math.log2(Math.abs(expected))) - 52));
      expect(Math.abs(actual - expected)).toBeLessThanOrEqual(2 * ulp);
    }
  }
});

test('Java Random pure stream is source-exact; RAND never shares/advances it', () => {
  let state = sqlNativeRandomSeed(0n);
  for (const expected of [
    0.730967787376657, 0.24053641567148587, 0.6374174253501083, 0.5504370051176339,
    0.5975452777972018,
  ]) {
    const next = sqlNativeRandomStep(state);
    state = next.state;
    expect(next.value).toBe(expected);
    expect(sqlNativeSysfun('RAND', ['0'])).toBe('0.730967787376657');
  }
  expect(sqlNativeRandomSeed(0n)).toBe(sqlNativeRandomSeed(1n << 48n));
  expect(sqlNativeRandomStep(sqlNativeRandomSeed(-1n)).value).toBe(0.26894263088050496);
});
test('StrictMath RANDOM singleton advances across rows, connections, read-only registration and reopen', () => {
  // Source constructor seedUniquifier() XOR monotonic nanos. Choose equal
  // monotonic input to prove a known seed-0 stream; no production seed hook.
  const nanos = BigInt.asIntN(64, 8682522807148012n * 181783497276652981n);
  const spy = vi.spyOn(process.hrtime, 'bigint').mockReturnValueOnce(nanos);
  try {
    expect(sqlNativeSysfun('RANDOM', [])).toBe('0.730967787376657');
  } finally {
    spy.mockRestore();
  }
  let db = new DatabaseSync(':memory:');
  try {
    bindSqlNativeFunctions(db);
    db.exec('CREATE TABLE T(V); INSERT INTO T VALUES(1),(2),(3)');
    const values = db
      .prepare("SELECT xtea_sql_sysfun('RANDOM') AS v FROM T")
      .all()
      .map((row) => Number(row.v));
    expect(values).toEqual([0.24053641567148587, 0.6374174253501083, 0.5504370051176339]);
    db.close();
    db = new DatabaseSync(':memory:');
    bindSqlNativeFunctions(db);
    expect(Number(db.prepare("SELECT xtea_sql_sysfun('RANDOM') AS v").get()!.v)).toBe(
      0.5975452777972018,
    );
    db.exec('PRAGMA query_only=ON');
    expect(Number(db.prepare("SELECT xtea_sql_sysfun('RANDOM') AS v").get()!.v)).toBe(
      0.3332183994766498,
    );
    expect(() => sqlNativeSysfun('RANDOM', [null])).toThrow('引数数');
    db.exec(
      "PRAGMA query_only=OFF; CREATE TABLE R(V TEXT CHECK (V='never')); SAVEPOINT rng_failure",
    );
    expect(() => db.exec("INSERT INTO R VALUES(xtea_sql_sysfun('RANDOM'))")).toThrow('CHECK');
    db.exec('ROLLBACK TO rng_failure; RELEASE rng_failure');
    expect(db.prepare('SELECT COUNT(*) AS n FROM R').get()!.n).toBe(0);
    // Java's process RNG is not SQL transaction state: the failed INSERT
    // consumed draw seven; rollback must not rewind it before draw eight.
    expect(Number(db.prepare("SELECT xtea_sql_sysfun('RANDOM') AS v").get()!.v)).toBe(
      0.984841540199809,
    );
  } finally {
    if (db.isOpen) db.close();
  }
});
