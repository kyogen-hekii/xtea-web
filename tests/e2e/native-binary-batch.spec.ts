import { e2eDataRoot } from './support/data-root';
import { test, expect } from './support/runtime-test';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { openDatabase } from '../../packages/storage/src/sqlite';
import { physicalTable, quoteIdentifier } from '../../packages/storage/src/application-store';
import { newField, type ApplicationDefinition } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { batchFixture } from '../fixtures/batch-list';
import { chooseFiles, reloadSettled, settled, startAndSettle } from './support/settle';

for (const imported of [false, true])
  test(`${imported ? 'imported' : 'Web'} XF110 native BYTEA row upload retains old bytes, reselect identity, retry and hidden type field`, async ({
    page,
  }) => {
    const f = batchFixture('BinaryBatchBrowser');
    const table = f.table;
    table.fields.push(
      {
        ...newField('PAYLOAD', '添付'),
        type: 'BYTEA',
        size: 0,
        attributes: { ByteaTypeField: 'EXTENSION' },
      },
      { ...newField('EXTENSION', '拡張子'), type: 'VARCHAR', size: 20 },
    );
    f.batch.columns.push({
      source: table.id + '.PAYLOAD',
      caption: '添付',
      visible: true,
      options: '',
    });
    f.batch.filters = [];
    f.batch.attributes.InitialListing = 'T';
    f.batch.scripts = [
      {
        id: 'bytes',
        name: 'bytes',
        event: 'BU',
        phase: 'BR()',
        attributes: {},
        text: `
    if(${table.id}_ID.value===1) {
      const field=${table.id}_PAYLOAD, value=field.getValue(), old=field.getOldValue();
      const held=instance.getVariant('heldField');
      if(held && held!==field)throw Error('detail field replaced');
      instance.setVariant('heldField',field);
      if(old.getInternalValue()[1]!==81)throw Error('old bytes changed');
      if(value.getInternalValue()[1]===80) {
        if(!field.valueChanged)throw Error('binary replacement not detected');
        const n=Number(instance.getVariant('binaryChecks')||0)+1;
        if(n===2 && instance.getVariant('lastBinary')!==value)throw Error('CHECK replaced untouched byte object');
        if(n===3 && instance.getVariant('lastBinary')===value)throw Error('same bytes must be a new object');
        instance.setVariant('lastBinary',value);instance.setVariant('binaryChecks',n);
      }
    }
  `,
      },
    ];
    let definition: ApplicationDefinition = f.definition;
    if (imported) {
      const xml = exportRuntimeFunctionsXml(f.document);
      const { bundle, sources } = importLegacyFiles({
        name: 'Batch',
        files: [{ name: 'batch.xeaf', base64: Buffer.from(xml).toString('base64') }],
      });
      definition = applicationFromLegacy(
        bundle,
        Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
      );
    }
    const documentId = definition.documents[0]!.id;
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'Binary batch fields' } })
    ).json();
    const base = '/api/projects/' + project.id;
    expect(
      (
        await page.request.put(base + '/application', {
          data: { revision: 0, definition },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(base + '/application/apply', {
          data: { revision: 1, documentId },
        })
      ).ok(),
    ).toBe(true);
    const seed = await (
      await page.request.post(base + '/execute/' + f.seed.id + '/start', {
        data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
      })
    ).json();
    expect(seed.status, seed.error).toBe('completed');
    const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
    try {
      const name = quoteIdentifier(physicalTable(db, documentId, table.id));
      db.prepare('UPDATE ' + name + ' SET PAYLOAD=?,EXTENSION=? WHERE ID=1').run(
        Buffer.from('AQI='),
        'bin',
      );
    } finally {
      db.close();
    }
    if (process.env.XTEA_S12_FORCE_HOST === '1')
      await page.addInitScript(
        (tab) => sessionStorage.setItem('xtea-runtime-tab', tab),
        randomUUID(),
      );
    await page.goto('/#/projects/' + project.id + '/run');
    await startAndSettle(page.getByRole('button', { name: new RegExp(f.batch.id) }));
    const dialog = page.getByRole('dialog', { name: f.batch.name, exact: true });
    await expect(dialog.getByRole('cell', { name: '<bin>', exact: true })).toBeVisible();
    await expect(dialog.getByRole('cell', { name: 'QVFJPQ==', exact: true })).toHaveCount(0);
    await dialog.getByRole('checkbox', { name: '表示中の全行を選択' }).check();
    await dialog.getByRole('button', { name: '選択した対象を編集', exact: true }).click();
    const upload = dialog.getByLabel('3行 添付を選択', { exact: true });
    await chooseFiles(upload, {
      name: 'new.bin',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from([0, 255]),
    });
    await expect(upload).toBeEnabled();
    await dialog.getByRole('button', { name: '更新検査（CHECK）', exact: true }).click();
    await settled(page);
    await expect(dialog.getByRole('status').filter({ hasText: '全行' })).toBeVisible();
    await dialog.getByRole('button', { name: '更新検査（CHECK）', exact: true }).click();
    await settled(page);
    await expect(dialog.getByRole('status').filter({ hasText: '全行' })).toBeVisible();
    await reloadSettled(page);
    await expect(dialog.getByLabel('3行 添付の状態', { exact: true })).toHaveText('設定済み');
    await chooseFiles(upload, {
      name: 'new.bin',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from([0, 255]),
    });
    await expect(upload).toBeEnabled();
    await dialog.getByRole('button', { name: '更新検査（CHECK）', exact: true }).click();
    await settled(page);
    await expect(dialog.getByRole('status').filter({ hasText: '全行' })).toBeVisible();
    await dialog.getByRole('button', { name: '更新', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const after = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
    try {
      const name = quoteIdentifier(physicalTable(after, documentId, table.id));
      const row = after.prepare('SELECT PAYLOAD,EXTENSION FROM ' + name + ' WHERE ID=1').get()!;
      expect(row.PAYLOAD).toEqual(new Uint8Array(Buffer.from('AP8=')));
      expect(row.EXTENSION).toBe('bin');
    } finally {
      after.close();
    }
  });
