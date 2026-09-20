import { test, expect } from '@playwright/test';
import { checkListFixture } from '../fixtures/check-list';

test('checklist restores initial choices after reload, keeps filtered choices and saves once', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '複数選択の検証' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const f = checkListFixture('BrowserChecks');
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
  let dialog = page.getByRole('dialog', { name: '対象をまとめて選択' });
  await expect(dialog.getByRole('checkbox', { name: '営業', exact: true })).toBeChecked();
  await page.reload();
  dialog = page.getByRole('dialog', { name: '対象をまとめて選択' });
  await expect(dialog.getByRole('checkbox', { name: '製造', exact: true })).toBeChecked();
  await dialog.getByRole('checkbox', { name: '営業', exact: true }).uncheck();
  await dialog.getByRole('checkbox', { name: '設計', exact: true }).focus();
  await page.keyboard.press('Space');
  await dialog.getByLabel('候補を絞り込む').fill('製造');
  await expect(dialog.getByRole('status')).toContainText('2件を選択');
  await expect(dialog.getByRole('checkbox')).toHaveCount(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: '.scratch/check-list-mobile.png', fullPage: true });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
  await dialog.getByRole('button', { name: '選択を確定', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('2件を保存しました');
  const records = await (
    await page.request.get(base + '/execute/BrowserChecks_List/records')
  ).json();
  expect(records.total).toBe(2);
  expect(
    records.records
      .map((r: { values: Record<string, unknown> }) => r.values['BrowserChecks_Rows.NOTE'])
      .sort(),
  ).toEqual(['B', 'C']);
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  await page
    .getByRole('dialog', { name: '対象をまとめて選択' })
    .getByRole('button', { name: 'キャンセル', exact: true })
    .click();
  await expect(page.getByRole('status')).toContainText('選択を取り消しました');
  expect(
    (await (await page.request.get(base + '/execute/BrowserChecks_List/records')).json()).total,
  ).toBe(2);
  expect(errors).toEqual([]);
});
