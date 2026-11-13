import { expect, test } from './support/runtime-test';
import { readFileSync } from 'node:fs';
import { PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { portableReportAssetsFixture } from '../fixtures/portable-report-assets';
import { inspectReportGraphics } from '../fixtures/report-graphics-inspection';
import { chooseFiles, reloadSettled } from './support/settle';
import { readRecords } from './support/read-records';

test('I07 portable XF390 fonts/images/attachment references survive UI package import/reload and feed the real PDF consumer', async ({
  page,
  browser,
}) => {
  const f = portableReportAssetsFixture();
  const create = async (name: string) =>
    (await (await page.request.post('/api/projects', { data: { name } })).json()).project
      .id as string;
  const source = await create('Portable XF390 source');
  const target = await create('Portable XF390 restored');
  const base = '/api/projects/' + source;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  for (const [revision, asset] of f.assets.entries())
    expect((await page.request.put(base + '/assets', { data: { revision, asset } })).ok()).toBe(
      true,
    );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#/projects/' + source);
  await page.getByText('プロジェクトのファイル（画像・フォント・添付）', { exact: true }).click();
  const exporting = page.waitForEvent('download');
  await page.getByRole('button', { name: '定義・ファイルを書き出す' }).click();
  const bytes = readFileSync((await (await exporting).path())!);
  const bundle = JSON.parse(bytes.toString());
  for (const asset of f.assets)
    expect(bundle.assets.find((a: { path: string }) => a.path === asset.path)).toEqual(asset);
  await page.goto('/#/projects/' + target);
  await page.getByText('プロジェクトのファイル（画像・フォント・添付）', { exact: true }).click();
  page.once('dialog', (dialog) => dialog.accept());
  await chooseFiles(page.getByLabel('可搬パッケージを取り込む'), {
    name: 'report-assets.json',
    mimeType: 'application/json',
    buffer: bytes,
  });
  await expect(page.getByLabel('可搬パッケージを取り込む')).toBeHidden();
  await reloadSettled(page);
  const restored = '/api/projects/' + target;
  expect(await (await page.request.get(restored + '/assets/portable')).json()).toEqual(bundle);
  const inventory = await (await page.request.get(restored + '/assets')).json();
  expect(inventory.diagnostics).toContainEqual(
    expect.objectContaining({
      status: 'configured',
      location: expect.stringContaining('/PrintFont/'),
    }),
  );
  for (const asset of f.assets)
    expect(
      await (
        await page.request.get(restored + '/assets/download?path=' + encodeURIComponent(asset.path))
      ).body(),
    ).toEqual(Buffer.from(asset.base64, 'base64'));
  const plan = await (
    await page.request.get(restored + '/application/plan/' + f.document.id)
  ).json();
  const applied = await page.request.post(restored + '/application/apply', {
    data: { revision: 1, documentId: f.document.id, planToken: plan.planToken },
  });
  expect(applied.ok(), await applied.text()).toBe(true);
  await page.goto('/#/projects/' + target + '/run');
  // Apply was issued by another client; reload the mounted Studio's applied-state snapshot.
  await reloadSettled(page);
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
  await expect(link).toBeVisible();
  const downloading = page.waitForEvent('download');
  await link.click();
  const pdf = await inspectReportGraphics(readFileSync((await (await downloading).path())!));
  expect(pdf.unicodeText.match(/日本語/g)).toHaveLength(7);
  expect(pdf.operators.join('\n').match(/\/Image-[\d]+ Do/g)).toHaveLength(5);
  const images = pdf.pdf.context
    .enumerateIndirectObjects()
    .flatMap(([, object]) =>
      object instanceof PDFRawStream &&
      object.dict.get(PDFName.of('Subtype'))?.toString() === '/Image' &&
      object.dict.get(PDFName.of('ColorSpace'))?.toString() === '/DeviceRGB'
        ? [[...decodePDFRawStream(object).decode()]]
        : [],
    );
  expect(images).toEqual([[255, 0, 0, 255, 0, 0]]);
  expect(
    pdf.pdf.context
      .enumerateIndirectObjects()
      .some(([, object]) => object.toString().includes('/FontFile2')),
  ).toBe(true);
  const href = new URL((await link.getAttribute('href'))!, page.url()).href;
  expect((await page.request.get(href.replace(target, source))).status()).toBe(404);
  const foreign = await browser.newContext();
  try {
    expect((await foreign.request.get(href)).status()).toBe(404);
  } finally {
    await foreign.close();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('I07 XF390 consumer warns for missing/foreign images and unsafe paths but rejects font failures atomically', async ({
  page,
}) => {
  const create = async () =>
    (
      await (
        await page.request.post('/api/projects', { data: { name: 'Rejected portable report' } })
      ).json()
    ).project.id as string;
  const source = await create();
  const original = portableReportAssetsFixture();
  // Foreign project deliberately owns every needed asset under identical identities.
  for (const [revision, asset] of original.assets.entries())
    expect(
      (
        await page.request.put(`/api/projects/${source}/assets`, { data: { revision, asset } })
      ).ok(),
    ).toBe(true);
  for (const kind of [
    'foreign image',
    'foreign font',
    'unsafe image',
    'network folder',
    'encoding',
  ]) {
    const f = portableReportAssetsFixture();
    f.root.scripts[0]!.text += "instance.returnMap.put('AFTER_REPORT',true);";
    if (kind === 'unsafe image')
      f.report.phrases![0]!.attributes.Value = '&Image(../pictures/mark.png;0;0;12;12)';
    if (kind === 'network folder')
      f.document.attributes.ImageFileFolder = 'https://127.0.0.1/private';
    if (kind === 'encoding')
      f.document.editorSystem!.printFonts[0]!.attributes.PDFEncoding = 'UniJIS-UCS2-H';
    const target = await create();
    const base = '/api/projects/' + target;
    const assets = f.assets.filter(
      (a) =>
        !(kind === 'foreign image' && a.kind === 'image') &&
        !(kind === 'foreign font' && a.kind === 'font'),
    );
    expect(
      (
        await page.request.put(base + '/assets/portable', {
          data: {
            revision: 0,
            definitionRevision: 0,
            bundle: { format: 'xtea-project-assets', version: 1, definition: f.definition, assets },
          },
        })
      ).ok(),
    ).toBe(true);
    const plan = await (await page.request.get(base + '/application/plan/' + f.document.id)).json();
    const applied = await page.request.post(base + '/application/apply', {
      data: { revision: 1, documentId: f.document.id, planToken: plan.planToken },
    });
    expect(applied.ok(), await applied.text()).toBe(true);
    await page.goto('/#/projects/' + target + '/run');
    const started = page.waitForResponse((response) =>
      response.url().endsWith('/execute/' + f.root.id + '/start'),
    );
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const state = await (await started).json();
    if (kind.includes('image') || kind.includes('folder')) {
      expect(state.status, JSON.stringify(state)).toBe('completed');
      expect(state.result.RETURN_CODE).toBe('00');
      expect(state.result.AFTER_REPORT).toBe(true);
      expect(state.outputs).toHaveLength(1);
      expect(state.outputs[0].warnings.length).toBeGreaterThan(0);
      expect(state.logs).toEqual(expect.arrayContaining(state.outputs[0].warnings));
      expect(state.commits).toBe(1);
      expect((await readRecords(page, base + '/execute/Portable_List/records')).total).toBe(1);
      const response = await page.request.get(
        base + '/execute/runs/' + state.id + '/outputs/' + state.outputs[0].id,
      );
      const pdf = await inspectReportGraphics(await response.body());
      expect(pdf.pdf.getPageCount()).toBe(1);
      expect(pdf.unicodeText).toContain('日本語');
      expect(pdf.operators.join('\n').match(/\/Image-[\d]+ Do/g) ?? []).toHaveLength(
        kind === 'unsafe image' ? 4 : 0,
      );
      if (kind !== 'unsafe image') {
        expect(pdf.text.split('./mark.png')).toHaveLength(3);
        expect(pdf.operators.join('\n')).toMatch(/\/Helvetica-[\d]+ 12 Tf/);
        expect(pdf.unicodeText.match(/日本語/g)).toHaveLength(7);
      }
    } else {
      // Session671–682 natively substitutes fonts. Reviewed I07 refuses
      // substitution, but that report error still returns99 to the caller
      // (XF390493–532; coordinator clarification recorded in RTF.md).
      expect(state.status, JSON.stringify(state)).toBe('completed');
      expect(state.result.RETURN_CODE).toBe('99');
      expect(state.logs.join('\n')).toMatch(/PDF/);
      expect(state.result.AFTER_REPORT).toBe(true);
      await expect(page.getByRole('alert').filter({ hasText: /PDF/ })).toBeVisible();
      expect(state.outputs ?? []).toEqual([]);
      expect(state.commits).toBe(0);
      expect((await readRecords(page, base + '/execute/Portable_List/records')).total).toBe(0);
    }
  }
});
