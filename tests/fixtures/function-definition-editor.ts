import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import {
  newDocument,
  newField,
  newFunction,
  newTable,
  newDetail,
  functionTypes,
  type ApplicationDefinition,
} from '@xtea/model';

/** Synthetic application, never a dispatch key. Mirrors both generations of XF390 syntax. */
export const functionDefinitionXml = `<?xml version="1.0"?><System Name="Function editing" Future="root">
<Table ID="H" Name="Headers"><Field ID="ID" Name="Identifier" Type="VARCHAR" Size="20" Nullable="F"/><Field ID="VALUE" Name="Value" Type="VARCHAR" Size="100"/><Key Type="PK" Fields="ID"/></Table>
<Table ID="D" Name="Details"><Field ID="OWNER" Name="Owner" Type="VARCHAR" Size="20" Nullable="F"/><Field ID="SEQ" Name="Sequence" Type="INTEGER" Size="10" Nullable="F"/><Field ID="VALUE" Name="Detail value" Type="VARCHAR" Size="100"/><Key Type="PK" Fields="OWNER;SEQ"/></Table>
<Function ID="F000" Name="Launcher" Type="XF000" Script="instance.returnMap.put('EDITED', 'original');" Future="launcher"><Extension>source only</Extension></Function>
<Function ID="F100" Name="List" Type="XF100" PrimaryTable="H" KeyFields="ID" InitialReadCount="0" Future="list"><Column DataSource="H.ID" Order="20" Future="id"><Extension token="id"/></Column><Column DataSource="H.VALUE" Order="10" Future="value"><Extension token="value"/></Column><Filter DataSource="H.VALUE" FieldOptions="SCAN"/><Button Position="0" Number="2" Caption="Close" Action="EXIT" Future="button"/></Function>
<Function ID="F110" Name="Batch" Type="XF110" PrimaryTable="D" BatchTable="H" BatchKeyFields="ID" BatchWithKeyFields="OWNER"><Column DataSource="D.VALUE"/><BatchField DataSource="H.VALUE" FieldOptions="CAPTION(Batch value)" Future="batch"><Extension token="batch"/></BatchField></Function>
<Function ID="F200" Name="Form" Type="XF200" PrimaryTable="H" KeyFields="ID"><Field DataSource="H.ID" Future="main"><Extension token="main"/></Field><Tab Caption="Extra" Future="tab"><TabField DataSource="H.VALUE" FieldOptions="CAPTION(Extra value)" Future="tabfield"><Extension token="tabfield"/></TabField></Tab></Function>
<Function ID="F290" Name="Record report" Type="XF290" PrimaryTable="H" KeyFields="ID" PageSize="A4" Direction="NORMAL"><Phrase Order="20" Block="PARAGRAPH" Value="second" FontSize="12" Future="second"><Extension token="second"/></Phrase><Phrase Order="10" Block="HEADER" Value="first" FontSize="10" Future="first"><Extension token="first"/></Phrase></Function>
<Function ID="F300" Name="Header list" Type="XF300" HeaderTable="H" HeaderKeyFields="ID"><Field DataSource="H.VALUE"/><Detail Caption="Rows" Order="10" Table="D" KeyFields="OWNER;SEQ" HeaderKeyFields="ID" Future="detail"><Column DataSource="D.VALUE" Future="detailcolumn"><Extension token="detailcolumn"/></Column><Filter DataSource="D.VALUE"/><Button Position="0" Number="2" Caption="Close" Action="EXIT"/></Detail></Function>
<Function ID="F310" Name="Header edit" Type="XF310" HeaderTable="H" HeaderKeyFields="ID" HeaderFixedWhere="ID != 'hidden'" DetailTable="D" DetailKeyFields="OWNER;SEQ"><Field DataSource="H.VALUE"/><Column DataSource="D.VALUE" Future="aggregatecolumn"><Extension token="aggregatecolumn"/></Column><Button Position="0" Number="2" Caption="Close" Action="EXIT"/></Function>
<Function ID="F390" Name="Header report" Type="XF390" HeaderTable="H" HeaderKeyFields="ID" DetailTable="D" DetailKeyFields="OWNER;SEQ" PageSize="A4"><HeaderPhrase Block="HEADER" Value="Title" FontSize="12" Future="phrase"><Extension token="phrase"/></HeaderPhrase><Column DataSource="D.VALUE" Width="80" Alignment="LEFT" Future="oldreportcolumn"/><Detail Caption="Report rows" Table="D" KeyFields="OWNER;SEQ" HeaderKeyFields="ID" FontID="body" FontSize="10" TableRowNoWidth="7" Future="reportdetail"><Column DataSource="D.VALUE" Width="90" Alignment="RIGHT" Future="reportcolumn"><Extension token="reportcolumn"/></Column><Extension token="reportdetail"/></Detail></Function>
</System>`;
export function importedFunctionDefinitionFixture(): ApplicationDefinition {
  const { bundle, sources } = importLegacyFiles({
    name: 'Function editing',
    files: [
      { name: 'functions.xeaf', base64: Buffer.from(functionDefinitionXml).toString('base64') },
    ],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
}
export function newFunctionDefinitionFixture(): ApplicationDefinition {
  const doc = newDocument('runtime', 'web-functions', 'Web functions');
  const header = newTable('H', 'Headers');
  header.fields = [
    { ...newField('ID', 'Identifier'), nullable: false, size: 20 },
    newField('VALUE', 'Value'),
  ];
  header.keys = [{ type: 'PK', fields: ['ID'] }];
  const detail = newTable('D', 'Details');
  detail.fields = [
    { ...newField('OWNER', 'Owner'), nullable: false, size: 20 },
    { ...newField('SEQ', 'Sequence'), type: 'INTEGER', nullable: false, size: 10 },
    newField('VALUE', 'Detail value'),
  ];
  detail.keys = [{ type: 'PK', fields: ['OWNER', 'SEQ'] }];
  doc.tables = [header, detail];
  doc.functions = functionTypes.map((type) => {
    const fn = newFunction('F' + type.slice(2), header, type);
    fn.name = type;
    if (['XF300', 'XF310', 'XF390'].includes(type))
      fn.details = [newDetail('rows', header, detail)];
    if (type === 'XF110') fn.attributes = { BatchTable: 'H' };
    return fn;
  });
  return { formatVersion: 2, documents: [doc], mappings: [] };
}
