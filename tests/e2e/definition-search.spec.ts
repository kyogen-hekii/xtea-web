import { expect, test, type Page } from './support/owner-test';
import { chooseFiles, settled, typeKeys } from './support/settle';

async function setup(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('定義検索');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: 'テーブルを追加' }).click();
  await page.getByRole('link', { name: '画面・ルールを設計' }).click();
  await page.getByRole('button', { name: '一覧を作る' }).click();
}
async function search(page: Page, query: string) {
  await page
    .getByRole('textbox', { name: '実行定義本文を検索（読取のみ）', exact: true })
    .fill(query);
}
async function clickMatch(page: Page, attribute: string, inert = false) {
  const match = page
    .getByRole('list', { name: '実行定義本文の検索結果', includeHidden: inert })
    .getByRole('button', { includeHidden: inert })
    .filter({ hasText: `· ${attribute} ·` })
    .first();
  // Saving now makes the retained Editor inert. A queued click must still be rejected.
  if (inert) await match.dispatchEvent('click');
  else await match.click();
}
async function selection(page: Page, label: string, text: string) {
  const control = page.getByLabel(label, { exact: true });
  await expect(control).toBeFocused();
  await expect
    .poll(() =>
      control.evaluate((node) => {
        const input = node as HTMLInputElement | HTMLTextAreaElement;
        return input.value.slice(input.selectionStart!, input.selectionEnd!);
      }),
    )
    .toBe(text);
}

test('live unsaved function attributes and scripts select original Unicode offsets, no save/apply on navigation', async ({
  page,
}) => {
  await setup(page);
  await page.getByLabel('機能名', { exact: true }).fill('未保存 İ東京');
  await page.getByLabel('固定検索条件', { exact: true }).fill('東京=1');
  await page.getByRole('button', { name: 'ルールを追加' }).click();
  await page.locator('.script-definition').last().locator('summary').click();
  await page.getByLabel('スクリプト', { exact: true }).fill('İ東京\n東京');
  await search(page, '東京');
  await clickMatch(page, 'name');
  await selection(page, '機能名', '東京');
  await clickMatch(page, 'FixedWhere');
  await selection(page, '固定検索条件', '東京');
  await clickMatch(page, 'text');
  await selection(page, 'スクリプト', '東京');
  await search(page, 'i\u0307');
  await clickMatch(page, 'text');
  await selection(page, 'スクリプト', 'İ');
  await expect(page.getByText('未保存の変更あり')).toBeVisible();
  await expect(page.getByLabel('スクリプト', { exact: true })).toHaveValue('İ東京\n東京');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('editor navigation is one-shot: continued typing in another attribute does not return to the match', async ({
  page,
}) => {
  await setup(page);
  const name = page.getByLabel('機能名', { exact: true });
  const where = page.getByLabel('固定検索条件', { exact: true });
  await name.fill('探す機能');
  await search(page, '探す');
  await clickMatch(page, 'name');
  await selection(page, '機能名', '探す');
  await where.fill('');
  await settled(page); // A rerender used to schedule another focus on the old hit.
  await expect(where).toBeFocused();
  await typeKeys(where, '条件abc', { delay: 100 });
  await settled(page);
  await expect(where).toBeFocused();
  await expect(where).toHaveValue('条件abc');
  await expect(name).toHaveValue('探す機能');
});

test('imported Web definition uses the same path and excludes stale sourceTree and foreign documents', async ({
  page,
}) => {
  await setup(page);
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  const editor = page.locator('.application-studio');
  const state = await page.request.get(
    `/api/projects/${new URL(page.url()).hash.split('/')[2]}/application`,
  );
  const data = await state.json();
  const definition = data.definition;
  const doc = definition.documents.find((item: { kind: string }) => item.kind === 'runtime');
  doc.functions[0].name = '取込された機能';
  doc.functions[0].scripts.push({
    id: 'import-script',
    name: '取込ルール',
    event: 'BC',
    phase: 'BR()',
    text: '取込スクリプト',
    attributes: {},
  });
  doc.sourceTree = '<Function Name="秘密の原本"/>';
  await chooseFiles(editor.getByLabel('Web定義をインポート'), {
    name: 'definition.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(definition)),
  });
  await search(page, '取込スクリプト');
  await clickMatch(page, 'text');
  await selection(page, 'スクリプト', '取込スクリプト');
  await search(page, '秘密の原本');
  await expect(page.getByText('一致なし（検索対象外の内容は含みません）')).toBeVisible();
  await page.getByRole('button', { name: '設計モデルを追加' }).click();
  await page.getByRole('link', { name: '画面・ルールを設計' }).click();
  await expect(page.getByLabel('実行定義本文を検索（読取のみ）')).toHaveCount(0);
});

test('search clicks during a delayed save neither navigate nor drop the pending draft', async ({
  page,
}) => {
  await setup(page);
  const name = page.getByLabel('機能名', { exact: true });
  const where = page.getByLabel('固定検索条件', { exact: true });
  await name.fill('待機中の検索');
  await where.fill('保存前の条件');
  await search(page, '待機中');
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
    await expect(page.getByRole('button', { name: '設計を保存' })).toBeDisabled();
    await clickMatch(page, 'name', true);
    // raw-sleep: the held save keeps the app pending, so settling would wait for it.
    await page.waitForTimeout(120);
    await expect(name).not.toBeFocused();
    await expect(name).toHaveValue('待機中の検索');
    await expect(where).toHaveValue('保存前の条件');
  } finally {
    release();
  }
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  await settled(page);
  await expect(name).not.toBeFocused();
  await expect(name).toHaveValue('待機中の検索');
  await expect(where).toHaveValue('保存前の条件');
});

test('pending search requests cannot cross runtime document or project boundaries', async ({
  page,
}) => {
  await setup(page);
  await page.getByLabel('機能名', { exact: true }).fill('同じ検索値');
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  const firstId = new URL(page.url()).hash.split('/')[2];
  const response = await page.request.get(`/api/projects/${firstId}/application`);
  const { definition } = await response.json();
  const original = definition.documents[0];
  const copy = structuredClone(original);
  copy.id = 'other-runtime-document';
  definition.documents.push(copy);
  await chooseFiles(page.getByLabel('Web定義をインポート'), {
    name: 'two-documents.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(definition)),
  });
  await search(page, '同じ検索値');
  // The click and document switch happen in one browser task, before the delayed focus callback.
  await page.evaluate(() => {
    (document.querySelector('.modeler-text-results button') as HTMLButtonElement).click();
    (document.querySelector('select[aria-label="編集中の定義"]') as HTMLSelectElement).value =
      'other-runtime-document';
    document
      .querySelector('select[aria-label="編集中の定義"]')!
      .dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(page.getByLabel('編集中の定義')).toHaveValue('other-runtime-document');
  const secondName = page.getByLabel('機能名', { exact: true });
  await settled(page);
  await expect(secondName).toHaveValue('同じ検索値');
  await expect(secondName).not.toBeFocused();
  expect(
    await secondName.evaluate(
      (node) =>
        (node as HTMLInputElement).selectionStart === (node as HTMLInputElement).selectionEnd,
    ),
  ).toBe(true);

  const created = await page.request.post('/api/projects', { data: { name: '次のプロジェクト' } });
  expect(created.ok()).toBe(true);
  const { project } = await created.json();
  await page.getByLabel('編集中の定義').selectOption(original.id);
  await search(page, '同じ検索値');
  await page.evaluate((id) => {
    (document.querySelector('.modeler-text-results button') as HTMLButtonElement).click();
    window.location.hash = `#/projects/${id}/editor`;
  }, project.id);
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/editor`));
  await chooseFiles(page.getByLabel('Web定義をインポート'), {
    name: 'same-ids.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(definition)),
  });
  const nextName = page.getByLabel('機能名', { exact: true });
  await expect(nextName).toHaveValue('同じ検索値');
  await settled(page);
  await expect(nextName).not.toBeFocused();
  expect(
    await nextName.evaluate(
      (node) =>
        (node as HTMLInputElement).selectionStart === (node as HTMLInputElement).selectionEnd,
    ),
  ).toBe(true);
});

test('detail attributes and script metadata navigate to their exact editable controls', async ({
  page,
}) => {
  await setup(page);
  await page.getByRole('button', { name: '見出し・明細を作る' }).click();
  await page.getByLabel('明細テーブルを追加').selectOption('TABLE_1');
  await page.getByLabel('明細名').fill('明細の探し物');
  await page.getByLabel('明細の固定検索条件').fill('探し物=1');
  await page.locator('.detail-editor-panel').getByRole('button', { name: 'ルールを追加' }).click();
  await page.locator('.detail-editor-panel .script-definition summary').click();
  await page.locator('.detail-editor-panel').getByLabel('ルールのイベント').fill('探し物');
  await search(page, '探し物');
  await clickMatch(page, 'event');
  await selection(page, 'ルールのイベント', '探し物');
  await clickMatch(page, 'FixedWhere');
  await selection(page, '明細の固定検索条件', '探し物');
  await clickMatch(page, 'name');
  await selection(page, '明細名', '探し物');
});

test('runtime table rule is searchable in its existing Modeler editor', async ({ page }) => {
  await setup(page);
  await page.getByRole('link', { name: 'モデルを設計' }).click();
  await page.locator('.model-table-node').first().click();
  await page.getByRole('button', { name: 'ルールを追加' }).click();
  await page.locator('.script-definition').last().locator('summary').click();
  await page.getByLabel('スクリプト', { exact: true }).fill('テーブルの東京');
  await search(page, '東京');
  await clickMatch(page, 'text');
  await selection(page, 'スクリプト', '東京');
  const event = page.getByLabel('ルールのイベント', { exact: true });
  await event.fill('');
  await settled(page);
  await expect(event).toBeFocused();
  await typeKeys(event, 'BC;BU', { delay: 100 });
  await settled(page);
  await expect(event).toBeFocused();
  await expect(event).toHaveValue('BC;BU');
  await expect(page.getByLabel('スクリプト', { exact: true })).toHaveValue('テーブルの東京');
});
