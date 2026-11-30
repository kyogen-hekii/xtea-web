import { resolve } from 'node:path';
import { expect, test } from './support/owner-test';
import { chooseFiles, reloadSettled, settled } from './support/settle';

test('imports both formats, browses related definitions, preserves source and reopens the project', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const name = '取り込み確認 ' + Date.now();
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む', exact: true }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), [
    resolve('tests/fixtures/legacy/mini.xead'),
    resolve('tests/fixtures/legacy/mini.xeaf'),
  ]);
  await page.getByRole('textbox', { name: 'プロジェクト名 必須', exact: true }).fill(name);
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  await page.getByRole('link', { name: '原本を調べる', exact: true }).click();
  await expect(page.getByRole('button', { name: /実行仕様 mini.xeaf/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const detail = page.getByRole('region', { name: '選択した定義' });
  await expect(detail.getByRole('heading', { name: '部門', exact: true })).toBeVisible();
  await expect(detail.getByRole('cell', { name: '005 / —', exact: true })).toBeVisible();
  await detail.getByRole('button', { name: /部門一覧 AF010/ }).click();
  await expect(detail.getByRole('heading', { name: '部門一覧', exact: true })).toBeVisible();
  await expect(detail.getByRole('cell', { name: '検索条件', exact: true })).toBeVisible();
  await detail.getByRole('button', { name: /部門 AT010/ }).click();
  await expect(detail.getByRole('heading', { name: '部門', exact: true })).toBeVisible();
  await detail.getByText('元の属性・未変換の設定を確認', { exact: true }).click();
  await expect(detail.locator('pre')).toContainText('CustomHint');
  await page.getByRole('button', { name: /^スクリプト/ }).click();
  await expect(detail.locator('pre.script-view')).toBeVisible();
  expect(
    await page.evaluate(() => (globalThis as Record<string, unknown>).legacyMustNotRun),
  ).toBeUndefined();
  await page.getByRole('button', { name: '取り込み結果', exact: true }).click();
  await expect(page.getByRole('heading', { name: '取り込み結果', exact: true })).toBeVisible();
  const custom = page.getByRole('row').filter({ hasText: 'CustomHint' });
  await expect(custom.getByRole('cell', { name: 'CustomHint', exact: true })).toBeVisible();
  await expect(custom).toContainText('未確認の拡張');
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: '原本をダウンロード' }).click();
  expect((await download).suggestedFilename()).toBe('mini.xeaf');
  await page.getByRole('button', { name: /基本設計 mini.xead/ }).click();
  await page.getByRole('button', { name: /^テーブル/ }).click();
  await expect(detail.getByRole('cell', { name: 'String', exact: true })).toBeVisible();
  await reloadSettled(page);
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: /実行仕様 mini.xeaf/ })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '取り込み結果', exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.getByRole('button', { name: /^テーブル/ }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  expect(errors).toEqual([]);
});

test('malformed input shows a useful error and leaves the import form available', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む', exact: true }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'broken.xeaf',
    mimeType: 'application/xml',
    buffer: Buffer.from('<System><Table></System>'),
  });
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('XMLの形式が正しくありません');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('button', { name: '取り込む', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'キャンセル' }).click();
  await expect(
    page.getByRole('heading', { name: '仕事のしくみを、ここから。', level: 1 }),
  ).toBeVisible();
});
