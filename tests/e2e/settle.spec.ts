import { setTimeout as delay } from 'node:timers/promises';
import { test, expect, type Page } from './support/runtime-test';
import { isRetainedQuery } from './retained-query';
import { initialListingFixture } from '../fixtures/initial-listing';
import { multiRowFixture } from '../fixtures/multi-row';
import { chooseFiles, pressKey, reloadSettled, settled, startAndSettle } from './support/settle';

async function startedSelection(page: Page, name: string) {
  const f = initialListingFixture(name, 3);
  f.selection.attributes.InitialReadCount = '1';
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '待機' } })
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
  const reads = { count: 0 };
  page.on('request', (request) => {
    if (isRetainedQuery(request)) reads.count++;
  });
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: f.selection.name });
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await expect(dialog.getByRole('cell', { name: 'row1' })).toBeVisible();
  expect(reads.count).toBe(1);
  return { base, dialog, reads };
}

test('startAndSettle waits for both a delayed parent start and its child list query', async ({
  page,
}) => {
  const f = multiRowFixture('StartSettle', 2);
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '子一覧待機' } })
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
  const workspaceHost = process.env.XTEA_S12_FORCE_HOST === '1';
  let sawStart!: () => void, releaseStart!: () => void;
  let sawQuery!: () => void, releaseQuery!: () => void;
  const startObserved = new Promise<void>((resolve) => (sawStart = resolve));
  const startHeld = new Promise<void>((resolve) => (releaseStart = resolve));
  const queryObserved = new Promise<void>((resolve) => (sawQuery = resolve));
  const queryHeld = new Promise<void>((resolve) => (releaseQuery = resolve));
  await page.route(
    '**/execute/*/start',
    async (route) => {
      const response = await route.fetch();
      sawStart();
      await startHeld;
      if (workspaceHost) {
        sawQuery();
        await queryHeld;
      }
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  if (!workspaceHost)
    await page.route(
      '**/execute/runs/*/reply',
      async (route) => {
        if (route.request().postDataJSON().action !== 'selectionQuery') return route.fallback();
        const response = await route.fetch();
        sawQuery();
        await queryHeld;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
  let finished = false;
  const launched = startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  void launched.then(
    () => (finished = true),
    () => (finished = true),
  );
  try {
    await startObserved;
    expect(finished).toBe(false);
    expect(await page.getByRole('checkbox', { name: '行を選択 1', exact: true }).isVisible()).toBe(
      false,
    );
    // The real response is held, so this is not an idle/vacuous wait: a normal
    // visibility assertion would have timed out before we release it.
    await delay(5_200);
    expect(finished).toBe(false);
    releaseStart();
    await queryObserved;
    expect(finished).toBe(false);
    releaseQuery();
    await launched;
    // This non-retrying probe proves the child really rendered, not just that the
    // start response arrived before its debounce and retained query began.
    expect(await page.getByRole('checkbox', { name: '行を選択 1', exact: true }).isVisible()).toBe(
      true,
    );
  } finally {
    releaseStart();
    releaseQuery();
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('reloadSettled covers delayed bootstrap and run recovery that finish after the load event', async ({
  page,
}) => {
  const { base, dialog, reads } = await startedSelection(page, 'SettleRecovery');
  // Immediate, non-retrying probes: auto-waiting assertions would hide the race.
  const ready = () => dialog.locator('button:enabled', { hasText: '続きを読む' }).isVisible();
  const delivered = { bootstrap: 0, run: 0 };
  await page.route(
    (url) => url.pathname === base || url.pathname.startsWith(base + '/execute/runs/'),
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const response = await route.fetch();
      await delay(1_500);
      if (page.isClosed()) return;
      await route.fulfill({ response });
      if (new URL(route.request().url()).pathname === base) delivered.bootstrap++;
      else delivered.run++;
    },
  );
  await settled(page);
  // raw-reload: negative control; the load event precedes the delayed bootstrap.
  await page.reload();
  expect(delivered.bootstrap).toBe(0);
  expect(await ready()).toBe(false);
  await settled(page);
  expect(delivered).toEqual({ bootstrap: 1, run: expect.any(Number) });
  expect(delivered.run).toBeGreaterThan(0);
  expect(await ready()).toBe(true);
  expect(await dialog.getByRole('cell', { name: 'row1' }).isVisible()).toBe(true);

  await reloadSettled(page);
  expect(delivered.bootstrap).toBe(2);
  expect(await ready()).toBe(true);
  expect(await dialog.getByRole('cell', { name: 'row1' }).isVisible()).toBe(true);
  await page.unrouteAll({ behavior: 'wait' });
  expect(reads.count).toBe(1);
});

test('reloadSettled lets a pending debounced query finish instead of racing navigation', async ({
  page,
}) => {
  const { dialog, reads } = await startedSelection(page, 'SettleDebounce');
  await dialog.getByLabel('候補を検索').fill('row2');
  // The 180 ms debounce has not sent the query yet; settling must include it.
  await reloadSettled(page);
  expect(reads.count).toBe(2);
  await expect(dialog.getByLabel('候補を検索')).toHaveValue('row2');
  await expect(dialog.getByRole('cell', { name: 'row2' })).toBeVisible();
  await expect(dialog.getByRole('cell', { name: 'row1' })).toHaveCount(0);
  expect(reads.count).toBe(2);
});

test('chooseFiles waits for a file input that its loading panel keeps disabled', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '取込待機' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const bundle = Buffer.from(await (await page.request.get(base + '/assets/portable')).body());
  const delivered = { assets: 0 };
  await page.route(
    (url) => url.pathname === base + '/assets',
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const response = await route.fetch();
      await delay(1_000);
      if (page.isClosed()) return;
      await route.fulfill({ response });
      delivered.assets++;
    },
  );
  await page.goto('/#/projects/' + project.id);
  await page.getByText('プロジェクトのファイル（画像・フォント・添付）', { exact: true }).click();
  const input = page.getByLabel('可搬パッケージを取り込む');
  // Immediate probe: the inventory is still loading, so the fieldset is disabled.
  expect(await input.isEnabled()).toBe(false);
  page.once('dialog', (dialog) => dialog.accept());
  const transfer = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === base + '/assets/portable/transfers',
  );
  const reloaded = page.waitForEvent('load');
  await chooseFiles(input, { name: 'same.json', mimeType: 'application/json', buffer: bundle });
  expect(delivered.assets).toBe(1);
  expect((await transfer).status()).toBe(201);
  await reloaded;
  await page.unrouteAll({ behavior: 'wait' });
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('pressKey waits for a text input that its loading panel keeps disabled', async ({ page }) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'キー待機' } })
  ).json();
  const base = '/api/projects/' + project.id;
  await page.route(
    (url) => url.pathname === base + '/assets',
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const response = await route.fetch();
      await delay(1_000);
      if (page.isClosed()) return;
      await route.fulfill({ response });
    },
  );
  await page.goto('/#/projects/' + project.id);
  await page.getByText('プロジェクトのファイル（画像・フォント・添付）', { exact: true }).click();
  const input = page.getByLabel('ファイル相対パス', { exact: true });
  // Immediate probe: the inventory is still loading, so the fieldset is disabled and
  // a raw locator press would focus nothing and send the key to the panel's summary.
  expect(await input.isEnabled()).toBe(false);
  await pressKey(input, 'a');
  await expect(input).toHaveValue('a');
  await expect(input).toBeFocused();
  await page.unrouteAll({ behavior: 'wait' });
});
