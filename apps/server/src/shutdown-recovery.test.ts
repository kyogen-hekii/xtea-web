import { createServer } from 'node:net';
import { request as httpRequest } from 'node:http';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vite-plus/test';
import { ProjectStore } from '@xtea/storage';
import { concurrencyRecoveryFixture } from '../../../tests/fixtures/concurrency-recovery';
import { loginServerOwner, testHttpClient } from '../../../tests/fixtures/owner-auth';
import { startServer } from './start';
import { RuntimeHostLock, RuntimeSessions, runtimeHostStorage } from './runtime-auth';
import { ProjectUsers } from './project-users';
import { createStrongCredential, setupOwner } from './owner-credentials';
import {
  durableWorkspaceImage,
  executionClient,
  workspaceDiscardFixture,
} from '../../../tests/fixtures/workspace-discard';

test('W7 abrupt host termination and cold restart discard only the private workspace', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-w7-crash-'));
  const f = workspaceDiscardFixture();
  const store = new ProjectStore(root);
  const project = store.create({ name: 'W7 crash' }).id;
  store.saveApplication(project, 0, f.definition);
  store.applyApplication(project, 1, f.document.id);
  await setupOwner(root, 'owner', 'owner secret');
  const password = 'crash fixture password';
  new ProjectUsers(root).create(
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
    await createStrongCredential(password),
  );
  const listen = async () => {
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const address = probe.address();
    if (!address || typeof address === 'string') throw Error('No test port');
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', 'tests/fixtures/workspace-discard-host.ts', root, String(address.port)],
      { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true },
    );
    let stderr = '';
    child.stderr.on('data', (data) => {
      stderr += String(data);
    });
    const origin = `http://127.0.0.1:${address.port}`;
    const stop = async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, 'exit');
      expect(child.kill('SIGKILL')).toBe(true);
      await exited;
    };
    try {
      await vi.waitFor(
        async () => {
          if (child.exitCode !== null) throw Error(stderr);
          expect((await fetch(origin + '/api/health')).status).toBe(200);
        },
        { timeout: 15_000, interval: 100 },
      );
    } catch (error) {
      await stop();
      throw Error(stderr || String(error));
    }
    return { origin, stop, pid: child.pid };
  };
  const login = async (origin: string) => {
    const response = await fetch(origin + '/api/auth/runtime/login', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ project, id: 'alice', password }),
    });
    expect(response.status, await response.clone().text()).toBe(200);
    return {
      cookie: response.headers.get('set-cookie')!.split(';')[0]!,
      lifetime: (await response.json()).runtimeLifetime as string,
    };
  };
  const first = await listen();
  let next: Awaited<ReturnType<typeof listen>> | undefined;
  try {
    const url = (origin: string) => `${origin}/api/projects/${project}/execute`;
    const old = await login(first.origin);
    const client = executionClient(url(first.origin), old, fetch);
    expect(await client.start(f.root.id, { BASE: 10, MODE: 'seed' })).toMatchObject({
      status: 'completed',
      commits: 1,
    });
    const waiting = await client.start(f.list.id);
    expect(waiting.status, JSON.stringify(waiting)).toBe('waiting');
    const intent = await (
      await client.call('/session-recovery/intent', 'POST', {
        requestId: randomUUID(),
        functionId: f.root.id,
      })
    ).json();
    expect(intent.processId).toBe(first.pid);
    const image = () => durableWorkspaceImage(root, project, f);
    const committed = image();
    expect(committed.rows).toEqual([
      { ID: 11, NOTE: 'P' },
      { ID: 12, NOTE: 'S' },
    ]);
    expect(committed.audit).toHaveLength(2);
    expect(committed.versions).toHaveLength(2);
    expect(committed.receipts).toHaveLength(2);
    await first.stop();
    next = await listen();
    const replacement = await login(next.origin);
    expect(replacement.lifetime).not.toBe(old.lifetime);
    const fresh = executionClient(url(next.origin), replacement, fetch);
    const ended = await fresh.call('/session-recovery/end', 'POST', {
      attemptId: intent.attemptId,
    });
    expect(await ended.json()).toEqual({ status: 'ended', attemptId: intent.attemptId });
    expect((await executionClient(url(next.origin), old, fetch).reply(waiting)).status).toBe(404);
    expect((await fresh.reply(waiting)).status).toBe(404);
    expect(image()).toEqual(committed);
    // Use the exact same keys: no abandoned private rows block the next writer.
    expect(await fresh.start(f.root.id, { BASE: 10 })).toMatchObject({
      status: 'completed',
      commits: 0,
    });
    expect(image()).toEqual(committed);
  } finally {
    await next?.stop();
    await first.stop();
    rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
}, 60000);

test('RV-O05-03: a delayed real HTTP start body cannot create an owner after shutdown admission closes', async () => {
  const listener = createServer();
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const address = listener.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  const port = address.port;
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  const root = mkdtempSync(join(tmpdir(), 'xtea-shutdown-'));
  writeFileSync(join(root, 'index.html'), '<title>shutdown</title>');
  const projects = join(root, 'projects');
  const store = new ProjectStore(projects);
  const f = concurrencyRecoveryFixture('ShutdownAdmission');
  const ids = ['running', 'delayed'].map((name) => {
    const id = store.create({ name }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    return id;
  });
  vi.stubEnv('XTEA_PORT', String(port));
  vi.stubEnv('XTEA_DATA_DIR', projects);
  const server = startServer({ webRoot: root });
  const client = testHttpClient();
  try {
    await server.ready;
    const origin = `http://127.0.0.1:${port}`;
    const owner = await loginServerOwner(projects, origin, client.request);
    const payload = JSON.stringify({
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: {},
    });
    const running = await (
      await client.request(
        `http://127.0.0.1:${port}/api/projects/${ids[0]}/execute/${f.controller.id}/start`,
        {
          method: 'POST',
          headers: { ...owner.headers, 'content-type': 'application/json' },
          body: payload,
        },
      )
    ).json();
    expect(running.status, running.error).toBe('waiting');
    const admitted = new Promise<void>((resolve) => server.server.once('request', () => resolve()));
    const delayed = httpRequest({
      hostname: '127.0.0.1',
      port,
      path: `/api/projects/${ids[1]}/execute/${f.controller.id}/start`,
      method: 'POST',
      headers: {
        ...owner.headers,
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(payload),
        connection: 'close',
      },
    });
    const response = new Promise<{ status: number; data: string }>((resolve, reject) => {
      delayed.on('error', reject);
      delayed.on('response', (response) => {
        let data = '';
        response.on('data', (chunk) => {
          data += String(chunk);
        });
        response.on('end', () => resolve({ status: response.statusCode!, data }));
      });
    });
    delayed.flushHeaders();
    await admitted;
    client.close(); // The delayed raw request remains open independently of this pool.
    const closed = server.close(); // Snapshot cancellation begins before the delayed body is delivered.
    delayed.end(payload);
    const result = await response;
    await closed;
    expect(result.status, result.data).toBe(503);
    const reopened = new ProjectStore(projects);
    for (let i = 0; i < ids.length; i++) {
      const rows = reopened
        .applicationList(ids[i]!, f.child.id, {}, 'observer')
        .records.map((row) => row.key.ID);
      expect(rows).toEqual(i === 0 ? ['committed'] : []);
      // A new independent connection can write immediately: no retained late owner or SQL lock.
      reopened.writeApplicationRecord(
        ids[i]!,
        f.form.id,
        'create',
        { definitionRevision: 1, values: { ID: 'after-close', LABEL: 'unlocked' } },
        'observer',
      );
    }
  } finally {
    client.close();
    await server.close();
    vi.unstubAllEnvs();
  }
});

test('I05 C3: failed connection drain still closes HTTP/recovery handles without recording a stopped proof', async () => {
  const listener = createServer();
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const address = listener.address();
  if (!address || typeof address === 'string') throw Error('No test port');
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  const root = mkdtempSync(join(tmpdir(), 'xtea-i05-shutdown-'));
  const projects = join(root, 'projects');
  vi.stubEnv('XTEA_PORT', String(address.port));
  vi.stubEnv('XTEA_DATA_DIR', projects);
  const original = ProjectStore.prototype.closeExecutions;
  const drain = vi
    .spyOn(ProjectStore.prototype, 'closeExecutions')
    .mockImplementation(async function (this: ProjectStore) {
      await original.call(this);
      throw Error('injected connection disposal failure');
    });
  const recovery = vi.spyOn(RuntimeSessions.prototype, 'closeRecovery');
  const preparation = vi.spyOn(RuntimeSessions.prototype, 'prepareRecoveryAtStartup');
  const server = startServer({ development: true });
  try {
    await server.ready;
    await preparation.mock.results[0]!.value;
    const holder = preparation.mock.contexts[0] as RuntimeSessions;
    const lock = Reflect.get(holder, 'host') as RuntimeHostLock;
    expect(lock.readRecord()?.state).toBe('admitting');
    await expect(server.close()).rejects.toThrow('Server connection disposal failed');
    expect(server.server.listening).toBe(false);
    expect(recovery).toHaveBeenCalledWith(false);
    const reader = new DatabaseSync(runtimeHostStorage.lockPath(projects), {
      readOnly: true,
      timeout: 0,
    });
    try {
      const record = JSON.parse(
        String(reader.prepare('SELECT payload FROM host_record WHERE singleton=1').get()!.payload),
      );
      expect(record.state).toBe('blocked');
    } finally {
      reader.close();
    }
  } finally {
    drain.mockRestore();
    recovery.mockRestore();
    preparation.mockRestore();
    await server.close();
    vi.unstubAllEnvs();
  }
});
