import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { quoteIdentifier as quote } from './application-store';

/** SQLite's session extension places records in hash order. For rowid tables,
 * preserve the relative physical order of new rows within each table section.
 * Keep every original operation and value byte; SQLite still applies and checks
 * the resulting changeset atomically, including old-value conflicts. */
export function orderChangesetInserts(db: DatabaseSync, bytes: Uint8Array): Uint8Array {
  if (!bytes.length) return bytes;
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const result: Uint8Array[] = [];
  let pos = 0;
  const skip = (n: number) => {
    if (!Number.isSafeInteger(n) || n < 0 || pos + n > data.length)
      throw new Error('Invalid workspace changeset length.');
    const start = pos;
    pos += n;
    return start;
  };
  const byte = () => data[skip(1)]!;
  const size = () => {
    let n = 0;
    for (let i = 0; i < 8; i++) {
      const value = byte();
      n = n * 128 + (value & 127);
      if (!(value & 128)) return n;
    }
    return n * 256 + byte();
  };
  const value = (): SQLInputValue => {
    switch (byte()) {
      case 0: // undefined in the changeset, never an INSERT key
      case 5:
        return null;
      case 1:
        return data.readBigInt64BE(skip(8));
      case 2:
        return data.readDoubleBE(skip(8));
      case 3: {
        const n = size();
        const from = skip(n);
        return data.toString('utf8', from, pos);
      }
      case 4: {
        const n = size();
        return data.subarray(skip(n), pos);
      }
      default:
        throw new Error('Invalid workspace changeset value.');
    }
  };
  const schemas = db.prepare('PRAGMA main.table_list').all();
  while (pos < data.length) {
    const start = pos;
    if (byte() !== 84) throw new Error('Expected a workspace SQLite changeset table.');
    const count = size();
    const flags = data.subarray(skip(count), pos);
    const end = data.indexOf(0, pos);
    if (end < 0) throw new Error('Invalid workspace changeset table name.');
    const table = data.toString('utf8', pos, end);
    pos = end + 1;
    result.push(data.subarray(start, pos));
    const isRowid = schemas.some((entry) => entry.name === table && entry.wr === 0);
    const keys = [...flags].flatMap((flag, index) => (flag ? [index] : []));
    const columns = isRowid ? db.prepare(`PRAGMA main.table_info(${quote(table)})`).all() : [];
    // Prefer an unshadowed rowid alias. If all three are column names the
    // implicit rowid is not accessible to ordinary application SQL either.
    const rowid = ['rowid', '_rowid_', 'oid'].find((alias) =>
      columns.every((column) => String(column.name).toLowerCase() !== alias),
    );
    const lookup =
      isRowid && columns.length === count && rowid && keys.length
        ? db.prepare(
            `SELECT ${rowid} AS n FROM main.${quote(table)} WHERE ${keys
              .map((index) => quote(String(columns[index]!.name)) + ' IS ?')
              .join(' AND ')}`,
          )
        : undefined;
    lookup?.setReadBigInts(true);
    const secondaryUnique =
      lookup &&
      db
        .prepare(`PRAGMA main.index_list(${quote(table)})`)
        .all()
        .some((index) => index.unique === 1 && index.origin !== 'pk');
    const inserts: { slot: number; order: bigint; record: Uint8Array }[] = [];
    const flush = () => {
      const ordered = inserts.toSorted((a, b) =>
        a.order < b.order ? -1 : a.order > b.order ? 1 : 0,
      );
      for (const [index, { slot }] of inserts.entries()) result[slot] = ordered[index]!.record;
      inserts.length = 0;
    };
    while (pos < data.length && data[pos] !== 84) {
      const begin = pos;
      const op = byte();
      byte(); // indirect flag
      if (op !== 18 && op !== 9 && op !== 23) throw new Error('Invalid workspace change kind.');
      const values = Array.from({ length: count }, value);
      if (op === 23) for (let i = 0; i < count; i++) value();
      const record = data.subarray(begin, pos);
      const order = op === 18 && lookup?.get(...keys.map((index) => values[index]!))?.n;
      if (typeof order === 'bigint') inserts.push({ slot: result.length, order, record });
      else if (secondaryUnique || op === 18) flush();
      result.push(record);
    }
    flush();
  }
  return Buffer.concat(result);
}
