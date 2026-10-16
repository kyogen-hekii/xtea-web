import { inflateRawSync } from 'node:zlib';

/** Test-side ZIP reader using the central directory, independent of the workbook writer. */
export function readXlsxEntries(bytes: Buffer): Record<string, Buffer> {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error('No ZIP end record');
  const files: Record<string, Buffer> = {};
  let offset = bytes.readUInt32LE(end + 16);
  for (let i = 0; i < bytes.readUInt16LE(end + 10); i++) {
    if (bytes.readUInt32LE(offset) !== 0x02014b50) throw new Error('Invalid ZIP central directory');
    const method = bytes.readUInt16LE(offset + 10),
      size = bytes.readUInt32LE(offset + 20),
      rawSize = bytes.readUInt32LE(offset + 24);
    const nameSize = bytes.readUInt16LE(offset + 28),
      extra = bytes.readUInt16LE(offset + 30),
      comment = bytes.readUInt16LE(offset + 32),
      local = bytes.readUInt32LE(offset + 42);
    const name = bytes.subarray(offset + 46, offset + 46 + nameSize).toString();
    if (bytes.readUInt32LE(local) !== 0x04034b50) throw new Error('Invalid ZIP local entry');
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const data = bytes.subarray(start, start + size);
    const raw = method === 8 ? inflateRawSync(data) : method === 0 ? data : undefined;
    if (!raw || raw.length !== rawSize) throw new Error('Invalid ZIP entry size/method');
    let crc = 0xffffffff;
    for (const value of raw) {
      crc ^= value;
      for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    if ((crc ^ 0xffffffff) >>> 0 !== bytes.readUInt32LE(offset + 16))
      throw new Error('Invalid ZIP CRC');
    files[name] = raw;
    offset += 46 + nameSize + extra + comment;
  }
  if (
    !files['xl/workbook.xml'] ||
    !files['xl/worksheets/sheet1.xml'] ||
    !files['[Content_Types].xml']
  )
    throw new Error('Not an XLSX workbook');
  return files;
}
/** Independent SpreadsheetML string readback: XML entities first, then one ST_Xstring escape pass.
 * In particular, an escaped underscore must not cause recursive _xHHHH_ decoding. */
export function readXlsxStrings(bytes: Buffer): Record<string, string> {
  const xml = readXlsx(bytes)['xl/worksheets/sheet1.xml']!;
  const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return Object.fromEntries(
    [...xml.matchAll(/<c\b[^>]*r="([^"]+)"[^>]*t="inlineStr"[^>]*>([\s\S]*?)<\/c>/g)].map(
      (cell) => [
        cell[1]!,
        [...cell[2]!.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)]
          .map((t) =>
            t[1]!
              .replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, entity: string) =>
                entity.startsWith('#')
                  ? String.fromCodePoint(
                      entity[1] === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1)),
                    )
                  : entities[entity]!,
              )
              .replace(/_x([\da-f]{4})_/gi, (_, hex: string) =>
                String.fromCharCode(parseInt(hex, 16)),
              ),
          )
          .join(''),
      ],
    ),
  );
}
export function readXlsx(bytes: Buffer): Record<string, string> {
  return Object.fromEntries(
    Object.entries(readXlsxEntries(bytes)).map(([name, data]) => [name, data.toString('utf8')]),
  );
}
