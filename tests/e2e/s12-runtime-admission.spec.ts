import { randomBytes, randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { expect, test, type Browser, type BrowserContext, type Page } from './support/owner-test';
import { newFunction, type ApplicationDefinition, type ModelDocument } from '@xtea/model';
import { executionFixture } from '../fixtures/execution';
import { rowAdditionFixture } from '../fixtures/detail-row-add';
import { recordImagesFixture } from '../fixtures/r14-record-images';
import { reportFixture } from '../fixtures/report-pdf';
import { inspectPdf } from '../fixtures/pdf-inspection';
import { recordSeedHeaders } from './support/record-seed';
import { runtimePreloadFixture } from '../fixtures/runtime-preload';
import { headerDetailFixture } from '../fixtures/header-detail';
import { aggregateNumberingDeleteFixture } from '../fixtures/aggregate-numbering-delete';
import { assetImageFixture } from '../fixtures/project-assets';
import { e2eDataRoot } from './support/data-root';
import { businessSnapshot, committedRows } from './support/business-snapshot';
import { reloadSettled } from './support/settle';
import { localOwner, loginOwner, testOwnerId, testOwnerPassword } from './support/owner-auth';

const empty = { cookies: [], origins: [] };
const password = 'runtime test password';

async function provision(
  page: Page,
  definition: ApplicationDefinition,
  document: ModelDocument,
  name: string,
  accounts: { id: string; menuGrant: string }[],
) {
  const created = await page.request.post('/api/projects', { data: { name } });
  expect(created.status()).toBe(201);
  const id = (await created.json()).project.id as string;
  const base = '/api/projects/' + id;
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).status(),
  ).toBe(200);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: document.id },
      })
    ).status(),
  ).toBe(200);
  for (const account of accounts) {
    const user = await page.request.post(base + '/users', {
      data: {
        id: account.id,
        name: account.id,
        employeeNumber: '',
        email: '',
        enabled: true,
        validFrom: '2020-01-01T00:00:00.000Z',
        validUntil: null,
        menuGrant: account.menuGrant,
        password,
        confirmation: password,
      },
    });
    expect(user.status(), await user.text()).toBe(201);
  }
  return { id, base };
}

async function runtime(
  browser: Browser,
  baseURL: string,
  project: string,
  id = 'alice',
  secret = password,
) {
  const context = await browser.newContext({
    baseURL,
    storageState: empty,
    extraHTTPHeaders: { Origin: new URL(baseURL).origin },
  });
  const login = await context.request.post('/api/auth/runtime/login', {
    data: { project, id, password: secret },
  });
  expect(login.status()).toBe(200);
  const body = await login.json();
  expect(body.authenticated).toBe(true);
  expect(body.user).toMatchObject({ id, project, role: 'runtime' });
  expect(body.runtimeLifetime).toMatch(/^[A-Za-z0-9_-]{22}$/);
  const tab = randomUUID();
  const headers = { 'X-Xtea-Tab': tab, 'X-Xtea-Runtime-Lifetime': body.runtimeLifetime as string };
  return { context, tab, lifetime: body.runtimeLifetime as string, headers };
}

async function close(contexts: BrowserContext[]) {
  for (const context of contexts) await context.close();
}

/** Create a real, already-restorable detached XF310 parent without using an
 * owner fixture or a synthetic runtime response. */
async function restoredAggregate(
  page: Page,
  browser: Browser,
  baseURL: string,
  prefix: string,
  childScript?: string,
) {
  const f = rowAdditionFixture(prefix);
  f.child.scripts[0]!.text =
    childScript ??
    "var input=session.getInputDialog();input.request('Restored child');instance.returnMap.put('RETURN_CODE','01');";
  const other = newFunction(prefix + '_NEXT', f.header, 'XF000');
  other.table = '';
  other.name = 'After restored child';
  other.scripts = [
    {
      id: 'run',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: "var input=session.getInputDialog();input.request('Successor wait');",
    },
  ];
  f.document.functions.push(other);
  f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.edit.id, other.id] }];
  const project = await provision(page, f.definition, f.document, 'Restored aggregate', [
    { id: 'alice', menuGrant: 'MAIN' },
    { id: 'bob', menuGrant: 'MAIN' },
  ]);
  const seeded = await page.request.post(
    project.base + '/execute/' + f.header.id + '_CRUD/records',
    {
      headers: recordSeedHeaders(),
      data: { definitionRevision: 1, values: { ...f.key, TITLE: 'before' } },
    },
  );
  expect(seeded.status(), await seeded.text()).toBe(201);
  const alice = await runtime(browser, baseURL, project.id);
  const aggregate = project.base + '/execute/' + f.edit.id + '/aggregate';
  const opened = await alice.context.request.post(aggregate, {
    headers: alice.headers,
    data: f.key,
  });
  expect(opened.status(), await opened.text()).toBe(200);
  const snapshot = await opened.json();
  const draft = { header: { ...f.key, TITLE: 'staged' }, rows: [] };
  const requested = await alice.context.request.post(
    project.base + '/execute/session-recovery/intent',
    {
      headers: alice.headers,
      data: { requestId: randomUUID(), functionId: f.edit.id },
    },
  );
  expect(requested.status(), await requested.text()).toBe(200);
  const intent = await requested.json();
  const aggregateHeaders = () => ({
    ...alice.headers,
    ...(snapshot.directWrite && {
      'X-Xtea-Aggregate-Owner': snapshot.frameId as string,
      'X-Xtea-Aggregate-Attempt': randomUUID(),
    }),
  });
  const start = {
    headers: { ...aggregateHeaders(), 'X-Xtea-Detached-Request': intent.attemptId },
    data: { action: 'call', button: 0, draft, key: f.key, revision: snapshot.revision },
  };
  const first = await alice.context.request.post(aggregate + '/add', start);
  expect(first.status(), await first.text()).toBe(200);
  const child = (await first.json()).child;
  expect(child.status).toBe('waiting');
  const replay = await alice.context.request.post(aggregate + '/add', start);
  expect(replay.status()).toBe(409);
  const confirmed = await alice.context.request.post(
    project.base + '/execute/session-recovery/confirm',
    {
      headers: alice.headers,
      data: { attemptId: intent.attemptId, runId: child.id },
    },
  );
  expect(confirmed.status(), await confirmed.text()).toBe(200);
  const reply = await alice.context.request.post(
    project.base + '/execute/runs/' + child.id + '/reply',
    {
      headers: alice.headers,
      data: { stepId: child.pending.stepId, cancel: false, values: {} },
    },
  );
  expect(reply.status()).toBe(200);
  const finish = await alice.context.request.post(aggregate + '/add', {
    headers: aggregateHeaders(),
    data: { action: 'finish', executionId: child.id, key: f.key, revision: snapshot.revision },
  });
  expect(finish.status(), await finish.text()).toBe(200);
  const view = await alice.context.request.get(project.base + '/execute/presentation', {
    headers: alice.headers,
  });
  expect((await view.json()).aggregateRestore).toEqual({ functionId: f.edit.id, key: f.key });
  return { f, other, project, alice, aggregate, firstChild: child.id as string };
}

async function acknowledgeDetached(page: Page) {
  const recorded = page.waitForResponse((response) =>
    response.url().endsWith('/session-recovery/acknowledge'),
  );
  const button = page.getByRole('button', { name: '保存状況を確認して新規実行を許可' });
  await button.click();
  expect((await recorded).status()).toBe(200);
  await expect(button).toHaveCount(0);
}

for (const mode of ['switch', 'lost response', 'late logout'] as const)
  test(`restored runtime aggregate child start is guarded through ${mode}`, async ({
    page,
    browser,
    baseURL,
  }) => {
    const h = await restoredAggregate(
      page,
      browser,
      baseURL!,
      'S12Restored' + mode.replace(/\W/g, ''),
    );
    const user = await h.alice.context.newPage();
    let release!: () => void, observed!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const started = new Promise<void>((resolve) => (observed = resolve));
    let releaseDelete!: () => void, observedDelete!: () => void;
    const heldDelete = new Promise<void>((resolve) => (releaseDelete = resolve));
    const deleted = new Promise<void>((resolve) => (observedDelete = resolve));
    let calls = 0,
      deletes = 0,
      successors = 0,
      sessionEnds = 0;
    try {
      await user.addInitScript(
        (tab) => sessionStorage.setItem('xtea-runtime-tab', tab),
        h.alice.tab,
      );
      user.on('request', (request) => {
        if (request.method() === 'POST' && request.url().endsWith('/' + h.other.id + '/start'))
          successors++;
        if (request.method() === 'DELETE' && request.url().endsWith('/execute/session'))
          sessionEnds++;
      });
      await user.route('**/aggregate/add', async (route) => {
        if (route.request().postDataJSON().action !== 'call') return route.continue();
        calls++;
        const response = await route.fetch();
        expect(response.status(), await response.text()).toBe(200);
        if (mode === 'switch') {
          const marker = await h.alice.context.request.post(
            h.project.base + '/execute/session-recovery/marker',
            {
              headers: h.alice.headers,
              data: {},
            },
          );
          const intent = (await marker.json()).marker;
          const forged = await h.alice.context.request.post(
            h.project.base + '/execute/session-recovery/confirm',
            {
              headers: h.alice.headers,
              data: { attemptId: intent.attemptId, runId: h.firstChild },
            },
          );
          expect(forged.status()).toBe(404); // Same user/function, but a different real aggregate run.
        }
        observed();
        await held;
        if (mode === 'lost response') return route.abort('failed');
        try {
          await route.fulfill({ response });
        } catch {
          /* Logout may abort the old request. */
        }
      });
      await user.route('**/execute/runs/*', async (route) => {
        if (route.request().method() !== 'DELETE' || mode !== 'switch') return route.continue();
        deletes++;
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        observedDelete();
        await heldDelete;
        await route.fulfill({ response });
      });
      await user.goto('/');
      await expect(user.getByLabel('見出し名')).toHaveValue('staged');
      await user.getByRole('button', { name: '外部から行を追加' }).click();
      await started;
      await expect(user.getByRole('combobox', { name: '実行メニュー' })).toBeDisabled();
      await expect(user.getByRole('button', { name: 'セッションを終了' })).toBeDisabled();
      await expect(user.getByRole('button', { name: /After restored child/ })).toBeDisabled();
      expect(successors).toBe(0);
      if (mode === 'late logout') {
        user.once('dialog', (dialog) => void dialog.accept());
        const logoutResponse = user.waitForResponse(
          (response) =>
            response.url().endsWith('/api/auth/logout') && response.request().method() === 'POST',
        );
        await user.getByRole('button', { name: 'ログアウト', exact: true }).click();
        const firstLogout = await logoutResponse;
        if (firstLogout.status() === 409) {
          expect(await firstLogout.json()).toMatchObject({
            authenticated: true,
            logout: { complete: false, sessions: [expect.objectContaining({ status: 'busy' })] },
          });
          // W6 does not implicitly drop the waiting child on first logout.
          // Release only this old client's wait while its browser response is held.
          const released = user.waitForResponse(
            (response) =>
              response.url().endsWith('/api/auth/logout') &&
              response.request().method() === 'POST' &&
              response.request().postDataJSON().releaseBusy === true,
          );
          await user.getByRole('button', { name: '入力待ちの処理を中止' }).click();
          expect((await released).status()).toBe(409);
          await user.getByRole('button', { name: '確定を再試行' }).click();
        } else expect(firstLogout.status()).toBe(200);
        await expect(user.getByRole('heading', { name: '利用者ログイン' })).toBeVisible();
        await user.getByLabel('プロジェクトID').fill(h.project.id);
        await user.getByLabel('利用者ID').fill('alice');
        await user.getByLabel('パスワード', { exact: true }).fill(password);
        await user.getByRole('button', { name: 'ログイン', exact: true }).click();
        await expect(user.getByRole('heading', { name: '利用者: alice' })).toBeVisible();
        release();
        const acknowledge = user.getByRole('button', { name: '保存状況を確認して新規実行を許可' });
        const menu = user.getByRole('combobox', { name: '実行メニュー' });
        // Wait for projection/marker recovery before deciding whether a warning
        // needs acknowledgement; the account heading appears earlier.
        await expect
          .poll(
            async () =>
              (await acknowledge.isVisible()) || (await menu.isEnabled().catch(() => false)),
          )
          .toBe(true);
        if (await acknowledge.isVisible()) await acknowledge.click();
        await expect(menu).toBeEnabled();
        expect(successors).toBe(0);
      } else if (mode === 'lost response') {
        release();
        const acknowledge = user.getByRole('button', { name: '保存状況を確認して新規実行を許可' });
        await expect(acknowledge).toBeVisible();
        await expect(user.getByRole('button', { name: /After restored child/ })).toBeDisabled();
        await acknowledge.click();
        user.once('dialog', (dialog) => void dialog.accept());
        await user.getByRole('button', { name: /After restored child/ }).click();
        await expect(
          user.getByText(
            '前の子処理の起動結果を確認できません。画面を再読み込みし「前のセッションを確認」を押してください。',
          ),
        ).toBeVisible();
        expect(successors).toBe(0);
        await user.getByRole('button', { name: 'セッションを終了' }).click();
        await expect(
          user.getByText('前の起動結果を復元して終了するか、再ログインしてください。'),
        ).toBeVisible();
        expect(sessionEnds).toBe(0);
        await reloadSettled(user);
        await expect(user.getByRole('dialog', { name: 'Restored child' })).toBeVisible();
        expect(successors).toBe(0);
      } else {
        release();
        const child = user.getByRole('dialog', { name: 'Restored child' });
        await expect(child).toBeVisible();
        expect(
          await user.evaluate(
            (id) => sessionStorage.getItem('xtea-detached-start:' + id + ':alice'),
            h.project.id,
          ),
        ).toBeNull();
        await child.getByRole('button', { name: '処理を終了して機能を選択' }).click();
        await user.getByRole('button', { name: /After restored child/ }).click();
        await deleted;
        expect(deletes).toBe(1);
        expect(successors).toBe(0);
        releaseDelete();
        await expect(user.getByRole('dialog', { name: 'Successor wait' })).toBeVisible();
        expect(successors).toBe(1);
      }
      expect(calls).toBe(1);
    } finally {
      release?.();
      releaseDelete?.();
      await h.alice.context.close();
    }
  });

test('a restored runtime aggregate immediately completed child confirms and clears its registry row', async ({
  page,
  browser,
  baseURL,
}) => {
  const script = `
    if (session.getAttribute('started') !== 'yes') {
      session.setAttribute('started','yes'); instance.commit();
      var input=session.getInputDialog();input.request('Restored child');
    }
    instance.returnMap.put('RETURN_CODE','01');
  `;
  const h = await restoredAggregate(page, browser, baseURL!, 'S12DetachedImmediate', script);
  const user = await h.alice.context.newPage();
  try {
    await user.addInitScript((tab) => sessionStorage.setItem('xtea-runtime-tab', tab), h.alice.tab);
    await user.goto('/');
    const confirmation = user.waitForResponse((response) =>
      response.url().endsWith('/session-recovery/confirm'),
    );
    await user.getByRole('button', { name: '外部から行を追加' }).click();
    const result = await confirmation;
    expect(result.status(), await result.text()).toBe(200);
    expect((await result.json()).confirmed).toBe(true);
    await expect(user.getByRole('button', { name: '前のセッションを確認' })).toHaveCount(0);
    await expect(user.getByRole('combobox', { name: '実行メニュー' })).toBeEnabled();
    expect(
      (await h.alice.context.cookies()).some((cookie) => cookie.name.startsWith('xtea-recovery-')),
    ).toBe(false);
  } finally {
    await h.alice.context.close();
  }
});

test('restored runtime aggregate unknown start remains blocked after acknowledgement and reload', async ({
  page,
  browser,
  baseURL,
}) => {
  const h = await restoredAggregate(page, browser, baseURL!, 'S12DetachedReload');
  const user = await h.alice.context.newPage();
  let calls = 0,
    successors = 0,
    ends = 0;
  try {
    await user.addInitScript((tab) => sessionStorage.setItem('xtea-runtime-tab', tab), h.alice.tab);
    user.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/' + h.other.id + '/start'))
        successors++;
      if (request.method() === 'DELETE' && request.url().endsWith('/execute/session')) ends++;
    });
    await user.route('**/aggregate/add', async (route) => {
      if (route.request().postDataJSON().action !== 'call') return route.continue();
      calls++;
      await route.abort('failed'); // From the caller's perspective dispatch is uncertain.
    });
    await user.goto('/');
    await user.getByRole('button', { name: '外部から行を追加' }).click();
    await acknowledgeDetached(user);
    await reloadSettled(user);
    expect(
      await user.evaluate(
        (id) => sessionStorage.getItem('xtea-detached-start:' + id + ':alice'),
        h.project.id,
      ),
    ).not.toBeNull();
    await expect(
      user.getByText(
        '前の子処理の起動結果が不明です。保存状況を確認し、前のセッションを確認してください。',
      ),
    ).toBeVisible();
    await user.getByRole('button', { name: '前のセッションを確認' }).click();
    await expect(
      user.getByText('現在のセッションです。ログアウトしてから確認してください。'),
    ).toBeVisible();
    await expect(user.getByRole('button', { name: '前のセッションを終了' })).toHaveCount(0);
    user.once('dialog', (dialog) => void dialog.accept());
    await user.getByRole('button', { name: /After restored child/ }).click();
    await expect(user.getByText('前のセッションを確認して終了してください。')).toBeVisible();
    expect(successors).toBe(0);
    await user.getByRole('button', { name: 'セッションを終了' }).click();
    await expect(
      user.getByText('前の起動結果を復元して終了するか、再ログインしてください。'),
    ).toBeVisible();
    expect(ends).toBe(0);
    await user.getByRole('button', { name: 'ログアウト', exact: true }).click();
    await expect(user.getByRole('heading', { name: '利用者ログイン' })).toBeVisible();
    await user.getByLabel('プロジェクトID').fill(h.project.id);
    await user.getByLabel('利用者ID').fill('alice');
    await user.getByLabel('パスワード', { exact: true }).fill(password);
    await user.getByRole('button', { name: 'ログイン', exact: true }).click();
    await user.getByRole('button', { name: /After restored child/ }).click();
    await expect(user.getByRole('dialog', { name: 'Successor wait' })).toBeVisible();
    expect(
      await user.evaluate(
        (id) => sessionStorage.getItem('xtea-detached-start:' + id + ':alice'),
        h.project.id,
      ),
    ).toBeNull();
    expect(calls).toBe(1);
    expect(successors).toBe(1);
  } finally {
    await h.alice.context.close();
  }
});

test('a shared-cookie replacement repairs a damaged marker before checking and starting', async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(60_000);
  const h = await restoredAggregate(page, browser, baseURL!, 'S12DetachedCookie');
  const user = await h.alice.context.newPage();
  let successors = 0;
  try {
    const before = committedRows(
      h.project.id,
      h.f.document.id,
      [h.f.header.id, h.f.detail.id],
      e2eDataRoot(),
    );
    await user.addInitScript((tab) => sessionStorage.setItem('xtea-runtime-tab', tab), h.alice.tab);
    user.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/' + h.other.id + '/start'))
        successors++;
    });
    await user.route('**/aggregate/add', async (route) => {
      if (route.request().postDataJSON().action !== 'call') return route.continue();
      const real = await route.fetch();
      expect(real.status()).toBe(200); // The old session really owns a waiting child.
      expect((await real.json()).child.status).toBe('waiting');
      await route.abort('failed');
    });
    await user.goto('/');
    await user.getByRole('button', { name: '外部から行を追加' }).click();
    await expect(
      user.getByRole('button', { name: '保存状況を確認して新規実行を許可' }),
    ).toBeVisible();
    const key = 'xtea-detached-start:' + h.project.id + ':alice';
    const original = await user.evaluate((key) => sessionStorage.getItem(key), key);
    expect(original).not.toBeNull();
    const oldCookie = (await h.alice.context.cookies()).find(
      (item) => item.name === 'xtea-auth',
    )!.value;
    // A second login changes the shared cookie without revoking the first session.
    const replacement = await h.alice.context.request.post(baseURL! + '/api/auth/runtime/login', {
      data: { project: h.project.id, id: 'alice', password },
    });
    expect(replacement.status()).toBe(200);
    const replacementCookie = (await h.alice.context.cookies()).find(
      (item) => item.name === 'xtea-auth',
    )!.value;
    const logout = user.waitForResponse((response) => response.url().endsWith('/api/auth/logout'));
    user.once('dialog', (dialog) => void dialog.accept());
    await user.getByRole('button', { name: 'ログアウト', exact: true }).click();
    expect((await logout).status()).toBe(401);
    expect(await user.evaluate((key) => sessionStorage.getItem(key), key)).toBe(original);
    // Damaging the browser cache alone cannot resolve or erase the server intent.
    await user.evaluate((key) => sessionStorage.setItem(key, '{damaged'), key);
    expect(await user.evaluate((key) => sessionStorage.getItem(key), key)).toBe('{damaged');
    await user.getByLabel('プロジェクトID').fill(h.project.id);
    await user.getByLabel('利用者ID').fill('alice');
    await user.getByLabel('パスワード', { exact: true }).fill(password);
    await user.getByRole('button', { name: 'ログイン', exact: true }).click();
    await user.getByRole('button', { name: '前のセッションを確認' }).click();
    expect(await user.evaluate((key) => sessionStorage.getItem(key), key)).toBe(original);
    await expect(
      user.getByText('前のセッションが実行中です。終了すると、その未保存の処理は破棄されます。'),
    ).toBeVisible();
    expect(await user.evaluate((key) => sessionStorage.getItem(key), key)).toBe(original);
    expect(successors).toBe(0);
    const ended = user.waitForResponse((response) =>
      response.url().endsWith('/session-recovery/end'),
    );
    await user.getByRole('button', { name: '前のセッションを終了' }).click();
    expect((await (await ended).json()).status).toBe('ended');
    await expect(user.getByRole('button', { name: '前のセッションを確認' })).toHaveCount(0);
    expect(await user.evaluate((key) => sessionStorage.getItem(key), key)).toBeNull();
    const oldStatus = await page.request.get('/api/auth/session', {
      headers: { Cookie: 'xtea-auth=' + oldCookie },
    });
    expect((await oldStatus.json()).authenticated).toBe(false);
    const otherStatus = await page.request.get('/api/auth/session', {
      headers: { Cookie: 'xtea-auth=' + replacementCookie },
    });
    expect((await otherStatus.json()).user.id).toBe('alice');
    expect(
      committedRows(h.project.id, h.f.document.id, [h.f.header.id, h.f.detail.id], e2eDataRoot()),
    ).toEqual(before);
    // Disposal evidence does not acknowledge potentially committed work.
    const acknowledge = user.getByRole('button', { name: '保存状況を確認して新規実行を許可' });
    await expect(acknowledge).toBeVisible();
    await expect(user.getByRole('button', { name: /After restored child/ })).toBeDisabled();
    await acknowledge.click();
    await user.getByRole('button', { name: /After restored child/ }).click();
    await expect(user.getByRole('dialog', { name: 'Successor wait' })).toBeVisible();
    expect(successors).toBe(1);
  } finally {
    await h.alice.context.close();
  }
});

test('a lost recovery end reply keeps the marker until an explicit server-confirmed check', async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(60_000);
  const h = await restoredAggregate(page, browser, baseURL!, 'S12DetachedLostRecovery');
  const user = await h.alice.context.newPage();
  let release!: () => void, observed!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const ended = new Promise<void>((resolve) => (observed = resolve));
  let ends = 0,
    successors = 0;
  try {
    const before = committedRows(
      h.project.id,
      h.f.document.id,
      [h.f.header.id, h.f.detail.id],
      e2eDataRoot(),
    );
    await user.addInitScript((tab) => sessionStorage.setItem('xtea-runtime-tab', tab), h.alice.tab);
    user.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/' + h.other.id + '/start'))
        successors++;
    });
    await user.route('**/aggregate/add', async (route) => {
      if (route.request().postDataJSON().action !== 'call') return route.continue();
      const real = await route.fetch();
      expect(real.status()).toBe(200);
      await route.abort('failed');
    });
    await user.route('**/session-recovery/end', async (route) => {
      ends++;
      const real = await route.fetch();
      expect(real.status()).toBe(200);
      expect((await real.json()).status).toBe('ended');
      observed();
      await held;
      await route.abort('failed');
    });
    await user.goto('/');
    await user.getByRole('button', { name: '外部から行を追加' }).click();
    await acknowledgeDetached(user);
    const key = 'xtea-detached-start:' + h.project.id + ':alice';
    const original = await user.evaluate((key) => sessionStorage.getItem(key), key);
    const replacement = await h.alice.context.request.post(baseURL! + '/api/auth/runtime/login', {
      data: { project: h.project.id, id: 'alice', password },
    });
    expect(replacement.status()).toBe(200);
    user.once('dialog', (dialog) => void dialog.accept());
    await reloadSettled(user);
    await user.getByRole('button', { name: '前のセッションを確認' }).click();
    await user.getByRole('button', { name: '前のセッションを終了' }).click();
    await ended;
    expect(await user.evaluate((key) => sessionStorage.getItem(key), key)).toBe(original);
    expect(successors).toBe(0);
    await expect(user.getByRole('button', { name: '前のセッションを確認' })).toBeDisabled();
    release();
    await expect(user.getByText('Failed to fetch')).toBeVisible();
    expect(await user.evaluate((key) => sessionStorage.getItem(key), key)).toBe(original);
    expect(ends).toBe(1);
    expect(successors).toBe(0);
    await user.getByRole('button', { name: '前のセッションを確認' }).click();
    await expect(user.getByRole('button', { name: '前のセッションを確認' })).toHaveCount(0);
    expect(await user.evaluate((key) => sessionStorage.getItem(key), key)).toBeNull();
    await expect(
      user.getByText('前の子処理の結果は不明です。保存済みデータを確認してから実行してください。'),
    ).toBeVisible();
    expect(
      committedRows(h.project.id, h.f.document.id, [h.f.header.id, h.f.detail.id], e2eDataRoot()),
    ).toEqual(before);
    await user.getByRole('button', { name: /After restored child/ }).click();
    await expect(user.getByRole('dialog', { name: 'Successor wait' })).toBeVisible();
    expect(ends).toBe(1);
    expect(successors).toBe(1);
  } finally {
    release?.();
    await h.alice.context.close();
  }
});

test('a different runtime user is not blocked by another user’s unknown detached start', async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(60_000);
  const h = await restoredAggregate(page, browser, baseURL!, 'S12DetachedOtherUser');
  const user = await h.alice.context.newPage();
  try {
    await user.addInitScript((tab) => sessionStorage.setItem('xtea-runtime-tab', tab), h.alice.tab);
    await user.route('**/aggregate/add', async (route) => {
      if (route.request().postDataJSON().action !== 'call') return route.continue();
      await route.abort('failed');
    });
    await user.goto('/');
    await user.getByRole('button', { name: '外部から行を追加' }).click();
    await expect(
      user.getByRole('button', { name: '保存状況を確認して新規実行を許可' }),
    ).toBeVisible();
    const key = 'xtea-detached-start:' + h.project.id + ':alice';
    const original = await user.evaluate((key) => sessionStorage.getItem(key), key);
    expect(original).not.toBeNull();
    const replacement = await h.alice.context.request.post(baseURL! + '/api/auth/runtime/login', {
      data: { project: h.project.id, id: 'bob', password },
    });
    expect(replacement.status()).toBe(200);
    user.once('dialog', (dialog) => void dialog.accept());
    await reloadSettled(user);
    await expect(user.getByRole('heading', { name: '利用者: bob' })).toBeVisible();
    await expect(
      user.getByRole('button', { name: '保存状況を確認して新規実行を許可' }),
    ).toHaveCount(0);
    await expect(user.getByRole('button', { name: '前のセッションを確認' })).toHaveCount(0);
    await user.getByRole('button', { name: /After restored child/ }).click();
    await expect(user.getByRole('dialog', { name: 'Successor wait' })).toBeVisible();
    expect(await user.evaluate((key) => sessionStorage.getItem(key), key)).toBe(original);
    expect(
      await user.evaluate(
        (id) => sessionStorage.getItem('xtea-detached-start:' + id + ':bob'),
        h.project.id,
      ),
    ).toBeNull();
  } finally {
    await h.alice.context.close();
  }
});

test('an owner-disabled and re-enabled user resolves the already drained old session on re-login', async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(60_000);
  const h = await restoredAggregate(page, browser, baseURL!, 'S12DetachedDisabled');
  const user = await h.alice.context.newPage();
  try {
    const before = committedRows(
      h.project.id,
      h.f.document.id,
      [h.f.header.id, h.f.detail.id],
      e2eDataRoot(),
    );
    await user.addInitScript((tab) => sessionStorage.setItem('xtea-runtime-tab', tab), h.alice.tab);
    await user.route('**/aggregate/add', async (route) => {
      if (route.request().postDataJSON().action !== 'call') return route.continue();
      const real = await route.fetch();
      expect(real.status()).toBe(200);
      expect((await real.json()).child.status).toBe('waiting');
      await route.abort('failed');
    });
    await user.goto('/');
    await user.getByRole('button', { name: '外部から行を追加' }).click();
    await acknowledgeDetached(user);
    const key = 'xtea-detached-start:' + h.project.id + ':alice';
    const original = await user.evaluate((key) => sessionStorage.getItem(key), key);
    expect(original).not.toBeNull();
    const users = await (await page.request.get(h.project.base + '/users')).json();
    const account = users.users.find((entry: { id: string }) => entry.id === 'alice');
    const disabled = await page.request.put(h.project.base + '/users', {
      data: { ...account, enabled: false },
    });
    expect(disabled.status()).toBe(200);
    // The real stale-principal check installs the revocation and waits for the child drain.
    const denied = await h.alice.context.request.get('/api/auth/session');
    expect((await denied.json()).authenticated).toBe(false);
    const updated = (await disabled.json()).user;
    const enabled = await page.request.put(h.project.base + '/users', {
      data: { ...updated, enabled: true },
    });
    expect(enabled.status()).toBe(200);
    user.once('dialog', (dialog) => void dialog.accept());
    await reloadSettled(user);
    await user.getByRole('button', { name: '利用者としてログイン' }).click();
    await expect(user.getByRole('heading', { name: '利用者ログイン' })).toBeVisible();
    await user.getByLabel('プロジェクトID').fill(h.project.id);
    await user.getByLabel('利用者ID').fill('alice');
    await user.getByLabel('パスワード', { exact: true }).fill(password);
    await user.getByRole('button', { name: 'ログイン', exact: true }).click();
    const checked = user.waitForResponse((response) =>
      response.url().endsWith('/session-recovery/check'),
    );
    await user.getByRole('button', { name: '前のセッションを確認' }).click();
    expect((await (await checked).json()).status).toBe('ended');
    await expect(user.getByRole('button', { name: '前のセッションを確認' })).toHaveCount(0);
    expect(await user.evaluate((key) => sessionStorage.getItem(key), key)).toBeNull();
    expect(
      committedRows(h.project.id, h.f.document.id, [h.f.header.id, h.f.detail.id], e2eDataRoot()),
    ).toEqual(before);
    await user.getByRole('button', { name: /After restored child/ }).click();
    await expect(user.getByRole('dialog', { name: 'Successor wait' })).toBeVisible();
  } finally {
    await h.alice.context.close();
  }
});

test('a registry detached intent resolves after the old server process dies and a fresh server starts', async ({
  browser,
}) => {
  test.setTimeout(90_000);
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-recovery-restart-'));
  const listener = createServer();
  await new Promise<void>((done) => listener.listen(0, '127.0.0.1', done));
  const address = listener.address();
  if (!address || typeof address === 'string') throw Error('No allocated test port.');
  const port = address.port;
  await new Promise<void>((done) => listener.close(() => done()));
  const origin = `http://127.0.0.1:${port}`;
  const ownerPassword = randomBytes(32).toString('base64url');
  const launch = () =>
    spawn(process.execPath, [resolve('dist/server/index.mjs')], {
      env: { ...process.env, XTEA_DATA_DIR: root, XTEA_PORT: String(port) },
      windowsHide: true,
      stdio: 'ignore',
    });
  const kill = async (child: ChildProcess) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const stopped = new Promise<void>((done) => child.once('exit', () => done()));
    child.kill('SIGKILL');
    await stopped;
  };
  let server: ChildProcess | undefined;
  let owner: BrowserContext | undefined;
  let alice: BrowserContext | undefined;
  try {
    await localOwner(root, 'setup', 'recovery-owner', ownerPassword);
    server = launch();
    owner = await browser.newContext({ baseURL: origin, extraHTTPHeaders: { Origin: origin } });
    const ready = async () =>
      expect
        .poll(async () => {
          try {
            return (await owner!.request.get('/api/health')).status();
          } catch {
            return 0;
          }
        })
        .toBe(200);
    await ready();
    await loginOwner(owner.request, origin, 'recovery-owner', ownerPassword);
    const ownerPage = await owner.newPage();
    const h = await restoredAggregate(ownerPage, browser, origin, 'S12DetachedRestart');
    alice = h.alice.context;
    const user = await alice.newPage();
    const before = committedRows(
      h.project.id,
      h.f.document.id,
      [h.f.header.id, h.f.detail.id],
      root,
    );
    await user.addInitScript((tab) => sessionStorage.setItem('xtea-runtime-tab', tab), h.alice.tab);
    await user.route('**/aggregate/add', async (route) => {
      if (route.request().postDataJSON().action !== 'call') return route.continue();
      const real = await route.fetch();
      expect(real.status()).toBe(200);
      expect((await real.json()).child.status).toBe('waiting');
      await route.abort('failed');
    });
    await user.goto('/');
    await user.getByRole('button', { name: '外部から行を追加' }).click();
    await acknowledgeDetached(user);
    const key = 'xtea-detached-start:' + h.project.id + ':alice';
    const marker = await user.evaluate((key) => sessionStorage.getItem(key), key);
    expect(marker).not.toBeNull();
    expect(JSON.parse(marker!).processId).toBe(server.pid);
    await kill(server);
    await user.evaluate((key) => sessionStorage.removeItem(key), key);
    server = launch();
    await ready();
    user.once('dialog', (dialog) => void dialog.accept());
    await reloadSettled(user);
    await user.getByRole('button', { name: '利用者としてログイン' }).click();
    await user.getByLabel('プロジェクトID').fill(h.project.id);
    await user.getByLabel('利用者ID').fill('alice');
    await user.getByLabel('パスワード', { exact: true }).fill(password);
    await user.getByRole('button', { name: 'ログイン', exact: true }).click();
    const checked = user.waitForResponse((response) =>
      response.url().endsWith('/session-recovery/check'),
    );
    await user.getByRole('button', { name: '前のセッションを確認' }).click();
    expect((await (await checked).json()).status).toBe('ended');
    await expect(user.getByRole('button', { name: '前のセッションを確認' })).toHaveCount(0);
    expect(await user.evaluate((key) => sessionStorage.getItem(key), key)).toBeNull();
    expect(
      committedRows(h.project.id, h.f.document.id, [h.f.header.id, h.f.detail.id], root),
    ).toEqual(before);
    await user.getByRole('button', { name: /After restored child/ }).click();
    await expect(user.getByRole('dialog', { name: 'Successor wait' })).toBeVisible();
  } finally {
    await alice?.close();
    await owner?.close();
    if (server) await kill(server);
    rmSync(root, { recursive: true, force: true });
  }
});

test('late owner host-status 401 cannot end a later runtime login', async ({
  page,
  browser,
  baseURL,
}) => {
  const h = await restoredAggregate(page, browser, baseURL!, 'S12LateOwnerStatus');
  const origin = new URL(baseURL!).origin;
  const isolated = await browser.newContext({
    baseURL,
    storageState: empty,
    extraHTTPHeaders: { Origin: origin },
  });
  let release!: () => void, begun!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const entered = new Promise<void>((resolve) => (begun = resolve));
  try {
    await loginOwner(isolated.request, origin, testOwnerId, testOwnerPassword());
    const user = await isolated.newPage();
    await user.route('**/api/owner/runtime-host', async (route) => {
      begun();
      await held;
      await route.fulfill({ status: 401, contentType: 'application/json', body: '{}' });
    });
    await user.goto('/');
    await entered;
    await user.getByRole('button', { name: 'ログアウト' }).click();
    await user.getByRole('button', { name: '利用者としてログイン' }).click();
    await user.getByLabel('プロジェクトID').fill(h.project.id);
    await user.getByLabel('利用者ID').fill('alice');
    await user.getByLabel('パスワード', { exact: true }).fill(password);
    await user.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(user.getByRole('heading', { name: '利用者: alice' })).toBeVisible();
    const late = user.waitForResponse((response) =>
      response.url().endsWith('/api/owner/runtime-host'),
    );
    release();
    expect((await late).status()).toBe(401);
    await user.getByRole('button', { name: /After restored child/ }).click();
    await expect(user.getByRole('dialog', { name: 'Successor wait' })).toBeVisible();
    await expect(user.getByRole('heading', { name: '利用者: alice' })).toBeVisible();
  } finally {
    release?.();
    await isolated.close();
    await h.alice.context.close();
  }
});

test('blocked succession requires owner confirmation before runtime login', async ({ browser }) => {
  test.setTimeout(90_000);
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-host-attestation-'));
  const listener = createServer();
  await new Promise<void>((done) => listener.listen(0, '127.0.0.1', done));
  const address = listener.address();
  if (!address || typeof address === 'string') throw Error('No allocated test port');
  await new Promise<void>((done) => listener.close(() => done()));
  const origin = `http://127.0.0.1:${address.port}`;
  const secret = randomBytes(32).toString('base64url');
  const launch = () =>
    spawn(process.execPath, [resolve('dist/server/index.mjs')], {
      env: { ...process.env, XTEA_DATA_DIR: root, XTEA_PORT: String(address.port) },
      windowsHide: true,
      stdio: 'ignore',
    });
  const kill = async (child: ChildProcess) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const stopped = new Promise<void>((done) => child.once('exit', () => done()));
    child.kill('SIGKILL');
    await stopped;
  };
  let server: ChildProcess | undefined;
  let oldRuntime: BrowserContext | undefined;
  const owner = await browser.newContext({
    baseURL: origin,
    storageState: empty,
    extraHTTPHeaders: { Origin: origin },
  });
  const visitor = await browser.newContext({
    baseURL: origin,
    storageState: empty,
    extraHTTPHeaders: { Origin: origin },
  });
  try {
    await localOwner(root, 'setup', 'attestation-owner', secret);
    server = launch();
    const ready = () =>
      expect
        .poll(async () => {
          try {
            return (await owner.request.get('/api/health')).status();
          } catch {
            return 0;
          }
        })
        .toBe(200);
    await ready();
    await loginOwner(owner.request, origin, 'attestation-owner', secret);
    const h = await restoredAggregate(await owner.newPage(), browser, origin, 'S12HostAttestation');
    oldRuntime = h.alice.context;
    const before = committedRows(
      h.project.id,
      h.f.document.id,
      [h.f.header.id, h.f.detail.id],
      root,
    );
    const predecessor = JSON.parse(readFileSync(join(root, '.xtea-runtime-host.json'), 'utf8'));
    await kill(server);
    await oldRuntime.close();
    oldRuntime = undefined;
    // Simulate replacement only after stopping the previous process; the new
    // empty inode cannot prove the predecessor and must remain owner-only.
    rmSync(join(root, '.xtea-runtime-host.lock'));
    writeFileSync(join(root, '.xtea-runtime-host.lock'), '');
    server = launch();
    await ready();
    const user = await visitor.newPage();
    await user.goto('/');
    await user.getByRole('button', { name: '利用者としてログイン' }).click();
    await user.getByLabel('プロジェクトID').fill(h.project.id);
    await user.getByLabel('利用者ID').fill('alice');
    await user.getByLabel('パスワード', { exact: true }).fill(password);
    await user.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(
      user.getByRole('alert').filter({ hasText: `PID ${predecessor.processId}` }),
    ).toContainText('所有者画面');
    await loginOwner(owner.request, origin, 'attestation-owner', secret);
    const ownerPage = await owner.newPage();
    await ownerPage.goto('/');
    await expect(ownerPage.getByText(/保存結果が重複するおそれ/)).toBeVisible();
    const confirm = ownerPage.getByRole('button', { name: '以前のサーバーの停止を確認して続行' });
    ownerPage.once('dialog', (dialog) => void dialog.accept());
    await confirm.click();
    await expect(confirm).toHaveCount(0);
    await user.getByLabel('パスワード', { exact: true }).fill(password);
    await user.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(user.getByRole('heading', { name: '利用者: alice' })).toBeVisible();
    expect(
      committedRows(h.project.id, h.f.document.id, [h.f.header.id, h.f.detail.id], root),
    ).toEqual(before);
  } finally {
    await oldRuntime?.close();
    await visitor.close();
    await owner.close();
    if (server) await kill(server);
    rmSync(root, { recursive: true, force: true });
  }
});

const posixTest = process.platform === 'win32' ? undefined : test;
posixTest?.('POSIX suspended host requires drain proof', async ({ browser }) => {
  test.setTimeout(90_000);
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-posix-fence-'));
  const allocatePort = async () => {
    const listener = createServer();
    await new Promise<void>((done) => listener.listen(0, '127.0.0.1', done));
    const address = listener.address();
    if (!address || typeof address === 'string') throw Error('No allocated test port');
    await new Promise<void>((done) => listener.close(() => done()));
    return address.port;
  };
  const firstPort = await allocatePort();
  let secondPort = await allocatePort();
  while (secondPort === firstPort) secondPort = await allocatePort();
  const firstOrigin = `http://127.0.0.1:${firstPort}`;
  const secondOrigin = `http://127.0.0.1:${secondPort}`;
  const secret = randomBytes(32).toString('base64url');
  const launch = (port: number) =>
    spawn(process.execPath, [resolve('dist/server/index.mjs')], {
      env: { ...process.env, XTEA_DATA_DIR: root, XTEA_PORT: String(port) },
      windowsHide: true,
      stdio: 'ignore',
    });
  const kill = async (child?: ChildProcess) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const stopped = new Promise<void>((done) => child.once('exit', () => done()));
    child.kill('SIGKILL');
    await stopped;
  };
  let first: ChildProcess | undefined,
    second: ChildProcess | undefined,
    oldRuntime: BrowserContext | undefined;
  let suspended = false;
  const owner = await browser.newContext({
    baseURL: firstOrigin,
    storageState: empty,
    extraHTTPHeaders: { Origin: firstOrigin },
  });
  const successorOwner = await browser.newContext({
    baseURL: secondOrigin,
    storageState: empty,
    extraHTTPHeaders: { Origin: secondOrigin },
  });
  const visitor = await browser.newContext({
    baseURL: secondOrigin,
    storageState: empty,
    extraHTTPHeaders: { Origin: secondOrigin },
  });
  try {
    await localOwner(root, 'setup', 'posix-owner', secret);
    first = launch(firstPort);
    const ready = (ctx: BrowserContext) =>
      expect
        .poll(async () => {
          try {
            return (await ctx.request.get('/api/health')).status();
          } catch {
            return 0;
          }
        })
        .toBe(200);
    await ready(owner);
    await loginOwner(owner.request, firstOrigin, 'posix-owner', secret);
    const h = await restoredAggregate(await owner.newPage(), browser, firstOrigin, 'S12PosixFence');
    oldRuntime = h.alice.context;
    const before = committedRows(
      h.project.id,
      h.f.document.id,
      [h.f.header.id, h.f.detail.id],
      root,
    );
    const oldPage = await oldRuntime.newPage();
    await oldPage.addInitScript(
      (tab) => sessionStorage.setItem('xtea-runtime-tab', tab),
      h.alice.tab,
    );
    await oldPage.route('**/aggregate/add', async (route) => {
      if (route.request().postDataJSON().action !== 'call') return route.continue();
      const real = await route.fetch();
      expect(real.status()).toBe(200);
      expect((await real.json()).child.status).toBe('waiting');
      await route.abort('failed');
    });
    await oldPage.goto('/');
    await oldPage.getByRole('button', { name: '外部から行を追加' }).click();
    await acknowledgeDetached(oldPage);
    const key = 'xtea-detached-start:' + h.project.id + ':alice';
    expect(await oldPage.evaluate((name) => sessionStorage.getItem(name), key)).not.toBeNull();
    process.kill(first.pid!, 'SIGSTOP');
    suspended = true;
    await new Promise<void>((done) => setTimeout(done, 250));
    rmSync(join(root, '.xtea-runtime-host.lock'));
    second = launch(secondPort);
    await ready(successorOwner);
    await loginOwner(successorOwner.request, secondOrigin, 'posix-owner', secret);
    expect((await successorOwner.request.get('/api/projects')).status()).toBe(200);
    const status = await (await successorOwner.request.get('/api/owner/runtime-host')).json();
    expect(status.state).toBe('blocked');
    const login = () =>
      visitor.request.post('/api/auth/runtime/login', {
        data: { project: h.project.id, id: 'alice', password },
      });
    expect((await login()).status()).toBe(503);
    await new Promise<void>((done) => setTimeout(done, 2_500));
    expect((await login()).status()).toBe(503);
    expect(
      readdirSync(root).some((name) => name.startsWith('.xtea-runtime-intents.sqlite3.damaged-')),
    ).toBe(false);
    process.kill(first.pid!, 'SIGCONT');
    suspended = false;
    await expect
      .poll(async () => (await login()).status(), {
        timeout: 15_000,
        intervals: [250, 500, 1_000],
      })
      .toBe(200);
    const user = await visitor.newPage();
    await user.goto('/');
    const checked = user.waitForResponse((response) =>
      response.url().endsWith('/session-recovery/check'),
    );
    await user.getByRole('button', { name: '前のセッションを確認' }).click();
    expect((await (await checked).json()).status).toBe('ended');
    await expect(user.getByRole('button', { name: '前のセッションを確認' })).toHaveCount(0);
    expect(
      committedRows(h.project.id, h.f.document.id, [h.f.header.id, h.f.detail.id], root),
    ).toEqual(before);
  } finally {
    if (suspended && first?.pid) process.kill(first.pid, 'SIGCONT');
    await oldRuntime?.close();
    await visitor.close();
    await successorOwner.close();
    await owner.close();
    await kill(second);
    await kill(first);
    rmSync(root, { recursive: true, force: true });
  }
});

test('a second server keeps owner access and explains why runtime login is disabled', async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(60_000);
  const h = await restoredAggregate(page, browser, baseURL!, 'S12HostBusy');
  const listener = createServer();
  await new Promise<void>((done) => listener.listen(0, '127.0.0.1', done));
  const address = listener.address();
  if (!address || typeof address === 'string') throw Error('No test port');
  await new Promise<void>((done) => listener.close(() => done()));
  const origin = `http://127.0.0.1:${address.port}`;
  const child = spawn(process.execPath, [resolve('dist/server/index.mjs')], {
    env: { ...process.env, XTEA_DATA_DIR: e2eDataRoot(), XTEA_PORT: String(address.port) },
    windowsHide: true,
    stdio: 'ignore',
  });
  const owner = await browser.newContext({
    baseURL: origin,
    storageState: empty,
    extraHTTPHeaders: { Origin: origin },
  });
  const visitor = await browser.newContext({
    baseURL: origin,
    storageState: empty,
    extraHTTPHeaders: { Origin: origin },
  });
  try {
    await expect
      .poll(async () => {
        try {
          return (await owner.request.get('/api/health')).status();
        } catch {
          return 0;
        }
      })
      .toBe(200);
    await loginOwner(owner.request, origin, testOwnerId, testOwnerPassword());
    expect((await owner.request.get('/api/projects')).status()).toBe(200);
    const holder = JSON.parse(readFileSync(join(e2eDataRoot(), '.xtea-runtime-host.json'), 'utf8'));
    const ownerPage = await owner.newPage();
    await ownerPage.goto('/');
    await expect(
      ownerPage.getByRole('alert').filter({ hasText: `PID ${holder.processId}` }),
    ).toContainText('再起動');
    await expect(
      ownerPage.getByRole('button', { name: '以前のサーバーの停止を確認して続行' }),
    ).toHaveCount(0);
    const user = await visitor.newPage();
    await user.goto('/');
    await user.getByRole('button', { name: '利用者としてログイン' }).click();
    await user.getByLabel('プロジェクトID').fill(h.project.id);
    await user.getByLabel('利用者ID').fill('alice');
    await user.getByLabel('パスワード', { exact: true }).fill(password);
    await user.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(
      user.getByRole('alert').filter({ hasText: `PID ${holder.processId}` }),
    ).toContainText('起動');
    await expect(
      user.getByRole('alert').filter({ hasText: `PID ${holder.processId}` }),
    ).toContainText('停止してからこのサーバーを再起動');
  } finally {
    await visitor.close();
    await owner.close();
    await h.alice.context.close();
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = new Promise<void>((done) => child.once('exit', () => done()));
      child.kill('SIGKILL');
      await stopped;
    }
  }
});

test('retry hides an old empty-registry notice when another tab creates an intent', async ({
  page,
  browser,
  baseURL,
}) => {
  const h = await restoredAggregate(page, browser, baseURL!, 'S12NoticeResync');
  const user = await h.alice.context.newPage();
  const key = `xtea-detached-start:${h.project.id}:alice`;
  try {
    await user.addInitScript(
      ({ tab, key }) => {
        sessionStorage.setItem('xtea-runtime-tab', tab);
        sessionStorage.setItem(key, 'stale marker');
      },
      { tab: h.alice.tab, key },
    );
    let failed = false;
    await user.route('**/execute/presentation', async (route) => {
      if (!failed) {
        failed = true;
        return route.fulfill({ status: 409, json: { error: 'presentation unavailable' } });
      }
      return route.continue();
    });
    await user.goto('/');
    const warning = user.getByText(
      '前の子処理の結果は不明です。保存済みデータを確認してから実行してください。',
    );
    await expect(user.getByText('presentation unavailable')).toBeVisible();
    await expect(warning).toBeVisible();
    const intent = await h.alice.context.request.post(
      h.project.base + '/execute/session-recovery/intent',
      {
        headers: { ...h.alice.headers, 'X-Xtea-Tab': randomUUID() },
        data: { requestId: randomUUID(), functionId: h.f.edit.id },
      },
    );
    expect(intent.status(), await intent.text()).toBe(200);
    await user.getByRole('button', { name: '起動を再試行' }).click();
    await expect(user.getByRole('button', { name: '前のセッションを確認' })).toBeVisible();
    await expect(warning).toHaveCount(0);
    expect(
      JSON.parse((await user.evaluate((key) => sessionStorage.getItem(key), key))!).attemptId,
    ).toBe((await intent.json()).attemptId);
    await user.getByRole('button', { name: '前のセッションを確認' }).click();
    await expect(
      user.getByText('現在のセッションです。ログアウトしてから確認してください。'),
    ).toBeVisible();
    user.once('dialog', (dialog) => void dialog.accept());
    await user.getByRole('button', { name: 'ログアウト', exact: true }).click();
  } finally {
    await h.alice.context.close();
  }
});

test('a lost intent response provides a verified on-screen recovery without dispatch or replay', async ({
  page,
  browser,
  baseURL,
}) => {
  const h = await restoredAggregate(page, browser, baseURL!, 'S12IntentLost');
  const user = await h.alice.context.newPage();
  let calls = 0;
  try {
    const before = committedRows(
      h.project.id,
      h.f.document.id,
      [h.f.header.id, h.f.detail.id],
      e2eDataRoot(),
    );
    await user.addInitScript((tab) => sessionStorage.setItem('xtea-runtime-tab', tab), h.alice.tab);
    user.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/aggregate/add')) calls++;
    });
    await user.route('**/session-recovery/intent', async (route) => {
      const real = await route.fetch();
      expect(real.status()).toBe(200);
      await route.abort('failed');
    });
    await user.goto('/');
    await user.getByRole('button', { name: '外部から行を追加' }).click();
    await expect(
      user.getByText(
        '子処理の起動準備を確認できません。画面を再読み込みして前のセッションを確認してください。',
      ),
    ).toBeVisible();
    expect(calls).toBe(0);
    const marker = await h.alice.context.request.post(
      h.project.base + '/execute/session-recovery/marker',
      { headers: h.alice.headers, data: {} },
    );
    expect((await marker.json()).marker.attemptId).toBeTruthy();
    user.once('dialog', (dialog) => void dialog.accept());
    await reloadSettled(user);
    await user.getByRole('button', { name: '前のセッションを確認' }).click();
    await expect(
      user.getByText('現在のセッションです。ログアウトしてから確認してください。'),
    ).toBeVisible();
    user.once('dialog', (dialog) => void dialog.accept());
    await user.getByRole('button', { name: 'ログアウト', exact: true }).click();
    await user.getByLabel('プロジェクトID').fill(h.project.id);
    await user.getByLabel('利用者ID').fill('alice');
    await user.getByLabel('パスワード', { exact: true }).fill(password);
    await user.getByRole('button', { name: 'ログイン', exact: true }).click();
    await user.getByRole('button', { name: /After restored child/ }).click();
    await expect(user.getByRole('dialog', { name: 'Successor wait' })).toBeVisible();
    expect(calls).toBe(0);
    expect(
      committedRows(h.project.id, h.f.document.id, [h.f.header.id, h.f.detail.id], e2eDataRoot()),
    ).toEqual(before);
  } finally {
    await h.alice.context.close();
  }
});

test('a damaged registry is quarantined on a verified restart and its stale marker clears with a warning', async ({
  browser,
}) => {
  test.setTimeout(90_000);
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-registry-repair-'));
  const listener = createServer();
  await new Promise<void>((done) => listener.listen(0, '127.0.0.1', done));
  const address = listener.address();
  if (!address || typeof address === 'string') throw Error('No allocated test port.');
  const port = address.port;
  await new Promise<void>((done) => listener.close(() => done()));
  const origin = `http://127.0.0.1:${port}`;
  const ownerPassword = randomBytes(32).toString('base64url');
  const launch = () =>
    spawn(process.execPath, [resolve('dist/server/index.mjs')], {
      env: { ...process.env, XTEA_DATA_DIR: root, XTEA_PORT: String(port) },
      windowsHide: true,
      stdio: 'ignore',
    });
  const kill = async (child: ChildProcess) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const stopped = new Promise<void>((done) => child.once('exit', () => done()));
    child.kill('SIGKILL');
    await stopped;
  };
  let server: ChildProcess | undefined;
  let owner: BrowserContext | undefined;
  let alice: BrowserContext | undefined;
  try {
    await localOwner(root, 'setup', 'recovery-owner', ownerPassword);
    server = launch();
    owner = await browser.newContext({ baseURL: origin, extraHTTPHeaders: { Origin: origin } });
    const ready = async () =>
      expect
        .poll(async () => {
          try {
            return (await owner!.request.get('/api/health')).status();
          } catch {
            return 0;
          }
        })
        .toBe(200);
    await ready();
    await loginOwner(owner.request, origin, 'recovery-owner', ownerPassword);
    const h = await restoredAggregate(await owner.newPage(), browser, origin, 'S12RegistryRepair');
    alice = h.alice.context;
    const user = await alice.newPage();
    const before = committedRows(
      h.project.id,
      h.f.document.id,
      [h.f.header.id, h.f.detail.id],
      root,
    );
    let successors = 0;
    user.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/' + h.other.id + '/start'))
        successors++;
    });
    await user.addInitScript((tab) => sessionStorage.setItem('xtea-runtime-tab', tab), h.alice.tab);
    await user.route('**/aggregate/add', async (route) => {
      if (route.request().postDataJSON().action !== 'call') return route.continue();
      const real = await route.fetch();
      expect(real.status()).toBe(200);
      expect((await real.json()).child.status).toBe('waiting');
      await route.abort('failed');
    });
    await user.goto('/');
    await user.getByRole('button', { name: '外部から行を追加' }).click();
    await acknowledgeDetached(user);
    const key = 'xtea-detached-start:' + h.project.id + ':alice';
    const oldMarker = await user.evaluate((name) => sessionStorage.getItem(name), key);
    expect(oldMarker).not.toBeNull();
    const corrupt = Buffer.from('deliberately damaged recovery registry');
    writeFileSync(join(root, '.xtea-runtime-intents.sqlite3'), corrupt);
    user.once('dialog', (dialog) => void dialog.accept());
    await reloadSettled(user);
    await expect(user.getByText(/管理者がサーバーを再起動/)).toBeVisible();
    expect(await user.evaluate((name) => sessionStorage.getItem(name), key)).toBe(oldMarker);
    expect(successors).toBe(0);
    await kill(server);
    server = launch();
    await ready();
    await reloadSettled(user);
    await user.getByRole('button', { name: '利用者としてログイン' }).click();
    await user.getByLabel('プロジェクトID').fill(h.project.id);
    await user.getByLabel('利用者ID').fill('alice');
    await user.getByLabel('パスワード', { exact: true }).fill(password);
    await user.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(
      user.getByText('前の子処理の結果は不明です。保存済みデータを確認してから実行してください。'),
    ).toBeVisible();
    expect(await user.evaluate((name) => sessionStorage.getItem(name), key)).toBeNull();
    await expect(user.getByRole('button', { name: '前のセッションを確認' })).toHaveCount(0);
    const backups = readdirSync(root).filter((name) =>
      name.startsWith('.xtea-runtime-intents.sqlite3.damaged-'),
    );
    expect(backups).toHaveLength(1);
    expect(readFileSync(join(root, backups[0]!))).toEqual(corrupt);
    expect(
      committedRows(h.project.id, h.f.document.id, [h.f.header.id, h.f.detail.id], root),
    ).toEqual(before);
    await user.getByRole('button', { name: /After restored child/ }).click();
    await expect(user.getByRole('dialog', { name: 'Successor wait' })).toBeVisible();
    expect(successors).toBe(1);
  } finally {
    await alice?.close();
    await owner?.close();
    if (server) await kill(server);
    rmSync(root, { recursive: true, force: true });
  }
});

for (const form of ['object message', 'unknown code'] as const)
  test(`RV16 ordinary-script: a runtime login can complete with ${form}`, async ({
    page,
    browser,
    baseURL,
  }) => {
    const f = executionFixture(
      form === 'object message' ? 'ObjectCompletion' : 'UnknownCodeCompletion',
    );
    f.root.name = 'Complete with record';
    f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id] }];
    f.root.scripts[0]!.text = `
    var dialog=session.getOptionDialog();dialog.addOption('Save result');dialog.request('Commit record');
    var saved=instance.createTableOperator('Insert','${f.table.id}');
    saved.setValueOf('ID',1);saved.setValueOf('COUNT',1);saved.execute();instance.commit();
    ${form === 'object message' ? "instance.returnMap.put('RETURN_MESSAGE',{toString:'literal',valueOf:0,business:true});" : "instance.returnMap.put('RETURN_CODE','__proto__');"}
  `;
    const project = await provision(page, f.definition, f.document, 'Object completion', [
      { id: 'alice', menuGrant: 'MAIN' },
    ]);
    const alice = await runtime(browser, baseURL!, project.id);
    try {
      const user = await alice.context.newPage();
      await user.goto('/');
      await user.getByRole('button', { name: /Complete with record/ }).click();
      const response = user.waitForResponse(
        (r) => r.url().endsWith('/reply') && r.request().method() === 'POST',
      );
      await user.getByRole('button', { name: 'Save result', exact: true }).click();
      const reply = await response;
      expect(reply.status()).toBe(200);
      const done = await reply.json();
      expect(done).toMatchObject({ status: 'completed', commits: 1 });
      if (form === 'object message') {
        expect(done.result).toMatchObject({
          RETURN_MESSAGE: { toString: 'literal', valueOf: 0, business: true },
        });
        await expect(user.getByRole('status')).toHaveText('[object Object]');
      } else {
        expect(done.result).toEqual({ RETURN_CODE: '__proto__' });
        await expect(user.getByRole('status')).toBeEmpty();
      }
      await expect(user.getByRole('combobox', { name: '実行メニュー' })).toBeVisible();
      expect(
        committedRows(project.id, f.document.id, [f.table.id], e2eDataRoot())[0]!.rows,
      ).toMatchObject([{ ID: 1, COUNT: 1 }]);
    } finally {
      await alice.context.close();
    }
  });

test('only request-matched pre-dispatch refusal unlocks a runtime start', async ({
  page,
  browser,
  baseURL,
}) => {
  const f = executionFixture('S12RefusalBrowser');
  f.root.name = 'Refused before dispatch';
  f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id] }];
  const project = await provision(page, f.definition, f.document, 'Runtime stale definition', [
    { id: 'alice', menuGrant: 'MAIN' },
  ]);
  const alice = await runtime(browser, baseURL!, project.id);
  const user = await alice.context.newPage();
  let attempts = 0;
  let disposition: unknown;
  try {
    await user.route('**/execute/' + f.root.id + '/start', async (route) => {
      attempts++;
      const input = route.request().postDataJSON();
      const response = await route.fetch({
        postData: JSON.stringify({ ...input, definitionRevision: 999 }),
      });
      disposition = await response.json();
      await route.fulfill({ response });
    });
    await user.goto('/');
    await user.getByRole('button', { name: /Refused before dispatch/ }).click();
    await expect(user.getByRole('alert')).toContainText('実行定義が変更');
    expect(disposition).toMatchObject({ start: { disposition: 'not-dispatched' } });
    await expect(
      user.getByRole('button', { name: '保存状況を確認して新規実行を許可' }),
    ).toHaveCount(0);
    await expect(user.getByRole('combobox', { name: '実行メニュー' })).toBeEnabled();
    expect(attempts).toBe(1);
    expect(committedRows(project.id, f.document.id, [f.table.id], e2eDataRoot())[0]!.rows).toEqual(
      [],
    );
  } finally {
    await alice.context.close();
  }
});

for (const failure of ['lost response', 'unmarked 409'] as const)
  test(`a committed start with a lost or failing response stays uncertain (${failure})`, async ({
    page,
    browser,
    baseURL,
  }) => {
    const f = executionFixture('S12LostBrowser');
    f.root.name = 'Commit then wait';
    f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id] }];
    f.root.scripts[0]!.text = `
    var write=instance.createTableOperator('Insert','${f.table.id}');
    write.setValueOf('ID',1);write.setValueOf('COUNT',1);write.execute();instance.commit();
    var input=session.getInputDialog();input.request('Lost response wait');
  `;
    const project = await provision(page, f.definition, f.document, 'Lost runtime response', [
      { id: 'alice', menuGrant: 'MAIN' },
    ]);
    const alice = await runtime(browser, baseURL!, project.id);
    const user = await alice.context.newPage();
    let starts = 0;
    let observed!: () => void, release!: () => void;
    const serverStarted = new Promise<void>((resolve) => (observed = resolve));
    const held = new Promise<void>((resolve) => (release = resolve));
    let status = 0;
    try {
      await user.route('**/execute/' + f.root.id + '/start', async (route) => {
        starts++;
        if (starts > 1) return route.continue();
        const response = await route.fetch();
        status = response.status();
        observed();
        await held;
        if (failure === 'lost response') await route.abort('failed');
        else
          await route.fulfill({
            status: 409,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'injected projection failure' }),
          });
      });
      await user.goto('/');
      await expect(user.getByRole('heading', { name: '利用者: alice' })).toBeVisible();
      await user.getByRole('button', { name: /Commit then wait/ }).click();
      await serverStarted;
      expect(status).toBe(200);
      const rows = () =>
        committedRows(project.id, f.document.id, [f.table.id], e2eDataRoot())[0]!.rows;
      expect(rows().map((row) => Number(row.ID))).toEqual([1]);
      release();
      const acknowledge = user.getByRole('button', {
        name: '保存状況を確認して新規実行を許可',
        exact: true,
      });
      await expect(acknowledge).toBeVisible();
      expect(starts).toBe(1);
      await acknowledge.click();
      expect(starts).toBe(1);
      await reloadSettled(user);
      const recovered = user.getByRole('dialog', { name: 'Lost response wait' });
      await expect(recovered).toBeVisible();
      expect(starts).toBe(1);
      await recovered.getByRole('button', { name: '閉じる', exact: true }).click();
      await expect(recovered).toHaveCount(0);
      expect(rows().map((row) => Number(row.ID))).toEqual([1]);
    } finally {
      release?.();
      await alice.context.close();
    }
  });

test('logout and same-user re-login do not inherit a failed retirement or send a hidden start', async ({
  page,
  browser,
  baseURL,
}) => {
  const f = executionFixture('S12ReloginBrowser');
  f.root.name = 'Waiting predecessor';
  f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id] }];
  f.root.scripts[0]!.text = `
    var write=instance.createTableOperator('Insert','${f.table.id}');
    write.setValueOf('ID',1);write.setValueOf('COUNT',1);write.execute();instance.commit();
    var input=session.getInputDialog();input.request('Retirement wait');
  `;
  const project = await provision(page, f.definition, f.document, 'Runtime re-login', [
    { id: 'alice', menuGrant: 'MAIN' },
  ]);
  const alice = await runtime(browser, baseURL!, project.id);
  const user = await alice.context.newPage();
  let starts = 0,
    deletes = 0;
  let observed!: () => void, release!: () => void;
  const serverDisposed = new Promise<void>((resolve) => (observed = resolve));
  const held = new Promise<void>((resolve) => (release = resolve));
  try {
    user.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/' + f.root.id + '/start'))
        starts++;
    });
    await user.route('**/execute/runs/*', async (route) => {
      if (route.request().method() !== 'DELETE' || deletes++) return route.continue();
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      observed();
      await held;
      // An old failed response arriving after a new login must not poison it.
      try {
        await route.fulfill({
          status: 404,
          contentType: 'application/json',
          body: '{"error":"expired"}',
        });
      } catch {
        /* the old request may already be aborted */
      }
    });
    await user.goto('/');
    await user.getByRole('button', { name: /Waiting predecessor/ }).click();
    const predecessor = user.getByRole('dialog', { name: 'Retirement wait' });
    await expect(predecessor).toBeVisible();
    await predecessor.getByRole('button', { name: '処理を終了して機能を選択' }).click();
    await serverDisposed;
    await user.getByRole('button', { name: 'ログアウト', exact: true }).click();
    await expect(user.getByRole('heading', { name: '利用者ログイン' })).toBeVisible();
    await user.getByLabel('プロジェクトID').fill(project.id);
    await user.getByLabel('利用者ID').fill('alice');
    await user.getByLabel('パスワード', { exact: true }).fill(password);
    await user.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(user.getByRole('heading', { name: '利用者: alice' })).toBeVisible();
    release();
    const acknowledge = user.getByRole('button', {
      name: '保存状況を確認して新規実行を許可',
      exact: true,
    });
    const menu = user.getByRole('combobox', { name: '実行メニュー' });
    await expect(menu).toBeVisible();
    if (await acknowledge.isVisible()) await acknowledge.click();
    await expect(menu).toBeEnabled();
    expect(starts).toBe(1);
    const session = await (await alice.context.request.get('/api/auth/session')).json();
    expect(session.authenticated).toBe(true);
    expect(session.runtimeLifetime).not.toBe(alice.lifetime);
    expect(
      committedRows(project.id, f.document.id, [f.table.id], e2eDataRoot())[0]!.rows.map((row) =>
        Number(row.ID),
      ),
    ).toEqual([1]);
  } finally {
    release?.();
    await alice.context.close();
  }
});

test('a delayed old runtime picker callback cannot send after the shared cookie changes to owner', async ({
  page,
  browser,
  baseURL,
}) => {
  const f = executionFixture('S12OldPicker');
  const edit = f.document.functions.find((fn) => fn.type === 'XF200')!;
  f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [edit.id] }];
  const project = await provision(page, f.definition, f.document, 'Old picker lifetime', [
    { id: 'alice', menuGrant: 'MAIN' },
  ]);
  const alice = await runtime(browser, baseURL!, project.id);
  const user = await alice.context.newPage();
  let picks = 0;
  try {
    await user.addInitScript(() => {
      const native = window.setTimeout.bind(window);
      window.setTimeout = ((callback: TimerHandler, delay?: number, ...args: unknown[]) => {
        if (
          delay === 180 &&
          typeof callback === 'function' &&
          !(window as unknown as { delayedPicker?: () => void }).delayedPicker
        ) {
          // Simulate a scheduler that invokes an already-cancelled callback after logout.
          (window as unknown as { delayedPicker: () => void }).delayedPicker = () =>
            callback(...args);
          return native(() => {}, 60_000);
        }
        return native(callback, delay, ...args);
      }) as typeof window.setTimeout;
    });
    user.on('request', (request) => {
      if (request.url().includes('/picker?')) picks++;
    });
    await user.goto('/');
    await user.getByRole('button', { name: new RegExp(edit.name) }).click();
    await expect(user.getByLabel('レコードを検索')).toBeVisible();
    await user.waitForFunction(
      () => typeof (window as unknown as { delayedPicker?: unknown }).delayedPicker === 'function',
    );
    await user.getByRole('button', { name: 'ログアウト', exact: true }).click();
    await expect(user.getByRole('heading', { name: '利用者ログイン' })).toBeVisible();
    const ownerLogin = await alice.context.request.post('/api/auth/login', {
      data: { id: testOwnerId, password: testOwnerPassword() },
    });
    expect(ownerLogin.status()).toBe(200);
    expect((await ownerLogin.json()).user.role).toBe('owner');
    await user.evaluate(() => (window as unknown as { delayedPicker: () => void }).delayedPicker());
    await user.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
    expect(picks).toBe(0);
    expect(committedRows(project.id, f.document.id, [f.table.id], e2eDataRoot())[0]!.rows).toEqual(
      [],
    );
  } finally {
    await alice.context.close();
  }
});

function switchingFixture(prefix: string) {
  const f = executionFixture(prefix);
  f.root.name = 'First waiting function';
  f.root.scripts[0]!.text = `
    var first=instance.createTableOperator('Insert','${f.table.id}');
    first.setValueOf('ID',1);first.setValueOf('COUNT',1);first.execute();instance.commit();
    var input=session.getInputDialog();input.request('Switch predecessor');
  `;
  const second = newFunction(prefix + '_Next', f.table, 'XF000');
  second.table = '';
  second.name = 'Second function';
  second.scripts = [
    {
      id: 'execute',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `var next=instance.createTableOperator('Insert','${f.table.id}');next.setValueOf('ID',2);next.setValueOf('COUNT',2);next.execute();instance.commit();`,
    },
  ];
  f.document.functions.push(second);
  f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id, second.id] }];
  return { ...f, second };
}

test('runtime switch waits for the real predecessor DELETE before sending the successor', async ({
  page,
  browser,
  baseURL,
}) => {
  const f = switchingFixture('S12SwitchBrowser');
  const project = await provision(page, f.definition, f.document, 'Runtime switch', [
    { id: 'alice', menuGrant: 'MAIN' },
  ]);
  const alice = await runtime(browser, baseURL!, project.id);
  const user = await alice.context.newPage();
  let observed!: () => void, release!: () => void;
  const deletionReachedServer = new Promise<void>((resolve) => (observed = resolve));
  const held = new Promise<void>((resolve) => (release = resolve));
  let deletes = 0,
    starts = 0;
  try {
    await user.addInitScript((tab) => sessionStorage.setItem('xtea-runtime-tab', tab), alice.tab);
    user.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/' + f.second.id + '/start'))
        starts++;
    });
    await user.route('**/execute/runs/*', async (route) => {
      if (route.request().method() !== 'DELETE' || deletes++) return route.continue();
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      expect((await response.json()).status).toBe('cancelled');
      observed();
      await held;
      await route.fulfill({ response });
    });
    await user.goto('/');
    await user.getByRole('button', { name: /First waiting function/ }).click();
    const dialog = user.getByRole('dialog', { name: 'Switch predecessor' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: '処理を終了して機能を選択' }).click();
    await user.getByRole('button', { name: /Second function/ }).click();
    await deletionReachedServer;
    expect(starts).toBe(0);
    expect(
      committedRows(project.id, f.document.id, [f.table.id], e2eDataRoot())[0]!.rows.map((row) =>
        Number(row.ID),
      ),
    ).toEqual([1]);
    release();
    await expect
      .poll(() =>
        committedRows(project.id, f.document.id, [f.table.id], e2eDataRoot())[0]!.rows.map((row) =>
          Number(row.ID),
        ),
      )
      .toEqual([1, 2]);
    expect(starts).toBe(1);
    expect(deletes).toBe(1);
  } finally {
    release?.();
    await alice.context.close();
  }
});

test('runtime switch timeout aborts the stalled DELETE with no hidden start; explicit retry disposes first', async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(60_000);
  const f = switchingFixture('S12SwitchTimeout');
  const project = await provision(page, f.definition, f.document, 'Runtime switch timeout', [
    { id: 'alice', menuGrant: 'MAIN' },
  ]);
  const alice = await runtime(browser, baseURL!, project.id);
  const user = await alice.context.newPage();
  let observed!: () => void, release!: () => void;
  const heldDelete = new Promise<void>((resolve) => (observed = resolve));
  const held = new Promise<void>((resolve) => (release = resolve));
  let deletes = 0,
    starts = 0;
  try {
    await user.addInitScript((tab) => sessionStorage.setItem('xtea-runtime-tab', tab), alice.tab);
    user.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/' + f.second.id + '/start'))
        starts++;
    });
    await user.route('**/execute/runs/*', async (route) => {
      if (route.request().method() !== 'DELETE' || deletes++) return route.continue();
      observed();
      await held;
      try {
        await route.continue();
      } catch {
        /* The timed-out request was aborted. */
      }
    });
    await user.goto('/');
    await user.getByRole('button', { name: /First waiting function/ }).click();
    const dialog = user.getByRole('dialog', { name: 'Switch predecessor' });
    await expect(dialog).toBeVisible();
    const current = await alice.context.request.get(project.base + '/execute/presentation', {
      headers: alice.headers,
    });
    expect(current.status()).toBe(200);
    const run = (await current.json()).execution.id as string;
    await dialog.getByRole('button', { name: '処理を終了して機能を選択' }).click();
    await user.getByRole('button', { name: /Second function/ }).click();
    await heldDelete;
    await expect(user.getByText(/前の処理を終了できませんでした/)).toBeVisible({ timeout: 15_000 });
    expect(starts).toBe(0);
    release();
    const stillLive = await alice.context.request.get(project.base + '/execute/runs/' + run, {
      headers: alice.headers,
    });
    expect(stillLive.status()).toBe(200);
    expect((await stillLive.json()).status).toBe('waiting');
    expect(starts).toBe(0);
    await user.getByRole('button', { name: '処理を開始', exact: true }).click();
    await expect
      .poll(() =>
        committedRows(project.id, f.document.id, [f.table.id], e2eDataRoot())[0]!.rows.map((row) =>
          Number(row.ID),
        ),
      )
      .toEqual([1, 2]);
    expect(starts).toBe(1);
    expect(deletes).toBe(2);
  } finally {
    release?.();
    await alice.context.close();
  }
});

test('runtime session end waits for a lost DELETE response, then a restarted session starts without stale retirement', async ({
  page,
  browser,
  baseURL,
}) => {
  const f = switchingFixture('S12SessionEnd');
  const project = await provision(page, f.definition, f.document, 'Runtime session end', [
    { id: 'alice', menuGrant: 'MAIN' },
  ]);
  const alice = await runtime(browser, baseURL!, project.id);
  const user = await alice.context.newPage();
  let observed!: () => void, release!: () => void;
  const deleted = new Promise<void>((resolve) => (observed = resolve));
  const held = new Promise<void>((resolve) => (release = resolve));
  let deletes = 0,
    ends = 0,
    starts = 0;
  try {
    await user.addInitScript((tab) => sessionStorage.setItem('xtea-runtime-tab', tab), alice.tab);
    user.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/' + f.second.id + '/start'))
        starts++;
      if (request.method() === 'DELETE' && request.url().endsWith('/execute/session')) ends++;
    });
    await user.route('**/execute/runs/*', async (route) => {
      if (route.request().method() !== 'DELETE') return route.continue();
      deletes++;
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      expect((await response.json()).status).toBe('cancelled');
      observed();
      await held;
      await route.abort('failed'); // The real server completed; only the reply is lost.
    });
    await user.goto('/');
    await user.getByRole('button', { name: /First waiting function/ }).click();
    const dialog = user.getByRole('dialog', { name: 'Switch predecessor' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: '処理を終了して機能を選択' }).click();
    await deleted;
    await user.getByRole('button', { name: 'セッションを終了' }).click();
    await expect(user.getByRole('button', { name: /Second function/ })).toBeDisabled();
    expect(ends).toBe(0);
    expect(starts).toBe(0);
    release();
    await expect(user.getByRole('heading', { name: 'セッションを終了しました' })).toBeVisible();
    expect(ends).toBe(1);
    expect(deletes).toBe(1);
    await user.getByRole('button', { name: 'アプリを開く' }).click();
    // Ending confirms disposal, not whether the user has reviewed prior commits.
    await user.getByRole('button', { name: '保存状況を確認して新規実行を許可' }).click();
    await user.getByRole('button', { name: /Second function/ }).click();
    await expect
      .poll(() =>
        committedRows(project.id, f.document.id, [f.table.id], e2eDataRoot())[0]!.rows.map((row) =>
          Number(row.ID),
        ),
      )
      .toEqual([1, 2]);
    expect(starts).toBe(1);
    expect(deletes).toBe(1); // No stale retry against the ended session's run.
  } finally {
    release?.();
    await alice.context.close();
  }
});

test('runtime session end does not clear a failed retirement when the server still has a live run', async ({
  page,
  browser,
  baseURL,
}) => {
  const f = switchingFixture('S12SessionStillLive');
  const project = await provision(page, f.definition, f.document, 'Runtime live session', [
    { id: 'alice', menuGrant: 'MAIN' },
  ]);
  const alice = await runtime(browser, baseURL!, project.id);
  const user = await alice.context.newPage();
  let deletes = 0,
    ends = 0,
    starts = 0;
  try {
    await user.addInitScript((tab) => sessionStorage.setItem('xtea-runtime-tab', tab), alice.tab);
    user.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/' + f.second.id + '/start'))
        starts++;
      if (request.method() === 'DELETE' && request.url().endsWith('/execute/session')) ends++;
    });
    await user.route('**/execute/runs/*', async (route) => {
      if (route.request().method() !== 'DELETE') return route.continue();
      deletes++;
      await route.abort('failed'); // No server cancellation occurred.
    });
    await user.goto('/');
    await user.getByRole('button', { name: /First waiting function/ }).click();
    const dialog = user.getByRole('dialog', { name: 'Switch predecessor' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: '処理を終了して機能を選択' }).click();
    await user.getByRole('button', { name: 'セッションを終了' }).click();
    await expect(user.getByRole('alert')).toContainText('実行中の処理を中止してから');
    expect(ends).toBe(1);
    expect(deletes).toBe(1);
    expect(starts).toBe(0);
    await expect(user.getByRole('heading', { name: 'セッションを終了しました' })).toHaveCount(0);
    const view = await alice.context.request.get(project.base + '/execute/presentation', {
      headers: alice.headers,
    });
    expect((await view.json()).execution.status).toBe('waiting');
  } finally {
    await alice.context.close();
  }
});

test('runtime IMAGE and help use only live scoped endpoints', async ({
  page,
  browser,
  baseURL,
}) => {
  const f = recordImagesFixture('S12ImageRuntime');
  const seed = newFunction('S12ImageRuntime_Seed', f.table, 'XF200');
  f.document.functions.push(seed);
  f.document.menus = [
    { id: 'MAIN', name: 'Image menu', functions: [f.root.id], helpUrl: 'guide.txt' },
  ];
  const project = await provision(page, f.definition, f.document, 'Runtime assets', [
    { id: 'alice', menuGrant: 'MAIN' },
    { id: 'bob', menuGrant: 'MAIN' },
  ]);
  const record = await page.request.post(project.base + '/execute/' + seed.id + '/records', {
    headers: recordSeedHeaders(),
    data: { definitionRevision: 1, values: { ID: 'A', TITLE: 'before', PHOTO: 'one.png' } },
  });
  expect(record.status(), await record.text()).toBe(201);
  const assets = [
    {
      path: 'images/one.png',
      name: 'one.png',
      kind: 'image',
      mime: 'image/png',
      metadata: {},
      base64: assetImageFixture.toString('base64'),
    },
    {
      path: 'guide.txt',
      name: 'guide.txt',
      kind: 'attachment',
      mime: 'text/plain',
      metadata: {},
      base64: Buffer.from('runtime help').toString('base64'),
    },
  ];
  for (const [revision, asset] of assets.entries()) {
    const uploaded = await page.request.put(project.base + '/assets', {
      data: { revision, asset },
    });
    expect(uploaded.status(), await uploaded.text()).toBe(200);
  }
  const before = committedRows(project.id, f.document.id, [f.table.id, f.log.id], e2eDataRoot());
  const alice = await runtime(browser, baseURL!, project.id);
  const bob = await runtime(browser, baseURL!, project.id, 'bob');
  try {
    const base = project.base + '/execute/presentation';
    const help = await alice.context.request.get(base + '/help?menu=MAIN', {
      headers: alice.headers,
    });
    expect(help.status()).toBe(200);
    expect(await help.json()).toEqual({ status: 'available' });
    const helpFile = await alice.context.request.get(base + '/help/download?menu=MAIN', {
      headers: alice.headers,
    });
    expect(helpFile.status()).toBe(200);
    expect(await helpFile.text()).toBe('runtime help');
    expect(
      (
        await alice.context.request.get(project.base + '/assets', { headers: alice.headers })
      ).status(),
    ).toBe(403);
    expect(
      (
        await alice.context.request.get(project.base + '/application', { headers: alice.headers })
      ).status(),
    ).toBe(403);
    const start = await alice.context.request.post(
      project.base + '/execute/' + f.root.id + '/start',
      {
        headers: alice.headers,
        data: { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      },
    );
    expect(start.status(), await start.text()).toBe(200);
    const state = await start.json();
    expect(state.pending.dialog.kind).toBe('record');
    expect(state.pending.dialog.functionId).toBe(f.form.id);
    const gallery = await alice.context.request.get(base + '/images?run=' + state.id, {
      headers: alice.headers,
    });
    expect(gallery.status(), await gallery.text()).toBe(200);
    const items = (await gallery.json()).images;
    expect(items.map((item: { name: string }) => item.name)).toEqual(['one.png']);
    expect(items[0].preview).toContain('/execute/presentation/images/download');
    const image = await alice.context.request.get(items[0].preview, { headers: alice.headers });
    expect(image.status()).toBe(200);
    expect(await image.body()).toEqual(assetImageFixture);
    expect(
      (await bob.context.request.get(items[0].preview, { headers: bob.headers })).status(),
    ).toBe(404);
    expect(
      (
        await alice.context.request.get(base + '/images?run=' + randomUUID(), {
          headers: alice.headers,
        })
      ).status(),
    ).toBe(404);
    const user = await alice.context.newPage();
    await user.addInitScript((tab) => sessionStorage.setItem('xtea-runtime-tab', tab), alice.tab);
    const browserPaths: string[] = [];
    user.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname.startsWith('/api/projects/')) browserPaths.push(url.pathname);
    });
    await user.goto('/');
    await expect(user.getByRole('dialog', { name: f.form.name })).toBeVisible();
    await user.getByRole('tab', { name: '連絡先', exact: true }).click();
    await expect(user.getByRole('img', { name: 'PHOTOのプレビュー' })).toBeVisible();
    await expect(user.getByRole('link', { name: /Image menu のヘルプ/ }).first()).toBeVisible();
    expect(browserPaths.some((path) => path.includes('/execute/presentation/images'))).toBe(true);
    expect(
      browserPaths.some((path) => path.endsWith('/application') || path.endsWith('/assets')),
    ).toBe(false);
    const cancelled = await alice.context.request.delete(
      project.base + '/execute/runs/' + state.id,
      {
        headers: alice.headers,
        data: {},
      },
    );
    expect(cancelled.status()).toBe(200);
    expect(
      (await alice.context.request.get(items[0].preview, { headers: alice.headers })).status(),
    ).toBe(404);
    expect(committedRows(project.id, f.document.id, [f.table.id, f.log.id], e2eDataRoot())).toEqual(
      before,
    );
  } finally {
    await close([alice.context, bob.context]);
  }
});

test('E05 Editor menu identities bind grants across draft, apply, rename and deletion', async ({
  page,
  browser,
  baseURL,
}) => {
  const f = executionFixture('E05GrantBridge');
  f.root.scripts[0]!.text = "instance.returnMap.put('USER', session.getUserID());";
  f.child.scripts[0]!.text = "instance.returnMap.put('USER', session.getUserID());";
  const identities = [randomUUID(), randomUUID(), randomUUID()];
  f.document.menus = [
    {
      id: 'MAIN',
      name: 'Original menu',
      // Canonical options, not this stale legacy projection, confer authority.
      functions: [f.child.id],
      helpUrl: 'https://example.org/original',
      attributes: { FunctionsToBeLoaded: f.root.id },
      options: [
        { identity: identities[0], index: '2', functionId: f.root.id, optionName: 'First alias' },
        { identity: identities[1], index: '5', functionId: '', optionName: 'Empty option' },
        { identity: identities[2], index: '10', functionId: f.root.id, optionName: 'Other alias' },
      ],
    },
    {
      id: 'OTHER',
      name: 'Other menu',
      functions: [f.child.id],
      helpUrl: 'https://example.org/other',
      attributes: { FunctionsToBeLoaded: f.child.id },
    },
  ];
  const project = await provision(page, f.definition, f.document, 'E05 grant bridge', [
    { id: 'alice', menuGrant: 'MAIN' },
    { id: 'bob', menuGrant: 'OTHER' },
  ]);
  const alice = await runtime(browser, baseURL!, project.id);
  const bob = await runtime(browser, baseURL!, project.id, 'bob');
  const user = await alice.context.newPage();
  const read = async (account = alice) => {
    const response = await account.context.request.get(project.base + '/execute/presentation', {
      headers: account.headers,
    });
    expect(response.status(), await response.text()).toBe(200);
    return response.json();
  };
  const save = async () => {
    const saved = page.waitForResponse(
      (response) =>
        response.url().endsWith(project.base + '/application') &&
        response.request().method() === 'PUT',
    );
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    const response = await saved;
    expect(response.status(), await response.text()).toBe(200);
    return response.json();
  };
  const apply = async (revision: number) => {
    const response = await page.request.post(project.base + '/application/apply', {
      data: { revision, documentId: f.document.id },
    });
    expect(response.status(), await response.text()).toBe(200);
  };
  try {
    const before = committedRows(project.id, f.document.id, [f.table.id], e2eDataRoot());
    await user.addInitScript((tab) => sessionStorage.setItem('xtea-runtime-tab', tab), alice.tab);
    // An owner Editor URL is not a preview escape hatch for this principal.
    await user.goto(`/#/projects/${project.id}/editor`);
    await expect(user.locator('.menu-editor-card')).toHaveCount(0);
    const buttons = user.locator('.runner-layout .function-browser > button');
    await expect(buttons).toHaveCount(2); // Blank reference preserved in Editor, never launchable.
    await expect(buttons.nth(0)).toContainText('First alias');
    await expect(buttons.nth(1)).toContainText('Other alias');
    for (const alias of ['First alias', 'Other alias']) {
      const started = user.waitForResponse((response) =>
        response.url().endsWith('/' + f.root.id + '/start'),
      );
      await user.getByRole('button', { name: new RegExp(alias) }).click();
      const response = await started;
      expect(response.status(), await response.text()).toBe(200);
      expect((await response.json()).result.USER).toBe('alice');
      await expect(buttons.nth(0)).toBeEnabled();
    }
    await page.goto(`/#/projects/${project.id}/editor`);
    const card = page.locator('.menu-editor-card').first();
    await expect(card.getByLabel('MAIN オプション 2 機能 ID')).toHaveValue('');
    await card.getByLabel('MAIN メニュー名').fill('Edited menu');
    await card.getByLabel('MAIN オプション 1 機能 ID').fill(f.child.id);
    await card.getByLabel('MAIN オプション 3 記述').fill('Edited alias');
    await card.getByLabel('MAIN FunctionsToBeLoaded').fill(f.child.id);
    await card.getByLabel('MAIN ヘルプURL').fill('https://example.org/edited');
    const saved = await save();
    const menu = saved.definition.documents[0].menus[0];
    expect(menu.options.map((option: { identity: string }) => option.identity)).toEqual(identities);
    expect(menu.options.map((option: { functionId: string }) => option.functionId)).toEqual([
      f.child.id,
      '',
      f.root.id,
    ]);
    const draftView = await read();
    expect(draftView.revision).toBe(1);
    expect(draftView.menus[0].name).toBe('Original menu');
    expect(draftView.preload.requested).toEqual([f.root.id]);
    await apply(saved.revision);
    const edited = await read();
    expect(edited.revision).toBe(saved.revision);
    expect(edited.menus[0]).toMatchObject({
      id: 'MAIN',
      name: 'Edited menu',
      help: { kind: 'external', url: 'https://example.org/edited' },
      options: [
        { functionId: f.child.id, optionName: 'First alias' },
        { functionId: f.root.id, optionName: 'Edited alias' },
      ],
    });
    expect(edited.preload.requested).toEqual([f.child.id]);
    await reloadSettled(user);
    await expect(user.getByRole('combobox', { name: '実行メニュー' })).toHaveText('Edited menu');
    await expect(buttons.nth(1)).toContainText('Edited alias');
    // Renaming a definition is not a grant migration, even with an unchanged
    // option identity, prior successful launch and a cached prepared plan.
    await card.getByLabel('MAIN メニューID').fill('RENAMED');
    const renamed = await save();
    expect((await read()).menus[0].id).toBe('MAIN');
    await apply(renamed.revision);
    const lost = await read();
    expect(lost.menus).toEqual([]);
    expect(lost.functions).toEqual([]);
    expect(lost.preload.requested).toEqual([]);
    for (const menuId of ['MAIN', 'RENAMED']) {
      const help = await alice.context.request.get(
        project.base + '/execute/presentation/help?menu=' + menuId,
        { headers: alice.headers },
      );
      expect(help.status()).toBe(404);
    }
    const denied = await alice.context.request.post(
      project.base + '/execute/' + f.root.id + '/start',
      {
        headers: alice.headers,
        data: { requestId: randomUUID(), definitionRevision: renamed.revision, parameters: {} },
      },
    );
    expect(denied.status()).toBe(403);
    await reloadSettled(user);
    await expect(user.getByText('利用可能な機能はありません')).toBeVisible();
    await expect(buttons).toHaveCount(0);
    // Deletion has the same exact-ID semantics for another still-valid session.
    expect((await read(bob)).menus[0].id).toBe('OTHER');
    await page
      .locator('.menu-editor-card')
      .last()
      .getByRole('button', { name: 'このメニューを削除' })
      .click();
    const deleted = await save();
    expect((await read(bob)).menus[0].id).toBe('OTHER');
    await apply(deleted.revision);
    const bobAfter = await read(bob);
    expect(bobAfter.menus).toEqual([]);
    expect(bobAfter.functions).toEqual([]);
    expect(bobAfter.preload.requested).toEqual([]);
    expect(
      (
        await bob.context.request.get(project.base + '/execute/presentation/help?menu=OTHER', {
          headers: bob.headers,
        })
      ).status(),
    ).toBe(404);
    expect(
      (
        await bob.context.request.post(project.base + '/execute/' + f.child.id + '/start', {
          headers: bob.headers,
          data: { requestId: randomUUID(), definitionRevision: deleted.revision, parameters: {} },
        })
      ).status(),
    ).toBe(403);
    const accounts = await (await page.request.get(project.base + '/users')).json();
    expect(accounts.users.map((account: { menuGrant: string }) => account.menuGrant)).toEqual([
      'MAIN',
      'OTHER',
    ]);
    expect(committedRows(project.id, f.document.id, [f.table.id], e2eDataRoot())).toEqual(before);
  } finally {
    await close([alice.context, bob.context]);
  }
});

test('runtime grants bind read-only preload to the selected menus and keep SKIP_PRELOAD scoped', async ({
  page,
  browser,
  baseURL,
}) => {
  const f = runtimePreloadFixture();
  const project = await provision(page, f.definition, f.document, 'Runtime selected preload', [
    { id: 'alice', menuGrant: 'MAIN' },
    { id: 'bob', menuGrant: 'OTHER' },
    { id: 'blank', menuGrant: '' },
    { id: 'unknown', menuGrant: 'UNKNOWN' },
    { id: 'tokens', menuGrant: 'MAIN,MAIN,UNKNOWN, OTHER' },
  ]);
  const skip = runtimePreloadFixture();
  skip.document.attributes.WebSkipPreload = 'T';
  const skippedProject = await provision(
    page,
    skip.definition,
    skip.document,
    'Runtime skipped preload',
    [{ id: 'alice', menuGrant: 'MAIN' }],
  );
  const alice = await runtime(browser, baseURL!, project.id);
  const bob = await runtime(browser, baseURL!, project.id, 'bob');
  const blank = await runtime(browser, baseURL!, project.id, 'blank');
  const unknown = await runtime(browser, baseURL!, project.id, 'unknown');
  const tokens = await runtime(browser, baseURL!, project.id, 'tokens');
  const skipped = await runtime(browser, baseURL!, skippedProject.id);
  try {
    const read = async (account: typeof alice, base: string) => {
      const response = await account.context.request.get(base + '/execute/presentation', {
        headers: account.headers,
      });
      expect(response.status(), await response.text()).toBe(200);
      return response.json();
    };
    const before = committedRows(project.id, f.document.id, [f.table.id], e2eDataRoot());
    const a = await read(alice, project.base);
    const b = await read(bob, project.base);
    const empty = await read(blank, project.base);
    const unmatched = await read(unknown, project.base);
    const exact = await read(tokens, project.base);
    const noPreparation = await read(skipped, skippedProject.base);
    expect(a.menus.map((menu: { id: string }) => menu.id)).toEqual(['MAIN']);
    expect(b.menus.map((menu: { id: string }) => menu.id)).toEqual(['OTHER']);
    expect(exact.menus.map((menu: { id: string }) => menu.id)).toEqual(['MAIN']);
    expect(empty.menus).toEqual([]);
    expect(unmatched.menus).toEqual([]);
    expect(unmatched.functions).toEqual([]);
    expect(empty.functions).toEqual([]);
    expect(empty.preload.requested).toEqual([]);
    expect(a.preload.requested).toEqual(['ROOT', 'CHILD', 'MISSING', 'BAD', 'FUTURE']);
    expect(b.preload.requested).toEqual(['CHILD', 'LIST', 'ROOT']);
    expect(a.preload.diagnostics.map((item: { status: string }) => item.status)).toEqual([
      'missing',
      'failed',
      'unsupported',
    ]);
    expect(exact.preload.requested).toEqual(a.preload.requested);
    expect(noPreparation.preload).toMatchObject({
      skipped: true,
      requested: a.preload.requested,
      prepared: [],
      diagnostics: [],
    });
    expect(committedRows(project.id, f.document.id, [f.table.id], e2eDataRoot())).toEqual(before);
    expect(
      (
        await alice.context.request.post(project.base + '/execute/CHILD/start', {
          headers: alice.headers,
          data: { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        })
      ).status(),
    ).toBe(403); // Preparing an ungranted child never grants direct launch.
    const user = await alice.context.newPage();
    await user.goto('/');
    await user.getByTestId('runtime-preload').locator('summary').click();
    await expect(user.getByTestId('runtime-preload')).toContainText('MISSING: missing');
    await expect(user.getByRole('combobox', { name: '実行メニュー' })).toHaveText('Main menu');
    const revised = structuredClone(f.definition);
    revised.documents[0]!.menus[0]!.attributes!.FunctionsToBeLoaded = 'ROOT';
    expect(
      (
        await page.request.put(project.base + '/application', {
          data: { revision: 1, definition: revised },
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await page.request.post(project.base + '/application/apply', {
          data: { revision: 2, documentId: f.document.id },
        })
      ).status(),
    ).toBe(200);
    const nextA = await read(alice, project.base);
    const nextB = await read(bob, project.base);
    expect(nextA.revision).toBe(2);
    expect(nextA.preload.requested).toEqual(['ROOT']);
    expect(nextB.revision).toBe(2);
    expect(nextB.preload.requested).toEqual(['CHILD', 'LIST', 'ROOT']);
    expect(committedRows(project.id, f.document.id, [f.table.id], e2eDataRoot())).toEqual(before);
  } finally {
    await close([
      alice.context,
      bob.context,
      blank.context,
      unknown.context,
      tokens.context,
      skipped.context,
    ]);
  }
});

test('every ungranted direct operation fails before allocation, while the owner may launch the menu-less function', async ({
  page,
  browser,
  baseURL,
}) => {
  const f = executionFixture('S12DeniedMatrix');
  f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id] }];
  const project = await provision(page, f.definition, f.document, 'Runtime direct denial matrix', [
    { id: 'alice', menuGrant: 'MAIN' },
  ]);
  const alice = await runtime(browser, baseURL!, project.id);
  try {
    const base = project.base + '/execute/' + encodeURIComponent(f.child.id);
    const cases = [
      ['POST', 'start'],
      ['GET', 'picker'],
      ['GET', 'records'],
      ['POST', 'records'],
      ['PUT', 'records'],
      ['DELETE', 'records'],
      ['GET', 'field-options'],
      ['POST', 'record'],
      ['POST', 'aggregate'],
      ['PUT', 'aggregate'],
      ['POST', 'aggregate/row'],
      ['POST', 'aggregate/add'],
      ['POST', 'aggregate/check'],
      ['POST', 'details/other'],
      ['GET', 'references/other'],
    ] as const;
    const before = committedRows(project.id, f.document.id, [f.table.id], e2eDataRoot());
    for (const [method, operation] of cases) {
      const denied = await alice.context.request.fetch(base + '/' + operation, {
        method,
        headers: alice.headers,
        ...(['POST', 'PUT', 'DELETE'].includes(method) ? { data: {} } : {}),
      });
      expect(denied.status(), method + ' ' + operation).toBe(403);
      expect(denied.headers()['set-cookie']).toBeUndefined();
    }
    expect(committedRows(project.id, f.document.id, [f.table.id], e2eDataRoot())).toEqual(before);
    const owner = await page.request.post(base + '/start', {
      data: { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    });
    expect(owner.status(), await owner.text()).toBe(200);
    const state = await owner.json();
    expect(state.status).toBe('waiting');
    expect(
      (
        await page.request.delete(project.base + '/execute/runs/' + state.id, { data: {} })
      ).status(),
    ).toBe(200);
  } finally {
    await alice.context.close();
  }
});

test('runtime retained PDF is usable only by its real owning user and tab until grant revocation', async ({
  page,
  browser,
  baseURL,
}) => {
  const f = reportFixture('S12ReportRuntime');
  f.document.attributes.SystemPassword = 'runtime-output-secret';
  const project = await provision(page, f.definition, f.document, 'Runtime report', [
    { id: 'alice', menuGrant: 'MAIN' },
    { id: 'bob', menuGrant: 'MAIN' },
  ]);
  const alice = await runtime(browser, baseURL!, project.id);
  const bob = await runtime(browser, baseURL!, project.id, 'bob');
  try {
    const user = await alice.context.newPage();
    await user.addInitScript((tab) => sessionStorage.setItem('xtea-runtime-tab', tab), alice.tab);
    const paths: string[] = [];
    user.on('request', (request) => paths.push(new URL(request.url()).pathname));
    await user.goto('/');
    await user.getByRole('button', { name: /Generate PDF/ }).click();
    const link = user.getByRole('link', { name: 'PDFをダウンロード', exact: true });
    await expect(link).toBeVisible();
    const href = (await link.getAttribute('href'))!;
    const library = user.getByRole('region', { name: '再ダウンロード可能な出力' });
    await library.getByRole('button', { name: '保持済み出力を取得' }).click();
    await expect(library.getByRole('button', { name: /\.pdf$/ })).toBeVisible();
    const downloaded = user.waitForEvent('download');
    await link.click();
    const bytes = readFileSync((await (await downloaded).path())!);
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    expect((await inspectPdf(bytes)).text).toContain(
      'Uncommitted record / Reference party / computed',
    );
    expect(bytes.includes(Buffer.from('runtime-output-secret'))).toBe(false);
    const recoveredDownload = user.waitForEvent('download');
    await library.getByRole('button', { name: /\.pdf$/ }).click();
    expect(readFileSync((await (await recoveredDownload).path())!)).toEqual(bytes);
    const presentation = await alice.context.request.get(project.base + '/execute/presentation', {
      headers: alice.headers,
    });
    expect(presentation.status()).toBe(200);
    const projected = JSON.stringify(await presentation.json());
    expect(projected).not.toContain('runtime-output-secret');
    expect(projected).not.toContain('SystemPassword');
    expect(projected).not.toContain('createTableOperator');
    const owned = await alice.context.request.get(href, { headers: alice.headers });
    expect(owned.status()).toBe(200);
    expect((await owned.body()).subarray(0, 5).toString()).toBe('%PDF-');
    expect((await bob.context.request.get(href, { headers: bob.headers })).status()).toBe(404);
    expect(
      (
        await alice.context.request.get(href, {
          headers: { ...alice.headers, 'X-Xtea-Tab': randomUUID() },
        })
      ).status(),
    ).toBe(404);
    expect(
      (
        await alice.context.request.get(href.replace(/[^/]+$/, randomUUID()), {
          headers: alice.headers,
        })
      ).status(),
    ).toBe(404);
    expect(paths.some((path) => path.endsWith('/application') || path.endsWith('/assets'))).toBe(
      false,
    );
    const users = await (await page.request.get(project.base + '/users')).json();
    const account = users.users.find((entry: { id: string }) => entry.id === 'alice');
    expect(
      (
        await page.request.put(project.base + '/users', { data: { ...account, menuGrant: '' } })
      ).status(),
    ).toBe(200);
    expect((await alice.context.request.get(href, { headers: alice.headers })).status()).toBe(404);
    expect((await bob.context.request.get('/api/auth/session')).status()).toBe(200);
    expect(
      committedRows(project.id, f.document.id, [f.table.id, f.lookup.id], e2eDataRoot()).map(
        (table) => table.rows.length,
      ),
    ).toEqual([1, 1]);
  } finally {
    await close([alice.context, bob.context]);
  }
});

for (const mode of ['grant', 'logout', 'reset'] as const)
  test(`grant logout and password reset revoke a waiting run without replay (${mode})`, async ({
    page,
    browser,
    baseURL,
  }) => {
    const f = executionFixture('S12Revoke' + mode);
    f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.root.id] }];
    const pendingTable = { ...structuredClone(f.table), id: f.table.id + '_Pending' };
    const stage = newFunction(f.root.id + '_Stage', pendingTable, 'XF000');
    stage.table = '';
    stage.scripts = [
      {
        ...f.root.scripts[0]!,
        text: `
      var pending=instance.createTableOperator('Insert','${pendingTable.id}');
      pending.setValueOf('ID',4);pending.setValueOf('COUNT',4);pending.execute();
    `,
      },
    ];
    if (mode === 'logout') {
      f.document.tables.push(pendingTable);
      f.document.functions.push(stage);
      f.document.menus[0]!.functions.push(stage.id);
    }
    f.root.scripts[0]!.text = `
      var saved=instance.createTableOperator('Insert','${f.table.id}');
      saved.setValueOf('ID',1);saved.setValueOf('COUNT',1);saved.execute();instance.commit();
      var tail=instance.createTableOperator('Insert','${f.table.id}');
      tail.setValueOf('ID',2);tail.setValueOf('COUNT',2);tail.execute();
      var input=session.getInputDialog();input.request('Revocation wait');
      var after=instance.createTableOperator('Insert','${f.table.id}');
      after.setValueOf('ID',3);after.setValueOf('COUNT',3);after.execute();instance.commit();
    `;
    const project = await provision(page, f.definition, f.document, 'Runtime revoke ' + mode, [
      { id: 'alice', menuGrant: 'MAIN' },
      { id: 'bob', menuGrant: 'MAIN' },
    ]);
    const alice = await runtime(browser, baseURL!, project.id);
    const bob = await runtime(browser, baseURL!, project.id, 'bob');
    try {
      const start = await alice.context.request.post(
        project.base + '/execute/' + f.root.id + '/start',
        {
          headers: alice.headers,
          data: { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        },
      );
      expect(start.status(), await start.text()).toBe(200);
      const state = await start.json();
      expect(state.status).toBe('waiting');
      expect(state.commits).toBe(1);
      const rows = () =>
        committedRows(project.id, f.document.id, [f.table.id], e2eDataRoot())[0]!.rows;
      expect(rows().map((row) => Number(row.ID))).toEqual([1]);
      const users = await (await page.request.get(project.base + '/users')).json();
      const account = users.users.find((user: { id: string }) => user.id === 'alice');
      if (mode === 'grant') {
        const edited = await page.request.put(project.base + '/users', {
          data: { ...account, menuGrant: '' },
        });
        expect(edited.status(), await edited.text()).toBe(200);
      } else if (mode === 'reset') {
        const reset = await page.request.post(project.base + '/users/reset', {
          data: {
            id: 'alice',
            revision: account.revision,
            password: 'replacement password',
            confirmation: 'replacement password',
          },
        });
        expect(reset.status(), await reset.text()).toBe(200);
      } else {
        const logout = (data: object) =>
          alice.context.request.post('/api/auth/logout', {
            headers: alice.headers,
            data,
          });
        const auth = await (await alice.context.request.get('/api/auth/session')).json();
        const pendingRows = () =>
          committedRows(project.id, f.document.id, [pendingTable.id], e2eDataRoot())[0]!.rows;
        if (auth.workspaceLogout) {
          // Same auth lifetime, separate tab and completed execution. This row
          // is pending outside the abandoned root, with no explicit checkpoint.
          const staged = await alice.context.request.post(
            project.base + '/execute/' + stage.id + '/start',
            {
              headers: { ...alice.headers, 'X-Xtea-Tab': randomUUID() },
              data: { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
            },
          );
          expect(staged.status(), await staged.text()).toBe(200);
          expect(await staged.json()).toMatchObject({ status: 'completed', commits: 0 });
          expect(pendingRows()).toEqual([]);
        }
        let response = await logout({});
        if (auth.workspaceLogout) {
          expect(response.status()).toBe(409);
          expect(await response.json()).toMatchObject({
            logout: { sessions: [{ status: 'busy' }, { status: 'ended' }] },
          });
          expect(pendingRows().map((row) => Number(row.ID))).toEqual([4]);
          const release = await logout({ releaseBusy: true });
          expect(release.status()).toBe(409);
          expect(await release.json()).toMatchObject({ released: 1 });
          expect(rows().map((row) => Number(row.ID))).toEqual([1]);
          response = await logout({ retryId: randomUUID() });
          expect(await response.json()).toMatchObject({
            authenticated: false,
            logout: { sessions: [{ status: 'ended' }, { status: 'ended' }] },
          });
          expect(pendingRows().map((row) => Number(row.ID))).toEqual([4]);
        }
        expect(response.status()).toBe(200);
      }
      const denied = await alice.context.request.post(
        project.base + '/execute/runs/' + state.id + '/reply',
        {
          headers: alice.headers,
          data: { stepId: state.pending.stepId, cancel: false, values: {} },
        },
      );
      expect(denied.status()).toBe(404);
      const deniedQuery = await alice.context.request.post(
        project.base + '/execute/runs/' + state.id + '/query',
        { headers: alice.headers, data: {} },
      );
      expect(deniedQuery.status()).toBe(404);
      const deniedStart = await alice.context.request.post(
        project.base + '/execute/' + f.root.id + '/start',
        {
          headers: alice.headers,
          data: { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        },
      );
      expect(deniedStart.status()).toBe(401);
      // Session.java:2553–2567 commits remaining work on End, not work
      // already abandoned by releaseBusy. Neither row 2 nor row 3 survives.
      expect(rows().map((row) => Number(row.ID))).toEqual([1]);
      const bobStatus = await bob.context.request.get('/api/auth/session');
      expect((await bobStatus.json()).authenticated).toBe(true);
      const bobView = await bob.context.request.get(project.base + '/execute/presentation', {
        headers: bob.headers,
      });
      expect(bobView.status()).toBe(200);
      const fresh = await runtime(
        browser,
        baseURL!,
        project.id,
        'alice',
        mode === 'reset' ? 'replacement password' : password,
      );
      try {
        expect(fresh.lifetime).not.toBe(alice.lifetime);
        const view = await fresh.context.request.get(project.base + '/execute/presentation', {
          headers: fresh.headers,
        });
        expect(view.status()).toBe(200);
        const projected = await view.json();
        expect(projected.execution).toBeUndefined();
        if (mode === 'grant') {
          expect(projected.functions).toEqual([]);
          const currentUsers = await (await page.request.get(project.base + '/users')).json();
          const current = currentUsers.users.find((entry: { id: string }) => entry.id === 'alice');
          expect(
            (
              await page.request.put(project.base + '/users', {
                data: { ...current, menuGrant: 'MAIN' },
              })
            ).status(),
          ).toBe(200);
          expect(
            (
              await fresh.context.request.get(project.base + '/execute/presentation', {
                headers: fresh.headers,
              })
            ).status(),
          ).toBe(401);
          const regranted = await runtime(browser, baseURL!, project.id);
          try {
            const restored = await regranted.context.request.get(
              project.base + '/execute/presentation',
              { headers: regranted.headers },
            );
            expect(restored.status()).toBe(200);
            expect((await restored.json()).functions.map((fn: { id: string }) => fn.id)).toContain(
              f.root.id,
            );
          } finally {
            await regranted.context.close();
          }
        }
        expect(rows().map((row) => Number(row.ID))).toEqual([1]);
      } finally {
        await fresh.context.close();
      }
    } finally {
      await close([alice.context, bob.context]);
    }
  });

test('ungranted nested aggregate child is usable only through its live parent', async ({
  page,
  browser,
  baseURL,
}) => {
  const f = rowAdditionFixture('S12NestedBrowser');
  const launcher = newFunction('S12NestedBrowser_Launch', f.header, 'XF000');
  launcher.table = '';
  launcher.name = 'Open nested aggregate';
  launcher.scripts = [
    {
      id: 'launch',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.parmMap.put('YEAR','2026');instance.parmMap.put('ACCOUNT','A');instance.parmMap.put('Target','${f.edit.id}');var selected=instance.parmMap.get('Target');instance.callFunction(selected);`,
    },
  ];
  f.child.scripts[0]!.text =
    "var input=session.getInputDialog();input.addField('Answer','KANJI');input.request('Nested child');" +
    f.child.scripts[0]!.text;
  f.document.functions.unshift(launcher);
  f.document.menus = [
    { id: 'MAIN', name: 'Granted', functions: [launcher.id] },
    { id: 'PRIVATE', name: 'Private', functions: [f.edit.id, f.child.id] },
  ];
  const project = await provision(page, f.definition, f.document, 'Nested runtime', [
    { id: 'alice', menuGrant: 'MAIN' },
    { id: 'bob', menuGrant: 'MAIN' },
  ]);
  const seeded = await page.request.post(
    project.base + '/execute/' + f.header.id + '_CRUD/records',
    {
      headers: recordSeedHeaders(),
      data: { definitionRevision: 1, values: { ...f.key, TITLE: 'before' } },
    },
  );
  expect(seeded.status(), await seeded.text()).toBe(201);
  const before = committedRows(
    project.id,
    f.document.id,
    [f.header.id, f.detail.id],
    e2eDataRoot(),
  );
  const alice = await runtime(browser, baseURL!, project.id);
  const bob = await runtime(browser, baseURL!, project.id, 'bob');
  try {
    for (const fn of [f.edit, f.child]) {
      const bypass = await alice.context.request.post(
        project.base + '/execute/' + fn.id + '/start',
        {
          headers: alice.headers,
          data: { requestId: randomUUID(), definitionRevision: 1, parameters: f.key },
        },
      );
      expect(bypass.status(), fn.id).toBe(403);
    }
    const user = await alice.context.newPage();
    await user.addInitScript((tab) => sessionStorage.setItem('xtea-runtime-tab', tab), alice.tab);
    const browserPaths: string[] = [];
    user.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname.startsWith('/api/projects/')) browserPaths.push(url.pathname);
    });
    await user.goto('/');
    await user.getByRole('button', { name: /Open nested aggregate/ }).click();
    const aggregate = user.getByRole('dialog', { name: f.edit.name });
    await expect(aggregate).toBeVisible();
    await aggregate.getByLabel('見出し名', { exact: true }).fill('staged');
    const initialView = await alice.context.request.get(project.base + '/execute/presentation', {
      headers: alice.headers,
    });
    expect(initialView.status()).toBe(200);
    const initial = (await initialView.json()).execution;
    expect(initial.pending.dialog.kind).toBe('aggregate');
    expect(initial.pending.dialog.functionId).toBe(f.edit.id);
    const run = project.base + '/execute/runs/' + initial.id;
    await aggregate.getByRole('button', { name: '外部から行を追加', exact: true }).click();
    const child = user.getByRole('dialog', { name: 'Nested child' });
    await expect(child).toBeVisible();
    const viewResponse = await alice.context.request.get(project.base + '/execute/presentation', {
      headers: alice.headers,
    });
    expect(viewResponse.status()).toBe(200);
    const view = await viewResponse.json();
    expect(view.functions.map((fn: { id: string; access: string }) => [fn.id, fn.access])).toEqual([
      [launcher.id, 'direct'],
      [f.edit.id, 'child'],
      [f.child.id, 'child'],
    ]);
    expect(JSON.stringify(view)).not.toMatch(/frameId|delegation|sessionKey/);
    const guessedDelegation = await alice.context.request.post(
      project.base + '/execute/' + f.child.id + '/start',
      {
        headers: {
          ...alice.headers,
          'X-Xtea-Delegation': 'A'.repeat(43),
          'X-Xtea-Parent': launcher.id,
        },
        data: { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      },
    );
    expect(guessedDelegation.status()).toBe(403);
    const otherTab = await alice.context.request.get(run, {
      headers: { ...alice.headers, 'X-Xtea-Tab': randomUUID() },
    });
    expect(otherTab.status()).toBe(404);
    expect((await bob.context.request.get(run, { headers: bob.headers })).status()).toBe(404);
    expect(
      (
        await alice.context.request.post(run + '/reply', {
          headers: alice.headers,
          data: { stepId: initial.pending.stepId, cancel: true, values: {} },
        })
      ).status(),
    ).toBe(409);
    await child.getByRole('button', { name: '確定' }).click();
    await expect(aggregate.getByLabel('見出し名', { exact: true })).toHaveValue('staged');
    const resumed = await alice.context.request.get(run, { headers: alice.headers });
    expect(resumed.status(), await resumed.text()).toBe(200);
    const state = await resumed.json();
    expect(state.pending.dialog.kind).toBe('aggregate');
    expect(state.pending.dialog.input.header.TITLE).toBe('staged');
    expect(state.pending.dialog.input.rows).toHaveLength(2);
    expect(browserPaths.some((path) => path.endsWith('/' + f.edit.id + '/start'))).toBe(false);
    expect(browserPaths.some((path) => path.endsWith('/' + f.child.id + '/start'))).toBe(false);
    expect(
      browserPaths.some((path) => path.endsWith('/application') || path.endsWith('/assets')),
    ).toBe(false);
    await aggregate.getByRole('button', { name: '画面を閉じる', exact: true }).click();
    await expect(aggregate).toHaveCount(0);
    const finished = await alice.context.request.get(run, { headers: alice.headers });
    expect(finished.status(), await finished.text()).toBe(200);
    expect((await finished.json()).status).toBe('completed');
    expect(
      committedRows(project.id, f.document.id, [f.header.id, f.detail.id], e2eDataRoot()),
    ).toEqual(before);
  } finally {
    await close([alice.context, bob.context]);
  }
});

test('runtime authority refuses row undo after XF310 DELETE veto without changing the draft', async ({
  page,
  browser,
  baseURL,
}) => {
  const f = aggregateNumberingDeleteFixture();
  f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.aggregate.id] }];
  f.aggregate.details[0]!.scripts.push({
    id: 'close-on-ad',
    name: '',
    event: 'AD',
    phase: '',
    attributes: {},
    text: "Documents_TITLE.setError('marked by detail AD');instance.cancelWithMessage('');",
  });
  f.aggregate.scripts.push({
    id: 'active-bd',
    name: '',
    event: 'BD',
    phase: '',
    attributes: {},
    text: "instance.setProcessLog('header BD');",
  });
  const project = await provision(page, f.definition, f.document, 'Runtime DELETE veto', [
    { id: 'alice', menuGrant: 'MAIN' },
  ]);
  for (const [fn, values] of [
    ['HeaderEdit', { ...f.key, TITLE: 'original' }],
    ['LineEdit', { ...f.rowLinks(f.key), TEXT: 'original detail' }],
  ] as const) {
    const seeded = await page.request.post(project.base + '/execute/' + fn + '/records', {
      headers: recordSeedHeaders(),
      data: { definitionRevision: 1, values },
    });
    expect(seeded.status(), await seeded.text()).toBe(201);
  }
  const snapshot = () => businessSnapshot(project.id, f.document.id, [f.header.id, f.line.id]);
  const before = snapshot();
  const alice = await runtime(browser, baseURL!, project.id);
  let releaseReply!: () => void;
  const heldReply = new Promise<void>((resolve) => (releaseReply = resolve));
  try {
    const user = await alice.context.newPage();
    await user.addInitScript((tab) => sessionStorage.setItem('xtea-runtime-tab', tab), alice.tab);
    await user.goto('/');
    await user.getByRole('button', { name: new RegExp(f.aggregate.name) }).click();
    const keyDialog = user.getByRole('dialog').filter({ hasText: '見出しキー' });
    await keyDialog.getByRole('textbox', { name: 'REGION', exact: true }).fill(f.key.REGION!);
    await keyDialog.getByRole('textbox', { name: 'DOC', exact: true }).fill(f.key.DOC!);
    await keyDialog.getByRole('button', { name: '確定', exact: true }).click();
    const editor = user.locator('.aggregate-editor');
    await editor.getByRole('button', { name: '行を削除', exact: true }).click();
    const isReply = (request: { url(): string; method(): string }) =>
      request.method() === 'POST' && /\/runs\/[^/]+\/reply$/.test(request.url());
    await editor.getByRole('button', { name: '見出しを削除（定義操作）', exact: true }).click();
    const veto = user.waitForResponse((response) => {
      const request = response.request();
      return isReply(request) && request.postDataJSON().choice === 0;
    });
    await user
      .getByRole('dialog', { name: '見出し削除の確認', exact: true })
      .getByRole('button', { name: '削除する', exact: true })
      .click();
    const offered = await (await veto).json();
    expect(offered).toMatchObject({
      status: 'waiting',
      commits: 0,
      pending: {
        dialog: {
          kind: 'aggregate',
          closingAfterDeleteVeto: true,
          input: { rows: [{ operation: 'delete' }] },
        },
      },
    });
    expect(snapshot()).toEqual(before);
    await expect(editor.locator('.notice[role="alert"]')).toHaveText('marked by detail AD');
    const undo = editor.getByRole('button', { name: '削除を取り消す', exact: true });
    await user.route('**/runs/*/reply', async (route) => {
      if (route.request().postDataJSON().action !== 'aggregateRemove') return route.continue();
      await heldReply;
      await route.continue();
    });
    const isUndo = (request: Parameters<typeof isReply>[0] & { postDataJSON(): unknown }) =>
      isReply(request) &&
      (request.postDataJSON() as { action?: string }).action === 'aggregateRemove';
    const sent = user.waitForRequest(isUndo);
    const refused = user.waitForResponse((response) => isUndo(response.request()));
    await undo.click();
    expect((await sent).postDataJSON()).toEqual({
      stepId: offered.pending.stepId,
      action: 'aggregateRemove',
      values: {},
    });
    await expect(undo).toBeVisible();
    await expect(editor.getByText('行 1・削除予定', { exact: true })).toBeVisible();
    releaseReply();
    const ended = await (await refused).json();
    expect(ended).toMatchObject({ status: 'failed', commits: 0 });
    expect(ended.error).toContain('REMOVE_ROW');
    expect(ended.pending).toBeUndefined();
    await expect(editor).toHaveCount(0);
    await expect(user.getByText(ended.error, { exact: true }).first()).toBeVisible();
    expect(snapshot()).toEqual(before);
  } finally {
    releaseReply();
    await alice.context.close();
  }
});

test('ordinary runtime list-to-header-to-record navigation stays in the owned retained run', async ({
  page,
  browser,
  baseURL,
}) => {
  const definition = headerDetailFixture('S12OrdinaryNavigation');
  const document = definition.documents[0]!;
  const [list, header, edit] = document.functions;
  list!.attributes.InitialListing = 'T';
  document.menus = [{ id: 'MAIN', name: 'Granted', functions: [list!.id] }];
  const project = await provision(page, definition, document, 'Runtime ordinary navigation', [
    { id: 'alice', menuGrant: 'MAIN' },
    { id: 'bob', menuGrant: 'MAIN' },
  ]);
  const seeded = await page.request.post(project.base + '/execute/' + edit!.id + '/records', {
    headers: recordSeedHeaders(),
    data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'visible row' } },
  });
  expect(seeded.status(), await seeded.text()).toBe(201);
  const before = committedRows(project.id, document.id, [edit!.table], e2eDataRoot());
  const alice = await runtime(browser, baseURL!, project.id);
  const bob = await runtime(browser, baseURL!, project.id, 'bob');
  try {
    const user = await alice.context.newPage();
    await user.addInitScript((tab) => sessionStorage.setItem('xtea-runtime-tab', tab), alice.tab);
    const calls: { path: string; method: string; body?: unknown }[] = [];
    user.on('request', (request) =>
      calls.push({
        path: new URL(request.url()).pathname,
        method: request.method(),
        ...(request.postData() ? { body: request.postDataJSON() } : {}),
      }),
    );
    await user.goto('/');
    await user.getByRole('button', { name: new RegExp(list!.name) }).click();
    await user.getByRole('button', { name: 'この行を選択' }).click();
    const headerDialog = user.getByRole('dialog', { name: header!.name });
    await expect(headerDialog).toBeVisible();
    const view = await alice.context.request.get(project.base + '/execute/presentation', {
      headers: alice.headers,
    });
    const live = await view.json();
    expect(
      live.functions.map((fn: { id: string; access: string }) => [fn.id, fn.access]),
    ).toContainEqual([header!.id, 'child']);
    const run = project.base + '/execute/runs/' + live.execution.id;
    const aliceCookies = await alice.context.cookies();
    const bobCookies = await bob.context.cookies();
    const copiedCookie = `xtea-auth=${bobCookies.find((cookie) => cookie.name === 'xtea-auth')!.value}; xtea-runtime=${aliceCookies.find((cookie) => cookie.name === 'xtea-runtime')!.value}`;
    const selection = calls.find(
      (call) =>
        /\/runs\/[^/]+\/reply$/.test(call.path) &&
        !!call.body &&
        typeof call.body === 'object' &&
        'selection' in call.body,
    );
    expect(selection).toBeDefined();
    for (const [context, headers] of [
      [bob.context, bob.headers],
      [alice.context, { ...alice.headers, 'X-Xtea-Tab': randomUUID() }],
      [bob.context, { ...bob.headers, 'X-Xtea-Tab': alice.tab, Cookie: copiedCookie }],
    ] as const) {
      for (const [method, suffix] of [
        ['GET', ''],
        ['DELETE', ''],
        ['POST', '/reply'],
        ['POST', '/query'],
        ['GET', '/presentation'],
        ['GET', '/presentation/outputs/' + randomUUID()],
        ['POST', '/output/excel'],
      ] as const) {
        const denied = await context.request.fetch(run + suffix, {
          method,
          headers,
          ...(['POST', 'DELETE'].includes(method) ? { data: {} } : {}),
        });
        expect(denied.status(), method + suffix).toBe(404);
        expect(denied.headers()['set-cookie']).toBeUndefined();
      }
      for (let replay = 0; replay < 2; replay++) {
        const denied = await context.request.post(run + '/reply', {
          headers,
          data: selection!.body as Record<string, unknown>,
        });
        expect(denied.status()).toBe(404);
      }
    }
    for (const fn of [header!, edit!]) {
      const denied = await alice.context.request.post(
        project.base + '/execute/' + fn.id + '/start',
        {
          headers: {
            ...alice.headers,
            'X-Xtea-Parent': list!.id,
            'X-Xtea-Delegation': 'A'.repeat(43),
          },
          data: { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        },
      );
      expect(denied.status()).toBe(403);
    }
    await headerDialog.getByRole('button', { name: '見出しを編集' }).click();
    const editor = user.getByRole('dialog', { name: edit!.name });
    await expect(editor).toBeVisible();
    await editor.getByRole('button', { name: '編集する' }).click();
    await editor.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await expect(headerDialog).toBeVisible();
    await headerDialog.getByRole('button', { name: '閉じて戻る' }).click();
    await expect(user.getByRole('button', { name: 'この行を選択' })).toBeVisible();
    expect(
      calls.some(
        (call) =>
          call.path.endsWith('/' + header!.id + '/start') ||
          call.path.endsWith('/' + edit!.id + '/start'),
      ),
    ).toBe(false);
    expect(
      calls.filter((call) => /\/runs\/[^/]+\/reply$/.test(call.path) && call.method === 'POST')
        .length,
    ).toBeGreaterThanOrEqual(2);
    expect(committedRows(project.id, document.id, [edit!.table], e2eDataRoot())).toEqual(before);
  } finally {
    await close([alice.context, bob.context]);
  }
});

test('two applications isolate equal user/function IDs and granted menus', async ({
  page,
  browser,
  baseURL,
}) => {
  const first = executionFixture('S12FirstApp');
  first.root.id = 'SharedLaunch';
  first.root.name = 'First application action';
  first.root.scripts[0]!.text =
    "var input=session.getInputDialog();input.request('First application');instance.returnMap.put('APP','first');";
  first.document.menus = [
    { id: 'MAIN', name: 'First granted menu', functions: [first.root.id] },
    { id: 'PRIVATE', name: 'First private menu', functions: [first.child.id] },
  ];
  const second = rowAdditionFixture('S12SecondApp');
  const otherRoot = newFunction('SharedLaunch', second.header, 'XF000');
  otherRoot.table = '';
  otherRoot.name = 'Second application action';
  otherRoot.scripts = [
    {
      id: 'run',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: "var input=session.getInputDialog();input.request('Second application');instance.returnMap.put('APP','second');",
    },
  ];
  second.document.functions.unshift(otherRoot);
  second.document.menus = [
    { id: 'MAIN', name: 'Second granted menu', functions: [otherRoot.id] },
    { id: 'PRIVATE', name: 'Second private menu', functions: [second.edit.id] },
  ];
  const a = await provision(page, first.definition, first.document, 'S12 first', [
    { id: 'alice', menuGrant: 'MAIN' },
    { id: 'empty', menuGrant: '' },
    { id: 'all', menuGrant: 'ALL' },
  ]);
  const b = await provision(page, second.definition, second.document, 'S12 second', [
    { id: 'alice', menuGrant: 'MAIN' },
  ]);
  const aliceA = await runtime(browser, baseURL!, a.id);
  const aliceB = await runtime(browser, baseURL!, b.id);
  const emptyUser = await runtime(browser, baseURL!, a.id, 'empty');
  const allUser = await runtime(browser, baseURL!, a.id, 'all');
  try {
    const getView = async (user: typeof aliceA, projectBase: string) => {
      const response = await user.context.request.get(projectBase + '/execute/presentation', {
        headers: user.headers,
      });
      expect(response.status(), await response.text()).toBe(200);
      return response.json();
    };
    const viewA = await getView(aliceA, a.base);
    const viewB = await getView(aliceB, b.base);
    expect(viewA.document.id).toBe(first.document.id);
    expect(viewB.document.id).toBe(second.document.id);
    expect(viewA.menus.map((menu: { id: string }) => menu.id)).toEqual(['MAIN']);
    expect(viewB.menus.map((menu: { id: string }) => menu.id)).toEqual(['MAIN']);
    expect(viewA.functions.map((fn: { id: string }) => fn.id)).toEqual(['SharedLaunch']);
    expect(viewB.functions.map((fn: { id: string }) => fn.id)).toEqual(['SharedLaunch']);
    expect(viewA.developerLaunch).toBe(false);
    expect(viewB.developerLaunch).toBe(false);
    expect((await getView(emptyUser, a.base)).menus).toEqual([]);
    const allView = await getView(allUser, a.base);
    expect(allView.menus.map((menu: { id: string }) => menu.id)).toEqual(['MAIN', 'PRIVATE']);
    expect(
      allView.functions.map((fn: { id: string; access: string }) => [fn.id, fn.access]),
    ).toEqual([
      ['SharedLaunch', 'direct'],
      [first.child.id, 'direct'],
    ]);
    const aStart = await aliceA.context.request.post(a.base + '/execute/SharedLaunch/start', {
      headers: aliceA.headers,
      data: { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    });
    const bStart = await aliceB.context.request.post(b.base + '/execute/SharedLaunch/start', {
      headers: aliceB.headers,
      data: { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    });
    expect(aStart.status(), await aStart.text()).toBe(200);
    expect(bStart.status(), await bStart.text()).toBe(200);
    const aState = await aStart.json(),
      bState = await bStart.json();
    expect(aState.pending.dialog.title).toBe('First application');
    expect(bState.pending.dialog.title).toBe('Second application');
    for (const [user, target, state, expected] of [
      [aliceA, a.base, aState, 'first'],
      [aliceB, b.base, bState, 'second'],
    ] as const) {
      const reply = await user.context.request.post(
        target + '/execute/runs/' + state.id + '/reply',
        {
          headers: user.headers,
          data: { stepId: state.pending.stepId, cancel: false, values: {} },
        },
      );
      expect(reply.status(), await reply.text()).toBe(200);
      expect((await reply.json()).result.APP).toBe(expected);
    }
    const pageA = await aliceA.context.newPage();
    const pageB = await aliceB.context.newPage();
    const emptyPage = await emptyUser.context.newPage();
    await pageA.goto('/');
    await pageB.goto('/');
    await emptyPage.goto('/');
    await expect(pageA.getByRole('button', { name: /First application action/ })).toBeVisible();
    await expect(pageB.getByRole('button', { name: /Second application action/ })).toBeVisible();
    await expect(pageA.getByText('First private menu')).toHaveCount(0);
    await expect(pageB.getByText('Second private menu')).toHaveCount(0);
    await expect(emptyPage.getByRole('combobox', { name: '実行メニュー' })).toHaveText(
      '利用可能なメニューはありません',
    );
    await expect(pageA.getByText('すべての機能')).toHaveCount(0);
    await expect(pageB.getByText('すべての機能')).toHaveCount(0);
    for (const [user, path] of [
      [aliceA, b.base + '/execute/presentation'],
      [aliceA, b.base],
      [aliceA, b.base + '/application'],
      [aliceA, b.base + '/assets'],
      [aliceA, b.base + '/users'],
      [aliceA, b.base + '/execute/' + second.edit.id + '/records'],
      [aliceB, a.base + '/execute/presentation'],
      [aliceA, '/api/projects'],
      [aliceA, a.base + '/application'],
      [aliceA, a.base + '/assets'],
      [aliceA, a.base + '/users'],
      [aliceA, a.base + '/execute'],
    ] as const) {
      const denied = await user.context.request.get(path, { headers: user.headers });
      expect(denied.status(), path).toBe(403);
      expect(denied.headers()['set-cookie']).toBeUndefined();
    }
    expect(
      (
        await aliceA.context.request.get(b.base + '/execute/runs/' + bState.id, {
          headers: aliceA.headers,
        })
      ).status(),
    ).toBe(404);
    const bypass = await aliceA.context.request.post(
      a.base + '/execute/' + first.child.id + '/start',
      {
        headers: aliceA.headers,
        data: { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      },
    );
    expect(bypass.status()).toBe(403);
    const wrongLifetime = await aliceA.context.request.get(a.base + '/execute/presentation', {
      headers: { ...aliceA.headers, 'X-Xtea-Runtime-Lifetime': aliceB.lifetime },
    });
    expect(wrongLifetime.status()).toBe(401);
    expect(wrongLifetime.headers()['set-cookie']).toBeUndefined();
    // Direct SQLite reads use the isolated ER1 root and TF1 committed-row helper.
    expect(
      committedRows(a.id, first.document.id, [first.table.id], e2eDataRoot())[0]!.rows,
    ).toEqual([]);
    expect(
      committedRows(b.id, second.document.id, [second.header.id], e2eDataRoot())[0]!.rows,
    ).toEqual([]);
    expect((await page.request.get(a.base + '/application')).status()).toBe(200);
  } finally {
    await close([aliceA.context, aliceB.context, emptyUser.context, allUser.context]);
  }
});
