import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ModelDocument } from '@xtea/model';
import {
  enlistExternal,
  externalAdapter,
  externalConnection,
  externalDialect,
  externalFailure,
  externalHome,
  externalQuery,
  hasSQLiteSubDbBinding,
  type ExternalConnection,
  type ExternalTarget,
} from './external-database';
import {
  backupExternalTables,
  externalSchemaPlans,
  previewCatalogFingerprint,
} from './external-schema';
import { transaction } from './sqlite';
import { sqlitePath } from './sqlite-path';

const journalName = 'external-recovery.sqlite3';
export const externalReceiptsTable = 'xtea_external_publication_receipts';
const receipts = externalReceiptsTable;
type Intent = { gid: string; document: string; connection: string; endpoint: string };
const endpoint = (c: ExternalConnection) =>
  createHash('sha256')
    .update(JSON.stringify([c.host, c.port, c.database, c.user, c.schema, c.tls]))
    .digest('hex');
const identifier = (gid: string) => {
  if (!/^xtea_[0-9a-f]{32}$/.test(gid)) return externalFailure('復旧IDが不正です。');
  return "'" + gid + "'";
};
function journal<T>(path: string, action: (db: DatabaseSync) => T) {
  const db = new DatabaseSync(sqlitePath(join(path, journalName)), { timeout: 5000 });
  try {
    db.exec(
      'PRAGMA synchronous=EXTRA; CREATE TABLE IF NOT EXISTS intents (gid TEXT PRIMARY KEY, document TEXT NOT NULL, connection TEXT NOT NULL, endpoint TEXT NOT NULL) STRICT',
    );
    return action(db);
  } finally {
    db.close();
  }
}
function pending(path: string) {
  if (!existsSync(join(path, journalName))) return [];
  return journal(
    path,
    (db) =>
      db
        .prepare('SELECT gid,document,connection,endpoint FROM intents ORDER BY rowid')
        .all() as Intent[],
  );
}
function settle(db: DatabaseSync, connection: ExternalConnection, intent: Intent, commit: boolean) {
  const literal = identifier(intent.gid);
  const adapter = externalAdapter(db);
  const row = adapter.query(
    connection,
    'SELECT (database=current_database() AND owner=current_user) AS owned FROM pg_catalog.pg_prepared_xacts WHERE gid=$1',
    [intent.gid],
  ).rows[0];
  if (!row) return; // already settled, or PREPARE did not reach PostgreSQL
  if (!row.owned) externalFailure('復旧対象の準備済み取引の所有者またはDBが一致しません。', 409);
  adapter.query(connection, (commit ? 'COMMIT PREPARED ' : 'ROLLBACK PREPARED ') + literal);
}
function recoverLocked(db: DatabaseSync, path: string, document?: Pick<ModelDocument, 'id'>) {
  for (const intent of pending(path)) {
    if (document && intent.document !== document.id)
      externalFailure('別の文書に未解決の外部DB取引があります。', 409);
    // The draft may have changed. The durable intent, not a table definition,
    // owns this decision. Verify the server-side endpoint before settling.
    const connection = externalConnection(path, intent.document, intent.connection);
    if (endpoint(connection) !== intent.endpoint)
      return externalFailure(
        '未解決の外部DB取引があります。元のサーバー割当を復元してください。',
        409,
      );
    const exists = db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
      .get(receipts);
    const commit = !!(
      exists && db.prepare(`SELECT 1 FROM ${receipts} WHERE gid=?`).get(intent.gid)
    );
    settle(db, connection, intent, commit);
    journal(path, (log) => log.prepare('DELETE FROM intents WHERE gid=?').run(intent.gid));
  }
}

/** Must run with the actual SQLite project's writer lock, not on a workspace image. */
export function logExternalIntent(
  db: DatabaseSync,
  document: string,
  target: ExternalTarget,
  gid: string,
) {
  identifier(gid);
  const path = externalHome(db);
  if (!db.isTransaction || !path)
    return externalFailure('外部DB取引に主DBの書込ロックが必要です。');
  const current = externalConnection(path, document, target.id);
  if (!current.writable || endpoint(current) !== endpoint(target.connection))
    return externalFailure('取引中にPostgreSQLサーバー割当が変更されました。', 409);
  journal(path, (log) =>
    log
      .prepare('INSERT INTO intents VALUES (?,?,?,?)')
      .run(gid, document, target.id, endpoint(current)),
  );
}

export function prepareExternalDecision(db: DatabaseSync, target: ExternalTarget, gid: string) {
  externalQuery(target, 'PREPARE TRANSACTION ' + identifier(gid));
  db.exec(`CREATE TABLE IF NOT EXISTS ${receipts} (gid TEXT PRIMARY KEY) STRICT`);
  db.prepare(`INSERT INTO ${receipts} VALUES (?)`).run(gid);
}

export function externalPublicationPending(db: DatabaseSync) {
  const path = externalHome(db);
  return !!path && pending(path).length > 0;
}

export function recoverExternalPublication(db: DatabaseSync, document?: Pick<ModelDocument, 'id'>) {
  const path = externalHome(db);
  if (!path || !pending(path).length) return;
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      recoverLocked(db, path, document);
    } finally {
      db.exec('ROLLBACK'); // the main decision is read-only during recovery
    }
  } catch {
    externalFailure(
      '未解決の外部DB取引があります。元のPostgreSQL接続を確認して復旧を再試行してください。',
      409,
    );
  }
}

const pgTables = (db: DatabaseSync, document: ModelDocument) =>
  document.tables.filter(
    ({ attributes: { DB } }) =>
      DB &&
      externalDialect(document, DB) === 'postgresql' &&
      !hasSQLiteSubDbBinding(db, document.id, DB),
  );
function publicationToken(local: string, fingerprints: readonly string[]) {
  return fingerprints.length
    ? createHash('sha256')
        .update(JSON.stringify([local, fingerprints]))
        .digest('hex')
    : local;
}
export function externalPublicationToken(
  db: DatabaseSync,
  document: ModelDocument,
  local: string,
  changes: readonly { table: string }[],
) {
  return publicationToken(
    local,
    pgTables(db, document).map((table) => {
      const preview = changes.find((change) => change.table === table.id);
      return (preview && previewCatalogFingerprint.get(preview)) ?? 'unavailable';
    }),
  );
}

/** Atomic decision record: the intent is durable before PG sees BEGIN; PG is
 * prepared before SQLite commits; only SQLite's durable receipt chooses commit.
 * Finalization is idempotent under the SQLite writer lock, including restart. */
export function publishWithExternal<T>(
  db: DatabaseSync,
  document: ModelDocument,
  operation: (
    stage: (expected?: { local: string; token: string; confirmDestructive?: boolean }) => void,
  ) => T,
): T {
  if (!pgTables(db, document).length)
    return transaction(db, () => {
      assertExternalPublicationSettled(db);
      return operation(() => {});
    });
  const path = externalHome(db);
  if (!path) return externalFailure('プロジェクトの接続先がありません。');
  const participants: {
    target: ExternalTarget;
    gid: string;
    prepared?: true;
    detach?: () => void;
  }[] = [];
  let value: T;
  try {
    value = transaction(db, () => {
      assertExternalPublicationSettled(db);
      const result = operation((expected) => {
        const plans = externalSchemaPlans(db, document);
        if (
          expected &&
          publicationToken(
            expected.local,
            plans.map((plan) => plan.fingerprint),
          ) !== expected.token
        )
          externalFailure('差分確認後にPostgreSQL構造が変更されました。', 409);
        if (plans.some((plan) => plan.destructive) && !expected?.confirmDestructive)
          externalFailure('PostgreSQLの物理変更には最新の差分確認と明示的な承認が必要です。');
        const errors = plans.flatMap((plan) =>
          plan.errors.map((error) => plan.target.table.id + ': ' + error),
        );
        if (errors.length) externalFailure(errors.join('\n'));
        const changes = plans.filter((plan) => plan.statements.length);
        if (!changes.length) return;
        const ids = [...new Set(changes.map((plan) => plan.target.id))].sort();
        if (ids.length > 8) externalFailure('一度に変更できるPostgreSQL接続は8件までです。');
        for (const id of ids) {
          const first = changes.find((plan) => plan.target.id === id)!.target;
          const gid = 'xtea_' + randomUUID().replaceAll('-', '');
          logExternalIntent(db, document.id, first, gid);
          const target = { ...first, tx: gid };
          const participant: (typeof participants)[number] = { target, gid };
          participants.push(participant);
          externalQuery(target, 'BEGIN');
          participant.detach = enlistExternal(db, document.id, first, gid);
          externalQuery(target, 'SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
        }
        // Lock changed existing relations before taking the participants' snapshots.
        // Changing DDL already needs this lock; holding it for backup closes the
        // gap in which a writer could change the rows after the recovery image.
        for (const id of ids)
          for (const plan of changes
            .filter((plan) => plan.target.id === id && plan.existing)
            .sort((left, right) => left.target.from.localeCompare(right.target.from)))
            externalQuery(
              { ...plan.target, tx: participants.find(({ target }) => target.id === id)!.gid },
              'LOCK TABLE ONLY ' + plan.target.from + ' IN ACCESS EXCLUSIVE MODE',
            );
        // Replan on every enlisted connection before the first mutation.
        const enlisted = externalSchemaPlans(db, document);
        if (
          JSON.stringify(enlisted.map(({ fingerprint }) => fingerprint)) !==
          JSON.stringify(plans.map(({ fingerprint }) => fingerprint))
        )
          externalFailure('差分確認後にPostgreSQL構造が変更されました。', 409);
        backupExternalTables(join(path, 'backups'), document.id, enlisted);
        for (const id of ids)
          for (const plan of enlisted.filter(({ target }) => target.id === id))
            for (const sql of plan.statements) externalQuery(plan.target, sql);
      });
      for (const participant of participants) {
        prepareExternalDecision(db, participant.target, participant.gid);
        participant.prepared = true;
      }
      return result;
    });
  } catch (error) {
    for (const participant of participants.toReversed()) {
      participant.detach?.();
      if (!participant.prepared) {
        try {
          externalQuery(participant.target, 'ROLLBACK');
        } catch {
          /* Recover an ambiguous PREPARE by GID. */
        }
      }
    }
    if (participants.length) recoverExternalPublication(db, document);
    throw error;
  }
  for (const participant of participants) participant.detach?.();
  if (participants.length) recoverExternalPublication(db, document);
  return value;
}

/** Runtime may not observe a split publication while finalization is unresolved. */
export function assertExternalPublicationSettled(db: DatabaseSync) {
  if (externalPublicationPending(db))
    externalFailure('未解決の外部DB取引があります。Editorで復旧してください。', 409);
}

/** Credential validation for status is deliberately local; does not connect. */
export function externalConfigured(path: string, document: string, id: string) {
  try {
    externalConnection(path, document, id);
    return true;
  } catch {
    return false;
  }
}
