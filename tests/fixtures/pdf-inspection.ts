import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { positionedPdfLines } from './o09-pdf-text-lines';
/** Word-content projection for ASCII/Latin1 pdf-lib fixtures, not a layout or
 * business-whitespace comparison. A consumed line-break space is represented by
 * one space only at an actual baseline transition. Same-baseline text/font/BT
 * splits do not add spaces. Raw inspectPdf.text and native O09 line readers are
 * deliberately unchanged; use those for exact data/layout assertions. */
export function spacedPdfText(input: Awaited<ReturnType<typeof inspectPdf>>) {
  let result = '';
  for (const page of input.pdf.getPages()) {
    const contents = page.node.Contents();
    const streams = (
      contents instanceof PDFArray ? contents.asArray() : contents ? [contents] : []
    ).map((ref) => {
      const stream = input.pdf.context.lookup(ref);
      if (!(stream instanceof PDFRawStream)) throw Error('Expected actual PDF content stream');
      return Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1');
    });
    const runs = positionedPdfLines(streams, (_font, bytes) => bytes.toString('latin1'), {
      rotation: page.getRotation().angle,
      size: page.getSize(),
    })
      .flatMap((line) => line.runs)
      .sort((a, b) => a.order - b.order);
    let previousY = NaN;
    for (const run of runs) {
      if (
        !(Math.abs(previousY - run.y) <= 0.01) &&
        result &&
        !/\s$/.test(result) &&
        !/^\s/.test(run.text)
      )
        result += ' ';
      result += run.text;
      previousY = run.y;
    }
  }
  return result;
}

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
