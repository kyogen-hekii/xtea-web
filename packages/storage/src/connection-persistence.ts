import type { DatabaseSync } from 'node:sqlite';
import { realpathSync, statSync } from 'node:fs';
import { resolve, toNamespacedPath } from 'node:path';
import { sqlitePath } from './sqlite-path';

/** Host-only evidence of durable effects outside the caller's commit. Scopes
 * own no handles. The file lookup holds weak scopes, so helper/backup opens can
 * join a live project's scope before recovery without retaining a store. */
export type PersistentDataScope = { change?: object };
const changes = new WeakMap<DatabaseSync, object>();
const scopes = new WeakMap<DatabaseSync, Set<WeakRef<PersistentDataScope>>>();
type FileIdentity = { key: string; identity: string };
type Registration = { ref: WeakRef<PersistentDataScope>; identity: string };
const databaseFiles = new WeakMap<DatabaseSync, FileIdentity>();
const files = new Map<string, Set<Registration>>();
const finalized = new FinalizationRegistry<{
  key: string;
  entry: Registration;
}>(({ key, entry }) => {
  const known = files.get(key);
  known?.delete(entry);
  if (!known?.size) files.delete(key);
});
function fileIdentity(path: string): FileIdentity | undefined {
  try {
    const absolute = sqlitePath(resolve(path));
    const file = realpathSync.native(absolute);
    const stat = statSync(absolute, { bigint: true });
    if (!stat.isFile()) return undefined;
    return {
      // realpath supplies canonical spelling; case folding can merge distinct files.
      key: process.platform === 'win32' ? toNamespacedPath(file) : file,
      identity: [stat.dev, stat.ino, stat.birthtimeNs].join(':'),
    };
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? ''))
      return undefined;
    throw error;
  }
}
export function registerPersistentDataScope(path: string, scope: PersistentDataScope) {
  const file = fileIdentity(path);
  // A missing path has no file generation to own. Creation uses explicit binding.
  if (!file) return;
  const { key, identity } = file;
  const known = files.get(key) ?? new Set<Registration>();
  for (const entry of known) {
    const current = entry.ref.deref();
    if (entry.identity !== identity || !current) {
      known.delete(entry);
      finalized.unregister(entry);
    } else if (current === scope) return;
  }
  const entry = { ref: new WeakRef(scope), identity };
  known.add(entry);
  files.set(key, known);
  finalized.register(scope, { key, entry }, entry);
}
export function bindPersistentDataScope(db: DatabaseSync, scope: PersistentDataScope) {
  const bound = scopes.get(db) ?? new Set<WeakRef<PersistentDataScope>>();
  for (const ref of bound) {
    const current = ref.deref();
    if (current === scope) return;
    if (!current) bound.delete(ref);
  }
  bound.add(new WeakRef(scope));
  scopes.set(db, bound);
  const recovered = changes.get(db);
  if (recovered) scope.change = recovered;
}
/** Called by openDatabase before recovery, including otherwise unscoped helpers. */
export function bindKnownPersistentDataScopes(db: DatabaseSync, path: string) {
  if (path === ':memory:') return;
  const file = fileIdentity(path);
  const opened = databaseFiles.get(db);
  if (!file) return;
  // An older open handle must not attach to a replacement at its former path.
  if (opened && opened.identity !== file.identity) return;
  databaseFiles.set(db, file);
  const known = files.get(file.key);
  if (!known) return;
  for (const entry of known) {
    const scope = entry.ref.deref();
    if (entry.identity === file.identity && scope) bindPersistentDataScope(db, scope);
    else {
      known.delete(entry);
      finalized.unregister(entry);
    }
  }
  if (!known.size) files.delete(file.key);
}
export function persistentDataChange(db: DatabaseSync, scope?: PersistentDataScope) {
  if (scope) return scope.change;
  if (changes.has(db)) return changes.get(db);
  for (const ref of scopes.get(db) ?? []) {
    const scope = ref.deref();
    if (scope) return scope.change;
  }
  return undefined;
}
export function notePersistentDataChange(db: DatabaseSync) {
  const path = db.location();
  if (path) bindKnownPersistentDataScopes(db, path);
  const change = {};
  changes.set(db, change);
  const bound = scopes.get(db);
  for (const ref of bound ?? []) {
    const scope = ref.deref();
    if (scope) scope.change = change;
    else bound?.delete(ref);
  }
}
