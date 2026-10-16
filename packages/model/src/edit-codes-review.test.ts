import { expect, test } from 'vitest';
import { newField } from './application';
import { formatEditNumber, numericEditCodes } from './edit-codes';
import { formatReportField } from './report-edit-value';
import { recordDisplayValue, recordDisplayPresentation } from './record-controls';

const context = { now: () => new Date(0), offsetMinutes: 0 };
const field = { ...newField('AMOUNT', 'Amount'), type: 'DECIMAL', size: 24, scale: 2 };

test.each([0, 1, 2, 3, 4, 5, 20, 10000])(
  'RV-01 empty report code retains initial one-place pattern at scale %i',
  (scale) => {
    expect(formatEditNumber('-1234.56', '', { kind: 'decimal', scale })).toBe('1,234.6-');
    expect(formatReportField({ ...field, scale }, '-1234.56', { context })).toBe('1,234.6-');
  },
);
test.each(['', ...numericEditCodes])(
  'RV-01 scale zero ignores %s sign/separators, retaining initial pattern',
  (code) => {
    expect(formatEditNumber('-1234.56', code, { kind: 'decimal', scale: 0 })).toBe('1,234.6-');
    expect(formatReportField({ ...field, scale: 0 }, '-1234.56', { context, format: code })).toBe(
      '1,234.6-',
    );
  },
);
test.each([
  ['2.675', '2.67', '2.68'],
  ['-2.675', '-2.67', '-2.68'],
  ['1.125', '1.12', '1.12'],
  ['1.375', '1.38', '1.38'],
  ['2.345', '2.35', '2.34'],
  ['2.355', '2.35', '2.36'],
  ['9.995', '9.99', '10.00'],
  ['-0.001', '-0.00', '-0.00'],
  ['9007199254740993.00', '9,007,199,254,740,992.00', '9,007,199,254,740,993.00'],
])('RV-02 source-report Double vs exact-display for %s', (value, report, exact) => {
  expect(formatReportField(field, value, { context, format: 'a1' })).toBe(report);
  expect(
    formatEditNumber(value, 'a1', { kind: 'decimal', scale: 2, scaleMode: 'exact-display' }),
  ).toBe(exact);
});
test.each([
  ['a0', '2.67-', '2.68-'],
  ['a1', '-2.67', '-2.68'],
  ['g0', '2,67-', '2,68-'],
  ['g1', '-2,67', '-2,68'],
  ['j0', '2.67▲', '2.68▲'],
  ['j1', '▲2.67', '▲2.68'],
])(
  'RV-02 Double rounding is shared across %s without changing exact display',
  (code, report, exact) => {
    expect(formatReportField(field, '-2.675', { context, format: code })).toBe(report);
    expect(
      formatEditNumber('-2.675', code, { kind: 'decimal', scale: 2, scaleMode: 'exact-display' }),
    ).toBe(exact);
  },
);
test('RV-03 an oversized PERCENT draft is never thrown away by display formatting', () => {
  const percent = { ...field, attributes: { TypeOptions: 'PERCENT,ACCEPT_MINUS' } };
  const oversized = '9'.repeat(10001);
  expect(() => recordDisplayValue(percent, oversized)).not.toThrow();
  expect(recordDisplayValue(percent, oversized)).toBe(oversized);
  expect(recordDisplayPresentation(percent, oversized)).toEqual({
    text: oversized,
    error: expect.stringContaining('10000'),
  });
  expect(recordDisplayPresentation(percent, '2.675')).toEqual({ text: '2.675%' });
});
