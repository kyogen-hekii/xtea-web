import { expect, test } from './support/owner-test';
import { fieldEditorSummary } from './support/modeler-fields';
import { chooseFiles, reloadSettled } from './support/settle';
import {
  importedReferenceEditorFixture,
  referenceEditorFixture,
} from '../fixtures/reference-editor';

async function newDesign(page: import('@playwright/test').Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('Table authoring');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: '設計モデルを追加' }).click();
}
test('author, classify, copy independently, validate IDs and persist at a narrow viewport', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await newDesign(page);
  await page.getByRole('button', { name: 'テーブルを追加' }).click();
  await page.getByLabel('テーブルID').fill('INVENTORY');
  await page.getByLabel('テーブル名').fill('Inventory');
  await page.getByLabel('テーブルエイリアス').fill('STOCK');
  await page.getByLabel('テーブル一覧順').fill('020');
  await page.getByLabel('テーブル参照先ファイル').fill('source.xead');
  await page.getByLabel('テーブル説明').fill('First line\nSecond line');
  await page.getByRole('button', { name: 'テーブル属性を確定' }).click();
  await expect(page.getByLabel('テーブルID')).toHaveValue('INVENTORY');
  await expect(page.getByText('一次識別子 (読取専用)')).toContainText('ID');
  await page.getByRole('button', { name: 'テーブルをコピー' }).click();
  await expect(page.getByLabel('テーブルID')).toHaveValue('INVENTORY_COPY_1');
  await page.getByLabel('テーブル名').fill('Independent copy');
  await page.getByRole('button', { name: 'テーブル属性を確定' }).click();
  await page.getByLabel('テーブルID').fill('INVENTORY');
  await page.getByRole('button', { name: 'テーブル属性を確定' }).click();
  await expect(page.locator('.modeler-inspector > [role="alert"]')).toContainText('同じテーブルID');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  const project = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const state = await (await page.request.get(`/api/projects/${project}/application`)).json();
  expect(
    state.definition.documents
      .find((doc: { kind: string }) => doc.kind === 'design')
      .tables.map((table: { name: string }) => table.name),
  ).toEqual(['Inventory', 'Independent copy']);
  await reloadSettled(page);
  await page.getByLabel('編集中の定義').selectOption({ label: '新しい設計モデル / 設計モデル' });
  await expect(page.getByRole('button', { name: 'Independent copy' })).toBeVisible();
});

test('S08 a new Web runtime table accepts opaque attributes and reopens', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'プロジェクト名 必須', exact: true })
    .fill('S08 new table');
  await page.getByRole('button', { name: '作成する', exact: true }).click();
  await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
  await page.getByLabel('テーブル名', { exact: true }).fill('New opaque table');
  const editor = page.getByRole('group', { name: 'キー・参照の編集', exact: true });
  await editor.getByLabel('テーブルのRangeKey', { exact: true }).fill(';');
  await editor.getByLabel('テーブルのActiveWhere', { exact: true }).fill("STATE = 'unterminated");
  await page.getByRole('button', { name: 'テーブル属性を確定', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
  await reloadSettled(page);
  await page.locator('.react-flow__node[data-id="TABLE_1"]').click();
  await expect(editor.getByLabel('テーブルのRangeKey', { exact: true })).toHaveValue(';');
  await expect(editor.getByLabel('テーブルのActiveWhere', { exact: true })).toHaveValue(
    "STATE = 'unterminated",
  );
});

for (const imported of [false, true])
  test(`S08 ${imported ? 'imported' : 'Web'} table attributes survive Modeler metadata confirmation and history`, async ({
    page,
  }) => {
    const definition = imported
      ? importedReferenceEditorFixture('ModelerNative')
      : referenceEditorFixture('ModelerWeb');
    const doc = definition.documents[0]!;
    const table = doc.tables[0]!;
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'S08 Modeler' } })
    ).json();
    const base = '/api/projects/' + project.id;
    expect(
      (
        await page.request.put(base + '/application', {
          data: { revision: 0, definition },
        })
      ).ok(),
    ).toBe(true);
    await page.goto('/#/projects/' + project.id + '/modeler');
    await page.locator(`.react-flow__node[data-id="${table.id}"]`).click();
    const editor = page.getByRole('group', { name: 'キー・参照の編集', exact: true });
    await page.getByLabel('テーブルエイリアス', { exact: true }).fill('buffered alias');
    await editor.getByLabel('テーブルのRangeKey', { exact: true }).fill(';');
    await editor.getByLabel('テーブルのActiveWhere', { exact: true }).fill("STATE = 'unterminated");
    await page.getByRole('button', { name: 'テーブル属性を確定', exact: true }).click();
    await expect(editor.getByLabel('テーブルのRangeKey', { exact: true })).toHaveValue(';');
    await expect(editor.getByLabel('テーブルのActiveWhere', { exact: true })).toHaveValue(
      "STATE = 'unterminated",
    );
    await page.getByLabel('テーブルエイリアス', { exact: true }).fill('second alias');
    await page.getByRole('button', { name: 'テーブル属性を確定', exact: true }).click();
    await editor.getByLabel('テーブルのRangeKey', { exact: true }).fill('AFTER');
    await page.getByRole('button', { name: '定義を元に戻す', exact: true }).click();
    await expect(editor.getByLabel('テーブルのRangeKey', { exact: true })).toHaveValue(';');
    await page.getByRole('button', { name: '定義をやり直す', exact: true }).click();
    await expect(editor.getByLabel('テーブルのRangeKey', { exact: true })).toHaveValue('AFTER');
    await page.getByRole('button', { name: 'テーブル属性を確定', exact: true }).click();
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
    const saved = await (await page.request.get(base + '/application')).json();
    expect(saved.definition.documents[0].tables[0].attributes).toMatchObject({
      Alias: 'second alias',
      RangeKey: 'AFTER',
      ActiveWhere: "STATE = 'unterminated",
    });
    expect(saved.definition.documents[0].sourceTree).toBe(doc.sourceTree);
    await reloadSettled(page);
    await page.locator(`.react-flow__node[data-id="${table.id}"]`).click();
    await expect(editor.getByLabel('テーブルのRangeKey', { exact: true })).toHaveValue('AFTER');
    await expect(editor.getByLabel('テーブルのActiveWhere', { exact: true })).toHaveValue(
      "STATE = 'unterminated",
    );
  });

test('copied fields keep independent required constraints and safe field replacement', async ({
  page,
}) => {
  const xml = `<System Name="Constraints"><Table ID="T" Name="Base"><TableField ID="A" Name="Optional" NotNull="false"/><TableField ID="B" Name="Identifier" NotNull="true"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="B"/></TableKey></Table></System>`;
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'constraints.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('Constraints');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await page.getByRole('button', { name: 'Base' }).click();
  await page.getByRole('button', { name: 'テーブルをコピー' }).click();
  const optional = page
    .locator('.table-editor .field-definition')
    .filter({ has: page.locator(':scope > summary > strong', { hasText: /^Optional$/ }) });
  await fieldEditorSummary(optional).click();
  await optional.locator('label.check-label').filter({ hasText: '必須' }).locator('input').check();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  const project = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const first = await (await page.request.get(`/api/projects/${project}/application`)).json();
  expect(first.definition.documents[0].tables[0].fields[0].nullable).toBe(true);
  expect(first.definition.documents[0].tables[1].fields[0].nullable).toBe(false);
  if ((await optional.getAttribute('open')) === null) await fieldEditorSummary(optional).click();
  await optional.getByRole('button', { name: '項目を削除' }).click();
  await page.getByRole('button', { name: '項目を追加' }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  const state = await (await page.request.get(`/api/projects/${project}/application`)).json();
  const [original, copied] = state.definition.documents[0].tables;
  expect(original.fields.map((field: { id: string }) => field.id)).toEqual(['A', 'B']);
  expect(original.fields[0].nullable).toBe(true);
  expect(copied.fields.map((field: { id: string }) => field.id)).toEqual(['B', 'FIELD_2']);
  expect(copied.fields[0].nullable).toBe(false);
});

test('duplicate and ID-less native owners are selectable by provenance and edit independently', async ({
  page,
}) => {
  const xml = `<System Name="Duplicates"><Table ID="X" Name="First"><TableField ID="1" Name="First field"/></Table><Table ID="X" Name="Second"><TableField ID="2" Name="Second field"/></Table><Table Name="No identifier"/></System>`;
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'duplicates.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('Duplicates');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  const picker = page.getByLabel('テーブル定義を選ぶ');
  await expect(picker.locator('option')).toHaveCount(4);
  const second = await picker.locator('option').nth(2).getAttribute('value');
  await picker.selectOption(second!);
  await expect(page.getByLabel('テーブル名')).toHaveValue('Second');
  await page.getByLabel('テーブル名').fill('Edited second');
  await page.getByRole('button', { name: 'テーブル属性を確定' }).click();
  const first = await picker.locator('option').nth(1).getAttribute('value');
  await picker.selectOption(first!);
  await expect(page.getByLabel('テーブル名')).toHaveValue('First');
  const missing = await picker.locator('option').nth(3).getAttribute('value');
  await picker.selectOption(missing!);
  await expect(page.getByLabel('テーブル名')).toHaveValue('No identifier');
  await expect(page.getByLabel('テーブルID')).toHaveValue(/native:/);
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  const project = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const state = await (await page.request.get(`/api/projects/${project}/application`)).json();
  expect(state.definition.documents[0].tables.map((table: { name: string }) => table.name)).toEqual(
    ['First', 'Edited second', 'No identifier'],
  );
});

test('import: unknown type remains selectable; dependent deletion is rejected and source owner stays intact', async ({
  page,
}) => {
  const xml = `<System Name="Native"><TableType ID="M" Name="Master"/><Subsystem ID="S"><SubsystemTable TableID="T"/></Subsystem><Table ID="T" Name="Tracked" TableTypeID="UNKNOWN" SubsystemID="S" SynchFile="ref.xead" Extra="keep"><TableField ID="1" Name="Code"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="1"/></TableKey></Table><Function ID="F" Name="Reader"><IOTable ID="1" TableID="T"/></Function></System>`;
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'tables.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('Imported tables');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await page.getByRole('button', { name: 'Tracked' }).click();
  await expect(page.getByLabel('テーブルタイプ')).toHaveValue('UNKNOWN');
  await expect(page.getByLabel('テーブル参照先ファイル')).toHaveValue('ref.xead');
  await page.getByLabel('テーブルタイプ').selectOption('M');
  await page.getByRole('button', { name: 'テーブル属性を確定' }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  const project = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const state = await (await page.request.get(`/api/projects/${project}/application`)).json();
  expect(state.definition.documents[0].tables[0].attributes).toMatchObject({
    TableTypeID: 'M',
    Extra: 'keep',
    SynchFile: 'ref.xead',
  });
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'テーブル定義を削除' }).click();
  await expect(page.locator('.modeler-inspector > [role="alert"]')).toContainText('IOTable');
  await expect(page.getByLabel('テーブルID')).toHaveValue('T');
});
