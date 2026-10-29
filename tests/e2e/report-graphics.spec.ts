import { expect, test } from './support/runtime-test';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { reportGraphicsReviewFixture } from '../fixtures/report-graphics-review';
import {
  reportGraphicsFixture,
  reportImageBase64,
  reportBarcodeCases,
} from '../fixtures/report-graphics';
import { inspectReportGraphics } from '../fixtures/report-graphics-inspection';
import { readRecords } from './support/read-records';

test('normal server XF290 composes formatting/assets/geometry/styles, six decoded barcodes and secure browser download', async ({
  page,
  browser,
}) => {
  const f = reportGraphicsFixture();
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Report graphics' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const assets = [
    {
      path: 'pictures/mark.png',
      name: 'mark.png',
      kind: 'image',
      mime: 'image/png',
      metadata: {},
      base64: reportImageBase64,
    },
    {
      path: 'fonts/japanese.ttf',
      name: 'japanese.ttf',
      kind: 'font',
      mime: 'font/ttf',
      metadata: {},
      base64: readFileSync('tests/fixtures/fonts/noto-sans-jp-three-glyphs.ttf').toString('base64'),
    },
  ];
  for (const [revision, asset] of assets.entries())
    expect((await page.request.put(base + '/assets', { data: { revision, asset } })).ok()).toBe(
      true,
    );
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
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
  await expect(link).toBeVisible();
  const event = page.waitForEvent('download');
  await link.click();
  const download = await event;
  expect(download.suggestedFilename()).toMatch(/^report-[\da-f-]+\.pdf$/);
  const bytes = readFileSync((await download.path())!);
  const pdf = await inspectReportGraphics(bytes);
  expect(pdf.unicodeText).toContain('日本語');
  expect(pdf.text).toContain('2026/10/01 / -1,234.56 / 9,007,199,254,740,993');
  expect(pdf.text).toContain('Runtime marker');
  expect(pdf.decoded.sort()).toEqual(reportBarcodeCases.map(([, value]) => value).sort());
  expect(pdf.operators.join('\n')).toContain('12 20 m\n200 20 l');
  expect(pdf.operators.join('\n')).toContain('220 20 cm');
  const href = (await link.getAttribute('href'))!;
  const response = await page.request.get(href);
  expect(response.headers()['content-type']).toContain('application/pdf');
  expect(response.headers()['cache-control']).toBe('no-store');
  expect(response.headers()['x-content-type-options']).toBe('nosniff');
  expect(response.headers()['content-disposition']).toContain('attachment');
  expect(await response.body()).toEqual(bytes);
  const foreign = await browser.newContext();
  try {
    expect((await foreign.request.get(new URL(href, page.url()).href)).status()).toBe(404);
  } finally {
    await foreign.close();
  }
  const { project: other } = await (
    await page.request.post('/api/projects', { data: { name: 'Foreign' } })
  ).json();
  expect((await page.request.get(href.replace(project.id, other.id))).status()).toBe(404);
  expect(errors).toEqual([]);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
});

test('RV01–04: default server PDF preserves native empty clock/BOOLEAN/header semantics and externally formats image/barcode values', async ({
  page,
}) => {
  const f = reportGraphicsReviewFixture();
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Report review regressions' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/assets', {
        data: {
          revision: 0,
          asset: {
            path: 'pictures/mark.png',
            name: 'mark.png',
            kind: 'image',
            mime: 'image/png',
            metadata: {},
            base64: reportImageBase64,
          },
        },
      })
    ).ok(),
  ).toBe(true);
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
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
  await expect(link).toBeVisible();
  const event = page.waitForEvent('download');
  await link.click();
  const bytes = readFileSync((await (await event).path())!);
  const pdf = await inspectReportGraphics(bytes);
  expect(pdf.text).toMatch(
    /DATE=\d{4}-\d{2}-\d{2}\|TIME=\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{1,3}\|FIELD=2026\/10\/01/,
  );
  expect(pdf.text).toContain('YES=Y|NO=N');
  expect(pdf.decoded.sort()).toEqual(reportBarcodeCases.map(([, value]) => value).sort());
  expect(pdf.pdf.getPageCount()).toBeGreaterThan(2);
  for (const ops of pdf.operators) {
    expect(ops).not.toContain('12 20 m\n200 20 l');
    expect(ops).not.toContain('220 20 cm');
  }
  expect(pdf.operators.join('\n').match(/30 50 m\n180 50 l/g)).toHaveLength(1);
  // One header image on every page, plus the field-label image in the body.
  expect(pdf.operators.join('\n').match(/\/Image-[\d]+ Do/g)).toHaveLength(
    pdf.pdf.getPageCount() + 1,
  );
  const images = pdf.pdf.context
    .enumerateIndirectObjects()
    .flatMap(([, obj]) =>
      obj instanceof PDFRawStream &&
      obj.dict.get(PDFName.of('Subtype'))?.toString() === '/Image' &&
      obj.dict.get(PDFName.of('ColorSpace'))?.toString() === '/DeviceRGB'
        ? [[...decodePDFRawStream(obj).decode()]]
        : [],
    );
  expect(images).toEqual([[255, 0, 0, 255, 0, 0]]);
});

test('missing/foreign assets and malformed barcode never deliver a PDF or commit the caller', async ({
  page,
}) => {
  for (const value of ['&Image(../private.png)', '&Barcode(Graphics_Document.TITLE;EAN8)']) {
    const f = reportGraphicsFixture();
    f.report.phrases = [f.report.phrases![4]!];
    f.report.phrases[0]!.attributes.Value = value;
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'Rejected graphics' } })
    ).json();
    const base = '/api/projects/' + project.id;
    await page.request.put(base + '/application', {
      data: { revision: 0, definition: f.definition },
    });
    await page.request.post(base + '/application/apply', {
      data: { revision: 1, documentId: f.document.id },
    });
    const state = await (
      await page.request.post(base + '/execute/' + f.root.id + '/start', {
        data: { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      })
    ).json();
    expect(state.status, JSON.stringify(state)).toBe('failed');
    expect(state.outputs).toBeUndefined();
    expect(state.commits).toBe(0);
    expect((await readRecords(page, base + '/execute/Graphics_List/records')).total).toBe(0);
  }
});
