import { expect, test } from './support/owner-test';
import { maintenanceFixture } from '../fixtures/table-maintenance';
import { importedApplyXml } from '../fixtures/application-apply';
import { newField, type ApplicationDefinition } from '@xtea/model';
import { chooseFiles, pressKey } from './support/settle';

const price = '12345678901234567890.0001';
test('E19 commits and cancels typed maintenance drafts, refuses a stale row, and records only commits', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 820 });
  const f = maintenanceFixture('Browser');
  f.table.fields.find((field) => field.id === 'MEMO')!.attributes.Default = "'初期値'";
  f.document.attributes.ImageFileFolder = 'photos';
  f.table.fields.push(
    { ...newField('OPTIONAL_NOTE', 'Optional note'), nullable: true },
    {
      ...newField('BINARY_NOTE', 'Binary note'),
      type: 'BYTEA',
      size: 0,
      nullable: true,
    },
    {
      ...newField('PICTURE', 'Picture'),
      type: 'CHAR',
      size: 30,
      attributes: { TypeOptions: 'IMAGE' },
    },
  );
  const created = await page.request.post('/api/projects', {
    data: { name: 'Editor maintenance rows' },
  });
  expect(created.ok()).toBe(true);
  const { project } = await created.json();
  const base = `/api/projects/${project.id}`;
  const asset = await page.request.put(base + '/assets', {
    data: {
      revision: 0,
      asset: {
        path: 'photos/pixel.png',
        name: 'pixel.png',
        mime: 'image/png',
        kind: 'image',
        metadata: {},
        base64:
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==',
      },
    },
  });
  expect(asset.ok(), await asset.text()).toBe(true);
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: f.document.id },
      })
    ).ok(),
  ).toBe(true);
  const target = { document: f.document.id, table: f.table.id, definitionRevision: 1 };
  const query = { ...target, filter: [], order: [], offset: 0 };
  const browse = async () => {
    const response = await page.request.post(base + '/maintenance/browse', { data: query });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  await page.goto(`/#/projects/${project.id}/editor`);
  const panel = page.getByRole('region', { name: 'テーブルデータ保守', exact: true });
  await panel.getByRole('button', { name: 'テーブルデータ保守を開く', exact: true }).click();
  await panel.getByRole('button', { name: '保守データを一覧', exact: true }).click();
  await pressKey(panel.getByRole('button', { name: '追加モード', exact: true }), 'Enter');
  await expect(panel.getByRole('group', { name: '新しい行' })).toBeFocused();
  await panel.getByLabel('入力 GROUP_ID', { exact: true }).fill('A');
  await panel.getByLabel('入力 SEQ', { exact: true }).fill('9007199254740993');
  await panel.getByLabel('PRICE をNULLにする').uncheck();
  await panel.getByLabel('入力 PRICE', { exact: true }).fill(price);
  await panel.getByLabel('MEMO をDEFAULTにする').check();
  await panel.getByLabel('OPTIONAL_NOTE をNULLにする').check();
  await chooseFiles(panel.getByLabel('BINARY_NOTE 格納バイトを選択', { exact: true }), {
    name: 'stored-bytes.bin',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from([0, 255]),
  });
  await expect(panel.getByLabel('入力 BINARY_NOTE', { exact: true })).toHaveValue('AP8=');
  await panel.getByRole('textbox', { name: '入力 PICTURE', exact: true }).fill('pixel.png');
  await expect(
    panel.getByRole('img', { name: '入力 PICTUREのプレビュー', exact: true }),
  ).toBeVisible();
  expect((await browse()).rows).toHaveLength(0);
  await panel.getByRole('button', { name: '保守をコミット', exact: true }).click();
  await expect(panel.getByRole('status')).toHaveText('1 件を確定しました。');
  const rows = panel.getByRole('table', { name: '保守データ一覧', exact: true });
  await expect(rows).toContainText(price);
  await expect(rows).toContainText('バイナリあり');
  expect((await browse()).rows[0].values).toMatchObject({
    BINARY_NOTE: 'AP8=',
    PICTURE: 'pixel.png',
    OPTIONAL_NOTE: null,
  });
  await expect(rows).toContainText('初期値');
  await expect(rows).toContainText('9007199254740993');
  await expect(panel.getByRole('button', { name: '保守データを一覧', exact: true })).toBeFocused();
  const where = panel.getByLabel('Select Where（SQL条件）', { exact: true });
  await where.fill('SEQ < 10');
  await panel.getByRole('button', { name: '保守データを一覧', exact: true }).click();
  await expect(rows).not.toContainText('9007199254740993');
  await where.fill('SEQ >= 10');
  await panel.getByLabel('Order By（項目と昇順・降順）').fill('COALESCE(PRICE, 0) DESC, SEQ');
  await panel.getByRole('button', { name: '保守データを一覧', exact: true }).click();
  await expect(rows).toContainText('9007199254740993');
  await expect(rows.getByRole('cell', { name: 'NULL', exact: true })).toBeVisible();
  const download = page.waitForEvent('download');
  await panel.getByRole('button', { name: '絞り込み結果をExcel出力', exact: true }).click();
  expect((await download).suggestedFilename()).toBe('maintenance-list.xlsx');
  await panel.getByRole('button', { name: '行 1 を選択', exact: true }).click();
  await panel.getByRole('button', { name: '編集モード', exact: true }).click();
  await expect(panel.getByLabel('入力 SEQ', { exact: true })).toBeDisabled();
  await panel.getByLabel('入力 PRICE', { exact: true }).fill('1.0100');
  await pressKey(panel.getByRole('button', { name: '保守入力を取消', exact: true }), 'Enter');
  await expect(panel.getByRole('button', { name: '編集モード', exact: true })).toBeFocused();
  await expect(rows).toContainText(price);
  expect((await browse()).history).toHaveLength(1);
  await panel.getByRole('button', { name: '編集モード', exact: true }).click();
  await panel.getByLabel('入力 PRICE', { exact: true }).fill('2.0100');
  const [offer] = (await browse()).rows;
  expect(
    (
      await page.request.post(base + '/maintenance/commit', {
        data: {
          ...target,
          operation: 'update',
          key: offer.key,
          revision: offer.revision,
          values: { PRICE: '3.0100' },
        },
      })
    ).ok(),
  ).toBe(true);
  await panel.getByRole('button', { name: '保守をコミット', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('変更されました');
  await expect(panel.getByLabel('入力 PRICE', { exact: true })).toHaveValue('2.0100');
  await panel.getByRole('button', { name: '保守入力を取消', exact: true }).click();
  await panel.getByRole('button', { name: '保守データを一覧', exact: true }).click();
  await expect(rows).toContainText('3.0100');
  await panel.getByRole('button', { name: '行 1 を選択', exact: true }).click();
  await panel.getByRole('button', { name: '削除モード', exact: true }).click();
  await panel.getByRole('button', { name: '保守をコミット', exact: true }).click();
  await expect(rows).not.toContainText('9007199254740993');
  await panel.getByRole('button', { name: '保守操作ログを表示', exact: true }).click();
  await expect(
    panel.getByRole('list', { name: '保守操作ログ', exact: true }).getByRole('listitem'),
  ).toHaveCount(3);
  await panel.getByText('実行したSQL（値は非表示）', { exact: true }).first().click();
  await expect(panel.locator('code').filter({ hasText: 'DELETE FROM' })).toBeVisible();
  expect((await browse()).rows).toHaveLength(0);
});

test('E20 previews sorted ranges and proposed keys on an imported table, then applies and compacts', async ({
  page,
}) => {
  const xml = importedApplyXml.replace('Type="VARCHAR" Size="16"', 'Type="INTEGER" Size="9"');
  const created = await page.request.post('/api/imports', {
    data: {
      name: 'Maintenance import',
      files: [{ name: 'inventory.xeaf', base64: Buffer.from(xml).toString('base64') }],
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { project } = await created.json();
  const base = `/api/projects/${project.id}`;
  const state = await (await page.request.get(base + '/application')).json();
  const definition: ApplicationDefinition = state.definition;
  const document = definition.documents.find((d) => d.kind === 'runtime')!;
  document.tables
    .find((table) => table.id === 'STOCK')!
    .fields.push({ ...newField('RANK', 'Rank'), type: 'INTEGER', size: 9 });
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: state.revision, definition },
      })
    ).ok(),
  ).toBe(true);
  const revision = state.revision + 1;
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision, documentId: document.id },
      })
    ).ok(),
  ).toBe(true);
  for (const [SKU, QTY] of [
    ['1', '18.90'],
    ['2', '2.10'],
    ['3', '15.00'],
  ]) {
    const response = await page.request.post(base + '/maintenance/commit', {
      data: {
        document: document.id,
        table: 'STOCK',
        definitionRevision: revision,
        operation: 'create',
        values: { SKU, QTY },
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
  await page.goto(`/#/projects/${project.id}/editor`);
  const panel = page.getByRole('region', { name: 'テーブルデータ保守', exact: true });
  await panel.getByRole('button', { name: 'テーブルデータ保守を開く', exact: true }).click();
  await panel.getByRole('button', { name: '保守データを一覧', exact: true }).click();
  await panel.getByRole('combobox', { name: '並べ替え項目', exact: true }).selectOption('QTY');
  await panel.getByLabel('行数', { exact: true }).fill('2');
  const renumberField = panel.getByRole('combobox', { name: '再採番項目', exact: true });
  await renumberField.selectOption('SKU');
  await panel.getByLabel('開始番号', { exact: true }).fill('1');
  const verify = panel.getByRole('button', { name: '選択範囲を確認', exact: true });
  const apply = panel.getByRole('button', { name: '確認した再採番を確定', exact: true });
  const preview = panel.getByRole('table', { name: '選択範囲の確認', exact: true });
  await verify.click();
  await expect(preview).toContainText('既存キーと競合');
  await expect(apply).toBeDisabled();
  await panel.getByLabel('開始番号', { exact: true }).fill('10');
  await verify.click();
  await expect(preview.getByRole('row').nth(1)).toContainText('SKU=2');
  await expect(preview.getByRole('row').nth(1)).toContainText('SKU=10');
  await apply.click();
  await expect(panel.getByRole('status')).toHaveText('2 件を確定しました。');
  const rows = panel.getByRole('table', { name: '保守データ一覧', exact: true });
  await expect(
    rows.getByRole('row').filter({ has: page.getByRole('cell', { name: '10', exact: true }) }),
  ).toContainText('2.10');
  await renumberField.selectOption('RANK');
  await panel.getByLabel('開始番号', { exact: true }).fill('100');
  await verify.click();
  await expect(preview.getByRole('row').nth(1)).toContainText('NULL → 100');
  await apply.click();
  await expect(panel.getByRole('status')).toHaveText('2 件を確定しました。');
  await expect(rows.getByRole('cell', { name: '100', exact: true })).toBeVisible();
  await panel.getByRole('button', { name: '圧縮を確認', exact: true }).click();
  await panel.getByRole('button', { name: '選択表を圧縮', exact: true }).click();
  await expect(panel.getByRole('status')).toContainText('再利用可能ページの増加');
  await expect(
    rows.getByRole('row').filter({ has: page.getByRole('cell', { name: '10', exact: true }) }),
  ).toContainText('2.10');
});
