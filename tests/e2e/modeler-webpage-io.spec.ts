import { expect, test, type Page } from './support/owner-test';
import { chooseFiles, focusOn, pressFocused, reloadSettled } from './support/settle';

async function setup(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('WebPage IO');
  await page.getByRole('button', { name: '作成する' }).click();
  await page.getByRole('button', { name: '設計モデルを追加' }).click();
  await page.getByRole('button', { name: '設計機能', exact: true }).click();
  await page.getByRole('button', { name: '機能を追加' }).click();
  await page.getByLabel('設計機能 ID').fill('F');
  await page.getByLabel('設計機能名').fill('Function');
  await page.getByRole('button', { name: '保存', exact: true }).click();
}
const project = (page: Page) => /#\/projects\/([^/]+)/.exec(page.url())![1]!;
test('project HTML has print settings and uses a scriptless print preview', async ({ page }) => {
  await setup(page);
  await page.getByRole('button', { name: 'Webページを追加' }).click();
  await page.getByLabel('Webページ ファイル名').fill('print.html');
  await expect(page.getByRole('button', { name: 'HTMLの印刷設定' })).toBeDisabled();
  await page.getByLabel('コンテンツ相対パス').fill('print.html');
  await chooseFiles(page.getByLabel('コンテンツファイル'), {
    name: 'print.html',
    mimeType: 'text/html',
    buffer: Buffer.from(
      '<h1>Print me</h1><div style="height:1700px"></div><p>Last line</p><script>throw Error()</script>',
    ),
  });
  await page.getByRole('button', { name: 'コンテンツを関連付け' }).click();
  await page.getByRole('button', { name: 'HTMLの印刷設定' }).click();
  const dialog = page.getByRole('dialog', { name: 'HTMLの印刷' });
  await expect(dialog.getByLabel('用紙')).toBeFocused();
  await dialog.getByLabel('用紙').selectOption('A3');
  await expect(
    dialog.getByRole('region', { name: 'HTML印刷プレビューのスクロール' }),
  ).toHaveAttribute('tabindex', '0');
  await expect(dialog.getByTitle('HTML印刷対象')).toHaveAttribute('tabindex', '-1');
  await dialog.getByLabel('縮尺 (%)').fill('120');
  await expect(dialog.locator('iframe')).toHaveAttribute(
    'sandbox',
    'allow-same-origin allow-modals',
  );
  const printable = dialog.frameLocator('iframe');
  await expect(printable.getByText('Print me')).toBeVisible();
  await expect(printable.locator('script')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'HTMLを印刷' })).toBeEnabled();
  await printable.locator('body').evaluate(() => {
    window.print = () => {
      document.body.setAttribute(
        'data-printed',
        String(
          [...document.querySelectorAll('style')].some((s) => s.textContent?.includes('zoom: 1.2')),
        ),
      );
      window.dispatchEvent(new Event('afterprint'));
    };
  });
  await dialog.getByRole('button', { name: 'HTMLを印刷' }).click();
  await expect(printable.locator('body')).toHaveAttribute('data-printed', 'true');
  await expect(dialog.getByRole('button', { name: 'HTMLを印刷' })).toBeFocused();
  await dialog.getByLabel('1ページに合わせる').check();
  await expect(dialog.getByLabel('縮尺 (%)')).toBeDisabled();
  await printable.locator('body').evaluate(() => {
    const tail = document.createElement('div');
    tail.style.height = '2000px';
    document.body.append(tail);
    window.print = () => {
      const css = [...document.querySelectorAll('style')].map((s) => s.textContent).join('\n');
      document.body.dataset.fit = String(/zoom: 0\.\d+/.test(css));
      window.dispatchEvent(new Event('afterprint'));
    };
  });
  await dialog.getByRole('button', { name: 'HTMLを印刷' }).click();
  await expect(printable.locator('body')).toHaveAttribute('data-fit', 'true');
  await dialog.getByLabel('固定ページ分割').check();
  await dialog.getByLabel('用紙幅でHTMLをレイアウト').check();
  const calculate = dialog.getByRole('button', { name: '固定ページを計算' });
  await focusOn(calculate);
  await pressFocused(page, 'Enter');
  await expect(dialog.locator('[aria-live="polite"]')).toHaveText(/固定ページ: [2-9] ページ/);
  await expect(calculate).toBeFocused();
  const sheets = dialog.frameLocator('iframe[title="固定ページのプレビュー"]');
  await expect(sheets.locator('section').first()).toBeVisible();
  await expect(sheets.locator('section').last()).toBeAttached();
  const fixedPrint = dialog.getByRole('button', { name: '固定ページを印刷' });
  await expect(fixedPrint).toBeEnabled();
  await pressFocused(page, 'Tab');
  await expect(fixedPrint).toBeFocused();
  await pressFocused(page, 'Escape');
  await expect(page.getByRole('button', { name: 'HTMLの印刷設定' })).toBeFocused();
});

test('WebPage and fields CRUD/copy, nested relative content, reload, security and persistence', async ({
  page,
}) => {
  await setup(page);
  await page.getByRole('button', { name: 'Webページを追加' }).click();
  await page.getByLabel('Webページ ID').fill('P');
  await page.getByLabel('Webページ名').fill('Preview');
  await page.getByLabel('Webページ ファイル名').fill('nested/page.html');
  await page.getByRole('button', { name: 'Webページを保存' }).click();
  await page.getByLabel('Webページを選択').selectOption({ label: 'P — Preview' });
  await expect(page.getByText(/関連付けられたHTMLが見つかりません/)).toBeVisible();
  await page.getByLabel('コンテンツ相対パス').fill('nested/page.html');
  await chooseFiles(page.getByLabel('コンテンツファイル'), {
    name: 'page.html',
    mimeType: 'text/html',
    buffer: Buffer.from(
      '<html><head><link rel="stylesheet" href="styles/main.css"></head><body><form action="/api/projects"><h1>Safe preview</h1><label>Name<input value="Alice"></label><p>Explanation</p><button type="submit">Submit</button></form><img src="images/pixel.png"><script>parent.document.body.innerHTML="ATTACK"</script><img src="../../private.png"><a href="javascript:alert(1)">link</a></body></html>',
    ),
  });
  await page.getByRole('button', { name: 'コンテンツを関連付け' }).click();
  await page.getByLabel('コンテンツ相対パス').fill('nested/images/pixel.png');
  await chooseFiles(page.getByLabel('コンテンツファイル'), {
    name: 'pixel.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==',
      'base64',
    ),
  });
  await page.getByRole('button', { name: 'コンテンツを関連付け' }).click();
  await page.getByLabel('コンテンツ相対パス').fill('nested/styles/main.css');
  await chooseFiles(page.getByLabel('コンテンツファイル'), {
    name: 'main.css',
    mimeType: 'text/css',
    buffer: Buffer.from('h1 { color: green; }'),
  });
  await page.getByRole('button', { name: 'コンテンツを関連付け' }).click();
  await page.getByRole('button', { name: 'プレビューを再読込' }).click();
  const frame = page.frameLocator('iframe[title="Webページ読取専用プレビュー"]');
  await expect(frame.getByText('Safe preview')).toBeVisible();
  await expect(frame.locator('h1')).toHaveCSS('color', 'rgb(0, 128, 0)');
  await expect(frame.locator('img').first()).toHaveAttribute('src', /^data:image\/png;base64,/);
  await expect(frame.getByText('Explanation')).toBeVisible();
  await expect(frame.locator('form')).not.toHaveAttribute('action');
  await expect(frame.locator('input')).toHaveValue('Alice');
  await expect(frame.locator('input,button')).toHaveCount(2);
  await expect(frame.locator('input')).toBeDisabled();
  await expect(frame.locator('button')).toBeDisabled();
  await expect(frame.locator('script,iframe,object')).toHaveCount(0);
  await expect(page.locator('iframe[title="Webページ読取専用プレビュー"]')).toHaveAttribute(
    'sandbox',
    '',
  );
  await expect(frame.locator('a')).not.toHaveAttribute('href', /javascript/);
  await expect(page.getByText(/画像を表示できません/)).toBeVisible();
  await page.getByRole('button', { name: 'Web項目を追加' }).click();
  await page.getByLabel('Web項目名').fill('First');
  await page.getByLabel('Web項目ラベル').fill('Label');
  await page.getByRole('button', { name: 'Web項目を保存' }).click();
  await page.getByRole('button', { name: 'Web項目を追加' }).click();
  await page.getByLabel('Web項目名').fill('Tail');
  await page.getByLabel('Web項目一覧順').fill('9999');
  await page.getByRole('button', { name: 'Web項目を保存' }).click();
  await expect(page.getByLabel('Webページ項目一覧').getByRole('listitem')).toHaveCount(2);
  await page.getByLabel('Webページのコピー先ID').fill('Q');
  await page.getByRole('button', { name: 'Webページをコピー' }).click();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await reloadSettled(page);
  const state = await (await page.request.get(`/api/projects/${project(page)}/application`)).json();
  const entries = state.definition.documents.find((d: { kind: string }) => d.kind === 'design')
    .nativeDefinitions.entries;
  const pages = entries.filter((e: { kind: string }) => e.kind === 'IOWebPage');
  expect(pages.map((p: { attributes: { ID: string } }) => p.attributes.ID)).toEqual(['P', 'Q']);
  const fields = entries.filter((e: { kind: string }) => e.kind === 'IOWebPageField');
  expect(fields).toHaveLength(4);
  expect(new Set(fields.map((f: { id: string }) => f.id)).size).toBe(4);
  await page.setViewportSize({ width: 390, height: 700 });
  await page.getByLabel('編集中の定義').selectOption({ label: '新しい設計モデル / 設計モデル' });
  await page.getByRole('button', { name: '設計機能', exact: true }).click();
  await page.getByLabel('設計機能を選択').selectOption('0');
  await page.getByLabel('Webページを選択').selectOption({ label: 'Q — Preview コピー' });
  await expect(page.getByLabel('Webページ項目一覧').getByRole('listitem')).toHaveCount(2);
  await expect(
    page.frameLocator('iframe[title="Webページ読取専用プレビュー"]').getByText('Safe preview'),
  ).toBeVisible();
  await page.getByLabel('Webページ ファイル名').fill('nested/%252e%252e/private.html');
  await expect(page.getByText('安全でないパスまたはURLです')).toBeVisible();
  await expect(page.locator('iframe[title="Webページ読取専用プレビュー"]')).toHaveCount(0);
  await page.getByLabel('Webページ ファイル名').fill('https://u:p@example.org/');
  await expect(page.getByText('安全でないパスまたはURLです')).toBeVisible();
  await page.getByRole('button', { name: 'Web項目 2 を削除' }).click();
  await expect(page.getByLabel('Webページ項目一覧').getByRole('listitem')).toHaveCount(1);
  await page.getByRole('button', { name: 'Webページを削除' }).click();
  await expect(page.getByLabel('Webページを選択').locator('option')).toHaveCount(2);
  await page.getByLabel('Webページを選択').selectOption({ label: 'P — Preview' });
  await expect(page.getByLabel('Webページ項目一覧').getByRole('listitem')).toHaveCount(2);
});

test('edit and reorder normal fields; replace same-path HTML and reload external HTTP(S) preview', async ({
  page,
}) => {
  await setup(page);
  await page.getByRole('button', { name: 'Webページを追加' }).click();
  await page.getByLabel('Webページ ID').fill('P');
  await page.getByLabel('Webページ名').fill('Original');
  await page.getByLabel('Webページ ファイル名').fill('pages/form.html');
  await page.getByRole('button', { name: 'Webページを保存' }).click();
  await page.getByLabel('Webページを選択').selectOption({ label: 'P — Original' });
  await page.getByLabel('Webページ名').fill('Edited');
  await page.getByLabel('Webページの説明').fill('edited description');
  await page.getByRole('button', { name: 'Webページを保存' }).click();
  await page.getByLabel('コンテンツ相対パス').fill('pages/form.html');
  await chooseFiles(page.getByLabel('コンテンツファイル'), {
    name: 'form.html',
    mimeType: 'text/html',
    buffer: Buffer.from('<h1>Old content</h1>'),
  });
  await page.getByRole('button', { name: 'コンテンツを関連付け' }).click();
  const local = page.frameLocator('iframe[title="Webページ読取専用プレビュー"]');
  await expect(local.getByText('Old content')).toBeVisible();
  await chooseFiles(page.getByLabel('コンテンツファイル'), {
    name: 'form.html',
    mimeType: 'text/html',
    buffer: Buffer.from('<h1>New content</h1>'),
  });
  await page.getByRole('button', { name: 'コンテンツを関連付け' }).click();
  await page.getByRole('button', { name: 'プレビューを再読込' }).click();
  await expect(local.getByText('New content')).toBeVisible();
  await expect(local.getByText('Old content')).toHaveCount(0);
  for (const name of ['A', 'B']) {
    await page.getByRole('button', { name: 'Web項目を追加' }).click();
    await page.getByLabel('Web項目名').fill(name);
    await page.getByRole('button', { name: 'Web項目を保存' }).click();
  }
  await page
    .getByLabel('Webページ項目一覧')
    .getByRole('listitem')
    .first()
    .getByRole('button', { name: /A/ })
    .click();
  await page.getByLabel('Web項目名').fill('A edited');
  await page.getByLabel('Web項目ラベル').fill('Changed');
  await page.getByLabel('Web項目タイプ').selectOption('REQUIRED');
  await page.getByRole('button', { name: 'Web項目を保存' }).click();
  await page.getByRole('button', { name: 'Web項目 2 を上へ' }).click();
  await expect(page.getByLabel('Webページ項目一覧').getByRole('listitem').first()).toContainText(
    '0010',
  );
  await expect(page.getByLabel('Webページ項目一覧').getByRole('listitem').first()).toContainText(
    'B',
  );
  await expect(page.getByLabel('Webページ項目一覧').getByRole('listitem').nth(1)).toContainText(
    '0020',
  );
  let remoteVersion = 'Remote old';
  await page.route('https://preview.example.test/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: `<h1>${remoteVersion}</h1>` }),
  );
  await page.getByLabel('Webページ ファイル名').fill('https://preview.example.test/sample');
  const remote = page.frameLocator('iframe[title="外部Webページ読取専用プレビュー"]');
  await expect(remote.getByText('Remote old')).toBeVisible();
  remoteVersion = 'Remote new';
  await page.getByRole('button', { name: 'プレビューを再読込' }).click();
  await expect(remote.getByText('Remote new')).toBeVisible();
  // Restore the portable relative path before persisting the definition.
  await page.getByLabel('Webページ ファイル名').fill('pages/form.html');
  await page.getByRole('button', { name: 'Webページを保存' }).click();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await reloadSettled(page);
  const state = await (await page.request.get(`/api/projects/${project(page)}/application`)).json();
  const entries = state.definition.documents.find((d: { kind: string }) => d.kind === 'design')
    .nativeDefinitions.entries;
  const saved = entries.find((e: { kind: string }) => e.kind === 'IOWebPage');
  expect(saved.attributes).toMatchObject({
    Name: 'Edited',
    Descriptions: 'edited description',
    FileName: 'pages/form.html',
  });
  expect(
    entries
      .filter((e: { kind: string }) => e.kind === 'IOWebPageField')
      .sort((a: { attributes: { SortKey: string } }, b: { attributes: { SortKey: string } }) =>
        a.attributes.SortKey.localeCompare(b.attributes.SortKey),
      )
      .map((e: { attributes: { Name: string; SortKey: string } }) => [
        e.attributes.Name,
        e.attributes.SortKey,
      ]),
  ).toEqual([
    ['B', '0010'],
    ['A edited', '0020'],
  ]);
  await page.getByLabel('編集中の定義').selectOption({ label: '新しい設計モデル / 設計モデル' });
  await page.getByRole('button', { name: '設計機能', exact: true }).click();
  await page.getByLabel('設計機能を選択').selectOption('0');
  await page.getByLabel('Webページを選択').selectOption({ label: 'P — Edited' });
  await expect(
    page.frameLocator('iframe[title="Webページ読取専用プレビュー"]').getByText('New content'),
  ).toBeVisible();
});

test('failed saves keep drafts and dependency rejection remains visible', async ({ page }) => {
  const xml =
    '<System Name="Design"><Function ID="F" Name="Function"><IOWebPage ID="P" Name="Protected"/></Function><Task ID="T"><TaskAction Label="launch"><TaskFunctionIO FunctionID="F" IOID="P"/></TaskAction></Task></System>';
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む' }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'design.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(xml),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('Dependencies');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await page.getByRole('button', { name: '設計機能', exact: true }).click();
  await page.getByLabel('設計機能を選択').selectOption('0');
  await page.getByLabel('Webページを選択').selectOption({ label: 'P — Protected' });
  await page.getByRole('button', { name: 'Webページを削除' }).click();
  await expect(page.getByRole('alert')).toContainText('参照');
  await expect(page.getByLabel('Webページを選択')).not.toHaveValue('');
  await expect(page.getByLabel('Webページ名')).toHaveValue('Protected');
  await page.getByLabel('Webページ ID').fill('RENAME');
  await page.getByRole('button', { name: 'Webページを保存' }).click();
  await expect(page.getByRole('alert')).toContainText('参照');
  await expect(page.getByLabel('Webページ ID')).toHaveValue('RENAME');
  await page.getByRole('button', { name: 'Webページを追加' }).click();
  await page.getByLabel('Webページ ID').fill('P');
  await page.getByLabel('Webページ名').fill('Duplicate');
  await page.getByRole('button', { name: 'Webページを保存' }).click();
  await expect(page.getByRole('alert')).toContainText('同じ入出力ID');
  await expect(page.getByLabel('Webページ名')).toHaveValue('Duplicate');
  await page.getByLabel('Webページ ID').fill('Q');
  await page.getByRole('button', { name: 'Webページを保存' }).click();
  await page.getByLabel('Webページを選択').selectOption({ label: 'P — Protected' });
  await page.getByRole('button', { name: 'Web項目を追加' }).click();
  await page.getByLabel('Web項目ラベル').fill('Keep me');
  await page.getByRole('button', { name: 'Web項目を保存' }).click();
  await expect(page.getByRole('alert')).toContainText('項目名');
  await expect(page.getByLabel('Web項目ラベル')).toHaveValue('Keep me');
  await page.getByLabel('Web項目名').fill('Valid');
  await page.getByRole('button', { name: 'Web項目を保存' }).click();
  await expect(page.getByLabel('Webページ項目一覧').getByRole('listitem')).toHaveCount(1);
});
