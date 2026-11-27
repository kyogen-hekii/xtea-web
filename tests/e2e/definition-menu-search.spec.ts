import { expect, test, type Page } from './support/owner-test';
import { chooseFiles, settled } from './support/settle';

async function setup(page: Page) {
  const created = await page.request.post('/api/projects', { data: { name: 'Menu scan' } });
  const { project } = await created.json();
  await page.goto(`/#/projects/${project.id}/editor`);
  return project.id as string;
}
const search = (page: Page, text: string) =>
  page.getByLabel('実行定義本文を検索（読取のみ）').fill(text);
const results = (page: Page) => page.getByRole('list', { name: '実行定義本文の検索結果' });
async function selected(page: Page, label: string, value: string) {
  const control = page.getByLabel(label, { exact: true });
  await expect(control).toBeFocused();
  await expect
    .poll(() =>
      control.evaluate((node) => {
        const input = node as HTMLInputElement;
        return input.value.slice(input.selectionStart!, input.selectionEnd!);
      }),
    )
    .toBe(value);
}

test('new menus: duplicate names, Unicode selection, unsafe and safe URLs remain text, and search never changes the draft', async ({
  page,
}) => {
  await setup(page);
  await page.getByRole('button', { name: 'メニューを追加' }).click();
  await page.getByRole('button', { name: 'メニューを追加' }).click();
  const cards = page.locator('.menu-editor-card');
  const ids = await cards
    .locator('input[data-menu-name]')
    .evaluateAll((nodes) =>
      nodes.map((node) => (node as HTMLInputElement).getAttribute('aria-label')!.split(' ')[0]),
    );
  await cards
    .nth(0)
    .getByLabel(/ メニュー名/)
    .fill('同名 İ東京');
  await cards
    .nth(1)
    .getByLabel(/ メニュー名/)
    .fill('同名 İ東京');
  await cards
    .nth(0)
    .getByLabel(/ ヘルプURL/)
    .fill('javascript:東京');
  await cards
    .nth(1)
    .getByLabel(/ ヘルプURL/)
    .fill('https://example.org/東京');
  await search(page, '東京');
  await expect(results(page).getByRole('button')).toHaveCount(4);
  await results(page)
    .getByRole('button')
    .filter({ hasText: `(${ids[1]}) · name ·` })
    .click();
  await selected(page, `${ids[1]} メニュー名`, '東京');
  await results(page)
    .getByRole('button')
    .filter({ hasText: `(${ids[0]}) · helpUrl ·` })
    .click();
  await selected(page, `${ids[0]} ヘルプURL`, '東京');
  await results(page)
    .getByRole('button')
    .filter({ hasText: `(${ids[1]}) · helpUrl ·` })
    .click();
  await selected(page, `${ids[1]} ヘルプURL`, '東京');
  await search(page, 'i\u0307');
  await results(page)
    .getByRole('button')
    .filter({ hasText: `(${ids[0]})` })
    .click();
  await selected(page, `${ids[0]} メニュー名`, 'İ');
  await cards
    .nth(1)
    .getByLabel(/ ヘルプURL/)
    .fill('https://example.org/東京/追記');
  await settled(page);
  await expect(cards.nth(1).getByLabel(/ ヘルプURL/)).toBeFocused();
  await expect(cards.nth(0).getByLabel(/ メニュー名/)).toHaveValue('同名 İ東京');
  await expect(cards.nth(1).getByLabel(/ メニュー名/)).toHaveValue('同名 İ東京');
  await expect(page.getByText('未保存の変更あり')).toBeVisible();
  await expect(page.locator('.menu-editor-card a')).toHaveCount(0);
});

test('imported projected menus: duplicated IDs omitted, sourceTree/options excluded, stale edits and document switches cannot focus', async ({
  page,
}) => {
  const id = await setup(page);
  const response = await page.request.get(`/api/projects/${id}/application`);
  const { definition } = await response.json();
  const doc = definition.documents.find((item: { kind: string }) => item.kind === 'runtime');
  doc.menus = [
    { id: 'A', name: '輸入東京', helpUrl: 'https://example.org/東京', functions: [] },
    {
      id: 'B',
      name: '輸入東京',
      helpUrl: 'javascript:東京',
      functions: [],
      options: [{ functionId: 'none', index: '0', attributes: { OptionName: '隠された値' } }],
    },
    { id: 'X', name: '重複東京', functions: [] },
    { id: 'X', name: '重複東京', functions: [] },
  ];
  doc.sourceTree = '<Menu Name="原本だけの値"/>';
  const copy = structuredClone(doc);
  copy.id = 'other-runtime';
  definition.documents.push(copy);
  await chooseFiles(page.getByLabel('Web定義をインポート'), {
    name: 'menus.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(definition)),
  });
  await search(page, '東京');
  await expect(results(page).getByRole('button')).toHaveCount(4);
  await results(page).getByRole('button').filter({ hasText: '(B) · helpUrl ·' }).click();
  await selected(page, 'B ヘルプURL', '東京');
  await search(page, '原本だけの値');
  await expect(page.getByText('一致なし（検索対象外の内容は含みません）')).toBeVisible();
  await search(page, '隠された値');
  await expect(page.getByText('一致なし（検索対象外の内容は含みません）')).toBeVisible();
  await search(page, '東京');
  // A click followed by a draft edit in the same browser task must discard its delayed focus.
  await page.evaluate(() => {
    (document.querySelector('.modeler-text-results button') as HTMLButtonElement).click();
    const input = document.querySelector(
      '.menu-editor-card input[data-menu-name]',
    ) as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      '変更済み',
    );
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(page.getByLabel('A メニュー名')).toHaveValue('変更済み');
  await settled(page);
  await expect(page.getByLabel('A メニュー名')).not.toBeFocused();
  // A document switch must invalidate a pending result even when text and IDs match.
  await page.evaluate(() => {
    (document.querySelector('.modeler-text-results button') as HTMLButtonElement).click();
    (document.querySelector('select[aria-label="編集中の定義"]') as HTMLSelectElement).value =
      'other-runtime';
    document
      .querySelector('select[aria-label="編集中の定義"]')!
      .dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(page.getByLabel('編集中の定義')).toHaveValue('other-runtime');
  await settled(page);
  await expect(page.getByLabel('A メニュー名')).not.toBeFocused();
});

test('busy save discards menu search clicks and does not change the pending draft', async ({
  page,
}) => {
  await setup(page);
  await page.getByRole('button', { name: 'メニューを追加' }).click();
  const name = page.locator('.menu-editor-card input[data-menu-name]');
  await name.fill('待機東京');
  await search(page, '東京');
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
    // Saving makes the Editor inert; dispatch the queued click to exercise its busy guard.
    await page
      .getByRole('list', { name: '実行定義本文の検索結果', includeHidden: true })
      .getByRole('button', { includeHidden: true })
      .first()
      .dispatchEvent('click');
    // raw-sleep: the held save keeps the app pending, so settling would wait for it.
    await page.waitForTimeout(120);
    await expect(name).not.toBeFocused();
    await expect(name).toHaveValue('待機東京');
  } finally {
    release();
  }
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  await settled(page);
  await expect(name).not.toBeFocused();
});
