import { test, expect } from './support/runtime-test';
import { isRetainedQuery } from './retained-query';
import { initialListingFixture } from '../fixtures/initial-listing';
import { reloadSettled } from './support/settle';

test('held and direct XF100 read blocks preserve rows on reload; confirmation and decline do not reread', async ({
  page,
}) => {
  const f = initialListingFixture('BrowserReadBlocks', 3);
  f.selection.attributes.InitialReadCount = '1';
  f.observer.attributes.InitialReadCount = '1';
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '読取ブロック' } })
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
  let reads = 0;
  page.on('request', (request) => {
    if (isRetainedQuery(request)) reads++;
  });
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: f.selection.name });
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await expect(dialog.getByRole('cell', { name: 'row1' })).toBeVisible();
  expect(reads).toBe(1);
  await reloadSettled(page);
  dialog = page.getByRole('dialog', { name: f.selection.name });
  await expect(dialog.getByRole('cell', { name: 'row1' })).toBeVisible();
  expect(reads).toBe(1);
  page.once('dialog', (prompt) => void prompt.accept());
  await dialog.getByRole('button', { name: '続きを読む' }).click();
  await expect(dialog.getByRole('cell', { name: 'row2' })).toBeVisible();
  expect(reads).toBe(2);
  page.once('dialog', (prompt) => void prompt.dismiss());
  await dialog.getByRole('button', { name: '続きを読む' }).click();
  await expect(dialog.getByRole('button', { name: '続きを読む' })).toHaveCount(0);
  await expect(dialog.getByRole('cell', { name: 'row1' })).toBeVisible();
  await expect(dialog.getByRole('cell', { name: 'row3' })).toHaveCount(0);
  await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await page.getByRole('button', { name: new RegExp(f.observer.id) }).click();
  const direct = page.getByRole('dialog', { name: f.observer.name });
  await direct.getByRole('button', { name: '検索', exact: true }).click();
  await expect(direct.getByRole('button', { name: '続きを読む' })).toBeVisible();
  page.once('dialog', (prompt) => void prompt.accept());
  await direct.getByRole('button', { name: '続きを読む' }).click();
  await expect(direct.getByRole('cell', { name: 'row2' })).toBeVisible();
  page.once('dialog', (prompt) => void prompt.accept());
  await direct.getByRole('button', { name: '続きを読む' }).click();
  await expect(direct.getByRole('cell', { name: 'row3' })).toBeVisible();
  await expect(direct.getByRole('button', { name: '次へ' })).toBeDisabled();
});

test('editor stages and persists all three XF100 listing options', async ({ page }) => {
  const f = initialListingFixture('BrowserListingEditor');
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '設定' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/editor');
  await page.getByRole('button', { name: new RegExp(f.selection.id) }).click();
  await page.getByLabel('起動時に一覧表示する', { exact: true }).check();
  await page.getByLabel('初期検索件数').fill('2');
  await page.getByLabel('１行だけなら明細処理実行').check();
  expect((await (await page.request.get(base + '/application')).json()).revision).toBe(1);
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await reloadSettled(page);
  await page.getByRole('button', { name: new RegExp(f.selection.id) }).click();
  await expect(page.getByLabel('起動時に一覧表示する', { exact: true })).toBeChecked();
  await expect(page.getByLabel('初期検索件数')).toHaveValue('2');
  await expect(page.getByLabel('１行だけなら明細処理実行')).toBeChecked();
});
