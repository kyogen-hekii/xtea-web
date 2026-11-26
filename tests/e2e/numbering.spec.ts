import { recordSeedHeaders } from './support/record-seed';
import { expect, test } from './support/runtime-test';
import { newFunction } from '@xtea/model';
import { numberingFixture } from '../fixtures/numbering';
import { reloadSettled, settled } from './support/settle';

test('numbering settings persist and a form assigns numbers only when saved, including copy and failure', async ({
  page,
}) => {
  const model = numberingFixture('BrowserNumbers');
  const control = newFunction('ControlEdit', model.numbers, 'XF200');
  model.document.functions.push(control);
  model.document.attributes.NumberingTable = '';
  model.rows.fields[0]!.attributes.TypeOptions = '';
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '自動採番の検証' } })
  ).json();
  const base = '/api/projects/' + project.id;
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
  expect(
    (
      await page.request.post(base + '/execute/ControlEdit/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 1,
          values: {
            IDNUMBER: 'PLAIN',
            NRCURRENT: '9',
            NRNUMDIGIT: '1',
            TXPREFIX: 'P',
            FGWITHCD: 'F',
          },
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id);
  await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
  await page.getByText('採番の設定', { exact: true }).click();
  await page.getByLabel('採番制御テーブル', { exact: true }).selectOption(model.numbers.id);
  await page.getByRole('link', { name: 'モデルを設計', exact: true }).click();
  await page
    .locator('.modeler-workspace')
    .getByRole('button', { name: /記録/ })
    .last()
    .click();
  await page
    .locator('.table-editor details.field-definition')
    .filter({ hasText: '番号' })
    .locator(':scope > summary')
    .click();
  await page.getByLabel('ID の採番ID', { exact: true }).fill('PLAIN');
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  const state = await (await page.request.get(base + '/application')).json();
  expect(state.definition.documents[0].attributes.NumberingTable).toBe(model.numbers.id);
  expect(state.definition.documents[0].tables[1].fields[0].attributes.TypeOptions).toBe(
    'AUTO_NUMBER(PLAIN)',
  );
  await page.getByRole('link', { name: 'アプリを実行', exact: true }).click();
  await page.getByRole('button', { name: /BrowserNumbers_Edit/ }).click();
  await page.getByRole('button', { name: '新規登録', exact: true }).click();
  let dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('番号', { exact: true })).toBeDisabled();
  await expect(dialog.getByLabel('番号', { exact: true })).toHaveAttribute(
    'placeholder',
    '保存時に採番',
  );
  await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await page.getByRole('button', { name: '新規登録', exact: true }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('名称', { exact: true }).fill('保存した記録');
  await page.screenshot({ path: '.scratch/numbering-form.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(dialog.getByLabel('番号', { exact: true })).toBeVisible();
  const bounds = await dialog.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: '.scratch/numbering-form-mobile.png', fullPage: true });
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(page.getByRole('cell', { name: 'P9', exact: true })).toBeVisible();
  await page
    .getByRole('row')
    .filter({ hasText: '保存した記録' })
    .getByRole('button', { name: '複写', exact: true })
    .click();
  await page.getByRole('dialog').getByRole('button', { name: '保存する', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('重複');
  await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill('複写した記録');
  await page.getByRole('dialog').getByRole('button', { name: '保存する', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'P1', exact: true })).toBeVisible();
  await reloadSettled(page);
  await page.getByRole('button', { name: /BrowserNumbers_Edit/ }).click();
  await settled(page);
  await expect(page.getByRole('cell', { name: 'P1', exact: true })).toBeVisible();
});
