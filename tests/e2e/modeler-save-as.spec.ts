import { expect, test } from './support/owner-test';

const copyButton = '設計を別名保存';
test('save an unsaved design under a new project name and reopen independently', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByLabel('プロジェクト名 必須').fill('Source project');
  await page.getByRole('button', { name: '作成する' }).click();
  await expect(page.getByRole('heading', { name: 'Source project', exact: true })).toBeVisible();
  const source = page.url();
  await page.getByRole('button', { name: '設計モデルを追加' }).click();
  await page.getByRole('button', { name: 'システム定義', exact: true }).click();
  await page.getByLabel('システムの説明').fill('Only in the draft');
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: copyButton, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: copyButton });
  await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: copyButton, exact: true }).click();
  await dialog.getByLabel('別名保存先のプロジェクト名').fill('Copy of the design');
  await dialog.getByRole('button', { name: '別名で保存する' }).click();
  const link = page.getByRole('link', { name: 'Copy of the design を開く（新しいタブ）' });
  await expect(link).toBeVisible();
  const copyURL = new URL((await link.getAttribute('href'))!, source).href;
  expect(copyURL).not.toBe(source);
  const [copy] = await Promise.all([page.context().waitForEvent('page'), link.click()]);
  await expect(copy).toHaveURL(copyURL);
  await expect(page).toHaveURL(source);
  await copy.getByRole('button', { name: 'システム定義', exact: true }).click();
  await expect(copy.getByLabel('システムの説明')).toHaveValue('Only in the draft');
  await copy.close();
  await page.getByRole('button', { name: 'システム定義', exact: true }).click();
  await expect(page.getByLabel('システムの説明')).toHaveValue('Only in the draft');
});
