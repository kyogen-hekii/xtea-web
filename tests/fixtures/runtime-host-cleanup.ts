import { rmSync as remove, type PathLike } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, vi } from 'vitest';
import { RuntimeHostLock, RuntimeSessions } from '../../apps/server/src/runtime-auth';

/** Unit fixtures own their temporary stores but usually have no HTTP server
 * close hook. Release acquired host locks immediately before deleting that
 * fixture root; this does not change production lifetime or locking. */
export function runtimeRootRemover(): typeof remove {
  const acquired = new Map<string, Set<RuntimeSessions>>();
  const prepare = RuntimeSessions.prototype.prepareRecoveryAtStartup;
  beforeEach(() => {
    // Production's two-second quarantine delay is exercised separately; unit
    // fixtures use the same two-interval protocol with a shorter clock.
    vi.spyOn(RuntimeHostLock, 'checkIntervalMs').mockReturnValue(20);
    vi.spyOn(RuntimeSessions.prototype, 'prepareRecoveryAtStartup').mockImplementation(function (
      this: RuntimeSessions,
    ) {
      const store = Reflect.get(this, 'store') as { root: string };
      const key = resolve(store.root);
      const sessions = acquired.get(key) ?? new Set<RuntimeSessions>();
      sessions.add(this);
      acquired.set(key, sessions);
      return prepare.call(this);
    });
  });
  return (path: PathLike, options?: Parameters<typeof remove>[1]) => {
    if (typeof path === 'string') {
      const key = resolve(path);
      for (const session of acquired.get(key) ?? []) session.closeRecovery();
      acquired.delete(key);
    }
    remove(path, options);
  };
}
