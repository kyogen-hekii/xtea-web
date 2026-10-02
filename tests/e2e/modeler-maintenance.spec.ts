import { expect, test, type Page } from '@playwright/test';

const open = async (page: Page) => {
  await page.getByRole('button', { name: 'システム定義', exact: true }).click();
  await expect(page.getByRole('heading', { name: '保守履歴（手動記入）' })).toBeVisible();
};
const list = (page: Page) => page.getByRole('table', { name: '保守履歴一覧' }).locator('tbody tr');
const save = async (page: Page) => {
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
};

test('manual new design history saves/reloads multiline Japanese, native order, and deletes only selected entry', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('手入力の保守履歴');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: '設計モデルを追加' }).click();
  await open(page);
  await page.getByRole('button', { name: '履歴を追加' }).click();
  await page.getByLabel('保守履歴の見出し').fill('後');
  await page.getByLabel('保守履歴の一覧順').fill('0020');
  await page.getByLabel('保守履歴の説明').fill('日本語\n二行目');
  await page.getByRole('button', { name: '履歴を追加' }).click();
  await page.getByLabel('保守履歴の見出し').fill('前');
  await page.getByLabel('保守履歴の一覧順').fill('0010');
  await expect(list(page).locator('td:nth-child(2)')).toHaveText(['前', '後']);
  await save(page);
  await page.reload();
  await page.getByLabel('編集中の定義').selectOption({ label: '新しい設計モデル / 設計モデル' });
  await open(page);
  await expect(list(page).locator('td:nth-child(2)')).toHaveText(['前', '後']);
  await list(page).nth(1).click();
  await expect(page.getByLabel('保守履歴の説明')).toHaveValue('日本語\n二行目');
  await page.getByLabel('保守履歴の説明').fill('更新\n次の行');
  await list(page).first().click();
  await page.getByRole('button', { name: '履歴を削除' }).click();
  await save(page);
  await page.reload();
  await page.getByLabel('編集中の定義').selectOption({ label: '新しい設計モデル / 設計モデル' });
  await open(page);
  await expect(list(page)).toHaveCount(1);
  await list(page).first().click();
  await expect(page.getByLabel('保守履歴の説明')).toHaveValue('更新\n次の行');
  const projectId = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const state = await (await page.request.get(`/api/projects/${projectId}/application`)).json();
  expect(state.activeRevision).toBeNull();
  expect(
    state.definition.documents.find((doc: { kind: string }) => doc.kind === 'design')
      .maintenanceLogs,
  ).toMatchObject([{ headder: '後', sortKey: '0020', description: '更新\n次の行' }]);
});

test('imported duplicate native identities preserve unknown attrs and source after editing one; pending saves lock entry changes', async ({
  page,
}) => {
  const design = `<System Name="履歴取込" Version="1.0"><Terms ID="5" Header="保持"/><MaintenanceLog ID="7" SortKey="0020" Headder="甲" Descriptions="一#EOL#二" Keep="甲"/><MaintenanceLog ID="7" SortKey="0010" Headder="乙" Keep="乙"/></System>`;
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await page.getByLabel('取り込む定義ファイル').setInputFiles({
    name: 'maintenance.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(design),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('保守履歴取込');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await open(page);
  await expect(list(page).locator('td:nth-child(2)')).toHaveText(['乙', '甲']);
  await list(page).nth(1).click();
  await expect(page.getByLabel('保守履歴の説明')).toHaveValue('一\n二');
  await page.getByLabel('保守履歴の説明').fill('修正\n保持');
  await save(page);
  await page.reload();
  await open(page);
  await expect(list(page).locator('td:nth-child(2)')).toHaveText(['乙', '甲']);
  const projectId = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const state = await (await page.request.get(`/api/projects/${projectId}/application`)).json();
  const doc = state.definition.documents[0];
  expect(
    doc.maintenanceLogs.map((log: { attributes: Record<string, string> }) => log.attributes.ID),
  ).toEqual(['7', '7']);
  expect(new Set(doc.maintenanceLogs.map((log: { id: string }) => log.id)).size).toBe(2);
  expect(doc.maintenanceLogs[0].attributes.Keep).toBe('乙');
  expect(doc.maintenanceLogs[1]).toMatchObject({
    description: '修正\n保持',
    attributes: { Keep: '甲' },
  });
  expect(doc.sourceTree).toContain('一#EOL#二');
  expect(doc.system.terms[0].header).toBe('保持');
  // Make a new change; an unchanged imported definition has no enabled save action.
  await list(page).nth(1).click();
  await page.getByLabel('保守履歴の説明').fill('再編集\n保留中');
  // Delay PUT so the editor stays open during the in-flight request.
  await page.route(`**/api/projects/${projectId}/application`, async (route) => {
    if (route.request().method() === 'PUT')
      await new Promise((resolve) => setTimeout(resolve, 1100));
    await route.continue();
  });
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByRole('button', { name: 'システム定義', exact: true })).toBeDisabled();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await page.reload();
  await open(page);
  await list(page).nth(1).click();
  await expect(page.getByLabel('保守履歴の説明')).toHaveValue('再編集\n保留中');
});
