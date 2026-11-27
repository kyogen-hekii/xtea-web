import { expect, test, type Page } from './support/owner-test';
import { chooseFiles, reloadSettled, settled } from './support/settle';

const block = (page: Page, type: string) =>
  page
    .locator('.key-definition')
    .filter({ has: page.locator('summary .key-badge', { hasText: '(' + type + ')' }) });
const source = `<System Name="Whole keys">
  <DataType ID="one" Name="One" BasicType="String" Length="005" Decimal="0"/>
  <DataType ID="two" Name="Two" BasicType="String" Length="005" Decimal="0"/>
  <Table ID="A" Name="Alpha" SortKey="A">
    <TableField ID="a" Name="First" DataTypeID="one" SortKey="0010" NotNull="true"/>
    <TableField ID="b" Name="Second" DataTypeID="two" SortKey="0020"/>
    <TableField ID="c" Name="Third" DataTypeID="one" SortKey="0030"/>
    <TableKey ID="1" Type="PK" SortKey=""><TableKeyField FieldID="a" SortKey="0010"/></TableKey>
    <TableKey ID="2" Type="SK" SortKey="010" Unknown="key">
      <TableKeyField FieldID="b" SortKey="0040" AscDesc="D" Unknown="b"/>
      <TableKeyField FieldID="a" SortKey="0010" AscDesc="A" Unknown="a"/>
    </TableKey>
    <TableKey ID="3" Type="FK" SortKey="010"><TableKeyField FieldID="a" SortKey="0010"/></TableKey>
    <TableKey ID="4" Type="XK" SortKey="900">
      <TableKeyField FieldID="a" SortKey="0010" AscDesc="Z" Unknown="a"/>
      <TableKeyField FieldID="b" SortKey="0020"/>
    </TableKey>
  </Table>
  <Table ID="B" Name="Beta" SortKey="B">
    <TableField ID="a" Name="First" DataTypeID="one" SortKey="0010" NotNull="true"/>
    <TableField ID="b" Name="Second" DataTypeID="two" SortKey="0020"/>
    <TableKey ID="1" Type="PK" SortKey=""><TableKeyField FieldID="a" SortKey="0010"/></TableKey>
    <TableKey ID="2" Type="SK" SortKey="010"><TableKeyField FieldID="a" SortKey="0010"/><TableKeyField FieldID="b" SortKey="0020"/></TableKey>
  </Table>
  <Relationship ID="R" Type="SUBTYPE" Table1ID="A" Table2ID="B" TableKey1ID="2" TableKey2ID="2"/>
</System>`;

async function imported(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '旧X-TEAを取り込む', exact: true }).click();
  await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
    name: 'whole-keys.xead',
    mimeType: 'application/xml',
    buffer: Buffer.from(source),
  });
  await page
    .getByRole('textbox', { name: 'プロジェクト名 必須', exact: true })
    .fill('M09 Whole keys');
  await page.getByRole('button', { name: '取り込む', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('heading', { name: 'M09 Whole keys', level: 1 })).toBeVisible();
  await page.locator('.table-selector button').filter({ hasText: 'Alpha' }).click();
  const id = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  return '/api/projects/' + id + '/application';
}

async function save(page: Page) {
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
}

test('imported four key types: membership/deletion guards, order-only moves, A/D no-ops and native metadata survive narrow save/reload', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const api = await imported(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const pk = block(page, 'PK');
  const sk = block(page, 'SK');
  const fk = block(page, 'FK');
  const xk = block(page, 'XK');
  await expect(pk.getByLabel('一次識別子(PK) の一覧順')).toBeDisabled();
  await expect(
    pk.getByRole('button', { name: '一次識別子(PK) を削除', exact: true }),
  ).toBeDisabled();
  await expect(
    sk.getByRole('button', { name: '二次識別子(SK) を削除', exact: true }),
  ).toBeDisabled();
  await expect(sk.getByLabel('二次識別子(SK) に加える項目')).toBeDisabled();
  await expect(sk.getByRole('button', { name: 'a をキーから外す', exact: true })).toBeDisabled();
  // Source permits order-only moves even though membership is locked. Unknown attributes follow fields.
  await sk.getByRole('button', { name: 'b をキー内で上へ', exact: true }).click();
  await expect(sk.locator('.key-components > li').first()).toContainText('Second');
  await sk.getByRole('button', { name: 'b の昇順/降順を切り替え', exact: true }).click();
  await expect(sk.locator('.key-components > li').first()).toContainText('昇順(A)');
  await expect(
    xk.getByRole('button', { name: 'a の昇順/降順を切り替え', exact: true }),
  ).toBeDisabled();
  await expect(
    xk.getByRole('button', { name: 'b の昇順/降順を切り替え', exact: true }),
  ).toBeDisabled();
  await expect(xk.locator('.key-components')).toContainText('未知値(Z)');
  await xk.getByLabel('インデックス(XK) に加える項目').selectOption('c');
  await expect(xk.locator('.key-components > li').last()).toContainText('昇順(A)');
  await xk.getByRole('button', { name: 'c の昇順/降順を切り替え', exact: true }).click();
  await xk.getByRole('button', { name: 'c をキー内で上へ', exact: true }).click();
  await xk.getByRole('button', { name: 'b をキーから外す', exact: true }).click();
  await xk.getByLabel('インデックス(XK) の一覧順').fill('005');
  await fk.getByRole('button', { name: '外部キー(FK) を削除', exact: true }).click();
  await expect(fk).toHaveCount(0);
  await save(page);
  const stored = await (await page.request.get(api)).json();
  const keys = stored.definition.documents[0].tables[0].keys;
  expect(keys.map((key: { type: string }) => key.type)).toEqual(['PK', 'SK', 'XK']);
  expect(keys[1]).toMatchObject({
    fields: ['b', 'a'],
    attributes: { Unknown: 'key' },
    components: [
      { field: 'b', sortKey: '0010', ascDesc: 'A', attributes: { Unknown: 'b' } },
      { field: 'a', sortKey: '0020', ascDesc: 'A', attributes: { Unknown: 'a' } },
    ],
  });
  expect(keys[2]).toMatchObject({
    fields: ['a', 'c'],
    sortKey: '005',
    components: [
      { field: 'a', sortKey: '0010', ascDesc: 'Z', attributes: { Unknown: 'a' } },
      { field: 'c', sortKey: '0020', ascDesc: 'D' },
    ],
  });
  await reloadSettled(page);
  await page.locator('.table-selector button').filter({ hasText: 'Alpha' }).click();
  await expect(sk.locator('.key-components > li').first()).toContainText('Second');
  await expect(xk.locator('.key-components > li').last()).toContainText('降順(D)');
  await expect(page.locator('.key-definition').nth(0).locator('summary .key-badge')).toContainText(
    '(PK)',
  );
  await expect(page.locator('.key-definition').nth(1).locator('summary .key-badge')).toContainText(
    '(XK)',
  );
  const bounds = await xk
    .getByRole('button', { name: 'c をキー内で上へ', exact: true })
    .boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  expect(errors).toEqual([]);
});

test('new table has exactly one automatic PK; only SK/FK/XK can be added and empty keys can be removed', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page.getByRole('textbox', { name: 'プロジェクト名 必須', exact: true }).fill('New keys');
  await page.getByRole('button', { name: '作成する', exact: true }).click();
  await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
  await expect(block(page, 'PK')).toHaveCount(1);
  expect(
    await page
      .getByLabel('追加するキーの種類')
      .locator('option')
      .evaluateAll((options) => options.map((o) => (o as HTMLOptionElement).value)),
  ).toEqual(['SK', 'FK', 'XK']);
  for (const type of ['SK', 'FK', 'XK']) {
    await page.getByLabel('追加するキーの種類').selectOption(type);
    await page.getByRole('button', { name: 'キーを追加', exact: true }).click();
    await expect(block(page, type).locator('summary strong')).toHaveText('*none');
  }
  await expect(block(page, 'SK').getByLabel('二次識別子(SK) の一覧順')).toHaveValue('010');
  await expect(block(page, 'FK').getByLabel('外部キー(FK) の一覧順')).toHaveValue('010');
  await expect(block(page, 'XK').getByLabel('インデックス(XK) の一覧順')).toHaveValue('900');
  await block(page, 'SK')
    .getByRole('button', { name: '二次識別子(SK) を削除', exact: true })
    .click();
  await expect(block(page, 'SK')).toHaveCount(0);
  await save(page);
});

test('API key constraints reject bypasses atomically and permit valid endpoint repair', async ({
  page,
}) => {
  const api = await imported(page);
  const before = await (await page.request.get(api)).json();
  for (const change of [
    'membership',
    'PK delete',
    'type',
    'ambiguous',
    'XK',
    'unknown',
    'field removal',
  ]) {
    const definition = structuredClone(before.definition);
    const doc = definition.documents[0];
    const table = doc.tables[0];
    if (change === 'membership') {
      table.keys[1].fields.pop();
      table.keys[1].components.pop();
    }
    if (change === 'PK delete') table.keys.shift();
    if (change === 'type') table.keys[2].type = 'SK';
    if (change === 'ambiguous') table.keys.push({ type: 'SK', id: '2', fields: ['a'] });
    if (change === 'XK') doc.relationships[0].attributes.TableKey1ID = '4';
    if (change === 'unknown') table.keys[2].fields.push('ghost');
    if (change === 'field removal') table.fields.shift();
    const rejected = await page.request.put(api, {
      data: { revision: before.revision, definition },
    });
    expect(rejected.status(), change).toBe(422);
    expect(await (await page.request.get(api)).json()).toEqual(before);
  }
  const repaired = structuredClone(before.definition);
  repaired.documents[0].relationships[0].attributes.TableKey1ID = '1';
  repaired.documents[0].tables[0].keys.splice(1, 1);
  // A smaller source key changes the meaning to FAMILY; do not silently reclassify SUBTYPE.
  const staleType = await page.request.put(api, {
    data: { revision: before.revision, definition: repaired },
  });
  expect(staleType.status()).toBe(422);
  expect(await (await page.request.get(api)).json()).toEqual(before);
  repaired.documents[0].relationships[0].type = 'FAMILY';
  const accepted = await page.request.put(api, {
    data: { revision: before.revision, definition: repaired },
  });
  expect(accepted.status()).toBe(200);
});
