import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase } from './sqlite';
import { runBoundedOperatorRead } from './application-operator-isolate';
import {
  sqlNativeTimestampAdd as add,
  sqlNativeTimestampDiff as diff,
  sqlNativeTimestampValue as value,
  sqlNativeTimestampCarrier as carrier,
  sqlNativeUtcCalendar as utc,
  type SqlNativeTimestampInterval as Interval,
  type SqlNativeCalendarProfile as Profile,
} from './sql-native-functions';
const stamp = (text: string) => value('TIMESTAMP', text, '2028-02-29')!;
const profiles: Profile[] = [
  utc,
  { kind: 'fixed-offset', offsetMilliseconds: 9 * 3600000 },
  { kind: 'fixed-offset', offsetMilliseconds: -7 * 3600000 },
  { kind: 'fixed-offset', offsetMilliseconds: 19800000 },
];
for (const profile of profiles) {
  test.each([
    ['FRAC_SECOND', '1000000000', '2028-02-29 23:59:59', '2028-03-01 00:00:00'],
    ['SECOND', '1', '2028-02-29 23:59:59.25', '2028-03-01 00:00:00.25'],
    ['MINUTE', '1', '2028-02-29 23:59:00', '2028-03-01 00:00:00'],
    ['HOUR', '1', '2028-02-29 23:00:00', '2028-03-01 00:00:00'],
    ['DAY', '1', '2028-02-29 00:00:00', '2028-03-01 00:00:00'],
    ['WEEK', '1', '2028-02-29 00:00:00', '2028-03-07 00:00:00'],
    ['MONTH', '1', '2028-01-31 00:00:00', '2028-02-29 00:00:00'],
    ['QUARTER', '1', '2027-11-30 00:00:00', '2028-02-29 00:00:00'],
    ['YEAR', '1', '2028-02-29 00:00:00', '2029-02-28 00:00:00'],
  ] as const)(
    `ADD fixed profile ${profile.offsetMilliseconds}: %s`,
    (interval, count, input, expected) => {
      const original = stamp(input),
        snapshot = { ...original };
      expect(carrier(add(interval, count, original, profile))).toBe(expected);
      expect(original).toEqual(snapshot);
      const db = openDatabase(':memory:');
      try {
        expect(
          db
            .prepare(
              "SELECT xtea_sql_timestamp_carrier(xtea_sql_timestamp_add(?,?,xtea_sql_timestamp_dvd('TIMESTAMP',?,'2028-02-29','receiver'),?)) AS v",
            )
            .get(interval, count, input, JSON.stringify(profile))!.v,
        ).toBe(expected);
      } finally {
        db.close();
      }
    },
  );
  test.each([
    ['FRAC_SECOND', '39495845000000006'],
    ['SECOND', '39495845'],
    ['MINUTE', '658264'],
    ['HOUR', '10971'],
    ['DAY', '457'],
    ['WEEK', '65'],
    ['MONTH', '15'],
    ['QUARTER', '5'],
    ['YEAR', '1'],
  ] as const)(`DIFF fixed profile ${profile.offsetMilliseconds}: %s`, (interval, expected) => {
    const start = stamp('2028-01-01 00:00:00'),
      end = stamp('2029-04-02 03:04:05.000000006');
    expect(diff(interval, start, end, profile)).toBe(expected);
    expect(diff(interval, end, start, profile)).toBe('-' + expected);
    const db = openDatabase(':memory:');
    try {
      expect(
        db
          .prepare('SELECT xtea_sql_timestamp_diff(?,?,?,?) AS v')
          .get(interval, JSON.stringify(start), JSON.stringify(end), JSON.stringify(profile))!.v,
      ).toBe(expected);
    } finally {
      db.close();
    }
  });
}
test('registered typed-DVD ABI preserves edge nanos, NULL TIME receiver and metadata failures', () => {
  const db = openDatabase(':memory:');
  const profile = JSON.stringify(utc),
    input = JSON.stringify(stamp('2028-01-01 12:00:00'));
  try {
    const edge = String(
      db
        .prepare("SELECT xtea_sql_timestamp_add('FRAC_SECOND','-1000000000',?,?) AS v")
        .get(input, profile)!.v,
    );
    expect(db.prepare("SELECT xtea_sql_timestamp_field('SECOND',?) AS v").get(edge)!.v).toBe(
      '59.0',
    );
    expect(() => db.prepare('SELECT xtea_sql_timestamp_carrier(?) AS v').get(edge)).toThrow(
      'DVD-aware',
    );
    expect(
      db
        .prepare(
          "SELECT xtea_sql_timestamp_carrier(xtea_sql_timestamp_add('FRAC_SECOND','0',?,?)) AS v",
        )
        .get(edge, profile)!.v,
    ).toBe('2028-01-01 11:59:59');
    const nullTime = String(
      db.prepare("SELECT xtea_sql_timestamp_dvd('TIME',NULL,'2028-02-29','receiver') AS v").get()!
        .v,
    );
    expect(db.prepare("SELECT xtea_sql_timestamp_field('HOUR',?) AS v").get(nullTime)!.v).toBe(
      '255',
    );
    expect(
      db
        .prepare("SELECT xtea_sql_timestamp_carrier(xtea_sql_timestamp_add('SECOND','0',?,?)) AS v")
        .get(nullTime, profile)!.v,
    ).toBe('2028-03-10 19:19:15');
    expect(
      db
        .prepare("SELECT xtea_sql_timestamp_add('DAY',9223372036854775807,NULL,?) AS v")
        .get(profile)!.v,
    ).toBeNull();
    expect(() =>
      db.prepare("SELECT xtea_sql_timestamp_add('DAY',X'3100',?,?)").get(input, profile),
    ).toThrow('TEXT metadata');
    expect(() =>
      db.prepare("SELECT xtea_sql_timestamp_add('DAY','1',?,?)").get('{"encodedDate":1}', profile),
    ).toThrow('encoded timestamp');
    expect(() =>
      db
        .prepare("SELECT xtea_sql_timestamp_add('DAY','1',?,?)")
        .get(input, JSON.stringify({ kind: 'named-zone', zone: 'UTC' })),
    ).toThrow('profile');
  } finally {
    db.close();
  }
});
test('internal catalog defaults stay dynamic through add-copy, reopen/read-only and invalid INSERT rollback', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-calendar-abi-')),
    path = join(root, 'data.sqlite3');
  let db = openDatabase(path);
  const expression =
    "xtea_sql_timestamp_carrier(xtea_sql_timestamp_add('DAY','1',xtea_sql_timestamp_dvd('DATE',current_date,current_date,'receiver'),'" +
    JSON.stringify(utc) +
    "'))";
  try {
    db.function('current_date', () => '2028-02-29');
    db.exec(
      'CREATE TABLE T(ID TEXT PRIMARY KEY,V TEXT DEFAULT (' +
        expression +
        ")); INSERT INTO T(ID) VALUES('old')",
    );
    expect(db.prepare('SELECT V FROM T').get()!.V).toBe('2028-03-01 00:00:00');
    db.exec(
      'CREATE TABLE COPY(ID TEXT PRIMARY KEY,V TEXT DEFAULT (' +
        expression +
        '),ADDED TEXT DEFAULT (' +
        expression +
        ')); INSERT INTO COPY(ID,V) SELECT ID,V FROM T; DROP TABLE T; ALTER TABLE COPY RENAME TO T',
    );
    db.close();
    db = openDatabase(path);
    db.function('current_date', () => '2030-03-01');
    db.exec("INSERT INTO T(ID) VALUES('new')");
    expect(db.prepare('SELECT V,ADDED FROM T WHERE ID=?').get('old')).toEqual({
      V: '2028-03-01 00:00:00',
      ADDED: '2028-03-01 00:00:00',
    });
    expect(db.prepare('SELECT V,ADDED FROM T WHERE ID=?').get('new')).toEqual({
      V: '2030-03-02 00:00:00',
      ADDED: '2030-03-02 00:00:00',
    });
    db.exec(
      "CREATE TABLE BAD(ID TEXT,V TEXT DEFAULT (xtea_sql_timestamp_carrier(xtea_sql_timestamp_add('DAY','1',xtea_sql_timestamp_dvd('DATE',current_date,current_date,'receiver'),'{\"kind\":\"named-zone\",\"zone\":\"UTC\"}'))))",
    );
    const snapshot = () => ({
      schema: db.prepare('SELECT * FROM sqlite_schema ORDER BY type,name').all(),
      rows: db.prepare('SELECT * FROM T ORDER BY ID').all(),
      bad: db.prepare('SELECT * FROM BAD').all(),
    });
    const before = snapshot();
    expect(() => db.exec("INSERT INTO BAD(ID) VALUES('invalid')")).toThrow('profile');
    expect(snapshot()).toEqual(before);
    db.close();
    db = openDatabase(path, true);
    expect(
      db
        .prepare(
          "SELECT xtea_sql_timestamp_field('YEAR',xtea_sql_timestamp_add('DAY','1',xtea_sql_timestamp_dvd('DATE','2030-03-01','2030-03-01','receiver'),?)) AS v",
        )
        .get(JSON.stringify(utc))!.v,
    ).toBe('2030');
  } finally {
    if (db.isOpen) db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('calendar catalog ABI reaches main and both real SQL children with source-derived interval results', async () => {
  const { __sqliteHelperTest: helper } = await import('./sqlite-helper');
  helper.reset();
  const db = openDatabase(':memory:');
  db.exec(
    "CREATE TABLE CAL(ID INTEGER PRIMARY KEY,V TEXT);INSERT INTO CAL VALUES(1,'2028-01-31 00:00:00'),(2,'2028-01-30 00:00:00')",
  );
  const before = db.prepare('SELECT * FROM CAL ORDER BY ID').all();
  const profile = JSON.stringify(utc);
  const cases: [string, (string | number)[], string[]][] = [
    ...(
      [
        ['FRAC_SECOND', '2028-01-31 00:00:00.000000001', ['1']],
        ['SECOND', '2028-01-31 00:00:01', ['1']],
        ['MINUTE', '2028-01-31 00:01:00', ['1']],
        ['HOUR', '2028-01-31 01:00:00', ['1']],
        ['DAY', '2028-02-01 00:00:00', ['1']],
        ['WEEK', '2028-02-07 00:00:00', ['1']],
        ['MONTH', '2028-02-29 00:00:00', ['1', '2']],
        ['QUARTER', '2028-04-30 00:00:00', ['1', '2']],
        ['YEAR', '2029-01-31 00:00:00', ['1']],
      ] as const
    ).map(
      ([interval, expected, ids]) =>
        [
          "xtea_sql_timestamp_carrier(xtea_sql_timestamp_add(?,'1',xtea_sql_timestamp_dvd('TIMESTAMP',V,'2028-02-29','receiver'),?))=?",
          [interval, profile, expected],
          [...ids],
        ] as [string, string[], string[]],
    ),
    ...(
      [
        ['FRAC_SECOND', '39495845000000006'],
        ['SECOND', '39495845'],
        ['MINUTE', '658264'],
        ['HOUR', '10971'],
        ['DAY', '457'],
        ['WEEK', '65'],
        ['MONTH', '15'],
        ['QUARTER', '5'],
        ['YEAR', '1'],
      ] as const
    ).map(
      ([interval, expected]) =>
        [
          "xtea_sql_timestamp_diff(?,xtea_sql_timestamp_dvd('TIMESTAMP','2028-01-01 00:00:00','2028-02-29','operand'),xtea_sql_timestamp_dvd('TIMESTAMP','2029-04-02 03:04:05.000000006','2028-02-29','operand'),?)=?",
          [interval, profile, expected],
          ['1', '2'],
        ] as [string, string[], string[]],
    ),
  ];
  try {
    for (const [condition, parameters, ids] of cases) {
      const sql = 'SELECT ID FROM CAL WHERE ' + condition + ' ORDER BY ID';
      const expected = ids.map((ID) => ({ ID }));
      expect(
        db
          .prepare(sql)
          .all(...parameters)
          .map((row) => ({ ID: String(row.ID) })),
      ).toEqual(expected);
      const counts = helper.counts();
      expect(runBoundedOperatorRead(db, sql, parameters)).toEqual(expected);
      expect(helper.counts().fallbacks).toBe(counts.fallbacks);
      helper.fallbackOnce();
      expect(runBoundedOperatorRead(db, sql, parameters)).toEqual(expected);
      expect(helper.counts().fallbacks).toBe(counts.fallbacks + 1);
    }
    expect(db.prepare('SELECT * FROM CAL ORDER BY ID').all()).toEqual(before);
  } finally {
    helper.reset();
    db.close();
  }
});

test('NULL before count.getInt and profile; reached range/type failures are distinct', () => {
  const unsupported = { kind: 'named-zone', zone: 'not-an-adapter' } as unknown as Profile;
  expect(add('DAY', '999999999999999999', null, unsupported)).toBeNull();
  expect(add('DAY', null, stamp('2028-01-01 00:00:00'), unsupported)).toBeNull();
  expect(diff('DAY', null, stamp('2028-01-01 00:00:00'), unsupported)).toBeNull();
  expect(() => add('DAY', '2147483648', stamp('2028-01-01 00:00:00'), unsupported)).toThrow(
    'getInt',
  );
  expect(() => add('DAY', '1.0', stamp('2028-01-01 00:00:00'), utc)).toThrow('integral');
  expect(() => add('DAY', '1', stamp('2028-01-01 00:00:00'), unsupported)).toThrow('profile');
  expect(() => add('BAD' as Interval, '1', stamp('2028-01-01 00:00:00'), utc)).toThrow('interval');
  expect(() =>
    diff('BAD' as Interval, stamp('2028-01-01 00:00:00'), stamp('2028-01-02 00:00:00'), utc),
  ).toThrow('interval');
});
test('source int-before-long sum, exact negative-billion intermediate and later cleanup', () => {
  const input = stamp('2028-01-01 12:00:00.999999999');
  expect(carrier(add('FRAC_SECOND', '2147483647', input, utc))).toBe(
    '2028-01-01 11:59:58.85251635',
  );
  const edge = add('FRAC_SECOND', '-1000000000', stamp('2028-01-01 12:00:00'), utc)!;
  expect(edge).toEqual({ ...stamp('2028-01-01 11:59:58'), nanos: 1000000000 });
  expect(() => carrier(edge)).toThrow('DVD-aware');
  expect(carrier(add('FRAC_SECOND', '0', edge, utc))).toBe('2028-01-01 11:59:59');
});
test('FRAC fast path preserves encoded 24/gap and never needs a Calendar profile', () => {
  const unsupported = { kind: 'named-zone' } as unknown as Profile;
  const input = stamp('1582-10-10 24:00:00');
  expect(add('FRAC_SECOND', '1', input, unsupported)).toEqual({ ...input, nanos: 1 });
  expect(carrier(add('SECOND', '0', input, utc))).toBe('1582-10-21 00:00:00');
  expect(carrier(add('FRAC_SECOND', '1000000000', input, utc))).toBe('1582-10-21 00:00:01');
});
test('hybrid cutover, ordinal days, leap validation, clamp and SQLDate ERA omission', () => {
  expect(carrier(add('DAY', '1', stamp('1582-10-04 12:00:00'), utc))).toBe('1582-10-15 12:00:00');
  expect(carrier(add('DAY', '-1', stamp('1582-10-15 12:00:00'), utc))).toBe('1582-10-04 12:00:00');
  expect(diff('DAY', stamp('1582-10-04 12:00:00'), stamp('1582-10-15 12:00:00'), utc)).toBe('1');
  expect(carrier(add('MONTH', '1', stamp('2027-01-31 00:00:00'), utc))).toBe('2027-02-28 00:00:00');
  expect(carrier(add('MONTH', '-1', stamp('2028-03-31 00:00:00'), utc))).toBe(
    '2028-02-29 00:00:00',
  );
  expect(() => add('DAY', '1', stamp('1500-02-28 00:00:00'), utc)).toThrow('range');
  expect(carrier(add('DAY', '2', stamp('1500-02-28 00:00:00'), utc))).toBe('1500-03-01 00:00:00');
  expect(carrier(add('YEAR', '-1', stamp('0001-01-01 00:00:00'), utc))).toBe('0001-01-01 00:00:00');
  expect(carrier(add('DAY', '-1', stamp('0001-01-01 00:00:00'), utc))).toBe('0001-12-31 00:00:00');
  expect(() => add('DAY', '1', stamp('9999-12-31 00:00:00'), utc)).toThrow('range');
});
test('source week/quarter int products, reached count bounds and Calendar long arithmetic', () => {
  expect(carrier(add('WEEK', '613566757', stamp('2028-01-01 00:00:00'), utc))).toBe(
    '2028-01-04 00:00:00',
  );
  expect(carrier(add('QUARTER', '1431655766', stamp('2028-01-31 00:00:00'), utc))).toBe(
    '2028-03-31 00:00:00',
  );
  expect(carrier(add('SECOND', '2147483647', stamp('1970-01-01 00:00:00'), utc))).toBe(
    '2038-01-19 03:14:07',
  );
  expect(carrier(add('SECOND', '-2147483648', stamp('1970-01-01 00:00:00'), utc))).toBe(
    '1901-12-13 20:45:52',
  );
  // Reaching getInt's bound is not itself a date-range failure: seconds and
  // positive minutes still fit the native DATE year range.
  expect(
    Number(carrier(add('MINUTE', '2147483647', stamp('1970-01-01 00:00:00'), utc))!.slice(0, 4)),
  ).toBeGreaterThan(6000);
  for (const interval of ['HOUR', 'DAY', 'MONTH', 'YEAR'] as Interval[]) {
    expect(() => add(interval, '2147483647', stamp('2028-12-31 00:00:00'), utc)).toThrow('range');
    expect(() => add(interval, '-2147483648', stamp('2028-12-31 00:00:00'), utc)).toThrow('range');
  }
});
test('DIFF fractions normalize sign, truncate toward zero and wrap signed LONG', () => {
  const a = stamp('2028-01-01 00:00:00.9'),
    b = stamp('2028-01-01 00:00:01.1');
  expect(diff('FRAC_SECOND', a, b, utc)).toBe('200000000');
  expect(diff('FRAC_SECOND', b, a, utc)).toBe('-200000000');
  expect(diff('SECOND', a, b, utc)).toBe('0');
  expect(diff('SECOND', b, a, utc)).toBe('0');
  const first = stamp('0001-01-01 00:00:00'),
    last = stamp('9999-12-31 23:59:59');
  // Gregorian [0001,10000) has 3652059 days; the Julian starting date is
  // two absolute days earlier. This expectation is independent of the core.
  expect(diff('SECOND', first, last, utc)).toBe('315538070399');
  expect(diff('FRAC_SECOND', first, last, utc)).toBe(
    String(BigInt.asIntN(64, 315538070399000000000n)),
  );
});
test('DIFF repeats clamped Calendar additions rather than anchored month/year deltas', () => {
  const a = stamp('2000-01-31 00:00:00'),
    b = stamp('2002-02-28 00:00:00');
  expect(diff('MONTH', a, b, utc)).toBe('25');
  expect(diff('MONTH', b, a, utc)).toBe('-24');
  const c = stamp('2000-02-29 00:00:00'),
    d = stamp('4000-02-28 00:00:00');
  expect(diff('YEAR', c, d, utc)).toBe('2000');
  expect(diff('YEAR', d, c, utc)).toBe('-1999');
});
test('typed NULL TIME receiver retains the source toTimestamp -1 encoded-time defect', () => {
  const receiver = value('TIME', null, '2028-02-29', 'receiver')!;
  expect(receiver.encodedTime).toBe(-1);
  expect(carrier(add('SECOND', '0', receiver, utc))).toBe('2028-03-10 19:19:15');
  const fast = add('FRAC_SECOND', '0', receiver, utc)!;
  expect(fast.encodedTime).toBe(-1);
  expect(() => carrier(fast)).toThrow('DVD-aware');
  expect(add('SECOND', null, receiver, utc)).toBeNull();
  expect(value('TIME', null, '2028-02-29', 'operand')).toBeNull();
  expect(value('DATE', null, 'invalid', 'receiver')).toBeNull();
  expect(value('TIMESTAMP', null, 'invalid', 'receiver')).toBeNull();
  expect(diff('SECOND', null, receiver, utc)).toBeNull();
});

test('epoch second getters use Java truncation, not floor, for odd fixed offsets', () => {
  const a = stamp('1969-12-31 23:59:59'),
    b = stamp('1970-01-01 00:00:00');
  expect(diff('SECOND', a, b, { kind: 'fixed-offset', offsetMilliseconds: 1 })).toBe('1');
  expect(diff('SECOND', a, b, { kind: 'fixed-offset', offsetMilliseconds: -1 })).toBe('0');
});
test('DATE/TIME promotion requires explicit SQL date, is clock-sensitive and preserves encoded hour 24', () => {
  const before = value('TIME', '24:00:00', '2028-02-29')!,
    after = value('TIME', '24:00:00', '2030-03-01')!;
  expect(carrier(add('SECOND', '0', before, utc))).toBe('2028-03-01 00:00:00');
  expect(carrier(add('SECOND', '0', after, utc))).toBe('2030-03-02 00:00:00');
  expect(value('DATE', '2028-02-29', 'invalid')).toEqual(stamp('2028-02-29 00:00:00'));
  expect(value('TIME', null, 'invalid')).toBeNull();
  expect(() => value('TIME', '01:02:03', 'invalid')).toThrow('current date');
  expect(() => value('TIMESTAMP', '2028-01-01 00:00:00.1234567890', '2028-01-01')).toThrow();
});
