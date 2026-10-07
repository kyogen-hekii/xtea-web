import { expect, test } from 'vitest';
import { applicationSchema, batchButtons, batchColumnEditable } from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from './index';

test('XF110 imports original selection/edit definition into the validated Web model without discarding native children', () => {
  const xml = `<?xml version="1.0"?><System Name="Batch import">
    <Table ID="T" Name="Rows"><Field ID="ORG" Type="CHAR" Size="4" Nullable="F"/><Field ID="N" Type="INTEGER" Size="8" Nullable="F"/><Field ID="TEXT" Type="VARCHAR" Size="20"/><Key Type="PK" Fields="ORG;N"/></Table>
    <Function ID="NAV" Type="XF110" PrimaryTable="T" KeyFields="ORG;N" OrderBy="T.N(D)" InitialListing="T" Future="preserve">
      <Column DataSource="T.N" Order="20" FutureColumn="yes"/><Column DataSource="T.TEXT" Order="10" FieldOptions="WIDTH(200)"/>
      <Filter DataSource="T.TEXT" FieldOptions="SCAN" FutureFilter="yes"/>
      <Button Action="NEXT" Caption="Next" Position="0" Number="6"/><Button Action="PREV" Caption="Back" Position="1" Number="6"/><Button Action="UPDATE" Position="2" Number="8"/>
      <BatchField DataSource="T.TEXT" Custom="native"/><Unknown Payload="retained"/>
    </Function></System>`;
  const { bundle, sources } = importLegacyFiles({
    name: 'XF110',
    files: [{ name: 'batch.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const imported = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
  const definition = applicationSchema.parse(JSON.parse(JSON.stringify(imported)));
  const document = definition.documents[0]!,
    fn = document.functions[0]!,
    table = document.tables[0]!;
  expect(fn).toMatchObject({
    type: 'XF110',
    table: 'T',
    attributes: { KeyFields: 'ORG;N', OrderBy: 'T.N(D)', Future: 'preserve' },
  });
  expect(fn.columns.map((column) => column.source)).toEqual(['T.TEXT', 'T.N']);
  expect(fn.columns[1]!.attributes).toMatchObject({ FutureColumn: 'yes' });
  expect(fn.filters[0]!.attributes).toMatchObject({ FutureFilter: 'yes' });
  expect(document.sourceTree).toContain('BatchField');
  expect(document.sourceTree).toContain('Unknown');
  expect(batchButtons(document, fn, 'main')).toMatchObject([
    { action: 'NEXT', number: '6', enabled: true },
  ]);
  expect(batchButtons(document, fn, 'edit')).toMatchObject([
    { action: 'PREV', enabled: true },
    { action: 'UPDATE', enabled: false },
  ]);
  expect(batchColumnEditable(document, table, fn, fn.columns[0]!)).toBe(true);
  expect(batchColumnEditable(document, table, fn, fn.columns[1]!)).toBe(false);
});
