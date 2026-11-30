import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type BrowserContext,
  type Request,
} from './support/runtime-test';
import { executionFixture } from '../fixtures/execution';
import { reportFixture } from '../fixtures/report-pdf';
import { settled } from './support/settle';
import { RuntimeSessionCleanup } from './support/runtime-session-cleanup';
import { readRecords } from './support/read-records';
import { checkedTestOwnerState, loginOwner, loginTestOwner } from './support/owner-auth';
import { test as workspaceTest } from '@playwright/test';
import { timerOwner, timerServer } from './support/timer-server';
import { workspaceSessionEndFixture } from '../fixtures/workspace-session-end';
import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { physicalTable, quoteIdentifier } from '../../packages/storage/src/application-store';

workspaceTest(
  'W5 browser explicitly ends only its workspace and stays authenticated',
  async ({ page }) => {
    const server = await timerServer({ workspaceRoots: true });
    try {
      const owner = timerOwner(server.origin)!;
      await page.context().clearCookies();
      await page.context().setExtraHTTPHeaders({ Origin: server.origin });
      await loginOwner(page.request, server.origin, owner.id, owner.password);
      await page.goto(server.origin + '/api/health');
      const f = workspaceSessionEndFixture();
      const table = f.table.id;
      const list = f.document.functions.find((fn) => fn.type === 'XF100')!;
      list.attributes.InitialReadCount = '0';
      f.root.scripts[0]!.text = `
        const id=Number(instance.parmMap.get('ID') || 1);
        if(instance.parmMap.get('SEED')) {
          const w=instance.createTableOperator('Insert','${table}');
          w.setValueOf('COUNT',1); w.setValueOf('NOTE','cache seed');
          for(let id=101;id<=155;id++) { w.setValueOf('ID',id); if(w.execute()!==1) throw Error('seed'); }
          instance.commit();
        } else if(instance.parmMap.get('READ')) {
          const r=instance.createTableOperator('Select','${table}'); r.addKeyValue('ID',id);
          if(r.next()) instance.returnMap.put('SEEN',r.getValueOf('NOTE'));
        } else {
          const w=instance.createTableOperator('Insert','${table}');
          w.setValueOf('ID',id);w.setValueOf('COUNT',1);w.setValueOf('NOTE',instance.parmMap.get('NOTE') || 'A');
          if(w.execute()!==1) throw Error('pending row missing');
        }
      `;
      const result = await page.evaluate(
        async ({ definition, documentId, runId, editId, one, two }) => {
          const request = async (
            path: string,
            method = 'GET',
            body?: unknown,
            tab: string = one,
          ) => {
            const response = await fetch(path, {
              method,
              headers: { 'content-type': 'application/json', 'x-xtea-tab': tab },
              body: body === undefined ? undefined : JSON.stringify(body),
            });
            if (!response.ok)
              throw Error(path + ': ' + response.status + ' ' + (await response.text()));
            return response.json();
          };
          const create = async (name: string) => {
            const { project } = await request('/api/projects', 'POST', { name });
            const projectPath = '/api/projects/' + project.id;
            await request(projectPath + '/application', 'PUT', { revision: 0, definition });
            await request(projectPath + '/application/apply', 'POST', { revision: 1, documentId });
            return projectPath + '/execute';
          };
          const base = await create('W5 selected project'),
            other = await create('W5 other project');
          const start = (target: string, tab: string, parameters = {}) =>
            request(
              target + '/' + runId + '/start',
              'POST',
              {
                requestId: crypto.randomUUID(),
                definitionRevision: 1,
                parameters,
              },
              tab,
            );
          const seed = await start(base, crypto.randomUUID(), { SEED: 'yes' });
          const active = await request(base),
            peer = await request(base, 'GET', undefined, two),
            otherBefore = await request(other);
          const listing = base + '/' + editId + '/records?refresh=' + crypto.randomUUID();
          const opened = await request(listing);
          const started = await start(base, one);
          const peerPending = await start(base, two, { ID: '2', NOTE: 'peer pending' });
          const projectPending = await start(other, one, {
            ID: '3',
            NOTE: 'other project pending',
          });
          const ended = await request(base + '/session', 'DELETE', {});
          const duplicate = await request(base + '/session', 'DELETE', {});
          const auth = await request('/api/auth/session');
          const expired = await fetch(listing + '&more=true&offset=50', {
            headers: { 'x-xtea-tab': one },
          });
          const peerRead = await start(base, two, { ID: '2', READ: 'yes' });
          const projectRead = await start(other, one, { ID: '3', READ: 'yes' });
          const peerAfter = await request(base, 'GET', undefined, two),
            otherAfter = await request(other);
          return {
            active,
            started,
            ended,
            duplicate,
            auth,
            expired: expired.status,
            base,
            otherBase: other,
            peerPending,
            projectPending,
            peerRead,
            projectRead,
            opened,
            seed,
            peer: peer.session.id,
            peerAfter: peerAfter.session.id,
            other: otherBefore.session.id,
            otherAfter: otherAfter.session.id,
          };
        },
        {
          definition: f.definition,
          documentId: f.document.id,
          runId: f.root.id,
          editId: f.document.functions.find((fn) => fn.type === 'XF100')!.id,
          one: randomUUID(),
          two: randomUUID(),
        },
      );
      expect(result.active.session.attributes).toMatchObject({ startup: 'ACT' });
      expect(result.started).toMatchObject({ status: 'completed', commits: 0 });
      expect(result.ended).toEqual({ ended: true });
      expect(result.duplicate).toEqual({ ended: true });
      expect(result.auth.authenticated).toBe(true);
      expect(result.peerAfter).toBe(result.peer);
      expect(result.otherAfter).toBe(result.other);
      expect(result.seed).toMatchObject({ status: 'completed', commits: 1 });
      expect(result.opened.hasMore).toBe(true);
      expect(result.expired).toBe(409);
      for (const pending of [result.peerPending, result.projectPending])
        expect(pending).toMatchObject({ status: 'completed', commits: 0 });
      expect(result.peerRead.result.SEEN).toBe('peer pending');
      expect(result.projectRead.result.SEEN).toBe('other project pending');
      const durable = (base: string) => {
        using db = new DatabaseSync(join(server.root, base.split('/')[3]!, 'data.sqlite3'));
        return {
          rows: db
            .prepare(
              'SELECT ID,NOTE FROM ' +
                quoteIdentifier(physicalTable(db, f.document.id, table)) +
                ' WHERE ID<=100 ORDER BY ID',
            )
            .all(),
          receipts: db
            .prepare('SELECT body FROM xtea_workspace_receipts ORDER BY rowid')
            .all()
            .map(({ body }) => JSON.parse(String(body))),
        };
      };
      expect(durable(result.otherBase)).toEqual({ rows: [], receipts: [] });
      expect(durable(result.base)).toEqual({
        rows: [
          { ID: 1, NOTE: 'A' },
          { ID: 100, NOTE: `END:A:${result.active.session.id}` },
        ],
        receipts: [
          expect.objectContaining({ reason: 'explicit', changedRows: 55 }),
          expect.objectContaining({
            reason: 'explicit-end',
            session: expect.objectContaining({ sessionId: result.active.session.id }),
            changedRows: 1,
          }),
          expect.objectContaining({
            statementId: expect.any(String),
            session: expect.objectContaining({ sessionId: result.active.session.id }),
            changedRows: 1,
          }),
        ],
      });
    } finally {
      await page.context().close();
      await server.close();
    }
  },
);

type Previous = {
  base: string;
  run: string;
  reply?: { stepId: string; values: {}; cancel: false; choice: 0 };
  output?: string;
  list: string;
  auth: string;
  owners: { cookie: string; tab: string; session: string }[];
};
let previous: Previous;

const isolatedOwnerTest = test.extend({ isolatedOwnerLogin: true });
isolatedOwnerTest(
  'owner fixture logout is isolated from another owner login and worker logins',
  async ({ page, request, baseURL, playwright, workerOwnerState }) => {
    const origin = new URL(baseURL!).origin;
    // The global-setup login is idle-expired (30 min) once no spec uses it, so an
    // independent live login stands in for "another owner login" here.
    const peer = await playwright.request.newContext({
      baseURL,
      storageState: { cookies: [], origins: [] },
      extraHTTPHeaders: { Origin: origin },
    });
    await loginTestOwner(peer, baseURL!);
    const worker = await playwright.request.newContext({
      baseURL,
      storageState: await workerOwnerState(baseURL!),
    });
    try {
      const current = await (await request.get('/api/auth/session')).json();
      const pageSession = await (await page.request.get('/api/auth/session')).json();
      const peerSession = await (await peer.get('/api/auth/session')).json();
      const workerSession = await (await worker.get('/api/auth/session')).json();
      expect(workerSession).toMatchObject({
        authenticated: true,
        ownerLogoutLifetime: expect.any(String),
      });
      expect(workerSession.ownerLogoutLifetime).not.toBe(peerSession.ownerLogoutLifetime);
      expect(workerSession.ownerLogoutLifetime).not.toBe(current.ownerLogoutLifetime);
      expect(current).toMatchObject({
        authenticated: true,
        ownerLogoutLifetime: expect.any(String),
      });
      expect(peerSession).toMatchObject({
        authenticated: true,
        ownerLogoutLifetime: expect.any(String),
      });
      expect(pageSession.ownerLogoutLifetime).toBe(current.ownerLogoutLifetime);
      expect(peerSession.ownerLogoutLifetime).not.toBe(current.ownerLogoutLifetime);
      expect(await authOf(request)).not.toBe(await authOf(peer));
      const result = await page.request.post('/api/auth/logout', {
        headers: { 'X-Xtea-Owner-Logout-Lifetime': current.ownerLogoutLifetime },
        data: {},
      });
      expect(result.ok(), await result.text()).toBe(true);
      expect((await request.get('/api/projects')).status()).toBe(401); // same test's old login
      expect((await peer.get('/api/projects')).status()).toBe(200);
      expect(await (await peer.get('/api/auth/session')).json()).toEqual(peerSession);
      expect(await (await worker.get('/api/auth/session')).json()).toEqual(workerSession);

      // Exercise the same revalidation path on the revoked isolated token, not the worker's.
      await checkedTestOwnerState(request, baseURL!);
      const renewed = await (await request.get('/api/auth/session')).json();
      expect(renewed).toMatchObject({
        authenticated: true,
        ownerLogoutLifetime: expect.any(String),
      });
      expect(renewed.ownerLogoutLifetime).not.toBe(current.ownerLogoutLifetime);
      await checkedTestOwnerState(request, baseURL!);
      expect(await (await request.get('/api/auth/session')).json()).toEqual(renewed);
      expect((await page.request.get('/api/projects')).status()).toBe(401);
    } finally {
      await worker.dispose();
      await peer.dispose();
    }
  },
);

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
const fakeResponse = (url: string, status: number, body: unknown = {}, sessionId?: string) =>
  ({
    url: () => url,
    status: () => status,
    ok: () => status >= 200 && status < 300,
    headers: () => ({
      'content-type': 'application/json',
      ...(sessionId && { 'x-xtea-session-id': sessionId }),
    }),
    json: async () => body,
    text: async () => JSON.stringify(body),
  }) as unknown as APIResponse;
const cleanupTransport = (api: Pick<APIRequestContext, 'get' | 'delete' | 'dispose'>) =>
  ({
    request: { newContext: async () => api },
  }) as unknown as Pick<typeof import('@playwright/test'), 'request'>;
const cookieOf = async (request: APIRequestContext) =>
  (await request.storageState()).cookies.find((cookie) => cookie.name === 'xtea-runtime')!.value;
const authOf = async (request: APIRequestContext) =>
  (await request.storageState()).cookies.find((cookie) => cookie.name === 'xtea-auth')!.value;
const ownerCookie = async (request: APIRequestContext) =>
  'xtea-runtime=' + (await cookieOf(request)) + '; xtea-auth=' + (await authOf(request));
const realContext = (
  baseURL: string,
  storageState: Awaited<ReturnType<APIRequestContext['storageState']>> | string | undefined,
  tab?: string,
) => ({
  baseURL,
  storageState,
  extraHTTPHeaders: { Origin: new URL(baseURL).origin, ...(tab ? { 'X-Xtea-Tab': tab } : {}) },
});
const discardObserved = async (
  observer: APIRequestContext,
  base: string,
  headers?: Record<string, string>,
  sessionId?: string,
) => {
  if (headers && sessionId)
    await observer.delete(base + '/execute/session', {
      headers: { ...headers, 'X-Xtea-Session-Id': sessionId },
      data: { discard: true },
    });
};

test('test-owned API and browser sessions deliberately outlive the body, with an uncommitted waiting invocation', async ({
  page,
  context,
  request,
  runtimeTab,
}) => {
  const f = executionFixture('CleanupBoundary');
  const pdf = reportFixture('CleanupOutput');
  f.document.editorSystem = pdf.document.editorSystem;
  f.document.tables.push(...pdf.document.tables);
  f.document.functions.push(...pdf.document.functions);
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
  // The primary page must reuse the API owner acquired before navigation.
  const primary = await (await page.request.get(base + '/execute')).json();
  const apiOnly = await (await request.get(base + '/execute')).json();
  const primaryBoot = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === base + '/execute' &&
      response.request().method() === 'GET',
  );
  await page.goto('/#/projects/' + project.id + '/run');
  const primaryResponse = await primaryBoot;
  expect(primaryResponse.request().headers()['x-xtea-tab']).toBe(runtimeTab);
  expect((await primaryResponse.json()).session.id).toBe(primary.session.id);
  const extra = await context.newPage();
  await extra.goto('/');
  await settled(extra);
  const browserTab = await extra.evaluate(() => sessionStorage.getItem('xtea-runtime-tab'));
  expect(browserTab).toBeTruthy();
  expect(browserTab).not.toBe(runtimeTab);
  // No test header may override the extra page's real browser tab identity.
  const boot = extra.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === base + '/execute' &&
      response.request().method() === 'GET',
  );
  await extra.goto('/#/projects/' + project.id + '/run');
  const browserResponse = await boot;
  expect(browserResponse.request().headers()['x-xtea-tab']).toBe(browserTab);
  const browserOnly = await browserResponse.json();
  previous = {
    base,
    list: f.document.functions.find((fn) => fn.type === 'XF100')!.id,
    run: '',
    auth: await authOf(request),
    owners: [
      { cookie: await cookieOf(page.request), tab: runtimeTab, session: primary.session.id },
      { cookie: await cookieOf(request), tab: runtimeTab, session: apiOnly.session.id },
      { cookie: await cookieOf(page.request), tab: browserTab!, session: browserOnly.session.id },
    ],
  };
  expect(new Set(previous.owners.map((owner) => owner.session)).size).toBe(3);
  const report = await (
    await page.request.post(base + '/execute/' + pdf.root.id + '/start', {
      data: { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    })
  ).json();
  expect(report.status, report.error).toBe('completed');
  expect(report.outputs).toHaveLength(1);
  previous.output = `${base}/execute/runs/${report.id}/outputs/${report.outputs[0].id}`;
  expect((await page.request.get(previous.output!)).ok()).toBe(true);
  const started = await (
    await page.request.post(base + '/execute/' + f.root.id + '/start', {
      data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
    })
  ).json();
  expect(started.status, started.error).toBe('waiting');
  previous.run = started.id;
  previous.reply = { stepId: started.pending.stepId, values: {}, cancel: false, choice: 0 };
  // Intentionally no DELETE/Session End here: the shared fixture must cancel and
  // release each exact cookie/tab/project owner after the test body and page close.
});

test('the next test sees cancelled work, rolled-back rows and fresh identities for all previous owners', async ({
  request,
}) => {
  expect(previous).toBeDefined();
  expect((await authOf(request)) === previous.auth, 'worker auth is reused across tests').toBe(
    true,
  );
  const headers = (owner: Previous['owners'][number]) => ({
    Cookie: 'xtea-runtime=' + owner.cookie + '; xtea-auth=' + previous.auth,
    'X-Xtea-Tab': owner.tab,
  });
  const run = await (
    await request.get(previous.base + '/execute/runs/' + previous.run, {
      headers: headers(previous.owners[0]!),
    })
  ).json();
  expect(run.status, run.error).toBe('cancelled');
  const url = previous.base + '/execute/runs/' + previous.run;
  const original = headers(previous.owners[0]!);
  expect(run).toEqual({
    id: previous.run,
    functionId: expect.any(String),
    status: 'cancelled',
    commits: 0,
    logs: [],
  });
  expect(
    (await request.get(url, { headers: { ...original, 'X-Xtea-Tab': randomUUID() } })).status(),
  ).toBe(404);
  expect(
    (
      await request.post(url + '/reply', {
        headers: original,
        data: previous.reply!,
      })
    ).status(),
  ).toBe(404);
  expect((await request.get(previous.output!, { headers: original })).status()).toBe(404);
  for (const owner of previous.owners) {
    const response = await request.get(previous.base + '/execute', { headers: headers(owner) });
    expect(response.ok()).toBe(true);
    expect((await response.json()).session.id).not.toBe(owner.session);
  }
  const rows = await readRecords(
    request,
    previous.base + '/execute/' + previous.list + '/records',
    {
      headers: headers(previous.owners[0]!),
    },
  );
  expect(rows.total).toBe(0);
});

for (const transport of ['API', 'browser'] as const)
  test(`cleanup acquires the exact owner of a first ${transport} start rejected for stale revision`, async ({
    playwright,
    browser,
    request,
    baseURL,
    storageState,
  }) => {
    const f = await application(request, 'Stale' + transport);
    const tab = randomUUID();
    const cleanup = new RuntimeSessionCleanup(new URL(baseURL!).origin, tab, true);
    const context = await browser.newContext(realContext(baseURL!, storageState, tab));
    const api = await playwright.request.newContext(realContext(baseURL!, storageState, tab));
    const stop = transport === 'API' ? cleanup.watchAPI(api) : await cleanup.watchBrowser(context);
    const observer = await playwright.request.newContext(realContext(baseURL!, storageState));
    let headers: Record<string, string> | undefined;
    let sessionId: string | undefined;
    try {
      const data = { requestId: randomUUID(), definitionRevision: 2, parameters: {} };
      if (transport === 'API') {
        expect(
          (await api.post(f.base + '/execute/' + f.root.id + '/start', { data })).status(),
        ).toBe(409);
        headers = { Cookie: await ownerCookie(api), 'X-Xtea-Tab': tab };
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
          Cookie: await ownerCookie(context.request),
          'X-Xtea-Tab': tab,
        };
      }
      await cleanup.drain();
      // This independent probe is deliberately not watched: it sees the session
      // runtimeState published before /start rejected the stale revision.
      const before = await (await observer.get(f.base + '/execute', { headers })).json();
      sessionId = before.session.id;
      stop();
      await context.close();
      await cleanup.finish(playwright);
      const after = await (await observer.get(f.base + '/execute', { headers })).json();
      sessionId = after.session.id;
      expect(after.session.id).not.toBe(before.session.id);
    } finally {
      stop();
      await context.close();
      await discardObserved(observer, f.base, headers, sessionId);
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
    storageState,
  }) => {
    const f = await application(request, 'LostReply', true);
    const tab = randomUUID();
    const cleanup = new RuntimeSessionCleanup(new URL(baseURL!).origin, tab, true);
    const context = await browser.newContext(realContext(baseURL!, storageState, tab));
    const stopBrowser = await cleanup.watchBrowser(context);
    const stopAPI = cleanup.watchAPI(context.request);
    const observer = await playwright.request.newContext(realContext(baseURL!, storageState));
    let headers: Record<string, string> | undefined;
    let run: string | undefined;
    const foreignTab = randomUUID();
    let foreignHeaders: Record<string, string> | undefined;
    let sessionId: string | undefined;
    let foreignId: string | undefined;
    try {
      const page = await context.newPage();
      await page.goto('/');
      if (preacquired) await context.request.get(f.base + '/execute');
      headers = { Cookie: await ownerCookie(context.request), 'X-Xtea-Tab': tab };
      foreignHeaders = { ...headers, 'X-Xtea-Tab': foreignTab };
      const foreign = await (
        await observer.get(f.base + '/execute', { headers: foreignHeaders })
      ).json();
      foreignId = foreign.session.id;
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
      sessionId = retained.session.id;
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
      sessionId = after.session.id;
      expect(after.session.id).not.toBe(retained.session.id);
      expect(
        (await (await observer.get(f.base + '/execute', { headers: foreignHeaders })).json())
          .session.id,
      ).toBe(foreign.session.id);
      const list = f.document.functions.find((fn) => fn.type === 'XF100')!.id;
      expect(
        (await readRecords(observer, f.base + '/execute/' + list + '/records', { headers })).total,
      ).toBe(0);
    } finally {
      stopBrowser();
      stopAPI();
      await context.close();
      if (headers && run)
        await observer.delete(f.base + '/execute/runs/' + run, { headers, data: {} });
      await discardObserved(observer, f.base, headers, sessionId);
      await discardObserved(observer, f.base, foreignHeaders, foreignId);
      await observer.dispose();
    }
  });

for (const close of ['page', 'context'] as const)
  test(`closed ${close} during pending header observation still recovers the exact waiting owner and rolls back`, async ({
    browser,
    playwright,
    request,
    baseURL,
    storageState,
  }) => {
    const f = await application(request, 'ClosedObservation', true);
    const tab = randomUUID();
    // The real dispatch tab must win over the API fixture's default identity.
    const cleanup = new RuntimeSessionCleanup(new URL(baseURL!).origin, randomUUID(), true);
    const context = await browser.newContext(realContext(baseURL!, storageState, tab));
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
    const observer = await playwright.request.newContext(realContext(baseURL!, storageState));
    let headers: Record<string, string> | undefined;
    let sessionId: string | undefined;
    let run: string | undefined;
    try {
      const page = await context.newPage();
      await page.goto('/');
      headers = { Cookie: await ownerCookie(context.request), 'X-Xtea-Tab': tab };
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
      sessionId = before.session.id;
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
      sessionId = after.session.id;
      expect(after.session.id).not.toBe(before.session.id);
      const list = f.document.functions.find((fn) => fn.type === 'XF100')!.id;
      expect(
        (await readRecords(observer, f.base + '/execute/' + list + '/records', { headers })).total,
      ).toBe(0);
    } finally {
      releaseHeaders();
      stop();
      await context.close();
      if (headers && run)
        await observer.delete(f.base + '/execute/runs/' + run, { headers, data: {} });
      await discardObserved(observer, f.base, headers, sessionId);
      await observer.dispose();
    }
  });

for (const valid of [false, true])
  test(`authenticated cleanup validates a 404 with its exact owner session (valid: ${valid})`, async () => {
    const origin = 'http://127.0.0.1:43219';
    const base = origin + '/api/projects/' + randomUUID() + '/execute';
    const runtime = randomUUID();
    const auth = randomBytes(32).toString('base64url');
    const tab = randomUUID();
    const run = randomUUID();
    const sessionId = randomUUID();
    let dispatched: Record<string, string> | undefined;
    const api = {
      storageState: async () => ({
        cookies: [
          { name: 'xtea-runtime', value: runtime, domain: '127.0.0.1', path: '/', expires: -1 },
          { name: 'xtea-auth', value: auth, domain: '127.0.0.1', path: '/', expires: -1 },
        ],
      }),
      fetch: async (
        _url: string,
        options: { headers: Record<string, string>; maxRedirects: number },
      ) => {
        dispatched = options.headers;
        expect(options.maxRedirects).toBe(0);
        return fakeResponse(base, 200, { id: run, status: 'waiting' }, sessionId);
      },
    } as unknown as APIRequestContext;
    const cleanup = new RuntimeSessionCleanup(origin, tab, true);
    const stop = cleanup.watchAPI(api);
    await api.fetch(base);
    stop();
    expect(dispatched?.cookie).toBe('xtea-runtime=' + runtime + '; xtea-auth=' + auth);
    const calls: string[] = [];
    const transport = cleanupTransport({
      get: async (url, options) => {
        calls.push(url);
        expect(options!.headers!.Cookie).toBe('xtea-auth=' + auth);
        expect(options!.headers!.Origin).toBe(origin);
        return fakeResponse(url, 200, { authenticated: valid });
      },
      delete: async (url, options) => {
        calls.push(url);
        expect(options!.headers).toEqual({
          Cookie: 'xtea-runtime=' + runtime + '; xtea-auth=' + auth,
          Origin: origin,
          'X-Xtea-Tab': tab,
          ...(url.endsWith('/session') && { 'X-Xtea-Session-Id': sessionId }),
        });
        expect(options!.data).toEqual(url.endsWith('/session') ? { discard: true } : {});
        return fakeResponse(url, 404);
      },
      dispose: async () => {
        calls.push('dispose');
      },
    });
    if (valid) await cleanup.finish(transport);
    else
      await expect(cleanup.finish(transport)).rejects.toThrow(
        /could not confirm its authentication session/,
      );
    expect(calls).toEqual([
      base + '/runs/' + run,
      origin + '/api/auth/session',
      base + '/session',
      origin + '/api/auth/session',
      'dispose',
    ]);
  });

test('authenticated cleanup fails before dispatch when the owner cookie is absent or ambiguous', async () => {
  const origin = 'http://127.0.0.1:43219';
  const base = origin + '/api/projects/' + randomUUID() + '/execute';
  const auth = randomBytes(32).toString('base64url');
  for (const cookies of [
    [],
    [
      { name: 'xtea-auth', value: auth, path: '/', domain: '127.0.0.1', expires: -1 },
      { name: 'xtea-auth', value: auth, path: '/api', domain: '127.0.0.1', expires: -1 },
    ],
  ]) {
    let dispatched = false;
    const api = {
      storageState: async () => ({ cookies }),
      fetch: async () => {
        dispatched = true;
        return fakeResponse(base, 200);
      },
    } as unknown as APIRequestContext;
    const cleanup = new RuntimeSessionCleanup(origin, randomUUID(), true);
    const stop = cleanup.watchAPI(api);
    await expect(api.fetch(base)).rejects.toThrow('no unambiguous owning authentication session');
    expect(dispatched).toBe(false);
    stop();
  }
});

test('teardown reports cancellation/discard errors without retrying, still releases other exact owners and disposes', async () => {
  const origin = 'http://127.0.0.1:43219';
  const project = randomUUID();
  const base = origin + '/api/projects/' + project + '/execute';
  const cookie = randomUUID();
  const tabs: string[] = [randomUUID(), randomUUID()];
  const runs = [randomUUID(), randomUUID()];
  const sessions = [randomUUID(), randomUUID()];
  const cleanup = new RuntimeSessionCleanup(origin, tabs[0]!);
  const api = {
    fetch: async (_url: string, options: { headers: Record<string, string> }) => {
      const index = tabs.indexOf(options.headers['x-xtea-tab']!);
      return fakeResponse(base, 200, { id: runs[index], status: 'waiting' }, sessions[index]);
    },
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
    [tabs[0], tabs[1], tabs[0], tabs[1]].map((tab, index) => ({
      Cookie: 'xtea-runtime=' + cookie,
      'X-Xtea-Tab': tab,
      ...(index >= 2 && { 'X-Xtea-Session-Id': sessions[index - 2] }),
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
        return fakeResponse(url, 200, { execution: { id: run, status: 'waiting' } }, randomUUID());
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
  'chromium-lost-body',
  'chromium-cleared-resource',
  'unexpected-headers',
  'changed-cookie',
  'api-cookie-changed',
  'browser-auth-request',
  'ambiguous-cookie',
] as const)
  test(`lost browser observation is recoverable only with an exact dispatch identity: ${scenario}`, async () => {
    const recoverBody =
      scenario === 'closed-body' ||
      scenario === 'chromium-lost-body' ||
      scenario === 'chromium-cleared-resource';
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
    if (scenario === 'browser-auth-request')
      events.emit('request', {
        url: () => origin + '/api/auth/login',
        method: () => 'POST',
      });
    if (scenario === 'api-cookie-changed') {
      const stopAPI = cleanup.watchAPI(api);
      await api.fetch(origin + '/api/health');
      stopAPI();
    }
    const request = {
      url: () => base,
      headers: () => ({ 'x-xtea-tab': tab }), // Cookie is omitted by Playwright's snapshot.
      allHeaders: async () => {
        if (!recoverBody)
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
    if (recoverBody) {
      let startedReading = false;
      events.emit('response', {
        request: () => request,
        ok: () => true,
        headers: () => ({ 'content-type': 'application/json' }),
        json: async () => {
          startedReading = true;
          if (scenario === 'closed-body')
            throw Error('response.body: Target page, context or browser has been closed');
          const detail =
            scenario === 'chromium-lost-body'
              ? 'No data found for resource with given identifier'
              : 'No resource with given identifier found';
          throw Error(
            'response.json: Protocol error (Network.getResponseBody): ' +
              detail +
              '\nResponse body is not available for a response that was navigated away from. Read response.body() before triggering any navigation.',
          );
        },
      });
      // Start reading as soon as the response is observed, before waiting for
      // asynchronous request headers. Chromium can discard a document's body.
      expect(startedReading).toBe(true);
      await cleanup.drain();
    } else {
      await expect(cleanup.drain()).rejects.toThrow(
        scenario === 'unexpected-headers'
          ? 'unexpected protocol failure'
          : 'Target page, context or browser has been closed',
      );
    }
    stop();
    expect(context.clearCookies).toBe(clearCookies);
    const sessionId = randomUUID();
    const calls: string[] = [];
    await cleanup.finish(
      cleanupTransport({
        get: async (url, options) => {
          calls.push(url);
          expect(options!.headers).toEqual({ Cookie: 'xtea-runtime=' + cookie, 'X-Xtea-Tab': tab });
          return fakeResponse(url, 200, { execution: { id: run, status: 'waiting' } }, sessionId);
        },
        delete: async (url, options) => {
          calls.push(url);
          expect(options!.headers).toEqual({
            Cookie: 'xtea-runtime=' + cookie,
            'X-Xtea-Tab': tab,
            ...(url.endsWith('/session') && { 'X-Xtea-Session-Id': sessionId }),
          });
          return fakeResponse(url, 200);
        },
        dispose: async () => {
          calls.push('dispose');
        },
      }),
    );
    expect(calls).toEqual(
      recoverBody ? [base, base + '/runs/' + run, base + '/session', 'dispose'] : ['dispose'],
    );
  });

// A reload can cancel a browser request before the network layer adds its Cookie.
for (const scenario of ['stable-cookie', 'changed-cookie'] as const)
  test(`a request with only provisional headers is owned by the dispatch cookie: ${scenario}`, async () => {
    const origin = 'http://127.0.0.1:43219';
    const base = origin + '/api/projects/' + randomUUID() + '/execute';
    const cookie = randomUUID();
    const tab = randomUUID();
    const run = randomUUID();
    const cleanup = new RuntimeSessionCleanup(origin, randomUUID());
    const events = new EventEmitter();
    const context = Object.assign(events, {
      request: {} as APIRequestContext,
      cookies: async () => [{ name: 'xtea-runtime', value: cookie, path: '/' }],
      clearCookies: async () => {},
    }) as unknown as BrowserContext;
    const stop = await cleanup.watchBrowser(context);
    if (scenario === 'changed-cookie') await context.clearCookies();
    const request = {
      url: () => base + '/runs/' + run + '/host-chooser',
      headers: () => ({ 'x-xtea-tab': tab }),
      allHeaders: async () => ({ 'x-xtea-tab': tab }),
    } as unknown as Request;
    events.emit('request', request);
    if (scenario === 'changed-cookie') {
      await expect(cleanup.drain()).rejects.toThrow('no owning xtea-runtime cookie');
      stop();
      return;
    }
    events.emit('response', {
      request: () => request,
      ok: () => true,
      headers: () => ({ 'content-type': 'application/json' }),
      json: async () => ({}),
    });
    await cleanup.drain();
    stop();
    const calls: string[] = [];
    const headers = { Cookie: 'xtea-runtime=' + cookie, 'X-Xtea-Tab': tab };
    const sessionId = randomUUID();
    await cleanup.finish(
      cleanupTransport({
        get: async (url, options) => {
          calls.push(url);
          expect(options!.headers).toEqual(headers);
          return fakeResponse(url, 200, { execution: { id: run, status: 'waiting' } }, sessionId);
        },
        delete: async (url, options) => {
          calls.push(url);
          expect(options!.headers).toEqual(
            url.endsWith('/session') ? { ...headers, 'X-Xtea-Session-Id': sessionId } : headers,
          );
          return fakeResponse(url, 200);
        },
        dispose: async () => {
          calls.push('dispose');
        },
      }),
    );
    // Assumed headers keep the request unresolved, so the retained run is recovered too.
    expect(calls).toEqual([base, base + '/runs/' + run, base + '/session', 'dispose']);
  });

for (const status of [404, 409])
  test(`retained recovery ${status} stays visible; discard requires an observed Session`, async () => {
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
        delete: async () => {
          throw Error('Teardown cannot End or discard an unobserved Session.');
        },
        dispose: async () => {
          calls.push('dispose');
        },
      }),
    );
    if (status === 404) await finish;
    else await expect(finish).rejects.toThrow(/retained execution recovery failed: 409/);
    expect(calls).toEqual([base, 'dispose']);
  });
