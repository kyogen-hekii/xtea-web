import { recordSeedHeaders } from './support/record-seed';
import { e2eDataRoot } from './support/data-root';
import { test, expect } from './support/runtime-test';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { newField, newFunction, type ApplicationDefinition } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { recordExecutionFixture } from '../fixtures/record-execution';
import { openDatabase } from '../../packages/storage/src/sqlite';
import { physicalTable, quoteIdentifier } from '../../packages/storage/src/application-store';
import { reloadSettled, startAndSettle } from './support/settle';

for (const imported of [false, true])
  test(`${imported ? 'imported' : 'Web'} XF100 returns the same native BYTEA column object after browser recovery`, async ({
    page,
  }) => {
    const f = recordExecutionFixture('BinarySelectionBrowser');
    f.table.fields.push(
      {
        ...newField('PAYLOAD', 'Attachment'),
        type: 'BYTEA',
        size: 0,
        attributes: { ByteaTypeField: 'EXTENSION' },
      },
      { ...newField('EXTENSION', 'Extension'), type: 'VARCHAR', size: 20 },
    );
    const list = newFunction('BINARY_PICK', f.table, 'XF100');
    list.name = 'Binary picker';
    list.attributes.ParmType = 'COLUMNS';
    list.attributes.InitialListing = 'T';
    list.scripts = [
      {
        id: 'hold',
        name: 'hold',
        event: 'AR',
        phase: 'AR()',
        attributes: {},
        text: `instance.returnMap.put('SEEN',${f.table.id}_PAYLOAD.getValue());`,
      },
    ];
    f.root.scripts = [
      {
        id: 'run',
        name: 'run',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `
      instance.callFunction('BINARY_PICK');
      const selected=instance.returnMap.get('${f.table.id}.PAYLOAD'),seen=instance.returnMap.get('SEEN');
      if(!selected || selected!==seen || selected.getInternalValue()!==null || selected.getType()!=='png')throw Error('selected object lost');
      selected.setType('jpg');if(seen.getType()!=='jpg')throw Error('selected object cloned');
      instance.returnMap.put('RETURN_MESSAGE','binary selection succeeded');
    `,
      },
    ];
    f.table.scripts = [];
    f.document.functions.push(list);
    let definition: ApplicationDefinition = f.definition;
    if (imported) {
      const xml = exportRuntimeFunctionsXml(f.document);
      const { bundle, sources } = importLegacyFiles({
        name: 'Selection',
        files: [{ name: 'selection.xeaf', base64: Buffer.from(xml).toString('base64') }],
      });
      definition = applicationFromLegacy(
        bundle,
        Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
      );
    }
    const documentId = definition.documents[0]!.id;
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'Binary selection' } })
    ).json();
    const base = '/api/projects/' + project.id;
    expect(
      (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
    ).toBe(true);
    const apply = await page.request.post(base + '/application/apply', {
      data: { revision: 1, documentId },
    });
    expect(apply.ok(), await apply.text()).toBe(true);
    const seed = await page.request.post(base + '/execute/' + f.form.id + '/records', {
      headers: recordSeedHeaders(),
      data: {
        definitionRevision: 1,
        values: { ID: 'A', TITLE: 'before', LOCKED: '', STATE: '', EXACT: null },
      },
    });
    expect(seed.ok(), await seed.text()).toBe(true);
    const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
    try {
      const table = quoteIdentifier(physicalTable(db, documentId, f.table.id));
      db.prepare('UPDATE ' + table + ' SET PAYLOAD=?, EXTENSION=?').run(
        Buffer.from([0, 255]),
        'png',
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
    await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
    const dialog = page.getByRole('dialog', { name: 'Binary picker', exact: true });
    await expect(dialog.getByRole('cell', { name: '<png>', exact: true })).toBeVisible();
    await reloadSettled(page);
    await expect(dialog.getByRole('cell', { name: '<png>', exact: true })).toBeVisible();
    await dialog
      .getByRole('row')
      .filter({ hasText: 'before' })
      .getByRole('button', { name: 'この行を選択', exact: true })
      .click();
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByRole('status').filter({ hasText: 'binary selection succeeded' }),
    ).toBeVisible();
  });
