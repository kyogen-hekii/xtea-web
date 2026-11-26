import { recordSeedHeaders } from './support/record-seed';
import { test, expect } from './support/runtime-test';
import { newField, type ApplicationDefinition } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { recordExecutionFixture } from '../fixtures/record-execution';
import { reloadSettled, startAndSettle } from './support/settle';

for (const imported of [false, true])
  test(`${imported ? 'imported' : 'Web'} CLOB content survives CHECK, reload, cancellation and save independently of component getters`, async ({
    page,
  }) => {
    const f = recordExecutionFixture(imported ? 'ImportedClob' : 'OtherClob');
    f.table.fields.push({ ...newField('CONTENT', '本文'), type: 'CLOB', size: 0 });
    f.form.fields.push({
      source: f.table.id + '.CONTENT',
      caption: '本文',
      visible: true,
      options: '',
    });
    f.table.scripts = [];
    f.form.scripts = [
      {
        id: 'component',
        name: 'component',
        event: 'BU',
        phase: '',
        attributes: {},
        text: `
      const field=${f.table.id}_CONTENT;
      if(field.getValue()!=='' || field.getOldValue()!=='' || field.isValueChanged())throw Error('CLOB component getter is not its raw SQL text');
    `,
      },
    ];
    f.root.scripts[0]!.text = `instance.parmMap.put('ID','A');instance.parmMap.put('INSTANCE_MODE','EDIT');instance.callFunction('${f.form.id}');`;
    let definition: ApplicationDefinition = f.definition;
    if (imported) {
      const { bundle, sources } = importLegacyFiles({
        name: 'Clob',
        files: [
          {
            name: 'clob.xeaf',
            base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
          },
        ],
      });
      definition = applicationFromLegacy(
        bundle,
        Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
      );
    }
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'Clob values' } })
    ).json();
    const base = '/api/projects/' + project.id;
    const saved = await page.request.put(base + '/application', {
      data: { revision: 0, definition },
    });
    expect(saved.ok(), await saved.text()).toBe(true);
    const applied = await page.request.post(base + '/application/apply', {
      data: { revision: 1, documentId: definition.documents[0]!.id },
    });
    expect(applied.ok(), await applied.text()).toBe(true);
    const seed = await page.request.post(base + '/execute/' + f.form.id + '/records', {
      headers: recordSeedHeaders(),
      data: {
        definitionRevision: 1,
        values: {
          ID: 'A',
          TITLE: 'before',
          LOCKED: '',
          STATE: '',
          EXACT: null,
          CONTENT: ' original 日本😀 ',
        },
      },
    });
    expect(seed.ok(), await seed.text()).toBe(true);
    const read = async () => {
      const response = await page.request.post(base + '/execute/' + f.form.id + '/record', {
        data: { ID: 'A' },
      });
      expect(response.ok(), await response.text()).toBe(true);
      return (await response.json()).values[f.table.id + '.CONTENT'];
    };
    await page.goto('/#/projects/' + project.id + '/run');
    await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
    const dialog = page.getByRole('dialog', { name: f.form.name, exact: true });
    const text = dialog.getByLabel('本文', { exact: true });
    await expect(text).toHaveValue(' original 日本😀 ');
    await text.fill(' cancelled 日本😀 ');
    await dialog.getByRole('button', { name: '入力を確認', exact: true }).click();
    await expect(dialog.getByRole('status')).toContainText('まだ保存');
    await reloadSettled(page);
    await expect(text).toHaveValue(' cancelled 日本😀 ');
    const locked = await page.request.post(base + '/execute/' + f.form.id + '/record', {
      data: { ID: 'A' },
    });
    expect(locked.status()).toBe(409);
    await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(await read()).toBe(' original 日本😀 ');
    await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
    await text.fill(' saved 日本😀 ');
    await dialog.getByRole('button', { name: '入力を確認', exact: true }).click();
    await expect(dialog.getByRole('status')).toContainText('まだ保存');
    await reloadSettled(page);
    await expect(text).toHaveValue(' saved 日本😀 ');
    await dialog.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(await read()).toBe(' saved 日本😀 ');
  });
