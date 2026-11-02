import type { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { sqlTokens, type ApplicationDefinition } from '@xtea/model';
import { applicationState, hasTable } from './application-store';
import { subDbBindings, subDbPath } from './subdb';
import { StorageError } from './errors';
import type { ConsoleJob } from './sql-console-process';

export type ConsoleDatabase = { document: string; id: string };
export function consoleDatabases(db: DatabaseSync) {
  return [
    { document: '', id: '', label: '主DB', readOnly: false },
    ...subDbBindings(db).map((b) => ({
      document: b.document,
      id: b.id,
      label: b.document + ' / ' + b.id,
      readOnly: true,
    })),
  ];
}
function target(
  db: DatabaseSync,
  directory: string,
  selected: ConsoleDatabase,
): Pick<ConsoleJob, 'file' | 'remote' | 'integrity'> {
  if (!selected.id) {
    const file = db.location();
    if (!file) throw new StorageError('保存済みSQLite DBが必要です。', 422);
    return { file, remote: false };
  }
  const binding = subDbBindings(db).find(
    (b) => b.document === selected.document && b.id === selected.id,
  );
  if (!binding) throw new StorageError('選択した副DBはバインドされていません。', 422);
  // Integrity checks and all SQLite statement work happen in the bounded child,
  // not on the HTTP event loop. Paths come only from trusted project bindings.
  return {
    file: join(directory, subDbPath(binding)),
    remote: true,
    integrity: { sha256: binding.sha256, size: binding.size },
  };
}
export function prepareConsoleModules(
  db: DatabaseSync,
  initial: ApplicationDefinition,
  directory: string,
  selected: ConsoleDatabase,
): ConsoleJob {
  const definitions = applicationState(db, initial).definition.documents;
  const names: [string, string][] = [];
  if (selected.id) {
    for (const table of definitions.find((d) => d.id === selected.document)?.tables ?? [])
      if (table.attributes.DB === selected.id)
        names.push([(table.attributes.ModuleID || table.id).toLowerCase(), table.name]);
  } else if (hasTable(db, 'xtea_table_bindings')) {
    for (const row of db
      .prepare('SELECT document,table_id,physical FROM xtea_table_bindings')
      .all()) {
      const table = definitions
        .find((d) => d.id === row.document)
        ?.tables.find((t) => t.id === row.table_id);
      if (table) names.push([String(row.physical).toLowerCase(), table.name]);
    }
  }
  return { ...target(db, directory, selected), kind: 'modules', names };
}
export function prepareConsoleSQL(
  db: DatabaseSync,
  directory: string,
  selected: ConsoleDatabase,
  sql: string,
  confirmed: boolean,
): ConsoleJob {
  try {
    sqlTokens(sql);
  } catch (error) {
    throw new StorageError(error instanceof Error ? error.message : String(error), 422);
  }
  return { ...target(db, directory, selected), kind: 'execute', sql, confirmed };
}
