import { DatabaseSync } from 'node:sqlite';
import { existsSync, linkSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { StorageError } from './errors';

const columns = ['NRCURRENT', 'NRNUMDIGIT', 'TXPREFIX', 'FGWITHCD', 'UPDCOUNTER'] as const;
export type NumberState = Record<(typeof columns)[number], string>;
export type NumberTarget = {
  physical: string;
  document: string;
  table: string;
  key: string;
  recordKey: string;
};
type Event = {
  sequence: number;
  id: string;
  occurredAt: string;
  target: NumberTarget;
  before: NumberState;
  after: NumberState;
};
const quote = (value: string) => '"' + value.replaceAll('"', '""') + '"';
const checkpointTable = 'xtea_numbering_checkpoint';
const identityTable = 'xtea_numbering_identity';
const failure = (message: string): never => {
  throw new StorageError('採番: ' + message, 409);
};
const location = (db: DatabaseSync) => {
  const path = db.location();
  if (!path) throw new StorageError('採番には保存先のあるSQLiteが必要です。', 422);
  return path;
};
export const numberingJournalPath = (db: DatabaseSync) => location(db) + '.numbers';
/** Provision the journal before publishing a numbered application definition. */
export function ensureNumberingJournal(db: DatabaseSync): string {
  // Serialize provisioners in the same main-before-journal lock order as reservations.
  const own = !db.isTransaction;
  if (own) db.exec('BEGIN IMMEDIATE');
  try {
    const { log, id } = journal(numberingJournalPath(db), false);
    log.close();
    if (own) db.exec('COMMIT');
    return id;
  } catch (error) {
    if (own && db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}
const appliedChanges = new WeakMap<DatabaseSync, number>();
export const numberingChanges = (db: DatabaseSync) => appliedChanges.get(db) ?? 0;
function trackNumberingChanges(db: DatabaseSync, operation: () => void) {
  const total = () => Number(db.prepare('SELECT total_changes() AS n').get()!.n);
  const before = total();
  try {
    operation();
  } finally {
    appliedChanges.set(db, numberingChanges(db) + total() - before);
  }
}

function initializeJournal(path: string) {
  // A main-DB writer lock excludes other provisioners, but not recovery readers.
  // Even transactional DDL at the final path would expose an empty pre-commit
  // snapshot. Publish only a closed, FULL-synchronously committed SQLite file.
  const temporary = path + '.initializing-' + randomUUID();
  let log: DatabaseSync | undefined;
  try {
    log = new DatabaseSync(temporary, { timeout: 5000 });
    log.exec(`PRAGMA synchronous=FULL;
      BEGIN IMMEDIATE;
      CREATE TABLE identity (id TEXT PRIMARY KEY, version INTEGER NOT NULL);
      CREATE TABLE events (sequence INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, target TEXT NOT NULL, before_state TEXT NOT NULL, after_state TEXT NOT NULL, occurred_at TEXT NOT NULL);`);
    log.prepare('INSERT INTO identity VALUES (?,1)').run(randomUUID());
    log.exec('COMMIT');
    log.close();
    log = undefined;
    try {
      // Unlike rename, linking atomically claims the final name without replacing
      // an existing journal. A competing winner is validated by journal() below.
      linkSync(temporary, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  } finally {
    log?.close();
    rmSync(temporary, { force: true });
    rmSync(temporary + '-journal', { force: true });
  }
}

function journal(path: string, readOnly: boolean) {
  if (!readOnly && !existsSync(path)) initializeJournal(path);
  const log = new DatabaseSync(path, { readOnly, timeout: 5000 });
  try {
    if (!readOnly) log.exec('PRAGMA synchronous=FULL');
    // Existing incomplete journals are corruption, not an invitation to assign
    // a new lineage or repair missing schema (including after an interrupted old initializer).
    const tables = log
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('identity','events')",
      )
      .all();
    if (tables.length !== 2) failure('確定記録の形式を確認してください。');
    const identity = log.prepare('SELECT * FROM identity').all();
    if (identity.length !== 1 || identity[0]!.version !== 1) {
      failure('確定記録の形式を確認してください。');
    }
    return { log, id: String(identity[0]!.id) };
  } catch (error) {
    log.close();
    throw error;
  }
}
function checkpoint(db: DatabaseSync, id: string) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(checkpointTable))
    return 0;
  return Number(
    db.prepare('SELECT sequence FROM ' + checkpointTable + ' WHERE journal=?').get(id)?.sequence ??
      0,
  );
}
function pending(db: DatabaseSync, log: DatabaseSync, id: string): Event[] {
  const after = checkpoint(db, id);
  const last = Number(log.prepare('SELECT MAX(sequence) AS n FROM events').get()!.n ?? 0);
  if (after > last) failure('確定記録がDBの反映位置より古いため、処理を停止しました。');
  const result = log.prepare('SELECT * FROM events WHERE sequence>? ORDER BY sequence').all(after);
  return result.map((row, index) => {
    if (Number(row.sequence) !== after + index + 1) failure('確定記録の連番が欠けています。');
    return {
      sequence: Number(row.sequence),
      id: String(row.id),
      occurredAt: String(row.occurred_at),
      target: JSON.parse(String(row.target)),
      before: JSON.parse(String(row.before_state)),
      after: JSON.parse(String(row.after_state)),
    };
  });
}
function read(db: DatabaseSync, target: NumberTarget): NumberState {
  const rows = db
    .prepare(
      'SELECT ' +
        columns.map(quote).join(',') +
        ' FROM ' +
        quote(target.physical) +
        ' WHERE IDNUMBER=?',
    )
    .all(target.key);
  if (rows.length !== 1) failure('制御行が見つからないか重複しています: ' + target.key.trimEnd());
  return Object.fromEntries(
    columns.map((key) => {
      if (rows[0]![key] == null) failure('制御行の' + key + 'がNULLです。');
      return [key, String(rows[0]![key])];
    }),
  ) as NumberState;
}
const same = (a: NumberState, b: NumberState) => columns.every((key) => a[key] === b[key]);
function mirror(db: DatabaseSync, target: NumberTarget, state: NumberState) {
  const result = db
    .prepare('UPDATE ' + quote(target.physical) + ' SET NRCURRENT=?,UPDCOUNTER=? WHERE IDNUMBER=?')
    .run(state.NRCURRENT, state.UPDCOUNTER, target.key);
  if (result.changes !== 1) failure('制御行への反映に失敗しました。');
}
function replay(db: DatabaseSync, log: DatabaseSync, id: string) {
  trackNumberingChanges(db, () => replayEvents(db, log, id));
}
function replayEvents(db: DatabaseSync, log: DatabaseSync, id: string) {
  const events = pending(db, log, id);
  if (!events.length) return;
  db.exec(
    'CREATE TABLE IF NOT EXISTS ' +
      checkpointTable +
      ' (journal TEXT PRIMARY KEY, sequence INTEGER NOT NULL)',
  );
  for (const event of events) {
    const binding = db
      .prepare('SELECT physical FROM xtea_table_bindings WHERE document=? AND table_id=?')
      .get(event.target.document, event.target.table);
    if (binding?.physical !== event.target.physical)
      failure('確定記録とテーブルの対応が一致しません。');
    if (!same(read(db, event.target), event.before))
      failure('未反映の採番と制御行が一致しません。確定記録を残して処理を停止しました。');
    mirror(db, event.target, event.after);
    db.prepare(
      'INSERT INTO xtea_app_versions VALUES (?,?,?,?) ON CONFLICT(document,table_id,record_key) DO UPDATE SET token=excluded.token',
    ).run(event.target.document, event.target.table, event.target.recordKey, event.id);
    db.prepare('INSERT INTO xtea_app_history VALUES (?,?,?,?,?,?,?)').run(
      event.id,
      event.target.document,
      '',
      'number-reservation',
      event.occurredAt,
      JSON.stringify({ table: event.target.table, key: event.target.key, values: event.before }),
      JSON.stringify({ table: event.target.table, key: event.target.key, values: event.after }),
    );
    db.prepare(
      'INSERT INTO ' +
        checkpointTable +
        ' VALUES (?,?) ON CONFLICT(journal) DO UPDATE SET sequence=excluded.sequence',
    ).run(id, event.sequence);
  }
}

/** Reapply durable reservations after rollback/startup, without committing the caller's work. */
function activeNumbering(db: DatabaseSync): boolean {
  if (
    !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='xtea_application'").get()
  )
    return false;
  const active = db.prepare('SELECT active, document FROM xtea_application WHERE id=1').get();
  if (!active?.active) return false;
  const version = db
    .prepare('SELECT definition FROM xtea_definition_versions WHERE revision=?')
    .get(active.active);
  if (!version) throw new StorageError('採番: 適用中の定義がありません。', 409);
  const document = (
    JSON.parse(String(version.definition)) as {
      documents: { id: string; attributes: Record<string, string> }[];
    }
  ).documents.find((item) => item.id === active.document);
  if (!document) throw new StorageError('採番: 適用中の文書がありません。', 409);
  return !!document.attributes.NumberingTable;
}

export function recoverNumbering(db: DatabaseSync, readOnly = false) {
  if (!db.location()) return;
  // Identity, checkpoint and active definition must describe one main-DB snapshot.
  // Separate autocommit reads can straddle a concurrent first apply and falsely
  // report an active numbered definition without its (atomically committed) identity.
  const own = !db.isTransaction;
  if (!own) {
    recoverNumberingSnapshot(db, readOnly, true);
    return;
  }
  db.exec('BEGIN');
  try {
    const needsReplay = recoverNumberingSnapshot(db, readOnly, false);
    db.exec('COMMIT');
    if (needsReplay) {
      // Ordinary observers need no writer lock. Only pending reservations need one;
      // recheck the entire snapshot after acquiring it, before replaying anything.
      db.exec('BEGIN IMMEDIATE');
      recoverNumberingSnapshot(db, readOnly, true);
      db.exec('COMMIT');
    }
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

function recoverNumberingSnapshot(db: DatabaseSync, readOnly: boolean, allowReplay: boolean) {
  const database = db.location();
  if (!database) return;
  const identityExists = db
    .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
    .get(identityTable);
  const identities = identityExists ? db.prepare('SELECT journal FROM ' + identityTable).all() : [];
  if (identityExists && identities.length !== 1) failure('DBの採番記録識別子を確認してください。');
  const hasCheckpoint = db
    .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
    .get(checkpointTable);
  const checkpoints = hasCheckpoint
    ? db.prepare('SELECT journal, sequence FROM ' + checkpointTable).all()
    : [];
  if (!existsSync(database + '.numbers')) {
    if (
      identities.length ||
      checkpoints.some((row) => Number(row.sequence) > 0) ||
      activeNumbering(db)
    )
      failure('確定記録ファイルがありません。DBと採番記録を一緒に復元してください。');
    return;
  }
  const { log, id } = journal(database + '.numbers', true);
  if (
    identities.some((row) => row.journal !== id) ||
    checkpoints.some((row) => row.journal !== id && Number(row.sequence) > 0)
  ) {
    log.close();
    failure('確定記録の識別子がDBと一致しません。');
  }
  try {
    // Old numbered DBs without either durable association cannot establish which
    // journal was used before a crash. Never silently accept a substituted empty log.
    if (!identities.length && !checkpoints.length && activeNumbering(db))
      failure('適用中の採番定義と記録の関連付けがありません。復元または移行を確認してください。');
    if (!pending(db, log, id).length) return;
    if (readOnly) failure('未反映の確定記録があります。書込接続で復旧してから読み取ってください。');
    if (!allowReplay) return true;
    replay(db, log, id);
  } finally {
    log.close();
  }
}

type Preview = Map<string, NumberState>;
const previews = new WeakMap<DatabaseSync, Preview[]>();
export function beginNumberingPreview(db: DatabaseSync) {
  const stack = previews.get(db) ?? [];
  const snapshot = new Map(stack.at(-1) ?? []);
  stack.push(snapshot);
  previews.set(db, stack);
  return () => {
    if (stack.at(-1) !== snapshot) throw new Error('採番検査の終了順序が不正です。');
    stack.pop();
    if (!stack.length) previews.delete(db);
  };
}

/** Main DB's writer lock serializes callers; a separate FULL-synchronous DB commits the number. */
export function reserveNumber<T>(
  db: DatabaseSync,
  target: NumberTarget,
  change: (state: NumberState) => { state: NumberState; result: T },
): T {
  const preview = previews.get(db)?.at(-1);
  if (preview) {
    const key = JSON.stringify(target);
    const next = change({ ...(preview.get(key) ?? read(db, target)) });
    preview.set(key, next.state);
    trackNumberingChanges(db, () => mirror(db, target, next.state));
    return next.result;
  }
  const own = !db.isTransaction;
  if (own) db.exec('BEGIN IMMEDIATE');
  let log: DatabaseSync | undefined;
  try {
    recoverNumbering(db);
    const opened = journal(numberingJournalPath(db), false);
    log = opened.log;
    // Uncommitted edits to a control row cannot become the base of an independent reservation.
    // Reconstruct the committed row plus this writer's durable, not-yet-committed reservations.
    const committed = new DatabaseSync(location(db), { readOnly: true, timeout: 5000 });
    let expected: NumberState;
    try {
      expected = read(committed, target);
      for (const event of pending(committed, log, opened.id))
        if (event.target.physical === target.physical && event.target.key === target.key) {
          if (!same(expected, event.before)) failure('確定記録の連続性を確認してください。');
          expected = event.after;
        }
    } finally {
      committed.close();
    }
    const before = read(db, target);
    if (!same(before, expected)) failure('採番制御行の変更を先に確定してください。');
    const next = change({ ...before });
    const eventId = randomUUID();
    log.exec('BEGIN IMMEDIATE');
    log
      .prepare(
        'INSERT INTO events(id,target,before_state,after_state,occurred_at) VALUES (?,?,?,?,?)',
      )
      .run(
        eventId,
        JSON.stringify(target),
        JSON.stringify(before),
        JSON.stringify(next.state),
        new Date().toISOString(),
      );
    log.exec('COMMIT');
    replay(db, log, opened.id);
    if (own) db.exec('COMMIT');
    return next.result;
  } catch (error) {
    if (own && db.isTransaction) db.exec('ROLLBACK');
    throw error;
  } finally {
    log?.close();
  }
}
