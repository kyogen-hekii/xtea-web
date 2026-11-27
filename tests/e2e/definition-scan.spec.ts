import { expect, test } from './support/owner-test';

test('draft scan result edits, preview replacement, field lookup, bookmarks and narrow viewport', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('走査の検証');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: 'テーブルを追加' }).click();
  await page.getByRole('link', { name: '画面・ルールを設計' }).click();
  await page.getByRole('button', { name: '一覧を作る' }).click();
  await page.getByLabel('機能名', { exact: true }).fill('検索 İ東京.*');
  const scanner = page.getByRole('region', { name: '編集定義を走査・置換' });
  await scanner.getByLabel('定義走査の検索文字列').fill('東京.*');
  await expect(
    scanner.getByRole('list', { name: '定義走査の結果' }).getByRole('button').first(),
  ).toBeVisible();
  await scanner.getByRole('list', { name: '定義走査の結果' }).getByRole('button').first().click();
  await expect(scanner.getByLabel('走査結果の本文')).toBeFocused();
  await scanner.getByLabel('走査結果の本文').fill('編集済み İ東京.*');
  await expect(page.getByLabel('機能名', { exact: true })).toHaveValue('編集済み İ東京.*');
  await scanner.getByLabel('定義走査の置換文字列').fill('大阪');
  await scanner.getByRole('button', { name: '置換をプレビュー' }).click();
  await expect(scanner.getByRole('list', { name: '定義置換のプレビュー' })).toContainText('大阪');
  await scanner.getByRole('button', { name: 'プレビューした置換を下書きに反映' }).click();
  await expect(page.getByLabel('機能名', { exact: true })).toHaveValue('編集済み İ大阪');
  await scanner.getByText('項目定義を ID・名前で走査').click();
  await expect(
    scanner.getByRole('list', { name: '項目定義の結果' }).getByRole('button').first(),
  ).toBeVisible();
  const bookmarks = page.getByRole('region', { name: 'エディタの全ノードの一時しおり' });
  await bookmarks.getByLabel('しおり対象ノード').selectOption({ index: 1 });
  await bookmarks.getByRole('button', { name: '設定' }).first().click();
  await bookmarks.getByRole('button', { name: 'ジャンプ' }).first().click();
  await page.setViewportSize({ width: 390, height: 844 });
  const overflowing = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('body *')]
      .filter(
        (el) =>
          el.getBoundingClientRect().right > innerWidth + 1 &&
          getComputedStyle(el).position !== 'fixed',
      )
      .slice(0, 15)
      .map((el) => [el.tagName, el.className, Math.round(el.getBoundingClientRect().right)]),
  );
  expect(overflowing).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
