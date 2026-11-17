import { expect, test } from 'vitest';
import { newDocument } from './application';
import { systemEditError } from './editor-system';
import {
  dateEditCodes,
  numericEditCodes,
  formatEditDate,
  formatEditNumber,
  formatEditData,
  formatCivilDateParts,
  EditCodeError,
  type EditCodeContext,
} from './edit-codes';
const context: EditCodeContext = {
  now: () => new Date('2010-06-17T00:04:02.007Z'),
  offsetMinutes: 540,
};
const dates = {
  en00: '06/17/10',
  en01: 'Thur,06/17/10',
  en10: 'Jun17,2010',
  en11: 'Thur,Jun17,2010',
  jp00: '10/06/17',
  jp01: '10/06/17(木)',
  jp10: '2010/06/17',
  jp11: '2010/06/17(木)',
  jp20: '2010年06月17日',
  jp21: '2010年06月17日(木)',
  jp30: 'H22/06/17',
  jp31: 'H22/06/17(木)',
  jp40: 'H22年06月17日',
  jp41: 'H22年06月17日(木)',
  jp50: '平成22年06月17日',
  jp51: '平成22年06月17日(木)',
};
test.each(dateEditCodes)('%s normal, timed, empty and null clock', (code) => {
  expect(formatEditDate('2010-06-17', code, context)).toBe(dates[code]);
  const expected =
    code.startsWith('jp') && code.endsWith('1')
      ? dates[code].replace('(木)', ' 09:04(木)')
      : dates[code] + ' 09:04';
  expect(formatEditDate(null, code, context, true)).toBe(expected);
  expect(formatEditDate('', code, context)).toBe('');
  expect(() => formatEditDate('0000-00-00', code, context)).toThrow(EditCodeError);
  expect(() => formatEditDate('2027-02-29', code, context)).toThrow(EditCodeError);
});
test('explicit instant zone, clock, civil and host independence; source S milliseconds', () => {
  const before = process.env.TZ;
  try {
    for (const zone of ['UTC', 'America/New_York', 'Asia/Tokyo']) {
      process.env.TZ = zone;
      expect(formatEditDate(null, '', context, true)).toBe('2010-06-17 09:04:02.7');
      expect(formatEditDate(new Date('2019-04-30T15:00:00Z'), 'jp51', context)).toBe(
        '令和01年05月01日(水)',
      );
      expect(formatEditDate('2019-04-30', 'jp51', context)).toBe('平成31年04月30日(火)');
      expect(formatEditDate(null, 'en11', { ...context, offsetMinutes: -300 })).toBe(
        'Wed,Jun16,2010',
      );
    }
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
  expect(formatEditDate('2028-02-29 15:04:02.007', '', context, true)).toBe(
    '2028-02-29 15:04:02.7',
  );
  expect(formatEditDate('0001-01-01', 'jp10', context)).toBe('0001/01/01');
  expect(formatEditDate('9999-12-31', '', context)).toBe('9999-12-31');
});
test.each([
  ['1912-07-29', 'M45/07/29', '明治45年07月29日'],
  ['1912-07-30', 'T01/07/30', '大正01年07月30日'],
  ['1926-12-24', 'T15/12/24', '大正15年12月24日'],
  ['1926-12-25', 'S01/12/25', '昭和01年12月25日'],
  ['1989-01-07', 'S64/01/07', '昭和64年01月07日'],
  ['1989-01-08', 'H01/01/08', '平成01年01月08日'],
  ['2019-04-30', 'H31/04/30', '平成31年04月30日'],
  ['2019-05-01', 'R01/05/01', '令和01年05月01日'],
])('era boundary %s', (date, short, long) => {
  expect(formatEditDate(date!, 'jp30', context)).toBe(short);
  expect(formatEditDate(date!, 'jp50', context)).toBe(long);
});
test.each([
  '0000-00-00',
  '0000-01-01',
  '2027-02-29',
  '2028-13-01',
  '2028-02-30',
  '2028-01-01 24:00',
  '20280101',
  'not a date',
])('invalid/zero date %s is diagnosed, never silently today', (value) => {
  expect(() => formatEditDate(value, 'jp10', context)).toThrow(EditCodeError);
});
test('extended civil years are explicit output projections, never admitted stored dates', () => {
  const value = { year: 10000, month: 1, day: 1 };
  expect(() => formatCivilDateParts(value, 'jp10')).toThrow(EditCodeError);
  expect(formatCivilDateParts(value, 'jp10', false, 'projection')).toBe('10000/01/01');
  expect(formatCivilDateParts(value, 'jp50', false, 'projection')).toBe('令和7982年01月01日');
});

test('date invalid codes, era range, invalid context, bad instant and field-null contract', () => {
  for (const code of ['JP10', 'jp12', null, undefined, 'yyyy-MM-dd'])
    expect(() => formatEditDate('', code, context)).toThrow('表示形式');
  expect(formatEditDate('1868-09-07', 'jp50', context)).toBe('明治01年09月07日');
  expect(() => formatEditDate('1867-12-31', 'jp50', context)).toThrow('元号');
  expect(() => formatEditDate(null, '', { ...context, offsetMinutes: 841 })).toThrow('オフセット');
  expect(() => formatEditDate(new Date(NaN), '', context)).toThrow('日付');
  expect(() => formatCivilDateParts({ year: 2028, month: 2, day: 29, second: 60 }, '')).toThrow();
  expect(formatEditData(null, { type: 'date' }, context)).toBe('');
  expect(formatEditData('2019-05-01', { type: 'date', code: 'jp50' }, context)).toBe(
    '令和01年05月01日',
  );
  expect(formatEditData('1', { type: 'integer', externalText: '日本語' }, context)).toBe('日本語');
  const doc = newDocument('runtime', 'Format', 'Format');
  for (const code of dateEditCodes)
    expect(systemEditError({ ...doc, attributes: { DateFormat: code } })).toBeUndefined();
  expect(systemEditError({ ...doc, attributes: { DateFormat: 'jp99' } })).toContain('DateFormat');
});
const negatives = {
  a0: '1,234,567.80-',
  a1: '-1,234,567.80',
  g0: '1.234.567,80-',
  g1: '-1.234.567,80',
  j0: '1,234,567.80▲',
  j1: '▲1,234,567.80',
};
test.each(numericEditCodes)('%s decimal, long, zero, null', (code) => {
  expect(formatEditNumber('-1234567.8', code, { kind: 'decimal', scale: 2 })).toBe(negatives[code]);
  const separator = code.startsWith('g') ? ',' : '.';
  expect(formatEditNumber('0', code, { kind: 'decimal', scale: 2 })).toBe('0' + separator + '00');
  expect(formatEditNumber(null, code)).toBe('');
  expect(formatEditNumber('', code)).toBe('');
  expect(formatEditNumber('-0', code)).toBe('0');
  expect(() => formatEditNumber('NaN', code)).toThrow(EditCodeError);
  expect(formatEditNumber(9223372036854775807n, code)).toBe(
    code.startsWith('g') ? '9.223.372.036.854.775.807' : '9,223,372,036,854,775,807',
  );
});
test.each([
  ['2.345', 2, '2.34'],
  ['2.355', 2, '2.36'],
  ['9.995', 2, '10.00'],
  ['-0.001', 2, '-0.00'],
  ['9999999999999999999999999.995', 2, '10,000,000,000,000,000,000,000,000.00'],
  ['1.25', 1, '1.2'],
  ['123.45', 1, '123.4'],
  ['1.25000001', 1, '1.3'],
  ['1', 5, '1.00000'],
])('HALF_EVEN exact decimal %s at %s', (value, scale, expected) => {
  expect(
    formatEditNumber(value, 'a1', { kind: 'decimal', scale, scaleMode: 'exact-display' }),
  ).toBe(expected);
});
test.each([
  ['1.234567', 100, '1.23457'],
  // Parsed binary64 is just above 123.45, so the initial one-place pattern rounds up.
  ['123.45', 0, '123.5'],
])('source-report cap/default %s at %s', (value, scale, expected) => {
  expect(formatEditNumber(value, 'a1', { kind: 'decimal', scale })).toBe(expected);
});
test('numeric invalid syntax/codes/scale, source default a0 and no size clipping', () => {
  expect(formatEditNumber('-1234')).toBe('1,234-');
  expect(() => formatEditNumber(Number('9007199254740993') as unknown as string)).toThrow(
    'JS numbers',
  );
  expect(
    formatEditNumber('1234.12345678901234567890', 'a1', {
      kind: 'decimal',
      scale: 20,
      scaleMode: 'exact-display',
    }),
  ).toBe('1,234.12345678901234567890');
  expect(
    formatEditData('99999999999999999.995', { type: 'decimal', scale: 2, code: 'j1' }, context),
  ).toBe('100,000,000,000,000,000.00');
  for (const value of ['NaN', 'Infinity', '1e3', '1,234', '1-', '▲1', ' 1 ', '日本語'])
    expect(() => formatEditNumber(value, 'a1')).toThrow(EditCodeError);
  expect(() => formatEditNumber('1.2', 'a1')).toThrow('整数');
  for (const code of ['a2', 'A1', undefined, null, 'jp10']) {
    if (code !== undefined) expect(() => formatEditNumber(null, code)).toThrow('表示形式');
  }
  for (const scale of [-1, NaN, Infinity, 1.5])
    expect(() => formatEditNumber('1', 'a1', { kind: 'decimal', scale })).toThrow();
});
