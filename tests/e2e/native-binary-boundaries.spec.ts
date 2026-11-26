import { recordSeedHeaders } from './support/record-seed';
import { test, expect } from './support/runtime-test';
import { businessSnapshot } from './support/business-snapshot';
import { readFileSync } from 'node:fs';
import {
  newDocument,
  newTable,
  newField,
  newFunction,
  type ApplicationDefinition,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { chooseFiles, reloadSettled, settled } from './support/settle';

for (const imported of [false, true])
  for (const type of ['BYTEA', 'BLOB']) {
    test(`${imported ? 'imported' : 'Web'} ${type} maximum file download is exact; NULL/empty and oversize refusal preserve committed history`, async ({
      page,
    }) => {
      test.setTimeout(90_000);
      const document = newDocument('runtime', 'FILEBOUNDARY', 'File boundary');
      const table = newTable('FILES', 'Files');
      table.fields = [
        { ...newField('ID', '番号'), type: 'INTEGER', size: 10, nullable: false },
        {
          ...newField('DATA', '添付'),
          type,
          size: 0,
          attributes: type === 'BYTEA' ? { ByteaTypeField: 'EXT' } : {},
        },
        { ...newField('EXT', '拡張子'), type: 'VARCHAR', size: 20 },
      ];
      table.keys = [{ type: 'PK', fields: ['ID'] }];
      const edit = newFunction('EDIT', table, 'XF200');
      edit.name = '添付の境界';
      const root = newFunction('OPEN', table, 'XF000');
      root.table = '';
      root.scripts = [
        {
          id: 'open',
          name: 'open',
          event: 'execute',
          phase: '',
          attributes: {},
          text: "instance.parmMap.put('ID','1');instance.parmMap.put('INSTANCE_MODE','EDIT');instance.callFunction('EDIT');",
        },
      ];
      document.tables = [table];
      document.functions = [root, edit];
      let definition: ApplicationDefinition = {
        formatVersion: 2,
        documents: [document],
        mappings: [],
      };
      if (imported) {
        const { bundle, sources } = importLegacyFiles({
          name: 'Imported bytes',
          files: [
            {
              name: 'bytes.xeaf',
              base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
            },
          ],
        });
        definition = applicationFromLegacy(
          bundle,
          Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
        );
      }
      const active = definition.documents[0]!;
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: 'Binary path maximum' } })
      ).json();
      const base = '/api/projects/' + project.id;
      expect(
        (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
      ).toBe(true);
      expect(
        (
          await page.request.post(base + '/application/apply', {
            data: { revision: 1, documentId: active.id },
          })
        ).ok(),
      ).toBe(true);
      expect(
        (
          await page.request.post(base + '/execute/EDIT/records', {
            headers: recordSeedHeaders(),
            data: { definitionRevision: 1, values: { ID: '1', DATA: null, EXT: null } },
          })
        ).ok(),
      ).toBe(true);
      const snapshot = () => businessSnapshot(project.id, active.id, ['FILES']);
      await page.goto('/#/projects/' + project.id + '/run');
      await page.getByRole('button', { name: '処理を開始', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: edit.name, exact: true });
      await expect(dialog.getByLabel('添付の状態', { exact: true })).toHaveText('未設定');
      const input = dialog.getByLabel('添付を選択', { exact: true });
      const file = (buffer: Buffer) => ({
        name: 'boundary.bin',
        mimeType: 'application/octet-stream',
        buffer,
      });
      await chooseFiles(input, file(Buffer.alloc(0)));
      await expect(dialog.getByLabel('添付の状態', { exact: true })).toHaveText('設定済み');
      const emptyDownload = page.waitForEvent('download');
      await dialog.getByRole('button', { name: '添付をダウンロード', exact: true }).click();
      expect(readFileSync((await (await emptyDownload).path())!)).toEqual(Buffer.alloc(0));
      const bytes = Buffer.alloc(type === 'BYTEA' ? 562_500 : 750_000);
      for (let i = 0; i < bytes.length; i++) bytes[i] = i % 256;
      await chooseFiles(input, file(bytes));
      await expect(input).toBeEnabled();
      const beforeSave = snapshot();
      await chooseFiles(input, file(Buffer.concat([bytes, Buffer.from([0])])));
      await expect(dialog.getByRole('alert').filter({ hasText: 'ファイルサイズ' })).toBeVisible();
      await settled(page);
      expect(snapshot()).toEqual(beforeSave);
      // Refusal keeps the previous complete selected file, not a partial/cleared value.
      const download = page.waitForEvent('download');
      await dialog.getByRole('button', { name: '添付をダウンロード', exact: true }).click();
      expect(readFileSync((await (await download).path())!)).toEqual(bytes);
      await dialog.getByRole('button', { name: '保存する', exact: true }).click();
      await settled(page);
      await expect(dialog).toHaveCount(0);
      const rowResponse = await page.request.post(base + '/execute/EDIT/record', {
        data: { ID: '1' },
      });
      expect(rowResponse.ok(), await rowResponse.text()).toBe(true);
      const row = await rowResponse.json();
      const encoded = (
        type === 'BYTEA' ? Buffer.from(bytes.toString('base64'), 'ascii') : bytes
      ).toString('base64');
      expect(row.values['FILES.DATA']).toBe(encoded);
      const beforeRefusal = snapshot();
      const oversized = await page.request.put(base + '/execute/EDIT/records', {
        data: {
          definitionRevision: 1,
          key: row.key,
          revision: row.revision,
          values: { DATA: encoded + 'AAAA' },
        },
      });
      expect(oversized.status()).toBe(422);
      expect(snapshot()).toEqual(beforeRefusal);
      await page.getByRole('button', { name: '処理を開始', exact: true }).click();
      await settled(page);
      await expect(dialog.getByLabel('添付の状態', { exact: true })).toHaveText('設定済み');
      await reloadSettled(page);
      const reloadedDownload = page.waitForEvent('download');
      await dialog.getByRole('button', { name: '添付をダウンロード', exact: true }).click();
      expect(readFileSync((await (await reloadedDownload).path())!)).toEqual(bytes);
      await dialog.getByRole('button', { name: '添付を消去', exact: true }).click();
      await expect(dialog.getByLabel('添付の状態', { exact: true })).toHaveText('未設定');
      await dialog.getByRole('button', { name: '保存する', exact: true }).click();
      await settled(page);
      await expect(dialog).toHaveCount(0);
      const cleared = await page.request.post(base + '/execute/EDIT/record', { data: { ID: '1' } });
      expect((await cleared.json()).values['FILES.DATA']).toBeNull();
    });
  }
