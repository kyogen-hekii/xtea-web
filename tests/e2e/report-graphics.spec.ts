import { expect, test } from './support/runtime-test';
import { readFileSync } from 'node:fs';
import { PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { reportGraphicsReviewFixture } from '../fixtures/report-graphics-review';
import {
  reportGraphicsFixture,
  reportImageBase64,
  reportBarcodeCases,
} from '../fixtures/report-graphics';
import { inspectReportGraphics } from '../fixtures/report-graphics-inspection';
import { readRecords } from './support/read-records';
import { inspectPdf } from '../fixtures/pdf-inspection';
import { reportWarningOriginFixture } from '../fixtures/report-warning-origin';

test('server XF290 warns visibly for missing/unsafe images while preserving formatting, graphics, six barcodes and secure browser download', async ({
  page,
  browser,
}) => {
  const f = reportGraphicsFixture();
  const secretUrl =
    'https://r16-private-user:r16-private-password@r16-internal-host/photo.png?token=r16-query-secret#r16-fragment-secret';
  f.table.fields.find((field) => field.id === 'PHOTO')!.size = 1024;
  f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
    "row.setValueOf('PHOTO','mark.png')",
    "row.setValueOf('PHOTO'," + JSON.stringify(secretUrl) + ')',
  );
  f.report.phrases![4]!.attributes.Value +=
    '&Image(missing.png)&Image(C:\\r16-private-directory\\r16-private-image.png)';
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
  expect(download.suggestedFilename()).not.toContain('r16-');
  const outputs = page.getByRole('navigation', { name: '出力ファイル', exact: true });
  await expect(outputs.getByRole('status')).toHaveCount(3);
  await expect(outputs).toContainText('DataSourceImage');
  const log = page.getByRole('log');
  await expect(log).toContainText('DataSourceImage');
  // The owner may inspect its own definition's raw values elsewhere in Studio.
  // Only warning publication surfaces must exclude the private image values.
  await expect(outputs).not.toContainText('r16-');
  await expect(log).not.toContainText('r16-');
  await expect(outputs).toContainText('プロジェクトにファイルがありません');
  await expect(outputs).toContainText('安全でないパス');
  expect((await readRecords(page, base + '/execute/Graphics_List/records')).total).toBe(1);
  const bytes = readFileSync((await download.path())!);
  const pdf = await inspectReportGraphics(bytes);
  expect(pdf.unicodeText).toContain('日本語');
  expect(pdf.text).toContain('2026/10/01 / -1,234.56 / 9,007,199,254,740,993');
  expect(pdf.text).toContain('Runtime marker');
  expect(pdf.decoded.sort()).toEqual(reportBarcodeCases.map(([, value]) => value).sort());
  expect(pdf.operators.join('\n')).toContain('12 20 m\n200 20 l');
  expect(pdf.operators.join('\n')).toContain('220 20 cm');
  const href = (await link.getAttribute('href'))!;
  const runResponse = await page.request.get(href.split('/outputs/')[0]!);
  expect(runResponse.ok()).toBe(true);
  const runBody = await runResponse.text();
  expect(runBody).not.toContain('r16-');
  const run = JSON.parse(runBody);
  expect(run.outputs[0].warnings).toHaveLength(3);
  for (const warning of run.outputs[0].warnings) {
    await expect(outputs).toContainText(warning);
    await expect(log).toContainText(warning);
    expect(run.logs).toContain(warning);
  }
  expect(run.commits).toBe(1);
  expect(run.result.RETURN_CODE).toBe('00');
  expect(run.outputs[0].reportFunction).toEqual({ id: f.report.id, name: f.report.name });
  await expect(
    outputs.getByRole('group', { name: f.report.name + ' (' + f.report.id + ')' }),
  ).toBeVisible();
  expect(JSON.stringify(run.outputs)).not.toContain('r16-');
  const response = await page.request.get(href);
  expect(response.headers()['content-type']).toContain('application/pdf');
  expect(response.headers()['cache-control']).toBe('no-store');
  expect(response.headers()['x-content-type-options']).toBe('nosniff');
  expect(response.headers()['content-disposition']).toContain('attachment');
  expect(response.headers()['content-disposition']).not.toContain('r16-');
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

test('RV-R16-1111A-03 two child reports at the same failed image position show their own function beside each PDF without secrets', async ({
  page,
}) => {
  const f = reportWarningOriginFixture();
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Two report origins' } })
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
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const nav = page.getByRole('navigation', { name: '出力ファイル', exact: true });
  await expect(nav.getByRole('group')).toHaveCount(2);
  let run;
  for (const [index, origin] of f.origins.entries()) {
    const group = nav.getByRole('group', {
      name: origin.name + ' (' + origin.id + ')',
      exact: true,
    });
    await expect(group).toBeVisible();
    await expect(group.getByRole('status')).toContainText(origin.id);
    await expect(group.getByRole('status')).toContainText(origin.name);
    await expect(group.getByRole('status')).toContainText('句 1 / DataSourceImage 1 — ');
    const link = group.getByRole('link', {
      name: 'PDFをダウンロード (' + (index + 1) + ')',
      exact: true,
    });
    const downloading = page.waitForEvent('download');
    await link.click();
    const download = await downloading;
    expect(download.suggestedFilename()).toMatch(/^report-[\da-f-]+\.pdf$/);
    expect(download.suggestedFilename()).not.toContain('r16-');
    const bytes = readFileSync((await download.path())!);
    const pdf = await inspectPdf(bytes);
    expect(pdf.pdf.getPageCount()).toBe(1);
    expect(pdf.text).toContain(index ? 'Second output' : 'First output');
    if (!run) {
      const response = await page.request.get(
        (await link.getAttribute('href'))!.split('/outputs/')[0]!,
      );
      expect(response.ok()).toBe(true);
      const runBody = await response.text();
      expect(runBody).not.toContain('r16-');
      run = JSON.parse(runBody);
    }
    expect(run.outputs[index].warnings).toHaveLength(1);
    for (const warning of run.outputs[index].warnings) {
      await expect(group.getByRole('status')).toContainText(warning);
      await expect(page.getByRole('log')).toContainText(warning);
      expect(run.logs).toContain(warning);
    }
    await expect(group).not.toContainText('r16-');
  }
  expect(run.outputs.map((out: { reportFunction: unknown }) => out.reportFunction)).toEqual(
    f.origins,
  );
  expect(run.commits).toBe(2);
  expect(run.result.RETURN_CODE).toBe('00');
  expect((await readRecords(page, base + '/execute/' + f.listId + '/records')).total).toBe(1);
  expect(JSON.stringify({ outputs: run.outputs, logs: run.logs })).not.toContain('r16-');
  await expect(page.getByRole('log')).toContainText(f.report.id);
  await expect(page.getByRole('log')).toContainText(f.second.id);
  await expect(nav).not.toContainText('r16-');
  await expect(page.getByRole('log')).not.toContainText('r16-');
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

test('malformed barcode and invalid coordinates never deliver a PDF or commit the caller', async ({
  page,
}) => {
  for (const value of ['&Line(0;NaN;20;20)', '&Barcode(Graphics_Document.TITLE;EAN8)']) {
    const f = reportGraphicsFixture();
    f.root.scripts[0]!.text += "instance.returnMap.put('AFTER_REPORT',true);";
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
    await page.goto('/#/projects/' + project.id + '/run');
    const started = page.waitForResponse((response) =>
      response.url().endsWith('/execute/' + f.root.id + '/start'),
    );
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const state = await (await started).json();
    // XF290626–632 / XFUtility1856–1891 warns/omits native bad chunks.
    // Reviewed Web policy refuses invalid/partial output; the report owner
    // rolls back and returns99 (XF290315–354), not a terminal host failure.
    expect(state.status, JSON.stringify(state)).toBe('completed');
    expect(state.result.RETURN_CODE).toBe('99');
    expect(state.result.AFTER_REPORT).toBe(true);
    expect(state.errorDiagnostics?.length).toBeGreaterThan(0);
    await expect(page.getByRole('alert')).toBeVisible();
    expect(state.outputs ?? []).toEqual([]);
    expect(state.commits).toBe(0);
    expect((await readRecords(page, base + '/execute/Graphics_List/records')).total).toBe(0);
  }
});
