import { test, expect } from '@playwright/test';
import { recordExecutionFixture } from '../fixtures/record-execution';

test('typed values and old snapshots survive a failed save, reload, checkOnly and successful save', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const f = recordExecutionFixture('BrowserFieldValues');
  f.root.scripts[0]!.text += `\nvar probe=instance.createTableOperator('Select','${f.table.id}');probe.addKeyValue('ID','A');probe.next();instance.returnMap.put('SAVED_EXACT',probe.getValueOf('EXACT'));`;
  f.table.scripts.push({
    id: 'field-values',
    name: 'field-values',
    event: 'BU',
    phase: 'AR()',
    attributes: {},
    text: `
    var field=${f.table.id}_TITLE, exact=${f.table.id}_EXACT;
    if(field.oldValue!=='before' || exact.oldValue!==1000000000000000000) throw Error('baseline lost');
    if(exact.value!==1000000000000000000 || exact.isValueChanged()) throw Error('numeric getter lost');
    if(field.valueChanged !== (field.value!=='before')) throw Error('change detection lost');
  `,
  });
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '項目の値と旧値' } })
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
        data: {
          definitionRevision: 1,
          values: { ID: 'A', TITLE: 'before', EXACT: '999999999999999999.99', STATE: 'new' },
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  const started = page.waitForResponse((response) =>
    response.url().endsWith('/' + f.root.id + '/start'),
  );
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const initial = await (await started).json();
  let dialog = page.getByRole('dialog', { name: f.form.name, exact: true });
  await dialog.getByLabel('件名', { exact: true }).fill('reject');
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(dialog.locator('.field-error')).toContainText('登録できません');
  await page.reload();
  dialog = page.getByRole('dialog', { name: f.form.name, exact: true });
  await expect(dialog.getByLabel('件名', { exact: true })).toHaveValue('reject');
  await dialog.getByLabel('件名', { exact: true }).fill('after');
  await dialog.getByRole('button', { name: '入力を確認', exact: true }).click();
  await expect(dialog.locator('.success-notice')).toContainText('まだ保存していません');
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '単票から戻りました' })).toBeVisible();
  const saved = await (await page.request.get(base + '/execute/runs/' + initial.id)).json();
  expect(saved.result.SAVED_EXACT).toBe('999999999999999999.99');
  expect(errors).toEqual([]);
});
