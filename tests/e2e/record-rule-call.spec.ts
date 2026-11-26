import { recordSeedHeaders } from './support/record-seed';
import { test, expect } from './support/runtime-test';
import { recordRuleCallFixture } from '../fixtures/record-rule-call';
import { reloadHeld, settled } from './support/settle';
import { readRecords } from './support/read-records';

test('a form rule waits for input and a child screen, survives reload and resumes the parent once', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const f = recordRuleCallFixture('BrowserRules');
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '単票ルールの子呼出' } })
  ).json();
  const base = '/api/projects/' + project.id;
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
  expect(
    (
      await page.request.post(base + '/execute/' + f.form.id + '/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 1,
          values: { ID: 'A', LABEL: '保存前', AMOUNT: '999999999999999999.99' },
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '編集', exact: true }).click();
  const input = page.getByRole('dialog', { name: '親ルールからの入力', exact: true });
  await input.getByLabel('確認用の名前', { exact: true }).fill('ブラウザーの回答');
  await input.getByRole('button', { name: '確定', exact: true }).click();
  await settled(page);
  const child = page.getByRole('dialog', { name: '子の処理記録', exact: true });
  await expect(child).toBeVisible();
  // Hold the recovery response to expose the gap between rendering a suspended
  // dialog and receiving its current state. Editing in that gap lost the first field.
  let resumeRecovery!: () => void;
  const recoveryGate = new Promise<void>((resolve) => {
    resumeRecovery = resolve;
  });
  const recoveryUrl = /\/execute\/runs\/[^/]+$/;
  await page.route(recoveryUrl, async (route) => {
    if (route.request().method() === 'GET') await recoveryGate;
    await route.continue();
  });
  await reloadHeld(page);
  await expect(child.getByLabel('番号', { exact: true })).toBeDisabled();
  await expect(child.getByRole('button', { name: '保存する', exact: true })).toBeDisabled();
  resumeRecovery();
  await expect(child.getByLabel('番号', { exact: true })).toBeEnabled();
  await page.unroute(recoveryUrl);
  await child.getByLabel('番号', { exact: true }).fill('CHILD');
  await child.getByLabel('内容', { exact: true }).fill('子で保存');
  await expect(child.getByLabel('番号', { exact: true })).toHaveValue('CHILD');
  await child.getByRole('button', { name: '保存する', exact: true }).click();
  await settled(page);
  const parent = page.getByRole('dialog', { name: '親のメモ', exact: true });
  await expect(parent.getByLabel('呼出の状態', { exact: true })).toHaveValue(
    'ブラウザーの回答 / 10 / 1',
  );
  await expect(parent.getByLabel('金額', { exact: true })).toHaveValue('999999999999999999.99');
  await parent.getByLabel('件名', { exact: true }).fill('子から戻って保存');
  await parent.getByRole('button', { name: '入力を確認', exact: true }).click();
  await expect(parent.getByLabel('呼出の状態', { exact: true })).toHaveValue(
    'ブラウザーの回答 / 10 / 2',
  );
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: '.scratch/record-rule-call-mobile.png', fullPage: true });
  await parent.getByRole('button', { name: '保存する', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('status')).toContainText('データは正常に更新されました。');
  const records = await readRecords(page, base + '/execute/' + f.form.id + '/records', {
    settle: true,
  });
  expect(records.records[0].values[f.table.id + '.LABEL']).toBe('子から戻って保存');
  const log = await readRecords(page, base + '/execute/' + f.child.id + '/records', {
    settle: true,
  });
  expect(log.records.map((r: { key: { ID: string } }) => r.key.ID).sort()).toEqual([
    'AFTER',
    'BEFORE',
    'CHILD',
  ]);
  expect(errors).toEqual([]);
});
