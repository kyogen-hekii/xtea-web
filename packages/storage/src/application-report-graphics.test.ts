import { expect, test } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { PDFDict, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import sharp from 'sharp';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { reportDefinition, type ApplicationDefinition, type ProjectAsset } from '@xtea/model';
import { ProjectStore } from './index';
import { renderReportPdf } from './application-report-pdf';
import { inspectReportGraphics } from '../../../tests/fixtures/report-graphics-inspection';
import {
  reportGraphicsFixture,
  reportImageBase64,
  reportBarcodeCases,
} from '../../../tests/fixtures/report-graphics';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';

const assets = (): ProjectAsset[] => [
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
function setup(change?: (f: ReturnType<typeof reportGraphicsFixture>) => void, imported = false) {
  const f = reportGraphicsFixture();
  change?.(f);
  let definition: ApplicationDefinition = f.definition;
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: 'Graphics',
      files: [
        {
          name: 'graphics.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
        },
      ],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    );
  }
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-graphics-')));
  const id = store.create({ name: 'Graphics' }).id;
  assets().forEach((asset, revision) => store.putAsset(id, revision, asset));
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, definition.documents[0]!.id);
  const start = () =>
    store.startExecution(
      id,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
  return { ...f, store, id, start };
}
test('default ProjectStore composes I08 formatting, active-connection labels, project assets, geometry, styles and six actual barcodes', async () => {
  const f = setup();
  const state = await f.start();
  expect(state.status, state.error).toBe('completed');
  const bytes = f.store.executionOutput(f.id, state.id, state.outputs![0]!.id, 'owner').bytes;
  const inspected = await inspectReportGraphics(bytes);
  expect(inspected.decoded.sort()).toEqual(reportBarcodeCases.map(([, value]) => value).sort());
  expect(inspected.unicodeText).toContain('日本語');
  expect(inspected.text).toContain('2026/10/01 / -1,234.56 / 9,007,199,254,740,993');
  expect(inspected.text).toContain('Runtime marker');
  expect(inspected.operators.join('\n')).toContain('12 20 m');
  expect(inspected.operators.join('\n')).toContain('200 20 l');
  const fonts: string[] = [];
  for (const [, obj] of inspected.pdf.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict)) continue;
    const name = obj.get(PDFName.of('BaseFont'));
    if (name) fonts.push(name.toString());
  }
  expect(fonts.join('|')).toContain('Helvetica-Bold');
  expect(fonts.join('|')).toContain('Helvetica-Oblique');
  const cmap = inspected.streams.find((s) => s.includes('begincmap'))!;
  for (const char of ['65E5', '672C', '8A9E']) expect(cmap.toUpperCase()).toContain(char);
  expect(inspected.operators.join('\n')).toContain('24.25'); // synthetic custom-font bold
  expect(inspected.operators.join('\n')).toContain('0.5 w'); // underline
  const images = inspected.pdf.context
    .enumerateIndirectObjects()
    .filter(
      ([, obj]) =>
        obj instanceof PDFRawStream && obj.dict.get(PDFName.of('Subtype'))?.toString() === '/Image',
    );
  expect(images.length).toBe(1); // same project bytes embedded once, drawn by both commands
  expect(inspected.operators.join('\n').match(/\/Image-[\d]+ Do/g)).toHaveLength(2);
  const operators = inspected.operators.join('\n');
  const anchor = /1 0 0 1 ([\d.]+) ([\d.]+) Tm\n<416E63686F72>/.exec(operators)!;
  const placements = [
    ...operators.matchAll(
      /1 0 0 1 ([\d.]+) ([\d.]+) cm\n1 0 0 1 0 0 cm\n(?:40 0 0 20|20 0 0 10) 0 0 cm/g,
    ),
  ];
  expect(Number(placements[0]![1])).toBeCloseTo(Number(anchor[1]) + 38.016 + 4);
  expect(Number(placements[0]![2])).toBe(Number(anchor[2]) - 3);
  // The first image's +4 X offset does not advance the following chunk.
  expect(Number(placements[1]![1])).toBeCloseTo(Number(anchor[1]) + 38.016 + 40 - 2);
  expect(Number(placements[1]![2])).toBe(Number(anchor[2]) + 5);
  const rgbImage = images.find(
    ([, obj]) =>
      (obj as PDFRawStream).dict.get(PDFName.of('ColorSpace'))?.toString() === '/DeviceRGB',
  )![1] as PDFRawStream;
  expect([...decodePDFRawStream(rgbImage).decode()]).toEqual([255, 0, 0, 255, 0, 0]);
  expect(state.commits).toBe(1);
});

test.each([
  ['bad barcode', '&Barcode(Graphics_Document.TITLE;EAN8)'],
  ['out of page', '&Image(mark.png;-900;0;20;20)'],
  ['bad coordinates', '&Line(0;NaN;20;20)'],
] as const)('%s fails without output or caller-row commit', async (_, value) => {
  const f = setup((f) => {
    f.report.phrases![4]!.attributes.Value = value;
  });
  const state = await f.start();
  // XF290:148–161,315–329 returns renderer-error99 while rolling back its caller.
  expect(state.status, state.error).toBe('completed');
  expect(state.result?.RETURN_CODE).toBe('99');
  expect(state.logs.join('\n')).not.toBe('');
  expect(state.outputs ?? []).toEqual([]);
  expect(state.commits).toBe(0);
  expect(f.store.applicationList(f.id, 'Graphics_List', {}, 'owner').total).toBe(0);
});

test('native missing/unknown datasource keywords and HEADER Barcode are excluded without encoding', async () => {
  const f = setup((f) => {
    f.report.phrases![0]!.attributes.Value = '&Text(Heading)&Barcode(Graphics_Document.TITLE;EAN8)';
    f.report.phrases![1]!.attributes.FontID = 'BODY';
    f.report.phrases![1]!.attributes.Value =
      '&Text(Visible)&DataSource(other.MISSING)&DataSourceImage(other.MISSING)&Barcode(other.MISSING)';
  });
  const state = await f.start();
  expect(state.status, state.error).toBe('completed');
  const bytes = f.store.executionOutput(f.id, state.id, state.outputs![0]!.id, 'owner').bytes;
  expect((await inspectPdf(bytes)).text).toContain('Visible');
});

test.each([false, true])(
  'same-name foreign project images cannot satisfy the current project namespace (imported=%s)',
  async (imported) => {
    const f = setup(undefined, imported);
    const other = f.store.create({ name: 'Other asset owner' }).id;
    assets().forEach((asset, revision) => f.store.putAsset(other, revision, asset));
    f.store.removeAsset(f.id, 2, 'pictures/mark.png');
    const state = await f.start();
    expect(state.status, state.error).toBe('completed');
    expect(state.outputs![0]!.warnings).toEqual([
      expect.stringContaining('プロジェクトにファイルがありません'),
      expect.stringContaining('プロジェクトにファイルがありません'),
    ]);
    const pdf = await inspectPdf(
      f.store.executionOutput(f.id, state.id, state.outputs![0]!.id, 'owner').bytes,
    );
    expect(pdf.operators.join('\n')).not.toMatch(/\/Image-[\d]+ Do/);
    expect(state.commits).toBe(1);
    expect(f.store.applicationList(f.id, 'Graphics_List', {}, 'owner').total).toBe(1);
  },
);

test('all five block font styles and per-block sizes reach PDF font/text operators', async () => {
  const f = reportGraphicsFixture();
  const base = f.report.phrases![4]!;
  f.report.phrases = ['NORMAL', 'BOLD', 'ITALIC', 'BOLDITALIC', 'UNDERLINE'].map((style, i) => ({
    id: style,
    attributes: {
      ...base.attributes,
      Value: '&Text(Styled)',
      FontStyle: style,
      FontSize: String([8, 10, 12, 24, 40][i]),
    },
  }));
  const pdf = await inspectPdf(
    await renderReportPdf({
      document: f.document,
      fn: f.report,
      definition: reportDefinition(f.document, f.report),
      assets: [],
      text: () => ({ text: 'Styled' }),
    }),
  );
  const ops = pdf.operators.join('\n');
  for (const size of [8, 10, 12, 24, 40]) expect(ops).toContain(' ' + size + ' Tf');
  for (const name of [
    'Helvetica-',
    'Helvetica-Bold-',
    'Helvetica-Oblique-',
    'Helvetica-BoldOblique-',
  ])
    expect(ops).toContain('/' + name);
  expect(ops).toContain('0.5 w');
});

test('PNG/JPEG/GIF/WebP assets use real decoded bytes, native aspect/default scaling and signed offsets', async () => {
  const f = reportGraphicsFixture();
  const phrase = f.report.phrases![4]!;
  f.report.phrases = [phrase];
  for (const codec of ['png', 'jpeg', 'gif', 'webp'] as const) {
    const encoded = await sharp({
      create: { width: 20, height: 10, channels: 3, background: 'red' },
    })
      [codec]()
      .toBuffer();
    phrase.attributes.Value = `&Text(A)&Image(mark.${codec};4;-3;40;40)&Image(mark.${codec})`;
    const bytes = await renderReportPdf({
      document: f.document,
      fn: f.report,
      definition: reportDefinition(f.document, f.report),
      assets: [
        {
          ...assets()[0]!,
          path: 'pictures/mark.' + codec,
          mime: 'image/' + codec,
          base64: encoded.toString('base64'),
        },
      ],
      graphics: (await import('./application-report-graphics')).renderReportGraphic,
      text: (t) => ({ text: t.args[0]! }),
    });
    const inspected = await inspectPdf(bytes);
    expect(inspected.operators[0]).toContain('40 0 0 20 0 0 cm');
    expect(inspected.operators[0]).toContain('20 0 0 10 0 0 cm');
  }
});
