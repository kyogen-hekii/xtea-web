import { expect, test } from 'vitest';
import { applicationFromLegacy, importLegacyFiles, exportRuntimeFunctionsXml } from './index';
import { assetDiagnostics, editorSystemOf } from '@xtea/model';

test('native font/image/attachment references and unknown font attributes share Web inspection model', () => {
  const xml =
    '<System Name="Assets" ImageFileFolder="&lt;CURRENT&gt;\\images"><PrintFont ID="FONT" FontName="Body" PDFFontName="fonts/body.ttf" PDFEncoding="Identity-H" Future="keep"/><Table ID="T"><Field ID="ID" Type="INTEGER"/><Field ID="PHOTO" Type="VARCHAR" TypeOptions="IMAGE"/><Key Type="PK" Fields="ID"/></Table><Function ID="PRINT" Type="XF290" PrimaryTable="T"><Phrase Block="HEADER" Value="&amp;Image(pixel.png;0;0;1;1)" FontID="FONT" FutureAttachment="files/a.bin"/></Function></System>';
  const imported = importLegacyFiles({
    name: 'Assets',
    files: [{ name: 'assets.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const definition = applicationFromLegacy(
    imported.bundle,
    Object.fromEntries(imported.sources.map((source) => [source.document.id, source.tree])),
  );
  const doc = definition.documents[0]!;
  expect(editorSystemOf(doc).printFonts[0]!.attributes).toMatchObject({
    PDFFontName: 'fonts/body.ttf',
    PDFEncoding: 'Identity-H',
    Future: 'keep',
  });
  expect(
    assetDiagnostics(definition, [{ path: 'images/pixel.png' }, { path: 'fonts/body.ttf' }]).some(
      (entry) => entry.reference === 'pixel.png' && entry.status === 'resolved',
    ),
  ).toBe(true);
  const exported = exportRuntimeFunctionsXml(doc);
  expect(exported).toContain('Future="keep"');
  expect(exported).toContain('FutureAttachment="files/a.bin"');
  expect(exported).toContain('PDFEncoding="Identity-H"');
});
