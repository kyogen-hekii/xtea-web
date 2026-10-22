import { expect, test } from './support/runtime-test';
import { runtimePreloadFixture } from '../fixtures/runtime-preload';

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
  const preload = page.getByTestId('runtime-preload');
  await expect(preload.locator('summary')).toHaveText('定義の事前準備: 3件');
  await preload.locator('summary').click();
  await expect(preload.getByText('ROOT: XF000 準備済み', { exact: true })).toHaveCount(1);
  await expect(preload.getByRole('alert').filter({ hasText: 'MISSING: missing' })).toBeVisible();
  await expect(preload.getByRole('alert').filter({ hasText: 'BAD: failed' })).toBeVisible();
  await expect(preload.getByRole('alert').filter({ hasText: 'FUTURE: unsupported' })).toBeVisible();
  await expect(preload).toContainText('メニュー権限は未対応');
  let active = await (await page.request.get(base + '/execute')).json();
  expect(active.session.attributes.PreloadEffect).toBeUndefined();
  expect((await (await page.request.get(base + '/execute/LIST/records')).json()).records).toEqual(
    [],
  );
  await page.getByLabel('実行メニュー').selectOption('MAIN');
  await page
    .locator('.runner-layout .function-browser > button')
    .filter({ hasText: 'ROOT' })
    .click();
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  await expect(
    page.getByRole('status').filter({ hasText: '処理は正常に完了しました。' }),
  ).toBeVisible();
  active = await (await page.request.get(base + '/execute')).json();
  expect(active.session.attributes.PreloadEffect).toBe('first');
  const rows = await (await page.request.get(base + '/execute/LIST/records')).json();
  expect(
    rows.records.map((record: { values: Record<string, string> }) => record.values['ROWS.ID']),
  ).toEqual(['first']);
  await page.reload();
  await expect(preload.locator('summary')).toHaveText('定義の事前準備: 3件');
  expect(
    (await (await page.request.get(base + '/execute/LIST/records')).json()).records,
  ).toHaveLength(1);

  // Edit the prepared script via the canonical JSON Editor import, save and reload.
  const next = runtimePreloadFixture('second');
  await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
  await page.locator('input[type=file][accept=".json"]').setInputFiles({
    name: 'edited.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(next.definition)),
  });
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
  await page.reload();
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
  expect(
    (await (await page.request.get(base + '/execute')).json()).session.attributes.PreloadEffect,
  ).toBe('second');
  expect(
    (await (await page.request.get(base + '/execute/LIST/records')).json()).records,
  ).toHaveLength(2);

  await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
  await page.getByRole('checkbox', { name: 'SKIP_PRELOAD（Web定義の事前準備を省略）' }).check();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole('checkbox', { name: 'SKIP_PRELOAD（Web定義の事前準備を省略）' }),
  ).toBeChecked();
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await expect(preload.locator('summary')).toHaveText('定義の事前準備: SKIP_PRELOAD');
  // Skipping does not discard references, nor prevent ordinary launches.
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
});
