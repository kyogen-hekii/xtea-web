import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';

/** Unrelated native catalog; optionally repeat a DataSource with independent presentation. */
export function nativeExcelOutputFixture(repeatLabel = false) {
  const xml = `<System Name="Imported output"><Table ID="Archive" Name="保管"><Field ID="CODE" Type="CHAR" Size="8" Nullable="F"/><Field ID="LABEL" Type="VARCHAR" Size="100"/><Key Type="PK" Fields="CODE"/></Table><Function ID="Export" Name="取込定義" Type="XF100" PrimaryTable="Archive" OrderBy="Archive.CODE(D)"><Column DataSource="Archive.LABEL" Order="10" FieldOptions="WIDTH(210),CAPTION(見出し)"/>${repeatLabel ? '<Column DataSource="Archive.LABEL" Order="15" FieldOptions="WIDTH(350),CAPTION(別の見出し)"/>' : ''}<Column DataSource="Archive.CODE" Order="20"/><Button Action="OUTPUT" Caption="Excel" Position="3" Number="6"/></Function><Function ID="Entry" Type="XF200" PrimaryTable="Archive"><Field DataSource="Archive.CODE"/><Field DataSource="Archive.LABEL"/></Function></System>`;
  const { bundle, sources } = importLegacyFiles({
    name: 'Imported',
    files: [{ name: 'output.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
}
