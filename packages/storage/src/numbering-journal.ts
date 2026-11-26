import { constants, DatabaseSync } from 'node:sqlite';
import { existsSync, linkSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { sqlitePath } from './sqlite-path';
import { isDeepStrictEqual } from 'node:util';
import { modelTableSchema, primaryKey, unpadChar, type ModelTable } from '@xtea/model';
import { wire } from './application-record-values';
import { applicationSqlValue } from './application-physical-values';
import type { SQLInputValue } from 'node:sqlite';
import { z } from 'zod';
import { isTerminalHostError, StorageError, terminalHostError } from './errors';
import { assertOfferAllowsIndependentWrite } from './application-offer-projection';
import { withSqlPolicy } from './connection-sql-policy';
import { authorizeConnection } from './connection-authorization';
import { notePersistentDataChange } from './connection-persistence';
import {
  canonicalNumberTarget,
  numberKeyMigrationDDL,
  parseNumberEvent,
  type NumberEvent,
  type NumberState,
  type NumberTarget,
} from './numbering-keys';
export type { NumberState, NumberTarget } from './numbering-keys';

const columns = ['NRCURRENT', 'NRNUMDIGIT', 'TXPREFIX', 'FGWITHCD', 'UPDCOUNTER'] as const;
const keyMigrationTable = 'xtea_numbering_key_migrations';
const quote = (value: string) => '"' + value.replaceAll('"', '""') + '"';
export const workspaceNumberingCheckpointTable = 'xtea_numbering_checkpoint';
const checkpointTable = workspaceNumberingCheckpointTable;
const identityTable = 'xtea_numbering_identity';
const trialNumbering = new WeakSet<DatabaseSync>();
function assertNumberingPublicationAllowed(db: DatabaseSync) {
  if (trialNumbering.has(db))
    throw terminalHostError(new Error('検査用のDBでは独立確定・回復を実行できません。'));
}
const failure = (message: string): never => {
  throw new StorageError('独立確定: ' + message, 409);
};
const location = (db: DatabaseSync) => {
  const path = db.location();
  if (!path) throw new StorageError('採番には保存先のあるSQLiteが必要です。', 422);
  return path;
};
export const numberingJournalPath = (db: DatabaseSync) => sqlitePath(location(db) + '.numbers');
/** Provision the journal before publishing a numbered application definition. */
export function ensureNumberingJournal(db: DatabaseSync): string {
  assertNumberingPublicationAllowed(db);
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
  const appliedBefore = numberingChanges(db);
  try {
    operation();
  } finally {
    // Nested replay is already included in the outer total_changes delta.
    appliedChanges.set(db, appliedBefore + total() - before);
  }
}

function initializeJournal(path: string) {
  // A main-DB writer lock excludes other provisioners, but not recovery readers.
  // Even transactional DDL at the final path would expose an empty pre-commit
  // snapshot. Publish only a closed, FULL-synchronously committed SQLite file.
  path = sqlitePath(path);
  const temporary = sqlitePath(path + '.initializing-' + randomUUID());
  let log: DatabaseSync | undefined;
  try {
    // The main DB can fit MAX_PATH while this UUID-suffixed file plus
    // SQLite's own -journal suffix does not. Normalize at every SQLite open,
    // as for managed sub-DB snapshots; Unix paths are unchanged.
    log = new DatabaseSync(sqlitePath(temporary), { timeout: 5000 });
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
  path = sqlitePath(path);
  if (!readOnly && !existsSync(path)) initializeJournal(path);
  const log = new DatabaseSync(sqlitePath(path), { readOnly, timeout: 5000 });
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
export function workspaceReservationCheckpoint(db: DatabaseSync) {
  const id = db.prepare('SELECT journal FROM ' + identityTable).get()?.journal;
  if (typeof id !== 'string') return failure('採番の基準が変更されました。');
  return checkpoint(db, id);
}
const recordTargetSchema = z
  .object({
    kind: z.literal('system-variant'),
    physical: z.string().min(1),
    document: z.string().min(1),
    table: z.string().min(1),
    key: z.string().min(1),
    recordKey: z.string(),
    valueEncoding: z.literal('sqlite-v1').optional(),
    // Full snapshots include computed values for comparison/audit, not bindings.
    generatedColumns: z
      .array(z.string().min(1))
      .nonempty()
      .refine(
        (fields) =>
          new Set(fields).size === fields.length &&
          !fields.some((field) => ['IDVARIANT', 'TXTYPE', 'TXVALUE', 'UPDCOUNTER'].includes(field)),
      )
      .optional(),
  })
  .strict();
const storedValueSchema = z.union([
  z.string(),
  z.null(),
  z
    .object({
      $sqlite: z.literal('integer'),
      value: z
        .string()
        .regex(/^-?\d{1,19}$/)
        .refine(
          (value) =>
            /^-?\d{1,19}$/.test(value) &&
            String(BigInt(value)) === value &&
            BigInt(value) >= -9223372036854775808n &&
            BigInt(value) <= 9223372036854775807n,
        ),
    })
    .strict(),
  z
    .object({
      $sqlite: z.literal('real'),
      value: z
        .string()
        .refine((value) => Number.isFinite(Number(value)) && String(Number(value)) === value),
    })
    .strict(),
  z
    .object({
      $sqlite: z.literal('blob'),
      value: z
        .string()
        .refine((value) => Buffer.from(value, 'base64').toString('base64') === value),
    })
    .strict(),
]);
const recordStateSchema = z.record(z.string(), storedValueSchema).nullable();
export type IndependentRecordTarget = z.infer<typeof recordTargetSchema>;
type RecordState = z.infer<typeof recordStateSchema>;
type StoredValue = z.infer<typeof storedValueSchema>;
const recordText = (value: StoredValue | undefined): string | null | undefined =>
  value !== null && typeof value === 'object' ? value.value : value;
const recordImage = (table: string, state: RecordState) =>
  JSON.stringify({
    table,
    rows: state
      ? [Object.fromEntries(Object.entries(state).map(([key, value]) => [key, recordText(value)]))]
      : [],
  });
type RecordEvent = {
  kind: 'system-variant';
  sequence: number;
  id: string;
  occurredAt: string;
  target: IndependentRecordTarget;
  before: RecordState;
  after: NonNullable<RecordState>;
  operation: string;
  historyBefore: string;
  historyAfter: string;
};
type IndependentEvent = NumberEvent | RecordEvent;
const isRecordEvent = (event: IndependentEvent): event is RecordEvent => 'kind' in event;
function pending(db: DatabaseSync, log: DatabaseSync, id: string): IndependentEvent[] {
  const after = checkpoint(db, id);
  const last = Number(log.prepare('SELECT MAX(sequence) AS n FROM events').get()!.n ?? 0);
  if (after > last) failure('確定記録がDBの反映位置より古いため、処理を停止しました。');
  const result = log.prepare('SELECT * FROM events WHERE sequence>? ORDER BY sequence').all(after);
  return result.map((row, index) => {
    if (Number(row.sequence) !== after + index + 1) failure('確定記録の連番が欠けています。');
    const event = parsedIndependentEvent(row);
    if (isRecordEvent(event)) {
      recordDefinition(db, event.target);
      return event;
    }
    return { ...event, target: resolvedTarget(db, event.target).target };
  });
}
export function parsedIndependentEvent(row: Record<string, unknown>) {
  try {
    const rawTarget = JSON.parse(String(row.target));
    if (rawTarget.kind === 'system-variant') {
      const target = recordTargetSchema.parse(rawTarget);
      const before = recordStateSchema.parse(JSON.parse(String(row.before_state)));
      const after = recordStateSchema.parse(JSON.parse(String(row.after_state)));
      const keys = z.array(z.string().nullable()).min(1).parse(JSON.parse(target.recordKey));
      if (
        JSON.stringify(keys) !== target.recordKey ||
        typeof recordText(after?.IDVARIANT) !== 'string' ||
        unpadChar(recordText(after?.IDVARIANT)!) !== unpadChar(target.key) ||
        (before && !/^\d+$/.test(recordText(before.UPDCOUNTER) ?? ''))
      )
        failure('システム変数の確定記録のキー・カウンタが不正です。');
      if (
        !after ||
        !['IDVARIANT', 'TXTYPE', 'TXVALUE', 'UPDCOUNTER'].every((key) =>
          Object.hasOwn(after!, key),
        ) ||
        !/^\d+$/.test(recordText(after!.UPDCOUNTER) ?? '') ||
        Number(recordText(after!.UPDCOUNTER)) > 2147483647 ||
        (before &&
          (Number(recordText(after!.UPDCOUNTER)) !== Number(recordText(before.UPDCOUNTER)) + 1 ||
            !isDeepStrictEqual(Object.keys(before).sort(), Object.keys(after!).sort()) ||
            Object.keys(before).some(
              (key) =>
                !['TXVALUE', 'UPDCOUNTER', ...(target.generatedColumns ?? [])].includes(key) &&
                !isDeepStrictEqual(before[key], after![key]),
            )))
      )
        failure('システム変数の確定記録が不正です。');
      if (
        !target.valueEncoding &&
        [before, after].some(
          (state) =>
            state &&
            Object.values(state).some((value) => value !== null && typeof value === 'object'),
        )
      )
        failure('システム変数の値の符号化を確認してください。');
      return {
        kind: 'system-variant' as const,
        sequence: z.number().int().positive().parse(row.sequence),
        id: z.uuid().parse(row.id),
        occurredAt: z.iso.datetime().parse(row.occurred_at),
        target,
        before,
        after: after!,
        operation: before ? 'system-variant-update' : 'system-variant-insert',
        historyBefore: recordImage(target.table, before),
        historyAfter: recordImage(target.table, after),
      };
    }
    return parseNumberEvent(row);
  } catch (error) {
    return failure(error instanceof Error ? error.message : '確定記録が不正です。');
  }
}
function resolvedTarget(db: DatabaseSync, target: NumberTarget) {
  const binding = db
    .prepare('SELECT physical,definition FROM xtea_table_bindings WHERE document=? AND table_id=?')
    .get(target.document, target.table);
  const current = binding?.physical === target.physical;
  const definition = current
    ? binding
    : db
        .prepare(
          'SELECT definition FROM xtea_schema_archives WHERE document=? AND table_id=? AND physical=? ORDER BY revision DESC LIMIT 1',
        )
        .get(target.document, target.table, target.physical);
  if (!definition) return failure('確定記録とテーブルの対応が一致しません。');
  try {
    return {
      target: canonicalNumberTarget(
        target,
        modelTableSchema.parse(JSON.parse(String(definition.definition))),
      ),
      current,
    };
  } catch (error) {
    return failure(error instanceof Error ? error.message : '確定記録の主キーが不正です。');
  }
}
function legacyKeyEvents(db: DatabaseSync, log: DatabaseSync, id: string) {
  const migrated = db
    .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
    .get(keyMigrationTable)
    ? Number(
        db
          .prepare('SELECT MAX(sequence) AS n FROM ' + keyMigrationTable + ' WHERE journal=?')
          .get(id)!.n ?? 0,
      )
    : 0;
  return log
    .prepare(
      "SELECT * FROM events WHERE sequence>? AND (json_extract(target,'$.keyVersion') IS NULL OR json_extract(target,'$.keyVersion')<>2) ORDER BY sequence",
    )
    .all(migrated)
    .flatMap((row) => {
      const event = parsedIndependentEvent(row);
      if (isRecordEvent(event)) return [];
      if (
        event.target.keyVersion !== undefined ||
        event.target.recordKey === JSON.stringify([event.target.key]) ||
        event.target.recordKey === JSON.stringify([unpadChar(event.target.key)])
      )
        return [];
      const resolved = resolvedTarget(db, event.target);
      return event.target.recordKey === resolved.target.recordKey
        ? []
        : [
            {
              ...event,
              originalKey: event.target.recordKey,
              target: resolved.target,
              current: resolved.current,
            },
          ];
    });
}
function versionSnapshot(db: DatabaseSync) {
  return db.prepare('SELECT * FROM xtea_app_versions ORDER BY document,table_id,record_key').all();
}
function repairAppliedKeys(
  db: DatabaseSync,
  events: ReturnType<typeof legacyKeyEvents>,
  applied: number,
) {
  const affected = new Map<string, (typeof events)[number]>();
  for (const event of events.filter((event) => event.current && event.sequence <= applied)) {
    const history = db
      .prepare('SELECT document,operation,before_json,after_json FROM xtea_app_history WHERE id=?')
      .get(event.id);
    const image = (values: NumberState) => ({
      table: event.target.table,
      key: event.target.key,
      values,
    });
    if (
      !history ||
      history.document !== event.target.document ||
      history.operation !== 'number-reservation' ||
      !isDeepStrictEqual(JSON.parse(String(history.before_json)), image(event.before)) ||
      !isDeepStrictEqual(JSON.parse(String(history.after_json)), image(event.after))
    )
      failure('旧採番の監査と確定記録が一致しません。');
    // Rotate only a PROVEN polluted alias. A later genuine write to bare K is
    // untouched. Keep the original token in the append-only migration row; never
    // restore an old token whose chronology relative to later edits is unknown.
    db.prepare(
      'UPDATE xtea_app_versions SET token=? WHERE document=? AND table_id=? AND record_key=? AND token=?',
    ).run(randomUUID(), event.target.document, event.target.table, event.originalKey, event.id);
    affected.set(
      JSON.stringify([event.target.document, event.target.table, event.target.recordKey]),
      event,
    );
  }
  for (const event of affected.values()) {
    const { document, table, recordKey } = event.target;
    // Unknown later edits must not be "restored" to an old token (ABA). Rotate
    // once, without guessing token chronology or changing any business value.
    db.prepare(
      'INSERT INTO xtea_app_versions VALUES (?,?,?,?) ON CONFLICT(document,table_id,record_key) DO UPDATE SET token=excluded.token',
    ).run(document, table, recordKey, randomUUID());
  }
}

class MissingNumberRow extends StorageError {
  constructor(key: string) {
    super('独立確定: 制御行が見つかりません: ' + key.trimEnd(), 409);
  }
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
  if (!rows.length) throw new MissingNumberRow(target.key);
  if (rows.length !== 1) failure('制御行が重複しています: ' + target.key.trimEnd());
  return Object.fromEntries(
    columns.map((key) => {
      if (rows[0]![key] == null) failure('制御行の' + key + 'がNULLです。');
      return [key, String(rows[0]![key])];
    }),
  ) as NumberState;
}
const same = (a: NumberState, b: NumberState) => columns.every((key) => a[key] === b[key]);
function mirror(db: DatabaseSync, target: NumberTarget, state: NumberState) {
  const statement = db.prepare(
    'UPDATE ' + quote(target.physical) + ' SET NRCURRENT=?,UPDCOUNTER=? WHERE IDNUMBER=?',
  );
  const trial = trialNumbering.has(db);
  const hadTransaction = trial && db.isTransaction;
  let changes: number | bigint;
  try {
    changes = statement.run(state.NRCURRENT, state.UPDCOUNTER, target.key).changes;
  } catch (error) {
    // Interpret a statement constraint only inside the disposable lane. A
    // lost scratch transaction (e.g. RAISE(ROLLBACK)), auth/IO, and failures
    // outside the UPDATE itself must still reach the coordinator as faults.
    if (
      trial &&
      !isTerminalHostError(error) &&
      error instanceof Error &&
      'code' in error &&
      error.code === 'ERR_SQLITE_ERROR' &&
      'errcode' in error &&
      typeof error.errcode === 'number' &&
      (error.errcode & 0xff) === 19 &&
      db.isOpen &&
      (!hadTransaction || db.isTransaction)
    ) {
      const refusal = new StorageError('確認用の仮採番が制約に違反しました: ' + error.message, 422);
      refusal.cause = error;
      throw refusal;
    }
    throw error;
  }
  if (changes !== 1) failure('制御行への反映に失敗しました。');
}
function replay(db: DatabaseSync, log: DatabaseSync, id: string) {
  trackNumberingChanges(db, () => replayEvents(db, log, id));
}
function replayEvents(
  db: DatabaseSync,
  log: DatabaseSync,
  id: string,
  events = pending(db, log, id),
) {
  if (!events.length) return;
  db.exec(
    'CREATE TABLE IF NOT EXISTS ' +
      checkpointTable +
      ' (journal TEXT PRIMARY KEY, sequence INTEGER NOT NULL)',
  );
  for (const event of events) {
    if (isRecordEvent(event)) {
      if (!isDeepStrictEqual(readRecord(db, event.target), event.before))
        failure('未反映のシステム変数と制御行が一致しません。確定記録を保持します。');
      mirrorRecord(db, event);
      recordMetadata(db, event);
      db.prepare(
        'INSERT INTO ' +
          checkpointTable +
          ' VALUES (?,?) ON CONFLICT(journal) DO UPDATE SET sequence=excluded.sequence',
      ).run(id, event.sequence);
      continue;
    }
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
function activeNumbering(db: DatabaseSync, attribute = 'NumberingTable'): boolean {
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
  return !!document.attributes[attribute];
}

export function recoverNumbering(db: DatabaseSync, readOnly = false) {
  assertNumberingPublicationAllowed(db);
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
    // Upgrade pre-autonomous variant-only applications in one locked snapshot,
    // before a caller can own a transaction. Numbered applications retain their
    // stricter existing lineage barrier. Never inspect active/identity separately.
    const needsIdentity = () =>
      activeNumbering(db, 'VariantsTable') &&
      !activeNumbering(db) &&
      !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(identityTable);
    if (!readOnly && needsIdentity()) {
      db.exec('COMMIT; BEGIN IMMEDIATE');
      const before = numberingChanges(db);
      if (needsIdentity()) {
        const id = ensureNumberingJournal(db);
        const opened = journal(numberingJournalPath(db), true);
        try {
          // A legacy variant-only database had no autonomous variant events.
          // A nonempty, unassociated file could be a substituted lineage, not
          // an invitation to adopt/replay it. A prior positive checkpoint is proof.
          if (
            Number(opened.log.prepare('SELECT COUNT(*) AS n FROM events').get()!.n) > 0 &&
            checkpoint(db, id) === 0
          )
            failure('適用中の制御定義と記録の関連付けがありません。復元を確認してください。');
        } finally {
          opened.log.close();
        }
        db.exec(
          'CREATE TABLE IF NOT EXISTS ' +
            identityTable +
            ' (id INTEGER PRIMARY KEY CHECK(id=1), journal TEXT NOT NULL) STRICT',
        );
        db.prepare('INSERT INTO ' + identityTable + ' VALUES (1,?) ON CONFLICT(id) DO NOTHING').run(
          id,
        );
      }
      recoverNumberingSnapshot(db, false, true);
      db.exec('COMMIT');
      if (numberingChanges(db) !== before) notePersistentDataChange(db);
      return;
    }
    const needsReplay = recoverNumberingSnapshot(db, readOnly, false);
    db.exec('COMMIT');
    if (needsReplay) {
      // Ordinary observers need no writer lock. Only pending reservations need one;
      // recheck the entire snapshot after acquiring it, before replaying anything.
      db.exec('BEGIN IMMEDIATE');
      const before = numberingChanges(db);
      recoverNumberingSnapshot(db, readOnly, true);
      db.exec('COMMIT');
      if (numberingChanges(db) !== before) notePersistentDataChange(db);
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
  if (!existsSync(sqlitePath(database + '.numbers'))) {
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
    const legacy = legacyKeyEvents(db, log, id);
    if (!pending(db, log, id).length && !legacy.length) return;
    if (readOnly)
      failure(
        '未反映の確定記録または旧キーの移行があります。書込接続で復旧してから読み取ってください。',
      );
    if (!allowReplay) return true;
    trackNumberingChanges(db, () => {
      const original = legacy.length ? JSON.stringify(versionSnapshot(db)) : '';
      repairAppliedKeys(db, legacy, checkpoint(db, id));
      replayEvents(db, log, id);
      if (legacy.length) {
        if (
          !db
            .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
            .get(keyMigrationTable)
        )
          db.exec(numberKeyMigrationDDL);
        db.prepare('INSERT INTO ' + keyMigrationTable + ' VALUES (?,?,2,?)').run(
          id,
          checkpoint(db, id),
          original,
        );
      }
    });
  } finally {
    log.close();
  }
}

function generatedRecordColumns(
  db: DatabaseSync,
  target: Pick<IndependentRecordTarget, 'physical'>,
): string[] {
  return db
    .prepare('PRAGMA table_xinfo(' + quote(target.physical) + ')')
    .all()
    .filter((column) => column.hidden === 2 || column.hidden === 3)
    .map((column) => String(column.name))
    .sort();
}
function recordDefinition(db: DatabaseSync, target: IndependentRecordTarget) {
  const binding = db
    .prepare('SELECT physical,definition FROM xtea_table_bindings WHERE document=? AND table_id=?')
    .get(target.document, target.table);
  if (binding?.physical !== target.physical) failure('確定記録とテーブルの対応が一致しません。');
  const table = modelTableSchema.parse(JSON.parse(String(binding!.definition)));
  if (
    target.generatedColumns &&
    !isDeepStrictEqual(target.generatedColumns, generatedRecordColumns(db, target))
  )
    failure('システム変数の生成列と確定記録が一致しません。');
  if (
    !primaryKey(table).length ||
    !table.fields.some((field) => field.id === 'IDVARIANT' && !field.virtual)
  )
    failure('システム変数の確定記録と定義が一致しません。');
  return table;
}
function encodeStoredValue(value: SQLInputValue): StoredValue {
  if (typeof value === 'bigint') return { $sqlite: 'integer', value: value.toString() };
  if (typeof value === 'number') return { $sqlite: 'real', value: String(value) };
  if (ArrayBuffer.isView(value))
    return {
      $sqlite: 'blob',
      value: wire(Buffer.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)))!,
    };
  if (value === null || typeof value === 'string') return value;
  return failure('システム変数の格納値の型が不正です。');
}
function decodeStoredValue(
  table: ModelTable,
  fieldId: string,
  value: StoredValue,
  target: IndependentRecordTarget,
): SQLInputValue {
  if (value !== null && typeof value === 'object') {
    if (value.$sqlite === 'integer') return BigInt(value.value);
    if (value.$sqlite === 'real') return Number(value.value);
    // Use the shared canonical binary adapter, without adding constraints to a
    // successfully stored extra column/default. SQLite storage type is explicit.
    return applicationSqlValue(
      { ...table.fields[0]!, id: fieldId, type: 'BLOB', size: 0, scale: 0, nullable: true },
      value.value,
    );
  }
  if (target.valueEncoding || value === null) return value;
  // Existing untagged scalar journals remain readable using their field types.
  const field = table.fields.find((field) => field.id === fieldId && !field.virtual);
  return field
    ? applicationSqlValue(field, value)
    : fieldId === 'UPDCOUNTER'
      ? BigInt(value)
      : value;
}
function readRecord(db: DatabaseSync, target: IndependentRecordTarget): RecordState {
  const table = recordDefinition(db, target);
  const char = table.fields.find((field) => field.id === 'IDVARIANT')!.type === 'CHAR';
  const predicate = char ? 'rtrim(IDVARIANT, char(32))=rtrim(?, char(32))' : 'IDVARIANT=?';
  const statement = db.prepare('SELECT * FROM ' + quote(target.physical) + ' WHERE ' + predicate);
  statement.setReadBigInts(true);
  const rows = statement.all(target.key);
  if (rows.length > 1) failure('システム変数のIDが重複しています。');
  return rows[0]
    ? Object.fromEntries(
        Object.entries(rows[0]).map(([key, value]) => [
          key,
          target.valueEncoding ? encodeStoredValue(value) : wire(value),
        ]),
      )
    : null;
}
function recordKey(
  db: DatabaseSync,
  target: IndependentRecordTarget,
  state: NonNullable<RecordState>,
) {
  const table = recordDefinition(db, target);
  return JSON.stringify(
    primaryKey(table).map((key) => {
      const value = recordText(state[key]);
      return value == null
        ? null
        : table.fields.find((field) => field.id === key)?.type === 'CHAR'
          ? unpadChar(value)
          : value;
    }),
  );
}
function mirrorRecord(db: DatabaseSync, event: RecordEvent) {
  const { target, after } = event;
  if (recordKey(db, target, after) !== target.recordKey)
    failure('システム変数のレコードキーが不正です。');
  const table = recordDefinition(db, target);
  if (event.before) {
    const char = table.fields.find((field) => field.id === 'IDVARIANT')!.type === 'CHAR';
    const predicate = char ? 'rtrim(IDVARIANT, char(32))=rtrim(?, char(32))' : 'IDVARIANT=?';
    // Original setter changes only these two columns. Do not rewrite unrelated
    // fields (in particular binary data in an extended control definition).
    const result = db
      .prepare(
        'UPDATE ' +
          quote(target.physical) +
          ' SET TXVALUE=?,UPDCOUNTER=?' +
          ' WHERE ' +
          predicate +
          ' AND UPDCOUNTER=?',
      )
      .run(
        decodeStoredValue(table, 'TXVALUE', after.TXVALUE!, target),
        decodeStoredValue(table, 'UPDCOUNTER', after.UPDCOUNTER!, target),
        target.key,
        recordText(event.before.UPDCOUNTER)!,
      );
    if (result.changes !== 1) failure('システム変数の更新が競合しました。');
  } else {
    // SQLite computes VIRTUAL and STORED columns on INSERT. Preserve their
    // snapshot values, but never try to bind them (including old pending events).
    const generated = generatedRecordColumns(db, target);
    const fields = Object.keys(after).filter((field) => !generated.includes(field));
    const values = fields.map((field) => decodeStoredValue(table, field, after[field]!, target));
    db.prepare(
      'INSERT INTO ' +
        quote(target.physical) +
        ' (' +
        fields.map(quote).join(',') +
        ') VALUES (' +
        fields.map(() => '?').join(',') +
        ')',
    ).run(...values);
  }
  if (target.valueEncoding && !isDeepStrictEqual(readRecord(db, target), after))
    failure('システム変数の格納型・値が確定記録と一致しません。');
}
function recordMetadata(db: DatabaseSync, event: RecordEvent) {
  const { target } = event;
  db.prepare(
    'INSERT INTO xtea_app_versions VALUES (?,?,?,?) ON CONFLICT(document,table_id,record_key) DO UPDATE SET token=excluded.token',
  ).run(target.document, target.table, target.recordKey, event.id);
  db.prepare('INSERT INTO xtea_app_history VALUES (?,?,?,?,?,?,?)').run(
    event.id,
    target.document,
    'session',
    event.operation,
    event.occurredAt,
    event.historyBefore,
    event.historyAfter,
  );
}

/** Share the numbering journal's lineage, lock order, checkpoint and recovery.
 * Prepare under a savepoint first: failed constraints/audit writes never publish a durable event. */
export function reserveIndependentRecord(
  db: DatabaseSync,
  input: Omit<IndependentRecordTarget, 'recordKey' | 'valueEncoding' | 'generatedColumns'>,
  change: () => void,
): null {
  assertOfferAllowsIndependentWrite(db);
  assertNumberingPublicationAllowed(db);
  authorizeConnection(db);
  if (!db.isTransaction) failure('システム変数更新にはトランザクションが必要です。');
  trackNumberingChanges(db, () => {
    recoverNumbering(db);
    const generated = generatedRecordColumns(db, input);
    const target = {
      ...input,
      recordKey: '',
      valueEncoding: 'sqlite-v1' as const,
      ...(generated.length ? { generatedColumns: generated } : {}),
    };
    const { log, id } = journal(numberingJournalPath(db), false);
    try {
      const committed = new DatabaseSync(sqlitePath(location(db)), {
        readOnly: true,
        timeout: 5000,
      });
      let expected: RecordState;
      try {
        expected = readRecord(committed, target);
        for (const event of pending(committed, log, id))
          if (
            isRecordEvent(event) &&
            event.target.physical === target.physical &&
            (recordDefinition(db, target).fields.find((field) => field.id === 'IDVARIANT')!.type ===
            'CHAR'
              ? unpadChar(event.target.key) === unpadChar(target.key)
              : event.target.key === target.key)
          ) {
            const typed = (state: RecordState): RecordState =>
              state &&
              Object.fromEntries(
                Object.entries(state).map(([field, value]) => [
                  field,
                  encodeStoredValue(
                    decodeStoredValue(recordDefinition(db, target), field, value, event.target),
                  ),
                ]),
              );
            if (!isDeepStrictEqual(expected, typed(event.before)))
              failure('確定記録の連続性を確認してください。');
            expected = typed(event.after);
          }
      } finally {
        committed.close();
      }
      const before = readRecord(db, target);
      if (!isDeepStrictEqual(before, expected))
        failure('システム変数制御行の変更を先に確定してください。更新が競合しました。');
      db.exec('SAVEPOINT xtea_independent_record');
      let event: RecordEvent;
      try {
        change();
        const after = readRecord(db, target);
        if (!after) failure('システム変数への反映に失敗しました。');
        target.recordKey = recordKey(db, target, after!);
        event = {
          kind: 'system-variant',
          sequence: 0,
          id: randomUUID(),
          occurredAt: new Date().toISOString(),
          target,
          before,
          after: after!,
          operation: before ? 'system-variant-update' : 'system-variant-insert',
          historyBefore: recordImage(target.table, before),
          historyAfter: recordImage(target.table, after),
        };
        // Exercise the actual replay SQL, not just value decoding, before the
        // journal can commit. Recompute generated columns and verify the complete
        // resulting snapshot while any mismatch is still safely undoable.
        db.exec('ROLLBACK TO xtea_independent_record');
        mirrorRecord(db, event);
        recordMetadata(db, event);
      } finally {
        db.exec('ROLLBACK TO xtea_independent_record; RELEASE xtea_independent_record');
      }
      publishIndependentEvent(db, log, id, target, before, event.after, event.id, event.occurredAt);
    } finally {
      log.close();
    }
  });
  return null;
}

/** One durable publication/replay boundary for numbering and autonomous controls. */
function publishIndependentEvent(
  db: DatabaseSync,
  log: DatabaseSync,
  journalId: string,
  target: NumberTarget | IndependentRecordTarget,
  before: NumberState | RecordState,
  after: NumberState | NonNullable<RecordState>,
  eventId: string = randomUUID(),
  occurredAt = new Date().toISOString(),
) {
  assertOfferAllowsIndependentWrite(db);
  // Validate the exact durable envelope before publishing it, including custom
  // INSERT defaults. An invalid event must never poison recovery.
  const encoded = {
    sequence: 1,
    id: eventId,
    target: JSON.stringify(target),
    before_state: JSON.stringify(before),
    after_state: JSON.stringify(after),
    occurred_at: occurredAt,
  };
  parsedIndependentEvent(encoded);
  log.exec('BEGIN IMMEDIATE');
  log
    .prepare(
      'INSERT INTO events(id,target,before_state,after_state,occurred_at) VALUES (?,?,?,?,?)',
    )
    .run(eventId, encoded.target, encoded.before_state, encoded.after_state, occurredAt);
  authorizeConnection(db);
  log.exec('COMMIT');
  // Durable even if mirroring or the caller later fails. Never move this signal
  // to a successful main-DB commit: recovery and backup rely on the journal.
  notePersistentDataChange(db);
  replay(db, log, journalId);
}

type PreviewChange = { target: NumberTarget; before: NumberState; after: NumberState };
type Preview = { states: Map<string, NumberState>; reversible?: Map<string, PreviewChange> };
const previews = new WeakMap<DatabaseSync, Preview[]>();

// A trigger or cascading write cannot be compensated by restoring two columns.
function reversibleMirror(db: DatabaseSync, target: NumberTarget, state: NumberState) {
  try {
    const withUncountedWorkspaceAccounting = (
      db as DatabaseSync & {
        withUncountedWorkspaceAccounting?: <T>(operation: () => T) => T;
      }
    ).withUncountedWorkspaceAccounting;
    withSqlPolicy(
      db,
      (code, table, column, schema, trigger) => {
        if (
          trigger ||
          code === constants.SQLITE_INSERT ||
          code === constants.SQLITE_DELETE ||
          (code === constants.SQLITE_UPDATE &&
            !(
              schema === 'main' &&
              table === target.physical &&
              (column === 'NRCURRENT' || column === 'UPDCOUNTER')
            ))
        )
          return constants.SQLITE_DENY;
        return constants.SQLITE_OK;
      },
      () => {
        const apply = () => mirror(db, target, state);
        trackNumberingChanges(db, () =>
          withUncountedWorkspaceAccounting ? withUncountedWorkspaceAccounting(apply) : apply(),
        );
      },
    );
  } catch (error) {
    throw terminalHostError(new Error('確認用の仮採番を安全に反映できません。', { cause: error }));
  }
}

export function beginNumberingPreview(db: DatabaseSync, mode: 'mirror' | 'reversible' = 'mirror') {
  const stack = previews.get(db) ?? [];
  const parent = stack.at(-1);
  const snapshot: Preview = {
    states: new Map(parent?.states),
    reversible: mode === 'reversible' || parent?.reversible ? new Map() : undefined,
  };
  stack.push(snapshot);
  previews.set(db, stack);
  return (restore = mode === 'mirror') => {
    if (stack.at(-1) !== snapshot) throw new Error('採番検査の終了順序が不正です。');
    stack.pop();
    if (!stack.length) previews.delete(db);
    if (!restore || !db.isTransaction) return;
    for (const { target, before, after } of snapshot.reversible?.values() ?? []) {
      try {
        const live = read(db, target);
        // A nested owner's rollback may already have restored its own image.
        if (mode === 'mirror' && same(live, before)) continue;
        if (!same(live, after)) failure('確認中に仮採番の制御行が変更されました。');
        reversibleMirror(db, target, before);
      } catch (error) {
        throw terminalHostError(error);
      }
    }
  };
}

export function hasNumberingPreview(db: DatabaseSync) {
  return previews.has(db);
}

/** The coordinator's disposable image may see provisional counters, including
 * multiple allocations in statement order. Its entire image is thrown away;
 * no restoration, journal recovery or independent publication is permitted. */
export function withTrialNumbering(db: DatabaseSync, probe: () => void) {
  if (previews.has(db)) throw new Error('採番検査のモードが混在しています。');
  const end = beginNumberingPreview(db);
  trialNumbering.add(db);
  try {
    const result: unknown = probe();
    if (result instanceof Promise) throw new Error('Asynchronous numbering trial.');
  } finally {
    try {
      end(false);
    } finally {
      trialNumbering.delete(db);
    }
  }
}

/** Main DB's writer lock serializes callers; a separate FULL-synchronous DB commits the number. */
// Import committed journal events into a private baseline and its manual image.
export function mirrorWorkspaceReservation(
  main: DatabaseSync,
  copies: readonly DatabaseSync[],
  before: number,
  kind?: 'number' | 'system-variant',
  through?: number,
) {
  using log = journal(numberingJournalPath(main), true).log;
  const id = String(main.prepare('SELECT journal FROM ' + identityTable).get()!.journal);
  const latest = through ?? checkpoint(main, id);
  const events = pending(copies[0]!, log, id).filter(
    (event) => event.sequence > before && event.sequence <= latest,
  );
  const identity = (db: DatabaseSync) =>
    db.prepare('SELECT journal FROM ' + identityTable).get()?.journal;
  if (
    copies.some((db) => identity(db) !== id || checkpoint(db, id) !== before) ||
    (kind !== undefined &&
      events.some((event) => isRecordEvent(event) !== (kind === 'system-variant')))
  )
    failure('採番の基準が変更されました。');
  const expected = new Map<
    string,
    { record: boolean; state: NumberState | RecordState }
  >();
  for (const event of events) {
    const { document, table, recordKey } = event.target;
    const version = (db: DatabaseSync) =>
      db
        .prepare(
          'SELECT token FROM xtea_app_versions WHERE document=? AND table_id=? AND record_key=?',
        )
        .get(document, table, recordKey)?.token;
    const record = isRecordEvent(event);
    const targetKey = JSON.stringify([
      record ? 'record' : 'number',
      event.target.physical,
      document,
      table,
      event.target.key,
      recordKey,
    ]);
    const previous = expected.get(targetKey);
    if (previous) {
      const continuous = record
        ? previous.record && isDeepStrictEqual(previous.state, event.before)
        : !previous.record && same(previous.state as NumberState, event.before);
      if (!continuous) failure('未反映の採番・システム変数と制御行が一致しません。');
    } else {
      if (
        copies.some((db) =>
          record
            ? !isDeepStrictEqual(readRecord(db, event.target), event.before)
            : !same(read(db, event.target), event.before),
        )
      )
        failure('未反映の採番・システム変数と制御行が一致しません。');
      if (copies.some((db) => version(db) !== version(copies[0]!)))
        failure('採番制御行の変更を先に確定してください。');
    }
    expected.set(targetKey, { record, state: event.after });
  }
  for (const db of copies) replayEvents(db, log, id, events);
  return latest;
}
/** Before publishing any new reservation, compare every target under the main
 * writer lease. Journal COMMIT cannot be undone by rolling back that lease. */
export function preflightWorkspaceReservation(
  main: DatabaseSync,
  copies: readonly DatabaseSync[],
  targets: readonly NumberTarget[],
) {
  if (!main.isTransaction) throw new Error('Workspace numbering requires a writer lease.');
  const identity = (db: DatabaseSync) =>
    db.prepare('SELECT journal FROM ' + identityTable).get()?.journal;
  const id = identity(main);
  if (typeof id !== 'string') return failure('採番の基準が変更されました。');
  const before = checkpoint(main, id);
  if (copies.some((db) => identity(db) !== id || checkpoint(db, id) !== before))
    failure('採番の基準が変更されました。');
  for (const { physical, key, document, table, recordKey } of targets) {
    const row = (db: DatabaseSync) => {
      const query = db.prepare('SELECT * FROM ' + quote(physical) + ' WHERE IDNUMBER=?');
      query.setReadBigInts(true);
      return query.all(key);
    };
    const version = (db: DatabaseSync) =>
      db
        .prepare(
          'SELECT token FROM xtea_app_versions WHERE document=? AND table_id=? AND record_key=?',
        )
        .get(document, table, recordKey)?.token;
    const value = row(main),
      token = version(main);
    if (copies.some((db) => !isDeepStrictEqual(row(db), value) || version(db) !== token))
      failure('採番制御行の変更を先に確定してください。');
  }
  return before;
}

export function preflightWorkspaceSystemVariant(
  main: DatabaseSync,
  copies: readonly DatabaseSync[],
  input: Pick<IndependentRecordTarget, 'kind' | 'document' | 'table' | 'physical' | 'key'>,
) {
  const before = preflightWorkspaceReservation(main, copies, []);
  const target = { ...input, recordKey: '', valueEncoding: 'sqlite-v1' as const };
  const row = readRecord(main, target);
  const key = row && recordKey(main, target, row);
  const version = (db: DatabaseSync) =>
    key &&
    db
      .prepare(
        'SELECT token FROM xtea_app_versions WHERE document=? AND table_id=? AND record_key=?',
      )
      .get(input.document, input.table, key)?.token;
  const expectedVersion = version(main);
  if (
    copies.some(
      (db) => !isDeepStrictEqual(readRecord(db, target), row) || version(db) !== expectedVersion,
    )
  )
    failure('システム変数制御行の変更を先に確定してください。更新が競合しました。');
  return before;
}

export function reserveNumber<T>(
  db: DatabaseSync,
  target: NumberTarget,
  change: (state: NumberState) => { state: NumberState; result: T },
  missing?: { result: T },
): T {
  assertOfferAllowsIndependentWrite(db);
  // Number reservations commit independently of the main business transaction.
  // They need the same trusted identity barrier as an ordinary checkpoint.
  authorizeConnection(db);
  const preview = previews.get(db)?.at(-1);
  if (preview) {
    const key = JSON.stringify(target);
    let before = preview.states.get(key);
    if (!before) {
      try {
        before = read(db, target);
      } catch (error) {
        if (missing && error instanceof MissingNumberRow) return missing.result;
        throw error;
      }
    }
    const next = change({ ...before });
    if (preview.reversible) {
      const live = read(db, target);
      const previous = preview.reversible.get(key);
      if (previous && !same(live, previous.after))
        throw terminalHostError(new StorageError('確認中に仮採番の制御行が変更されました。', 409));
      reversibleMirror(db, target, next.state);
      preview.reversible.set(key, {
        target,
        before: previous?.before ?? live,
        after: { ...live, NRCURRENT: next.state.NRCURRENT, UPDCOUNTER: next.state.UPDCOUNTER },
      });
    } else trackNumberingChanges(db, () => mirror(db, target, next.state));
    preview.states.set(key, next.state);
    return next.result;
  }
  assertNumberingPublicationAllowed(db);
  const own = !db.isTransaction;
  if (own) db.exec('BEGIN IMMEDIATE');
  let log: DatabaseSync | undefined;
  try {
    recoverNumbering(db);
    const opened = journal(numberingJournalPath(db), false);
    log = opened.log;
    // Uncommitted edits to a control row cannot become the base of an independent reservation.
    // Reconstruct the committed row plus this writer's durable, not-yet-committed reservations.
    const committed = new DatabaseSync(sqlitePath(location(db)), {
      readOnly: true,
      timeout: 5000,
    });
    let expected: NumberState;
    try {
      try {
        expected = read(committed, target);
      } catch (error) {
        if (!missing || !(error instanceof MissingNumberRow)) throw error;
        // Only a genuinely absent, committed AND live row has the native empty
        // return. Never conceal pending control edits or journal recovery errors.
        try {
          read(db, target);
        } catch (liveError) {
          if (!(liveError instanceof MissingNumberRow)) throw liveError;
          if (own) {
            authorizeConnection(db);
            db.exec('COMMIT');
          }
          return missing.result;
        }
        return failure('採番制御行の変更を先に確定してください。');
      }
      for (const event of pending(committed, log, opened.id))
        if (
          !isRecordEvent(event) &&
          event.target.physical === target.physical &&
          event.target.key === target.key
        ) {
          if (!same(expected, event.before)) failure('確定記録の連続性を確認してください。');
          expected = event.after;
        }
    } finally {
      committed.close();
    }
    const before = read(db, target);
    if (!same(before, expected)) failure('採番制御行の変更を先に確定してください。');
    const next = change({ ...before });
    // Preview-only mirrors above never pass the independent commit boundary.
    publishIndependentEvent(db, log, opened.id, target, before, next.state);
    if (own) {
      authorizeConnection(db);
      db.exec('COMMIT');
    }
    return next.result;
  } catch (error) {
    if (own && db.isTransaction) db.exec('ROLLBACK');
    throw error;
  } finally {
    log?.close();
  }
}
