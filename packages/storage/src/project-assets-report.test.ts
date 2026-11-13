import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import type { ApplicationDefinition } from '@xtea/model';
import { ProjectStore } from './index';
import { portableReportAssetsFixture } from '../../../tests/fixtures/portable-report-assets';
import { legacyHeaderDetailXml } from '../../../tests/fixtures/header-detail-report-legacy';
import { inspectReportGraphics } from '../../../tests/fixtures/report-graphics-inspection';

function setup(form = 'web') {
  const f = portableReportAssetsFixture();
  let definition: ApplicationDefinition = f.definition;
  if (form !== 'web') {
    const xml =
      form === 'legacy' ? legacyHeaderDetailXml(f.document) : exportRuntimeFunctionsXml(f.document);
    const { bundle, sources } = importLegacyFiles({
      name: 'Portable',
      files: [{ name: 'portable.xeaf', base64: Buffer.from(xml).toString('base64') }],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    );
  }
  const directory = mkdtempSync(join(tmpdir(), 'xtea-portable390-'));
  const store = new ProjectStore(directory);
  const source = store.create({ name: 'Source' }).id;
  store.saveApplication(source, 0, definition);
  for (const [revision, asset] of f.assets.entries()) store.putAsset(source, revision, asset);
  const bundle = store.exportAssets(source);
  const target = store.create({ name: 'Restored' }).id;
  return { ...f, directory, store, source, target, bundle };
}

for (const form of ['web', 'modern', 'legacy']) {
  test(`I07 XF390 ${form}: byte-exact portability/restart consumes project font and literal/data/detail images`, async () => {
    const f = setup(form);
    f.store.importAssets(f.target, 0, 0, f.bundle);
    const store = new ProjectStore(f.directory);
    expect(store.exportAssets(f.target)).toEqual(f.bundle);
    for (const asset of f.assets) expect(store.projectAsset(f.target, asset.path)).toEqual(asset);
    const doc = store.application(f.target).definition.documents[0]!;
    expect(doc.editorSystem!.printFonts[0]!.attributes).toMatchObject({
      PDFFontName: '<CURRENT>\\fonts\\body.ttf',
      PDFEncoding: 'Identity-H',
      FutureFont: 'preserved',
    });
    expect(doc.attributes.AttachmentFile).toBe('files/evidence.bin');
    expect(store.assets(f.target).diagnostics).toContainEqual(
      expect.objectContaining({
        status: 'configured',
        location: expect.stringContaining('/PrintFont/'),
      }),
    );
    store.applyApplication(f.target, 1, doc.id);
    const state = await store.startExecution(
      f.target,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(state.status, state.error).toBe('completed');
    const pdf = await inspectReportGraphics(
      store.executionOutput(f.target, state.id, state.outputs![0]!.id, 'owner').bytes,
    );
    // Header, paragraph, footer, table caption and heading all use the restored Unicode font.
    // Bold caption/heading use the renderer's explicit second stroke.
    expect(pdf.unicodeText.match(/日本語/g)).toHaveLength(form === 'legacy' ? 5 : 7);
    // One header, paragraph, two detail cells, footer; same decoded image resource.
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
    expect(pdf.streams.some((stream) => stream.includes('beginbfchar'))).toBe(true);
    // Definition/assets remain byte-exact even after rendering; business writes are separate.
    expect(store.exportAssets(f.target)).toEqual(f.bundle);
  });
}

const failures = [
  'foreign image',
  'foreign font',
  'missing image',
  'case image',
  'unsafe image',
  'absolute folder',
  'network folder',
  'unsafe font',
  'legacy font',
  'encoding',
  'font type',
  'detail image',
  'data image',
  'detail traversal',
  'corrupt image',
  'physical detail image',
] as const;
for (const form of ['web', 'modern', 'legacy'])
  test.each(failures)(
    `I07 XF390 ${form} %s safely handles image acquisition and refuses non-image failure without foreign asset access`,
    async (kind) => {
      const f = setup(form);
      const doc = f.bundle.definition.documents[0]!;
      const report = doc.functions.find((fn) => fn.type === 'XF390')!;
      if (kind === 'foreign image' || kind === 'missing image')
        f.bundle.assets = f.bundle.assets.filter((a) => a.kind !== 'image');
      if (kind === 'foreign font')
        f.bundle.assets = f.bundle.assets.filter((a) => a.kind !== 'font');
      if (kind === 'corrupt image')
        f.bundle.assets.find((a) => a.kind === 'image')!.base64 = Buffer.from(
          f.assets[0]!.base64,
          'base64',
        )
          .subarray(0, 24)
          .toString('base64');
      if (kind === 'physical detail image')
        report.details![0]!.attributes.OrderBy = f.lines.id + '.SEQ(A)';
      if (
        kind === 'detail image' ||
        kind === 'physical detail image' ||
        kind === 'data image' ||
        kind === 'detail traversal'
      ) {
        f.store.putAsset(f.source, 3, { ...f.assets[0]!, path: 'pictures/foreign.png' });
        const root = doc.functions.find((fn) => fn.id === f.root.id)!;
        root.scripts[0]!.text = root.scripts[0]!.text.replace(
          kind === 'data image' ? "'PHOTO','mark.png'" : "'PHOTO','./mark.png'",
          kind === 'detail traversal' ? "'PHOTO','../pictures/mark.png'" : "'PHOTO','foreign.png'",
        );
      }
      if (kind === 'case image')
        report.phrases![0]!.attributes.Value = '&Image(MARK.png;0;0;12;12)';
      if (kind === 'unsafe image')
        report.phrases![0]!.attributes.Value = '&Image(../pictures/mark.png;0;0;12;12)';
      if (kind === 'absolute folder') doc.attributes.ImageFileFolder = 'C:\\private';
      if (kind === 'network folder') doc.attributes.ImageFileFolder = 'https://127.0.0.1/private';
      const font = doc.editorSystem!.printFonts[0]!.attributes;
      if (kind === 'unsafe font') font.PDFFontName = '../fonts/body.ttf';
      if (kind === 'legacy font') font.PDFFontName = 'HeiseiMin-W3';
      if (kind === 'encoding') font.PDFEncoding = 'UniJIS-UCS2-H';
      if (kind === 'font type') f.bundle.assets.find((a) => a.kind === 'font')!.kind = 'attachment';
      f.store.importAssets(f.target, 0, 0, f.bundle);
      // Source project still owns all bytes; no global/basename lookup can rescue target.
      expect(f.store.projectAsset(f.source, 'pictures/mark.png').base64).toBe(f.assets[0]!.base64);
      expect(f.store.projectAsset(f.source, 'fonts/body.ttf').base64).toBe(f.assets[1]!.base64);
      f.store.applyApplication(f.target, 1, doc.id);
      const state = await f.store.startExecution(
        f.target,
        f.root.id,
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        'owner',
      );
      const imageFailure = /image|folder|traversal/.test(kind);
      if (imageFailure) {
        expect(state.status, state.error).toBe('completed');
        expect(state.result?.RETURN_CODE).toBe('00');
        expect(state.commits).toBe(1);
        expect(state.outputs).toHaveLength(1);
        expect(state.outputs![0]!.warnings!.length).toBeGreaterThan(0);
        expect(state.logs).toEqual(expect.arrayContaining(state.outputs![0]!.warnings!));
        expect(f.store.applicationList(f.target, 'Portable_List', {}, 'owner').total).toBe(1);
        const pdf = await inspectReportGraphics(
          f.store.executionOutput(f.target, state.id, state.outputs![0]!.id, 'owner').bytes,
        );
        expect(pdf.pdf.getPageCount()).toBe(1);
        expect(pdf.unicodeText).toContain('日本語');
        const remaining =
          kind === 'case image' || kind === 'unsafe image'
            ? 4
            : kind === 'detail image' ||
                kind === 'physical detail image' ||
                kind === 'detail traversal'
              ? 3
              : kind === 'data image'
                ? 4
                : 0;
        expect(pdf.operators.join('\n').match(/\/Image-[\d]+ Do/g) ?? []).toHaveLength(remaining);
        if (remaining) {
          const image = pdf.pdf.context
            .enumerateIndirectObjects()
            .find(
              ([, object]) =>
                object instanceof PDFRawStream &&
                object.dict.get(PDFName.of('Subtype'))?.toString() === '/Image',
            )![1] as PDFRawStream;
          expect([...decodePDFRawStream(image).decode()]).toEqual([255, 0, 0, 255, 0, 0]);
        }
        // Unlike phrase chunks, native detail-cell failures retain filename text.
        if (
          !remaining ||
          kind === 'detail image' ||
          kind === 'physical detail image' ||
          kind === 'detail traversal'
        ) {
          const fallback =
            kind === 'detail image' || kind === 'physical detail image'
              ? 'foreign.png'
              : kind === 'detail traversal'
                ? '../pictures/mark.png'
                : './mark.png';
          expect(pdf.text.split(fallback)).toHaveLength(3);
          expect(state.outputs![0]!.warnings).toEqual(
            expect.arrayContaining([
              expect.stringMatching(/表 1 \/ 行 \d+ \/ 列 1 \/ DataSourceImage 1 — /),
            ]),
          );
          expect(JSON.stringify(state.outputs![0]!.warnings)).not.toContain(fallback);
          // Original fixture font/size remains Japanese-only BODY/8. Native
          // Cell(filename) uses Helvetica/12/normal instead, preserving Japanese
          // captions/headings and preventing a false missing-glyph report error.
          expect(report.details![0]!.attributes.FontID).toBe('BODY');
          expect(report.details![0]!.attributes.FontSize).toBe('8');
          expect(report.details![0]!.name).toBe(form === 'legacy' ? '' : '日本語');
          expect(report.details![0]!.columns[0]!.caption).toBe('日本語');
          expect(pdf.operators.join('\n')).toMatch(/\/Helvetica-[\d]+ 12 Tf/);
          expect(pdf.unicodeText.match(/日本語/g)).toHaveLength(form === 'legacy' ? 5 : 7);
        }
      } else {
        // XF390:188–201 catches font/render exceptions and returns99; this is
        // not an invocation authorization denial. Asset isolation below remains mandatory.
        expect(state.status).toBe('completed');
        expect(state.result?.RETURN_CODE).toBe('99');
        expect(state.logs.join('\n')).toMatch(/PDF/);
        expect(state.commits).toBe(0);
        expect(state.outputs ?? []).toEqual([]);
        expect(f.store.applicationList(f.target, 'Portable_List', {}, 'owner').total).toBe(0);
      }
      expect(f.store.exportAssets(f.target)).toEqual(f.bundle);
    },
  );
