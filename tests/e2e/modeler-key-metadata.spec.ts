import { expect, test, type Page } from './support/owner-test';
import { chooseFiles, reloadSettled, settled } from './support/settle';

/**
 * M09 キーID・一覧順・構成順・昇降。操作は役割とaria-labelに対して行い、待機は
 * 役割・状態・応答に対して行う（sleepやforceは使わない）。保存は設計のPUTで、
 * 永続化の中身は既存の取得APIで確かめる（M08の項目並替と同じ方針）。
 */
const keyBlock = (page: Page, label: string) =>
  page.locator('.key-definition').filter({ hasText: label });

const keyComponents = (page: Page, label: string) =>
  keyBlock(page, label).locator('.key-components > li');

async function saveDesign(page: Page) {
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
}

async function newProject(page: Page, name: string) {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須', exact: true }).fill(name);
  await page.getByRole('button', { name: '作成する', exact: true }).click();
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  return /#\/projects\/([^/]+)/.exec(page.url())![1]!;
}

test('new model: creates an index key with order and direction, saves and reloads it', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const projectId = await newProject(page, 'キーの備品');
  await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
  await page.getByLabel('テーブル名', { exact: true }).fill('備品');
  await page.getByRole('button', { name: '項目を追加', exact: true }).click();
  await page.getByRole('button', { name: '項目を追加', exact: true }).click();
  await page.locator('.table-editor .field-definition').nth(1).locator('summary').click();
  await page.getByLabel('FIELD_2 の項目名', { exact: true }).fill('品名');
  await page.locator('.table-editor .field-definition').nth(2).locator('summary').click();
  await page.getByLabel('FIELD_3 の項目名', { exact: true }).fill('購入日');

  // テーブル作成でPKが自動追加され、一覧の先頭に来る（一覧順は"*TOP"で編集できない）。
  const pk = keyBlock(page, '一次識別子(PK)');
  await expect(pk.locator('summary strong')).toHaveText('識別子');
  await expect(pk.getByLabel('一次識別子(PK) の一覧順')).toBeDisabled();
  // PKの構成要素は昇降の対象外（原典はXKにだけAscDescを書く）。
  await expect(
    pk.getByRole('button', { name: 'ID の昇順/降順を切り替え', exact: true }),
  ).toBeDisabled();
  await expect(
    pk.getByRole('button', { name: 'ID の昇順/降順を切り替え', exact: true }),
  ).toHaveAttribute(
    'title',
    '切替は既存のA/Dだけが対象です。値が無い・未知の構成要素は原典と同じく変化しません。',
  );

  // インデックスキー(XK)を追加し、2つの項目を構成に加える。追加は昇順(A)。
  await page.getByLabel('追加するキーの種類', { exact: true }).selectOption('XK');
  await page.getByRole('button', { name: 'キーを追加', exact: true }).click();
  const xk = keyBlock(page, 'インデックス(XK)');
  await expect(xk.locator('summary strong')).toHaveText('*none');
  await xk.getByLabel('インデックス(XK) に加える項目', { exact: true }).selectOption('FIELD_2');
  await expect(keyComponents(page, 'インデックス(XK)')).toHaveText([/品名/]);
  await xk.getByLabel('インデックス(XK) に加える項目', { exact: true }).selectOption('FIELD_3');
  await expect(keyComponents(page, 'インデックス(XK)')).toHaveText([/品名/, /購入日/]);
  await expect(xk.locator('summary strong')).toHaveText('品名 > 購入日');
  // 品名を降順へ切り替える。まだ構成に入っていないIDだけが候補に残る。
  await xk.getByRole('button', { name: 'FIELD_2 の昇順/降順を切り替え', exact: true }).click();
  await expect(xk.locator('.key-components').getByText('降順(D)', { exact: true })).toBeVisible();
  await expect(xk.getByLabel('インデックス(XK) に加える項目', { exact: true })).toBeEnabled();
  await expect(xk.getByLabel('インデックス(XK) に加える項目', { exact: true })).toHaveText(
    /識別子（ID）/,
  );
  // 一覧順はXKで編集できる（原典の新規追加時の既定は900）。
  await expect(xk.getByLabel('インデックス(XK) の一覧順')).toHaveValue('900');
  await xk.getByLabel('インデックス(XK) の一覧順').fill('800');

  await saveDesign(page);
  await reloadSettled(page);
  await page.locator('.table-selector button').filter({ hasText: '備品' }).click();
  const xkAfter = keyBlock(page, 'インデックス(XK)');
  await expect(xkAfter.locator('summary strong')).toHaveText('品名 > 購入日');
  await expect(xkAfter.getByLabel('インデックス(XK) の一覧順')).toHaveValue('800');
  await expect(
    xkAfter.locator('.key-components').getByText('降順(D)', { exact: true }),
  ).toBeVisible();
  // 保存済み定義を既存の取得APIで読み、キーID・一覧順・構成順・昇降を確かめる。
  const state = await (
    await page.request.get('/api/projects/' + projectId + '/application')
  ).json();
  const savedTable = state.definition.documents[0].tables[0];
  expect(savedTable.keys).toEqual([
    { type: 'PK', fields: ['ID'], id: '1', sortKey: '' },
    {
      type: 'XK',
      fields: ['FIELD_2', 'FIELD_3'],
      id: '2',
      sortKey: '800',
      components: [
        { field: 'FIELD_2', sortKey: '0010', ascDesc: 'D' },
        { field: 'FIELD_3', sortKey: '0020', ascDesc: 'A' },
      ],
    },
  ]);
  expect(errors).toEqual([]);
});

test('imported design: native key order, direction and unknown attributes survive save and reload', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  // 物理順とSortKey順が一致しない構成、XKの降順、キー/構成要素の未知属性、
  // 存在しない項目への参照を1つの原本にまとめる。
  const design = `<?xml version="1.0" encoding="UTF-8"?>
<System Name="キーの設計">
  <DataType ID="01" Name="文字" BasicType="String" Length="005" Decimal="0"/>
  <Table ID="10" Name="部門" SortKey="AT010">
    <TableField ID="1" Name="部門コード" Alias="CDBUMON" DataTypeID="01" NotNull="true" SortKey="0010"/>
    <TableField ID="2" Name="年度" Alias="DTNENDO" DataTypeID="01" SortKey="0020"/>
    <TableKey ID="1" SortKey="" Type="PK">
      <TableKeyField FieldID="2" SortKey="0020"/>
      <TableKeyField FieldID="1" SortKey="0010"/>
    </TableKey>
    <TableKey ID="3" SortKey="900" Type="XK" Custom="キーの痕跡">
      <TableKeyField FieldID="2" SortKey="0010" AscDesc="D" Hint="構成の痕跡"/>
      <TableKeyField FieldID="1" SortKey="0020"/>
    </TableKey>
    <TableKey ID="4" SortKey="910" Type="XK">
      <TableKeyField FieldID="99" SortKey="0010" AscDesc="A"/>
    </TableKey>
  </Table>
</System>`;
  const name = 'キー設計 ' + Date.now();
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む', exact: true }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'key-metadata.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(design),
  });
  await page.getByRole('textbox', { name: 'プロジェクト名 必須', exact: true }).fill(name);
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  const projectId = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  await page.locator('.table-selector button').filter({ hasText: '部門' }).click();
  await expect(page.getByLabel('テーブル名', { exact: true })).toHaveValue('部門');
  // 構成順はSortKey昇順で表示され（物理順ではない）、XKは" > "結合・降順(D)を示す。
  await expect(keyBlock(page, '一次識別子(PK)').locator('summary strong')).toHaveText(
    '部門コード + 年度',
  );
  const xk = keyBlock(page, 'インデックス(XK)').first();
  await expect(xk.locator('summary strong')).toHaveText('年度 > 部門コード');
  await expect(xk.locator('.key-components').getByText('降順(D)', { exact: true })).toBeVisible();
  await expect(xk.locator('summary code')).toHaveText('#3');
  // 存在しない項目（FieldID=99）への参照は、無言で補正せず確認事項に残る。
  await page.locator('.definition-issues summary').click();
  await expect(page.locator('.definition-issues')).toContainText('キー項目がありません: 99');
  // 欠落項目のキーはUI上も*none表示にならず、そのまま診断とともに保持される。
  await saveDesign(page);
  await reloadSettled(page);
  await page.locator('.table-selector button').filter({ hasText: '部門' }).click();
  const state = await (
    await page.request.get('/api/projects/' + projectId + '/application')
  ).json();
  const savedTable = state.definition.documents[0].tables[0];
  expect(savedTable.keys).toEqual([
    {
      type: 'PK',
      fields: ['1', '2'],
      id: '1',
      sortKey: '',
      components: [
        { field: '1', sortKey: '0010' },
        { field: '2', sortKey: '0020' },
      ],
    },
    {
      type: 'XK',
      fields: ['2', '1'],
      id: '3',
      sortKey: '900',
      components: [
        { field: '2', sortKey: '0010', ascDesc: 'D', attributes: { Hint: '構成の痕跡' } },
        { field: '1', sortKey: '0020' },
      ],
      attributes: { Custom: 'キーの痕跡' },
    },
    {
      type: 'XK',
      fields: ['99'],
      id: '4',
      sortKey: '910',
      components: [{ field: '99', sortKey: '0010', ascDesc: 'A' }],
    },
  ]);
  // 原本ツリーも保持される。
  expect(state.definition.documents[0].sourceTree).toContain('キーの痕跡');
  expect(errors).toEqual([]);
});

test('referenced key: composition controls are disabled with the native reason while unrelated keys stay editable', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const projectId = await newProject(page, '関係中のキー');
  await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
  await page.getByLabel('テーブル名', { exact: true }).fill('親');
  // 2つ目のテーブルは追加時に自動で選択される（検査パネルが切り替わる）。項目を追加して
  // おけば、後続の関係設定でSKが実在する項目を指す。
  await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
  await page.getByLabel('テーブル名', { exact: true }).fill('子');
  await page.getByRole('button', { name: '項目を追加', exact: true }).click();
  await saveDesign(page);
  // 関係は図のドラッグではなく、保存済み定義への公式な更新として用意する
  //（UIの検証対象は、関係を参照するキーの無効化と理由表示）。
  const state = await (
    await page.request.get('/api/projects/' + projectId + '/application')
  ).json();
  const definition = state.definition;
  const child = definition.documents[0].tables[1];
  child.keys = [
    {
      type: 'PK',
      fields: ['ID', 'FIELD_2'],
      id: '1',
      sortKey: '',
      components: [
        { field: 'ID', sortKey: '0010', attributes: { Marker: 'ID' } },
        { field: 'FIELD_2', sortKey: '0020', attributes: { Marker: 'FIELD_2' } },
      ],
      attributes: { Custom: 'PKの未知属性' },
    },
    // 1と11を前方一致で取り違えず、関係が参照しないキーは編集可能なことを確認する。
    { type: 'SK', fields: ['FIELD_2'], id: '11', sortKey: '010' },
  ];
  definition.documents[0].relationships = [
    {
      id: 'R1',
      type: 'FAMILY',
      from: 'TABLE_1',
      to: 'TABLE_2',
      attributes: { TableKey1ID: '1', TableKey2ID: '1' },
    },
  ];
  const put = await page.request.put('/api/projects/' + projectId + '/application', {
    data: { revision: state.revision, definition },
  });
  expect(put.status()).toBe(200);
  await reloadSettled(page);
  await page.locator('.table-selector button').filter({ hasText: '子' }).click();
  // 関係（TableKey2ID=1）で使われている子のPKは、追加・除去ができず理由が表示される。
  const childPk = keyBlock(page, '一次識別子(PK)');
  await expect(
    childPk.getByText('テーブル関連をともなうため、キー定義は変更できません。'),
  ).toBeVisible();
  await expect(childPk.getByLabel('一次識別子(PK) に加える項目', { exact: true })).toBeDisabled();
  await expect(
    childPk.getByRole('button', { name: 'ID をキーから外す', exact: true }),
  ).toBeDisabled();
  // 関係で使われていないSKは、これまで通り編集できる（候補には未使用のIDが残る）。
  const childSk = keyBlock(page, '二次識別子(SK)');
  await expect(childSk.getByLabel('二次識別子(SK) に加える項目', { exact: true })).toBeEnabled();
  await expect(
    childSk.getByText('テーブル関連をともなうため、キー定義は変更できません。'),
  ).toHaveCount(0);
  // 項目編集側の迂回路も同じ根拠で塞がっている: 関係使用中のPKの主キーチェックと、
  // キーに含まれる項目の削除（原典S3858）はできない。無効でモデルも変わらない。
  await page.locator('.table-editor .field-definition').first().locator('summary').click();
  const pkFieldCheckbox = page
    .locator('.table-editor .field-definition')
    .first()
    .getByRole('checkbox', { name: '主キー' });
  await expect(pkFieldCheckbox).toBeDisabled();
  await expect(pkFieldCheckbox).toHaveAttribute(
    'title',
    'テーブル関連をともなうため、キー定義は変更できません。関連を削除してから変更してください。',
  );
  await expect(
    page
      .locator('.table-editor .field-definition')
      .first()
      .getByRole('button', { name: '項目を削除' }),
  ).toBeDisabled();
  // 保存境界: 原典に存在する構成ドラッグ並替は、関係を残したままでも保存できる。
  // fields/componentsを整列させた最終形をそのまま保持し、未知属性も書き換えない。
  const reordered = structuredClone(definition);
  reordered.documents[0].tables[1].keys[0].fields = ['FIELD_2', 'ID'];
  reordered.documents[0].tables[1].keys[0].components = [
    { field: 'FIELD_2', sortKey: '0010', attributes: { Marker: 'FIELD_2' } },
    { field: 'ID', sortKey: '0020', attributes: { Marker: 'ID' } },
  ];
  const reorderedResponse = await page.request.put('/api/projects/' + projectId + '/application', {
    data: { revision: 2, definition: reordered },
  });
  expect(reorderedResponse.status()).toBe(200);
  const afterReorder = await (
    await page.request.get('/api/projects/' + projectId + '/application')
  ).json();
  expect(afterReorder.revision).toBe(3);
  expect(afterReorder.definition.documents[0].tables[1].keys[0]).toEqual(
    reordered.documents[0].tables[1].keys[0],
  );
  await reloadSettled(page);
  await page.locator('.table-selector button').filter({ hasText: '子' }).click();
  const reorderedPk = keyBlock(page, '一次識別子(PK)');
  await expect(
    keyComponents(page, '一次識別子(PK)')
      .nth(0)
      .getByRole('button', { name: 'FIELD_2 をキーから外す', exact: true }),
  ).toBeVisible();
  await expect(
    keyComponents(page, '一次識別子(PK)')
      .nth(1)
      .getByRole('button', { name: 'ID をキーから外す', exact: true }),
  ).toBeVisible();
  await expect(
    reorderedPk.getByText('テーブル関連をともなうため、キー定義は変更できません。'),
  ).toBeVisible();

  // RV-01は維持する: 順序ではなく構成項目の所属を変えるPUTは422で拒否され、版と定義は不変。
  const violation = structuredClone(reordered);
  violation.documents[0].tables[1].keys[0].fields = ['ID'];
  violation.documents[0].tables[1].keys[0].components = [
    { field: 'ID', sortKey: '0010', attributes: { Marker: 'ID' } },
  ];
  const rejected = await page.request.put('/api/projects/' + projectId + '/application', {
    data: { revision: 3, definition: violation },
  });
  expect(rejected.status()).toBe(422);
  expect(await rejected.text()).toContain('テーブル関連（R1）で使われているキー');
  const afterReject = await (
    await page.request.get('/api/projects/' + projectId + '/application')
  ).json();
  expect(afterReject.revision).toBe(3);
  expect(afterReject.definition).toEqual(afterReorder.definition);
  // 関係を同じ最終定義の中で外すなら、構成変更を伴う保存はできる（参照が無くなるため）。
  const detached = structuredClone(violation);
  detached.documents[0].relationships = [];
  const accepted = await page.request.put('/api/projects/' + projectId + '/application', {
    data: { revision: 3, definition: detached },
  });
  expect(accepted.status()).toBe(200);
  expect((await accepted.json()).revision).toBe(4);
  expect(errors).toEqual([]);
});

test('saving holds new key edits until the response arrives, and edits survive a later save', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const projectId = await newProject(page, 'キーの保存待機');
  await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
  await page.getByLabel('テーブル名', { exact: true }).fill('備品');
  await page.getByRole('button', { name: '項目を追加', exact: true }).click();
  await page.locator('.table-editor .field-definition').nth(1).locator('summary').click();
  await page.getByLabel('FIELD_2 の項目名', { exact: true }).fill('品名');
  await page.getByLabel('追加するキーの種類', { exact: true }).selectOption('XK');
  await page.getByRole('button', { name: 'キーを追加', exact: true }).click();
  const xk = keyBlock(page, 'インデックス(XK)');
  await xk.getByLabel('インデックス(XK) に加える項目', { exact: true }).selectOption('FIELD_2');
  // キーの概要は表示名で結ぶが、構成は項目IDで保持される。表示名とIDの両方を確かめる。
  await expect(xk.locator('summary strong')).toHaveText('品名');
  await expect(
    xk.getByRole('button', { name: 'FIELD_2 の昇順/降順を切り替え', exact: true }),
  ).toBeEnabled();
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
  try {
    // 応答を保留している間: キーの追加・構成追加・昇降・除去・一覧順のすべてが無効。
    await expect(page.getByRole('button', { name: 'キーを追加', exact: true })).toBeDisabled();
    await expect(page.getByLabel('追加するキーの種類', { exact: true })).toBeDisabled();
    await expect(page.getByLabel('テーブルのRangeKey', { exact: true })).toBeDisabled();
    await expect(page.getByLabel('テーブルのActiveWhere', { exact: true })).toBeDisabled();
    await expect(
      xk.getByRole('button', { name: 'FIELD_2 の昇順/降順を切り替え', exact: true }),
    ).toBeDisabled();
    await expect(
      xk.getByRole('button', { name: 'FIELD_2 をキーから外す', exact: true }),
    ).toBeDisabled();
    await expect(xk.getByLabel('インデックス(XK) の一覧順')).toBeDisabled();
    await expect(xk.getByLabel('インデックス(XK) に加える項目', { exact: true })).toBeDisabled();
  } finally {
    releaseSaved();
  }
  // 応答後: 保存が完了し、キー編集はすぐ使える。
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await expect(
    xk.getByRole('button', { name: 'FIELD_2 の昇順/降順を切り替え', exact: true }),
  ).toBeEnabled();
  // 応答後の昇降は失われず、次の保存で永続化される。
  await xk.getByRole('button', { name: 'FIELD_2 の昇順/降順を切り替え', exact: true }).click();
  await expect(xk.locator('.key-components').getByText('降順(D)', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('保存版 2', { exact: true })).toBeVisible();
  const state = await (
    await page.request.get('/api/projects/' + projectId + '/application')
  ).json();
  expect(state.revision).toBe(2);
  expect(state.definition.documents[0].tables[0].keys[1].components).toEqual([
    { field: 'FIELD_2', sortKey: '0010', ascDesc: 'D' },
  ]);
  await reloadSettled(page);
  await page.locator('.table-selector button').filter({ hasText: '備品' }).click();
  await expect(
    keyBlock(page, 'インデックス(XK)')
      .locator('.key-components')
      .getByText('降順(D)', { exact: true }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});
