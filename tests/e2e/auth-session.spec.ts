import { e2eDataRoot } from './support/data-root';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { join, resolve, toNamespacedPath } from 'node:path';
import { localOwner, loginTestOwner, testOwnerId, testOwnerPassword } from './support/owner-auth';
import { sessionFixture } from '../fixtures/session';
import { executionFixture } from '../fixtures/execution';
import { numberingFixture } from '../fixtures/numbering';
import { physicalTable, quoteIdentifier } from '../../packages/storage/src/application-store';
import { startAndSettle } from './support/settle';

const empty = { cookies: [], origins: [] };

async function freePort() {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('No allocated test port.');
  await new Promise<void>((done) => server.close(() => done()));
  return address.port;
}
async function stop(server: ChildProcess) {
  if (server.exitCode !== null || server.signalCode !== null) return;
  const stopped = new Promise<void>((done) => server.once('exit', () => done()));
  server.kill('SIGKILL');
  await stopped;
}
async function ready(api: APIRequestContext, origin: string) {
  await expect
    .poll(async () => {
      try {
        return (await api.get(origin + '/api/health')).status();
      } catch {
        return 0;
      }
    })
    .toBe(200);
}

test('isolated owner helper refuses non-scratch and shared test roots', async () => {
  await expect(localOwner(resolve('.'), 'recover', 'owner', 'unused')).rejects.toThrow(
    'dedicated direct scratch',
  );
  await expect(localOwner(e2eDataRoot(), 'recover', 'owner', 'unused')).rejects.toThrow(
    'dedicated direct scratch',
  );
  const ordinarySpelling =
    process.platform === 'win32' ? e2eDataRoot().replace(/^\\\\\?\\/, '') : e2eDataRoot();
  await expect(localOwner(ordinarySpelling, 'recover', 'owner', 'unused')).rejects.toThrow(
    'dedicated direct scratch',
  );
  const directRoot = mkdtempSync(join(resolve('.scratch'), 's12-shared-owner-'));
  const previousRoot = process.env.XTEA_E2E_RUN_ROOT;
  try {
    process.env.XTEA_E2E_RUN_ROOT = toNamespacedPath(directRoot);
    await expect(localOwner(directRoot, 'recover', 'owner', 'unused')).rejects.toThrow(
      'dedicated direct scratch',
    );
  } finally {
    if (previousRoot === undefined) delete process.env.XTEA_E2E_RUN_ROOT;
    else process.env.XTEA_E2E_RUN_ROOT = previousRoot;
    rmSync(directRoot, { recursive: true, force: true });
  }
  const target = mkdtempSync(join(resolve('.scratch'), 's12-owner-link-'));
  const alias = target + '-alias';
  let linked = false;
  try {
    symlinkSync(target, alias, process.platform === 'win32' ? 'junction' : 'dir');
    linked = true;
    await expect(localOwner(alias, 'setup', 'owner', 'unused')).rejects.toThrow('real directory');
  } finally {
    if (linked) unlinkSync(alias);
    rmSync(target, { recursive: true, force: true });
  }
});

test('shared browser and API fixtures use a real owner login while anonymous project access is denied', async ({
  page,
  request,
  browser,
  playwright,
  baseURL,
}) => {
  const status = await request.get('/api/auth/session');
  expect(await status.json()).toEqual({
    authenticated: true,
    user: { id: testOwnerId, role: 'owner' },
    protection: 'enforced',
  });
  await page.goto('/');
  const browserStatus = await page.evaluate(async () => (await fetch('/api/auth/session')).json());
  expect(browserStatus.authenticated).toBe(true);
  expect(browserStatus.user.id).toBe(testOwnerId);
  const cookie = (await page.context().cookies(baseURL!)).find(
    (item) => item.name === 'xtea-auth',
  )!;
  expect(cookie.httpOnly).toBe(true);
  expect(cookie.sameSite).toBe('Strict');
  expect(cookie.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
  // Manually created contexts in foreign-run/output specs inherit real owner
  // state too: their 404s must not merely be anonymous admission failures.
  const independent = await browser.newContext({ baseURL });
  const independentApi = await playwright.request.newContext({ baseURL });
  try {
    expect((await (await independent.request.get('/api/auth/session')).json()).authenticated).toBe(
      true,
    );
    expect((await (await independentApi.get('/api/auth/session')).json()).authenticated).toBe(true);
    expect((await independent.request.get('/api/projects')).status()).toBe(200);
    expect((await independentApi.get('/api/projects')).status()).toBe(200);
  } finally {
    await independent.close();
    await independentApi.dispose();
  }
  const anonymous = await browser.newContext({ baseURL, storageState: empty });
  try {
    expect((await (await anonymous.request.get('/api/auth/session')).json()).authenticated).toBe(
      false,
    );
    expect((await anonymous.request.get('/api/projects')).status()).toBe(401);
  } finally {
    await anonymous.close();
  }
});

test('owner login shell protects the workspace; Session End and auth logout have separate lifetimes', async ({
  browser,
  baseURL,
}) => {
  const tab = randomUUID();
  const context = await browser.newContext({
    baseURL,
    storageState: empty,
    viewport: { width: 390, height: 844 },
    extraHTTPHeaders: { Origin: new URL(baseURL!).origin, 'X-Xtea-Tab': tab },
  });
  try {
    const page = await context.newPage();
    await page.addInitScript((id) => sessionStorage.setItem('xtea-runtime-tab', id), tab);
    await page.goto('/');
    await expect(page.getByRole('heading', { name: '所有者ログイン' })).toBeVisible();
    await expect(page.getByRole('button', { name: '新規プロジェクト', exact: true })).toHaveCount(
      0,
    );
    await page.getByLabel('所有者ID', { exact: true }).fill(testOwnerId);
    await page.getByLabel('パスワード', { exact: true }).fill('wrong password');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('IDまたはパスワード');
    await page.getByLabel('パスワード', { exact: true }).fill(testOwnerPassword());
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(page.getByRole('button', { name: '新規プロジェクト', exact: true })).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    const project = await (
      await context.request.post('/api/projects', { data: { name: 'Auth shell' } })
    ).json();
    const base = '/api/projects/' + project.project.id;
    expect(
      (
        await context.request.put(base + '/application', {
          data: { revision: 0, definition: sessionFixture() },
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await context.request.post(base + '/application/apply', {
          data: { revision: 1, documentId: 'AGENDA' },
        })
      ).status(),
    ).toBe(200);
    const before = (await (await context.request.get(base + '/execute')).json()).session;
    await page.goto('/#/projects/' + project.project.id + '/run');
    await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
    await expect(page.getByRole('textbox', { name: '検索条件 開始日' })).toHaveValue('2028-02-29');
    await page.getByRole('button', { name: '閉じて戻る', exact: true }).click();
    await page.getByRole('button', { name: 'セッションを終了', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'セッションを終了しました' })).toBeVisible();
    expect((await (await context.request.get('/api/auth/session')).json()).authenticated).toBe(
      true,
    );
    const after = (await (await context.request.get(base + '/execute')).json()).session;
    expect(after.id).not.toBe(before.id);
    expect(after.attributes.Starts).toBe('1');
    const old = (await context.cookies()).find((cookie) => cookie.name === 'xtea-auth')!.value;
    await page.getByRole('button', { name: 'ログアウト', exact: true }).click();
    await expect(page.getByRole('heading', { name: '所有者ログイン' })).toBeVisible();
    expect(
      (
        await context.request.get('/api/projects', { headers: { Cookie: 'xtea-auth=' + old } })
      ).status(),
    ).toBe(401);
    await page.goto('/');
    await page.getByLabel('所有者ID', { exact: true }).fill(testOwnerId);
    await page.getByLabel('パスワード', { exact: true }).fill(testOwnerPassword());
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(
      page
        .locator(`a[href="#/projects/${project.project.id}"]`)
        .getByText('Auth shell', { exact: true }),
    ).toBeVisible();
  } finally {
    await context.close();
  }
});

test('a revoked session returns an open workspace to the login shell on the next protected request', async ({
  browser,
  playwright,
  baseURL,
}) => {
  const context = await browser.newContext({ baseURL, storageState: empty });
  const revoker = await playwright.request.newContext({ baseURL });
  try {
    await loginTestOwner(context.request, baseURL!);
    const page = await context.newPage();
    await page.goto('/');
    await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
    await page.getByLabel('プロジェクト名').fill('Must not be created');
    const token = (await context.cookies()).find((cookie) => cookie.name === 'xtea-auth')!.value;
    expect(
      (
        await revoker.post('/api/auth/logout', {
          headers: { Cookie: 'xtea-auth=' + token, Origin: new URL(baseURL!).origin },
          data: {},
        })
      ).status(),
    ).toBe(200);
    await page.getByRole('button', { name: '作成する', exact: true }).click();
    await expect(page.getByRole('heading', { name: '所有者ログイン' })).toBeVisible();
    await expect(page.getByText('Must not be created', { exact: true })).toHaveCount(0);
  } finally {
    await revoker.dispose();
    await context.close();
  }
});

test('RV-S12-CP1C-01: a same-host different-port iframe cannot initialize a numbered runtime', async ({
  browser,
  baseURL,
}) => {
  const origin = new URL(baseURL!).origin;
  // Do not inject Playwright's configured Origin: this must be a real iframe
  // navigation with the browser's own SameSite cookie and Fetch Metadata.
  const context = await browser.newContext({ baseURL, storageState: empty, extraHTTPHeaders: {} });
  let attacker: ReturnType<typeof createHttpServer> | undefined;
  try {
    await loginTestOwner(context.request, origin);
    const f = numberingFixture('CsrfBrowser');
    f.document.scripts = [
      {
        id: 'login',
        name: 'login',
        event: 'LoginScript',
        phase: '',
        attributes: {},
        text: "session.setAttribute('reserved',session.getNextNumber('PLAIN'));",
      },
    ];
    const headers = { Origin: origin };
    const created = await context.request.post('/api/projects', {
      headers,
      data: { name: 'CSRF runtime' },
    });
    expect(created.status()).toBe(201);
    const { project } = await created.json();
    const base = '/api/projects/' + project.id;
    expect(
      (
        await context.request.put(base + '/application', {
          headers,
          data: { revision: 0, definition: f.definition },
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await context.request.post(base + '/application/apply', {
          headers,
          data: { revision: 1, documentId: f.document.id },
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await context.request.put(base + '/assets', {
          headers,
          data: {
            revision: 0,
            asset: {
              path: 'help/guide.txt',
              name: 'guide.txt',
              kind: 'attachment',
              mime: 'text/plain',
              metadata: {},
              base64: Buffer.from('same-origin help').toString('base64'),
            },
          },
        })
      ).status(),
    ).toBe(200);
    // This is the selected disposable E2E root, never a user project directory.
    const file = join(e2eDataRoot(), project.id, 'data.sqlite3');
    const seed = new DatabaseSync(file);
    const table = quoteIdentifier(physicalTable(seed, f.document.id, f.numbers.id));
    seed
      .prepare(
        'INSERT INTO ' +
          table +
          ' (IDNUMBER,NRCURRENT,NRNUMDIGIT,TXPREFIX,FGWITHCD) VALUES (?,?,?,?,?)',
      )
      .run('PLAIN'.padEnd(16), 9, 3, 'P', 'F');
    seed.close();
    const snapshot = () => {
      const db = new DatabaseSync(file, { readOnly: true });
      let journal: DatabaseSync | undefined;
      try {
        if (existsSync(file + '.numbers'))
          journal = new DatabaseSync(file + '.numbers', { readOnly: true });
        return {
          number: db.prepare('SELECT NRCURRENT FROM ' + table).get()!.NRCURRENT,
          events: journal
            ? Number(journal.prepare('SELECT COUNT(*) AS n FROM events').get()!.n)
            : 0,
        };
      } finally {
        journal?.close();
        db.close();
      }
    };
    const before = snapshot();
    const cookiesBefore = await context.cookies(origin);
    attacker = createHttpServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<iframe src="${origin}${base}/execute"></iframe>`);
    });
    await new Promise<void>((resolve, reject) => {
      attacker!.once('error', reject);
      attacker!.listen(0, '127.0.0.1', resolve);
    });
    const address = attacker.address();
    if (!address || typeof address === 'string') throw Error('No attacker test port.');
    const page = await context.newPage();
    const replied = page.waitForResponse(
      (response) => response.url() === origin + base + '/execute',
    );
    await page.goto(`http://127.0.0.1:${address.port}/`);
    // Same host on another port: same-site, never same-origin.
    expect(new URL(origin).hostname).toBe('127.0.0.1');
    expect(new URL(origin).port).not.toBe(String(address.port));
    // Do not read this refused iframe request's raw headers or body: the browser
    // does not render the refused frame; finishing it in another renderer
    // process is one possible reason Playwright may not receive extra-info and
    // allHeaders()/headerValue() can wait forever. The server's status is the
    // evidence instead: admission answers 401 without a valid xtea-auth cookie,
    // so 403 proves the browser sent one and the read was refused by origin.
    // The comparison below proves only that the cookie jar did not change: it
    // cannot see Set-Cookie resetting the same value or rejected by the browser.
    // The server header check is in apps/server/src/admission.test.ts:155–172.
    const denied = await replied;
    expect(denied.status()).toBe(403);
    expect(await context.cookies(origin)).toEqual(cookiesBefore);
    expect(snapshot()).toEqual(before);
    const normal = page.waitForResponse(
      (response) => response.url() === origin + base + '/execute',
    );
    await page.goto(origin + '/#/projects/' + project.id + '/run');
    const started = await normal;
    expect(started.status()).toBe(200);
    const normalHeaders = await started.request().allHeaders();
    expect(normalHeaders['sec-fetch-site']).toBe('same-origin');
    expect(normalHeaders.origin).toBeUndefined();
    expect(normalHeaders['x-xtea-request']).toBe('1');
    expect((await started.json()).session.attributes.reserved).toBe('P009');
    expect(snapshot()).toEqual({ number: 10, events: before.events + 1 });
    // Real links cannot add the custom fetch header. A same-origin download
    // must still work using the browser's Fetch Metadata alone.
    const assetPath = base + '/assets/download?path=help%2Fguide.txt';
    await page.evaluate((href) => {
      const link = document.createElement('a');
      link.href = href;
      link.download = '';
      link.textContent = '同一オリジンの資料';
      document.getElementById('main')!.prepend(link);
    }, assetPath);
    const download = page.waitForEvent('download');
    await page.getByRole('link', { name: '同一オリジンの資料' }).click();
    expect(readFileSync((await (await download).path())!, 'utf8')).toBe('same-origin help');
  } finally {
    await context.close();
    if (attacker)
      await new Promise<void>((resolve, reject) =>
        attacker!.close((error) => (error ? reject(error) : resolve())),
      );
  }
});

test('RV-S12-CP1C-02: missing-run 404 retains valid login; logout during input returns to login without replay', async ({
  browser,
  playwright,
  baseURL,
}) => {
  const origin = new URL(baseURL!).origin;
  const context = await browser.newContext({ baseURL, storageState: empty });
  const revoker = await playwright.request.newContext({ baseURL, storageState: empty });
  try {
    await loginTestOwner(context.request, origin);
    const f = executionFixture('AuthWaiting');
    f.root.scripts[0]!.text = `
      var op=instance.createTableOperator('Insert','${f.table.id}');
      op.setValueOf('ID',1);op.setValueOf('COUNT',1);op.execute();
      var input=session.getInputDialog(); input.addField('名前','KANJI',0,'NAME');
      input.request('認証中の入力'); instance.commit();
    `;
    const created = await context.request.post('/api/projects', { data: { name: 'Auth waiting' } });
    expect(created.status()).toBe(201);
    const { project } = await created.json();
    const base = '/api/projects/' + project.id;
    expect(
      (
        await context.request.put(base + '/application', {
          data: { revision: 0, definition: f.definition },
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await context.request.post(base + '/application/apply', {
          data: { revision: 1, documentId: f.document.id },
        })
      ).status(),
    ).toBe(200);
    const page = await context.newPage();
    let starts = 0;
    page.on('request', (request) => {
      if (request.url().endsWith('/start')) starts++;
    });
    await page.goto('/#/projects/' + project.id + '/run');
    const started = page.waitForResponse((response) => response.url().endsWith('/start'));
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const state = await (await started).json();
    expect(state.status).toBe('waiting');
    const dialog = page.getByRole('dialog', { name: '認証中の入力', exact: true });
    await expect(dialog).toBeVisible();
    const replyPath = '**/execute/runs/*/reply';
    await page.route(
      replyPath,
      async (route) => {
        const target = new URL(route.request().url());
        target.pathname = target.pathname.replace(
          '/runs/' + state.id + '/',
          '/runs/' + randomUUID() + '/',
        );
        await route.continue({ url: target.href });
      },
      { times: 1 },
    );
    const missing = page.waitForResponse(
      (response) => response.url().includes('/execute/runs/') && response.url().endsWith('/reply'),
    );
    const valid = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/auth/session',
    );
    await dialog.getByRole('button', { name: '確定', exact: true }).click();
    expect((await missing).status()).toBe(404);
    expect((await (await valid).json()).authenticated).toBe(true);
    await expect(dialog).toBeVisible();
    await expect(page.getByRole('heading', { name: '所有者ログイン' })).toHaveCount(0);
    expect(starts).toBe(1);
    const token = (await context.cookies()).find((cookie) => cookie.name === 'xtea-auth')!.value;
    expect(
      (
        await revoker.post('/api/auth/logout', {
          headers: { Cookie: 'xtea-auth=' + token, Origin: origin },
          data: {},
        })
      ).status(),
    ).toBe(200);
    const revoked = page.waitForResponse(
      (response) => response.url().includes('/execute/runs/') && response.url().endsWith('/reply'),
    );
    const invalid = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/auth/session',
    );
    await dialog.getByRole('button', { name: '確定', exact: true }).click();
    expect((await revoked).status()).toBe(404);
    expect((await (await invalid).json()).authenticated).toBe(false);
    await expect(page.getByRole('heading', { name: '所有者ログイン' })).toBeVisible();
    expect(starts).toBe(1);
    await page.getByLabel('所有者ID', { exact: true }).fill(testOwnerId);
    await page.getByLabel('パスワード', { exact: true }).fill(testOwnerPassword());
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(page.getByText(/前の処理は終了または期限切れです/)).toBeVisible();
    expect(starts).toBe(1);
    const rows = await context.request.get(base + '/execute/' + f.document.id + '_List/records');
    expect(rows.status()).toBe(200);
    expect((await rows.json()).records).toHaveLength(0);
  } finally {
    await revoker.dispose();
    await context.close();
  }
});

test('browser login and logout use separate opaque sessions and reject cross-origin mutations', async ({
  browser,
  playwright,
  baseURL,
}) => {
  const origin = new URL(baseURL!).origin;
  const first = await browser.newContext({ baseURL, storageState: empty });
  const second = await playwright.request.newContext({ baseURL });
  try {
    await loginTestOwner(second, baseURL!);
    const page = await first.newPage();
    await page.goto('/');
    const login = await page.evaluate(
      async ({ id, password }) => {
        const response = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, password }),
        });
        return { status: response.status, body: await response.json() };
      },
      { id: testOwnerId, password: testOwnerPassword() },
    );
    expect(login.status).toBe(200);
    expect(login.body.authenticated).toBe(true);
    expect(JSON.stringify(login.body)).not.toContain(testOwnerPassword());
    const firstCookie = (await first.cookies()).find(
      (cookie) => cookie.name === 'xtea-auth',
    )!.value;
    const secondCookie = (await second.storageState()).cookies.find(
      (cookie) => cookie.name === 'xtea-auth',
    )!.value;
    expect(firstCookie).not.toBe(secondCookie);
    const csrf = await second.post('/api/auth/logout', {
      headers: { Origin: 'https://evil.example' },
      data: {},
    });
    expect(csrf.status()).toBe(403);
    expect((await (await second.get('/api/auth/session')).json()).authenticated).toBe(true);
    const loggedOut = await page.evaluate(async () => {
      const response = await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      return response.status;
    });
    expect(loggedOut).toBe(200);
    expect(
      (
        await (
          await second.get('/api/auth/session', { headers: { Cookie: 'xtea-auth=' + firstCookie } })
        ).json()
      ).authenticated,
    ).toBe(false);
    expect((await (await second.get('/api/auth/session')).json()).authenticated).toBe(true);
    expect(
      (
        await second.post('/api/auth/login', {
          headers: { Origin: origin },
          data: { id: testOwnerId, password: 'wrong' },
        })
      ).status(),
    ).toBe(401);
  } finally {
    await first.close();
    await second.dispose();
  }
});

test('packaged server revokes owner sessions after local recovery and restart using an isolated scratch root', async ({
  playwright,
}) => {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-auth-e2e-'));
  const firstPassword = randomBytes(32).toString('base64url');
  const replacementPassword = randomBytes(32).toString('base64url');
  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;
  const launch = () =>
    spawn(process.execPath, [resolve('dist/server/index.mjs')], {
      env: { ...process.env, XTEA_DATA_DIR: root, XTEA_PORT: String(port) },
      windowsHide: true,
      stdio: 'ignore',
    });
  let server: ChildProcess | undefined;
  let api: APIRequestContext | undefined;
  try {
    await localOwner(root, 'setup', 'isolated-owner', firstPassword);
    server = launch();
    api = await playwright.request.newContext({
      baseURL: origin,
      extraHTTPHeaders: { Origin: origin },
    });
    await ready(api, origin);
    const authenticate = (password: string) =>
      api!.post('/api/auth/login', {
        headers: { Origin: origin },
        data: { id: 'isolated-owner', password },
      });
    expect((await authenticate(firstPassword)).status()).toBe(200);
    const original = (await api.storageState()).cookies.find(
      (cookie) => cookie.name === 'xtea-auth',
    )!.value;
    await localOwner(root, 'recover', 'isolated-owner', replacementPassword);
    expect((await (await api.get('/api/auth/session')).json()).authenticated).toBe(false);
    expect((await authenticate(firstPassword)).status()).toBe(401);
    expect((await authenticate(replacementPassword)).status()).toBe(200);
    const recovered = (await api.storageState()).cookies.find(
      (cookie) => cookie.name === 'xtea-auth',
    )!.value;
    expect(original).not.toBe(recovered);
    await api.dispose();
    api = undefined;
    await stop(server);
    server = launch();
    api = await playwright.request.newContext({
      baseURL: origin,
      extraHTTPHeaders: { Origin: origin },
    });
    await ready(api, origin);
    expect(
      (
        await (
          await api.get('/api/auth/session', { headers: { Cookie: 'xtea-auth=' + recovered } })
        ).json()
      ).authenticated,
    ).toBe(false);
    expect((await authenticate(replacementPassword)).status()).toBe(200);
  } finally {
    await api?.dispose();
    if (server) await stop(server);
    rmSync(root, { recursive: true, force: true });
  }
});
