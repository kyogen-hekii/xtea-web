import { recordSeedHeaders } from './support/record-seed';
import { randomUUID } from 'node:crypto';
import { test, expect, type BrowserContext, type Page } from './support/runtime-test';
import { historyServer } from './support/history-server';
import { loginOwner } from './support/owner-auth';
import { filterHistoryFixture } from '../fixtures/filter-history';
import { reloadSettled, settled, startAndSettle } from './support/settle';

test('normal filter defaults stay typed and tab-local; held invocation overrides, search and reload retain the current values', async ({
  page,
  context,
}) => {
  const f = filterHistoryFixture('BrowserHistory');
  f.list.filters[0]!.options = 'VALUE(SESSION_ATTRIBUTE:Initial)';
  f.document.scripts = [
    {
      id: 'login',
      name: 'login',
      event: 'LoginScript',
      phase: '',
      attributes: {},
      text: "session.setAttribute('Initial','A');",
    },
  ];
  f.start.scripts[0]!.text = `instance.parmMap.put('${f.table.id}.NOTE','B');instance.callFunction('${f.list.id}');`;
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '検索履歴と初期値' } })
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
  for (const [ID, NOTE, N, FLAG] of [
    ['a', 'A', '0', 'N'],
    ['b', 'B', '0', 'N'],
    ['yes', 'A', '0', 'Y'],
  ])
    expect(
      (
        await page.request.post(base + '/execute/' + f.edit.id + '/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values: { ID, NOTE, N, FLAG } },
        })
      ).ok(),
    ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: new RegExp(f.list.id) }));
  await expect(page.getByLabel('検索条件 メモ', { exact: true })).toHaveValue('A');
  await expect(page.getByLabel('検索条件 数値', { exact: true })).toHaveValue('0');
  await expect(page.getByLabel('検索条件 確認', { exact: true })).toHaveValue('v:1'); // the select encodes false code N by index
  const second = await context.newPage();
  await second.goto('/#/projects/' + project.id + '/run');
  // Each tab owns its own Session workspace. The second must not adopt the first list,
  // but can run an independent list while the first one is still retained.
  await expect(second.getByRole('button', { name: new RegExp(f.list.id) })).toBeVisible();
  await expect(second.getByRole('dialog', { name: f.list.name })).toHaveCount(0);
  await page.getByLabel('検索条件 メモ', { exact: true }).fill('B');
  await page.getByRole('button', { name: '検索', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'b', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'yes', exact: true })).toHaveCount(0);
  await startAndSettle(second.getByRole('button', { name: new RegExp(f.list.id) }));
  await expect(second.getByLabel('検索条件 メモ', { exact: true })).toHaveValue('A');
  await expect(page.getByLabel('検索条件 メモ', { exact: true })).toHaveValue('B');
  await expect(page.getByRole('cell', { name: 'b', exact: true })).toBeVisible();
  await page
    .getByRole('dialog', { name: f.list.name })
    .getByRole('button', { name: '閉じて戻る', exact: true })
    .click();
  await expect(page.getByRole('dialog', { name: f.list.name })).toHaveCount(0);
  await second
    .getByRole('dialog', { name: f.list.name })
    .getByRole('button', { name: '閉じて戻る', exact: true })
    .click();
  await expect(second.getByRole('dialog', { name: f.list.name })).toHaveCount(0);
  await second.close();
  await page.getByRole('button', { name: new RegExp(f.start.id) }).click();
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  let dialog = page.getByRole('dialog', { name: f.list.name });
  await expect(dialog.getByLabel('検索条件 メモ', { exact: true })).toHaveValue('B');
  await expect(dialog.getByText('検索を押すまで一覧は読み込みません。')).toBeVisible();
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await expect(dialog.getByRole('cell', { name: 'b', exact: true })).toBeVisible();
  await reloadSettled(page);
  dialog = page.getByRole('dialog', { name: f.list.name });
  await expect(dialog.getByLabel('検索条件 メモ', { exact: true })).toHaveValue('B');
  await expect(dialog.getByRole('cell', { name: 'b', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
});

test('R26 authenticated owner and two users isolate visible history across functions, projects and process restart; revocation and forged IDs cannot cross it', async ({
  browser,
}) => {
  test.setTimeout(150_000);
  // Deliberately equal owner/runtime IDs: role is part of history authority.
  const password = 'history private password';
  const host = await historyServer('alice', password);
  const contexts: BrowserContext[] = [];
  try {
    const context = async () => {
      const result = await browser.newContext({
        baseURL: host.origin,
        storageState: { cookies: [], origins: [] },
        extraHTTPHeaders: { Origin: host.origin },
      });
      contexts.push(result);
      return result;
    };
    const owner = await context();
    await host.ready(owner.request);
    await loginOwner(owner.request, host.origin, 'alice', password);
    const f = filterHistoryFixture('PrincipalHistory');
    f.document.scripts = [
      {
        id: 'login',
        name: 'login',
        event: 'LoginScript',
        phase: '',
        attributes: {},
        text: "session.setAttribute('LoginID',session.getUserID());",
      },
    ];
    f.list.scripts = [
      {
        id: 'rule',
        name: 'rule',
        event: 'BR',
        phase: '',
        attributes: {},
        text: "session.setAttribute('RuleID',session.getUserID());",
      },
    ];
    f.start.scripts[0]!.text = `instance.callFunction('${f.list.id}');
      instance.returnMap.put('Principal',session.getUserID());
      instance.returnMap.put('Login',session.getAttribute('LoginID'));
      instance.returnMap.put('Rule',session.getAttribute('RuleID'));
      instance.returnMap.put('Remembered',session.getFilterValue('${f.list.id}','${f.table.id}.NOTE'));`;
    const otherList = { ...structuredClone(f.list), id: 'AnotherFunction', name: '別の検索' };
    const identityList = {
      ...structuredClone(f.list),
      id: 'IdentityDefaults',
      name: '利用者の初期値',
    };
    identityList.filters[0]!.options = 'VALUE(USER_ATTRIBUTE:ID)';
    f.document.functions.push(otherList, identityList);
    f.document.menus = [
      {
        id: 'HISTORY',
        name: '検索メニュー',
        functions: [f.start.id, f.list.id, otherList.id, identityList.id],
        attributes: {
          FunctionsToBeLoaded: [f.start.id, f.list.id, otherList.id, identityList.id].join(';'),
        },
      },
    ];
    const provision = async () => {
      const created = await owner.request.post('/api/projects', { data: { name: '利用者別履歴' } });
      expect(created.status()).toBe(201);
      const id = (await created.json()).project.id as string;
      const base = '/api/projects/' + id;
      expect(
        (
          await owner.request.put(base + '/application', {
            data: { revision: 0, definition: f.definition },
          })
        ).status(),
      ).toBe(200);
      expect(
        (
          await owner.request.post(base + '/application/apply', {
            data: { revision: 1, documentId: f.document.id },
          })
        ).status(),
      ).toBe(200);
      for (const user of ['alice', 'bob'])
        expect(
          (
            await owner.request.post(base + '/users', {
              data: {
                id: user,
                name: user,
                employeeNumber: '',
                email: '',
                enabled: true,
                validFrom: '2020-01-01T00:00:00.000Z',
                validUntil: null,
                menuGrant: 'HISTORY',
                password,
                confirmation: password,
              },
            })
          ).status(),
        ).toBe(201);
      for (const value of ['ALICE', 'BOB', 'OWNER', 'FUNCTION', 'PROJECT', 'FORGED'])
        expect(
          (
            await owner.request.post(base + '/execute/' + f.edit.id + '/records', {
              headers: recordSeedHeaders(),
              data: {
                definitionRevision: 1,
                values: { ID: value, NOTE: value, N: '0', FLAG: 'N' },
              },
            })
          ).status(),
        ).toBe(201);
      return { id, base };
    };
    const a = await provision(),
      b = await provision();
    const login = async (target: BrowserContext, project: string, id: string) => {
      const response = await target.request.post('/api/auth/runtime/login', {
        data: { project, id, password },
      });
      expect(response.status(), await response.text()).toBe(200);
      return (await response.json()).runtimeLifetime as string;
    };
    const alice = await context(),
      bob = await context(),
      otherAlice = await context();
    await login(alice, a.id, 'alice');
    await login(bob, a.id, 'bob');
    await login(otherAlice, b.id, 'alice');
    const ownerPage = await owner.newPage(),
      alicePage = await alice.newPage(),
      bobPage = await bob.newPage(),
      otherPage = await otherAlice.newPage();
    const open = async (page: Page, project: string, fn = f.list) => {
      await page.goto('/#/projects/' + project + '/run');
      await settled(page);
      await page.getByRole('button', { name: new RegExp(fn.id) }).click();
      await settled(page);
      const dialog = page.getByRole('dialog', { name: fn.name });
      // Re-selecting a completed owner console does not implicitly replay it.
      if ((await dialog.count()) === 0) {
        const start = page.getByRole('button', { name: '処理を開始', exact: true });
        await expect(start).toBeVisible();
        await startAndSettle(start);
      }
      await expect(dialog).toBeVisible();
      return dialog;
    };
    const searchAndClose = async (
      page: Page,
      project: string,
      initial: string,
      value?: string,
      fn = f.list,
    ) => {
      const dialog = await open(page, project, fn);
      await expect(dialog.getByLabel('検索条件 メモ', { exact: true })).toHaveValue(initial);
      await expect(dialog.getByLabel('検索条件 数値', { exact: true })).toHaveValue('0');
      if (value !== undefined) {
        await dialog.getByLabel('検索条件 メモ', { exact: true }).fill(value);
        await dialog.getByRole('button', { name: '検索', exact: true }).click();
        await settled(page);
      }
      await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await settled(page);
    };
    await searchAndClose(alicePage, a.id, '', 'ALICE');
    await searchAndClose(bobPage, a.id, '', 'BOB');
    await searchAndClose(ownerPage, a.id, '', 'OWNER');
    await searchAndClose(alicePage, a.id, '', 'FUNCTION', otherList);
    await searchAndClose(otherPage, b.id, '', 'PROJECT');
    await searchAndClose(ownerPage, b.id, '');
    await searchAndClose(ownerPage, a.id, 'alice', undefined, identityList);
    await searchAndClose(alicePage, a.id, 'alice', undefined, identityList);
    await searchAndClose(bobPage, a.id, 'bob', undefined, identityList);
    for (const [page, expected] of [
      [ownerPage, 'OWNER'],
      [alicePage, 'ALICE'],
      [bobPage, 'BOB'],
    ] as const) {
      const dialog = await open(page, a.id);
      await expect(dialog.getByLabel('検索条件 メモ', { exact: true })).toHaveValue(expected);
      await reloadSettled(page);
      await expect(dialog.getByLabel('検索条件 メモ', { exact: true })).toHaveValue(expected);
      await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
      await settled(page);
    }
    // The same login principal reaches the nested list rule, parent script and Session API.
    for (const [page, id, remembered] of [
      [ownerPage, 'alice', 'OWNER'],
      [alicePage, 'alice', 'ALICE'],
      [bobPage, 'bob', 'BOB'],
    ] as const) {
      await page.goto('/#/projects/' + a.id + '/run');
      await settled(page);
      const menuEntry = page.getByRole('button', { name: new RegExp(f.start.id) });
      if (page === ownerPage) {
        await menuEntry.click();
        await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
      } else {
        // Runtime menu selection launches immediately, unlike the owner developer console.
        await startAndSettle(menuEntry);
      }
      const dialog = page.getByRole('dialog', { name: f.list.name });
      await expect(dialog.getByLabel('検索条件 メモ', { exact: true })).toHaveValue(remembered);
      await dialog.getByRole('button', { name: '検索', exact: true }).click();
      await expect(
        dialog.getByRole('cell', { name: remembered, exact: true }).first(),
      ).toBeVisible();
      const response = page.waitForResponse(
        (r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/reply'),
      );
      await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
      const completed = await (await response).json();
      expect(completed.status, completed.error).toBe('completed');
      expect(completed.result).toMatchObject({
        Principal: id,
        Login: id,
        Rule: id,
        Remembered: remembered,
      });
      await settled(page);
    }
    // Only fresh authentication may use durable preferences after the process dies.
    await host.restart();
    await host.ready(owner.request);
    for (const target of [owner, alice, bob, otherAlice]) {
      expect((await target.request.get(a.base + '/execute/presentation')).status()).toBe(401);
      expect(
        (
          await target.request.post(a.base + '/execute/' + f.start.id + '/start', {
            data: { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
          })
        ).status(),
      ).toBe(401);
    }
    await loginOwner(owner.request, host.origin, 'alice', password);
    await login(alice, a.id, 'alice');
    await login(bob, a.id, 'bob');
    await login(otherAlice, b.id, 'alice');
    // API login updates cookies, not an already-mounted runner's lifetime binding.
    for (const page of [ownerPage, alicePage, bobPage, otherPage]) await reloadSettled(page);
    await searchAndClose(ownerPage, a.id, 'OWNER');
    await searchAndClose(alicePage, a.id, 'ALICE');
    await searchAndClose(bobPage, a.id, 'BOB');
    await searchAndClose(alicePage, a.id, 'FUNCTION', undefined, otherList);
    await searchAndClose(otherPage, b.id, 'PROJECT');
    // A forged identity header/query never changes the authenticated writer.
    let query!: { url: string; headers: Record<string, string>; data: unknown };
    const dialog = await open(alicePage, a.id);
    const searched = alicePage.waitForRequest(
      (r) =>
        r.method() === 'POST' &&
        new URL(r.url()).pathname.endsWith('/reply') &&
        r.postDataJSON().action === 'selectionQuery',
      { timeout: 10_000 },
    );
    await dialog.getByLabel('検索条件 メモ', { exact: true }).fill('FORGED');
    await dialog.getByRole('button', { name: '検索', exact: true }).click();
    const request = await searched;
    query = {
      url: request.url(),
      // Forward authority selectors, never browser transport framing (Content-Length).
      headers: Object.fromEntries(
        Object.entries(await request.allHeaders()).filter(([name]) =>
          ['cookie', 'origin', 'content-type', 'x-xtea-tab', 'x-xtea-runtime-lifetime'].includes(
            name,
          ),
        ),
      ),
      data: request.postDataJSON(),
    };
    await settled(alicePage);
    const forged = await alice.request.post(query.url + '?userID=bob', {
      headers: { ...query.headers, 'x-xtea-user': 'bob' },
      data: query.data,
    });
    expect(forged.status(), await forged.text()).toBe(200);
    const accounts = (await (await owner.request.get(a.base + '/users')).json()).users;
    const account = accounts.find((user: { id: string }) => user.id === 'alice');
    expect(
      (
        await owner.request.put(a.base + '/users', { data: { ...account, enabled: false } })
      ).status(),
    ).toBe(200);
    const rejectedData = structuredClone(query.data) as { query: Record<string, unknown> };
    rejectedData.query.filters = '{"0":"REVOKED"}';
    expect(
      (
        await alice.request.post(query.url, { headers: query.headers, data: rejectedData })
      ).status(),
    ).toBe(404); // Retained runs deliberately hide existence from revoked principals.
    expect(
      (
        await alice.request.get(a.base + '/execute/presentation', { headers: query.headers })
      ).status(),
    ).toBe(401);
    await searchAndClose(bobPage, a.id, 'BOB');
    await searchAndClose(ownerPage, a.id, 'OWNER');
    const revised = (await (await owner.request.get(a.base + '/users')).json()).users.find(
      (user: { id: string }) => user.id === 'alice',
    );
    expect(
      (
        await owner.request.put(a.base + '/users', { data: { ...revised, enabled: true } })
      ).status(),
    ).toBe(200);
    await login(alice, a.id, 'alice');
    await reloadSettled(alicePage);
    // Revocation ended the waiting run; acknowledge its existing commit-warning before a successor.
    const acknowledge = alicePage.getByRole('button', { name: '保存状況を確認して新規実行を許可' });
    await expect(acknowledge).toBeVisible();
    await acknowledge.click();
    await expect(acknowledge).toHaveCount(0);
    await searchAndClose(alicePage, a.id, 'FORGED');
    // Revoked owner cookies cannot read or use the history-bearing start API either.
    const oldOwner = await owner.storageState();
    const ownerSession = await owner.request.get('/api/auth/session');
    const ownerSessionBody = await ownerSession.json();
    const logoutHeaders: Record<string, string> = {};
    if (ownerSessionBody.ownerLogoutLifetime)
      logoutHeaders['x-xtea-owner-logout-lifetime'] = ownerSessionBody.ownerLogoutLifetime;
    const logout = await owner.request.post('/api/auth/logout', {
      headers: logoutHeaders,
      data: {},
    });
    expect(logout.status()).toBe(200);
    const stale = await context();
    await stale.addCookies(oldOwner.cookies);
    expect((await stale.request.get(a.base + '/execute/presentation')).status()).toBe(401);
    expect(
      (
        await stale.request.post(a.base + '/execute/' + f.list.id + '/start', {
          data: { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        })
      ).status(),
    ).toBe(401);
  } finally {
    try {
      for (const context of contexts) await context.close();
    } finally {
      await host.close();
    }
  }
});

test('missing owner profile defaults are diagnosed, not invented from request attributes or foreign cookies', async ({
  page,
  browser,
}) => {
  const f = filterHistoryFixture('BrowserUnbound');
  f.list.filters[0]!.options = 'VALUE(USER_ATTRIBUTE:EmployeeNo)';
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '未認証の検索値' } })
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
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  // The owner has no EmployeeNo: the editable default is held with its diagnostic and
  // recoverable by manual input, like an absent user; it is never filled in.
  const held = page.getByRole('dialog', { name: f.list.name });
  await expect(held.getByText(/利用者属性が初期化されていません: EmployeeNo/)).toBeVisible();
  // One run per project at a time: close the held list before forging another start.
  await held.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(held).toHaveCount(0);
  await settled(page);
  const input = {
    requestId: randomUUID(),
    definitionRevision: 1,
    parameters: { EmployeeNo: 'forged', userID: 'another-user', ID: 'another-user' },
  };
  const response = await page.request.post(base + '/execute/' + f.start.id + '/start', {
    headers: { 'x-xtea-user': 'another-user' },
    data: input,
  });
  expect(response.status(), await response.text()).toBe(200);
  const result = await response.json();
  expect(result.pending.dialog.metadata.diagnostic).toContain(
    '利用者属性が初期化されていません: EmployeeNo',
  );
  expect(result.pending.dialog.metadata.filterDefaults).toEqual({});
  const otherContext = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    storageState: { cookies: [], origins: [] },
  });
  try {
    const denied = await otherContext.request.post(base + '/execute/' + f.start.id + '/start', {
      headers: { Origin: new URL(page.url()).origin, 'x-xtea-user': 'another-user' },
      data: input,
    });
    expect(denied.status()).toBe(401);
  } finally {
    await otherContext.close();
  }
});
