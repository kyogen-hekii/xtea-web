// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
  sessionStorage.clear();
});
function locks(denyFirst = false) {
  const request = vi.fn(
    async (_name: string, _options: unknown, callback: (lock: object | null) => unknown) => {
      if (denyFirst) {
        denyFirst = false;
        return callback(null);
      }
      return callback({});
    },
  );
  vi.stubGlobal('navigator', { locks: { request } });
  return request;
}
test('runtime GET/download and POST use a persisted tab header while external/non-runtime requests are unchanged', async () => {
  const id = crypto.randomUUID();
  sessionStorage.setItem('xtea-runtime-tab', id);
  locks();
  const fetcher = vi.fn<typeof fetch>(async () => new Response('bytes'));
  vi.stubGlobal('fetch', fetcher);
  const { runtimeFetch } = await import('./runtime-fetch');
  const path = '/api/projects/project/execute/runs/run/outputs/output';
  await runtimeFetch(path, { headers: { 'X-Test': 'kept' } });
  expect(new Headers(fetcher.mock.calls[0]![1]!.headers).get('X-Xtea-Tab')).toBe(id);
  expect(new Headers(fetcher.mock.calls[0]![1]!.headers).get('X-Test')).toBe('kept');
  await runtimeFetch('/api/projects');
  expect(fetcher.mock.calls[1]).toEqual(['/api/projects', undefined]);
  await runtimeFetch('https://foreign.example/api/projects/project/execute');
  expect(fetcher.mock.calls[2]).toEqual([
    'https://foreign.example/api/projects/project/execute',
    undefined,
  ]);
});
test('a copied live tab identity is replaced, and uncertain run markers persist without replaying requests', async () => {
  const copied = crypto.randomUUID();
  sessionStorage.setItem('xtea-runtime-tab', copied);
  const request = locks(true);
  const fetcher = vi.fn<typeof fetch>(
    async () =>
      new Response(JSON.stringify({ id: 'run', status: 'waiting' }), {
        headers: { 'content-type': 'application/json' },
      }),
  );
  vi.stubGlobal('fetch', fetcher);
  const { runtimeFetch, lostRuntime } = await import('./runtime-fetch');
  await runtimeFetch('/api/projects/project/execute/owner/start', { method: 'POST', body: '{}' });
  expect(request).toHaveBeenCalledTimes(2);
  expect(sessionStorage.getItem('xtea-runtime-tab')).not.toBe(copied);
  expect(await lostRuntime('project', true)).toBe(false);
  expect(await lostRuntime('project', false)).toBe(true);
  expect(await lostRuntime('project', false)).toBe(true);
  expect(fetcher).toHaveBeenCalledTimes(3);
  sessionStorage.setItem('xtea-live-run:project', 'completed-run');
  fetcher.mockImplementation(
    async () =>
      new Response(JSON.stringify({ status: 'completed' }), {
        headers: { 'content-type': 'application/json' },
      }),
  );
  expect(await lostRuntime('project', false)).toBe(false);
});
test('RV-O05-02: a lost start response is marked before delivery and uncertainty survives repeated reload checks', async () => {
  locks();
  const fetcher = vi.fn<typeof fetch>(async () => {
    expect(sessionStorage.getItem('xtea-live-run:project')).toMatch(/^pending:/);
    throw new Error('response lost after commit');
  });
  vi.stubGlobal('fetch', fetcher);
  let runtime = await import('./runtime-fetch');
  await expect(
    runtime.runtimeFetch('/api/projects/project/execute/owner/start', {
      method: 'POST',
      body: '{}',
    }),
  ).rejects.toThrow('response lost');
  for (let reload = 0; reload < 3; reload++) {
    vi.resetModules();
    runtime = await import('./runtime-fetch');
    expect(await runtime.lostRuntime('project', false)).toBe(true);
  }
  expect(fetcher).toHaveBeenCalledTimes(1);
  // An explicit new start replaces the uncertainty; a successful terminal reply clears it.
  fetcher.mockImplementation(
    async () =>
      new Response(JSON.stringify({ id: 'new-run', status: 'completed' }), {
        headers: { 'content-type': 'application/json' },
      }),
  );
  await runtime.runtimeFetch('/api/projects/project/execute/owner/start', {
    method: 'POST',
    body: '{}',
  });
  expect(await runtime.lostRuntime('project', false)).toBe(false);
});

test('RV-O05-02: 404 and cancelled recovery remain uncertain on every reload', async () => {
  locks();
  sessionStorage.setItem('xtea-live-run:project', 'expired-run');
  const fetcher = vi.fn<typeof fetch>(
    async () =>
      new Response(JSON.stringify({ error: 'expired' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      }),
  );
  vi.stubGlobal('fetch', fetcher);
  const { lostRuntime } = await import('./runtime-fetch');
  expect(await lostRuntime('project', false)).toBe(true);
  expect(await lostRuntime('project', false)).toBe(true);
  expect(sessionStorage.getItem('xtea-live-run:project')).toBe('expired-run');
  fetcher.mockImplementation(
    async () =>
      new Response(JSON.stringify({ id: 'expired-run', status: 'cancelled' }), {
        headers: { 'content-type': 'application/json' },
      }),
  );
  expect(await lostRuntime('project', false)).toBe(true);
  expect(await lostRuntime('project', false)).toBe(true);
  expect(sessionStorage.getItem('xtea-live-run:project')).toBe('expired-run');
});

test('a browser that cannot isolate tab identities fails closed before a runtime request', async () => {
  vi.stubGlobal('navigator', {});
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  const { runtimeFetch } = await import('./runtime-fetch');
  await expect(runtimeFetch('/api/projects/project/execute')).rejects.toThrow('タブを分離');
  expect(fetcher).not.toHaveBeenCalled();
});
