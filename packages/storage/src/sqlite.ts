import { DatabaseSync, backup } from 'node:sqlite';
import { resolve } from 'node:path';
import { closeSync, existsSync, openSync, rmSync } from 'node:fs';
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

/** Non-SQL effects belong to the same connection checkpoint as business writes.
 * Releasing an inner savepoint does not make them durable. */
const transactionRollbacks = new WeakMap<DatabaseSync, (() => void)[]>();
export function onTransactionRollback(db: DatabaseSync, restore: () => void) {
  if (!db.isTransaction) return;
  const callbacks = transactionRollbacks.get(db) ?? [];
  callbacks.push(restore);
  transactionRollbacks.set(db, callbacks);
}

export function endTransaction(db: DatabaseSync, commit: boolean) {
  if (commit) recoverNumbering(db);
  db.exec(commit ? 'COMMIT' : 'ROLLBACK');
  const callbacks = transactionRollbacks.get(db) ?? [];
  transactionRollbacks.delete(db);
  if (!commit) {
    for (const restore of callbacks.toReversed()) restore();
    recoverNumbering(db);
  }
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
  const sidecar = source + '.numbers';
  const destinationSidecar = destination + '.numbers';
  // Reservations hold the main DB's writer lock while committing to the independent
  // journal. Keep that lock across both online backups so the checkpoint and journal
  // cannot describe different instants. Do not back up uncommitted caller work.
  const writer = openDatabase(source);
  let journal: DatabaseSync | undefined;
  let ownsMain = false;
  let ownsSidecar = false;
  try {
    // Atomic claims, including the sidecar path: no competing backup can pass a
    // check-then-create window or clean up a different caller's completed pair.
    closeSync(openSync(destination, 'wx'));
    ownsMain = true;
    closeSync(openSync(destinationSidecar, 'wx'));
    ownsSidecar = true;
    writer.exec('BEGIN IMMEDIATE');
    const before = Number(writer.prepare('SELECT total_changes() AS n').get()!.n);
    recoverNumbering(writer);
    // A different process may have left an unreflected event between opening and
    // locking the source. Its replay is not visible to the backup reader yet.
    if (Number(writer.prepare('SELECT total_changes() AS n').get()!.n) !== before)
      throw new Error('Numbering recovery occurred during backup; retry after recovery commits.');
    const reader = new DatabaseSync(source, { readOnly: true });
    try {
      await backup(reader, destination);
    } finally {
      reader.close();
    }
    if (existsSync(sidecar)) {
      journal = new DatabaseSync(sidecar, { readOnly: true });
      await backup(journal, destinationSidecar);
    } else {
      rmSync(destinationSidecar);
      ownsSidecar = false;
    }
  } catch (error) {
    // Only remove the paths claimed by this invocation.
    if (ownsMain) rmSync(destination, { force: true });
    if (ownsSidecar) rmSync(destinationSidecar, { force: true });
    throw error;
  } finally {
    journal?.close();
    if (writer.isTransaction) writer.exec('ROLLBACK');
    writer.close();
  }
}
