import {
  closeSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readSync,
  rmSync,
  unlinkSync,
  utimesSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { ProjectStore } from '@xtea/storage';
import { executionFixture } from '../../../tests/fixtures/execution';
import { OwnerSessions } from './auth';
import {
  createStrongCredential,
  OWNER_STORE_FILE,
  OwnerCredentialError,
  OwnerIdentityCache,
  setupOwner,
} from './owner-credentials';
import { ProjectUsers } from './project-users';
import { RuntimeSessions } from './runtime-auth';

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return {
    ...fs,
    readSync: vi.fn(fs.readSync),
    closeSync: vi.fn(fs.closeSync),
    lstatSync: vi.fn(fs.lstatSync),
    fstatSync: vi.fn(fs.fstatSync),
  };
});
const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
afterEach(() => vi.restoreAllMocks());
const temporary = () => Object.assign(Error('injected sharing failure'), { code: 'EBUSY' });
function changed(file: string) {
  const before = lstatSync(file);
  utimesSync(file, before.atime, new Date(before.mtimeMs + 2000));
}

async function fixture(role: 'owner' | 'runtime') {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 'owner-stamp-race-'));
  await setupOwner(root, 'owner', 'owner password');
  const file = join(root, OWNER_STORE_FILE);
  const writer = new DatabaseSync(file);
  writer.exec('PRAGMA journal_mode = WAL');
  const shm = file + '-shm';
  const store = new ProjectStore(root);
  const runtime = new RuntimeSessions(store);
  const hooks: { afterClose?: () => void } = {};
  const open = vi.fn((path: string) => {
    const db = new DatabaseSync(path, { readOnly: true });
    const close = db.close.bind(db);
    db.close = () => {
      close();
      hooks.afterClose?.();
    };
    return db;
  });
  const cache = new OwnerIdentityCache(root, open);
  const ownerRevoke = vi.fn();
  const owners = new OwnerSessions(root, { identityCache: cache, onRevoke: ownerRevoke });
  Reflect.set(runtime, 'owner', cache);
  const f = executionFixture('StampRace');
  const project = store.create({ name: 'Owner stamp validation' }).id;
  store.saveApplication(project, 0, f.definition);
  store.applyApplication(project, 1, f.document.id);
  if (role === 'runtime')
    new ProjectUsers(root).create(
      project,
      {
        id: 'user',
        name: 'User',
        employeeNumber: '',
        email: '',
        enabled: true,
        validFrom: '2020-01-01T00:00:00.000Z',
        validUntil: null,
        menuGrant: 'ALL',
      },
      await createStrongCredential('user password'),
    );
  const login = () =>
    role === 'owner'
      ? owners.login('owner', 'owner password')
      : runtime.login(project, 'user', 'user password');
  const token = (await login())!;
  expect(token).toBeTruthy();
  const current = () => (role === 'owner' ? owners.resolve(token) : runtime.resolve(token));
  const principal = current();
  expect(principal).toBeTruthy();
  open.mockClear();
  const revoke = role === 'owner' ? ownerRevoke : vi.spyOn(store, 'revokeAuthenticatedSession');
  const dispose = async () => {
    hooks.afterClose = undefined;
    vi.mocked(readSync).mockReset().mockImplementation(actual.readSync);
    vi.mocked(closeSync).mockReset().mockImplementation(actual.closeSync);
    vi.mocked(lstatSync).mockReset().mockImplementation(actual.lstatSync);
    vi.mocked(fstatSync).mockReset().mockImplementation(actual.fstatSync);
    await store.closeExecutions();
    runtime.closeRecovery();
    writer.close();
    rmSync(root, { recursive: true, force: true });
  };
  const revoked = async () => {
    expect(current()).toBeUndefined();
    await runtime.waitForRevocations();
    expect(revoke).toHaveBeenCalledTimes(1);
  };
  return {
    file,
    shm,
    writer,
    hooks,
    open,
    cache,
    current,
    principal,
    revoke,
    login,
    dispose,
    revoked,
  };
}

for (const role of ['owner', 'runtime'] as const) {
  test(`${role}: RV08 main-file hard-link observation cannot be erased by a later shared-memory race`, async () => {
    const h = await fixture(role);
    const alias = h.file + '.unsafe-link';
    try {
      linkSync(h.file, alias);
      expect(actual.lstatSync(h.file).nlink).toBe(2);
      const reads = vi.mocked(readSync).mockImplementationOnce((...args) => {
        const count = actual.readSync(...args);
        unlinkSync(alias); // Vulnerable ordering restored safety before the retry.
        changed(h.shm);
        return count;
      });
      reads.mockClear();
      await h.revoked();
      expect(reads).not.toHaveBeenCalled(); // Definite main-file failure precedes sidecar I/O.
      expect(h.open).not.toHaveBeenCalled();
      unlinkSync(alias);
      vi.mocked(readSync).mockReset().mockImplementation(actual.readSync);
      expect(h.cache.current()?.id).toBe('owner');
      expect(h.current()).toBeUndefined();
      expect(await h.login()).toBeTruthy();
    } finally {
      await h.dispose();
    }
  });

  for (const hidden of ['unsafe-path', 'unsafe-fd'] as const)
    test(`${role}: RV08 a ${hidden} observation is checked before a different retryable stamp condition`, async () => {
      const h = await fixture(role);
      const alias = h.shm + '.unsafe-link';
      let linked = false;
      let afterRead = false;
      try {
        vi.mocked(readSync).mockImplementationOnce((...args) => {
          const count = actual.readSync(...args);
          changed(h.shm);
          if (hidden === 'unsafe-fd') {
            linkSync(h.shm, alias);
            linked = true;
          }
          afterRead = true;
          return count;
        });
        vi.mocked(lstatSync).mockImplementation((...args) => {
          if (args[0] === h.shm && afterRead) {
            afterRead = false;
            if (hidden === 'unsafe-fd') return undefined; // Missing path must not mask unsafe fstat.
            linkSync(h.shm, alias);
            linked = true; // Changed safe fstat must not mask unsafe lstat.
          }
          return actual.lstatSync(...args);
        });
        vi.mocked(closeSync).mockImplementation((fd) => {
          actual.closeSync(fd);
          if (linked) {
            unlinkSync(alias);
            linked = false;
          } // Restore before a possible retry.
        });
        await h.revoked();
        expect(linked).toBe(false);
        expect(h.open).not.toHaveBeenCalled();
        afterRead = false;
        expect(h.cache.current()?.id).toBe('owner');
        expect(h.current()).toBeUndefined();
        expect(await h.login()).toBeTruthy();
      } finally {
        await h.dispose();
      }
    });

  for (const at of ['open-fd', 'after-fd', 'after-path'] as const)
    for (const size of [0n, 17n * 1024n * 1024n])
      test(`${role}: RV08 invalid shared-memory size ${size} at ${at} is definite, not a retry`, async () => {
        const h = await fixture(role);
        let afterRead = false;
        let descriptors = 0;
        try {
          vi.mocked(readSync).mockImplementationOnce((...args) => {
            const count = actual.readSync(...args);
            changed(h.shm);
            afterRead = true;
            return count;
          });
          vi.mocked(fstatSync).mockImplementation((...args) => {
            const stat = actual.fstatSync(...args);
            descriptors++;
            if ((at === 'open-fd' && descriptors === 1) || (at === 'after-fd' && descriptors === 2))
              Reflect.set(stat, 'size', size);
            return stat;
          });
          vi.mocked(lstatSync).mockImplementation((...args) => {
            const stat = actual.lstatSync(...args);
            if (at === 'after-path' && args[0] === h.shm && afterRead && stat) {
              afterRead = false;
              Reflect.set(stat, 'size', size);
            }
            return stat;
          });
          await h.revoked();
          expect(h.open).not.toHaveBeenCalled();
          vi.mocked(readSync).mockReset().mockImplementation(actual.readSync);
          vi.mocked(lstatSync).mockImplementation(actual.lstatSync);
          vi.mocked(fstatSync).mockImplementation(actual.fstatSync);
          expect(h.cache.current()?.id).toBe('owner');
          expect(h.current()).toBeUndefined();
          expect(await h.login()).toBeTruthy();
        } finally {
          await h.dispose();
        }
      });

  test(`${role}: a shared-memory stamp race retries once, validates and does not revoke`, async () => {
    const h = await fixture(role);
    try {
      let reads = 0;
      vi.mocked(readSync).mockImplementation((...args) => {
        const count = actual.readSync(...args);
        if (reads++ === 0) changed(h.shm);
        return count;
      });
      expect(h.current()).toEqual(h.principal);
      expect(reads).toBe(2);
      expect(h.revoke).not.toHaveBeenCalled();
    } finally {
      await h.dispose();
    }
  });

  test(`${role}: continuous shared-memory stamp races exhaust three attempts and permanently revoke`, async () => {
    const h = await fixture(role);
    try {
      let reads = 0;
      vi.mocked(readSync).mockImplementation((...args) => {
        const count = actual.readSync(...args);
        changed(h.shm);
        reads++;
        return count;
      });
      await h.revoked();
      expect(reads).toBe(3);
      vi.mocked(readSync).mockImplementation(actual.readSync);
      expect(h.cache.current()?.id).toBe('owner');
      expect(h.current()).toBeUndefined();
      expect(await h.login()).toBeTruthy();
    } finally {
      await h.dispose();
    }
  });

  for (const continuous of [false, true])
    test(`${role}: stamp race after a credential read retries the whole validation, continuous=${continuous}`, async () => {
      const h = await fixture(role);
      try {
        changed(h.file); // Force an actual DB validation instead of the warmed cache.
        let armed = false;
        let closes = 0;
        h.hooks.afterClose = () => {
          if (continuous || closes++ === 0) armed = true;
        };
        vi.mocked(readSync).mockImplementation((...args) => {
          const count = actual.readSync(...args);
          if (armed) {
            armed = false;
            changed(h.shm);
          }
          return count;
        });
        if (continuous) {
          await h.revoked();
          expect(h.open).toHaveBeenCalledTimes(3);
        } else {
          expect(h.current()).toEqual(h.principal);
          expect(h.open).toHaveBeenCalledTimes(2);
          expect(h.revoke).not.toHaveBeenCalled();
        }
      } finally {
        await h.dispose();
      }
    });

  test(`${role}: continuous store-stamp changes with unchanged credentials have a bounded six-read limit`, async () => {
    const h = await fixture(role);
    try {
      changed(h.file);
      h.hooks.afterClose = () => changed(h.file);
      await h.revoked();
      expect(h.open).toHaveBeenCalledTimes(6); // Three whole attempts, main's two snapshots each.
      h.hooks.afterClose = undefined;
      expect(h.cache.current()?.id).toBe('owner');
      expect(h.current()).toBeUndefined();
    } finally {
      await h.dispose();
    }
  });

  for (const cold of [false, true])
    test(`${role}: observed different credentials cannot be erased by restoration, cold cache=${cold}`, async () => {
      const h = await fixture(role);
      try {
        const original = h.writer
          .prepare('SELECT salt, verifier, generation FROM owner_credentials')
          .get()!;
        const inode = lstatSync(h.file, { bigint: true }).ino;
        h.writer.exec(
          'UPDATE owner_credentials SET verifier = randomblob(32), generation = generation + 1',
        );
        if (cold) Reflect.set(h.cache, 'cached', undefined);
        let armed = false;
        h.hooks.afterClose = () => {
          h.hooks.afterClose = undefined;
          h.writer
            .prepare('UPDATE owner_credentials SET salt = ?, verifier = ?, generation = ?')
            .run(original.salt!, original.verifier!, original.generation!);
          armed = true;
        };
        vi.mocked(readSync).mockImplementation((...args) => {
          const count = actual.readSync(...args);
          if (armed) {
            armed = false;
            changed(h.shm);
          }
          return count;
        });
        await h.revoked();
        // No mismatch is retried; a cold cache cannot prove an observed row
        // matches the session either, so it keeps main's fail-closed result.
        expect(h.open).toHaveBeenCalledTimes(1);
        expect(lstatSync(h.file, { bigint: true }).ino).toBe(inode);
        vi.mocked(readSync).mockImplementation(actual.readSync);
        expect(h.cache.current()?.id).toBe('owner');
        expect(h.current()).toBeUndefined();
        expect(await h.login()).toBeTruthy();
      } finally {
        await h.dispose();
      }
    });

  test(`${role}: schema corruption survives a transient close error and same-inode restoration without retry`, async () => {
    const h = await fixture(role);
    try {
      const inode = lstatSync(h.file, { bigint: true }).ino;
      h.writer.exec('PRAGMA user_version = 99');
      h.hooks.afterClose = () => {
        h.hooks.afterClose = undefined;
        h.writer.exec('PRAGMA user_version = 1');
        throw temporary();
      };
      const validation = vi.spyOn(h.cache, 'current');
      await h.revoked();
      expect(h.open).toHaveBeenCalledTimes(1);
      expect(validation.mock.results[0]?.type).toBe('throw');
      const primary = validation.mock.results[0]?.value;
      expect(primary).toBeInstanceOf(OwnerCredentialError);
      expect(primary.code).toBe('corrupt');
      expect(lstatSync(h.file, { bigint: true }).ino).toBe(inode);
      expect(h.cache.current()?.id).toBe('owner');
      expect(h.current()).toBeUndefined();
      expect(await h.login()).toBeTruthy();
    } finally {
      await h.dispose();
    }
  });

  for (const failure of ['open', 'read', 'close'] as const)
    test(`${role}: unknown ${failure} failure is not a stamp race and revokes without retry`, async () => {
      const h = await fixture(role);
      try {
        changed(h.file);
        let reads = 0;
        if (failure === 'open')
          h.open.mockImplementationOnce(() => {
            throw temporary();
          });
        else if (failure === 'read')
          vi.mocked(readSync).mockImplementation(() => {
            reads++;
            throw temporary();
          });
        else
          h.hooks.afterClose = () => {
            throw temporary();
          };
        await h.revoked();
        if (failure === 'read') expect(reads).toBe(1);
        else expect(h.open).toHaveBeenCalledTimes(1);
      } finally {
        await h.dispose();
      }
    });

  for (const stampRace of [false, true])
    test(`${role}: shared-memory ${stampRace ? 'stamp race' : 'short-read corruption'} plus close failure does not retry`, async () => {
      const h = await fixture(role);
      try {
        let reads = 0;
        vi.mocked(readSync).mockImplementation((...args) => {
          reads++;
          if (!stampRace) return 0; // Unchanged stamp: definite short-read corruption, not a race.
          const count = actual.readSync(...args);
          changed(h.shm);
          return count;
        });
        vi.mocked(closeSync).mockImplementation((fd) => {
          actual.closeSync(fd);
          throw temporary();
        });
        const validation = vi.spyOn(h.cache, 'current');
        await h.revoked();
        expect(reads).toBe(1);
        const primary = validation.mock.results[0]?.value;
        if (stampRace) expect(primary.code).toBe('EBUSY'); // Unknown cleanup failure remains fatal.
        else {
          expect(primary).toBeInstanceOf(OwnerCredentialError);
          expect(primary.code).toBe('corrupt');
        }
      } finally {
        await h.dispose();
      }
    });
}
