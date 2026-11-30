import { test, expect, type Page } from './support/runtime-test';
import { chooseFiles, reloadSettled, settled } from './support/settle';
import { readRecords } from './support/read-records';
import { executionFixture } from '../fixtures/execution';
import { importedReferenceEditorFixture } from '../fixtures/reference-editor';
import { newField, newFunction, type ApplicationDefinition } from '@xtea/model';

async function openSchema(page: Page) {
  await page.getByText('キー・参照を編集', { exact: true }).click();
  await page.getByText('テーブル・項目の型と制約を編集', { exact: true }).click();
  return page.getByRole('group', { name: 'テーブル・項目の属性', exact: true });
}

async function saveDraft(page: Page) {
  const response = page.waitForResponse(
    (result) => result.url().endsWith('/application') && result.request().method() === 'PUT',
  );
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  expect((await response).ok()).toBe(true);
  await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
}

test('Edit physical types, virtual, image and BYTEA, then use the saved definition in a record form', async ({
  page,
}) => {
  const f = executionFixture('SchemaBrowser');
  f.table.fields.push(
    newField('CALC', 'Derived'),
    newField('PHOTO', 'Photo'),
    newField('DATA', 'Attachment'),
    newField('EXT', 'Extension'),
  );
  const edit = newFunction(f.document.id + '_Edit', f.table, 'XF200');
  f.document.functions = [edit];
  f.document.menus = [{ id: 'MAIN', name: 'Run', functions: [edit.id] }];
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Schema browser' } })
  ).json();
  const route = `/api/projects/${project.id}/application`;
  expect(
    (await page.request.put(route, { data: { revision: 0, definition: f.definition } })).ok(),
  ).toBe(true);
  await page.goto(`/#/projects/${project.id}/editor`);
  let schema = await openSchema(page);
  const select = () => schema.getByRole('combobox', { name: '編集する項目', exact: true });
  const type = () => schema.getByRole('combobox', { name: 'データ型', exact: true });
  await select().selectOption({ label: '説明 (NOTE)' });
  const declaration = schema.getByLabel(/DB型宣言から変換/);
  await declaration.fill('NUMBER(20,-2)');
  await expect(schema.getByText(/未対応の型宣言/)).toBeVisible();
  await schema.getByLabel('桁数', { exact: true }).fill('0');
  await declaration.fill(
    JSON.stringify({ DATA_TYPE: 2, TYPE_NAME: 'NUMBER', COLUMN_SIZE: 20, DECIMAL_DIGITS: 2 }),
  );
  await schema
    .getByRole('button', { name: 'DECIMAL に変換（20,2・制約を維持）', exact: true })
    .click();
  await expect(schema.getByLabel('桁数', { exact: true })).toHaveValue('20');
  await expect(schema.getByLabel('小数桁数', { exact: true })).toHaveValue('2');
  await schema.getByLabel('必須（NULL不可）', { exact: true }).check();
  await schema.getByLabel('更新不可（NoUpdate）', { exact: true }).check();
  await select().selectOption({ label: 'Derived (CALC)' });
  await schema.getByText('型オプション（TypeOptions）', { exact: true }).click();
  await schema.getByLabel('型オプションの原文', { exact: true }).fill('FUTURE(a,b)');
  await schema.getByLabel('VIRTUAL', { exact: true }).check();
  await expect(schema.getByRole('list', { name: '項目の診断' })).toContainText('FUTURE(a,b)');
  await select().selectOption({ label: 'Photo (PHOTO)' });
  await type().selectOption('CHAR');
  await schema.getByLabel('IMAGE', { exact: true }).check();
  await expect(schema).toContainText('単票での既定入力: image');
  await select().selectOption({ label: 'Attachment (DATA)' });
  await type().selectOption('BYTEA');
  await schema.getByLabel('BYTEA型項目', { exact: true }).selectOption('EXT');
  await select().selectOption({ label: 'Extension (EXT)' });
  await schema.getByLabel('VIRTUAL', { exact: true }).check();
  await select().selectOption({ label: 'Attachment (DATA)' });
  await expect(schema.getByText(/BYTEA型項目には同じテーブル/)).toBeVisible();
  await select().selectOption({ label: 'Extension (EXT)' });
  await schema.getByLabel('VIRTUAL', { exact: true }).uncheck();
  await select().selectOption({ label: 'Attachment (DATA)' });
  await page.getByRole('button', { name: '未保存の変更をDBと照合', exact: true }).click();
  const inspection = page.getByRole('dialog', { name: '未保存の変更とDBの照合' });
  await expect(inspection).toContainText('テーブルを作成');
  await expect(inspection.getByRole('button', { name: 'バックアップして適用' })).toHaveCount(0);
  expect((await (await page.request.get(route)).json()).revision).toBe(1);
  await inspection.getByRole('button', { name: '閉じる', exact: true }).last().click();
  await expect(schema.getByLabel('BYTEA型項目', { exact: true })).toHaveValue('EXT');
  await saveDraft(page);
  await reloadSettled(page);
  schema = await openSchema(page);
  await select().selectOption({ label: 'Attachment (DATA)' });
  await expect(schema.getByLabel('BYTEA型項目', { exact: true })).toHaveValue('EXT');
  const saved = await (await page.request.get(route)).json();
  const fields = (saved.definition as ApplicationDefinition).documents[0]!.tables[0]!.fields;
  expect(fields[2]).toMatchObject({
    type: 'DECIMAL',
    size: 20,
    scale: 2,
    nullable: false,
    attributes: { NoUpdate: 'T' },
  });
  expect(fields[3]).toMatchObject({
    virtual: true,
    attributes: { TypeOptions: 'FUTURE(a,b),VIRTUAL' },
  });
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await expect(page).toHaveURL(/\/run$/);
  await page.getByRole('button', { name: new RegExp(edit.id) }).click();
  await page.getByRole('button', { name: '新規登録', exact: true }).click();
  const dialog = page
    .getByRole('dialog')
    .filter({ has: page.getByLabel('Attachmentを選択', { exact: true }) });
  await expect(
    dialog.getByRole('button', { name: 'Photoの画像を選択', exact: true }),
  ).toBeVisible();
  await dialog.getByLabel('番号', { exact: true }).fill('1');
  await dialog.getByLabel('数量', { exact: true }).fill('2');
  await dialog.getByLabel('説明', { exact: true }).fill('123456789012345678.91');
  await chooseFiles(dialog.getByLabel('Attachmentを選択', { exact: true }), {
    name: 'empty.bin',
    mimeType: 'application/octet-stream',
    buffer: Buffer.alloc(0),
  });
  await expect(dialog.getByLabel('Attachmentの状態', { exact: true })).toHaveText('設定済み');
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await settled(page);
  const result = await readRecords(page, `/api/projects/${project.id}/execute/${edit.id}/records`, {
    settle: true,
  });
  expect(result.records[0].values).toMatchObject({
    [f.table.id + '.NOTE']: '123456789012345678.91',
    [f.table.id + '.DATA']: '',
  });
});

test('Imported table and field physical names save and reload with logical keys, aliases and opaque attributes intact', async ({
  page,
}) => {
  const definition = importedReferenceEditorFixture('ImportedSchema');
  const doc = definition.documents[0]!;
  const [entry, target] = doc.tables;
  const priorSize = target!.fields[0]!.size;
  const declaration = `CHAR VARYING(${priorSize})`;
  target!.fields[0]!.type = declaration;
  target!.fields[0]!.attributes.Type = declaration;
  target!.fields[0]!.attributes.PhysicalID = 'old_field';
  target!.attributes.ActiveWhere = 'not evaluated';
  doc.editorSystem!.subDBs = [
    { id: 'SNAPSHOT', attributes: { ID: 'SNAPSHOT', Name: 'jdbc:sqlite:provenance' } },
  ];
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Imported schema' } })
  ).json();
  const route = `/api/projects/${project.id}/application`;
  expect((await page.request.put(route, { data: { revision: 0, definition } })).ok()).toBe(true);
  await page.goto(`/#/projects/${project.id}/editor`);
  await page.getByText('キー・参照を編集', { exact: true }).click();
  await page.getByLabel('キー・参照のテーブル', { exact: true }).selectOption(target!.id);
  await page.getByLabel('テーブルの接続先', { exact: true }).selectOption('SNAPSHOT');
  await page.getByText('テーブル・項目の型と制約を編集', { exact: true }).click();
  const type = page.getByRole('combobox', { name: 'データ型', exact: true });
  await expect(type).toHaveValue(declaration);
  await page
    .getByRole('button', { name: `VARCHAR に変換（${priorSize},0・制約を維持）`, exact: true })
    .click();
  await expect(type).toHaveValue('VARCHAR');
  await page.getByLabel('物理テーブル名', { exact: true }).fill('catalog_snapshot');
  await page.getByLabel('物理項目名', { exact: true }).fill('key_space');
  await saveDraft(page);
  await reloadSettled(page);
  await page.getByText('キー・参照を編集', { exact: true }).click();
  await page.getByLabel('キー・参照のテーブル', { exact: true }).selectOption(target!.id);
  await page.getByText('テーブル・項目の型と制約を編集', { exact: true }).click();
  await expect(page.getByLabel('物理テーブル名', { exact: true })).toHaveValue('catalog_snapshot');
  await expect(page.getByLabel('物理項目名', { exact: true })).toHaveValue('key_space');
  const saved = (await (await page.request.get(route)).json()).definition as ApplicationDefinition;
  expect(saved.documents[0]!.tables[0]!.references).toEqual(entry!.references);
  expect(saved.documents[0]!.tables[1]!.keys).toEqual(target!.keys);
  expect(saved.documents[0]!.tables[1]!.attributes).toMatchObject({
    DB: 'SNAPSHOT',
    ModuleID: 'catalog_snapshot',
    ActiveWhere: 'not evaluated',
    Future: 'table',
  });
  expect(saved.documents[0]!.sourceTree).toBe(doc.sourceTree);
  const plan = await (await page.request.get(route + `/plan/${doc.id}`)).json();
  expect(plan.changes).toContainEqual(
    expect.objectContaining({
      table: target!.id,
      errors: [expect.stringContaining('SQLiteファイルが割り当てられていません')],
    }),
  );
});
