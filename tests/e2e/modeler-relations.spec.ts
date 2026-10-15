import { expect, test, type Page } from '@playwright/test';

async function link(page: Page, from: string, to: string, title = 'テーブルの関連を追加') {
  const start = page.locator(`.react-flow__node[data-id="${from}"] .react-flow__handle-right`);
  const end = page.locator(`.react-flow__node[data-id="${to}"] .react-flow__handle-left`);
  await expect(start).toBeVisible();
  await start.dragTo(end);
  await expect(page.getByRole('dialog', { name: title })).toBeVisible();
}
async function state(page: Page, kind: 'design' | 'runtime' = 'design') {
  const projectId = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  return (
    await (await page.request.get(`/api/projects/${projectId}/application`)).json()
  ).definition.documents.find((doc: { kind: string }) => doc.kind === kind);
}
test('runtime model: PK drag creates reference fields, cancel does not mutate and saved draft reloads', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('実行定義の参照');
  await page.getByRole('button', { name: '作成する' }).click();
  for (let i = 0; i < 2; i++)
    await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
  await page.getByRole('button', { name: 'Fit View' }).click();
  const child = page.locator('.react-flow__node[data-id="TABLE_2"]');
  await link(page, 'TABLE_1', 'TABLE_2', 'テーブルの参照を追加');
  await page.getByRole('button', { name: 'キャンセル' }).click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(0);
  await link(page, 'TABLE_1', 'TABLE_2', 'テーブルの参照を追加');
  await page.getByRole('button', { name: '参照と項目を追加' }).click();
  await expect(page.locator('.react-flow__edge')).toContainText('参照・削除制約');
  await expect(child).toContainText('新しいテーブル・識別子');
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await page.reload();
  await expect(page.locator('.react-flow__edge')).toContainText('参照・削除制約');
  const doc = await state(page, 'runtime');
  expect(doc.tables[1].fields).toMatchObject([{ id: 'ID' }, { id: 'TABLE_1_ID', nullable: true }]);
  expect(doc.tables[1].references).toMatchObject([
    { target: 'TABLE_1', fields: ['TABLE_1_ID'], targetFields: ['ID'], enforce: true },
  ]);
  expect(doc.relationships).toEqual([]);
});

test('new design: graph drag, explicit keys, cancel and save/reload on narrow viewport without DB apply', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('関連設計');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: '設計モデルを追加' }).click();
  await page.getByRole('button', { name: '共有データタイプ', exact: true }).click();
  await page.getByRole('button', { name: 'データタイプを追加' }).click();
  await page.getByLabel('データタイプ名').fill('識別型');
  await page.getByRole('button', { name: '影響を確認' }).click();
  await page.getByRole('button', { name: '変更を確定' }).click();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  for (let i = 0; i < 2; i++) {
    await page.getByRole('button', { name: 'テーブルを追加' }).click();
    await page.locator('.table-editor .field-definition > summary').first().click();
    await page.getByLabel('ID の共有データタイプ').selectOption('DOMAIN_1');
  }
  await page.getByRole('button', { name: 'Fit View' }).click();
  await link(page, 'TABLE_1', 'TABLE_2');
  await page.getByRole('button', { name: 'キャンセル' }).click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(0);
  await link(page, 'TABLE_1', 'TABLE_2');
  await page.getByLabel('起点キー').selectOption('1');
  await page.getByLabel('関連先キー').selectOption('1');
  await expect(page.getByRole('status')).toContainText('派生');
  await page.getByRole('button', { name: '関連を追加' }).click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
  await expect(page.locator('.react-flow__edge')).toContainText('派生');
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await page.reload();
  await page.setViewportSize({ width: 820, height: 720 });
  await page.getByLabel('編集中の定義').selectOption({ label: '新しい設計モデル / 設計モデル' });
  await expect(page.locator('.react-flow__edge')).toContainText('派生');
  expect((await state(page)).relationships).toMatchObject([
    {
      type: 'SUBTYPE',
      attributes: { TableKey1ID: '1', TableKey2ID: '1' },
      mapping: { format: 1, pairs: [{ from: 'ID', to: 'ID', domainId: 'DOMAIN_1' }] },
    },
  ]);
});

test('imported design: existing conditional relationship and unknown source attributes survive unrelated edits', async ({
  page,
}) => {
  const xml = `<System Name="関係図"><DataType ID="D" Name="型" BasicType="String" Length="010"/><Table ID="A" Name="原本"><TableField ID="X" Name="X" DataTypeID="D"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="X"/></TableKey></Table><Table ID="B" Name="先"><TableField ID="Y" Name="Y" DataTypeID="D"/><TableKey ID="1" Type="FK"><TableKeyField FieldID="Y"/></TableKey></Table><Table ID="C" Name="第三"><TableField ID="Z" Name="Z" DataTypeID="D"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="Z"/></TableKey></Table><Relationship ID="R" Type="REFFER" Table1ID="A" TableKey1ID="1" Table2ID="B" TableKey2ID="1" ExistWhen1="conditional" Extra="retained"/></System>`;
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await page.getByLabel('取り込む定義ファイル').setInputFiles({
    name: 'relations.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('関連取込');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await expect(page.getByRole('heading', { name: '関連取込', level: 1 })).toBeVisible();
  const before = (await state(page)).relationships;
  expect(before[0].attributes).toMatchObject({ ExistWhen1: 'conditional', Extra: 'retained' });
  await page.getByRole('button', { name: 'Fit View' }).click();
  await link(page, 'A', 'C');
  await page.getByLabel('起点キー').selectOption('1');
  await page.getByLabel('関連先キー').selectOption('1');
  await expect(page.getByRole('status')).toContainText('派生');
  await page.getByRole('button', { name: '関連を追加' }).click();
  await page.locator('.react-flow__node[data-id="A"]').click();
  await page.getByLabel('テーブル名').fill('変更済');
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await page.reload();
  const after = (await state(page)).relationships;
  expect(after[0]).toEqual(before[0]);
  expect(after[1]).toMatchObject({
    from: 'A',
    to: 'C',
    type: 'SUBTYPE',
    mapping: { format: 1, pairs: [{ from: 'X', to: 'Z', domainId: 'D' }] },
  });
});
