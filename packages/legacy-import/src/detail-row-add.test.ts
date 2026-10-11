import { expect, test } from 'vitest';
import { applicationSchema, validateApplication } from '@xtea/model';
import { importLegacyFiles, applicationFromLegacy, exportRuntimeRowAdditionXml } from './index';

const xml = `<System Name="row-add">
<Table ID="H"><Field ID="ID" Type="CHAR" Size="8"/><Key Type="PK" Fields="ID"/></Table>
<Table ID="D"><Field ID="OWNER" Type="CHAR" Size="8"/><Field ID="ITEM" Type="INTEGER"/><Key Type="PK" Fields="OWNER;ITEM"/></Table>
<Table ID="S"><Field ID="CODE" Type="INTEGER"/><Key Type="PK" Fields="CODE"/></Table>
<Function ID="Child" Type="XF000" Script="instance.returnMap.put('CODE','1;2');"/>
<Function ID="Edit" Type="XF310" HeaderTable="H" DetailTable="D" DetailKeyFields="OWNER;ITEM" AddRowListTable="S" WebAddRowListFromFields="S.CODE" WebAddRowListToFields="D.ITEM" WebAddRowListFixedWhere="CODE &gt; 0" AddRowListUnknown="kept">
<Field DataSource="H.ID"/><Column DataSource="D.ITEM"/>
<AddRowListColumn DataSource="S.CODE" Order="1" FieldOptions="CAPTION(商品),X(1,2)" Unknown="column"><Nested Keep="yes"/></AddRowListColumn>
<AddRowListFilter DataSource="S.CODE" FieldOptions="GE" Extension="filter"/>
<AddRowListButton Caption="選択" Action="ADD_SELECTED" Number="1" Position="0" Extension="button"/>
<Button Caption="外部" Action="CALL_TO_ADD(Child) PUT_FROM(H.ID) PUT_TO(OWNER) GET_FROM(CODE) GET_TO(D.ITEM)" Extension="call"/>
<UnknownElement Keep="yes"/>
</Function></System>`;
function read(text: string) {
  const { bundle, sources } = importLegacyFiles({
    name: 'rows',
    files: [{ name: 'rows.xeaf', base64: Buffer.from(text).toString('base64') }],
  });
  return {
    bundle,
    definition: applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    ),
  };
}

test('native candidate columns/buttons/filter extensions and action mappings project and round-trip through the same model', () => {
  const imported = read(xml);
  const document = applicationSchema.parse(JSON.parse(JSON.stringify(imported.definition)))
    .documents[0]!;
  const fn = document.functions.find((item) => item.id === 'Edit')!;
  expect(fn.addRowList!.mapping).toEqual([{ from: 'S.CODE', to: 'D.ITEM' }]);
  expect(fn.addRowList!.columns[0]!.attributes!.Unknown).toBe('column');
  expect(fn.addRowList!.buttons[0]!.attributes!.Extension).toBe('button');
  expect(
    imported.bundle.documents[0]!.functions.find((item) => item.id === 'Edit')!.calledFunctionIds,
  ).toContain('Child');
  fn.addRowList!.columns[0]!.caption = '改訂した商品';
  fn.addRowList!.fixedWhere = 'CODE > 1';
  fn.addRowList!.filters[0]!.options = 'GT';
  const exported = exportRuntimeRowAdditionXml(document);
  expect(exported).toContain('<UnknownElement Keep="yes">');
  expect(exported).toContain('<Nested Keep="yes">');
  expect(exported).toContain('AddRowListUnknown="kept"');
  const roundTrip = read(exported).definition.documents[0]!.functions.find(
    (item) => item.id === 'Edit',
  )!;
  expect(roundTrip.addRowList!.fixedWhere).toBe('CODE > 1');
  expect(roundTrip.addRowList!.columns[0]!.caption).toBe('改訂した商品');
  expect(roundTrip.addRowList!.columns[0]!.options).toContain('X(1,2)');
  expect(roundTrip.addRowList!.filters[0]!.options).toBe('GT');
  expect(roundTrip.buttons[0]!.action).toBe(fn.buttons[0]!.action);
});

test('unresolved native exchange is visible without preventing independent source-backed CALL_TO_ADD', () => {
  const imported = read(xml.replace(/ WebAddRowList\w+="[^"]*"/g, ''));
  const issues = validateApplication(imported.definition);
  expect(
    issues.some((issue) => issue.severity === 'warning' && issue.message.includes('行追加')),
  ).toBe(true);
  expect(issues.filter((issue) => issue.severity === 'error')).toEqual([]);
  expect(
    imported.definition.documents[0]!.functions.find((fn) => fn.id === 'Edit')!.addRowList!.mapping,
  ).toEqual([]);
});

test('removing a candidate column does not attach another column’s unknown nested metadata by position', () => {
  const document = read(
    xml.replace(
      '<AddRowListFilter',
      '<AddRowListColumn DataSource="S.CODE" Order="2" Unknown="second"><Second Keep="yes"/></AddRowListColumn><AddRowListFilter',
    ),
  ).definition.documents[0]!;
  const fn = document.functions.find((item) => item.id === 'Edit')!;
  fn.addRowList!.columns = fn.addRowList!.columns.slice(1);
  const exported = exportRuntimeRowAdditionXml(document);
  expect(exported).toContain('<Second Keep="yes">');
  expect(exported).not.toContain('<Nested');
  expect(
    read(exported).definition.documents[0]!.functions.find((item) => item.id === 'Edit')!
      .addRowList!.columns[0]!.attributes!.Unknown,
  ).toBe('second');
});
