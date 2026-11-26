import { recordSeedHeaders } from './support/record-seed';
import { test, expect } from './support/runtime-test';
import { fieldOptionsFixture } from '../fixtures/field-options';
import { reloadSettled, settled, startAndSettle } from './support/settle';
import { readRecords } from './support/read-records';

test('designers set code and fixed choices; forms store codes, exact decimals and empty false while filters show names', async ({
  page,
}) => {
  const model = fieldOptionsFixture('BrowserChoices');
  model.document.attributes.UserVariantsTable = '';
  model.table.fields.find((field) => field.id === 'STATE')!.attributes.TypeOptions = '';
  model.table.fields.find((field) => field.id === 'CHANNEL')!.attributes.TypeOptions = '';
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '選択項目の検証' } })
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
  for (const [code, label, order] of [
    ['Z', '最後', '20'],
    ['A', '受付', '10'],
  ]) {
    const response = await page.request.post(base + '/execute/BrowserChoices_CodesEdit/records', {
      headers: recordSeedHeaders(),
      data: {
        definitionRevision: 1,
        values: { IDUSERKUBUN: 'STATUS', KBUSERKUBUN: code, TXUSERKUBUN: label, SQLIST: order },
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
  await page.goto('/#/projects/' + project.id);
  await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
  await page.getByText('区分の設定', { exact: true }).click();
  await page.getByLabel('区分テーブル', { exact: true }).selectOption(model.variants.id);
  await page.getByRole('link', { name: 'モデルを設計', exact: true }).click();
  await page
    .locator('.modeler-workspace')
    .getByRole('button', { name: /候補付きの記録/ })
    .last()
    .click();
  await page
    .locator('.table-editor details.field-definition')
    .filter({ hasText: '状態' })
    .locator(':scope > summary')
    .click();
  await page.getByLabel('STATE の区分ID', { exact: true }).fill('STATUS');
  await page
    .locator('.table-editor details.field-definition')
    .filter({ hasText: '受付方法' })
    .locator(':scope > summary')
    .click();
  await page
    .getByLabel('CHANNEL の固定候補（;区切り）', { exact: true })
    .fill('email;office;日本語');
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  const applied = await (await page.request.get(base + '/application')).json();
  const revision = applied.activeRevision;
  expect(applied.definition.documents[0].attributes.UserVariantsTable).toBe(model.variants.id);
  expect(
    applied.definition.documents[0].tables[1].fields.find(
      (field: { id: string }) => field.id === 'STATE',
    ).attributes.TypeOptions,
  ).toBe('KUBUN(STATUS)');
  await page.getByRole('link', { name: 'アプリを実行', exact: true }).click();
  await page.getByRole('button', { name: /BrowserChoices_Edit/ }).click();
  await page.getByRole('button', { name: '新規登録', exact: true }).click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('ID', { exact: true }).fill('A');
  await expect(dialog.getByLabel('状態', { exact: true }).getByRole('option')).toHaveText([
    '選択してください',
    '受付',
    '最後',
  ]);
  await dialog.getByLabel('状態', { exact: true }).selectOption({ label: '受付' });
  await dialog.getByLabel('受付方法', { exact: true }).selectOption({ label: '日本語' });
  await dialog.getByLabel('確認済み', { exact: true }).selectOption({ label: 'いいえ' });
  await dialog.getByLabel('金額', { exact: true }).selectOption({ label: '999999999999999999.99' });
  await page.screenshot({ path: '.scratch/field-options-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  const bounds = await dialog.boundingBox();
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: '.scratch/field-options-mobile.png', fullPage: true });
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(page.getByRole('cell', { name: '受付', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'いいえ', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '複写', exact: true }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('ID', { exact: true }).fill('B');
  await dialog.getByLabel('状態', { exact: true }).selectOption({ label: '最後' });
  await dialog.getByLabel('確認済み', { exact: true }).selectOption({ label: 'はい' });
  await dialog.getByLabel('金額', { exact: true }).selectOption({ label: '1.5' });
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(page.getByRole('cell', { name: '最後', exact: true })).toBeVisible();
  const result = await readRecords(page, base + '/execute/BrowserChoices_Edit/records', {
    settle: true,
  });
  expect(
    result.records.map((row: { values: Record<string, string> }) => [
      row.values[model.table.id + '.STATE'],
      row.values[model.table.id + '.CONFIRM'],
      row.values[model.table.id + '.AMOUNT'],
    ]),
  ).toEqual([
    ['A', '', '999999999999999999.99'],
    ['Z', 'Y', '1.50'],
  ]);
  const rejected = await page.request.post(base + '/execute/BrowserChoices_Edit/records', {
    data: {
      definitionRevision: revision,
      values: { ID: 'C', STATE: '?', CHANNEL: 'email', CONFIRM: 'Y', AMOUNT: '1.50' },
    },
  });
  expect(rejected.status()).toBe(422);
  let releaseChoices!: () => void;
  const choicesReady = new Promise<void>((resolve) => {
    releaseChoices = resolve;
  });
  await page.route('**/execute/BrowserChoices_List/records*', async (route) => {
    await choicesReady;
    await route.continue();
  });
  await startAndSettle(page.getByRole('button', { name: /BrowserChoices_List/ }));
  await expect(page.getByRole('combobox', { name: '検索条件 確認済み' })).toBeEnabled();
  await page.getByRole('button', { name: '検索', exact: true }).click();
  // Metadata remains usable even while the separate, explicitly requested list read is pending.
  await expect(page.getByRole('combobox', { name: '検索条件 確認済み' })).toBeEnabled();
  releaseChoices();
  // Native BOOLEAN initialization selects its false code, even when that code is empty.
  await expect(page.getByLabel('検索条件 確認済み').locator('option:checked')).toHaveText('いいえ');
  await page.getByLabel('検索条件 確認済み').selectOption({ label: 'いいえ' });
  await expect(page.getByRole('cell', { name: '受付', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: '最後', exact: true })).toHaveCount(0);
  await page.getByLabel('検索条件 確認済み').selectOption({ label: '指定なし' });
  await expect(page.getByRole('cell', { name: '最後', exact: true })).toBeVisible();
  await reloadSettled(page);
  const restored = page.getByRole('dialog', { name: model.list.name, exact: true });
  await expect(restored.getByLabel('検索条件 確認済み').locator('option:checked')).toHaveText(
    '指定なし',
  );
  await expect(restored.getByRole('cell', { name: '受付', exact: true })).toBeVisible();
  await expect(restored.getByRole('cell', { name: '最後', exact: true })).toBeVisible();
  await restored.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(restored).toHaveCount(0);
  await page.getByRole('button', { name: /BrowserChoices_Edit/ }).click();
  await settled(page);
  await expect(page.getByRole('cell', { name: '受付', exact: true })).toBeVisible();
});
