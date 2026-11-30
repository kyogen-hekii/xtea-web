import { StorageError } from './errors';

export type ExcelImage = {
  bytes: Buffer;
  format: 'png' | 'jpeg' | 'gif' | 'bmp';
  columns?: number;
};
export type ExcelCell = {
  image?: ExcelImage;
  value: string | number | boolean | null;
  format?: string;
  color?: string;
  heading?: boolean;
  numeric?: boolean;
  align?: 'left' | 'right' | 'center';
  vertical?: 'top' | 'center' | 'bottom';
  rotate?: 90 | 180;
  wrap?: boolean;
  points?: number;
  fill?: 'gray' | 'dark' | 'none';
};
export type ExcelSheet = {
  name: string;
  font?: string;
  rows: ExcelCell[][];
  widths: number[];
  merges?: string[];
  heights?: Record<number, number>;
  rowHeight?: number;
  repeatHeader?: boolean;
  landscape?: boolean;
  printLabel?: string;
};
export const excelXml = (v: unknown) => {
  const text = String(v);
  // eslint-disable-next-line no-control-regex -- XML 1.0 forbids these scalars and lone surrogates.
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/u.test(text))
    throw new StorageError('Excel XMLで表現できない制御文字または不正なUnicodeがあります。', 422);
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
    .replaceAll('\r', '&#13;');
};
// ST_Xstring decodes _xHHHH_ in addition to XML entities. Protect every literal
// starting underscore, including overlapping tokens (_x005F_x0041_), in one pass.
const xml = excelXml;
export const spreadsheetXml = (value: string) =>
  xml(value.replace(/_(?=x[\da-f]{4}_)/gi, '_x005F_'));
export function excelColumn(index: number): string {
  let name = '';
  for (let n = index + 1; n; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}
const colors: Record<string, string> = {
  black: '000000',
  red: 'FF0000',
  blue: '0000FF',
  green: '008000',
  orange: 'FFA500',
  gray: '808080',
  grey: '808080',
  white: 'FFFFFF',
  yellow: 'FFFF00',
  cyan: '00FFFF',
  magenta: 'FF00FF',
  pink: 'FFC0CB',
  darkgray: '404040',
  lightgray: 'C0C0C0',
};
function rgb(value = 'black') {
  const color =
    colors[value.toLowerCase()] ??
    (/^#[\da-f]{6}$/i.test(value) ? value.slice(1).toUpperCase() : undefined);
  if (!color) throw new StorageError('Excel出力で未対応の文字色です: ' + value, 422);
  return 'FF' + color;
}

/** Minimal ECMA-376 workbook: no formula, hyperlink, macro, external relationship or local file API. */
export function excelWorkbook(input: ExcelSheet | readonly ExcelSheet[]): Buffer {
  const sheets = 'rows' in input ? [input] : input;
  if (
    !sheets.length ||
    sheets.length > 1000 ||
    sheets.reduce((n, sheet) => n + sheet.rows.length, 0) > 100_000 ||
    sheets.some(
      (sheet) => sheet.widths.length > 512 || sheet.rows.some((row) => row.length > 512),
    ) ||
    sheets.reduce((n, sheet) => n + sheet.rows.reduce((r, row) => r + row.length, 0), 0) > 500_000
  )
    throw new StorageError(
      'Excel出力の上限（1000シート・10万行・50万セル・512列）を超えています。',
      422,
    );
  const font = sheets[0]!.font || 'Yu Gothic';
  if (font.length > 240 || sheets.some((sheet) => (sheet.font || 'Yu Gothic') !== font))
    throw new StorageError('Excelのフォント名は全シート共通・240文字以内です。', 422);
  const cellStyle = (cell: ExcelCell) => ({
    format: cell.format ?? (typeof cell.value === 'number' ? 'General' : '@'),
    color: rgb(cell.color),
    heading: !!cell.heading,
    align: cell.align ?? (cell.numeric || typeof cell.value === 'number' ? 'right' : 'left'),
    vertical: cell.vertical ?? 'top',
    rotate: cell.rotate,
    wrap: cell.wrap ?? true,
    points: cell.points ?? 11,
    fill: cell.fill ?? (cell.heading ? 'gray' : 'none'),
  });
  const styles: ReturnType<typeof cellStyle>[] = [];
  const styleIds = new Map<string, number>();
  const style = (cell: ExcelCell) => {
    const entry = cellStyle(cell);
    const key = JSON.stringify(entry);
    if (!styleIds.has(key)) {
      if (styles.length >= 2048)
        throw new StorageError('Excel出力の書式数上限を超えています。', 422);
      styleIds.set(key, styles.length);
      styles.push(entry);
    }
    return styleIds.get(key)!;
  };
  let textBytes = 0,
    imageBytes = 0,
    pictureCount = 0;
  const media: ExcelImage[] = [];
  const ns = 'http://schemas.openxmlformats.org';
  const rels = (inner: string) =>
    `<Relationships xmlns="${ns}/package/2006/relationships">${inner}</Relationships>`;
  const rel = (id: number, kind: string, target: string) =>
    `<Relationship Id="rId${id}" Type="${ns}/officeDocument/2006/relationships/${kind}" Target="${target}"/>`;
  const override = (path: string, kind: string) =>
    `<Override PartName="/xl/${path}" ContentType="application/vnd.openxmlformats-officedocument.${kind}+xml"/>`;
  const files: Record<string, string | Buffer> = {};
  const overrides: string[] = [];
  const names = new Set<string>();
  const printTitles: string[] = [];
  const sheetTags = sheets.map((sheet, sheetIndex) => {
    const id = sheetIndex + 1;
    const pictures: { row: number; column: number; image: ExcelImage; media: number }[] = [];
    const rows = sheet.rows
      .map(
        (row, r) =>
          `<row r="${r + 1}"${sheet.heights?.[r] ? ` ht="${sheet.heights[r]}" customHeight="1"` : ''}>${row
            .map((cell, c) => {
              if (cell.image) {
                if (++pictureCount > 1000)
                  throw new StorageError('Excel画像は1000個以内です。', 422);
                let index = media.findIndex(
                  (image) =>
                    image.format === cell.image!.format && image.bytes.equals(cell.image!.bytes),
                );
                if (index < 0) {
                  imageBytes += cell.image.bytes.length;
                  if (
                    !cell.image.bytes.length ||
                    cell.image.bytes.length > 8 * 1024 * 1024 ||
                    imageBytes > 16 * 1024 * 1024
                  )
                    throw new StorageError('Excel画像は各8MiB・合計16MiB以内です。', 422);
                  index = media.length;
                  media.push(cell.image);
                }
                pictures.push({ row: r, column: c, image: cell.image, media: index });
              }
              const attributes = `r="${excelColumn(c)}${r + 1}" s="${style(cell)}"`;
              const value = cell.value;
              if (value === null) return `<c ${attributes}/>`;
              if (typeof value === 'number') {
                if (!Number.isFinite(value))
                  throw new StorageError('Excel出力に有限でない数値があります。', 422);
                return `<c ${attributes} t="n"><v>${value}</v></c>`;
              }
              if (typeof value === 'boolean')
                return `<c ${attributes} t="b"><v>${Number(value)}</v></c>`;
              if (value.length > 32767)
                throw new StorageError('Excelのセル文字数上限（32767）を超えています。', 422);
              textBytes += Buffer.byteLength(value);
              if (textBytes > 16 * 1024 * 1024)
                throw new StorageError('Excel出力は16MiB以内にしてください。', 422);
              // Explicit inline strings are safe even when beginning with =, +, -, @ or a URL.
              return `<c ${attributes} t="inlineStr"><is><t xml:space="preserve">${spreadsheetXml(value)}</t></is></c>`;
            })
            .join('')}</row>`,
      )
      .join('');
    const base = sheet.name.replace(/[\\/?*[\]:]/g, '_').replace(/^'+|'+$/g, '') || 'Output';
    const namePart = (length: number) =>
      base
        .slice(0, length)
        .replace(/[\ud800-\udbff]$/, '')
        .replace(/'+$/, '') || 'Output';
    let name = namePart(31);
    for (let n = 2; names.has(name.toLowerCase()); n++) {
      const suffix = ` (${n})`;
      name = namePart(31 - suffix.length) + suffix;
    }
    names.add(name.toLowerCase());
    if (sheet.repeatHeader)
      printTitles.push(
        `<definedName name="_xlnm.Print_Titles" localSheetId="${sheetIndex}">${spreadsheetXml(`'${name.replaceAll("'", "''")}'!$1:$1`)}</definedName>`,
      );
    const page = sheet.landscape
      ? '<pageMargins left="0.3" right="0.3" top="0.5" bottom="0.5" header="0.2" footer="0.2"/><pageSetup paperSize="9" orientation="landscape"/>'
      : '';
    overrides.push(override(`worksheets/sheet${id}.xml`, 'spreadsheetml.worksheet'));
    files[`xl/worksheets/sheet${id}.xml`] =
      `<worksheet xmlns="${ns}/spreadsheetml/2006/main" xmlns:r="${ns}/officeDocument/2006/relationships"><sheetFormatPr defaultRowHeight="${sheet.rowHeight ?? 20}"/><cols>${sheet.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.max(1, Math.min(255, w / 7))}" customWidth="1"/>`).join('')}</cols><sheetData>${rows}</sheetData>${sheet.merges?.length ? `<mergeCells count="${sheet.merges.length}">${sheet.merges.map((ref) => `<mergeCell ref="${xml(ref)}"/>`).join('')}</mergeCells>` : ''}${page}<headerFooter><oddFooter>&amp;R${spreadsheetXml((sheet.printLabel ?? sheet.name).replaceAll('&', '&&'))}  Page &amp;P / &amp;N</oddFooter></headerFooter>${pictures.length ? '<drawing r:id="rId1"/>' : ''}</worksheet>`;
    if (pictures.length) {
      overrides.push(override(`drawings/drawing${id}.xml`, 'drawing'));
      files[`xl/worksheets/_rels/sheet${id}.xml.rels`] = rels(
        rel(1, 'drawing', `../drawings/drawing${id}.xml`),
      );
      files[`xl/drawings/_rels/drawing${id}.xml.rels`] = rels(
        [...new Set(pictures.map((picture) => picture.media))]
          .map((i) => rel(i + 1, 'image', `../media/image${i + 1}.${media[i]!.format}`))
          .join(''),
      );
      files[`xl/drawings/drawing${id}.xml`] = drawingXml(ns, pictures);
    }
    return `<sheet name="${spreadsheetXml(name)}" sheetId="${id}" r:id="rId${id}"/>`;
  });
  if (!styles.length) style({ value: null });
  const styleXml = `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="${styles.length}">${styles.map((s, i) => `<numFmt numFmtId="${164 + i}" formatCode="${xml(s.format)}"/>`).join('')}</numFmts><fonts count="${styles.length}">${styles.map((s) => `<font><sz val="${s.points}"/><color rgb="${s.color}"/><name val="${spreadsheetXml(font)}"/>${s.heading ? '<b/>' : ''}</font>`).join('')}</fonts><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFD3D3D3"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FF404040"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left style="thin"/><right style="thin"/><top style="thin"/><bottom style="thin"/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${styles.length}">${styles.map((s, i) => `<xf numFmtId="${164 + i}" fontId="${i}" fillId="${s.fill === 'dark' ? 3 : s.fill === 'gray' ? 2 : 0}" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="${s.align}" vertical="${s.vertical}" wrapText="${Number(s.wrap)}"${s.rotate ? ` textRotation="${s.rotate}"` : ''}/></xf>`).join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  files['[Content_Types].xml'] =
    `<Types xmlns="${ns}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${override('workbook.xml', 'spreadsheetml.sheet.main')}${override('styles.xml', 'spreadsheetml.styles')}${overrides.join('')}${[...new Set(media.map((image) => image.format))].map((format) => `<Default Extension="${format}" ContentType="image/${format}"/>`).join('')}</Types>`;
  files['_rels/.rels'] = rels(rel(1, 'officeDocument', 'xl/workbook.xml'));
  files['xl/workbook.xml'] =
    `<workbook xmlns="${ns}/spreadsheetml/2006/main" xmlns:r="${ns}/officeDocument/2006/relationships"><sheets>${sheetTags.join('')}</sheets>${printTitles.length ? `<definedNames>${printTitles.join('')}</definedNames>` : ''}</workbook>`;
  files['xl/_rels/workbook.xml.rels'] = rels(
    sheetTags.map((_, i) => rel(i + 1, 'worksheet', `worksheets/sheet${i + 1}.xml`)).join('') +
      rel(sheets.length + 1, 'styles', 'styles.xml'),
  );
  files['xl/styles.xml'] = styleXml;
  media.forEach((image, i) => {
    files[`xl/media/image${i + 1}.${image.format}`] = image.bytes;
  });
  return workbookZip(files);
}

function drawingXml(
  ns: string,
  pictures: { row: number; column: number; image: ExcelImage; media: number }[],
) {
  const marker = (tag: string, row: number, col: number) =>
    `<xdr:${tag}><xdr:col>${col}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:${tag}>`;
  return `<xdr:wsDr xmlns:xdr="${ns}/drawingml/2006/spreadsheetDrawing" xmlns:a="${ns}/drawingml/2006/main" xmlns:r="${ns}/officeDocument/2006/relationships">${pictures.map((picture, i) => `<xdr:twoCellAnchor editAs="oneCell">${marker('from', picture.row, picture.column)}${marker('to', picture.row + 1, picture.column + (picture.image.columns ?? 1))}<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${i + 1}" name="Picture ${i + 1}"/><xdr:cNvPicPr/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId${picture.media + 1}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:twoCellAnchor>`).join('')}</xdr:wsDr>`;
}

export function workbookCrc32(data: Buffer) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let b = 0; b < 8; b++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}
/** Stored ZIP entries: bounded output needs no compression dependency or filesystem lifecycle. */
export function workbookZip(files: Record<string, string | Buffer>): Buffer {
  const local: Buffer[] = [],
    central: Buffer[] = [];
  let offset = 0,
    centralSize = 0;
  for (const [path, text] of Object.entries(files)) {
    const name = Buffer.from(path),
      data = Buffer.from(text),
      crc = workbookCrc32(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6);
    header.writeUInt16LE(33, 12);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x800, 8);
    entry.writeUInt16LE(33, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    local.push(header, name, data);
    central.push(entry, name);
    offset += header.length + name.length + data.length;
    centralSize += entry.length + name.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  const result = Buffer.concat([...local, ...central, end]);
  if (result.length > 32 * 1024 * 1024)
    throw new StorageError('Excelファイルは32MiB以内にしてください。', 422);
  return result;
}
