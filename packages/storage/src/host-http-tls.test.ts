import { afterEach, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { httpRequest } from './host-http';
import { startHostHttps } from '../../../tests/fixtures/host-https-fixture';

const trust = vi.hoisted(() => ({ ca: undefined as string | undefined }));
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    // Only add a test-local trust anchor to the real isolated transport child.
    // No TLS/identity checks, DNS resolution or connection behavior is mocked.
    spawnSync: (
      file: string,
      args: string[],
      options: import('node:child_process').SpawnSyncOptionsWithStringEncoding,
    ) =>
      actual.spawnSync(file, args, {
        ...options,
        env: { ...options.env, ...(trust.ca ? { NODE_EXTRA_CA_CERTS: trust.ca } : {}) },
      }),
  };
});
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  trust.ca = undefined;
  for (const close of cleanup.splice(0)) await close();
});
async function fixture(literalIdentity: 'mapped' | 'ipv4' = 'mapped') {
  const root = mkdtempSync(join(tmpdir(), 'xtea-https-identity-'));
  const server = await startHostHttps(root, literalIdentity);
  trust.ca = server.ca;
  cleanup.push(async () => {
    await server.stop();
    rmSync(root, { recursive: true, force: true });
  });
  const first = `https://first.test:${server.port}`,
    second = `https://second.test:${server.port}`,
    mapped = `https://[::ffff:7f00:1]:${server.port}`,
    wrong = `https://wrong.test:${server.port}`;
  const authorized: string[] = [];
  const authorize =
    (grants = [first, second, mapped, wrong, server.origin]) =>
    (origin: string) => {
      authorized.push(origin);
      if (!grants.includes(origin)) throw Error('Origin not allowlisted.');
      return grants;
    };
  return { server, first, second, mapped, wrong, authorize, authorized };
}

test.each([false, true])(
  'RV05 HTTPS DNS identity uses SNI, one pinned lookup and original Host; POST=%s',
  async (post) => {
    const f = await fixture();
    let lookups = 0;
    const response = JSON.parse(
      httpRequest(
        { uri: f.first + '/echo', parameters: [['q', 'value']] },
        post,
        f.authorize(),
        (hostname) => {
          expect(hostname).toBe('first.test');
          // A second lookup would return an ungranted different address.
          return [{ address: ++lookups === 1 ? '::ffff:127.0.0.1' : '10.1.2.3' }];
        },
      ),
    );
    expect(lookups).toBe(1);
    expect(response).toMatchObject({
      method: post ? 'POST' : 'GET',
      body: post ? 'q=value' : '',
      headers: { host: `first.test:${f.server.port}` },
      servername: 'first.test',
      localAddress: '127.0.0.1',
    });
    expect(f.server.read().sni).toEqual(['first.test']);
    expect(f.server.read().requests).toHaveLength(1);
  },
);

test('RV05 HTTPS refuses a trusted certificate with the wrong DNS SAN before sending HTTP', async () => {
  const f = await fixture();
  expect(() =>
    httpRequest({ uri: f.wrong + '/secret' }, false, f.authorize(), () => [
      { address: '127.0.0.1' },
    ]),
  ).toThrow('HTTP transport failed');
  expect(f.server.read()).toEqual({ sni: ['wrong.test'], requests: [] });
});

test('RV05 HTTPS still validates the certificate trust chain', async () => {
  const f = await fixture();
  trust.ca = undefined;
  expect(() =>
    httpRequest({ uri: f.first + '/secret' }, false, f.authorize(), () => [
      { address: '127.0.0.1' },
    ]),
  ).toThrow('HTTP transport failed');
  expect(f.server.read()).toEqual({ sni: ['first.test'], requests: [] });
});

test.each(['::ffff:127.0.0.1', '::ffff:7f00:1'])(
  'RV05 HTTPS literal %s verifies its mapped IPv6 SAN, not the IPv4 connection identity',
  async (literal) => {
    const f = await fixture();
    const response = JSON.parse(
      httpRequest(
        { uri: `https://[${literal}]:${f.server.port}/echo` },
        false,
        f.authorize([f.mapped]),
        () => {
          throw Error('No DNS for an IP literal.');
        },
      ),
    );
    expect(response).toMatchObject({
      headers: { host: `[::ffff:7f00:1]:${f.server.port}` },
      servername: false,
      localAddress: '127.0.0.1',
    });
    expect(f.server.read().sni).toEqual([]);
    // Same connection address and trusted certificate, but IPv4 is NOT its SAN.
    expect(() => httpRequest({ uri: f.server.origin + '/secret' }, false, f.authorize())).toThrow(
      'HTTP transport failed',
    );
    expect(f.server.read().requests).toHaveLength(1);
  },
);

test('RV05 HTTPS IPv4 verifies its own SAN but cannot authenticate a requested mapped IPv6 identity', async () => {
  const f = await fixture('ipv4');
  const response = JSON.parse(
    httpRequest({ uri: f.server.origin + '/echo' }, false, f.authorize()),
  );
  expect(response).toMatchObject({
    headers: { host: `127.0.0.1:${f.server.port}` },
    servername: false,
    localAddress: '127.0.0.1',
  });
  expect(() => httpRequest({ uri: f.mapped + '/secret' }, false, f.authorize())).toThrow(
    'HTTP transport failed',
  );
  expect(f.server.read().sni).toEqual([]);
  expect(f.server.read().requests).toHaveLength(1);
});

test.each([false, true])(
  'RV05 HTTPS redirects reauthorize and select DNS/SNI then mapped-IP identities on every hop; POST=%s',
  async (post) => {
    const f = await fixture();
    const end = f.mapped + '/echo';
    const middle = f.second + '/redirect?status=307&to=' + encodeURIComponent(end);
    const start = f.first + '/redirect?status=307&to=' + encodeURIComponent(middle);
    const lookups: string[] = [];
    const response = JSON.parse(
      httpRequest({ uri: start, parameters: [['q', 'value']] }, post, f.authorize(), (host) => {
        lookups.push(host);
        return [{ address: '127.0.0.1' }];
      }),
    );
    expect(response).toMatchObject({
      method: post ? 'POST' : 'GET',
      body: post ? 'q=value' : '',
      servername: false,
    });
    expect(f.authorized).toEqual([f.first, f.second, f.mapped]);
    expect(lookups).toEqual(['first.test', 'second.test']);
    const events = f.server.read();
    expect(events.sni).toEqual(['first.test', 'second.test']);
    expect(events.requests.map((request) => request.headers.host)).toEqual([
      `first.test:${f.server.port}`,
      `second.test:${f.server.port}`,
      `[::ffff:7f00:1]:${f.server.port}`,
    ]);
    expect(events.requests.map((request) => request.servername)).toEqual([
      'first.test',
      'second.test',
      false,
    ]);
    expect(events.requests.every((request) => request.localAddress === '127.0.0.1')).toBe(true);
  },
);

test('RV05 HTTPS redirects reject a wrong next-hop certificate before forwarding its request', async () => {
  const f = await fixture();
  expect(() =>
    httpRequest(
      { uri: f.first + '/redirect?to=' + encodeURIComponent(f.wrong + '/secret') },
      false,
      f.authorize(),
      () => [{ address: '127.0.0.1' }],
    ),
  ).toThrow('HTTP transport failed');
  const events = f.server.read();
  expect(events.sni).toEqual(['first.test', 'wrong.test']);
  expect(events.requests).toHaveLength(1);
  expect(events.requests[0]!.headers.host).toBe(`first.test:${f.server.port}`);
  expect(f.authorized).toEqual([f.first, f.wrong]);
});

test('RV05 HTTPS re-resolves same-origin redirects and refuses rebinding before forwarding secrets', async () => {
  const f = await fixture();
  let lookups = 0;
  expect(() =>
    httpRequest(
      {
        uri: f.first + '/redirect?status=307&to=%2Fecho',
        parameters: [['secret', 'private']],
        headers: [['Authorization', 'Bearer private']],
      },
      true,
      f.authorize(),
      () => [{ address: ++lookups === 1 ? '127.0.0.1' : '10.1.2.3' }],
    ),
  ).toThrow('internal and not explicitly allowlisted');
  expect(lookups).toBe(2);
  expect(f.authorized).toEqual([f.first, f.first]);
  expect(f.server.read().sni).toEqual(['first.test']);
  expect(f.server.read().requests).toHaveLength(1);
});

test('RV05 HTTPS validates all DNS answers before connecting, including unused restricted answers', async () => {
  const f = await fixture();
  expect(() =>
    httpRequest({ uri: f.first + '/secret' }, false, f.authorize(), () => [
      { address: '127.0.0.1' },
      { address: '10.1.2.3' },
    ]),
  ).toThrow('internal and not explicitly allowlisted');
  expect(f.server.read()).toEqual({ sni: [], requests: [] });
});
