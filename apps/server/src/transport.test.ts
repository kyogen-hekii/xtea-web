import { createServer as netServer } from 'node:net';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';
import { Agent as HttpAgent, request as httpRequest } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { networkInterfaces } from 'node:os';
import type { TLSSocket } from 'node:tls';
import { expect, test, vi } from 'vitest';
import { localTlsFixture } from '../../../tests/fixtures/local-tls';
import { logoutLifetimeHeaders } from '../../../tests/fixtures/owner-auth';
import { setupOwner } from './owner-credentials';
import { startServer } from './start';
import { proxyRequest, transportConfig } from './transport';

async function port() {
  const server = netServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('No address');
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
}
function nonLoopbackIpv4() {
  for (const [name, entries] of Object.entries(networkInterfaces())) {
    const entry = entries?.find(
      (item) => item.family === 'IPv4' && !item.internal && !item.address.startsWith('127.'),
    );
    if (entry) return { name, address: entry.address };
  }
  throw new Error(
    'S12 C4.14 environment dependency: no non-loopback IPv4 interface is available; real-address transport evidence cannot run.',
  );
}
function client(tls: boolean, ca?: string, localAddress?: string) {
  const agent = tls ? new HttpsAgent({ ca, keepAlive: true }) : new HttpAgent({ keepAlive: true });
  const request = (url: string, headers: Record<string, string> = {}, data?: unknown) =>
    new Promise<{
      status: number;
      headers: import('node:http').IncomingHttpHeaders;
      text: string;
      connection: {
        localAddress?: string;
        remoteAddress?: string;
        authorized?: boolean;
        protocol?: string | null;
      };
    }>((resolve, reject) => {
      const encoded = data === undefined ? undefined : JSON.stringify(data);
      const req = (tls ? httpsRequest : httpRequest)(
        url,
        {
          agent,
          localAddress,
          signal: AbortSignal.timeout(10_000),
          method: encoded === undefined ? 'GET' : 'POST',
          headers: {
            ...headers,
            ...(encoded === undefined ? {} : { 'content-type': 'application/json' }),
          },
        },
        (res) => {
          // Capture before the response body ends and the keep-alive socket is
          // returned to its pool. Endpoint metadata contains no auth material.
          const connection = {
            localAddress: res.socket.localAddress,
            remoteAddress: res.socket.remoteAddress,
            ...(tls
              ? {
                  authorized: (res.socket as TLSSocket).authorized,
                  protocol: (res.socket as TLSSocket).getProtocol(),
                }
              : {}),
          };
          const chunks: Buffer[] = [];
          res.on('data', (part) => chunks.push(part));
          res.on('end', () =>
            resolve({
              status: res.statusCode!,
              headers: res.headers,
              text: Buffer.concat(chunks).toString(),
              connection,
            }),
          );
        },
      );
      req.on('error', reject);
      req.end(encoded);
    });
  return { request, close: () => agent.destroy() };
}

test('C4.14 default loopback, non-loopback fail closed, explicit TLS pair/origin and proxy peer; dev skip cannot expose an owner remotely', () => {
  expect(() => localTlsFixture('unused-invalid-san', ['not-an-ip-address'])).toThrow(
    'literal IPv4',
  );
  expect(transportConfig({}, 12345, false)).toMatchObject({
    hostname: '127.0.0.1',
    origins: ['http://127.0.0.1:12345', 'http://localhost:12345'],
  });
  expect(() => transportConfig({ hostname: '0.0.0.0' }, 12345, false)).toThrow('TLS');
  expect(() => transportConfig({ hostname: '0.0.0.0' }, 12345, true)).toThrow('開発ログイン省略');
  expect(() =>
    transportConfig(
      { trustedProxy: { origin: 'https://proxy.test', address: '127.0.0.1' } },
      12345,
      true,
    ),
  ).toThrow('開発ログイン省略');
  expect(() =>
    transportConfig(
      {
        tls: { certificate: 'missing', key: 'missing' },
        publicOrigin: 'https://user:secret@host.test',
      },
      12345,
      false,
    ),
  ).toThrow();
  expect(() =>
    transportConfig(
      { trustedProxy: { origin: 'http://proxy.test', address: '127.0.0.1' } },
      12345,
      false,
    ),
  ).toThrow();
  expect(() =>
    transportConfig(
      { trustedProxy: { origin: 'https://proxy.test', address: 'proxy.test' } },
      12345,
      false,
    ),
  ).toThrow('IP');
  const proxy = { origin: 'https://proxy.test', address: '127.0.0.1' };
  const request = new Request('http://backend.test/api/auth/session', {
    headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'proxy.test' },
  });
  expect(proxyRequest(request, '192.0.2.1', proxy)).toBeUndefined();
  expect(proxyRequest(request, '::ffff:127.0.0.1', proxy)?.url).toBe(
    'https://proxy.test/api/auth/session',
  );
});

test('C4.14 real non-loopback IPv4 HTTPS validates its SAN, exact Origin, independent cookies and logout isolation', async () => {
  const network = nonLoopbackIpv4();
  console.info(
    `[S12 C4.14] HTTPS interface ${network.name}: ${network.address} (same-machine traffic, not two physical machines)`,
  );
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-tls-'));
  const tls = localTlsFixture(root, [network.address]);
  const number = await port();
  const origin = `https://${network.address}:${number}`;
  const data = join(root, 'projects');
  await setupOwner(data, 'owner', 'transport secret');
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>TLS fixture</title>');
  vi.stubEnv('XTEA_PORT', String(number));
  vi.stubEnv('XTEA_DATA_DIR', data);
  const started = startServer({ hostname: '0.0.0.0', tls, publicOrigin: origin, webRoot: root });
  const a = client(true, tls.ca, network.address),
    b = client(true, tls.ca, network.address);
  try {
    await started.ready;
    const [one, two] = await Promise.all([
      a.request(
        origin + '/api/auth/login',
        { origin },
        { id: 'owner', password: 'transport secret' },
      ),
      b.request(
        origin + '/api/auth/login',
        { origin },
        { id: 'owner', password: 'transport secret' },
      ),
    ]);
    expect(one.status).toBe(200);
    expect(two.status).toBe(200);
    for (const response of [one, two]) {
      expect(response.connection).toMatchObject({
        localAddress: network.address,
        remoteAddress: network.address,
        authorized: true,
      });
      expect(['TLSv1.2', 'TLSv1.3']).toContain(response.connection.protocol);
    }
    const cookieA = one.headers['set-cookie']![0]!,
      cookieB = two.headers['set-cookie']![0]!;
    expect(cookieA).toContain('Secure');
    expect(cookieB).toContain('HttpOnly');
    expect(cookieA).not.toBe(cookieB);
    expect(
      (await a.request(origin + '/api/projects', { origin, cookie: cookieA.split(';')[0]! }))
        .status,
    ).toBe(200);
    expect(
      (await b.request(origin + '/api/projects', { origin, cookie: cookieB.split(';')[0]! }))
        .status,
    ).toBe(200);
    expect(
      (
        await a.request(origin + '/api/projects', {
          origin: 'https://evil.test',
          cookie: cookieA.split(';')[0]!,
        })
      ).status,
    ).toBe(403);
    for (const route of ['/api/auth/setup', '/api/auth/recover'])
      expect(
        (await a.request(origin + route, { origin, cookie: cookieA.split(';')[0]! }, {})).status,
      ).toBe(404);
    const ownerHeaders = { origin, cookie: cookieA.split(';')[0]! };
    const status = await a.request(origin + '/api/auth/session', ownerHeaders);
    expect(status.status).toBe(200);
    expect(
      (
        await a.request(
          origin + '/api/auth/logout',
          {
            ...ownerHeaders,
            ...logoutLifetimeHeaders(JSON.parse(status.text)),
          },
          {},
        )
      ).status,
    ).toBe(200);
    expect(
      (await a.request(origin + '/api/projects', { origin, cookie: cookieA.split(';')[0]! }))
        .status,
    ).toBe(401);
    expect(
      (await b.request(origin + '/api/projects', { origin, cookie: cookieB.split(';')[0]! }))
        .status,
    ).toBe(200);
    const survivor = await b.request(origin + '/api/auth/session', {
      origin,
      cookie: cookieB.split(';')[0]!,
    });
    expect(JSON.parse(survivor.text).authenticated).toBe(true);
  } finally {
    a.close();
    b.close();
    await started.close();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test('C4.14 trusted proxy rejects forwarding-header spoofing from a real non-loopback TCP peer', async () => {
  const network = nonLoopbackIpv4();
  console.info(`[S12 C4.14] proxy spoof source ${network.address}; approved peer 127.0.0.1`);
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-proxy-'));
  const number = await port(),
    backend = `http://127.0.0.1:${number}`,
    origin = 'https://proxy.example.test';
  const data = join(root, 'projects');
  await setupOwner(data, 'owner', 'proxy secret');
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>Proxy fixture</title>');
  vi.stubEnv('XTEA_PORT', String(number));
  vi.stubEnv('XTEA_DATA_DIR', data);
  const started = startServer({
    hostname: '0.0.0.0',
    webRoot: root,
    trustedProxy: { origin, address: '127.0.0.1' },
  });
  const caller = client(false);
  const nonProxy = client(false, undefined, network.address);
  const forwarded = {
    origin,
    'x-forwarded-proto': 'https',
    'x-forwarded-host': 'proxy.example.test',
  };
  try {
    await started.ready;
    expect(
      (
        await caller.request(
          backend + '/api/auth/login',
          { origin },
          { id: 'owner', password: 'proxy secret' },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await caller.request(
          backend + '/api/auth/login',
          { ...forwarded, 'x-forwarded-host': 'evil.test' },
          { id: 'owner', password: 'proxy secret' },
        )
      ).status,
    ).toBe(403);
    const login = await caller.request(backend + '/api/auth/login', forwarded, {
      id: 'owner',
      password: 'proxy secret',
    });
    expect(login.status).toBe(200);
    expect(login.connection).toMatchObject({
      localAddress: '127.0.0.1',
      remoteAddress: '127.0.0.1',
    });
    const cookie = login.headers['set-cookie']![0]!;
    const spoofed = await nonProxy.request(`http://${network.address}:${number}/api/projects`, {
      ...forwarded,
      cookie: cookie.split(';')[0]!,
      forwarded: 'for=127.0.0.1;proto=https;host=proxy.example.test',
      'x-forwarded-for': '127.0.0.1',
      'x-real-ip': '127.0.0.1',
    });
    expect(spoofed.connection).toMatchObject({
      localAddress: network.address,
      remoteAddress: network.address,
    });
    expect(spoofed.status).toBe(403);
    expect(spoofed.text).toBe('信頼するプロキシ経由の接続が必要です。');
    expect(spoofed.headers['set-cookie']).toBeUndefined();
    expect(cookie).toContain('Secure');
    expect(
      (
        await caller.request(backend + '/api/projects', {
          ...forwarded,
          cookie: cookie.split(';')[0]!,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await caller.request(backend + '/api/projects', {
          ...forwarded,
          origin: 'https://evil.test',
          cookie: cookie.split(';')[0]!,
        })
      ).status,
    ).toBe(403);
  } finally {
    caller.close();
    nonProxy.close();
    await started.close();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
