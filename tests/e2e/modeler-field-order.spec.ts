import { expect, test } from './support/owner-test';
import { fieldEditorSummaries } from './support/modeler-fields';
import { chooseFiles, reloadSettled, settled } from './support/settle';
import type { XmlNode } from '@xtea/model';

/**
 * M08 項目の並替。上下ボタンは項目ID（FIELD_2等）をaria-labelに持つため、
 * 表示名を変えても同じ役割で操作できる。待機は役割・状態・応答に対して行い、
 * sleepやforceは使わない。
 */
const summaryNames = (page: import('@playwright/test').Page) =>
  fieldEditorSummaries(page).locator(':scope > strong');

const orderButton = (
  page: import('@playwright/test').Page,
  fieldId: string,
  direction: 'up' | 'down',
) =>
  page.getByRole('button', {
    // 項目IDは「1」と「11」が同時に存在することがあるため、accessible nameは完全一致で引く。
    name: fieldId + (direction === 'up' ? ' を上へ移動' : ' を下へ移動'),
    exact: true,
  });

async function saveDesign(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '設計を保存しました' })).toBeVisible();
}

test('new model: moves fields up/down with boundary states and persists the order by ids', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須', exact: true }).fill('並替の備品');
  await page.getByRole('button', { name: '作成する', exact: true }).click();
  await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
  await page.getByLabel('テーブル名', { exact: true }).fill('備品');
  await page.getByRole('button', { name: '項目を追加', exact: true }).click();
  await page.getByRole('button', { name: '項目を追加', exact: true }).click();
  await fieldEditorSummaries(page).nth(1).click();
  await page.getByLabel('FIELD_2 の項目名', { exact: true }).fill('品名');
  await fieldEditorSummaries(page).nth(2).click();
  await page.getByLabel('FIELD_3 の項目名', { exact: true }).fill('購入日');

  await expect(summaryNames(page)).toHaveText(['識別子', '品名', '購入日']);
  // 境界の無効状態: 先頭の上・末尾の下は押せない。最初の項目IDはID（PK）。
  await expect(orderButton(page, 'ID', 'up')).toBeDisabled();
  await expect(orderButton(page, 'FIELD_3', 'down')).toBeDisabled();
  await expect(orderButton(page, 'FIELD_2', 'up')).toBeEnabled();
  await expect(orderButton(page, 'FIELD_2', 'down')).toBeEnabled();

  // 連続した移動: 品名を上へ、購入日を2回上へ（2回目で先頭になり無効化される）。
  await orderButton(page, 'FIELD_2', 'up').click();
  await expect(summaryNames(page)).toHaveText(['品名', '識別子', '購入日']);
  await expect(orderButton(page, 'FIELD_2', 'up')).toBeDisabled();
  await orderButton(page, 'FIELD_3', 'up').click();
  await orderButton(page, 'FIELD_3', 'up').click();
  await expect(summaryNames(page)).toHaveText(['購入日', '品名', '識別子']);
  await expect(orderButton(page, 'FIELD_3', 'up')).toBeDisabled();
  // 識別子（PK、項目IDはID）も自由に動かせるが、IDは変わらない。上へ→下へで元の位置に戻る。
  await orderButton(page, 'ID', 'up').click();
  await expect(summaryNames(page)).toHaveText(['購入日', '識別子', '品名']);
  await orderButton(page, 'ID', 'down').click();
  await expect(summaryNames(page)).toHaveText(['購入日', '品名', '識別子']);
  await expect(orderButton(page, 'ID', 'down')).toBeDisabled();
  await expect(page.getByLabel('FIELD_2 の項目名', { exact: true })).toHaveValue('品名');

  await saveDesign(page);
  await reloadSettled(page);
  await page.locator('.table-selector button').filter({ hasText: '備品' }).click();
  await expect(summaryNames(page)).toHaveText(['購入日', '品名', '識別子']);
  // 先頭（購入日=FIELD_3）の上は無効、末尾（識別子=ID）は上が有効で下が無効。
  await expect(orderButton(page, 'FIELD_3', 'up')).toBeDisabled();
  await expect(orderButton(page, 'ID', 'up')).toBeEnabled();
  await expect(orderButton(page, 'ID', 'down')).toBeDisabled();
  expect(errors).toEqual([]);
});

test('imported design model: shows SortKey order without applying a database and keeps the order after save', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  // 物理順とSortKey順が一致しない原本（MfgOrder.xeadと同じ構造）。各項目は相手形式・未知の
  // Order属性も持ち、並替がそれを壊さないことを保存済み定義JSONで確かめる。
  const design = `<?xml version="1.0" encoding="UTF-8"?>
<System Name="並替の設計">
  <DataType ID="01" Name="文字" BasicType="String" Length="005" Decimal="0"/>
  <Table ID="10" Name="部門" SortKey="AT010">
    <TableField ID="1" Name="先頭" Alias="CDBUMON" DataTypeID="01" NotNull="true" SortKey="0010" Order="90"/>
    <TableField ID="2" Name="中間" Alias="TXBUMON" DataTypeID="01" SortKey="0020" Order="80"/>
    <TableField ID="3" Name="最後" Alias="NRKANRISYA" DataTypeID="01" SortKey="0050" Order="70" FutureHint="残す"/>
    <TableField ID="4" Name="挿入" Alias="DTSTART" DataTypeID="01" SortKey="0030" Order="60"/>
    <TableKey Type="PK"><TableKeyField FieldID="1"/></TableKey>
    <Refer ToTable="20" WithKeyFields="10.1" ToKeyFields="20.9"/>
  </Table>
  <Table ID="20" Name="検索先" SortKey="AT020">
    <TableField ID="9" Name="参照先" Alias="CDSUCH" DataTypeID="01" SortKey="0010" Order="50"/>
    <TableKey Type="PK"><TableKeyField FieldID="9"/></TableKey>
  </Table>
</System>`;
  const name = '設計並替 ' + Date.now();
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む', exact: true }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'field-order.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(design),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須', exact: true }).fill(name);
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  const projectId = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  // 設計専用モデルなので「実行に適用」は不要。このままModelerで開ける。
  await page.locator('.table-selector button').filter({ hasText: '部門' }).click();
  await expect(page.getByLabel('テーブル名', { exact: true })).toHaveValue('部門');
  const initial = await (
    await page.request.get('/api/projects/' + projectId + '/application')
  ).json();
  const initialDocument = initial.definition.documents[0];
  // 原典の表示順（SortKey昇順）へ投影され、物理順（1,2,3,4）ではない。
  await expect(summaryNames(page)).toHaveText(['先頭', '中間', '挿入', '最後']);
  await expect(orderButton(page, '1', 'up')).toBeDisabled();
  await expect(orderButton(page, '3', 'down')).toBeDisabled();
  // 移動しても項目ID（aria-label）は変わらない。
  await orderButton(page, '4', 'down').click();
  await expect(summaryNames(page)).toHaveText(['先頭', '中間', '最後', '挿入']);
  await expect(orderButton(page, '4', 'up')).toBeEnabled();
  await saveDesign(page);
  await reloadSettled(page);
  await page.locator('.table-selector button').filter({ hasText: '部門' }).click();
  await expect(summaryNames(page)).toHaveText(['先頭', '中間', '最後', '挿入']);
  // 保存済み定義を既存の取得APIで読み、UIからは見えない永続化の中身まで確かめる。
  const state = await (
    await page.request.get('/api/projects/' + projectId + '/application')
  ).json();
  const savedDocument = state.definition.documents[0];
  expect(savedDocument.kind).toBe('design');
  const savedTable = savedDocument.tables.find((table: { id: string }) => table.id === '10');
  // 配列順とSortKey（0010,0020,0030,0040）は移動後も一致する。
  expect(savedTable.fields.map((field: { id: string }) => field.id)).toEqual(['1', '2', '3', '4']);
  expect(
    savedTable.fields.map(
      (field: { attributes: Record<string, string> }) => field.attributes.SortKey,
    ),
  ).toEqual(['0010', '0020', '0030', '0040']);
  // 未知のOrder属性（相手形式）は元の項目IDと結び付いたまま、並替で書き換わらない。
  expect(
    Object.fromEntries(
      savedTable.fields.map((field: { id: string; attributes: Record<string, string> }) => [
        field.id,
        field.attributes.Order,
      ]),
    ),
  ).toEqual({ '1': '90', '2': '80', '3': '70', '4': '60' });
  // 主キー・参照・相手テーブルの属性も移動の前後で変わらない。
  // ID のない TableKey は M17 の原典ノード識別子で同じキーを指す。
  const source = JSON.parse(initialDocument.sourceTree) as XmlNode;
  const sourceKey = source.children
    .find((node) => node.name === 'Table' && node.attributes.ID === '10')!
    .children.find((node) => node.name === 'TableKey')!;
  expect(savedTable.keys).toEqual([{ type: 'PK', fields: ['1'], sourceNodeId: sourceKey.id }]);
  expect(savedTable.references[0]).toMatchObject({
    target: '20',
    fields: ['10.1'],
    targetFields: ['20.9'],
  });
  const savedOther = savedDocument.tables.find((table: { id: string }) => table.id === '20');
  expect(savedOther.fields[0].attributes).toMatchObject({ SortKey: '0010', Order: '50' });
  // 原本ツリー（元ソース相当）も保持される。
  expect(savedDocument.sourceTree).toBe(initialDocument.sourceTree);
  expect(savedDocument.sourceTree).toContain('"FutureHint":"残す"');
  expect(savedDocument.sourceTree).toContain('"SortKey":"0050"');
  expect(errors).toEqual([]);
});

test('imported runtime definition: Order follows the array while unknown SortKey stays with ids after a UI move', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  // 実行取込: 実際のOrder属性と、未知の保存属性SortKeyが共存する。IDは1と11が両方ある。
  const runtime = `<?xml version="1.0" encoding="UTF-8"?>
<System Name="並替の実行取込">
  <Subsystem ID="A" Name="基本管理"/>
  <Table ID="AT010" Name="部門実行">
    <Field ID="1" Name="先頭" Type="CHAR" Size="5" Nullable="F" Order="0010" SortKey="KEEP-1"/>
    <Field ID="11" Name="中間" Type="VARCHAR" Size="30" Nullable="F" Order="0020" SortKey="KEEP-11"/>
    <Field ID="2" Name="最後" Type="CHAR" Size="5" Nullable="T" Order="0030" SortKey="KEEP-2"/>
    <Key Type="PK" Fields="1"/>
  </Table>
</System>`;
  const name = '実行並替 ' + Date.now();
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む', exact: true }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'field-order-runtime.xeaf',
    mimeType: 'application/xml',
    buffer: Buffer.from(runtime),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須', exact: true }).fill(name);
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  const projectId = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const initialKeys = (
    await (await page.request.get('/api/projects/' + projectId + '/application')).json()
  ).definition.documents[0].tables[0].keys;
  // 取込元にサブシステム（基本管理）だけがあり、対象表は未所属のため、既定の絞り込みでは
  // 表示されない。UIのプルダウンを「すべてのアプリケーション」へ切り替えてから選ぶ。
  await page
    .getByLabel('アプリケーションで絞り込む')
    .selectOption({ label: 'すべてのアプリケーション' });
  await page.locator('.table-selector button').filter({ hasText: '部門実行' }).click();
  await expect(page.getByLabel('テーブル名', { exact: true })).toHaveValue('部門実行');
  await expect(summaryNames(page)).toHaveText(['先頭', '中間', '最後']);
  // 完全一致のため「1」と「11」のボタンを区別できる: 先頭ID=1の上だけが無効。
  await expect(orderButton(page, '1', 'up')).toBeDisabled();
  await expect(orderButton(page, '11', 'up')).toBeEnabled();
  await expect(orderButton(page, '2', 'down')).toBeDisabled();
  // 並替は通常のUI操作だけで行う（APIでは並替えない）。移動後、ID=1は中間なので上下両方有効。
  await orderButton(page, '1', 'down').click();
  await expect(summaryNames(page)).toHaveText(['中間', '先頭', '最後']);
  await expect(orderButton(page, '11', 'up')).toBeDisabled();
  await expect(orderButton(page, '1', 'up')).toBeEnabled();
  await expect(orderButton(page, '1', 'down')).toBeEnabled();
  await expect(orderButton(page, '2', 'down')).toBeDisabled();
  await saveDesign(page);
  await reloadSettled(page);
  // 再読込後も絞り込みは既定（基本管理）に戻るため、再度すべてへ切り替える。
  await page
    .getByLabel('アプリケーションで絞り込む')
    .selectOption({ label: 'すべてのアプリケーション' });
  await page.locator('.table-selector button').filter({ hasText: '部門実行' }).click();
  await expect(summaryNames(page)).toHaveText(['中間', '先頭', '最後']);
  // 保存済み定義を既存の取得APIで読む。
  const state = await (
    await page.request.get('/api/projects/' + projectId + '/application')
  ).json();
  const savedDocument = state.definition.documents[0];
  expect(savedDocument.kind).toBe('runtime');
  const savedTable = savedDocument.tables[0];
  expect(savedTable.fields.map((field: { id: string }) => field.id)).toEqual(['11', '1', '2']);
  // Orderは配列順に追従して振り直される。
  expect(
    savedTable.fields.map(
      (field: { attributes: Record<string, string> }) => field.attributes.Order,
    ),
  ).toEqual(['0010', '0020', '0030']);
  // 未知のSortKeyは値ごとに元の項目IDへ残る（配列順に置き換わらない）。
  expect(
    Object.fromEntries(
      savedTable.fields.map((field: { id: string; attributes: Record<string, string> }) => [
        field.id,
        field.attributes.SortKey,
      ]),
    ),
  ).toEqual({ '1': 'KEEP-1', '11': 'KEEP-11', '2': 'KEEP-2' });
  // 主キーの構成と構成順・E08出自identityは変わらない。
  expect(savedTable.keys).toEqual(initialKeys);
  expect(savedTable.keys).toEqual([{ id: expect.any(String), type: 'PK', fields: ['1'] }]);
  expect(errors).toEqual([]);
});

test('runnable definition: reordering fields after apply keeps stored values and keys usable', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須', exact: true }).fill('並替の実行');
  await page.getByRole('button', { name: '作成する', exact: true }).click();
  await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
  await page.getByLabel('テーブル名', { exact: true }).fill('備品');
  await page.getByRole('button', { name: '項目を追加', exact: true }).click();
  await fieldEditorSummaries(page).last().click();
  await page.getByLabel('FIELD_2 の項目名', { exact: true }).fill('品名');
  await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
  await page.getByRole('button', { name: '一覧を作る', exact: true }).click();
  await page.getByRole('button', { name: '入力画面を作る', exact: true }).click();
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await page
    .locator('.runner-layout .function-browser')
    .getByRole('button', { name: /FUNCTION_2.*XF200/ })
    .click();
  await page.getByRole('button', { name: '新規登録', exact: true }).click();
  await page.getByLabel('識別子', { exact: true }).fill('PC-01');
  await page.getByLabel('品名', { exact: true }).fill('業務用パソコン');
  await page.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(page.getByRole('cell', { name: '業務用パソコン', exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'モデルを設計', exact: true }).click();
  await page.locator('.table-selector button').filter({ hasText: '備品' }).click();
  await expect(summaryNames(page)).toHaveText(['識別子', '品名']);
  await orderButton(page, 'FIELD_2', 'up').click();
  await expect(summaryNames(page)).toHaveText(['品名', '識別子']);
  await saveDesign(page);
  // 並替だけの版を適用する。列は名前で結び付くため、既存値・キーが入れ替わらないこと。
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await page
    .locator('.runner-layout .function-browser')
    .getByRole('button', { name: /FUNCTION_2.*XF200/ })
    .click();
  await settled(page);
  await expect(page.getByRole('cell', { name: '業務用パソコン', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '編集', exact: true }).click();
  await page.getByLabel('品名', { exact: true }).fill('改訂パソコン');
  await page.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(page.getByRole('cell', { name: '改訂パソコン', exact: true })).toBeVisible();
  await reloadSettled(page);
  await page
    .locator('.runner-layout .function-browser')
    .getByRole('button', { name: /FUNCTION_2.*XF200/ })
    .click();
  await settled(page);
  await expect(page.getByRole('cell', { name: '改訂パソコン', exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('saving holds new moves until the response arrives; later moves survive a subsequent save', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'プロジェクト名 必須', exact: true })
    .fill('保存待機の並替');
  await page.getByRole('button', { name: '作成する', exact: true }).click();
  await expect(page.getByRole('heading', { name: '保存待機の並替', level: 1 })).toBeVisible();
  const projectId = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
  await page.getByLabel('テーブル名', { exact: true }).fill('備品');
  await page.getByRole('button', { name: '項目を追加', exact: true }).click();
  await fieldEditorSummaries(page).last().click();
  await page.getByLabel('FIELD_2 の項目名', { exact: true }).fill('品名');
  await orderButton(page, 'FIELD_2', 'up').click();
  await expect(summaryNames(page)).toHaveText(['品名', '識別子']);
  // 最初のPUTだけを介入する: サーバーで実際の保存を完了させ（route.fetch）、応答の
  // 受渡しだけを解放まで保留する（fulfill）。応答本文は捏造しない。
  let releaseSaved!: () => void;
  const released = new Promise<void>((resolve) => {
    releaseSaved = resolve;
  });
  let signalReady!: () => void;
  const ready = new Promise<void>((resolve) => {
    signalReady = resolve;
  });
  let putCount = 0;
  await page.route('**/api/projects/*/application', async (route) => {
    if (route.request().method() === 'PUT') {
      putCount += 1;
      if (putCount === 1) {
        const response = await route.fetch();
        signalReady();
        await released;
        await route.fulfill({ response });
        return;
      }
    }
    await route.continue();
  });
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await ready;
  // この時点でサーバー側には版1が永続化済み。独立したAPI取得で示す（ブラウザはまだ応答を
  // 受けていないため、画面は未保存のまま）。
  const heldState = await (
    await page.request.get('/api/projects/' + projectId + '/application')
  ).json();
  expect(heldState.revision).toBe(1);
  expect(
    heldState.definition.documents[0].tables[0].fields.map((field: { id: string }) => field.id),
  ).toEqual(['FIELD_2', 'ID']);
  // 応答を保留している間: 保存ボタンと、無効条件が境界だけなら有効なはずの上下ボタンが無効。
  try {
    await expect(page.getByRole('button', { name: '設計を保存', exact: true })).toBeDisabled();
    await expect(orderButton(page, 'ID', 'up')).toBeDisabled();
    await expect(orderButton(page, 'FIELD_2', 'down')).toBeDisabled();
    await expect(summaryNames(page)).toHaveText(['品名', '識別子']);
  } finally {
    // 検査が失敗しても保留を解放し、routeを滞留させない。
    releaseSaved();
  }
  // 応答後: 保存が完了し、並替はすぐ使える（応答後の操作可能性）。
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await expect(orderButton(page, 'ID', 'up')).toBeEnabled();
  // 応答後の並替は失われず、次の保存で永続化される。
  await orderButton(page, 'ID', 'up').click();
  await expect(summaryNames(page)).toHaveText(['識別子', '品名']);
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('保存版 2', { exact: true })).toBeVisible();
  const state = await (
    await page.request.get('/api/projects/' + projectId + '/application')
  ).json();
  expect(state.revision).toBe(2);
  expect(
    state.definition.documents[0].tables[0].fields.map((field: { id: string }) => field.id),
  ).toEqual(['ID', 'FIELD_2']);
  expect(state.definition.documents[0].tables[0].fields[0].attributes).toEqual({});
  await reloadSettled(page);
  await page.locator('.table-selector button').filter({ hasText: '備品' }).click();
  await expect(summaryNames(page)).toHaveText(['識別子', '品名']);
  expect(errors).toEqual([]);
});
