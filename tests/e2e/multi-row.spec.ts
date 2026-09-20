import { test, expect } from '@playwright/test';
import { multiRowFixture } from '../fixtures/multi-row';

test('an imported list returns selected rows across pages and resumes its caller after reload', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '一覧の複数選択' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const f = multiRowFixture('BrowserRows', 65);
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: f.document.id },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: '複数の行を選択' });
  await expect(dialog.getByRole('checkbox', { name: '行を選択 1', exact: true })).toBeVisible();
  await page.reload();
  dialog = page.getByRole('dialog', { name: '複数の行を選択' });
  await dialog.getByRole('checkbox', { name: '行を選択 1', exact: true }).check();
  await dialog.getByRole('button', { name: '次へ', exact: true }).click();
  await dialog.getByRole('checkbox', { name: '行を選択 52', exact: true }).check();
  await expect(dialog.getByText('2件を選択', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: '.scratch/multi-row-mobile.png', fullPage: true });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
  await dialog.getByRole('button', { name: '選択した行を返信', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('1、52');
  expect(errors).toEqual([]);
});

test('without a return target the confirmed row set survives a reload until the list closes', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '複数返信後も一覧を保持' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const f = multiRowFixture('HeldRows', 3, 'none');
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: f.document.id },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: '複数の行を選択' });
  await dialog.getByRole('checkbox', { name: '行を選択 1', exact: true }).check();
  await dialog.getByRole('checkbox', { name: '行を選択 3', exact: true }).check();
  await dialog.getByRole('button', { name: '選択した行を返信', exact: true }).click();
  await expect(dialog.getByRole('status').filter({ hasText: '選択内容を確定' })).toBeVisible();
  await page.reload();
  dialog = page.getByRole('dialog', { name: '複数の行を選択' });
  await expect(dialog.getByRole('checkbox', { name: '行を選択 1', exact: true })).toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: '行を選択 3', exact: true })).toBeChecked();
  await dialog.getByRole('checkbox', { name: '行を選択 3', exact: true }).uncheck();
  // Closing returns the last confirmed set, not unsubmitted checkbox changes.
  await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('1、3');
});
