// Deterministic ZIP32/store writer for local staging. No timestamps, permissions or host paths.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
export function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}
export function safeName(name) {
  if (
    !name ||
    // eslint-disable-next-line no-control-regex -- ZIP paths cannot contain control bytes.
    /[\\:\x00-\x1f]/.test(name) ||
    name.split('/').some((p) => !p || p === '.' || p === '..')
  )
    throw new Error(`Unsafe archive path: ${name}`);
  return name;
}
export function zip(files) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, bytes] of [...files].sort(([a], [b]) => a.localeCompare(b, 'en'))) {
    const n = Buffer.from(safeName(name));
    if (n.length > 65535 || bytes.length > 0xffffffff) throw new Error('ZIP32 limit');
    const crc = crc32(bytes);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(0x800, 6);
    h.writeUInt16LE(33, 12); // 1980-01-01
    h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(bytes.length, 18);
    h.writeUInt32LE(bytes.length, 22);
    h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50);
    c.writeUInt16LE(20, 4);
    h.copy(c, 6, 4, 30);
    c.writeUInt32LE(offset, 42);
    local.push(h, n, bytes);
    central.push(c, n);
    offset += h.length + n.length + bytes.length;
  }
  if (files.size > 65535 || offset > 0xffffffff) throw new Error('ZIP32 limit');
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
// Accept only our bounded, uncompressed ZIP32 profile. Reject duplicates, traversal and corruption.
export function unzip(bytes, destination) {
  const files = new Map();
  let offset = 0;
  while (bytes.readUInt32LE(offset) === 0x04034b50) {
    if (bytes.readUInt16LE(offset + 6) !== 0x800 || bytes.readUInt16LE(offset + 8) !== 0)
      throw new Error('Unsupported ZIP entry');
    const size = bytes.readUInt32LE(offset + 18);
    if (size !== bytes.readUInt32LE(offset + 22)) throw new Error('ZIP size mismatch');
    const length = bytes.readUInt16LE(offset + 26);
    const extra = bytes.readUInt16LE(offset + 28);
    const name = safeName(bytes.subarray(offset + 30, offset + 30 + length).toString('utf8'));
    const start = offset + 30 + length + extra;
    const data = bytes.subarray(start, start + size);
    if (data.length !== size || crc32(data) !== bytes.readUInt32LE(offset + 14))
      throw new Error(`ZIP CRC mismatch: ${name}`);
    if (files.has(name)) throw new Error(`Duplicate ZIP entry: ${name}`);
    files.set(name, data);
    offset = start + size;
  }
  // Comparing canonical encoding validates central directory, counts, offsets and absence of trailing data.
  if (!zip(files).equals(bytes)) throw new Error('Noncanonical or corrupt ZIP directory');
  if (destination) {
    for (const [name, data] of files) {
      const path = resolve(destination, name);
      if (!path.startsWith(resolve(destination) + sep)) throw new Error('Unsafe extraction');
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, data, { flag: 'wx' });
    }
  }
  return files;
}
