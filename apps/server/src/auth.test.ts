import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { expect, test } from 'vite-plus/test';
import { ProjectStore } from '@xtea/storage';
import { loginOwner, testLogout } from '../../../tests/fixtures/owner-auth';
import { createApp } from './app';
import {
  admission,
  authCookie,
  OwnerSessions,
  ownerAuthRoutes,
  type AuthEnvironment,
} from './auth';
import { OWNER_STORE_FILE, recoverOwner, setupOwner } from './owner-credentials';

function root() {
  mkdirSync(resolve('.scratch'), { recursive: true });
  return mkdtempSync(join(resolve('.scratch'), 's12-auth-'));
}
const origin = 'http://localhost';
const json = (value: unknown, extra: Record<string, string> = {}) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', origin, ...extra },
  body: JSON.stringify(value),
});
const login = (app: ReturnType<typeof createApp>, id: string, password: string) =>
  app.request(origin + '/api/auth/login', json({ id, password }));
const status = (app: ReturnType<typeof createApp>, cookie: string) =>
  app.request(origin + '/api/auth/session', { headers: { cookie, origin } });

test('real owner login creates independent opaque cookies, logout revokes only one, and protected API requires authentication', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'owner', 'secret password');
    const store = new ProjectStore(directory);
    const app = createApp(store, [origin]);
    const first = await login(app, 'owner', 'secret password');
    expect(first.status).toBe(200);
    const set = first.headers.get('set-cookie')!;
    expect(set).toContain('HttpOnly');
    expect(set).toContain('SameSite=Strict');
    expect(set).toContain('Path=/');
    expect(set).not.toContain('Secure');
    expect(set).not.toContain('secret password');
    const statusBody = await first.json();
    if (store.sessionWorkspaceRootsEnabled)
      expect(statusBody.ownerLogoutLifetime).toMatch(/^[a-f0-9]{64}$/);
    expect(statusBody).toEqual({
      ...(store.sessionWorkspaceRootsEnabled && {
        ownerLogoutLifetime: statusBody.ownerLogoutLifetime,
        workspaceLogout: true,
      }),
      authenticated: true,
      user: { id: 'owner', role: 'owner' },
      protection: 'enforced',
    });
    const cookie = set.split(';')[0]!;
    const second = await loginOwner(app, 'owner', 'secret password');
    expect(second.cookie).not.toBe(cookie);
    expect((await (await status(app, cookie)).json()).authenticated).toBe(true);
    expect((await (await status(app, second.cookie)).json()).authenticated).toBe(true);
    expect(
      (await (await status(app, 'xtea-runtime=00000000-0000-4000-8000-000000000000')).json())
        .authenticated,
    ).toBe(false);
    expect((await (await status(app, cookie + '; ' + second.cookie)).json()).authenticated).toBe(
      false,
    );
    const logout = await testLogout(app.request.bind(app), origin, cookie);
    expect(logout.status).toBe(200);
    expect(logout.headers.get('set-cookie')).toContain('Max-Age=0');
    expect((await (await status(app, cookie)).json()).authenticated).toBe(false);
    expect((await (await status(app, second.cookie)).json()).authenticated).toBe(true);
    expect((await app.request(origin + '/api/projects')).status).toBe(401);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('authentication rejects cross-origin, missing origin and malformed input without exposing passwords', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'owner', 'private password');
    const app = createApp(new ProjectStore(directory), [origin]);
    const wrong = await login(app, 'owner', 'wrong password');
    const unknown = await login(app, 'other', 'wrong password');
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(await wrong.text()).toBe(await unknown.text());
    expect(
      (
        await app.request(origin + '/api/auth/login', {
          ...json({ id: 'owner', password: 'private password' }),
          headers: { 'content-type': 'application/json' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          origin + '/api/auth/login',
          json({ id: 'owner', password: 'private password' }, { origin: 'https://evil.example' }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          origin + '/api/auth/login',
          json({ id: 'owner', password: 'private password' }, { 'sec-fetch-site': 'cross-site' }),
        )
      ).status,
    ).toBe(403);
    const bad = await app.request(
      origin + '/api/auth/login',
      json({ id: 'owner', password: 'private password', extra: true }),
    );
    expect(bad.status).toBe(401);
    expect(await bad.text()).not.toContain('private password');
    const authenticated = await loginOwner(app, 'owner', 'private password');
    const deniedLogout = await app.request(origin + '/api/auth/logout', {
      ...json({}, { origin: 'https://evil.example', cookie: authenticated.cookie }),
    });
    expect(deniedLogout.status).toBe(403);
    const missingOrigin = await app.request(origin + '/api/auth/logout', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: authenticated.cookie },
      body: '{}',
    });
    expect(missingOrigin.status).toBe(403);
    expect((await (await status(app, authenticated.cookie)).json()).authenticated).toBe(true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('owner recovery, corrupt credential data and a fresh server invalidate previous sessions', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'owner', 'original password');
    const store = new ProjectStore(directory);
    const app = createApp(store, [origin]);
    const first = await loginOwner(app, 'owner', 'original password');
    await recoverOwner(directory, 'new password');
    expect((await (await status(app, first.cookie)).json()).authenticated).toBe(false);
    expect((await login(app, 'owner', 'original password')).status).toBe(401);
    const next = await loginOwner(app, 'owner', 'new password');
    const restarted = createApp(new ProjectStore(directory), [origin]);
    expect((await (await status(restarted, next.cookie)).json()).authenticated).toBe(false);
    const db = new DatabaseSync(join(directory, OWNER_STORE_FILE));
    db.exec('PRAGMA user_version = 99');
    db.close();
    expect((await (await status(app, next.cookie)).json()).authenticated).toBe(false);
    const broken = await login(app, 'owner', 'new password');
    expect(broken.status).toBe(503);
    expect(await broken.text()).not.toContain('new password');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

for (const [kind, sql] of [
  [
    'trigger',
    `CREATE TRIGGER sqliteX_keep_old AFTER UPDATE ON owner_credentials BEGIN
    UPDATE owner_credentials SET salt = OLD.salt, verifier = OLD.verifier WHERE singleton = OLD.singleton;
  END`,
  ],
  ['singleton', 'PRAGMA ignore_check_constraints = ON; UPDATE owner_credentials SET singleton = 2'],
] as const)
  test(`RV-S12-CP1A-01/02: ${kind} corruption invalidates the current owner session and rejects login`, async () => {
    const directory = root();
    try {
      await setupOwner(directory, 'owner', 'original password');
      const app = createApp(new ProjectStore(directory), [origin]);
      const authenticated = await loginOwner(app, 'owner', 'original password');
      expect((await (await status(app, authenticated.cookie)).json()).authenticated).toBe(true);
      const file = join(directory, OWNER_STORE_FILE);
      const db = new DatabaseSync(file);
      try {
        db.exec(sql);
      } finally {
        db.close();
      }
      const before = readFileSync(file);
      expect((await (await status(app, authenticated.cookie)).json()).authenticated).toBe(false);
      const rejected = await login(app, 'owner', 'original password');
      expect(rejected.status).toBe(503);
      expect(await rejected.text()).not.toContain('original password');
      expect(readFileSync(file)).toEqual(before);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

test('idle and absolute session expiration are enforced with an injected clock', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'owner', 'secret password');
    let now = 1_000_000;
    const service = new OwnerSessions(directory, { now: () => now });
    const idle = (await service.login('owner', 'secret password'))!;
    now += 30 * 60 * 1000 - 1;
    expect(service.resolve(idle)?.id).toBe('owner');
    now += 30 * 60 * 1000;
    expect(service.resolve(idle)).toBeUndefined();
    const absolute = (await service.login('owner', 'secret password'))!;
    const start = now;
    for (let minutes = 20; minutes < 12 * 60; minutes += 20) {
      now = start + minutes * 60 * 1000;
      expect(service.resolve(absolute)?.id).toBe('owner');
    }
    now = start + 12 * 60 * 60 * 1000;
    expect(service.resolve(absolute)).toBeUndefined();
    expect(authCookie('xtea-auth=bad')).toBeUndefined();
    expect(authCookie(`xtea-auth=${absolute}; xtea-auth=${absolute}`)).toBeUndefined();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('concurrent derivations, attempts and session count are bounded without an unbounded queue', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'owner', 'secret password');
    let now = 1_000_000;
    const service = new OwnerSessions(directory, {
      now: () => now,
      maxConcurrent: 1,
      maxAttempts: 3,
      maxSessions: 1,
    });
    const first = service.login('owner', 'secret password');
    await expect(service.login('owner', 'secret password')).rejects.toThrow();
    const token = (await first)!;
    await expect(service.login('owner', 'secret password')).rejects.toThrow();
    expect(service.resolve(token)?.id).toBe('owner');
    service.logout(token);
    expect(await service.login('owner', 'wrong')).toBeUndefined();
    await expect(service.login('owner', 'secret password')).rejects.toThrow();
    now += 60_000;
    expect(await service.login('owner', 'secret password')).toBeTruthy();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('recovery immediately frees session capacity held by revoked generations', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'owner', 'first password');
    const service = new OwnerSessions(directory, { maxSessions: 1 });
    const old = (await service.login('owner', 'first password'))!;
    await recoverOwner(directory, 'new password');
    const next = await service.login('owner', 'new password');
    expect(next).toBeTruthy();
    expect(service.resolve(old)).toBeUndefined();
    expect(service.resolve(next)?.id).toBe('owner');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('auth endpoint returns 429 for concurrent derivation and exhausted attempt budget', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'owner', 'secret password');
    const sessions = new OwnerSessions(directory, { maxConcurrent: 1, maxAttempts: 2 });
    const app = new Hono();
    app.route('/', ownerAuthRoutes(sessions, [origin]));
    const input = json({ id: 'owner', password: 'secret password' });
    const first = app.request(origin + '/api/auth/login', input);
    await new Promise<void>((done) => setImmediate(done));
    expect((await app.request(origin + '/api/auth/login', input)).status).toBe(429);
    expect((await first).status).toBe(200);
    expect(
      (await app.request(origin + '/api/auth/login', json({ id: 'owner', password: 'wrong' })))
        .status,
    ).toBe(401);
    expect((await app.request(origin + '/api/auth/login', input)).status).toBe(429);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('isolated admission denies unknown/protected routes and allows only authenticated same-origin mutations', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'owner', 'secret password');
    const sessions = new OwnerSessions(directory);
    const app = new Hono<AuthEnvironment>();
    app.use('/api/*', admission(sessions, [origin]));
    app.route('/', ownerAuthRoutes(sessions, [origin]));
    let writes = 0;
    app.get('/api/health', (c) => c.json({ ok: true }));
    app.get('/api/private', (c) => c.json({ id: c.get('principal').id }));
    app.post('/api/private', (c) => c.json({ writes: ++writes }));
    expect((await app.request(origin + '/api/health')).status).toBe(200);
    for (const path of [
      '/api/private',
      '/api/projects',
      '/api/projects/p/application',
      '/api/projects/p/assets',
      '/api/restores/uploads',
      '/api/unlisted',
      '/api/auth/unknown',
    ]) {
      const response = await app.request(origin + path, {
        headers: {
          cookie: 'xtea-runtime=00000000-0000-4000-8000-000000000000',
          'x-xtea-tab': 'fake',
          'x-user-id': 'owner',
        },
      });
      expect(response.status).toBe(401);
    }
    expect((await app.request(origin + '/api/projects/p/execute/runs/r')).status).toBe(404);
    expect(
      (await app.request(origin + '/api/private', json({}, { cookie: 'xtea-auth=forged' }))).status,
    ).toBe(401);
    expect(writes).toBe(0);
    const response = await app.request(
      origin + '/api/auth/login',
      json({ id: 'owner', password: 'secret password' }),
    );
    expect(response.status).toBe(200);
    const cookie = response.headers.get('set-cookie')!.split(';')[0]!;
    expect((await app.request(origin + '/api/private', { headers: { cookie } })).status).toBe(403);
    expect(
      (
        await app.request(origin + '/api/auth/session', {
          headers: { cookie, 'sec-fetch-site': 'same-site' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(origin + '/api/private', {
          headers: { cookie, 'sec-fetch-site': 'same-site', 'x-xtea-request': '1' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(origin + '/api/private', {
          headers: { cookie, 'x-xtea-request': '1' },
        })
      ).status,
    ).toBe(200);
    expect(
      (await app.request(origin + '/api/private', { headers: { cookie, origin } })).status,
    ).toBe(200);
    expect(
      (
        await app.request(
          origin + '/api/private',
          json({}, { cookie, origin: 'https://evil.example' }),
        )
      ).status,
    ).toBe(403);
    expect((await app.request(origin + '/api/private', json({}, { cookie }))).status).toBe(200);
    expect(writes).toBe(1);
    expect(
      (await app.request(origin + '/api/unlisted', { headers: { cookie, origin } })).status,
    ).toBe(404);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('rejected cross-origin reads and mutations do not extend the authentication idle deadline', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'owner', 'secret password');
    let now = 1_000_000;
    const sessions = new OwnerSessions(directory, { now: () => now });
    const token = (await sessions.login('owner', 'secret password'))!;
    const app = new Hono<AuthEnvironment>();
    app.use('/api/*', admission(sessions, [origin]));
    app.post('/api/private', (c) => c.json({ ok: true }));
    app.get('/api/private', (c) => c.json({ ok: true }));
    now += 29 * 60 * 1000;
    expect(
      (
        await app.request(origin + '/api/private', {
          headers: { cookie: 'xtea-auth=' + token, 'sec-fetch-site': 'same-site' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          origin + '/api/private',
          json(
            {},
            {
              cookie: 'xtea-auth=' + token,
              origin: 'https://evil.example',
            },
          ),
        )
      ).status,
    ).toBe(403);
    now += 2 * 60 * 1000;
    expect(sessions.resolve(token)).toBeUndefined();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('HTTPS login cookies are Secure while login replies never include secrets', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'owner', 'secret password');
    const app = createApp(new ProjectStore(directory), ['https://localhost']);
    const response = await app.request('https://localhost/api/auth/login', {
      ...json({ id: 'owner', password: 'secret password' }),
      headers: { 'content-type': 'application/json', origin: 'https://localhost' },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toContain('Secure');
    expect(await response.text()).not.toContain('secret password');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
