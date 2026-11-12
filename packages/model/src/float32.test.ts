import { expect, test } from 'vitest';
import { javaFloatString, javaFloatDecimalString, parseFiniteFloat32 } from './float32';
import { legacyFloatTexts } from '../../../tests/fixtures/sql-real-decimal';

// SQLReal.getString -> Float.toString. ADR 0006 permits the old Java 8
// digit-selection differences below, NOT a widened-binary64 value or rounding.
test.each([
  [0, '0.0'],
  [-0, '-0.0'],
  [Math.fround(1.2), '1.2'],
  [Math.fround(-0.1), '-0.1'],
  [Math.fround(123456.5), '123456.5'],
  [Math.fround(0.001), '0.001'],
  [Math.fround(0.0001), '1.0E-4'],
  [Math.fround(1e7), '1.0E7'],
  [Math.fround(1.401298464324817e-45), '1.4E-45'],
  [Math.fround(3.4028234663852886e38), '3.4028235E38'],
] as const)('binary32 display %s keeps its value and Java notation', (value, expected) => {
  const text = javaFloatString(value);
  expect(text).toBe(expected);
  expect(Object.is(parseFiniteFloat32(text), value)).toBe(true);
});
test.each([
  ['1.17549435E-38', '1.1754944E-38'],
  ['9.9999998E12', '1.0E13'],
])(
  'ADR 0006 retains legacy %s versus accepted shortest %s, never decimal-cast equivalence',
  (legacy, accepted) => {
    const value = parseFiniteFloat32(legacy);
    expect(javaFloatString(value)).toBe(accepted);
    expect(parseFiniteFloat32(accepted)).toBe(value);
  },
);
test.each(legacyFloatTexts)(
  'numeric legacy Float text %s -> %s, independent of display',
  (input, expected) => {
    const value = parseFiniteFloat32(input);
    expect(javaFloatDecimalString(value)).toBe(expected);
    expect(Object.is(parseFiniteFloat32(expected), value)).toBe(true);
  },
);
test('numeric digit selection round-trips finite binary32 bit patterns across all exponent bands', () => {
  const view = new DataView(new ArrayBuffer(4));
  let word = 0x12345678;
  for (let i = 0; i < 25000; i++) {
    word = (Math.imul(word, 1664525) + 1013904223) >>> 0;
    view.setUint32(0, word);
    const value = view.getFloat32(0);
    if (Number.isFinite(value))
      expect(
        Object.is(parseFiniteFloat32(javaFloatDecimalString(value)), value),
        word.toString(16),
      ).toBe(true);
  }
});
test.each([1.2, Infinity, NaN])(
  'numeric legacy text rejects a non-canonical binary32: %s',
  (value) => {
    expect(() => javaFloatDecimalString(value)).toThrow('binary32');
  },
);

test.each([1.2, Infinity, NaN])('presentation refuses a non-canonical binary32: %s', (value) => {
  expect(() => javaFloatString(value)).toThrow('binary32');
});
