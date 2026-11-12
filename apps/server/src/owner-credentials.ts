import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  type BigIntStats,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sqlitePath } from '@xtea/storage';

/** The owner store is separate from every project and is never exported as project data. */
export const OWNER_STORE_FILE = '.xtea-auth.sqlite3';
const applicationId = 0x58544541;
const schemaVersion = 1;
const saltLength = 16;
const keyLength = 32;
// The parameters are part of the persisted scrypt-v1 format. Changing them
// requires a new algorithm version, not silently invalidating existing owners.
const parameters = { N: 32768, r: 8, p: 3, maxmem: 128 * 1024 * 1024 };
const createOwnerTable = `CREATE TABLE owner_credentials (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  user_id TEXT NOT NULL,
  algorithm TEXT NOT NULL CHECK (algorithm = 'scrypt-v1'),
  salt BLOB NOT NULL CHECK (length(salt) = 16),
  verifier BLOB NOT NULL CHECK (length(verifier) = 32),
  generation INTEGER NOT NULL CHECK (generation >= 1)
) STRICT`;

export type OwnerIdentity = { id: string; generation: number };

/** Internal session binding; never sent to clients or written to logs. */
export type OwnerRevision = OwnerIdentity & { credential: string; store: string };

export class OwnerCredentialError extends Error {
  constructor(
    readonly code: 'invalid' | 'exists' | 'missing' | 'busy' | 'corrupt',
    message: string,
  ) {
    super(message);
    this.name = 'OwnerCredentialError';
  }
}

const invalid = () =>
  new OwnerCredentialError('invalid', '所有者IDまたはパスワードを確認してください。');
const missing = () => new OwnerCredentialError('missing', '所有者がまだ作成されていません。');
const corrupt = () => new OwnerCredentialError('corrupt', '所有者の認証データを確認できません。');
const exists = () => new OwnerCredentialError('exists', '所有者はすでに作成されています。');
const busy = () => new OwnerCredentialError('busy', '別の所有者設定処理が実行中です。');

/** Only a positively observed stamp race is retryable, never a general I/O error. */
class OwnerStampChanged extends OwnerCredentialError {
  constructor() {
    super('corrupt', '所有者の認証データを確認できません。');
  }
}

function readClosing<T>(read: () => T, close: () => void): T {
  let result: T;
  try {
    result = read();
  } catch (primary) {
    try {
      close();
    } catch (cleanup) {
      // A close failure after only a stamp race is itself unknown/fatal.
      if (primary instanceof OwnerStampChanged) throw cleanup;
    }
    throw primary; // Definite validation errors always survive cleanup.
  }
  close();
  return result;
}

function validateId(id: string) {
  if (
    typeof id !== 'string' ||
    id !== id.trim() ||
    !id ||
    Buffer.byteLength(id, 'utf8') > 256 ||
    Buffer.from(id, 'utf8').toString('utf8') !== id ||
    [...id].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
  )
    throw invalid();
}

function validatePassword(password: string) {
  if (
    typeof password !== 'string' ||
    !password ||
    Buffer.byteLength(password, 'utf8') > 1024 ||
    Buffer.from(password, 'utf8').toString('utf8') !== password ||
    password.includes('\0') ||
    password.includes('\r') ||
    password.includes('\n')
  )
    throw invalid();
}

function derive(password: string, salt: Uint8Array): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keyLength, parameters, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

/** Verify a validated strong credential without exposing its bytes. */
export async function verifyStrongCredential(
  password: string,
  salt: Uint8Array,
  verifier: Uint8Array,
) {
  try {
    validatePassword(password);
  } catch {
    return false;
  }
  if (salt.byteLength !== saltLength || verifier.byteLength !== keyLength) return false;
  return timingSafeEqual(await derive(password, salt), verifier);
}

/** The same versioned parameters and independent salts serve newly created users. */
export async function createStrongCredential(password: string) {
  validatePassword(password);
  const salt = randomBytes(saltLength);
  return { algorithm: 'scrypt-v1' as const, salt, verifier: await derive(password, salt) };
}

function pathFor(root: string, create: boolean): string | undefined {
  const file = sqlitePath(join(root, OWNER_STORE_FILE));
  root = dirname(file);
  if (!existsSync(root)) {
    if (!create) return undefined;
    mkdirSync(root, { recursive: true, mode: 0o700 });
  }
  const directory = lstatSync(root);
  if (
    !directory.isDirectory() ||
    directory.isSymbolicLink() ||
    (process.platform !== 'win32' && (directory.mode & 0o022) !== 0)
  )
    throw corrupt();
  if (create) {
    try {
      // Exclusive creation avoids truncating existing credentials. On Windows the
      // data directory's inherited ACL also needs to restrict access (see task doc).
      closeSync(openSync(file, 'wx', 0o600));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  if (!existsSync(file)) return undefined;
  const stat = lstatSync(file);
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.nlink > 1 ||
    (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)
  )
    throw corrupt();
  return file;
}

function open(root: string, create: boolean, readOnly = false): DatabaseSync | undefined {
  const file = pathFor(root, create);
  if (!file) return undefined;
  return new DatabaseSync(sqlitePath(file), {
    readOnly,
    timeout: 0,
    enableForeignKeyConstraints: true,
  });
}

type StoreStamp = { change: string; instance: string };

/** Include sidecars: in WAL mode a committed change need not touch the main DB.
 * Do not use root timestamps: creating a project also changes the directory. */
function storeStamp(root: string): StoreStamp | undefined {
  const path = sqlitePath(join(root, OWNER_STORE_FILE));
  root = dirname(path);
  const directory = lstatSync(root, { bigint: true, throwIfNoEntry: false });
  if (!directory) return undefined;
  if (
    !directory.isDirectory() ||
    directory.isSymbolicLink() ||
    (process.platform !== 'win32' && (directory.mode & 0o022n) !== 0n)
  )
    throw corrupt();
  const file = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!file) return undefined;
  const fileStamp = (stat: BigIntStats) => {
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.nlink !== 1n ||
      (process.platform !== 'win32' && (stat.mode & 0o077n) !== 0n)
    )
      throw corrupt();
    return [
      stat.dev,
      stat.ino,
      stat.mode,
      stat.nlink,
      stat.size,
      stat.mtimeNs,
      stat.ctimeNs,
      stat.birthtimeNs,
    ].join(':');
  };
  // Validate the captured main-file observation before any retryable sidecar
  // read can mask it. A later safe observation cannot erase an unsafe one.
  const main = fileStamp(file);
  const shmStamp = (stat: BigIntStats) => {
    const stamp = fileStamp(stat);
    if (stat.size === 0n || stat.size > 16n * 1024n * 1024n) throw corrupt();
    return stamp;
  };
  const instance = [
    directory.dev,
    directory.ino,
    directory.mode,
    directory.birthtimeNs,
    file.dev,
    file.ino,
    file.birthtimeNs,
  ].join(':');
  const sidecars = ['-wal', '-journal', '-shm'].map((suffix) => {
    const sidecar = path + suffix;
    const stat = lstatSync(sidecar, { bigint: true, throwIfNoEntry: false });
    if (!stat) return '-';
    if (suffix !== '-shm') return fileStamp(stat);
    const checked = shmStamp(stat);
    // SQLite updates the shared-memory file timestamps even on a read. Hash
    // its bounded contents instead, so our own validation does not invalidate
    // the cache while an actual WAL-index change still triggers a recheck.
    const fd = openSync(sidecar, 'r');
    return readClosing(
      () => {
        if (shmStamp(fstatSync(fd, { bigint: true })) !== checked) throw new OwnerStampChanged();
        const bytes = Buffer.alloc(Number(stat.size));
        let offset = 0;
        while (offset < bytes.length) {
          const read = readSync(fd, bytes, offset, bytes.length - offset, offset);
          if (!read) {
            if (shmStamp(fstatSync(fd, { bigint: true })) !== checked)
              throw new OwnerStampChanged();
            throw corrupt();
          }
          offset += read;
        }
        const after = shmStamp(fstatSync(fd, { bigint: true }));
        const current = lstatSync(sidecar, { bigint: true, throwIfNoEntry: false });
        // Validate each observation independently: a missing/changed stamp must
        // not short-circuit a definite unsafe FD or path observation.
        const currentStamp = current ? shmStamp(current) : undefined;
        if (!currentStamp || after !== checked || currentStamp !== checked)
          throw new OwnerStampChanged();
        return [
          stat.dev,
          stat.ino,
          stat.mode,
          stat.nlink,
          stat.size,
          stat.birthtimeNs,
          createHash('sha256').update(bytes).digest('hex'),
        ].join(':');
      },
      () => closeSync(fd),
    );
  });
  return { instance, change: [instance, main, ...sidecars].join('|') };
}

const readOnlyOwnerDatabase = (file: string) =>
  new DatabaseSync(sqlitePath(file), {
    readOnly: true,
    timeout: 0,
    enableForeignKeyConstraints: true,
  });

/** Validated identity is reused only while the credential store and its SQLite
 * sidecars still have the same filesystem identity and change metadata. */
export class OwnerIdentityCache {
  private cached?: { stamp: StoreStamp; owner: OwnerRevision | undefined };
  constructor(
    readonly root: string,
    private readonly openDatabase: (file: string) => DatabaseSync = readOnlyOwnerDatabase,
  ) {}
  current(): OwnerRevision | undefined {
    let observed = false;
    let previous: OwnerRevision | undefined;
    const same = (left: OwnerRevision | undefined, right: OwnerRevision | undefined) =>
      (!left && !right) || sameOwnerRevision(left, right);
    const observe = (current: OwnerRevision | undefined) => {
      // No later snapshot/retry may erase positive evidence of a changed identity.
      if (observed && !same(previous, current)) throw corrupt();
      previous = current;
      observed = true;
    };
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const before = storeStamp(this.root);
          if (!before) {
            observe(undefined);
            this.cached = undefined;
            return undefined;
          }
          if (this.cached?.stamp.change === before.change) {
            observe(this.cached.owner);
            return this.cached.owner;
          }
          const { row, stamp } = readStableOwner(this.root, this.openDatabase, before, observe);
          const result = row ? revision(row, stamp.instance) : undefined;
          this.cached = { stamp, owner: result };
          return result;
        } catch (error) {
          if (!(error instanceof OwnerStampChanged)) throw error;
          // After a credential read, retry only if it matches a validated
          // baseline. Otherwise we cannot prove the stamp was the only problem.
          if (observed && (!this.cached || !same(previous, this.cached.owner))) throw corrupt();
        }
      }
      throw corrupt(); // Exhaustion keeps main's permanent session revocation.
    } catch (error) {
      this.cached = undefined;
      throw error;
    }
  }
}

function schema(db: DatabaseSync, initialize: boolean) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
  const appId = Number(db.prepare('PRAGMA application_id').get()?.application_id);
  const objects = db
    .prepare("SELECT type, name, sql FROM sqlite_schema WHERE substr(name, 1, 7) <> 'sqlite_'")
    .all();
  if (version === 0 && appId === 0 && objects.length === 0 && initialize) {
    db.exec(createOwnerTable);
    db.exec(`PRAGMA application_id = ${applicationId}; PRAGMA user_version = ${schemaVersion}`);
    return;
  }
  if (
    version !== schemaVersion ||
    appId !== applicationId ||
    objects.length !== 1 ||
    objects[0]?.type !== 'table' ||
    objects[0]?.name !== 'owner_credentials' ||
    objects[0]?.sql !== createOwnerTable
  )
    throw corrupt();
}

type OwnerRow = {
  singleton: number;
  user_id: string;
  algorithm: string;
  salt: Uint8Array;
  verifier: Uint8Array;
  generation: number;
};
function revision(row: OwnerRow, store: string): OwnerRevision {
  return {
    id: row.user_id,
    generation: row.generation,
    credential: createHash('sha256').update(row.salt).update(row.verifier).digest('hex'),
    store,
  };
}

export function sameOwnerRevision(
  left: OwnerRevision | undefined,
  right: OwnerRevision | undefined,
) {
  return (
    !!left &&
    !!right &&
    left.id === right.id &&
    left.generation === right.generation &&
    left.credential === right.credential &&
    left.store === right.store
  );
}

function owner(db: DatabaseSync): OwnerRow | undefined {
  const rows = db
    .prepare(
      'SELECT singleton, user_id, algorithm, salt, verifier, generation FROM owner_credentials',
    )
    .all();
  if (rows.length > 1) throw corrupt();
  const row = rows[0] as OwnerRow | undefined;
  if (!row) return undefined;
  try {
    validateId(row.user_id);
  } catch {
    throw corrupt();
  }
  if (
    row.singleton !== 1 ||
    row.algorithm !== 'scrypt-v1' ||
    !(row.salt instanceof Uint8Array) ||
    row.salt.byteLength !== saltLength ||
    !(row.verifier instanceof Uint8Array) ||
    row.verifier.byteLength !== keyLength ||
    !Number.isSafeInteger(row.generation) ||
    row.generation < 1
  )
    throw corrupt();
  return row;
}

/** Opening a WAL database can create its own sidecars. Keep the existing two
 * snapshots; only stamp-only churn may retry the whole cache validation. */
function readStableOwner(
  root: string,
  openDatabase: (file: string) => DatabaseSync,
  initial: StoreStamp,
  observe: (owner: OwnerRevision | undefined) => void = () => {},
): { row: OwnerRow | undefined; stamp: StoreStamp } {
  let before = initial;
  for (let attempt = 0; attempt < 2; attempt++) {
    const file = pathFor(root, false);
    if (!file) throw corrupt();
    const db = openDatabase(file);
    const row = readClosing(
      () => {
        schema(db, false);
        const current = owner(db);
        observe(current ? revision(current, before.instance) : undefined);
        return current;
      },
      () => db.close(),
    );
    const after = storeStamp(root);
    if (!after) throw corrupt();
    if (before.change === after.change) return { row, stamp: after };
    before = after;
  }
  throw new OwnerStampChanged();
}

async function changeOwner(root: string, id: string | undefined, password: string) {
  if (id !== undefined) validateId(id);
  validatePassword(password);
  const db = open(root, id !== undefined);
  if (!db) throw missing();
  try {
    try {
      // Keep the SQLite writer lock during derivation. A simultaneous setup or
      // recovery fails rather than silently replacing another local operation.
      db.exec('BEGIN IMMEDIATE');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code?.startsWith('ERR_SQLITE')) throw busy();
      throw error;
    }
    schema(db, id !== undefined);
    const previous = owner(db);
    if (id !== undefined && previous) throw exists();
    if (id === undefined && !previous) throw missing();
    if (previous && previous.generation >= Number.MAX_SAFE_INTEGER) throw corrupt();
    const salt = randomBytes(saltLength);
    const verifier = await derive(password, salt);
    if (previous) {
      const result = db
        .prepare(
          'UPDATE owner_credentials SET salt = ?, verifier = ?, generation = generation + 1 WHERE singleton = 1',
        )
        .run(salt, verifier);
      if (result.changes !== 1 && result.changes !== 1n) throw corrupt();
    } else {
      const result = db
        .prepare(
          "INSERT INTO owner_credentials (singleton, user_id, algorithm, salt, verifier, generation) VALUES (1, ?, 'scrypt-v1', ?, ?, 1)",
        )
        .run(id!, salt, verifier);
      if (result.changes !== 1 && result.changes !== 1n) throw corrupt();
    }
    db.exec('COMMIT');
  } finally {
    try {
      if (db.isTransaction) db.exec('ROLLBACK');
    } finally {
      db.close();
    }
  }
}

/** These operations are invoked only by the local owner CLI, not HTTP. */
export function setupOwner(root: string, id: string, password: string): Promise<void> {
  return changeOwner(root, id, password);
}
export function recoverOwner(root: string, password: string): Promise<void> {
  return changeOwner(root, undefined, password);
}

/** The public projection has no password, salt or verifier. */
export function ownerIdentity(root: string): OwnerIdentity | undefined {
  const db = open(root, false, true);
  if (!db) return undefined;
  try {
    schema(db, false);
    const row = owner(db);
    return row ? { id: row.user_id, generation: row.generation } : undefined;
  } finally {
    db.close();
  }
}

/** Check the verifier against a stable store and reject any change while scrypt runs. */
export async function verifyOwnerForSession(
  root: string,
  id: string,
  password: string,
): Promise<OwnerRevision | undefined> {
  try {
    validateId(id);
    validatePassword(password);
  } catch {
    return undefined;
  }
  const before = storeStamp(root);
  if (!before) return undefined;
  const { row, stamp } = readStableOwner(root, readOnlyOwnerDatabase, before);
  if (!row) return undefined;
  const verified = revision(row, stamp.instance);
  const actual = await derive(password, row.salt);
  const matches = timingSafeEqual(actual, row.verifier);
  if (!matches || id !== row.user_id) return undefined;
  const current = new OwnerIdentityCache(root).current();
  return sameOwnerRevision(current, verified) ? current : undefined;
}

/** The public projection has no password, salt, verifier or session revision. */
export async function verifyOwner(
  root: string,
  id: string,
  password: string,
): Promise<OwnerIdentity | undefined> {
  const current = await verifyOwnerForSession(root, id, password);
  return current ? { id: current.id, generation: current.generation } : undefined;
}
