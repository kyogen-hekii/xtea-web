import { expect, test } from './support/owner-test';
import { chooseFiles, reloadSettled, settled } from './support/settle';

/**
 * M02 システム説明・版・用語とルール・外部資料。モーダル内の入力はaria-labelで、
 * 用語一覧は「用語とルール」テーブルのセルで特定する。待機は役割・状態・応答に対して行う。
 * 設計専用モデルはDB適用せず、保存・再読込とAPIの永続化内容まで確かめる。
 */
const openSystemEditor = async (page: import('@playwright/test').Page) => {
  await page.getByRole('button', { name: 'システム定義', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'システム定義', exact: true })).toBeVisible();
};

const termTitles = (page: import('@playwright/test').Page) =>
  page.getByLabel('用語とルール', { exact: true }).locator('tbody tr td:nth-child(3)');

const termRow = (page: import('@playwright/test').Page, title: string) =>
  page.getByLabel('用語とルール', { exact: true }).locator('tbody tr').filter({ hasText: title });

async function saveDesign(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
}

test('new design model: edits description, version and ordered terms, saves and reloads them without applying a database', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'プロジェクト名 必須', exact: true })
    .fill('システム節の新規');
  await page.getByRole('button', { name: '作成する', exact: true }).click();
  // 設計専用モデルでの確認のため、設計モデルを追加してから編集する。
  await page.getByRole('button', { name: '設計モデルを追加', exact: true }).click();

  await openSystemEditor(page);
  // 日本語・改行・URL・空行をそのまま入力する。
  await page.getByLabel('バージョン', { exact: true }).fill('0.1');
  await page
    .getByLabel('システムの説明', { exact: true })
    .fill('1行目\n\nURL: https://example.com/sys?a=1&b=2\n（末尾の説明）');
  await page.getByRole('button', { name: '用語を追加', exact: true }).click();
  await page.getByLabel('用語のタイトル', { exact: true }).fill('用語B');
  await page.getByLabel('用語の一覧順', { exact: true }).fill('0020');
  await page.getByLabel('用語の説明', { exact: true }).fill('る\nぶ');
  await page.getByLabel('用語の外部ファイル名', { exact: true }).fill('https://example.com/b.html');
  await page.getByRole('button', { name: '用語を追加', exact: true }).click();
  await page.getByLabel('用語のタイトル', { exact: true }).fill('用語A');
  await page.getByLabel('用語の一覧順', { exact: true }).fill('0010');
  // 一覧順（SortKey）のコード単位昇順で並ぶ。
  await expect(termTitles(page)).toHaveText(['用語A', '用語B']);
  await expect(termRow(page, '用語B').locator('a')).toHaveAttribute(
    'href',
    'https://example.com/b.html',
  );

  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await saveDesign(page);
  await reloadSettled(page);
  // 再読込後は先頭の文書（実行定義）が開くため、設計モデルへ切り替える。
  await page.getByLabel('編集中の定義').selectOption({ label: '新しい設計モデル / 設計モデル' });
  await openSystemEditor(page);
  // 保存・再読込で内容と順序が一致する。
  await expect(page.getByLabel('バージョン', { exact: true })).toHaveValue('0.1');
  await expect(page.getByLabel('システムの説明', { exact: true })).toHaveValue(
    '1行目\n\nURL: https://example.com/sys?a=1&b=2\n（末尾の説明）',
  );
  await expect(termTitles(page)).toHaveText(['用語A', '用語B']);
  await page.getByLabel('用語とルール', { exact: true }).locator('tbody tr').first().click();
  await expect(page.getByLabel('用語のタイトル', { exact: true })).toHaveValue('用語A');
  await expect(page.getByLabel('用語の説明', { exact: true })).toHaveValue('');
  await expect(page.getByLabel('用語の外部ファイル名', { exact: true })).toBeVisible();

  // 設計専用モデルは実行へ適用せず、有効版も作らない。
  await expect(page.getByRole('button', { name: '実行に適用', exact: true })).toBeDisabled();
  const projectId = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const state = await (
    await page.request.get('/api/projects/' + projectId + '/application')
  ).json();
  expect(state.activeRevision).toBeNull();
  const savedDesign = state.definition.documents.find(
    (document: { kind: string }) => document.kind === 'design',
  );
  const system = savedDesign.system;
  expect(system).toMatchObject({
    format: 1,
    version: '0.1',
    description: '1行目\n\nURL: https://example.com/sys?a=1&b=2\n（末尾の説明）',
  });
  expect(
    system.terms.map((term: { header: string; sortKey: string }) => [term.header, term.sortKey]),
  ).toEqual([
    ['用語A', '0010'],
    ['用語B', '0020'],
  ]);
  expect(errors).toEqual([]);
});

test('imported design file: projects system attributes and SortKey-ordered terms, keeps unknown attrs and legacy spellings, and survives save/reload and a stale revision conflict', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  // 物理順とSortKey順が一致しない用語、URLとパス様式と未対応scheme、欠損フィールド、
  // 明示IDの重複、原文のID無し、旧い綴りの保守履歴、旧属性の天井を超える長い説明と
  // タイトル（RV-02・RV-03）を1つの原本にまとめる。
  const longDescription = 'あ'.repeat(20_001);
  const longHeader = '大きなタイトル' + 'い'.repeat(241);
  const design = `<?xml version="1.0" encoding="UTF-8"?>
<System Name="システム節の設計" Version="1.4.50" RefFiles="参照元.xead" DocFileFormat="&lt;CURRENT&gt;\\&amp;ID&amp;NAME.xlsx" DDLCommentMark="--" Descriptions="システムの説明1行目#EOL##EOL#URL: https://example.com/sys?a=1&amp;b=2#EOL#${longDescription}">
  <Terms ID="3" SortKey="0020" Header="用語B" Descriptions="説明1行目#EOL#説明2行目" HtmlFileName="https://example.com/b.html"/>
  <Terms ID="1" SortKey="0030" Header="用語C"/>
  <Terms ID="2" SortKey="0010" Header="用語A" HtmlFileName="&lt;CURRENT&gt;\\a.html;ftp://files.example.com/x.html" KeepUnknown="残す"/>
  <Terms ID="4" SortKey="0040" Header="fileの用語" HtmlFileName="file:///C:/tmp/private.html"/>
  <Terms ID="7" SortKey="0050" Header="重複IDの甲" Descriptions="甲の元の説明"/>
  <Terms ID="7" SortKey="0060" Header="重複IDの乙" Descriptions="乙の元の説明" Keep="乙"/>
  <Terms SortKey="0070" Header="${longHeader}" Keep="ID無し"/>
  <MaintenanceLog ID="9" Headder="1.4.49" SortKey="0001" Descriptions="旧い綴りの履歴"/>
</System>`;
  const name = 'システム節取込 ' + Date.now();
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む', exact: true }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'system-content.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(design),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須', exact: true }).fill(name);
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  const projectId = /#\/projects\/([^/]+)/.exec(page.url())![1]!;

  await openSystemEditor(page);
  // #EOL#は改行へ復号して1回だけ正規化する。URL・空行もそのまま。旧天井を超える説明もそのまま。
  await expect(page.getByLabel('システムの説明', { exact: true })).toHaveValue(
    'システムの説明1行目\n\nURL: https://example.com/sys?a=1&b=2\n' + longDescription,
  );
  await expect(page.getByLabel('バージョン', { exact: true })).toHaveValue('1.4.50');
  await expect(page.getByLabel('参照元ファイル', { exact: true })).toHaveValue('参照元.xead');
  await expect(page.getByLabel('外部資料Path様式', { exact: true })).toHaveValue(
    '<CURRENT>\\&ID&NAME.xlsx',
  );
  // 一覧順はSortKey昇順。物理順ではない。重複ID・ID無しの用語も別の行として並ぶ。
  await expect(termTitles(page)).toHaveText([
    '用語A',
    '用語B',
    '用語C',
    'fileの用語',
    '重複IDの甲',
    '重複IDの乙',
    longHeader,
  ]);
  // Resolve a saved CURRENT link against project attachments, not the host filesystem.
  const sourceRow = termRow(page, '用語A');
  await expect(sourceRow.locator('a')).toHaveCount(0);
  const current = sourceRow.getByRole('button', { name: '資料を確認: <CURRENT>\\a.html' });
  await current.click();
  await expect(sourceRow.getByRole('status')).toContainText('ファイルがありません');
  await sourceRow
    .getByRole('button', { name: '資料を確認: ftp://files.example.com/x.html' })
    .click();
  await expect(sourceRow.getByText(/安全でないパス/)).toBeVisible();
  const id = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const upload = await page.request.put(`/api/projects/${id}/assets`, {
    data: {
      revision: 0,
      asset: {
        path: 'a.html',
        name: 'a.html',
        mime: 'text/html',
        kind: 'attachment',
        metadata: {},
        base64: Buffer.from('<p>用語</p>').toString('base64'),
      },
    },
  });
  expect(upload.ok()).toBeTruthy();
  await current.click();
  await expect(sourceRow.getByRole('link', { name: /^資料を取得/ })).toHaveAttribute(
    'href',
    `/api/projects/${id}/assets/download?path=a.html`,
  );
  await expect(termRow(page, 'fileの用語')).toContainText(
    'file:///C:/tmp/private.html（file:は開けません）',
  );
  await expect(termRow(page, '用語B').locator('a')).toHaveAttribute(
    'href',
    'https://example.com/b.html',
  );
  // 欠損フィールドは空欄のまま他の説明を消さない。
  await expect(termRow(page, '用語C')).toContainText('（空欄）');
  await expect(termRow(page, '用語B')).toContainText('説明1行目…');
  await expect(page.getByLabel('外部資料Path様式')).toHaveValue(/<CURRENT>/);

  // 編集1: 用語Cに説明を追記し、一覧順を0005へ変えると先頭へ移動する。
  await termRow(page, '用語C').click();
  await page.getByLabel('用語の説明', { exact: true }).fill('追記した説明');
  await page.getByLabel('用語の一覧順', { exact: true }).fill('0005');
  await expect(termTitles(page)).toHaveText([
    '用語C',
    '用語A',
    '用語B',
    'fileの用語',
    '重複IDの甲',
    '重複IDの乙',
    longHeader,
  ]);
  // 編集2（RV-02）: 明示IDが重複する用語のうち「甲」だけを選んで編集する。
  await termRow(page, '重複IDの甲').click();
  await page.getByLabel('用語の説明', { exact: true }).fill('甲だけ編集した');
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await saveDesign(page);

  // 保存済み定義を取得APIで読み、UIからは見えない永続化の中身まで確かめる。
  const state = await (
    await page.request.get('/api/projects/' + projectId + '/application')
  ).json();
  const savedDocument = state.definition.documents[0];
  const savedSystem = savedDocument.system;
  const savedIds = savedSystem.terms.map((term: { id: string }) => term.id);
  // 内部識別は重複なく、原文のID文字列（重複する「7」を含む）はattributes.IDに残る。
  expect(new Set(savedIds).size).toBe(savedIds.length);
  expect(
    savedSystem.terms.map((term: { attributes: Record<string, string> }) => term.attributes.ID),
  ).toEqual(['1', '2', '3', '4', '7', '7', undefined]);
  // 同じ明示ID「7」の用語のうち、編集した「甲」だけが変わり「乙」は元のまま。
  const duplicateA = savedSystem.terms.find(
    (term: { header: string }) => term.header === '重複IDの甲',
  );
  const duplicateB = savedSystem.terms.find(
    (term: { header: string }) => term.header === '重複IDの乙',
  );
  expect(duplicateA).toMatchObject({ description: '甲だけ編集した', sortKey: '0050' });
  expect(duplicateB).toMatchObject({
    description: '乙の元の説明',
    sortKey: '0060',
    attributes: { Keep: '乙' },
  });
  expect(duplicateA.id).not.toBe(duplicateB.id);
  // 用語Cへの編集とID無し用語・長い説明・長いタイトルも保存されている（RV-03）。
  expect(savedSystem.terms[0]).toMatchObject({
    header: '用語C',
    sortKey: '0005',
    description: '追記した説明',
  });
  expect(savedSystem.description.length).toBeGreaterThanOrEqual(20_001);
  expect(savedSystem.description.endsWith(longDescription)).toBe(true);
  expect(savedSystem.terms.some((term: { header: string }) => term.header === longHeader)).toBe(
    true,
  );
  expect(
    savedSystem.terms.find(
      (term: { attributes: Record<string, string> }) => term.attributes.Keep === 'ID無し',
    ),
  ).toBeTruthy();
  // 未知の属性・原本の属性・旧い綴り（Headder）・#EOL#付きの原本ツリーは保存後も残る。
  expect(savedDocument.attributes).toMatchObject({ DDLCommentMark: '--', Version: '1.4.50' });
  expect(savedDocument.sourceTree).toContain('Headder');
  expect(savedDocument.sourceTree).toContain('KeepUnknown');
  expect(savedDocument.sourceTree).toContain('#EOL#');
  expect(savedDocument.system.terms[1]!.attributes).toMatchObject({ KeepUnknown: '残す' });
  // 設計専用モデルなのでDBは適用されない。
  expect(state.activeRevision).toBeNull();

  // 版競合: 同じrevisionでの2回目の保存は409になり、内容も変わらない。
  const put = (revision: number) =>
    page.request.put('/api/projects/' + projectId + '/application', {
      data: { revision, definition: state.definition },
    });
  const first = await put(state.revision);
  expect(first.status()).toBe(200);
  const second = await put(state.revision);
  expect(second.status()).toBe(409);
  expect((await second.json()).error).toContain('別の画面で設計が変更されています');
  const after = await (
    await page.request.get('/api/projects/' + projectId + '/application')
  ).json();
  expect(after.revision).toBe(state.revision + 1);
  expect(after.definition.documents[0].system.terms[0]).toMatchObject({ header: '用語C' });

  // 再読込後も編集内容が同じ値で表示される。
  await reloadSettled(page);
  await openSystemEditor(page);
  await expect(termTitles(page)).toHaveText([
    '用語C',
    '用語A',
    '用語B',
    'fileの用語',
    '重複IDの甲',
    '重複IDの乙',
    longHeader,
  ]);
  await termRow(page, '重複IDの甲').click();
  await expect(page.getByLabel('用語の説明', { exact: true })).toHaveValue('甲だけ編集した');
  expect(errors).toEqual([]);
});

test('a save in flight blocks system edits until the PUT response lands and keeps the acknowledged values', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'プロジェクト名 必須', exact: true })
    .fill('保存中のシステム編集');
  await page.getByRole('button', { name: '作成する', exact: true }).click();
  await page.getByRole('button', { name: '設計モデルを追加', exact: true }).click();
  await openSystemEditor(page);
  await page.getByLabel('バージョン', { exact: true }).fill('承認済み1.0');
  await page.getByLabel('システムの説明', { exact: true }).fill('承認済みの説明');
  await page.getByRole('button', { name: '閉じる', exact: true }).click();

  // PUT応答を保留して「保存中」の窓を作る。要求の発行を待ってから編集を試みる（RV-01）。
  let putIssued = 0;
  let releasePut = () => {};
  const released = new Promise<void>((resolve) => {
    releasePut = resolve;
  });
  await page.route('**/api/projects/*/application', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    putIssued += 1;
    await released;
    await route.continue();
  });
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect.poll(() => putIssued).toBe(1);

  // 保存中の変更試み1: システム定義モーダルを開けない。
  const systemButton = page.getByRole('button', { name: 'システム定義', exact: true });
  await expect(systemButton).toBeDisabled();
  // 変更試み2: 強制クリックでもモーダルは開かない（編集・追加・削除に到達できない）。
  await systemButton.click({ force: true });
  await expect(page.locator('dialog.modal[open]')).toHaveCount(0);

  // 応答を解放し、保存完了を待つ。承認済みの内容だけが保存される。
  releasePut();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await reloadSettled(page);
  await page.getByLabel('編集中の定義').selectOption({ label: '新しい設計モデル / 設計モデル' });
  await openSystemEditor(page);
  await expect(page.getByLabel('バージョン', { exact: true })).toHaveValue('承認済み1.0');
  await expect(page.getByLabel('システムの説明', { exact: true })).toHaveValue('承認済みの説明');
  expect(errors).toEqual([]);
});
