import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import { PDFDict, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { inspectPdf } from './pdf-inspection';
prepareZXingModule({
  overrides: {
    wasmBinary: Uint8Array.from(
      readFileSync(createRequire(import.meta.url).resolve('zxing-wasm/reader/zxing_reader.wasm')),
    ),
  },
});

/** Test-only restricted PDF path rasterizer. Reads the delivered PDF's filled paths,
 * colors and matrices, NOT encoder render-data. Text/images/strokes are excluded.
 * Independent sharp SVG rasterization + ZXing-C++ decode catches bad PDF Y/scale/placement. */
export async function inspectReportGraphics(bytes: Uint8Array) {
  const result = await inspectPdf(bytes);
  const decoded: string[] = [];
  const decodedBytes: string[] = [];
  const rectangles: { x: number; y: number; width: number; height: number }[] = [];
  for (const stream of result.operators) {
    const shapes: string[] = [];
    const { width, height } = result.sizes[0]!;
    for (const match of stream.matchAll(/(?:^|\n)q\n([\s\S]*?)\nQ/g)) {
      const block = match[1]!;
      if (!/\nh\nf(?:\n|$)/.test(block)) continue;
      const fill = /(?:^|\n)([\d.]+) ([\d.]+) ([\d.]+) rg/.exec(block);
      if (!fill) continue;
      let tx = 0,
        ty = 0;
      for (const m of block.matchAll(/1 0 0 1 ([-\d.]+) ([-\d.]+) cm/g)) {
        tx += Number(m[1]);
        ty += Number(m[2]);
      }
      const points = [...block.matchAll(/(?:^|\n)([-\d.]+) ([-\d.]+) [ml](?=\n|$)/g)].map((p) => [
        Number(p[1]) + tx,
        Number(p[2]) + ty,
      ]);
      if (points.length < 3) continue;
      const xs = points.map((p) => p[0]!),
        ys = points.map((p) => p[1]!);
      const r = {
        x: Math.min(...xs),
        y: Math.min(...ys),
        width: Math.max(...xs) - Math.min(...xs),
        height: Math.max(...ys) - Math.min(...ys),
      };
      rectangles.push(r);
      const color = fill.slice(1).map((v) => Math.round(Number(v) * 255));
      shapes.push(
        `<rect x="${r.x}" y="${height - r.y - r.height}" width="${r.width}" height="${r.height}" fill="rgb(${color.join(',')})"/>`,
      );
    }
    const scale = 5;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width * scale}" height="${height * scale}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="white"/>${shapes.join('')}</svg>`;
    const raster = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer();
    const codes = await readBarcodes(
      {
        data: new Uint8ClampedArray(raster),
        width: width * scale,
        height: height * scale,
        colorSpace: 'srgb',
      },
      {
        formats: ['EAN8', 'EAN13', 'Code39Std', 'Code128', 'Codabar', 'PDF417'],
        textMode: 'Plain',
        maxNumberOfSymbols: 20,
      },
    );
    decoded.push(...codes.map((code) => code.text));
    decodedBytes.push(...codes.map((code) => Buffer.from(code.bytes).toString('hex')));
  }
  // Decode actual emitted glyph IDs through each resource's ToUnicode bfchar map.
  let unicodeText = '';
  for (const page of result.pdf.getPages()) {
    const fonts = page.node.Resources()!.lookup(PDFName.of('Font'), PDFDict);
    const maps = new Map<string, Map<string, string>>();
    for (const [name, ref] of fonts.entries()) {
      const font = result.pdf.context.lookup(ref, PDFDict);
      const cmap = result.pdf.context.lookup(font.get(PDFName.of('ToUnicode')));
      if (!(cmap instanceof PDFRawStream)) continue;
      const mapping = new Map<string, string>();
      const source = Buffer.from(decodePDFRawStream(cmap).decode()).toString();
      for (const block of source.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
        for (const pair of block[1]!.matchAll(/<([\da-f]+)>\s*<([\da-f]+)>/gi))
          mapping.set(
            pair[1]!.toUpperCase(),
            String.fromCharCode(...pair[2]!.match(/.{4}/g)!.map((hex) => parseInt(hex, 16))),
          );
      maps.set(name.toString(), mapping);
    }
    for (const stream of result.operators) {
      let mapping: Map<string, string> | undefined;
      for (const token of stream.matchAll(/(\/[\w-]+) [\d.]+ Tf|<([\da-f]+)>\s*Tj/gi)) {
        if (token[1]) mapping = maps.get(token[1]);
        else if (mapping)
          unicodeText += token[2]!
            .match(/.{4}/g)!
            .map((id) => mapping!.get(id.toUpperCase()) ?? '?')
            .join('');
      }
    }
  }
  return { ...result, decoded, decodedBytes, rectangles, unicodeText };
}
