import { recordSeedHeaders } from './support/record-seed';
import { e2eDataRoot } from './support/data-root';
import { expect, test, type Page } from './support/runtime-test';
import { join } from 'node:path';
import { readdirSync } from 'node:fs';
import { openDatabase } from '../../packages/storage/src/sqlite';
import { quoteIdentifier } from '../../packages/storage/src/application-store';
import { definitionPreviewFixture } from '../fixtures/definition-preview';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { newFunction } from '@xtea/model';
import { nativePreviewFixture } from '../fixtures/definition-preview-native';
import { batchGroupingFixture } from '../fixtures/batch-grouping';
import { rowAdditionFixture } from '../fixtures/detail-row-add';
import { chooseFiles, pressKey, reloadSettled, settled, startAndSettle } from './support/settle';

const preview = (page: Page) => page.getByRole('dialog', { name: /^起動前プレビュー:/ });
async function openPreview(page: Page) {
  await page.getByRole('button', { name: '起動前プレビュー', exact: true }).click();
  await expect(preview(page)).toBeVisible();
}
function snapshot(projectId: string) {
  const directory = join(e2eDataRoot(), projectId);
  const databases = readdirSync(directory).filter((name) => name.endsWith('.sqlite3'));
  return Object.fromEntries(
    databases.map((name) => {
      const db = openDatabase(join(directory, name));
      try {
        const tables = db
          .prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
          .all();
        return [
          name,
          tables.map((table) => ({
            table: table.name,
            rows: db.prepare('SELECT * FROM ' + quoteIdentifier(String(table.name))).all(),
          })),
        ];
      } finally {
        db.close();
      }
    }),
  );
}

test('new unsaved definition previews, navigates, edits layout and persists before any apply/launch', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('新しい配置');
  await page.getByRole('button', { name: '作成する', exact: true }).click();
  await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
  await page.getByRole('button', { name: '項目を追加', exact: true }).click();
  await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
  await page.getByRole('button', { name: '入力画面を作る', exact: true }).click();
  await page.getByRole('button', { name: 'タブを追加', exact: true }).click();
  await page.getByLabel('タブ 1 の名前', { exact: true }).fill('未保存のタブ');
  await page
    .getByLabel('TABLE_1.FIELD_2 の配置先', { exact: true })
    .selectOption({ label: '未保存のタブ' });
  await page
    .getByLabel('TABLE_1.FIELD_2 のオプション', { exact: true })
    .fill('WIDTH(240),ROWS(3),HORIZONTAL(8),COMMENT(設計中)');
  const calls: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/')) calls.push(request.url());
  });
  await openPreview(page);
  await expect(preview(page).getByRole('tab', { name: '未保存のタブ' })).toBeVisible();
  const field = preview(page).locator('[data-preview-source="TABLE_1.FIELD_2"]');
  await expect(field).toContainText('設計中');
  await field.getByRole('button').click();
  await expect(page.getByLabel('TABLE_1.FIELD_2 のオプション', { exact: true })).toBeFocused();
  expect(calls).toEqual([]);
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  await reloadSettled(page);
  await openPreview(page);
  await expect(preview(page).getByRole('tab', { name: '未保存のタブ' })).toBeVisible();
  await expect(preview(page).locator('[data-preview-source="TABLE_1.FIELD_2"]')).toContainText(
    '設計中',
  );
  await preview(page).getByRole('button', { name: 'このタブを編集', exact: true }).click();
  await expect(page.getByLabel('タブ 1 の名前', { exact: true })).toBeFocused();
  const id = new URL(page.url()).hash.split('/')[2];
  const state = await (await page.request.get(`/api/projects/${id}/application`)).json();
  expect(state.activeRevision).toBeNull();
  // Deliberate launch is separate from preview; the same saved tabs/size reach runtime.
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await page.getByRole('button', { name: '新規登録', exact: true }).click();
  const runtime = page.getByRole('dialog');
  await expect(runtime.getByRole('tab', { name: '未保存のタブ' })).toBeVisible();
  await expect(runtime.locator('textarea[rows="3"]')).toBeVisible();
  await expect(runtime.locator('.record-field:has(textarea[rows="3"])')).toHaveCSS(
    'max-width',
    'min(100%, 240px)',
  );
});

test('imported draft layout, hidden fields, diagnostics and function keys have no DB/session/numbering effects and never change active definitions', async ({
  page,
}) => {
  const f = definitionPreviewFixture('UnrelatedIDs');
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '副作用のない配置確認' } })
  ).json();
  const base = `/api/projects/${project.id}`;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  const applied = await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: f.document.id },
  });
  expect(applied.ok(), await applied.text()).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/' + f.numbersEdit.id + '/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 1,
          values: {
            IDNUMBER: 'PLAIN',
            NRCURRENT: '41',
            NRNUMDIGIT: '4',
            TXPREFIX: 'P',
            FGWITHCD: 'F',
          },
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto(`/#/projects/${project.id}/editor`);
  // Web import is a draft, not a save or apply. Active revision 1 must survive unchanged.
  f.form.name = '未適用の配置';
  f.form.attributes.Size = '780;720';
  await chooseFiles(page.getByLabel('Web定義をインポート'), {
    name: 'draft.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(f.definition)),
  });
  const before = snapshot(project.id);
  const requests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/')) requests.push(request.method() + ' ' + request.url());
  });
  await openPreview(page);
  await expect(preview(page)).toContainText('780;720');
  await expect(preview(page).locator('[data-preview-source$=".SECRET"]')).toHaveCount(0);
  await preview(page).getByRole('tab', { name: '第二タブ' }).click();
  await preview(page).getByLabel('非表示項目を検査').check();
  await expect(preview(page).locator('[data-preview-source$=".SECRET"]')).toContainText(
    '非表示（検査用）',
  );
  await pressKey(preview(page), 'F12');
  await expect(preview(page).getByRole('status')).toContainText(`CALL(${f.list.id})`);
  await pressKey(preview(page).getByRole('tab', { name: '第一タブ' }), 'End');
  await expect(preview(page).getByRole('tab', { name: '第二タブ' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const longButton = preview(page).locator('[data-function-button="definition-0"]');
  await expect(longButton).toBeVisible();
  expect(await longButton.evaluate((button) => button.scrollWidth <= button.clientWidth + 1)).toBe(
    true,
  );
  await preview(page).getByRole('button', { name: '閉じる', exact: true }).click();
  expect(requests).toEqual([]);
  expect(snapshot(project.id)).toEqual(before);
  const option = page.getByLabel(f.table.id + '.TITLE のオプション', { exact: true });
  await option.fill('WIDTH(0),HORIZONTAL,VERTICAL,FUTURE_INPUT');
  const operations = page.getByRole('region', { name: '操作と呼び出し', exact: true });
  await operations.getByRole('button', { name: 'ボタンを追加', exact: true }).click();
  const collision = operations.locator('.button-definition').last();
  await collision.getByLabel('ボタン名', { exact: true }).fill('重複位置の戻る');
  await collision.getByLabel('動作', { exact: true }).fill('EXIT');
  await collision.getByRole('combobox').selectOption('6');
  await collision.getByLabel('ボタン番号', { exact: true }).fill('12');
  await openPreview(page);
  await expect(preview(page).getByRole('region', { name: '配置診断' })).toContainText(
    '無効なサイズ',
  );
  await expect(preview(page)).toContainText('HORIZONTALとVERTICALが競合');
  await expect(preview(page)).toContainText('未対応のオプション: FUTURE_INPUT');
  await expect(preview(page)).toContainText('ボタン位置が重複しています');
  await expect(preview(page)).toContainText('機能キーが重複しています');
  await pressKey(preview(page), 'F12');
  await expect(preview(page).getByRole('status')).toContainText('EXIT');
  await expect(preview(page)).toContainText('未解釈の配置属性（保持）: FutureLayout=keep-unknown');
  await preview(page)
    .getByRole('button', { name: /fields\[2\]: 無効なサイズ/ })
    .click();
  await expect(option).toBeFocused();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  await reloadSettled(page);
  await openPreview(page);
  await expect(preview(page)).toContainText('無効なサイズ');
  await preview(page).getByRole('button', { name: '閉じる', exact: true }).click();
  const saved = await (await page.request.get(base + '/application')).json();
  expect(saved.activeRevision).toBe(1);
  const savedFn = saved.definition.documents[0].functions[0];
  expect(savedFn.attributes).toMatchObject({ Size: '780;720', FutureLayout: 'keep-unknown' });
  expect(savedFn.tabs[0].attributes).toEqual({ FutureTab: 'keep' });
  expect(savedFn.fields[2].attributes).toEqual({ FutureField: 'keep' });
  expect(savedFn.buttons[0].attributes).toEqual({ FutureButton: 'keep' });
  await page.getByRole('button', { name: new RegExp(f.header.id) }).click();
  await openPreview(page);
  await preview(page).getByRole('tab', { name: '明細二' }).click();
  await expect(preview(page).locator('[data-function-button="0"]')).toContainText('F8');
  await pressKey(preview(page), 'F8');
  await expect(preview(page).getByRole('status')).toContainText('HEADER');
  await preview(page).getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: new RegExp(f.list.id) }).click();
  await page
    .getByRole('region', { name: '一覧の表示項目', exact: true })
    .getByRole('button', { name: f.table.id + '.TITLE を上へ', exact: true })
    .click();
  await openPreview(page);
  const sources = () =>
    preview(page)
      .getByRole('region', { name: '配置 一覧の表示項目' })
      .locator('[data-preview-source]')
      .evaluateAll((items) => items.map((item) => (item as HTMLElement).dataset.previewSource));
  expect(await sources()).toEqual([f.table.id + '.TITLE', f.table.id + '.ID']);
  await pressKey(preview(page), 'F2');
  await expect(preview(page).getByRole('status')).toContainText('EXIT');
  await preview(page).getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  await reloadSettled(page);
  await page.getByRole('button', { name: new RegExp(f.list.id) }).click();
  await openPreview(page);
  expect(await sources()).toEqual([f.table.id + '.TITLE', f.table.id + '.ID']);
});

test('native imported Order, TabField and unknown attributes use canonical preview without executing rules', async ({
  page,
}) => {
  const imported = importLegacyFiles({
    name: '原本配置',
    files: [
      {
        name: 'layout.xeaf',
        base64: Buffer.from(
          `<System Name="配置原本"><Table ID="NATIVE"><Field ID="ID" Name="識別子" Type="CHAR" Size="10" Nullable="F"/><Field ID="NOTE" Name="注記" Type="VARCHAR" Size="80"/><Key Type="PK" Fields="ID"/></Table><Function ID="EDIT_NATIVE" Name="原本画面" Type="XF200" PrimaryTable="NATIVE" Size="640;680" FutureLayout="native-keep"><Field DataSource="NATIVE.ID" Order="2"/><Tab Caption="原本タブ" Order="1" Custom="keep"><TabField DataSource="NATIVE.NOTE" Order="1" FieldOptions="ROWS(3),WIDTH(200)"/></Tab><Button Action="EXIT" Caption="戻る" Position="2" Number="9" Custom="keep"/><Future Keep="tree"/></Function></System>`,
          'utf8',
        ).toString('base64'),
      },
    ],
  });
  const definition = applicationFromLegacy(
    imported.bundle,
    Object.fromEntries(imported.sources.map((source) => [source.document.id, source.tree])),
  );
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '原本プレビュー' } })
  ).json();
  await page.goto(`/#/projects/${project.id}/editor`);
  await chooseFiles(page.getByLabel('Web定義をインポート'), {
    name: 'native.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(definition)),
  });
  await openPreview(page);
  await expect(preview(page).getByRole('tab', { name: '原本タブ' })).toBeVisible();
  await expect(preview(page).locator('[data-preview-source="NATIVE.NOTE"]')).toBeVisible();
  await preview(page).getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  await reloadSettled(page);
  await openPreview(page);
  await expect(preview(page).locator('[data-function-button="definition-0"]')).toContainText('F9');
  await preview(page).getByRole('button', { name: '閉じる', exact: true }).click();
  const saved = await (await page.request.get(`/api/projects/${project.id}/application`)).json();
  expect(saved.definition.documents[0].sourceTree).toContain('Future');
  expect(saved.activeRevision).toBeNull();
});

test('RV01/02/04: native owner links, actual 400px columns, legacy batch recovery, structure width and reload', async ({
  page,
}) => {
  const f = nativePreviewFixture();
  delete f.batch.batchFields; // old saved import; sourceTree remains the supported recovery path
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Native owners' } })
  ).json();
  const base = `/api/projects/${project.id}`;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  await page.goto(`/#/projects/${project.id}/editor`);
  await openPreview(page);
  const columns = preview(page).locator('[data-preview-path^="details["]');
  await expect(columns).toHaveCount(2);
  await expect(preview(page).getByRole('region', { name: '配置診断' })).not.toContainText(
    '参照先の項目がありません',
  );
  expect((await columns.first().boundingBox())!.width).toBeCloseTo(400, 0);
  const first = (await columns.first().boundingBox())!;
  const next = (await columns.nth(1).boundingBox())!;
  expect(next.y).toBeCloseTo(first.y, 0);
  expect(next.x - first.x).toBeCloseTo(400, 0);
  await page.setViewportSize({ width: 390, height: 844 });
  expect((await columns.first().boundingBox())!.width).toBeCloseTo(400, 0);
  expect(
    await preview(page)
      .locator('.preview-column-scroll')
      .evaluate((el) => el.scrollWidth > el.clientWidth),
  ).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await columns.nth(1).getByRole('button').click();
  await expect(page.getByLabel('D.NOTE のオプション', { exact: true })).toBeFocused();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole('button', { name: /BATCH.*XF110/ }).click();
  await openPreview(page);
  await expect(preview(page).locator('[data-preview-source="B.NOTE"]')).toHaveCount(0);
  await preview(page).getByLabel('プレビュー段階').selectOption('edit');
  await expect(preview(page).locator('[data-preview-source="B.NOTE"]')).toBeVisible();
  await expect(preview(page).getByRole('region', { name: '配置 検索項目' })).toHaveCount(0);
  await preview(page).getByRole('button', { name: '閉じる', exact: true }).click();
  // A real unrelated edit forces the old import through persistence without projecting BatchFields.
  await page
    .getByRole('region', { name: '一覧の表示項目', exact: true })
    .getByLabel('D.NOTE のオプション', { exact: true })
    .fill('VERTICAL,WIDTH(400),ROWS(2),COMMENT(reload)');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  await reloadSettled(page);
  await page.getByRole('button', { name: /BATCH.*XF110/ }).click();
  await openPreview(page);
  await preview(page).getByLabel('プレビュー段階').selectOption('edit');
  await expect(preview(page).locator('[data-preview-source="B.NOTE"]')).toBeVisible();
  await preview(page).getByRole('button', { name: '閉じる', exact: true }).click();
  const saved = await (await page.request.get(base + '/application')).json();
  const savedBatch = saved.definition.documents[0].functions.find(
    (fn: { id: string }) => fn.id === 'BATCH',
  );
  expect(savedBatch.batchFields).toBeUndefined();
  savedBatch.batchFields = []; // authored empty is authoritative even while native XML retains BatchField
  await chooseFiles(page.getByLabel('Web定義をインポート'), {
    name: 'empty.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(saved.definition)),
  });
  await page.getByRole('button', { name: /BATCH.*XF110/ }).click();
  await openPreview(page);
  await preview(page).getByLabel('プレビュー段階').selectOption('edit');
  await expect(preview(page).locator('[data-preview-source="B.NOTE"]')).toHaveCount(0);
  await preview(page).getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  await reloadSettled(page);
  await page.getByRole('button', { name: /BATCH.*XF110/ }).click();
  await openPreview(page);
  await preview(page).getByLabel('プレビュー段階').selectOption('edit');
  await expect(preview(page).locator('[data-preview-source="B.NOTE"]')).toHaveCount(0);
  await preview(page).getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: /TREE.*XF300/ }).click();
  await openPreview(page);
  const structure = preview(page).getByRole('complementary', { name: '構成ツリー配置' });
  await expect(structure).toHaveCSS('width', '240px');
  await expect(structure).toContainText("'Root ';TEXT");
  await expect(structure).toContainText('H.TEXT');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await structure.getByRole('button', { name: '構成定義へ' }).click();
  await expect(page.locator('details[data-definition-retained]')).toHaveAttribute('open', '');
});

test('RV03/06: real XF110 select/edit stages share preview captions, filter margins and stacked logical columns', async ({
  page,
}) => {
  const f = batchGroupingFixture('LayoutStages');
  f.batch.filters = [{ ...f.batch.filters[0]!, options: 'HORIZONTAL(40),WIDTH(200)' }];
  f.table.fields.find((field) => field.id === 'ID')!.attributes.ColumnName = '列番号';
  f.table.fields.find((field) => field.id === 'NOTE')!.attributes.ColumnName = '優先しない列名';
  f.batch.columns = [
    { ...f.batch.columns[1]!, caption: '', options: 'WIDTH(400)' },
    {
      ...f.batch.columns[4]!,
      caption: '',
      options: 'VERTICAL,WIDTH(400),ROWS(2),CAPTION(オプション説明)',
    },
  ];
  const captions = ['列番号', 'オプション説明'];
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Stage layouts' } })
  ).json();
  const base = `/api/projects/${project.id}`;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  await page.goto(`/#/projects/${project.id}/editor`);
  await page.getByRole('button', { name: new RegExp(f.batch.id) }).click();
  await openPreview(page);
  await expect(preview(page).locator('[data-preview-path="filters[1]"]')).toHaveCSS(
    'margin-inline-start',
    '40px',
  );
  await expect(preview(page).getByRole('region', { name: '配置 バッチ項目' })).toHaveCount(0);
  const previewCaptions = preview(page).locator('[data-preview-path^="columns["] > button > span');
  await expect(previewCaptions).toHaveText(captions);
  const box1 = (await preview(page).locator('[data-preview-path="columns[1]"]').boundingBox())!;
  const box2 = (await preview(page).locator('[data-preview-path="columns[2]"]').boundingBox())!;
  expect(box1.width).toBeCloseTo(400, 0);
  expect(box2.x).toBeCloseTo(box1.x, 0);
  expect(box2.y).toBeGreaterThan(box1.y);
  await preview(page).getByLabel('プレビュー段階').selectOption('edit');
  await expect(preview(page).getByRole('region', { name: '配置 検索項目' })).toHaveCount(0);
  await expect(preview(page).getByRole('region', { name: '配置 バッチ項目' })).toBeVisible();
  await expect(previewCaptions).toHaveText(captions);
  await preview(page).getByRole('button', { name: '閉じる', exact: true }).click();
  const applied = await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: f.document.id },
  });
  expect(applied.ok(), await applied.text()).toBe(true);
  const seed = await (
    await page.request.post(base + '/execute/' + f.seed.id + '/start', {
      data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
    })
  ).json();
  expect(seed.status, seed.error).toBe('completed');
  await page.goto(`/#/projects/${project.id}/run`);
  await reloadSettled(page);
  await startAndSettle(page.getByRole('button', { name: new RegExp(f.batch.id) }));
  const runtime = page.getByRole('dialog', { name: f.batch.name });
  await expect(runtime.locator('.metadata-filters .record-field').first()).toHaveCSS(
    'margin-inline-start',
    '40px',
  );
  await expect(runtime.getByRole('region', { name: 'バッチ入力' })).toHaveCount(0);
  await runtime.getByRole('button', { name: '検索', exact: true }).click();
  await expect(runtime.getByRole('checkbox', { name: /^\d行を選択$/ })).toHaveCount(3);
  await expect(runtime.getByRole('button', { name: '検索', exact: true })).toBeEnabled();
  const cells = runtime.locator('.batch-table thead th');
  await expect(cells.nth(2)).toHaveText(captions[0]!);
  await expect(cells.nth(3)).toHaveText(captions[1]!);
  // A retained search may replace the dialog. Measure one stable DOM snapshot, not
  // separate boundingBox calls across a query-response/remount boundary.
  await expect
    .poll(() =>
      cells.evaluateAll((headers) => {
        const first = headers[2]?.getBoundingClientRect();
        const second = headers[3]?.getBoundingClientRect();
        return (
          !!first &&
          !!second &&
          Math.abs(first.width - 400) < 1 &&
          Math.abs(second.x - first.x) < 1 &&
          second.y > first.y
        );
      }),
    )
    .toBe(true);
  await runtime.getByRole('checkbox', { name: '表示中の全行を選択' }).check();
  await runtime.getByRole('button', { name: '選択した対象を編集' }).click();
  await expect(runtime.getByRole('region', { name: 'バッチ入力' })).toBeVisible();
  await expect(runtime.getByRole('group', { name: '定義された検索条件' })).toHaveCount(0);
  await expect(runtime.getByLabel('バッチ バッチ説明', { exact: true })).toBeVisible();
  await expect(cells.nth(1)).toHaveText(captions[0]!);
  await expect(cells.nth(2)).toHaveText(captions[1]!);
  await expect(runtime.getByLabel('1行 オプション説明', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await runtime.locator('.screen-table').evaluate((el) => el.scrollWidth > el.clientWidth),
  ).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('RV05/07: saved candidate columns, button Position order and Number aliases match runtime at 390px', async ({
  page,
}) => {
  const f = rowAdditionFixture('CandidatePreview');
  const list = f.edit.addRowList!;
  list.buttons = [
    { caption: '旧候補操作', action: 'ADD_SELECTED', number: '6', position: 4 },
    { caption: '選択した行を追加', action: 'ADD_SELECTED' },
    { caption: '追加を取り消す', action: 'EXIT', number: '2', position: 1 },
  ];
  list.columns[0]!.caption = '';
  f.source.fields.find((field) => field.id === 'NAME')!.attributes.ColumnName = '候補列名';
  list.columns[1]!.caption = '';
  list.columns.push(
    { source: f.source.id + '.STATE', caption: '秘匿列', options: '', visible: true },
    { source: f.source.id + '.QTY', caption: '非表示列', options: '', visible: false },
  );
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Candidate layout' } })
  ).json();
  const base = `/api/projects/${project.id}`;
  await page.goto(`/#/projects/${project.id}/editor`);
  await chooseFiles(page.getByLabel('Web定義をインポート'), {
    name: 'candidate.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(f.definition)),
  });
  const editor = page.getByRole('region', { name: '候補の表示項目', exact: true });
  await editor.getByLabel(f.source.id + '.NAME のオプション', { exact: true }).fill('WIDTH(400)');
  await editor
    .getByLabel('category.DESCRIPTION のオプション', { exact: true })
    .fill('VERTICAL,WIDTH(400),ROWS(2),CAPTION(候補分類)');
  await editor.getByLabel(f.source.id + '.STATE のオプション', { exact: true }).fill('HIDDEN');
  const candidateButton = page
    .getByRole('region', { name: '候補の操作', exact: true })
    .locator('fieldset')
    .nth(1);
  await candidateButton.getByLabel('ボタン番号', { exact: true }).fill('8');
  await candidateButton.getByRole('combobox').selectOption('4');
  const calls: string[] = [];
  const observe = (request: import('@playwright/test').Request) => {
    if (request.url().includes('/api/')) calls.push(request.url());
  };
  page.on('request', observe);
  const previewCells = preview(page).locator('[data-preview-path^="addRowList.columns["]');
  const sources = [f.source.id + '.NAME', 'category.DESCRIPTION'];
  const captions = ['候補列名', '候補分類'];
  const controlLayout = [
    { id: '2', position: '1', keys: 'F2' },
    { id: '1', position: '4', keys: 'F6 F8' },
  ];
  async function candidateControls(dialog: ReturnType<typeof preview>) {
    return dialog.locator('[data-function-button]').evaluateAll((buttons) =>
      buttons.map((button) => ({
        id: button.getAttribute('data-function-button'),
        position: button.getAttribute('data-button-position'),
        keys: button.getAttribute('aria-keyshortcuts'),
      })),
    );
  }
  async function checkPreview() {
    await openPreview(page);
    await preview(page).getByLabel('行追加候補の画面を確認').check();
    expect(await candidateControls(preview(page))).toEqual(controlLayout);
    await expect(
      preview(page).getByRole('button', { name: '動作の説明: 旧候補操作', exact: true }),
    ).toHaveCount(0);
    await pressKey(preview(page), 'F8');
    await expect(preview(page).getByRole('status')).toContainText('ADD_SELECTED');
    await pressKey(preview(page), 'F2');
    await expect(preview(page).getByRole('status')).toContainText('EXIT');
    await expect(previewCells).toHaveCount(2);
    await expect(previewCells.locator(':scope > button > span')).toHaveText(captions);
    expect(
      await previewCells.evaluateAll((cells) =>
        cells.map((cell) => cell.getAttribute('data-preview-source')),
      ),
    ).toEqual(sources);
    const boxes = await previewCells.evaluateAll((cells) =>
      cells.map((cell) => {
        const box = cell.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width };
      }),
    );
    expect(boxes.map((box) => box.width)).toEqual([400, 400]);
    expect(boxes[1]!.x).toBeCloseTo(boxes[0]!.x, 0);
    expect(boxes[1]!.y).toBeGreaterThan(boxes[0]!.y);
  }
  await checkPreview();
  const placement = await previewCells.evaluateAll((cells) =>
    cells.map((cell) => {
      const style = (cell as HTMLElement).style;
      return { gridColumn: style.gridColumn, gridRow: style.gridRow };
    }),
  );
  expect(placement).toEqual([
    { gridColumn: '1 / 2', gridRow: '1 / span 1' },
    { gridColumn: '1 / 2', gridRow: '2 / span 2' },
  ]);
  await preview(page).getByLabel('非表示項目を検査').check();
  await expect(previewCells).toHaveCount(4);
  await expect(previewCells.nth(2)).toContainText('非表示（検査用）');
  await expect(previewCells.nth(3)).toContainText('非表示（検査用）');
  await preview(page).getByLabel('非表示項目を検査').uncheck();
  await preview(page)
    .getByRole('button', { name: '動作の説明: 選択した行を追加', exact: true })
    .click();
  await preview(page).getByRole('button', { name: '閉じる', exact: true }).click();
  expect(calls).toEqual([]);
  page.off('request', observe);
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  await reloadSettled(page);
  await checkPreview();
  await page.setViewportSize({ width: 390, height: 844 });
  expect((await previewCells.first().boundingBox())!.width).toBeCloseTo(400, 0);
  expect(
    await preview(page)
      .locator('.preview-column-scroll')
      .evaluate((el) => el.scrollWidth > el.clientWidth),
  ).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await preview(page).getByRole('button', { name: '閉じる', exact: true }).click();
  const saved = await (await page.request.get(base + '/application')).json();
  expect(saved.activeRevision).toBeNull();
  expect(
    saved.definition.documents[0].functions[0].addRowList.columns.map(
      (column: { options: string }) => column.options,
    ),
  ).toEqual(['WIDTH(400)', 'VERTICAL,WIDTH(400),ROWS(2),CAPTION(候補分類)', 'HIDDEN', '']);
  expect(saved.definition.documents[0].functions[0].addRowList.buttons[1]).toMatchObject({
    number: '8',
    position: 4,
  });
  const applied = await page.request.post(base + '/application/apply', {
    data: { revision: saved.revision, documentId: f.document.id },
  });
  expect(applied.ok(), await applied.text()).toBe(true);
  async function create(table: string, values: object) {
    const response = await page.request.post(base + '/execute/' + table + '_CRUD/records', {
      headers: recordSeedHeaders(),
      data: { definitionRevision: saved.revision, values },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
  await create(f.header.id, { ...f.key, TITLE: '候補レイアウト見出し' });
  await create(f.dictionary.id, { STATE: 'Y', DESCRIPTION: '使用可能' });
  for (const values of f.candidates) await create(f.source.id, values);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/#/projects/${project.id}/run`);
  await reloadSettled(page); // API apply is separate from the editor's cached draft/active state.
  await page.getByRole('button', { name: /候補レイアウト見出し/ }).click();
  await page.getByLabel('見出し名', { exact: true }).fill('取り消しても保持');
  const opener = page.getByRole('button', { name: '候補から行を追加', exact: true });
  await opener.click();
  await settled(page);
  const runtime = page.getByRole('dialog', { name: '行追加候補', exact: true });
  await expect(runtime.getByRole('checkbox')).toHaveCount(3);
  expect(await candidateControls(runtime)).toEqual(controlLayout);
  await expect(runtime.getByRole('button', { name: '旧候補操作', exact: true })).toHaveCount(0);
  await expect(
    runtime.getByRole('button', { name: '選択した行を追加', exact: true }),
  ).toBeDisabled();
  await pressKey(runtime, 'F8');
  await expect(runtime).toBeVisible();
  await expect(runtime.getByRole('status')).toContainText('0行を選択');
  const runtimeCells = runtime
    .locator('.aggregate-candidate')
    .first()
    .locator('[data-candidate-source]');
  await expect(runtimeCells).toHaveCount(2);
  await expect(runtimeCells.locator(':scope > strong')).toHaveText(captions);
  expect(
    await runtimeCells.evaluateAll((cells) =>
      cells.map((cell) => cell.getAttribute('data-candidate-source')),
    ),
  ).toEqual(sources);
  expect(
    await runtimeCells.evaluateAll((cells) =>
      cells.map((cell) => {
        const style = (cell as HTMLElement).style;
        return { gridColumn: style.gridColumn, gridRow: style.gridRow };
      }),
    ),
  ).toEqual(placement);
  const boxes = await runtimeCells.evaluateAll((cells) =>
    cells.map((cell) => {
      const box = cell.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width };
    }),
  );
  expect(boxes.map((box) => box.width)).toEqual([400, 400]);
  expect(boxes[1]!.x).toBeCloseTo(boxes[0]!.x, 0);
  expect(boxes[1]!.y).toBeGreaterThan(boxes[0]!.y);
  await expect(runtimeCells.first()).toContainText('候補0');
  await expect(runtimeCells.nth(1)).toContainText('使用可能');
  await expect(runtime.getByText('秘匿列', { exact: true })).toHaveCount(0);
  await expect(runtime.getByText('非表示列', { exact: true })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  expect((await runtimeCells.first().boundingBox())!.width).toBeCloseTo(400, 0);
  expect(
    await runtime
      .locator('.aggregate-candidates')
      .evaluate((el) => el.scrollWidth > el.clientWidth),
  ).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await runtime.getByRole('checkbox').first().check();
  await expect(runtime.getByRole('status')).toContainText('1行を選択');
  await pressKey(runtime, 'F2');
  await expect(runtime).toHaveCount(0);
  await expect(page.getByLabel('見出し名', { exact: true })).toHaveValue('取り消しても保持');
  await expect(opener).toBeFocused();
  await opener.click();
  await runtime.getByRole('checkbox').first().check();
  await pressKey(runtime, 'F8');
  await expect(runtime).toHaveCount(0);
  await expect(page.getByRole('region', { name: '明細行 1', exact: true })).toBeVisible();
  // The overwritten definition's F6 remains an alias for the final Position-4 ADD_SELECTED.
  await opener.click();
  await runtime.getByRole('checkbox').nth(1).check();
  await pressKey(runtime, 'F6');
  await expect(runtime).toHaveCount(0);
  await expect(page.getByRole('region', { name: '明細行 2', exact: true })).toBeVisible();
});

test('RV03: native XF310 default detail columns are horizontal in both preview and real editor', async ({
  page,
}) => {
  const f = nativePreviewFixture();
  const root = newFunction('ROOT_LAYOUT', f.document.tables[0]!, 'XF000');
  root.table = '';
  root.scripts = [
    {
      id: 'seed-call',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: "var h=instance.createTableOperator('Insert','H');h.setValueOf('ID','A');h.setValueOf('TEXT','header');h.execute();var d=instance.createTableOperator('Insert','D');d.setValueOf('HID','A');d.setValueOf('ID','1');d.setValueOf('NOTE','detail');d.execute();instance.commit();instance.parmMap.put('ID','A');instance.callFunction('AGG');",
    },
  ];
  f.document.functions = [f.aggregate, root];
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Aggregate layout' } })
  ).json();
  const base = `/api/projects/${project.id}`;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  const applied = await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: f.document.id },
  });
  expect(applied.ok(), await applied.text()).toBe(true);
  await page.goto(`/#/projects/${project.id}/run`);
  await page.getByRole('button', { name: /ROOT_LAYOUT/ }).click();
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const runtime = page.getByRole('dialog', { name: 'Native aggregate' });
  await expect(runtime).toBeVisible();
  const row = runtime.locator('.aggregate-row-fields .record-row').first();
  const fields = row.locator(':scope > .record-field');
  await expect(fields).toHaveCount(2);
  const first = (await fields.nth(0).boundingBox())!;
  const second = (await fields.nth(1).boundingBox())!;
  expect(first.width).toBeCloseTo(400, 0);
  expect(second.y).toBeCloseTo(first.y, 0);
  expect(second.x - first.x).toBeCloseTo(400, 0);
});
