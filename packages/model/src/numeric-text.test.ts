import { expect, test } from 'vitest';
import { nativeTextFieldInternalValue, type NativeTextFieldType } from './numeric-text';

type Settings = Parameters<typeof nativeTextFieldInternalValue>[1];
const internal = (
  type: NativeTextFieldType,
  value: number | string | null,
  settings: Partial<Settings> = {},
) => nativeTextFieldInternalValue(value, { type, size: 10, scale: 0, ...settings });

test.each([
  ['null retains previous text', 'STRING', null, { previousText: ' retained ' }, ' retained '],
  ['integer marker', 'INTEGER', '*AUTO', { options: ['ZIPNO'] }, '*AUTO'],
  ['integer formatting', 'INTEGER', '-12,345.60', {}, '-12345'],
  ['integer ZIPNO', 'INTEGER', '1234567', { options: ['ZIPNO'] }, '123-4567'],
  ['float ZIPNO', 'FLOAT', 1234567, { options: ['ZIPNO'], scale: 2 }, '123-4567'],
  ['float rounding', 'FLOAT', 1.125, { scale: 2 }, '1.12'],
  ['float parse fallback', 'FLOAT', '1.2.3', { scale: 3 }, '0.000'],
  ['plain DATE', 'DATE', ' 2026-01-02 ', {}, ' 2026-01-02 '],
  ['plain TIME', 'TIME', ' 09:30:01 ', {}, ' 09:30:01 '],
  ['DATETIME', 'DATETIME', '2026-01-02 09:30:01', {}, '2026/01/02 09:30:01'],
  ['STRING trim and NBSP', 'STRING', '\u0000\t B \u00a0 ', {}, 'B \u00a0'],
  ['BYTEA component text', 'BYTEA', ' byte text ', {}, 'byte text'],
  ['blank filter integer', 'INTEGER', '', { filter: true }, ''],
  ['blank filter float', 'FLOAT', '', { filter: true, scale: 2 }, ''],
  ['NO_EDIT zero', 'INTEGER', '0', { size: 4, options: ['NO_EDIT', 'HH_MM'] }, '0000'],
  ['NO_EDIT sign and width', 'INTEGER', '-12', { size: 4, options: ['NO_EDIT'] }, '-0012'],
  ['ZERO_SUPPRESS precedes HH_MM', 'INTEGER', '07', { options: ['ZERO_SUPPRESS', 'HH_MM'] }, '07'],
  ['HH_MM hour/minute', 'INTEGER', '123', { options: ['HH_MM'] }, '0123'],
  ['HH_MM single minute', 'INTEGER', '7', { options: ['HH_MM'] }, '0007'],
  ['PERCENT filters out decoration', 'INTEGER', '42', { options: ['PERCENT'] }, '42'],
  ['trailing minus', 'INTEGER', '123-', {}, '123-'],
  ['ZIPNO text short', 'STRING', '-1234', { options: ['ZIPNO'] }, '123-4000'],
  ['ZIPNO text long', 'STRING', '123456789', { options: ['ZIPNO'] }, '123-4567'],
  ['DIAL', 'STRING', '+81 (03) 1234-5678', { options: ['DIAL'] }, '81031234-5678'],
  ['literal text', 'STRING', 'x12-y', {}, 'x12-y'],
] satisfies [string, NativeTextFieldType, number | string | null, Partial<Settings>, string][])(
  '%s',
  (_label, type, value, settings, expected) =>
    expect(internal(type, value, settings)).toBe(expected),
);

test('empty numeric defaults', () => {
  // A null setter leaves the actual component text blank. The getter then
  // defaults only scales 0–6, and does not ZIP-format that fallback.
  expect(internal('INTEGER', null, { previousText: '', options: ['ZIPNO'] })).toBe('0');
  for (let scale = 0; scale < 10; scale++)
    expect(internal('FLOAT', null, { previousText: '', scale })).toBe(
      scale === 0 ? '0' : scale <= 6 ? '0.' + '0'.repeat(scale) : '',
    );
});

test.each(['NO_EDIT', 'HH_MM'])('%s parse overflow', (option) => {
  expect(() => internal('INTEGER', '2147483648', { options: [option] })).toThrow('Java int range');
});

test('unsupported float scale and unknown previous text', () => {
  expect(() => internal('FLOAT', 1, { scale: 10 })).toThrow('0〜9');
  expect(() => internal('DATE', null)).toThrow('previous text is not retained');
});
