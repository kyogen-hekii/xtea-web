import { recordSeedHeaders } from './support/record-seed';
import { e2eDataRoot } from './support/data-root';
import { test, expect } from './support/runtime-test';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { newField } from '@xtea/model';
import { openDatabase } from '../../packages/storage/src/sqlite';
import { physicalTable, quoteIdentifier } from '../../packages/storage/src/application-store';
import { recordExecutionFixture } from '../fixtures/record-execution';
import { chooseFiles, reloadSettled, startAndSettle } from './support/settle';

test('BINARY and BLOB file controls store exact bytes and distinguish empty from NULL across recovery', async ({
  page,
}) => {
  const f = recordExecutionFixture('BlobBrowser');
  f.table.fields.push(
    { ...newField('FIXED', '固定バイナリ'), type: 'BINARY', size: 3 },
    { ...newField('BLOBVALUE', '大きいバイナリ'), type: 'BLOB', size: 0 },
  );
  f.form.fields.push(
    { source: f.table.id + '.FIXED', caption: '固定バイナリ', visible: true, options: '' },
    { source: f.table.id + '.BLOBVALUE', caption: '大きいバイナリ', visible: true, options: '' },
  );
  // Each independent invocation needs its own log keys. Retain the fixture's
  // replay and old-value checks, but never mutate its log behind the Session.
  for (const script of f.table.scripts)
    script.text = script.text.replace(
      /addValue\('ID','(READ|AFTER)'\)/g,
      "addValue('ID','$1-'+instance.parmMap.get('BLOB_RUN'))",
    );
  f.root.scripts[0]!.text = `var serial=Number(session.getAttribute('blobRun')||0)+1;
    session.setAttribute('blobRun',serial);instance.parmMap.put('BLOB_RUN',serial);
    instance.parmMap.put('ID','A');instance.parmMap.put('INSTANCE_MODE','EDIT');instance.callFunction('${f.form.id}');`;
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Blob browser' } })
  ).json();
  const base = '/api/projects/' + project.id;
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
  expect(
    (
      await page.request.post(base + '/execute/' + f.form.id + '/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 1,
          values: { ID: 'A', TITLE: 'before', LOCKED: '', STATE: '', EXACT: null },
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: f.form.name, exact: true });
  const fixed = dialog.getByLabel('固定バイナリを選択', { exact: true });
  const blob = dialog.getByLabel('大きいバイナリを選択', { exact: true });
  await chooseFiles(fixed, {
    name: 'one.bin',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from([0, 255, 128]),
  });
  await expect(fixed).toBeEnabled();
  await chooseFiles(blob, {
    name: 'empty.bin',
    mimeType: 'application/octet-stream',
    buffer: Buffer.alloc(0),
  });
  await expect(blob).toBeEnabled();
  await dialog.getByRole('button', { name: '入力を確認', exact: true }).click();
  await expect(dialog.getByRole('status').filter({ hasText: 'まだ保存' })).toBeVisible();
  await reloadSettled(page);
  await expect(dialog.getByLabel('大きいバイナリの状態', { exact: true })).toHaveText('設定済み');
  const downloading = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '固定バイナリをダウンロード', exact: true }).click();
  expect(readFileSync((await (await downloading).path())!)).toEqual(Buffer.from([0, 255, 128]));
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
  try {
    const name = quoteIdentifier(physicalTable(db, f.document.id, f.table.id));
    const row = db.prepare('SELECT FIXED,BLOBVALUE,typeof(BLOBVALUE) AS KIND FROM ' + name).get()!;
    expect(row.FIXED).toEqual(new Uint8Array([0, 255, 128]));
    expect(row.BLOBVALUE).toEqual(new Uint8Array());
    expect(row.KIND).toBe('blob');
  } finally {
    db.close();
  }
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  for (const caption of ['固定バイナリ', '大きいバイナリ'])
    await dialog.getByRole('button', { name: caption + 'を消去', exact: true }).click();
  await dialog.getByRole('button', { name: '入力を確認', exact: true }).click();
  await reloadSettled(page);
  for (const caption of ['固定バイナリ', '大きいバイナリ'])
    await expect(dialog.getByLabel(caption + 'の状態', { exact: true })).toHaveText('未設定');
  await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  for (const caption of ['固定バイナリ', '大きいバイナリ']) {
    await expect(dialog.getByLabel(caption + 'の状態', { exact: true })).toHaveText('設定済み');
    await dialog.getByRole('button', { name: caption + 'を消去', exact: true }).click();
  }
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const cleared = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
  try {
    const name = quoteIdentifier(physicalTable(cleared, f.document.id, f.table.id));
    expect(cleared.prepare('SELECT FIXED,BLOBVALUE FROM ' + name).get()).toMatchObject({
      FIXED: null,
      BLOBVALUE: null,
    });
  } finally {
    cleared.close();
  }
});
