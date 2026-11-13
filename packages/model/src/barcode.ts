import bwip from 'bwip-js/generic';

export const barcodeTypes = ['EAN8', 'EAN13', '39', '128', 'NW7', 'PDF417'] as const;
export type BarcodeType = (typeof barcodeTypes)[number];
export class BarcodeError extends Error {
  constructor(
    public readonly kind: 'type' | 'value' | 'capacity',
    message: string,
  ) {
    super(message);
    this.name = 'BarcodeError';
  }
}
export type BarcodeRect = { x: number; y: number; width: number; height: number };
/** Top-left origin, X-module units. Includes quiet zones; no fonts, DOM, IO or PDF dependency. */
export type BarcodeRenderData = {
  type: BarcodeType;
  value: string;
  width: number;
  height: number;
  rectangles: BarcodeRect[];
};
const encoders: Record<BarcodeType, string> = {
  EAN8: 'ean8',
  EAN13: 'ean13',
  '39': 'code39',
  '128': 'code128',
  NW7: 'rationalizedCodabar',
  PDF417: 'pdf417',
};
/** EAN supplied value includes its check digit (same field lengths as EditCodes.HTML). */
export function eanCheckDigit(payload: string): string {
  if (!/^(?:\d{7}|\d{12})$/.test(payload))
    throw new BarcodeError('value', 'EAN payload must contain 7 or 12 digits.');
  let sum = 0;
  for (let index = payload.length - 1, weight = 3; index >= 0; index--, weight = 4 - weight)
    sum += Number(payload[index]) * weight;
  return String((10 - (sum % 10)) % 10);
}

/** iText 2.1.7 PdfEncodings.Cp437Conversion:608–677. Its String path
 * retains ASCII bytes and drops unmappable UTF-16 characters, without ECI.
 * This explicit table is independent of Windows/Mac locale or default charset. */
const cp437High =
  'ÇüéâäàåçêëèïîìÄÅ' +
  'ÉæÆôöòûùÿÖÜ¢£¥₧ƒ' +
  'áíóúñÑªº¿⌐¬½¼¡«»' +
  '░▒▓│┤╡╢╖╕╣║╗╝╜╛┐' +
  '└┴┬├─┼╞╟╚╔╩╦╠═╬╧' +
  '╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀' +
  'αßΓπΣσµτΦΘΩδ∞φε∩' +
  '≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0';
function pdf417Bytes(value: string): string {
  return Array.from(value, (char) => {
    if (char.charCodeAt(0) < 128) return char;
    const index = cp437High.indexOf(char);
    return index < 0 ? '' : String.fromCharCode(index + 128);
  }).join('');
}

/** XF290 default NW7; validation follows the actual symbology, not the help's broad “letters”. */
export function encodeBarcode(value: string, type: string = 'NW7'): BarcodeRenderData {
  if (!barcodeTypes.some((item) => item === type))
    throw new BarcodeError('type', 'Unknown barcode type: ' + type);
  const kind = type as BarcodeType;
  if (typeof value !== 'string' || !value.length)
    throw new BarcodeError('value', 'Barcode value is empty.');
  // A resource bound, not a promise that a symbology accepts this many characters.
  if (value.length > 4096)
    throw new BarcodeError('capacity', 'Barcode input exceeds 4096 characters.');
  if (kind === 'EAN8' || kind === 'EAN13') {
    const length = kind === 'EAN8' ? 8 : 13;
    if (
      !/^\d+$/.test(value) ||
      value.length !== length ||
      eanCheckDigit(value.slice(0, -1)) !== value.at(-1)
    )
      throw new BarcodeError(
        'value',
        `${kind} requires ${length} digits including a valid check digit.`,
      );
  }
  if (kind === '39' && !/^[0-9A-Z .\-$/+%]+$/.test(value))
    throw new BarcodeError(
      'value',
      'Code39 requires uppercase ASCII, digits, space or -.$/+%; no * sentinel.',
    );
  const nonAscii = Array.from(value).some((char) => char.charCodeAt(0) > 127);
  if (kind === '128' && nonAscii)
    throw new BarcodeError('value', 'Code128 requires ASCII (0..127).');
  if (kind === 'NW7') {
    value = value.toUpperCase();
    if (!/^[ABCD][0-9\-$:/.+]*[ABCD]$/.test(value))
      throw new BarcodeError(
        'value',
        'NW7 requires A/B/C/D start and stop, and digits or -$:/.+ inside.',
      );
  }
  // XFUtility PDF417 -> iText BarcodePDF417.setText(String):1028–1034
  // explicitly uses CP437. Keep input metadata/data unchanged; convert only here.
  if (
    kind === 'PDF417' &&
    Array.from(value).some((char) => char.length === 1 && /[\ud800-\udfff]/.test(char))
  )
    throw new BarcodeError('value', 'Invalid Unicode barcode text.');
  const bytes = kind === 'PDF417' ? pdf417Bytes(value) : value;
  // iText also emits a padded, text-empty symbol if conversion drops everything
  // (assemble/paintCode). BWIPP's text path forbids empty input; a raw text latch
  // is an equivalent no-data codeword, not a replacement payload character.
  const emptyPdf417 = kind === 'PDF417' && bytes === '';
  const text = emptyPdf417 ? '^900' : bytes;
  try {
    const options = {
      bcid: encoders[kind],
      text,
      binarytext: true,
      parse: false,
      parsefnc: false,
      raw: emptyPdf417,
      // iText does not enable optional Code39/Codabar checksums.
      includecheck: false,
    };
    const symbol = bwip.raw(options)[0]!;
    const rectangles: BarcodeRect[] = [];
    if ('pixs' in symbol) {
      const quiet = 2,
        rowHeight = 3;
      for (let y = 0; y < symbol.pixy; y++) {
        for (let x = 0; x < symbol.pixx;) {
          if (!symbol.pixs[y * symbol.pixx + x]) {
            x++;
            continue;
          }
          const start = x++;
          while (x < symbol.pixx && symbol.pixs[y * symbol.pixx + x]) x++;
          rectangles.push({
            x: start + quiet,
            y: y * rowHeight + quiet,
            width: x - start,
            height: rowHeight,
          });
        }
      }
      return {
        type: kind,
        value,
        width: symbol.pixx + quiet * 2,
        height: symbol.pixy * rowHeight + quiet * 2,
        rectangles,
      };
    }
    const quiet = 10,
      height = 30;
    let x = quiet;
    for (let index = 0; index < symbol.sbs.length; index++) {
      // BWIPP raw uses 3 for wide bars/spaces; iText defaults to a 2:1 ratio.
      const rawWidth = symbol.sbs[index]!;
      const width = (kind === '39' || kind === 'NW7') && rawWidth === 3 ? 2 : rawWidth;
      if (index % 2 === 0) rectangles.push({ x, y: 0, width, height });
      x += width;
    }
    return { type: kind, value, width: x + quiet, height, rectangles };
  } catch (error) {
    throw new BarcodeError('value', 'Barcode encoding failed: ' + String(error));
  }
}

/** Optional SVG convenience; PDF consumers can paint rectangles without an SVG parser. */
export function barcodeSvg(data: BarcodeRenderData): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${data.width} ${data.height}"><rect width="100%" height="100%" fill="white"/><g fill="black">` +
    data.rectangles
      .map((r) => `<rect x="${r.x}" y="${r.y}" width="${r.width}" height="${r.height}"/>`)
      .join('') +
    '</g></svg>'
  );
}
