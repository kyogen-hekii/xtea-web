import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { newDocument } from '@xtea/model';
import {
  HostAccessPolicy,
  bindHostProject,
  presentHostAccess,
  guardHostAccess,
  hostOperation,
  type HostPresentation,
} from './host-access';
import { startHostHttp } from '../../../tests/fixtures/host-http-fixture';
import nativeExternal from '../../../docs/inventory/driver-external-outcomes-1113b-reference.json';
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'xtea-http-'));
  const server = await startHostHttp(root),
    other = await startHostHttp(root),
    db = new DatabaseSync(':memory:');
  const policy = new HostAccessPolicy(root),
    document = newDocument('runtime', 'Http', 'HTTP'),
    events: HostPresentation[] = [];
  bindHostProject(db, policy, 'project');
  presentHostAccess(db, (item) => events.push(item));
  cleanup.push(async () => {
    db.close();
    await server.stop();
    await other.stop();
    rmSync(root, { recursive: true, force: true });
  });
  const grant = (destinations = [server.origin]) =>
    policy.write(
      'project',
      policy.read('project').revision,
      { programs: [], destinations, folders: [] },
      'owner',
    );
  const get = (path: string, encoding?: string) =>
    hostOperation(db, document, 'runtime:alice', 'requestWebService', [
      server.origin + path,
      encoding,
    ]);
  const post = (
    path: string,
    encoding = 'UTF-8',
    parameters: unknown[] = [],
    headers: unknown[] = [],
  ) =>
    hostOperation(db, document, 'runtime:alice', 'createWebServiceRequest', [
      server.origin + path,
      encoding,
      parameters,
      headers,
    ]);
  return { root, server, other, db, policy, events, grant, get, post, document };
}
test('GET default deny/null/journal; exact project origin grant; XML query and HTTP status body', async () => {
  const f = await fixture();
  expect(f.get('/xml?zn=1234567')).toBeNull();
  expect(f.events).toEqual([
    expect.objectContaining({ message: expect.stringContaining('not allowlisted') }),
  ]);
  f.grant();
  expect(f.get('/xml?zn=1234567')).toContain('<ZIP_result>');
  expect(f.server.read()[0]!.url).toBe('/xml?zn=1234567');
  expect(f.get('/status')).toBe(
    nativeExternal.binary.externalHttp.find((c) => c.case === 'GET/status')!.returned,
  );
  expect(f.policy.history('project')).toContainEqual(
    expect.objectContaining({
      actor: 'runtime:alice',
      operation: 'requestWebService',
      target: f.server.origin,
      allowed: 1,
    }),
  );
  bindHostProject(f.db, f.policy, 'foreign');
  expect(f.get('/')).toBeNull();
});
for (const operation of ['get', 'post'] as const) {
  test(`RV-R14-1104A-03 public ${operation.toUpperCase()} still returns complete HTTP error bodies`, async () => {
    const f = await fixture();
    f.grant();
    expect(f[operation]('/status')).toBe('local response');
    expect(f.events).toHaveLength(0);
  });
  test.each(['truncated', 'large', 'open'])(
    `RV-R14-1104A-03 public ${operation.toUpperCase()} still consumes and rejects an invalid HTTP error body: %s`,
    async (shape) => {
      const f = await fixture();
      f.grant();
      if (shape === 'large') {
        expect(() => f[operation]('/zip?zn=error-' + shape)).toThrow('HTTP response size limit');
      } else {
        const value = f[operation]('/zip?zn=error-' + shape);
        if (operation === 'get') expect(value).toBeNull();
        else expect(value).toMatch(/^ERROR: HTTP/);
      }
      expect(f.events).toEqual([
        {
          message: expect.stringContaining(
            shape === 'large' ? 'HTTP response size limit' : 'HTTP transport failed',
          ),
        },
      ]);
      expect(f.server.read()[0]).toMatchObject({
        method: operation.toUpperCase(),
        url: '/zip?zn=error-' + shape,
      });
    },
    15000,
  );
}
test.each([
  ['UTF-8', '日本', '%E6%97%A5%E6%9C%AC', 'e697a5e69cac'],
  ['UTF-8', '\uFEFFtext', '%EF%BB%BFtext', 'efbbbf74657874'],
  ['Shift_JIS', '日本', '%93%FA%96%7B', '93fa967b'],
  ['Shift_JIS', '〜', '%81%60', '8160'],
  ['MS932', '～', '%81%60', '8160'],
  ['MS932', '≒', '%81%E0', '8790'],
  ['EUC-JP', '日本', '%C6%FC%CB%DC', 'c6fccbdc'],
  ['ISO-2022-JP', '日本', '%1B%24BF%7CK%5C%1B%28B', '1b2442467c4b5c1b2842'],
  ['ISO-8859-1', 'é', '%E9', 'e9'],
  ['windows-1252', '€', '%80', '80'],
  ['UTF-16LE', '日', '%E5e', 'e565'],
  ['UTF-16BE', '日', 'e%E5', '65e5'],
  ['UTF-16', '日', '%FE%FFe%E5', 'feff65e5'],
])(
  'specified %s parameter bytes and fallback response text (no declared charset)',
  async (charset, value, form, hex) => {
    const f = await fixture();
    f.grant();
    expect(f.post('/bytes?hex=' + hex, charset, [['q', value]])).toBe(value);
    const body = f.server.read()[0]!.body;
    expect(body).toContain('=' + form);
  },
);
test('RV01 internal DNS denial is a non-throwing Session failure, journal notice and denied audit', async () => {
  const f = await fixture();
  const origin = `http://allowed.test:${f.server.port}`;
  f.grant([origin]);
  expect(
    hostOperation(
      f.db,
      f.document,
      'runtime:alice',
      'requestWebService',
      [origin + '/secret?token=hidden'],
      () => [{ address: '127.0.0.1' }],
    ),
  ).toBeNull();
  expect(f.events.at(-1)).toEqual(
    expect.objectContaining({
      message: expect.stringContaining('internal and not explicitly allowlisted'),
    }),
  );
  expect(f.policy.history('project')).toContainEqual(
    expect.objectContaining({
      target: origin,
      allowed: 0,
      result: expect.stringContaining('internal'),
    }),
  );
  expect(JSON.stringify(f.policy.history('project'))).not.toContain('hidden');
  f.grant([origin, f.server.origin]);
  let guards = 0;
  guardHostAccess(f.db, () => {
    if (++guards === 3) f.grant([origin]);
  });
  expect(
    hostOperation(
      f.db,
      f.document,
      'runtime:alice',
      'createWebServiceRequest',
      [
        origin + '/redirect?status=307&to=%2Fecho',
        'UTF-8',
        [['q', 'private']],
        [['Authorization', 'Bearer private']],
      ],
      () => [{ address: '127.0.0.1' }],
    ),
  ).toMatch(/^ERROR: HTTP address/);
  expect(f.server.read()).toHaveLength(1);
  expect(f.events.at(-1)).toEqual(
    expect.objectContaining({
      message: expect.stringContaining('internal and not explicitly allowlisted'),
    }),
  );
});
test.each(['GET', 'POST'])('RV02 %s response charset precedes fallback', async (method) => {
  const f = await fixture();
  f.grant();
  const run = (path: string, encoding?: string) =>
    method === 'GET' ? f.get(path, encoding) : f.post(path, encoding);
  for (const [type, encoding, hex, expected] of [
    ['text/plain; charset=ISO-8859-1', 'UTF-8', 'e9', 'é'],
    ['text/plain; CHARSET="ISO-8859-1"', 'Shift_JIS', 'e9', 'é'],
    ['text/plain; charset=UTF-8', 'Shift_JIS', 'e697a5e69cac', '日本'],
    ['text/plain; charset=MS932', 'UTF-8', '8191', '\uFFE0'],
    ['text/plain; charset=csShiftJIS', 'UTF-8', '8160', '\u301C'],
    ['text/plain; charset=ISO8859_1', 'UTF-8', 'e980', 'é\u0080'],
    ['text/plain; charset=ISO-2022-JP', 'UTF-8', '1b284a415c1b2842', 'A¥'],
    ['text/plain', 'Shift_JIS', '93fa967b', '日本'],
    ['', 'Shift_JIS', '93fa967b', '日本'],
  ] as const) {
    const path = '/bytes?hex=' + hex + (type ? '&type=' + encodeURIComponent(type) : '');
    expect(run(path, encoding)).toBe(expected);
  }
  expect(run('/bytes?hex=e697a5e69cac')).toBe('日本');
  if (method === 'GET')
    expect(
      run(
        '/bytes?hex=e9&type=' + encodeURIComponent('text/plain; charset=ISO-8859-1'),
        'unsupported-unused-fallback',
      ),
    ).toBe('é');
  expect(
    run(
      '/bytes?hex=e9&type=' + encodeURIComponent('text/plain; charset=unsupported'),
      'ISO-8859-1',
    ),
  ).toEqual(method === 'GET' ? null : expect.stringMatching(/^ERROR:/));
});
test.each([307, 308])(
  'RV04 form charset and decoded parameters survive cross-origin %s',
  async (status) => {
    const f = await fixture();
    f.grant([f.server.origin, f.other.origin]);
    const path =
      '/redirect?status=' + status + '&to=' + encodeURIComponent(f.other.origin + '/echo');
    const response = JSON.parse(f.post(path, 'Shift_JIS', [['質問', '日本']])!);
    expect(response.headers['content-type']).toBe(
      'application/x-www-form-urlencoded; charset=Shift_JIS',
    );
    expect(response.parameters).toEqual([['質問', '日本']]);
    const explicit = 'application/x-www-form-urlencoded; charset=Shift_JIS; custom=yes';
    const custom = JSON.parse(
      f.post(path, 'Shift_JIS', [['q', '日本']], [['Content-Type', explicit]])!,
    );
    expect(custom.headers['content-type']).toBe(explicit);
    expect(custom.parameters).toEqual([['q', '日本']]);
  },
);
test('empty UTF-16 parameter has no spurious BOM', async () => {
  const f = await fixture();
  f.grant();
  expect(f.post('/bytes?hex=feff', 'UTF-16', [['q', '']])).toBe('');
  expect(f.server.read()[0]!.body).toBe('%FE%FF%00q=');
});
test('form order, duplicates, spaces and header transport boundary; no ambient cookies or auth', async () => {
  const f = await fixture();
  f.grant();
  const value = JSON.parse(
    f.post(
      '/echo',
      'UTF-8',
      [
        ['a', 'one two'],
        ['a', '+&='],
      ],
      [['X-Test', 'ok']],
    )!,
  );
  expect(value).toMatchObject({
    method: 'POST',
    body: 'a=one+two&a=%2B%26%3D',
    headers: { 'x-test': 'ok', 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8' },
  });
  const native = JSON.parse(
    nativeExternal.binary.externalHttp.find((c) => c.case === 'POST/echo')!.returned!,
  );
  expect(value.body).toBe(native.body);
  expect(value.parameters).toEqual(native.parameters);
  expect(value.headers['x-test']).toBe(native.headers['x-test']);
  expect(value.headers.cookie).toBeUndefined();
  expect(value.headers.authorization).toBeUndefined();
  f.get('/');
  const next = JSON.parse(f.post('/echo')!);
  expect(next.headers.cookie).toBeUndefined();
  for (const header of [
    ['x-test', 'ok\r\nInjected: bad'],
    ['Bad\nName', 'x'],
    ['Host', 'foreign'],
    ['Content-Length', '2'],
    ['x-xtea-runtime-lifetime', 'secret'],
    ['Transfer-Encoding', 'chunked'],
  ]) {
    expect(f.post('/echo', 'UTF-8', [], [header])).toMatch(/^ERROR:/);
  }
  expect(f.server.read()).toHaveLength(3);
  // Explicit application authentication is not ambient X-TEA authentication.
  const explicit = JSON.parse(
    f.post(
      '/echo',
      'UTF-8',
      [],
      [
        ['Authorization', 'Bearer app-token'],
        ['Cookie', 'app=value'],
      ],
    )!,
  );
  expect(explicit.headers).toMatchObject({
    authorization: 'Bearer app-token',
    cookie: 'app=value',
  });
  expect(JSON.parse(f.post('/echo')!).headers.authorization).toBeUndefined();
});
test('every redirect destination is checked before access; cross-origin headers stripped; POST 307 retained and 303 becomes GET', async () => {
  const f = await fixture();
  f.grant();
  const redirect = '/redirect?to=' + encodeURIComponent(f.other.origin + '/echo');
  expect(f.get(redirect)).toBeNull();
  expect(f.events.at(-1)).toEqual(
    expect.objectContaining({ message: expect.stringContaining('not allowlisted') }),
  );
  f.grant([f.server.origin, f.other.origin]);
  const value = JSON.parse(
    f.post(
      redirect + '&status=307',
      'UTF-8',
      [['a', 'b']],
      [
        ['X-Api-Key', 'never-leak'],
        ['Authorization', 'Bearer app-token'],
        ['Cookie', 'app=value'],
      ],
    )!,
  );
  expect(value).toMatchObject({ method: 'POST', body: 'a=b' });
  expect(value.headers['x-api-key']).toBeUndefined();
  expect(value.headers.authorization).toBeUndefined();
  expect(value.headers.cookie).toBeUndefined();
  expect(value.headers['content-type']).toBe('application/x-www-form-urlencoded; charset=UTF-8');
  expect(JSON.stringify(f.policy.history('project'))).not.toMatch(/app-token|never-leak/);
  expect(f.policy.history('project')).toContainEqual(
    expect.objectContaining({ target: f.other.origin, allowed: 0 }),
  );
  const get = JSON.parse(f.post('/redirect?status=303&to=%2Fecho')!);
  expect(get.method).toBe('GET');
  expect(get.body).toBe('');
  expect(() => f.get('/loop')).toThrow('HTTP redirect limit');
  expect(f.events.at(-1)).toEqual(
    expect.objectContaining({ message: expect.stringContaining('redirect limit') }),
  );
});
test('reauthorizes each hop and refuses revoked guard before the next effect', async () => {
  const f = await fixture();
  f.grant();
  let calls = 0;
  guardHostAccess(f.db, () => {
    if (++calls === 3) f.grant([]);
  });
  expect(f.get('/redirect?to=%2Fecho')).toBeNull();
  expect(f.server.read()).toHaveLength(1);
});
test('failure values and notices cover size, encoding, malformed URI, interrupted response and presenter failure', async () => {
  const f = await fixture();
  f.grant();
  expect(() => f.get('/large')).toThrow('HTTP response size limit');
  expect(f.get('/broken')).toBeNull();
  expect(f.get('/bytes?hex=ff', 'UTF-8')).toBeNull();
  expect(f.get('/', 'not-a-charset')).toBeNull();
  expect(f.get('/', '')).toBeNull();
  expect(f.post('/', 'ascii', [['q', '日本']])).toMatch(/^ERROR:/);
  expect(() => f.post('/', 'UTF-8', [['q', 'x'.repeat(262145)]])).toThrow(
    'HTTP request size limit',
  );
  expect(f.post('/', 'UTF-8', [['q', '\uD800']])).toMatch(/^ERROR:/);
  expect(() =>
    f.post(
      '/',
      'UTF-8',
      Array.from({ length: 1001 }, () => ['q', 'v']),
    ),
  ).toThrow('HTTP parameter/header count limit');
  expect(() => f.post('/', 'UTF-8', [], [['x-large', 'x'.repeat(16385)]])).toThrow(
    'HTTP header size limit',
  );
  expect(() => f.get('/' + 'x'.repeat(8192))).toThrow('HTTP URI size limit');
  for (const uri of [
    'file:///secret',
    'http://user:password@127.0.0.1/',
    'bad uri',
    f.server.origin + '\r\n',
  ])
    expect(hostOperation(f.db, f.document, 'owner', 'requestWebService', [uri])).toBeNull();
  expect(f.events.length).toBeGreaterThanOrEqual(10);
  presentHostAccess(f.db, () => {
    throw Error('unavailable');
  });
  expect(() => f.get('/large')).toThrow('HTTP response size limit');
  expect(f.policy.history('project')).toContainEqual(
    expect.objectContaining({ result: expect.stringContaining('notification unavailable') }),
  );
});
test('whole-operation hard timeout returns failure without unhandled exception', async () => {
  const f = await fixture();
  f.grant();
  expect(f.post('/timeout')).toMatch(/^ERROR:/);
  expect(f.events.at(-1)).toEqual(
    expect.objectContaining({ message: expect.stringContaining('timed out') }),
  );
}, 10000);
