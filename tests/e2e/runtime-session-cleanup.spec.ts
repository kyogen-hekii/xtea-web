import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type BrowserContext,
  type Request,
} from './support/runtime-test';
import { executionFixture } from '../fixtures/execution';
import { settled } from './support/settle';
import { RuntimeSessionCleanup } from './support/runtime-session-cleanup';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';

type Previous = {
  base: string;
  run: string;
  list: string;
  owners: { cookie: string; tab: string; session: string }[];
};
let previous: Previous;

async function application(request: APIRequestContext, name: string, waiting = false) {
  const f = executionFixture(name);
  if (waiting)
    f.root.scripts[0]!.text = `
      var op=instance.createTableOperator('Insert','${f.table.id}');
      op.setValueOf('ID',1);op.setValueOf('COUNT',2);op.execute();
      var dialog=session.getOptionDialog();dialog.addOption('Finish');dialog.request('Lost response');
      instance.commit();
    `;
  const { project } = await (await request.post('/api/projects', { data: { name } })).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await request.put(base + '/application', { data: { revision: 0, definition: f.definition } })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await request.post(base + '/application/apply', {
        data: { revision: 1, documentId: f.document.id },
      })
    ).ok(),
  ).toBe(true);
  return { ...f, base };
}
const fakeResponse = (url: string, status: number, body: unknown = {}) =>
  ({
    url: () => url,
    status: () => status,
    ok: () => status >= 200 && status < 300,
    headers: () => ({ 'content-type': 'application/json' }),
    json: async () => body,
    text: async () => JSON.stringify(body),
  }) as unknown as APIResponse;
const cleanupTransport = (api: Pick<APIRequestContext, 'get' | 'delete' | 'dispose'>) =>
  ({
    request: { newContext: async () => api },
  }) as unknown as Pick<typeof import('@playwright/test'), 'request'>;
const cookieOf = async (request: APIRequestContext) =>
  (await request.storageState()).cookies.find((cookie) => cookie.name === 'xtea-runtime')!.value;

test('test-owned API and browser sessions deliberately outlive the body, with an uncommitted waiting invocation', async ({
  page,
  context,
  request,
  runtimeTab,
}) => {
  const f = executionFixture('CleanupBoundary');
  f.root.scripts[0]!.text = `
    var op=instance.createTableOperator('Insert','${f.table.id}');op.setValueOf('ID',1);op.setValueOf('COUNT',2);op.execute();
    var dialog=session.getOptionDialog();dialog.addOption('Finish');dialog.request('Cleanup pending');
    instance.commit();
  `;
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Session cleanup boundary' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: f.document.id },
      })
    ).ok(),
  ).toBe(true);
  const primary = await (await page.request.get(base + '/execute')).json();
  const apiOnly = await (await request.get(base + '/execute')).json();
  const extra = await context.newPage();
  await extra.goto('/');
  await settled(extra);
  const browserTab = await extra.evaluate(() => sessionStorage.getItem('xtea-runtime-tab'));
  expect(browserTab).toBeTruthy();
  expect(browserTab).not.toBe(runtimeTab);
  // The context header intentionally names the primary API-compatible tab. Give
  // this additional page its own header rather than overriding its browser owner.
  await extra.setExtraHTTPHeaders({ 'X-Xtea-Tab': browserTab! });
  const boot = extra.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === base + '/execute' &&
      response.request().method() === 'GET',
  );
  await extra.goto('/#/projects/' + project.id + '/run');
  const browserOnly = await (await boot).json();
  previous = {
    base,
    list: f.document.functions.find((fn) => fn.type === 'XF100')!.id,
    run: '',
    owners: [
      { cookie: await cookieOf(page.request), tab: runtimeTab, session: primary.session.id },
      { cookie: await cookieOf(request), tab: runtimeTab, session: apiOnly.session.id },
      { cookie: await cookieOf(page.request), tab: browserTab!, session: browserOnly.session.id },
    ],
  };
  expect(new Set(previous.owners.map((owner) => owner.session)).size).toBe(3);
  const started = await (
    await page.request.post(base + '/execute/' + f.root.id + '/start', {
      data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
    })
  ).json();
  expect(started.status, started.error).toBe('waiting');
  previous.run = started.id;
  // Intentionally no DELETE/Session End here: the shared fixture must cancel and
  // release each exact cookie/tab/project owner after the test body and page close.
});

test('the next test sees cancelled work, rolled-back rows and fresh identities for all previous owners', async ({
  request,
}) => {
  expect(previous).toBeDefined();
  const headers = (owner: Previous['owners'][number]) => ({
    Cookie: 'xtea-runtime=' + owner.cookie,
    'X-Xtea-Tab': owner.tab,
  });
  const run = await (
    await request.get(previous.base + '/execute/runs/' + previous.run, {
      headers: headers(previous.owners[0]!),
    })
  ).json();
  expect(run.status, run.error).toBe('cancelled');
  for (const owner of previous.owners) {
    const response = await request.get(previous.base + '/execute', { headers: headers(owner) });
    expect(response.ok()).toBe(true);
    expect((await response.json()).session.id).not.toBe(owner.session);
  }
  const rows = await (
    await request.get(previous.base + '/execute/' + previous.list + '/records', {
      headers: headers(previous.owners[0]!),
    })
  ).json();
  expect(rows.total).toBe(0);
});

for (const transport of ['API', 'browser'] as const)
  test(`cleanup acquires the exact owner of a first ${transport} start rejected for stale revision`, async ({
    playwright,
    browser,
    request,
    baseURL,
  }) => {
    const f = await application(request, 'Stale' + transport);
    const tab = randomUUID();
    const cleanup = new RuntimeSessionCleanup(new URL(baseURL!).origin, tab);
    const context = await browser.newContext({ baseURL, extraHTTPHeaders: { 'X-Xtea-Tab': tab } });
    const api = await playwright.request.newContext({
      baseURL,
      extraHTTPHeaders: { 'X-Xtea-Tab': tab },
    });
    const stop = transport === 'API' ? cleanup.watchAPI(api) : await cleanup.watchBrowser(context);
    const observer = await playwright.request.newContext({ baseURL });
    let headers: Record<string, string> | undefined;
    try {
      const data = { requestId: randomUUID(), definitionRevision: 2, parameters: {} };
      if (transport === 'API') {
        expect(
          (await api.post(f.base + '/execute/' + f.root.id + '/start', { data })).status(),
        ).toBe(409);
        headers = { Cookie: 'xtea-runtime=' + (await cookieOf(api)), 'X-Xtea-Tab': tab };
      } else {
        const page = await context.newPage();
        await page.goto('/');
        const status = await page.evaluate(
          async ({ url, data, tab }) =>
            (
              await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Xtea-Tab': tab },
                body: JSON.stringify(data),
              })
            ).status,
          { url: f.base + '/execute/' + f.root.id + '/start', data, tab },
        );
        expect(status).toBe(409);
        headers = {
          Cookie: 'xtea-runtime=' + (await cookieOf(context.request)),
          'X-Xtea-Tab': tab,
        };
      }
      await cleanup.drain();
      // This independent probe is deliberately not watched: it sees the session
      // runtimeState published before /start rejected the stale revision.
      const before = await (await observer.get(f.base + '/execute', { headers })).json();
      stop();
      await context.close();
      await cleanup.finish(playwright);
      const after = await (await observer.get(f.base + '/execute', { headers })).json();
      expect(after.session.id).not.toBe(before.session.id);
    } finally {
      stop();
      await context.close();
      if (headers) await observer.delete(f.base + '/execute/session', { headers, data: {} });
      await observer.dispose();
      await api.dispose();
    }
  });

for (const preacquired of [false, true])
  test(`a routed start whose waiting reply is lost cancels and rolls back pending SQL (prior session: ${preacquired})`, async ({
    browser,
    playwright,
    request,
    baseURL,
  }) => {
    const f = await application(request, 'LostReply', true);
    const tab = randomUUID();
    const cleanup = new RuntimeSessionCleanup(new URL(baseURL!).origin, tab);
    const context = await browser.newContext({ baseURL, extraHTTPHeaders: { 'X-Xtea-Tab': tab } });
    const stopBrowser = await cleanup.watchBrowser(context);
    const stopAPI = cleanup.watchAPI(context.request);
    const observer = await playwright.request.newContext({ baseURL });
    let headers: Record<string, string> | undefined;
    let run: string | undefined;
    const foreignTab = randomUUID();
    let foreignHeaders: Record<string, string> | undefined;
    try {
      const page = await context.newPage();
      await page.goto('/');
      if (preacquired) await context.request.get(f.base + '/execute');
      headers = { Cookie: 'xtea-runtime=' + (await cookieOf(context.request)), 'X-Xtea-Tab': tab };
      foreignHeaders = { ...headers, 'X-Xtea-Tab': foreignTab };
      const foreign = await (
        await observer.get(f.base + '/execute', { headers: foreignHeaders })
      ).json();
      await page.route('**/execute/' + f.root.id + '/start', async (route) => {
        // route.fetch uses Playwright's internal API transport, not public api.fetch.
        // The server has a waiting VM, but no browser response event ever arrives.
        const response = await route.fetch();
        expect((await response.json()).status).toBe('waiting');
        await route.abort('failed');
      });
      expect(
        await page.evaluate(
          async ({ url, tab }) => {
            try {
              await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Xtea-Tab': tab },
                body: JSON.stringify({
                  requestId: crypto.randomUUID(),
                  definitionRevision: 1,
                  parameters: {},
                }),
              });
              return 'unexpected reply';
            } catch {
              return 'lost';
            }
          },
          { url: f.base + '/execute/' + f.root.id + '/start', tab },
        ),
      ).toBe('lost');
      const retained = await (await observer.get(f.base + '/execute', { headers })).json();
      expect(retained.execution.status).toBe('waiting');
      run = retained.execution.id;
      await cleanup.drain();
      await context.close();
      await cleanup.drain();
      stopBrowser();
      stopAPI();
      await cleanup.finish(playwright);
      expect(
        (await (await observer.get(f.base + '/execute/runs/' + run, { headers })).json()).status,
      ).toBe('cancelled');
      const after = await (await observer.get(f.base + '/execute', { headers })).json();
      expect(after.session.id).not.toBe(retained.session.id);
      expect(
        (await (await observer.get(f.base + '/execute', { headers: foreignHeaders })).json())
          .session.id,
      ).toBe(foreign.session.id);
      const list = f.document.functions.find((fn) => fn.type === 'XF100')!.id;
      expect(
        (await (await observer.get(f.base + '/execute/' + list + '/records', { headers })).json())
          .total,
      ).toBe(0);
    } finally {
      stopBrowser();
      stopAPI();
      await context.close();
      if (headers) {
        if (run) await observer.delete(f.base + '/execute/runs/' + run, { headers, data: {} });
        await observer.delete(f.base + '/execute/session', { headers, data: {} });
      }
      if (foreignHeaders)
        await observer.delete(f.base + '/execute/session', { headers: foreignHeaders, data: {} });
      await observer.dispose();
    }
  });

for (const close of ['page', 'context'] as const)
  test(`closed ${close} during pending header observation still recovers the exact waiting owner and rolls back`, async ({
    browser,
    playwright,
    request,
    baseURL,
  }) => {
    const f = await application(request, 'ClosedObservation', true);
    const tab = randomUUID();
    // The real dispatch tab must win over the API fixture's default identity.
    const cleanup = new RuntimeSessionCleanup(new URL(baseURL!).origin, randomUUID());
    const context = await browser.newContext({ baseURL, extraHTTPHeaders: { 'X-Xtea-Tab': tab } });
    let releaseHeaders!: () => void;
    const closed = new Promise<void>((resolve) => {
      releaseHeaders = resolve;
    });
    let headerFailure: unknown;
    // Force the same public-header protocol call to arrive after target closure.
    // Unlike a sleep/load race, this also proves acquisition cannot just be dropped.
    context.on('request', (request) => {
      if (!request.url().endsWith('/' + f.root.id + '/start')) return;
      const original = request.allHeaders.bind(request);
      request.allHeaders = async () => {
        await closed;
        try {
          return await original();
        } catch (error) {
          headerFailure = error;
          throw error;
        }
      };
    });
    const stop = await cleanup.watchBrowser(context);
    const observer = await playwright.request.newContext({ baseURL });
    let headers: Record<string, string> | undefined;
    let run: string | undefined;
    try {
      const page = await context.newPage();
      await page.goto('/');
      headers = { Cookie: 'xtea-runtime=' + (await cookieOf(context.request)), 'X-Xtea-Tab': tab };
      let waiting!: () => void;
      const dispatched = new Promise<void>((resolve) => {
        waiting = resolve;
      });
      await page.route('**/execute/' + f.root.id + '/start', async (route) => {
        const response = await route.fetch();
        expect((await response.json()).status).toBe('waiting');
        waiting();
        await closed; // Keep the browser reply pending until its target disappears.
      });
      await page.evaluate(
        ({ url, tab }) => {
          void fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Xtea-Tab': tab },
            body: JSON.stringify({
              requestId: crypto.randomUUID(),
              definitionRevision: 1,
              parameters: {},
            }),
          }).catch(() => {});
        },
        { url: f.base + '/execute/' + f.root.id + '/start', tab },
      );
      await dispatched;
      const before = await (await observer.get(f.base + '/execute', { headers })).json();
      expect(before.execution.status).toBe('waiting');
      run = before.execution.id;
      if (close === 'page') await page.close();
      else await context.close();
      releaseHeaders();
      await cleanup.drain();
      expect(String(headerFailure)).toContain('Target page, context or browser has been closed');
      await context.close();
      stop();
      await cleanup.finish(playwright);
      expect(
        (await (await observer.get(f.base + '/execute/runs/' + run, { headers })).json()).status,
      ).toBe('cancelled');
      const after = await (await observer.get(f.base + '/execute', { headers })).json();
      expect(after.session.id).not.toBe(before.session.id);
      const list = f.document.functions.find((fn) => fn.type === 'XF100')!.id;
      expect(
        (await (await observer.get(f.base + '/execute/' + list + '/records', { headers })).json())
          .total,
      ).toBe(0);
    } finally {
      releaseHeaders();
      stop();
      await context.close();
      if (headers) {
        if (run) await observer.delete(f.base + '/execute/runs/' + run, { headers, data: {} });
        await observer.delete(f.base + '/execute/session', { headers, data: {} });
      }
      await observer.dispose();
    }
  });

test('teardown reports cancellation/Session End errors without retrying, still releases other exact owners and disposes', async () => {
  const origin = 'http://127.0.0.1:43219';
  const project = randomUUID();
  const base = origin + '/api/projects/' + project + '/execute';
  const cookie = randomUUID();
  const tabs: string[] = [randomUUID(), randomUUID()];
  const runs = [randomUUID(), randomUUID()];
  const cleanup = new RuntimeSessionCleanup(origin, tabs[0]!);
  const api = {
    fetch: async (_url: string, options: { headers: Record<string, string> }) =>
      fakeResponse(base, 200, {
        id: runs[tabs.indexOf(options.headers['X-Xtea-Tab']!)],
        status: 'waiting',
      }),
  } as unknown as APIRequestContext;
  const original = api.fetch;
  const stop = cleanup.watchAPI(api);
  for (const tab of tabs)
    await api.fetch(base, { headers: { Cookie: 'xtea-runtime=' + cookie, 'X-Xtea-Tab': tab } });
  stop();
  expect(api.fetch).toBe(original);
  const calls: { url: string; headers: Record<string, string> }[] = [];
  let disposed = false;
  const transport = cleanupTransport({
    get: async () => {
      throw Error('No lost reply: recovery must not create a session.');
    },
    delete: async (url, options) => {
      calls.push({ url, headers: options!.headers! });
      const first = options!.headers!['X-Xtea-Tab'] === tabs[0];
      return fakeResponse(url, first ? (url.endsWith('/session') ? 409 : 503) : 200);
    },
    dispose: async () => {
      disposed = true;
    },
  });
  await expect(cleanup.finish(transport)).rejects.toThrow(
    /cancellation failed: 503[\s\S]*session cleanup failed: 409/,
  );
  expect(disposed).toBe(true);
  expect(calls.map((call) => call.url)).toEqual([
    base + '/runs/' + runs[0],
    base + '/runs/' + runs[1],
    base + '/session',
    base + '/session',
  ]);
  expect(calls.map((call) => call.headers)).toEqual(
    [tabs[0], tabs[1], tabs[0], tabs[1]].map((tab) => ({
      Cookie: 'xtea-runtime=' + cookie,
      'X-Xtea-Tab': tab,
    })),
  );
});

test('failed body observation and failed test/close still unwatch; retained recovery, release and dispose run', async () => {
  const origin = 'http://127.0.0.1:43219';
  const base = origin + '/api/projects/' + randomUUID() + '/execute';
  const cookie = randomUUID();
  const tab = randomUUID();
  const run = randomUUID();
  const cleanup = new RuntimeSessionCleanup(origin, tab);
  const events = new EventEmitter();
  const api = { fetch: async () => fakeResponse(base, 200) } as unknown as APIRequestContext;
  const original = api.fetch;
  let closed = false;
  const context = Object.assign(events, {
    request: api,
    cookies: async () => [{ name: 'xtea-runtime', value: cookie }],
    close: async () => {
      closed = true;
      throw Error('close failed');
    },
  }) as unknown as BrowserContext;
  const request = {
    url: () => base,
    headers: () => ({ 'x-xtea-tab': tab }),
    allHeaders: async () => ({ cookie: 'xtea-runtime=' + cookie, 'x-xtea-tab': tab }),
  } as unknown as Request;
  await expect(
    cleanup.withBrowser(context, async () => {
      events.emit('request', request);
      events.emit('response', {
        ok: () => true,
        request: () => request,
        headers: () => ({ 'content-type': 'application/json' }),
        json: async () => {
          throw Error('body unavailable');
        },
      });
      throw Error('test body failed');
    }),
  ).rejects.toThrow(/test body failed[\s\S]*body unavailable[\s\S]*close failed/);
  expect(closed).toBe(true);
  expect(api.fetch).toBe(original);
  expect(events.listenerCount('request')).toBe(0);
  expect(events.listenerCount('response')).toBe(0);
  const calls: string[] = [];
  await cleanup.finish(
    cleanupTransport({
      get: async (url, options) => {
        calls.push(url);
        expect(options!.headers).toEqual({ Cookie: 'xtea-runtime=' + cookie, 'X-Xtea-Tab': tab });
        return fakeResponse(url, 200, { execution: { id: run, status: 'waiting' } });
      },
      delete: async (url) => {
        calls.push(url);
        return fakeResponse(url, 200);
      },
      dispose: async () => {
        calls.push('dispose');
      },
    }),
  );
  expect(calls).toEqual([base, base + '/runs/' + run, base + '/session', 'dispose']);
});

for (const scenario of [
  'closed-body',
  'unexpected-headers',
  'changed-cookie',
  'api-cookie-changed',
  'ambiguous-cookie',
] as const)
  test(`closed-target observation is recoverable only with an exact dispatch identity: ${scenario}`, async () => {
    const origin = 'http://127.0.0.1:43219';
    const base = origin + '/api/projects/' + randomUUID() + '/execute';
    const cookie = randomUUID();
    const tab = randomUUID();
    const run = randomUUID();
    const cleanup = new RuntimeSessionCleanup(origin, randomUUID());
    const events = new EventEmitter();
    const clearCookies = async () => {};
    const api = {
      fetch: async () => ({
        ...fakeResponse(origin + '/api/health', 200),
        headers: () => ({ 'set-cookie': 'xtea-runtime=' + randomUUID() }),
      }),
    } as unknown as APIRequestContext;
    const context = Object.assign(events, {
      request: api,
      cookies: async () => [
        { name: 'xtea-runtime', value: cookie, path: '/' },
        ...(scenario === 'ambiguous-cookie'
          ? [{ name: 'xtea-runtime', value: randomUUID(), path: '/api' }]
          : []),
      ],
      clearCookies,
    }) as unknown as BrowserContext;
    const stop = await cleanup.watchBrowser(context);
    if (scenario === 'changed-cookie') await context.clearCookies();
    if (scenario === 'api-cookie-changed') {
      const stopAPI = cleanup.watchAPI(api);
      await api.fetch(origin + '/api/health');
      stopAPI();
    }
    const request = {
      url: () => base,
      headers: () => ({ 'x-xtea-tab': tab }), // Cookie is omitted by Playwright's snapshot.
      allHeaders: async () => {
        if (scenario !== 'closed-body')
          throw Error(
            'request.allHeaders: ' +
              (scenario === 'unexpected-headers'
                ? 'unexpected protocol failure'
                : 'Target page, context or browser has been closed'),
          );
        return { cookie: 'xtea-runtime=' + cookie, 'x-xtea-tab': tab };
      },
    } as unknown as Request;
    events.emit('request', request);
    if (scenario === 'closed-body')
      events.emit('response', {
        request: () => request,
        ok: () => true,
        headers: () => ({ 'content-type': 'application/json' }),
        json: async () => {
          throw Error('response.body: Target page, context or browser has been closed');
        },
      });
    if (scenario === 'closed-body') await cleanup.drain();
    else
      await expect(cleanup.drain()).rejects.toThrow(
        scenario === 'unexpected-headers'
          ? 'unexpected protocol failure'
          : 'Target page, context or browser has been closed',
      );
    stop();
    expect(context.clearCookies).toBe(clearCookies);
    const calls: string[] = [];
    await cleanup.finish(
      cleanupTransport({
        get: async (url, options) => {
          calls.push(url);
          expect(options!.headers).toEqual({ Cookie: 'xtea-runtime=' + cookie, 'X-Xtea-Tab': tab });
          return fakeResponse(url, 200, { execution: { id: run, status: 'waiting' } });
        },
        delete: async (url, options) => {
          calls.push(url);
          expect(options!.headers).toEqual({ Cookie: 'xtea-runtime=' + cookie, 'X-Xtea-Tab': tab });
          return fakeResponse(url, 200);
        },
        dispose: async () => {
          calls.push('dispose');
        },
      }),
    );
    expect(calls).toEqual(
      scenario === 'closed-body'
        ? [base, base + '/runs/' + run, base + '/session', 'dispose']
        : ['dispose'],
    );
  });

for (const status of [404, 409])
  test(`retained recovery ${status} stays visible, with Session End and disposal attempted`, async () => {
    const origin = 'http://127.0.0.1:43219';
    const base = origin + '/api/projects/' + randomUUID() + '/execute';
    const tab = randomUUID();
    const cookie = randomUUID();
    const cleanup = new RuntimeSessionCleanup(origin, tab);
    const api = {
      fetch: async () => {
        throw Error('reply lost');
      },
      storageState: async () => ({ cookies: [{ name: 'xtea-runtime', value: cookie }] }),
    } as unknown as APIRequestContext;
    const stop = cleanup.watchAPI(api);
    await expect(api.fetch(base)).rejects.toThrow('reply lost');
    stop();
    const calls: string[] = [];
    const finish = cleanup.finish(
      cleanupTransport({
        get: async (url) => {
          calls.push(url);
          return fakeResponse(url, status);
        },
        delete: async (url) => {
          calls.push(url);
          return fakeResponse(url, status);
        },
        dispose: async () => {
          calls.push('dispose');
        },
      }),
    );
    if (status === 404) await finish;
    else
      await expect(finish).rejects.toThrow(
        /retained execution recovery failed: 409[\s\S]*session cleanup failed: 409/,
      );
    expect(calls).toEqual([base, base + '/session', 'dispose']);
  });
