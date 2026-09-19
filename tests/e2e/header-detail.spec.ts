import { test, expect } from '@playwright/test';
import { headerDetailFixture } from '../fixtures/header-detail';

test('native definitions open header tabs from a list, edit a child and retain parent context', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '見出し明細の検証' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: headerDetailFixture() },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: 'PLAN' },
      })
    ).ok(),
  ).toBe(true);
  for (const code of ['A', 'B']) {
    expect(
      (
        await page.request.post(base + '/execute/PLAN_PROJECT_EDIT/records', {
          data: {
            definitionRevision: 1,
            values: { TENANT: '2026', CODE: code, TITLE: code + 'のプロジェクト' },
          },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(base + '/execute/PLAN_TASK_EDIT/records', {
          data: {
            definitionRevision: 1,
            values: { YEAR: '2026', OWNER: code, SEQ: '1', LABEL: code + 'の作業', COST: '12.34' },
          },
        })
      ).ok(),
    ).toBe(true);
  }
  expect(
    (
      await page.request.post(base + '/execute/PLAN_NOTE_EDIT/records', {
        data: {
          definitionRevision: 1,
          values: { DAY: '2026-09-19', REF: 'A', TEXT: '別の構造のメモ' },
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page
    .getByRole('row')
    .filter({ hasText: 'Aのプロジェクト' })
    .getByRole('button', { name: '詳細を開く', exact: true })
    .click();
  await expect(
    page.getByRole('heading', { name: 'プロジェクトの詳細', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Aの作業', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Bの作業', exact: true })).toHaveCount(0);
  await page.getByRole('tab', { name: 'メモ', exact: true }).click();
  await expect(page.getByRole('cell', { name: '別の構造のメモ', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: '作業', exact: true }).click();
  await page
    .getByRole('tabpanel', { name: '作業', exact: true })
    .getByRole('button', { name: '詳細を開く', exact: true })
    .click();
  await page.getByRole('dialog').getByLabel('作業名', { exact: true }).fill('明細画面から更新');
  await page.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(page.getByRole('cell', { name: '明細画面から更新', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '作業を追加', exact: true }).click();
  await expect(page.getByRole('dialog').getByLabel('所属コード', { exact: true })).toHaveValue('A');
  await page.getByRole('dialog').getByLabel('作業番号', { exact: true }).fill('2');
  await page.getByRole('dialog').getByLabel('作業名', { exact: true }).fill('新しい作業');
  await page.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(page.getByRole('cell', { name: '新しい作業', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({ path: '.scratch/header-detail-desktop.png', fullPage: true });
  await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
  await page.getByRole('button', { name: /プロジェクトの詳細.*PLAN_INQUIRY/ }).click();
  await expect(
    page
      .getByRole('region', { name: '明細定義 1', exact: true })
      .getByLabel('明細キー', { exact: true }),
  ).toHaveValue('YEAR;OWNER;SEQ');
  await page
    .getByRole('region', { name: '明細定義 2', exact: true })
    .getByLabel('明細名', { exact: true })
    .fill('記録');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await page.reload();
  await page.getByRole('button', { name: /プロジェクトの詳細.*PLAN_INQUIRY/ }).click();
  await expect(
    page
      .getByRole('region', { name: '明細定義 2', exact: true })
      .getByLabel('明細名', { exact: true }),
  ).toHaveValue('記録');
  expect(errors).toEqual([]);
});
