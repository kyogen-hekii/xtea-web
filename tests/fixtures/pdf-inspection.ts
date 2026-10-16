import { PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
/** Inspection only: decoded content operators and ToUnicode maps, not snapshots of renderer input. */
export async function inspectPdf(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes);
  const streams: string[] = [];
  for (const [, object] of pdf.context.enumerateIndirectObjects())
    if (object instanceof PDFRawStream) {
      try {
        streams.push(Buffer.from(decodePDFRawStream(object).decode()).toString('latin1'));
      } catch {
        /* Embedded font streams can use other filters. */
      }
    }
  const operators = streams.filter((stream) => stream.includes(' Tj'));
  const text = operators
    .flatMap((stream) =>
      [...stream.matchAll(/<([\da-f]+)>\s*Tj/gi)].map((m) =>
        Buffer.from(m[1]!, 'hex').toString('latin1'),
      ),
    )
    .join('');
  return { pdf, streams, operators, text, sizes: pdf.getPages().map((page) => page.getSize()) };
}
