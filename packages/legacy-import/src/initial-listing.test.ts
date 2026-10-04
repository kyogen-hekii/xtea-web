import { expect, test } from 'vite-plus/test';
import { xf100ListsOnOpen } from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from './index';

test('native XF100 InitialListing attributes use the same runtime contract as web-created definitions', () => {
  const xml = `<?xml version="1.0"?><System Name="Initial">
    <Table ID="ITEM" Name="Item"><Field ID="ID" Name="ID" Type="CHAR" Size="8"/><Key Type="PK" Fields="ID"/></Table>
    <Function ID="A" Name="Deferred" Type="XF100" PrimaryTable="ITEM"><Column DataSource="ITEM.ID"/><Filter DataSource="ITEM.ID"/></Function>
    <Function ID="B" Name="Enabled" Type="XF100" PrimaryTable="ITEM" InitialListing="T" InitialReadCount="3" ProcessRowIfOnlyOne="T"><Column DataSource="ITEM.ID"/><Filter DataSource="ITEM.ID"/></Function>
    <Function ID="C" Name="ReadOnly" Type="XF100" PrimaryTable="ITEM" InitialListing="F"><Column DataSource="ITEM.ID"/><Filter DataSource="ITEM.ID" FieldOptions="NON_EDITABLE"/></Function>
  </System>`;
  const { bundle, sources } = importLegacyFiles({
    name: 'Initial',
    files: [{ name: 'initial.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const definition = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
  const functions = definition.documents[0]!.functions;
  expect(functions.map(xf100ListsOnOpen)).toEqual([false, true, true]);
  expect(functions[1]!.attributes.InitialListing).toBe('T');
  expect(functions[1]!.attributes.InitialReadCount).toBe('3');
  expect(functions[1]!.attributes.ProcessRowIfOnlyOne).toBe('T');
});
