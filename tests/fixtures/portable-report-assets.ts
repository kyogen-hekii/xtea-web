import { newField, type ProjectAsset } from '@xtea/model';
import { headerDetailReportFixture } from './header-detail-report';
import { readFileSync } from 'node:fs';
import { reportImageBase64 } from './report-graphics';

/** System:116–118,164–168; XF390:898–901,981–984,1092,1136.
 * All three asset kinds are portable; native XF390 draws images/fonts, not attachments. */
export function portableReportAssetsFixture() {
  const f = headerDetailReportFixture('Portable', false, 2);
  f.report.attributes.PageSize = 'A4';
  f.document.attributes.ImageFileFolder = '<CURRENT>\\pictures';
  f.document.attributes.AttachmentFile = 'files/evidence.bin';
  f.document.editorSystem!.printFonts[0]!.attributes = {
    ID: 'BODY',
    FontName: 'Portable body',
    PDFFontName: '<CURRENT>\\fonts\\body.ttf',
    PDFEncoding: 'Identity-H',
    FutureFont: 'preserved',
  };
  for (const table of [f.table, f.lines])
    table.fields.push({ ...newField('PHOTO', 'Photo'), attributes: { TypeOptions: 'IMAGE' } });
  f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
    "row.setValueOf('KEY'",
    "row.setValueOf('PHOTO','mark.png');row.setValueOf('KEY'",
  ).replace(
    "line.setValueOf('OWNER'",
    "line.setValueOf('PHOTO','./mark.png');line.setValueOf('OWNER'",
  );
  f.report.phrases![0]!.attributes.Value = '&Text(日本語)&Image(mark.png;0;0;12;12)';
  f.report.phrases![1]!.attributes.Value = `&Text(日本語)&DataSourceImage(${f.table.id}.PHOTO;0;0;12;12)`;
  f.report.phrases![2]!.attributes.Value = '&Text(日本語)&Image(.\\mark.png;0;0;12;12)';
  f.first.name = '日本語';
  f.first.attributes.RowNoWidth = '0';
  f.first.columns = [
    {
      source: f.lines.id + '.PHOTO',
      caption: '日本語',
      options: '',
      visible: true,
      attributes: { Width: '12' },
    },
  ];
  f.report.details = [f.first];
  const assets: ProjectAsset[] = [
    {
      path: 'pictures/mark.png',
      name: 'mark.png',
      kind: 'image',
      mime: 'image/png',
      metadata: { NativeImage: { unknown: ['keep', 1] } },
      base64: reportImageBase64,
    },
    {
      path: 'fonts/body.ttf',
      name: 'body.ttf',
      kind: 'font',
      mime: 'font/ttf',
      metadata: { PDFEncoding: 'Identity-H', Unknown: 'font' },
      base64: readFileSync(
        new URL('./fonts/noto-sans-jp-three-glyphs.ttf', import.meta.url),
      ).toString('base64'),
    },
    {
      path: 'files/evidence.bin',
      name: 'evidence.bin',
      kind: 'attachment',
      mime: 'application/octet-stream',
      metadata: { NativeAttachment: true },
      base64: Buffer.from([0, 255, 13, 10, 128]).toString('base64'),
    },
  ];
  return { ...f, assets };
}
