import { expect, test } from '@playwright/test';
import { dataFixture, definitionInput } from '../fixtures/legacy/data';
import { chooseFiles, reloadSettled } from './support/settle';

test('imports business data, searches it, inspects nulls, downloads the source and reopens on mobile', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const response = await page.request.post('/api/imports', { data: definitionInput });
  expect(response.status()).toBe(201);
  const { project } = await response.json();
  await page.goto('/#/projects/' + project.id + '/migration');
  await page.getByRole('button', { name: '業務データ', exact: true }).click();
  await expect(page.getByRole('heading', { name: '定義に、実際のデータをつなげる' })).toBeVisible();
  await page.getByRole('button', { name: '移行用JSONを選ぶ' }).click();
  await chooseFiles(page.getByLabel('移行用JSON', { exact: true }), {
    name: 'bad.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{'),
  });
  await page.getByRole('button', { name: '取り込んで照合する' }).click();
  await expect(page.getByRole('alert')).toContainText('JSONファイル');
  const bytes = Buffer.from(JSON.stringify(dataFixture()));
  await chooseFiles(page.getByLabel('移行用JSON', { exact: true }), {
    name: 'department.json',
    mimeType: 'application/json',
    buffer: bytes,
  });
  await page.getByRole('button', { name: '取り込んで照合する' }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await expect(page.getByText('移行時の件数・主キー・全項目の値を照合済み')).toBeVisible();
  const region = page.getByRole('region', { name: '部門のデータ一覧', exact: true });
  await expect(region.getByRole('cell', { name: '総務部', exact: true })).toBeVisible();
  await expect(region.getByRole('cell', { name: 'NULL', exact: true })).toBeVisible();
  await expect(region.getByRole('cell', { name: '空文字', exact: true })).toBeVisible();
  await page.getByLabel('業務データを検索').fill('営業');
  await expect(region.getByRole('cell', { name: '総務部', exact: true })).not.toBeVisible();
  await expect(region.getByRole('cell', { name: '営業部', exact: true })).toBeVisible();
  await page.getByLabel('元の値を表示').check();
  await expect(region.getByRole('cell', { name: '"00002"', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '従業員 AT020 1 件', exact: true }).click();
  await expect(
    page
      .getByRole('region', { name: '従業員のデータ一覧' })
      .getByRole('cell', { name: '"2024-02-29"', exact: true }),
  ).toBeVisible();
  await page.getByText('移行結果・元のデータを確認', { exact: true }).click();
  await expect(page.getByText(/計算用の仮想項目 DTLASTNENGETSU/)).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: '移行用JSONをダウンロード' }).click();
  expect((await download).suggestedFilename()).toBe('xtea-data.json');
  await reloadSettled(page);
  await page.getByRole('button', { name: '業務データ', exact: true }).click();
  await expect(region.getByRole('cell', { name: '総務部', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: '従業員所属部門 AT021 1 件', exact: true }).click();
  await expect(
    page
      .getByRole('region', { name: '従業員所属部門のデータ一覧' })
      .getByRole('cell', { name: '202601', exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
  await page.getByRole('link', { name: 'アプリを実行', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: '有効な実行定義がありません', exact: true }),
  ).toBeVisible();
});
