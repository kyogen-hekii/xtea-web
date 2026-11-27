import { expect, test, type Page } from './support/owner-test';
import { chooseFiles, reloadSettled } from './support/settle';

async function setup(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('走査の往復');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: 'テーブルを追加' }).click();
  await page.getByRole('link', { name: '画面・ルールを設計' }).click();
  await page.getByRole('button', { name: '一覧を作る' }).click();
  await page.getByRole('button', { name: '設計を保存' }).click();
  return `/api/projects/${new URL(page.url()).hash.split('/')[2]}/application`;
}
const scan = (page: Page) => page.getByRole('region', { name: '編集定義を走査・置換' });
const bookmarks = (page: Page) =>
  page.getByRole('region', { name: 'エディタの全ノードの一時しおり' });

// Import Web canonical content, not a hardcoded application. This is also the storage serializer's
// round-trip for sourceTree, OptionName metadata, screen/script attributes and edited table fields.
test('imported canonical nested targets: draft edit, selective preview, save/reload and active isolation until apply', async ({
  page,
}) => {
  const route = await setup(page);
  const before = await (await page.request.get(route)).json();
  const doc = before.definition.documents.find((item: { kind: string }) => item.kind === 'runtime');
  const table = doc.tables[0];
  const fn = doc.functions[0];
  table.name = '東京表';
  table.description = '東京の説明';
  table.fields[0].name = '東京項目';
  table.fields[0].attributes.Name = '東京項目';
  fn.name = '東京機能';
  fn.attributes.Name = '東京機能';
  fn.scripts.push({
    id: 'import-script',
    name: '東京のルール',
    event: 'BC',
    phase: 'BR()',
    text: 'var info = "東京";',
    attributes: { Keep: 'unknown' },
  });
  const menuId = 'imported-menu';
  doc.menus.push({
    id: menuId,
    name: '東京業務',
    functions: [fn.id],
    options: [
      {
        functionId: fn.id,
        index: '10',
        optionName: '東京メニュー',
        attributes: { OptionName: '東京メニュー', Keep: 'native' },
      },
    ],
  });
  doc.sourceTree = '<System Name="東京 kept"/>';
  await chooseFiles(page.getByLabel('Web定義をインポート'), {
    name: 'canonical.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(before.definition)),
  });
  await scan(page).getByLabel('定義走査の検索文字列').fill('東京');
  const matches = scan(page).getByRole('list', { name: '定義走査の結果' });
  await matches.getByRole('button').filter({ hasText: 'field:' }).first().click();
  await expect(scan(page).getByLabel('走査結果の本文')).toHaveValue('東京項目');
  await scan(page).getByLabel('走査結果の本文').fill('京都項目');
  await expect(scan(page).getByLabel('走査結果の本文')).toHaveValue('京都項目');
  await scan(page).getByLabel('定義走査の置換文字列').fill('大阪');
  await scan(page).getByRole('button', { name: '置換をプレビュー' }).click();
  // A selected replacement must leave the imported script and original XML untouched.
  const scriptChoice = scan(page).getByRole('checkbox', {
    name: /script:import-script text を置換/,
  });
  await scriptChoice.uncheck();
  await scan(page).getByRole('button', { name: 'プレビューした置換を下書きに反映' }).click();
  await expect(page.getByLabel('機能名', { exact: true })).toHaveValue('大阪機能');
  const unsaved = await (await page.request.get(route)).json();
  expect(
    unsaved.definition.documents.find((d: { kind: string }) => d.kind === 'runtime').functions[0]
      .name,
  ).not.toBe('大阪機能');
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  const saved = await (await page.request.get(route)).json();
  const savedDoc = saved.definition.documents.find((d: { kind: string }) => d.kind === 'runtime');
  expect(savedDoc.tables[0].fields[0].name).toBe('京都項目');
  expect(savedDoc.tables[0].fields[0].attributes.Name).toBe('京都項目');
  expect(savedDoc.functions[0].scripts[0].text).toBe('var info = "東京";');
  expect(
    savedDoc.menus.find((m: { id: string }) => m.id === menuId).options[0].attributes,
  ).toMatchObject({ OptionName: '大阪メニュー', Keep: 'native' });
  expect(savedDoc.sourceTree).toBe('<System Name="東京 kept"/>');
  expect(saved.activeRevision).not.toBe(saved.revision);
  await reloadSettled(page);
  await expect(page.getByLabel('機能名', { exact: true })).toHaveValue('大阪機能');
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await expect
    .poll(async () => (await (await page.request.get(route)).json()).activeRevision)
    .toBe(saved.revision);
  await page.getByRole('link', { name: 'アプリを実行', exact: true }).click();
  await expect(page.locator('.runner-layout .function-browser')).toContainText('大阪機能');
});

test('bookmark option follows native slot moves; key and join open the current read-only node', async ({
  page,
}) => {
  const route = await setup(page);
  const state = await (await page.request.get(route)).json();
  const doc = state.definition.documents.find((d: { kind: string }) => d.kind === 'runtime');
  const table = doc.tables[0];
  const fn = doc.functions[0];
  table.keys[0].id = 'native-key';
  table.references.push({
    id: 'native-join',
    target: table.id,
    alias: 'J',
    fields: [],
    targetFields: [],
    displayFields: [],
    enforce: false,
    attributes: { Keep: 'join' },
  });
  doc.menus.push({
    id: 'menu',
    name: '移動',
    functions: [fn.id, 'other'],
    options: [
      { functionId: fn.id, index: '01', optionName: 'First' },
      { functionId: 'other', index: '02', optionName: 'Second' },
    ],
  });
  await chooseFiles(page.getByLabel('Web定義をインポート'), {
    name: 'bookmarks.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(state.definition)),
  });
  const target = bookmarks(page).getByLabel('しおり対象ノード');
  await target.selectOption(`menu:menu/option:${fn.id}`);
  await bookmarks(page).getByRole('button', { name: '設定' }).first().click();
  await page
    .getByRole('region', { name: 'メニューの編集' })
    .getByRole('button', { name: /2 上へ/ })
    .click();
  await bookmarks(page).getByRole('button', { name: 'ジャンプ' }).first().click();
  await expect(
    bookmarks(page).getByRole('region', { name: 'しおりの現在の定義ノード' }),
  ).toContainText('First');
  await expect(
    bookmarks(page).getByRole('region', { name: 'しおりの現在の定義ノード' }),
  ).toContainText('"index": "02"');
  await target.selectOption(`table:${table.id}/key:native-key`);
  await bookmarks(page).getByRole('button', { name: '設定' }).nth(1).click();
  await bookmarks(page).getByRole('button', { name: 'ジャンプ' }).nth(1).click();
  await expect(
    bookmarks(page).getByRole('region', { name: 'しおりの現在の定義ノード' }),
  ).toContainText('native-key');
  await target.selectOption(`table:${table.id}/join:native-join`);
  await bookmarks(page).getByRole('button', { name: '設定' }).nth(2).click();
  await bookmarks(page).getByRole('button', { name: 'ジャンプ' }).nth(2).click();
  await expect(
    bookmarks(page).getByRole('region', { name: 'しおりの現在の定義ノード' }),
  ).toContainText('Keep');
  await expect(
    bookmarks(page).getByRole('region', { name: 'しおりの現在の定義ノード' }),
  ).toBeFocused();
  await page.getByRole('checkbox', { name: '移動', exact: true }).uncheck();
  await expect(bookmarks(page).getByRole('button', { name: 'ジャンプ' }).first()).toBeDisabled();
  await expect(bookmarks(page).getByRole('status')).toContainText('削除');
});

test('scan compile-only rejects invalid ECMAScript, busy/stale preview and save version conflict preserve draft', async ({
  page,
}) => {
  const route = await setup(page);
  await page.getByRole('button', { name: 'ルールを追加' }).click();
  await page.locator('.script-definition').last().locator('summary').click();
  await page.getByLabel('スクリプト', { exact: true }).fill('var x = 1;');
  await scan(page).getByLabel('定義走査の検索文字列').fill('1');
  await scan(page).getByLabel('定義走査の置換文字列').fill('(');
  await scan(page).getByRole('button', { name: '置換をプレビュー' }).click();
  await scan(page).getByRole('button', { name: 'プレビューした置換を下書きに反映' }).click();
  await expect(scan(page).getByRole('alert')).toContainText('ECMAScript構文エラー');
  await expect(page.getByLabel('スクリプト', { exact: true })).toHaveValue('var x = 1;');
  await scan(page).getByRole('button', { name: 'プレビューをキャンセル' }).click();
  await scan(page).getByLabel('定義走査の置換文字列').fill('2');
  await scan(page).getByRole('button', { name: '置換をプレビュー' }).click();
  let releaseSyntax!: () => void;
  let syntaxStarted!: () => void;
  const syntaxHeld = new Promise<void>((resolve) => {
    releaseSyntax = resolve;
  });
  const syntaxObserved = new Promise<void>((resolve) => {
    syntaxStarted = resolve;
  });
  await page.route('**/api/script-syntax', async (request) => {
    syntaxStarted();
    await syntaxHeld;
    await request.continue();
  });
  const syntaxResponse = page.waitForResponse((response) =>
    response.url().endsWith('/api/script-syntax'),
  );
  try {
    await scan(page).getByRole('button', { name: 'プレビューした置換を下書きに反映' }).click();
    await syntaxObserved;
    await page.getByLabel('機能名', { exact: true }).fill('競合前の下書き');
  } finally {
    releaseSyntax();
  }
  await syntaxResponse;
  await page.unroute('**/api/script-syntax');
  await expect(page.getByLabel('スクリプト', { exact: true })).toHaveValue('var x = 1;');
  await expect(
    scan(page).getByRole('button', { name: 'プレビューした置換を下書きに反映' }),
  ).toHaveCount(0);
  let release!: () => void;
  let observed!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    observed = resolve;
  });
  await page.route('**/api/projects/*/application', async (request) => {
    if (request.request().method() === 'PUT') {
      observed();
      await held;
    }
    await request.continue();
  });
  try {
    await page.getByRole('button', { name: '設計を保存' }).click();
    await started;
    await expect(scan(page).getByRole('button', { name: '置換をプレビュー' })).toBeDisabled();
  } finally {
    release();
  }
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  await page.unroute('**/api/projects/*/application');
  await page.getByLabel('機能名', { exact: true }).fill('競合前の下書き2');
  const state = await (await page.request.get(route)).json();
  const competitor = await page.request.put(route, {
    data: { revision: state.revision, definition: state.definition },
  });
  expect(competitor.status()).toBe(200);
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByRole('alert')).toContainText('別の画面');
  await expect(page.getByLabel('機能名', { exact: true })).toHaveValue('競合前の下書き2');
  const persisted = await (await page.request.get(route)).json();
  expect(
    persisted.definition.documents.find((d: { kind: string }) => d.kind === 'runtime').functions[0]
      .name,
  ).not.toBe('競合前の下書き2');
});
