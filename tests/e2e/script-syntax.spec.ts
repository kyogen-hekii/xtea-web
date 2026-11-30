import { recordSeedHeaders } from './support/record-seed';
import { expect, test, type Page } from './support/owner-test';
import { scriptSyntaxFixture } from '../fixtures/script-syntax';
import { chooseFiles, reloadSettled } from './support/settle';

async function setup(page: Page, name: string) {
  const m = scriptSyntaxFixture();
  // プロジェクト名は80文字上限:テスト題名をそのまま使うので超過分を落とす。
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: name.slice(0, 80) } })
  ).json();
  const base = '/api/projects/' + project.id;
  // Publish a valid base, then save the deliberately broken rule as a draft.
  // Publication cannot activate invalid XF000 starts, but the Editor can save them.
  const definition = structuredClone(m.definition);
  definition.documents[0]!.functions.find((fn) => fn.id === m.launcher.id)!.scripts[1]!.text =
    'void 0;';
  await expect(
    await page.request.put(base + '/application', { data: { revision: 0, definition } }),
  ).toBeOK();
  await expect(
    await page.request.post(base + '/application/apply', {
      data: { revision: 1, documentId: m.document.id },
    }),
  ).toBeOK();
  await expect(
    await page.request.post(base + '/execute/' + m.edit.id + '/records', {
      headers: recordSeedHeaders(),
      data: {
        definitionRevision: 1,
        values: { ID: '1', DAY: '2028-03-01', NOTE: '検査で変わらない' },
      },
    }),
  ).toBeOK();
  await expect(
    await page.request.put(base + '/application', {
      data: { revision: 1, definition: m.definition },
    }),
  ).toBeOK();
  return { m, base, projectId: project.id as string };
}

async function openFunction(page: Page, projectId: string, functionId: string) {
  await page.goto('/#/projects/' + projectId + '/editor');
  await page.getByRole('button', { name: new RegExp(functionId) }).click();
}

/** The script panels of the shown function, in fixture order: [valid, broken]. */
function scriptPanel(page: Page, index: number) {
  return page.locator('.script-definition').nth(index);
}

function textareaOf(panel: ReturnType<Page['locator']>) {
  return panel.getByRole('textbox', { name: 'スクリプト' });
}

/** スクリプト欄は<details>格納で既定では折りたたみ:中の操作の前に利用者と同じく展開する。 */
async function openPanel(panel: ReturnType<Page['locator']>) {
  await panel.locator('summary').click();
}

test('E14 classifies all four native/Web grammar outcomes without executing', async ({
  page,
}, testInfo) => {
  const { projectId } = await setup(page, testInfo.title);
  await openFunction(page, projectId, 'SynChk_START');
  const panel = scriptPanel(page, 0);
  await openPanel(panel);
  const text = textareaOf(panel);
  await text.fill('//😀\r\n    yield 1;');
  await panel.getByRole('button', { name: '構文を検査' }).click();
  await expect(panel.getByRole('status')).toContainText('Web実行未対応');
  await expect(panel.getByRole('status')).toContainText('原版Nashornの構文は有効');
  await panel.getByRole('button', { name: '行2 列5 へ移動' }).click();
  await expect(text).toBeFocused();
  expect(
    await text.evaluate((element: HTMLTextAreaElement) => [
      element.selectionStart,
      element.selectionEnd,
    ]),
  ).toEqual([9, 14]);
  await text.fill('for each (var value in [1, 2]) { void value; }');
  await panel.getByRole('button', { name: '構文を検査' }).click();
  await expect(panel.getByRole('status')).toContainText('構文エラーは見つかりませんでした');
  await text.fill('const modern = 1;');
  await panel.getByRole('button', { name: '構文を検査' }).click();
  await expect(panel.getByRole('status')).toContainText('互換性の注意');
  await expect(panel.locator('.script-syntax-result')).toHaveClass(/web-only/);
  await expect(panel.getByRole('status')).not.toContainText('Web実行未対応');
  await text.fill('const broken = ;');
  await panel.getByRole('button', { name: '構文を検査' }).click();
  await expect(panel.locator('.script-syntax-result')).toHaveClass(/invalid/);
  await text.fill('var common = 1;');
  await panel.getByRole('button', { name: '構文を検査' }).click();
  await expect(panel.getByRole('status')).toContainText('構文エラーは見つかりませんでした');
});

test('checks unsaved text, navigates to the exact UTF-16 position and saves without side effects', async ({
  page,
}, testInfo) => {
  const { m, base, projectId } = await setup(page, testInfo.title);
  const executed: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/execute/')) executed.push(request.url());
  });
  await openFunction(page, projectId, 'SynChk_START');
  const broken = scriptPanel(page, 1);
  await openPanel(broken);
  await broken.getByRole('button', { name: '構文を検査' }).click();
  const status = broken.getByRole('status');
  await expect(status).toContainText('構文エラー');
  await expect(status).toContainText('unexpected token');
  await expect(status).toContainText('SynChk_BROKEN'); // 結果が検査対象のIDを明示すること
  await expect(status).toContainText('行1 列26 へ移動');
  await expect(broken).toContainText('Webランタイム(QuickJS)'); // 実行・Java版互換の保証ではない

  await status.getByRole('button', { name: '行1 列26 へ移動' }).click();
  const textarea = textareaOf(broken);
  await expect(textarea).toBeFocused();
  expect(
    await textarea.evaluate((element) => [
      (element as HTMLTextAreaElement).selectionStart,
      (element as HTMLTextAreaElement).selectionEnd,
    ]),
  ).toEqual([26, 27]);

  // チェックは業務データに触れない:適用済みレコード・定義リビジョン・実行API呼出はこの時点で不変。
  expect(executed).toEqual([]);
  const record = await (
    await page.request.post(base + '/execute/' + m.edit.id + '/record', { data: { ID: '1' } })
  ).json();
  // 読み取りvaluesは物理項目キー(TABLE.FIELD): storageの既存契約(runtime.spec等と同じ)。
  expect(record).toMatchObject({
    values: { [m.table.id + '.ID']: '1', [m.table.id + '.NOTE']: '検査で変わらない' },
  });
  const state = await (await page.request.get(base + '/application')).json();
  expect(state).toMatchObject({ revision: 2, activeRevision: 1 });

  // 検査は自動で書き換えない。修正は利用者がテキストへ行い、結果は編集と同時に消える。
  await textarea.fill('const 名 = "😀"; const x = 1;');
  await expect(status).toHaveCount(0);
  await broken.getByRole('button', { name: '構文を検査' }).click();
  await expect(broken.getByRole('status')).toContainText('構文エラーは見つかりませんでした');

  // 保存は論理対象の交代ではないので結果は残り、未知の属性ごと保存される。
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(
    page.getByRole('status').filter({ hasText: '構文エラーは見つかりませんでした' }).first(),
  ).toBeVisible();
  await reloadSettled(page);
  await openFunction(page, projectId, 'SynChk_START');
  await openPanel(scriptPanel(page, 1));
  await openPanel(scriptPanel(page, 0));
  await expect(textareaOf(scriptPanel(page, 1))).toHaveValue('const 名 = "😀"; const x = 1;');
  await expect(textareaOf(scriptPanel(page, 0))).toHaveValue("var ok = '構文は正しい';");
  const saved = await (await page.request.get(base + '/application')).json();
  const savedScripts = saved.definition.documents[0].functions.find(
    (fn: { id: string }) => fn.id === 'SynChk_START',
  ).scripts;
  expect(savedScripts.find((s: { id: string }) => s.id === 'SynChk_VALID').attributes).toEqual({
    LegacyNote: 'Web外の設定',
  });
  expect(savedScripts.find((s: { id: string }) => s.id === 'SynChk_VALID').text).toBe(
    "var ok = '構文は正しい';",
  );
  const recordAfter = await (
    await page.request.post(base + '/execute/' + m.edit.id + '/record', { data: { ID: '1' } })
  ).json();
  expect(recordAfter).toMatchObject({ values: { [m.table.id + '.NOTE']: '検査で変わらない' } });
});

test('keeps same-name results scoped to their own script ID across panels', async ({
  page,
}, testInfo) => {
  const { projectId } = await setup(page, testInfo.title);
  await openFunction(page, projectId, 'SynChk_START');
  const valid = scriptPanel(page, 0);
  const broken = scriptPanel(page, 1);
  await openPanel(valid);
  await openPanel(broken);
  await valid.getByRole('button', { name: '構文を検査' }).click();
  await broken.getByRole('button', { name: '構文を検査' }).click();
  await expect(valid.getByRole('status')).toContainText('構文エラーは見つかりませんでした');
  await expect(broken.getByRole('status')).toContainText('unexpected token');
  await expect(valid.getByRole('status')).toContainText('SynChk_VALID');
  await expect(broken.getByRole('status')).toContainText('SynChk_BROKEN');

  // 移動は自分のテキストエリアへ。有効な方には位置がなく、壊れた方だけが動く。
  await expect(valid.getByRole('status').getByRole('button', { name: /へ移動/ })).toHaveCount(0);
  await broken.getByRole('status').getByRole('button', { name: '行1 列26 へ移動' }).click();
  await expect(textareaOf(broken)).toBeFocused();
  await expect(textareaOf(valid)).not.toBeFocused();

  // 明細パネルの検査も同じ契約で動く。
  await openFunction(page, projectId, 'SynChk_HDR');
  const detailPanel = scriptPanel(page, 0);
  await openPanel(detailPanel);
  await detailPanel.getByRole('button', { name: '構文を検査' }).click();
  const detailStatus = detailPanel.getByRole('status');
  await expect(detailStatus).toContainText('SynChk_DETAIL_BROKEN');
  await expect(detailStatus).toContainText('行1 列9 へ移動');
  await detailStatus.getByRole('button', { name: '行1 列9 へ移動' }).click();
  await expect(textareaOf(detailPanel)).toBeFocused();
  expect(
    await textareaOf(detailPanel).evaluate((element) => [
      (element as HTMLTextAreaElement).selectionStart,
      (element as HTMLTextAreaElement).selectionEnd,
    ]),
  ).toEqual([8, 9]);
});

test('discards a held late response for edited or reimported scripts', async ({
  page,
}, testInfo) => {
  const { m, projectId } = await setup(page, testInfo.title);
  await page.on('dialog', (dialog) => void dialog.accept()); // 再取込の確認(未保存の編集あり)
  // 保留のたびに新しいゲートを作る。解放済みPromiseの再利用は保留を消す(RV05の再発防止)。
  let holdNext = false;
  let responseReady = false; // route.fetchが応答を手にした(=保留が効いている)確認用
  let releaseHeld = () => {};
  let held: Promise<void> = Promise.resolve();
  const armHeld = () => {
    holdNext = true;
    responseReady = false;
    held = new Promise<void>((resolve) => {
      releaseHeld = resolve;
    });
  };
  await page.route('**/api/script-syntax', async (route) => {
    const response = await route.fetch(); // 本物の応答を作ってからfulfillを留め置く
    responseReady = true;
    if (holdNext) {
      holdNext = false;
      await held;
    }
    await route.fulfill({ response });
  });
  const waitHeld = async () => {
    // 到達確認:検査要求がrouteに届き、応答が保留中であることをからせてから編集/取込へ。
    await expect.poll(() => responseReady, { timeout: 5_000 }).toBe(true);
  };
  const releaseAndSettle = async () => {
    // 解放した旧応答について、受信(page.waitForResponse)→完全受領(finished)→
    // アプリ側の処理確定(採用なら描画、破棄なら継続完了)まで同期待ちしてから、
    // 呼び出し側が非表示を確認する。処理前に件数0を通過させる競合をなくすための確定バリア
    // (2回のanimation frame待ち。任意時間のsleepではない)。
    const received = page.waitForResponse((r) => r.url().includes('/api/script-syntax'));
    releaseHeld();
    const response = await received;
    await response.finished();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => {
            requestAnimationFrame(() => resolve());
          }),
        ),
    );
  };

  await openFunction(page, projectId, 'SynChk_START');
  const broken = scriptPanel(page, 1);
  await openPanel(broken);
  armHeld();
  await broken.getByRole('button', { name: '構文を検査' }).click();
  await waitHeld();
  // 応答を待たずに編集:遅れた応答はこのテキストに付いてはならない。
  await textareaOf(broken).fill('var q = ((;');
  await releaseAndSettle();
  await expect(broken.getByRole('status')).toHaveCount(0); // 旧応答の処理完了後に不採用を確認

  // 続けて検査すれば新しいテキストの新しい誤りが表示される(否定だけの検査にしない)。
  await broken.getByRole('button', { name: '構文を検査' }).click();
  const status = broken.getByRole('status');
  await expect(status).toContainText('unexpected token');
  await expect(status).toContainText('列11'); // EOF位置の新しい誤り(古い結果は流用されていない)
  await status.getByRole('button', { name: /へ移動/ }).click();
  expect(
    await textareaOf(broken).evaluate((element) => (element as HTMLTextAreaElement).selectionStart),
  ).toBe(10);

  // A→B→A: 編集で保留応答の世代は失効し、同じ本文へ戻しても復活しない。
  armHeld();
  await broken.getByRole('button', { name: '構文を検査' }).click(); // 保留中: 'var q = ((;'
  await waitHeld();
  await textareaOf(broken).fill('var q = (');
  await textareaOf(broken).fill('var q = ((;');
  await releaseAndSettle();
  await expect(broken.getByRole('status')).toHaveCount(0); // 復活しないことを処理完了後に確認
  // 再検査すれば現在の本文の新しい判定が出る(不採用の否定だけで終わらせない)。
  await broken.getByRole('button', { name: '構文を検査' }).click();
  await expect(status).toContainText('unexpected token');
  await expect(status).toContainText('列11');

  // 対象交代(同一ID再取込)でも保留応答は失効する(externalRevisionの境界)。
  armHeld();
  await broken.getByRole('button', { name: '構文を検査' }).click();
  await waitHeld();
  await chooseFiles(page.getByLabel('Web定義をインポート', { exact: true }), {
    name: 'definition.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(m.definition)),
  });
  await expect(broken.getByRole('status')).toHaveCount(0);
  await releaseAndSettle(); // 取込後に解放しても採用されない(処理完了後に確認)
  await expect(broken.getByRole('status')).toHaveCount(0);
  await broken.getByRole('button', { name: '構文を検査' }).click();
  await expect(broken.getByRole('status')).toContainText('unexpected token');
});

test('disables checking while the studio is busy saving', async ({ page }, testInfo) => {
  const { projectId } = await setup(page, testInfo.title);
  let releaseSave = () => {};
  const saveHeld = new Promise<void>((resolve) => {
    releaseSave = resolve;
  });
  await page.route('**/api/projects/*/application', async (route) => {
    if (route.request().method() !== 'PUT') {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    await saveHeld;
    await route.fulfill({ response });
  });
  await openFunction(page, projectId, 'SynChk_START');
  await openPanel(scriptPanel(page, 1));
  await textareaOf(scriptPanel(page, 1)).fill('const 名 = "😀"; const x = ; // busy');
  const check = scriptPanel(page, 1).getByRole('button', { name: '構文を検査' });
  await expect(check).toBeEnabled();
  await page.getByRole('button', { name: '設計を保存' }).click();
  await expect(check).toBeDisabled(); // 保存中は検査も待つ
  releaseSave();
  await expect(page.getByText('設計を保存しました')).toBeVisible();
  await expect(check).toBeEnabled();
});

test('maps a CRLF import onto the LF-normalized textarea value when navigating', async ({
  page,
}, testInfo) => {
  const { projectId } = await setup(page, testInfo.title);
  await openFunction(page, projectId, 'SynChk_START');
  // 取込本文にCRLFを含める。サーバの選択位置は取込テキスト(CRLF)基準で出る。
  const imported = scriptSyntaxFixture('CRLF');
  imported.broken.text = '//日本語😀\r\n\tvar x = ;'; // サーバ位置: 行2 列10 / [18,19]
  await chooseFiles(page.getByLabel('Web定義をインポート', { exact: true }), {
    name: 'definition.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(imported.definition)),
  });
  await openFunction(page, projectId, 'CRLF_START'); // 取込で機能の選択は先頭に戻る
  const broken = scriptPanel(page, 1);
  await openPanel(broken);
  await broken.getByRole('button', { name: '構文を検査' }).click();
  const status = broken.getByRole('status');
  await expect(status).toContainText('行2 列10 へ移動'); // 行・列の表示は検査テキスト基準のまま
  await status.getByRole('button', { name: '行2 列10 へ移動' }).click();
  await expect(textareaOf(broken)).toBeFocused();
  const [selectionStart, selectionEnd, length] = await textareaOf(broken).evaluate((element) => [
    (element as HTMLTextAreaElement).selectionStart,
    (element as HTMLTextAreaElement).selectionEnd,
    (element as HTMLTextAreaElement).value.length,
  ]);
  expect(length).toBe(18); // textareaのDOM値はCRLFをLFへ正規化する
  expect([selectionStart, selectionEnd]).toEqual([17, 18]); // 正規化後の`;`の位置
});
