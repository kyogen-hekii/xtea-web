import { spawn } from 'node:child_process';
import {
  closeSync,
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { expect, test, vi } from 'vite-plus/test';
import { ProjectStore } from '@xtea/storage';
import { loginOwner } from '../../../tests/fixtures/owner-auth';
import { createApp } from './app';
import { admission, OwnerSessions, ownerAuthRoutes, type AuthEnvironment } from './auth';
import {
  OWNER_STORE_FILE,
  OwnerIdentityCache,
  ownerIdentity,
  recoverOwner,
  setupOwner,
} from './owner-credentials';

const origin = 'http://localhost';
function root() {
  mkdirSync(resolve('.scratch'), { recursive: true });
  return mkdtempSync(join(resolve('.scratch'), 's12-owner-cache-'));
}
const request = (method: string, cookie?: string, body?: unknown) => ({
  method,
  headers: {
    origin,
    ...(cookie ? { cookie } : {}),
    ...(body === undefined ? {} : { 'content-type': 'application/json' }),
  },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

/** Invoke the actual local entrypoint in another process, with secrets only on stdin. */
async function cli(directory: string, action: 'setup' | 'recover', input: string) {
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', resolve('apps/server/src/index.ts'), 'owner', action],
    {
      env: { ...process.env, XTEA_DATA_DIR: directory },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => (output += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (output += chunk));
  const ended = new Promise<number | null>((done, fail) => {
    child.once('error', fail);
    child.once('close', done);
  });
  child.stdin.end(input);
  expect(await ended, output).toBe(0);
  return output;
}

test('many session resolves reuse one validated database open; a changed store is opened once again', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'owner', 'original password');
    let opens = 0;
    const cache = new OwnerIdentityCache(directory, (file) => {
      opens++;
      return new DatabaseSync(file, {
        readOnly: true,
        timeout: 0,
        enableForeignKeyConstraints: true,
      });
    });
    const sessions = new OwnerSessions(directory, { identityCache: cache });
    const token = (await sessions.login('owner', 'original password'))!;
    expect(opens).toBe(1);
    for (let i = 0; i < 1000; i++) expect(sessions.resolve(token)?.id).toBe('owner');
    expect(opens).toBe(1); // Count actual DatabaseSync opens, not elapsed time.
    const file = join(directory, OWNER_STORE_FILE);
    const old = lstatSync(file);
    utimesSync(file, old.atime, new Date(old.mtimeMs + 2000));
    expect(sessions.resolve(token)?.id).toBe('owner');
    expect(opens).toBe(2); // The same credential can be revalidated after a metadata change.
    for (let i = 0; i < 100; i++) expect(sessions.resolve(token)?.id).toBe('owner');
    expect(opens).toBe(2);
    const db = new DatabaseSync(file);
    try {
      // Valid-length tampering with an unchanged generation must still revoke the old session.
      db.exec('UPDATE owner_credentials SET verifier = zeroblob(32)');
    } finally {
      db.close();
    }
    expect(sessions.resolve(token)).toBeUndefined();
    expect(opens).toBe(3);
    expect(sessions.resolve(token)).toBeUndefined();
    expect(opens).toBe(3);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('actual local CLI setup and recovery in another process are observed on the next request', async () => {
  const directory = root();
  try {
    const store = new ProjectStore(directory);
    const project = store.create({ name: 'Existing project' });
    const app = createApp(store, [origin]);
    expect(
      (await (await app.request(origin + '/api/auth/session', request('GET'))).json())
        .authenticated,
    ).toBe(false);
    expect(await cli(directory, 'setup', 'owner\nfirst password\nfirst password\n')).not.toContain(
      'first password',
    );
    const first = await loginOwner(app, 'owner', 'first password');
    const second = await loginOwner(app, 'owner', 'first password');
    expect((await app.request(origin + '/api/projects', request('GET', first.cookie))).status).toBe(
      200,
    );
    expect(
      (await app.request(origin + '/api/projects', request('GET', second.cookie))).status,
    ).toBe(200);
    expect(
      await cli(directory, 'recover', 'replacement password\nreplacement password\n'),
    ).not.toContain('replacement password');
    expect((await app.request(origin + '/api/projects', request('GET', first.cookie))).status).toBe(
      401,
    );
    expect(
      (
        await (
          await app.request(origin + '/api/auth/session', request('GET', second.cookie))
        ).json()
      ).authenticated,
    ).toBe(false);
    expect(
      (
        await app.request(
          origin + '/api/auth/login',
          request('POST', undefined, { id: 'owner', password: 'first password' }),
        )
      ).status,
    ).toBe(401);
    const replacement = await loginOwner(app, 'owner', 'replacement password');
    expect(
      (await app.request(origin + '/api/projects', request('GET', replacement.cookie))).status,
    ).toBe(200);
    expect(store.list().projects.map((item) => item.id)).toEqual([project.id]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('CLI setup after store removal does not revive a warmed session, even with the same owner and password', async () => {
  const directory = root();
  try {
    await cli(directory, 'setup', 'owner\nsame password\nsame password\n');
    expect(ownerIdentity(directory)).toEqual({ id: 'owner', generation: 1 });
    const app = createApp(new ProjectStore(directory), [origin]);
    const old = await loginOwner(app, 'owner', 'same password');
    expect((await app.request(origin + '/api/projects', request('GET', old.cookie))).status).toBe(
      200,
    );
    // No request occurs while the old file is absent: detect the replacement itself.
    rmSync(join(directory, OWNER_STORE_FILE));
    await cli(directory, 'setup', 'owner\nsame password\nsame password\n');
    expect(ownerIdentity(directory)).toEqual({ id: 'owner', generation: 1 });
    expect((await app.request(origin + '/api/projects', request('GET', old.cookie))).status).toBe(
      401,
    );
    expect(
      (await (await app.request(origin + '/api/auth/session', request('GET', old.cookie))).json())
        .authenticated,
    ).toBe(false);
    const replacement = await loginOwner(app, 'owner', 'same password');
    expect(
      (await app.request(origin + '/api/projects', request('GET', replacement.cookie))).status,
    ).toBe(200);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

for (const [kind, sql] of [
  ['schema', 'CREATE VIEW sqliteX_tampered AS SELECT user_id FROM owner_credentials'],
  ['singleton', 'PRAGMA ignore_check_constraints = ON; UPDATE owner_credentials SET singleton = 2'],
  ['verifier', 'UPDATE owner_credentials SET verifier = zeroblob(32)'],
] as const)
  test(`a ${kind} change on disk invalidates the cached session on the next request`, async () => {
    const directory = root();
    try {
      await setupOwner(directory, 'owner', 'original password');
      const app = createApp(new ProjectStore(directory), [origin]);
      const { cookie } = await loginOwner(app, 'owner', 'original password');
      expect((await app.request(origin + '/api/projects', request('GET', cookie))).status).toBe(
        200,
      );
      const file = join(directory, OWNER_STORE_FILE);
      const db = new DatabaseSync(file);
      try {
        db.exec(sql);
      } finally {
        db.close();
      }
      const changed = readFileSync(file);
      expect((await app.request(origin + '/api/projects', request('GET', cookie))).status).toBe(
        401,
      );
      expect(
        (await (await app.request(origin + '/api/auth/session', request('GET', cookie))).json())
          .authenticated,
      ).toBe(false);
      expect(readFileSync(file)).toEqual(changed);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

test('same-size SQLite tampering is caught even if the previous modification time is restored', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'owner', 'original password');
    const file = join(directory, OWNER_STORE_FILE);
    const fixed = new Date('2020-01-02T03:04:05.000Z');
    utimesSync(file, fixed, fixed);
    const sessions = new OwnerSessions(directory);
    const token = (await sessions.login('owner', 'original password'))!;
    expect(sessions.resolve(token)).toBeDefined();
    const before = lstatSync(file, { bigint: true });
    const db = new DatabaseSync(file);
    try {
      db.exec('UPDATE owner_credentials SET verifier = zeroblob(32)');
    } finally {
      db.close();
    }
    utimesSync(file, fixed, fixed);
    const after = lstatSync(file, { bigint: true });
    expect(after.size).toBe(before.size);
    expect(after.mtimeNs).toBe(before.mtimeNs);
    expect(after.ctimeNs).not.toBe(before.ctimeNs);
    expect(sessions.resolve(token)).toBeUndefined();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('WAL-only credential changes invalidate a warmed session before checkpoint', async () => {
  const directory = root();
  let writer: DatabaseSync | undefined;
  try {
    await setupOwner(directory, 'owner', 'original password');
    const file = join(directory, OWNER_STORE_FILE);
    writer = new DatabaseSync(file);
    expect(writer.prepare('PRAGMA journal_mode = WAL').get()?.journal_mode).toBe('wal');
    writer.exec('PRAGMA wal_autocheckpoint = 0');
    const sessions = new OwnerSessions(directory);
    const token = (await sessions.login('owner', 'original password'))!;
    expect(sessions.resolve(token)?.id).toBe('owner');
    const before = lstatSync(file, { bigint: true });
    writer.exec('UPDATE owner_credentials SET verifier = zeroblob(32)');
    expect(existsSync(file + '-wal')).toBe(true);
    expect(lstatSync(file, { bigint: true }).mtimeNs).toBe(before.mtimeNs);
    expect(sessions.resolve(token)).toBeUndefined();
  } finally {
    writer?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('WAL-index content changes force revalidation even though SQLite updates its timestamps on reads', async () => {
  const directory = root();
  let writer: DatabaseSync | undefined;
  try {
    await setupOwner(directory, 'owner', 'original password');
    const file = join(directory, OWNER_STORE_FILE);
    writer = new DatabaseSync(file);
    writer.exec('PRAGMA journal_mode = WAL');
    let opens = 0;
    const cache = new OwnerIdentityCache(directory, (path) => {
      opens++;
      return new DatabaseSync(path, { readOnly: true });
    });
    const sessions = new OwnerSessions(directory, { identityCache: cache });
    const token = (await sessions.login('owner', 'original password'))!;
    expect(sessions.resolve(token)?.id).toBe('owner');
    const count = opens;
    const shm = file + '-shm';
    const size = lstatSync(shm).size;
    const handle = openSync(shm, 'r+');
    try {
      writeSync(handle, Buffer.from([1]), 0, 1, size - 1);
    } finally {
      closeSync(handle);
    }
    expect(sessions.resolve(token)?.id).toBe('owner');
    expect(opens).toBeGreaterThan(count);
    expect(opens - count).toBeLessThanOrEqual(2); // SQLite may repair the index on its first read.
    const settled = opens;
    expect(sessions.resolve(token)?.id).toBe('owner');
    expect(opens).toBe(settled);
  } finally {
    writer?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a newly hard-linked credential file fails closed and its old token cannot revive', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'owner', 'original password');
    const file = join(directory, OWNER_STORE_FILE);
    const alias = join(directory, 'owner-hardlink');
    const sessions = new OwnerSessions(directory);
    const token = (await sessions.login('owner', 'original password'))!;
    expect(sessions.resolve(token)?.id).toBe('owner');
    linkSync(file, alias);
    expect(sessions.resolve(token)).toBeUndefined();
    unlinkSync(alias);
    expect(sessions.resolve(token)).toBeUndefined();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('removal, byte corruption and identical-byte replacement fail closed and never revive an old token', async () => {
  for (const action of ['remove', 'corrupt', 'replace'] as const) {
    const directory = root();
    try {
      await setupOwner(directory, 'owner', 'original password');
      const file = join(directory, OWNER_STORE_FILE);
      const original = readFileSync(file);
      const sessions = new OwnerSessions(directory);
      const token = (await sessions.login('owner', 'original password'))!;
      expect(sessions.resolve(token)?.id).toBe('owner');
      if (action === 'remove') rmSync(file);
      else if (action === 'corrupt') writeFileSync(file, Buffer.alloc(original.length));
      else {
        const replacement = join(directory, 'replacement.sqlite');
        copyFileSync(file, replacement);
        renameSync(replacement, file);
      }
      expect(sessions.resolve(token), action).toBeUndefined();
      if (action !== 'replace') writeFileSync(file, original, { mode: 0o600 });
      expect(sessions.resolve(token), action).toBeUndefined();
      expect(await sessions.login('owner', 'original password'), action).toBeTruthy();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
});

test('a change during cache validation fails closed and never caches an unvalidated snapshot', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'owner', 'original password');
    let interfere = false;
    let changes = 0;
    const cache = new OwnerIdentityCache(directory, (file) => {
      const db = new DatabaseSync(file, { readOnly: true });
      if (interfere) {
        changes++;
        const writer = new DatabaseSync(file);
        try {
          writer.exec('UPDATE owner_credentials SET verifier = randomblob(32)');
        } finally {
          writer.close();
        }
      }
      return db;
    });
    const sessions = new OwnerSessions(directory, { identityCache: cache });
    const token = (await sessions.login('owner', 'original password'))!;
    const file = join(directory, OWNER_STORE_FILE);
    const old = lstatSync(file);
    utimesSync(file, old.atime, new Date(old.mtimeMs + 2000));
    interfere = true;
    expect(sessions.resolve(token)).toBeUndefined();
    expect(changes).toBe(2); // Both bounded validation attempts saw a concurrent change.
    interfere = false;
    expect(sessions.resolve(token)).toBeUndefined();
    expect(await sessions.login('owner', 'original password')).toBeUndefined();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('each API request resolves its cookie at most once, while staged writes still revalidate the principal', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'owner', 'secret password');
    const app = createApp(new ProjectStore(directory), [origin]);
    const resolves = vi.spyOn(OwnerSessions.prototype, 'resolve');
    try {
      const { cookie } = await loginOwner(app, 'owner', 'secret password');
      expect(resolves).toHaveBeenCalledTimes(1);
      for (const path of ['/api/auth/session', '/api/projects']) {
        resolves.mockClear();
        expect((await app.request(origin + path, request('GET', cookie))).status).toBe(200);
        expect(resolves, path).toHaveBeenCalledTimes(1);
      }
      resolves.mockClear();
      const create = await app.request(
        origin + '/api/restores/uploads',
        request('POST', cookie, { size: 2 }),
      );
      expect(create.status).toBe(201);
      expect(resolves).toHaveBeenCalledTimes(1);
      const { id } = await create.json();
      resolves.mockClear();
      expect(
        (await app.request(origin + '/api/restores/uploads/' + id, request('DELETE', cookie, {})))
          .status,
      ).toBe(200);
      expect(resolves).toHaveBeenCalledTimes(1);
      resolves.mockClear();
      expect(
        (
          await app.request(
            origin + '/api/auth/login',
            request('POST', cookie, { id: 'owner', password: 'secret password' }),
          )
        ).status,
      ).toBe(200);
      expect(resolves).toHaveBeenCalledTimes(1); // The newly issued token, never the old cookie too.
    } finally {
      resolves.mockRestore();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('admission resolves after a revocation barrier, so recovery during the wait cannot admit the old owner', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'owner', 'original password');
    let release!: () => void;
    const hold = new Promise<void>((done) => (release = done));
    let revocations = 0;
    const sessions = new OwnerSessions(directory, {
      onRevoke: () => (++revocations === 1 ? hold : undefined),
    });
    const first = (await sessions.login('owner', 'original password'))!;
    const second = (await sessions.login('owner', 'original password'))!;
    const app = new Hono<AuthEnvironment>();
    app.use('/api/*', admission(sessions, [origin]));
    app.route('/', ownerAuthRoutes(sessions, [origin]));
    app.get('/api/private', (c) => c.json({ ok: true }));
    const resolves = vi.spyOn(sessions, 'resolve');
    sessions.logout(first);
    const pending = app.request(origin + '/api/private', request('GET', 'xtea-auth=' + second));
    try {
      await recoverOwner(directory, 'replacement password');
    } finally {
      release();
    }
    expect((await pending).status).toBe(401);
    expect(resolves).toHaveBeenCalledTimes(1);
    expect(revocations).toBe(2);
    resolves.mockRestore();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
