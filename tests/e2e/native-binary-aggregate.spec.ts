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
import { openDatabase } from '../../packages/storage/src/sqlite';
import { physicalTable, quoteIdentifier } from '../../packages/storage/src/application-store';
import { headerDetailFixture } from '../fixtures/header-detail';
import { chooseFiles, reloadSettled, settled } from './support/settle';

for (const imported of [false, true])
  test(`${imported ? 'imported' : 'Web'} XF310 native BYTEA header and row inputs retain old values and identity across repeated CHECK, reselect and reload`, async ({
    page,
  }) => {
    const definition = headerDetailFixture('BinaryAggregate');
    const document = definition.documents[0]!;
    const header = document.tables[0]!,
      detail = document.tables[1]!;
    const fn = document.functions.find((item) => item.type === 'XF310')!;
    for (const table of [header, detail])
      table.fields.push(
        {
          ...newField('PAYLOAD', '添付'),
          type: 'BYTEA',
          size: 0,
          attributes: { ByteaTypeField: 'EXTENSION' },
        },
        { ...newField('EXTENSION', '拡張子'), type: 'VARCHAR', size: 20 },
      );
    fn.fields.push({
      source: header.id + '.PAYLOAD',
      caption: '見出し添付',
      visible: true,
      options: '',
    });
    fn.details[0]!.columns.push({
      source: detail.id + '.PAYLOAD',
      caption: '行添付',
      visible: true,
      options: '',
    });
    fn.scripts.push({
      id: 'header-bytes',
      name: 'header-bytes',
      event: 'BU',
      phase: 'BR()',
      attributes: {},
      text: `
    const value=${header.id}_PAYLOAD.getValue();
    const headerInitialByte=instance.getVariant('headerInitialByte');
    const headerSeen=instance.getVariant('headerSeen');
    if(!headerSeen) {
      instance.setVariant('headerInitial',value);
      instance.setVariant('headerInitialByte',value[0]);
      instance.setVariant('headerSeen',true);
      instance.setVariant('hc',0);
    } else if(value[0]===Number(headerInitialByte)) {
      instance.setVariant('headerInitial',value);
    } else {
      let oldFailed=false,changeFailed=false;
      try { ${header.id}_PAYLOAD.getOldValue(); } catch(e) { oldFailed=true; }
      try { ${header.id}_PAYLOAD.isValueChanged(); } catch(e) { changeFailed=true; }
      if(value[0]!==75 || !oldFailed || !changeFailed || Number(instance.getVariant('headerInitial')[0])!==Number(headerInitialByte))throw Error('header current/old cast: '+value[0]+'/'+oldFailed+'/'+changeFailed+'/'+instance.getVariant('headerInitial')[0]);
      const n=Number(instance.getVariant('hc')||0)+1, last=instance.getVariant('hv');
      if((n===2 || n===4) && value!==last)throw Error('header replaced without a chooser');
      if(n===3 && value===last)throw Error('header chooser did not replace object');
      instance.setVariant('hv',value);instance.setVariant('hc',n);
    }
  `,
    });
    detail.scripts.push({
      id: 'detail-bytes',
      name: 'detail-bytes',
      event: 'BU',
      phase: 'BR()',
      attributes: {},
      text: `
    const field=${detail.id}_PAYLOAD, value=field.getValue(), old=field.getOldValue();
    const detailInitialByte=instance.getVariant('detailInitialByte');
    const detailSeen=instance.getVariant('detailSeen');
    if(!detailSeen) {
      instance.setVariant('detailInitialByte',value.getInternalValue()[0]);
      instance.setVariant('detailSeen',true);
      instance.setVariant('dc',0);
    } else if(value.getInternalValue()[0]!==Number(detailInitialByte)) {
      if(old.getInternalValue()[0]!==Number(detailInitialByte) || value.getInternalValue()[0]!==75 || !field.isValueChanged())throw Error('detail current/old');
      if(value.getType()!=='bin')throw Error('detail companion');
      const n=Number(instance.getVariant('dc')||0)+1, last=instance.getVariant('dv');
      if((n===2 || n===4) && value!==last)throw Error('detail replaced without a chooser');
      if(n===3 && value===last)throw Error('detail chooser did not replace object');
      instance.setVariant('dv',value);instance.setVariant('dc',n);
    }
  `,
    });
    detail.scripts.push({
      id: 'late-binary-reject',
      name: 'late-binary-reject',
      event: 'AU',
      phase: '',
      attributes: {},
      text: `if(${header.id}_TITLE.getValue()==='reject')throw Error('late binary rollback');`,
    });
    let application = definition;
    if (imported) {
      const xml = exportRuntimeFunctionsXml(document);
      const { bundle, sources } = importLegacyFiles({
        name: 'Aggregate',
        files: [{ name: 'aggregate.xeaf', base64: Buffer.from(xml).toString('base64') }],
      });
      application = applicationFromLegacy(
        bundle,
        Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
      );
    }
    const activeDocumentId = application.documents[0]!.id;
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'Native aggregate binary' } })
    ).json();
    const base = '/api/projects/' + project.id;
    expect(
      (
        await page.request.put(base + '/application', {
          data: { revision: 0, definition: application },
        })
      ).ok(),
    ).toBe(true);
    const applied = await page.request.post(base + '/application/apply', {
      data: { revision: 1, documentId: activeDocumentId },
    });
    expect(applied.ok(), await applied.text()).toBe(true);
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
            values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before row' },
          },
        })
      ).ok(),
    ).toBe(true);
    const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
    try {
      for (const [table, value] of [
        [header, 1],
        [detail, 2],
      ] as const) {
        const name = quoteIdentifier(physicalTable(db, activeDocumentId, table.id));
        db.prepare('UPDATE ' + name + ' SET PAYLOAD=?,EXTENSION=?').run(
          Buffer.from([value]),
          'bin',
        );
      }
    } finally {
      db.close();
    }
    if (process.env.XTEA_S12_FORCE_HOST === '1')
      await page.addInitScript(
        (tab) => sessionStorage.setItem('xtea-runtime-tab', tab),
        randomUUID(),
      );
    await page.goto('/#/projects/' + project.id + '/run');
    await page
      .getByRole('button', { name: /プロジェクトと作業を一括編集.*BinaryAggregate_BATCH/ })
      .click();
    await page.getByRole('button', { name: /2026 \/ A \/ before/ }).click();
    const editor = page.locator('.aggregate-editor');
    const row = editor.getByRole('region', { name: '明細行 1', exact: true });
    const file = {
      name: 'new.bin',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from([42, 255]),
    };
    async function chooseBoth() {
      const head = editor.getByLabel('見出し添付を選択', { exact: true });
      const line = row.getByLabel('行添付を選択', { exact: true });
      await chooseFiles(head, file);
      await expect(head).toBeEnabled();
      await chooseFiles(line, file);
      await expect(line).toBeEnabled();
    }
    await chooseBoth();
    async function check() {
      const retainedReply =
        process.env.XTEA_S12_FORCE_HOST === '1'
          ? page.waitForResponse(
              (response) =>
                response.request().method() === 'POST' &&
                /\/runs\/[^/]+\/reply$/.test(response.url()) &&
                response.request().postDataJSON().action === 'check',
            )
          : undefined;
      await editor.getByRole('button', { name: '入力を確認', exact: true }).click();
      const state = retainedReply ? await (await retainedReply).json() : undefined;
      await settled(page);
      await expect(
        editor.getByRole('alert').filter({ hasText: 'まだ保存していません' }),
      ).toBeVisible();
      return state;
    }
    await check();
    await check();
    await chooseBoth();
    await check();
    await reloadSettled(page);
    const beforeRejectedSave = await check();
    await editor.getByLabel('プロジェクト名', { exact: true }).fill('reject');
    const rejectedSave = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        /\/runs\/[^/]+\/reply$/.test(response.url()) &&
        response.request().postDataJSON().action === 'save',
    );
    await editor.getByRole('button', { name: 'まとめて保存', exact: true }).click();
    const rejected = await (await rejectedSave).json();
    expect(rejected).toMatchObject({
      status: 'completed',
      result: { RETURN_CODE: '99' },
      ...(process.env.XTEA_S12_FORCE_HOST === '1' ? {} : { commits: 0 }),
    });
    if (process.env.XTEA_S12_FORCE_HOST === '1') {
      expect(beforeRejectedSave?.commits).toBe(4);
      expect(rejected.commits).toBe(beforeRejectedSave?.commits);
    }
    expect(rejected.errorDiagnostics.join('\n')).toContain('late binary rollback');
    expect(rejected.aggregateSaved).toBeUndefined();
    await expect(editor).toHaveCount(0);
    const rolledBack = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
    try {
      const headerName = quoteIdentifier(physicalTable(rolledBack, activeDocumentId, header.id));
      const detailName = quoteIdentifier(physicalTable(rolledBack, activeDocumentId, detail.id));
      expect(rolledBack.prepare('SELECT TITLE FROM ' + headerName).get()!.TITLE).toBe('before');
      expect(rolledBack.prepare('SELECT LABEL FROM ' + detailName).get()!.LABEL).toBe('before row');
      for (const [table, value] of [
        [header, 1],
        [detail, 2],
      ] as const) {
        const name = quoteIdentifier(physicalTable(rolledBack, activeDocumentId, table.id));
        expect(rolledBack.prepare('SELECT PAYLOAD FROM ' + name).get()!.PAYLOAD).toEqual(
          new Uint8Array([value]),
        );
      }
    } finally {
      rolledBack.close();
    }
    await reloadSettled(page);
    await expect(editor).toHaveCount(0);
    await page
      .getByRole('button', { name: /プロジェクトと作業を一括編集.*BinaryAggregate_BATCH/ })
      .click();
    await page.getByRole('button', { name: /2026 \/ A \/ before/ }).click();
    await chooseBoth();
    await expect(editor.getByLabel('見出し添付の状態', { exact: true })).toHaveText('設定済み');
    await expect(row.getByLabel('行添付の状態', { exact: true })).toHaveText('設定済み');
    await editor.getByLabel('プロジェクト名', { exact: true }).fill('accepted');
    await editor.getByRole('button', { name: 'まとめて保存', exact: true }).click();
    await expect(
      page.getByRole('status').filter({ hasText: 'まとめて保存しました' }),
    ).toBeVisible();
    await settled(page);
    await expect(editor).toBeVisible();
    await expect(
      page.getByRole('status').filter({ hasText: 'まとめて保存しました' }),
    ).toBeVisible();
    const after = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
    try {
      for (const table of [header, detail]) {
        const name = quoteIdentifier(physicalTable(after, activeDocumentId, table.id));
        const value = after.prepare('SELECT PAYLOAD,EXTENSION FROM ' + name).get()!;
        expect(value.PAYLOAD).toEqual(new Uint8Array(Buffer.from('Kv8=')));
        expect(value.EXTENSION).toBe('bin');
      }
    } finally {
      after.close();
    }
  });
