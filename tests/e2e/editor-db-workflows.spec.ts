import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { newDocument, newField, newTable } from '@xtea/model';
import { expect, test } from './support/owner-test';
import { e2eDataRoot } from './support/data-root';
import { chooseFiles, pressFocused, reloadSettled, settled } from './support/settle';

const exact = (name: string) => ({ name, exact: true });

test('authors an empty definition, exports the active revision and compares and corrects a physical SQLite field', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Browser authored tables' } })
  ).json();
  const base = `/api/projects/${project.id}`;
  await page.goto('/#/projects/' + project.id + '/editor');
  await page.locator('.definition-tools').getByRole('button', exact('実行定義を追加')).click();
  await page.getByLabel('新しいサブシステムID', { exact: true }).fill('AUTHOR');
  await page.getByLabel('新しいサブシステム名', { exact: true }).fill('Author');
  await page.getByRole('button', exact('サブシステムを追加')).click();
  await page.getByRole('button', exact('設定を下書きに反映')).click();
  await page.getByText('実行テーブルと物理項目を編集', { exact: true }).click();
  await page.getByRole('button', exact('実行テーブルを追加')).click();
  await page.getByLabel('実行テーブル名', { exact: true }).fill('Inventory');
  await page.getByRole('combobox', exact('実行テーブルの所属')).selectOption('AUTHOR');
  await page.getByRole('button', exact('実行項目を追加')).click();
  await page
    .locator('summary')
    .filter({ hasText: /^FIELD_2 \/ 新しい項目$/ })
    .click();
  await page.getByRole('button', exact('FIELD_2 を上へ移動')).click();
  await page.getByText('キー・参照を編集', { exact: true }).click();
  await page.getByText('テーブル・項目の型と制約を編集', { exact: true }).click();
  await page.getByLabel('更新番号項目', { exact: true }).fill('*NONE');
  await page
    .getByRole('combobox', exact('編集する項目'))
    .selectOption({ label: '新しい項目 (FIELD_2)' });
  await page.getByLabel('列の表示名（ColumnName）', { exact: true }).fill('Issued label');
  await page.getByText('旧形式の出力属性', { exact: true }).click();
  await page.getByLabel('FormatVersion', { exact: true }).fill('1.2');
  await page.getByLabel('CurrencyTable', { exact: true }).fill('TABLE_1');
  await page.getByText(/ネイティブの拡張システム属性/).click();
  await page.getByLabel('拡張属性名', { exact: true }).fill('x-note');
  await page.getByLabel('拡張属性値', { exact: true }).fill('editor provenance');
  await page.getByRole('button', exact('拡張属性を下書きに設定')).click();
  await page.getByRole('button', exact('設定を下書きに反映')).click();
  await page.getByRole('button', exact('一覧を作る')).click();
  await page.getByLabel('Driver起動機能', { exact: true }).selectOption('FUNCTION_1');
  await page.getByRole('button', exact('実行に適用')).click();
  await page.getByRole('button', exact('バックアップして適用')).click();
  await expect(page.getByTestId('launch-identity')).toContainText('有効版 1');
  const list = page.getByRole('dialog', exact('Inventory一覧'));
  await list.getByRole('button', exact('閉じて戻る')).click();
  await expect(list).toBeHidden();
  await settled(page);
  await page.getByRole('link', exact('画面・ルールを設計')).click();
  await expect(page).toHaveURL(/\/editor$/);
  const download = page.waitForEvent('download');
  await page.getByRole('button', exact('有効版 1 のxeafをダウンロード')).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('active-1.xeaf');
  const xml = await readFile((await file.path())!, 'utf8');
  expect(xml).toMatch(
    /<Field\b(?=[^>]*\bID="FIELD_2")(?=[^>]*\bColumnName="Issued label")[^>]*>[\s\S]*<Field\b[^>]*\bID="ID"/,
  );
  expect(xml).toContain('FormatVersion="1.2"');
  expect(xml).toMatch(/CurrencyTable="[^"]+"/);
  expect(xml).toContain('x-note="editor provenance"');
  const { activeDocument } = await (await page.request.get(base + '/application')).json();
  const db = new DatabaseSync(join(e2eDataRoot(), project.id, 'data.sqlite3'));
  try {
    const physical = String(
      db
        .prepare('SELECT physical FROM xtea_table_bindings WHERE document=? AND table_id=?')
        .get(activeDocument, 'TABLE_1')?.physical,
    );
    const quoted = '"' + physical.replaceAll('"', '""') + '"';
    db.exec(`ALTER TABLE ${quoted} ADD COLUMN Extra TEXT CHECK (length(Extra) <= 10);
      CREATE INDEX local_extra ON ${quoted}(length(Extra)) WHERE Extra IS NOT NULL;
      CREATE INDEX local_order ON ${quoted}(FIELD_2 DESC)`);
  } finally {
    db.close();
  }
  await page.getByRole('button', exact('DB構造を照合')).click();
  const comparison = page.getByRole('dialog', exact('保存版とSQLiteの照合'));
  await expect(comparison.getByText(/定義外の物理項目 Extra/)).toBeVisible();
  await expect(
    comparison.getByText(/物理CHECK制約.*CHECK \(length\(Extra\) <= 10\)/),
  ).toBeVisible();
  await expect(
    comparison.getByText(/CREATE INDEX local_extra.*WHERE Extra IS NOT NULL/),
  ).toBeVisible();
  await comparison.getByRole('checkbox', { name: /TABLE_1\.Extra を補完/ }).check();
  await comparison.getByRole('checkbox', { name: /TABLE_1 索引 local_order を補完/ }).check();
  await comparison.getByRole('button', exact('選んだ物理項目を下書きに補完')).click();
  await expect(page.getByText('未保存の変更あり', { exact: true })).toBeVisible();
  expect(await (await page.request.get(base + '/application')).json()).toMatchObject({
    revision: 1,
    activeRevision: 1,
  });
  await page.getByRole('button', exact('設計を保存')).click();
  await expect(page.getByText('保存版 2', { exact: true })).toBeVisible();
  const saved = await (await page.request.get(base + '/application')).json();
  expect(
    saved.definition.documents.find((doc: { id: string }) => doc.id === activeDocument).tables[0]
      .fields,
  ).toContainEqual(expect.objectContaining({ id: 'Extra', type: 'LONG VARCHAR', nullable: true }));
  const corrected = await (await page.request.get(base + '/application')).json();
  expect(
    corrected.definition.documents.find((item: { id: string }) => item.id === activeDocument)
      .tables[0].keys,
  ).toContainEqual(
    expect.objectContaining({
      type: 'XK',
      fields: ['FIELD_2'],
      components: [{ field: 'FIELD_2', ascDesc: 'D' }],
    }),
  );
  await page.getByRole('link', exact('アプリを実行')).click();
  await expect(page.getByTestId('launch-identity')).toContainText('有効版 1');
});

test('refuses an incompatible selected PK, cancels a valid preview, then saves only the selected replacements', async ({
  page,
}) => {
  const native = (
    label: string,
    key: string,
  ) => `<System Name="${label}"><Subsystem ID="G" Name="Group"/>
  <Table ID="T" Name="${label}" SubsystemID="G"><Field ID="ID" Name="Key" Type="VARCHAR" Size="12" Nullable="F"/><Field ID="${label}" Name="${label}" Type="VARCHAR" Size="30"/><Key Type="PK" Fields="${key}"/></Table>
  <Function ID="Browse" Type="XF100" Name="${label}" SubsystemID="G" PrimaryTable="T"><Column DataSource="T.${label}"/></Function></System>`;
  const response = await page.request.post('/api/imports', {
    data: {
      name: 'Select and merge',
      files: [{ name: 'base.xeaf', base64: Buffer.from(native('Local', 'ID')).toString('base64') }],
    },
  });
  expect(response.ok()).toBe(true);
  const { project } = await response.json();
  const base = `/api/projects/${project.id}`;
  await page.goto('/#/projects/' + project.id + '/editor');
  const merge = page.getByRole('dialog', exact('xeafの選択マージ・置換'));
  const open = async (pk: string) => {
    await page.getByRole('button', exact('xeafを選択マージ')).click();
    await chooseFiles(merge.getByLabel('マージ元xeaf', { exact: true }), {
      name: 'donor.xeaf',
      mimeType: 'application/xml',
      buffer: Buffer.from(
        native('Donor', pk)
          .replace('<System ', '<System xmlns:ext="urn:donor" ')
          .replace(
            '<Field ID="Donor" Name="Donor" Type="VARCHAR" Size="30"/>',
            '<Field ID="Donor" Name="Donor" Type="VARCHAR" Size="30"><ext:Note>inside field</ext:Note></Field>',
          )
          .replace(
            '<Column DataSource="T.Donor"/>',
            '<Column DataSource="T.Donor"><NestedNote>inside column</NestedNote></Column>',
          )
          .replace('</Function>', '<VendorNote>opaque</VendorNote></Function>'),
      ),
    });
    await merge.getByRole('button', exact('マージ元を読み込む')).click();
    await merge.getByRole('combobox', exact('マージ先サブシステム')).selectOption('G');
    await merge.getByRole('listbox', exact('マージするテーブル')).selectOption('T');
    await merge.getByRole('listbox', exact('置換する機能')).selectOption('Browse');
    await merge.getByRole('button', exact('マージ差分を確認')).click();
    await expect(merge.getByRole('region', { name: 'マージ差分', exact: true })).toBeFocused();
  };
  await open('Donor');
  await expect(merge.getByText(/PK不一致/)).toBeVisible();
  await expect(merge.getByRole('button', exact('マージを下書きに反映'))).toBeDisabled();
  await merge.getByRole('button', exact('マージを取消')).click();
  await open('ID');
  await expect(merge.getByText('Function Browse', { exact: true })).toBeVisible();
  await merge.getByRole('button', exact('マージを取消')).click();
  expect(await (await page.request.get(base + '/application')).json()).toMatchObject({
    revision: 0,
  });
  await open('ID');
  await merge.getByRole('button', exact('マージを下書きに反映')).click();
  await page.getByRole('button', exact('設計を保存')).click();
  await expect(page.getByText('保存版 1', { exact: true })).toBeVisible();
  const { definition } = await (await page.request.get(base + '/application')).json();
  expect(definition.documents[0].tables[0].fields.map((field: { id: string }) => field.id)).toEqual(
    ['ID', 'Local', 'Donor'],
  );
  expect(definition.documents[0].functions[0].columns[0].source).toBe('T.Donor');
  const docId = definition.documents[0].id;
  const xml = await page.request.get(
    `${base}/application/export/${encodeURIComponent(docId)}?revision=1`,
  );
  expect(xml.ok()).toBe(true);
  const exported = await xml.text();
  expect(exported).toContain('<VendorNote xmlns:ext="urn:donor">opaque</VendorNote>');
  expect(exported).toContain('<NestedNote');
  expect(exported).toContain('inside column</NestedNote>');
  expect(exported).toContain('<ext:Note xmlns:ext="urn:donor">inside field</ext:Note>');
  await page.getByText('キー・参照を編集', { exact: true }).click();
  await page.getByLabel('テーブルのDeleteOperation', { exact: true }).fill('legacy-only');
  await page.getByRole('button', exact('設計を保存')).click();
  await expect(page.getByText('保存版 2', { exact: true })).toBeVisible();
  const edited = await page.request.get(
    `${base}/application/export/${encodeURIComponent(docId)}?revision=2`,
  );
  expect(await edited.text()).toContain('DeleteOperation="legacy-only"');
  await settled(page);
});

test('previews and cancels module removal, then archives only an inactive SQLite binding', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Module archive' } })
  ).json();
  const base = `/api/projects/${project.id}`;
  const archived = newDocument('runtime', 'ARCHIVE_SOURCE', 'Module to archive');
  const current = newDocument('runtime', 'CURRENT', 'Active alternate');
  const table = newTable('MODULE', 'Module');
  table.attributes.UpdateCounter = '*NONE';
  table.fields = [{ ...newField('ID', 'Identifier'), nullable: false }];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  archived.tables = [table];
  const saved = await page.request.put(base + '/application', {
    data: {
      revision: 0,
      definition: { formatVersion: 2, documents: [archived, current], mappings: [] },
    },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  for (const documentId of [archived.id, current.id]) {
    const { planToken } = await (
      await page.request.get(base + '/application/plan/' + documentId)
    ).json();
    const applied = await page.request.post(base + '/application/apply', {
      data: { revision: 1, documentId, planToken, confirmDestructive: true },
    });
    expect(applied.ok(), await applied.text()).toBe(true);
  }
  await page.goto('/#/projects/' + project.id + '/editor');
  await page.getByLabel('編集中の定義', { exact: true }).selectOption(archived.id);
  await page.getByRole('button', exact('DB構造を照合')).click();
  const comparison = page.getByRole('dialog', exact('保存版とSQLiteの照合'));
  await comparison.getByText(/MODULE \/ メインDB/).click();
  const preview = comparison.getByRole('button', exact('モジュール除去を確認: MODULE'));
  await preview.click();
  await expect(comparison.getByRole('region', { name: 'モジュール除去の差分' })).toBeFocused();
  await pressFocused(page, 'Escape');
  await expect(preview).toBeFocused();
  await expect(comparison.getByRole('button', exact('バックアップしてモジュール除去'))).toHaveCount(
    0,
  );
  await preview.click();
  await comparison.getByRole('button', exact('バックアップしてモジュール除去')).click();
  await expect(comparison.getByRole('status')).toContainText('MODULE の割当を除去しました');
  await expect(comparison.getByText(/テーブル不足/)).toBeVisible();
  await comparison.getByRole('button', exact('割当復元を確認')).click();
  await comparison.getByRole('button', exact('退避表の操作を取消')).click();
  await comparison.getByRole('button', exact('割当復元を確認')).click();
  await comparison.getByRole('button', exact('退避表の操作を確定')).click();
  await expect(comparison.getByRole('status')).toContainText('割当を復元');
  await comparison.getByText(/MODULE \/ メインDB/).click();
  await preview.click();
  await comparison.getByRole('button', exact('バックアップしてモジュール除去')).click();
  await comparison.getByRole('button', exact('物理削除を確認')).click();
  await comparison.getByRole('button', exact('退避表の操作を確定')).click();
  await expect(comparison.getByRole('status')).toContainText('物理表を削除');
  const create = comparison.getByRole('button', exact('モジュール単独作成を確認: MODULE'));
  await create.click();
  await comparison.getByRole('button', exact('作成を取消')).click();
  await create.click();
  await comparison.getByRole('button', exact('バックアップしてモジュール作成')).click();
  await expect(comparison.getByRole('status')).toContainText('MODULE のモジュールを作成しました');
  await expect(comparison.getByText(/テーブル不足/)).toHaveCount(0);
  const state = await (await page.request.get(base + '/application')).json();
  expect(state).toMatchObject({
    revision: 1,
    activeDocument: current.id,
    definition: {
      documents: [{ id: archived.id, tables: [{ id: table.id }] }, { id: current.id }],
    },
  });
  state.definition.documents[0].tables[0].fields.push({
    ...newField('EXTRA_NOTE', 'New note'),
    nullable: false,
    attributes: { WebDefault: 'backfill' },
  });
  const savedAppend = await page.request.put(base + '/application', {
    data: { revision: 1, definition: state.definition },
  });
  expect(savedAppend.ok(), await savedAppend.text()).toBe(true);
  await reloadSettled(page);
  await page.getByLabel('編集中の定義', { exact: true }).selectOption(archived.id);
  await page.getByRole('button', exact('DB構造を照合')).click();
  const alter = comparison.getByRole('button', exact('モジュール単独変更を確認: MODULE'));
  await alter.click();
  await expect(comparison.getByRole('region', { name: 'モジュール変更の差分' })).toContainText(
    "EXTRA_NOTE TEXT NOT NULL DEFAULT 'backfill'",
  );
  await comparison.getByRole('button', exact('変更を取消')).click();
  await alter.click();
  await comparison.getByRole('button', exact('バックアップしてモジュール変更')).click();
  await expect(comparison.getByRole('status')).toContainText('MODULE のモジュールを変更しました');
  await expect(comparison.getByText(/DB項目不足 EXTRA_NOTE/)).toHaveCount(0);
  const renamed = await (await page.request.get(base + '/application')).json();
  const field = renamed.definition.documents[0].tables[0].fields[1];
  field.attributes.WebRenameFrom = field.id;
  field.id = 'REVISED_NOTE';
  const savedRename = await page.request.put(base + '/application', {
    data: { revision: 2, definition: renamed.definition },
  });
  expect(savedRename.ok(), await savedRename.text()).toBe(true);
  await reloadSettled(page);
  await page.getByLabel('編集中の定義', { exact: true }).selectOption(archived.id);
  await page.getByRole('button', exact('DB構造を照合')).click();
  await alter.click();
  await expect(comparison.getByRole('region', { name: 'モジュール変更の差分' })).toContainText(
    'EXTRA_NOTE → REVISED_NOTE',
  );
  await comparison.getByRole('button', exact('バックアップしてモジュール変更')).click();
  await expect(comparison.getByRole('status')).toContainText('MODULE のモジュールを変更しました');
  await expect(comparison.getByRole('button', exact('割当復元を確認'))).toBeDisabled();
  await comparison.getByText(/MODULE \/ メインDB/).click();
  await comparison.getByRole('button', exact('モジュール物理削除を確認: MODULE')).click();
  const drop = comparison.getByRole('region', { name: 'モジュール除去の差分' });
  await expect(drop).toContainText(/物理表 .*全 \d+ 行を削除/);
  await drop.getByRole('button', exact('バックアップしてモジュール物理削除')).click();
  await expect(comparison.getByRole('status')).toContainText('MODULE の物理表を削除');
  await settled(page);
});
