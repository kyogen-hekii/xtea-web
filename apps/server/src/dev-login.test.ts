import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { expect, test, vi } from 'vite-plus/test';
import { ProjectStore } from '@xtea/storage';
import { executionFixture } from '../../../tests/fixtures/execution';
import { createApp } from './app';
import { OwnerIdentityCache, OWNER_STORE_FILE } from './owner-credentials';
import { startServer } from './start';

const origin = 'http://localhost';
function root() {
  mkdirSync(resolve('.scratch'), { recursive: true });
  return mkdtempSync(join(resolve('.scratch'), 's12-dev-login-'));
}
const json = (method: string, body: unknown = {}) => ({
  method,
  headers: { origin, 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
const statusOf = async (app: ReturnType<typeof createApp>, path: string, init: RequestInit) =>
  (await app.request(path, init)).status;

for (const existingStore of [false, true])
  test(`dev bypass neither reads nor writes an ${existingStore ? 'existing corrupt' : 'absent'} owner store`, async () => {
    const directory = root();
    const file = join(directory, OWNER_STORE_FILE);
    const sentinel = Buffer.from('invalid owner store');
    if (existingStore) writeFileSync(file, sentinel);
    const readOwner = vi.spyOn(OwnerIdentityCache.prototype, 'current');
    try {
      const store = new ProjectStore(directory);
      const projects = origin + '/api/projects';
      const session = origin + '/api/auth/session';
      const app = createApp(store, [origin], { devSkipLogin: true });
      const status = await app.request(session, { headers: { origin } });
      expect(await status.json()).toEqual({
        authenticated: true,
        user: { id: 'dev-owner', role: 'owner' },
        protection: 'development',
        devSkipLogin: true,
      });
      expect((await app.request(projects, { headers: { origin } })).status).toBe(200);
      expect((await app.request(projects, json('POST', { name: 'Development' }))).status).toBe(201);
      const upload = await app.request(origin + '/api/restores/uploads', json('POST', { size: 1 }));
      expect(upload.status).toBe(201);
      const uploadPath = origin + '/api/restores/uploads/' + (await upload.json()).id;
      expect(await statusOf(app, uploadPath, json('PUT', { offset: 0, base64: 'eA==' }))).toBe(200);
      expect((await app.request(uploadPath, json('DELETE'))).status).toBe(200);
      const login = origin + '/api/auth/login';
      expect((await app.request(login, json('POST'))).status).toBe(200);
      expect((await app.request(login, { ...json('POST'), body: '{' })).status).toBe(400);
      expect((await app.request(login, json('POST', { large: 'x'.repeat(4096) }))).status).toBe(
        413,
      );
      const logout = await app.request(origin + '/api/auth/logout', json('POST'));
      expect((await logout.json()).devSkipLogin).toBe(true);
      expect(logout.headers.get('set-cookie')).toBeNull();
      expect((await app.request(projects, { headers: { origin } })).status).toBe(200);
      expect(readOwner).not.toHaveBeenCalled();
      if (existingStore) expect(readFileSync(file)).toEqual(sentinel);
      else expect(existsSync(file)).toBe(false);
    } finally {
      readOwner.mockRestore();
      rmSync(directory, { recursive: true, force: true });
    }
  });

test('dev owner still requires same-origin proof for reads and mutations', async () => {
  const directory = root();
  try {
    const store = new ProjectStore(directory);
    const app = createApp(store, [origin], { devSkipLogin: true });
    const projects = origin + '/api/projects';
    const blocked: Record<string, string>[] = [
      {},
      { 'sec-fetch-site': 'same-site' },
      { origin, 'sec-fetch-site': 'same-site', 'x-xtea-request': '1' },
      { 'sec-fetch-site': 'cross-site', 'x-xtea-request': '1' },
      { origin: 'http://evil.example' },
    ];
    for (const headers of blocked) {
      const response = await app.request(projects, { headers });
      expect(response.status).toBe(403);
      expect(response.headers.get('set-cookie')).toBeNull();
    }
    for (const headers of [
      { origin },
      { 'x-xtea-request': '1' },
      { 'sec-fetch-site': 'same-origin' },
    ] as Record<string, string>[])
      expect(await statusOf(app, projects, { headers })).toBe(200);
    for (const headers of [
      { 'content-type': 'application/json' },
      { origin: 'http://evil.example', 'content-type': 'application/json' },
      { origin, 'sec-fetch-site': 'same-site', 'content-type': 'application/json' },
    ] as Record<string, string>[])
      expect(await statusOf(app, projects, { ...json('POST', { name: 'Blocked' }), headers })).toBe(
        403,
      );
    expect(store.list().projects).toEqual([]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('dev retained runs still bind to the synthetic owner, runtime cookie and tab', async () => {
  const directory = root();
  const store = new ProjectStore(directory);
  try {
    const f = executionFixture('DevOwnership');
    const id = store.create({ name: 'Dev runtime' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const app = createApp(store, [origin], { devSkipLogin: true });
    const tab = randomUUID();
    const runtime = 'xtea-runtime=' + randomUUID();
    const headers = {
      origin,
      cookie: runtime,
      'x-xtea-tab': tab,
      'content-type': 'application/json',
    };
    const base = `/api/projects/${id}/execute`;
    const started = await app.request(origin + base + '/' + f.root.id + '/start', {
      method: 'POST',
      headers,
      body: JSON.stringify({ requestId: randomUUID(), definitionRevision: 1, parameters: {} }),
    });
    expect(started.status).toBe(200);
    const state = await started.json();
    expect(state.status).toBe('waiting');
    const path = origin + base + '/runs/' + state.id;
    expect((await app.request(path, { headers })).status).toBe(200);
    for (const other of [
      { ...headers, 'x-xtea-tab': randomUUID() },
      { ...headers, cookie: 'xtea-runtime=' + randomUUID() },
    ])
      expect(await statusOf(app, path, { headers: other })).toBe(404);
    const otherServer = createApp(store, [origin], { devSkipLogin: true });
    expect((await otherServer.request(path, { headers })).status).toBe(404);
    expect((await app.request(path, { method: 'DELETE', headers, body: '{}' })).status).toBe(200);
  } finally {
    await store.closeExecutions();
    rmSync(directory, { recursive: true, force: true });
  }
});

for (const mode of ['flag', 'environment', 'off', 'invalid'] as const)
  test(`local startup ${mode} ${mode === 'off' || mode === 'invalid' ? 'does not skip' : 'skips'} login`, async () => {
    const directory = root();
    const listener = createServer();
    await new Promise<void>((done) => listener.listen(0, '127.0.0.1', done));
    const address = listener.address();
    if (!address || typeof address === 'string') throw Error('No test port');
    await new Promise<void>((done) => listener.close(() => done()));
    vi.stubEnv('XTEA_PORT', String(address.port));
    vi.stubEnv('XTEA_DATA_DIR', directory);
    vi.stubEnv(
      'XTEA_DEV_SKIP_LOGIN',
      mode === 'environment' ? '1' : mode === 'off' ? undefined : 'true',
    );
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const server = startServer({ development: true, devSkipLogin: mode === 'flag' });
    try {
      await server.ready;
      const url = `http://127.0.0.1:${address.port}`;
      const response = await fetch(url + '/api/projects', { headers: { origin: url } });
      const enabled = mode === 'flag' || mode === 'environment';
      expect(response.status).toBe(enabled ? 200 : 401);
      const status = await (
        await fetch(url + '/api/auth/session', { headers: { origin: url } })
      ).json();
      expect(status.authenticated).toBe(enabled);
      if (enabled) {
        expect(status.devSkipLogin).toBe(true);
        expect(warning).toHaveBeenCalledWith(expect.stringContaining('ログインを省略'));
      } else expect(warning).not.toHaveBeenCalled();
      expect(existsSync(join(directory, OWNER_STORE_FILE))).toBe(false);
    } finally {
      await server.close();
      warning.mockRestore();
      vi.unstubAllEnvs();
      rmSync(directory, { recursive: true, force: true });
    }
  });

test('non-loopback listen configurations fail before any store is created', () => {
  const directory = root();
  const path = join(directory, 'not-created');
  vi.stubEnv('XTEA_DATA_DIR', path);
  vi.stubEnv('XTEA_DEV_SKIP_LOGIN', '0');
  try {
    expect(() => startServer({ devSkipLogin: true, hostname: '0.0.0.0' })).toThrow('ループバック');
    vi.stubEnv('XTEA_DEV_SKIP_LOGIN', '1');
    expect(() => startServer({ hostname: '::' })).toThrow('ループバック');
    expect(existsSync(path)).toBe(false);
  } finally {
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  }
});
