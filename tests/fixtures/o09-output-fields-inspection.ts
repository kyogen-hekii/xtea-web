import sharp from 'sharp';
import { readBarcodes } from 'zxing-wasm/reader';
import { nativeBarcodeRasters } from './o09-output-inspection';
import { inspectO09Fonts } from './o09-font-inspection';
export async function nativeOutputBarcodePayload(pdf: Awaited<ReturnType<typeof inspectO09Fonts>>) {
  const rasters = await nativeBarcodeRasters(pdf);
  const result: { text: string; hex: string }[] = [];
  for (const raster of rasters) {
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
      { formats: ['PDF417'], textMode: 'Plain', maxNumberOfSymbols: 2 },
    );
    result.push(...codes.map((c) => ({ text: c.text, hex: Buffer.from(c.bytes).toString('hex') })));
  }
  return result;
}
/** Delivered CTM only, normalized to displayed page coordinates, no renderer callbacks. */
export function outputImagePositions(page: {
  streams: string[];
  rotation: number;
  size: { width: number; height: number };
}) {
  if (![0, 90].includes(page.rotation)) throw Error('Unadmitted rotation');
  let matrix = page.rotation === 90 ? [0, -1, 1, 0, 0, page.size.width] : [1, 0, 0, 1, 0, 0];
  const stack: number[][] = [],
    args: number[] = [],
    positions: { x: number; y: number; width: number; height: number }[] = [];
  for (const token of page.streams
    .join('\n')
    .matchAll(
      /\((?:[^()\\]|\\[\s\S])*\)|<[\da-fA-F\s]+>|\[[\s\S]*?\]|\/[\w.-]+|[-+]?(?:\d*\.\d+|\d+)|[A-Za-z]+/g,
    )) {
    const v = token[0];
    if (/^[-+]?(?:\d*\.\d+|\d+)$/.test(v)) {
      args.push(Number(v));
      continue;
    }
    if (v === 'q') stack.push([...matrix]);
    if (v === 'Q') {
      const prior = stack.pop();
      if (!prior) throw Error('Unbalanced state');
      matrix = prior;
    }
    if (v === 'cm') {
      if (args.length !== 6) throw Error('Invalid matrix');
      const a = matrix,
        n = args;
      matrix = [
        a[0]! * n[0]! + a[2]! * n[1]!,
        a[1]! * n[0]! + a[3]! * n[1]!,
        a[0]! * n[2]! + a[2]! * n[3]!,
        a[1]! * n[2]! + a[3]! * n[3]!,
        a[0]! * n[4]! + a[2]! * n[5]! + a[4]!,
        a[1]! * n[4]! + a[3]! * n[5]! + a[5]!,
      ];
    }
    if (v === 'Do')
      positions.push({ x: matrix[4]!, y: matrix[5]!, width: matrix[0]!, height: matrix[3]! });
    args.length = 0;
  }
  return positions;
}
