import { e2eDataRoot } from './support/data-root';
import { expect, test } from './support/owner-test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { assetFontFixture } from '../fixtures/project-assets';
import { chooseFiles, reloadSettled } from './support/settle';

test('file copy-back replaces bytes without renaming the asset or invalidating its reference', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Asset copy-back' } })
  ).json();
  const base = `/api/projects/${project.id}/assets`;
  const asset = {
    path: 'files/data.bin',
    name: 'data.bin',
    kind: 'attachment',
    mime: 'application/octet-stream',
    metadata: { Legacy: 'keep' },
    base64: 'AA==',
  };
  expect((await page.request.put(base, { data: { revision: 0, asset } })).ok()).toBe(true);
  await page.goto(`/#/projects/${project.id}`);
  await page.getByText('プロジェクトのファイル（画像・フォント・添付）', { exact: true }).click();
  const start = page.getByRole('button', { name: '編集済みの内容を戻す', exact: true });
  await start.click();
  const choose = () =>
    chooseFiles(page.getByLabel('編集済みファイル', { exact: true }), {
      name: 'desktop-copy.bin',
      mimeType: asset.mime,
      buffer: Buffer.from([0, 255]),
    });
  await choose();
  await page.getByRole('button', { name: '内容の置換を取消', exact: true }).click();
  expect((await (await page.request.get(base)).json()).revision).toBe(1);
  await start.click();
  await choose();
  await page.getByRole('button', { name: '内容の置換を確定', exact: true }).click();
  await expect(page.getByLabel('編集済みファイル', { exact: true })).toHaveCount(0);
  const inventory = await (await page.request.get(base)).json();
  expect(inventory.assets).toEqual([
    expect.objectContaining({
      path: asset.path,
      name: asset.name,
      metadata: asset.metadata,
      size: 2,
    }),
  ]);
  expect(
    await (
      await page.request.get(`${base}/download?path=${encodeURIComponent(asset.path)}`)
    ).body(),
  ).toEqual(Buffer.from([0, 255]));
});

test('project assets manage image/font/attachment bytes, inspect references, survive reload and portable import at narrow width', async ({
  page,
}) => {
  const create = async (name: string) =>
    (await (await page.request.post('/api/projects', { data: { name } })).json()).project
      .id as string;
  const first = await create('Portable assets'),
    second = await create('Portable target');
  const image = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==',
    'base64',
  );
  const font = assetFontFixture;
  const attachment = Buffer.from([0, 255, 1, 13, 10, 128]);
  await page.setViewportSize({ width: 390, height: 740 });
  await page.goto(`/#/projects/${first}`);
  await page.getByText('プロジェクトのファイル（画像・フォント・添付）', { exact: true }).click();
  await expect(page.getByRole('button', { name: 'ファイルを保存', exact: true })).toBeDisabled();
  const upload = async (
    path: string,
    name: string,
    mimeType: string,
    buffer: Buffer,
    kind: string,
  ) => {
    await page.getByLabel('ファイル相対パス', { exact: true }).fill(path);
    await page.getByLabel('ファイル種別', { exact: true }).selectOption(kind);
    await chooseFiles(page.getByLabel('プロジェクトファイル', { exact: true }), {
      name,
      mimeType,
      buffer,
    });
    await page.getByRole('button', { name: 'ファイルを保存', exact: true }).click();
    await expect(
      page.getByLabel('プロジェクトファイル一覧').getByText(path, { exact: true }),
    ).toBeVisible();
  };
  await page.getByLabel('ファイルメタデータ JSON').fill('{"Native":{"unknown":[1,"保持"]}}');
  await upload('images/pixel.png', 'pixel.png', 'image/png', image, 'image');
  await upload('fonts/body.ttf', 'body.ttf', 'font/ttf', font, 'font');
  await upload('files/data.bin', 'data.bin', 'application/octet-stream', attachment, 'attachment');
  const inventory = page.getByLabel('プロジェクトファイル一覧');
  const row = inventory.getByRole('listitem').filter({ hasText: 'files/data.bin' });
  await row.getByRole('button', { name: '属性を編集', exact: true }).click();
  await page
    .getByLabel('ファイルメタデータ JSON')
    .fill('{"Native":{"unknown":[1,"保持"]},"Future":"edited"}');
  await page.getByRole('button', { name: 'メタデータを保存', exact: true }).click();
  const downloaded = page.waitForEvent('download');
  await row.getByRole('link', { name: 'ダウンロード' }).click();
  expect(await readFile((await (await downloaded).path())!)).toEqual(attachment);
  await page.getByLabel('画像フォルダ（検査用）').fill('<CURRENT>\\images');
  await page.getByLabel('参照パス', { exact: true }).fill('pixel.png');
  await page.getByRole('button', { name: '参照を検査', exact: true }).click();
  await expect(page.locator('.project-assets output')).toContainText('resolved');
  await page.getByLabel('参照パス', { exact: true }).fill('../private.png');
  await page.getByRole('button', { name: '参照を検査', exact: true }).click();
  await expect(page.locator('.project-assets output')).toContainText('blocked');
  await page.getByLabel('参照パス', { exact: true }).fill('missing.png');
  await page.getByRole('button', { name: '参照を検査', exact: true }).click();
  await expect(page.locator('.project-assets output')).toContainText('missing');
  // Another client edits assets: this browser cannot silently overwrite its stale snapshot.
  const state = await (await page.request.get(`/api/projects/${first}/assets`)).json();
  await page.request.patch(`/api/projects/${first}/assets`, {
    data: { revision: state.revision, path: 'files/data.bin', metadata: { OtherClient: true } },
  });
  await page.getByRole('button', { name: 'メタデータを保存', exact: true }).click();
  await expect(page.getByText(/ファイルが別の画面で変更/)).toBeVisible();
  await page.getByRole('button', { name: 'ファイルを再読込', exact: true }).click();
  // Invalid image is rejected and leaves the three existing assets untouched.
  await page.getByLabel('ファイル相対パス', { exact: true }).fill('images/invalid.png');
  await page.getByLabel('ファイル種別', { exact: true }).selectOption('image');
  await chooseFiles(page.getByLabel('プロジェクトファイル', { exact: true }), {
    name: 'invalid.png',
    mimeType: 'image/png',
    buffer: Buffer.from('not a png'),
  });
  await page.getByRole('button', { name: 'ファイルを保存', exact: true }).click();
  await expect(page.getByText(/画像形式はPNG/)).toBeVisible();
  await expect(inventory.getByRole('listitem')).toHaveCount(3);
  await reloadSettled(page);
  await page.getByText('プロジェクトのファイル（画像・フォント・添付）', { exact: true }).click();
  await expect(inventory.getByRole('listitem')).toHaveCount(3);
  const portableDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: '定義・ファイルを書き出す' }).click();
  const exported = await readFile((await (await portableDownload).path())!);
  const bundle = JSON.parse(exported.toString());
  expect(bundle.assets.map((a: { path: string }) => a.path)).toEqual([
    'files/data.bin',
    'fonts/body.ttf',
    'images/pixel.png',
  ]);
  expect(Buffer.from(bundle.assets[2].base64, 'base64')).toEqual(image);
  expect(Buffer.from(bundle.assets[1].base64, 'base64')).toEqual(font);
  await page.goto(`/#/projects/${second}`);
  await page.getByText('プロジェクトのファイル（画像・フォント・添付）', { exact: true }).click();
  await expect(page.getByLabel('可搬パッケージを取り込む')).toBeEnabled();
  const transferStarted = page.waitForResponse(
    (response) =>
      response.url().endsWith('/assets/portable/transfers') &&
      response.request().method() === 'POST',
  );
  page.once('dialog', (dialog) => dialog.accept());
  // The import handler reloads after finish; API persistence can be observed
  // before that navigation. Await it before requesting another explicit reload.
  const importedReload = page.waitForEvent('load');
  await chooseFiles(page.getByLabel('可搬パッケージを取り込む'), {
    name: 'project-assets.json',
    mimeType: 'application/json',
    buffer: exported,
  });
  expect((await transferStarted).status()).toBe(201);
  await expect
    .poll(
      async () =>
        (await (await page.request.get(`/api/projects/${second}/assets`)).json()).assets.length,
    )
    .toBe(3);
  await expect
    .poll(async () => (await page.request.get(`/api/projects/${second}/assets/portable`)).json())
    .toEqual(bundle);
  await importedReload;
  await reloadSettled(page);
  await page.getByText('プロジェクトのファイル（画像・フォント・添付）', { exact: true }).click();
  await expect(inventory.getByRole('listitem')).toHaveCount(3);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});

test('migrated legacy identity supports browser metadata, download, portable restore and deletion (RV-I07-05)', async ({
  page,
}) => {
  const create = async (name: string) =>
    (await (await page.request.post('/api/projects', { data: { name } })).json()).project
      .id as string;
  const source = await create('Legacy identity'),
    target = await create('Legacy identity copy');
  const bytes = Buffer.from('<b>legacy con.html</b>');
  const db = new DatabaseSync(resolve(e2eDataRoot(), source, 'data.sqlite3'));
  db.exec(
    'CREATE TABLE xtea_content (path TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes BLOB NOT NULL) STRICT',
  );
  db.prepare('INSERT INTO xtea_content VALUES(?,?,?)').run('con.html', 'text/html', bytes);
  db.close();
  await page.setViewportSize({ width: 390, height: 740 });
  await page.goto(`/#/projects/${source}`);
  await page.getByText('プロジェクトのファイル（画像・フォント・添付）', { exact: true }).click();
  const inventory = page.getByLabel('プロジェクトファイル一覧');
  const row = inventory
    .getByRole('listitem')
    .filter({ has: page.getByText('con.html', { exact: true }) });
  await row.getByRole('button', { name: '属性を編集', exact: true }).click();
  await page.getByLabel('ファイルメタデータ JSON').fill('{"Native":{"unknown":"保持"}}');
  await page.getByRole('button', { name: 'メタデータを保存', exact: true }).click();
  await expect
    .poll(
      async () =>
        (await (await page.request.get(`/api/projects/${source}/assets`)).json()).revision,
    )
    .toBe(1);
  const downloaded = page.waitForEvent('download');
  await row.getByRole('link', { name: 'ダウンロード' }).click();
  expect(await readFile((await (await downloaded).path())!)).toEqual(bytes);
  await page.getByLabel('ファイル相対パス', { exact: true }).fill('other.txt');
  await page.getByLabel('ファイル種別', { exact: true }).selectOption('attachment');
  await chooseFiles(page.getByLabel('プロジェクトファイル', { exact: true }), {
    name: 'other.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('other'),
  });
  await page.getByRole('button', { name: 'ファイルを保存', exact: true }).click();
  await expect(inventory.getByRole('listitem')).toHaveCount(2);
  const exporting = page.waitForEvent('download');
  await page.getByRole('button', { name: '定義・ファイルを書き出す' }).click();
  const exported = await readFile((await (await exporting).path())!);
  const bundle = JSON.parse(exported.toString());
  expect(bundle.assets[0]).toMatchObject({
    path: 'con.html',
    base64: bytes.toString('base64'),
    metadata: { Native: { unknown: '保持' } },
  });
  page.once('dialog', (dialog) => dialog.accept());
  await row.getByRole('button', { name: '削除', exact: true }).click();
  await expect(inventory.getByRole('listitem')).toHaveCount(1);
  await page.goto(`/#/projects/${target}`);
  await page.getByText('プロジェクトのファイル（画像・フォント・添付）', { exact: true }).click();
  page.once('dialog', (dialog) => dialog.accept());
  await chooseFiles(page.getByLabel('可搬パッケージを取り込む'), {
    name: 'legacy.json',
    mimeType: 'application/json',
    buffer: exported,
  });
  await expect
    .poll(async () => (await page.request.get(`/api/projects/${target}/assets/portable`)).json())
    .toEqual(bundle);
  // Import reloads the page. Open the panel after its completed navigation.
  await expect(page.getByLabel('可搬パッケージを取り込む')).toBeHidden();
  await page.getByText('プロジェクトのファイル（画像・フォント・添付）', { exact: true }).click();
  await expect(inventory.getByRole('listitem')).toHaveCount(2);
  page.once('dialog', (dialog) => dialog.accept());
  await row.getByRole('button', { name: '削除', exact: true }).click();
  await expect(inventory.getByRole('listitem')).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});

test('over-quota restored assets expose recovery policy and can be progressively deleted in the UI (RV-I07-01)', async ({
  page,
}) => {
  const project = (
    await (
      await page.request.post('/api/projects', { data: { name: 'Legacy quota recovery' } })
    ).json()
  ).project.id;
  const bundle = await (await page.request.get(`/api/projects/${project}/assets/portable`)).json();
  bundle.assets = Array.from({ length: 102 }, (_, i) => ({
    path: `file${i}.html`,
    name: `file${i}.html`,
    kind: 'attachment',
    mime: 'text/html',
    metadata: {},
    base64: Buffer.from(`<b>${i}</b>`).toString('base64'),
  }));
  expect(
    (
      await page.request.put(`/api/projects/${project}/assets/portable`, {
        data: { revision: 0, definitionRevision: 0, bundle },
      })
    ).status(),
  ).toBe(200);
  await page.setViewportSize({ width: 390, height: 740 });
  await page.goto(`/#/projects/${project}`);
  await page.getByText('プロジェクトのファイル（画像・フォント・添付）', { exact: true }).click();
  await expect(
    page.getByText(/旧データまたは復元データが通常の個数・容量制限を超えています/),
  ).toBeVisible();
  const inventory = page.getByLabel('プロジェクトファイル一覧');
  await expect(inventory.getByRole('listitem')).toHaveCount(102);
  page.once('dialog', (dialog) => dialog.accept());
  await inventory
    .getByRole('listitem')
    .filter({ has: page.getByText('file0.html', { exact: true }) })
    .getByRole('button', { name: '削除', exact: true })
    .click();
  await expect(inventory.getByRole('listitem')).toHaveCount(101);
  expect(await (await page.request.get(`/api/projects/${project}/assets`)).json()).toMatchObject({
    revision: 2,
    overQuota: true,
  });
});
