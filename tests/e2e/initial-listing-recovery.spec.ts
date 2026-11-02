import { test, expect } from './support/runtime-test';
import { initialListingFixture } from '../fixtures/initial-listing';
import { startAndSettle } from './support/settle';

test('held unresolved USER_ATTRIBUTE default remains visible and recovers from manual input', async ({
  page,
}) => {
  const f = initialListingFixture('BrowserRecovery', 3);
  // The authenticated owner supplies its ID (R26) but has no Name, so Name stays unresolved.
  f.selection.filters[0]!.options = 'SCAN,VALUE(USER_ATTRIBUTE:Name)';
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '条件復旧' } })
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
  const dialog = page.getByRole('dialog', { name: f.selection.name });
  await expect(dialog.getByText(/利用者属性が初期化されていません: Name/)).toBeVisible();
  await expect(dialog.getByText('検索を押すまで一覧は読み込みません。')).toBeVisible();
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await expect(dialog.getByText(/利用者属性が初期化されていません: Name/)).toBeVisible();
  await dialog.getByRole('textbox', { name: '検索条件 対象名' }).fill('row2');
  await expect(dialog.getByRole('cell', { name: 'row2' })).toBeVisible();
  await expect(dialog.getByRole('cell', { name: 'row1' })).toHaveCount(0);
});
