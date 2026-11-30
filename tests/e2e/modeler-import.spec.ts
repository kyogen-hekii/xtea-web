import { expect, test, type Page } from './support/owner-test';
import { chooseFiles, focusOn, pressFocused, reloadSettled } from './support/settle';

const destination = `<System Name="Merge destination"><Subsystem ID="7" SortKey="stock" Name="Stock"/><Table ID="9" SortKey="CATALOG" Name="Old Catalog" SubsystemID="7"><TableField ID="5" Alias="code" Name="Local code"/></Table><Table ID="13" SortKey="LOCAL" Name="Local only"/></System>`;
const source = `<System Name="Merge source"><Role ID="24" SortKey="OPS" Name="Ops crew"/><Task ID="29" SortKey="RUN" Name="Run orders" RoleID="24"/><SubjectArea ID="30" SortKey="WORK" Name="Work flow" BoundaryPosition="0,0" BoundarySize="700,400" BoundarySetting="1"><DataflowNode ID="31" Type="Process" TaskID="29" Position="0,0" SlideNumber="1"/></SubjectArea><Subsystem ID="80" SortKey="stock" Name="Source stock"/><Table ID="13" SortKey="CATALOG" Name="New Catalog" SubsystemID="80"><TableField ID="22" Alias="code" Name="Incoming code"/><TableField ID="5" Alias="details" Name="Incoming details"/><Script Name="Prepare" EventP="BR" EventR="BR()" Text="// retained design rule"/></Table><Table ID="9" SortKey="NOT_SELECTED" Name="Not selected"/></System>`;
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
  await page.setViewportSize({ width: 390, height: 840 });
  const tables = await importDesign(page);
  const opener = page.getByRole('button', { name: 'SQLから設計定義を作成' });
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'SQLから設計定義を作成' });
  await dialog.getByLabel('取り込み先').selectOption('7');
  const text = dialog.getByRole('textbox', { name: 'CREATE TABLE SQL' });
  await text.fill('CREATE TABLE Report (\n id MYSTERY\n);');
  const preview = dialog.getByRole('button', { name: '取り込みプレビュー' });
  await focusOn(preview);
  await pressFocused(page, 'Enter');
  const result = dialog.getByRole('region', { name: '取り込み結果' });
  await expect(result).toContainText('2 行: エラー');
  await expect(dialog.locator('[aria-live="polite"]')).toHaveText(/取り込み結果: \d+ 件/);
  await expect(preview).toBeFocused();
  await pressFocused(page, 'Tab');
  await expect(result).toBeFocused();
  await text.fill(
    'CREATE TABLE Report (id INT(11) PRIMARY KEY, Label VARCHAR2(40 CHAR), RecordCreateDTTM TIMESTAMP(6)); CREATE TABLE Line (pid INTEGER, payload CHAR(8) FOR BIT DATA); ALTER TABLE Line ADD CONSTRAINT FK_Report FOREIGN KEY(pid) REFERENCES Report ON DELETE CASCADE;',
  );
  await dialog.getByRole('button', { name: '取り込みプレビュー' }).click();
  await dialog.getByRole('button', { name: '設計に反映' }).click();
  await expect(opener).toBeFocused();
  await saveAndReload(page);
  await expect(tables).toContainText('Report');
  await expect(tables).toContainText('Line');
  const [, id] = /#\/projects\/([^/]+)/.exec(page.url())!;
  const saved = await (await page.request.get(`/api/projects/${id}/application`)).json();
  expect(saved.definition.documents[0].relationships[0].attributes).toMatchObject({
    WebForeignKeyName: 'FK_Report',
    WebForeignKeyClause: 'ON DELETE CASCADE',
  });
  await page.getByRole('button', { name: '共有データタイプ', exact: true }).click();
  await expect(page.getByRole('dialog', { name: /共有データタイプ/ })).toContainText('TIMESTAMP');
  const dictionary = page.getByRole('dialog', { name: /共有データタイプ/ });
  await expect(dictionary).toContainText('VARCHAR2');
  await expect(dictionary).toContainText('CHAR FOR BIT DATA');
  await dictionary.getByText('データタイプ一覧の出力メニュー', { exact: true }).click();
  const csv = page.waitForEvent('download');
  await dictionary.getByRole('button', { name: 'UTF-8 CSVを保存' }).click();
  expect((await csv).suggestedFilename()).toBe('データタイプ一覧.csv');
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
    await dialog.getByRole('checkbox', { name: /OPS — Ops crew/ }).check();
    await dialog.getByRole('checkbox', { name: /RUN — Run orders/ }).check();
    await dialog.getByRole('checkbox', { name: /WORK — Work flow/ }).check();
    await dialog.getByRole('button', { name: '取り込みプレビュー' }).click();
    const log = page.waitForEvent('download');
    await dialog.getByRole('button', { name: '取り込みログを保存' }).click();
    expect((await log).suggestedFilename()).toBe('modeler-import.log');
    await expect(dialog.getByRole('region', { name: '取り込み結果' })).toContainText(
      '更新 テーブル: CATALOG → 9',
    );
    await expect(dialog.getByRole('region', { name: '取り込み結果' })).toContainText(
      'テーブルスクリプト: CATALOG.Prepare',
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
  await page.getByText('最後に反映した取り込みログ', { exact: true }).click();
  await expect(page.getByText('更新 テーブル: CATALOG → 9', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: '反映済みログを保存' })).toBeVisible();
  const [, id] = /#\/projects\/([^/]+)/.exec(page.url())!;
  const state = await (await page.request.get(`/api/projects/${id}/application`)).json();
  expect(state.definition.documents[0].tables[0].scripts).toMatchObject([
    { name: 'Prepare', text: '// retained design rule' },
  ]);
  const entries = state.definition.documents[0].nativeDefinitions.entries as {
    kind: string;
    attributes: Record<string, string>;
  }[];
  const role = entries.find((entry) => entry.kind === 'Role' && entry.attributes.SortKey === 'OPS');
  expect(role?.attributes.ID).not.toBe('24');
  expect(
    entries.find((entry) => entry.kind === 'Task' && entry.attributes.SortKey === 'RUN')?.attributes
      .RoleID,
  ).toBe(role?.attributes.ID);
  const repeated = await preview();
  await expect(repeated.getByRole('region', { name: '取り込み結果' })).toContainText(
    '同じ図形・矢印は追記しません',
  );
  await repeated.getByRole('button', { name: '取り込みを取消' }).click();
});
