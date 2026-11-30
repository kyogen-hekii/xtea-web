import { expect, test } from './support/owner-test';
import { chooseFiles, focusOn, pressFocused, reloadSettled } from './support/settle';
import type { Page } from '@playwright/test';

const design = `<System Name="ER definitions">
<Subsystem ID="A" Name="Area"><SubsystemTable TableID="P" BoxPosition="10,10"><Instance SortKey="0" Text="p:1"/></SubsystemTable><SubsystemTable TableID="C" BoxPosition="250,10"><Instance SortKey="1" Text="c:1"/></SubsystemTable></Subsystem><Subsystem ID="B" Name="Other"/>
<Table ID="P" Name="Parent" SubsystemID="A" SortKey="01"><TableField ID="NOTE" Name="Note"/></Table><Table ID="C" Name="Child" SubsystemID="A" SortKey="02"/>
<Function ID="F" Name="Writer" SubsystemID="A"><IOTable ID="1" TableID="P" OpC="+"/><IOTable ID="2" TableID="P" OpU="+"><IOTableField FieldID="NOTE" Descriptions="write exact field"/></IOTable></Function>
<Function ID="G" Name="Reader" SubsystemID="B"><IOTable ID="1" TableID="P" OpR="+"/></Function>
<Task ID="T" Name="Task"><TaskAction><TaskFunctionIO FunctionID="F" IOID="0"/><TaskFunctionIO FunctionID="G" IOID="0"/></TaskAction></Task><SubjectArea ID="D" Name="Flow"><DataflowNode ID="1" Type="Process" TaskID="T"/></SubjectArea></System>`;

async function openDesign(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'erdocs.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(design),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('ER docs');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
}

async function selectParent(page: Page) {
  const picker = page.getByLabel('テーブル定義を選ぶ');
  await picker.selectOption(
    (await picker.getByRole('option', { name: /^Parent \(P\)/ }).getAttribute('value')) ?? '',
  );
}

test('ER examples edit, save and replay synchronized snapshots; stop cancels playback', async ({
  page,
}) => {
  await openDesign(page);
  await selectParent(page);
  await page.getByText('ER例データを編集', { exact: true }).click();
  await page.getByText('ERインスタンス注記', { exact: true }).click();
  await page.getByLabel('インスタンス注記', { exact: true }).fill('Saved diagram note');
  await page.getByLabel('注記を表示', { exact: true }).check();
  await page.getByLabel('ERスライド番号').fill('2');
  await page.getByLabel('ER例データ', { exact: true }).fill('p:2\nsecond row');
  await page.getByRole('button', { name: 'ER例データを適用' }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await reloadSettled(page);
  await page.getByLabel('編集中の定義').selectOption({ label: 'ER definitions / 設計モデル' });
  await page.getByRole('button', { name: '次のスライド' }).click();
  await expect(page.getByLabel('Parent のER例データ')).toHaveText('p:1');
  await expect(page.getByLabel('Child のER例データ')).toHaveCount(0);
  await page.getByRole('button', { name: '次のスライド' }).click();
  await expect(page.getByLabel('Child のER例データ')).toHaveText('c:1');
  await page.getByRole('button', { name: 'スライドを再生' }).click();
  await expect(page.getByLabel('現在のERスライド')).toHaveText('2 / 2');
  await expect(page.getByLabel('Parent のER例データ')).toContainText('second row');
  await page.getByRole('button', { name: 'スライドを再生' }).click();
  await page.getByRole('button', { name: 'スライドを停止' }).click();
  await expect(page.getByLabel('現在のERスライド')).toHaveText('停止中');
  await expect(page.getByLabel('Parent のER例データ')).toHaveCount(0);
});

test('fullscreen ER presentation fits the whole diagram and supports keyboard stepping', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 820 });
  await openDesign(page);
  const launch = page.getByRole('button', { name: '全画面スライド' });
  await launch.click();
  const slide = page.getByRole('dialog', { name: 'ER全画面スライド' });
  const diagram = slide.getByRole('img', { name: /^ERスライド \d+$/ });
  await expect(diagram).toHaveAccessibleName('ERスライド 0');
  await expect(diagram.getByText('p:1', { exact: true })).toBeVisible();
  await expect(diagram.getByText('c:1', { exact: true })).toHaveCount(0);
  await expect(diagram.getByText('Parent', { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(diagram.getByText('Child', { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(slide.getByRole('button', { name: '全画面を閉じる' })).toBeFocused();
  await pressFocused(page, 'ArrowRight');
  await expect(diagram).toHaveAccessibleName('ERスライド 1');
  await expect(diagram.getByText('c:1', { exact: true })).toBeVisible();
  const print = slide.getByRole('button', { name: '現在のスライドを印刷' });
  await print.click();
  const preview = page.getByRole('dialog', { name: '印刷プレビュー' });
  await expect(preview).toBeVisible();
  await expect(preview.getByLabel('用紙')).toBeFocused();
  await pressFocused(page, 'Escape');
  await expect(preview).toHaveCount(0);
  await expect(print).toBeFocused();
  await pressFocused(page, 'Escape');
  await expect(slide).toHaveCount(0);
  await expect(launch).toBeFocused();
});

test('internal and external field traces open the precise IO and return to the field', async ({
  page,
}) => {
  await openDesign(page);
  await selectParent(page);
  await page.locator('.field-definition > summary').filter({ hasText: 'Note' }).click();
  await page.getByText('項目 NOTE の利用機能と CRUD', { exact: true }).click();
  const usage = page
    .locator('details')
    .filter({ has: page.getByText('項目 NOTE の利用機能と CRUD', { exact: true }) })
    .last();
  await expect(usage.getByText('CRUD集計（内部 / 外部）: CU / R')).toBeVisible();
  await expect(usage.getByText(/write exact field/)).toBeVisible();
  await usage.getByRole('button', { name: 'Writer (F) / IO 2' }).click();
  await expect(page.getByLabel('入出力 ID')).toHaveValue('2');
  await expect(page.getByLabel('項目操作 NOTE')).toHaveValue('write exact field');
  await page.getByRole('button', { name: '項目 NOTE へ移動' }).click();
  await expect(page.getByRole('textbox', { name: 'NOTE の項目名' })).toBeVisible();
});

test('subsystem DB tabs trace incoming and outgoing IOs to their exact definitions', async ({
  page,
}) => {
  await openDesign(page);
  await page.getByRole('button', { name: 'アプリケーション構成', exact: true }).click();
  const subsystems = page.getByRole('table', { name: 'サブシステム一覧' });
  await subsystems.getByRole('button', { name: 'A', exact: true }).click();
  const owned = page.getByRole('table', { name: '内部テーブル' });
  const parent = owned.getByRole('row').filter({ hasText: 'Parent (P)' });
  await expect(parent.getByRole('cell', { name: 'CU', exact: true })).toBeVisible();
  await expect(parent.getByRole('cell', { name: 'R', exact: true })).toBeVisible();
  await subsystems.getByRole('button', { name: 'B', exact: true }).click();
  await page.getByRole('button', { name: '外部テーブル', exact: true }).click();
  const foreign = page.getByRole('table', { name: '外部テーブル' });
  await foreign.getByRole('button', { name: 'Reader / IO 1' }).click();
  await expect(page.getByLabel('入出力 ID')).toHaveValue('1');
});

test('all five design matrices render and the selected sheet downloads as XLSX', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 820 });
  await openDesign(page);
  await page.getByRole('button', { name: 'マトリックスリスト', exact: true }).click();
  const selector = page.getByLabel('マトリックスの種類');
  for (const kind of [
    '業務フロー＆業務',
    '業務フロー＆機能',
    '業務＆機能',
    '業務＆テーブル',
    'テーブル＆機能',
  ]) {
    await selector.selectOption({ label: kind });
    await expect(page.getByRole('table', { name: kind, exact: true })).toBeVisible();
  }
  const tableScroll = page.getByRole('region', { name: 'テーブル＆機能の表をスクロール' });
  await focusOn(tableScroll);
  await expect(tableScroll).toBeFocused();
  await expect(tableScroll.getByRole('rowheader').first()).toBeVisible();
  await expect(page.getByRole('table', { name: 'テーブル＆機能' })).toContainText('CU');
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'マトリックスをExcel出力' }).click();
  expect((await pending).suggestedFilename()).toBe('table-function.xlsx');
  await page.getByRole('checkbox', { name: '業務フロー＆業務', exact: true }).check();
  await page.getByRole('checkbox', { name: 'テーブル＆機能', exact: true }).check();
  const combined = page.waitForEvent('download');
  await page.getByRole('button', { name: '選択シートを1つのExcelに出力' }).click();
  expect((await combined).suggestedFilename()).toBe('matrices.xlsx');
});
