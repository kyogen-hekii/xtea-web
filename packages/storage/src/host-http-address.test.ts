import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { httpRequest } from './host-http';
import { startHostHttp } from '../../../tests/fixtures/host-http-fixture';
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'xtea-http-pin-')),
    server = await startHostHttp(root);
  cleanup.push(async () => {
    await server.stop();
    rmSync(root, { recursive: true, force: true });
  });
  const origin = `http://allowed.test:${server.port}`;
  const authorize = (grants: string[]) => (target: string) => {
    if (!grants.includes(target)) throw Error('Origin not allowlisted.');
    return grants;
  };
  return { server, origin, authorize };
}
test('RV01 every internal/special DNS answer requires an explicit IP origin (no real DNS or remote connections)', async () => {
  const f = await fixture();
  for (const address of [
    '0.0.0.0',
    '10.1.2.3',
    '100.64.0.1',
    '127.0.0.1',
    '169.254.169.254',
    '172.31.1.1',
    '192.168.1.1',
    '192.0.0.1',
    '192.0.2.1',
    '198.18.0.1',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    'fc00::1',
    'fe80::1',
    'fec0::1',
    'ff02::1',
    '2001:db8::1',
    '2002:7f00:1::',
    '64:ff9b::7f00:1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:10.1.2.3',
  ]) {
    expect(
      () =>
        httpRequest({ uri: f.origin + '/echo' }, false, f.authorize([f.origin]), () => [
          { address },
        ]),
      address,
    ).toThrow('internal and not explicitly allowlisted');
  }
  expect(() =>
    httpRequest({ uri: f.origin + '/echo' }, false, f.authorize([f.origin]), () => [
      { address: '8.8.8.8' },
      { address: '127.0.0.1' },
    ]),
  ).toThrow('internal');
});
test('RV01 pin connects only to validated literal while preserving Host; exact scheme/port IP grants', async () => {
  const f = await fixture();
  let lookups = 0;
  for (const extra of [
    `https://127.0.0.1:${f.server.port}`,
    `http://127.0.0.1:${f.server.port + 1}`,
  ]) {
    expect(() =>
      httpRequest({ uri: f.origin + '/echo' }, false, f.authorize([f.origin, extra]), () => [
        { address: '127.0.0.1' },
      ]),
    ).toThrow('internal');
  }
  const result = JSON.parse(
    httpRequest(
      { uri: f.origin + '/echo', parameters: [['q', '日本']], encoding: 'Shift_JIS' },
      true,
      f.authorize([f.origin, f.server.origin]),
      (host) => {
        expect(host).toBe('allowed.test');
        lookups++;
        return [{ address: lookups === 1 ? '127.0.0.1' : '10.1.2.3' }];
      },
    ),
  );
  expect(lookups).toBe(1);
  expect(result.headers.host).toBe(`allowed.test:${f.server.port}`);
  expect(result.parameters).toEqual([['q', '日本']]);
  // Other internal answers may be explicitly granted too, but are never dialled
  // here: the selected first address remains the same local server.
  expect(
    httpRequest(
      { uri: f.origin + '/' },
      false,
      f.authorize([f.origin, f.server.origin, `http://10.1.2.3:${f.server.port}`]),
      () => [{ address: '127.0.0.1' }, { address: '10.1.2.3' }],
    ),
  ).toBe('local response');
});
test('RV01 same-origin 307 re-resolves and refuses rebinding before forwarding body or explicit credentials', async () => {
  const f = await fixture();
  let lookups = 0;
  expect(() =>
    httpRequest(
      {
        uri: f.origin + '/redirect?status=307&to=%2Fecho',
        parameters: [['secret', 'private']],
        headers: [['Authorization', 'Bearer private']],
      },
      true,
      f.authorize([f.origin, f.server.origin]),
      () => [{ address: ++lookups === 1 ? '127.0.0.1' : '10.1.2.3' }],
    ),
  ).toThrow('internal');
  expect(lookups).toBe(2);
  expect(f.server.read()).toHaveLength(1);
  expect(f.server.read()[0]!.url).toContain('/redirect');
});
test('RV01 IPv4-mapped IPv6 literals are normalized, pinned and explicitly granted; no resolver used', async () => {
  const f = await fixture();
  const mapped = `http://[::ffff:7f00:1]:${f.server.port}`;
  expect(() => httpRequest({ uri: mapped + '/' }, false, f.authorize([f.origin]))).toThrow(
    'Origin',
  );
  expect(
    httpRequest({ uri: mapped + '/' }, false, f.authorize([mapped]), () => {
      throw Error('No DNS for a literal.');
    }),
  ).toBe('local response');
  expect(
    httpRequest({ uri: f.origin + '/' }, false, f.authorize([f.origin, mapped]), () => [
      { address: '::ffff:127.0.0.1' },
    ]),
  ).toBe('local response');
});
