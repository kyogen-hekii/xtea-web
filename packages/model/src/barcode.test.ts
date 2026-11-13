import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { prepareZXingModule, readBarcodes, type ReadInputBarcodeFormat } from 'zxing-wasm/reader';
import {
  encodeBarcode,
  barcodeSvg,
  BarcodeError,
  eanCheckDigit,
  type BarcodeRenderData,
} from './barcode';
// Never download WASM: independent ZXing-C++ decoder is pinned and loaded locally.
prepareZXingModule({
  overrides: {
    wasmBinary: Uint8Array.from(
      readFileSync(createRequire(import.meta.url).resolve('zxing-wasm/reader/zxing_reader.wasm')),
    ),
  },
});

// Independent decoder consumes only rasterized public rectangles (not bwip raw/codewords).
async function decode(data: BarcodeRenderData, format: ReadInputBarcodeFormat) {
  const scale = 3,
    width = Math.ceil(data.width * scale),
    height = Math.ceil(data.height * scale);
  const pixels = new Uint8ClampedArray(width * height * 4).fill(255);
  for (const r of data.rectangles)
    for (let y = Math.round(r.y * scale); y < Math.round((r.y + r.height) * scale); y++)
      for (let x = Math.round(r.x * scale); x < Math.round((r.x + r.width) * scale); x++)
        pixels.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 3);
  const results = await readBarcodes(
    { data: pixels, width, height, colorSpace: 'srgb' },
    { formats: [format], textMode: 'Plain' },
  );
  expect(results).toHaveLength(1);
  return results[0]!.text;
}
const cases = [
  ['EAN8', '96385074', 'EAN8'],
  ['EAN13', '4006381333931', 'EAN13'],
  ['39', 'HELLO-123 $/+%', 'Code39Std'],
  ['128', 'Mixed case 1234567890123', 'Code128'],
  ['NW7', 'A12345-$:/.+B', 'Codabar'],
  ['PDF417', 'Offline reusable data 12345678901234567890', 'PDF417'],
] as const;
test.each(cases)('%s vector decodes independently', async (type, value, format) => {
  const data = encodeBarcode(value, type);
  expect(await decode(data, format)).toBe(value);
  expect(data.rectangles.length).toBeGreaterThan(10);
  for (const r of data.rectangles) {
    expect(r.width).toBeGreaterThan(0);
    expect(r.x).toBeGreaterThanOrEqual(0);
    expect(r.y).toBeGreaterThanOrEqual(0);
    expect(r.x + r.width).toBeLessThanOrEqual(data.width);
    expect(r.y + r.height).toBeLessThanOrEqual(data.height);
  }
  expect(barcodeSvg(data)).toContain('viewBox="0 0 ');
  expect(encodeBarcode(value, type)).toEqual(data);
});
test('O09-1113A-05 PDF417 uses iText CP437 bytes, drops unmappable text, and never parses caret instructions', async () => {
  for (const [text, expected] of [
    ['日本語 café', ' caf\u0082'],
    ['literal ^ECI000026 ^065', 'literal ^ECI000026 ^065'],
    ['é€😀', '\u0082'],
    ['A中B😀C', 'ABC'],
    ['Çüé', '\u0080\u0081\u0082'],
  ])
    expect(await decode(encodeBarcode(text!, 'PDF417'), 'PDF417')).toBe(expected);
  expect(encodeBarcode('日本語', 'PDF417').rectangles.length).toBeGreaterThan(0);
  expect(() => encodeBarcode('x'.repeat(4097), 'PDF417')).toThrow('4096');
  expect(() => encodeBarcode('x'.repeat(4000), 'PDF417')).toThrow(BarcodeError);
  expect(() => encodeBarcode('\ud800', 'PDF417')).toThrow('Unicode');
});
test('EAN structure, checksums, leading zero, all-zero and incorrect checksums', async () => {
  expect(eanCheckDigit('9638507')).toBe('4');
  expect(eanCheckDigit('400638133393')).toBe('1');
  for (const [value, type, format, modules] of [
    ['00000000', 'EAN8', 'EAN8', 67],
    ['0123456789012', 'EAN13', 'EAN13', 95],
  ] as const) {
    const data = encodeBarcode(value, type);
    expect(data.width - 20).toBe(modules);
    expect(await decode(data, format)).toBe(value);
  }
  for (const [value, type] of [
    ['96385075', 'EAN8'],
    ['4006381333932', 'EAN13'],
    ['1234567', 'EAN8'],
    ['123456789012', 'EAN13'],
    ['1234567A', 'EAN8'],
  ])
    expect(() => encodeBarcode(value!, type!)).toThrow('check digit');
  expect(() => eanCheckDigit('12')).toThrow();
});
test('alphabets, default NW7 start/stop and control characters; no silent substitutions', async () => {
  expect(encodeBarcode('a12b')).toEqual(encodeBarcode('A12B', 'NW7'));
  expect(await decode(encodeBarcode('A12B'), 'Codabar')).toBe('A12B');
  expect(await decode(encodeBarcode('ABC\x01xyz', '128'), 'Code128')).toBe('ABC\x01xyz');
  for (const [type, value] of [
    ['39', 'abc'],
    ['39', '*A*'],
    ['39', '日本'],
    ['128', '日本'],
    ['128', 'é'],
    ['NW7', '123'],
    ['NW7', 'A1XB'],
    ['NW7', 'AA1B'],
    ['NW7', '日本'],
    ['EAN8', '１２３４５６７８'],
    ['PDF417', ''],
  ])
    expect(() => encodeBarcode(value!, type!)).toThrow(BarcodeError);
  expect(() => encodeBarcode('A12B', 'QR')).toThrow('Unknown barcode');
});
