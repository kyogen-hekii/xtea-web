import { expect, test, type Page } from './support/owner-test';
import { chooseFiles, reloadSettled } from './support/settle';

async function setup(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('名前置換');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: 'テーブルを追加' }).click();
  await page.getByRole('link', { name: '画面・ルールを設計' }).click();
  await page.getByRole('button', { name: '一覧を作る' }).click();
}
const panel = (page: Page) => page.getByRole('region', { name: '実行定義の名前を置換' });
async function preview(page: Page, query: string, replacement: string) {
  await page.getByLabel('名前置換の検索文字列').fill(query);
  await page.getByLabel('名前置換の置換文字列').fill(replacement);
  await panel(page).getByRole('button', { name: '名前の置換をプレビュー' }).click();
}

test('created definition: preview/cancel, stale draft, literal replacement, save/reload without auto apply', async ({
  page,
}) => {
  await setup(page);
  const name = page.getByLabel('機能名', { exact: true });
  await name.fill('東京東京');
  await page.getByLabel('固定検索条件').fill('東京');
  await page.getByRole('button', { name: 'メニューを追加' }).click();
  const menu = page.locator('.menu-editor-card').last().locator('[data-menu-name]');
  await menu.fill('東京');
  await preview(page, '東京', '$&');
  await expect(
    panel(page).getByRole('list', { name: '名前置換のプレビュー' }).getByRole('listitem'),
  ).toHaveCount(2);
  await expect(name).toHaveValue('東京東京');
  await panel(page).getByRole('button', { name: '置換をキャンセル' }).click();
  await expect(name).toHaveValue('東京東京');
  await preview(page, '東京', 'Osaka');
  await menu.fill('東京 updated');
  await expect(
    panel(page).getByRole('button', { name: 'プレビューした名前を下書きに反映' }),
  ).toHaveCount(0);
  await preview(page, '欠けた名前', 'X');
  await expect(panel(page).getByText('一致なし（下書きは変更していません）')).toBeVisible();
  await preview(page, '東京', '$&');
  await expect(panel(page).getByText('前:')).toHaveCount(2);
  await panel(page).getByRole('button', { name: 'プレビューした名前を下書きに反映' }).click();
  await expect(name).toHaveValue('$&$&');
  await expect(menu).toHaveValue('$& updated');
  await expect(page.getByLabel('固定検索条件')).toHaveValue('東京');
  await expect(page.getByText('未保存の変更あり')).toBeVisible();
  const id = new URL(page.url()).hash.split('/')[2];
  const before = await (await page.request.get(`/api/projects/${id}/application`)).json();
  expect(
    before.definition.documents.find((item: { kind: string }) => item.kind === 'runtime')
      .functions[0]?.name,
  ).not.toBe('$&$&');
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  const saved = await (await page.request.get(`/api/projects/${id}/application`)).json();
  expect(
    saved.definition.documents.find((item: { kind: string }) => item.kind === 'runtime')
      .functions[0].name,
  ).toBe('$&$&');
  expect(
    saved.active?.documents?.find((item: { kind: string }) => item.kind === 'runtime')
      ?.functions?.[0]?.name,
  ).not.toBe('$&$&');
  await reloadSettled(page);
  await expect(page.getByLabel('機能名', { exact: true })).toHaveValue('$&$&');
});

test('imported definition uses same model, no sourceTree change, empty query disabled, save busy blocks confirmation', async ({
  page,
}) => {
  await setup(page);
  await page.getByRole('button', { name: '設計を保存' }).click();
  const id = new URL(page.url()).hash.split('/')[2];
  const data = await (await page.request.get(`/api/projects/${id}/application`)).json();
  const doc = data.definition.documents.find((item: { kind: string }) => item.kind === 'runtime');
  doc.functions[0].name = 'İ東京';
  doc.menus.push({ id: 'import-menu', name: 'İ東京', functions: [] });
  doc.sourceTree = '<Function Name="東京 source"/>';
  await chooseFiles(page.getByLabel('Web定義をインポート'), {
    name: 'names.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(data.definition)),
  });
  await expect(panel(page).getByRole('button', { name: '名前の置換をプレビュー' })).toBeDisabled();
  await preview(page, 'i\u0307', 'Z');
  await expect(panel(page).getByRole('listitem')).toHaveCount(2);
  await expect(page.getByLabel('機能名', { exact: true })).toHaveValue('İ東京');
  let release!: () => void;
  let signal!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const observed = new Promise<void>((resolve) => {
    signal = resolve;
  });
  await page.route('**/api/projects/*/application', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    signal();
    await held;
    await route.continue();
  });
  try {
    await page.getByRole('button', { name: '設計を保存' }).click();
    await observed;
    await expect(
      panel(page).getByRole('button', { name: 'プレビューした名前を下書きに反映' }),
    ).toBeDisabled();
  } finally {
    release();
  }
  await expect(page.getByRole('button', { name: '設計を保存' })).toBeDisabled();
  await expect(
    panel(page).getByRole('button', { name: 'プレビューした名前を下書きに反映' }),
  ).toHaveCount(0);
  // Save replaces the draft snapshot: a fresh preview is required.
  await preview(page, 'i\u0307', 'Z');
  await panel(page).getByRole('button', { name: 'プレビューした名前を下書きに反映' }).click();
  await expect(page.getByLabel('機能名', { exact: true })).toHaveValue('Z東京');
  await page.getByRole('button', { name: '設計を保存' }).click();
  await reloadSettled(page);
  await expect(page.getByLabel('機能名', { exact: true })).toHaveValue('Z東京');
  const result = await (await page.request.get(`/api/projects/${id}/application`)).json();
  const persisted = result.definition.documents.find(
    (item: { kind: string }) => item.kind === 'runtime',
  );
  expect(persisted.sourceTree).toBe('<Function Name="東京 source"/>');
  expect(persisted.menus.find((item: { id: string }) => item.id === 'import-menu').name).toBe(
    'Z東京',
  );
});
