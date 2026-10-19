import { DatabaseSync, backup } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { resolve, dirname, join } from 'node:path';
import {
  closeSync,
  existsSync,
  openSync,
  rmSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  writeFileSync,
  fsyncSync,
} from 'node:fs';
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

/** Synchronous pre-mutation checkpoint. The caller holds BEGIN IMMEDIATE on the
 * main DB and validates the copied committed snapshot against its inspected state.
 * Keep main-before-journal lock ordering, as in backupDatabase/reserveNumber.
 * Directory rename publishes main, optional sidecar and manifest atomically;
 * failed or interrupted copies are never advertised in the backups directory. */
export function backupCheckpointSync(
  writer: DatabaseSync,
  destination: string,
  validate: (checkpoint: DatabaseSync) => void,
) {
  const source = writer.location();
  if (!source || !writer.isTransaction)
    throw new Error('Checkpoint requires a saved DB and its writer transaction.');
  if (existsSync(destination)) throw new Error('Checkpoint destination already exists.');
  mkdirSync(dirname(destination), { recursive: true });
  const pending = mkdtempSync(join(dirname(dirname(destination)), '.pending-checkpoint-'));
  const main = join(pending, 'data.sqlite3');
  let journal: DatabaseSync | undefined;
  try {
    if (existsSync(source + '.numbers')) {
      journal = new DatabaseSync(source + '.numbers', { timeout: 5000 });
      journal.exec('BEGIN IMMEDIATE');
    }
    const before = Number(writer.prepare('SELECT total_changes() AS n').get()!.n);
    recoverNumbering(writer);
    if (Number(writer.prepare('SELECT total_changes() AS n').get()!.n) !== before)
      throw new Error(
        'Numbering recovery occurred during checkpoint; retry after recovery commits.',
      );
    const copy = (from: string, to: string) => {
      // node:sqlite exposes online backup only asynchronously. Run that primitive
      // in the same Node runtime while this synchronous caller retains BOTH locks.
      // Unlike VACUUM INTO, it copies pages, including every implicit rowid, rather
      // than reconstructing tables. Never copy a live DB file without SQLite.
      execFileSync(
        process.execPath,
        [
          '--no-warnings',
          '--input-type=module',
          '--eval',
          `import { DatabaseSync, backup } from 'node:sqlite';
           const reader = new DatabaseSync(process.argv[1], { readOnly: true, timeout: 5000 });
           try { await backup(reader, process.argv[2]); } finally { reader.close(); }`,
          '--',
          from,
          to,
        ],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
      );
    };
    copy(source, main);
    if (journal) copy(source + '.numbers', main + '.numbers');
    const checkpoint = openDatabase(main, true);
    try {
      validate(checkpoint);
    } finally {
      checkpoint.close();
    }
    writeFileSync(
      join(pending, 'checkpoint.json'),
      JSON.stringify({
        format: 'xtea-checkpoint',
        version: 1,
        main: 'data.sqlite3',
        numbers: journal ? 'data.sqlite3.numbers' : null,
      }) + '\n',
    );
    // Flush every completed artifact before the directory becomes recoverable.
    for (const file of [
      main,
      ...(journal ? [main + '.numbers'] : []),
      join(pending, 'checkpoint.json'),
    ]) {
      const fd = openSync(file, 'r+');
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    }
    renameSync(pending, destination);
  } finally {
    if (journal?.isTransaction) journal.exec('ROLLBACK');
    journal?.close();
    rmSync(pending, { recursive: true, force: true });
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
