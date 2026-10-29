import { createServer } from 'node:net';
import { Agent, get } from 'node:http';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vite-plus/test';
import { ProjectStore } from '@xtea/storage';
import { executionFixture } from '../../../tests/fixtures/execution';
import { loginServerOwner, testHttpClient } from '../../../tests/fixtures/owner-auth';
import { createStrongCredential, setupOwner } from './owner-credentials';
import { ProjectUsers } from './project-users';
import { startServer } from './start';
import { runtimeHostStorage } from './runtime-auth';

const unwritableMessage =
  'データフォルダに書き込めないため、利用者ログインは使えません。書き込み権限を直してから、このサーバーを再起動してください。';

test('serves files and API locally, rejects a used port, releases the port on close and reopens saved data', async () => {
  const listener = createServer();
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const address = listener.address();
  if (typeof address !== 'object' || !address) throw new Error('No test port');
  const port = address.port;
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  const root = mkdtempSync(join(tmpdir(), 'xtea-start-test-'));
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>Startup test</title>');
  vi.stubEnv('XTEA_PORT', String(port));
  vi.stubEnv('XTEA_DATA_DIR', join(root, 'projects'));
  const original = startServer({ webRoot: root });
  let client = testHttpClient();
  let second: ReturnType<typeof startServer> | undefined;
  try {
    await original.ready;
    const url = 'http://127.0.0.1:' + port;
    expect(await (await client.request(url)).text()).toContain('Startup test');
    const owner = await loginServerOwner(join(root, 'projects'), url, client.request);
    const created = await client.request(url + '/api/projects', {
      method: 'POST',
      headers: { ...owner.headers, 'content-type': 'application/json' },
      body: JSON.stringify({ name: '再起動の確認' }),
    });
    expect(created.status).toBe(201);
    const { project } = await created.json();
    second = startServer({ webRoot: root });
    await expect(second.ready).rejects.toThrow('使用中');
    await second.close();
    second = undefined;
    // Dispose the client's pooled socket before stopping the server, then use a
    // fresh pool after restart rather than reusing a server-closed connection.
    client.close();
    await original.close();
    second = startServer({ webRoot: root });
    await second.ready;
    client = testHttpClient();
    expect((await client.request(url + '/api/projects', { headers: owner.headers })).status).toBe(
      401,
    ); // Restart invalidates the prior in-memory auth session.
    const reauthenticated = await loginServerOwner(join(root, 'projects'), url, client.request);
    const reopened = await client.request(url + '/api/projects/' + project.id + '/application', {
      headers: reauthenticated.headers,
    });
    expect(reopened.status).toBe(200);
    expect((await reopened.json()).definition.documents[0].name).toBe('再起動の確認');
  } finally {
    client.close();
    await second?.close();
    await original.close();
    vi.unstubAllEnvs();
  }
});

test('an unwritable runtime host path still starts the owner HTTP server', async () => {
  const listener = createServer();
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const address = listener.address();
  if (typeof address !== 'object' || !address) throw new Error('No test port');
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  const root = mkdtempSync(join(tmpdir(), 'xtea-unwritable-host-'));
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>Owner works</title>');
  const data = join(root, 'projects');
  vi.stubEnv('XTEA_PORT', String(address.port));
  vi.stubEnv('XTEA_DATA_DIR', data);
  const original = runtimeHostStorage.open;
  const open = vi.spyOn(runtimeHostStorage, 'open').mockImplementation((path, ...args) => {
    if (String(path).endsWith('.xtea-runtime-host.lock'))
      throw Object.assign(Error('read only'), { code: 'EACCES' });
    return original(path, ...args);
  });
  const started = startServer({ webRoot: root });
  const client = testHttpClient();
  try {
    await started.ready;
    const url = 'http://127.0.0.1:' + address.port;
    const owner = await loginServerOwner(data, url, client.request);
    expect((await client.request(url + '/api/projects', { headers: owner.headers })).status).toBe(
      200,
    );
    const status = await client.request(url + '/api/owner/runtime-host', {
      headers: owner.headers,
    });
    expect(await status.json()).toMatchObject({
      state: 'unavailable',
      message: unwritableMessage,
    });
    // Startup failure is cached, even after write access has been restored.
    open.mockRestore();
    const runtime = await client.request(url + '/api/auth/runtime/login', {
      method: 'POST',
      headers: { origin: url, 'content-type': 'application/json' },
      body: JSON.stringify({
        project: '00000000-0000-4000-8000-000000000001',
        id: 'alice',
        password: 'password',
      }),
    });
    expect(runtime.status).toBe(503);
    expect((await runtime.json()).error).toBe(unwritableMessage);
  } finally {
    client.close();
    await started.close();
    open.mockRestore();
    vi.unstubAllEnvs();
  }
});

(process.platform !== 'win32' && process.getuid?.() === 0 ? test.skip : test)(
  'a genuinely read-only data root still serves owner login while runtime is disabled',
  async () => {
    const listener = createServer();
    await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
    const address = listener.address();
    if (!address || typeof address === 'string') throw Error('No test port');
    await new Promise<void>((resolve) => listener.close(() => resolve()));
    const root = mkdtempSync(join(tmpdir(), 'xtea-readonly-host-'));
    writeFileSync(join(root, 'index.html'), '<!doctype html><title>Owner</title>');
    const data = join(root, 'projects');
    const store = new ProjectStore(data);
    const project = store.create({ name: 'Read-only owner' }).id;
    await setupOwner(data, 'owner', 'owner secret');
    let account = '';
    if (process.platform === 'win32') {
      const identity = spawnSync('whoami.exe', [], { encoding: 'utf8', windowsHide: true });
      if (identity.status !== 0) throw Error('Cannot determine Windows ACL principal');
      account = identity.stdout.trim();
      const acl = spawnSync('icacls.exe', [data, '/deny', `${account}:(WD,AD)`], {
        windowsHide: true,
      });
      if (acl.status !== 0) throw Error('Cannot set temporary read-only ACL');
    } else chmodSync(data, 0o500);
    vi.stubEnv('XTEA_PORT', String(address.port));
    vi.stubEnv('XTEA_DATA_DIR', data);
    let started: ReturnType<typeof startServer> | undefined;
    const client = testHttpClient();
    try {
      started = startServer({ webRoot: root });
      await started.ready;
      const origin = `http://127.0.0.1:${address.port}`;
      const login = await client.request(origin + '/api/auth/login', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'owner', password: 'owner secret' }),
      });
      expect(login.status).toBe(200);
      const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
      expect(
        (await client.request(origin + '/api/projects', { headers: { origin, cookie } })).status,
      ).toBe(200);
      const ownerPost = { origin, cookie, 'content-type': 'application/json' };
      const restore = await client.request(origin + '/api/restores/uploads', {
        method: 'POST',
        headers: ownerPost,
        body: JSON.stringify({ size: 1 }),
      });
      expect(restore.status).toBe(503);
      const asset = await client.request(
        origin + `/api/projects/${project}/assets/portable/transfers`,
        {
          method: 'POST',
          headers: ownerPost,
          body: JSON.stringify({ size: 1, revision: 0, definitionRevision: 0 }),
        },
      );
      expect(asset.status).toBe(503);
      const status = await client.request(origin + '/api/owner/runtime-host', {
        headers: { origin, cookie },
      });
      expect(await status.json()).toMatchObject({
        state: 'unavailable',
        message: unwritableMessage,
      });
      const runtime = await client.request(origin + '/api/auth/runtime/login', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ project, id: 'alice', password: 'private password' }),
      });
      expect(runtime.status).toBe(503);
      expect((await runtime.json()).error).toBe(unwritableMessage);
      expect(
        (
          await client.request(origin + '/api/auth/logout', {
            method: 'POST',
            headers: ownerPost,
            body: '{}',
          })
        ).status,
      ).toBe(200);
    } finally {
      client.close();
      try {
        await started?.close();
      } finally {
        vi.unstubAllEnvs();
        if (process.platform === 'win32') {
          const restored = spawnSync('icacls.exe', [data, '/remove:d', account], {
            windowsHide: true,
          });
          expect(restored.status, 'restore temporary read-only ACL').toBe(0);
        } else chmodSync(data, 0o700);
        rmSync(root, { recursive: true, force: true });
      }
    }
  },
  30000,
);

test('two real HTTP servers keep both owners usable while only the host admits runtime', async () => {
  const listeners = [createServer(), createServer()];
  for (const listener of listeners)
    await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const ports = listeners.map((listener) => {
    const address = listener.address();
    if (!address || typeof address === 'string') throw Error('No test port');
    return address.port;
  });
  for (const listener of listeners)
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  const root = mkdtempSync(join(tmpdir(), 'xtea-two-hosts-'));
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>Owner</title>');
  const data = join(root, 'projects');
  const store = new ProjectStore(data);
  const fixture = executionFixture('TwoHttpHosts');
  const project = store.create({ name: 'Two hosts' }).id;
  store.saveApplication(project, 0, fixture.definition);
  store.applyApplication(project, 1, fixture.document.id);
  new ProjectUsers(data).create(
    project,
    {
      id: 'alice',
      name: 'Alice',
      employeeNumber: '',
      email: '',
      enabled: true,
      validFrom: '2020-01-01T00:00:00.000Z',
      validUntil: null,
      menuGrant: 'ALL',
    },
    await createStrongCredential('private password'),
  );
  vi.stubEnv('XTEA_DATA_DIR', data);
  vi.stubEnv('XTEA_PORT', String(ports[0]));
  const first = startServer({ webRoot: root });
  let second: ReturnType<typeof startServer> | undefined;
  let restarted: ReturnType<typeof startServer> | undefined;
  let client = testHttpClient();
  const origin = (index: number) => 'http://127.0.0.1:' + ports[index];
  const runtime = (index: number) =>
    client.request(origin(index) + '/api/auth/runtime/login', {
      method: 'POST',
      headers: { origin: origin(index), 'content-type': 'application/json' },
      body: JSON.stringify({ project, id: 'alice', password: 'private password' }),
    });
  try {
    await first.ready;
    expect((await runtime(0)).status).toBe(200);
    const owner1 = await loginServerOwner(data, origin(0), client.request);
    vi.stubEnv('XTEA_PORT', String(ports[1]));
    second = startServer({ webRoot: root });
    await second.ready;
    const owner2 = await loginServerOwner(data, origin(1), client.request);
    for (const [index, owner] of [
      [0, owner1],
      [1, owner2],
    ] as const)
      expect(
        (await client.request(origin(index) + '/api/projects', { headers: owner.headers })).status,
      ).toBe(200);
    const hostStatus = await client.request(origin(1) + '/api/owner/runtime-host', {
      headers: owner2.headers,
    });
    expect(hostStatus.status).toBe(200);
    expect(await hostStatus.json()).toMatchObject({
      state: 'unavailable',
      message: expect.stringMatching(new RegExp(`PID ${process.pid}.*再起動`)),
    });
    const denied = await runtime(1);
    expect(denied.status).toBe(503);
    expect((await denied.json()).error).toMatch(new RegExp(`PID ${process.pid}.*起動`));
    client.close();
    await first.close();
    client = testHttpClient();
    expect((await runtime(1)).status).toBe(503);
    client.close();
    await second.close();
    second = undefined;
    restarted = startServer({ webRoot: root });
    await restarted.ready;
    client = testHttpClient();
    expect((await runtime(1)).status).toBe(200);
  } finally {
    client.close();
    await restarted?.close();
    await second?.close();
    await first.close();
    vi.unstubAllEnvs();
  }
}, 30000);

test('keeps idle connections longer than pooling clients so the client closes first', async () => {
  const listener = createServer();
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const address = listener.address();
  if (typeof address !== 'object' || !address) throw new Error('No test port');
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  const root = mkdtempSync(join(tmpdir(), 'xtea-start-test-'));
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>Keep-alive test</title>');
  vi.stubEnv('XTEA_PORT', String(address.port));
  vi.stubEnv('XTEA_DATA_DIR', join(root, 'projects'));
  const started = startServer({ webRoot: root });
  const agent = new Agent({ keepAlive: true });
  try {
    await started.ready;
    const hint = await new Promise<string | string[] | undefined>((resolve, reject) =>
      get({ host: '127.0.0.1', port: address.port, path: '/api/health', agent }, (response) => {
        response.resume();
        response.on('end', () => resolve(response.headers['keep-alive']));
      }).on('error', reject),
    );
    expect(hint).toBe('timeout=600');
  } finally {
    agent.destroy();
    await started.close();
    vi.unstubAllEnvs();
  }
});
