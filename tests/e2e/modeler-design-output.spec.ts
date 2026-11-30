import { expect, test } from './support/owner-test';
import { chooseFiles, pressFocused, pressKey } from './support/settle';

const spool = Array.from({ length: 120 }, (_, i) => `Line ${i + 1}`).join('#EOL#');
const xml = `<System Name="Design output">
  <SubjectArea ID="B" Name="Stock flow" BoundaryPosition="0,0" BoundarySize="2500,1600" BoundarySetting="1">
    <DataflowNode ID="1" Type="Subject" Name="Receiving" Position="0,0"/>
    <DataflowNode ID="2" Type="Folder" Name="Store" Position="2100,1300"/>
    <DataflowLine ID="1" NodeID1="1" NodeID2="2" Name="Stock" ShowArrow2="true" TerminalPosIndex1="3" TerminalPosIndex2="6"/>
  </SubjectArea>
  <Table ID="T" Name="Inventory"><TableField ID="F" Name="Quantity" Descriptions="@NOTE@ check stock"/></Table>
  <Function ID="A" Name="Inventory reports" SortKey="010">
    <IOPanel ID="1" Name="Entry" SortKey="0010" Size="30,4" ImageText="User:_______" Descriptions="User instructions#EOL#@@TECHNICAL NOTES#EOL#Technical details"/>
    <IOSpool ID="2" Name="Inventory report" SortKey="0020" Size="40,120" ImageText="${spool}"/>
  </Function>
</System>`;

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'output.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('Design output');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
});

test('downloads list CSV and design Excel from the Modeler menu', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 820 });
  const launch = page.getByRole('button', { name: '一覧・設計書出力' });
  await launch.click();
  await page.getByLabel('出力内容').selectOption('notes');
  await page.getByLabel('CSV文字コード').selectOption('cp932');
  await page.getByLabel('一覧の列').selectOption('native');
  const csv = page.waitForEvent('download');
  const csvButton = page.getByRole('button', { name: 'CSVを出力' });
  await pressKey(csvButton, 'Enter');
  expect((await csv).suggestedFilename()).toBe('注釈付項目一覧.csv');
  await expect(page.getByText('設計出力のダウンロードを開始しました。')).toBeVisible();
  await expect(csvButton).toBeFocused();
  await page.getByLabel('出力内容').selectOption('function-design');
  await expect(page.getByRole('button', { name: 'CSVを出力' })).toBeDisabled();
  const excel = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Excelを出力' }).click();
  expect((await excel).suggestedFilename()).toBe('機能設計書.xlsx');
  await pressFocused(page, 'Escape');
  await expect(launch).toBeFocused();
});

test('selected table field list exports directly from its context menu', async ({ page }) => {
  await page.getByLabel('テーブル定義を選ぶ').selectOption({ index: 1 });
  await page.getByRole('heading', { name: '項目とキー' }).click({ button: 'right' });
  const csv = page.waitForEvent('download');
  await page.getByRole('button', { name: 'UTF-8 CSVを保存' }).click();
  expect((await csv).suggestedFilename()).toBe('フィールド一覧.csv');
  await page.getByText('項目一覧の出力メニュー', { exact: true }).click();
  await page.getByText('キー一覧の出力メニュー', { exact: true }).click();
  const keys = page.waitForEvent('download');
  await page.getByRole('button', { name: 'UTF-8 CSVを保存' }).click();
  expect((await keys).suggestedFilename()).toBe('キー一覧.csv');
  await page.getByText('キー一覧の出力メニュー', { exact: true }).click();
  await page.getByRole('heading', { name: '利用機能と CRUD' }).click({ button: 'right' });
  const usage = page.waitForEvent('download');
  await page.getByRole('button', { name: 'UTF-8 CSVを保存' }).click();
  expect((await usage).suggestedFilename()).toBe('テーブル利用機能一覧.csv');
});

test('downloads the selected function I/O list from its grid', async ({ page }) => {
  await page.getByRole('button', { name: '設計機能', exact: true }).click();
  const inspector = page.getByRole('dialog', { name: '設計機能' });
  await inspector.getByLabel('設計機能を選択').selectOption('0');
  await inspector.getByText('入出力一覧の出力メニュー', { exact: true }).click();
  const csv = page.waitForEvent('download');
  await inspector.getByRole('button', { name: 'UTF-8 CSVを保存' }).click();
  expect((await csv).suggestedFilename()).toBe('機能入出力一覧.csv');
});

test('project image preference is reused when the I/O inspector is reopened', async ({ page }) => {
  await page.getByRole('button', { name: '設計機能', exact: true }).click();
  const inspector = page.getByRole('dialog', { name: '設計機能' });
  await inspector.getByLabel('設計機能を選択').selectOption('0');
  await inspector.getByLabel('入出力を選択', { exact: true }).selectOption({ index: 1 });
  await inspector.getByLabel('プロジェクト画像フォルダー').fill('<CURRENT>/mockups');
  await inspector.getByRole('button', { name: '画像フォルダーを適用' }).click();
  await expect(inspector.getByText('候補: mockups/010_0010.png', { exact: false })).toBeVisible();
  await inspector.getByLabel('添付画像を優先').uncheck();
  await inspector.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計機能', exact: true }).click();
  await inspector.getByLabel('設計機能を選択').selectOption('0');
  await inspector.getByLabel('入出力を選択', { exact: true }).selectOption({ index: 1 });
  await expect(inspector.getByLabel('プロジェクト画像フォルダー')).toHaveValue('<CURRENT>/mockups');
  await expect(inspector.getByLabel('添付画像を優先')).not.toBeChecked();
});

test('diagram and report previews paginate the entire scene; panel shows separate technical notes', async ({
  page,
}) => {
  await page.getByRole('button', { name: '図の印刷', exact: true }).click();
  await page.getByRole('button', { name: '印刷プレビューを開く' }).click();
  const preview = page.getByRole('dialog', { name: '印刷プレビュー' });
  await expect(preview.getByRole('status')).toContainText('関連図');
  await preview.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '図の印刷', exact: true }).click();
  await page.getByLabel('印刷する図').selectOption({ label: '業務フロー — Stock flow' });
  await page.getByRole('button', { name: '印刷プレビューを開く' }).click();
  const flowPreview = preview.getByRole('region', { name: '業務フロー印刷プレビュー' });
  await expect(flowPreview.getByRole('article')).toHaveCount(1);
  await flowPreview.getByLabel('ページ設定').selectOption('tile');
  await expect(flowPreview.getByRole('article').nth(1)).toBeVisible();
  await flowPreview.getByLabel('用紙').selectOption('Letter');
  await flowPreview.getByLabel('向き').selectOption('portrait');
  await flowPreview.getByLabel('ページ設定').selectOption('fit');
  await expect(flowPreview.getByRole('article')).toHaveCount(1);
  await preview.getByRole('button', { name: '閉じる', exact: true }).click();

  await page.getByRole('button', { name: '設計機能', exact: true }).click();
  await page.getByLabel('設計機能を選択').selectOption('0');
  await page.getByLabel('入出力を選択', { exact: true }).selectOption({ index: 1 });
  await expect(page.getByText('User instructions', { exact: true })).toBeVisible();
  await expect(page.getByText('Technical details', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'パネルの印刷' }).click();
  await expect(
    page.getByRole('dialog', { name: '印刷プレビュー' }).getByRole('status'),
  ).toContainText('Entry');
  await page
    .getByRole('dialog', { name: '印刷プレビュー' })
    .getByRole('button', { name: '閉じる', exact: true })
    .click();
  await page.getByLabel('入出力を選択', { exact: true }).selectOption({ index: 2 });
  await page.getByRole('button', { name: '帳票の印刷' }).click();
  await expect(
    page
      .getByRole('dialog', { name: '印刷プレビュー' })
      .getByRole('region', { name: '2 ページ目' }),
  ).toBeVisible();
});
