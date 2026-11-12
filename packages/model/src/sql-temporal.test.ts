import { expect, test } from 'vitest';
import {
  isSqlTemporalValue,
  parseSqlTemporal,
  sqlOrdinalDate,
  sqlTimestampTime,
  sqlTimestampDate,
  sqlTimestampComparisonKey,
  sqlExtractTemporal,
} from './sql-temporal';

test.each([
  ['TIMESTAMP', '2028-2-29 3.', '2028-02-29 03:00:00'],
  ['TIMESTAMP', '2028-2-29-4:', '2028-02-29 04:00:00'],
  ['TIMESTAMP', '2028-2-29 5:06.', '2028-02-29 05:06:00'],
  ['TIMESTAMP', '2028-2-29 1:02:03.', '2028-02-29 01:02:03'],
  ['TIMESTAMP', '2028-2-29 1:02:03:', '2028-02-29 01:02:03'],
  ['DATE', '２０２８-２-２９', '2028-02-29'],
  ['DATE', '٢٠٢٨-٢-٢٩', '2028-02-29'],
  ['TIME', '１２:３４:５６', '12:34:56'],
] as const)(
  'DateTimeParser standard branch %s(%s), independent of territory',
  (type, text, expected) => {
    expect(parseSqlTemporal(type, text)).toBe(expected);
  },
);
test.each([
  ['TIMESTAMP', '2028-2-29'],
  ['TIMESTAMP', '2028-2-29T01:02:03'],
  ['TIMESTAMP', '2028-2-29 1:2:03'],
  ['TIMESTAMP', '2028-2-29 1:02:3'],
  ['TIMESTAMP', '2028-2-29 1:02:03.1234567890'],
  ['TIME', '01:02:03\t'],
  ['DATE', '2028-02-29\t'],
  ['DATE', '꧲꧰꧲꧸-꧲-꧲꧹'], // post-Java8 Myanmar Tai Laing Nd
  ['DATE', '𝟚𝟘𝟚𝟠-𝟚-𝟚𝟡'], // surrogate pairs, not Character.isDigit(char)
] as const)('nonstandard %s(%s) stays a visible D15 fallback, not host parsing', (type, text) => {
  expect(() => parseSqlTemporal(type, text)).toThrow('D15');
});
test.each([
  ['DATE', '02/30/2028'],
  ['DATE', '13/01/2028'],
  ['DATE', '00/01/2028'],
  ['DATE', '01/00/2028'],
  ['DATE', '02/29/2027'],
  ['DATE', '30.02.2028'],
  ['DATE', '32.01.2028'],
  ['TIME', '25:00:00'],
  ['TIME', '13 PM'],
  ['TIME', '12:60:00'],
] as const)(
  'RV06 post-syntax %s range failure never retries the Japanese locale: %s',
  (type, input) => {
    expect(() => parseSqlTemporal(type, input, undefined, 'java8-ja-JP-long-utc-v1')).toThrow(
      RangeError,
    );
    expect(() => parseSqlTemporal(type, input, undefined, 'java8-ja-JP-long-utc-v1')).toThrow(
      '範囲',
    );
  },
);
test('RV06 syntax fallback and the separate timestamp retry remain available', () => {
  const profile = 'java8-ja-JP-long-utc-v1';
  expect(parseSqlTemporal('DATE', '2028/02/30', undefined, profile)).toBe('2028-03-01');
  expect(parseSqlTemporal('TIME', '25:00:00 UTC', undefined, profile)).toBe('01:00:00');
  expect(parseSqlTemporal('TIMESTAMP', '2028/02/30 00:00:00 UTC', undefined, profile)).toBe(
    '2028-03-01 00:00:00',
  );
  // SQLTimestamp retains the standard exception if its localized retry fails.
  expect(() => parseSqlTemporal('TIMESTAMP', '2028-02-30 00:00:00', undefined, profile)).toThrow(
    '範囲',
  );
});
test('RV07 Japanese literal and constructor retain different primary grammars', () => {
  const profile = 'java8-ja-JP-long-utc-v1';
  expect(parseSqlTemporal('DATE', '01/01/2028', undefined, profile, true)).toBe('0006-07-21');
  expect(parseSqlTemporal('DATE', '01/01/2028', undefined, profile)).toBe('2028-01-01');
  expect(() => parseSqlTemporal('DATE', '01/01/2028', undefined, null, true)).toThrow('D15');
  expect(parseSqlTemporal('DATE', '01/01/2028', undefined, null)).toBe('2028-01-01');
});

test('JDBC DATE/TIME literals do not inherit constructor-only USA/European forms', () => {
  expect(() => parseSqlTemporal('DATE', '02/29/2028', undefined, true)).toThrow('D15');
  expect(() => parseSqlTemporal('TIME', '12 AM', undefined, true)).toThrow('D15');
  expect(parseSqlTemporal('DATE', '02/29/2028')).toBe('2028-02-29');
  expect(parseSqlTemporal('TIME', '12 AM')).toBe('24:00:00');
});

test('RV-S30-1106B-01 TIMESTAMP keys compare nanos, preserve encoded end-of-day and never change carriers', () => {
  const key = sqlTimestampComparisonKey;
  const t = '2028-02-29 12:30:00';
  expect(key(t + '.1')).toBe(t + '.100000000');
  expect(key(t + '.10')).toBe(key(t + '.1'));
  expect(key(t)).toBe(key(t + '.0'));
  expect(key(t + '.000000001') < key(t + '.1')).toBe(true);
  expect(key(t + '.100000001') > key(t + '.10')).toBe(true);
  expect(key('2028-02-29 24:00:00') < key('2028-03-01 00:00:00')).toBe(true);
  expect(key('1582-10-10 24:00:00.123')).toBe('1582-10-10 24:00:00.123000000');
  for (const invalid of [t + '.1234567890', t + '.', 'locale timestamp', t + 'Z'])
    expect(() => key(invalid)).toThrow('TIMESTAMP');
});

test.each([
  ['0001001', '0001-01-01'],
  ['0001365', '0001-12-31'],
  ['0004060', '0004-02-29'],
  ['0099365', '0099-12-31'],
  ['1500059', '1500-02-28'],
  ['1500061', '1500-03-01'],
  ['1500365', '1500-12-30'],
  ['1500366', '1500-12-31'],
  ['1582277', '1582-10-04'],
  ['1582278', '1582-10-15'],
  ['1582355', '1582-12-31'],
  ['1583001', '1583-01-01'],
  ['1600060', '1600-02-29'],
  ['2028060', '2028-02-29'],
])('GregorianCalendar ordinal %s -> SQLDate fields %s', (input, expected) => {
  expect(sqlOrdinalDate(input)).toBe(expected);
  expect(isSqlTemporalValue('DATE', expected)).toBe(true);
});
test.each(['0000001', '0001000', '0001366', '1500060', '1582356', '1582366', '2027366'])(
  '%s cannot become an original SQLDate',
  (input) => {
    expect(() => sqlOrdinalDate(input)).toThrow();
  },
);
test.each([
  ['TIME', '24:00:00', '24:00:00'],
  ['TIME', '24.00.00', '24:00:00'],
  ['TIME', '12 AM', '24:00:00'],
  ['TIME', '12:00 AM', '24:00:00'],
  ['TIME', '12:01 AM', '00:01:00'],
  ['TIME', '12 PM', '12:00:00'],
  ['TIMESTAMP', '2028-02-29 24:00:00.123', '2028-02-29 24:00:00.123'],
  ['TIMESTAMP', '2028-02-29-24.00.00', '2028-02-29 24:00:00'],
  ['DATE', '2028-02-29 24:00:00', '2028-02-29'],
  ['TIME', '2028-02-29 24:00:00.123', '24:00:00'],
] as const)(
  'source temporal %s(%s) retains %s without instant coercion',
  (type, input, expected) => {
    expect(parseSqlTemporal(type, input)).toBe(expected);
    expect(isSqlTemporalValue(type, expected)).toBe(true);
  },
);
test.each([
  ['TIME', '24:00:01'],
  ['TIME', '24:01:00'],
  ['TIME', '25:00:00'],
  ['TIME', '13 AM'],
  ['TIME', '12:60 AM'],
  ['TIMESTAMP', '2028-02-29 24:00:01'],
  ['DATE', '0000-01-01'],
  ['DATE', '1500-02-29'],
  ['DATE', '2027-02-29'],
] as const)('invalid original %s(%s) refuses', (type, input) => {
  expect(() => parseSqlTemporal(type, input)).toThrow();
  expect(isSqlTemporalValue(type, input)).toBe(false);
});
test('typed timestamp extraction and binary character time use the original explicit JDBC conversions', () => {
  expect(parseSqlTemporal('TIME', '2028-02-29 24:00:00', 'TIMESTAMP')).toBe('00:00:00');
  expect(parseSqlTemporal('TIME', '24:00:00', 'TIME')).toBe('24:00:00');
  expect(sqlTimestampTime('12 AM', false)).toBe('00:00:00');
  expect(sqlTimestampTime('24:00:00', true)).toBe('24:00:00');
});

test.each([
  ['1582-10-04', '1582-10-04', '1582-10-04'],
  ['1582-10-05', '1582-10-05', '1582-10-15'],
  ['1582-10-09', '1582-10-09', '1582-10-19'],
  ['1582-10-10', '1582-10-10', '1582-10-20'],
  ['1582-10-14', '1582-10-14', '1582-10-24'],
  ['1582-10-15', '1582-10-15', '1582-10-15'],
  ['1582-10-20', '1582-10-20', '1582-10-20'],
  ['1581-10-10', '1581-10-10', '1581-10-10'],
  ['1583-10-10', '1583-10-10', '1583-10-10'],
  ['10/10/1582', '1582-10-10', '1582-10-20'],
  ['10.10.1582', '1582-10-10', '1582-10-20'],
  ['1582-10-10 24:00:00', '1582-10-10', '1582-10-20'],
])('RV02 explicit JDBC DATE %s: typed %s versus character %s', (input, typed, character) => {
  expect(sqlTimestampDate(input, true)).toBe(typed);
  expect(sqlTimestampDate(input, false)).toBe(character);
  expect(parseSqlTemporal('DATE', input)).toBe(typed);
});
test('RV02 typed TIMESTAMP.getDate crosses Calendar, but DATE/string/date carriers do not', () => {
  expect(parseSqlTemporal('DATE', '1582-10-10 24:00:00', 'TIMESTAMP')).toBe('1582-10-20');
  expect(parseSqlTemporal('DATE', '1582-10-10', 'DATE')).toBe('1582-10-10');
  expect(parseSqlTemporal('TIMESTAMP', '1582-10-10', 'DATE')).toBe('1582-10-20 00:00:00');
  expect(parseSqlTemporal('TIMESTAMP', '1582-10-10 24:00:00', 'TIMESTAMP')).toBe(
    '1582-10-10 24:00:00',
  );
  expect(isSqlTemporalValue('DATE', '1582-10-10')).toBe(true);
  expect(() => sqlTimestampDate('1582-10-32', false)).toThrow();
});

test.each([
  ['YEAR', '1582-10-10', 'DATE', 1582],
  ['DAY', '1582-10-10', 'DATE', 10],
  ['HOUR', '24:00:00', 'TIME', 24],
  ['SECOND', '2028-02-29 24:00:00.5', 'TIMESTAMP', 0.5],
  ['SECOND', '2028-02-29 01:02:59.123456789', 'TIMESTAMP', 59 + 123456789 / 1e9],
  ['MONTH', '02/29/2028', undefined, 2],
  ['DAY', '1582-10-10', undefined, 20],
  ['HOUR', '24:00:00', undefined, 0],
  ['MINUTE', '01.02.03', undefined, 2],
  ['YEAR', null, 'DATE', null],
] as const)('shared encoded-field extractor %s(%s)', (field, value, source, expected) =>
  expect(sqlExtractTemporal(field, value, source)).toBe(expected),
);
test('typed extractors reject wrong families before NULL and never cross Calendar', () => {
  expect(() => sqlExtractTemporal('YEAR', null, 'TIME')).toThrow();
  expect(() => sqlExtractTemporal('HOUR', null, 'DATE')).toThrow();
  expect(sqlExtractTemporal('HOUR', '1582-10-10 24:00:00', 'TIMESTAMP')).toBe(24);
});

test.each([
  ['DATE', 'February 29, 2028'],
  ['TIME', '午後1時30分'],
  ['TIMESTAMP', '29 février 2028 13:30:00'],
] as const)('localized %s(%s) cannot guess DB territory from host locale', (type, input) => {
  expect(() => parseSqlTemporal(type, input)).toThrow(/DB日時context.*territory/);
});
