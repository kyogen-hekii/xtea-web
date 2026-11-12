import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  decodePDFRawStream,
} from 'pdf-lib';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { readXlsx } from './read-xlsx';
prepareZXingModule({
  overrides: {
    wasmBinary: Uint8Array.from(
      readFileSync(createRequire(import.meta.url).resolve('zxing-wasm/reader/zxing_reader.wasm')),
    ),
  },
});
const decoded = (s: PDFRawStream) => Buffer.from(decodePDFRawStream(s).decode());
const numeric = (d: PDFDict, key: string) => d.lookup(PDFName.of(key), PDFNumber).asNumber();
function pdfString(token: string) {
  if (token.startsWith('<'))
    return new TextDecoder('windows-1252').decode(Buffer.from(token.slice(1, -1), 'hex'));
  const bytes: number[] = [];
  const text = token.slice(1, -1);
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '\\') {
      bytes.push(text.charCodeAt(i));
      continue;
    }
    const next = text[++i];
    if (next === '\r' || next === '\n') {
      if (next === '\r' && text[i + 1] === '\n') i++;
      continue;
    }
    if (next && /[0-7]/.test(next)) {
      let n = next;
      while (n.length < 3 && /[0-7]/.test(text[i + 1] ?? '')) n += text[++i];
      bytes.push(parseInt(n, 8));
    } else
      bytes.push(
        ({ n: 10, r: 13, t: 9, b: 8, f: 12 } as Record<string, number>)[next!] ??
          next!.charCodeAt(0),
      );
  }
  return new TextDecoder('windows-1252').decode(Uint8Array.from(bytes));
}
function textRuns(stream: string) {
  const atom = '\\((?:[^()\\\\]|\\\\[\\s\\S])*\\)|<[\\da-fA-F\\s]+>';
  const result: string[] = [];
  for (const match of stream.matchAll(
    new RegExp('(' + atom + ')\\s*Tj|\\[([\\s\\S]*?)\\]\\s*TJ', 'g'),
  )) {
    if (match[1]) result.push(pdfString(match[1]));
    else
      for (const item of match[2]!.matchAll(new RegExp(atom, 'g'))) result.push(pdfString(item[0]));
  }
  return result;
}
/** Actual page Contents, including native literal Tj/TJ and Web hex Tj; Latin/Cp1252 only.
 * Rotation is inspected separately: iText uses portrait MediaBox+Rotate90 for landscape. */
export async function inspectO09Pdf(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes);
  const pages = pdf.getPages().map((page) => {
    const contents = page.node.Contents();
    const refs = contents instanceof PDFArray ? contents.asArray() : contents ? [contents] : [];
    const streams = refs.map((ref) => {
      const object = pdf.context.lookup(ref);
      if (!(object instanceof PDFRawStream)) throw Error('Non-stream page Contents');
      return decoded(object).toString('latin1');
    });
    const size = page.getSize(),
      rotation = page.getRotation().angle;
    return {
      streams,
      runs: streams.flatMap(textRuns),
      size,
      rotation,
      displaySize: rotation % 180 ? { width: size.height, height: size.width } : size,
    };
  });
  const forms: { stream: string; width: number; height: number }[] = [],
    images: {
      width: number;
      height: number;
      filter: string;
      pixels?: string;
      raw: PDFRawStream;
    }[] = [];
  for (const [, object] of pdf.context.enumerateIndirectObjects())
    if (object instanceof PDFRawStream) {
      const subtype = object.dict.get(PDFName.of('Subtype'))?.toString();
      if (subtype === '/Form') {
        const box = object.dict
          .lookup(PDFName.of('BBox'), PDFArray)
          .asArray()
          .map((v) => (v as PDFNumber).asNumber());
        forms.push({
          stream: decoded(object).toString('latin1'),
          width: box[2]! - box[0]!,
          height: box[3]! - box[1]!,
        });
      }
      if (subtype === '/Image') {
        const filter = object.dict.get(PDFName.of('Filter'))?.toString() ?? '';
        images.push({
          width: numeric(object.dict, 'Width'),
          height: numeric(object.dict, 'Height'),
          filter,
          ...(filter.includes('FlateDecode') ? { pixels: decoded(object).toString('hex') } : {}),
          raw: object,
        });
      }
    }
  return { pdf, pages, forms, images };
}
/** Wrap original PDF CCITT Group4 bytes in TIFF; libtiff/ZXing inspect actual output pixels,
 * not barcode input or a re-encoded symbol. No external program/network/font is used. */
function faxTiff(image: PDFRawStream, width: number, height: number) {
  const parms = image.dict.lookup(PDFName.of('DecodeParms'), PDFDict);
  if (numeric(parms, 'K') !== -1) throw Error('Only captured Group4 image is admitted');
  const raw = Buffer.from(image.getContents()),
    count = 10,
    start = 8 + 2 + count * 12 + 4;
  const data = Buffer.alloc(start + raw.length);
  data.write('II');
  data.writeUInt16LE(42, 2);
  data.writeUInt32LE(8, 4);
  data.writeUInt16LE(count, 8);
  const tags = [
    [256, 4, width],
    [257, 4, height],
    [258, 3, 1],
    [259, 3, 4],
    [262, 3, parms.get(PDFName.of('BlackIs1'))?.toString() === 'true' ? 1 : 0],
    [273, 4, start],
    [277, 3, 1],
    [278, 4, height],
    [279, 4, raw.length],
    [293, 4, 0],
  ];
  tags.forEach(([tag, type, value], i) => {
    const at = 10 + i * 12;
    data.writeUInt16LE(tag!, at);
    data.writeUInt16LE(type!, at + 2);
    data.writeUInt32LE(1, at + 4);
    data.writeUInt32LE(value!, at + 8);
  });
  raw.copy(data, start);
  return data;
}
export async function nativeBarcodeRasters(inspected: Awaited<ReturnType<typeof inspectO09Pdf>>) {
  const rasters: Buffer[] = [];
  for (const form of inspected.forms) {
    const rectangles = [...form.stream.matchAll(/([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) re/g)];
    if (!rectangles.length) throw Error('Unsupported native barcode form');
    const shapes = rectangles.map(
      (m) =>
        `<rect x="${Number(m[1]) + 10}" y="${form.height - Number(m[2]) - Number(m[4]) + 10}" width="${m[3]}" height="${m[4]}" fill="black"/>`,
    );
    rasters.push(
      await sharp(
        Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil((form.width + 20) * 5)}" height="${Math.ceil((form.height + 20) * 5)}" viewBox="0 0 ${form.width + 20} ${form.height + 20}"><rect width="100%" height="100%" fill="white"/>${shapes.join('')}</svg>`,
        ),
      )
        .png()
        .toBuffer(),
    );
  }
  for (const image of inspected.images.filter((i) => i.filter === '/CCITTFaxDecode'))
    rasters.push(
      await sharp(faxTiff(image.raw, image.width, image.height))
        .resize(image.width * 5, image.height * 5, { kernel: 'nearest' })
        .extend({ top: 10, bottom: 10, left: 10, right: 10, background: 'white' })
        .png()
        .toBuffer(),
    );
  return rasters;
}
export async function decodeO09NativeBarcodes(
  inspected: Awaited<ReturnType<typeof inspectO09Pdf>>,
) {
  const texts: string[] = [];
  for (const raster of await nativeBarcodeRasters(inspected)) {
    const { data, info } = await sharp(raster)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const codes = await readBarcodes(
      {
        data: new Uint8ClampedArray(data),
        width: info.width,
        height: info.height,
        colorSpace: 'srgb',
      },
      {
        formats: ['EAN8', 'EAN13', 'Code39Std', 'Code128', 'Codabar', 'PDF417'],
        textMode: 'Plain',
        maxNumberOfSymbols: 2,
      },
    );
    texts.push(...codes.map((c) => c.text));
  }
  return texts;
}
function xmlText(text: string) {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return text
    .replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, v: string) =>
      v[0] === '#'
        ? String.fromCodePoint(v[1] === 'x' ? parseInt(v.slice(2), 16) : Number(v.slice(1)))
        : named[v]!,
    )
    .replace(/_x([\da-f]{4})_/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}
/** Shared-string and inline-string readback. Numeric XML lexemes remain strings (no IEEE loss). */
export function inspectO09Xlsx(bytes: Buffer) {
  const files = readXlsx(bytes),
    sheet = files['xl/worksheets/sheet1.xml']!,
    styles = files['xl/styles.xml']!;
  const shared = [
    ...(files['xl/sharedStrings.xml'] ?? '').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g),
  ].map((m) =>
    [...m[1]!.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => xmlText(t[1]!)).join(''),
  );
  const formats = new Map<string, string>([
    ['0', 'General'],
    ['1', '0'],
    ['2', '0.00'],
    ['3', '#,##0'],
    ['4', '#,##0.00'],
    ['49', '@'],
  ]);
  for (const m of styles.matchAll(/<numFmt\b([^>]*)\/?\s*>/g)) {
    const id = /numFmtId="(\d+)"/.exec(m[1]!)?.[1],
      code = /formatCode="([^"]*)"/.exec(m[1]!)?.[1];
    if (id && code) formats.set(id, xmlText(code));
  }
  const xfs = [
    ...(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] ?? '').matchAll(/<xf\b([^>]*)/g),
  ].map((m) => /numFmtId="(\d+)"/.exec(m[1]!)?.[1] ?? '0');
  const cells: Record<
    string,
    { type: string; value: string; format: string; storageType: string }
  > = {};
  // Admit self-closing cells as one physical cell; never consume the next cell's
  // closing tag or interpret an absent numeric value as Number('') === 0.
  for (const m of sheet.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const at = /\br="([^"]+)"/.exec(m[1]!)?.[1];
    if (!at) throw Error('Missing cell reference');
    const type = /\bt="([^"]+)"/.exec(m[1]!)?.[1] ?? 'n',
      style = Number(/\bs="(\d+)"/.exec(m[1]!)?.[1] ?? 0),
      body = m[2] ?? '',
      value = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? '';
    cells[at] = {
      type:
        type === 's' || type === 'inlineStr'
          ? 'string'
          : value === ''
            ? 'blank'
            : type === 'n'
              ? 'number'
              : type,
      storageType: type,
      value:
        type === 's'
          ? shared[Number(value)]!
          : type === 'inlineStr'
            ? [...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => xmlText(t[1]!)).join('')
            : xmlText(value),
      format: formats.get(xfs[style] ?? '0') ?? 'unknown:' + xfs[style],
    };
  }
  return { files, cells };
}
