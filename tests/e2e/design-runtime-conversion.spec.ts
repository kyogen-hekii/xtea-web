import { expect, test, type Page } from './support/owner-test';
import type { ApplicationState } from '@xtea/model';
import { chooseFiles, reloadSettled, settled } from './support/settle';

async function state(page: Page): Promise<ApplicationState> {
  const id = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const response = await page.request.get(`/api/projects/${id}/application`);
  expect(response.ok()).toBe(true);
  return response.json();
}
async function save(page: Page) {
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('未保存の変更あり', { exact: true })).toHaveCount(0);
  await settled(page);
}
async function field(page: Page, id: string) {
  const panel = page
    .locator('.table-editor .field-definition')
    .filter({ has: page.getByLabel(id + ' の項目名', { exact: true }) });
  if ((await panel.getAttribute('open')) === null) await panel.locator(':scope > summary').click();
  return panel;
}
async function openConversion(page: Page) {
  await page.getByRole('button', { name: '設計から実行定義へ', exact: true }).click();
  return page.getByRole('dialog', { name: '設計から実行定義へ', exact: true });
}

test('Web Modeler designs compound parent/child keys and relation, previews/cancels/converts and continues to XF100 without applying data', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'プロジェクト名 必須', exact: true })
    .fill('Designed application');
  await page.getByRole('button', { name: '作成する', exact: true }).click();
  await page.getByRole('button', { name: '設計モデルを追加', exact: true }).click();
  await page.getByRole('button', { name: '共有データタイプ', exact: true }).click();
  for (const [index, name] of ['Tenant', 'Document', 'Line'].entries()) {
    await page.getByRole('button', { name: 'データタイプを追加', exact: true }).click();
    await page.getByLabel('データタイプ名', { exact: true }).fill(name);
    await page.getByLabel('データタイプの桁', { exact: true }).fill(String(10 + index));
    await page.getByLabel('データタイプのSQL表現', { exact: true }).fill(`VARCHAR(${10 + index})`);
    await page.getByRole('button', { name: '影響を確認', exact: true }).click();
    await page.getByRole('button', { name: '変更を確定', exact: true }).click();
  }
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  for (const [index, name] of ['Orders', 'Lines'].entries()) {
    await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
    await page.getByLabel('テーブル名', { exact: true }).fill(name);
    for (let i = 0; i < index + 1; i++)
      await page.getByRole('button', { name: '項目を追加', exact: true }).click();
    for (const [i, id] of ['ID', 'FIELD_2', ...(index ? ['FIELD_3'] : [])].entries()) {
      const panel = await field(page, id);
      await panel
        .getByLabel(id + ' の共有データタイプ', { exact: true })
        .selectOption('DOMAIN_' + (i + 1));
      await panel.getByRole('checkbox', { name: '主キー', exact: true }).check();
      await panel.getByRole('checkbox', { name: '必須', exact: true }).check();
      await panel
        .getByLabel(id + ' のエイリアス', { exact: true })
        .fill(['TENANT', 'DOCUMENT', 'LINE'][i]!);
      await panel.getByRole('button', { name: '項目属性を確定', exact: true }).click();
    }
  }
  await page.getByRole('button', { name: 'Fit View', exact: true }).click();
  await page
    .locator('.react-flow__node[data-id="TABLE_1"] .react-flow__handle-right')
    .dragTo(page.locator('.react-flow__node[data-id="TABLE_2"] .react-flow__handle-left'));
  const relation = page.getByRole('dialog', { name: 'テーブルの関連を追加', exact: true });
  await relation.getByLabel('起点キー', { exact: true }).selectOption('1');
  await relation.getByLabel('関連先キー', { exact: true }).selectOption('1');
  await expect(relation.getByRole('status')).toContainText('親子 (FAMILY)');
  await relation.getByRole('button', { name: '関連を追加', exact: true }).click();
  await save(page);
  const before = await state(page);
  const design = before.definition.documents.find((doc) => doc.kind === 'design')!;
  expect(design.tables.map((table) => table.keys[0]!.fields)).toEqual([
    ['ID', 'FIELD_2'],
    ['ID', 'FIELD_2', 'FIELD_3'],
  ]);
  let dialog = await openConversion(page); // reachable directly from Modeler
  await dialog.getByRole('button', { name: '変換内容を確認', exact: true }).click();
  await expect(dialog.getByRole('region', { name: '設計変換プレビュー' })).toContainText(
    'TABLE_2/ID → TABLE_2/TENANT',
  );
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await dialog.getByRole('button', { name: '変換をキャンセル', exact: true }).click();
  await expect(page.getByRole('button', { name: '設計を保存', exact: true })).toBeDisabled();
  expect(await state(page)).toEqual(before);
  await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
  await page.getByLabel('編集中の定義', { exact: true }).selectOption(design.id);
  dialog = await openConversion(page); // also reachable from screen/rule design
  await dialog.getByLabel('TABLE_1 の実行テーブルID', { exact: true }).fill('ORDERS');
  await dialog.getByLabel('TABLE_2 の実行テーブルID', { exact: true }).fill('LINES');
  await dialog.getByRole('button', { name: '変換内容を確認', exact: true }).click();
  await dialog.getByRole('button', { name: '変換を下書きに反映', exact: true }).click();
  await expect(
    page.getByLabel('編集中の定義', { exact: true }).locator('option:checked'),
  ).toContainText('実行定義');
  await page.getByRole('button', { name: '一覧を作る', exact: true }).click();
  await save(page);
  const converted = await state(page);
  const runtime = converted.definition.documents.find((doc) =>
    doc.functions.some((fn) => fn.type === 'XF100'),
  )!;
  expect(converted.activeRevision).toBeNull();
  expect(converted.definition.documents.find((doc) => doc.id === design.id)).toEqual(design);
  expect(runtime.tables.map((table) => table.id)).toEqual(['ORDERS', 'LINES']);
  expect(runtime.tables[0]!.keys[0]!.fields).toEqual(['TENANT', 'DOCUMENT']);
  expect(runtime.tables[1]!.keys[0]!.fields).toEqual(['TENANT', 'DOCUMENT', 'LINE']);
  expect(runtime.tables[1]!.references[0]).toMatchObject({
    target: 'ORDERS',
    fields: ['LINES.TENANT', 'LINES.DOCUMENT'],
    targetFields: ['TENANT', 'DOCUMENT'],
    enforce: false,
  });
  expect(
    converted.definition.designConversions![0]!.entries.filter((entry) => entry.kind === 'field'),
  ).toHaveLength(5);
  await reloadSettled(page);
  await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
  await page.getByLabel('編集中の定義', { exact: true }).selectOption(runtime.id);
  await expect(page.locator('.function-browser')).toContainText('XF100');
  dialog = await openConversion(page);
  await expect(dialog.getByLabel('TABLE_1 の実行テーブルID', { exact: true })).toHaveValue(
    'ORDERS',
  );
  await dialog.getByRole('button', { name: '変換内容を確認', exact: true }).click();
  await expect(dialog.getByRole('region', { name: '設計変換プレビュー' })).toContainText(
    '0 件の差分',
  );
  await dialog.getByRole('button', { name: '変換をキャンセル', exact: true }).click();
  await page.getByText('関連Modeler設計', { exact: true }).click();
  await expect(page.getByRole('button', { name: 'この設計を開く', exact: true })).toHaveCount(2);
  await page.getByRole('button', { name: 'この設計を開く', exact: true }).first().click();
  await expect(page.getByLabel('編集中の定義', { exact: true })).toHaveValue(design.id);
  await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
  await expect(page.getByLabel('編集中の定義', { exact: true })).toHaveValue(runtime.id);
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await expect(page.getByTestId('launch-identity')).toBeVisible();
  await expect(page.locator('.runner-layout')).toContainText('Orders一覧');
  expect((await state(page)).activeDocument).toBe(runtime.id);
});

test('imported design reports unsupported SQL visibly, stays editable, then converts/repeats differences while preserving source and removed runtime fields', async ({
  page,
}) => {
  const xml = `<System Name="Imported model"><DataType ID="d" Name="Code" BasicType="String" Length="10" SQLExpression="TIMETZ"/><Table ID="internal" Name="Imported records" SortKey="RECORDS"><TableField ID="key" Name="Code" Alias="CODE" DataTypeID="d" NotNull="true"/><TableField ID="extra" Name="Extra" Alias="EXTRA" DataTypeID="d"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="key"/></TableKey></Table><FunctionType ID="list" SortKey="XF100" Name="List"/><Function ID="design-list" SortKey="NATIVE_LIST" Name="Native list" FunctionTypeID="list"><IOTable ID="1" TableID="internal" Position="PRIMARY"/></Function></System>`;
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む', exact: true }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'design.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page
    .getByRole('textbox', { name: 'プロジェクト名 必須', exact: true })
    .fill('Imported conversion');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await settled(page);
  const original = await state(page);
  const designId = original.definition.documents[0]!.id;
  let dialog = await openConversion(page);
  await dialog.getByRole('button', { name: '変換内容を確認', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText(
    'tables[internal]/fields[key]/domain[d]/SQLExpression',
  );
  await expect(dialog.getByRole('alert')).toContainText('TIMETZ');
  await expect(
    dialog.getByRole('button', { name: '変換を下書きに反映', exact: true }),
  ).toBeDisabled();
  await dialog.getByRole('button', { name: '変換をキャンセル', exact: true }).click();
  expect(await state(page)).toEqual(original);
  await page.getByRole('button', { name: '共有データタイプ', exact: true }).click();
  await page.getByRole('button', { name: 'Code (d)', exact: true }).click();
  await page.getByLabel('データタイプのSQL表現', { exact: true }).fill('VARCHAR(10)');
  await page.getByRole('button', { name: '影響を確認', exact: true }).click();
  await page.getByRole('button', { name: '変更を確定', exact: true }).click();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  dialog = await openConversion(page);
  await dialog.getByRole('checkbox', { name: 'design-list / Native list', exact: true }).check();
  await dialog.getByRole('button', { name: '変換内容を確認', exact: true }).click();
  await expect(dialog.getByRole('region', { name: '設計変換プレビュー' })).toContainText(
    'function: design-list/design-list → functions/NATIVE_LIST',
  );
  await expect(dialog.getByRole('region', { name: '設計変換プレビュー' })).toContainText(
    '元ノード:',
  );
  await dialog.getByRole('button', { name: '変換を下書きに反映', exact: true }).click();
  await save(page);
  const first = await state(page);
  const runtimeId = first.definition.documents[1]!.id;
  expect(first.definition.documents[1]!.functions[0]).toMatchObject({
    id: 'NATIVE_LIST',
    type: 'XF100',
    table: 'RECORDS',
  });
  await page.getByRole('link', { name: 'モデルを設計', exact: true }).click();
  await page.getByLabel('編集中の定義', { exact: true }).selectOption(designId);
  await page.locator('.table-selector button').filter({ hasText: 'Imported records' }).click();
  await page.getByLabel('テーブル名', { exact: true }).fill('Changed records');
  const extra = await field(page, 'extra');
  await extra.getByRole('button', { name: '項目を削除', exact: true }).click();
  await save(page);
  dialog = await openConversion(page);
  await expect(dialog.getByLabel('変換先の実行定義')).toHaveValue(runtimeId);
  await dialog.getByRole('checkbox', { name: 'design-list / Native list', exact: true }).check();
  await dialog.getByRole('button', { name: '変換内容を確認', exact: true }).click();
  await expect(dialog.getByRole('region', { name: '設計変換プレビュー' })).toContainText(
    '設計から除去・実行は保持',
  );
  await expect(dialog.getByRole('region', { name: '設計変換プレビュー' })).toContainText(
    'RECORDS/fields[EXTRA]',
  );
  await dialog.getByRole('button', { name: '変換を下書きに反映', exact: true }).click();
  await save(page);
  await reloadSettled(page);
  const final = await state(page);
  expect(final.activeRevision).toBeNull();
  expect(final.definition.documents.find((doc) => doc.id === runtimeId)!.tables[0]).toMatchObject({
    name: 'Changed records',
    fields: [{ id: 'CODE' }, { id: 'EXTRA' }],
  });
  expect(final.definition.documents.find((doc) => doc.id === designId)!.sourceTree).toBe(
    original.definition.documents[0]!.sourceTree,
  );
  expect(final.definition.designConversions![0]!.entries).toContainEqual(
    expect.objectContaining({
      kind: 'field',
      designId: 'extra',
      runtimeId: 'EXTRA',
      retained: true,
    }),
  );
});
