import { DatabaseSync, backup } from 'node:sqlite';
import { sqlitePath, sqlitePathSource } from './sqlite-path';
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
import { bindKnownPersistentDataScopes } from './connection-persistence';
import {
  callSQLiteHelper,
  retainSQLitePending,
  sweepRetainedSQLitePending,
  SQLiteHelperExitUnconfirmed,
} from './sqlite-helper';
import { authorizeConnection } from './connection-authorization';
import { bindSqlNativeFunctions } from './sql-native-functions';
export { retainSQLitePending, sweepRetainedSQLitePending } from './sqlite-helper';
export { SQLiteHelperExitUnconfirmed } from './sqlite-helper';
export { bindTransactionGuard } from './connection-authorization';

export function openDatabase(
  path: string,
  readOnly = false,
  initialize?: (db: DatabaseSync) => void,
): DatabaseSync {
  path = sqlitePath(path);
  const db = new DatabaseSync(sqlitePath(path), {
    readOnly,
    timeout: 5000,
    enableForeignKeyConstraints: true,
  });
  try {
    bindSqlNativeFunctions(db);
    bindKnownPersistentDataScopes(db, path);
    initialize?.(db);
    db.exec('PRAGMA foreign_keys = ON');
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

function restoreTransactionEffects(db: DatabaseSync, errors: unknown[]) {
  const callbacks = transactionRollbacks.get(db) ?? [];
  // Remove before invoking: a failed callback must neither skip its siblings nor
  // be replayed by a later cleanup attempt on this connection.
  transactionRollbacks.delete(db);
  for (const restore of callbacks.toReversed()) {
    try {
      restore();
    } catch (error) {
      errors.push(error);
    }
  }
}

function throwCleanupErrors(errors: unknown[]) {
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, 'SQLite transaction cleanup failed.');
}

export function endTransaction(db: DatabaseSync, commit: boolean) {
  if (commit) {
    try {
      authorizeConnection(db);
      recoverNumbering(db);
      authorizeConnection(db);
      db.exec('COMMIT');
    } catch (error) {
      // BUSY/constraint failures can leave the transaction open for its owner to
      // roll back. I/O/FULL errors may instead have rolled it back in SQLite.
      const errors = [error];
      if (!db.isOpen || !db.isTransaction) restoreTransactionEffects(db, errors);
      throwCleanupErrors(errors);
    }
    transactionRollbacks.delete(db);
    return;
  }
  rollbackTransaction(db, true);
}

function rollbackTransaction(db: DatabaseSync, recoverAfterRollback: boolean) {
  const recover =
    recoverAfterRollback && ((db.isOpen && db.isTransaction) || transactionRollbacks.has(db));
  const errors: unknown[] = [];
  try {
    if (db.isOpen && db.isTransaction) db.exec('ROLLBACK');
  } catch (error) {
    errors.push(error);
    // An unsuccessful rollback must never leave a reusable ambiguous owner.
    try {
      if (db.isOpen) db.close();
    } catch (closeError) {
      errors.push(closeError);
    }
  }
  restoreTransactionEffects(db, errors);
  if (recover && db.isOpen) {
    try {
      recoverNumbering(db);
    } catch (error) {
      errors.push(error);
    }
  }
  throwCleanupErrors(errors);
}

/** Dispose an owned connection even when rollback or non-SQL cleanup fails.
 * Closing SQLite also releases every read-only attached snapshot. */
export function closeDatabase(db: DatabaseSync) {
  const errors: unknown[] = [];
  try {
    // A disposed connection has no next operation to rebase. Durable numbering
    // is replayed by the next open, not by a closing (possibly read-only) handle.
    rollbackTransaction(db, false);
  } catch (error) {
    errors.push(error);
  } finally {
    try {
      if (db.isOpen) db.close();
    } catch (error) {
      errors.push(error);
    }
  }
  throwCleanupErrors(errors);
}

/** The callback must finish synchronously; no I/O awaits inside a transaction. */
export function transaction<T>(
  db: DatabaseSync,
  operation: () => T,
  mode: 'IMMEDIATE' | 'DEFERRED' = 'IMMEDIATE',
): T {
  db.exec('BEGIN ' + mode);
  try {
    const result = operation();
    if (result instanceof Promise) throw new Error('Transaction callbacks must be synchronous.');
    endTransaction(db, true);
    return result;
  } catch (error) {
    try {
      endTransaction(db, false);
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'SQLite transaction and rollback failed.');
    }
    throw error;
  }
}

/** Copy committed SQLite pages while the caller retains its source writer lock.
 * node:sqlite's online backup is async; a child in the same Node runtime lets a
 * synchronous owner retain that lock. Unlike VACUUM INTO this preserves schema
 * counters and rowids, so unchanged restore/export round trips remain identical. */
export function copySQLiteSnapshotSync(from: string, to: string) {
  // Resolve Windows relative paths in the owner, not in a reused child's older
  // working directory. Children still normalize at their own native boundary.
  from = sqlitePath(process.platform === 'win32' ? resolve(from) : from);
  to = sqlitePath(process.platform === 'win32' ? resolve(to) : to);
  const persistent = callSQLiteHelper('backup', { from, to });
  if (persistent.kind === 'reply') {
    let result: { ok?: boolean; error?: string };
    try {
      result = JSON.parse(persistent.body) as typeof result;
    } catch {
      throw new Error('SQLite backup helper returned an invalid response.');
    }
    if (result.error !== undefined) throw new Error(result.error);
    if (result.ok) return;
    throw new Error('SQLite backup helper returned an invalid response.');
  }
  if (persistent.kind === 'failed') {
    if (!persistent.childExitConfirmed)
      throw new SQLiteHelperExitUnconfirmed(persistent.message, persistent.childPid);
    throw new Error(persistent.message);
  }
  if (persistent.kind !== 'fallback') throw new Error('SQLite backup helper failed.');
  // The child cannot have started the copy before the owner receives its ack.
  execFileSync(
    process.execPath,
    [
      '--no-warnings',
      '--input-type=module',
      '--eval',
      `import { DatabaseSync, backup } from 'node:sqlite';
     import { createRequire } from 'node:module';
     const require = createRequire(import.meta.url);
     ${sqlitePathSource()}
     const reader = new DatabaseSync(sqlitePath(process.argv[1]), { readOnly: true, timeout: 5000 });
     try { await backup(reader, sqlitePath(process.argv[2])); } finally { reader.close(); }`,
      '--',
      from,
      to,
    ],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
  );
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
  destination = sqlitePath(destination);
  const journalSource = sqlitePath(source + '.numbers');
  const parent = dirname(dirname(destination));
  // Refuse ambiguous generated SQLite names before creating a private artifact.
  sqlitePath(join(parent, '.pending-checkpoint-XXXXXX', 'data.sqlite3.numbers'));
  if (existsSync(destination)) throw new Error('Checkpoint destination already exists.');
  mkdirSync(dirname(destination), { recursive: true });
  sweepRetainedSQLitePending(parent);
  const pending = mkdtempSync(join(parent, '.pending-checkpoint-'));
  const main = sqlitePath(join(pending, 'data.sqlite3'));
  const journalDestination = sqlitePath(join(pending, 'data.sqlite3.numbers'));
  let journal: DatabaseSync | undefined;
  let cleanupPending = true;
  try {
    if (existsSync(journalSource)) {
      journal = new DatabaseSync(sqlitePath(journalSource), { timeout: 5000 });
      journal.exec('BEGIN IMMEDIATE');
    }
    const before = Number(writer.prepare('SELECT total_changes() AS n').get()!.n);
    recoverNumbering(writer);
    if (Number(writer.prepare('SELECT total_changes() AS n').get()!.n) !== before)
      throw new Error(
        'Numbering recovery occurred during checkpoint; retry after recovery commits.',
      );
    copySQLiteSnapshotSync(source, main);
    if (journal) copySQLiteSnapshotSync(journalSource, journalDestination);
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
      ...(journal ? [journalDestination] : []),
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
  } catch (error) {
    if (error instanceof SQLiteHelperExitUnconfirmed) {
      cleanupPending = false;
      retainSQLitePending(error, pending);
    }
    throw error;
  } finally {
    if (journal?.isTransaction) journal.exec('ROLLBACK');
    journal?.close();
    // Never race cleanup against a child whose OS exit could not be confirmed.
    if (cleanupPending) rmSync(pending, { recursive: true, force: true });
  }
}

/** SQLite's online backup API; copying an active database file is not sufficient. */
export async function backupDatabase(source: string, destination: string): Promise<void> {
  if (resolve(source) === resolve(destination))
    throw new Error('Backup destination must differ from source.');
  const sidecar = sqlitePath(source + '.numbers');
  const destinationSidecar = sqlitePath(destination + '.numbers');
  source = sqlitePath(source);
  destination = sqlitePath(destination);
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
    const reader = new DatabaseSync(sqlitePath(source), { readOnly: true });
    try {
      await backup(reader, sqlitePath(destination));
    } finally {
      reader.close();
    }
    if (existsSync(sidecar)) {
      journal = new DatabaseSync(sqlitePath(sidecar), { readOnly: true });
      await backup(journal, sqlitePath(destinationSidecar));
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
