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
  expect(fetcher.mock.calls[1]![0]).toBe('/api/projects');
  expect(new Headers(fetcher.mock.calls[1]![1]?.headers).get('X-Xtea-Request')).toBe('1');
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

test('a protected runtime 401 signals expired authentication without signaling on a foreign URL', async () => {
  locks();
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async () => new Response(null, { status: 401 })),
  );
  const handler = vi.fn();
  window.addEventListener('xtea-auth-required', handler);
  try {
    const { runtimeFetch } = await import('./runtime-fetch');
    await runtimeFetch('/api/projects/project/execute');
    await runtimeFetch('https://foreign.example/api/projects/project/execute');
    expect(handler).toHaveBeenCalledTimes(1);
  } finally {
    window.removeEventListener('xtea-auth-required', handler);
  }
});

for (const kind of ['expired', 'valid', 'malformed', 'unavailable', 'offline'] as const)
  test(`RV-S12-CP1C-02: retained 404 checks auth without changing the original response (${kind})`, async () => {
    locks();
    const calls: string[] = [];
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const path = new URL(input instanceof Request ? input.url : String(input), location.href)
        .pathname;
      calls.push(path);
      if (path === '/api/auth/session') {
        if (kind === 'offline') throw Error('network unavailable');
        if (kind === 'unavailable') return new Response('{}', { status: 503 });
        if (kind === 'malformed') return new Response('not json');
        return new Response(JSON.stringify({ authenticated: kind === 'valid' }));
      }
      return new Response(JSON.stringify({ error: 'run not found' }), { status: 404 });
    });
    vi.stubGlobal('fetch', fetcher);
    const handler = vi.fn();
    window.addEventListener('xtea-auth-required', handler);
    try {
      const { runtimeFetch } = await import('./runtime-fetch');
      const response = await runtimeFetch('/api/projects/project/execute/runs/missing/reply', {
        method: 'POST',
        body: '{}',
      });
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: 'run not found' });
      expect(calls).toEqual([
        '/api/projects/project/execute/runs/missing/reply',
        '/api/auth/session',
      ]);
      expect(new Headers(fetcher.mock.calls[1]![1]?.headers).get('X-Xtea-Request')).toBe('1');
      expect(handler).toHaveBeenCalledTimes(kind === 'expired' ? 1 : 0);
    } finally {
      window.removeEventListener('xtea-auth-required', handler);
    }
  });

test('a stale signed-out probe cannot sign out a newly authenticated browser', async () => {
  locks();
  let release!: (response: Response) => void;
  let seen!: () => void;
  const observed = new Promise<void>((resolve) => (seen = resolve));
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    if (String(input) === '/api/auth/session') {
      seen();
      return new Promise<Response>((resolve) => (release = resolve));
    }
    return new Response('{}', { status: 404 });
  });
  vi.stubGlobal('fetch', fetcher);
  const handler = vi.fn();
  window.addEventListener('xtea-auth-required', handler);
  try {
    const { runtimeFetch } = await import('./runtime-fetch');
    const { authenticationChanged } = await import('./activity');
    const pending = runtimeFetch('/api/projects/p/execute/runs/missing');
    await observed;
    authenticationChanged(); // A newer successful login arrived while the old probe was in flight.
    release(new Response(JSON.stringify({ authenticated: false })));
    expect((await pending).status).toBe(404);
    expect(handler).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener('xtea-auth-required', handler);
  }
});

test('a stalled auth proof is aborted and preserves the retained 404 without signing out', async () => {
  vi.useFakeTimers();
  locks();
  let seen!: () => void;
  const observed = new Promise<void>((resolve) => (seen = resolve));
  let aborted = false;
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    if (String(input) !== '/api/auth/session') return new Response('{}', { status: 404 });
    return new Promise<Response>((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => {
        aborted = true;
        reject(Error('aborted'));
      });
      seen();
    });
  });
  vi.stubGlobal('fetch', fetcher);
  const handler = vi.fn();
  window.addEventListener('xtea-auth-required', handler);
  try {
    const { runtimeFetch } = await import('./runtime-fetch');
    const pending = runtimeFetch('/api/projects/p/execute/runs/missing');
    await observed;
    vi.advanceTimersByTime(5_000);
    expect((await pending).status).toBe(404);
    expect(aborted).toBe(true);
    expect(handler).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener('xtea-auth-required', handler);
    vi.useRealTimers();
  }
});

test('aborting a retained request also aborts its auth probe without a false logout', async () => {
  locks();
  let seen!: () => void;
  const observed = new Promise<void>((resolve) => (seen = resolve));
  let aborted = false;
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    if (String(input) !== '/api/auth/session') return new Response('{}', { status: 404 });
    return new Promise<Response>((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => {
        aborted = true;
        reject(Error('aborted'));
      });
      seen();
    });
  });
  vi.stubGlobal('fetch', fetcher);
  const handler = vi.fn();
  window.addEventListener('xtea-auth-required', handler);
  try {
    const { runtimeFetch } = await import('./runtime-fetch');
    const controller = new AbortController();
    const pending = runtimeFetch('/api/projects/p/execute/runs/missing', {
      signal: controller.signal,
    });
    await observed;
    controller.abort();
    expect((await pending).status).toBe(404);
    expect(aborted).toBe(true);
    expect(handler).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener('xtea-auth-required', handler);
  }
});

test('foreign and non-retained 404s never query the local auth session', async () => {
  locks();
  const fetcher = vi.fn<typeof fetch>(async () => new Response('{}', { status: 404 }));
  vi.stubGlobal('fetch', fetcher);
  const { runtimeFetch } = await import('./runtime-fetch');
  await runtimeFetch('/api/projects/p/execute/missing/records');
  await runtimeFetch('https://foreign.example/api/projects/p/execute/runs/missing');
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test('a browser that cannot isolate tab identities fails closed before a runtime request', async () => {
  vi.stubGlobal('navigator', {});
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  const { runtimeFetch } = await import('./runtime-fetch');
  await expect(runtimeFetch('/api/projects/project/execute')).rejects.toThrow('タブを分離');
  expect(fetcher).not.toHaveBeenCalled();
});
