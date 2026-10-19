import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import {
  newDetail,
  newDocument,
  newField,
  newFunction,
  newTable,
  type ApplicationDefinition,
} from '@xtea/model';

/** Synthetic native targets from DialogScan.java L473–787; never runtime dispatch keys. */
export const scanNodesXml = `<System Name="Scan nodes" Future="root">
<Subsystem ID="G" Name="Group" Descriptions="東京 description" Remarks="東京 remarks" Future="group"/>
<Table ID="T" Name="Rows"><Field ID="ID" Name="Identifier" Type="VARCHAR" Size="20"/><Field ID="V" Name="Value" Type="VARCHAR" Size="100"/><Key Type="PK" Fields="ID"/></Table>
<Function ID="B" Name="Batch" Type="XF110" PrimaryTable="T" BatchTable="T"><BatchField DataSource="T.V" FieldOptions="CAPTION(東京 batch),COMMENT(東京 comment)" Future="batch"><Extension token="batch"/></BatchField></Function>
<Function ID="R" Name="Record" Type="XF200" PrimaryTable="T"><Field DataSource="T.ID"/><Tab Caption="東京 tab" Future="tab"><TabField DataSource="T.V" FieldOptions="CAPTION(東京 tabfield),COMMENT(東京 note)" Future="tabfield"><Extension token="tabfield"/></TabField></Tab><Tab Caption="Other"><TabField DataSource="T.V" FieldOptions="CAPTION(other)"/></Tab></Function>
<Function ID="P" Name="Report" Type="XF290" PrimaryTable="T"><Phrase Order="10" Block="HEADER" Value="東京 phrase" Future="phrase"><Extension token="phrase"/></Phrase><Phrase Order="20" Block="PARAGRAPH" Value="東京 second"/></Function>
<Function ID="H" Name="Header report" Type="XF390" HeaderTable="T"><HeaderPhrase Block="HEADER" Value="東京 header" Future="header"/><Detail Caption="東京 detail" Table="T" FixedWhere="V != '東京'"><Column DataSource="T.V" FieldOptions="CAPTION(東京 column)" Future="column"/><Extension token="detail"/></Detail></Function>
<Function ID="A" Name="Aggregate" Type="XF310" HeaderTable="T" DetailTable="T" AddRowListTable="T"><AddRowListColumn DataSource="T.V" FieldOptions="CAPTION(東京 candidate)" Future="candidate"/><AddRowListButton Caption="東京 button" Action="EXIT" Future="button"/></Function>
</System>`;
export function importedScanNodes(): ApplicationDefinition {
  const { bundle, sources } = importLegacyFiles({
    name: 'Scan nodes',
    files: [{ name: 'scan.xeaf', base64: Buffer.from(scanNodesXml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  );
}
/** Metadata-free older Web definitions: duplicate DataSources are legal editable rows. */
export function webDuplicateScanNodes(): ApplicationDefinition {
  const definition = newScanNodes();
  const doc = definition.documents[0]!;
  const table = doc.tables[0]!;
  const field = (caption: string) => ({
    source: 'T.V',
    caption,
    options: `CAPTION(${caption})`,
    visible: true,
  });
  const list = newFunction('L', table, 'XF100');
  list.filters = [field('Needle first'), field('Needle second')];
  const record = doc.functions.find((fn) => fn.id === 'R')!;
  record.tabs = [
    { id: 'one', caption: 'First tab', attributes: {} },
    { id: 'two', caption: 'Second tab', attributes: {} },
  ];
  record.fields = [
    { ...field('Needle first'), tab: 'one' },
    { ...field('Needle second'), tab: 'two' },
  ];
  doc.functions.push(list);
  return definition;
}

export function newScanNodes(): ApplicationDefinition {
  const doc = newDocument('runtime', 'scan-nodes', 'Scan nodes');
  const table = newTable('T', 'Rows');
  table.fields = [newField('ID', 'Identifier'), newField('V', 'Value')];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  doc.tables = [table];
  doc.groups = [{ id: 'G', name: 'Group', description: '東京 description' }];
  const field = (caption: string) => ({
    source: 'T.V',
    caption,
    options: `CAPTION(${caption}),COMMENT(東京 note)`,
    visible: true,
  });
  const batch = newFunction('B', table, 'XF110');
  batch.attributes.BatchTable = 'T';
  batch.batchFields = [field('東京 batch')];
  const record = newFunction('R', table, 'XF200');
  record.tabs = [{ id: 'extra', caption: '東京 tab', attributes: {} }];
  record.fields = [{ ...field('東京 tabfield'), tab: 'extra' }];
  const report = newFunction('P', table, 'XF290');
  report.phrases = [
    { id: 'first', attributes: { Block: 'HEADER', Value: '東京 phrase' } },
    { id: 'second', attributes: { Block: 'PARAGRAPH', Value: '東京 second' } },
  ];
  const header = newFunction('H', table, 'XF390');
  header.phrases = [{ id: 'header', attributes: { Block: 'HEADER', Value: '東京 header' } }];
  header.details = [
    { ...newDetail('rows', table, table), name: '東京 detail', columns: [field('東京 column')] },
  ];
  const aggregate = newFunction('A', table, 'XF310');
  // Candidate mappings target a real owned detail table, not a missing detail.
  aggregate.details = [newDetail('rows', table, table)];
  aggregate.addRowList = {
    table: 'T',
    columns: [field('東京 candidate')],
    filters: [],
    buttons: [{ caption: '東京 button', action: 'EXIT' }],
    mapping: [{ from: 'V', to: 'V' }],
    headerMapping: [],
    fixedWhere: '',
    orderBy: '',
    attributes: {},
  };
  doc.functions = [batch, record, report, header, aggregate];
  return { formatVersion: 2, documents: [doc], mappings: [] };
}
