import { expect, test } from '@playwright/test';
import { executionFixture } from '../fixtures/execution';

test('launcher resumes nested dialogs after reload, keeps invalid input and commits the result once', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '対話処理の検証' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const fixture = executionFixture('BrowserFlow');
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: fixture.definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: fixture.document.id },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  await page
    .getByRole('dialog', { name: '処理の選択' })
    .getByRole('button', { name: '入力へ進む' })
    .click();
  let dialog = page.getByRole('dialog', { name: '更新内容' });
  await expect(dialog.getByLabel('説明', { exact: true })).toHaveValue('引き継いだ説明');
  await dialog.getByLabel('数量', { exact: true }).fill('不正');
  await dialog.getByRole('button', { name: '確定', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('数量');
  await expect(dialog.getByLabel('数量', { exact: true })).toHaveValue('不正');
  await page.reload();
  dialog = page.getByRole('dialog', { name: '更新内容' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('数量', { exact: true }).fill('7');
  await dialog.getByLabel('説明', { exact: true }).fill('入力待ちから再開した内容');
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({ path: '.scratch/execution-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: '.scratch/execution-mobile.png', fullPage: true });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
  await dialog.getByRole('button', { name: '確定', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('対話処理が完了しました');
  const result = await (await page.request.get(base + '/execute/BrowserFlow_List/records')).json();
  expect(result.total).toBe(1);
  expect(result.records[0].values).toMatchObject({
    'BrowserFlow_Rows.COUNT': '7',
    'BrowserFlow_Rows.NOTE': '入力待ちから再開した内容',
  });
  const active = await (await page.request.get(base + '/execute')).json();
  expect(active.session.attributes.Runs).toBe('1');
  expect(errors).toEqual([]);
});

test('cancelling a launcher dialog leaves its provisional records unpublished', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '対話の取消' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const fixture = executionFixture('CancelFlow');
  await page.request.put(base + '/application', {
    data: { revision: 0, definition: fixture.definition },
  });
  await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: fixture.document.id },
  });
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  await page
    .getByRole('dialog', { name: '処理の選択' })
    .getByRole('button', { name: 'キャンセル', exact: true })
    .click();
  await expect(page.getByRole('alert')).toContainText('登録を取り消しました');
  expect(
    (await (await page.request.get(base + '/execute/CancelFlow_List/records')).json()).total,
  ).toBe(0);
});
