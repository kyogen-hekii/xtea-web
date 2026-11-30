import { expect, test } from './support/owner-test';
import { fieldEditorSummaries } from './support/modeler-fields';
import { chooseFiles } from './support/settle';

async function query(page: import('@playwright/test').Page, value: string) {
  await page.getByLabel('設計本文を検索（読取のみ）').fill(value);
}
async function firstResult(page: import('@playwright/test').Page, text: string) {
  await page
    .getByRole('list', { name: '設計本文の検索結果' })
    .getByRole('button')
    .filter({ hasText: text })
    .first()
    .click();
}

test('new design-only model: search live unsaved multiline text and navigate to the editor without applying DB', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('設計本文検索');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: '設計モデルを追加' }).click();
  await page.getByRole('button', { name: 'システム定義' }).click();
  await page.getByLabel('システムの説明').fill('東京\n東京 と 未保存');
  await page.getByRole('button', { name: '用語を追加' }).click();
  await page.getByLabel('用語のタイトル').fill('東京の用語');
  await page.getByRole('button', { name: '閉じる' }).click();
  await query(page, '東京');
  await expect(page.getByRole('status').filter({ hasText: '3 件の一致' })).toBeVisible();
  await firstResult(page, 'description');
  await expect(page.getByLabel('システムの説明')).toBeFocused();
  expect(
    await page
      .getByLabel('システムの説明')
      .evaluate((node) => (node as HTMLTextAreaElement).selectionStart),
  ).toBe(0);
  await expect(page.getByLabel('システムの説明')).toHaveValue('東京\n東京 と 未保存');
  await page.getByRole('button', { name: '閉じる' }).click();
  await firstResult(page, '用語 東京の用語');
  await expect(page.getByLabel('用語のタイトル')).toBeFocused();
  await page.getByRole('button', { name: '閉じる' }).click();
  await query(page, '東京\n東京');
  await expect(page.getByRole('status').filter({ hasText: '1 件の一致' })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await query(page, '存在しない');
  await expect(page.getByText('一致なし（検索対象外の内容は含みません）')).toBeVisible();
  await query(page, '');
  await expect(page.getByRole('list', { name: '設計本文の検索結果' })).toHaveCount(0);
  await page.getByRole('button', { name: '共有データタイプ' }).click();
  await page.getByRole('button', { name: 'データタイプを追加' }).click();
  await page.getByLabel('データタイプ名').fill('東京の共有型');
  await page.getByRole('button', { name: '影響を確認' }).click();
  await page.getByRole('button', { name: '変更を確定' }).click();
  await page.getByRole('button', { name: '閉じる' }).click();
  await query(page, '共有型');
  await firstResult(page, '共有データタイプ');
  await expect(page.getByLabel('データタイプ名')).toBeFocused();
  await expect(page.getByLabel('データタイプ名')).toHaveValue('東京の共有型');
  await page.getByRole('button', { name: '閉じる' }).click();
  await expect(page.getByRole('button', { name: '実行に適用' })).toBeDisabled();
});

test('expanding Unicode folds select original UTF-16 spans in the live editor', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('Unicode検索');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: '設計モデルを追加' }).click();
  await page.getByRole('button', { name: 'システム定義' }).click();
  const description = page.getByLabel('システムの説明');
  await description.fill('İ東京 i\u0307東京');
  await page.getByRole('button', { name: '閉じる' }).click();

  async function selected(start: number, end: number, text: string) {
    await expect(description).toBeFocused();
    await expect
      .poll(() =>
        description.evaluate((node) => {
          const input = node as HTMLTextAreaElement;
          return [
            input.selectionStart,
            input.selectionEnd,
            input.value.slice(input.selectionStart, input.selectionEnd),
          ];
        }),
      )
      .toEqual([start, end, text]);
    await expect(description).toHaveValue('İ東京 i\u0307東京');
    await page.getByRole('button', { name: '閉じる' }).click();
  }
  await query(page, '東京');
  await firstResult(page, 'description');
  await selected(1, 3, '東京');
  await query(page, 'İ');
  await expect(page.getByRole('status').filter({ hasText: '2 件の一致' })).toBeVisible();
  await firstResult(page, 'description');
  await selected(0, 1, 'İ');
  await page.getByRole('list', { name: '設計本文の検索結果' }).getByRole('button').last().click();
  await selected(4, 6, 'i\u0307');
  await query(page, 'i\u0307');
  await firstResult(page, 'description');
  await selected(0, 1, 'İ');
});

test('imported design searches projected text but not unprojected source attributes', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'search.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(
      '<?xml version="1.0" encoding="UTF-8"?><System Name="検索取込" Descriptions="取込の説明#EOL#日本語" Unprojected="秘密のXML"><Terms ID="1" SortKey="0010" Header="取込の用語" Descriptions="取込の説明"/></System>',
    ),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('検索の取込');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await query(page, '取込の説明');
  await expect(page.getByRole('status').filter({ hasText: '2 件の一致' })).toBeVisible();
  await firstResult(page, '用語 取込の用語');
  await expect(page.getByLabel('用語の説明')).toBeFocused();
  await expect(page.getByLabel('用語の説明')).toHaveValue('取込の説明');
  await page.getByRole('button', { name: '閉じる' }).click();
  await query(page, '秘密のXML');
  await expect(page.getByText('一致なし（検索対象外の内容は含みません）')).toBeVisible();
});

test('table/field results navigate by ID across duplicate names, reorder and deletion', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('項目の検索');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: 'テーブルを追加' }).click();
  await page.getByLabel('テーブル名').fill('同名 検索');
  await page.getByRole('button', { name: '項目を追加' }).click();
  await fieldEditorSummaries(page).last().click();
  await page.getByLabel('FIELD_2 の項目名').fill('検索して移動');
  await page.getByRole('button', { name: '項目を追加' }).click();
  await fieldEditorSummaries(page).last().click();
  await page.getByLabel('FIELD_3 の項目名').fill('検索して移動');
  await query(page, '検索して移動');
  await expect(page.getByRole('status').filter({ hasText: '2 件の一致' })).toBeVisible();
  await page.getByRole('button', { name: 'FIELD_3 を上へ移動' }).click();
  await firstResult(page, '(FIELD_3)');
  await expect(page.getByLabel('FIELD_3 の項目名')).toBeFocused();
  await expect(page.getByLabel('FIELD_2 の項目名')).not.toBeFocused();
  await page.getByLabel('FIELD_3 の項目名').fill('名前を変更');
  await expect(page.getByRole('status').filter({ hasText: '1 件の一致' })).toBeVisible();
  await page
    .locator('.field-definition')
    .filter({ has: page.getByLabel('FIELD_2 の項目名') })
    .getByRole('button', { name: '項目を削除' })
    .click();
  await expect(page.getByRole('status').filter({ hasText: '一致なし' })).toBeVisible();
});
