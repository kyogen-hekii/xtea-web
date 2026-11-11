import { expect, test } from 'vitest';
import sharp from 'sharp';
import { PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { reportDefinition, type ProjectAsset } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { reportGraphicsFixture, reportImageBase64 } from '../../../tests/fixtures/report-graphics';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import { renderReportPdf } from './application-report-pdf';
import { renderReportGraphic } from './application-report-graphics';

const mark: ProjectAsset = {
  path: 'pictures/mark.png',
  name: 'mark.png',
  kind: 'image',
  mime: 'image/png',
  metadata: {},
  base64: reportImageBase64,
};
const survivor = '&Image(<CURRENT>/pictures/mark.png;2;-1;12;6)';
const cases = [
  { name: 'missing', ref: 'absent.png', reason: 'プロジェクトにファイルがありません' },
  { name: 'case mismatch', ref: 'MARK.png', reason: '表記が一致しません' },
  {
    name: 'Unicode mismatch',
    ref: 'e\u0301.png',
    reason: '表記が一致しません',
    extra: [{ ...mark, path: 'pictures/é.png' }],
  },
  {
    name: 'ambiguous snapshot',
    ref: 'bad.png',
    reason: '曖昧',
    extra: [
      { ...mark, path: 'pictures/bad.png' },
      { ...mark, path: 'pictures/BAD.png' },
    ],
  },
  { name: 'parent traversal', ref: '../pictures/mark.png', reason: '安全でないパス' },
  { name: 'drive path', ref: 'C:\\secret.png', reason: '安全でないパス' },
  { name: 'absolute path', ref: '/private/secret.png', reason: '安全でないパス' },
  { name: 'UNC path', ref: '\\\\host\\secret.png', reason: '安全でないパス' },
  { name: 'http URL', ref: 'http://127.0.0.1/image.png', reason: '安全でないパス' },
  { name: 'https URL', ref: 'https://127.0.0.1/image.png', reason: '安全でないパス' },
  {
    name: 'credentialed signed URL',
    ref: 'https://r16-private-user:r16-private-password@r16-internal-host/photo.png?token=r16-query-secret#r16-fragment-secret',
    reason: '安全でないパス',
  },
  {
    name: 'private host directory',
    ref: 'C:\\r16-private-directory\\r16-private-image.png',
    reason: '安全でないパス',
  },
  { name: 'absolute folder', ref: 'absent.png', folder: 'C:\\private', reason: '安全でないパス' },
  {
    name: 'network folder',
    ref: 'absent.png',
    folder: 'http://127.0.0.1/private',
    reason: '安全でないパス',
  },
  {
    name: 'non-image asset',
    ref: 'bad.png',
    reason: 'PNG/JPEG/GIF/WebP',
    extra: [{ ...mark, path: 'pictures/bad.png', kind: 'attachment' as const }],
  },
  {
    name: 'unsupported codec',
    ref: 'bad.png',
    reason: 'PNG/JPEG/GIF/WebP',
    extra: [{ ...mark, path: 'pictures/bad.png', mime: 'image/svg+xml' }],
  },
  // These snapshot cases cannot be uploaded by current asset validation, but
  // the shared renderer must remain safe for migrated/corrupt byte inventories.
  {
    name: 'empty bytes',
    ref: 'bad.png',
    reason: 'バイト列が空',
    extra: [{ ...mark, path: 'pictures/bad.png', base64: '' }],
  },
  {
    name: 'signature mismatch',
    ref: 'bad.png',
    reason: '署名が形式と一致しません',
    extra: [
      { ...mark, path: 'pictures/bad.png', base64: Buffer.from('not a PNG').toString('base64') },
    ],
  },
  {
    name: 'undecodable PNG',
    ref: 'bad.png',
    reason: '画像を読み込めません',
    extra: [
      {
        ...mark,
        path: 'pictures/bad.png',
        base64: Buffer.from(reportImageBase64, 'base64').subarray(0, 24).toString('base64'),
      },
    ],
  },
] as const;

function fixture(imported: boolean, value: string, folder = '<CURRENT>/pictures') {
  const f = reportGraphicsFixture();
  f.document.attributes.ImageFileFolder = folder;
  f.report.attributes.PageSize = 'A6';
  f.report.attributes.Margins = '20;20;20;20';
  const header = f.report.phrases![0]!;
  const body = f.report.phrases![4]!;
  f.report.phrases = [
    {
      ...header,
      attributes: {
        ...header.attributes,
        FontID: 'BODY',
        Value: '&Text(Header)' + survivor + value,
      },
    },
    {
      ...body,
      attributes: {
        ...body.attributes,
        FontStyle: 'NORMAL',
        Value: '&Text(Before)' + survivor + value + '&Text(After)' + survivor + value,
      },
    },
    {
      ...body,
      id: 'pages',
      attributes: {
        ...body.attributes,
        FontStyle: 'NORMAL',
        Value: '&Text(' + 'Line\n'.repeat(55) + 'Tail)',
      },
    },
  ];
  if (!imported) return { document: f.document, fn: f.report };
  const { bundle, sources } = importLegacyFiles({
    name: 'Image recovery',
    files: [
      {
        name: 'images.xeaf',
        base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
      },
    ],
  });
  const definition = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  );
  const document = definition.documents[0]!;
  return { document, fn: document.functions.find((fn) => fn.type === 'XF290')! };
}
async function render(
  imported: boolean,
  value: string,
  ref: string,
  assets: ProjectAsset[],
  folder?: string,
) {
  const { document, fn } = fixture(imported, value, folder);
  const warnings: string[] = [];
  const bytes = await renderReportPdf({
    document,
    fn,
    definition: reportDefinition(document, fn),
    assets,
    text: (token) => ({ text: token.args[0] ?? '' }),
    externalValue: () => ref,
    graphics: renderReportGraphic,
    warning: (message) => warnings.push(message),
  });
  return { ...(await inspectPdf(bytes)), warnings };
}
function pixels(pdf: Awaited<ReturnType<typeof inspectPdf>>['pdf']) {
  return pdf.context
    .enumerateIndirectObjects()
    .flatMap(([, obj]) =>
      obj instanceof PDFRawStream && obj.dict.get(PDFName.of('Subtype'))?.toString() === '/Image'
        ? [[...decodePDFRawStream(obj).decode()]]
        : [],
    );
}
for (const route of ['Web', 'imported'] as const) {
  for (const kind of ['Image', 'DataSourceImage'] as const) {
    test.each(cases)(
      `R16 ${route} ${kind} $name warns and omits exactly the unavailable chunks`,
      async (entry) => {
        const ref = entry.ref;
        const value =
          kind === 'Image'
            ? `&Image(${ref};3;-4;20;10)`
            : '&DataSourceImage(Graphics_Document.PHOTO;3;-4;20;10)';
        const assets = [mark, ...('extra' in entry ? entry.extra : [])];
        const folder = 'folder' in entry ? entry.folder : undefined;
        const actual = await render(route === 'imported', value, ref, assets, folder);
        const baseline = await render(route === 'imported', '', ref, assets, folder);
        expect(actual.warnings).toHaveLength(3);
        for (const warning of actual.warnings) {
          expect(warning).toMatch(new RegExp('句 \\d+ / ' + kind + ' \\d+ — '));
          expect(warning).toContain(entry.reason);
          expect(warning).not.toContain(ref);
          expect(warning).not.toContain('r16-');
        }
        // Real PDF evidence: identical page layout/operators to explicit omission,
        // same ordering/offsets of all surviving text/images (including repeated header).
        expect(actual.pdf.getPageCount()).toBeGreaterThan(1);
        expect(actual.pdf.getPageCount()).toBe(baseline.pdf.getPageCount());
        expect(actual.operators).toEqual(baseline.operators);
        expect(actual.text).toContain('BeforeAfter');
        expect(actual.text).toContain('Tail');
        expect(pixels(actual.pdf)).toEqual([[255, 0, 0, 255, 0, 0]]);
      },
    );
  }
  test(`R16 ${route} blank datasource image warns without a placeholder or layout shift`, async () => {
    const actual = await render(
      route === 'imported',
      '&DataSourceImage(Graphics_Document.PHOTO)',
      '',
      [mark],
    );
    const baseline = await render(route === 'imported', '', '', [mark]);
    expect(actual.warnings).toHaveLength(3);
    expect(
      actual.warnings.every(
        (w) => /句 \d+ \/ DataSourceImage \d+ — /.test(w) && w.includes('安全でないパス'),
      ),
    ).toBe(true);
    expect(actual.operators).toEqual(baseline.operators);
    expect(pixels(actual.pdf)).toEqual([[255, 0, 0, 255, 0, 0]]);
  });
  test(`R16 ${route} aggregate image budget remains a fatal report error`, async () => {
    const bytes = await sharp({
      create: { width: 3500, height: 3500, channels: 3, background: 'red' },
    })
      .png()
      .toBuffer();
    const assets = [
      mark,
      ...['one', 'two', 'three'].map((name) => ({
        ...mark,
        path: `pictures/${name}.png`,
        base64: bytes.toString('base64'),
      })),
    ];
    await expect(
      render(
        route === 'imported',
        ['one', 'two', 'three'].map((name) => `&Image(${name}.png;0;0;1;1)`).join(''),
        '',
        assets,
      ),
    ).rejects.toThrow('合計画素数上限32Mi');
  });
  test(`R16 ${route} per-image pixel refusal is recoverable but external-value errors are not`, async () => {
    const large = await sharp({
      create: { width: 4097, height: 4096, channels: 3, background: 'red' },
    })
      .png()
      .toBuffer();
    const actual = await render(route === 'imported', '&Image(bad.png)', '', [
      mark,
      { ...mark, path: 'pictures/bad.png', base64: large.toString('base64') },
    ]);
    expect(actual.warnings).toHaveLength(3);
    expect(actual.warnings[0]).toContain('画素数上限16Mi');
    expect(actual.operators).toEqual(
      (await render(route === 'imported', '', '', [mark])).operators,
    );
    const { document, fn } = fixture(
      route === 'imported',
      '&DataSourceImage(Graphics_Document.PHOTO)',
    );
    await expect(
      renderReportPdf({
        document,
        fn,
        definition: reportDefinition(document, fn),
        assets: [mark],
        text: (t) => ({ text: t.args[0] ?? '' }),
        graphics: renderReportGraphic,
        externalValue: () => {
          throw Error('external value failed');
        },
      }),
    ).rejects.toThrow('external value failed');
  });
}
