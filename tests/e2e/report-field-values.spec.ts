import { expect, test } from './support/runtime-test';
import { readFileSync } from 'node:fs';
import { reportFieldValuesFixture } from '../fixtures/report-field-values';
import { inspectPdf, spacedPdfText } from '../fixtures/pdf-inspection';
import { reportComponentBoundariesFixture } from '../fixtures/report-component-boundaries';
import { reloadSettled, settled, startAndSettle } from './support/settle';
import { readRecords } from './support/read-records';

test('RV-S03-05–08: internal SQL keys and numeric/string exponent inputs survive reload into PDF while DB text stays raw', async ({
  page,
}) => {
  const prefix = 'BrowserComponentBoundaries';
  const f = reportComponentBoundariesFixture(prefix, {
    primary: true,
    reference: true,
    exponent: true,
  });
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: prefix } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: f.document.id },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  await expect(
    page.getByRole('dialog', { name: 'Component string wait', exact: true }),
  ).toBeVisible();
  await reloadSettled(page);
  await page
    .getByRole('dialog', { name: 'Component string wait', exact: true })
    .getByRole('button', { name: 'Continue', exact: true })
    .click();
  const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
  await expect(link).toBeVisible();
  const download = page.waitForEvent('download');
  await link.click();
  const pdf = await inspectPdf(readFileSync((await (await download).path())!));
  expect(pdf.text).toContain('KEY=123-4000 LINK=765-4000 / Reference party');
  expect(pdf.text).toContain('DIAL=1000.0 ZIP=100-0.00');
  expect(pdf.text).toContain('NUMBER=0.0000001 / 0.0-0000 SUFFIX=1000.0 / 100-0.00');
  const rows = await readRecords(page, base + '/execute/' + prefix + '_List/records', {
    settle: true,
  });
  expect(rows.records[0].values).toMatchObject({
    [f.table.id + '.KEY']: '123-4000',
    [f.table.id + '.LOOKUP']: '7654',
    [f.table.id + '.DIAL']: '1E3',
    [f.table.id + '.ZIP']: '1E3',
  });
  const targets = await readRecords(page, base + '/execute/' + prefix + '_PartyList/records', {
    settle: true,
  });
  expect(targets.records[0].values[f.lookup.id + '.CODE']).toBe('765-4000');
});

test('RV-S03-02 / O09-1113A-01: declared active-reference numeric NULL completes with PDF and unchanged SQL NULL', async ({
  page,
}) => {
  const f = reportFieldValuesFixture('DeclaredNullBrowser');
  f.root.scripts[0]!.text += "instance.returnMap.put('AFTER_REPORT',true);";
  f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
    "insert.setValueOf('UNUSED_REF',8);",
    '',
  );
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Declared field NULL' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: f.document.id },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  const response = page.waitForResponse((res) =>
    res.url().endsWith('/execute/' + f.root.id + '/start'),
  );
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  expect((await (await response).json()).status).toBe('waiting');
  for (const [dialog, choice] of [
    ['Report value wait', 'Continue report'],
    ['Report child wait', 'Return to report'],
  ]) {
    const modal = page.getByRole('dialog', { name: dialog, exact: true });
    await expect(modal).toBeVisible();
    await modal.getByRole('button', { name: choice, exact: true }).click();
    await settled(page);
  }
  const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
  await expect(link).toBeVisible();
  const href = (await link.getAttribute('href'))!;
  const state = await (await page.request.get(href.split('/outputs/')[0]!)).json();
  expect(state.status).toBe('completed');
  expect(state.result.RETURN_CODE).toBe('00');
  expect(state.result.AFTER_REPORT).toBe(true);
  expect(state.commits).toBe(1);
  expect(state.outputs).toHaveLength(1);
  const download = page.waitForEvent('download');
  await link.click();
  const pdf = await inspectPdf(readFileSync((await (await download).path())!));
  expect(pdf.text).toContain('Values survived wait and child');
  const rows = await readRecords(page, base + '/execute/DeclaredNullBrowser_List/records', {
    settle: true,
  });
  expect(rows.records).toHaveLength(1);
  const lookupEdit = f.document.functions.find(
    (fn) => fn.table === f.lookup.id && fn.type === 'XF200',
  )!;
  const targets = await readRecords(page, base + '/execute/' + lookupEdit.id + '/records');
  expect(targets.records[0].values[f.lookup.id + '.UNUSED_REF']).toBeNull();
});

for (const missing of [false, true])
  test(`RV-INT-01 XF290 ${missing ? 'renamed missing-reference' : 'typed physical/reference'}: existing key getter with unused primary NULL succeeds through reload, input and child waits into actual PDF`, async ({
    page,
    browser,
  }) => {
    const prefix = missing ? 'RenamedReportValues' : 'BrowserReportValues';
    const f = reportFieldValuesFixture(prefix, missing);
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: prefix } })
    ).json();
    const base = '/api/projects/' + project.id;
    expect(
      (
        await page.request.put(base + '/application', {
          data: { revision: 0, definition: f.definition },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(base + '/application/apply', {
          data: { revision: 1, documentId: f.document.id },
        })
      ).ok(),
    ).toBe(true);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/#/projects/' + project.id + '/run');
    await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
    await expect(
      page.getByRole('dialog', { name: 'Report value wait', exact: true }),
    ).toBeVisible();
    await reloadSettled(page);
    await page
      .getByRole('dialog', { name: 'Report value wait', exact: true })
      .getByRole('button', { name: 'Continue report', exact: true })
      .click();
    await settled(page);
    await expect(
      page.getByRole('dialog', { name: 'Report child wait', exact: true }),
    ).toBeVisible();
    await reloadSettled(page);
    await page
      .getByRole('dialog', { name: 'Report child wait', exact: true })
      .getByRole('button', { name: 'Return to report', exact: true })
      .click();
    const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
    await expect(link).toBeVisible();
    const downloadEvent = page.waitForEvent('download');
    await link.click();
    const bytes = readFileSync((await (await downloadEvent).path())!);
    const pdf = await inspectPdf(bytes);
    expect(pdf.text).toContain('Values survived wait and child / 1,234 /');
    expect(pdf.text.includes('Reference party')).toBe(!missing);
    expect(pdf.text).toContain('ZIP=123-4000 DIAL=03-123');
    expect(spacedPdfText(pdf)).toContain('H7=1.2 H8=1.2 H9=1.2');
    const rows = await readRecords(page, base + '/execute/' + prefix + '_List/records', {
      settle: true,
    });
    expect(rows.records[0].values).toMatchObject({
      [f.table.id + '.COUNT']: '9007199254740993',
      [f.table.id + '.EXACT']: '999999999999999999.99',
      [f.table.id + '.TITLE']: 'Uncommitted record',
      [f.table.id + '.ZIP']: '1234',
      [f.table.id + '.DIAL']: 'tel:03-123',
    });
    const foreign = await browser.newContext();
    try {
      const href = new URL((await link.getAttribute('href'))!, page.url()).href;
      expect((await foreign.request.get(href)).status()).toBe(404);
    } finally {
      await foreign.close();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
