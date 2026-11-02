import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { primaryKey, unpadChar, type ModelDocument } from '@xtea/model';
import {
  assertMainWrite,
  controlKeyEquals,
  physicalTable,
  quoteIdentifier as quote,
} from './application-store';
import { referenceTable, runtimeReadProjection } from './application-reference-table';
import { boundValue, normalizeFieldValue } from './application-record-values';
import { StorageError } from './errors';

// The project root is a virtual URI, never a server-side filesystem directory.
export const webProjectRoot = 'xtea://project';

function target(db: DatabaseSync, document: ModelDocument, write = false) {
  const table = document.tables.find((item) => item.id === document.attributes.VariantsTable);
  const fields = ['IDVARIANT', 'TXTYPE', 'TXVALUE'];
  if (table && write) assertMainWrite(db, document.id, table, 'VariantsTable');
  if (!table || fields.some((id) => !table.fields.some((f) => f.id === id && !f.virtual)))
    throw new StorageError('VariantsTableの定義を確認してください。', 422);
  const physical = write
    ? quote(physicalTable(db, document.id, table.id))
    : referenceTable(db, document, table);
  if (
    write &&
    !db
      .prepare(`PRAGMA table_info(${physical})`)
      .all()
      .some((row) => row.name === 'UPDCOUNTER')
  )
    throw new StorageError('VariantsTableのUPDCOUNTERを確認してください。', 422);
  return { table, physical };
}

export function systemVariant(db: DatabaseSync, document: ModelDocument, id: unknown) {
  const { physical, table } = target(db, document);
  const rows = db
    .prepare(
      `SELECT TXTYPE, TXVALUE FROM ${physical} WHERE ${controlKeyEquals(table, 'IDVARIANT')} LIMIT 2`,
    )
    .all(String(id));
  if (rows.length > 1)
    throw new StorageError('システム変数のIDが重複しています: ' + String(id), 422);
  return rows[0];
}

export function setSystemVariant(
  db: DatabaseSync,
  document: ModelDocument,
  id: unknown,
  value: unknown,
): null {
  if (!db.isTransaction)
    throw new StorageError('システム変数更新にはトランザクションが必要です。', 422);
  if (
    typeof id !== 'string' ||
    !id.length ||
    typeof value !== 'string' ||
    id.includes('\0') ||
    value.includes('\0')
  )
    throw new StorageError('システム変数のIDと値は文字列で指定してください。', 422);
  const { table, physical } = target(db, document, true);
  if (!primaryKey(table).length)
    throw new StorageError('VariantsTableの主キーを確認してください。', 422);
  const checked = (field: string, input: string) =>
    boundValue(
      table,
      field,
      field === 'TXVALUE' && input === ''
        ? input // Source allows clearing an existing variant to an empty string.
        : normalizeFieldValue(
            table.fields.find((item) => item.id === field)!,
            input,
            field === 'IDVARIANT',
          ),
    );
  const key = checked('IDVARIANT', id);
  const text = checked('TXVALUE', value);
  const predicate = controlKeyEquals(table, 'IDVARIANT');
  const rows = db
    .prepare(
      `SELECT ${runtimeReadProjection(db, document, table)} FROM ${physical} WHERE ${predicate} LIMIT 2`,
    )
    .all(id);
  if (rows.length > 1) throw new StorageError('システム変数のIDが重複しています: ' + id, 422);
  const before = rows[0];
  const counter = before ? Number(before.UPDCOUNTER) : 0;
  if (before && (!Number.isInteger(counter) || counter < 0 || counter >= 2147483647))
    throw new StorageError('UPDCOUNTERを確認してください。', 422);
  // Source substring(0,10) crashes on short IDs. Short names are used in full;
  // long names retain the first ten characters, subject to the field's size.
  db.exec('SAVEPOINT xtea_variant');
  try {
    if (before) {
      const result = db
        .prepare(
          `UPDATE ${physical} SET TXVALUE=?, UPDCOUNTER=? WHERE ${predicate} AND UPDCOUNTER=?`,
        )
        .run(text, counter + 1, id, counter);
      if (result.changes !== 1) throw new StorageError('システム変数の更新が競合しました。', 409);
    } else {
      // Other mandatory fields remain database constraints; never fabricate keys.
      db.prepare(`INSERT INTO ${physical} (IDVARIANT,TXNAME,TXTYPE,TXVALUE) VALUES (?,?,?,?)`).run(
        key,
        checked('TXNAME', id.slice(0, 10)),
        checked('TXTYPE', 'STRING'),
        text,
      );
    }
    const after = db
      .prepare(
        `SELECT ${runtimeReadProjection(db, document, table)} FROM ${physical} WHERE ${predicate}`,
      )
      .get(id)!;
    const recordKey = JSON.stringify(
      primaryKey(table).map((field) => {
        const raw = after[field];
        return raw == null
          ? null
          : table.fields.find((item) => item.id === field)?.type === 'CHAR'
            ? unpadChar(String(raw))
            : String(raw);
      }),
    );
    db.prepare(
      'INSERT INTO xtea_app_versions VALUES (?,?,?,?) ON CONFLICT(document,table_id,record_key) DO UPDATE SET token=excluded.token',
    ).run(document.id, table.id, recordKey, randomUUID());
    const wire = (row: typeof after | undefined) =>
      row
        ? Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v == null ? null : String(v)]))
        : undefined;
    db.prepare('INSERT INTO xtea_app_history VALUES (?,?,?,?,?,?,?)').run(
      randomUUID(),
      document.id,
      'session',
      before ? 'system-variant-update' : 'system-variant-insert',
      new Date().toISOString(),
      JSON.stringify({ table: table.id, rows: before ? [wire(before)] : [] }),
      JSON.stringify({ table: table.id, rows: [wire(after)] }),
    );
    db.exec('RELEASE xtea_variant');
    return null;
  } catch (error) {
    db.exec('ROLLBACK TO xtea_variant; RELEASE xtea_variant');
    throw error;
  }
}
