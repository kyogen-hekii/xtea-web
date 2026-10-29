import { e2eDataRoot } from './support/data-root';
import { test, expect } from './support/runtime-test';
import { join } from 'node:path';
import { newField, type ApplicationDefinition } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { batchGroupingFixture } from '../fixtures/batch-grouping';
import { openDatabase } from '../../packages/storage/src/sqlite';
import { physicalTable, quoteIdentifier } from '../../packages/storage/src/application-store';
import { chooseFiles, reloadSettled, settled } from './support/settle';

for (const imported of [false, true])
  test(`${imported ? 'imported' : 'Web'} XF110 grouped batch BYTEA input survives CHECK/reload, reselect and writes each generated batch`, async ({
    page,
  }) => {
    const f = batchGroupingFixture('BinaryGroupingBrowser');
    f.header.fields.push(
      {
        ...newField('PAYLOAD', 'バッチ添付'),
        type: 'BYTEA',
        size: 0,
        attributes: { ByteaTypeField: 'EXTENSION' },
      },
      { ...newField('EXTENSION', '拡張子'), type: 'VARCHAR', size: 20 },
    );
    f.batch.batchFields!.push({
      source: f.header.id + '.PAYLOAD',
      caption: 'バッチ添付',
      visible: true,
      options: '',
    });
    f.header.scripts.push({
      id: 'batch-byte',
      name: 'batch-byte',
      event: 'BC',
      phase: 'AR()',
      attributes: {},
      text: `
    const field=${f.header.id}_PAYLOAD,value=field.getValue();
    if(value instanceof Int8Array) {
      if(value!==field.getOldValue() || field.isValueChanged() || value[1]!==80 || ${f.header.id}_EXTENSION.getValue()!=='bin')throw Error('batch BYTEA value or companion');
      const n=Number(instance.getVariant('checks')||0)+1,prev=instance.getVariant('batchBytes');
      if(n===2 && value!==prev)throw Error('unchanged batch object replaced');
      if(n===3 && value===prev)throw Error('same file was not reselected');
      instance.setVariant('batchBytes',value);instance.setVariant('checks',n);
    }
  `,
    });
    let definition: ApplicationDefinition = f.definition;
    if (imported) {
      const xml = exportRuntimeFunctionsXml(f.document);
      const { bundle, sources } = importLegacyFiles({
        name: 'Grouped',
        files: [{ name: 'grouped.xeaf', base64: Buffer.from(xml).toString('base64') }],
      });
      definition = applicationFromLegacy(
        bundle,
        Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
      );
    }
    const documentId = definition.documents[0]!.id;
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'Binary grouping' } })
    ).json();
    const base = '/api/projects/' + project.id;
    expect(
      (
        await page.request.put(base + '/application', {
          data: { revision: 0, definition },
        })
      ).ok(),
    ).toBe(true);
    const apply = await page.request.post(base + '/application/apply', {
      data: { revision: 1, documentId },
    });
    expect(apply.ok(), await apply.text()).toBe(true);
    const seed = await (
      await page.request.post(base + '/execute/' + f.seed.id + '/start', {
        data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
      })
    ).json();
    expect(seed.status, seed.error).toBe('completed');
    await page.goto('/#/projects/' + project.id + '/run');
    await page.getByRole('button', { name: new RegExp(f.batch.id) }).click();
    const dialog = page.getByRole('dialog', { name: f.batch.name });
    await dialog.getByRole('button', { name: '検索', exact: true }).click();
    await dialog.getByRole('checkbox', { name: '表示中の全行を選択' }).check();
    await dialog.getByRole('button', { name: '選択した対象を編集', exact: true }).click();
    await dialog.getByLabel('バッチ バッチ説明', { exact: true }).fill('binary batch');
    await dialog.getByRole('checkbox', { name: '作成したバッチを確認する' }).uncheck();
    const upload = dialog.getByLabel('バッチ バッチ添付を選択', { exact: true });
    const file = {
      name: 'new.bin',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from([0, 255]),
    };
    async function choose() {
      await chooseFiles(upload, file);
      await expect(upload).toBeEnabled();
    }
    async function check() {
      await dialog.getByRole('button', { name: '更新検査（CHECK）', exact: true }).click();
      await settled(page);
      await expect(dialog.getByRole('status').filter({ hasText: '全行' })).toBeVisible();
    }
    await choose();
    await check();
    await check();
    await reloadSettled(page);
    await expect(dialog.getByLabel('バッチ バッチ添付の状態', { exact: true })).toHaveText(
      '設定済み',
    );
    await choose();
    await check();
    await dialog.getByRole('button', { name: '更新', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
    try {
      const table = quoteIdentifier(physicalTable(db, documentId, f.header.id));
      const rows = db.prepare('SELECT PAYLOAD,EXTENSION FROM ' + table + ' ORDER BY ID').all();
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(row.PAYLOAD).toEqual(new Uint8Array(Buffer.from('AP8=')));
        expect(row.EXTENSION).toBe('bin');
      }
    } finally {
      db.close();
    }
  });
