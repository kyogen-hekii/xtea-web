import { expect, test } from '@playwright/test';

test('sample: create, reject referenced deletion, edit, reload, inspect definition and search', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await page.getByRole('button', { name: 'サンプルを試す', exact: true }).click();
  await expect(page.getByRole('heading', { name: '部門管理サンプル', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: '本社を削除', exact: true }).click();
  await page.getByRole('button', { name: '削除する', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('下位部門があるため削除できません');
  await page.getByRole('button', { name: 'キャンセル' }).click();
  await page.getByRole('button', { name: '部門を追加' }).click();
  await page.getByLabel('部門コード', { exact: false }).fill('OPS');
  await page.getByLabel('部門名', { exact: false }).fill('業務管理部');
  await page.getByLabel('上位部門', { exact: false }).selectOption('HQ');
  await page.getByRole('button', { name: '保存する' }).click();
  await expect(page.getByRole('status').filter({ hasText: '部門を保存しました。' })).toBeVisible();
  await page.getByRole('button', { name: '業務管理部を編集' }).click();
  await page.getByLabel('部門名', { exact: false }).fill('業務推進部');
  await page.getByRole('button', { name: '保存する' }).click();
  await expect(page.getByRole('button', { name: '業務推進部を編集' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: '業務推進部を編集' })).toBeVisible();
  await page.getByRole('link', { name: 'データ定義を見る' }).click();
  await expect(page.getByRole('heading', { name: '部門のデータ定義' })).toBeVisible();
  await expect(page.getByRole('cell', { name: '主キー', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'データを操作' }).click();
  await page.getByRole('textbox', { name: '部門を検索' }).fill('業務推進');
  await expect(page.getByRole('button', { name: '営業部を編集' })).toHaveCount(0);
  await page.getByRole('button', { name: '業務推進部を削除' }).click();
  await page.getByRole('button', { name: '削除する', exact: true }).click();
  await expect(page.getByText('検索に一致する部門はありません。')).toBeVisible();
  expect(errors).toEqual([]);
});

test('new blank project persists and can be opened from the project list', async ({ page }) => {
  const name = '自分の業務 ' + Date.now();
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須', exact: true }).fill(name);
  await page.getByRole('button', { name: '作成する', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'プロジェクトを保存しました' })).toBeVisible();
  await page.getByRole('link', { name: 'プロジェクト一覧' }).click();
  await page.getByRole('textbox', { name: 'プロジェクトを検索' }).fill(name);
  await page
    .getByRole('link')
    .filter({ has: page.getByRole('heading', { name }) })
    .click();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
});

test('home and workspace stay usable on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'サンプルを試す', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.getByRole('button', { name: 'サンプルを試す', exact: true }).click();
  await expect(page.getByRole('button', { name: '部門を追加' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});
