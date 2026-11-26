import { recordSeedHeaders } from './support/record-seed';
import { e2eDataRoot } from './support/data-root';
import { test, expect } from './support/runtime-test';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { newField } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { headerDetailFixture } from '../fixtures/header-detail';
import { openDatabase } from '../../packages/storage/src/sqlite';
import { physicalTable, quoteIdentifier } from '../../packages/storage/src/application-store';
import { reloadSettled, settled, startAndSettle } from './support/settle';

for (const imported of [false, true])
  test(`${imported ? 'imported' : 'Web'} native BYTEA list, header and detail show companion labels rather than raw Base64, including after recovery`, async ({
    page,
  }) => {
    const definition = headerDetailFixture('BinaryDisplay'),
      document = definition.documents[0]!;
    const header = document.tables[0]!,
      detail = document.tables[1]!;
    header.fields.push(
      {
        ...newField('HBIN', 'Header file'),
        type: 'BYTEA',
        size: 0,
        attributes: { ByteaTypeField: 'HEXT' },
      },
      { ...newField('HEXT', 'Header type'), type: 'VARCHAR', size: 20 },
    );
    detail.fields.push(
      {
        ...newField('DBIN', 'Detail file'),
        type: 'BYTEA',
        size: 0,
        attributes: { ByteaTypeField: 'DEXT' },
      },
      { ...newField('DEXT', 'Detail type'), type: 'VARCHAR', size: 20 },
    );
    const list = document.functions.find((item) => item.type === 'XF100')!;
    const view = document.functions.find((item) => item.type === 'XF300')!;
    list.columns.push({
      source: header.id + '.HBIN',
      caption: 'Header file',
      visible: true,
      options: '',
    });
    list.attributes.InitialListing = 'T';
    view.fields.push({
      source: header.id + '.HBIN',
      caption: 'Header file',
      visible: true,
      options: '',
    });
    view.details[0]!.columns.push({
      source: detail.id + '.DBIN',
      caption: 'Detail file',
      visible: true,
      options: '',
    });
    view.details[0]!.attributes.InitialListing = 'T';
    let application = definition;
    if (imported) {
      const xml = exportRuntimeFunctionsXml(document);
      const { bundle, sources } = importLegacyFiles({
        name: 'Display',
        files: [{ name: 'display.xeaf', base64: Buffer.from(xml).toString('base64') }],
      });
      application = applicationFromLegacy(
        bundle,
        Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
      );
    }
    const documentId = application.documents[0]!.id;
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'Binary display' } })
    ).json();
    const base = '/api/projects/' + project.id;
    expect(
      (
        await page.request.put(base + '/application', {
          data: { revision: 0, definition: application },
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
    expect(
      (
        await page.request.post(base + '/execute/' + header.id + '_EDIT/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'before' } },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(base + '/execute/' + detail.id + '_EDIT/records', {
          headers: recordSeedHeaders(),
          data: {
            definitionRevision: 1,
            values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'detail', COST: '1.50' },
          },
        })
      ).ok(),
    ).toBe(true);
    const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
    try {
      const h = quoteIdentifier(physicalTable(db, documentId, header.id));
      const d = quoteIdentifier(physicalTable(db, documentId, detail.id));
      db.prepare('UPDATE ' + h + ' SET HBIN=?,HEXT=?').run(Buffer.from([9]), 'bin');
      db.prepare('UPDATE ' + d + ' SET DBIN=?,DEXT=?').run(Buffer.from([0, 255]), 'png');
    } finally {
      db.close();
    }
    if (process.env.XTEA_S12_FORCE_HOST === '1')
      await page.addInitScript(
        (tab) => sessionStorage.setItem('xtea-runtime-tab', tab),
        randomUUID(),
      );
    await page.goto('/#/projects/' + project.id + '/run');
    await page.getByRole('button', { name: /プロジェクト一覧.*BinaryDisplay_LIST/ }).click();
    await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
    await expect(page.getByRole('cell', { name: '<bin>', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'CQ==', exact: true })).toHaveCount(0);
    await page
      .getByRole('row')
      .filter({ hasText: 'before' })
      .getByRole('button', { name: 'この行を選択', exact: true })
      .click();
    await settled(page);
    await expect(
      page.getByRole('heading', { name: 'プロジェクトの詳細', exact: true }),
    ).toBeVisible();
    await expect(page.getByText('<bin>', { exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: '<png>', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'AP8=', exact: true })).toHaveCount(0);
    await reloadSettled(page);
    await expect(page.getByText('<bin>', { exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: '<png>', exact: true })).toBeVisible();
  });
