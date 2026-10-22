import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';

/** Native projections intentionally retain XF310 root Column twins and XF110
 * BatchFields on a wholly independent BatchTable (no detail Refer to it). */
export function runtimePreloadTablesFixture() {
  const xml = `<System Name="Distinct preload owners">
    <Table ID="HEADERS" Name="Headers">
      <Field ID="KEY" Name="Header key" Type="VARCHAR" Size="20" Nullable="F"/>
      <Field ID="TITLE" Name="Title" Type="VARCHAR" Size="80"/>
      <Key Type="PK" Fields="KEY"/>
    </Table>
    <Table ID="LINES" Name="Lines">
      <Field ID="OWNER" Name="Owner" Type="VARCHAR" Size="20" Nullable="F"/>
      <Field ID="SEQ" Name="Sequence" Type="INTEGER" Size="8" Nullable="F"/>
      <Field ID="TEXT" Name="Line text" Type="VARCHAR" Size="80"/>
      <Key Type="PK" Fields="OWNER;SEQ"/>
    </Table>
    <Table ID="BATCHES" Name="Batches">
      <Field ID="GROUP_KEY" Name="Batch group" Type="VARCHAR" Size="20" Nullable="F"/>
      <Field ID="COMMENT" Name="Batch comment" Type="VARCHAR" Size="80"/>
      <Key Type="PK" Fields="GROUP_KEY"/>
    </Table>
    <Function ID="SHEET" Name="Imported sheet" Type="XF310" HeaderTable="HEADERS" HeaderKeyFields="KEY" DetailTable="LINES" DetailKeyFields="OWNER;SEQ">
      <Field DataSource="HEADERS.KEY" Order="10"/>
      <Field DataSource="HEADERS.TITLE" Order="20"/>
      <Column DataSource="LINES.OWNER" Order="10"/>
      <Column DataSource="LINES.SEQ" Order="20"/>
      <Column DataSource="LINES.TEXT" Order="30"/>
      <Script Name="Read only on activation" EventP="AR" EventR="AR()" Text="session.setAttribute('SheetActivated','yes');"/>
    </Function>
    <Function ID="BATCH" Name="Imported batch" Type="XF110" PrimaryTable="LINES" BatchTable="BATCHES" BatchKeyFields="GROUP_KEY" BatchWithKeyFields="LINES.OWNER">
      <Column DataSource="LINES.OWNER" Order="10"/>
      <Column DataSource="LINES.SEQ" Order="20"/>
      <Column DataSource="LINES.TEXT" Order="30"/>
      <BatchField DataSource="BATCHES.GROUP_KEY" Order="10"/>
      <BatchField DataSource="BATCHES.COMMENT" Order="20"/>
      <Button Position="0" Number="2" Caption="Exit" Action="EXIT"/>
      <Button Position="1" Number="6" Caption="Edit selected" Action="NEXT"/>
      <Button Position="2" Number="6" Caption="Back" Action="PREV"/>
      <Button Position="3" Number="8" Caption="Update" Action="UPDATE"/>
    </Function>
    <Menu ID="MAIN" Name="Imported owners" FunctionsToBeLoaded="SHEET;BATCH">
      <Option Index="0" FunctionID="SHEET"/>
      <Option Index="1" FunctionID="BATCH"/>
    </Menu>
  </System>`;
  const input = importLegacyFiles({
    name: 'Preload owners',
    files: [{ name: 'owners.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const definition = applicationFromLegacy(
    input.bundle,
    Object.fromEntries(input.sources.map((source) => [source.document.id, source.tree])),
  );
  const document = definition.documents[0]!;
  const sheet = document.functions.find((fn) => fn.id === 'SHEET')!;
  const batch = document.functions.find((fn) => fn.id === 'BATCH')!;
  return { definition, document, sheet, batch };
}
