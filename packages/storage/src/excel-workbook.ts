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
};
export type ExcelSheet = {
  name: string;
  font?: string;
  rows: ExcelCell[][];
  widths: number[];
  merges?: string[];
  heights?: Record<number, number>;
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
export function excelWorkbook(sheet: ExcelSheet): Buffer {
  if (
    sheet.rows.length > 100_000 ||
    sheet.widths.length > 512 ||
    sheet.rows.reduce((n, row) => n + row.length, 0) > 500_000
  )
    throw new StorageError('Excel出力の上限（10万行・50万セル・512列）を超えています。', 422);
  if (sheet.font && sheet.font.length > 240)
    throw new StorageError('Excelのフォント名は240文字以内です。', 422);
  const styles: { format: string; color: string; heading: boolean; align: string }[] = [];
  const styleIds = new Map<string, number>();
  const style = (cell: ExcelCell) => {
    const entry = {
      format: cell.format ?? (typeof cell.value === 'number' ? 'General' : '@'),
      color: rgb(cell.color),
      heading: !!cell.heading,
      align: cell.align ?? (cell.numeric || typeof cell.value === 'number' ? 'right' : 'left'),
    };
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
    imageBytes = 0;
  const pictures: { row: number; column: number; image: ExcelImage; media: number }[] = [];
  const media: ExcelImage[] = [];
  const rows = sheet.rows
    .map(
      (row, r) =>
        `<row r="${r + 1}"${sheet.heights?.[r] ? ` ht="${sheet.heights[r]}" customHeight="1"` : ''}>${row
          .map((cell, c) => {
            if (cell.image) {
              if (pictures.length >= 1000)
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
  if (!styles.length) style({ value: null });
  const styleXml = `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="${styles.length}">${styles.map((s, i) => `<numFmt numFmtId="${164 + i}" formatCode="${xml(s.format)}"/>`).join('')}</numFmts><fonts count="${styles.length}">${styles.map((s) => `<font><sz val="11"/><color rgb="${s.color}"/><name val="${spreadsheetXml(sheet.font || 'Yu Gothic')}"/>${s.heading ? '<b/>' : ''}</font>`).join('')}</fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFD3D3D3"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left style="thin"/><right style="thin"/><top style="thin"/><bottom style="thin"/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${styles.length}">${styles.map((s, i) => `<xf numFmtId="${164 + i}" fontId="${i}" fillId="${s.heading ? 2 : 0}" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="${s.align}" vertical="top" wrapText="1"/></xf>`).join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const ns = 'http://schemas.openxmlformats.org';
  const name =
    sheet.name
      .replace(/[\\/?*[\]:]/g, '_')
      .replace(/^'+|'+$/g, '')
      .slice(0, 31)
      .replace(/[\ud800-\udbff]$/, '') || 'Output';
  const files: Record<string, string | Buffer> = {
    '[Content_Types].xml': `<Types xmlns="${ns}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>${pictures.length ? `<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>` + [...new Set(media.map((image) => image.format))].map((format) => `<Default Extension="${format}" ContentType="image/${format}"/>`).join('') : ''}</Types>`,
    '_rels/.rels': `<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${ns}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${ns}/spreadsheetml/2006/main" xmlns:r="${ns}/officeDocument/2006/relationships"><sheets><sheet name="${spreadsheetXml(name)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${ns}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${ns}/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': styleXml,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${ns}/spreadsheetml/2006/main" xmlns:r="${ns}/officeDocument/2006/relationships"><sheetFormatPr defaultRowHeight="20"/><cols>${sheet.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.max(1, Math.min(255, w / 7))}" customWidth="1"/>`).join('')}</cols><sheetData>${rows}</sheetData>${sheet.merges?.length ? `<mergeCells count="${sheet.merges.length}">${sheet.merges.map((ref) => `<mergeCell ref="${xml(ref)}"/>`).join('')}</mergeCells>` : ''}<headerFooter><oddFooter>&amp;R${spreadsheetXml(sheet.name.replaceAll('&', '&&'))}  Page &amp;P / &amp;N</oddFooter></headerFooter>${pictures.length ? '<drawing r:id="rId1"/>' : ''}</worksheet>`,
  };
  if (pictures.length) {
    files['xl/worksheets/_rels/sheet1.xml.rels'] =
      `<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${ns}/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>`;
    files['xl/drawings/_rels/drawing1.xml.rels'] =
      `<Relationships xmlns="${ns}/package/2006/relationships">${media.map((image, i) => `<Relationship Id="rId${i + 1}" Type="${ns}/officeDocument/2006/relationships/image" Target="../media/image${i + 1}.${image.format}"/>`).join('')}</Relationships>`;
    const marker = (tag: string, row: number, col: number) =>
      `<xdr:${tag}><xdr:col>${col}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:${tag}>`;
    files['xl/drawings/drawing1.xml'] =
      `<xdr:wsDr xmlns:xdr="${ns}/drawingml/2006/spreadsheetDrawing" xmlns:a="${ns}/drawingml/2006/main" xmlns:r="${ns}/officeDocument/2006/relationships">${pictures.map((picture, i) => `<xdr:twoCellAnchor editAs="oneCell">${marker('from', picture.row, picture.column)}${marker('to', picture.row + 1, picture.column + (picture.image.columns ?? 1))}<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${i + 1}" name="Picture ${i + 1}"/><xdr:cNvPicPr/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId${picture.media + 1}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:twoCellAnchor>`).join('')}</xdr:wsDr>`;
    media.forEach((image, i) => {
      files[`xl/media/image${i + 1}.${image.format}`] = image.bytes;
    });
  }
  return workbookZip(files);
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
