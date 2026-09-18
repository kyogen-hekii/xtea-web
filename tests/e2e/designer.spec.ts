import { expect, test } from '@playwright/test';
import { dataFixture, definitionInput, encodeData } from '../fixtures/legacy/data';

test('designs a screen, previews real records, saves, runs the same layout and restores the original', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/imports', { data: definitionInput })
  ).json();
  await page.request.post(`/api/projects/${project.id}/legacy-data`, {
    data: encodeData(dataFixture()),
  });
  await page.goto(`/#/projects/${project.id}`);
  await page.getByRole('link', { name: '画面をつくる', exact: true }).click();
  const preview = page.getByRole('region', { name: '部門一覧', exact: true });
  await expect(preview.getByRole('cell', { name: '総務部', exact: true })).toBeVisible();
  await page.getByLabel('画面名', { exact: true }).fill('チーム一覧');
  await page.getByLabel('AT010.TXBUMON の見出し', { exact: true }).fill('チーム名');
  await page.getByLabel('AT010.NRKANRISYA を表示', { exact: true }).uncheck();
  await page.getByLabel('AT010.CDBUMON を表示', { exact: true }).check();
  await page.getByRole('button', { name: 'AT010.CDBUMON を上へ', exact: true }).click();
  await page.getByRole('button', { name: 'AT010.CDBUMON を上へ', exact: true }).click();
  await page.getByRole('button', { name: 'AT010.CDBUMON を上へ', exact: true }).click();
  await page.getByLabel('順序', { exact: true }).selectOption('desc');
  await expect(preview.getByRole('columnheader').first()).toHaveText('部門コード');
  await expect(preview.getByRole('columnheader', { name: 'チーム名', exact: true })).toBeVisible();
  await expect(preview.getByRole('row').nth(1).getByRole('cell').first()).toHaveText('00002');
  const unsaved = await (await page.request.get(`/api/projects/${project.id}/runtime`)).json();
  expect(unsaved.definition.title).toBe('部門管理');
  await page.getByRole('button', { name: 'スマホ幅でプレビュー' }).click();
  await page.getByRole('button', { name: '画面を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('画面を保存しました');
  await page.getByRole('link', { name: '業務画面を見る', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'チーム一覧', exact: true })).toBeVisible();
  await expect(
    page.getByRole('region', { name: '部門一覧', exact: true }).getByRole('columnheader').first(),
  ).toContainText('部門コード');
  await expect(
    page.getByRole('region', { name: '部門一覧', exact: true }).getByRole('row').nth(1),
  ).toContainText('00002');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'チーム一覧', exact: true })).toBeVisible();
  await page.getByRole('link', { name: '画面をつくる', exact: true }).click();
  await expect(page.getByLabel('画面名', { exact: true })).toHaveValue('チーム一覧');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: '元の定義の表示に戻す' }).click();
  await page.getByRole('button', { name: '画面を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('画面を保存しました');
  await page.getByRole('link', { name: '業務を使う', exact: true }).click();
  await expect(page.getByRole('heading', { name: '部門管理', exact: true })).toBeVisible();
});

test('keeps a conflicting design draft until the user explicitly reloads', async ({ page }) => {
  const { project } = await (
    await page.request.post('/api/imports', { data: definitionInput })
  ).json();
  await page.request.post(`/api/projects/${project.id}/legacy-data`, {
    data: encodeData(dataFixture()),
  });
  await page.goto(`/#/projects/${project.id}/designer`);
  await page.getByLabel('画面名', { exact: true }).fill('自分の設定');
  const { layout } = await (
    await page.request.get(`/api/projects/${project.id}/runtime/layout`)
  ).json();
  await page.request.put(`/api/projects/${project.id}/runtime/layout`, {
    data: { ...layout, title: '別画面の設定' },
  });
  await page.getByRole('button', { name: '画面を保存', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('別の画面');
  await expect(page.getByLabel('画面名', { exact: true })).toHaveValue('自分の設定');
  await page.getByRole('button', { name: '変更を破棄して最新設定を読み直す' }).click();
  await expect(page.getByLabel('画面名', { exact: true })).toHaveValue('別画面の設定');
});
