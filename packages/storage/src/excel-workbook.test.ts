import { expect, test } from 'vitest';
import { readXlsxEntries } from '../../../tests/fixtures/read-xlsx';
import { excelWorkbook } from './excel-workbook';
import { openExchangeWorkbook } from './exchange-xlsx';

const cell = { value: '=not a formula' };
const sheet = { name: 'duplicate', widths: [150], rows: [[cell]] };
test('R32 single-sheet API retains inline strings, the styles relationship and sheet layout', () => {
  const entries = readXlsxEntries(excelWorkbook({ ...sheet, merges: ['A2:B2'] }));
  expect(entries['xl/workbook.xml']?.toString()).toContain('sheetId="1" r:id="rId1"');
  expect(entries['xl/_rels/workbook.xml.rels']?.toString()).toContain('Id="rId2"');
  const xml = entries['xl/worksheets/sheet1.xml']!.toString();
  expect(xml).toContain('t="inlineStr"');
  expect(xml).toContain('=not a formula');
  expect(xml).toContain('mergeCell ref="A2:B2"');
});

test('multiple worksheets have isolated drawings, unique names and deduplicated bytes', () => {
  const bytes = Buffer.from('fixture media');
  const picture = { value: null, image: { format: 'png' as const, bytes } };
  const entries = readXlsxEntries(
    excelWorkbook([
      { ...sheet, rows: [[picture]] },
      { ...sheet, name: 'Duplicate', rows: [[cell], [picture]] },
    ]),
  );
  expect(entries['xl/workbook.xml']?.toString()).toContain(
    'name="Duplicate (2)" sheetId="2" r:id="rId2"',
  );
  expect(entries['xl/worksheets/_rels/sheet2.xml.rels']?.toString()).toContain(
    '../drawings/drawing2.xml',
  );
  expect(entries['xl/drawings/drawing2.xml']?.toString()).toContain('<xdr:row>1</xdr:row>');
  expect(entries['xl/drawings/_rels/drawing2.xml.rels']?.toString()).toContain(
    '../media/image1.png',
  );
  expect(Object.keys(entries).filter((path) => path.startsWith('xl/media/'))).toEqual([
    'xl/media/image1.png',
  ]);
  expect(entries['xl/media/image1.png']).toEqual(bytes);
  expect(() => excelWorkbook([])).toThrow();
});

test('exchange edits typed cells in a multi-sheet workbook without losing page setup', () => {
  const literal = '_x0041_\r\n日本語';
  const book = openExchangeWorkbook(
    excelWorkbook([
      sheet,
      {
        name: 'Data',
        landscape: true,
        widths: [100, 100, 100],
        rows: [[{ value: literal }, { value: 42 }, { value: true }]],
      },
    ]),
  );
  expect(book.count).toBe(2);
  expect(book.get(0, 0, 0)).toBe(cell.value);
  expect(book.get(1, 0, 0)).toBe(literal);
  expect(book.get(1, 0, 1)).toBe(42);
  expect(book.get(1, 0, 2)).toBe(true);
  expect(book.set(1, 0, 1, 43)).toBe(true);
  const saved = book.save();
  expect(openExchangeWorkbook(saved).get(1, 0, 1)).toBe(43);
  const entries = readXlsxEntries(saved);
  expect(entries['xl/worksheets/sheet2.xml']?.toString()).toContain('orientation="landscape"');
});
