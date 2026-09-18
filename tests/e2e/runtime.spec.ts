import { expect, test } from '@playwright/test';
import { dataFixture, definitionInput, encodeData } from '../fixtures/legacy/data';

async function createProject(request: import('@playwright/test').APIRequestContext) {
  const { project } = await (await request.post('/api/imports', { data: definitionInput })).json();
  expect(
    (
      await request.post(`/api/projects/${project.id}/legacy-data`, {
        data: encodeData(dataFixture()),
      })
    ).status(),
  ).toBe(201);
  return project.id as string;
}
test('department workspace completes create, reference selection, copy, edit, delete guards and mobile navigation', async ({
  page,
}) => {
  const id = await createProject(page.request);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/#/projects/' + id);
  await expect(page.getByRole('heading', { name: '部門管理', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '部門を追加', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('部門コード', { exact: false }).fill('WEB');
  await dialog.getByLabel('部門名', { exact: false }).fill('Web管理部');
  await dialog.getByRole('button', { name: '管理者を選ぶ', exact: true }).click();
  await dialog.getByLabel('従業員を検索').fill('テスト');
  await dialog.getByRole('button', { name: 'テスト担当 00001', exact: true }).click();
  await dialog.getByLabel('摘要', { exact: false }).fill('テストの記録');
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await page.getByRole('button', { name: 'WEB の詳細', exact: true }).click();
  await expect(dialog.getByText('テストの記録', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '編集する' }).click();
  await expect(dialog.getByLabel('部門コード', { exact: false })).toBeDisabled();
  await dialog.getByLabel('部門名', { exact: false }).fill('Web推進部');
  await dialog.getByRole('button', { name: '保存する' }).click();
  await page.getByRole('button', { name: 'WEB の詳細', exact: true }).click();
  await dialog.getByRole('button', { name: '複製して追加' }).click();
  await expect(dialog.getByLabel('部門コード', { exact: false })).toHaveValue('');
  await expect(dialog.getByLabel('部門名', { exact: false })).toHaveValue('Web推進部');
  await dialog.getByRole('button', { name: 'キャンセル' }).click();
  await page.getByRole('button', { name: '00001 の詳細', exact: true }).click();
  await expect(dialog.getByRole('button', { name: '営業部', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '削除', exact: true }).click();
  await dialog.getByRole('button', { name: '削除する', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('上位部門として');
  await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
  await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByLabel('部門名で検索').fill('Web推進');
  await expect(
    page.getByRole('region', { name: '部門一覧', exact: true }).getByRole('row'),
  ).toHaveCount(2);
  await page.getByRole('button', { name: 'WEB の詳細', exact: true }).click();
  await dialog.getByRole('button', { name: '削除', exact: true }).click();
  await dialog.getByRole('button', { name: '削除する', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole('button', { name: 'WEB の詳細' })).not.toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: '部門管理', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: '00002 の詳細', exact: true }).click();
  await expect(dialog.getByText('テスト担当', { exact: false }).first()).toBeVisible();
  expect(errors).toEqual([]);
});
test('stale editor preserves its draft and can explicitly reload the latest record', async ({
  page,
}) => {
  const id = await createProject(page.request);
  const path = `/api/projects/${id}/runtime/departments/00001`;
  await page.goto('/#/projects/' + id);
  await page.getByRole('button', { name: '00001 の詳細', exact: true }).click();
  await page.getByRole('button', { name: '編集する' }).click();
  const input = page.getByRole('dialog').getByLabel('部門名', { exact: false });
  await input.fill('自分の入力');
  const { record } = await (await page.request.get(path)).json();
  expect(
    (
      await page.request.put(path, {
        data: {
          revision: record.revision,
          values: {
            CDBUMON: '00001',
            TXBUMON: '別画面の更新',
            NRKANRISYA: '00001',
            TXTEKIYO: null,
          },
        },
      })
    ).status(),
  ).toBe(200);
  await page.getByRole('button', { name: '保存する' }).click();
  await expect(page.getByRole('alert')).toContainText('別の画面');
  await expect(input).toHaveValue('自分の入力');
  await page.getByRole('button', { name: '入力を破棄して最新を読み直す' }).click();
  await expect(input).toHaveValue('別画面の更新');
});
