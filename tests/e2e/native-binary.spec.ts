import { recordSeedHeaders } from './support/record-seed';
import { test, expect } from './support/runtime-test';
import { readFileSync } from 'node:fs';
import { newField, type ApplicationDefinition } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { recordExecutionFixture } from '../fixtures/record-execution';
import { chooseFiles, reloadSettled, startAndSettle } from './support/settle';

for (const imported of [false, true])
  test(`${imported ? 'imported' : 'Web'} BYTEA file controls retain hidden companion, bytes and retry across browser restoration`, async ({
    page,
  }) => {
    const f = recordExecutionFixture(imported ? 'NativeBinaryBrowser' : 'OtherBinaryBrowser');
    f.table.fields.push(
      {
        ...newField('PAYLOAD', '添付'),
        type: 'BYTEA',
        size: 0,
        attributes: { ByteaTypeField: 'EXTENSION' },
      },
      { ...newField('EXTENSION', '拡張子'), type: 'VARCHAR', size: 20 },
    );
    f.form.fields.push({
      source: f.table.id + '.PAYLOAD',
      caption: '添付',
      visible: true,
      options: '',
    });
    f.table.scripts = [
      {
        id: 'reject',
        name: 'reject',
        event: 'BU',
        phase: 'AR()',
        attributes: {},
        text: `if(${f.table.id}_TITLE.value==='reject') ${f.table.id}_TITLE.setError('retry binary');`,
      },
    ];
    f.root.scripts[0]!.text = `instance.parmMap.put('ID','A');instance.parmMap.put('INSTANCE_MODE','EDIT');instance.callFunction('${f.form.id}');`;
    let definition: ApplicationDefinition = f.definition;
    if (imported) {
      const xml = exportRuntimeFunctionsXml(f.document);
      const { bundle, sources } = importLegacyFiles({
        name: 'Binary',
        files: [{ name: 'binary.xeaf', base64: Buffer.from(xml).toString('base64') }],
      });
      definition = applicationFromLegacy(
        bundle,
        Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
      );
    }
    const document = definition.documents[0]!;
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'Native byte fields' } })
    ).json();
    const base = '/api/projects/' + project.id;
    const saved = await page.request.put(base + '/application', {
      data: { revision: 0, definition },
    });
    expect(saved.ok(), await saved.text()).toBe(true);
    const applied = await page.request.post(base + '/application/apply', {
      data: { revision: 1, documentId: document.id },
    });
    expect(applied.ok(), await applied.text()).toBe(true);
    const seed = await page.request.post(base + '/execute/' + f.form.id + '/records', {
      headers: recordSeedHeaders(),
      data: {
        definitionRevision: 1,
        values: { ID: 'A', TITLE: 'before', LOCKED: '', STATE: '', EXACT: null },
      },
    });
    expect(seed.ok(), await seed.text()).toBe(true);
    await page.goto('/#/projects/' + project.id + '/run');
    await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
    const dialog = page.getByRole('dialog', { name: f.form.name, exact: true });
    await expect(dialog.getByLabel('添付の状態', { exact: true })).toHaveText('未設定');
    await chooseFiles(dialog.getByLabel('添付を選択', { exact: true }), {
      name: 'missing-extension',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from([9]),
    });
    await expect(dialog.getByRole('alert')).toContainText('拡張子');
    const bytes = imported ? Buffer.alloc(0) : Buffer.from([0, 255, 128, 42]);
    await chooseFiles(dialog.getByLabel('添付を選択', { exact: true }), {
      name: 'payload.bin',
      mimeType: 'application/octet-stream',
      buffer: bytes,
    });
    await expect(dialog.getByLabel('添付の状態', { exact: true })).toHaveText('設定済み');
    await dialog.getByLabel('件名', { exact: true }).fill('reject');
    await dialog.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(dialog.getByRole('alert').first()).toContainText('retry binary');
    await reloadSettled(page);
    await expect(dialog.getByLabel('添付の状態', { exact: true })).toHaveText('設定済み');
    const downloading = page.waitForEvent('download');
    await dialog.getByRole('button', { name: '添付をダウンロード', exact: true }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe('attachment.bin');
    expect(readFileSync((await download.path())!)).toEqual(bytes);
    await dialog.getByLabel('件名', { exact: true }).fill('accepted');
    await dialog.getByRole('button', { name: '入力を確認', exact: true }).click();
    await expect(dialog.getByRole('status')).toContainText('まだ保存');
    await reloadSettled(page);
    await dialog.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const record = await page.request.post(base + '/execute/' + f.form.id + '/record', {
      data: { ID: 'A' },
    });
    expect(record.ok(), await record.text()).toBe(true);
    const values = (await record.json()).values;
    expect(values[f.table.id + '.PAYLOAD']).toBe(
      Buffer.from(bytes.toString('base64')).toString('base64'),
    );
    expect(values[f.table.id + '.EXTENSION']).toBe('bin');
    // Clear is retained across recovery, but cancellation must not persist it.
    await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
    await dialog.getByRole('button', { name: '添付を消去', exact: true }).click();
    await dialog.getByRole('button', { name: '入力を確認', exact: true }).click();
    await reloadSettled(page);
    await expect(dialog.getByLabel('添付の状態', { exact: true })).toHaveText('未設定');
    await expect(
      dialog.getByRole('button', { name: '添付をダウンロード', exact: true }),
    ).toBeDisabled();
    await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const read = async () =>
      (
        await (
          await page.request.post(base + '/execute/' + f.form.id + '/record', { data: { ID: 'A' } })
        ).json()
      ).values;
    expect((await read())[f.table.id + '.PAYLOAD']).toBe(values[f.table.id + '.PAYLOAD']);
    expect((await read())[f.table.id + '.EXTENSION']).toBe('bin');
    await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
    await dialog.getByRole('button', { name: '添付を消去', exact: true }).click();
    await dialog.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const cleared = await read();
    expect(cleared[f.table.id + '.PAYLOAD']).toBeNull();
    expect(cleared[f.table.id + '.EXTENSION']).toBe('');
  });
