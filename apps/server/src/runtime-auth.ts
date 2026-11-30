import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
  type BigIntStats,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { StorageError, sqlitePath, type ProjectStore, type RuntimeUser } from '@xtea/storage';
import { newProjectPasswordSchema } from '@xtea/model';
import {
  createStrongCredential,
  verifyStrongCredential,
  OwnerIdentityCache,
  sameOwnerRevision,
  type OwnerRevision,
} from './owner-credentials';
import { ProjectUsers, type UserAuthSnapshot } from './project-users';
import { verifyLegacyCredential } from './legacy-credentials';

export type RuntimePrincipal = {
  role: 'runtime';
  id: string;
  project: string;
  sessionKey: string;
  revision: number;
};
export type DetachedRecoveryIntent = {
  attemptId: string;
  requestId: string;
  lifetime: string;
  functionId: string;
  instance: string;
  processId: number;
  startedAt: number;
};
/** Registry contents are validated before use; browser fields are never authority. */
function decodeDetachedIntent(raw: string): DetachedRecoveryIntent | undefined {
  if (!raw || raw.length > 2048) return undefined;
  try {
    const item: unknown = JSON.parse(raw);
    if (!item || typeof item !== 'object') return undefined;
    const value = item as Partial<DetachedRecoveryIntent>;
    if (
      !z.uuid().safeParse(value.attemptId).success ||
      !z.uuid().safeParse(value.requestId).success ||
      typeof value.lifetime !== 'string' ||
      !/^[A-Za-z0-9_-]{22}$/.test(value.lifetime) ||
      typeof value.functionId !== 'string' ||
      !value.functionId ||
      value.functionId.length > 128 ||
      !z.uuid().safeParse(value.instance).success ||
      !Number.isInteger(value.processId) ||
      (value.processId ?? 0) <= 0 ||
      (value.processId ?? 0) > 4_294_967_295 ||
      !Number.isSafeInteger(value.startedAt) ||
      (value.startedAt ?? 0) <= 0 ||
      Object.keys(item).length !== 7
    )
      return undefined;
    return value as DetachedRecoveryIntent;
  } catch {
    return undefined;
  }
}
// Durable admission facts, separate from project content and credentials. A
// browser cannot erase this record by clearing sessionStorage or cookies.
const intentFile = '.xtea-runtime-intents.sqlite3';
const intentAppId = 0x58545249;
const intentTable = `CREATE TABLE detached_intents (
  project_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  intent TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('issued', 'claimed', 'child', 'run')),
  child_id TEXT,
  acknowledged INTEGER NOT NULL DEFAULT 0 CHECK (acknowledged IN (0, 1)),
  PRIMARY KEY (project_id, user_id)
) STRICT`;
const hostEvidenceTable = `CREATE TABLE runtime_hosts (
  sequence INTEGER PRIMARY KEY,
  generation TEXT NOT NULL UNIQUE,
  process_id INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('admitting', 'fenced')),
  attested_by TEXT,
  attested_at INTEGER
) STRICT`;
type HostEvidence = {
  sequence: number;
  generation: string;
  process_id: number;
  started_at: number;
  state: 'admitting' | 'fenced';
  attested_by: string | null;
  attested_at: number | null;
};
function validateHostEvidence(row: HostEvidence) {
  if (
    !Number.isSafeInteger(row.sequence) ||
    row.sequence < 1 ||
    !z.uuid().safeParse(row.generation).success ||
    !Number.isSafeInteger(row.process_id) ||
    row.process_id < 1 ||
    !Number.isSafeInteger(row.started_at) ||
    row.started_at < 1 ||
    !Number.isFinite(new Date(row.started_at).getTime()) ||
    !['admitting', 'fenced'].includes(row.state) ||
    (row.attested_by !== null &&
      (typeof row.attested_by !== 'string' || !row.attested_by || row.attested_by.length > 256)) ||
    (row.attested_at !== null && (!Number.isSafeInteger(row.attested_at) || row.attested_at < 1)) ||
    (row.attested_by === null) !== (row.attested_at === null)
  )
    throw intentCorrupt();
}
/** This fixed, secret-free diagnostic is safe even when no presentation
 * scope can be constructed from a damaged registry. */
export class RuntimeRecoveryStorageError extends StorageError {
  constructor() {
    super('子処理の起動状況を確認できません。管理者がサーバーを再起動してください。', 503);
  }
}
class RuntimeRecoveryBusyError extends RuntimeRecoveryStorageError {}
const intentCorrupt = () => new RuntimeRecoveryStorageError();
type IntentRow = {
  intent: string;
  state: 'issued' | 'claimed' | 'child' | 'run';
  child_id: string | null;
  acknowledged: number;
};
function validateIntentRow(row: IntentRow) {
  if (
    typeof row.intent !== 'string' ||
    !decodeDetachedIntent(row.intent) ||
    !['issued', 'claimed', 'child', 'run'].includes(row.state) ||
    ![0, 1].includes(row.acknowledged) ||
    (row.child_id !== null && !z.uuid().safeParse(row.child_id).success) ||
    (['issued', 'claimed'].includes(row.state) ? row.child_id !== null : row.child_id === null)
  )
    throw intentCorrupt();
}

/** Publish a complete schema with a no-replace hard link. A crash before the
 * link leaves only an unused temp file; a crash after it cannot expose an empty
 * registry as initialized. Competing initializers never overwrite each other. */
/** Host filesystem seam; publication errors must leave dispatch disabled. */
export const recoveryStorage = { link: linkSync };
function initializeIntentFile(root: string) {
  const target = sqlitePath(join(root, intentFile));
  const temp = sqlitePath(join(root, `.xtea-runtime-intents.${randomUUID()}.tmp`));
  closeSync(openSync(temp, 'wx', 0o600));
  try {
    const db = new DatabaseSync(sqlitePath(temp), { timeout: 0 });
    try {
      db.exec('BEGIN IMMEDIATE');
      try {
        db.exec(intentTable);
        db.exec(hostEvidenceTable);
        db.exec(`PRAGMA application_id = ${intentAppId}; PRAGMA user_version = 3`);
        db.exec('COMMIT');
      } finally {
        if (db.isTransaction) db.exec('ROLLBACK');
      }
    } finally {
      db.close();
    }
    // Windows requires a write-capable handle for FlushFileBuffers/fsync.
    const fd = openSync(temp, 'r+');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      recoveryStorage.link(temp, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  } finally {
    rmSync(temp, { force: true });
  }
}

class DetachedIntentStore {
  private observed = false;
  private identity?: string;
  private blocked = false;
  constructor(private readonly root: string) {}
  blockUntilRestart() {
    this.blocked = true;
  }
  resetForStartup() {
    this.blocked = false;
    this.observed = false;
    this.identity = undefined;
  }
  /** A null marker is evidence only when the complete registry is intact.
   * Validate all rows and the SQLite structure in the same read snapshot as
   * the principal lookup; damage elsewhere must not become false absence. */
  private validateSnapshot(db: DatabaseSync) {
    if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') throw intentCorrupt();
    for (const value of db
      .prepare('SELECT project_id,user_id,intent,state,child_id,acknowledged FROM detached_intents')
      .iterate()) {
      if (
        !z.uuid().safeParse(value.project_id).success ||
        typeof value.user_id !== 'string' ||
        !value.user_id ||
        value.user_id.length > 256
      )
        throw intentCorrupt();
      validateIntentRow(value as unknown as IntentRow);
    }
    if (db.prepare('PRAGMA user_version').get()?.user_version === 3)
      for (const value of db
        .prepare(
          'SELECT sequence,generation,process_id,started_at,state,attested_by,attested_at FROM runtime_hosts',
        )
        .iterate())
        validateHostEvidence(value as unknown as HostEvidence);
  }
  validAtStartup(): boolean {
    return this.withDb(false, true, false, (db) => {
      db.exec('BEGIN');
      try {
        this.validateSnapshot(db);
        db.exec('COMMIT');
        return true;
      } finally {
        if (db.isTransaction) db.exec('ROLLBACK');
      }
    });
  }
  createAtStartup() {
    this.withDb(true, false, false, () => true);
  }
  /** A blocked host reads this record but never modifies it. */
  latestHost(): HostEvidence | undefined {
    return this.withDb(false, true, undefined, (db) => {
      db.exec('BEGIN');
      try {
        this.validateSnapshot(db);
        const row =
          db.prepare('PRAGMA user_version').get()?.user_version === 3
            ? (db
                .prepare(
                  'SELECT sequence,generation,process_id,started_at,state,attested_by,attested_at FROM runtime_hosts ORDER BY sequence DESC LIMIT 1',
                )
                .get() as HostEvidence | undefined)
            : undefined;
        db.exec('COMMIT');
        return row;
      } finally {
        if (db.isTransaction) db.exec('ROLLBACK');
      }
    });
  }
  activateHost(
    generation: string,
    processId: number,
    startedAt: number,
    attestation?: { owner: string; at: number },
  ) {
    return this.withDb(true, false, false, (db) => {
      db.exec('BEGIN IMMEDIATE');
      try {
        this.validateSnapshot(db);
        if (db.prepare('PRAGMA user_version').get()?.user_version === 2) {
          db.exec(hostEvidenceTable);
          db.exec('PRAGMA user_version = 3');
        }
        db.prepare(
          "INSERT INTO runtime_hosts(generation,process_id,started_at,state,attested_by,attested_at) VALUES(?,?,?,'admitting',?,?)",
        ).run(
          generation,
          processId,
          startedAt,
          attestation?.owner ?? null,
          attestation?.at ?? null,
        );
        db.exec('COMMIT');
        return true;
      } finally {
        if (db.isTransaction) db.exec('ROLLBACK');
      }
    });
  }
  /** Called only after this generation has revoked and fully drained its sessions. */
  recordFenced(generation: string, processId: number, startedAt: number) {
    const wasBlocked = this.blocked;
    this.blocked = false;
    try {
      return this.withDb(false, false, false, (db) => {
        db.exec('BEGIN IMMEDIATE');
        try {
          this.validateSnapshot(db);
          if (db.prepare('PRAGMA user_version').get()?.user_version !== 3) return false;
          const changed = db
            .prepare(
              "UPDATE runtime_hosts SET state='fenced' WHERE generation=? AND process_id=? AND started_at=? AND state='admitting'",
            )
            .run(generation, processId, startedAt).changes;
          db.exec('COMMIT');
          return Number(changed) === 1;
        } finally {
          if (db.isTransaction) db.exec('ROLLBACK');
        }
      });
    } finally {
      this.blocked ||= wasBlocked;
    }
  }
  private open(create: boolean, readOnly: boolean): DatabaseSync | undefined {
    if (this.blocked) throw intentCorrupt();
    const file = sqlitePath(join(this.root, intentFile));
    const directory = lstatSync(dirname(file));
    if (
      !directory.isDirectory() ||
      directory.isSymbolicLink() ||
      (process.platform !== 'win32' && (directory.mode & 0o022) !== 0)
    )
      throw intentCorrupt();
    let before = lstatSync(file, { throwIfNoEntry: false });
    if (!before) {
      if (this.observed) throw intentCorrupt();
      if (!create) return undefined;
      initializeIntentFile(this.root);
      before = lstatSync(file);
    }
    this.observed = true;
    if (
      !before.isFile() ||
      before.isSymbolicLink() ||
      before.nlink !== 1 ||
      (process.platform !== 'win32' && (before.mode & 0o077) !== 0)
    )
      throw intentCorrupt();
    const identity = [before.dev, before.ino, before.birthtimeMs].join(':');
    if (this.identity && this.identity !== identity) throw intentCorrupt();
    this.identity = identity;
    const db = new DatabaseSync(sqlitePath(file), { readOnly, timeout: 0 });
    try {
      const after = lstatSync(file);
      if (
        before.dev !== after.dev ||
        before.ino !== after.ino ||
        before.birthtimeMs !== after.birthtimeMs ||
        after.nlink !== 1 ||
        !after.isFile() ||
        (process.platform !== 'win32' && (after.mode & 0o077) !== 0)
      )
        throw intentCorrupt();
      const objects = db
        .prepare("SELECT type,name,sql FROM sqlite_schema WHERE substr(name,1,7) <> 'sqlite_'")
        .all();
      const version = db.prepare('PRAGMA user_version').get()?.user_version;
      const intent = objects.find((item) => item.name === 'detached_intents');
      const hosts = objects.find((item) => item.name === 'runtime_hosts');
      if (
        ![2, 3].includes(Number(version)) ||
        db.prepare('PRAGMA application_id').get()?.application_id !== intentAppId ||
        objects.length !== (version === 2 ? 1 : 2) ||
        intent?.type !== 'table' ||
        intent.sql !== intentTable ||
        (version === 3 && (hosts?.type !== 'table' || hosts.sql !== hostEvidenceTable))
      )
        throw intentCorrupt();
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }
  private withDb<T>(
    create: boolean,
    readOnly: boolean,
    missing: T,
    action: (db: DatabaseSync) => T,
  ): T {
    let db: DatabaseSync | undefined;
    try {
      db = this.open(create, readOnly);
      return db ? action(db) : missing;
    } catch (error) {
      const code = (error as { errcode?: number }).errcode;
      const primary = code === undefined ? undefined : code & 0xff;
      // A transient SQLite lock (including extended busy/locked codes) is not
      // corruption and must never trigger registry quarantine.
      if (primary === 5 || primary === 6) throw new RuntimeRecoveryBusyError();
      this.blocked = true;
      if (error instanceof StorageError) throw error;
      throw intentCorrupt();
    } finally {
      db?.close();
    }
  }
  read(principal: RuntimePrincipal): IntentRow | undefined {
    return this.withDb(false, true, undefined, (db) => {
      db.exec('BEGIN');
      try {
        this.validateSnapshot(db);
        const row = db
          .prepare(
            'SELECT intent,state,child_id,acknowledged FROM detached_intents WHERE project_id = ? AND user_id = ?',
          )
          .get(principal.project, principal.id) as IntentRow | undefined;
        db.exec('COMMIT');
        return row;
      } finally {
        if (db.isTransaction) db.exec('ROLLBACK');
      }
    });
  }
  create(principal: RuntimePrincipal, raw: string): boolean {
    return this.withDb(
      true,
      false,
      false,
      (db) =>
        Number(
          db
            .prepare(
              "INSERT INTO detached_intents(project_id,user_id,intent,state,child_id) VALUES(?,?,?,'issued',NULL) ON CONFLICT(project_id,user_id) DO NOTHING",
            )
            .run(principal.project, principal.id, raw).changes,
        ) === 1,
    );
  }
  claim(principal: RuntimePrincipal, raw: string): boolean {
    return this.withDb(
      false,
      false,
      false,
      (db) =>
        Number(
          db
            .prepare(
              "UPDATE detached_intents SET state = 'claimed' WHERE project_id = ? AND user_id = ? AND intent = ? AND state = 'issued'",
            )
            .run(principal.project, principal.id, raw).changes,
        ) === 1,
    );
  }
  child(principal: RuntimePrincipal, raw: string, id: string, terminal: boolean): boolean {
    return this.withDb(
      false,
      false,
      false,
      (db) =>
        Number(
          db
            .prepare(
              "UPDATE detached_intents SET child_id = ?, state = ? WHERE project_id = ? AND user_id = ? AND intent = ? AND state = 'claimed' AND child_id IS NULL",
            )
            .run(id, terminal ? 'run' : 'child', principal.project, principal.id, raw).changes,
        ) === 1,
    );
  }
  acknowledge(principal: RuntimePrincipal, raw: string): boolean {
    return this.withDb(
      false,
      false,
      false,
      (db) =>
        Number(
          db
            .prepare(
              'UPDATE detached_intents SET acknowledged = 1 WHERE project_id = ? AND user_id = ? AND intent = ?',
            )
            .run(principal.project, principal.id, raw).changes,
        ) === 1,
    );
  }
  clear(principal: RuntimePrincipal, raw: string): boolean {
    return this.withDb(
      false,
      false,
      false,
      (db) =>
        Number(
          db
            .prepare(
              'DELETE FROM detached_intents WHERE project_id = ? AND user_id = ? AND intent = ?',
            )
            .run(principal.project, principal.id, raw).changes,
        ) === 1,
    );
  }
}
const encodeIntent = (intent: DetachedRecoveryIntent) => JSON.stringify(intent);

type SessionIdentity = Pick<UserAuthSnapshot, 'user' | 'credentialTag' | 'store'>;
type RuntimeSession = {
  snapshot: SessionIdentity;
  /** Host-only binding: local owner recovery revokes runtime sessions too. */
  ownerRevision: OwnerRevision | undefined;
  /** Public freshness label only; never accepted as an authentication token. */
  lifetime: string;
  project: string;
  created: number;
  lastSeen: number;
};
const idle = 30 * 60_000,
  absolute = 12 * 60 * 60_000;
const keyOf = (token: string) => createHash('sha256').update(token, 'ascii').digest('hex');
const tokenValid = (value: string) =>
  /^[A-Za-z0-9_-]{43}$/.test(value) &&
  Buffer.from(value, 'base64url').toString('base64url') === value;
function valid(user: UserAuthSnapshot['user'], now: number) {
  return (
    user.enabled &&
    Number.isFinite(now) &&
    now > Date.parse(user.validFrom) &&
    (user.validUntil === null || now < Date.parse(user.validUntil))
  );
}
function same(a: SessionIdentity | undefined, b: SessionIdentity | undefined) {
  return (
    !!a &&
    !!b &&
    isDeepStrictEqual(a.user, b.user) &&
    a.store === b.store &&
    a.credentialTag === b.credentialTag
  );
}

const hostFile = '.xtea-runtime-host.lock';
const hostInfo = '.xtea-runtime-host.json';
const retryInterval = 100;
const retryTimeout = 2_000;
const writeFailure =
  'データフォルダに書き込めないため、利用者ログインは使えません。書き込み権限を直してから、このサーバーを再起動してください。';

/** Injectable filesystem boundary for exercising an unwritable host path. */
export const runtimeHostStorage = {
  open: openSync,
  stat: lstatSync,
  lockPath: (root: string) => sqlitePath(join(root, hostFile)),
};

export class RuntimeHostError extends Error {
  constructor(message: string) {
    super(message);
  }
}
class RuntimeHostBlockedError extends RuntimeHostError {}
type HostPredecessor = { generation?: string; processId?: number; startedAt?: number };
type HostPathIdentity = { dev: string; ino: string } | null | undefined;
function hostPathIdentity(root: string): HostPathIdentity {
  try {
    const stat = lstatSync(runtimeHostStorage.lockPath(root), { bigint: true });
    return { dev: String(stat.dev), ino: String(stat.ino) };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined;
  }
}
type HostLockRecord = {
  generation: string;
  processId: number;
  startedAt: number;
  dev: string;
  ino: string;
  state: 'admitting' | 'blocked' | 'stopped';
  previousGeneration?: string;
  predecessor?: HostPredecessor;
  attestedBy?: string;
  attestedAt?: number;
};
const hostRecordTable = `CREATE TABLE host_record (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), payload TEXT NOT NULL) STRICT`;
function decodeHostRecord(raw: unknown): HostLockRecord | undefined {
  try {
    if (typeof raw !== 'string' || raw.length > 4096) return undefined;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return undefined;
    const value = parsed as Partial<HostLockRecord>;
    const predecessor = value.predecessor;
    if (
      !z.uuid().safeParse(value.generation).success ||
      !Number.isSafeInteger(value.processId) ||
      (value.processId ?? 0) < 1 ||
      !Number.isSafeInteger(value.startedAt) ||
      (value.startedAt ?? 0) < 1 ||
      !Number.isFinite(new Date(value.startedAt!).getTime()) ||
      typeof value.dev !== 'string' ||
      !/^\d+$/.test(value.dev) ||
      typeof value.ino !== 'string' ||
      !/^\d+$/.test(value.ino) ||
      !['admitting', 'blocked', 'stopped'].includes(value.state ?? '') ||
      (value.previousGeneration !== undefined &&
        !z.uuid().safeParse(value.previousGeneration).success) ||
      (value.state === 'blocked' && (!predecessor || typeof predecessor !== 'object')) ||
      (value.state !== 'blocked' && predecessor !== undefined) ||
      (predecessor?.generation !== undefined &&
        !z.uuid().safeParse(predecessor.generation).success) ||
      (predecessor?.processId !== undefined &&
        (!Number.isSafeInteger(predecessor.processId) || predecessor.processId < 1)) ||
      (predecessor?.startedAt !== undefined &&
        (!Number.isSafeInteger(predecessor.startedAt) ||
          predecessor.startedAt < 1 ||
          !Number.isFinite(new Date(predecessor.startedAt).getTime()))) ||
      (value.attestedBy === undefined) !== (value.attestedAt === undefined) ||
      (value.attestedBy !== undefined &&
        (typeof value.attestedBy !== 'string' ||
          !value.attestedBy ||
          value.attestedBy.length > 256)) ||
      (value.attestedAt !== undefined &&
        (!Number.isSafeInteger(value.attestedAt) || value.attestedAt < 1))
    )
      return undefined;
    return value as HostLockRecord;
  } catch {
    return undefined;
  }
}

function holderHint(root: string): HostPredecessor {
  try {
    const path = join(root, hostInfo);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024) throw Error('invalid hint');
    const data: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!data || typeof data !== 'object' || !('processId' in data) || !('startedAt' in data))
      throw Error('invalid hint');
    const { processId, startedAt } = data;
    if (
      !Number.isSafeInteger(processId) ||
      (processId as number) < 1 ||
      !Number.isSafeInteger(startedAt) ||
      (startedAt as number) < 1 ||
      !Number.isFinite(new Date(startedAt as number).getTime())
    )
      throw Error('invalid hint');
    const generation =
      'generation' in data && z.uuid().safeParse(data.generation).success
        ? (data.generation as string)
        : undefined;
    return {
      processId: processId as number,
      startedAt: startedAt as number,
      ...(generation ? { generation } : {}),
    };
  } catch {
    return {};
  }
}
function busyMessage(root: string, predecessor = holderHint(root)) {
  const { processId, startedAt } = predecessor;
  if (processId && startedAt) {
    const time = new Date(startedAt).toLocaleTimeString('ja-JP', {
      hour: '2-digit',
      minute: '2-digit',
    });
    return `このデータフォルダは別の X-TEA サーバー（PID ${processId}、起動 ${time}）が使用中の可能性があります。そのサーバーを停止してからこのサーバーを再起動してください。状態を確認できない場合、管理者が所有者画面で停止を確認できます。`;
  }
  return '以前の X-TEA サーバーを停止してからこのサーバーを再起動してください。状態を確認できない場合、管理者が所有者画面で停止を確認できます。';
}

function waitForHost(ms: number, signal?: AbortSignal, unref = false) {
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    if (unref) timer.unref();
    if (signal?.aborted) done();
    else signal?.addEventListener('abort', done, { once: true });
  });
}
function sameFile(a: { dev: bigint; ino: bigint }, b: { dev: bigint; ino: bigint }) {
  return a.dev === b.dev && a.ino === b.ino;
}
function isBusy(error: unknown) {
  const code = (error as { errcode?: number }).errcode;
  return code !== undefined && [5, 6].includes(code & 0xff);
}
/** A SQLite exclusive connection retains the OS lock across commits. Its
 * record is meaningful only when its saved device and inode match this file. */
export class RuntimeHostLock {
  /** Test fixtures may substitute a shorter interval; production uses one second. */
  static checkIntervalMs() {
    return 1_000;
  }
  private constructor(
    readonly root: string,
    private readonly db: DatabaseSync,
    private readonly identity: { dev: bigint; ino: bigint },
  ) {}

  static async acquire(root: string, signal?: AbortSignal): Promise<RuntimeHostLock> {
    const path = runtimeHostStorage.lockPath(root);
    const deadline = performance.now() + retryTimeout;
    for (;;) {
      if (signal?.aborted) throw new RuntimeHostError(writeFailure);
      let db: DatabaseSync | undefined;
      let before: BigIntStats | undefined;
      let pathKnown = false;
      try {
        const directory = lstatSync(dirname(path));
        if (
          !directory.isDirectory() ||
          directory.isSymbolicLink() ||
          (process.platform !== 'win32' && (directory.mode & 0o022) !== 0)
        )
          throw new RuntimeHostError(writeFailure);
        try {
          const fd = runtimeHostStorage.open(path, 'wx', 0o600);
          pathKnown = true;
          closeSync(fd);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          pathKnown = true;
        }
        before = lstatSync(path, { bigint: true });
        if (
          !before.isFile() ||
          before.isSymbolicLink() ||
          before.nlink !== 1n ||
          (process.platform !== 'win32' && (before.mode & 0o077n) !== 0n)
        )
          throw new RuntimeHostBlockedError(
            '以前のサーバーの状態を確認できません。所有者が停止を確認してください。',
          );
        db = new DatabaseSync(sqlitePath(path), { timeout: 0 });
        const opened = lstatSync(path, { bigint: true });
        if (!sameFile(before, opened) || opened.nlink !== 1n)
          throw new RuntimeHostBlockedError('実行ロックの保存先が変更されました。');
        db.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE');
        const locked = lstatSync(path, { bigint: true });
        if (!sameFile(before, locked) || locked.nlink !== 1n)
          throw new RuntimeHostBlockedError('実行ロックの保存先が変更されました。');
        const host = new RuntimeHostLock(root, db, { dev: locked.dev, ino: locked.ino });
        db = undefined;
        return host;
      } catch (error) {
        db?.close();
        if (isBusy(error)) {
          if (performance.now() >= deadline) throw new RuntimeHostError(busyMessage(root));
          await waitForHost(retryInterval, signal);
          continue;
        }
        if (error instanceof RuntimeHostError) throw error;
        if (pathKnown)
          throw new RuntimeHostBlockedError(
            '以前のサーバーの状態を確認できません。所有者が停止を確認してください。',
          );
        throw new RuntimeHostError(writeFailure);
      }
    }
  }

  /** Empty files are distinguishable from damaged/foreign schema. */
  readRecord(): HostLockRecord | undefined {
    try {
      const objects = this.db
        .prepare("SELECT type,name,sql FROM sqlite_schema WHERE substr(name,1,7) <> 'sqlite_'")
        .all();
      if (this.db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok')
        throw new RuntimeHostBlockedError(
          'ロックの記録を確認できません。所有者が停止を確認してください。',
        );
      if (!objects.length) return undefined;
      if (
        objects.length !== 1 ||
        objects[0]?.name !== 'host_record' ||
        objects[0]?.type !== 'table' ||
        objects[0]?.sql !== hostRecordTable
      )
        throw new RuntimeHostBlockedError(
          'ロックの記録を確認できません。所有者が停止を確認してください。',
        );
      const rows = this.db.prepare('SELECT singleton,payload FROM host_record').all();
      const record =
        rows.length === 1 && rows[0]?.singleton === 1
          ? decodeHostRecord(rows[0]?.payload)
          : undefined;
      if (!record)
        throw new RuntimeHostBlockedError(
          'ロックの記録を確認できません。所有者が停止を確認してください。',
        );
      return record;
    } catch {
      // SQLite can throw before schema/integrity validation returns. Such a
      // record supplies no proof and must remain recoverable only through P3.
      throw new RuntimeHostBlockedError(
        'ロックの記録を確認できません。所有者が停止を確認してください。',
      );
    }
  }
  recordMatches(record: HostLockRecord) {
    return record.dev === String(this.identity.dev) && record.ino === String(this.identity.ino);
  }
  writeRecord(input: Omit<HostLockRecord, 'dev' | 'ino'>) {
    if (!this.intact()) throw new RuntimeHostBlockedError('実行ロックの保存先が変更されました。');
    if (!this.db.isTransaction) this.db.exec('BEGIN EXCLUSIVE');
    try {
      const objects = this.db
        .prepare("SELECT type,name,sql FROM sqlite_schema WHERE substr(name,1,7) <> 'sqlite_'")
        .all();
      if (!objects.length) this.db.exec(hostRecordTable);
      else if (
        objects.length !== 1 ||
        objects[0]?.name !== 'host_record' ||
        objects[0]?.sql !== hostRecordTable
      )
        throw new RuntimeHostBlockedError('ロックの記録を確認できません。');
      const record: HostLockRecord = {
        ...input,
        dev: String(this.identity.dev),
        ino: String(this.identity.ino),
      };
      this.db
        .prepare(
          'INSERT INTO host_record(singleton,payload) VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET payload=excluded.payload',
        )
        .run(JSON.stringify(record));
      this.db.exec('COMMIT'); // locking_mode=EXCLUSIVE keeps the OS lock held.
      if (!this.intact()) throw new RuntimeHostBlockedError('実行ロックの保存先が変更されました。');
    } finally {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
    }
  }

  writeHolder(startedAt: number, generation?: string) {
    const path = join(this.root, hostInfo);
    const temp = path + '.' + randomUUID() + '.tmp';
    try {
      const fd = runtimeHostStorage.open(temp, 'wx', 0o600);
      try {
        writeFileSync(
          fd,
          JSON.stringify({
            processId: process.pid,
            startedAt,
            ...(generation ? { generation } : {}),
          }),
        );
      } finally {
        closeSync(fd);
      }
      try {
        renameSync(temp, path);
      } catch {
        // A malformed sidecar is never authority; preserve it and replace it.
        renameSync(path, path + '.damaged-' + randomUUID());
        renameSync(temp, path);
      }
    } catch {
      throw new RuntimeHostError(writeFailure);
    } finally {
      rmSync(temp, { force: true });
    }
  }

  intact() {
    try {
      const stat = runtimeHostStorage.stat(runtimeHostStorage.lockPath(this.root), {
        bigint: true,
      });
      return (
        stat.isFile() &&
        !stat.isSymbolicLink() &&
        stat.nlink === 1n &&
        (process.platform === 'win32' || (stat.mode & 0o077n) === 0n) &&
        sameFile(this.identity, stat)
      );
    } catch {
      return false;
    }
  }

  close() {
    if (this.db.isTransaction) this.db.exec('ROLLBACK');
    this.db.close();
  }
}

/** Runtime sessions authenticate identities; grants and execution ownership are checked separately. */
export class RuntimeSessions {
  private readonly users: ProjectUsers;
  private readonly owner: OwnerIdentityCache;
  private readonly detachedIntents: DetachedIntentStore;
  private readonly sessions = new Map<string, RuntimeSession>();
  private readonly revocations = new Map<string, { lifetime: string; work: Promise<void> }>();
  private revocationFailed = false;
  private readonly dummySalt = randomBytes(16);
  private readonly dummyVerifier = randomBytes(32);
  // Identifies this in-memory session registry, not an authentication token.
  private readonly recoveryInstance = randomUUID();
  private readonly recoveryStartedAt = Date.now();
  private previousGeneration?: string;
  private host?: RuntimeHostLock;
  private preparation?: Promise<void>;
  private readonly recoveryAbort = new AbortController();
  private recoveryError?: RuntimeHostError;
  private hostMonitor?: NodeJS.Timeout;
  private runtimeReady = false;
  /** A later close call cannot erase an earlier unproven drain. */
  private stopUnproven = false;
  private blocked?: {
    predecessor: HostPredecessor;
    usable: boolean;
    revision: string;
    path: HostPathIdentity;
  };
  private attesting = false;
  private active = 0;
  private attempts: number[] = [];
  constructor(
    private readonly store: ProjectStore,
    private readonly now: () => number = Date.now,
  ) {
    this.users = new ProjectUsers(store.root);
    this.owner = new OwnerIdentityCache(store.root);
    this.detachedIntents = new DetachedIntentStore(store.root);
  }
  /** Owner HTTP startup never waits for the host lock. Runtime admission waits
   * for this initialization, including when createApp is embedded directly. */
  prepareRecoveryAtStartup() {
    return (this.preparation ??= this.prepareRecovery());
  }
  private async prepareRecovery() {
    try {
      const host = await RuntimeHostLock.acquire(this.store.root, this.recoveryAbort.signal);
      if (this.recoveryAbort.signal.aborted) {
        host.close();
        return;
      }
      this.host = host;
      this.hostMonitor = setInterval(() => this.monitorHost(), RuntimeHostLock.checkIntervalMs());
      this.hostMonitor.unref();
      this.requireHost();
      const record = host.readRecord();
      let latest: HostEvidence | undefined;
      let registryReadable = true;
      let registryBusy = false;
      try {
        latest = this.detachedIntents.latestHost();
      } catch (error) {
        registryReadable = false;
        registryBusy = error instanceof RuntimeRecoveryBusyError;
        /* A matching lock record can still prove succession if the registry is damaged. */
      }
      // Observe first-run evidence after acquisition and the registry read:
      // another process may have changed the root while we waited for its lock.
      let names: string[];
      try {
        names = readdirSync(this.store.root);
      } catch {
        // An unreadable evidence inventory cannot prove a first run. Keep the
        // lock untouched and leave an explicit owner attestation available.
        throw new RuntimeHostBlockedError(
          '以前のサーバーの状態を確認できません。所有者が停止を確認してください。',
        );
      }
      const firstRun = !names.some(
        (name) =>
          name === hostInfo ||
          name.startsWith(hostInfo + '.damaged-') ||
          name.startsWith(hostFile + '.damaged-') ||
          name === intentFile ||
          (name.startsWith('.xtea-runtime-intents.') && name.endsWith('.tmp')) ||
          name.startsWith(intentFile + '-') ||
          name.startsWith(intentFile + '.damaged-'),
      );
      // Exact-inode OS-lock succession proves that holder ended, unless an
      // intact registry identifies a different, later potentially live host.
      // A blocked holder's predecessor remains blocked across restarts.
      const conflictingHost =
        record &&
        latest &&
        latest.state === 'admitting' &&
        latest.generation !== record.generation &&
        latest.generation !== record.previousGeneration;
      if (
        (record &&
          host.recordMatches(record) &&
          record.state !== 'blocked' &&
          !conflictingHost &&
          !registryBusy) ||
        (!record && firstRun && registryReadable && !latest)
      ) {
        // Preserve the latest proven registry generation until activation is
        // durable, including repeated crashes between the two records.
        this.previousGeneration = latest?.generation ?? record?.generation;
        const attestation =
          record?.attestedBy && record.attestedAt
            ? { owner: record.attestedBy, at: record.attestedAt }
            : undefined;
        this.activateAfterProof(attestation);
        return;
      }
      const inherited =
        record && host.recordMatches(record) && record.state === 'blocked'
          ? record.predecessor
          : undefined;
      const predecessor =
        inherited ??
        (latest
          ? {
              generation: latest.generation,
              processId: latest.process_id,
              startedAt: latest.started_at,
            }
          : holderHint(this.store.root));
      this.setBlocked(predecessor, true);
      host.writeRecord({
        generation: this.recoveryInstance,
        processId: process.pid,
        startedAt: this.recoveryStartedAt,
        state: 'blocked',
        predecessor,
      });
      this.tryFencedPredecessor();
    } catch (error) {
      // Once the host inode is held, a failure to inspect or initialize its
      // evidence must remain owner-attestable, not a restart-only dead end.
      // Actual identity loss keeps its existing fence/restart behavior.
      if (error instanceof RuntimeHostBlockedError || (this.host && !this.recoveryError)) {
        let predecessor = holderHint(this.store.root);
        try {
          const latest = this.detachedIntents.latestHost();
          if (latest)
            predecessor = {
              generation: latest.generation,
              processId: latest.process_id,
              startedAt: latest.started_at,
            };
        } catch {
          /* A damaged registry supplies no proof. */
        }
        this.setBlocked(predecessor, false);
        return;
      }
      if (this.hostMonitor) clearInterval(this.hostMonitor);
      this.hostMonitor = undefined;
      this.detachedIntents.blockUntilRestart();
      this.recoveryError =
        error instanceof RuntimeHostError
          ? error
          : new RuntimeHostError(
              '復旧データを確認できません。管理者がサーバーを再起動してください。',
            );
      if (!this.recoveryAbort.signal.aborted) console.error(this.recoveryError.message);
    }
  }
  private setBlocked(predecessor: HostPredecessor, usable: boolean) {
    this.blocked = {
      predecessor,
      usable,
      revision: randomUUID(),
      path: hostPathIdentity(this.store.root),
    };
  }
  private activateAfterProof(attestation?: { owner: string; at: number }) {
    this.requireHost();
    this.host!.writeRecord({
      generation: this.recoveryInstance,
      processId: process.pid,
      startedAt: this.recoveryStartedAt,
      state: 'admitting',
      ...(this.previousGeneration ? { previousGeneration: this.previousGeneration } : {}),
      ...(attestation ? { attestedBy: attestation.owner, attestedAt: attestation.at } : {}),
    });
    let valid = false;
    try {
      valid = this.detachedIntents.validAtStartup();
    } catch (error) {
      if (error instanceof RuntimeRecoveryBusyError)
        throw new RuntimeHostBlockedError('復旧データが使用中です。停止状況を再確認してください。');
      /* Proof permits quarantine of damaged, not merely busy, data. */
    }
    if (!valid) {
      this.requireHost();
      const suffix = `.damaged-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID()}`;
      for (const part of ['', '-journal', '-wal', '-shm']) {
        const path = join(this.store.root, intentFile + part);
        if (lstatSync(path, { throwIfNoEntry: false })) renameSync(path, path + suffix);
      }
      this.requireHost();
      this.detachedIntents.resetForStartup();
      this.detachedIntents.createAtStartup();
      if (!this.detachedIntents.validAtStartup()) throw intentCorrupt();
    }
    this.requireHost();
    if (
      !this.detachedIntents.activateHost(
        this.recoveryInstance,
        process.pid,
        this.recoveryStartedAt,
        attestation,
      )
    )
      throw intentCorrupt();
    this.requireHost();
    this.host!.writeHolder(this.recoveryStartedAt, this.recoveryInstance);
    this.runtimeReady = true;
    this.blocked = undefined;
  }
  private tryFencedPredecessor() {
    const predecessor = this.blocked?.predecessor;
    if (!this.blocked?.usable || !predecessor?.generation || !this.hostIsUsable()) return;
    try {
      const latest = this.detachedIntents.latestHost();
      if (
        latest?.generation !== predecessor.generation ||
        latest.state !== 'fenced' ||
        latest.process_id !== predecessor.processId ||
        latest.started_at !== predecessor.startedAt
      )
        return;
      this.previousGeneration = predecessor.generation;
      this.activateAfterProof();
    } catch {
      /* Registry damage or a transient busy lock never supplies proof. */
    }
  }
  private monitorHost() {
    if (this.hostIsUsable() && this.blocked) this.tryFencedPredecessor();
  }
  /** This status and its revision are exposed only to an authenticated owner. */
  async ownerRecoveryStatus() {
    await this.prepareRecoveryAtStartup();
    const blocked = this.blocked;
    if (!blocked)
      return this.runtimeReady
        ? { state: 'ready' as const }
        : {
            state: 'unavailable' as const,
            message:
              this.recoveryError?.message ??
              '利用者実行の状態を確認できません。管理者がサーバーを再起動してください。',
          };
    const { processId, startedAt } = blocked.predecessor;
    const when =
      startedAt && Number.isFinite(new Date(startedAt).getTime())
        ? new Date(startedAt).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })
        : undefined;
    const previous =
      processId && when ? `以前のサーバー（PID ${processId}、起動 ${when}）` : '以前のサーバー';
    return {
      state: 'blocked' as const,
      revision: blocked.revision,
      message: `${previous}を含め、このデータフォルダを使う他のすべてのサーバーが停止していることを確認してください。停止していないまま続けると、保存結果が重複するおそれがあります。`,
    };
  }
  private predecessorStillCurrent(blocked: NonNullable<RuntimeSessions['blocked']>) {
    try {
      const latest = this.detachedIntents.latestHost();
      if (
        latest &&
        (latest.generation !== blocked.predecessor.generation ||
          latest.process_id !== blocked.predecessor.processId ||
          latest.started_at !== blocked.predecessor.startedAt)
      ) {
        this.setBlocked(
          {
            generation: latest.generation,
            processId: latest.process_id,
            startedAt: latest.started_at,
          },
          blocked.usable,
        );
        return false;
      }
    } catch {
      /* A damaged registry is exactly the case requiring owner attestation. */
    }
    return true;
  }
  /** An explicit, revision-matched owner attestation is the only authority to
   * move an unusable lock path or override an unproven predecessor. */
  async attestStopped(revision: string, owner: string, authorized: () => boolean) {
    await this.prepareRecoveryAtStartup();
    const blocked = this.blocked;
    if (
      !blocked ||
      blocked.revision !== revision ||
      this.attesting ||
      !owner ||
      owner.length > 256 ||
      !authorized()
    )
      return false;
    this.attesting = true;
    try {
      if (!this.predecessorStillCurrent(blocked)) return false;
      if (!blocked.usable) {
        const observed = hostPathIdentity(this.store.root);
        if (observed === undefined || !isDeepStrictEqual(observed, blocked.path)) {
          this.setBlocked(blocked.predecessor, false);
          return false;
        }
        if (!authorized()) return false;
        if (this.hostMonitor) clearInterval(this.hostMonitor);
        this.hostMonitor = undefined;
        // On POSIX retain any held unusable inode through replacement. On
        // Windows an open SQLite inode cannot be renamed at all.
        let previousHost = this.host;
        this.host = undefined;
        // Windows cannot rename an open SQLite inode. After P3, release our
        // own handle; rename then fails while any other process holds it.
        if (process.platform === 'win32') {
          previousHost?.close();
          previousHost = undefined;
        }
        try {
          if (observed) {
            const path = runtimeHostStorage.lockPath(this.store.root);
            const saved = path + '.damaged-' + randomUUID();
            renameSync(path, saved);
            const moved = lstatSync(saved, { bigint: true });
            if (String(moved.dev) !== observed.dev || String(moved.ino) !== observed.ino) {
              try {
                if (!lstatSync(path, { throwIfNoEntry: false })) renameSync(saved, path);
              } catch {
                /* Preserve both paths. */
              }
              this.setBlocked(blocked.predecessor, false);
              return false;
            }
          }
          const host = await RuntimeHostLock.acquire(this.store.root, this.recoveryAbort.signal);
          if (this.recoveryAbort.signal.aborted || !authorized()) {
            host.close();
            return false;
          }
          this.host = host;
          this.recoveryError = undefined;
          this.hostMonitor = setInterval(
            () => this.monitorHost(),
            RuntimeHostLock.checkIntervalMs(),
          );
          this.hostMonitor.unref();
          this.detachedIntents.resetForStartup();
        } finally {
          previousHost?.close();
        }
      }
      if (
        this.blocked?.revision !== revision ||
        !authorized() ||
        !this.predecessorStillCurrent(blocked)
      )
        return false;
      this.requireHost();
      // The attestation covers only the displayed predecessor, not arbitrary
      // later hosts. Preserve that exact generation across a partial commit.
      this.previousGeneration = blocked.predecessor.generation;
      this.activateAfterProof({ owner, at: Date.now() });
      return true;
    } catch {
      // Preserve the original paths and remain blocked for another explicit check.
      if (this.blocked)
        this.setBlocked(this.blocked.predecessor, !!this.host && this.hostIsUsable());
      return false;
    } finally {
      this.attesting = false;
    }
  }
  /** Same-inode lock succession is itself P1 proof. An unproven drain must
   * therefore durably block that proof BEFORE releasing the lock, not merely
   * omit a stopped record. If persistence fails, retain the lock for this host. */
  closeRecovery(drained = true) {
    this.stopUnproven ||= !drained;
    let release = true;
    try {
      if (this.stopUnproven && this.host) {
        release = false;
        this.host.writeRecord({
          generation: this.recoveryInstance,
          processId: process.pid,
          startedAt: this.recoveryStartedAt,
          state: 'blocked',
          predecessor: {
            generation: this.recoveryInstance,
            processId: process.pid,
            startedAt: this.recoveryStartedAt,
          },
        });
        release = true;
      } else if (this.runtimeReady && this.hostIsUsable()) {
        try {
          this.host!.writeRecord({
            generation: this.recoveryInstance,
            processId: process.pid,
            startedAt: this.recoveryStartedAt,
            state: 'stopped',
            ...(this.previousGeneration ? { previousGeneration: this.previousGeneration } : {}),
          });
        } catch {
          // This branch already has a successful drain. Ordinary same-inode
          // succession remains valid even if its redundant stopped write fails.
        }
      }
    } finally {
      this.runtimeReady = false;
      this.recoveryAbort.abort();
      if (this.hostMonitor) clearInterval(this.hostMonitor);
      this.hostMonitor = undefined;
      if (release) {
        this.host?.close();
        this.host = undefined;
      }
    }
  }
  /** Check the actual path identity; an unlinked POSIX inode may still be
   * locked, so loss revokes every runtime session and never self-recovers. */
  private hostIsUsable() {
    if (!this.host || this.recoveryError || this.recoveryAbort.signal.aborted) return false;
    if (this.host.intact()) return true;
    this.recoveryError = new RuntimeHostError(
      '利用者実行のロックを確認できません。管理者がサーバーを再起動してください。',
    );
    if (this.blocked) this.setBlocked(this.blocked.predecessor, false);
    this.runtimeReady = false;
    this.detachedIntents.blockUntilRestart();
    if (this.hostMonitor) clearInterval(this.hostMonitor);
    this.hostMonitor = undefined;
    // eslint-disable-next-line unicorn/no-useless-spread -- revocation mutates the session map.
    for (const key of [...this.sessions.keys()]) this.revoke(key);
    void this.publishFenceAfterDrain();
    console.error(this.recoveryError.message);
    return false;
  }
  private async publishFenceAfterDrain() {
    try {
      await this.waitForRevocations();
    } catch {
      return;
    } // A failed drain must never be recorded as fenced.
    while (!this.recoveryAbort.signal.aborted) {
      try {
        this.detachedIntents.recordFenced(
          this.recoveryInstance,
          process.pid,
          this.recoveryStartedAt,
        );
        return;
      } catch {
        // Busy is transient; damage remains blocked and never becomes proof.
        await waitForHost(RuntimeHostLock.checkIntervalMs(), this.recoveryAbort.signal, true);
      }
    }
  }
  private requireHost() {
    if (!this.hostIsUsable())
      throw (
        this.recoveryError ??
        new RuntimeHostError('利用者ログインは使えません。サーバーを再起動してください。')
      );
  }
  /** Install the storage barrier synchronously, then drain every owned execution,
   * tab and aggregate frame. A failed cleanup blocks further admission. */
  private revoke(key: string) {
    const session = this.sessions.get(key);
    if (!session) return;
    this.sessions.delete(key);
    let work: Promise<void>;
    try {
      work = Promise.resolve(this.store.revokeAuthenticatedSession(key));
    } catch {
      this.revocationFailed = true;
      return;
    }
    this.revocations.set(key, { lifetime: session.lifetime, work });
    void work.then(
      () => this.revocations.delete(key),
      () => {
        this.revocations.delete(key);
        this.revocationFailed = true;
      },
    );
  }
  async waitForRevocations() {
    while (this.revocations.size)
      await Promise.allSettled([...this.revocations.values()].map(({ work }) => work));
    if (this.revocationFailed) throw Error('Runtime session cleanup failed.');
  }
  async waitForRequestRevocations(key: string) {
    // Host loss fences every lifetime. Ordinary account revocation must not
    // stall another Session using a disjoint workspace in the same project.
    if (!this.store.sessionWorkspaceRootsEnabled || this.recoveryError)
      return this.waitForRevocations();
    const pending = this.revocations.get(key);
    if (pending) await Promise.allSettled([pending.work]);
    if (this.recoveryError) return this.waitForRevocations();
    if (this.revocationFailed) throw Error('Runtime session cleanup failed.');
  }
  revokeProjectAccess(project: string, userId?: string) {
    for (const [key, session] of this.sessions)
      if (
        session.project === project &&
        (userId === undefined || session.snapshot.user.id === userId)
      )
        this.revoke(key);
  }
  private snapshot(project: string, id: string) {
    try {
      const snapshot = this.users.authentication(project, id, true);
      if (!snapshot?.legacySource) return snapshot;
      const legacy = this.store.legacyAccount(project, id);
      if (!legacy || legacy.source !== snapshot.legacySource) return undefined;
      return {
        ...snapshot,
        user: {
          ...legacy.profile,
          enabled: snapshot.user.enabled,
          revision: snapshot.user.revision,
        },
        credentialTag: snapshot.credentialTag + ':' + legacy.tag,
      };
    } catch {
      return undefined;
    }
  }
  private async migrateLegacy(project: string, id: string, password: string) {
    const charset = this.users.legacyCharset(project);
    if (!charset) return;
    const policy = this.users.loginPolicy(project);
    // Work policy belongs to the project, not a row whose presence, validity or
    // digest shape could otherwise become a synchronous account-existence oracle.
    const { document } = this.store.authorizationDefinition(project);
    if (!document.attributes.UserTable) return;
    let legacy: ReturnType<ProjectStore['legacyAccount']>;
    try {
      legacy = this.store.legacyAccount(project, id);
    } catch {
      /* Invalid private profile/credential state uses the same dummy work. */
    }
    const verification = verifyLegacyCredential({
      format: document.attributes.HashFormat,
      charset,
      userId: id,
      password,
      digest: legacy?.digest ?? '',
    });
    // This read is deliberately after the common bounded legacy work. A strong
    // row (including disabled/corrupt state) still ALWAYS prevents fallback.
    if (
      this.users.authentication(project, id) ||
      !legacy ||
      legacy.source !== JSON.stringify([document.id, document.attributes.UserTable]) ||
      legacy.format !== document.attributes.HashFormat ||
      verification !== 'verified' ||
      !policy.enabled ||
      !valid({ ...legacy.profile, revision: 1 }, this.now()) ||
      !this.store.runtimeLoginAllowed(project, id)
    )
      return;
    const credential = await createStrongCredential(password);
    if (
      this.users.legacyCharset(project) !== charset ||
      !isDeepStrictEqual(this.users.loginPolicy(project), policy) ||
      !this.store.runtimeLoginAllowed(project, id)
    )
      return;
    this.store.upgradeLegacyAccount(project, id, legacy.tag, (current) => {
      if (!valid({ ...current.profile, revision: 1 }, this.now())) return;
      this.users.create(project, current.profile, credential, current.source);
    });
  }
  private async limited<T>(action: () => Promise<T>): Promise<T | undefined> {
    const now = this.now();
    this.attempts = this.attempts.filter((at) => at <= now && now - at < 60_000);
    if (this.active >= 2 || this.attempts.length >= 60) return undefined;
    this.attempts.push(now);
    this.active++;
    try {
      return await action();
    } finally {
      this.active--;
    }
  }
  private sameOwner(revision: OwnerRevision | undefined) {
    try {
      const current = this.owner.current();
      // Internal unconfigured scopes have no owner store. Creation/removal or
      // corruption of a configured store is never equivalent to that absence.
      return (!current && !revision) || sameOwnerRevision(current, revision);
    } catch {
      return false;
    }
  }
  async login(project: string, id: string, password: string): Promise<string | undefined> {
    await this.prepareRecoveryAtStartup();
    if (this.blocked)
      throw new RuntimeHostError(busyMessage(this.store.root, this.blocked.predecessor));
    this.requireHost();
    if (!this.runtimeReady)
      throw new RuntimeHostError('利用者ログインは使えません。サーバーを再起動してください。');
    return this.limited(async () => {
      let ownerRevision: OwnerRevision | undefined;
      try {
        ownerRevision = this.owner.current();
      } catch {
        return undefined;
      }
      // A migration failure/concurrent winner is followed only by strong
      // verification. It can never re-enable legacy fallback for an existing row.
      try {
        await this.migrateLegacy(project, id, password);
      } catch {
        /* Uniform denial or concurrent strong winner. */
      }
      const initial = this.snapshot(project, id);
      const matches = await verifyStrongCredential(
        password,
        initial?.salt ?? this.dummySalt,
        initial?.verifier ?? this.dummyVerifier,
      );
      if (!initial || !matches || !valid(initial.user, this.now())) return undefined;
      const current = this.snapshot(project, id);
      if (
        !same(initial, current) ||
        !current ||
        !valid(current.user, this.now()) ||
        !this.store.runtimeLoginAllowed(project, id)
      )
        return undefined;
      const now = this.now();
      for (const [key, session] of this.sessions)
        if (
          now < session.lastSeen ||
          now - session.lastSeen >= idle ||
          now - session.created >= absolute ||
          (session.project === project &&
            session.snapshot.user.id === id &&
            !same(session.snapshot, current))
        )
          this.revoke(key);
      await this.waitForRevocations();
      // Cleanup may have awaited an in-flight VM; a concurrent account change
      // must not turn an earlier scrypt result into a new session.
      const afterDrain = this.snapshot(project, id);
      this.requireHost();
      if (
        !same(current, afterDrain) ||
        !afterDrain ||
        !valid(afterDrain.user, this.now()) ||
        !this.sameOwner(ownerRevision) ||
        !this.store.runtimeLoginAllowed(project, id)
      )
        return undefined;
      if (this.sessions.size >= 1000) return undefined;
      let token: string, key: string;
      do {
        token = randomBytes(32).toString('base64url');
        key = keyOf(token);
      } while (this.sessions.has(key));
      const issued = this.now();
      let lifetime: string;
      do lifetime = randomBytes(16).toString('base64url');
      while ([...this.sessions.values()].some((session) => session.lifetime === lifetime));
      this.sessions.set(key, {
        ownerRevision,
        lifetime,
        snapshot: {
          user: afterDrain.user,
          credentialTag: afterDrain.credentialTag,
          store: afterDrain.store,
        },
        project,
        created: issued,
        lastSeen: issued,
      });
      return token;
    });
  }
  private resolveKey(
    key: string,
    touch: boolean,
  ): { principal: RuntimePrincipal; user: RuntimeUser; menuGrant: string } | undefined {
    if (!/^[0-9a-f]{64}$/.test(key) || !this.runtimeReady || !this.hostIsUsable()) return undefined;
    const session = this.sessions.get(key);
    if (!session) return undefined;
    const now = this.now();
    const current = this.snapshot(session.project, session.snapshot.user.id);
    if (
      now < session.lastSeen ||
      now - session.lastSeen >= idle ||
      now - session.created >= absolute ||
      !this.sameOwner(session.ownerRevision) ||
      !same(session.snapshot, current) ||
      !current ||
      !valid(current.user, now)
    ) {
      this.revoke(key);
      return undefined;
    }
    if (touch) session.lastSeen = now;
    return {
      principal: {
        role: 'runtime',
        id: current.user.id,
        project: session.project,
        sessionKey: key,
        revision: current.user.revision,
      },
      user: {
        ID: current.user.id,
        Name: current.user.name,
        EmployeeNo: current.user.employeeNumber,
        EmailAddress: current.user.email,
      },
      menuGrant: current.user.menuGrant,
    };
  }
  resolve(token: string | undefined, touch = true): RuntimePrincipal | undefined {
    if (!token || !tokenValid(token)) return undefined;
    return this.resolveKey(keyOf(token), touch)?.principal;
  }
  /** Non-credential freshness label for this exact still-valid session. A
   * client-provided label is never sufficient to resolve an identity. */
  sessionLifetime(principal: RuntimePrincipal): string | undefined {
    const current = this.resolveKey(principal.sessionKey, false)?.principal;
    if (
      !current ||
      current.id !== principal.id ||
      current.project !== principal.project ||
      current.revision !== principal.revision
    )
      return undefined;
    return this.sessions.get(principal.sessionKey)?.lifetime;
  }
  /** Host-only identity lookup: never accepts a runtime cookie, tab, header or user ID. */
  identityBySessionKey(
    key: string,
  ): { project: string; user: RuntimeUser; menuGrant: string } | undefined {
    const resolved = this.resolveKey(key, false);
    return (
      resolved && {
        project: resolved.principal.project,
        user: resolved.user,
        menuGrant: resolved.menuGrant,
      }
    );
  }
  /** Revalidate the server-held session and account revision; grants never come
   * from request parameters, cookies other than the opaque session, or tabs. */
  authorizationBySessionKey(
    key: string,
  ): { principal: RuntimePrincipal; menuGrant: string } | undefined {
    const resolved = this.resolveKey(key, false);
    return resolved && { principal: resolved.principal, menuGrant: resolved.menuGrant };
  }
  /** Write the authenticated principal's unique intent before detached dispatch.
   * The opaque attempt selects a row; it is not an authentication credential. */
  detachedRecoveryIntent(principal: RuntimePrincipal, requestId: string, functionId: string) {
    const lifetime = this.sessionLifetime(principal);
    if (!lifetime) return undefined;
    this.requireHost();
    const intent: DetachedRecoveryIntent = {
      attemptId: randomUUID(),
      requestId,
      lifetime,
      functionId,
      instance: this.recoveryInstance,
      processId: process.pid,
      startedAt: this.recoveryStartedAt,
    };
    return this.detachedIntents.create(principal, encodeIntent(intent)) ? intent : undefined;
  }
  detachedRecoveryRecord(principal: RuntimePrincipal) {
    this.requireHost();
    const row = this.detachedIntents.read(principal);
    if (!row) return undefined;
    const intent = decodeDetachedIntent(row.intent);
    if (!intent) throw intentCorrupt();
    return {
      intent,
      state: row.state,
      childId: row.child_id,
      acknowledged: row.acknowledged === 1,
    };
  }
  claimDetachedRecovery(principal: RuntimePrincipal, intent: DetachedRecoveryIntent) {
    this.requireHost();
    return this.detachedIntents.claim(principal, encodeIntent(intent));
  }
  recordDetachedChild(
    principal: RuntimePrincipal,
    intent: DetachedRecoveryIntent,
    childId: string,
    terminal: boolean,
  ) {
    this.requireHost();
    return this.detachedIntents.child(principal, encodeIntent(intent), childId, terminal);
  }
  acknowledgeDetachedRecovery(principal: RuntimePrincipal, intent: DetachedRecoveryIntent) {
    this.requireHost();
    return this.detachedIntents.acknowledge(principal, encodeIntent(intent));
  }
  clearDetachedRecovery(principal: RuntimePrincipal, intent: DetachedRecoveryIntent) {
    this.requireHost();
    return this.detachedIntents.clear(principal, encodeIntent(intent));
  }
  /** Inspect/revoke only the authenticated caller's own registry row; a
   * client-supplied attempt ID is a selector, never authority. */
  async recoverDetached(
    principal: RuntimePrincipal,
    attemptId: string,
    end: boolean,
  ): Promise<'current' | 'alive' | 'ended' | undefined> {
    if (!this.sessionLifetime(principal)) return undefined;
    const input = this.detachedRecoveryRecord(principal)?.intent;
    if (!input || input.attemptId !== attemptId) return undefined;
    this.requireHost();
    if (input.instance !== this.recoveryInstance) {
      // Only this host can admit runtime sessions; a different generation has
      // released the OS lock regardless of whether its PID has since been reused.
      // The old host's workspaces no longer exist, so the switched path waits
      // only for this caller; the public path keeps its global drain.
      if (this.store.sessionWorkspaceRootsEnabled)
        await this.waitForRequestRevocations(principal.sessionKey);
      else await this.waitForRevocations();
    } else {
      const current = this.sessions.get(principal.sessionKey);
      if (current?.lifetime === input.lifetime) return 'current';
      const found = [...this.sessions].find(
        ([, session]) =>
          session.lifetime === input.lifetime &&
          session.project === principal.project &&
          session.snapshot.user.id === principal.id,
      );
      if (found) {
        // Invalid/expired snapshots revoke synchronously here and still need a drain.
        const active = this.resolveKey(found[0], false);
        if (active && !end) return 'alive';
        if (active) this.revoke(found[0]);
      }
      if (this.store.sessionWorkspaceRootsEnabled) {
        // An expired old lifetime can already be absent from the auth map while
        // its workspace is still draining. The intent names that exact lifetime.
        const key =
          found?.[0] ??
          [...this.revocations].find(([, pending]) => pending.lifetime === input.lifetime)?.[0];
        if (key) await this.waitForRequestRevocations(key);
        await this.waitForRequestRevocations(principal.sessionKey);
      } else await this.waitForRevocations();
    }
    // A caller revoked while the old session drained receives no evidence.
    if (!this.sessionLifetime(principal)) {
      await this.waitForRequestRevocations(principal.sessionKey);
      return undefined;
    }
    return 'ended';
  }
  logout(token: string | undefined) {
    if (token && tokenValid(token)) this.revoke(keyOf(token));
  }
  async changePassword(
    token: string | undefined,
    currentPassword: string,
    password: string,
    checkBeforeWrite?: () => void,
  ): Promise<boolean> {
    if (!newProjectPasswordSchema.safeParse(password).success) return false;
    return (
      (await this.limited(async () => {
        const principal = this.resolve(token, false);
        if (!principal) return false;
        const initial = this.snapshot(principal.project, principal.id);
        if (
          !initial ||
          !(await verifyStrongCredential(currentPassword, initial.salt, initial.verifier))
        )
          return false;
        const credential = await createStrongCredential(password);
        const current = this.resolve(token, false);
        const latest = this.snapshot(principal.project, principal.id);
        if (!current || current.sessionKey !== principal.sessionKey || !same(initial, latest))
          return false;
        checkBeforeWrite?.();
        try {
          this.users.reset(principal.project, principal.id, principal.revision, credential);
        } catch {
          return false;
        }
        this.revokeProjectAccess(principal.project, principal.id);
        await this.waitForRevocations();
        return true;
      })) ?? false
    );
  }
}
