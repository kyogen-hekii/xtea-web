import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';

/** Distinct header/detail/batch owners, including the historical duplicated XF310 projection. */
export function nativePreviewFixture() {
  const imported = importLegacyFiles({
    name: 'layout owners',
    files: [
      {
        name: 'owners.xeaf',
        base64: Buffer.from(
          `<System Name="owners">
<Table ID="H" Name="Headers"><Field ID="ID" Name="Header ID" Type="CHAR" Size="10" Nullable="F"/><Field ID="TEXT" Name="Header text" Type="CHAR" Size="40"/><Key Type="PK" Fields="ID"/></Table>
<Table ID="D" Name="Details"><Field ID="HID" Name="Header link" Type="CHAR" Size="10" Nullable="F"/><Field ID="ID" Name="Detail ID" Type="CHAR" Size="10" Nullable="F"/><Field ID="NOTE" Name="Detail note" Type="CHAR" Size="80"/><Key Type="PK" Fields="HID;ID"/><Refer ToTable="H" TableAlias="H" ToKeyFields="ID" WithKeyFields="D.HID" Fields="TEXT"/></Table>
<Table ID="B" Name="Batch"><Field ID="ID" Name="Batch ID" Type="CHAR" Size="10"/><Field ID="NOTE" Name="Batch note" Type="CHAR" Size="40"/><Key Type="PK" Fields="ID"/></Table>
<Table ID="S" Name="Structure"><Field ID="PARENT" Type="CHAR" Size="10"/><Field ID="CHILD" Type="CHAR" Size="10"/><Key Type="PK" Fields="PARENT;CHILD"/></Table>
<Function ID="AGG" Name="Native aggregate" Type="XF310" HeaderTable="H" HeaderKeyFields="ID" DetailTable="D" DetailKeyFields="HID;ID" Size="900;750"><Field DataSource="H.TEXT" Order="1"/><Column DataSource="D.ID" Order="1" FieldOptions="WIDTH(400)"/><Column DataSource="D.NOTE" Order="2" FieldOptions="WIDTH(240)"/><Button Action="EXIT" Caption="戻る" Position="0" Number="2"/></Function>
<Function ID="BATCH" Name="Native batch" Type="XF110" PrimaryTable="D" BatchTable="B"><Filter DataSource="D.NOTE" Order="1" FieldOptions="HORIZONTAL(40),WIDTH(200)"/><Column DataSource="D.ID" Order="1" FieldOptions="WIDTH(400)"/><Column DataSource="D.NOTE" Order="2" FieldOptions="VERTICAL,WIDTH(400),ROWS(2)"/><BatchField DataSource="B.NOTE" Order="1" FieldOptions="WIDTH(240)" FutureBatch="keep"/><Button Action="NEXT" Caption="次へ" Position="0" Number="6"/><Button Action="PREV" Caption="前へ" Position="1" Number="7"/></Function>
<Function ID="TREE" Name="Native structure" Type="XF300" HeaderTable="H" HeaderKeyFields="ID" StructureTable="S" StructureUpperKeys="PARENT" StructureChildKeys="CHILD" StructureViewWidth="240" StructureViewTitle="構成見本" StructureRootText="'Root ';TEXT" StructureNodeText="H.TEXT" Size="900;750"><Field DataSource="H.TEXT" Order="1"/><Detail Table="D" Caption="Details" Order="1"><Column DataSource="D.ID" Order="1" FieldOptions="WIDTH(400),ROWS(2)"/><Column DataSource="D.NOTE" Order="2" FieldOptions="VERTICAL,WIDTH(400)"/></Detail></Function>
</System>`,
          'utf8',
        ).toString('base64'),
      },
    ],
  });
  const definition = applicationFromLegacy(
    imported.bundle,
    Object.fromEntries(imported.sources.map((source) => [source.document.id, source.tree])),
  );
  const document = definition.documents[0]!;
  return {
    definition,
    document,
    aggregate: document.functions.find((fn) => fn.id === 'AGG')!,
    batch: document.functions.find((fn) => fn.id === 'BATCH')!,
    tree: document.functions.find((fn) => fn.id === 'TREE')!,
  };
}
