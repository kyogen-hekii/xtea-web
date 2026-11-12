import { DatabaseSync } from 'node:sqlite';
import {
  generateModelerSqliteDdl,
  modelerDdlSettings,
  type ModelDocument,
  type ModelerDdlSettings,
  type SqliteDesignTable,
} from '@xtea/model';
import { StorageError } from './errors';
import { defaultSQL } from './application-migration';

/** Reuse runtime default conversion too: raw SQLite numeric → TEXT coercion would
 * lose precision/scale. Engine-specific UDF defaults are not portable SQLite DDL. */
export function previewModelerSqlite(
  document: ModelDocument,
  settings: ModelerDdlSettings = modelerDdlSettings(document),
  selected: readonly number[] = document.tables.map((_, index) => index),
) {
  return generateModelerSqliteDdl(document, settings, selected, (field) => {
    const sql = defaultSQL(field);
    if (sql && /\bxtea_[a-z0-9_]*\s*\(/i.test(sql.replace(/'(?:[^']|'')*'/g, '')))
      throw new Error('SQLite DDLではプラットフォーム内部関数に依存する既定値は未対応です');
    return sql;
  });
}

const q = (name: string) => '"' + name.replaceAll('"', '""') + '"';
const sorted = (values: unknown[]) => values.map((value) => JSON.stringify(value)).sort();
export type ModelerSqliteComparison = { matches: boolean; differences: string[]; tables: number };

/** Read-only introspection. Expected shape comes from the design, not from reading back SQL. */
export function compareModelerSqlite(
  db: DatabaseSync,
  expected: SqliteDesignTable[],
): ModelerSqliteComparison {
  const differences: string[] = [];
  const compare = (target: string, want: unknown, actual: unknown) => {
    if (JSON.stringify(want) !== JSON.stringify(actual))
      differences.push(
        `${target}: 設計=${JSON.stringify(want)} / SQLite=${JSON.stringify(actual)}`,
      );
  };
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*' ORDER BY name",
    )
    .all()
    .map((row) => String(row.name));
  compare('テーブル', expected.map((table) => table.name).sort(), tables);
  for (const table of expected) {
    const columns = db.prepare(`PRAGMA table_info(${q(table.name)})`).all();
    compare(
      `${table.name} 項目`,
      table.columns,
      columns.map((column) => ({
        name: String(column.name),
        type: String(column.type),
        notNull: !!column.notnull,
        pk: Number(column.pk),
      })),
    );
    const indexes = db.prepare(`PRAGMA index_list(${q(table.name)})`).all();
    const indexColumns = (name: string) =>
      db
        .prepare(`PRAGMA index_info(${q(name)})`)
        .all()
        .map((row) => String(row.name));
    compare(
      `${table.name} UNIQUE`,
      sorted(table.uniques),
      sorted(
        indexes
          .filter((index) => index.origin !== 'pk' && !!index.unique)
          .map((index) => indexColumns(String(index.name))),
      ),
    );
    compare(
      `${table.name} INDEX`,
      sorted(table.indexes),
      sorted(
        indexes
          .filter((index) => index.origin === 'c')
          .map((index) => ({
            name: String(index.name),
            columns: indexColumns(String(index.name)),
            descending: db
              .prepare(`PRAGMA index_xinfo(${q(String(index.name))})`)
              .all()
              .filter((row) => row.key === 1)
              .map((row) => !!row.desc),
          })),
      ),
    );
    const rows = db.prepare(`PRAGMA foreign_key_list(${q(table.name)})`).all();
    const ids = [...new Set(rows.map((row) => Number(row.id)))];
    compare(
      `${table.name} FOREIGN KEY`,
      sorted(table.foreignKeys),
      sorted(
        ids.map((id) => {
          const parts = rows
            .filter((row) => Number(row.id) === id)
            .sort((a, b) => Number(a.seq) - Number(b.seq));
          return {
            columns: parts.map((row) => String(row.from)),
            target: String(parts[0]!.table),
            targetColumns: parts.map((row) => String(row.to)),
          };
        }),
      ),
    );
  }
  return { matches: differences.length === 0, differences, tables: tables.length };
}

/** No project/store handle or filesystem path is accepted. Closing :memory: destroys the
 * entire private database on every success/error path; no file can outlive this request. */
export function applyModelerSqlitePreview(
  document: ModelDocument,
  sql: string,
  settings: ModelerDdlSettings = modelerDdlSettings(document),
  selected: readonly number[] = document.tables.map((_, index) => index),
): ModelerSqliteComparison {
  const preview = previewModelerSqlite(document, settings, selected);
  if (!preview.sql || preview.sql !== sql)
    throw new StorageError(
      'SQLiteプレビューが不正または変更されています。再生成してください。',
      422,
    );
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    db.exec(preview.sql);
    return compareModelerSqlite(db, preview.structure);
  } catch (error) {
    throw new StorageError(`一時SQLite DBへの適用に失敗しました: ${String(error)}`, 422);
  } finally {
    db.close();
  }
}
