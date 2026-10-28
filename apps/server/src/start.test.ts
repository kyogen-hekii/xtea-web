import { createServer } from 'node:net';
import { Agent, get } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vite-plus/test';
import { loginServerOwner, testHttpClient } from '../../../tests/fixtures/owner-auth';
import { startServer } from './start';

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
