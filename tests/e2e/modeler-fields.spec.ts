import { expect, test, type Page } from './support/owner-test';
import { chooseFiles, reloadSettled, pressKey, settled } from './support/settle';

const projectId = (page: Page) => /#\/projects\/([^/]+)/.exec(page.url())![1]!;
async function state(page: Page) {
  return (await page.request.get(`/api/projects/${projectId(page)}/application`)).json();
}
async function save(page: Page) {
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
}
async function imported(page: Page, xml: string, name = 'fields.xead') {
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name,
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('Native fields');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
}
async function selectTable(page: Page, name: string) {
  const picker = page.getByLabel('テーブル定義を選ぶ');
  const value = await picker.locator('option').filter({ hasText: name }).getAttribute('value');
  await picker.selectOption(value!);
}

test('Web field copy uses keyboard selection/activation, source-relative insertion and single undo/redo, then reload', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('Web field copy');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: '設計モデルを追加' }).click();
  await page.getByRole('button', { name: 'テーブルを追加' }).click();
  await page.getByRole('button', { name: '項目を追加', exact: true }).click();
  await save(page);
  const before = (await state(page)).definition.documents.find(
    (doc: { kind: string }) => doc.kind === 'design',
  );
  await page.getByText('項目をコピー', { exact: true }).click();
  await pressKey(
    page.getByRole('checkbox', { name: 'ID をコピー対象にする', exact: true }),
    'Space',
  );
  await pressKey(page.getByRole('button', { name: '選択した項目をコピー', exact: true }), 'Enter');
  await expect(page.locator('.table-editor .field-definition summary > strong')).toHaveText([
    '識別子',
    '識別子 のコピー',
    '新しい項目',
  ]);
  await page.getByRole('button', { name: '定義を元に戻す', exact: true }).click();
  await expect(page.locator('.table-editor .field-definition')).toHaveCount(2);
  await expect(page.getByRole('button', { name: '定義を元に戻す', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '定義をやり直す', exact: true }).click();
  await expect(page.locator('.table-editor .field-definition')).toHaveCount(3);
  await save(page);
  const saved = (await state(page)).definition.documents.find(
    (doc: { kind: string }) => doc.kind === 'design',
  );
  expect(saved.tables[0].keys).toEqual(before.tables[0].keys);
  expect(saved.tables[0].fields[1].domainId).toBe(before.tables[0].fields[0].domainId);
  expect(saved.tables[0].fields[1].type).toBe(before.tables[0].fields[0].type);
  expect(new Set(saved.tables[0].fields.map((field: { id: string }) => field.id)).size).toBe(3);
  await reloadSettled(page);
  await page.getByLabel('編集中の定義').selectOption({ label: '新しい設計モデル / 設計モデル' });
  await selectTable(page, '新しいテーブル');
  await expect(page.locator('.table-editor .field-definition summary > strong')).toHaveText([
    '識別子',
    '識別子 のコピー',
    '新しい項目',
  ]);
});

test('imported multiple fields copy by mouse to a target position, preserve domains/attributes/IO and save/reload', async ({
  page,
}) => {
  await imported(
    page,
    '<System Name="Copy"><DataType ID="D" Name="Shared" BasicType="String" Length="10" Decimal="0"/><Table ID="T" Name="Source"><TableField ID="A" Name="Key" DataTypeID="D" Alias="NRKEY" NotNull="true" NoUpdate="true" Default="42" Extra="retain"/><TableField ID="B" Name="Value" DataTypeID="D"/><TableKey ID="K" Type="PK"><TableKeyField FieldID="A"/></TableKey></Table><Table ID="U" Name="Target"><TableField ID="FIELD_1" Name="Existing" DataTypeID="D"/></Table><Function ID="F" Name="Read"><IOTable ID="IO" TableID="U"><IOTableField FieldID="FIELD_1" Descriptions="existing"/></IOTable></Function></System>',
  );
  await selectTable(page, 'Source');
  await page.getByText('項目をコピー', { exact: true }).click();
  await page.getByRole('checkbox', { name: 'A をコピー対象にする', exact: true }).check();
  await page.getByRole('checkbox', { name: 'B をコピー対象にする', exact: true }).check();
  await page.getByLabel('項目のコピー先テーブル').selectOption('U');
  await page.getByLabel('項目のコピー挿入位置').selectOption('0');
  await page.getByRole('button', { name: '選択した項目をコピー', exact: true }).click();
  await selectTable(page, 'Target');
  await expect(page.locator('.table-editor .field-definition summary > strong')).toHaveText([
    'Key のコピー',
    'Value のコピー',
    'Existing',
  ]);
  await page.getByRole('button', { name: '定義を元に戻す', exact: true }).click();
  await expect(page.locator('.table-editor .field-definition')).toHaveCount(1);
  await page.getByRole('button', { name: '定義をやり直す', exact: true }).click();
  await expect(page.locator('.table-editor .field-definition')).toHaveCount(3);
  await save(page);
  await settled(page);
  const saved = (await state(page)).definition.documents[0];
  expect(saved.tables[0].fields).toHaveLength(2);
  expect(saved.tables[1].fields[0]).toMatchObject({
    id: 'FIELD_2',
    domainId: 'D',
    nullable: false,
    attributes: { Alias: 'NRKEY', NoUpdate: 'true', Default: '42', Extra: 'retain' },
  });
  expect(saved.tables[1].keys).toEqual([]);
  const ios = saved.nativeDefinitions.entries.filter(
    (entry: { kind: string }) => entry.kind === 'IOTableField',
  );
  expect(ios).toHaveLength(3);
  expect(ios.slice(1).map((entry: { attributes: unknown }) => entry.attributes)).toEqual([
    { FieldID: 'FIELD_2', Descriptions: '' },
    { FieldID: 'FIELD_3', Descriptions: '' },
  ]);
  await reloadSettled(page);
  await selectTable(page, 'Target');
  await expect(page.locator('.table-editor .field-definition summary > strong')).toHaveText([
    'Key のコピー',
    'Value のコピー',
    'Existing',
  ]);
});

test('runtime Web BYTEA companion survives type switching, save and reload alongside scalar field edits', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('Binary definition');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: 'テーブルを追加' }).click();
  await page.getByRole('button', { name: '項目を追加', exact: true }).click();
  const field = page.locator('.table-editor .field-definition').nth(1);
  await field.locator('summary').click();
  await page.getByLabel('FIELD_2 の項目名', { exact: true }).fill('Attachment');
  await page.getByLabel('FIELD_2 の型', { exact: true }).selectOption('BYTEA');
  await page.getByLabel('FIELD_2 のBYTEA型項目', { exact: true }).fill('ID');
  await page.getByLabel('FIELD_2 の型', { exact: true }).selectOption('BLOB');
  await expect(page.getByLabel('FIELD_2 のBYTEA型項目', { exact: true })).toHaveValue('ID');
  await page.getByLabel('FIELD_2 の型', { exact: true }).selectOption('BYTEA');
  await expect(field).toContainText('未対応');
  await expect(field).toContainText('ファイル選択で入出力できます');
  await expect(field).toContainText('JDBC互換は未検証');
  await expect(field).toContainText('外部編集の自動反映は未対応');
  await save(page);
  let saved = await state(page);
  expect(
    saved.definition.documents.find((doc: { kind: string }) => doc.kind === 'runtime').tables[0]
      .fields[1],
  ).toMatchObject({
    name: 'Attachment',
    type: 'BYTEA',
    attributes: { ByteaTypeField: 'ID' },
  });
  expect(saved.activeRevision).toBeNull();
  await reloadSettled(page);
  await selectTable(page, '新しいテーブル');
  await page.locator('.table-editor .field-definition').nth(1).locator('summary').click();
  await expect(page.getByLabel('FIELD_2 のBYTEA型項目', { exact: true })).toHaveValue('ID');
  await page.locator('.table-editor .field-definition').first().locator('summary').click();
  await page.getByLabel('ID の長さ', { exact: true }).fill('24');
  await page.getByLabel('FIELD_2 の長さ', { exact: true }).fill('48');
  await save(page);
  saved = await state(page);
  const runtimeFields = saved.definition.documents.find(
    (doc: { kind: string }) => doc.kind === 'runtime',
  ).tables[0].fields;
  expect(runtimeFields[0]).toMatchObject({ id: 'ID', size: 24, attributes: { Size: '24' } });
  expect(runtimeFields[1]).toMatchObject({
    size: 48,
    attributes: { ByteaTypeField: 'ID', Size: '48' },
  });
  await reloadSettled(page);
  await selectTable(page, '新しいテーブル');
  await page.locator('.table-editor .field-definition').first().locator('summary').click();
  await expect(page.getByLabel('ID の長さ', { exact: true })).toHaveValue('24');
  await page.locator('.table-editor .field-definition').nth(1).locator('summary').click();
  await expect(page.getByLabel('FIELD_2 の長さ', { exact: true })).toHaveValue('48');
  await expect(page.getByLabel('FIELD_2 のBYTEA型項目', { exact: true })).toHaveValue('ID');
});

test('imported BYTEA companion is editable and retained without replacing native source metadata', async ({
  page,
}) => {
  const xml =
    '<System Name="Attachments"><Table ID="T" Name="Documents"><Field ID="ID" Name="Key" Type="CHAR" Size="8"/><Field ID="DATA" Name="Attachment" Type="BYTEA" ByteaTypeField="ID" Future="retain"/><Field ID="EXT" Name="Extension" Type="CHAR" Size="8"/><Key Type="PK" Fields="ID"/></Table><Function ID="F" Name="List" Type="XF100" PrimaryTable="T"><Column DataSource="T.ID"/></Function></System>';
  await imported(page, xml, 'binary.xeaf');
  await selectTable(page, 'Documents');
  await page.locator('.table-editor .field-definition').nth(1).locator('summary').click();
  await expect(page.getByLabel('DATA のBYTEA型項目', { exact: true })).toHaveValue('ID');
  await page.getByLabel('DATA のBYTEA型項目', { exact: true }).fill('EXT');
  await page.getByLabel('DATA の長さ', { exact: true }).fill('42');
  await save(page);
  const saved = await state(page);
  expect(
    saved.definition.documents[0].tables[0].fields.find((f: { id: string }) => f.id === 'DATA'),
  ).toMatchObject({
    size: 42,
    attributes: { ByteaTypeField: 'EXT', Size: '42', Future: 'retain' },
  });
  expect(saved.definition.documents[0].sourceTree).toContain('ByteaTypeField');
  await reloadSettled(page);
  await selectTable(page, 'Documents');
  await page.locator('.table-editor .field-definition').nth(1).locator('summary').click();
  await expect(page.getByLabel('DATA のBYTEA型項目', { exact: true })).toHaveValue('EXT');
  await expect(page.getByLabel('DATA の長さ', { exact: true })).toHaveValue('42');
});

test('whole Web field editing at narrow width: attributes confirm/cancel, type/required, add/remove/reorder and pending-save guards survive reload without apply', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('Field authoring');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: '設計モデルを追加' }).click();
  await page.getByRole('button', { name: 'テーブルを追加' }).click();
  await page.getByRole('button', { name: '項目を追加', exact: true }).click();
  const field = page.locator('.table-editor .field-definition').nth(1);
  await field.locator('summary').click();
  await page.getByLabel('FIELD_2 の項目名', { exact: true }).fill('Amount');
  await page.getByLabel('FIELD_2 の型', { exact: true }).selectOption('DECIMAL');
  await page.getByLabel('FIELD_2 の長さ', { exact: true }).fill('12');
  await page.getByLabel('FIELD_2 の小数桁', { exact: true }).fill('2');
  await field.getByRole('checkbox', { name: '必須', exact: true }).uncheck();
  await page.getByLabel('FIELD_2 の項目ID').fill('ID');
  await field.getByRole('button', { name: '項目属性を確定' }).click();
  await expect(field.getByRole('alert')).toContainText('重複');
  await field.getByRole('button', { name: '項目属性を取消' }).click();
  await expect(page.getByLabel('FIELD_2 の項目ID')).toHaveValue('FIELD_2');
  await page.getByLabel('FIELD_2 のエイリアス').fill('CANCELLED');
  await page.getByRole('button', { name: 'FIELD_2 を上へ移動', exact: true }).click();
  await expect(page.getByLabel('FIELD_2 のエイリアス')).toHaveValue('CANCELLED');
  await page.getByRole('button', { name: 'FIELD_2 を下へ移動', exact: true }).click();
  await field.getByRole('button', { name: '項目属性を取消' }).click();
  await expect(page.getByLabel('FIELD_2 のエイリアス')).toHaveValue('');
  for (const type of ['NATIVE', 'INHERITED', 'DERIVABLE']) {
    await page.getByLabel('FIELD_2 の属性区分').selectOption(type);
    await field.getByRole('button', { name: '項目属性を確定' }).click();
  }
  await page.getByLabel('FIELD_2 の項目ID').fill('VALUE');
  await page.getByLabel('FIELD_2 のエイリアス').fill('NRVALUE');
  await page.getByLabel('FIELD_2 の既定値').fill('12.50');
  await page.getByLabel('FIELD_2 の更新不可').check();
  await page.getByLabel('FIELD_2 のモデル表示').uncheck();
  await page.getByLabel('FIELD_2 の項目説明').fill('First line\nSecond line');
  await field.getByRole('button', { name: '項目属性を確定' }).click();
  await expect(page.getByLabel('VALUE の項目ID')).toHaveValue('VALUE');
  await expect(page.locator('.model-table-node .model-table-fields')).not.toContainText('Amount');
  await page.getByRole('button', { name: 'VALUE を上へ移動', exact: true }).click();
  await expect(page.locator('.table-editor .field-definition summary > strong')).toHaveText([
    'Amount',
    '識別子',
  ]);
  await page.getByRole('button', { name: '項目を追加', exact: true }).click();
  const extra = page.locator('.table-editor .field-definition').last();
  await extra.locator('summary').click();
  await extra.getByRole('button', { name: '項目を削除', exact: true }).click();
  await expect(page.locator('.table-editor .field-definition')).toHaveCount(2);
  const id = projectId(page);
  let release!: () => void;
  let persisted!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const savedOnServer = new Promise<void>((resolve) => {
    persisted = resolve;
  });
  await page.route(`**/api/projects/${id}/application`, async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    const response = await route.fetch();
    persisted();
    await hold;
    await route.fulfill({ response });
  });
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  try {
    await savedOnServer;
    await expect(page.getByRole('button', { name: '項目を追加', exact: true })).toBeDisabled();
    await expect(page.getByLabel('VALUE の項目ID')).toBeDisabled();
    await expect(
      page.getByRole('button', { name: 'VALUE を下へ移動', exact: true }),
    ).toBeDisabled();
  } finally {
    release();
  }
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  const saved = await state(page);
  expect(saved.activeRevision).toBeNull();
  const design = saved.definition.documents.find((doc: { kind: string }) => doc.kind === 'design');
  expect(design.tables[0].fields[0]).toMatchObject({
    id: 'VALUE',
    name: 'Amount',
    type: 'DECIMAL',
    size: 12,
    scale: 2,
    nullable: true,
    description: 'First line\nSecond line',
    attributes: {
      Alias: 'NRVALUE',
      AttributeType: 'DERIVABLE',
      NoUpdate: 'true',
      ShowOnModel: 'false',
      Default: '12.50',
      SortKey: '0010',
    },
  });
  await reloadSettled(page);
  await page.getByLabel('編集中の定義').selectOption({ label: '新しい設計モデル / 設計モデル' });
  await selectTable(page, '新しいテーブル');
  await page.locator('.table-editor .field-definition').first().locator('summary').click();
  await expect(page.getByLabel('VALUE の属性区分')).toHaveValue('DERIVABLE');
  await expect(page.getByLabel('VALUE の長さ', { exact: true })).toHaveValue('12');
  await expect(page.getByLabel('VALUE の小数桁', { exact: true })).toHaveValue('2');
  await expect(page.getByLabel('VALUE の項目説明')).toHaveValue('First line\nSecond line');
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  expect(overflow).toBe(false);
});

test('imported native properties, unknown metadata, PK effective rules and dependency errors remain intact across save/reload and API writes', async ({
  page,
}) => {
  const xml =
    '<System Name="Native"><DataType ID="D" Name="Shared" BasicType="String" Length="10" Decimal="0" Extra="domain"/><Table ID="T" Name="Table"><TableField ID="A" Name="Key" DataTypeID="D" AttributeType="INHERITED" NotNull="false" NoUpdate="false" ShowOnModel="false" Default="x" Descriptions="one#EOL#two" SortKey="0010" Extra="keep"><Future Value="child"/></TableField><TableField ID="B" Name="Editable" DataTypeID="D" AttributeType="FUTURE" ShowOnModel="true" SortKey="0020" Extra="editable"/><TableField ID="C" Name="Used" DataTypeID="D" SortKey="0030"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="A"/></TableKey></Table><Function ID="F" Name="Reader"><IOTable ID="1" TableID="T"><IOTableField FieldID="C" Descriptions="required operation"/></IOTable></Function></System>';
  await imported(page, xml);
  await selectTable(page, 'Table');
  const key = page.locator('.table-editor .field-definition').first();
  await key.locator('summary').click();
  await expect(page.getByLabel('A の更新不可')).toBeChecked();
  await expect(page.getByLabel('A の更新不可')).toBeDisabled();
  await expect(key.getByRole('checkbox', { name: '必須', exact: true })).not.toBeChecked();
  await key.getByRole('checkbox', { name: '必須', exact: true }).check();
  await key.getByRole('checkbox', { name: '必須', exact: true }).uncheck();
  await expect(page.getByLabel('A の項目説明')).toHaveValue('one\ntwo');
  await expect(page.getByLabel('A のモデル表示')).not.toBeChecked();
  await expect(page.locator('.model-table-node .model-table-fields')).toContainText('Key');
  await expect(key.getByRole('button', { name: '項目を削除', exact: true })).toBeDisabled();
  const editable = page.locator('.table-editor .field-definition').nth(1);
  await editable.locator('summary').click();
  await expect(page.getByLabel('B の属性区分')).toHaveValue('FUTURE');
  await expect(page.getByLabel('B の属性区分')).toContainText('不明: FUTURE');
  await page.getByLabel('B の項目ID').fill('RENAMED');
  await page.getByLabel('B のエイリアス').fill('NEWCOL');
  await page.getByLabel('B の属性区分').selectOption('NATIVE');
  await editable.getByRole('button', { name: '項目属性を確定' }).click();
  const used = page.locator('.table-editor .field-definition').last();
  await used.locator('summary').click();
  await expect(used.getByRole('button', { name: '項目を削除', exact: true })).toBeDisabled();
  await save(page);
  const saved = await state(page);
  const doc = saved.definition.documents[0];
  expect(doc.tables[0].fields[0]).toMatchObject({
    nullable: true,
    attributes: { Extra: 'keep', NoUpdate: 'false', ShowOnModel: 'false' },
  });
  expect(doc.tables[0].fields[1]).toMatchObject({
    id: 'RENAMED',
    sourceNodeId: expect.any(String),
    domainId: 'D',
    attributes: { Extra: 'editable', Alias: 'NEWCOL', AttributeType: 'NATIVE' },
  });
  expect(doc.sourceTree).toContain('Future');
  const invalid = structuredClone(saved.definition);
  invalid.documents[0].tables[0].fields.shift();
  const response = await page.request.put(`/api/projects/${projectId(page)}/application`, {
    data: { revision: saved.revision, definition: invalid },
  });
  expect(response.status()).toBe(422);
  expect((await state(page)).revision).toBe(saved.revision);
  await reloadSettled(page);
  await selectTable(page, 'Table');
  await page.locator('.table-editor .field-definition').nth(1).locator('summary').click();
  await expect(page.getByLabel('RENAMED のエイリアス')).toHaveValue('NEWCOL');
});

test('RV-01 unknown native I/O attributes disable field deletion and cannot be bypassed by removing projected rows in the API', async ({
  page,
}) => {
  await imported(
    page,
    '<System Name="Metadata"><Table ID="T" Name="Table"><TableField ID="A" Name="A"/></Table><Function ID="F" Name="F"><IOTable ID="1" TableID="T"><IOTableField FieldID="A" Descriptions="" Future="keep"/></IOTable></Function></System>',
  );
  await selectTable(page, 'Table');
  const field = page.locator('.table-editor .field-definition').first();
  await field.locator('summary').click();
  await expect(field.getByRole('button', { name: '項目を削除', exact: true })).toBeDisabled();
  await expect(field.getByRole('button', { name: '項目を削除', exact: true })).toHaveAttribute(
    'title',
    /未知属性/,
  );
  const saved = await state(page);
  const invalid = structuredClone(saved.definition);
  invalid.documents[0].tables[0].fields = [];
  invalid.documents[0].nativeDefinitions.entries =
    invalid.documents[0].nativeDefinitions.entries.filter(
      (entry: { kind: string }) => entry.kind !== 'IOTableField',
    );
  const response = await page.request.put(`/api/projects/${projectId(page)}/application`, {
    data: { revision: saved.revision, definition: invalid },
  });
  expect(response.status()).toBe(422);
  expect((await state(page)).revision).toBe(saved.revision);
  await reloadSettled(page);
  await selectTable(page, 'Table');
  await expect(page.locator('.table-editor .field-definition summary > strong')).toHaveText(['A']);
  expect((await state(page)).definition.documents[0].sourceTree).toContain('Future');
});

test('common-domain selection rejects relation inconsistencies atomically; field-created domain confirms and propagates independently', async ({
  page,
}) => {
  const xml =
    '<System Name="Related"><DataType ID="D1" Name="One" BasicType="String" Length="10" Decimal="0"/><DataType ID="D2" Name="Two" BasicType="String" Length="10" Decimal="0"/><Table ID="A" Name="Parent"><TableField ID="X" Name="X" DataTypeID="D1"/><TableField ID="EXTRA" Name="Extra"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="X"/></TableKey></Table><Table ID="B" Name="Child"><TableField ID="Y" Name="Y" DataTypeID="D1"/><TableKey ID="2" Type="FK"><TableKeyField FieldID="Y"/></TableKey></Table><Relationship ID="R" Type="REFFER" Table1ID="A" TableKey1ID="1" Table2ID="B" TableKey2ID="2"/></System>';
  await imported(page, xml);
  await selectTable(page, 'Child');
  await page.locator('.table-editor .field-definition summary').first().click();
  await page.getByLabel('Y の共有データタイプ').selectOption('D2');
  await expect(page.getByRole('alert')).toContainText('関連');
  await expect(page.getByLabel('Y の共有データタイプ')).toHaveValue('D1');
  await selectTable(page, 'Parent');
  await page.locator('.table-editor .field-definition').last().locator('summary').click();
  await page.getByRole('button', { name: '項目からデータタイプを作成' }).last().click();
  await page.getByLabel('データタイプ名').fill('Individual');
  await page.getByLabel('データタイプの桁').fill('25');
  await page.getByRole('button', { name: '影響を確認' }).click();
  await expect(page.getByRole('dialog', { name: 'データタイプ変更の確認' })).toContainText(
    'A.EXTRA',
  );
  await page.getByRole('button', { name: '変更を確定' }).click();
  await expect(page.getByRole('dialog', { name: '共有データタイプ', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('EXTRA の共有データタイプ')).toHaveValue('DOMAIN_1');
  await save(page);
  await reloadSettled(page);
  const saved = await state(page);
  const doc = saved.definition.documents[0];
  expect(doc.tables[0].fields[1]).toMatchObject({ domainId: 'DOMAIN_1', size: 25 });
  expect(doc.tables[0].fields[0].domainId).toBe('D1');
  expect(doc.tables[1].fields[0].domainId).toBe('D1');
  expect(saved.activeRevision).toBeNull();
});
