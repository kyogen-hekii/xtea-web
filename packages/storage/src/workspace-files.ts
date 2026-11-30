import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { sqlitePath } from './sqlite-path';
import {
  assetPath,
  ASSET_MAX_BYTES,
  ASSET_TOTAL_BYTES,
  workspaceFileExtension,
  type ScriptDialog,
} from '@xtea/model';
import { StorageError, isTerminalHostError, terminalHostError, webLimitRefusal } from './errors';
import { webProjectRoot } from './application-system-variants';

import { assertOfferAllowsIndependentWrite } from './application-offer-projection';

/** Logical project namespace only. Never pass a guest path to node:fs. */
export function workspacePath(value: unknown, directory = false): string {
  if (typeof value !== 'string') throw new StorageError('作業領域のパスは文字列です。', 422);
  let text = value.replaceAll('\\', '/');
  // Reject native absolute roots before a trailing separator can become empty.
  if (text.startsWith('/')) throw new StorageError('作業領域外または安全でないパスです。', 422);
  if (directory) text = text.replace(/\/$/, '');
  if (text === webProjectRoot || text === '<CURRENT>' || text === '.' || text === '') {
    if (directory) return '';
    throw new StorageError('ファイルを指定してください。', 422);
  }
  if (text.startsWith(webProjectRoot + '/')) text = text.slice(webProjectRoot.length + 1);
  if (directory) text = text.replace(/\/$/, '');
  const path = assetPath(text);
  if (!path) throw new StorageError('作業領域外または安全でないパスです。', 422);
  return path.normalize('NFC');
}
export const workspaceURI = (path: string) => webProjectRoot + '/' + path;
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const memory = new WeakMap<DatabaseSync, DatabaseSync>();
const sidecarPaths = new WeakMap<DatabaseSync, string>();
/** Only the host workspace registration can identify the backing project. */
export function bindWorkspaceSidecars(view: DatabaseSync, projectDatabase: string) {
  sidecarPaths.set(view, projectDatabase);
}
export function workspaceSidecarPath(view: DatabaseSync) {
  return sidecarPaths.get(view);
}
const workspaceSchemas = [
  'CREATE TABLE workspace_state (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, revision INTEGER NOT NULL) STRICT',
  'CREATE TABLE workspace_files (path TEXT PRIMARY KEY, identity TEXT NOT NULL UNIQUE, bytes BLOB NOT NULL) STRICT',
];
function validateWorkspaceSchema(db: DatabaseSync) {
  const objects = db
    .prepare("SELECT type,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'")
    .all();
  if (
    objects.length !== 2 ||
    objects.some((row) => row.type !== 'table' || !workspaceSchemas.includes(String(row.sql)))
  )
    throw new StorageError('作業領域の保存構造が不正です。', 422);
}

/** A separate durable DB deliberately has native-file lifetime, not business SQL lifetime.
 * Database location is trusted storage metadata, never a script-supplied path. */
export function withWorkspace<T>(main: DatabaseSync | string, work: (db: DatabaseSync) => T): T {
  const location =
    typeof main === 'string'
      ? main
      : (workspaceSidecarPath(main) ?? String(main.prepare('PRAGMA database_list').get()!.file));
  let db: DatabaseSync;
  const ephemeral = !location;
  if (ephemeral && typeof main !== 'string') {
    db = memory.get(main) ?? new DatabaseSync(':memory:');
    memory.set(main, db);
  } else db = new DatabaseSync(sqlitePath(location + '.workspace'), { timeout: 5000 });
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='workspace_state'").get()) {
      if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").get())
        throw new StorageError('作業領域の保存構造が不正です。', 422);
      db.exec('BEGIN IMMEDIATE');
      try {
        db.exec(`CREATE TABLE IF NOT EXISTS workspace_state (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, revision INTEGER NOT NULL) STRICT;
          INSERT OR IGNORE INTO workspace_state VALUES(1,1,0);
          CREATE TABLE IF NOT EXISTS workspace_files (path TEXT PRIMARY KEY, identity TEXT NOT NULL UNIQUE, bytes BLOB NOT NULL) STRICT;`);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
    validateWorkspaceSchema(db);
    if (db.prepare('SELECT version FROM workspace_state').get()?.version !== 1)
      throw new StorageError('未対応の作業領域保存形式です。', 422);
    return work(db);
  } finally {
    if (!ephemeral) db.close();
  }
}
function entries(db: DatabaseSync) {
  return db
    .prepare('SELECT path, bytes FROM workspace_files ORDER BY path')
    .all()
    .map((row) => ({
      path: String(row.path),
      size: (row.bytes as Uint8Array).length,
      sha256: digest(row.bytes as Uint8Array),
    }));
}
function revision(db: DatabaseSync) {
  return Number(db.prepare('SELECT revision FROM workspace_state').get()!.revision);
}
function mutate<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    if (result !== false) db.exec('UPDATE workspace_state SET revision=revision+1');
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
function checkQuota(db: DatabaseSync, path: string, bytes: Uint8Array) {
  const files = entries(db).filter((file) => file.path !== path);
  if (
    bytes.length > ASSET_MAX_BYTES ||
    files.length >= 1000 ||
    files.reduce((n, f) => n + f.size, bytes.length) > ASSET_TOTAL_BYTES
  )
    throw webLimitRefusal('作業領域は1ファイル8MB・1000件・合計32MB以内です。', 422);
  // Also forbid treating a file as a folder, consistently across Windows/Mac.
  if (
    files.some(
      (f) =>
        f.path.toLowerCase() === path.toLowerCase() ||
        f.path.toLowerCase().startsWith(path.toLowerCase() + '/') ||
        path.toLowerCase().startsWith(f.path.toLowerCase() + '/'),
    )
  )
    throw new StorageError('大文字小文字またはフォルダーと衝突するパスです。', 422);
}
/** Read-only recovery validation: never initialize an untrusted backup as an empty workspace. */
export function validateWorkspaceDatabase(db: DatabaseSync) {
  validateWorkspaceSchema(db);
  const states = db.prepare('SELECT * FROM workspace_state').all();
  if (
    states.length !== 1 ||
    states[0]!.id !== 1 ||
    states[0]!.version !== 1 ||
    !Number.isSafeInteger(states[0]!.revision) ||
    Number(states[0]!.revision) < 0
  )
    throw new StorageError('作業領域のバージョンが不正です。', 422);
  const files = db.prepare('SELECT * FROM workspace_files').all();
  if (files.length > 1000) throw new StorageError('作業領域の件数が不正です。', 422);
  let total = 0;
  const identities = new Set<string>();
  for (const file of files) {
    const path = workspacePath(file.path);
    if (
      path !== file.path ||
      path.toLowerCase() !== file.identity ||
      !(file.bytes instanceof Uint8Array) ||
      file.bytes.length > ASSET_MAX_BYTES ||
      identities.has(path.toLowerCase())
    )
      throw new StorageError('作業領域のファイルが不正です。', 422);
    identities.add(path.toLowerCase());
    total += file.bytes.length;
  }
  if (
    total > ASSET_TOTAL_BYTES ||
    [...identities].some((path) =>
      path
        .split('/')
        .slice(0, -1)
        .some((_, index) =>
          identities.has(
            path
              .split('/')
              .slice(0, index + 1)
              .join('/'),
          ),
        ),
    )
  )
    throw new StorageError('作業領域の容量・パスが不正です。', 422);
}
export function workspaceInventory(main: DatabaseSync | string) {
  return withWorkspace(main, (db) => {
    db.exec('BEGIN');
    try {
      return { revision: revision(db), files: entries(db) };
    } finally {
      db.exec('ROLLBACK');
    }
  });
}
export function putWorkspaceFile(
  main: DatabaseSync | string,
  expected: number,
  input: string,
  base64: string,
  createOnly = false,
) {
  const path = workspacePath(input),
    bytes = Buffer.from(base64, 'base64');
  if (bytes.toString('base64') !== base64) throw new StorageError('正規base64が必要です。', 422);
  return withWorkspace(main, (db) =>
    mutate(db, () => {
      if (revision(db) !== expected) throw new StorageError('作業領域を再読込してください。', 409);
      const identity = path.toLowerCase();
      if (createOnly && db.prepare('SELECT 1 FROM workspace_files WHERE identity=?').get(identity))
        throw new StorageError('出力先にファイルが存在します。', 409);
      checkQuota(db, path, bytes);
      db.prepare(
        'INSERT INTO workspace_files VALUES(?,?,?) ON CONFLICT(path) DO UPDATE SET bytes=excluded.bytes',
      ).run(path, identity, bytes);
      return { path, revision: revision(db) + 1 };
    }),
  );
}
export function removeWorkspaceFile(main: DatabaseSync | string, expected: number, input: string) {
  const path = workspacePath(input);
  return withWorkspace(main, (db) =>
    mutate(db, () => {
      if (revision(db) !== expected) throw new StorageError('作業領域を再読込してください。', 409);
      return Number(db.prepare('DELETE FROM workspace_files WHERE path=?').run(path).changes) > 0;
    }),
  );
}
export function readWorkspaceFile(main: DatabaseSync | string, input: string) {
  const path = workspacePath(input);
  return withWorkspace(main, (db) => {
    const row = db.prepare('SELECT bytes FROM workspace_files WHERE path=?').get(path);
    if (!row) throw new StorageError('作業領域のファイルが見つかりません。', 404);
    return { path, bytes: new Uint8Array(row.bytes as Uint8Array) };
  });
}
export function workspaceOperation(
  main: DatabaseSync | string,
  operation: 'exists' | 'copy' | 'rename' | 'delete',
  source: unknown,
  target?: unknown,
): boolean {
  // The workspace opener can initialize a separate DB even for exists.
  // A host refusal must escape the native boolean failure adapter below.
  if (typeof main !== 'string') assertOfferAllowsIndependentWrite(main, 'workspace.' + operation);
  // Java file operations return booleans on ordinary filesystem failures. Invalid
  // host/foreign/traversal paths also fail closed, without probing the host.
  try {
    const from = workspacePath(source),
      to = target === undefined ? undefined : workspacePath(target);
    return withWorkspace(main, (db) => {
      const apply = () => {
        const row = db.prepare('SELECT bytes FROM workspace_files WHERE path=?').get(from);
        if (!row) return false;
        if (operation === 'exists') return true;
        if (operation === 'delete') {
          db.prepare('DELETE FROM workspace_files WHERE path=?').run(from);
          return true;
        }
        if (!to) return false;
        if (from === to) return true; // Never reproduce Java copy-to-self's truncation bug.
        const existing = db.prepare('SELECT 1 FROM workspace_files WHERE path=?').get(to);
        if (operation === 'rename' && existing) return false; // Portable no-clobber policy.
        if (operation === 'rename')
          db.prepare('DELETE FROM workspace_files WHERE path=?').run(from);
        checkQuota(db, to, row.bytes as Uint8Array);
        db.prepare(
          'INSERT INTO workspace_files VALUES(?,?,?) ON CONFLICT(path) DO UPDATE SET bytes=excluded.bytes',
        ).run(to, to.toLowerCase(), row.bytes as Uint8Array);
        return true;
      };
      return operation === 'exists' ? apply() : mutate(db, apply);
    });
  } catch (error) {
    if (isTerminalHostError(error)) throw error;
    return false;
  }
}
export function workspaceChooser(
  main: DatabaseSync,
  args: unknown[],
): Extract<ScriptDialog, { kind: 'workspaceFile' }> {
  if (args.length < 1 || args.length > 3 || args.some((arg) => typeof arg !== 'string'))
    throw terminalHostError(
      new StorageError('showDialogToChooseFileは1〜3個の文字列引数です。', 422),
    );
  const extensions = String(args[0]).split(',').filter(Boolean);
  if (extensions.some((ext) => !/^[a-zA-Z0-9_-]+$/.test(ext)))
    throw terminalHostError(new StorageError('拡張子を確認してください。', 422));
  let directory: string;
  let initial: string;
  try {
    directory = workspacePath(args[1] ?? '', true);
    const defaultFile = String(args[2] ?? '');
    initial = defaultFile ? workspacePath((directory ? directory + '/' : '') + defaultFile) : '';
  } catch (error) {
    // Guest chooser configuration, not a submitted browser selection.
    throw terminalHostError(error);
  }
  return {
    kind: 'workspaceFile',
    title: '作業領域のファイルを選択',
    message: 'プロジェクト内の論理パスです。端末のファイル権限は使用しません。',
    options: [],
    fields: [],
    directory,
    extensions,
    initial,
    files: workspaceInventory(main).files,
  };
}
export function acceptWorkspaceChoice(
  main: DatabaseSync | string,
  dialog: Extract<ScriptDialog, { kind: 'workspaceFile' }>,
  value: unknown,
) {
  const supplied =
    typeof value === 'string' && !/[\\/\\\\]/.test(value) && dialog.directory
      ? dialog.directory + '/' + value
      : value;
  let path = workspacePath(supplied);
  let file = dialog.files.find((f) => f.path === path);
  // JFileChooser tries each supplied extension for a name with no extension.
  if (workspaceFileExtension(path) === undefined) {
    file =
      dialog.extensions
        .map((ext) => dialog.files.find((f) => f.path === path + '.' + ext))
        .find(Boolean) ?? (dialog.extensions.length ? undefined : file);
    if (file) path = file.path;
  }
  if (
    !file ||
    (dialog.extensions.length && !dialog.extensions.includes(workspaceFileExtension(path) ?? ''))
  )
    throw new StorageError('表示されたファイルと拡張子を選び直してください。', 422);
  const current = workspaceInventory(main).files.find((f) => f.path === path);
  if (!current || current.sha256 !== file.sha256)
    throw new StorageError('選択中にファイルが変更されました。取消して選び直してください。', 409);
  return workspaceURI(path);
}
