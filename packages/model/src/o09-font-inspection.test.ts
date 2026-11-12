import { expect, test } from 'vitest';
import { PDFDocument, StandardFonts, degrees } from 'pdf-lib';
import { inspectO09Fonts } from '../../../tests/fixtures/o09-font-inspection';
async function pdf(content: string, rotated = false) {
  const doc = await PDFDocument.create(),
    page = doc.addPage([200, 200]);
  const font = await doc.embedFont(StandardFonts.Helvetica),
    name = page.node.newFontDictionary('Helvetica', font.ref);
  if (rotated) page.setRotation(degrees(90));
  page.node.addContentStream(
    doc.context.register(doc.context.flateStream(content.replaceAll('/FONT', name.toString()))),
  );
  return inspectO09Fonts(await doc.save());
}
test('RV05 equal page and flattened text cannot hide a different actual line boundary', async () => {
  const ab_cd = await pdf('BT /FONT 12 Tf 1 0 0 1 10 180 Tm (ab) Tj 0 -20 Td (cd) Tj ET');
  const a_bcd = await pdf('BT /FONT 12 Tf 1 0 0 1 10 180 Tm (a) Tj 0 -20 Td (bcd) Tj ET');
  expect(ab_cd.pages).toHaveLength(1);
  expect(a_bcd.pages).toHaveLength(1);
  expect(ab_cd.pageTexts).toEqual(a_bcd.pageTexts);
  expect(ab_cd.pageTexts).toEqual(['abcd']);
  expect(ab_cd.pageLines).toEqual([['ab', 'cd']]);
  expect(a_bcd.pageLines).toEqual([['a', 'bcd']]);
  expect(ab_cd.pageLines).not.toEqual(a_bcd.pageLines);
});
test('RV05 Tj/TJ splitting and separate text objects on one baseline do not invent lines', async () => {
  const whole = await pdf('BT /FONT 12 Tf 1 0 0 1 10 180 Tm (ab) Tj 0 -20 Td (cd) Tj ET');
  const split = await pdf(
    'BT /FONT 12 Tf 1 0 0 1 10 180 Tm (a) Tj [(b)] TJ ET BT /FONT 12 Tf 1 0 0 1 10 160 Tm [(c) -20 (d)] TJ ET',
  );
  expect(split.pageTexts).toEqual(whole.pageTexts);
  expect(split.pageLines).toEqual(whole.pageLines);
});
test('RV05 actual Tm/Td/TD/T* and quote positioning retain repeated lines and literal whitespace', async () => {
  const result = await pdf(
    'BT /FONT 12 Tf 1 0 0 1 10 180 Tm ( a ) Tj 0 -20 TD (a) Tj T* (a) Tj (a) \' 0 0 (a) " ET',
  );
  expect(result.pageLines).toEqual([[' a ', 'a', 'a', 'a', 'a']]);
  expect(result.positionedPageLines[0]!.map((l) => l.y)).toEqual([180, 160, 140, 120, 100]);
});
test('RV05 displayed CTM and page rotation resolve real baseline positions', async () => {
  const ordinary = await pdf('BT /FONT 12 Tf 1 0 0 1 10 180 Tm (ab) Tj 0 -20 Td (cd) Tj ET');
  const transformed = await pdf(
    'q 0 1 -1 0 200 0 cm BT /FONT 12 Tf 1 0 0 1 10 180 Tm (ab) Tj 0 -20 Td (cd) Tj ET Q',
    true,
  );
  expect(transformed.pageLines).toEqual(ordinary.pageLines);
  expect(transformed.positionedPageLines[0]!.map((l) => l.y)).toEqual(
    ordinary.positionedPageLines[0]!.map((l) => l.y),
  );
});
test('RV05 invalid positioning fails closed instead of flattening an uncertain line', async () => {
  await expect(pdf('BT /FONT 12 Tf 1 0 10 Tm (a) Tj ET')).rejects.toThrow('positioning operands');
});
