import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { sqlTokenSpans } from '@xtea/model';
import { quoteIdentifier as q } from './application-store';
import { StorageError } from './errors';

/** Repack one managed table and its indexes. Free pages remain in main for reuse;
 * file truncation is the separate, database-wide VACUUM operation. Caller holds
 * the writer lock and has already refused foreign keys and checked the binding. */
export function repackMaintenanceTable(db: DatabaseSync, table: string) {
  const refuse = (reason: string): never => {
    throw new StorageError('選択表だけを圧縮できません: ' + reason, 422);
  };
  if (!/^app_[a-f0-9]{24}$/.test(table)) refuse('Web管理表のみ対応します。');
  if (db.prepare(`SELECT 1 FROM main.sqlite_schema WHERE type IN ('view','trigger') LIMIT 1`).get())
    refuse('主DBにビューまたはトリガーがあります。');
  if (db.prepare('PRAGMA main.auto_vacuum').get()?.auto_vacuum === 1)
    refuse('FULL自動圧縮は他の表のページも移動します。');
  const stats = db
    .prepare(
      `SELECT name FROM main.sqlite_schema WHERE type='table' AND name IN ('sqlite_stat1','sqlite_stat4')`,
    )
    .all();
  if (
    stats.some(({ name }) =>
      db.prepare(`SELECT 1 FROM main.${q(String(name))} WHERE tbl=? LIMIT 1`).get(table),
    )
  )
    refuse('対象表には解析済みの統計があります。');
  const kind = db
    .prepare(`SELECT wr FROM pragma_table_list WHERE schema='main' AND name=?`)
    .get(table)!;
  const columns = db
    .prepare(`SELECT name,type,hidden,pk FROM pragma_table_xinfo(?, 'main')`)
    .all(table);
  const objects = db
    .prepare(`SELECT type,sql FROM main.sqlite_schema
    WHERE tbl_name=? AND sql IS NOT NULL ORDER BY type DESC,name`)
    .all(table);
  const ddl = String(objects.find((row) => row.type === 'table')?.sql ?? '');
  const tokens = sqlTokenSpans(ddl);
  if (
    tokens[0]?.text.toUpperCase() !== 'CREATE' ||
    tokens[1]?.text.toUpperCase() !== 'TABLE' ||
    ![table, q(table)].includes(tokens[2]?.text ?? '') ||
    tokens[3]?.text !== '(' ||
    columns.some((col) => col.hidden) ||
    tokens.some((token) => token.text.toUpperCase() === 'AUTOINCREMENT')
  )
    refuse('生成列・自動連番または未対応DDLがあります。');
  const indexes = objects.filter((row) => row.type === 'index').map((row) => String(row.sql));
  // Only SQLite's own single-statement catalog entries (never user/request SQL).
  for (const sql of indexes) sqlTokenSpans(sql);
  const names = columns.map((col) => String(col.name));
  const hasRowidAlias =
    columns.some((col) => col.pk === 1 && col.type === 'INTEGER') &&
    !db.prepare(`SELECT 1 FROM pragma_index_list(?, 'main') WHERE origin='pk'`).get(table);
  if (!kind.wr && !hasRowidAlias) {
    const hidden = ['rowid', '_rowid_', 'oid'].find(
      (alias) => !names.some((name) => name.toLowerCase() === alias),
    );
    if (!hidden) return refuse('隠し行IDを保持できません。');
    names.unshift(hidden);
  }
  const quoted = names.map(q).join(',');
  const signature = names.map((name) => `${q(name)} COLLATE BINARY, typeof(${q(name)})`).join(',');
  const old = `main.${q(table)}`;
  const tempName = 'app_repack_' + randomUUID().replaceAll('-', '');
  const copy = `main.${q(tempName)}`;
  const free = () => Number(db.prepare('PRAGMA main.freelist_count').get()!.freelist_count);
  const before = free();
  db.exec(`CREATE TABLE ${copy} ${ddl.slice(tokens[3]!.start)}`);
  db.exec(`INSERT OR ABORT INTO ${copy} (${quoted}) SELECT ${quoted} FROM ${old}`);
  const differs = (a: string, b: string) =>
    db.prepare(`SELECT ${signature} FROM ${a} EXCEPT SELECT ${signature} FROM ${b} LIMIT 1`).get();
  const count = (name: string) => db.prepare(`SELECT count(*) AS n FROM ${name}`).get()!.n;
  if (count(old) !== count(copy) || differs(old, copy) || differs(copy, old))
    refuse('複製後のデータが一致しません。');
  db.exec(`DROP TABLE ${old}; ALTER TABLE ${copy} RENAME TO ${q(table)}`);
  for (const sql of indexes) db.exec(sql);
  const size = Number(db.prepare('PRAGMA main.page_size').get()!.page_size);
  return Math.max(0, free() - before) * size;
}
