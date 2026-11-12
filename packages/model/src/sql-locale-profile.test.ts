import { expect, test } from 'vitest';
import { java8SqlCase } from './java8-sql-case';
import { java8SqlCaseData } from './java8-sql-case-data';
import {
  parseSqlLocaleTemporal,
  formatSqlLocaleTemporal,
  sqlLocaleCase,
  sqlLocaleFunctionSource,
  type SqlLocaleProfile,
} from './sql-locale-profile';
const en: SqlLocaleProfile = 'java8-en-US-long-utc-v1',
  ja: SqlLocaleProfile = 'java8-ja-JP-long-utc-v1';
test('pinned Java8 mappings justify the query runtime-capacity bound without changing declared widths', () => {
  let maximum = 1;
  for (const data of [java8SqlCaseData.upper, java8SqlCaseData.lower])
    for (const item of data.split(';').filter(Boolean)) {
      const input = String.fromCodePoint(Number.parseInt(item.split(':')[0]!, 16));
      let value = input;
      for (const upper of [true, false, true, false, true]) {
        value = sqlLocaleCase(value, upper, en)!;
        expect(value.length).toBeLessThanOrEqual(input.length * 3);
        maximum = Math.max(maximum, value.length / input.length);
      }
    }
  expect(maximum).toBe(3);
});
// BasicDatabase:513–550 selects LONG. SDF:1916–1944 treats yyyy literally,
// :1961–1977 accepts both month widths; :1834–1846 only numeric fields skip
// SP/TAB. Calendar: clear -> defaults 1970/Jan/1, Gregorian cutover is hybrid.
test.each([
  ['February 29, 2028', '2028-02-29'],
  ['Feb 29, 2028 ignored suffix', '2028-02-29'],
  ['fEbRuArY 29, 2028', '2028-02-29'],
  ['April 1, 28', '0028-04-01'],
  ['February 30, 2028', '2028-03-01'],
  ['January 0, 2028', '2027-12-31'],
  ['October 10, 1582', '1582-10-20'],
  ['October 4, 1582', '1582-10-04'],
  ['January 1, 0', '0001-01-01'],
  ['January 1, -1', '0002-01-01'],
  ['February \t29, ２０２８', '2028-02-29'],
  ['February 29, 4294969324', '2028-02-29'],
  ['January 1, 2E3', '2000-01-01'],
  ['January 1, 1E-1', '0001-01-01'],
  ['January 1, 1E2147483647', '0001-01-01'],
  ['January 1, NaN', '0001-01-01'],
  ['January 1, 1E9223372036854775808', '0001-01-01'],
  ['Aprİl 1, 2028', '2028-04-01'], // Java regionMatches simple casing, not String expansion/host /i.
])('en_US LONG DATE %s -> %s', (text, expected) =>
  expect(parseSqlLocaleTemporal('DATE', text, en)).toBe(expected),
);
test.each([
  ['2028/02/29', '2028-02-29'],
  ['2028/2/30 trailing', '2028-03-01'],
  ['1582/10/10', '1582-10-20'],
  ['2028/-1/1', '2027-11-01'],
  ['\ufffd/1/1', '0001-01-01'],
  ['2E3/1/1', '2000-01-01'],
  ['２０２８/０２/２９', '2028-02-29'],
  ['2028/02/29 23:00:00 UTC', '2028-02-29'],
])('ja_JP LONG DATE %s -> %s', (text, expected) =>
  expect(parseSqlLocaleTemporal('DATE', text, ja)).toBe(expected),
);
test.each([
  [en, '12:00:00 AM UTC', '00:00:00'],
  [en, '12:00:00 PM UTC', '12:00:00'],
  [en, '13:70:61 PM UTC suffix', '02:11:01'],
  [en, '11:00:00 PM -0200', '01:00:00'],
  [en, '1:00:00 AM GMT+1:30', '23:30:00'],
  [en, '1:00:00 AM Coordinated Universal Time', '01:00:00'],
  [ja, '24:00:00 UTC', '00:00:00'],
  [ja, '0:00:00 GMT+09:00', '15:00:00'],
  [ja, '1:02:03 協定世界時', '01:02:03'],
] as const)('%s LONG TIME %s -> %s', (profile, text, expected) =>
  expect(parseSqlLocaleTemporal('TIME', text, profile)).toBe(expected),
);
test.each([
  [en, 'February 29, 2028 11:00:00 PM GMT-2:00', '2028-03-01 01:00:00'],
  [en, 'October 4, 1582 24:00:00 AM UTC', '1582-10-15 00:00:00'],
  [ja, '2028/02/29 24:00:00 UTC', '2028-03-01 00:00:00'],
  [ja, '2028/02/29 0:00:00 GMT+09:00', '2028-02-28 15:00:00'],
] as const)('%s LONG TIMESTAMP %s -> %s', (profile, text, expected) =>
  expect(parseSqlLocaleTemporal('TIMESTAMP', text, profile)).toBe(expected),
);
test.each([
  [en, 'February 29, 1500'],
  [en, ' February 29, 2028'],
  [en, 'February 29,2028'],
  [en, 'Feb. 29, 2028'],
  [en, 'February 29, +2028'],
  [en, 'February 29, 10000'],
  [ja, '2028年2月29日'], // FULL is not LONG in Java8 ja_JP.
] as const)('%s refuses malformed/out-of-range LONG DATE %s', (profile, text) =>
  expect(() => parseSqlLocaleTemporal('DATE', text, profile)).toThrow(),
);
test('fixed-zone profiles refuse transition-zone guesses and invalid numeric zone syntax', () => {
  for (const zone of [
    'America/New_York',
    'PST',
    'GMT+24:00',
    'GMT+1:60',
    '+100',
    'GMT+01',
    'Greenwich Mean Time',
    ' GMT+01:00',
  ])
    expect(() => parseSqlLocaleTemporal('TIME', '1:00:00 AM ' + zone, en), zone).toThrow();
  expect(() => parseSqlLocaleTemporal('TIME', '1:00:00 AM', en)).toThrow();
});
test.each([
  [en, 'DATE', '2028-02-29', 'February 29, 2028'],
  [ja, 'DATE', '2028-02-29', '2028/02/29'],
  [en, 'TIME', '24:00:00', '12:00:00 AM UTC'],
  [ja, 'TIME', '23:59:58', '23:59:58 UTC'],
  [en, 'TIMESTAMP', '2028-02-29 23:59:58.123456789', 'February 29, 2028 11:59:58 PM UTC'],
  [ja, 'TIMESTAMP', '1582-10-04 24:00:00', '1582/10/15 0:00:00 UTC'],
] as const)('%s formats %s %s as %s', (profile, family, input, expected) =>
  expect(formatSqlLocaleTemporal(family, input, profile)).toBe(expected),
);
// UnicodeData 6.2 / SpecialCasing; ConditionalSpecialCasing:180–220 uses
// Java word boundaries, including word-internal punctuation but not CJK runs.
test.each([
  ['Straße ﬃ', 'STRASSE FFI', 'straße ﬃ'],
  ['İIı', 'İII', 'i\u0307iı'],
  ['ΟΣ', 'ΟΣ', 'ος'],
  ['Σ', 'Σ', 'σ'],
  ['ΟΣΑ', 'ΟΣΑ', 'οσα'],
  ['AΣ-B', 'AΣ-B', 'aσ-b'],
  ['AΣ--B', 'AΣ--B', 'aς--b'],
  ['AΣ.B', 'AΣ.B', 'aσ.b'],
  ['AΣ.1B', 'AΣ.1B', 'aς.1b'],
  ['AΣ中B', 'AΣ中B', 'aς中b'],
  ['A\u00adΣ', 'A\u00adΣ', 'a\u00adς'],
  ['AΣ\u0345', 'AΣΙ', 'aσ\u0345'],
  ['1Σ', '1Σ', '1σ'],
  ['ⅠΣ', 'ⅠΣ', 'ⅰς'],
  ['\u{10400}\u{10428}', '\u{10400}\u{10400}', '\u{10428}\u{10428}'],
  ['აᲐ', 'აᲐ', 'აᲐ'], // No Unicode 11 Georgian Mtavruli in Java8.
  ['\ud800a\udfff', '\ud800A\udfff', '\ud800a\udfff'],
])('Java8 casing %s', (input, upper, lower) => {
  for (const profile of [en, ja]) {
    expect(sqlLocaleCase(input, true, profile)).toBe(upper);
    expect(sqlLocaleCase(input, false, profile)).toBe(lower);
  }
  expect(java8SqlCase(input, true)).toBe(upper);
  expect(java8SqlCase(input, false)).toBe(lower);
});
test('final-sigma word scanning stays linear for a maximum-width SQL string', () => {
  expect(sqlLocaleCase('Σ'.repeat(32672), false, en)).toBe('σ'.repeat(32671) + 'ς');
});
test.each(['2028-02-30', '2028-13-01', '0000-01-01', '2028-02-29 25:00:00'])(
  'format refuses invalid DATE carriers: %s',
  (input) => {
    expect(() => formatSqlLocaleTemporal('DATE', input, en)).toThrow();
  },
);
test('ASCII casing and source LONG month tokens have independent finite golden expectations', () => {
  for (let cp = 0; cp < 128; cp++) {
    const char = String.fromCharCode(cp);
    expect(java8SqlCase(char, true)).toBe(
      String.fromCharCode(cp >= 97 && cp <= 122 ? cp - 32 : cp),
    );
    expect(java8SqlCase(char, false)).toBe(
      String.fromCharCode(cp >= 65 && cp <= 90 ? cp + 32 : cp),
    );
  }
  for (const [index, name] of [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ].entries()) {
    const expected = '2028-' + String(index + 1).padStart(2, '0') + '-28';
    expect(parseSqlLocaleTemporal('DATE', name + ' 28, 2028', en)).toBe(expected);
    expect(parseSqlLocaleTemporal('DATE', name.slice(0, 3) + ' 28, 2028', en)).toBe(expected);
    expect(formatSqlLocaleTemporal('DATE', expected, en)).toBe(name + ' 28, 2028');
  }
});
test('NULL precedes locale lookup; non-NULL casing never uses an unset/host profile', () => {
  expect(sqlLocaleCase(null, true)).toBeNull();
  expect(() => sqlLocaleCase('x', false)).toThrow('D15');
});
test('isolated readers receive the exact same pure profile and Unicode engine', () => {
  const api = new Function(
    sqlLocaleFunctionSource() + ';return {parseSqlLocaleTemporal,sqlLocaleCase};',
  )() as {
    parseSqlLocaleTemporal: typeof parseSqlLocaleTemporal;
    sqlLocaleCase: typeof sqlLocaleCase;
  };
  expect(api.parseSqlLocaleTemporal('TIMESTAMP', '2028/02/29 24:00:00 UTC', ja)).toBe(
    '2028-03-01 00:00:00',
  );
  expect(api.sqlLocaleCase('AΣ--B İ', false, en)).toBe('aς--b i\u0307');
});
