import { expect, test } from './support/owner-test';
import { reloadSettled, settled } from './support/settle';

test('creates a model, designs screens, applies it and edits real data through the shared runtime @gate-preflight', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須', exact: true }).fill('自作の記録');
  await page.getByRole('button', { name: '作成する', exact: true }).click();
  await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
  await page.getByLabel('テーブル名', { exact: true }).fill('備品');
  await page.getByRole('button', { name: '項目を追加', exact: true }).click();
  await page.locator('.field-definition').last().locator('summary').click();
  await page.getByLabel('FIELD_2 の項目名', { exact: true }).fill('品名');
  await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
  await page.getByRole('button', { name: '一覧を作る', exact: true }).click();
  await page.getByRole('button', { name: '入力画面を作る', exact: true }).click();
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  // Retained Editor/runtime trees share function labels. Wait for the applied
  // runtime's identity check, rather than latching onto a departing Editor node.
  await expect(page.getByTestId('launch-identity')).toBeVisible();
  await expect(page.locator('.runner-layout')).not.toHaveAttribute('inert', '');
  // The generated XF100 has no DetailFunction: CRUD belongs to the generated XF200.
  await page.getByRole('button', { name: /FUNCTION_2.*XF200/ }).click();
  await page.getByRole('button', { name: '新規登録', exact: true }).click();
  await page.getByLabel('識別子', { exact: true }).fill('PC-01');
  await page.getByLabel('品名', { exact: true }).fill('業務用パソコン');
  await page.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(page.getByRole('cell', { name: '業務用パソコン', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '編集', exact: true }).click();
  await page.getByLabel('品名', { exact: true }).fill('持ち出し用パソコン');
  await page.getByRole('button', { name: '保存する', exact: true }).click();
  await reloadSettled(page);
  await page.getByRole('button', { name: /FUNCTION_2.*XF200/ }).click();
  await settled(page);
  await expect(page.getByRole('cell', { name: '持ち出し用パソコン', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'モデルを設計', exact: true }).click();
  await expect(page.locator('.model-table-name').getByText('備品', { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});
test('modeler, editor and runtime fit a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const response = await page.request.post('/api/projects', { data: { name: 'スマホ幅' } });
  const { project } = await response.json();
  await page.goto('/#/projects/' + project.id);
  await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
  await page.getByRole('button', { name: '一覧を作る', exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
