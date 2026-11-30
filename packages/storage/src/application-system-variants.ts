import type { DatabaseSync } from 'node:sqlite';
import { primaryKey, type ModelDocument } from '@xtea/model';
import { reserveIndependentRecord, recoverNumbering } from './numbering-journal';
import { assertOfferAllowsIndependentWrite } from './application-offer-projection';
import {
  assertMainWrite,
  controlKeyEquals,
  physicalTable,
  quoteIdentifier as quote,
} from './application-store';
import {
  externalReferenceRows,
  referenceTable,
  runtimeReadProjection,
} from './application-reference-table';
import { boundValue, normalizeFieldValue } from './application-record-values';
import { StorageError } from './errors';
import { transaction } from './sqlite';

// The project root is a virtual URI, never a server-side filesystem directory.
export const webProjectRoot = 'xtea://project';

function target(db: DatabaseSync, document: ModelDocument, write = false) {
  const table = document.tables.find((item) => item.id === document.attributes.VariantsTable);
  const fields = ['IDVARIANT', 'TXTYPE', 'TXVALUE'];
  if (table && write) assertMainWrite(db, document.id, table, 'VariantsTable');
  if (!table || fields.some((id) => !table.fields.some((f) => f.id === id && !f.virtual)))
    throw new StorageError('VariantsTableの定義を確認してください。', 422);
  const physical = write ? quote(physicalTable(db, document.id, table.id)) : undefined;
  if (
    physical &&
    !db
      .prepare(`PRAGMA table_info(${physical})`)
      .all()
      .some((row) => row.name === 'UPDCOUNTER')
  )
    throw new StorageError('VariantsTableのUPDCOUNTERを確認してください。', 422);
  return { table, physical };
}

export function systemVariant(db: DatabaseSync, document: ModelDocument, id: unknown) {
  const { table } = target(db, document);
  // Session getters retain their initialized default when the configured SQL
  // table is absent. Do not swallow metadata, authorization or sub-DB failures.
  if (
    !table.attributes.DB &&
    !db
      .prepare('SELECT 1 FROM sqlite_schema WHERE name=?')
      .get(physicalTable(db, document.id, table.id))
  )
    return undefined;
  const rows =
    externalReferenceRows(db, document, table, {
      fields: ['TXTYPE', 'TXVALUE'],
      keys: [['IDVARIANT', String(id)]],
      limit: 2,
    }) ??
    db
      .prepare(
        `SELECT TXTYPE, TXVALUE FROM ${referenceTable(db, document, table)} WHERE ${controlKeyEquals(table, 'IDVARIANT')} LIMIT 2`,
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
  assertOfferAllowsIndependentWrite(db);
  if (!db.isTransaction) return transaction(db, () => setSystemVariant(db, document, id, value));
  if (
    typeof id !== 'string' ||
    !id.length ||
    typeof value !== 'string' ||
    id.includes('\0') ||
    value.includes('\0')
  )
    throw new StorageError('システム変数のIDと値は文字列で指定してください。', 422);
  const { table, physical } = target(db, document, true);
  if (!physical) throw new StorageError('VariantsTableの割当を確認してください。', 422);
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
  // Another writer may have published a durable event before its main mirror
  // was committed. Read the source counter only after pending replay.
  recoverNumbering(db);
  const statement = db.prepare(
    `SELECT ${runtimeReadProjection(db, document, table)} FROM ${physical} WHERE ${predicate} LIMIT 2`,
  );
  statement.setReadBigInts(true);
  const rows = statement.all(id);
  if (rows.length > 1) throw new StorageError('システム変数のIDが重複しています: ' + id, 422);
  const before = rows[0];
  const counter = before ? Number(before.UPDCOUNTER) : 0;
  if (before && (!Number.isInteger(counter) || counter < 0 || counter >= 2147483647))
    throw new StorageError('UPDCOUNTERを確認してください。', 422);
  // Session.java:2167 constructs substring(0,10) before executing INSERT.
  // Refuse visibly before an autonomous reservation; existing short IDs update.
  if (!before && id.length < 10)
    throw new StorageError('新しいシステム変数のIDは10文字以上で指定してください。', 422);
  return reserveIndependentRecord(
    db,
    {
      kind: 'system-variant',
      document: document.id,
      table: table.id,
      physical: physicalTable(db, document.id, table.id),
      key: id,
    },
    () => {
      if (before) {
        const result = db
          .prepare(
            `UPDATE ${physical} SET TXVALUE=?, UPDCOUNTER=? WHERE ${predicate} AND UPDCOUNTER=?`,
          )
          .run(text, counter + 1, id, counter);
        if (result.changes !== 1) throw new StorageError('システム変数の更新が競合しました。', 409);
      } else {
        // Other mandatory fields remain database constraints; never fabricate keys.
        db.prepare(
          `INSERT INTO ${physical} (IDVARIANT,TXNAME,TXTYPE,TXVALUE) VALUES (?,?,?,?)`,
        ).run(key, checked('TXNAME', id.slice(0, 10)), checked('TXTYPE', 'STRING'), text);
      }
    },
  );
}
