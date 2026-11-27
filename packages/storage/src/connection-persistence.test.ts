import { afterEach, expect, test, vi } from 'vitest';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { openDatabase } from './sqlite';
import {
  bindPersistentDataScope,
  notePersistentDataChange,
  persistentDataChange,
  registerPersistentDataScope,
  type PersistentDataScope,
} from './connection-persistence';

const roots: string[] = [];
const opened: DatabaseSync[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const db of opened.splice(0)) if (db.isOpen) db.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function file() {
  const root = mkdtempSync(join(tmpdir(), 'xtea-persistence-scopes-'));
  roots.push(root);
  return join(root, 'data.sqlite3');
}
function open(path: string) {
  const db = openDatabase(path);
  opened.push(db);
  return db;
}

test('ProjectStore keeps recovery-capable project opens behind its ownership helper', () => {
  const source = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
  const region = (start: string, end: string) => {
    const first = source.indexOf(start);
    const last = source.indexOf(end, first);
    expect(first).toBeGreaterThanOrEqual(0);
    expect(last).toBeGreaterThan(first);
    return source.slice(first, last);
  };
  const opener = region('  private openProjectDatabase(', '  private invalidatePersistedListings(');
  const borrowed = region(
    '  private bindWorkspaceHostFeedback(',
    '  private recordStatementNotice(',
  );
  expect(opener).toMatch(
    /openDatabase\(file, false, \(db\) => \{\s*bindHostProject\(db, this\.hostAccess, id\);\s*bindPersistentDataScope\(db, scope\);/,
  );
  expect(opener).toContain('registerPersistentDataScope(file, scope)');
  // The switched feedback adapter binds the already borrowed view; it does not open a DB.
  expect(borrowed).toContain('bindHostProject(view, this.hostAccess, project)');
  expect(borrowed).not.toMatch(/\b(?:openDatabase\s*\(|new\s+DatabaseSync\s*\()/);
  expect(source.match(/\bopenDatabase\s*\(/g)).toHaveLength(1);
  expect(source.match(/\bbindHostProject\s*\(/g)).toHaveLength(2);
  expect(source.replace(opener, '').replace(borrowed, '')).not.toMatch(/\bbindHostProject\s*\(/);
});

test('an older helper connection notifies every live store scope, including later registrations', () => {
  const path = file(),
    first: PersistentDataScope = {},
    second: PersistentDataScope = {};
  open(path).close();
  registerPersistentDataScope(path, first);
  const older = open(path);
  notePersistentDataChange(older);
  const old = first.change;
  registerPersistentDataScope(path, second);
  notePersistentDataChange(older);
  expect(first.change).toBeDefined();
  expect(first.change).not.toBe(old);
  expect(second.change).toBe(first.change);
  const newer = open(path);
  notePersistentDataChange(newer);
  const latest = second.change;
  bindPersistentDataScope(older, first);
  expect(first.change).toBe(latest); // Rebinding must not restore the older token.
  expect(persistentDataChange(older, second)).toBe(latest);
});

test('canonical file aliases join the same scope before the opener initializer runs', () => {
  const path = file();
  open(path).close();
  const scope: PersistentDataScope = {};
  registerPersistentDataScope(path, scope);
  const alias =
    process.platform === 'win32' ? path.toUpperCase() : join(dirname(path), 'DATA.sqlite3');
  if (process.platform !== 'win32') symlinkSync(path, alias);
  expect(statSync(alias, { bigint: true }).ino).toBe(statSync(path, { bigint: true }).ino);
  const db = openDatabase(alias, false, (connection) => {
    notePersistentDataChange(connection);
    expect(scope.change).toBeDefined();
  });
  opened.push(db);
  expect(persistentDataChange(db, scope)).toBe(scope.change);
});

for (const replaceFolder of [false, true])
  test(`recreating the ${replaceFolder ? 'folder' : 'file'} at the same path never notifies a live old scope`, () => {
    const path = file(),
      oldScope: PersistentDataScope = {},
      newScope: PersistentDataScope = {};
    open(path).close();
    registerPersistentDataScope(path, oldScope);
    const before = statSync(path, { bigint: true });
    const original = replaceFolder ? dirname(path) : path;
    const displaced = original + '.previous';
    // Keep the old inode allocated until the replacement has a distinct identity.
    renameSync(original, displaced);
    if (replaceFolder) {
      roots.push(displaced);
      mkdirSync(dirname(path));
    }
    const replacement = open(path);
    const after = statSync(path, { bigint: true });
    expect([after.dev, after.ino, after.birthtimeNs]).not.toEqual([
      before.dev,
      before.ino,
      before.birthtimeNs,
    ]);
    notePersistentDataChange(replacement);
    expect(oldScope.change).toBeUndefined();
    registerPersistentDataScope(path, newScope);
    notePersistentDataChange(replacement);
    expect(newScope.change).toBeDefined();
    expect(oldScope.change).toBeUndefined();
  });

test('different files whose canonical paths differ only by case stay isolated', () => {
  const firstPath = file(),
    secondPath = join(dirname(firstPath), 'other.sqlite3');
  open(firstPath).close();
  open(secondPath).close();
  const original = realpathSync.native;
  // Exercise Windows case-sensitive-directory spelling without changing host
  // directory flags or requiring privileges. Both stat identities are real.
  vi.spyOn(realpathSync, 'native').mockImplementation((input) => {
    const path = resolve(String(input));
    if (path === firstPath) return join(dirname(firstPath), 'Case.sqlite3');
    if (path === secondPath) return join(dirname(firstPath), 'case.sqlite3');
    return original(input);
  });
  const first: PersistentDataScope = {},
    second: PersistentDataScope = {};
  registerPersistentDataScope(firstPath, first);
  registerPersistentDataScope(secondPath, second);
  const one = open(firstPath),
    two = open(secondPath);
  notePersistentDataChange(two);
  expect(second.change).toBeDefined();
  expect(first.change).toBeUndefined();
  const token = second.change;
  notePersistentDataChange(one);
  expect(first.change).toBeDefined();
  expect(second.change).toBe(token);
});

test('a missing path is not a registration for an arbitrary future file', () => {
  const path = file(),
    scope: PersistentDataScope = {};
  registerPersistentDataScope(path, scope);
  const db = open(path);
  notePersistentDataChange(db);
  expect(scope.change).toBeUndefined();
  registerPersistentDataScope(path, scope);
  notePersistentDataChange(db);
  expect(scope.change).toBeDefined();
});

test('a private checkpoint copy does not publish into the source project scope', () => {
  const path = file();
  const source = open(path);
  source.exec('CREATE TABLE value (id INTEGER PRIMARY KEY)');
  source.close();
  const scope: PersistentDataScope = {};
  registerPersistentDataScope(path, scope);
  const copy = path + '.copy';
  copyFileSync(path, copy);
  notePersistentDataChange(open(copy));
  expect(scope.change).toBeUndefined();
});
