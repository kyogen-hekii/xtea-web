import { expect, test } from './support/runtime-test';
import type { ApplicationDefinition } from '@xtea/model';
import { readFileSync } from 'node:fs';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { headerDetailReportFixture } from '../fixtures/header-detail-report';
import { legacyHeaderDetailXml } from '../fixtures/header-detail-report-legacy';
import { inspectPdf } from '../fixtures/pdf-inspection';
import { reloadSettled } from './support/settle';

for (const form of ['web', 'modern', 'legacy']) {
  const imported = form !== 'web';
  const legacy = form === 'legacy';
  test(`XF390 ${legacy ? 'legacy imported single-detail' : imported ? 'imported compound Inspection' : 'Web Dispatch'}: edit/save/apply, multi-block PDF, repeated headings, totals, footer and private download`, async ({
    page,
    browser,
  }) => {
    const f = headerDetailReportFixture(imported ? 'Inspection' : 'Dispatch', imported, 75);
    f.first.columns[0]!.caption = 'Old description';
    f.first.columns[2]!.caption = 'Old quantity';
    let definition: ApplicationDefinition = f.definition;
    if (imported) {
      const xml = legacy
        ? legacyHeaderDetailXml(f.document)
        : exportRuntimeFunctionsXml(f.document);
      const { bundle, sources } = importLegacyFiles({
        name: 'Inspection',
        files: [{ name: 'inspection.xeaf', base64: Buffer.from(xml).toString('base64') }],
      });
      definition = applicationFromLegacy(
        bundle,
        Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
      );
      definition.documents[0]!.menus = [{ id: 'MAIN', name: 'Main', functions: [f.root.id] }];
    }
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'XF390 PDF' } })
    ).json();
    const base = '/api/projects/' + project.id;
    expect(
      (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
    ).toBe(true);
    await page.goto('/#/projects/' + project.id + '/editor');
    await page
      .locator('.function-browser')
      .getByRole('button', { name: new RegExp(f.report.id) })
      .click();
    const panel = page.locator('#definition-function-editor');
    await panel.getByLabel('句 3 Value', { exact: true }).fill('&Text(EDITED END OF REPORT)');
    // RV-02: imported options still contain CAPTION(Old ...); ordinary caption
    // controls edit only the canonical projection, including removal to defaults.
    const items = panel.getByRole('region', { name: '明細定義 1', exact: true });
    await items.getByLabel(f.lines.id + '.TEXT の見出し', { exact: true }).fill('Edited heading');
    await items.getByLabel(f.lines.id + '.QTY の見出し', { exact: true }).fill('');
    const notes = panel.getByRole('region', { name: '明細定義 2', exact: true });
    if (!legacy) {
      await notes.getByLabel('明細名', { exact: true }).fill('Edited notes');
      await notes.getByLabel('明細属性 FontSize', { exact: true }).fill('11');
    } else {
      await expect(panel.getByRole('region', { name: '明細定義 2', exact: true })).toHaveCount(0);
      await items.getByLabel('明細属性 FontSize', { exact: true }).fill('9');
    }
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect
      .poll(async () => (await (await page.request.get(base + '/application')).json()).revision)
      .toBe(2);
    await reloadSettled(page);
    await page
      .locator('.function-browser')
      .getByRole('button', { name: new RegExp(f.report.id) })
      .click();
    await expect(panel.getByLabel('句 3 Value', { exact: true })).toHaveValue(
      '&Text(EDITED END OF REPORT)',
    );
    await expect(items.getByLabel(f.lines.id + '.TEXT の見出し', { exact: true })).toHaveValue(
      'Edited heading',
    );
    await expect(items.getByLabel(f.lines.id + '.QTY の見出し', { exact: true })).toHaveValue('');
    if (imported) {
      const saved = (await (await page.request.get(base + '/application')).json()).definition;
      const columns = saved.documents[0].functions.find(
        (fn: { type: string }) => fn.type === 'XF390',
      ).details[0].columns;
      expect(columns[0].options).toContain('CAPTION(Old description)');
      expect(columns[2].options).toContain('CAPTION(Old quantity)');
    }
    expect(
      (
        await page.request.post(base + '/application/apply', {
          data: { revision: 2, documentId: definition.documents[0]!.id },
        })
      ).ok(),
    ).toBe(true);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/#/projects/' + project.id + '/run');
    await reloadSettled(page); // API apply happened outside the mounted editor's local applied-state snapshot.
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
    await expect(link).toBeVisible();
    const event = page.waitForEvent('download');
    await link.click();
    const download = await event;
    expect(download.suggestedFilename()).toMatch(/^report-[\da-f-]+\.pdf$/);
    const pdf = await inspectPdf(readFileSync((await download.path())!));
    expect(pdf.pdf.getPageCount()).toBeGreaterThan(3);
    expect(pdf.text).toContain('9,007,199,254,741,067');
    expect(pdf.text).toContain('93.75');
    expect(pdf.text).toContain('Edited heading');
    expect(pdf.text).toContain('Quantity');
    expect(pdf.text).not.toContain('Old description');
    expect(pdf.text).not.toContain('Old quantity');
    if (!legacy) {
      expect(pdf.text).toContain('Edited notes');
      expect(pdf.text).toContain('Selected note');
    }
    expect(pdf.text).toContain('EDITED END OF REPORT');
    expect(pdf.text).not.toContain('WRONG PARENT');
    expect(pdf.text).not.toContain('EXCLUDED');
    expect(pdf.text.indexOf('Item 75')).toBeLessThan(pdf.text.indexOf('Item 74'));
    const pages = pdf.operators.filter((p) => p.includes('4974656D20'));
    expect(pages.length).toBeGreaterThan(3);
    for (const operators of pages) {
      expect(operators).toContain('4564697465642068656164696E67');
      expect(operators).toContain('5265706F7274207469746C65');
    }
    const foreign = await browser.newContext();
    try {
      expect(
        (
          await foreign.request.get(new URL((await link.getAttribute('href'))!, page.url()).href)
        ).status(),
      ).toBe(404);
    } finally {
      await foreign.close();
    }
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
  });
}
