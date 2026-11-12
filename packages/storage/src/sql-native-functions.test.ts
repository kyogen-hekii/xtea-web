import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from './sqlite';
import type { SqlDefault } from '@xtea/model';
import { lowerSqlNativeExpression } from './application-migration';
import {
  bindSqlNativeFunctions,
  sqlNativeNumber,
  sqlNativeNumberCast,
  sqlNativeSubstring,
  sqlNativeLocate,
  sqlNativeTrim,
  sqlNativeText,
  sqlNativeTextBytes,
  sqlNativeIn,
  sqlNativeLike,
  sqlNativeSysfun,
  sqlNativeBinaryCast,
  sqlNativeBinaryConcat,
  sqlNativeBinaryLength,
  sqlNativeBoolean,
  sqlNativeTemporal,
  validateSqlDefaultDependencies,
  sqlNativeInt,
  sqlNativeCompare,
  sqlNativeCompareText,
  sqlNativeCompareBinary,
  sqlNativeExp,
  sqlNativeLog,
  type SqlNativeNumberType,
} from './sql-native-functions';
test('RV07 temporal dependency and callback modes preserve literal / constructor / CAST parsing', () => {
  const profile = 'java8-ja-JP-long-utc-v1';
  const context = {
    version: 1,
    connectionUser: 'DB',
    currentSchema: 'DB',
    sqlAuthorization: false,
    currentRole: null,
    territory: 'ja_JP',
    formatProfile: profile,
  } as const;
  const literal = { kind: 'temporal', type: 'DATE', source: 'literal', value: '01/01/2028' };
  expect(() => validateSqlDefaultDependencies([literal], null)).toThrow('D15');
  expect(() => validateSqlDefaultDependencies([literal], context)).not.toThrow();
  for (const source of ['constructor', 'constant-cast'])
    expect(() => validateSqlDefaultDependencies([{ ...literal, source }], null)).not.toThrow();
  expect(sqlNativeTemporal('DATE', 'literal', false, '01/01/2028', profile)).toBe('0006-07-21');
  expect(sqlNativeTemporal('DATE', 'string', false, '01/01/2028', profile)).toBe('2028-01-01');
  expect(sqlNativeTemporal('DATE', 'cast', false, '01/01/2028', profile)).toBe('2028-01-01');
  expect(() => sqlNativeTemporal('DATE', 'literal', false, '01/01/2028')).toThrow('D15');
  expect(sqlNativeTemporal('DATE', 'string', false, '2028060', profile)).toBe('2028-02-29');
  expect(() => sqlNativeTemporal('DATE', 'literal', false, '2028060', profile)).toThrow();
  expect(() => sqlNativeTemporal('DATE', 'cast', false, '2028060', profile)).toThrow();
  expect(() =>
    validateSqlDefaultDependencies(
      [{ ...literal, source: 'constant-cast', value: '2028060' }],
      context,
    ),
  ).toThrow();
});

test('S30 K1 REAL uses the shared exact binary32 parser, double-first source paths, arithmetic rounding and strict range/zero boundaries', () => {
  const real: SqlNativeNumberType = { family: 'real', precision: 7, scale: 0 };
  // SQLReal:359–455,655–814; midpoint is 1+2^-24. Decimal/long getFloat
  // round directly; string/SQLDouble explicitly narrow a parsed double.
  const midpoint = '1.000000059604644775390625000001';
  expect(sqlNativeNumberCast(midpoint, { ...real, sourceFamily: 'decimal' })).toBe(
    '1.0000001192092896',
  );
  expect(sqlNativeNumberCast(midpoint, { ...real, sourceFamily: 'double' })).toBe('1.0');
  expect(sqlNativeNumberCast(midpoint, real, true)).toBe('1.0');
  // Bind-time ConstantNodes take the opposite paths from row DVDs.
  expect(
    sqlNativeNumberCast(midpoint, { ...real, sourceFamily: 'decimal', foldedConstant: true }),
  ).toBe('1.0');
  expect(sqlNativeNumberCast(midpoint, { ...real, foldedConstant: true }, true)).toBe(
    '1.0000001192092896',
  );
  expect(sqlNativeNumberCast('1e-50', { ...real, foldedConstant: true }, true)).toBe('0.0');
  expect(() =>
    sqlNativeNumberCast('1e-50', { ...real, sourceFamily: 'double', foldedConstant: true }),
  ).toThrow('REAL');
  expect(sqlNativeNumberCast('4611686293305294849', { ...real, sourceFamily: 'bigint' })).toBe(
    '4.611686568183202E18',
  );
  expect(sqlNativeNumberCast('4611686293305294849', { ...real, sourceFamily: 'double' })).toBe(
    '4.611686018427388E18',
  );
  expect(sqlNativeNumber('+', real, ['16777216', '1'])).toBe('1.6777216E7');
  expect(sqlNativeNumber('+', real, ['16777216', '3'])).toBe('1.677722E7');
  expect(sqlNativeNumber('/', real, ['1', '3'])).toBe('0.3333333432674408');
  expect(sqlNativeNumber('NEGATE', real, ['0'])).toBe('0.0');
  expect(sqlNativeNumberCast('-0', real)).toBe('0.0');
  expect(
    sqlNativeNumberCast('2147483648', {
      family: 'integer',
      bits: 32,
      precision: 10,
      scale: 0,
      sourceFamily: 'real',
    }),
  ).toBe('2147483647');
  expect(
    sqlNativeNumberCast('32768', {
      family: 'integer',
      bits: 16,
      precision: 5,
      scale: 0,
      sourceFamily: 'real',
    }),
  ).toBe('-32768');
  expect(
    sqlNativeNumberCast('9223372036854775808', {
      family: 'bigint',
      bits: 64,
      precision: 19,
      scale: 0,
      sourceFamily: 'real',
    }),
  ).toBe('9223372036854775807');
  expect(sqlNativeNumber('+', real, [null, '1'])).toBeNull();
  expect(sqlNativeCompare('real', '16777216', '16777217')).toBe(0);
  expect(sqlNativeCompare('double', '16777216', '16777217')).toBe(-1);
  for (const args of [
    ['1.401298464324817E-45', '2'],
    ['3.4028234663852886E38', '0.5'],
  ])
    expect(() => sqlNativeNumber('/', real, args)).toThrow('REAL');
  expect(() => sqlNativeNumber('*', real, ['3.4028234663852886E38', '2'])).toThrow('REAL');
  expect(() => sqlNativeNumber('/', real, ['1', '0'])).toThrow('ゼロ除算');
  for (const value of ['NaN', 'Infinity', '1E-50', '1E39'])
    expect(() => sqlNativeNumberCast(value, real, true)).toThrow('REAL');
  expect(() => sqlNativeNumber('MOD', real, ['1', '2'])).toThrow('整数');
});

test('AUDIT-S30-1106C-01/02 shared row binder preserves CLOB descriptors and ordinary implicit CAST legality', () => {
  const clob: SqlDefault = { kind: 'input', slot: 0, target: 'CLOB', size: 20, scale: 0, sql: '' };
  const one: SqlDefault = { kind: 'atom', valueKind: 'number', numericKind: 'exact', sql: '1' };
  const nullClob: SqlDefault = {
    kind: 'cast',
    target: 'CLOB',
    size: 20,
    scale: 0,
    args: [{ kind: 'atom', valueKind: 'null', sql: 'NULL' }],
    sql: '',
  };
  const strings: SqlDefault[] = [
    clob,
    { kind: 'scalar', name: 'COALESCE', args: [clob, nullClob], sql: '' },
    { kind: 'builtin', name: 'SUBSTR', args: [clob, one], sql: '' },
    {
      kind: 'builtin',
      name: 'TRIM',
      mode: 'BOTH',
      args: [clob, { kind: 'atom', valueKind: 'string', sql: "' '" }],
      sql: '',
    },
    { kind: 'concat', args: [clob, { kind: 'atom', valueKind: 'string', sql: "'x'" }], sql: '' },
  ];
  for (const value of strings) {
    expect(lowerSqlNativeExpression(value, () => 'NULL').string?.clob).toBe(true);
    expect(() =>
      lowerSqlNativeExpression(
        { kind: 'numeric', operator: '+', args: [value, one], sql: '' },
        () => 'NULL',
      ),
    ).toThrow('CLOBから数値');
    const bridge: SqlDefault = {
      kind: 'cast',
      target: 'VARCHAR',
      size: 20,
      scale: 0,
      args: [value],
      sql: '',
    };
    expect(lowerSqlNativeExpression(bridge, () => 'NULL').string?.clob).toBe(false);
    expect(() =>
      lowerSqlNativeExpression(
        { kind: 'numeric', operator: '+', args: [bridge, one], sql: '' },
        () => 'NULL',
      ),
    ).not.toThrow();
  }
  const text: SqlDefault = { ...clob, target: 'VARCHAR' };
  for (const target of ['REAL', 'DOUBLE']) {
    const number: SqlDefault = { kind: 'input', slot: 1, target, size: 7, scale: 0, sql: '' };
    for (const args of [
      [text, number],
      [number, text],
    ])
      expect(() =>
        lowerSqlNativeExpression({ kind: 'numeric', operator: '+', args, sql: '' }, () => 'NULL'),
      ).toThrow('文字からREAL/DOUBLE');
  }
  expect(() =>
    lowerSqlNativeExpression(
      {
        kind: 'numeric',
        operator: '+',
        args: [
          {
            kind: 'cast',
            datatypeFunction: true,
            target: 'DOUBLE',
            size: 0,
            scale: 0,
            args: [text],
            sql: '',
          },
          one,
        ],
        sql: '',
      },
      () => 'NULL',
    ),
  ).not.toThrow();
});

test('S30 K5 binary bridge passes odd/high raw bytes and NULL unchanged, never through UTF-16 text', () => {
  const db = openDatabase(':memory:');
  try {
    for (const hex of ['', 'ff', '00ff80', 'ff00feff00']) {
      const expected = Buffer.from(hex, 'hex');
      const row = db
        .prepare(
          "SELECT xtea_sql_input('BLOB',xtea_sql_value(xtea_sql_blob(?),'binary')) AS v,xtea_sql_length(-2,xtea_sql_blob(?)) AS n",
        )
        .get(hex, hex)!;
      expect(row.v).toEqual(new Uint8Array(expected));
      expect(row.n).toBe(String(expected.length));
    }
    expect(
      db.prepare("SELECT xtea_sql_value(NULL,'binary') AS v,xtea_sql_length(-2,NULL) AS n").get(),
    ).toEqual({ v: null, n: null });
    expect(() => db.prepare("SELECT xtea_sql_input('BLOB','not bytes')").get()).toThrow('raw-byte');
    expect(() => db.prepare("SELECT xtea_sql_length(-2,'not bytes')").get()).toThrow('raw-byte');
  } finally {
    db.close();
  }
});

const integer: SqlNativeNumberType = { family: 'integer', precision: 10, scale: 0, bits: 32 };
const decimal: SqlNativeNumberType = { family: 'decimal', precision: 31, scale: 0 };
test.each([
  ['/', decimal, ['1000000000000000000000000000001', '2'], '500000000000000000000000000000'],
  ['/', { ...decimal, scale: 2 }, ['-4.0', '3'], '-1.33'],
  ['+', { ...decimal, scale: 2 }, ['1.00', '2.0'], '3.00'],
  ['*', { ...decimal, scale: 3 }, ['1.00', '2.0'], '2.000'],
  ['+', decimal, ['1.99', '2.0'], '3'],
  ['*', { ...decimal, precision: 3, scale: 1 }, ['1.29', '1.01'], '1.3'],
  ['NEGATE', decimal, ['0.00'], '0.00'],
  ['/', integer, ['5', '2'], '2'],
  ['MOD', integer, ['-5', '2'], '-1'],
  ['+', integer, [null, '2'], null],
] as const)(
  'shared numeric %s uses bound binary result scale; unary retains actual scale',
  (op, type, args, expected) => expect(sqlNativeNumber(op, type, [...args])).toBe(expected),
);
test.each([
  ['a', 'a\t', 1],
  ['a\t', 'a', -1],
  ['a', 'a ', 0],
  ['a  ', 'a', 0],
  ['a', 'a\u0000', 1],
  ['a', 'a!', -1],
  ['', ' ', 0],
  ['', '\t', 1],
  ['😀', '\uffff', -1],
  ['\ud83d', '\ud83d ', 0],
  [null, 'a', null],
  ['a', null, null],
] as const)('SQL UTF-16 blank-padded comparison %s vs %s', (a, b, expected) => {
  expect(sqlNativeCompareText(a, b)).toBe(expected);
  expect(sqlNativeCompare('string', a, b)).toBe(expected);
  const db = openDatabase(':memory:');
  try {
    expect(
      db
        .prepare("SELECT xtea_sql_compare('string',?,?) AS v")
        .get(a === null ? null : sqlNativeTextBytes(a), b === null ? null : sqlNativeTextBytes(b))!
        .v,
    ).toBe(expected);
  } finally {
    db.close();
  }
});
test('every decimal binary result normalizes before its parent, and DOUBLE setters erase negative zero', () => {
  for (const op of ['+', '*', '/']) {
    const args =
      op === '+'
        ? ['9'.repeat(31), '1']
        : op === '*'
          ? ['9'.repeat(31), '2']
          : ['9'.repeat(31), '0.1'];
    expect(() => sqlNativeNumber(op, decimal, args)).toThrow('範囲外');
  }
  const double: SqlNativeNumberType = { family: 'double', precision: 15, scale: 0 };
  expect(sqlNativeNumber('*', double, ['0.0', '-1.0'])).toBe('0.0');
  expect(sqlNativeNumber('NEGATE', double, ['0.0'])).toBe('0.0');
  expect(sqlNativeNumberCast('-0.0', double)).toBe('0.0');
  expect(sqlNativeNumberCast('-0.0', double, true)).toBe('0.0');
  const db = openDatabase(':memory:');
  try {
    expect(() =>
      db
        .prepare("SELECT xtea_sql_number('+',? ,?,'1')")
        .get(JSON.stringify(decimal), '9'.repeat(31)),
    ).toThrow('範囲外');
    expect(
      db.prepare("SELECT xtea_sql_number('*',?,'0.0','-1.0') AS v").get(JSON.stringify(double))!.v,
    ).toBe('0.0');
  } finally {
    db.close();
  }
});
test('IN keeps exact numeric/UTF-16 comparison and SQL NULL truth', () => {
  expect(sqlNativeIn('decimal', ['9007199254740993'], '9007199254740992')).toBe(false);
  expect(sqlNativeIn('decimal', [null, '2'], '2')).toBe(true);
  expect(sqlNativeIn('decimal', [null, '2'], '3')).toBeNull();
  expect(sqlNativeIn('string', ['🙂 '], '🙂')).toBe(true);
  const db = openDatabase(':memory:');
  try {
    const events: string[] = [];
    db.function('fixture_list', () => {
      events.push('list');
      return '2';
    });
    db.function('fixture_left', () => {
      events.push('left');
      return '2';
    });
    expect(
      db.prepare("SELECT xtea_sql_in('decimal',fixture_list(),fixture_left()) AS v").get()!.v,
    ).toBe(1);
    expect(events).toEqual(['list', 'left']);
  } finally {
    db.close();
  }
});
test.each([
  ['abc', 'a%', undefined, true],
  ['abc', 'a_c', undefined, true],
  ['abc', 'A%', undefined, false],
  ['a ', 'a', undefined, false],
  ['🙂', '_', undefined, false],
  ['😀', '_', undefined, false],
  ['%', '!%', '!', true],
  ['_', '!_', '!', true],
  ['!', '!!', '!', true],
  [null, null, undefined, null],
  ['🙂', '__', undefined, true],
  ['a_b', 'a#_b', '#', true],
  ['a%b', 'a#%b', '#', true],
  ['__', '____', '_', true],
  ['', '%', '%', true],
  ['%', '%%%', '%', true],
  ['', '#q', '#', false],
  ['abc', 'b#q', '#', false],
  ['abc', '%z#q', '#', false],
  ['', '%#q', '#', false],
  [null, '%', undefined, null],
  ['abc', null, undefined, null],
] as const)(
  'native UTF-16 LIKE(%s,%s) retains source traversal',
  (value, pattern, escape, expected) =>
    expect(sqlNativeLike(value, pattern, escape)).toBe(expected),
);
const longPercentRun = '%'.repeat(258);
test.each([
  ['a', longPercentRun, undefined, true],
  ['a', '%'.repeat(1024), undefined, true],
  ['abc', 'a' + longPercentRun, undefined, true],
  ['abc', longPercentRun + 'c', undefined, true],
  ['abc', longPercentRun + 'd', undefined, false],
  ['a', longPercentRun + '_' + longPercentRun, undefined, true],
  ['🙂', longPercentRun + '__', undefined, true],
  ['🙂', longPercentRun + '___', undefined, false],
  ['a%', longPercentRun + '_!%', '!', true],
  ['a', longPercentRun + '_!%', '!', false],
  ['%', '!%' + longPercentRun, '!', true],
  ['%'.repeat(129), longPercentRun, '%', true],
  ['a', longPercentRun, '%', false],
  [null, longPercentRun, undefined, null],
  ['a', null, undefined, null],
  ['', longPercentRun + '!q', '!', false],
  ['a', longPercentRun + 'z!q', '!', false],
] as const)(
  'RV05 LIKE percent runs preserve pure/callback matching: %s / %s',
  (value, pattern, escape, expected) => {
    expect(sqlNativeLike(value, pattern, escape)).toBe(expected);
    const db = openDatabase(':memory:');
    try {
      expect(
        db
          .prepare('SELECT xtea_sql_like(?,?,?,?) AS v')
          .get(
            value === null ? null : sqlNativeTextBytes(value),
            pattern === null ? null : sqlNativeTextBytes(pattern),
            Number(escape !== undefined),
            escape === undefined ? null : sqlNativeTextBytes(escape),
          )!.v,
      ).toBe(expected === null ? null : Number(expected));
    } finally {
      db.close();
    }
  },
);
test('RV05 percent collapsing retains reached errors, ESCAPE precedence and genuine depth limit', () => {
  const db = openDatabase(':memory:');
  try {
    const check = (
      value: string | null,
      pattern: string,
      escape: string | null | undefined,
      reason: string,
    ) => {
      expect(() => sqlNativeLike(value, pattern, escape)).toThrow(reason);
      expect(() =>
        db
          .prepare('SELECT xtea_sql_like(?,?,?,?)')
          .get(
            value === null ? null : sqlNativeTextBytes(value),
            sqlNativeTextBytes(pattern),
            Number(escape !== undefined),
            escape === undefined || escape === null ? null : sqlNativeTextBytes(escape),
          ),
      ).toThrow(reason);
    };
    check('a', longPercentRun + '!q', '!', 'シーケンス');
    check('azx', longPercentRun + 'z!q', '!', 'シーケンス');
    check(null, longPercentRun, null, 'ESCAPEはNULL');
    check(null, longPercentRun, '!!', 'UTF-16で1文字');
    check('a'.repeat(258), '%_'.repeat(258), undefined, '照合深度');
  } finally {
    db.close();
  }
});
test('LIKE checks escape NULL/width before receiver NULL, but sequences only when reached', () => {
  expect(() => sqlNativeLike(null, null, null)).toThrow('NULL');
  expect(() => sqlNativeLike(null, null, '🙂')).toThrow('UTF-16で1文字');
  expect(() => sqlNativeLike('abc', 'a#q', '#')).toThrow('シーケンス');
  expect(() => sqlNativeLike('a', '!a', '!')).toThrow('シーケンス');
  expect(() => sqlNativeLike('a', 'a', '!!')).toThrow('UTF-16で1文字');
  const db = openDatabase(':memory:');
  try {
    expect(() =>
      db
        .prepare('SELECT xtea_sql_like(?,?,1,?)')
        .get(sqlNativeTextBytes('a'), sqlNativeTextBytes('!a'), sqlNativeTextBytes('!')),
    ).toThrow('シーケンス');
    expect(() =>
      db.prepare('SELECT xtea_sql_like(NULL,NULL,1,?)').get(sqlNativeTextBytes('!!')),
    ).toThrow('UTF-16で1文字');
    expect(db.prepare('SELECT xtea_sql_like(NULL,NULL,0,NULL) AS v').get()!.v).toBeNull();
  } finally {
    db.close();
  }
  expect(() => sqlNativeLike('azx', '%z#q', '#')).toThrow('シーケンス');
  expect(() => sqlNativeLike('a', '%#q', '#')).toThrow('シーケンス');
  expect(() => sqlNativeLike('a', '%', '%')).toThrow('シーケンス');
});
test('finite SYSFUN methods preserve return family, signed zero, operation order and NULL', () => {
  expect(sqlNativeSysfun('PI', [])).toBe('3.141592653589793');
  expect(sqlNativeSysfun('SIGN', ['-0.0'])).toBe('0');
  expect(sqlNativeSysfun('SIGN', ['-2.1'])).toBe('-1');
  expect(sqlNativeSysfun('CEILING', ['-0.1'])).toBe('0.0');
  expect(sqlNativeSysfun('FLOOR', ['2.9'])).toBe('2.0');
  expect(sqlNativeSysfun('RADIANS', ['180'])).toBe('3.141592653589793');
  expect(sqlNativeSysfun('DEGREES', ['3.141592653589793'])).toBe('180.0');
  expect(sqlNativeSysfun('RADIANS', ['5.0e-324'])).toBe('0.0');
  expect(sqlNativeSysfun('SIGN', [null])).toBeNull();
  expect(() => sqlNativeSysfun('DEGREES', ['1.7976931348623157e308'])).toThrow('範囲外');
});
test('new native callbacks decode UTF-16 blobs and retain eager operands', () => {
  const db = openDatabase(':memory:');
  try {
    let observed = 0;
    db.function('fixture_like_observe', () => {
      observed++;
      return sqlNativeTextBytes('xy');
    });
    expect(() =>
      db.prepare('SELECT xtea_sql_like(NULL,NULL,1,fixture_like_observe())').get(),
    ).toThrow('UTF-16で1文字');
    expect(observed).toBe(1);
    expect(
      db
        .prepare('SELECT xtea_sql_like(?, ?, 0, NULL) AS v')
        .get(sqlNativeTextBytes('🙂'), sqlNativeTextBytes('__'))!.v,
    ).toBe(1);
    expect(db.prepare("SELECT xtea_sql_sysfun('CEILING','-0.1') AS v").get()!.v).toBe('0.0');
    expect(
      sqlNativeText(
        db
          .prepare("SELECT xtea_sql_character('CLOB',2147483647,0,?) AS v")
          .get(sqlNativeTextBytes('🙂'))!.v,
      ),
    ).toBe('🙂');
  } finally {
    db.close();
  }
});

test('binary CAST/concat/length use raw bytes, 0x20 padding and source truncation, never UTF-16', () => {
  const input = Uint8Array.of(0xff, 0, 0x81);
  expect(sqlNativeBinaryCast(input, 'CHAR FOR BIT DATA', 5)).toEqual(
    Uint8Array.of(0xff, 0, 0x81, 32, 32),
  );
  expect(sqlNativeBinaryCast(input, 'VARCHAR FOR BIT DATA', 5)).toEqual(input);
  expect(sqlNativeBinaryCast(input, 'VARCHAR FOR BIT DATA', 1)).toEqual(Uint8Array.of(0xff));
  expect(sqlNativeBinaryCast(input, 'CHAR FOR BIT DATA', 1)).toEqual(Uint8Array.of(0xff));
  expect(sqlNativeBinaryCast(new Uint8Array(), 'CHAR FOR BIT DATA', 2)).toEqual(
    Uint8Array.of(32, 32),
  );
  expect(sqlNativeBinaryConcat(Uint8Array.of(0xff), Uint8Array.of(0x81))).toEqual(
    Uint8Array.of(0xff, 0x81),
  );
  expect(sqlNativeBinaryConcat(null, input)).toBeNull();
  expect(sqlNativeBinaryLength(input)).toBe('3');
  expect(sqlNativeBinaryLength(null)).toBeNull();
  expect(sqlNativeBinaryCast(null, 'CHAR FOR BIT DATA', 2)).toBeNull();
  expect(input).toEqual(Uint8Array.of(0xff, 0, 0x81));
  const copied = sqlNativeBinaryCast(input, 'VARCHAR FOR BIT DATA', 5)!;
  copied[0] = 0;
  expect(input[0]).toBe(0xff);
  expect(() => sqlNativeBinaryCast(input, 'CHAR', 2)).toThrow('型/幅');
  expect(() => sqlNativeBinaryCast(null, 'CHAR FOR BIT DATA', 255)).toThrow('型/幅');
  const db = openDatabase(':memory:');
  try {
    bindSqlNativeFunctions(db);
    expect(
      db.prepare("SELECT hex(xtea_sql_binary_cast('CHAR FOR BIT DATA',5,?)) AS v").get(input)!.v,
    ).toBe('FF00812020');
    expect(db.prepare("SELECT hex(xtea_sql_binary_concat(X'ff',X'81')) AS v").get()!.v).toBe(
      'FF81',
    );
    expect(db.prepare("SELECT xtea_sql_binary_length(X'ff0081') AS v").get()!.v).toBe('3');
    expect(db.prepare('SELECT xtea_sql_binary_length(NULL) AS v').get()!.v).toBeNull();
    expect(() =>
      db.prepare("SELECT xtea_sql_binary_cast('CHAR FOR BIT DATA',2,'a')").get(),
    ).toThrow('bytes');
  } finally {
    db.close();
  }
});

test.each([
  ['ff20', 'ff', 0],
  ['ff', 'ff2020', 0],
  ['', '2020', 0],
  ['00', 'ff', -255],
  ['ff', '00', 255],
  ['ff00', 'ff', 1],
  ['ff', 'ff09', -1],
  ['ff202000', 'ff', 1],
  [null, 'ff', null],
  ['ff', null, null],
  [null, null, null],
] as const)('SQLBinary raw byte compare %s/%s', (left, right, expected) => {
  const bytes = (value: string | null) => (value === null ? null : Buffer.from(value, 'hex'));
  expect(sqlNativeCompareBinary(bytes(left), bytes(right))).toBe(expected);
  const db = openDatabase(':memory:');
  try {
    expect(
      db.prepare('SELECT xtea_sql_binary_compare(?,?) AS v').get(bytes(left), bytes(right))!.v,
    ).toBe(expected);
  } finally {
    db.close();
  }
});
test('COALESCE binary normalizer pads only fixed results, enforces setWidth(true) and leaves arguments eager', () => {
  const input = Uint8Array.of(0xff);
  expect(sqlNativeBinaryCast(input, 'CHAR FOR BIT DATA', 3, true)).toEqual(
    Uint8Array.of(255, 32, 32),
  );
  expect(sqlNativeBinaryCast(input, 'VARCHAR FOR BIT DATA', 3, true)).toEqual(input);
  expect(sqlNativeBinaryCast(Uint8Array.of(255, 32), 'CHAR FOR BIT DATA', 1, true)).toEqual(input);
  expect(() => sqlNativeBinaryCast(Uint8Array.of(255, 0), 'CHAR FOR BIT DATA', 1, true)).toThrow(
    '非pad',
  );
  expect(sqlNativeBinaryCast(new Uint8Array(), 'VARCHAR FOR BIT DATA', 0, true)).toEqual(
    new Uint8Array(),
  );
  expect(input).toEqual(Uint8Array.of(255));
  const db = openDatabase(':memory:');
  try {
    expect(
      db
        .prepare(
          "SELECT hex(xtea_sql_binary_normalize('CHAR FOR BIT DATA',3,xtea_sql_coalesce(X'ff',X'ff2020'))) AS v",
        )
        .get()!.v,
    ).toBe('FF2020');
    expect(
      db
        .prepare(
          "SELECT hex(xtea_sql_binary_normalize('VARCHAR FOR BIT DATA',3,xtea_sql_coalesce(X'ff',X'ff2020'))) AS v",
        )
        .get()!.v,
    ).toBe('FF');
    expect(
      db.prepare("SELECT xtea_sql_binary_normalize('CHAR FOR BIT DATA',3,NULL) AS v").get()!.v,
    ).toBeNull();
    db.function('binary_error', () => {
      throw new Error('eager binary argument');
    });
    expect(() =>
      db
        .prepare(
          "SELECT xtea_sql_binary_normalize('CHAR FOR BIT DATA',3,xtea_sql_coalesce(X'ff',binary_error()))",
        )
        .get(),
    ).toThrow('eager binary argument');
  } finally {
    db.close();
  }
});

test('fdlibm EXP matches exact binary64 facts, including cases not equal to host exp', () => {
  const fromBits = (hex: string) => Buffer.from(hex, 'hex').readDoubleBE();
  const toBits = (value: number) => {
    const bytes = Buffer.alloc(8);
    bytes.writeDoubleBE(value);
    return bytes.toString('hex');
  };
  // Mathematical output facts documented by OpenJDK StrictMath ExpTests;
  // our algorithm/notice comes from permissive Netlib e_exp.c, not Java code.
  for (const [input, expected] of [
    ['3ff0000000000000', '4005bf0a8b14576a'],
    ['40862e42fefa39ef', '7fefffffffffff2a'],
    ['40862e42fefa39f0', '7ff0000000000000'],
    ['c0874910d52d3051', '0000000000000001'],
    ['c0874910d52d3052', '0000000000000000'],
    ['4072e8f20cf3cbe7', '5b36a2a59cc78bf8'],
    ['c0849f33ad2c1c58', '046f3ccc815431b6'],
    ['404fce66609f7428', '45ab59724cb0bc4c'],
  ])
    expect(toBits(sqlNativeExp(fromBits(input!)))).toBe(expected);
  expect(sqlNativeExp(0.34657359027997275)).toBe(1.4142135623730951);
  expect(sqlNativeExp(1.0397207708399183)).toBe(2.828427124746191);
  expect(sqlNativeExp(0)).toBe(1);
  expect(sqlNativeExp(-0)).toBe(1);
  expect(sqlNativeExp(-Infinity)).toBe(0);
  expect(Number.isNaN(sqlNativeExp(NaN))).toBe(true);
  expect(sqlNativeSysfun('EXP', ['1'])).toBe('2.7182818284590455');
  expect(sqlNativeSysfun('EXP', ['-1000'])).toBe('0.0');
  expect(sqlNativeSysfun('EXP', [null])).toBeNull();
  expect(() => sqlNativeSysfun('EXP', ['1000'])).toThrow('DOUBLE結果');
});

test('fdlibm natural logarithm retains source binary64 worst-case values and SQL domain errors', () => {
  const hex = (text: string) => {
    const m = /^(-?)0x([\da-f]+)\.([\da-f]+)p([+-]?\d+)$/.exec(text)!;
    return (
      (m[1] ? -1 : 1) *
      (parseInt(m[2]!, 16) + parseInt(m[3]!, 16) / 16 ** m[3]!.length) *
      2 ** Number(m[4])
    );
  };
  // Mathematical golden facts: OpenJDK StrictMath LogTests, not Java code.
  for (const [input, expected] of [
    ['0x1.000000089cd6fp-43', '-0x1.dce2a0697a102p4'],
    ['0x1.0000000830698p182', '0x1.f89c7428dd67ap6'],
    ['0x1.0000000744b3ap632', '0x1.b611ab2bd53cep8'],
    ['0x1.000000037d81fp766', '0x1.0979b1dbc4a42p9'],
    ['0x1.000000024028p991', '0x1.577455642bb92p9'],
    ['0x1.0ffea3878db6bp+0', '0x1.f07a0cca521fp-5'],
    ['0x1.490af72a25a81p-1', '-0x1.c4bf7ae48f078p-2'],
    ['0x1.69e7aa6da2df5p-1', '-0x1.634508c9adfp-2'],
  ])
    expect(sqlNativeLog(hex(input!))).toBe(hex(expected!));
  expect(sqlNativeLog(1)).toBe(0);
  expect(sqlNativeLog(Number.MIN_VALUE)).toBe(-744.4400719213812);
  expect(sqlNativeLog(Infinity)).toBe(Infinity);
  expect(sqlNativeLog(0)).toBe(-Infinity);
  expect(sqlNativeLog(-0)).toBe(-Infinity);
  expect(Number.isNaN(sqlNativeLog(-1))).toBe(true);
  expect(Number.isNaN(sqlNativeLog(NaN))).toBe(true);
  expect(sqlNativeSysfun('LN', ['1'])).toBe('0.0');
  expect(sqlNativeSysfun('LOG', [null])).toBeNull();
  expect(() => sqlNativeSysfun('LOG', ['0'])).toThrow('DOUBLE結果');
  expect(() => sqlNativeSysfun('LN', ['-1'])).toThrow('DOUBLE結果');
});

test('seeded SYSFUN RAND uses the specified Java generator without shared state', () => {
  expect(sqlNativeSysfun('RAND', ['0'])).toBe('0.730967787376657');
  expect(sqlNativeSysfun('RAND', ['1'])).toBe('0.7308781907032909');
  expect(sqlNativeSysfun('RAND', ['-1'])).toBe('0.26894263088050496');
  expect(sqlNativeSysfun('RAND', ['0'])).toBe('0.730967787376657');
  expect(sqlNativeSysfun('RAND', [null])).toBeNull();
  expect(() => sqlNativeSysfun('RAND', ['2147483648'])).toThrow('INTEGER');
  expect(sqlNativeInt('2147483648', true)).toBe(2147483647);
  expect(sqlNativeInt('-2147483649', true)).toBe(-2147483648);
  expect(() => sqlNativeInt('2147483648.000001', true)).toThrow('INTEGER');
  expect(() => sqlNativeInt('2147483648', false)).toThrow('INTEGER');
});

test('shared BOOLEAN setter and nonliteral datetime CASTs use source conversions', () => {
  expect(sqlNativeBoolean(' true ')).toBe(true);
  expect(sqlNativeBoolean('FALSE')).toBe(false);
  expect(sqlNativeBoolean('UNKNOWN')).toBeNull();
  expect(sqlNativeBoolean(null)).toBeNull();
  expect(() => sqlNativeBoolean('0')).toThrow('BOOLEAN CAST'); // not JDBC getBoolean
  expect(sqlNativeTemporal('TIME', 'cast-string', false, '24:00:00')).toBe('00:00:00');
  expect(sqlNativeTemporal('DATE', 'cast-string', false, '1582-10-10')).toBe('1582-10-20');
  expect(sqlNativeTemporal('DATE', 'string', false, '1582-10-10')).toBe('1582-10-10');
  expect(() => sqlNativeTemporal('TIMESTAMP', 'cast-string', false, '2028-02-29 24:00:00')).toThrow(
    'JDBC Calendar/profile',
  );
  const db = openDatabase(':memory:');
  try {
    expect(
      db.prepare('SELECT xtea_sql_boolean(?) AS v').get(sqlNativeTextBytes('unknown'))!.v,
    ).toBeNull();
    expect(db.prepare('SELECT xtea_sql_boolean(?) AS v').get(sqlNativeTextBytes('true'))!.v).toBe(
      1,
    );
  } finally {
    db.close();
  }
});

test('shared numeric casts/ranges have no SQLite REAL coercion', () => {
  const double: SqlNativeNumberType = { family: 'double', precision: 15, scale: 0 };
  expect(() => sqlNativeNumber('/', double, ['1.0', '0.0'])).toThrow('ゼロ除算');
  expect(() => sqlNativeNumber('/', double, ['1.0e-300', '1.0e300'])).toThrow('範囲外');
  expect(() => sqlNativeNumber('*', double, ['1.0e-300', '1.0e-300'])).toThrow('範囲外');
  expect(sqlNativeNumber('-', double, ['1.0', '1.0'])).toBe('0.0');
  expect(sqlNativeNumber('/', double, [null, '0.0'])).toBeNull();
  expect(sqlNativeNumberCast('9007199254740993', { ...decimal, precision: 31 })).toBe(
    '9007199254740993',
  );
  expect(sqlNativeNumberCast(' .5 ', { ...decimal, scale: 2 })).toBe('0.50');
  expect(() => sqlNativeNumberCast('2.9', integer, true)).toThrow('文字変換');
  expect(() =>
    sqlNativeNumber('/', { ...integer, bits: 16, precision: 5 }, ['-32768', '-1']),
  ).toThrow('範囲外');
  expect(() => sqlNativeNumber('/', integer, ['1', '0'])).toThrow('ゼロ除算');
});
test('UTF-16 helpers preserve split/rejoined surrogates and source NULL/range order', () => {
  const high = sqlNativeSubstring('🙂', '1', '1', 2)!,
    low = sqlNativeSubstring('🙂', '2', '1', 2)!;
  expect(high.length).toBe(1);
  expect(sqlNativeText(sqlNativeTextBytes(high))).toBe(high);
  expect(high + low).toBe('🙂');
  expect(sqlNativeLocate('x', '🙂x', '1')).toBe(3);
  expect(sqlNativeSubstring(null, '2147483648', '1', 10)).toBeNull();
  expect(sqlNativeLocate(null, 'x', '0')).toBeNull();
  expect(() => sqlNativeLocate(null, 'x', '2147483648')).toThrow('INTEGER');
  expect(() => sqlNativeTrim(null, 'xy', 'BOTH')).toThrow('TRIM文字');
  expect(sqlNativeTrim('xxdatexx', 'x', 'BOTH')).toBe('date');
});
test('registered callbacks evaluate every operand before NULL, with eager COALESCE', () => {
  const db = openDatabase(':memory:');
  try {
    bindSqlNativeFunctions(db); // idempotent, does not replace the connection.
    let calls = 0;
    db.function('fixture_observe', () => {
      calls++;
      return '2';
    });
    const type = JSON.stringify(integer);
    expect(
      db.prepare("SELECT xtea_sql_number('+',?,NULL,fixture_observe()) AS v").get(type)!.v,
    ).toBeNull();
    expect(calls).toBe(1);
    expect(db.prepare("SELECT xtea_sql_coalesce('first',fixture_observe()) AS v").get()!.v).toBe(
      'first',
    );
    expect(calls).toBe(2);
    db.function('fixture_fail', () => {
      throw new Error('fixture eager failure');
    });
    expect(() => db.prepare("SELECT xtea_sql_trim(fixture_fail(),NULL,'BOTH')").get()).toThrow(
      'fixture eager failure',
    );
    expect(() => db.prepare("SELECT xtea_sql_coalesce('first',fixture_fail())").get()).toThrow(
      'fixture eager failure',
    );
    const bytes = sqlNativeTextBytes('🙂');
    const row = db
      .prepare(
        "SELECT xtea_sql_concat(xtea_sql_substring(?,'1','1',2,0),xtea_sql_substring(?,'2','1',2,0)) AS v",
      )
      .get(bytes, bytes)!;
    expect(sqlNativeText(row.v)).toBe('🙂');
  } finally {
    db.close();
  }
});
test('registered cached NULLIF returns the original numeric, character and binary value after eager operands', () => {
  const db = openDatabase(':memory:');
  try {
    for (const [kind, left, right, expected] of [
      ['double', '2', '1', '2'],
      ['double', '2', '2', null],
      ['decimal', null, '2', null],
      ['string', sqlNativeTextBytes('a\t'), sqlNativeTextBytes('a'), sqlNativeTextBytes('a\t')],
      ['string', sqlNativeTextBytes('a'), sqlNativeTextBytes('a '), null],
      ['binary', Buffer.from([255, 0]), Buffer.from([255]), Buffer.from([255, 0])],
      ['binary', Buffer.from([255]), Buffer.from([255, 32]), null],
      ['binary', Buffer.from([255]), null, Buffer.from([255])],
    ] as const) {
      const calls: string[] = [];
      db.function('order_left', () => {
        calls.push('left');
        return left;
      });
      db.function('order_right', () => {
        calls.push('right');
        return right;
      });
      const value = db
        .prepare('SELECT xtea_sql_nullif(?,order_left(),order_right()) AS v')
        .get(kind)!.v;
      expect(value instanceof Uint8Array ? Buffer.from(value) : value).toEqual(expected);
      expect(calls).toEqual(['left', 'right']);
    }
    db.function('order_right', () => {
      throw new Error('eager right under NULL left');
    });
    expect(() => db.prepare("SELECT xtea_sql_nullif('decimal',NULL,order_right())").get()).toThrow(
      'eager right',
    );
  } finally {
    db.close();
  }
});
test('COALESCE receiver is evaluated after the argument array and cannot change its selected raw value', () => {
  const db = openDatabase(':memory:');
  try {
    const calls: string[] = [];
    db.function('order_value', (tag) => {
      calls.push(String(tag));
      return tag === 'receiver' ? Buffer.from([0]) : Buffer.from([255, 0]);
    });
    const value = db
      .prepare(
        "SELECT xtea_sql_coalesce_receiver(order_value('first'),order_value('second'),order_value('receiver')) AS v",
      )
      .get()!.v;
    expect(Buffer.from(value as Uint8Array)).toEqual(Buffer.from([255, 0]));
    expect(calls).toEqual(['first', 'second', 'receiver']);
    db.function('order_value', (tag) => {
      calls.push(String(tag));
      throw new Error(String(tag));
    });
    expect(() =>
      db
        .prepare(
          "SELECT xtea_sql_coalesce_receiver(X'ff',order_value('array error'),order_value('receiver error'))",
        )
        .get(),
    ).toThrow('array error');
    expect(calls.at(-1)).toBe('array error');
    expect(() =>
      db
        .prepare("SELECT xtea_sql_coalesce_receiver(X'ff',NULL,order_value('receiver error'))")
        .get(),
    ).toThrow('receiver error');
  } finally {
    db.close();
  }
});
test('BOOLEAN text and temporal callbacks consume a value once, preserving NULL/gap/hour-24 behavior', () => {
  const db = openDatabase(':memory:');
  try {
    let calls = 0;
    db.function('order_value', () => {
      calls++;
      return 1;
    });
    expect(db.prepare('SELECT xtea_sql_boolean_text(order_value()) AS v').get()!.v).toBe('true');
    expect(calls).toBe(1);
    expect(db.prepare('SELECT xtea_sql_boolean_text(NULL) AS v').get()!.v).toBeNull();
    expect(db.prepare('SELECT xtea_sql_boolean_text(0) AS v').get()!.v).toBe('false');
    expect(
      db.prepare("SELECT xtea_sql_timestamp_part('DATE','string','1582-10-05') AS v").get()!.v,
    ).toBe('1582-10-15');
    expect(
      db
        .prepare("SELECT xtea_sql_timestamp_part('TIME','TIMESTAMP','2028-02-29 24:00:00') AS v")
        .get()!.v,
    ).toBe('00:00:00');
  } finally {
    db.close();
  }
});
test('new/read-only/reopened connections register stateless adapters without project/session state', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-native-functions-'));
  const file = join(root, 'data.sqlite3');
  try {
    let db = openDatabase(file);
    db.function('current_date', () => '2028-02-29');
    db.exec(
      "CREATE TABLE t(id TEXT,v TEXT DEFAULT(xtea_sql_temporal('DATE','number',0,xtea_sql_extract('MONTH','DATE',CURRENT_DATE)))) STRICT; INSERT INTO t(id) VALUES('old')",
    );
    db.close();
    const read = openDatabase(file, true);
    expect(read.prepare("SELECT xtea_sql_extract('DAY','DATE','1582-10-10') AS v").get()!.v).toBe(
      '10',
    );
    read.close();
    db = openDatabase(file);
    db.function('current_date', () => '2030-03-01');
    db.exec("INSERT INTO t(id) VALUES('new')");
    expect(db.prepare('SELECT v FROM t ORDER BY id').all()).toEqual([
      { v: '1970-01-03' },
      { v: '1970-01-02' },
    ]);
    db.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
