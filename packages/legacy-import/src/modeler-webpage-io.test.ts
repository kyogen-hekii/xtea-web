import { expect, test } from 'vitest';
import { applicationFromLegacy, exportNativeDefinitionsXml, importLegacyFiles } from './index';
import {
  copyWebPage,
  deleteWebPage,
  modelDocumentSchema,
  nativeDefinitionsOf,
  saveWebField,
  saveWebPage,
  webFields,
  webPages,
} from '@xtea/model';

function imported(xml: string) {
  const { bundle, sources } = importLegacyFiles({
    name: 'Web pages',
    files: [{ name: 'design.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
}
test('imported WebPage shares Web editor; unknown XML survives edit, copy, export and reimport', () => {
  const xml =
    '<System Name="s"><Function ID="F" Name="Function"><IOWebPage ID="P" Name="Old" FileName="nested/page.html" Mystery="stay"><IOWebPageField Name="Field" Label="old" IOType="ALIEN" SortKey="oops" Unknown="retained"><Future Flag="deep"/></IOWebPageField><FuturePage Flag="child"/></IOWebPage></Function></System>';
  let doc = imported(xml);
  const page = webPages(doc, 0)[0]!;
  const field = webFields(doc, page.id)[0]!;
  expect(field.attributes.IOType).toBe('ALIEN');
  doc = saveWebPage(
    doc,
    0,
    {
      ID: 'P',
      Name: 'Edited',
      SortKey: '0010',
      Descriptions: 'note',
      FileName: 'nested/page.html',
    },
    page.id,
  );
  doc = saveWebField(
    doc,
    0,
    page.id,
    { Name: 'Field', Label: 'new', IOType: 'ALIEN', SortKey: 'oops', Descriptions: 'detail' },
    field.id,
  );
  // Unknown imported enum remains visible but cannot be selected for a new field.
  // Existing unknown value must be roundtrippable without repair.
  doc = copyWebPage(doc, 0, page.id, 'COPY');
  const copy = webPages(doc, 0).find((e) => e.attributes.ID === 'COPY')!;
  expect(webFields(doc, copy.id)[0]!.id).not.toBe(field.id);
  const out = exportNativeDefinitionsXml(modelDocumentSchema.parse(doc));
  expect(out).toContain('Mystery="stay"');
  expect(out).toContain('Unknown="retained"');
  expect(out).toContain('Flag="deep"');
  expect(out).toContain('Flag="child"');
  const round = imported(out);
  expect(webPages(round, 0).map((e) => e.attributes.ID)).toEqual(['P', 'COPY']);
  expect(webFields(round, webPages(round, 0)[0]!.id)[0]?.attributes).toMatchObject({
    Label: 'new',
    IOType: 'ALIEN',
    SortKey: 'oops',
  });
  const gone = deleteWebPage(round, 0, webPages(round, 0)[0]!.id);
  expect(nativeDefinitionsOf(gone).entries.filter((e) => e.kind === 'IOWebPageField')).toHaveLength(
    1,
  );
});
