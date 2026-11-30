import { createHash } from 'node:crypto';
import { closeSync, lstatSync, openSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { projectUserSchema, type ProjectUser, type ProjectUserInput } from '@xtea/model';
import { StorageError, sqlitePath } from '@xtea/storage';
import type { createStrongCredential } from './owner-credentials';

/** Separate from business DBs/backups so restoring a project cannot downgrade credentials. */
export const PROJECT_USERS_FILE = '.xtea-project-users.sqlite3';
const appId = 0x58545553;
const table = `CREATE TABLE project_users (
  project_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  employee_number TEXT NOT NULL,
  email TEXT NOT NULL,
  valid_from TEXT NOT NULL,
  valid_until TEXT,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  menu_grant TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  algorithm TEXT NOT NULL CHECK (algorithm = 'scrypt-v1'),
  salt BLOB NOT NULL CHECK (length(salt) = 16),
  verifier BLOB NOT NULL CHECK (length(verifier) = 32),
  PRIMARY KEY (project_id, user_id)
) STRICT`;
const legacyTable = `CREATE TABLE legacy_accounts (project_id TEXT NOT NULL, user_id TEXT NOT NULL, source TEXT NOT NULL, PRIMARY KEY(project_id,user_id)) STRICT`;
const policyTable = `CREATE TABLE legacy_policy (project_id TEXT PRIMARY KEY, charset TEXT NOT NULL) STRICT`;
const loginTable = `CREATE TABLE project_login (project_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)), revision INTEGER NOT NULL CHECK (revision >= 1)) STRICT`;
export const legacyCharsets = [
  'UTF-8',
  'US-ASCII',
  'ISO-8859-1',
  'UTF-16LE',
  'UTF-16BE',
  'WINDOWS-31J',
] as const;
type Credential = Awaited<ReturnType<typeof createStrongCredential>>;
/** Server-only authentication material; never serialize this object. */
export type UserAuthSnapshot = {
  user: ProjectUser;
  salt: Uint8Array;
  verifier: Uint8Array;
  credentialTag: string;
  store: string;
  legacySource?: string;
};
type Row = {
  user_id: string;
  name: string;
  employee_number: string;
  email: string;
  valid_from: string;
  valid_until: string | null;
  enabled: number;
  menu_grant: string;
  revision: number;
  algorithm: string;
  salt: Uint8Array;
  verifier: Uint8Array;
};
const corrupt = () => new StorageError('利用者の認証データを確認できません。', 503);
const conflict = () => new StorageError('利用者が存在しないか、別の画面で変更されています。', 409);
function publicUser(row: Row): ProjectUser {
  const parsed = projectUserSchema.safeParse({
    id: row.user_id,
    name: row.name,
    employeeNumber: row.employee_number,
    email: row.email,
    validFrom: row.valid_from,
    validUntil: row.valid_until,
    enabled: row.enabled === 1,
    menuGrant: row.menu_grant,
  });
  if (
    !parsed.success ||
    parsed.data.name !== row.name ||
    ![0, 1].includes(row.enabled) ||
    !Number.isSafeInteger(row.revision) ||
    row.revision < 1 ||
    row.algorithm !== 'scrypt-v1' ||
    !(row.salt instanceof Uint8Array) ||
    row.salt.byteLength !== 16 ||
    !(row.verifier instanceof Uint8Array) ||
    row.verifier.byteLength !== 32
  )
    throw corrupt();
  return { ...parsed.data, revision: row.revision };
}

function validateSchema(db: DatabaseSync) {
  const version = db.prepare('PRAGMA user_version').get()?.user_version;
  const applicationId = db.prepare('PRAGMA application_id').get()?.application_id;
  const objects = db
    .prepare("SELECT type,name,sql FROM sqlite_schema WHERE substr(name,1,7) <> 'sqlite_'")
    .all();
  if (
    ![1, 2, 3].includes(Number(version)) ||
    applicationId !== appId ||
    objects.length !== (version === 1 ? 1 : version === 2 ? 3 : 4) ||
    objects.find((item) => item.name === 'project_users')?.type !== 'table' ||
    objects.find((item) => item.name === 'project_users')?.sql !== table ||
    (version !== 1 &&
      (objects.find((item) => item.name === 'legacy_accounts')?.sql !== legacyTable ||
        objects.find((item) => item.name === 'legacy_policy')?.sql !== policyTable)) ||
    (version === 3 && objects.find((item) => item.name === 'project_login')?.sql !== loginTable)
  )
    throw corrupt();
}
function storeIdentity(root: string): string | undefined {
  const path = sqlitePath(join(root, PROJECT_USERS_FILE));
  const directory = lstatSync(dirname(path), { bigint: true, throwIfNoEntry: false });
  const file = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!directory || !file) return undefined;
  if (
    !directory.isDirectory() ||
    directory.isSymbolicLink() ||
    !file.isFile() ||
    file.isSymbolicLink() ||
    file.nlink !== 1n ||
    (process.platform !== 'win32' &&
      ((directory.mode & 0o022n) !== 0n || (file.mode & 0o077n) !== 0n))
  )
    throw corrupt();
  return [
    directory.dev,
    directory.ino,
    directory.birthtimeNs,
    file.dev,
    file.ino,
    file.birthtimeNs,
  ].join(':');
}

const defaultLogin = () => ({ enabled: true, revision: 0 });
function readLoginPolicy(db: DatabaseSync, project: string) {
  if (db.prepare('PRAGMA user_version').get()?.user_version !== 3) return defaultLogin();
  const row = db
    .prepare('SELECT enabled,revision FROM project_login WHERE project_id=?')
    .get(project);
  if (!row) return defaultLogin();
  const { enabled, revision } = row;
  if (
    (enabled !== 0 && enabled !== 1) ||
    typeof revision !== 'number' ||
    !Number.isSafeInteger(revision) ||
    revision < 1
  )
    throw corrupt();
  return { enabled: enabled === 1, revision };
}

export class ProjectUsers {
  constructor(readonly root: string) {}
  private open(create: boolean, readOnly: boolean): DatabaseSync | undefined {
    const file = sqlitePath(join(this.root, PROJECT_USERS_FILE));
    const directory = lstatSync(dirname(file));
    if (
      !directory.isDirectory() ||
      directory.isSymbolicLink() ||
      (process.platform !== 'win32' && (directory.mode & 0o022) !== 0)
    )
      throw corrupt();
    let created = false;
    let before = lstatSync(file, { throwIfNoEntry: false });
    if (!before) {
      if (!create) return undefined;
      try {
        closeSync(openSync(file, 'wx', 0o600));
        created = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      before = lstatSync(file);
    }
    if (
      !before.isFile() ||
      before.isSymbolicLink() ||
      before.nlink !== 1 ||
      (process.platform !== 'win32' && (before.mode & 0o077) !== 0)
    )
      throw corrupt();
    const db = new DatabaseSync(sqlitePath(file), {
      readOnly,
      timeout: 0,
      enableForeignKeyConstraints: true,
    });
    try {
      const after = lstatSync(file);
      if (
        before.dev !== after.dev ||
        before.ino !== after.ino ||
        after.nlink !== 1 ||
        !after.isFile() ||
        (process.platform !== 'win32' && (after.mode & 0o077) !== 0)
      )
        throw corrupt();
      if (created) {
        db.exec('BEGIN IMMEDIATE');
        try {
          db.exec(table);
          db.exec(legacyTable);
          db.exec(policyTable);
          db.exec(loginTable);
          db.exec(`PRAGMA application_id = ${appId}; PRAGMA user_version = 3`);
          db.exec('COMMIT');
        } finally {
          if (db.isTransaction) db.exec('ROLLBACK');
        }
      }
      validateSchema(db);
      if (!readOnly && db.prepare('PRAGMA user_version').get()?.user_version !== 3) {
        db.exec('BEGIN IMMEDIATE');
        try {
          validateSchema(db);
          const version = db.prepare('PRAGMA user_version').get()?.user_version;
          if (version === 1) {
            db.exec(legacyTable);
            db.exec(policyTable);
          }
          if (version !== 3) db.exec(loginTable);
          db.exec('PRAGMA user_version = 3');
          db.exec('COMMIT');
        } finally {
          if (db.isTransaction) db.exec('ROLLBACK');
        }
      }
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }
  private withDb<T>(
    create: boolean,
    action: (db: DatabaseSync) => T,
    missing: T,
    readOnly = false,
  ): T {
    let db: DatabaseSync | undefined;
    try {
      db = this.open(create, readOnly);
      return db ? action(db) : missing;
    } catch (error) {
      if (error instanceof StorageError) throw error;
      throw corrupt();
    } finally {
      db?.close();
    }
  }
  /** Revalidate schema and row together in a read transaction, without creating a store. */
  authentication(project: string, id: string, forRuntime = false): UserAuthSnapshot | undefined {
    const before = storeIdentity(this.root);
    if (!before) return undefined;
    const snapshot = this.withDb(
      false,
      (db) => {
        db.exec('BEGIN');
        try {
          validateSchema(db);
          const policy = forRuntime ? readLoginPolicy(db, project) : undefined;
          if (policy && !policy.enabled) return undefined;
          const row = db
            .prepare('SELECT * FROM project_users WHERE project_id = ? AND user_id = ?')
            .get(project, id) as unknown as Row | undefined;
          if (!row) return undefined;
          const user = publicUser(row);
          const legacy =
            db.prepare('PRAGMA user_version').get()?.user_version !== 1
              ? db
                  .prepare('SELECT source FROM legacy_accounts WHERE project_id=? AND user_id=?')
                  .get(project, id)?.source
              : undefined;
          if (
            legacy !== undefined &&
            (typeof legacy !== 'string' || !legacy || legacy.length > 512)
          )
            throw corrupt();
          return {
            ...(legacy === undefined ? {} : { legacySource: legacy as string }),
            user,
            salt: Buffer.from(row.salt),
            verifier: Buffer.from(row.verifier),
            credentialTag:
              createHash('sha256').update(row.salt).update(row.verifier).digest('hex') +
              (policy ? ':' + policy.revision : ''),
            store: before,
          };
        } finally {
          if (db.isTransaction) db.exec('ROLLBACK');
        }
      },
      undefined,
      true,
    );
    if (storeIdentity(this.root) !== before) throw corrupt();
    return snapshot;
  }
  list(project: string): ProjectUser[] {
    return this.withDb(
      false,
      (db) =>
        (
          db
            .prepare('SELECT * FROM project_users WHERE project_id = ? ORDER BY user_id')
            .all(project) as unknown as Row[]
        ).map(publicUser),
      [],
      true,
    );
  }
  loginPolicy(project: string) {
    return this.withDb(false, (db) => readLoginPolicy(db, project), defaultLogin(), true);
  }
  setLoginPolicy(project: string, enabled: boolean, revision: number) {
    return this.withDb(
      true,
      (db) => {
        db.exec('BEGIN IMMEDIATE');
        try {
          const current = readLoginPolicy(db, project);
          if (current.revision !== revision || revision >= Number.MAX_SAFE_INTEGER)
            throw new StorageError(
              'ログイン制御が別の画面で変更されました。一覧を更新してください。',
              409,
            );
          if (enabled === current.enabled) return current;
          db.prepare(
            'INSERT INTO project_login VALUES (?,?,?) ON CONFLICT(project_id) DO UPDATE SET enabled=excluded.enabled,revision=excluded.revision',
          ).run(project, enabled ? 1 : 0, revision + 1);
          db.exec('COMMIT');
          return { enabled, revision: revision + 1 };
        } finally {
          if (db.isTransaction) db.exec('ROLLBACK');
        }
      },
      undefined as never,
    );
  }
  legacyCharset(project: string): string | undefined {
    return this.withDb(
      false,
      (db) => {
        if (db.prepare('PRAGMA user_version').get()?.user_version === 1) return undefined;
        const charset = db
          .prepare('SELECT charset FROM legacy_policy WHERE project_id=?')
          .get(project)?.charset;
        if (charset === undefined) return undefined;
        if (!(legacyCharsets as readonly unknown[]).includes(charset)) throw corrupt();
        return charset as string;
      },
      undefined,
      true,
    );
  }
  setLegacyCharset(project: string, charset: string) {
    if (!(legacyCharsets as readonly string[]).includes(charset)) throw corrupt();
    this.withDb(
      true,
      (db) =>
        db
          .prepare(
            'INSERT INTO legacy_policy VALUES(?,?) ON CONFLICT(project_id) DO UPDATE SET charset=excluded.charset',
          )
          .run(project, charset),
      undefined,
    );
  }
  create(
    project: string,
    input: ProjectUserInput,
    credential: Credential,
    legacySource?: string,
  ): ProjectUser {
    const profile = projectUserSchema.parse(input);
    return this.withDb(
      true,
      (db) => {
        db.exec('BEGIN IMMEDIATE');
        try {
          if (
            db
              .prepare('SELECT 1 FROM project_users WHERE project_id = ? AND user_id = ?')
              .get(project, profile.id)
          )
            throw new StorageError('同じIDの利用者がすでに存在します。', 409);
          const result = db
            .prepare(`INSERT INTO project_users VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`)
            .run(
              project,
              profile.id,
              profile.name,
              profile.employeeNumber,
              profile.email,
              profile.validFrom,
              profile.validUntil,
              profile.enabled ? 1 : 0,
              profile.menuGrant,
              credential.algorithm,
              credential.salt,
              credential.verifier,
            );
          if (result.changes !== 1 && result.changes !== 1n) throw corrupt();
          if (legacySource !== undefined) {
            if (!legacySource || legacySource.length > 512) throw corrupt();
            db.prepare('INSERT INTO legacy_accounts VALUES(?,?,?)').run(
              project,
              profile.id,
              legacySource,
            );
          }
          db.exec('COMMIT');
          return { ...profile, revision: 1 };
        } finally {
          if (db.isTransaction) db.exec('ROLLBACK');
        }
      },
      undefined as never,
    );
  }
  edit(project: string, input: ProjectUserInput, revision: number): ProjectUser {
    const profile = projectUserSchema.parse(input);
    return (
      this.withDb(
        false,
        (db) => {
          db.exec('BEGIN IMMEDIATE');
          try {
            const row = db
              .prepare('SELECT * FROM project_users WHERE project_id = ? AND user_id = ?')
              .get(project, profile.id) as unknown as Row | undefined;
            if (
              !row ||
              publicUser(row).revision !== revision ||
              revision >= Number.MAX_SAFE_INTEGER
            )
              throw conflict();
            const result = db
              .prepare(
                `UPDATE project_users SET name=?, employee_number=?, email=?, valid_from=?, valid_until=?, enabled=?, menu_grant=?, revision=revision+1 WHERE project_id=? AND user_id=? AND revision=?`,
              )
              .run(
                profile.name,
                profile.employeeNumber,
                profile.email,
                profile.validFrom,
                profile.validUntil,
                profile.enabled ? 1 : 0,
                profile.menuGrant,
                project,
                profile.id,
                revision,
              );
            if (result.changes !== 1 && result.changes !== 1n) throw conflict();
            db.exec('COMMIT');
            return { ...profile, revision: revision + 1 };
          } finally {
            if (db.isTransaction) db.exec('ROLLBACK');
          }
        },
        undefined as never,
      ) ??
      (() => {
        throw conflict();
      })()
    );
  }
  reset(project: string, id: string, revision: number, credential: Credential): ProjectUser {
    return (
      this.withDb(
        false,
        (db) => {
          db.exec('BEGIN IMMEDIATE');
          try {
            const row = db
              .prepare('SELECT * FROM project_users WHERE project_id = ? AND user_id = ?')
              .get(project, id) as unknown as Row | undefined;
            if (
              !row ||
              publicUser(row).revision !== revision ||
              revision >= Number.MAX_SAFE_INTEGER
            )
              throw conflict();
            const result = db
              .prepare(
                'UPDATE project_users SET algorithm=?, salt=?, verifier=?, revision=revision+1 WHERE project_id=? AND user_id=? AND revision=?',
              )
              .run(
                credential.algorithm,
                credential.salt,
                credential.verifier,
                project,
                id,
                revision,
              );
            if (result.changes !== 1 && result.changes !== 1n) throw conflict();
            db.exec('COMMIT');
            return { ...publicUser(row), revision: revision + 1 };
          } finally {
            if (db.isTransaction) db.exec('ROLLBACK');
          }
        },
        undefined as never,
      ) ??
      (() => {
        throw conflict();
      })()
    );
  }
}
