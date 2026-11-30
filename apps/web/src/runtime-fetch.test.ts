// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
  sessionStorage.clear();
});
test('S26 pending hints are published only after the originating runtime lifetime fence', async () => {
  locks();
  const project = crypto.randomUUID(),
    lifetime = 'A'.repeat(22);
  const runtime = await import('./runtime-fetch');
  const activity = await import('./activity');
  const feedback = await import('./host-feedback-events');
  runtime.setRuntimeLifetime(lifetime, { project, id: 'alice' });
  let resolve!: (response: Response) => void;
  const send = vi.fn<typeof fetch>(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  vi.stubGlobal('fetch', send);
  const old = vi.fn(),
    fresh = vi.fn();
  const removeOld = feedback.subscribeHostFeedback(
    feedback.hostFeedbackScope(project, activity.currentAuthenticationRevision(), lifetime),
    old,
  );
  const removeFresh = feedback.subscribeHostFeedback(
    feedback.hostFeedbackScope(project, activity.currentAuthenticationRevision(), 'B'.repeat(22)),
    fresh,
  );
  const pending = runtime.bindRuntimeFetch(lifetime)(
    `/api/projects/${project}/execute/presentation`,
  );
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  runtime.setRuntimeLifetime('B'.repeat(22), { project, id: 'bob' });
  resolve(Response.json({}, { headers: { 'X-Xtea-Host-Feedback': '1' } }));
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(old).not.toHaveBeenCalled();
  expect(fresh).not.toHaveBeenCalled();
  removeOld();
  removeFresh();
});

test('S26 a late owner response cannot announce feedback to a replacement login', async () => {
  locks();
  const project = crypto.randomUUID();
  const runtime = await import('./runtime-fetch');
  const activity = await import('./activity');
  const feedback = await import('./host-feedback-events');
  let resolve!: (response: Response) => void;
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    ),
  );
  const revision = activity.currentAuthenticationRevision(),
    notify = vi.fn();
  const remove = feedback.subscribeHostFeedback(
    feedback.hostFeedbackScope(project, revision),
    notify,
  );
  const pending = runtime.runtimeFetch(`/api/projects/${project}/execute`);
  await vi.waitFor(() => expect(resolve).toBeTypeOf('function'));
  activity.authenticationChanged();
  resolve(Response.json({}, { headers: { 'X-Xtea-Host-Feedback': '1' } }));
  await pending;
  expect(notify).not.toHaveBeenCalled();
  expect(feedback.hasHostFeedbackHint(feedback.hostFeedbackScope(project, revision))).toBe(false);
  remove();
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
test('a bound runtime cannot read or create another project marker through a foreign execution path', async () => {
  locks();
  const send = vi.fn<typeof fetch>(async () => Response.json({}));
  vi.stubGlobal('fetch', send);
  const runtime = await import('./runtime-fetch');
  runtime.setRuntimeLifetime('A'.repeat(22), { id: 'alice', project: 'own' });
  const fetcher = runtime.bindRuntimeFetch('A'.repeat(22));
  sessionStorage.setItem('xtea-live-run:foreign:alice', 'foreign-run');
  await expect(
    fetcher('/api/projects/foreign/execute/f/start', { method: 'POST', body: '{}' }),
  ).rejects.toThrow('プロジェクト');
  expect(send).not.toHaveBeenCalled();
  expect(sessionStorage.getItem('xtea-live-run:foreign:alice')).toBe('foreign-run');
});

test('owner unlabelled paths preserve their original raw marker key', async () => {
  locks();
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async () => Response.json({ id: 'run', status: 'waiting' })),
  );
  const { runtimeFetch } = await import('./runtime-fetch');
  await runtimeFetch('/api/projects/%zz/execute/f/start', { method: 'POST', body: '{}' });
  expect(sessionStorage.getItem('xtea-live-run:%zz')).toBe('run');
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

test('runtime lifetime is attached only to same-origin execution requests and owner behavior resumes on logout', async () => {
  locks();
  const fetcher = vi.fn<typeof fetch>(async () => new Response('ok'));
  vi.stubGlobal('fetch', fetcher);
  const { runtimeFetch, setRuntimeLifetime } = await import('./runtime-fetch');
  const lifetime = 'A'.repeat(22);
  setRuntimeLifetime(lifetime);
  await runtimeFetch('/api/projects/project/execute/presentation');
  expect(new Headers(fetcher.mock.calls[0]![1]?.headers).get('x-xtea-runtime-lifetime')).toBe(
    lifetime,
  );
  const signal = fetcher.mock.calls[0]![1]?.signal;
  setRuntimeLifetime(lifetime);
  expect(signal?.aborted).toBe(false);
  await runtimeFetch('/api/auth/session');
  expect(new Headers(fetcher.mock.calls[1]![1]?.headers).has('x-xtea-runtime-lifetime')).toBe(
    false,
  );
  await runtimeFetch('https://foreign.example/api/projects/project/execute');
  expect(fetcher.mock.calls[2]![1]).toBeUndefined();
  expect(() => setRuntimeLifetime('invalid')).toThrow();
  expect(signal?.aborted).toBe(true);
  await runtimeFetch('/api/projects/project/execute/presentation');
  expect(new Headers(fetcher.mock.calls[3]![1]?.headers).has('x-xtea-runtime-lifetime')).toBe(
    false,
  );
  setRuntimeLifetime(lifetime);
  setRuntimeLifetime(undefined);
});

test('a shell-bound fetch never adopts an owner or newer runtime lifetime after logout', async () => {
  locks();
  const fetcher = vi.fn<typeof fetch>(async () => new Response('ok'));
  vi.stubGlobal('fetch', fetcher);
  const { bindRuntimeFetch, runtimeFetch, setRuntimeLifetime, runtimeFetchSignal } =
    await import('./runtime-fetch');
  setRuntimeLifetime('A'.repeat(22));
  const old = bindRuntimeFetch('A'.repeat(22));
  await old('/api/projects/project/execute/presentation');
  expect(new Headers(fetcher.mock.calls[0]![1]?.headers).get('x-xtea-runtime-lifetime')).toBe(
    'A'.repeat(22),
  );
  await old('/api/projects');
  expect(new Headers(fetcher.mock.calls[1]![1]?.headers).get('x-xtea-runtime-lifetime')).toBe(
    'A'.repeat(22),
  );
  setRuntimeLifetime(undefined);
  expect(runtimeFetchSignal(old)?.aborted).toBe(true);
  await expect(old('/api/projects', { method: 'POST', body: '{}' })).rejects.toMatchObject({
    name: 'AbortError',
  });
  await expect(
    old('/api/projects/project/execute/f/start', { method: 'POST', body: '{}' }),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetcher).toHaveBeenCalledTimes(2);
  setRuntimeLifetime('B'.repeat(22));
  await expect(old('/api/projects/project/execute/presentation')).rejects.toMatchObject({
    name: 'AbortError',
  });
  const fresh = bindRuntimeFetch('B'.repeat(22));
  await fresh('/api/projects/project/execute/presentation');
  expect(new Headers(fetcher.mock.calls[2]![1]?.headers).get('x-xtea-runtime-lifetime')).toBe(
    'B'.repeat(22),
  );
  setRuntimeLifetime(undefined);
  await runtimeFetch('/api/projects/project/execute/presentation');
  expect(new Headers(fetcher.mock.calls[3]![1]?.headers).has('x-xtea-runtime-lifetime')).toBe(
    false,
  );
  expect(fetcher).toHaveBeenCalledTimes(4);
});

test('a bound fetch captures the exact lifetime object, not a later identical label', async () => {
  locks();
  const fetcher = vi.fn<typeof fetch>(async () => new Response('ok'));
  vi.stubGlobal('fetch', fetcher);
  const { bindRuntimeFetch, setRuntimeLifetime } = await import('./runtime-fetch');
  setRuntimeLifetime('A'.repeat(22));
  const old = bindRuntimeFetch('A'.repeat(22));
  setRuntimeLifetime(undefined);
  setRuntimeLifetime('A'.repeat(22));
  await expect(old('/api/projects/project/execute/presentation')).rejects.toMatchObject({
    name: 'AbortError',
  });
  await bindRuntimeFetch('A'.repeat(22))('/api/projects/project/execute/presentation');
  expect(fetcher).toHaveBeenCalledTimes(1);
  setRuntimeLifetime(undefined);
});

test('a delayed tab claim cannot send an old start under a newer login', async () => {
  let grant!: () => void;
  let seen!: () => void;
  const observed = new Promise<void>((resolve) => (seen = resolve));
  vi.stubGlobal('navigator', {
    locks: {
      request: vi.fn((_name: string, _options: unknown, callback: (lock: object) => unknown) => {
        seen();
        return new Promise<void>((resolve) => {
          grant = () => {
            void callback({});
            resolve();
          };
        });
      }),
    },
  });
  const fetcher = vi.fn<typeof fetch>(async () => new Response('{}'));
  vi.stubGlobal('fetch', fetcher);
  const { runtimeFetch, setRuntimeLifetime } = await import('./runtime-fetch');
  setRuntimeLifetime('A'.repeat(22));
  const pending = runtimeFetch('/api/projects/project/execute/function/start', {
    method: 'POST',
    body: '{}',
  });
  await observed;
  setRuntimeLifetime('B'.repeat(22));
  grant();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetcher).not.toHaveBeenCalled();
  expect(sessionStorage.getItem('xtea-live-run:project')).toBeNull();
});

for (const cause of ['logout', 'new lifetime', 'caller abort'] as const)
  test(`RV-S12-CP2C2B2-W02: stalled tab claim releases request and activity on ${cause}`, async () => {
    let grant!: () => void;
    let seen!: () => void;
    const observed = new Promise<void>((resolve) => (seen = resolve));
    vi.stubGlobal('navigator', {
      locks: {
        request: vi.fn((_name: string, _options: unknown, callback: (lock: object) => unknown) => {
          seen();
          return new Promise<void>((resolve) => {
            grant = () => {
              void callback({});
              resolve();
            };
          });
        }),
      },
    });
    const fetcher = vi.fn<typeof fetch>(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetcher);
    const { releaseBoot } = await import('./activity');
    releaseBoot();
    const { runtimeFetch, setRuntimeLifetime } = await import('./runtime-fetch');
    setRuntimeLifetime('A'.repeat(22));
    const controller = new AbortController();
    const pending = runtimeFetch('/api/projects/project/execute/function/start', {
      method: 'POST',
      body: '{}',
      signal: controller.signal,
    });
    const cancelled = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await observed;
    expect(document.documentElement.dataset.xteaPending).toBe('1');
    if (cause === 'logout') setRuntimeLifetime(undefined);
    else if (cause === 'new lifetime') setRuntimeLifetime('B'.repeat(22));
    else controller.abort();
    // No grant yet: both the promise and activity must already be released.
    await cancelled;
    expect(document.documentElement.dataset.xteaPending).toBe('0');
    expect(fetcher).not.toHaveBeenCalled();
    grant();
    await Promise.resolve();
    await Promise.resolve();
    expect(fetcher).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('xtea-live-run:project')).toBeNull();
    setRuntimeLifetime(undefined);
  });

test('a transport ignoring abort cannot install a late old start or sign out a newer login', async () => {
  locks();
  let release!: (response: Response) => void;
  let sent!: () => void;
  const observed = new Promise<void>((resolve) => (sent = resolve));
  let signal: AbortSignal | undefined;
  const fetcher = vi.fn<typeof fetch>(async (_input, init) => {
    signal = init?.signal ?? undefined;
    sent();
    return new Promise<Response>((resolve) => (release = resolve));
  });
  vi.stubGlobal('fetch', fetcher);
  const listener = vi.fn();
  window.addEventListener('xtea-auth-required', listener);
  try {
    const { runtimeFetch, setRuntimeLifetime } = await import('./runtime-fetch');
    setRuntimeLifetime('A'.repeat(22));
    const pending = runtimeFetch('/api/projects/project/execute/function/start', {
      method: 'POST',
      body: '{}',
    });
    await observed;
    const marker = sessionStorage.getItem('xtea-live-run:project');
    expect(marker).toMatch(/^pending:/);
    expect(new Headers(fetcher.mock.calls[0]![1]?.headers).get('x-xtea-runtime-lifetime')).toBe(
      'A'.repeat(22),
    );
    setRuntimeLifetime('B'.repeat(22));
    expect(signal?.aborted).toBe(true);
    // The UI is released even if the transport never observes abort.
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    release(new Response('{}', { status: 401 }));
    await Promise.resolve();
    expect(sessionStorage.getItem('xtea-live-run:project')).toBe(marker);
    expect(listener).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener('xtea-auth-required', listener);
  }
});

test('malformed runtime start success and stale retained replies never erase an uncertain marker', async () => {
  locks();
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({ id: 'old-run', status: 'completed' }),
  );
  vi.stubGlobal('fetch', fetcher);
  const { runtimeFetch, setRuntimeLifetime } = await import('./runtime-fetch');
  setRuntimeLifetime('A'.repeat(22));
  await runtimeFetch('/api/projects/p/execute/f/start', {
    method: 'POST',
    body: JSON.stringify({ requestId: crypto.randomUUID() }),
  });
  const marker = sessionStorage.getItem('xtea-live-run:p');
  expect(marker).toMatch(/^pending:/);
  fetcher.mockResolvedValue(Response.json({ id: 'old-run', status: 'waiting' }));
  await runtimeFetch('/api/projects/p/execute/runs/old-run');
  expect(sessionStorage.getItem('xtea-live-run:p')).toBe(marker);
});

test('an older valid runtime start response cannot replace a newer pending marker', async () => {
  locks();
  let release!: (response: Response) => void;
  let sent!: () => void;
  const observed = new Promise<void>((resolve) => (sent = resolve));
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async () => {
      sent();
      return new Promise<Response>((resolve) => (release = resolve));
    }),
  );
  const { runtimeFetch, setRuntimeLifetime } = await import('./runtime-fetch');
  setRuntimeLifetime('A'.repeat(22));
  const pending = runtimeFetch('/api/projects/p/execute/f/start', {
    method: 'POST',
    body: JSON.stringify({ requestId: crypto.randomUUID() }),
  });
  await observed;
  sessionStorage.setItem('xtea-live-run:p', 'pending:newer');
  release(
    Response.json({ id: 'old-run', functionId: 'f', status: 'waiting', commits: 0, logs: [] }),
  );
  await pending;
  expect(sessionStorage.getItem('xtea-live-run:p')).toBe('pending:newer');
});

for (const status of [200, 409])
  test(`a delayed runtime start body cannot change a marker after authentication changes (${status})`, async () => {
    locks();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    let seen!: () => void;
    const observed = new Promise<void>((resolve) => (seen = resolve));
    const body = new ReadableStream<Uint8Array>({
      start: (value) => {
        controller = value;
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async () => {
        seen();
        return new Response(body, { status, headers: { 'content-type': 'application/json' } });
      }),
    );
    const { runtimeFetch, setRuntimeLifetime } = await import('./runtime-fetch');
    const requestId = crypto.randomUUID();
    setRuntimeLifetime('A'.repeat(22));
    const pending = runtimeFetch('/api/projects/p/execute/f/start', {
      method: 'POST',
      body: JSON.stringify({ requestId }),
    });
    await observed;
    const marker = sessionStorage.getItem('xtea-live-run:p');
    expect(marker).toMatch(/^pending:/);
    setRuntimeLifetime('B'.repeat(22));
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    const value =
      status === 200
        ? { id: 'late-run', status: 'waiting' }
        : { start: { requestId, disposition: 'not-dispatched' } };
    controller.enqueue(new TextEncoder().encode(JSON.stringify(value)));
    controller.close();
    await Promise.resolve();
    expect(sessionStorage.getItem('xtea-live-run:p')).toBe(marker);
  });

test('a stalled runtime 404 authentication body is bounded without a false logout', async () => {
  vi.useFakeTimers();
  try {
    locks();
    let bodyController!: ReadableStreamDefaultController<Uint8Array>;
    let seen!: () => void;
    const observed = new Promise<void>((resolve) => (seen = resolve));
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        bodyController = controller;
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        if (String(input) !== '/api/auth/session') return new Response('{}', { status: 404 });
        seen();
        return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
      }),
    );
    const listener = vi.fn();
    window.addEventListener('xtea-auth-required', listener);
    try {
      const { runtimeFetch, setRuntimeLifetime } = await import('./runtime-fetch');
      setRuntimeLifetime('A'.repeat(22));
      const pending = runtimeFetch('/api/projects/p/execute/runs/missing');
      await observed;
      await vi.advanceTimersByTimeAsync(5000);
      expect((await pending).status).toBe(404);
      expect(listener).not.toHaveBeenCalled();
      bodyController.close();
    } finally {
      window.removeEventListener('xtea-auth-required', listener);
    }
  } finally {
    vi.useRealTimers();
  }
});

test('a late old 404 authentication probe cannot sign out a new runtime lifetime', async () => {
  locks();
  let release!: (response: Response) => void;
  let entered!: () => void;
  const observed = new Promise<void>((resolve) => (entered = resolve));
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      if (String(input) !== '/api/auth/session') return new Response('{}', { status: 404 });
      entered();
      return new Promise<Response>((resolve) => (release = resolve));
    }),
  );
  const listener = vi.fn();
  window.addEventListener('xtea-auth-required', listener);
  try {
    const { runtimeFetch, setRuntimeLifetime } = await import('./runtime-fetch');
    setRuntimeLifetime('A'.repeat(22));
    const pending = runtimeFetch('/api/projects/p/execute/runs/missing');
    await observed;
    setRuntimeLifetime('B'.repeat(22));
    // A probe that ignores abort cannot keep the old request pending.
    expect((await pending).status).toBe(404);
    release(Response.json({ authenticated: false }));
    await Promise.resolve();
    expect(listener).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener('xtea-auth-required', listener);
  }
});

test('a retained 404 notices a different authenticated lifetime for the same user but not a malformed probe', async () => {
  locks();
  let probe: unknown = {
    authenticated: true,
    user: { role: 'runtime', id: 'alice', project: 'p' },
    runtimeLifetime: 'B'.repeat(22),
  };
  const fetcher = vi.fn<typeof fetch>(async (input) =>
    String(input) === '/api/auth/session'
      ? Response.json(probe)
      : new Response('{}', { status: 404 }),
  );
  vi.stubGlobal('fetch', fetcher);
  const listener = vi.fn();
  window.addEventListener('xtea-auth-required', listener);
  try {
    const { runtimeFetch, setRuntimeLifetime } = await import('./runtime-fetch');
    setRuntimeLifetime('A'.repeat(22));
    expect((await runtimeFetch('/api/projects/p/execute/runs/missing')).status).toBe(404);
    expect(listener).toHaveBeenCalledTimes(1);
    listener.mockClear();
    probe = { authenticated: true, user: { role: 'runtime' }, runtimeLifetime: 'malformed' };
    expect((await runtimeFetch('/api/projects/p/execute/runs/missing')).status).toBe(404);
    expect(listener).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener('xtea-auth-required', listener);
  }
});

for (const previous of [null, 'earlier-run'])
  test(`a request-bound pre-dispatch refusal restores its earlier marker (${previous ?? 'none'})`, async () => {
    locks();
    const requestId = crypto.randomUUID();
    if (previous) sessionStorage.setItem('xtea-live-run:project', previous);
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async () =>
        Response.json(
          {
            error: 'stale definition',
            start: { requestId, disposition: 'not-dispatched' },
          },
          { status: 409 },
        ),
      ),
    );
    const { runtimeFetch, setRuntimeLifetime, runtimeStartNotDispatched } =
      await import('./runtime-fetch');
    setRuntimeLifetime('A'.repeat(22));
    const response = await runtimeFetch('/api/projects/project/execute/f/start', {
      method: 'POST',
      body: JSON.stringify({ requestId, definitionRevision: 2, parameters: {} }),
    });
    expect(await runtimeStartNotDispatched(response, requestId)).toBe(true);
    expect(sessionStorage.getItem('xtea-live-run:project')).toBe(previous);
  });

for (const kind of [
  'post-commit-409',
  'wrong-id',
  'wrong-disposition',
  'malformed',
  '401',
  '500',
] as const)
  test(`an unproven runtime start failure remains uncertain (${kind})`, async () => {
    locks();
    const requestId = crypto.randomUUID();
    const body =
      kind === 'wrong-id'
        ? { start: { requestId: crypto.randomUUID(), disposition: 'not-dispatched' } }
        : kind === 'wrong-disposition'
          ? { start: { requestId, disposition: 'unknown' } }
          : { error: 'operation may have committed' };
    const status = kind === '401' ? 401 : kind === '500' ? 500 : 409;
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async () =>
        kind === 'malformed'
          ? new Response('not-json', { status })
          : Response.json(body, { status }),
      ),
    );
    const { runtimeFetch, setRuntimeLifetime, runtimeStartNotDispatched } =
      await import('./runtime-fetch');
    setRuntimeLifetime('A'.repeat(22));
    const response = await runtimeFetch('/api/projects/project/execute/f/start', {
      method: 'POST',
      body: JSON.stringify({ requestId, definitionRevision: 1, parameters: {} }),
    });
    expect(await runtimeStartNotDispatched(response, requestId)).toBe(false);
    expect(sessionStorage.getItem('xtea-live-run:project')).toMatch(/^pending:/);
  });

test('a late pre-dispatch refusal cannot clear a newer marker; owner never consumes the runtime disposition', async () => {
  locks();
  const requestId = crypto.randomUUID();
  let release!: (response: Response) => void;
  let sent!: () => void;
  const observed = new Promise<void>((resolve) => (sent = resolve));
  const fetcher = vi.fn<typeof fetch>(async () => {
    sent();
    return new Promise<Response>((resolve) => (release = resolve));
  });
  vi.stubGlobal('fetch', fetcher);
  const { runtimeFetch, setRuntimeLifetime } = await import('./runtime-fetch');
  setRuntimeLifetime('A'.repeat(22));
  const pending = runtimeFetch('/api/projects/project/execute/f/start', {
    method: 'POST',
    body: JSON.stringify({ requestId }),
  });
  await observed;
  sessionStorage.setItem('xtea-live-run:project', 'pending:newer');
  release(Response.json({ start: { requestId, disposition: 'not-dispatched' } }, { status: 409 }));
  await pending;
  expect(sessionStorage.getItem('xtea-live-run:project')).toBe('pending:newer');
  setRuntimeLifetime(undefined);
  fetcher.mockResolvedValue(
    Response.json({ start: { requestId, disposition: 'not-dispatched' } }, { status: 409 }),
  );
  await runtimeFetch('/api/projects/project/execute/f/start', {
    method: 'POST',
    body: JSON.stringify({ requestId }),
  });
  expect(sessionStorage.getItem('xtea-live-run:project')).toMatch(/^pending:/);
});

test('explicit runtime acknowledgement clears only the captured project marker and never a newer start', async () => {
  const { captureRuntimeAcknowledgement } = await import('./runtime-fetch');
  sessionStorage.setItem('xtea-live-run:p', 'pending:old');
  sessionStorage.setItem('xtea-live-run:q', 'pending:other');
  const old = captureRuntimeAcknowledgement('p');
  expect(sessionStorage.getItem('xtea-live-run:p')).toBe('pending:old');
  sessionStorage.setItem('xtea-live-run:p', 'pending:new');
  old();
  expect(sessionStorage.getItem('xtea-live-run:p')).toBe('pending:new');
  const current = captureRuntimeAcknowledgement('p');
  current();
  current();
  expect(sessionStorage.getItem('xtea-live-run:p')).toBeNull();
  expect(sessionStorage.getItem('xtea-live-run:q')).toBe('pending:other');
});

test('runtime start markers and acknowledgement are tied to the exact request', async () => {
  locks();
  let release!: (response: Response) => void;
  let sent!: () => void;
  const observed = new Promise<void>((resolve) => (sent = resolve));
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async () => {
      sent();
      return new Promise<Response>((resolve) => (release = resolve));
    }),
  );
  const { runtimeFetch, setRuntimeLifetime, runtimeStartMarker, captureRuntimeAcknowledgement } =
    await import('./runtime-fetch');
  const requestId = crypto.randomUUID();
  setRuntimeLifetime('A'.repeat(22));
  const pending = runtimeFetch('/api/projects/project/execute/f/start', {
    method: 'POST',
    body: JSON.stringify({ requestId }),
  });
  await observed;
  expect(sessionStorage.getItem('xtea-live-run:project')).toBe(runtimeStartMarker(requestId));
  const acknowledge = captureRuntimeAcknowledgement('project', runtimeStartMarker(requestId));
  sessionStorage.setItem('xtea-live-run:project', 'pending:newer');
  expect(acknowledge()).toBe(false);
  expect(sessionStorage.getItem('xtea-live-run:project')).toBe('pending:newer');
  release(Response.json({ error: 'projection failed' }, { status: 409 }));
  await pending;
  expect(acknowledge()).toBe(false);
  setRuntimeLifetime(undefined);
});

test.each([
  ['aggregate', false],
  ['aggregate/open', false],
  ['aggregate', true],
] as const)(
  'a retained %s launch (flat=%s) records its run; key reads do not claim a start',
  async (path, flat) => {
    locks();
    const { runtimeFetch, setRuntimeLifetime, runtimeStartMarker } =
      await import('./runtime-fetch');
    setRuntimeLifetime('A'.repeat(22));
    const requestId = crypto.randomUUID();
    const runId = crypto.randomUUID();
    const key = 'xtea-live-run:project';
    const transport = vi.fn<typeof fetch>(async () => {
      expect(sessionStorage.getItem(key)).toBe(runtimeStartMarker(requestId));
      return Response.json({ id: runId, functionId: 'f', status: 'waiting', commits: 0, logs: [] });
    });
    vi.stubGlobal('fetch', transport);
    await runtimeFetch('/api/projects/project/execute/f/' + path, {
      method: 'POST',
      ...(flat && {
        headers: { 'X-Xtea-Aggregate-Open': requestId, 'X-Xtea-Definition-Revision': '1' },
      }),
      body: JSON.stringify(
        flat ? { CODE: 'A' } : { requestId, definitionRevision: 1, parameters: {} },
      ),
    });
    expect(sessionStorage.getItem(key)).toBe(runId);
    transport.mockImplementationOnce(async () => {
      expect(sessionStorage.getItem(key)).toBe(runId);
      return Response.json({ header: {} });
    });
    await runtimeFetch('/api/projects/project/execute/f/aggregate', {
      method: 'POST',
      body: JSON.stringify({ requestId, definitionRevision: 'natural key' }),
    });
    expect(sessionStorage.getItem(key)).toBe(runId);
  },
);

test('runtime retirement gates a successor until confirmed disposal, including StrictMode-style no-op cleanup', async () => {
  vi.useFakeTimers();
  try {
    const { RuntimeRetirementBarrier } = await import('./runtime-fetch');
    const barrier = new RuntimeRetirementBarrier(5000);
    let release!: () => void;
    const order: string[] = [];
    barrier.retire(async () => {
      order.push('strict replay');
    });
    barrier.retire(async () => {
      order.push('dispose requested');
      await new Promise<void>((resolve) => (release = resolve));
      order.push('dispose confirmed');
    });
    const next = barrier.wait().then(() => order.push('start'));
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(['strict replay', 'dispose requested']);
    release();
    await next;
    expect(order).toEqual(['strict replay', 'dispose requested', 'dispose confirmed', 'start']);
    barrier.close();
  } finally {
    vi.useRealTimers();
  }
});

test('RV-S12-CP2C2B2-W01: a failure during another retirement wait is never retried implicitly', async () => {
  vi.useFakeTimers();
  try {
    const { RuntimeRetirementBarrier } = await import('./runtime-fetch');
    const barrier = new RuntimeRetirementBarrier(5000);
    let release!: () => void;
    let attempts = 0;
    let starts = 0;
    barrier.retire(async () => {
      await new Promise<void>((resolve) => (release = resolve));
    });
    barrier.retire(async () => {
      attempts++;
      if (attempts === 1) throw Error('second predecessor failed');
    });
    const first = barrier.wait().then(() => starts++);
    const failed = expect(first).rejects.toThrow('second predecessor failed');
    await vi.advanceTimersByTimeAsync(0);
    await failed;
    expect(attempts).toBe(1);
    expect(starts).toBe(0);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts).toBe(1);
    expect(starts).toBe(0);
    // Only a separate, explicit successor attempt may retry the failure.
    const second = barrier.wait().then(() => starts++);
    await vi.advanceTimersByTimeAsync(0);
    await second;
    expect(attempts).toBe(2);
    expect(starts).toBe(1);
    barrier.close();
  } finally {
    vi.useRealTimers();
  }
});

test('timed-out disposal aborts without a hidden successor and needs an explicit retry', async () => {
  vi.useFakeTimers();
  try {
    const { RuntimeRetirementBarrier } = await import('./runtime-fetch');
    const barrier = new RuntimeRetirementBarrier(50);
    let release!: () => void;
    let calls = 0;
    let signal: AbortSignal | undefined;
    barrier.retire(async (current) => {
      calls++;
      signal = current;
      if (calls === 1) await new Promise<void>((resolve) => (release = resolve));
    });
    let starts = 0;
    const first = barrier.wait().then(() => starts++);
    const failed = expect(first).rejects.toThrow('前の処理');
    await vi.advanceTimersByTimeAsync(50);
    await failed;
    expect(signal?.aborted).toBe(true);
    expect(starts).toBe(0);
    release(); // Even an abort-ignoring callback completing late cannot start the successor.
    await Promise.resolve();
    expect(starts).toBe(0);
    expect(calls).toBe(1);
    const retry = barrier.wait().then(() => starts++);
    await vi.advanceTimersByTimeAsync(0);
    await retry;
    expect(calls).toBe(2);
    expect(starts).toBe(1);
    barrier.close();
  } finally {
    vi.useRealTimers();
  }
});

test('retirement timeout while tab acquisition is stalled never sends the delayed DELETE or successor start', async () => {
  vi.useFakeTimers();
  try {
    let grant!: () => void;
    let observed!: () => void;
    const seen = new Promise<void>((resolve) => (observed = resolve));
    vi.stubGlobal('navigator', {
      locks: {
        request: vi.fn((_name: string, _options: unknown, callback: (lock: object) => unknown) => {
          observed();
          return new Promise<void>((resolve) => {
            grant = () => {
              void callback({});
              resolve();
            };
          });
        }),
      },
    });
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({ id: 'run', status: 'cancelled' }),
    );
    vi.stubGlobal('fetch', fetcher);
    const { RuntimeRetirementBarrier, runtimeFetch, setRuntimeLifetime } =
      await import('./runtime-fetch');
    setRuntimeLifetime('A'.repeat(22));
    const barrier = new RuntimeRetirementBarrier(50);
    barrier.retire(async (signal) => {
      const response = await runtimeFetch('/api/projects/project/execute/runs/run', {
        method: 'DELETE',
        body: '{}',
        signal,
      });
      if (!response.ok) throw Error('disposal failed');
    });
    let starts = 0;
    const successor = barrier.wait().then(() => starts++);
    const failed = expect(successor).rejects.toThrow('前の処理');
    await vi.advanceTimersByTimeAsync(0);
    await seen;
    await vi.advanceTimersByTimeAsync(50);
    await failed;
    grant();
    await Promise.resolve();
    await Promise.resolve();
    expect(fetcher).not.toHaveBeenCalled();
    expect(starts).toBe(0);
    barrier.close();
    setRuntimeLifetime(undefined);
  } finally {
    vi.useRealTimers();
  }
});

test('closing a login aborts a held retirement without carrying its lock to a fresh lifetime', async () => {
  vi.useFakeTimers();
  try {
    const { RuntimeRetirementBarrier } = await import('./runtime-fetch');
    const old = new RuntimeRetirementBarrier(5000);
    let release!: () => void;
    let signal: AbortSignal | undefined;
    old.retire(async (current) => {
      signal = current;
      await new Promise<void>((resolve) => (release = resolve));
    });
    let starts = 0;
    const waiting = old.wait().then(() => starts++);
    const cancelled = expect(waiting).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(0);
    old.close();
    await cancelled;
    expect(signal?.aborted).toBe(true);
    release();
    await Promise.resolve();
    expect(starts).toBe(0);
    const fresh = new RuntimeRetirementBarrier(5000);
    await expect(fresh.wait()).resolves.toBeUndefined();
    fresh.close();
  } finally {
    vi.useRealTimers();
  }
});

test('failed disposal remains retryable, while a closed login lifetime cannot release an old successor', async () => {
  vi.useFakeTimers();
  try {
    const { RuntimeRetirementBarrier } = await import('./runtime-fetch');
    const old = new RuntimeRetirementBarrier(5000);
    let calls = 0;
    old.retire(async () => {
      calls++;
      throw Error('offline');
    });
    const first = old.wait();
    const failed = expect(first).rejects.toThrow('offline');
    await vi.advanceTimersByTimeAsync(0);
    await failed;
    expect(calls).toBe(1);
    const second = old.wait();
    const failedAgain = expect(second).rejects.toThrow('offline');
    await vi.advanceTimersByTimeAsync(0);
    await failedAgain;
    expect(calls).toBe(2);
    old.close();
    await expect(old.wait()).rejects.toThrow('認証セッション');
    const fresh = new RuntimeRetirementBarrier(5000);
    await expect(fresh.wait()).resolves.toBeUndefined();
    fresh.close();
  } finally {
    vi.useRealTimers();
  }
});

test('detached and run markers are scoped by project/user, retain exact ownership and preserve owner keys', async () => {
  const first = await import('./runtime-fetch');
  const alice = { id: 'alice', project: 'project' };
  const intent = {
    lifetime: 'A'.repeat(22),
    requestId: crypto.randomUUID(),
    functionId: 'edit',
    instance: crypto.randomUUID(),
    processId: 1,
    startedAt: Date.now(),
    attemptId: crypto.randomUUID(),
  };
  first.setRuntimeLifetime(intent.lifetime, alice);
  const oldFetch = first.bindRuntimeFetch(intent.lifetime);
  const marker = first.markDetachedRuntimeStart('project', oldFetch, intent);
  sessionStorage.setItem(
    first.runtimeMarkerKey('project', oldFetch),
    first.runtimeStartMarker(intent.requestId),
  );
  sessionStorage.setItem('xtea-live-run:project', 'owner-run');
  sessionStorage.setItem('xtea-detached-start:project', 'legacy-unscoped');
  expect(first.captureRuntimeAcknowledgement('project', undefined, oldFetch)()).toBe(true);
  expect(first.hasUnknownDetachedRuntimeStart('project', oldFetch)).toBe(true);
  vi.resetModules();
  const reloaded = await import('./runtime-fetch');
  reloaded.setRuntimeLifetime('B'.repeat(22), { id: 'bob', project: 'project' });
  const bobFetch = reloaded.bindRuntimeFetch('B'.repeat(22));
  expect(reloaded.hasUnknownDetachedRuntimeStart('project', bobFetch)).toBe(false);
  expect(await reloaded.lostRuntime('project', false, bobFetch)).toBe(false);
  reloaded.setRuntimeLifetime('D'.repeat(22), { id: 'alice', project: 'other' });
  const otherProject = reloaded.bindRuntimeFetch('D'.repeat(22));
  expect(reloaded.hasUnknownDetachedRuntimeStart('other', otherProject)).toBe(false);
  expect(() => reloaded.hasUnknownDetachedRuntimeStart('project', otherProject)).toThrow(
    'プロジェクト',
  );
  expect(() => reloaded.captureRuntimeAcknowledgement('project', undefined, otherProject)).toThrow(
    'プロジェクト',
  );
  reloaded.clearDetachedRuntimeStartAfterLogout('project', 'bob', intent.lifetime);
  expect(sessionStorage.getItem('xtea-detached-start:project:alice')).toBe(marker);
  reloaded.setRuntimeLifetime('C'.repeat(22), alice);
  const newFetch = reloaded.bindRuntimeFetch('C'.repeat(22));
  expect(reloaded.hasUnknownDetachedRuntimeStart('project', newFetch)).toBe(true);
  reloaded.clearDetachedRuntimeStartAfterLogout('project', 'alice', 'C'.repeat(22));
  expect(reloaded.hasUnknownDetachedRuntimeStart('project', newFetch)).toBe(true);
  reloaded.clearDetachedRuntimeStartAfterLogout('project', 'alice', intent.lifetime);
  expect(reloaded.hasUnknownDetachedRuntimeStart('project', newFetch)).toBe(false);
  const newerIntent = { ...intent, lifetime: 'C'.repeat(22), requestId: crypto.randomUUID() };
  const newer = reloaded.markDetachedRuntimeStart('project', newFetch, newerIntent);
  const signal = new AbortController().signal;
  await expect(
    reloaded.confirmDetachedRuntimeStart(
      'project',
      marker,
      newFetch,
      intent,
      crypto.randomUUID(),
      signal,
    ),
  ).rejects.toThrow('保存状況');
  const runId = crypto.randomUUID();
  const confirmFetch = Object.assign(
    vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        confirmed: true,
        attemptId: newerIntent.attemptId,
        runId,
      }),
    ),
    { runtimeIdentity: alice },
  );
  await reloaded.confirmDetachedRuntimeStart(
    'project',
    newer,
    confirmFetch,
    newerIntent,
    runId,
    signal,
  );
  expect(sessionStorage.getItem('xtea-live-run:project')).toBe('owner-run');
  expect(sessionStorage.getItem('xtea-detached-start:project')).toBe('legacy-unscoped');
  sessionStorage.setItem('xtea-detached-start:project:alice', 'malformed');
  expect(reloaded.readDetachedRuntimeMarker('project', newFetch)?.intent).toBeUndefined();
  sessionStorage.setItem('xtea-detached-start:project:alice', '');
  expect(reloaded.hasUnknownDetachedRuntimeStart('project', newFetch)).toBe(true);
});

test('the registry restores a manually deleted marker without exposing it to another user', async () => {
  const runtime = await import('./runtime-fetch');
  const intent = {
    lifetime: 'A'.repeat(22),
    requestId: crypto.randomUUID(),
    functionId: 'edit',
    instance: crypto.randomUUID(),
    processId: 1,
    startedAt: Date.now(),
    attemptId: crypto.randomUUID(),
  };
  const alice = Object.assign(
    vi.fn<typeof fetch>(async () => Response.json({ marker: intent, acknowledged: false })),
    { runtimeIdentity: { id: 'alice', project: 'project' } },
  );
  const restored = await runtime.syncDetachedRuntimeMarker('project', alice);
  expect(restored.marker?.intent).toEqual(intent);
  expect(sessionStorage.getItem('xtea-detached-start:project:alice')).toBe(JSON.stringify(intent));
  const bob = Object.assign(
    vi.fn<typeof fetch>().mockResolvedValue(Response.json({ marker: null, acknowledged: false })),
    { runtimeIdentity: { id: 'bob', project: 'project' } },
  );
  expect(await runtime.syncDetachedRuntimeMarker('project', bob)).toEqual({
    marker: undefined,
    cleared: false,
  });
  const offline = Object.assign(
    vi.fn<typeof fetch>(async () => Response.json({}, { status: 503 })),
    { runtimeIdentity: { id: 'alice', project: 'project' } },
  );
  await expect(runtime.syncDetachedRuntimeMarker('project', offline)).rejects.toThrow('再起動');
  expect(sessionStorage.getItem('xtea-detached-start:project:alice')).toBe(JSON.stringify(intent));
  sessionStorage.setItem('xtea-detached-start:project:alice', 'tampered');
  const malformed = Object.assign(
    vi.fn<typeof fetch>(async () => Response.json({ marker: null })),
    { runtimeIdentity: { id: 'alice', project: 'project' } },
  );
  await expect(runtime.syncDetachedRuntimeMarker('project', malformed)).rejects.toThrow('再起動');
  expect(sessionStorage.getItem('xtea-detached-start:project:alice')).toBe('tampered');
  expect((await runtime.syncDetachedRuntimeMarker('project', alice)).marker?.intent).toEqual(
    intent,
  );
  expect(sessionStorage.getItem('xtea-detached-start:project:alice')).toBe(JSON.stringify(intent));
  const empty = Object.assign(
    vi.fn<typeof fetch>(async () => Response.json({ marker: null, acknowledged: false })),
    { runtimeIdentity: { id: 'alice', project: 'project' } },
  );
  expect(await runtime.syncDetachedRuntimeMarker('project', empty)).toEqual({
    marker: undefined,
    cleared: true,
  });
  expect(sessionStorage.getItem('xtea-detached-start:project:alice')).toBeNull();
  expect(await runtime.syncDetachedRuntimeMarker('project', empty)).toEqual({
    marker: undefined,
    cleared: false,
  });
});

test('a late registry response never clears a marker edited while it was in flight', async () => {
  const runtime = await import('./runtime-fetch');
  const key = 'xtea-detached-start:project:alice';
  sessionStorage.setItem(key, 'old damaged marker');
  let release!: (response: Response) => void;
  const fetcher = Object.assign(
    vi.fn<typeof fetch>(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    ),
    { runtimeIdentity: { id: 'alice', project: 'project' } },
  );
  const pending = runtime.syncDetachedRuntimeMarker('project', fetcher);
  sessionStorage.setItem(key, 'newer marker');
  release(Response.json({ marker: null, acknowledged: false }));
  await expect(pending).rejects.toThrow('もう一度確認');
  expect(sessionStorage.getItem(key)).toBe('newer marker');
});

test('explicit acknowledgement is recorded on the exact row but cannot clear its marker', async () => {
  const runtime = await import('./runtime-fetch');
  const intent = {
    attemptId: crypto.randomUUID(),
    lifetime: 'A'.repeat(22),
    requestId: crypto.randomUUID(),
    functionId: 'edit',
    instance: crypto.randomUUID(),
    processId: 1,
    startedAt: Date.now(),
  };
  const fetcher = Object.assign(
    vi.fn<typeof fetch>(async () =>
      Response.json({ acknowledged: true, attemptId: intent.attemptId }),
    ),
    { runtimeIdentity: { id: 'alice', project: 'project' } },
  );
  runtime.markDetachedRuntimeStart('project', fetcher, intent);
  const marker = runtime.readDetachedRuntimeMarker('project', fetcher)!;
  await runtime.acknowledgeDetachedRuntimeStart('project', fetcher, marker);
  expect(JSON.parse(String(fetcher.mock.calls[0]![1]?.body))).toEqual({
    attemptId: intent.attemptId,
  });
  expect(runtime.hasUnknownDetachedRuntimeStart('project', fetcher)).toBe(true);
  fetcher.mockResolvedValueOnce(
    Response.json({ acknowledged: true, attemptId: crypto.randomUUID() }),
  );
  await expect(runtime.acknowledgeDetachedRuntimeStart('project', fetcher, marker)).rejects.toThrow(
    '記録',
  );
  expect(runtime.hasUnknownDetachedRuntimeStart('project', fetcher)).toBe(true);
});

test('only matching server-ended evidence clears the captured detached marker', async () => {
  const runtime = await import('./runtime-fetch');
  const identity = { id: 'alice', project: 'project' };
  const intent = {
    lifetime: 'A'.repeat(22),
    requestId: crypto.randomUUID(),
    functionId: 'edit',
    instance: crypto.randomUUID(),
    processId: 1,
    startedAt: Date.now(),
    attemptId: crypto.randomUUID(),
  };
  const fetcher = Object.assign(vi.fn<typeof fetch>(), { runtimeIdentity: identity });
  runtime.markDetachedRuntimeStart('project', fetcher, intent);
  const marker = runtime.readDetachedRuntimeMarker('project', fetcher)!;
  fetcher.mockResolvedValueOnce(Response.json({ status: 'alive', attemptId: intent.attemptId }));
  expect(await runtime.recoverDetachedRuntimeStart('project', fetcher, marker, 'check')).toEqual({
    status: 'alive',
  });
  expect(runtime.hasUnknownDetachedRuntimeStart('project', fetcher)).toBe(true);
  fetcher.mockResolvedValueOnce(
    Response.json({
      status: 'unavailable',
      attemptId: intent.attemptId,
      other: { processId: intent.processId, startedAt: intent.startedAt },
    }),
  );
  await expect(
    runtime.recoverDetachedRuntimeStart('project', fetcher, marker, 'check'),
  ).rejects.toThrow('前のセッションを確認できません');
  expect(runtime.hasUnknownDetachedRuntimeStart('project', fetcher)).toBe(true);
  fetcher.mockResolvedValueOnce(Response.json({ status: 'ended', attemptId: crypto.randomUUID() }));
  await expect(
    runtime.recoverDetachedRuntimeStart('project', fetcher, marker, 'end'),
  ).rejects.toThrow();
  expect(runtime.hasUnknownDetachedRuntimeStart('project', fetcher)).toBe(true);
  let release!: (response: Response) => void;
  fetcher.mockImplementationOnce(() => new Promise<Response>((resolve) => (release = resolve)));
  const pending = runtime.recoverDetachedRuntimeStart('project', fetcher, marker, 'end');
  sessionStorage.setItem(marker.key, 'newer marker');
  release(Response.json({ status: 'ended', attemptId: intent.attemptId }));
  await expect(pending).rejects.toThrow('保存状況');
  expect(sessionStorage.getItem(marker.key)).toBe('newer marker');
  const calls = fetcher.mock.calls.length;
  await expect(
    runtime.recoverDetachedRuntimeStart('project', fetcher, marker, 'end'),
  ).rejects.toThrow('保存状況');
  expect(fetcher).toHaveBeenCalledTimes(calls);
  sessionStorage.setItem(marker.key, marker.raw);
  fetcher.mockResolvedValueOnce(Response.json({ status: 'ended', attemptId: intent.attemptId }));
  expect(await runtime.recoverDetachedRuntimeStart('project', fetcher, marker, 'end')).toEqual({
    status: 'ended',
  });
  expect(sessionStorage.getItem(marker.key)).toBeNull();
});

test('session end waits without retry, clears known failed retirements and rejects late old-generation cleanup', async () => {
  const { RuntimeRetirementBarrier } = await import('./runtime-fetch');
  const barrier = new RuntimeRetirementBarrier(5000);
  const old = barrier.sessionGeneration;
  let release!: () => void;
  let attempts = 0;
  let earlyFailures = 0;
  barrier.retire(
    async () => {
      earlyFailures++;
      throw Error('already failed');
    },
    { generation: old, canEndSession: () => true },
  );
  barrier.retire(
    async () => {
      attempts++;
      await new Promise<void>((resolve) => (release = resolve));
      throw Error('lost DELETE response');
    },
    { generation: old, canEndSession: () => true },
  );
  let settled = false;
  const ending = barrier.settleForSessionEnd().then(() => {
    settled = true;
  });
  await vi.waitFor(() => expect(attempts).toBe(1));
  expect(settled).toBe(false);
  expect(() => barrier.confirmSessionEnd()).toThrow();
  release();
  await ending;
  expect(attempts).toBe(1);
  expect(earlyFailures).toBe(1); // Settling another entry did not retry this failure.
  barrier.confirmSessionEnd();
  let stale = false;
  barrier.retire(
    async () => {
      stale = true;
    },
    { generation: old },
  );
  barrier.markStartUncertain({}, old);
  await expect(barrier.wait()).resolves.toBeUndefined();
  await expect(barrier.settleForSessionEnd()).resolves.toBeUndefined();
  expect(stale).toBe(false);
  expect(barrier.sessionGeneration).not.toBe(old);
  barrier.close();
});

test('session end refuses unknown starts and failed retirements that cannot prove a known run', async () => {
  const { RuntimeRetirementBarrier } = await import('./runtime-fetch');
  const unknown = new RuntimeRetirementBarrier(5000);
  unknown.markStartUncertain({});
  await expect(unknown.settleForSessionEnd()).rejects.toThrow('起動結果');
  expect(() => unknown.confirmSessionEnd()).toThrow('起動結果');
  unknown.close();
  const unsafe = new RuntimeRetirementBarrier(5000);
  unsafe.retire(async () => {
    throw Error('unknown');
  });
  await expect(unsafe.settleForSessionEnd()).rejects.toThrow('起動結果');
  expect(() => unsafe.confirmSessionEnd()).toThrow('起動結果');
  unsafe.close();
});

test('a browser that cannot isolate tab identities fails closed before a runtime request', async () => {
  vi.stubGlobal('navigator', {});
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  const { runtimeFetch } = await import('./runtime-fetch');
  await expect(runtimeFetch('/api/projects/project/execute')).rejects.toThrow('タブを分離');
  expect(fetcher).not.toHaveBeenCalled();
});
