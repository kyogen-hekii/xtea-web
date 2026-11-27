import { expect, test, type Page } from './support/owner-test';
import { chooseFiles, focusOn, pressFocused, pressKey, reloadSettled } from './support/settle';

async function setup(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('走査のレビュー回帰');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: 'テーブルを追加' }).click();
  await page.getByRole('link', { name: '画面・ルールを設計' }).click();
  await page.getByRole('button', { name: '一覧を作る' }).click();
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
  return `/api/projects/${new URL(page.url()).hash.split('/')[2]}/application`;
}
const scan = (page: Page) => page.getByRole('region', { name: '編集定義を走査・置換' });
const bookmarks = (page: Page) =>
  page.getByRole('region', { name: 'エディタの全ノードの一時しおり' });

async function importDraft(page: Page, definition: object) {
  await chooseFiles(page.getByLabel('Web定義をインポート'), {
    name: 'native-canonical.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(definition)),
  });
}

test('same-field match positions and reclick focus the live textarea', async ({ page }) => {
  await setup(page);
  await page.getByLabel('機能名', { exact: true }).fill('東京 東京');
  await scan(page).getByLabel('定義走査の検索文字列').fill('東京');
  const hits = scan(page)
    .getByRole('list', { name: '定義走査の結果' })
    .getByRole('button')
    .filter({ hasText: 'function:FUNCTION_1 · Name' });
  await expect(hits).toHaveCount(2);
  const textarea = scan(page).getByLabel('走査結果の本文');
  const selection = () =>
    textarea.evaluate((node) => ({
      start: (node as HTMLTextAreaElement).selectionStart,
      end: (node as HTMLTextAreaElement).selectionEnd,
    }));
  await hits.first().click();
  await expect(textarea).toBeFocused();
  expect(await selection()).toEqual({ start: 0, end: 2 });
  await hits.nth(1).click();
  await expect(textarea).toBeFocused();
  expect(await selection()).toEqual({ start: 3, end: 5 });
  await focusOn(textarea);
  await pressKey(textarea, 'Home');
  await hits.nth(1).click();
  expect(await selection()).toEqual({ start: 3, end: 5 });
  await expect(page.getByLabel('機能名', { exact: true })).toHaveValue('東京 東京');
});

test('unnumbered canonical button survives caption rename, sibling deletion and keyboard toggle/jump; input and busy guards', async ({
  page,
}) => {
  const route = await setup(page);
  const state = await (await page.request.get(route)).json();
  const doc = state.definition.documents.find((d: { kind: string }) => d.kind === 'runtime');
  const fn = doc.functions[0];
  fn.buttons = [
    {
      caption: '実行',
      action: 'EXIT',
      attributes: { Caption: '実行', Action: 'EXIT', Future: 'kept' },
    },
    { caption: '他', action: 'EDIT', attributes: { Future: 'kept' } },
  ];
  await importDraft(page, state.definition);
  const panel = bookmarks(page);
  const owner = `function:${fn.id}/button:metadata-action:{"Future":"kept"}:EXIT`;
  await panel.getByLabel('しおり対象ノード').selectOption(owner);
  await panel.getByText('ツリーの一時しおり（1〜9）').click();
  await page.evaluate(() =>
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: '!',
        code: 'Digit1',
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
      }),
    ),
  );
  await expect(panel.getByRole('button', { name: 'ジャンプ' }).first()).toBeEnabled();
  const editor = page.getByRole('region', { name: '操作と呼び出し' });
  await editor.getByLabel('ボタン名').first().fill('改名');
  await editor.getByRole('button', { name: 'このボタンを削除' }).nth(1).click();
  await panel.getByLabel('しおり対象ノード').selectOption('system');
  await panel.getByText('ツリーの一時しおり（1〜9）').click();
  await pressFocused(page, 'Control+1');
  await expect(panel.getByRole('region', { name: 'しおりの現在の定義ノード' })).toContainText(
    '改名',
  );
  await expect(panel.getByRole('region', { name: 'しおりの現在の定義ノード' })).toBeFocused();
  await focusOn(page.getByLabel('機能を検索'));
  await pressFocused(page, 'Control+Shift+2');
  await expect(panel.getByRole('button', { name: 'ジャンプ' }).nth(1)).toBeDisabled();
  let release!: () => void;
  let started!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const observed = new Promise<void>((resolve) => {
    started = resolve;
  });
  await page.route('**/api/projects/*/application', async (request) => {
    if (request.request().method() === 'PUT') {
      started();
      await held;
    }
    await request.continue();
  });
  const saveResponse = page.waitForResponse(
    (response) => response.request().method() === 'PUT' && response.url().endsWith('/application'),
  );
  try {
    await page.getByRole('button', { name: '設計を保存' }).click();
    await observed;
    await page.evaluate(() => {
      document.body.tabIndex = -1;
      // raw-keys: browser-side DOM focus
      document.body.focus();
    });
    // raw-keys: the held save keeps the app pending; the shortcut must be ignored meanwhile.
    await page.keyboard.press('Control+Shift+3');
    await expect(panel.getByRole('button', { name: 'ジャンプ' }).nth(2)).toBeDisabled();
  } finally {
    release();
  }
  await saveResponse;
  await page.unroute('**/api/projects/*/application');
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  await panel.getByText('ツリーの一時しおり（1〜9）').click();
  await page.evaluate(() =>
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: '!',
        code: 'Digit1',
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
      }),
    ),
  );
  await expect(panel.getByRole('button', { name: 'ジャンプ' }).first()).toBeDisabled();
});

test('native XF310 Column and Menu aliases survive selective replacement, direct edit, save and reload', async ({
  page,
}) => {
  const xml = `<System Name="Native"><Table ID="P" Name="Parent"><Field ID="ID" Name="ID" Type="CHAR" Size="8"/><Key Type="PK" Fields="ID"/></Table><Function ID="S" Name="Sheet" Type="XF310" HeaderTable="P" DetailTable="P"><Column DataSource="P.ID" FieldOptions="CAPTION(東京),HIDDEN"/></Function><Menu ID="M" Name="東京 menu" HelpURL="https://example.org/東京" Future="kept"/></System>`;
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む', exact: true }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'sheet.xeaf',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page
    .getByRole('textbox', { name: 'プロジェクト名 必須', exact: true })
    .fill('Column aliases');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await page.getByRole('link', { name: '画面・ルールを設計' }).click();
  const route = `/api/projects/${new URL(page.url()).hash.split('/')[2]}/application`;
  const scanner = scan(page);
  await scanner.getByLabel('定義走査の検索文字列').fill('東京');
  await scanner.getByLabel('定義走査の置換文字列').fill('大阪');
  await scanner.getByRole('button', { name: '置換をプレビュー' }).click();
  const choices = scanner.getByRole('list', { name: '定義置換のプレビュー' }).getByRole('checkbox');
  for (const checkbox of await choices.all()) {
    const label = (await checkbox.getAttribute('aria-label')) ?? '';
    if (
      !/^function:S\/columns:source:.* FieldOptions_CAPTION/.test(label) &&
      !label.includes('menu:M Name')
    )
      await checkbox.uncheck();
  }
  await scanner.getByRole('button', { name: 'プレビューした置換を下書きに反映' }).click();
  await scanner.getByLabel('定義走査の検索文字列').fill('大阪');
  await scanner
    .getByRole('list', { name: '定義走査の結果' })
    .getByRole('button')
    .filter({ hasText: /function:S\/detail:detail\/columns:source:.* · FieldOptions ·/ })
    .click();
  await scanner.getByLabel('走査結果の本文').fill('CAPTION(京都)');
  await scanner.getByLabel('定義走査の検索文字列').fill('東京');
  await scanner
    .getByRole('list', { name: '定義走査の結果' })
    .getByRole('button')
    .filter({ hasText: 'menu:M · HelpURL ·' })
    .click();
  await scanner.getByLabel('走査結果の本文').fill('https://example.org/京都');
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
  const document = async () =>
    (await (await page.request.get(route)).json()).definition.documents.find(
      (d: { kind: string }) => d.kind === 'runtime',
    );
  const assertAliases = (doc: Awaited<ReturnType<typeof document>>) => {
    const fn = doc.functions.find((value: { id: string }) => value.id === 'S');
    expect(fn.columns[0]).toMatchObject({
      caption: '京都',
      options: 'CAPTION(京都)',
      visible: true,
    });
    expect(fn.details[0].columns[0]).toEqual(fn.columns[0]);
    expect(doc.menus[0]).toMatchObject({
      name: '大阪 menu',
      helpUrl: 'https://example.org/京都',
      attributes: { Name: '大阪 menu', HelpURL: 'https://example.org/京都', Future: 'kept' },
    });
  };
  assertAliases(await document());
  await reloadSettled(page);
  assertAliases(await document());
});

test('imported nested projected options and XF310 predicates save and reload consistently', async ({
  page,
}) => {
  const route = await setup(page);
  const state = await (await page.request.get(route)).json();
  const doc = state.definition.documents.find((d: { kind: string }) => d.kind === 'runtime');
  const table = doc.tables[0];
  const fn = doc.functions[0];
  fn.type = 'XF300';
  fn.details = [
    {
      id: 'D',
      name: '明細',
      table: table.id,
      headerFields: [],
      keyFields: [],
      columns: [
        {
          source: `${table.id}.${table.fields[0].id}`,
          caption: '東京',
          options: 'CAPTION(東京),HIDDEN',
          visible: false,
        },
      ],
      filters: [],
      scripts: [],
      buttons: [
        {
          caption: '東京',
          action: 'EXIT',
          attributes: { Caption: '東京', Action: 'EXIT', Future: 'kept' },
        },
      ],
      attributes: { Caption: '明細', Future: 'detail' },
    },
  ];
  doc.functions.push({
    ...structuredClone(fn),
    id: 'SHEET',
    name: 'Sheet',
    type: 'XF310',
    details: [
      {
        ...structuredClone(fn.details[0]),
        id: 'single',
        attributes: { FixedWhere: '東京 = 1', OrderBy: '東京' },
      },
    ],
    attributes: { DetailFixedWhere: '東京 = 1', DetailOrderBy: '東京' },
  });
  await importDraft(page, state.definition);
  const scanner = scan(page);
  await scanner.getByLabel('定義走査の検索文字列').fill('東京');
  await scanner.getByLabel('定義走査の置換文字列').fill('$&');
  await scanner.getByRole('button', { name: '置換をプレビュー' }).click();
  const choices = scanner.getByRole('list', { name: '定義置換のプレビュー' });
  const only = choices.getByRole('checkbox', {
    name: /function:FUNCTION_1\/detail:D\/columns:.*FieldOptions_CAPTION を置換/,
  });
  for (const checkbox of await choices.getByRole('checkbox').all())
    if (
      (await checkbox.isChecked()) &&
      !(await checkbox.getAttribute('aria-label'))?.includes('FieldOptions_CAPTION')
    )
      await checkbox.uncheck();
  await expect(only).toBeChecked();
  await scanner.getByRole('button', { name: 'プレビューした置換を下書きに反映' }).click();
  await page.getByRole('button', { name: '設計を保存' }).click();
  const saved = (await (await page.request.get(route)).json()).definition.documents.find(
    (d: { kind: string }) => d.kind === 'runtime',
  );
  expect(saved.functions[0].details[0].columns[0]).toMatchObject({
    caption: '$&',
    options: 'CAPTION($&),HIDDEN',
    visible: false,
  });
  expect(saved.functions[0].details[0].buttons[0].attributes.Future).toBe('kept');
  await reloadSettled(page);
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  const reloaded = (await (await page.request.get(route)).json()).definition.documents.find(
    (d: { kind: string }) => d.kind === 'runtime',
  );
  expect(reloaded.functions[0].details[0].columns[0]).toEqual(
    saved.functions[0].details[0].columns[0],
  );
});
