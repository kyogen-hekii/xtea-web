import { randomUUID } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from 'node:fs';
import type { BigIntStats } from 'node:fs';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
  toNamespacedPath,
} from 'node:path';

// Reserved for propagation from the Playwright controller to its loader and workers.
const runRootVariable = 'XTEA_E2E_RUN_ROOT';
const runOwnerVariable = 'XTEA_E2E_RUN_OWNER_PID';
const generatedName = /^run-(\d{13})-([1-9]\d*)-([a-f\d]{32})$/;
const retentionMs = 6 * 60 * 60 * 1000;
const preserveFile = '.e2e-preserve';
const lockName = '.e2e-prune-lock';

/** The config initializes this once; every browser consumer must use the same absolute path. */
export function e2eDataRoot(env: NodeJS.ProcessEnv = process.env): string {
  const root = env[runRootVariable];
  if (!root || !isAbsolute(root)) throw Error('Playwright E2E data root was not initialized.');
  return root;
}

function plainDirectory(path: string) {
  const stat = lstatSync(path);
  return stat.isDirectory() && !stat.isSymbolicLink();
}

function ensureParent(cwd: string): string {
  const scratch = toNamespacedPath(resolve(cwd, '.scratch'));
  mkdirSync(scratch, { recursive: true });
  if (!plainDirectory(scratch)) throw Error('E2E scratch must be a real directory.');
  const parent = join(scratch, 'e2e-runs');
  mkdirSync(parent, { recursive: true });
  if (!plainDirectory(parent)) throw Error('E2E runs parent must be a real directory.');
  return parent;
}

// Resolve existing aliases, even when the explicitly selected leaf does not yet exist.
function physicalPath(path: string): string {
  let cursor = path;
  const missing: string[] = [];
  for (;;) {
    try {
      return toNamespacedPath(resolve(realpathSync.native(cursor), ...missing));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      try {
        lstatSync(cursor); // A dangling symlink cannot safely be classified.
        throw Error('Cannot resolve explicit E2E data path.');
      } catch (statError) {
        if ((statError as NodeJS.ErrnoException).code !== 'ENOENT') throw statError;
      }
      const parent = dirname(cursor);
      if (parent === cursor) throw Error('Cannot resolve explicit E2E data path.');
      missing.unshift(basename(cursor));
      cursor = parent;
    }
  }
}

type DirectoryIdentity = { dev: bigint; ino: bigint };

function directoryDetails(path: string, readDirectory: (path: string) => BigIntStats) {
  const stat = readDirectory(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Not a real directory.');
  return {
    identity: stat.ino === 0n ? undefined : { dev: stat.dev, ino: stat.ino },
    mtimeMs: Number(stat.mtimeNs) / 1_000_000,
  };
}

function sameIdentity(expected: DirectoryIdentity, actual: DirectoryIdentity | undefined) {
  return actual !== undefined && expected.dev === actual.dev && expected.ino === actual.ino;
}

function definitelyMissing(path: string) {
  try {
    lstatSync(path);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

// A crash may leave this lock: pruning then stops rather than guessing who owns it.
function withPruneLock<T>(
  parent: string,
  action: () => T,
  mayRelease?: () => boolean,
): T | undefined {
  const lock = join(parent, lockName);
  try {
    mkdirSync(lock);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return undefined;
    throw error;
  }
  try {
    return action();
  } finally {
    try {
      if (!mayRelease || mayRelease()) rmdirSync(lock);
    } catch {
      // Never recursively remove or follow a replaced lock or parent.
    }
  }
}

function ownerMayBeAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Permission errors, unsupported probes and other uncertainty keep data, including PID reuse.
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

export interface PruneOptions {
  parent: string;
  current: string;
  now: number;
  isAlive?: (pid: number) => boolean;
  remove?: (path: string) => void;
  warn?: (message: string) => void;
  // Test-only filesystem and race injections around the SQLite-style claim/verify sequence.
  lstatDirectory?: (path: string) => BigIntStats;
  beforeClaim?: (path: string, tombstone: string) => void;
  afterVerification?: (path: string, tombstone: string) => void;
}

/** Sweep only generated direct children; all uncertainty preserves data. */
export function pruneE2eRoots({
  parent,
  current,
  now,
  isAlive = ownerMayBeAlive,
  remove = (path) => rmSync(path, { recursive: true }),
  warn = (message) => console.warn(message),
  lstatDirectory = (path) => lstatSync(path, { bigint: true }),
  beforeClaim,
  afterVerification,
}: PruneOptions): void {
  let parentIdentity: DirectoryIdentity | undefined;
  try {
    parentIdentity = directoryDetails(parent, lstatDirectory).identity;
  } catch {
    return;
  }
  // Without a stable inode, neither a candidate nor the parent can be safely reclaimed.
  if (!parentIdentity) return;
  const expectedParent = parentIdentity;
  const sameParent = () => {
    try {
      return sameIdentity(expectedParent, directoryDetails(parent, lstatDirectory).identity);
    } catch {
      return false;
    }
  };
  withPruneLock(
    parent,
    () => {
      if (!sameParent()) {
        warn('[e2e] Data-root parent changed before the sweep: ' + parent);
        return;
      }
      const candidates = readdirSync(parent).flatMap((name) => {
        const match = generatedName.exec(name);
        if (!match) return [];
        const path = join(parent, name);
        try {
          const details = directoryDetails(path, lstatDirectory);
          return [{ path, started: Number(match[1]), pid: Number(match[2]), ...details }];
        } catch {
          return [];
        }
      });
      candidates.sort((a, b) => b.started - a.started || b.path.localeCompare(a.path));
      for (const candidate of candidates.slice(3)) {
        if (!sameParent()) {
          warn('[e2e] Data-root parent changed during the sweep: ' + parent);
          break;
        }
        if (
          toNamespacedPath(resolve(candidate.path)) === toNamespacedPath(resolve(current)) ||
          now - Math.max(candidate.started, candidate.mtimeMs) <= retentionMs ||
          !candidate.identity ||
          !Number.isSafeInteger(candidate.pid) ||
          isAlive(candidate.pid)
        )
          continue;
        const expected = candidate.identity;
        const matches = (path: string) => {
          const details = directoryDetails(path, lstatDirectory);
          return (
            sameParent() &&
            sameIdentity(expected, details.identity) &&
            definitelyMissing(join(path, preserveFile)) &&
            now - Math.max(candidate.started, details.mtimeMs) > retentionMs &&
            !isAlive(candidate.pid)
          );
        };
        try {
          if (!matches(candidate.path)) continue;
        } catch {
          // Missing or inaccessible candidates are not reclaimed.
          continue;
        }
        // Like SQLite retained copies, the random suffix is outside the candidate pattern.
        // Never rename back: Node cannot atomically rename without clobbering a new path.
        const tombstone = candidate.path + '.xtea-quarantine-' + randomUUID();
        try {
          beforeClaim?.(candidate.path, tombstone);
          if (!sameParent()) throw Error('parent identity changed before claim');
          renameSync(candidate.path, tombstone);
        } catch (error) {
          warn('[e2e] Could not claim run root ' + candidate.path + ': ' + String(error));
          continue;
        }
        try {
          if (!matches(tombstone)) throw Error('identity, age, marker or liveness mismatch');
          afterVerification?.(candidate.path, tombstone);
          if (!matches(tombstone)) throw Error('identity, age, marker or liveness changed');
        } catch (error) {
          warn('[e2e] Run root quarantined at ' + tombstone + ': ' + String(error));
          continue;
        }
        try {
          remove(tombstone);
        } catch (error) {
          // A partially deleted tombstone stays quarantined and is never retried by a later sweep.
          warn('[e2e] Quarantined run cleanup failed at ' + tombstone + ': ' + String(error));
        }
      }
    },
    sameParent,
  );
}

/** Config entry: the first process creates/publishes the root; workers only reuse it. */
export function initializeE2eDataRoot({
  env = process.env,
  cwd = process.cwd(),
  now = Date.now(),
  pid = process.pid,
  parentPid = process.ppid,
}: {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  now?: number;
  pid?: number;
  parentPid?: number;
} = {}): string {
  if (env[runRootVariable] !== undefined) {
    if (env[runOwnerVariable] === String(pid) || env[runOwnerVariable] === String(parentPid))
      return e2eDataRoot(env);
    // An independent Playwright command may be spawned by a test; it is a new invocation.
    delete env[runRootVariable];
    delete env[runOwnerVariable];
  }
  if (env.XTEA_E2E_DATA_DIR !== undefined) {
    if (!env.XTEA_E2E_DATA_DIR) throw Error('XTEA_E2E_DATA_DIR must not be empty.');
    const root = toNamespacedPath(resolve(cwd, env.XTEA_E2E_DATA_DIR));
    const parent = toNamespacedPath(resolve(cwd, '.scratch', 'e2e-runs'));
    // Physical paths also recognize an explicit junction/symlink alias into a generated root.
    const child = relative(physicalPath(parent), physicalPath(root)).split(sep)[0];
    if (child && generatedName.test(process.platform === 'win32' ? child.toLowerCase() : child)) {
      const checkedParent = ensureParent(cwd);
      const pinned = withPruneLock(checkedParent, () => {
        const candidate = join(checkedParent, child);
        mkdirSync(candidate, { recursive: true });
        if (!plainDirectory(candidate))
          throw Error('Explicit E2E run root is not a real directory.');
        try {
          writeFileSync(join(candidate, preserveFile), '', { flag: 'wx' });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
        return true;
      });
      if (!pinned) throw Error('E2E pruning lock is busy; cannot safely pin the explicit root.');
    }
    env[runRootVariable] = root;
    env[runOwnerVariable] = String(pid);
    return e2eDataRoot(env);
  }
  const parent = ensureParent(cwd);
  const name = `run-${String(now).padStart(13, '0')}-${pid}-${randomUUID().replaceAll('-', '')}`;
  if (!generatedName.test(name)) throw Error('Invalid generated E2E run name.');
  const root = join(parent, name);
  mkdirSync(root); // Exclusive creation: collision must fail rather than reuse data.
  env[runRootVariable] = root;
  env[runOwnerVariable] = String(pid);
  pruneE2eRoots({ parent, current: root, now });
  return e2eDataRoot(env);
}
