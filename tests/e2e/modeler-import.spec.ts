import { expect, test, type Page } from './support/owner-test';
import { chooseFiles, reloadSettled } from './support/settle';

const destination = `<System Name="Merge destination"><Subsystem ID="7" SortKey="stock" Name="Stock"/><Table ID="9" SortKey="CATALOG" Name="Old Catalog" SubsystemID="7"><TableField ID="5" Alias="code" Name="Local code"/></Table><Table ID="13" SortKey="LOCAL" Name="Local only"/></System>`;
const source = `<System Name="Merge source"><Subsystem ID="80" SortKey="stock" Name="Source stock"/><Table ID="13" SortKey="CATALOG" Name="New Catalog" SubsystemID="80"><TableField ID="22" Alias="code" Name="Incoming code"/><TableField ID="5" Alias="details" Name="Incoming details"/></Table><Table ID="9" SortKey="NOT_SELECTED" Name="Not selected"/></System>`;
async function importDesign(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'destination.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(destination),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('Modeler IO');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  return page.getByLabel('テーブル定義を選ぶ');
}
async function saveAndReload(page: Page) {
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
  await reloadSettled(page);
}

test('M15 previews physical TXT columns and saves all additions or none', async ({ page }) => {
  const tables = await importDesign(page);
  await page.getByRole('button', { name: '一覧追加・TXT更新', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '一覧追加・TXT更新' });
  await dialog.getByLabel('取り込み先').selectOption('7');
  const text = dialog.getByRole('textbox', { name: '一覧 TSV' });
  await text.fill('NEW\tNew stock\nNEW\tDuplicate');
  await dialog.getByRole('button', { name: '取り込みプレビュー' }).click();
  await expect(dialog.getByRole('alert')).toContainText('反映できません');
  await expect(dialog.getByRole('button', { name: '設計に反映' })).toBeDisabled();
  await chooseFiles(dialog.getByLabel('取り込みテキストファイル'), {
    name: 'list.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('CATALOG\tRename catalog\nNEW\tNew stock'),
  });
  await expect(text).toHaveValue('CATALOG\tRename catalog\nNEW\tNew stock');
  await dialog.getByRole('button', { name: '取り込みプレビュー' }).click();
  await expect(dialog.getByRole('region', { name: '取り込み結果' })).toContainText(
    '追加: New stock',
  );
  await dialog.getByRole('button', { name: '設計に反映' }).click();
  await saveAndReload(page);
  await expect(tables).toContainText('Rename catalog');
  await expect(tables).toContainText('New stock');
  await expect(tables).toContainText('Local only');
});

test('M36 shows the unknown source line before applying valid design-only DDL', async ({
  page,
}) => {
  const tables = await importDesign(page);
  await page.getByRole('button', { name: 'SQLから設計定義を作成' }).click();
  const dialog = page.getByRole('dialog', { name: 'SQLから設計定義を作成' });
  await dialog.getByLabel('取り込み先').selectOption('7');
  const text = dialog.getByRole('textbox', { name: 'CREATE TABLE SQL' });
  await text.fill('CREATE TABLE Report (\n id MYSTERY\n);');
  await dialog.getByRole('button', { name: '取り込みプレビュー' }).click();
  await expect(dialog.getByRole('region', { name: '取り込み結果' })).toContainText('2 行: エラー');
  await text.fill('CREATE TABLE Report (id INTEGER PRIMARY KEY, RecordCreateDTTM TIMESTAMP);');
  await dialog.getByRole('button', { name: '取り込みプレビュー' }).click();
  await dialog.getByRole('button', { name: '設計に反映' }).click();
  await saveAndReload(page);
  await expect(tables).toContainText('Report');
  await page.getByRole('button', { name: '共有データタイプ', exact: true }).click();
  await expect(page.getByRole('dialog', { name: /共有データタイプ/ })).toContainText('TIMESTAMP');
});

test('M37 cancel leaves the draft unchanged; applying a selection retains destination-only tables', async ({
  page,
}) => {
  const tables = await importDesign(page);
  async function preview() {
    await page.getByRole('button', { name: '別モデルの要素を取り込む' }).click();
    const dialog = page.getByRole('dialog', { name: '別モデルの要素を取り込む' });
    await chooseFiles(dialog.getByLabel('取り込み元 .xead'), {
      name: 'source.xead',
      mimeType: 'application/xml',
      buffer: Buffer.from(source),
    });
    await dialog.getByRole('checkbox', { name: /CATALOG — New Catalog/ }).check();
    await dialog.getByRole('button', { name: '取り込みプレビュー' }).click();
    await expect(dialog.getByRole('region', { name: '取り込み結果' })).toContainText(
      '更新 テーブル: CATALOG → 9',
    );
    return dialog;
  }
  const cancelled = await preview();
  await cancelled.getByRole('button', { name: '取り込みを取消' }).click();
  await expect(tables).toContainText('Old Catalog');
  await expect(tables).not.toContainText('New Catalog');
  const accepted = await preview();
  await accepted.getByRole('button', { name: '設計に反映' }).click();
  await saveAndReload(page);
  await expect(tables).toContainText('New Catalog');
  await expect(tables).toContainText('Local only');
  await expect(tables).not.toContainText('Not selected');
});
