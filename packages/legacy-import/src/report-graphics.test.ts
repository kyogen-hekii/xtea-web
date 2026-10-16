import { expect, test } from 'vitest';
import {
  functionDefinitionProblems,
  modelDocumentSchema,
  reportDefinition,
  reportExpressionProblems,
  reportTokens,
} from '@xtea/model';
import { applicationFromLegacy, exportRuntimeFunctionsXml, importLegacyFiles } from './index';
const expression =
  '&Text(A (B);literal)&DataSource(R.ID;a1)&DataSourceImage(R.PHOTO;-3;4;30;20)&Line(1;2;30;40)&Rect(50;60;80;90)&SystemVariant(ORG)&Date(jp10)&DateTime(en00)&Image(mark.png)&Barcode(R.ID)';
function imported(xml: string) {
  const { bundle, sources } = importLegacyFiles({
    name: 'Graphics',
    files: [{ name: 'graphics.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
}
test('all native commands survive editable canonical JSON, native export/reimport and unknown metadata', () => {
  const doc = imported(
    `<System ID="G" Name="Graphics"><PrintFont ID="B" PDFFontName="Helvetica" PDFEncoding="Cp1252"/><Table ID="R" Name="Row"><Field ID="ID" Name="ID" Type="VARCHAR" Size="20"/><Field ID="PHOTO" Name="Photo" Type="VARCHAR" Size="100" TypeOptions="IMAGE"/><Key Type="PK" Fields="ID"/></Table><Function ID="P" Name="PDF" Type="XF290" PrimaryTable="R"><Phrase Block="PARAGRAPH" Order="10" Value="${expression.replaceAll('&', '&amp;')}" FontID="B" FontSize="12" FontStyle="BOLDITALIC" Future="keep"/></Function></System>`,
  );
  const saved = modelDocumentSchema.parse(JSON.parse(JSON.stringify(doc)));
  expect(functionDefinitionProblems(saved, saved.functions[0]!)).toEqual([]);
  const def = reportDefinition(saved, saved.functions[0]!);
  expect(def.phrases[0]!.tokens.map((t) => t.kind)).toEqual([
    'Text',
    'DataSource',
    'DataSourceImage',
    'Line',
    'Rect',
    'SystemVariant',
    'Date',
    'DateTime',
    'Image',
    'Barcode',
  ]);
  const xml = exportRuntimeFunctionsXml(saved);
  expect(xml).toContain('Future="keep"');
  const again = imported(xml);
  expect(again.functions[0]!.phrases![0]!.attributes.Value).toBe(expression);
  // Same Web-created phrase collection is the editable/persisted/native model.
  saved.functions[0]!.phrases![0]!.attributes.Value =
    '&Image(mark.png;2;-4;40;0)&Barcode(R.ID;128)';
  const web = imported(exportRuntimeFunctionsXml(saved));
  expect(reportDefinition(web, web.functions[0]!).phrases[0]!.tokens).toEqual(
    reportTokens(saved.functions[0]!.phrases![0]!.attributes.Value!),
  );
});
test.each([
  '&Line(1;2;3)',
  '&Rect(1;2;x;4)',
  '&Image(a;NaN)',
  '&Barcode(R.ID;QR)',
  '&Date(not-a-date-code)',
  '&Bogus(x)',
  '&Text(broken',
])('malformed expression remains in draft with a diagnostic: %s', (value) => {
  const doc = imported(
    '<System ID="G"><Table ID="R"><Field ID="ID" Type="VARCHAR"/><Key Type="PK" Fields="ID"/></Table><Function ID="P" Type="XF290" PrimaryTable="R"><Phrase Block="PARAGRAPH" FontID="B" Value="&amp;Text(ok)"/></Function></System>',
  );
  const fn = doc.functions[0]!;
  fn.phrases![0]!.attributes.Value = value;
  expect(reportExpressionProblems(doc, fn).some((problem) => problem.path.endsWith('.Value'))).toBe(
    true,
  );
  expect(fn.phrases![0]!.attributes.Value).toBe(value);
});
