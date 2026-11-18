import { afterEach, expect, test } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { newDocument } from '@xtea/model';
import { startHostHttp } from '../../../tests/fixtures/host-http-fixture';
import { httpRequest } from './host-http';
import { retryHttpRequest, type HttpFailure } from './host-http-retry';
import { isTerminalHostError } from './errors';
import { HostAccessPolicy, bindHostProject, guardHostAccess, hostOperation } from './host-access';
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'http-retry-'));
  const server = await startHostHttp(root);
  cleanup.push(async () => {
    await server.stop();
    rmSync(root, { recursive: true, force: true });
  });
  const origins: string[] = [];
  const authorize = (origin: string) => {
    origins.push(origin);
    return [server.origin];
  };
  return { root, server, origins, authorize };
}
for (const kind of [
  'io',
  'interrupted',
  'unknown-host',
  'connect',
  'tls',
  'protocol',
  'response',
  'safety',
] as const) {
  test(`HttpClient 4.1.2 retry rule: ${kind}, entity/sent and execution-count boundaries`, () => {
    for (const entity of [false, true])
      for (const sent of [false, true])
        for (const count of [1, 2, 3, 4])
          expect(retryHttpRequest({ kind, sent }, entity, count)).toBe(
            kind === 'io' && count <= 3 && (!entity || !sent),
          );
  });
}
test.each([false, true])('real broken response before headers: entity=%s', async (post) => {
  const f = await fixture();
  expect(() => httpRequest({ uri: f.server.origin + '/broken' }, post, f.authorize)).toThrow(
    'HTTP transport failed',
  );
  expect(f.server.read()).toHaveLength(post ? 1 : 4);
  expect(f.origins).toHaveLength(post ? 1 : 4);
  expect(f.server.read().every((r) => r.method === (post ? 'POST' : 'GET') && r.body === '')).toBe(
    true,
  );
});
test('retry rechecks the real owner policy and stops at revocation before the next effect', async () => {
  const f = await fixture();
  const policy = new HostAccessPolicy(f.root),
    db = new DatabaseSync(':memory:');
  try {
    bindHostProject(db, policy, 'project');
    policy.write(
      'project',
      0,
      { programs: [], folders: [], destinations: [f.server.origin] },
      'owner',
    );
    let guards = 0;
    guardHostAccess(db, () => {
      // Initial host admission, first HTTP attempt, then the first retry.
      if (++guards === 3)
        policy.write('project', 1, { programs: [], folders: [], destinations: [] }, 'owner');
    });
    expect(
      hostOperation(
        db,
        newDocument('runtime', 'Retry', 'Retry'),
        'runtime:alice',
        'requestWebService',
        [f.server.origin + '/broken'],
      ),
    ).toBeNull();
    expect(f.server.read()).toHaveLength(1);
    expect(policy.history('project')).toContainEqual(
      expect.objectContaining({ allowed: 0, result: expect.stringContaining('not allowlisted') }),
    );
  } finally {
    db.close();
  }
});
test('each retry resolves anew and refuses changed ungranted internal addresses before connecting', async () => {
  const f = await fixture();
  const origin = 'http://allowed.test:' + f.server.port;
  let lookups = 0;
  expect(() =>
    httpRequest(
      { uri: origin + '/broken' },
      false,
      () => [origin, f.server.origin],
      () => [{ address: ++lookups === 1 ? '127.0.0.1' : '10.1.2.3' }],
    ),
  ).toThrow('internal and not explicitly allowlisted');
  expect(lookups).toBe(2);
  expect(f.server.read()).toHaveLength(1);
});
test.each([302, 307])(
  'redirect %s starts a fresh request-kind-aware retry loop',
  async (status) => {
    const f = await fixture();
    expect(() =>
      httpRequest(
        {
          uri: f.server.origin + '/redirect?status=' + status + '&to=%2Fbroken',
          parameters: [['q', 'value']],
        },
        true,
        f.authorize,
      ),
    ).toThrow('HTTP transport failed');
    const requests = f.server.read();
    expect(requests.map((r) => r.method)).toEqual(
      status === 302 ? ['POST', 'GET', 'GET', 'GET', 'GET'] : ['POST', 'POST'],
    );
    expect(requests[0]!.body).toBe('q=value');
    expect(
      requests
        .slice(1)
        .every((r) => r.url === '/broken' && r.body === (status === 302 ? '' : 'q=value')),
    ).toBe(true);
  },
);
test('connect, DNS, protocol and response-body failures never enter the retry loop; recovery retries only request execution', async () => {
  const root = mkdtempSync(join(tmpdir(), 'http-retry-lifecycle-'));
  const output = join(root, 'requests.json');
  const child = spawn(process.execPath, [resolve('tests/fixtures/host-http-retry.mjs'), output], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const [bytes] = await once(child.stdout, 'data');
  const port = Number(String(bytes).trim());
  expect(Number.isInteger(port) && port > 0).toBe(true);
  const origin = `http://127.0.0.1:${port}`;
  const read = () =>
    JSON.parse(readFileSync(output, 'utf8')) as { method: string; url: string; body: string }[];
  let attempts = 0;
  const authorize = () => {
    attempts++;
    return [origin];
  };
  try {
    expect(httpRequest({ uri: origin + '/recover' }, false, authorize)).toBe('complete response');
    expect(attempts).toBe(3);
    expect(read().filter((r) => r.url === '/recover')).toHaveLength(3);
    for (const path of ['/truncated', '/malformed']) {
      attempts = 0;
      let failure: unknown;
      try {
        httpRequest({ uri: origin + path }, false, authorize);
      } catch (error) {
        failure = error;
      }
      expect(failure).toMatchObject({ message: expect.stringContaining('HTTP transport failed') });
      expect(isTerminalHostError(failure)).toBe(false); // Protocol/network, not a Web quota.
      expect(attempts).toBe(1);
      expect(read().filter((r) => r.url === path)).toHaveLength(1);
    }
    for (const path of ['/headers?bytes=15000', '/header-count?count=800']) {
      attempts = 0;
      expect(httpRequest({ uri: origin + path }, false, authorize)).toBe('small body');
      expect(attempts).toBe(1);
    }
  } finally {
    const closed = once(child, 'close');
    child.kill();
    await closed;
    rmSync(root, { recursive: true, force: true });
  }
  attempts = 0;
  expect(() => httpRequest({ uri: origin }, false, authorize)).toThrow('HTTP transport failed');
  expect(attempts).toBe(1); // Former fixture listener is closed: ConnectException.
  attempts = 0;
  expect(() =>
    httpRequest(
      { uri: 'http://not-found.invalid/' },
      false,
      () => {
        attempts++;
        return ['http://not-found.invalid'];
      },
      () => {
        throw Object.assign(Error('unknown host'), { code: 'ENOTFOUND' });
      },
    ),
  ).toThrow('unknown host');
  expect(attempts).toBe(1);
});
// Compile-time guard: no failure category silently falls through as retryable.
const failure: HttpFailure = { kind: 'safety', sent: false };
test('local validation is not transport I/O', () =>
  expect(retryHttpRequest(failure, false, 1)).toBe(false));
