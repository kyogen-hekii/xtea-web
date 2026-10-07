import { headerTabsManyFixture } from './header-tabs';

/** Different composite parent/detail keys and twenty independent tables, all content-defined. */
export function headerCallsFixture(prefix = 'Calls') {
  const m = headerTabsManyFixture(prefix, 20);
  m.header.name = 'リンクを持つ見出し';
  m.details.forEach((detail, index) => {
    detail.attributes.DetailFunction = m.editIds[index]!;
    const label = detail.columns.find((column) => column.source === detail.table + '.LABEL')!;
    label.options = `LINKED_CALL(${m.editIds[index]}),LINKED_CALL_TO_PUT(${detail.table}.KEYA;${detail.table}.KEYB),LINKED_CALL_TO_PUT_TO(${detail.table}.KEYA;${detail.table}.KEYB)`;
  });
  return m;
}

/** Minimal native import uses unrelated IDs and a different composite foreign-key schema. */
export const importedHeaderCallsXml = `<System Name="Imported links">
  <Table ID="ROOT" Name="Root"><Field ID="PERIOD" Name="Period" Type="INTEGER" Size="4"/><Field ID="ID" Name="ID" Type="CHAR" Size="8"/><Field ID="TITLE" Name="Title" Type="VARCHAR" Size="60"/><Key Type="PK" Fields="PERIOD;ID"/></Table>
  <Table ID="LINES" Name="Lines"><Field ID="YEAR" Name="Year" Type="INTEGER" Size="4"/><Field ID="OWNER" Name="Owner" Type="CHAR" Size="8"/><Field ID="SEQ" Name="Sequence" Type="INTEGER" Size="4"/><Field ID="TEXT" Name="内容" Type="VARCHAR" Size="60"/><Key Type="PK" Fields="YEAR;OWNER;SEQ"/></Table>
  <Function ID="ROOT_EDIT" Name="Root edit" Type="XF200" PrimaryTable="ROOT"><Field DataSource="ROOT.PERIOD"/><Field DataSource="ROOT.ID"/><Field DataSource="ROOT.TITLE"/></Function>
  <Function ID="LINE_EDIT" Name="Line edit" Type="XF200" PrimaryTable="LINES"><Field DataSource="LINES.YEAR"/><Field DataSource="LINES.OWNER"/><Field DataSource="LINES.SEQ"/><Field DataSource="LINES.TEXT"/></Function>
  <Function ID="VIEW" Name="Imported header" Type="XF300" HeaderTable="ROOT" HeaderKeyFields="PERIOD;ID" HeaderFunction="ROOT_EDIT">
    <Field DataSource="ROOT.TITLE"/>
    <Detail Order="0" Caption="First" Table="LINES" HeaderKeyFields="PERIOD;ID" KeyFields="YEAR;OWNER;SEQ" InitialListing="T" DetailFunction="LINE_EDIT"><Column DataSource="LINES.TEXT"/></Detail>
    <Detail Order="1" Caption="Linked" Table="LINES" HeaderKeyFields="PERIOD;ID" KeyFields="YEAR;OWNER;SEQ" InitialListing="T" DetailFunction="NONE">
      <Column DataSource="LINES.TEXT" FieldOptions="LINKED_CALL(LINE_EDIT),LINKED_CALL_TO_PUT(LINES.YEAR;LINES.OWNER;LINES.SEQ),LINKED_CALL_TO_PUT_TO(LINES.YEAR;LINES.OWNER;LINES.SEQ)"/>
      <Button Caption="終了する" Action="EXIT" Number="9" Position="0"/>
    </Detail>
  </Function>
</System>`;
