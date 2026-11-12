import type { DatabaseSync } from 'node:sqlite';
import { sqlCompatibilityContextSchema, type SqlCompatibilityContext } from '@xtea/model';
import { transaction } from './sqlite';
import { StorageError } from './errors';

export const sqlContextDDL =
  'CREATE TABLE xtea_sql_context_versions (revision INTEGER PRIMARY KEY, context TEXT NOT NULL, created TEXT NOT NULL) STRICT;';
const exists = (db: DatabaseSync) =>
  !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='xtea_sql_context_versions'").get();
export function readSqlContext(db: DatabaseSync): {
  revision: number;
  context: SqlCompatibilityContext | null;
} {
  if (!exists(db)) return { revision: 0, context: null };
  const row = db
    .prepare(
      'SELECT revision,context FROM xtea_sql_context_versions ORDER BY revision DESC LIMIT 1',
    )
    .get();
  if (!row) return { revision: 0, context: null };
  return {
    revision: Number(row.revision),
    context: sqlCompatibilityContextSchema.nullable().parse(JSON.parse(String(row.context))),
  };
}
/** Owner admission is at the route. Same main database writer lock/revision
 * check as project definitions; no external file write or business-data update. */
export function writeSqlContext(
  db: DatabaseSync,
  expected: number,
  input: SqlCompatibilityContext | null,
) {
  const context = sqlCompatibilityContextSchema.nullable().parse(input);
  const write = () => {
    const current = readSqlContext(db);
    if (current.revision !== expected)
      throw new StorageError('SQL互換contextが変更されています。再読込してください。', 409);
    if (!exists(db)) db.exec(sqlContextDDL);
    const revision = current.revision + 1;
    db.prepare('INSERT INTO xtea_sql_context_versions VALUES(?,?,?)').run(
      revision,
      JSON.stringify(context),
      new Date().toISOString(),
    );
    return { revision, context };
  };
  // Used inside portable-package import's existing transaction too.
  return db.isTransaction ? write() : transaction(db, write);
}
/** Validate every retained version, not just the current head. Called by the
 * backup's strict management-table contract before replay or migration. */
export function validateSqlContextVersions(db: DatabaseSync) {
  if (!exists(db)) return;
  let revision = 0;
  for (const row of db.prepare('SELECT * FROM xtea_sql_context_versions ORDER BY revision').all()) {
    if (
      row.revision !== ++revision ||
      typeof row.created !== 'string' ||
      !Number.isFinite(Date.parse(row.created))
    )
      throw new StorageError('SQL互換contextの版履歴が不正です。', 422);
    sqlCompatibilityContextSchema.nullable().parse(JSON.parse(String(row.context)));
  }
}
