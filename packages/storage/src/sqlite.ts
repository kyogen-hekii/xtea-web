import { DatabaseSync, backup } from 'node:sqlite';
import { resolve } from 'node:path';
import { recoverNumbering } from './numbering-journal';

export function openDatabase(path: string, readOnly = false): DatabaseSync {
  const db = new DatabaseSync(path, { readOnly, timeout: 5000, enableForeignKeyConstraints: true });
  db.exec('PRAGMA foreign_keys = ON');
  try {
    recoverNumbering(db, readOnly);
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

export function endTransaction(db: DatabaseSync, commit: boolean) {
  if (commit) recoverNumbering(db);
  db.exec(commit ? 'COMMIT' : 'ROLLBACK');
  if (!commit) recoverNumbering(db);
}

/** The callback must finish synchronously; no I/O awaits inside a transaction. */
export function transaction<T>(db: DatabaseSync, operation: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    if (result instanceof Promise) throw new Error('Transaction callbacks must be synchronous.');
    endTransaction(db, true);
    return result;
  } catch (error) {
    if (db.isTransaction) endTransaction(db, false);
    throw error;
  }
}

/** SQLite's online backup API; copying an active database file is not sufficient. */
export async function backupDatabase(source: string, destination: string): Promise<void> {
  if (resolve(source) === resolve(destination))
    throw new Error('Backup destination must differ from source.');
  const db = openDatabase(source, true);
  try {
    await backup(db, destination);
  } finally {
    db.close();
  }
}
