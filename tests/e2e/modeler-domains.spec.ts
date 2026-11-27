import { expect, test, type Page } from './support/owner-test';
import { chooseFiles, reloadSettled, settled } from './support/settle';

async function open(page: Page) {
  await page.getByRole('button', { name: '共有データタイプ', exact: true }).click();
}
async function save(page: Page) {
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
}

test('new design shares one domain across tables, previews/cancels, commits atomically and reloads without apply', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('共有型の設計');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: '設計モデルを追加' }).click();
  await open(page);
  await page.getByRole('button', { name: 'データタイプを追加' }).click();
  await page.getByLabel('データタイプ名').fill('共通文字列');
  await page.getByLabel('データタイプの桁').fill('12');
  await page.getByLabel('データタイプのSQL表現').fill('VARCHAR(12)');
  await page.getByRole('button', { name: '影響を確認' }).click();
  await expect(page.getByRole('dialog', { name: 'データタイプ変更の確認' })).toContainText(
    '0 項目',
  );
  await page.getByRole('button', { name: '変更を確定' }).click();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: 'テーブルを追加' }).click();
  await page.locator('.table-editor .field-definition > summary').first().click();
  await page.getByLabel('ID の共有データタイプ').selectOption('DOMAIN_1');
  await page.getByRole('button', { name: 'テーブルを追加' }).click();
  await page.locator('.table-editor .field-definition > summary').first().click();
  await page.getByLabel('ID の共有データタイプ').selectOption('DOMAIN_1');
  await open(page);
  await page.getByRole('button', { name: /共通文字列 \(DOMAIN_1\)/ }).click();
  await expect(page.getByRole('button', { name: '削除', exact: true })).toBeDisabled();
  await page.getByLabel('データタイプの桁').fill('5');
  await page.getByRole('button', { name: '影響を確認' }).click();
  await expect(page.getByRole('dialog', { name: 'データタイプ変更の確認' })).toContainText(
    '2 項目',
  );
  // RV01: the editable form must not diverge from the frozen preview while confirmation is open.
  await expect(page.getByLabel('データタイプの桁')).toBeDisabled();
  await expect(page.getByLabel('データタイプのSQL表現')).toBeDisabled();
  await page.getByRole('button', { name: '変更を取消' }).click();
  await page.getByLabel('データタイプの桁').fill('8');
  await expect(page.getByRole('dialog', { name: 'データタイプ変更の確認' })).toHaveCount(0);
  await page.getByRole('button', { name: '影響を確認' }).click();
  await expect(page.getByLabel('データタイプの桁')).toHaveValue('8');
  await page.getByRole('button', { name: '変更を確定' }).click();
  await page.getByRole('button', { name: 'TABLE_1.ID', exact: true }).click();
  await expect(page.getByLabel('ID の共有データタイプ')).toHaveValue('DOMAIN_1');
  await save(page);
  await reloadSettled(page);
  await page.getByLabel('編集中の定義').selectOption({ label: '新しい設計モデル / 設計モデル' });
  const projectId = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const state = await (await page.request.get(`/api/projects/${projectId}/application`)).json();
  const doc = state.definition.documents.find((item: { kind: string }) => item.kind === 'design');
  expect(
    doc.tables.map((table: { fields: { size: number; domainId: string }[] }) => table.fields[0]),
  ).toMatchObject([
    { size: 8, domainId: 'DOMAIN_1' },
    { size: 8, domainId: 'DOMAIN_1' },
  ]);
  expect(state.activeRevision).toBeNull();
});

test('imported design retains independent equal-typed domains, SQL expression, unknown source and pending save guards', async ({
  page,
}) => {
  const xml = `<System Name="Imported"><DataType ID="11" Name="First" BasicType="String" Length="010" Decimal="0" SQLExpression="VARCHAR(10)" Other="retained"/><DataType ID="12" Name="Second" BasicType="String" Length="010" Decimal="0" SQLExpression="CHAR(10)"/><Table ID="A" Name="A"><TableField ID="X" Name="X" DataTypeID="11"/></Table><Table ID="B" Name="B"><TableField ID="Y" Name="Y" DataTypeID="12"/></Table></System>`;
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'domains.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('型取込');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await open(page);
  // RV02: a new entry with an imported ID is a collision, not an implicit edit.
  await page.getByRole('button', { name: 'データタイプを追加' }).click();
  await page.getByLabel('データタイプID').fill('11');
  await page.getByLabel('データタイプの桁').fill('99');
  await page.getByRole('button', { name: '影響を確認' }).click();
  await expect(page.getByRole('alert')).toContainText('既に使用されています: 11');
  await expect(page.getByRole('dialog', { name: 'データタイプ変更の確認' })).toHaveCount(0);
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await page.getByRole('button', { name: /First \(11\)/ }).click();
  await expect(page.getByLabel('データタイプの桁')).toHaveValue('10');
  await expect(page.getByLabel('データタイプのSQL表現')).toHaveValue('VARCHAR(10)');
  await page.getByLabel('データタイプの桁').fill('8');
  await page.getByRole('button', { name: '影響を確認' }).click();
  await expect(page.getByRole('dialog', { name: 'データタイプ変更の確認' })).toContainText('A.X');
  await page.getByRole('button', { name: '変更を確定' }).click();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  const projectId = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  await page.route(`**/api/projects/${projectId}/application`, async (route) => {
    if (route.request().method() === 'PUT')
      await new Promise((resolve) => setTimeout(resolve, 1000));
    await route.continue();
  });
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByRole('button', { name: '共有データタイプ', exact: true })).toBeDisabled();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await reloadSettled(page);
  const state = await (await page.request.get(`/api/projects/${projectId}/application`)).json();
  const doc = state.definition.documents[0];
  expect(doc.domains.entries).toMatchObject([
    { id: '11', size: 8, attributes: { Other: 'retained' } },
    { id: '12', size: 10, sqlExpression: 'CHAR(10)' },
  ]);
  expect(
    doc.tables.map((t: { fields: { size: number; domainId: string }[] }) => t.fields[0]),
  ).toMatchObject([
    { size: 8, domainId: '11' },
    { size: 10, domainId: '12' },
  ]);
  expect(doc.sourceTree).toContain('Other');
  expect(state.activeRevision).toBeNull();
});

test('imported dictionary bulk selection previews, cancels, confirms and survives reload', async ({
  page,
}) => {
  const xml = `<System Name="Bulk"><DataType ID="11" Name="Old" BasicType="String" Length="10" Decimal="0" SQLExpression="VARCHAR(10)"/><DataType ID="12" Name="New" BasicType="String" Length="20" Decimal="0" SQLExpression="VARCHAR(20)"/><Table ID="A" Name="A"><TableField ID="X" Name="X" DataTypeID="11"/><TableField ID="Y" Name="Y" DataTypeID="11"/></Table></System>`;
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'bulk.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('一括型変更');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await open(page);
  await page.getByLabel('移動元データタイプ').selectOption('11');
  await page.getByLabel('移動先データタイプ').selectOption('12');
  await page.getByRole('checkbox', { name: 'A.X' }).check();
  await page.getByRole('button', { name: '一括変更を確認' }).click();
  await expect(page.getByRole('dialog', { name: '一括変更の確認' })).toContainText('1 項目: A.X');
  await page.getByRole('button', { name: '一括変更を取消' }).click();
  await page.getByRole('button', { name: '一括変更を確認' }).click();
  await page.getByRole('button', { name: '一括変更を確定' }).click();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await save(page);
  const projectId = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  await reloadSettled(page);
  const state = await (await page.request.get(`/api/projects/${projectId}/application`)).json();
  expect(state.definition.documents[0].tables[0].fields).toMatchObject([
    { id: 'X', domainId: '12', size: 20 },
    { id: 'Y', domainId: '11', size: 10 },
  ]);
  expect(state.activeRevision).toBeNull();
});

async function importDesign(page: Page, xml: string, name: string) {
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'relation-domain.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill(name);
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
}

test('field-created domain previews final FK assignment and blocks invalid relation; cancel leaves draft untouched', async ({
  page,
}) => {
  const xml = `<System Name="Malformed"><DataType ID="D1" Name="Shared" BasicType="String" Length="10" Decimal="0"/><Table ID="A" Name="A"><TableField ID="X" Name="X" DataTypeID="D1"/><TableField ID="M" Name="Orphan" DataTypeID="MISSING"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="X"/></TableKey></Table><Table ID="B" Name="B"><TableField ID="Y" Name="Y" DataTypeID="D1"/><TableField ID="Z" Name="Z" DataTypeID="D1"/><TableKey ID="2" Type="FK"><TableKeyField FieldID="Y"/><TableKeyField FieldID="Z"/></TableKey></Table><Relationship ID="R" Type="REFFER" Table1ID="A" TableKey1ID="1" Table2ID="B" TableKey2ID="2"/></System>`;
  await importDesign(page, xml, '不正参照とキー');
  const projectId = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  await page.getByRole('button', { name: 'Fit View' }).click();
  await page.locator('.react-flow__node[data-id="A"]').click();
  await page
    .locator('.field-definition')
    .filter({ has: page.locator('summary', { hasText: 'X' }) })
    .first()
    .locator('summary')
    .click();
  await page.getByRole('button', { name: '項目からデータタイプを作成' }).first().click();
  await page.getByLabel('データタイプの型').fill('Number');
  await page.getByLabel('データタイプの桁').fill('9');
  await page.getByRole('button', { name: '影響を確認' }).click();
  const preview = page.getByRole('dialog', { name: 'データタイプ変更の確認' });
  await expect(preview).toContainText('1 項目: A.X');
  await expect(preview).toContainText('R:');
  await expect(preview).toContainText('対応が曖昧');
  await expect(preview).toContainText('参照が解決できません: M → MISSING');
  await expect(preview).toContainText('項目数'); // strict FK cannot have an extra endpoint
  await expect(page.getByRole('button', { name: '変更を確定' })).toBeDisabled();
  await page.getByRole('button', { name: '変更を取消' }).click();
  await expect(preview).toHaveCount(0);
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await expect(page.getByLabel('X の共有データタイプ')).toHaveValue('D1');
  await open(page);
  await expect(page.getByRole('button', { name: /Shared \(D1\)/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /DOMAIN_1/ })).toHaveCount(0);
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  const state = await (await page.request.get(`/api/projects/${projectId}/application`)).json();
  const doc = state.definition.documents[0];
  expect(doc.domains.entries).toHaveLength(1);
  expect(doc.tables[0].fields).toMatchObject([
    { id: 'X', domainId: 'D1' },
    { id: 'M', domainId: 'MISSING' },
  ]);
  expect(JSON.parse(doc.sourceTree).children[1].children[1].attributes.DataTypeID).toBe('MISSING');
});

test('field-origin creation on FAMILY extra key previews selected field, confirms and reloads without touching other endpoint', async ({
  page,
}) => {
  const xml = `<System Name="Family"><DataType ID="D1" Name="Shared" BasicType="String" Length="10" Decimal="0"/><DataType ID="D2" Name="Extra" BasicType="String" Length="10" Decimal="0"/><Table ID="A" Name="A"><TableField ID="X" Name="X" DataTypeID="D1"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="X"/></TableKey></Table><Table ID="B" Name="B"><TableField ID="Y" Name="Y" DataTypeID="D1"/><TableField ID="Z" Name="Z" DataTypeID="D2"/><TableKey ID="2" Type="SK"><TableKeyField FieldID="Y"/><TableKeyField FieldID="Z"/></TableKey></Table><Relationship ID="R" Type="FAMILY" Table1ID="A" TableKey1ID="1" Table2ID="B" TableKey2ID="2"/></System>`;
  await importDesign(page, xml, '親子追加項目');
  const projectId = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  await page.getByRole('button', { name: 'Fit View' }).click();
  await page.locator('.react-flow__node[data-id="B"]').click();
  await page
    .locator('.field-definition')
    .filter({ has: page.locator('summary', { hasText: 'Z' }) })
    .first()
    .locator('summary')
    .click();
  await page.getByRole('button', { name: '項目からデータタイプを作成' }).last().click();
  await page.getByLabel('データタイプのSQL表現').fill('NUMERIC(9)');
  await page.getByLabel('データタイプの型').fill('Number');
  await page.getByLabel('データタイプの桁').fill('9');
  await page.getByRole('button', { name: '影響を確認' }).click();
  const preview = page.getByRole('dialog', { name: 'データタイプ変更の確認' });
  await expect(preview).toContainText('1 項目: B.Z');
  await expect(preview).toContainText('関係・参照を再検査: 0 件');
  await expect(page.getByRole('button', { name: '変更を確定' })).toBeEnabled();
  await page.getByRole('button', { name: '変更を確定' }).click();
  await save(page);
  await reloadSettled(page);
  const state = await (await page.request.get(`/api/projects/${projectId}/application`)).json();
  const doc = state.definition.documents[0];
  expect(doc.tables[0].fields[0]).toMatchObject({ domainId: 'D1', type: 'String', size: 10 });
  expect(doc.tables[1].fields).toMatchObject([
    { id: 'Y', domainId: 'D1', size: 10 },
    { id: 'Z', domainId: 'DOMAIN_1', type: 'Number', size: 9 },
  ]);
  expect(doc.domains.entries).toContainEqual(
    expect.objectContaining({ id: 'DOMAIN_1', sqlExpression: 'NUMERIC(9)' }),
  );
  expect(doc.relationships[0]).toMatchObject({ id: 'R', type: 'FAMILY' });
  expect(state.activeRevision).toBeNull();
});
