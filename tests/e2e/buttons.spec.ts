import { expect, test } from './support/runtime-test';
import { buttonsFixture } from '../fixtures/buttons';
import { pressKey, reloadSettled, startAndSettle } from './support/settle';
import { readRecords } from './support/read-records';

test('numbered buttons survive editor save and reload; restrictions follow number through copy and slot changes', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'ボタン番号と操作制限' } })
  ).json();
  const base = '/api/projects/' + project.id,
    model = buttonsFixture('BrowserButtons');
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: model.definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: model.document.id },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  let dialog = page.getByRole('dialog', { name: model.form.name, exact: true });
  await expect(dialog.getByRole('button', { name: '変更する', exact: true })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: '削除', exact: true })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: '複写する', exact: true })).toBeEnabled();
  await reloadSettled(page);
  await expect(dialog.getByRole('button', { name: '変更する', exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: '複写する', exact: true }).click();
  await dialog.getByLabel('番号', { exact: true }).fill('2');
  await expect(dialog.getByRole('button', { name: '登録する', exact: true })).toBeDisabled();
  const checkedResponse = page.waitForResponse(
    (response) => response.url().endsWith('/reply') && response.request().method() === 'POST',
  );
  await pressKey(dialog.getByLabel('番号', { exact: true }), 'Enter');
  expect((await checkedResponse).request().postDataJSON().action).toBe('check');
  await expect(dialog.getByLabel('番号', { exact: true })).toHaveValue('2');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: '.scratch/buttons-record-mobile.png', fullPage: true });
  await dialog.getByRole('button', { name: '終了する', exact: true }).click();
  const rows = await readRecords(page, base + '/execute/BrowserButtons_List/records', {
    settle: true,
  });
  expect(rows.total).toBe(1);
  await page.goto('/#/projects/' + project.id + '/editor');
  await page.getByRole('button', { name: new RegExp(model.form.id) }).click();
  const panel = page.getByRole('region', { name: '操作と呼び出し', exact: true });
  const edit = panel.getByRole('group', { name: 'ボタン 2', exact: true });
  await expect(edit.getByLabel('ボタン番号', { exact: true })).toHaveValue('2');
  await edit.getByRole('combobox', { name: '配置位置', exact: true }).selectOption('0');
  await edit.getByLabel('ボタン番号', { exact: true }).fill('12');
  await edit.getByLabel('ボタン名', { exact: true }).fill('修正へ');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect
    .poll(async () => (await (await page.request.get(base + '/application')).json()).revision)
    .toBe(2);
  await reloadSettled(page);
  await page.getByRole('button', { name: new RegExp(model.form.id) }).click();
  await expect(edit.getByLabel('ボタン番号', { exact: true })).toHaveValue('12');
  await expect(edit.getByRole('combobox', { name: '配置位置', exact: true })).toHaveValue('0');
  await page.screenshot({ path: '.scratch/buttons-editor-mobile.png', fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '実行への適用内容', exact: true })).toBeHidden();
  await page
    .locator('.runner-layout')
    .getByRole('button', { name: new RegExp(model.root.id) })
    .click();
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  dialog = page.getByRole('dialog', { name: model.form.name, exact: true });
  await expect(dialog.getByRole('button', { name: '修正へ', exact: true })).toBeEnabled();
  await expect(dialog.getByRole('button', { name: '削除', exact: true })).toBeDisabled();
  // Hold the actual EDIT reply so fill starts while fields are disabled and
  // auto-waits across readiness. Do not hide a late focus steal with a sleep.
  let releaseEdit!: () => void;
  const heldEdit = new Promise<void>((resolve) => {
    releaseEdit = resolve;
  });
  let editArrived!: () => void;
  const editing = new Promise<void>((resolve) => {
    editArrived = resolve;
  });
  const replyRoute = '**/execute/runs/*/reply';
  await page.route(replyRoute, async (route) => {
    if (route.request().postDataJSON().action === 'edit') {
      const response = await route.fetch();
      editArrived();
      await heldEdit;
      await route.fulfill({ response });
    } else await route.continue();
  });
  const description = dialog.getByLabel('説明', { exact: true });
  await dialog.getByRole('button', { name: '修正へ', exact: true }).click();
  await editing;
  await expect(description).toBeDisabled();
  const filled = description.fill('番号変更後の保存');
  releaseEdit();
  await filled;
  await page.unroute(replyRoute);
  await expect(description).toBeFocused();
  await expect(description).toHaveValue('番号変更後の保存');
  await expect(dialog.getByLabel('数量', { exact: true })).toHaveValue('2');
  await dialog.getByRole('button', { name: '修正へ', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const saved = await readRecords(page, base + '/execute/BrowserButtons_List/records', {
    settle: true,
  });
  expect(saved.records[0].values['BrowserButtons_Rows.NOTE']).toBe('番号変更後の保存');
  expect(errors).toEqual([]);
});
