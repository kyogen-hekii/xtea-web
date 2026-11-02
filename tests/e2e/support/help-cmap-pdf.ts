import { PDFDocument, PDFName, PDFString } from 'pdf-lib';

/** Real Japanese Type0/CID font input. No font/CMap bytes are copied: this
 * document needs the named CMap, now provided by reviewed application assets.
 * It must render Japanese glyphs, not merely publish an empty page. */
export async function japaneseCMapHelpPdf() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 180]);
  const descriptor = doc.context.register(
    doc.context.obj({
      Type: PDFName.of('FontDescriptor'),
      FontName: PDFName.of('HeiseiMin-W3'),
      Flags: 4,
      FontBBox: [-123, -257, 1001, 910],
      ItalicAngle: 0,
      Ascent: 880,
      Descent: -120,
      CapHeight: 700,
      StemV: 80,
    }),
  );
  const descendant = doc.context.register(
    doc.context.obj({
      Type: PDFName.of('Font'),
      Subtype: PDFName.of('CIDFontType0'),
      BaseFont: PDFName.of('HeiseiMin-W3'),
      DW: 1000,
      FontDescriptor: descriptor,
      CIDSystemInfo: {
        Registry: PDFString.of('Adobe'),
        Ordering: PDFString.of('Japan1'),
        Supplement: 5,
      },
    }),
  );
  const font = doc.context.register(
    doc.context.obj({
      Type: PDFName.of('Font'),
      Subtype: PDFName.of('Type0'),
      BaseFont: PDFName.of('HeiseiMin-W3'),
      Encoding: PDFName.of('UniJIS-UTF16-H'),
      DescendantFonts: [descendant],
    }),
  );
  page.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F1: font } }));
  // UTF-16BE 日本語, not a Latin-only standard-font fixture.
  page.node.set(
    PDFName.of('Contents'),
    doc.context.register(doc.context.flateStream('BT /F1 20 Tf 20 100 Td <65E5672C8A9E> Tj ET')),
  );
  return doc.save();
}

/** Genuinely incomplete PDF: the text references a font absent from Resources. */
export async function incompleteFontHelpPdf() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 180]);
  page.node.set(PDFName.of('Resources'), doc.context.obj({ Font: {} }));
  page.node.set(
    PDFName.of('Contents'),
    doc.context.register(
      doc.context.flateStream('BT /MissingFont 20 Tf 20 100 Td (Unrenderable text) Tj ET'),
    ),
  );
  return doc.save();
}
