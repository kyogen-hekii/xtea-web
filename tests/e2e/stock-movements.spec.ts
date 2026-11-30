import { readFileSync } from 'node:fs';
import { expect, test } from './support/runtime-test';
import { chooseFiles, reloadSettled, settled, startAndSettle } from './support/settle';
import { inspectPdf } from '../fixtures/pdf-inspection';
import { readXlsx } from '../fixtures/read-xlsx';

const definition = readFileSync(new URL('../../examples/stock-movements.json', import.meta.url));

test('O01 import and edit stock movements, add a line, audit it and download both outputs', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const created = await page.request.post('/api/projects', {
    data: { name: 'Stock movements example' },
  });
  expect(created.status(), await created.text()).toBe(201);
  const { project } = await created.json();
  await page.goto('/#/projects/' + project.id + '/editor');
  await chooseFiles(page.getByLabel('Web定義をインポート', { exact: true }), {
    name: 'stock-movements.json',
    mimeType: 'application/json',
    buffer: definition,
  });
  const selectBoard = () =>
    page
      .locator('.function-browser')
      .getByRole('button', { name: /\bMovementBoard\b/ })
      .click();
  await selectBoard();
  await page.getByLabel('機能名', { exact: true }).fill('Stock movement board');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('未保存の変更あり', { exact: true })).toHaveCount(0);
  await reloadSettled(page);
  await selectBoard();
  await expect(page.getByLabel('機能名', { exact: true })).toHaveValue('Stock movement board');
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  const apply = page.getByRole('dialog', { name: '実行への適用内容', exact: true });
  await apply.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await expect(apply).toBeHidden();
  await expect(page.getByTestId('launch-identity')).toBeVisible();

  const menu = page.locator('.runner-layout .function-browser');
  await page.getByLabel('実行メニュー', { exact: true }).selectOption('MAIN');
  const launch = async (id: string) => {
    await menu.getByRole('button', { name: new RegExp(`\\b${id}\\b`) }).click();
    await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  };
  const chooseNorth = async () => {
    const picker = page.getByRole('dialog', { name: 'Choose a stock movement', exact: true });
    await picker.getByLabel('検索条件 Find ticket', { exact: true }).fill('M-101');
    await picker.getByRole('button', { name: '検索', exact: true }).click();
    await settled(page);
    await picker
      .getByRole('row')
      .filter({ hasText: 'North replenishment' })
      .getByRole('button', { name: 'この行を選択', exact: true })
      .click();
    await settled(page);
  };
  await launch('SeedStock');
  await expect(page.getByRole('status').filter({ hasText: 'Demo records added: 8' })).toBeVisible();
  await launch('OpenMovement');
  await chooseNorth();
  const board = page.getByRole('dialog', { name: 'Stock movement board', exact: true });
  await expect(board.getByRole('tabpanel', { name: 'Lines', exact: true })).toContainText(
    'Steel bolt',
  );
  await board.getByRole('button', { name: 'Edit movement', exact: true }).click();
  await settled(page);
  const edit = page.getByRole('dialog', { name: 'Edit stock movement', exact: true });
  await edit.getByRole('button', { name: '候補から行を追加', exact: true }).click();
  await settled(page);
  const candidates = page.getByRole('dialog', { name: '行追加候補', exact: true });
  await expect(candidates.getByText('Retired fitting', { exact: true })).toHaveCount(0);
  await expect(candidates.getByText('Brass valve', { exact: true })).toHaveCount(0);
  await candidates.getByRole('checkbox', { name: '候補 GASKET', exact: true }).check();
  await candidates.getByRole('button', { name: '選択した行を追加', exact: true }).click();
  await settled(page);
  await edit.getByRole('button', { name: 'まとめて保存', exact: true }).click();
  await settled(page);
  await expect(board.getByRole('tabpanel', { name: 'Lines', exact: true })).toContainText(
    'Rubber gasket',
  );
  const downloadExcel = page.waitForEvent('download');
  await board.getByRole('button', { name: 'Excelへ出力', exact: true }).click();
  const sheet = readXlsx(readFileSync((await (await downloadExcel).path())!))[
    'xl/worksheets/sheet1.xml'
  ];
  expect(sheet).toContain('Rubber gasket');
  expect(sheet).not.toContain('Brass valve');
  await board.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await settled(page);

  await launch('CheckMovement');
  await chooseNorth();
  const checklist = page.getByRole('dialog', { name: 'Check stock items', exact: true });
  await checklist.getByRole('checkbox', { name: 'GASKET', exact: true }).check();
  await checklist.getByRole('button', { name: '選択を確定', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('status').filter({ hasText: 'Checked items: 1' })).toBeVisible();
  await launch('OpenMovement');
  await chooseNorth();
  await board.getByRole('tab', { name: 'Checks', exact: true }).click();
  await settled(page);
  const checked = board.getByRole('tabpanel', { name: 'Checks', exact: true });
  await expect(checked).toContainText('Rubber gasket');
  await expect(checked).not.toContainText('Steel bolt');
  await board.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await settled(page);

  await launch('PrintMovement');
  await chooseNorth();
  const downloadPdf = page.waitForEvent('download');
  await page.getByRole('link', { name: 'PDFをダウンロード', exact: true }).click();
  const pdf = await inspectPdf(readFileSync((await (await downloadPdf).path())!));
  expect(pdf.text).toContain('Rubber gasket');
  // Without an edit code the manifest uses the Driver's one-place PDF format.
  expect(pdf.text).toContain('Total5.8');

  await startAndSettle(menu.getByRole('button', { name: /\bStockAudit\b/ }));
  const console = page.getByRole('region', { name: 'タイマー・コンソール', exact: true });
  await console.getByLabel('今すぐ実行', { exact: true }).check();
  await console.getByRole('button', { name: 'コンソール開始', exact: true }).click();
  await settled(page);
  await expect(console.getByRole('log')).toContainText('Stock lines counted: 3');
  await console.getByRole('button', { name: 'コンソール終了', exact: true }).click();
  await settled(page);
});
