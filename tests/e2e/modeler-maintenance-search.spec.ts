import { expect, test, type Page } from './support/owner-test';
import { chooseFiles, reloadSettled } from './support/settle';

const query = (page: Page, value: string) =>
  page.getByLabel('設計本文を検索（読取のみ）').fill(value);
const results = (page: Page) =>
  page.getByRole('list', { name: '設計本文の検索結果' }).getByRole('button');
async function selected(page: Page, label: string, start: number, end: number, value: string) {
  const input = page.getByLabel(label);
  await expect(input).toBeFocused();
  await expect
    .poll(() =>
      input.evaluate((node) => {
        const control = node as HTMLInputElement | HTMLTextAreaElement;
        return [
          control.selectionStart,
          control.selectionEnd,
          control.value.slice(control.selectionStart!, control.selectionEnd!),
        ];
      }),
    )
    .toEqual([start, end, value]);
}
const close = (page: Page) => page.getByRole('button', { name: '閉じる', exact: true }).click();

test('new history: editable exact Unicode span, reorder, deletion, save/reload, and read-only navigation', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('履歴検索');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: '設計モデルを追加' }).click();
  await page.getByRole('button', { name: 'システム定義' }).click();
  await page.getByRole('button', { name: '履歴を追加' }).click();
  await page.getByLabel('保守履歴の見出し').fill('先頭');
  await page.getByLabel('保守履歴の一覧順').fill('20');
  await page.getByLabel('保守履歴の説明').fill('İ東京\ni\u0307東京');
  await page.getByRole('button', { name: '履歴を追加' }).click();
  await page.getByLabel('保守履歴の見出し').fill('東京後');
  await page.getByLabel('保守履歴の一覧順').fill('10');
  await close(page);
  await query(page, '東京');
  await expect(page.getByRole('status').filter({ hasText: '3 件の一致' })).toBeVisible();
  await results(page).filter({ hasText: 'description' }).first().click();
  await selected(page, '保守履歴の説明', 1, 3, '東京');
  await expect(page.getByLabel('保守履歴の説明')).toHaveValue('İ東京\ni\u0307東京');
  await close(page);
  await query(page, 'i\u0307東京');
  await results(page).filter({ hasText: 'description' }).first().click();
  await selected(page, '保守履歴の説明', 0, 3, 'İ東京');
  await page.getByLabel('保守履歴の一覧順').fill('00');
  await close(page);
  await query(page, '先頭');
  await results(page).first().click();
  await selected(page, '保守履歴の見出し', 0, 2, '先頭');
  await expect(
    page.getByRole('table', { name: '保守履歴一覧' }).locator('tbody tr').first(),
  ).toContainText('先頭');
  await close(page);
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '設計を保存しました' })).toBeVisible();
  await reloadSettled(page);
  await page.getByLabel('編集中の定義').selectOption({ label: '新しい設計モデル / 設計モデル' });
  await query(page, 'İ');
  await results(page).first().click();
  await selected(page, '保守履歴の説明', 0, 1, 'İ');
  await page.getByRole('button', { name: '履歴を削除' }).click();
  await close(page);
  await expect(page.getByRole('status').filter({ hasText: '一致なし' })).toBeVisible();
  await expect(page.getByRole('button', { name: '実行に適用' })).toBeDisabled();
});

test('import duplicate native IDs: navigate the correct internal entry; pending PUT cannot open a search editor', async ({
  page,
}) => {
  const xml =
    '<System Name="履歴取込"><MaintenanceLog ID="7" SortKey="20" Headder="同名" Descriptions="甲の説明"/><MaintenanceLog ID="7" SortKey="10" Headder="同名" Descriptions="乙の説明"/></System>';
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'history.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('履歴検索取込');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await expect(page).toHaveURL(/#\/projects\/[^/]+$/);
  const projectId = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const before = await (await page.request.get(`/api/projects/${projectId}/application`)).json();
  await query(page, '説明');
  await expect(results(page)).toHaveCount(2);
  await results(page).last().click();
  expect(await (await page.request.get(`/api/projects/${projectId}/application`)).json()).toEqual(
    before,
  );
  await selected(page, '保守履歴の説明', 2, 4, '説明');
  await expect(page.getByLabel('保守履歴の説明')).toHaveValue('甲の説明');
  await page.getByLabel('保守履歴の説明').fill('甲の改訂');
  await close(page);
  await expect(results(page)).toHaveCount(1);
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reached!: () => void;
  const entered = new Promise<void>((resolve) => {
    reached = resolve;
  });
  await page.route(`**/api/projects/${projectId}/application`, async (route) => {
    if (route.request().method() === 'PUT') {
      reached();
      await hold;
    }
    await route.continue();
  });
  const saving = page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await entered;
  await results(page).first().click();
  await expect(page.getByRole('button', { name: 'システム定義', exact: true })).toBeDisabled();
  await expect(page.getByLabel('保守履歴の説明')).toHaveCount(0);
  release();
  await saving;
  await expect(page.getByRole('status').filter({ hasText: '設計を保存しました' })).toBeVisible();
  await reloadSettled(page);
  await page.getByRole('button', { name: '設計モデルを追加' }).click();
  await query(page, '説明');
  await expect(results(page)).toHaveCount(0);
  await page.getByLabel('編集中の定義').selectOption({ label: '履歴取込 / 設計モデル' });
  await query(page, '説明');
  await results(page).first().click();
  await expect(page.getByLabel('保守履歴の説明')).toHaveValue('乙の説明');
  const state = await (await page.request.get(`/api/projects/${projectId}/application`)).json();
  const doc = state.definition.documents[0];
  expect(
    doc.maintenanceLogs.map((log: { attributes: Record<string, string> }) => log.attributes.ID),
  ).toEqual(['7', '7']);
  expect(doc.maintenanceLogs[0].description).toBe('乙の説明');
  expect(doc.maintenanceLogs[1].description).toBe('甲の改訂');
  expect(doc.sourceTree).toContain('甲の説明');
});
