import { StorageError } from './errors';
import {
  exchangeCellLimit,
  exchangeColumnLimit,
  exchangeLimit,
  exchangeRowLimit,
} from './exchange-text';
import { excelDateSerial, numberFormat, serialDate } from './exchange-xlsx';

const invalid = () => new StorageError('Excel XLS: 不正または未対応のBIFF8ブックです。', 422);
const end = 0xfffffffe;
const free = 0xffffffff;
const fatSector = 0xfffffffd;

/** MS-CFB v3: locate the Workbook stream without exposing directory names as paths.
 * An admitted write scatters the same-length stream back into its original sectors. */
function workbookStream(input: Uint8Array) {
  const file = Buffer.from(input);
  const size = 512;
  if (
    file.length < size * 3 ||
    file.length > exchangeLimit ||
    file.length % size ||
    file.subarray(0, 8).toString('hex') !== 'd0cf11e0a1b11ae1' ||
    file.readUInt16LE(26) !== 3 ||
    file.readUInt16LE(28) !== 0xfffe ||
    file.readUInt16LE(30) !== 9 ||
    file.readUInt16LE(32) !== 6 ||
    file.readUInt32LE(56) !== 4096 ||
    file.readUInt32LE(72) !== 0
  )
    throw invalid();
  const sectors = file.length / size - 1;
  const sector = (index: number) => {
    if (index >= sectors) throw invalid();
    return file.subarray((index + 1) * size, (index + 2) * size);
  };
  const fatCount = file.readUInt32LE(44);
  if (!fatCount || fatCount > 109) throw invalid();
  const fatIds = Array.from({ length: fatCount }, (_, i) => file.readUInt32LE(76 + i * 4));
  if (new Set(fatIds).size !== fatCount) throw invalid();
  const fat = Buffer.concat(fatIds.map(sector));
  if (fat.length < sectors * 4 || fatIds.some((i) => fat.readUInt32LE(i * 4) !== fatSector))
    throw invalid();
  const used = new Set(fatIds);
  const chain = (first: number, max: number, allocation: Buffer = fat, mini?: Buffer) => {
    const parts: Buffer[] = [];
    const seen = mini ? new Set<number>() : used;
    for (let id = first; id !== end; id = allocation.readUInt32LE(id * 4)) {
      const offset = id * 64;
      if (
        parts.length >= max ||
        id >= allocation.length / 4 ||
        seen.has(id) ||
        (mini && offset + 64 > mini.length)
      )
        throw invalid();
      seen.add(id);
      parts.push(mini ? mini.subarray(offset, offset + 64) : sector(id));
    }
    return { bytes: Buffer.concat(parts), parts };
  };
  const dir = chain(file.readUInt32LE(48), 64).bytes;
  const root = dir.subarray(0, 128);
  if (root[66] !== 5) throw invalid();
  const stream = (entry: Buffer, unit: number, allocation?: Buffer, mini?: Buffer) => {
    const length = entry.readUInt32LE(120);
    if (entry.readUInt32LE(124) || length > exchangeLimit) throw invalid();
    const count = Math.ceil(length / unit);
    const { bytes, parts } = chain(entry.readUInt32LE(116), count, allocation, mini);
    if (bytes.length !== count * unit) throw invalid();
    const data = bytes.subarray(0, length);
    return {
      data,
      flush() {
        for (const [index, part] of parts.entries()) data.copy(part, 0, index * unit);
      },
    };
  };
  let book: Buffer | undefined;
  const scan = [root.readUInt32LE(76)];
  const entries = new Set<number>();
  while (scan.length) {
    const id = scan.pop()!;
    if (id === free) continue;
    if (!id || id >= dir.length / 128 || entries.has(id)) throw invalid();
    entries.add(id);
    const entry = dir.subarray(id * 128, (id + 1) * 128);
    scan.push(entry.readUInt32LE(68), entry.readUInt32LE(72));
    if (entry[66] === 1) continue; // a separate storage, not the root's Workbook
    if (entry[66] !== 2) throw invalid();
    const n = entry.readUInt16LE(64);
    if (n < 2 || n > 64 || n % 2 || entry.readUInt16LE(n - 2) !== 0) throw invalid();
    if (entry.toString('utf16le', 0, n - 2).toLowerCase() !== 'workbook') continue;
    if (book) throw invalid();
    book = entry;
  }
  if (!book) throw invalid();
  // Additional streams can carry signatures/macros or overlap with Workbook
  // in a malformed container. Keep these containers in the read-only profile.
  const writable = entries.size === 1;
  if (book.readUInt32LE(120) >= 4096) {
    const workbook = stream(book, size);
    return {
      book: workbook.data,
      writable,
      save: () => {
        workbook.flush();
        return file;
      },
    };
  }
  const count = file.readUInt32LE(64);
  if (!count || count > 256) throw invalid();
  const minifat = chain(file.readUInt32LE(60), count).bytes;
  if (minifat.length !== count * size) throw invalid();
  const mini = stream(root, size);
  const workbook = stream(book, 64, minifat, mini.data);
  return {
    book: workbook.data,
    writable,
    save: () => {
      workbook.flush();
      mini.flush();
      return file;
    },
  };
}

const worksheetMetadata = new Set([
  0x000c, 0x000d, 0x000f, 0x0010, 0x0011, 0x0012, 0x0013, 0x0014, 0x0015, 0x0019, 0x001a, 0x001b,
  0x001d, 0x0026, 0x0027, 0x0028, 0x0029, 0x002a, 0x002b, 0x0041, 0x0055, 0x005d, 0x005f, 0x007d,
  0x0080, 0x0081, 0x0082, 0x0083, 0x0084, 0x00a1, 0x00ab, 0x00d7, 0x00dd, 0x00e5, 0x00ec, 0x00ed,
  0x00ef, 0x01b6, 0x01b8, 0x01ba, 0x0200, 0x020b, 0x0225, 0x023e, 0x0867, 0x0868, 0x088e,
]);
const biffUnicode = new TextDecoder('utf-16le', { fatal: true, ignoreBOM: true });
function str(bytes: Buffer, start: number, length: number, rich: boolean) {
  if (start >= bytes.length) throw invalid();
  const flags = bytes[start++]!;
  if (flags & ~(rich ? 13 : 1)) throw invalid();
  const runs = flags & 8 ? bytes.readUInt16LE(start) : 0;
  if (flags & 8) start += 2;
  const ext = flags & 4 ? bytes.readUInt32LE(start) : 0;
  if (flags & 4) start += 4;
  const stop = start + length * (flags & 1 ? 2 : 1);
  const next = stop + runs * 4 + ext;
  if (next > bytes.length) throw invalid();
  const value =
    flags & 1
      ? biffUnicode.decode(bytes.subarray(start, stop))
      : bytes.toString('latin1', start, stop);
  return { value, next };
}

type Cell = string | number | boolean;
const unavailable = (detail: string) => new StorageError('Excel XLS: ' + detail, 422);
/** Bounded BIFF8 worksheet reads and fixed-width edits of existing values.
 * No record relocation, formula evaluation, or transplantation to XLSX. */
export function openExchangeXls(input: Uint8Array) {
  try {
    const container = workbookStream(input);
    const { book } = container;
    const formulas: Buffer[] = [];
    let dirty = false;
    let at = 0;
    let records = 0;
    const read = () => {
      if (++records > 150_000 || at + 4 > book.length) throw invalid();
      const type = book.readUInt16LE(at),
        size = book.readUInt16LE(at + 2);
      if (size > 8224 || at + 4 + size > book.length) throw invalid();
      const bytes = book.subarray(at + 4, at + 4 + size);
      at += 4 + size;
      return { type, bytes };
    };
    const bof = (kind: number) => {
      const { type, bytes } = read();
      if (type !== 0x0809 || bytes.readUInt16LE(0) !== 0x0600 || bytes.readUInt16LE(2) !== kind)
        throw invalid();
    };
    bof(5);
    const starts: number[] = [],
      formats = new Map<number, string>(),
      xfs: number[] = [];
    let date1904 = false;
    let shared: string[] | undefined;
    for (;;) {
      const { type, bytes } = read();
      if (type === 0x000a) {
        if (bytes.length) throw invalid();
        break;
      }
      if ([0x002f, 0x0809].includes(type)) throw invalid(); // FilePass or an unexpected substream
      if (type === 0x0085) {
        if (starts.length >= 32 || bytes.length < 8 || bytes[5] !== 0) throw invalid();
        starts.push(bytes.readUInt32LE(0)); // ordinary worksheet only
      }
      if (type === 0x0022) {
        if (bytes.length !== 2 || bytes.readUInt16LE(0) > 1) throw invalid();
        date1904 = bytes.readUInt16LE(0) === 1;
      }
      if (type === 0x041e) {
        const id = bytes.readUInt16LE(0),
          parsed = str(bytes, 4, bytes.readUInt16LE(2), false);
        if (formats.has(id) || parsed.next !== bytes.length) throw invalid();
        formats.set(id, parsed.value);
      }
      if (type === 0x00e0) xfs.push(bytes.readUInt16LE(2));
      if (type === 0x00fc) {
        const n = bytes.readUInt32LE(4);
        if (shared || n > 4000 || n > bytes.readUInt32LE(0)) throw invalid();
        shared = [];
        let offset = 8;
        for (let i = 0; i < n; i++) {
          const text = str(bytes, offset + 2, bytes.readUInt16LE(offset), true);
          shared.push(text.value);
          offset = text.next;
        }
        if (offset !== bytes.length || book.readUInt16LE(at) === 0x003c) throw invalid();
      }
    }
    if (
      !starts.length ||
      new Set(starts).size !== starts.length ||
      starts.some((start) => start < at)
    )
      throw invalid();
    const sorted = [...starts].sort((a, b) => a - b);
    let cells = 0;
    const rk = (v: number) => {
      const fraction = Buffer.alloc(8);
      fraction.writeInt32LE(v & ~3, 4);
      return (v & 2 ? v >> 2 : fraction.readDoubleLE()) / (v & 1 ? 100 : 1);
    };
    const exactRk = (value: number) => {
      const double = Buffer.alloc(8);
      for (const multiplier of [1, 100]) {
        const n = value * multiplier;
        const scale = Number(multiplier === 100);
        if (Number.isInteger(n) && n >= -(2 ** 29) && n < 2 ** 29) {
          const encoded = (n << 2) | 2 | scale;
          if (Object.is(rk(encoded), value)) return encoded;
        }
        double.writeDoubleLE(n);
        const encoded = (double.readInt32LE(4) & ~3) | scale;
        if (Object.is(rk(encoded), value)) return encoded;
      }
      throw unavailable('精度を維持できないRKセル値です。');
    };
    const sheets = starts.map((start) => {
      at = start;
      bof(0x0010);
      const next = sorted[sorted.indexOf(start) + 1] ?? book.length;
      let lastRow = 0;
      const values = new Map<number, Cell | null>(); // null is an unsupported time-only value
      const patches = new Map<number, { type: number; bytes: Buffer; offset?: number }>();
      const save = (row: number, col: number, value: Cell | null) => {
        const key = row * exchangeColumnLimit + col;
        if (row >= exchangeRowLimit || col >= 256 || values.has(key) || ++cells > exchangeCellLimit)
          throw invalid();
        lastRow = Math.max(lastRow, row);
        values.set(key, value);
      };
      const num = (value: number, xf: number) => {
        const id = xfs[xf];
        if (!Number.isFinite(value) || id === undefined || (id >= 164 && !formats.has(id)))
          throw invalid();
        const format = numberFormat(id, formats.get(id) ?? '');
        return format === 'time'
          ? null
          : format === 'date'
            ? serialDate(value, date1904).replaceAll('-', '/')
            : value;
      };
      for (;;) {
        const { type, bytes } = read();
        if (at > next) throw invalid();
        if (type === 0x000a) {
          if (bytes.length) throw invalid();
          break;
        }
        if (type === 0x0208) {
          // Row records include physically present empty rows.
          const row = bytes.readUInt16LE(0);
          if (row >= exchangeRowLimit) throw invalid();
          lastRow = Math.max(lastRow, row);
          continue;
        }
        if ([0x0221, 0x04bc, 0x0207, 0x0236].includes(type) || worksheetMetadata.has(type))
          continue;
        if (
          ![0x0006, 0x00bd, 0x00be, 0x00fd, 0x0201, 0x0203, 0x0204, 0x0205, 0x027e].includes(type)
        )
          throw invalid();
        const row = bytes.readUInt16LE(0),
          col = bytes.readUInt16LE(2);
        if (type === 0x00bd || type === 0x00be) {
          const width = type === 0x00bd ? 6 : 2;
          const count = (bytes.length - 6) / width;
          if (
            count < 1 ||
            !Number.isInteger(count) ||
            bytes.readUInt16LE(bytes.length - 2) !== col + count - 1
          )
            throw invalid();
          for (let i = 0; i < count; i++) {
            const offset = 4 + i * width;
            save(
              row,
              col + i,
              width === 6 ? num(rk(bytes.readInt32LE(offset + 2)), bytes.readUInt16LE(offset)) : '',
            );
            if (type === 0x00bd)
              patches.set(row * exchangeColumnLimit + col + i, {
                type: 0x027e,
                bytes,
                offset: offset + 2,
              });
          }
          continue;
        }
        const xf = bytes.readUInt16LE(4);
        let value: Cell | null = '';
        switch (type) {
          case 0x0006:
            if (bytes.length < 22 || 22 + bytes.readUInt16LE(20) > bytes.length) throw invalid();
            formulas.push(bytes);
            break; // native dispatch treats a formula as empty
          case 0x0201:
            if (bytes.length !== 6) throw invalid();
            break;
          case 0x0203:
            if (bytes.length !== 14) throw invalid();
            value = num(bytes.readDoubleLE(6), xf);
            break;
          case 0x027e:
            if (bytes.length !== 10) throw invalid();
            value = num(rk(bytes.readInt32LE(6)), xf);
            break;
          case 0x0205:
            if (bytes.length !== 8 || bytes[7]! > 1 || (!bytes[7] && bytes[6]! > 1))
              throw invalid();
            if (!bytes[7]) value = bytes[6] === 1;
            break;
          case 0x00fd:
            if (bytes.length !== 10) throw invalid();
            value = shared?.[bytes.readUInt32LE(6)] ?? null;
            if (value === null) throw invalid();
            break;
          case 0x0204: {
            const parsed = str(bytes, 8, bytes.readUInt16LE(6), false);
            if (parsed.next !== bytes.length) throw invalid();
            value = parsed.value;
            break;
          }
        }
        save(row, col, value);
        patches.set(row * exchangeColumnLimit + col, { type, bytes });
      }
      return { lastRow, values, patches };
    });
    return {
      lastRow: (sheet: number) => sheets[sheet]?.lastRow ?? -1,
      get(sheet: number, row: number, col: number) {
        if (row < 0 || row >= exchangeRowLimit || col < 0 || col >= 256) return '';
        const value = sheets[sheet]?.values.get(row * exchangeColumnLimit + col);
        if (value === null)
          throw new StorageError(
            'Excel XLS: 時刻・経過時間のみのセル値には対応していません。',
            422,
          );
        return value ?? '';
      },
      set(sheet: number, row: number, col: number, value: unknown) {
        if (!container.writable)
          throw unavailable('複数のCFBストリームを含むブックは読み取り専用です。');
        if (row < 0 || row >= exchangeRowLimit || col < 0 || col >= 256) return false;
        const tab = sheets[sheet];
        const key = row * exchangeColumnLimit + col;
        if (!tab?.values.has(key)) return false;
        const cell = tab.patches.get(key);
        const old = tab.values.get(key);
        let replacement: Cell;
        if ((cell?.type === 0x0203 || cell?.type === 0x027e) && old !== null) {
          const offset = cell.offset ?? 6;
          let numeric: number;
          if (typeof old === 'string') {
            if (typeof value !== 'string') return false;
            const previous =
              cell.type === 0x0203
                ? cell.bytes.readDoubleLE(offset)
                : rk(cell.bytes.readInt32LE(offset));
            try {
              numeric = excelDateSerial(value, date1904) + (previous - Math.floor(previous));
              replacement = serialDate(numeric, date1904).replaceAll('-', '/');
            } catch (error) {
              if (error instanceof StorageError) return false;
              throw error;
            }
          } else {
            if (typeof value !== 'number' || !Number.isFinite(value)) return false;
            numeric = replacement = value;
          }
          if (cell.type === 0x0203) cell.bytes.writeDoubleLE(numeric, offset);
          else cell.bytes.writeInt32LE(exactRk(numeric), offset);
        } else if (cell?.type === 0x0205 && typeof old === 'boolean') {
          if (typeof value !== 'boolean') return false;
          replacement = value;
          cell.bytes[6] = Number(value);
        } else if (cell?.type === 0x0204) {
          if (typeof value !== 'string') return false;
          const wide = cell.bytes[8] === 1;
          if (
            value.length !== cell.bytes.readUInt16LE(6) ||
            (wide ? /[\uD800-\uDFFF]/u.test(value) : /[\u0100-\uFFFF]/.test(value))
          )
            throw unavailable('同じ長さと符号化のラベルのみ変更できます。');
          replacement = value;
          Buffer.from(value, wide ? 'utf16le' : 'latin1').copy(cell.bytes, 9);
        } else {
          throw unavailable('このセル形式の編集には対応していません。');
        }
        tab.values.set(key, replacement);
        dirty = true;
        return true;
      },
      save() {
        if (!container.writable)
          throw unavailable('複数のCFBストリームを含むブックは読み取り専用です。');
        // BIFF8 Formula grbit: request recalculation on load, retain the
        // parsed token stream and cached value byte-for-byte.
        if (dirty)
          for (const formula of formulas) formula.writeUInt16LE(formula.readUInt16LE(14) | 2, 14);
        return container.save();
      },
    };
  } catch (error) {
    if (error instanceof StorageError) throw error;
    throw invalid();
  }
}
