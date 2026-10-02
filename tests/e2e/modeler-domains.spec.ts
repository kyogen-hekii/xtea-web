import { expect, test, type Page } from '@playwright/test';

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
  await page.locator('.field-definition summary').first().click();
  await page.getByLabel('ID の共有データタイプ').selectOption('DOMAIN_1');
  await page.getByRole('button', { name: 'テーブルを追加' }).click();
  await page.locator('.field-definition summary').first().click();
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
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await save(page);
  await page.reload();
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
  await page
    .getByLabel('取り込む定義ファイル')
    .setInputFiles({ name: 'domains.xead', mimeType: 'application/xml', buffer: Buffer.from(xml) });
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
  await page.reload();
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
