import { expect, test } from 'vitest';
import { javaNumericInput as numeric } from './java-numeric-input';
import { inputNumericText } from './numeric-text';
import { createInputFieldAdapters } from './input-field';
import { isLongTransfer } from './prompt';
import type { ScriptDialogField } from './execution';

// Grammar: Java SE Double.valueOf/parseDouble; dispatch/formatting:
// pinned XFUtility.java:179–210,1005–1174, XFTextField:5054–5112.
// IEEE754 boundaries below are exact hexadecimal values, not JS hex coercion.
test.each([
  ['0', 0],
  ['-0', -0],
  ['+0.0', 0],
  ['0123', 123],
  ['.5D', 0.5],
  ['1.d', 1],
  ['1e2', 100],
  ['1E2', 100],
  ['0.1f', 0.1],
  ['0x1p0', 1],
  ['0X.8P1f', 1],
  ['0x1.p1D', 2],
  ['0x1Ep2', 120],
  ['-0XAp+1', -20],
  ['\0\u001f\t +1E3D\r\n ', 1000],
  ['NaN', NaN],
  ['+NaN', NaN],
  ['-NaN', NaN],
  ['Infinity', Infinity],
  ['+Infinity', Infinity],
  ['-Infinity', -Infinity],
  ['1E309', Infinity],
  ['-1e999999999', -Infinity],
  ['-0x0p999999999999999999', -0],
  ['0x1.00000000000008p0', 1],
  ['0x1.000000000000081p0', 1 + Number.EPSILON],
  ['0x1.00000000000018p0', 1 + 2 * Number.EPSILON],
  ['0x1.fffffffffffffp1023', Number.MAX_VALUE],
  ['0x1.fffffffffffff7p1023', Number.MAX_VALUE],
  ['0x1.fffffffffffff8p1023', Infinity],
  ['-0x1p999999999999999999', -Infinity],
  ['0x1p-1074', Number.MIN_VALUE],
  ['0x1p-1075', 0],
  ['-0x1p-1075', -0],
  ['0x1.0000000000001p-1075', Number.MIN_VALUE],
  ['0x1.fffffffffffffp-1023', 2 ** -1022],
  ['-0x1p-999999999999999999', -0],
  ['4.9e-324D', Number.MIN_VALUE],
  ['-1E-400', -0],
] as const)('Double grammar/rounding accepts %s', (text, expected) => {
  expect(numeric.parseDouble(text)).toBe(expected);
});

test.each([
  '',
  ' ',
  '.',
  '+',
  '--1',
  '1_0',
  '0b10',
  '0o10',
  '0xE10',
  '0x1',
  '0x.p1',
  '0x1p',
  '0x1pA',
  '0x1p0DD',
  '0x1_p2',
  '1E',
  '1E+',
  '1E3DD',
  '1E3ff',
  '1E3 D',
  '1 E3',
  '1e3foo',
  '1,000E0',
  'NaND',
  'Infinityf',
  'nan',
  'infinity',
  '∞',
  '\u00a01E3',
  '1E3\u00a0',
  '1E3\u007f',
  '1E3\u0085',
  '1E3\u2028',
  '\ufeff1E3',
  '１E3',
  '1E３',
])('Double grammar rejects %s without JS Number coercion', (text) => {
  expect(() => numeric.parseDouble(text)).toThrow('数値形式');
});

test.each([
  [1e-7, '0.0000001'],
  [-1e-7, '-0.0000001'],
  [1e7, '10000000.0'],
  [1000, '1000.0'],
  [0, '0.0'],
  [-0, '-0.0'],
  [1e-40, '0.0'],
  [-1e-40, '-0.0'],
  ['1e-7', '1-7'],
  ['1e7', '17'],
  ['1000', '1000'],
  [' +12.5 ', '12.5'],
  ['1E3D', '1000.0'],
  ['1E3d', '1000.0'],
  ['1E3F', '1000.0'],
  ['1E3f', '1000.0'],
  ['\0\t+1E3D\r\n', '1000.0'],
  ['1E3\u00a0', '0'],
  ['\u00a012.5\u00a0', '12.5'],
  ['0x1Ep2', '120.0'],
  ['-0XEP-1D', '-7.0'],
  ['0x1ep2', '012'],
  ['0x1p2', '012'],
  ['0x1.fp2', '01.2'],
  ['0xE10', '0'],
  ['1E3DD', '0'],
  ['1e3DD', '13'],
  ['NaN', ''],
  ['Infinity', ''],
  ['-Infinity', '-'],
  ['-NaN', '-'],
  [NaN, ''],
  [Infinity, ''],
  [-Infinity, '-'],
  ['InfinityE', '0'],
  ['NaNE', '0'],
  ['1E309', '∞'],
  ['-1E309', '-∞'],
  ['1E-400', '0.0'],
  ['-1E-400', '-0.0'],
  ['5E-31', '0.' + '0'.repeat(29) + '1'],
  [null, ''],
  ['', ''],
  ['bad', ''],
] as const)('XFUtility case gate and numeric-object normalization: %s', (input, expected) => {
  expect(numeric.getStringNumber(input)).toBe(expected);
});

test('every ASCII/control trim code is accepted; non-ASCII whitespace is not Java trim', () => {
  for (let code = 0; code <= 32; code++) {
    const space = String.fromCharCode(code);
    expect(numeric.parseDouble(space + '-1E2f' + space)).toBe(-100);
    expect(numeric.getStringNumber(space + '-1E2f' + space)).toBe('-100.0');
  }
  for (const space of ['\u00a0', '\u1680', '\u2003', '\u2028', '\u2029', '\u202f', '\ufeff'])
    expect(numeric.getStringNumber(space + '1E2' + space)).toBe('0');
});

test('hexadecimal parsing preserves generated IEEE754 binary64 identities across exponents', () => {
  const bits = new DataView(new ArrayBuffer(8));
  let seed = 0x6c077773;
  for (let at = 0; at < 512; at++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const high = seed;
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    bits.setUint32(0, high);
    bits.setUint32(4, seed);
    const biased = (high >>> 20) & 2047;
    if (biased === 2047) continue;
    const significand = (BigInt(high & 0xfffff) << 32n) | BigInt(seed) | (biased ? 1n << 52n : 0n);
    const power = biased ? biased - 1023 - 52 : -1074;
    const literal = (high >>> 31 ? '-' : '') + '0x' + significand.toString(16) + 'p' + power;
    expect(numeric.parseDouble(literal)).toBe(bits.getFloat64(0));
  }
});

test('suffixes are Double lexical decorations, not Float32 conversion or accepted trailing junk', () => {
  for (const suffix of ['d', 'D', 'f', 'F']) {
    expect(numeric.parseDouble('0.1' + suffix)).toBe(0.1);
    expect(numeric.parseDouble('1e100' + suffix)).toBe(1e100);
    expect(numeric.getStringNumber('1E3' + suffix)).toBe('1000.0');
    expect(numeric.getStringNumber('1E3' + suffix + suffix)).toBe('0');
  }
});

test.each([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])(
  'RV-S03-09: InputDialog Decimal=%i keeps its caller fallback separate from setter display',
  (decimal) => {
    const fields = createInputFieldAdapters(inputNumericText, isLongTransfer, numeric);
    const zero = decimal ? '0.' + '0'.repeat(decimal) : '0';
    const fallback = decimal <= 6 ? zero : '';
    const field: ScriptDialogField = {
      key: '0',
      parmID: 'N',
      caption: 'N',
      type: 'NUMERIC',
      area: 0,
      editable: true,
      size: 20,
      decimal,
      value: '',
      comment: '',
      items: [],
    };
    for (const input of ['', ' ', '\t\r\n', 'abc', 'letters', '+', 'NaN', 'Infinity', null])
      expect(fields.getStringNumber(input, decimal)).toBe(fallback);
    for (const [input, expected] of [
      ['badE', '0'],
      ['1E', '0'],
      ['1E+', '0'],
      ['1E3DD', '0'],
      ['0', '0'],
      ['0.0', '0.0'],
      ['-', '-'],
      ['.', '.'],
      ['1e3', '13'],
      ['1e-7', '1-7'],
      ['1E3D', '1000.0'],
      ['1E-40', '0.0'],
    ])
      expect(fields.getStringNumber(input, decimal)).toBe(expected);
    // A newly-created field is blank: Java Float.parseFloat("") throws at 7–9.
    if (decimal <= 6) expect(fields.getValue(field)).toBe(0);
    else expect(() => fields.getValue(field)).toThrow('数値');
    // setValue runs a formatter even when getStringNumber's fallback is empty.
    for (const input of ['', 'abc', null, 0, 'badE']) {
      field.value = fields.setValue(field, input);
      expect(field.value).toBe(zero);
      expect(fields.getValue(field)).toBe(0);
      expect(fields.getStringNumber('', decimal)).toBe(fallback);
    }
  },
);

test('input-dialog adapters share the same parser, case gate and component-number formatter', () => {
  const fields = createInputFieldAdapters(inputNumericText, isLongTransfer, numeric);
  for (const [input, expected] of [
    ['1E3D', '1000.0'],
    ['0x1Ep2', '120.0'],
    ['1e3', '13'],
    ['1E3\u00a0', '0'],
  ] as const)
    expect(fields.getStringNumber(input, 2)).toBe(expected);
  expect(inputNumericText('0x1Ep2', 2)).toBe('120.00');
  expect(inputNumericText(1e-40, 9)).toBe('0.000000000');
  expect(inputNumericText('1E309', 2)).toBe('0.00'); // formatted infinity is not a Double lexeme
  expect(() => inputNumericText('1E309', 0)).toThrow('整数形式');
});
