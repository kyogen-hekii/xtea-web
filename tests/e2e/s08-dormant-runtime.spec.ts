import { expect, test } from './support/runtime-test';
import { readFileSync } from 'node:fs';
import type { ApplicationDefinition } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { headerDetailReportFixture } from '../fixtures/header-detail-report';
import { inspectPdf } from '../fixtures/pdf-inspection';

for (const imported of [false, true])
  test(`S08 ${imported ? 'imported' : 'Web'} attributes are inert through apply, list, record, Evaluator and XF390`, async ({
    page,
  }) => {
    const prefix = imported ? 'OpaqueImported' : 'OpaqueAuthored';
    const f = headerDetailReportFixture(prefix, false, 2);
    Object.assign(f.table.attributes, { RangeKey: ';', ActiveWhere: "TITLE <> 'Excluded'" });
    Object.assign(f.lookup.attributes, {
      RangeKey: ';',
      ActiveWhere: "LABEL <> 'Inactive target'",
    });
    Object.assign(f.lines.attributes, { RangeKey: ';', ActiveWhere: 'ACTIVE = 0' });
    const list = f.document.functions.find((fn) => fn.id === prefix + '_List')!;
    list.columns.push({ source: 'party.LABEL', caption: 'Reference', options: '', visible: true });
    f.edit.fields.push({ source: 'party.LABEL', caption: 'Reference', options: '', visible: true });
    f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
      "insert.setValueOf('LABEL','Reference party')",
      "insert.setValueOf('LABEL','Inactive target')",
    )
      .replace(
        "instance.parmMap.put('KEY','one');",
        `
        var extra=instance.createTableOperator('Insert','${f.table.id}');
        extra.setValueOf('KEY','two');extra.setValueOf('TITLE','Excluded');extra.setValueOf('LOOKUP','P');extra.execute();
        instance.parmMap.put('KEY','one');`,
      )
      .replace(
        `instance.callFunction('${f.report.id}')`,
        `instance.callFunction('${f.report.id}');
        var evaluated=instance.createTableEvaluator('${f.table.id}');
        instance.returnMap.put('S08_COUNT',evaluated.select());`,
      );
    f.document.menus = [{ id: 'MAIN', name: 'Main', functions: [f.root.id, list.id, f.edit.id] }];
    let definition: ApplicationDefinition = f.definition;
    if (imported) {
      const xml = exportRuntimeFunctionsXml(f.document);
      const source = importLegacyFiles({
        name: 'annotated',
        files: [{ name: 'annotated.xeaf', base64: Buffer.from(xml).toString('base64') }],
      });
      definition = applicationFromLegacy(
        source.bundle,
        Object.fromEntries(source.sources.map((item) => [item.document.id, item.tree])),
      );
      definition.documents[0]!.menus = [
        { id: 'MAIN', name: 'Main', functions: [f.root.id, list.id, f.edit.id] },
      ];
    }
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: prefix } })
    ).json();
    const base = '/api/projects/' + project.id;
    expect(
      (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
    ).toBe(true);
    const applied = await page.request.post(base + '/application/apply', {
      data: { revision: 1, documentId: definition.documents[0]!.id },
    });
    expect(applied.ok(), await applied.text()).toBe(true);
    await page.goto('/#/projects/' + project.id + '/run');
    await page.getByRole('button', { name: new RegExp(f.root.id + '.*XF000') }).click();
    const started = page.waitForResponse((response) =>
      response.url().endsWith('/execute/' + f.root.id + '/start'),
    );
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const done = await (await started).json();
    expect(done.status, done.error).toBe('completed');
    expect(done.result.S08_COUNT).toBe(2);
    const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
    await expect(link).toBeVisible();
    const downloading = page.waitForEvent('download');
    await link.click();
    const pdf = await inspectPdf(readFileSync((await (await downloading).path())!));
    expect(pdf.text).toContain('Item 1');
    expect(pdf.text).toContain('Inactive target');
    expect(pdf.text).not.toContain('EXCLUDED'); // Independent detail FixedWhere remains effective.
    await page.getByRole('button', { name: new RegExp(list.id + '.*XF100') }).click();
    const listed = page.getByRole('dialog');
    await expect(listed.getByRole('row').filter({ hasText: 'Excluded' })).toContainText(
      'Inactive target',
    );
    await listed.getByRole('button', { name: '閉じる', exact: true }).click();
    await page.getByRole('button', { name: new RegExp(f.edit.id + '.*XF200') }).click();
    await page
      .getByRole('row')
      .filter({ hasText: 'Excluded' })
      .getByRole('button', { name: '照会', exact: true })
      .click();
    const record = page.getByRole('dialog');
    await expect(record.getByLabel('Reference', { exact: true })).toHaveValue('Inactive target');
    await record.locator('[data-function-button="standard-close"]').click();
    const saved = await (await page.request.get(base + '/application')).json();
    expect(
      saved.definition.documents[0].tables.find((table: { id: string }) => table.id === f.table.id)
        .attributes,
    ).toMatchObject({
      RangeKey: ';',
      ActiveWhere: "TITLE <> 'Excluded'",
    });
  });
