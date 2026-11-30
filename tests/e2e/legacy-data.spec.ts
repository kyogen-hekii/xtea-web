import { expect, test } from './support/owner-test';
import { readFile } from 'node:fs/promises';
import { dataFixture, definitionInput } from '../fixtures/legacy/data';
import { chooseFiles, reloadSettled } from './support/settle';

test('imports business data, searches it, inspects nulls, downloads the source and reopens on mobile', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const response = await page.request.post('/api/imports', { data: definitionInput });
  expect(response.status()).toBe(201);
  const { project } = await response.json();
  await page.goto('/#/projects/' + project.id + '/migration');
  await page.getByRole('button', { name: '業務データ', exact: true }).click();
  await expect(page.getByRole('heading', { name: '定義に、実際のデータをつなげる' })).toBeVisible();
  await page.getByRole('button', { name: '移行用JSONを選ぶ' }).click();
  await chooseFiles(page.getByLabel('移行用JSON', { exact: true }), {
    name: 'bad.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{'),
  });
  await page.getByRole('button', { name: '取り込んで照合する' }).click();
  await expect(page.getByRole('alert')).toContainText('JSONファイル');
  const mapped = dataFixture();
  mapped.tables[0]!.name = 'SOURCE_DEPARTMENT';
  mapped.tables[0]!.columns[0]!.name = 'SOURCE_KEY';
  mapped.tables[0]!.primaryKey = ['SOURCE_KEY'];
  mapped.bindings = [
    {
      physicalTable: 'SOURCE_DEPARTMENT',
      table: 'AT010',
      columns: [{ physical: 'SOURCE_KEY', field: 'CDBUMON' }],
    },
  ];
  const bytes = Buffer.from(JSON.stringify(mapped));
  await chooseFiles(page.getByLabel('移行用JSON', { exact: true }), {
    name: 'department.json',
    mimeType: 'application/json',
    buffer: bytes,
  });
  await page.getByRole('button', { name: '取り込んで照合する' }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await expect(page.getByText('移行時の件数・主キー・全項目の値を照合済み')).toBeVisible();
  const region = page.getByRole('region', { name: '部門のデータ一覧', exact: true });
  await expect(region.getByRole('cell', { name: '総務部', exact: true })).toBeVisible();
  await expect(region.getByRole('cell', { name: 'NULL', exact: true })).toBeVisible();
  await expect(region.getByRole('cell', { name: '空文字', exact: true })).toBeVisible();
  await page.getByLabel('業務データを検索').fill('営業');
  await expect(region.getByRole('cell', { name: '総務部', exact: true })).not.toBeVisible();
  await expect(region.getByRole('cell', { name: '営業部', exact: true })).toBeVisible();
  await page.getByLabel('元の値を表示').check();
  await expect(region.getByRole('cell', { name: '"00002"', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '従業員 AT020 1 件', exact: true }).click();
  await expect(
    page
      .getByRole('region', { name: '従業員のデータ一覧' })
      .getByRole('cell', { name: '"2024-02-29"', exact: true }),
  ).toBeVisible();
  await page.getByText('移行結果・元のデータを確認', { exact: true }).click();
  await expect(page.getByText(/計算用の仮想項目 DTLASTNENGETSU/)).toBeVisible();
  await expect(page.getByRole('list', { name: '転送元の物理名と定義ID' })).toContainText(
    'SOURCE_DEPARTMENT',
  );
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: '移行用JSONをダウンロード' }).click();
  const original = await download;
  expect(original.suggestedFilename()).toBe('xtea-data.json');
  expect(await readFile((await original.path())!)).toEqual(bytes);
  await reloadSettled(page);
  await page.getByRole('button', { name: '業務データ', exact: true }).click();
  await expect(region.getByRole('cell', { name: '総務部', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: '従業員所属部門 AT021 1 件', exact: true }).click();
  await expect(
    page
      .getByRole('region', { name: '従業員所属部門のデータ一覧' })
      .getByRole('cell', { name: '202601', exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
  await page.getByRole('link', { name: 'アプリを実行', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: '有効な実行定義がありません', exact: true }),
  ).toBeVisible();
});

test('typed raw display, Unicode and business datetime survive reload; more than 1000 migrated rows remain searchable and export completely', async ({
  page,
}) => {
  const response = await page.request.post('/api/imports', { data: definitionInput });
  expect(response.status()).toBe(201);
  const { project } = await response.json();
  const data = dataFixture();
  const table = data.tables[0]!;
  table.columns.push(
    { name: 'EXACT', type: 'DECIMAL', size: 31, scale: 20, nullable: false },
    { name: 'BUSINESS_TIME', type: 'TIMESTAMP', size: 29, scale: 9, nullable: false },
    { name: 'TEXT_LOB', type: 'CLOB', size: 1000, scale: 0, nullable: true },
    { name: 'BINARY_LOB', type: 'BLOB', size: 100, scale: 0, nullable: true },
    { name: 'SINGLE_VALUE', type: 'REAL', size: 7, scale: 0, nullable: true },
  );
  table.rows = Array.from({ length: 1001 }, (_, i) => [
    String(i + 1).padStart(5, '0'),
    ('部門' + i).padEnd(30),
    '00001',
    '0',
    i === 1000 ? '最終e\u0301\u{2000b}\u{1f642}\r\n次行' : null,
    '-0.00000000000000000000',
    '2024-03-10 02:30:00.123456789',
    i === 1000 ? 'CLOB 宝物' : null,
    i === 1000 ? 'AP8=' : null,
    i === 1000 ? '0.1' : null,
  ]);
  data.assets = [
    {
      path: 'legacy/asset.bin',
      name: 'asset.bin',
      kind: 'attachment',
      mime: 'application/octet-stream',
      metadata: {},
      base64: 'AP8=',
    },
  ];
  const bytes = Buffer.from(JSON.stringify(data));
  await page.goto('/#/projects/' + project.id + '/migration');
  await page.getByRole('button', { name: '業務データ', exact: true }).click();
  await page.getByRole('button', { name: '移行用JSONを選ぶ' }).click();
  await chooseFiles(page.getByLabel('移行用JSON', { exact: true }), {
    name: 'types.json',
    mimeType: 'application/json',
    buffer: bytes,
  });
  await page.getByRole('button', { name: '取り込んで照合する' }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await expect(page.getByText('1–50 / 1001 件', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '次へ', exact: true }).click();
  await expect(page.getByText('51–100 / 1001 件', { exact: true })).toBeVisible();
  await page.getByLabel('業務データを検索').fill('最終');
  const region = page.getByRole('region', { name: '部門のデータ一覧', exact: true });
  await expect(region.getByRole('cell', { name: '01001', exact: true })).toBeVisible();
  await page.getByLabel('元の値を表示').check();
  await expect(
    region.getByRole('cell', { name: JSON.stringify(table.rows[1000]![4]), exact: true }),
  ).toBeVisible();
  await expect(
    region.getByRole('cell', { name: '"-0.00000000000000000000"', exact: true }),
  ).toBeVisible();
  await expect(
    region.getByRole('cell', { name: '"2024-03-10 02:30:00.123456789"', exact: true }),
  ).toBeVisible();
  await expect(
    region.getByRole('cell', { name: JSON.stringify(String(Math.fround(0.1))), exact: true }),
  ).toBeVisible();
  await reloadSettled(page);
  await page.getByRole('button', { name: '業務データ', exact: true }).click();
  await page.getByLabel('業務データを検索').fill('最終');
  await expect(region.getByRole('cell', { name: '01001', exact: true })).toBeVisible();
  await page.getByText('移行結果・元のデータを確認', { exact: true }).click();
  await expect(page.getByRole('list', { name: '移行した添付ファイル' })).toContainText(
    'legacy/asset.bin（2 バイト）',
  );
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: '移行用JSONをダウンロード' }).click();
  expect(await readFile((await (await download).path())!)).toEqual(bytes);
});
