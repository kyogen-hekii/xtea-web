import type { DatabaseSync } from 'node:sqlite';
import { activeApplication, physicalTable, quoteIdentifier as q } from './application-store';
import { StorageError } from './errors';

/** Control-table roles come from System metadata. Expose a read-only projection of
 * native rows; native log text and external file references never cross this seam. */
export const legacyHistoryPageSize = 100;
export const legacyHistoryMigrationLimit = 2000;
export function legacySessionHistory(db: DatabaseSync, exact = false, offset = 0) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100_000)
    throw new StorageError('旧履歴のページ位置が不正です。', 422);
  const limit = exact ? legacyHistoryMigrationLimit : legacyHistoryPageSize;
  const active = activeApplication(db);
  const layouts = [
    ['SessionTable', ['NRSESSION'], ['IDUSER', 'DTSTART', 'DTEND', 'KBSESSIONSTATUS']],
    [
      'SessionDetailTable',
      ['NRSESSION', 'SQPROGRAM', 'IDPROGRAM'],
      ['DTSTART', 'DTEND', 'KBPROGRAMSTATUS'],
    ],
  ] as const;
  return layouts.flatMap(([role, required, optional]) => {
    const id = active.document.attributes[role];
    if (!id) return [];
    const table = active.document.tables.find((item) => item.id === id);
    const fields = new Set(
      table?.fields.filter((field) => !field.virtual).map((field) => field.id),
    );
    if (!table || table.attributes.DB || required.some((field) => !fields.has(field)))
      throw new StorageError(`${role}: 制御表の物理項目を確認してください。`, 422);
    const name = physicalTable(db, active.document.id, id);
    // Do not let an absent physical column resolve as a SQLite quoted string literal.
    const physical = new Set(
      db
        .prepare("SELECT name FROM pragma_table_xinfo(?, 'main') WHERE hidden=0")
        .all(name)
        .map((row) => row.name),
    );
    const columns = [...required, ...optional.filter((field) => fields.has(field))];
    if (columns.some((field) => !physical.has(field)))
      throw new StorageError(`${role}: 適用済み制御表の物理項目が一致しません。`, 422);
    if (
      exact &&
      db
        .prepare(
          `SELECT 1 FROM ${q(name)} WHERE ${columns.map((field) => `(length(CAST(${q(field)} AS TEXT)) > 256 OR instr(CAST(${q(field)} AS TEXT), char(0)) > 0 OR typeof(${q(field)}) = 'blob')`).join(' OR ')} LIMIT 1`,
        )
        .get()
    )
      throw new StorageError(
        `${role}: 256文字を超えるか、文字列に変換できない履歴項目は移行できません。`,
        422,
      );
    const statement = db.prepare(
      `SELECT ${columns.map((field) => `substr(CAST(${q(field)} AS TEXT), 1, 256) AS ${q(field)}`).join(', ')} FROM ${q(name)} ORDER BY ${columns.map((field) => `${q(name)}.${q(field)} DESC`).join(', ')} LIMIT ? OFFSET ?`,
    );
    const rows = statement.all(limit + 1, offset) as Record<string, string | null>[];
    return [{ role, table: id, columns, rows: rows.slice(0, limit), more: rows.length > limit }];
  });
}
