import * as paths from 'node:path';
import { StorageError } from './errors';

// Self-contained: disposable children embed the identical path decision without
// importing a TS file or resolving a compiled bundle at runtime.
function sqlitePathWith(
  path: string,
  windows: boolean,
  methods: Pick<typeof paths, 'resolve' | 'toNamespacedPath'>,
): string {
  if (!windows || path === ':memory:' || path === '') return path;
  const absolute = methods.resolve(path);
  // Check short and explicitly extended names too: the Windows file APIs and
  // SQLite can select different files for an identical ambiguous spelling.
  for (const component of absolute.split(/[\\/]/)) {
    if (component.replace(/[. ]+$/u, '') !== component)
      throw new Error(
        'SQLite: Windows path component ' +
          JSON.stringify(component) +
          ' has a trailing dot or space. Windows file APIs and SQLite treat these names inconsistently; use an unambiguous component.',
      );
  }
  // SQLite's longest automatic suffix is "-journal" (8 UTF-16 code units).
  if (path.startsWith('\\\\?\\') || absolute.length + 8 < 260) return path;
  return methods.toNamespacedPath(absolute);
}

/** A visible configuration/filename refusal, safe to surface before any I/O. */
export class SQLitePathError extends StorageError {
  constructor(message: string) {
    super(message, 422);
    this.name = 'SQLitePathError';
  }
}

/** Use this same decision for filesystem checks/claims and native SQLite I/O.
 * Ambiguous Windows components are refused before any filesystem/native call.
 * Otherwise short and explicitly extended Windows paths pass through unchanged,
 * only long ordinary paths become extended, and non-Windows behavior is unchanged. */
export function sqlitePath(path: string): string {
  try {
    return sqlitePathWith(path, process.platform === 'win32', paths);
  } catch (error) {
    throw new SQLitePathError(error instanceof Error ? error.message : 'SQLite path is invalid.');
  }
}

/** A named, process-private shared-cache in-memory database. It never names a
 * filesystem path, so the path decision above does not apply; the restricted
 * name keeps the URI safe to embed in a quoted `VACUUM INTO` literal. */
export function sqliteMemoryUri(name: string): string {
  if (!/^[A-Za-z0-9-]{1,128}$/.test(name))
    throw new SQLitePathError('SQLite in-memory database name is invalid.');
  return 'file:' + name + '?mode=memory&cache=shared';
}

/** CommonJS helper source; no runtime dependency on a source/compiled file. */
export function sqlitePathSource(): string {
  return `const sqlitePath = path => (${sqlitePathWith.toString()})(path, process.platform === 'win32', require('node:path'));`;
}
