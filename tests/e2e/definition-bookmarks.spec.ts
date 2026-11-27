import { expect, test, type Page } from './support/owner-test';
import { chooseFiles, settled } from './support/settle';

async function setup(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('一時しおり');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: 'テーブルを追加' }).click();
}
const set = (page: Page, slot: number) =>
  page.getByRole('button', { name: `しおり${slot}を設定・解除` });
const jump = (page: Page, slot: number) =>
  page.getByRole('button', { name: `しおり${slot}へジャンプ` });
const clear = (page: Page, slot: number) =>
  page.getByRole('button', { name: `しおり${slot}を消去` });

test('Modeler unsaved tables: rename/filter, toggle, deleted target, narrow layout and no save', async ({
  page,
}) => {
  await setup(page);
  await page.getByRole('button', { name: 'テーブルを追加' }).click();
  await set(page, 1).click();
  await expect(jump(page, 1)).toBeEnabled();
  await page.getByRole('button', { name: 'しおり1を設定・解除' }).click();
  await expect(jump(page, 1)).toBeDisabled();
  await set(page, 1).click();
  const tableName = page.locator('.modeler-inspector .table-editor input').first();
  await tableName.fill('改名された表');
  await page.getByLabel('モデルを検索').fill('見えない表');
  await jump(page, 1).click();
  await expect(page.getByLabel('モデルを検索')).toHaveValue('');
  await expect(tableName).toBeFocused();
  await expect(tableName).toHaveValue('改名された表');
  await page.getByLabel('モデルを検索').fill('別の入力');
  await settled(page);
  await expect(page.getByLabel('モデルを検索')).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await set(page, 2).click();
  await clear(page, 1).click();
  await expect(jump(page, 1)).toBeDisabled();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'テーブル定義を削除' }).click();
  await expect(jump(page, 2)).toBeDisabled();
  await page.getByRole('button', { name: 'テーブルを追加' }).click(); // TABLE_2 ID can be reused
  await expect(jump(page, 2)).toBeDisabled();
  await expect(page.getByText('未保存の変更あり')).toBeVisible();
});

test('Editor imported functions use same transient slots; delete, document isolation and no draft mutation', async ({
  page,
}) => {
  await setup(page);
  await page.getByRole('link', { name: '画面・ルールを設計' }).click();
  await page.getByRole('button', { name: '一覧を作る' }).click();
  await page.getByRole('button', { name: '一覧を作る' }).click();
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  const projectId = new URL(page.url()).hash.split('/')[2];
  const response = await page.request.get(`/api/projects/${projectId}/application`);
  const { definition } = await response.json();
  const doc = definition.documents.find((item: { kind: string }) => item.kind === 'runtime');
  doc.functions[1].name = '取込の機能';
  const copy = structuredClone(doc);
  copy.id = 'second-document';
  definition.documents.push(copy);
  await chooseFiles(page.getByLabel('Web定義をインポート'), {
    name: 'bookmarks.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(definition)),
  });
  await page.getByLabel('編集中の定義').selectOption(doc.id);
  await page.locator('.function-browser button').filter({ hasText: doc.functions[1].id }).click();
  await set(page, 9).click();
  const name = page.getByLabel('機能名', { exact: true });
  await expect(name).toHaveValue('取込の機能');
  await page.getByLabel('機能を検索').fill('nonmatching');
  await jump(page, 9).click();
  await expect(page.getByLabel('機能を検索')).toHaveValue('');
  await expect(name).toBeFocused();
  await expect(page.getByText('未保存の変更あり')).toBeVisible(); // import only, bookmark did not save
  await page.getByLabel('編集中の定義').selectOption(copy.id);
  await expect(jump(page, 9)).toBeDisabled();
  await page.getByLabel('編集中の定義').selectOption(doc.id);
  await expect(jump(page, 9)).toBeDisabled(); // screen unmount clears slots
  await page.locator('.function-browser button').filter({ hasText: doc.functions[1].id }).click();
  await set(page, 9).click();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: '機能を削除' }).click();
  await expect(jump(page, 9)).toBeDisabled();
});

test('bookmark actions do not change a saved definition or apply business data', async ({
  page,
}) => {
  await setup(page);
  await page.getByRole('link', { name: '画面・ルールを設計' }).click();
  await page.getByRole('button', { name: '一覧を作る' }).click();
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  const projectId = new URL(page.url()).hash.split('/')[2];
  const url = `/api/projects/${projectId}/application`;
  const before = await (await page.request.get(url)).json();
  await set(page, 3).click();
  await jump(page, 3).click();
  await expect(page.getByLabel('機能名', { exact: true })).toBeFocused();
  await clear(page, 3).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  const after = await (await page.request.get(url)).json();
  expect(after).toEqual(before);
});

test('ordinary save retains a bookmark; leaving the screen and same-ID reimport each clear it', async ({
  page,
}) => {
  await setup(page);
  await page.getByRole('link', { name: '画面・ルールを設計' }).click();
  await page.getByRole('button', { name: '一覧を作る' }).click();
  const editorName = page.getByLabel('機能名', { exact: true });
  await set(page, 5).click();
  await editorName.fill('保存後も同じ機能');
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  await expect(jump(page, 5)).toBeEnabled(); // save must not remount/clear
  await jump(page, 5).click();
  await expect(editorName).toBeFocused();
  await page.getByRole('link', { name: 'モデルを設計' }).click();
  await page.getByRole('link', { name: '画面・ルールを設計' }).click();
  await expect(editorName).toHaveValue('保存後も同じ機能');
  await expect(jump(page, 5)).toBeDisabled(); // different screen unmounts slots

  await set(page, 5).click();
  await expect(jump(page, 5)).toBeEnabled();
  const projectId = new URL(page.url()).hash.split('/')[2];
  const { definition } = await (
    await page.request.get(`/api/projects/${projectId}/application`)
  ).json();
  const documentId = await page.getByLabel('編集中の定義').inputValue();
  const ownerId = await page.locator('.function-browser button.selected code').textContent();
  await chooseFiles(page.getByLabel('Web定義をインポート'), {
    name: 'same-ids.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(definition)),
  });
  await expect(page.getByLabel('編集中の定義')).toHaveValue(documentId);
  await expect(page.locator('.function-browser button.selected code')).toHaveText(ownerId!);
  await expect(editorName).toHaveValue('保存後も同じ機能');
  await expect(jump(page, 5)).toBeDisabled(); // identical IDs and values, fresh import
});

test('an imported Modeler table uses the same temporary slots and jumps to its editor', async ({
  page,
}) => {
  await setup(page);
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  const projectId = new URL(page.url()).hash.split('/')[2];
  const { definition } = await (
    await page.request.get(`/api/projects/${projectId}/application`)
  ).json();
  const currentId = await page.getByLabel('編集中の定義').inputValue();
  const doc = definition.documents.find((item: { id: string }) => item.id === currentId);
  doc.tables[0].name = '取込された表';
  await chooseFiles(page.getByLabel('Web定義をインポート'), {
    name: 'imported-table.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(definition)),
  });
  await expect(page.getByLabel('編集中の定義')).toHaveValue(currentId);
  const name = page.locator('.modeler-inspector .table-editor input').first();
  await expect(name).toHaveValue('取込された表');
  await set(page, 7).click();
  await page.getByLabel('モデルを検索').fill('no matching table');
  await jump(page, 7).click();
  await expect(page.getByLabel('モデルを検索')).toHaveValue('');
  await expect(name).toBeFocused();
  await expect(name).toHaveValue('取込された表');
  await expect(page.getByText('未保存の変更あり')).toBeVisible(); // import remains unsaved
});

test('project switch cannot leak a bookmark to imported identical document and owner IDs', async ({
  page,
}) => {
  await setup(page);
  await page.getByRole('link', { name: '画面・ルールを設計' }).click();
  await page.getByRole('button', { name: '一覧を作る' }).click();
  await page.getByLabel('機能名', { exact: true }).fill('共通の名前');
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  const firstId = new URL(page.url()).hash.split('/')[2];
  const { definition } = await (
    await page.request.get(`/api/projects/${firstId}/application`)
  ).json();
  const documentId = await page.getByLabel('編集中の定義').inputValue();
  const ownerId = await page.locator('.function-browser button.selected code').textContent();
  await set(page, 8).click();
  await expect(jump(page, 8)).toBeEnabled();
  const created = await page.request.post('/api/projects', { data: { name: '別のプロジェクト' } });
  expect(created.ok()).toBe(true);
  const { project } = await created.json();
  await page.goto(`/#/projects/${project.id}/editor`);
  await chooseFiles(page.getByLabel('Web定義をインポート'), {
    name: 'same-document-owner-ids.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(definition)),
  });
  await expect(page.getByLabel('編集中の定義')).toHaveValue(documentId);
  await expect(page.locator('.function-browser button.selected code')).toHaveText(ownerId!);
  await expect(page.getByLabel('機能名', { exact: true })).toHaveValue('共通の名前');
  await expect(jump(page, 8)).toBeDisabled();
  await page.goto(`/#/projects/${firstId}/editor`);
  await expect(page.getByLabel('機能名', { exact: true })).toHaveValue('共通の名前');
  await expect(jump(page, 8)).toBeDisabled();
});

test('save in flight disables bookmark actions and preserves pending draft', async ({ page }) => {
  await setup(page);
  await page.getByRole('link', { name: '画面・ルールを設計' }).click();
  await page.getByRole('button', { name: '一覧を作る' }).click();
  await set(page, 1).click();
  await page.getByLabel('機能名', { exact: true }).fill('保存待ち');
  let release!: () => void;
  let observed!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const arrived = new Promise<void>((resolve) => {
    observed = resolve;
  });
  await page.route('**/api/projects/*/application', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    observed();
    await wait;
    await route.continue();
  });
  try {
    await page.getByRole('button', { name: '設計を保存' }).click();
    await arrived;
    await expect(jump(page, 1)).toBeDisabled();
    await expect(set(page, 1)).toBeDisabled();
    await expect(clear(page, 1)).toBeDisabled();
  } finally {
    release();
  }
  await expect(page.getByLabel('機能名', { exact: true })).toHaveValue('保存待ち');
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
});
