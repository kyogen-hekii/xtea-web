import { expect, test, type Page } from './support/owner-test';
import { chooseFiles, reloadSettled, typeKeys } from './support/settle';

const open = async (page: Page) => {
  await page.getByRole('button', { name: 'システム定義', exact: true }).click();
  await expect(page.getByRole('heading', { name: '保守履歴', exact: true })).toBeVisible();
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
  await expect(page.getByLabel('保守履歴の一覧順')).toHaveValue(/^\d{8}_\d{6}$/);
  await page.getByLabel('保守履歴の見出し').fill('後');
  await page.getByLabel('保守履歴の一覧順').fill('0020');
  await page.getByLabel('保守履歴の説明').fill('日本語\n二行目');
  await page.getByRole('button', { name: '履歴を追加' }).click();
  await page.getByLabel('保守履歴の見出し').fill('前');
  await page.getByLabel('保守履歴の一覧順').fill('0010');
  await expect(list(page).locator('td:nth-child(2)')).toHaveText(['前', '後']);
  await save(page);
  await reloadSettled(page);
  await page.getByLabel('編集中の定義').selectOption({ label: '新しい設計モデル / 設計モデル' });
  await open(page);
  await expect(list(page).locator('td:nth-child(2)')).toHaveText(['前', '後']);
  await list(page).nth(1).click();
  await expect(page.getByLabel('保守履歴の説明')).toHaveValue('日本語\n二行目');
  await page.getByLabel('保守履歴の説明').fill('更新\n次の行');
  await list(page).first().click();
  await page.getByRole('button', { name: '履歴を削除' }).click();
  await save(page);
  await reloadSettled(page);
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

test('generated interval covers system, table and field, survives failed/conflicted saves, resets after success, and copies independently', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('履歴の変更区間');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: '設計モデルを追加' }).click();
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await open(page);
  await page.getByLabel('バージョン').fill('2.1');
  await page.getByRole('button', { name: '履歴を追加' }).click();
  await expect(page.getByLabel('保守履歴の見出し')).toHaveValue('2.1');
  await expect(page.getByLabel('保守履歴の説明')).toContainText(
    'システム「新しい設計モデル」：変更',
  );
  await page.getByLabel('保守履歴の説明').fill('システム変更\n手動補足');
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: 'テーブルを追加' }).click();
  await open(page);
  await page.getByRole('button', { name: '履歴を追加' }).click();
  await expect(page.getByLabel('保守履歴の説明')).toContainText('テーブル「新しいテーブル」：追加');
  await expect(page.getByLabel('保守履歴の説明')).toContainText(
    '項目「新しいテーブル / 識別子」：追加',
  );
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  const projectId = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  let failure = 0;
  await page.route(`**/api/projects/${projectId}/application`, async (route) => {
    if (route.request().method() === 'PUT' && failure++ < 2) {
      await route.fulfill({
        status: failure === 1 ? 500 : 409,
        contentType: 'application/json',
        body: JSON.stringify({ error: '保存失敗' }),
      });
      return;
    }
    await route.continue();
  });
  for (let i = 0; i < 2; i++) {
    await page.getByRole('button', { name: '設計を保存' }).click();
    await expect(page.getByText('保存失敗')).toBeVisible();
    await open(page);
    await expect(list(page)).toHaveCount(i + 2);
    await page.getByRole('button', { name: '履歴を追加' }).click();
    await expect(page.getByLabel('保守履歴の説明')).toContainText(
      'テーブル「新しいテーブル」：追加',
    );
    await page.getByRole('button', { name: '閉じる', exact: true }).click();
  }
  await open(page);
  await save(page);
  await reloadSettled(page);
  await page.getByLabel('編集中の定義').selectOption({ label: '新しい設計モデル / 設計モデル' });
  await open(page);
  await expect(list(page)).toHaveCount(4);
  await list(page).first().click();
  await expect(page.getByLabel('保守履歴の説明')).toHaveValue('システム変更\n手動補足');
  await page.getByRole('button', { name: '履歴を複写' }).click();
  await expect(page.getByLabel('保守履歴の説明')).toHaveValue('システム変更\n手動補足');
  await page.getByRole('button', { name: '履歴を追加' }).click();
  await expect(page.getByLabel('保守履歴の説明')).toHaveValue('');
  await save(page);
  const state = await (await page.request.get(`/api/projects/${projectId}/application`)).json();
  const logs = state.definition.documents.find(
    (doc: { kind: string }) => doc.kind === 'design',
  ).maintenanceLogs;
  expect(new Set(logs.map((log: { id: string }) => log.id)).size).toBe(logs.length);
  expect(new Set(logs.map((log: { attributes: { ID: string } }) => log.attributes.ID)).size).toBe(
    logs.length,
  );
  expect(state.activeRevision).toBeNull();
});

test('Web field reorder and ordinary reversals remain in the operation summary through save/reload', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('並替と復元');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: '設計モデルを追加' }).click();
  await page.getByRole('button', { name: 'テーブルを追加' }).click();
  await page.getByRole('button', { name: '項目を追加' }).click();
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await page.getByRole('button', { name: 'FIELD_2 を上へ移動' }).click();
  const tableName = page.getByRole('textbox', { name: 'テーブル名', exact: true });
  await tableName.fill('');
  await typeKeys(tableName, 'Customer');
  await open(page);
  const system = page.getByLabel('システム名');
  const original = await system.inputValue();
  await system.fill('改名');
  await system.fill(original);
  await page.getByRole('button', { name: '用語を追加' }).click();
  await page.getByRole('button', { name: '用語を削除' }).click();
  await page.getByRole('button', { name: '履歴を追加' }).click();
  const overview = await page.getByLabel('保守履歴の説明').inputValue();
  expect(overview).toContain('テーブル「Customer」：変更');
  expect(overview).toContain('項目「Customer / 識別子」：変更');
  expect(overview).toContain('項目「Customer / 新しい項目」：変更');
  expect(overview).toContain('用語「新規用語定義」：追加');
  expect(overview).toContain('用語「新規用語定義」：削除');
  expect(overview).toContain(`システム「${original}」：変更`);
  await save(page);
  await reloadSettled(page);
  await page.getByLabel('編集中の定義').selectOption({ label: '新しい設計モデル / 設計モデル' });
  await open(page);
  await list(page).first().click();
  await expect(page.getByLabel('保守履歴の説明')).toHaveValue(overview);
  await page.getByRole('button', { name: '履歴を追加' }).click();
  await expect(page.getByLabel('保守履歴の説明')).toHaveValue('');
});

test('imported duplicate native identities preserve unknown attrs and source after editing one; pending saves lock entry changes', async ({
  page,
}) => {
  const design = `<System Name="履歴取込" Version="1.0"><Terms ID="5" Header="保持"/><MaintenanceLog ID="7" SortKey="0020" Headder="甲" Descriptions="一#EOL#二" Keep="甲"/><MaintenanceLog ID="7" SortKey="0010" Headder="乙" Keep="乙"/></System>`;
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'maintenance.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(design),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('保守履歴取込');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await open(page);
  await expect(list(page).locator('td:nth-child(2)')).toHaveText(['乙', '甲']);
  await page.getByRole('button', { name: '履歴を追加' }).click();
  await expect(page.getByLabel('保守履歴の見出し')).toHaveValue('1.0');
  await expect(page.getByLabel('保守履歴の説明')).toHaveValue('');
  await page.getByRole('button', { name: '履歴を削除' }).click();
  await list(page).nth(1).click();
  await expect(page.getByLabel('保守履歴の説明')).toHaveValue('一\n二');
  await page.getByLabel('保守履歴の説明').fill('修正\n保持');
  await save(page);
  await reloadSettled(page);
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
  await reloadSettled(page);
  await open(page);
  await list(page).nth(1).click();
  await expect(page.getByLabel('保守履歴の説明')).toHaveValue('再編集\n保留中');
});
