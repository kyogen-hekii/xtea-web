import { expect, test, type Page } from './support/runtime-test';
import type { ApplicationState } from '@xtea/model';
import { runtimePreloadFixture } from '../fixtures/runtime-preload';
import { chooseFiles, reloadSettled, settled } from './support/settle';
import { readRecords } from './support/read-records';

async function saveDefinition(page: Page, base: string, revision: number) {
  // A click only starts the PUT. Under parallel runtime work its response may
  // still be pending after a toast assertion's normal UI-render deadline.
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith(base + '/application') && response.request().method() === 'PUT',
  );
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  const response = await saved;
  expect(response.ok()).toBe(true);
  const state = (await response.json()) as ApplicationState;
  expect(state.revision).toBe(revision);
  await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
  await settled(page);
  return state;
}

test('E05 C7–C12 menu preload is read-only, diagnostic and deduplicated; launch/child, draft/reload/apply and SKIP_PRELOAD stay compatible', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Runtime preload' } })
  ).json();
  const base = `/api/projects/${project.id}`;
  const f = runtimePreloadFixture();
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
  await page.goto(`/#/projects/${project.id}/run`);
  await settled(page);
  const preload = page.getByTestId('runtime-preload');
  await expect(preload.locator('summary')).toHaveText('定義の事前準備: 3件');
  await preload.locator('summary').click();
  await expect(preload.getByText('ROOT: XF000 準備済み', { exact: true })).toHaveCount(1);
  await expect(preload.getByRole('alert').filter({ hasText: 'MISSING: missing' })).toBeVisible();
  await expect(preload.getByRole('alert').filter({ hasText: 'BAD: failed' })).toBeVisible();
  await expect(preload.getByRole('alert').filter({ hasText: 'FUTURE: unsupported' })).toBeVisible();
  await expect(preload).toContainText('所有者は開発用にすべてのメニュー・機能を利用できます');
  let active = await (await page.request.get(base + '/execute')).json();
  expect(active.session.attributes.PreloadEffect).toBeUndefined();
  expect(
    (await readRecords(page, base + '/execute/LIST/records', { settle: true })).records,
  ).toEqual([]);
  await page.getByLabel('実行メニュー').selectOption('MAIN');
  await page
    .locator('.runner-layout .function-browser > button')
    .filter({ hasText: 'ROOT' })
    .click();
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  await expect(
    page.getByRole('status').filter({ hasText: '処理は正常に完了しました。' }),
  ).toBeVisible();
  await settled(page);
  active = await (await page.request.get(base + '/execute')).json();
  expect(active.session.attributes.PreloadEffect).toBe('first');
  const rows = await readRecords(page, base + '/execute/LIST/records', { settle: true });
  expect(
    rows.records.map((record: { values: Record<string, string> }) => record.values['ROWS.ID']),
  ).toEqual(['first']);
  await reloadSettled(page);
  await expect(preload.locator('summary')).toHaveText('定義の事前準備: 3件');
  expect(
    (await readRecords(page, base + '/execute/LIST/records', { settle: true })).records,
  ).toHaveLength(1);

  // Edit the prepared script via the canonical JSON Editor import, save and reload.
  const next = runtimePreloadFixture('second');
  await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
  await chooseFiles(page.locator('input[type=file][accept=".json"]'), {
    name: 'edited.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(next.definition)),
  });
  await saveDefinition(page, base, 2);
  await reloadSettled(page);
  await expect(page.getByLabel('MAIN FunctionsToBeLoaded')).toHaveValue(
    'ROOT;CHILD;;ROOT;MISSING;BAD;FUTURE',
  );
  const saved = await (await page.request.get(base + '/application')).json();
  expect(saved.revision).toBe(2);
  expect(saved.activeRevision).toBe(1);
  active = await (await page.request.get(base + '/execute')).json();
  expect(active.document.functions[0].scripts[0].text).toContain("'first'");
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await expect(page.getByTestId('launch-identity')).toContainText('有効版 2');
  await page.getByLabel('実行メニュー').selectOption('MAIN');
  await page
    .locator('.runner-layout .function-browser > button')
    .filter({ hasText: 'ROOT' })
    .click();
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  await expect(
    page.getByRole('status').filter({ hasText: '処理は正常に完了しました。' }),
  ).toBeVisible();
  await settled(page);
  expect(
    (await (await page.request.get(base + '/execute')).json()).session.attributes.PreloadEffect,
  ).toBe('second');
  expect(
    (await readRecords(page, base + '/execute/LIST/records', { settle: true })).records,
  ).toHaveLength(2);

  await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
  const skipPreload = page.getByRole('checkbox', {
    name: 'SKIP_PRELOAD（Web定義の事前準備を省略）',
  });
  await skipPreload.check();
  await expect(skipPreload).toBeChecked();
  // Deterministically exercise an in-flight save: the server acknowledges the
  // write, but the browser cannot mark it saved until this response is released.
  let acknowledgeWrite!: () => void;
  let releaseResponse!: () => void;
  const written = new Promise<void>((resolve) => {
    acknowledgeWrite = resolve;
  });
  const heldResponse = new Promise<void>((resolve) => {
    releaseResponse = resolve;
  });
  await page.route('**' + base + '/application', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    const response = await route.fetch();
    acknowledgeWrite();
    await heldResponse;
    await route.fulfill({ response });
  });
  const saving = saveDefinition(page, base, 3);
  try {
    await written;
    await expect(skipPreload).toBeDisabled();
    await expect(page.getByRole('button', { name: '設計を保存', exact: true })).toBeDisabled();
    await expect(page.getByText('設計を保存しました。', { exact: false })).toHaveCount(0);
  } finally {
    releaseResponse();
  }
  const skipped = await saving;
  expect(skipped.activeRevision).toBe(2);
  expect(skipped.definition.documents[0]!.attributes.WebSkipPreload).toBe('T');
  await page.unroute('**' + base + '/application');
  await reloadSettled(page);
  await expect(skipPreload).toBeChecked();
  const reloaded = await (await page.request.get(base + '/application')).json();
  expect(reloaded.revision).toBe(3);
  expect(reloaded.activeRevision).toBe(2);
  expect(reloaded.definition.documents[0].attributes.WebSkipPreload).toBe('T');
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await expect(preload.locator('summary')).toHaveText('定義の事前準備: SKIP_PRELOAD');
  // Skipping does not discard references, nor prevent ordinary launches.
  await settled(page);
  active = await (await page.request.get(base + '/execute')).json();
  expect(active.preload).toMatchObject({ skipped: true, prepared: [], diagnostics: [] });
  expect(active.preload.requested).toEqual(['ROOT', 'CHILD', 'MISSING', 'BAD', 'FUTURE', 'LIST']);
  await page.getByLabel('実行メニュー').selectOption('OTHER');
  await page
    .locator('.runner-layout .function-browser > button')
    .filter({ hasText: 'CHILD' })
    .click();
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  await expect(
    page.getByRole('status').filter({ hasText: '処理は正常に完了しました。' }),
  ).toBeVisible();
  await settled(page);
});
