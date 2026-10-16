import { expect, test } from 'vitest';
import {
  editFunctionAttribute,
  functionDefinitionProblems,
  functionPhrases,
  modelDocumentSchema,
  reportDefinition,
  reportTokens,
} from '@xtea/model';
import { applicationFromLegacy, exportRuntimeFunctionsXml, importLegacyFiles } from './index';
function importReport(xml: string) {
  const { bundle, sources } = importLegacyFiles({
    name: 'Report',
    files: [{ name: 'report.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
}
test('native XF290 imports, edits, persists and exports the same model without discarding future metadata', () => {
  const doc =
    importReport(`<System ID="PDF" Name="PDF"><PrintFont ID="B" FontName="Body" PDFFontName="Helvetica" PDFEncoding="Cp1252" FutureFont="keep"/>
    <Table ID="Record" Name="Record"><Field ID="ID" Name="ID" Type="VARCHAR" Size="20"/><Key Type="PK" Fields="ID"/></Table>
    <Function ID="Print" Name="Print" Type="XF290" PrimaryTable="Record" KeyFields="ID" PageSize="B6" Direction="NORMAL" Margins="12;13;14;15" WithPageNumber="T" FutureFunction="keep">
      <Phrase Block="PARAGRAPH" Order="20" Value="&amp;DataSource(Record.ID)" FontID="B" FontSize="10" FontStyle="UNDERLINE" Alignment="RIGHT" MarginLeft="2" MarginRight="3" SpacingAfter="-15" FuturePhrase="keep"/>
      <Phrase Block="HEADER" Order="10" Value="&amp;Text(Heading)" FontID="B" FontSize="14" FontStyle="BOLD" Alignment="CENTER" AlignmentMargin="5"/>
    </Function></System>`);
  let fn = doc.functions[0]!;
  expect(functionPhrases(doc, fn).map((p) => p.attributes.Block)).toEqual(['HEADER', 'PARAGRAPH']);
  fn = editFunctionAttribute(fn, 'PageSize', 'LETTER');
  fn = editFunctionAttribute(fn, 'Direction', 'LANDSCAPE');
  doc.functions = [fn];
  const saved = modelDocumentSchema.parse(JSON.parse(JSON.stringify(doc)));
  expect(functionDefinitionProblems(saved, saved.functions[0]!)).toEqual([]);
  const def = reportDefinition(saved, saved.functions[0]!);
  expect(def.page).toEqual([792, 612]);
  expect(def.margins).toEqual([12, 13, 14, 15]);
  expect(def.phrases[0]).toMatchObject({ left: 5, right: 5 });
  expect(def.phrases[1]).toMatchObject({ left: 2, right: 3, spacingAfter: -15 });
  const exported = exportRuntimeFunctionsXml(saved);
  expect(exported).toContain('FutureFunction="keep"');
  expect(exported).toContain('FuturePhrase="keep"');
  expect(exported).toContain('FutureFont="keep"');
  const roundtrip = importReport(exported);
  const again = reportDefinition(roundtrip, roundtrip.functions[0]!);
  expect({ ...again, phrases: again.phrases.map(({ id: _id, ...phrase }) => phrase) }).toEqual({
    ...def,
    phrases: def.phrases.map(({ id: _id, ...phrase }) => phrase),
  });
  fn.attributes.Margins = '1;2;3';
  fn.attributes.PageSize = 'unknown';
  fn.attributes.KeyFields = 'NOPE';
  expect(functionDefinitionProblems(doc, fn).map((p) => p.path)).toEqual(
    expect.arrayContaining(['Margins', 'PageSize', 'KeyFields']),
  );
});
test('keywords retain Text parentheses and reject malformed, unknown and accidentally literal content', () => {
  expect(reportTokens('&Text(A (B))&DataSource(T.F;fmt)')).toEqual([
    { kind: 'Text', args: ['A (B)'], raw: '&Text(A (B))' },
    { kind: 'DataSource', args: ['T.F', 'fmt'], raw: '&DataSource(T.F;fmt)' },
  ]);
  for (const value of ['literal', '&Unknown(x)', '&Text(broken', '&Text(x)trailing'])
    expect(() => reportTokens(value)).toThrow();
});
