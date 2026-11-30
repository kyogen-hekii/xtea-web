import { expect, test } from './support/owner-test';
import { executionFixture } from '../fixtures/execution';
import { chooseFiles, pressFocused, settled } from './support/settle';

test('Editor maintenance cancels before writing, rolls back a bad row, and downloads current data', async ({
  page,
}) => {
  const created = await page.request.post('/api/projects', {
    data: { name: 'Maintenance exchange' },
  });
  expect(created.ok()).toBe(true);
  const { project } = await created.json();
  const base = `/api/projects/${project.id}`;
  const { document, definition, table } = executionFixture('ExchangeEditor');
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: document.id },
      })
    ).ok(),
  ).toBe(true);
  await page.goto(`/#/projects/${project.id}/editor`);
  await page.getByText('データ保守・ファイル交換', { exact: true }).click();
  const exchange = page.getByRole('group', { name: 'テーブルのTSV・Excel交換', exact: true });
  await exchange
    .getByRole('combobox', { name: '交換テーブル', exact: true })
    .selectOption(table.id);
  const file = page.getByLabel('交換ファイルを選択', { exact: true });
  const dialog = page.getByRole('dialog', { name: 'データ取り込みの確認' });
  const choose = (text: string) =>
    chooseFiles(file, {
      name: 'maintenance.tsv',
      mimeType: 'text/tab-separated-values',
      buffer: Buffer.from(text),
    });
  await choose('ID\tCOUNT\tNOTE\n1\t2\t取り込み\n');
  await expect(dialog.getByRole('button', { name: '取り消す', exact: true })).toBeFocused();
  await pressFocused(page, 'Escape');
  await expect(dialog).toHaveCount(0);
  await expect(file).toBeFocused();
  const params = new URLSearchParams({
    document: document.id,
    table: table.id,
    format: 'tsv',
    charset: 'UTF-8',
  });
  const tsv = async () => (await page.request.get(base + '/maintenance/exchange?' + params)).text();
  expect(await tsv()).toBe('ID\tCOUNT\tNOTE\n');
  await choose('ID\tCOUNT\tNOTE\n1\t2\t取り込み\n2\tbad\t拒否\n');
  await dialog.getByRole('button', { name: '取り込みを確定', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('3行');
  expect(await tsv()).toBe('ID\tCOUNT\tNOTE\n');
  await dialog.getByRole('button', { name: '取り消す', exact: true }).click();
  await choose('ID\tCOUNT\tNOTE\n1\t2\t取り込み\n');
  await dialog.getByRole('button', { name: '取り込みを確定', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '1件を確定' })).toBeVisible();
  await expect(file).toBeFocused();
  expect(await tsv()).toContain('1\t2\t取り込み');
  const format = exchange.getByRole('combobox', { name: '交換形式', exact: true });
  await format.selectOption('xlsx');
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: '交換ファイルを出力', exact: true }).click();
  await settled(page);
  expect((await downloaded).suggestedFilename()).toBe('maintenance.xlsx');
  await format.selectOption('tsv');
  await exchange.getByRole('combobox', { name: 'TSVの形式', exact: true }).selectOption('raw');
  await exchange.getByRole('combobox', { name: '文字コード', exact: true }).selectOption('EUC-JP');
  await choose('ID\tNOTE\n2\ttemporary\n2\tfinal\n');
  await dialog.getByRole('button', { name: '取り込みを確定', exact: true }).click();
  await expect(exchange.getByRole('status').filter({ hasText: '2件を確定' })).toBeVisible();
  expect(await tsv()).toContain('2\t0\tfinal');
  const panel = page.getByRole('region', { name: 'テーブルデータ保守' });
  await panel.getByRole('button', { name: 'テーブルデータ保守を開く', exact: true }).click();
  await panel.getByLabel('Select Where（SQL条件）', { exact: true }).fill('ID = 1');
  await panel.getByRole('button', { name: '保守データを一覧', exact: true }).click();
  await panel.getByLabel('一覧TSVの形式').selectOption('raw');
  await panel.getByLabel('一覧TSVの文字コード').selectOption('Shift_JIS');
  await panel.getByText('一覧出力の項目を選択', { exact: true }).click();
  await panel.getByRole('checkbox', { name: /\uff08NOTE\uff09/ }).uncheck();
  const filtered = page.waitForEvent('download');
  await panel.getByRole('button', { name: '絞り込み結果をTSV出力', exact: true }).click();
  await settled(page);
  expect((await filtered).suggestedFilename()).toBe('maintenance-list.tsv');
});
