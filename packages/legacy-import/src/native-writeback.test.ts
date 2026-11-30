import { expect, test } from 'vitest';
import {
  editSubsystemDiagramDescription,
  newField,
  newFunction,
  newTable,
  saveSubsystem,
  subsystemDiagramDescription,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportLegacyDocument,
  exportLegacyDocumentXml,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
  parseXml,
} from './index';

function imported(xml: string | Buffer, name = 'case.xeaf') {
  const {
    bundle,
    sources: [source],
  } = importLegacyFiles({
    name: 'Writeback',
    files: [{ name, base64: Buffer.from(xml).toString('base64') }],
  });
  const document = applicationFromLegacy(bundle, { [source!.document.id]: source!.tree })
    .documents[0]!;
  return { document, source: source! };
}

test('XF390 imports the historical Detail width into the editable native slot and does not revive a cleared alias', () => {
  const xml = `<System Name="Report"><Subsystem ID="G" Name="Reports"/>
  <Table ID="H" Name="Header" SubsystemID="G"><Field ID="ID" Type="INTEGER" Nullable="F"/><Key Type="PK" Fields="ID"/></Table>
  <Function ID="PRINT" Name="Print" Type="XF390" SubsystemID="G" HeaderTable="H"><Detail Table="H" Caption="Rows" TableRowNoWidth="007"><Future/></Detail></Function></System>`;
  const { document, source } = imported(xml);
  const detail = document.functions[0]!.details[0]!;
  expect(detail.attributes.RowNoWidth).toBe('007');
  expect(detail.attributes).not.toHaveProperty('TableRowNoWidth');
  expect(JSON.stringify(source.tree)).toContain('TableRowNoWidth');
  detail.attributes.RowNoWidth = '12';
  const edited = exportRuntimeFunctionsXml(document);
  expect(edited).toContain('RowNoWidth="12"');
  expect(edited).not.toContain('TableRowNoWidth');
  expect(edited).toContain('<Future');
  delete detail.attributes.RowNoWidth;
  expect(exportRuntimeFunctionsXml(document)).not.toContain('RowNoWidth');
  expect(
    imported(xml.replace('TableRowNoWidth="007"', 'TableRowNoWidth="007" RowNoWidth=""')).document
      .functions[0]!.details[0]!.attributes.RowNoWidth,
  ).toBe('');
});

const ordered = `<System Name="定義"><Subsystem ID="GRP" Name="Subsystem"/>
<Table ID="T" Name="Table" SubsystemID="GRP" Remarks="甲#EOL#乙">
 <Field ID="B" Name="B" Type="CHAR" Size="20" Decimal="0" Order="2" Extra="B"/>separator<Future/><Field ID="A" Name="A" Type="CHAR" Size="20" Decimal="0" Order="0010" Extra="A" Remarks="丙#EOL#丁"/>
 <Key Type="PK" Fields="A"/><Script Name="Empty" Order="010" EventP="AR" Text=""><![CDATA[doNotRun()]]><Unknown/></Script>
 <Script Name="Inline" Order="020" EventP="AR"><![CDATA[// body]]></Script>
</Table><Function ID="FRM" Name="Form" SubsystemID="GRP" Type="XF200" PrimaryTable="T" Remarks="一#EOL#二">
 <Field Order="2" DataSource="T.B" Ext="B"/><Future/><Field Order="0010" DataSource="T.A" Ext="A"/>
</Function></System>`;

test('attribute edits preserve original runtime physical slots and lexical Order; actual reordering writes the new order', () => {
  const { document, source } = imported(ordered);
  const table = document.tables[0]!;
  const fn = document.functions[0]!;
  expect(table.fields.map((field) => field.id)).toEqual(['A', 'B']);
  expect(fn.fields.map((field) => field.source)).toEqual(['T.A', 'T.B']);
  expect([table.description, table.fields[0]!.description, fn.description]).toEqual([
    '甲\n乙',
    '丙\n丁',
    '一\n二',
  ]);
  expect(table.scripts.map((script) => script.text)).toEqual(['', '// body']);
  expect(source.document.scripts.map((script) => script.text)).toEqual(['// body']);
  table.fields[0]!.name = 'Edited A';
  fn.description = '追加\n説明';
  const xml = exportLegacyDocumentXml(document);
  const tableNode = parseXml(xml).children.find((node) => node.name === 'Table')!;
  expect(
    tableNode.children
      .slice(0, 3)
      .map((node) => [node.name, node.attributes.ID, node.attributes.Order]),
  ).toEqual([
    ['Field', 'B', '2'],
    ['Future', undefined, undefined],
    ['Field', 'A', '0010'],
  ]);
  expect(tableNode.text).toContain('separator');
  expect(xml).toContain('Ext="A"');
  expect(xml).toContain('Remarks="追加#EOL#説明"');
  const empty = tableNode.children.find((node) => node.name === 'Script')!;
  expect(empty.content).toEqual([{ cdata: 'doNotRun()' }, { nodeId: empty.children[0]!.id }]);
  expect(empty.children[0]!.name).toBe('Unknown');
  expect(imported(xml).document.tables[0]!.scripts.map((script) => script.text)).toEqual([
    '',
    '// body',
  ]);
  expect(imported(xml).document.tables[0]!.fields[0]!.name).toBe('Edited A');
  expect(imported(xml).document.functions[0]!.description).toBe('追加\n説明');
  expect(
    parseXml(xml)
      .children.find((node) => node.name === 'Function')!
      .children.map((node) => node.attributes.Order),
  ).toEqual(['2', undefined, '0010']);

  fn.fields.reverse();
  table.fields.reverse();
  table.scripts[1]!.text = '';
  const reordered = exportLegacyDocumentXml(document);
  const round = imported(reordered).document;
  expect(round.functions[0]!.fields.map((field) => field.source)).toEqual(['T.B', 'T.A']);
  expect(round.tables[0]!.fields.map((field) => field.attributes.Order)).toEqual(['0000', '0001']);
  expect(round.tables[0]!.scripts.map((script) => script.text)).toEqual(['', '']);
  expect(reordered).toContain('<![CDATA[// body]]>');
  expect(source.bytes.toString()).toBe(ordered);
  fn.description = 'Literal #EOL# cannot round-trip';
  expect(() => exportLegacyDocumentXml(document)).toThrow('literal #EOL#');
  expect(fn.description).toBe('Literal #EOL# cannot round-trip');
});

test('new runtime owners get an empty Remarks slot without changing imported presence', () => {
  const { document } = imported(`<System Name="Remarks"><Subsystem ID="G"/>
    <Table ID="T" SubsystemID="G"><Field ID="F" Remarks=""/></Table>
    <Function ID="RUN" Type="XF000" SubsystemID="G" Script="// body"/>
  </System>`);
  const importedTable = document.tables[0]!;
  importedTable.fields.push(newField('NEW_FIELD', 'New field'));
  const table = { ...newTable('NEW_TABLE', 'New table'), group: 'G' };
  table.fields = [newField('F', 'Field')];
  document.tables.push(table);
  const fn = newFunction('NEW_RUN', table, 'XF000');
  document.functions.push({ ...fn, group: 'G', table: '', fields: [] });

  const root = parseXml(exportLegacyDocumentXml(document));
  const remarks = (nodes: typeof root.children) =>
    Object.fromEntries(nodes.map((node) => [node.attributes.ID, node.attributes.Remarks]));
  expect(remarks(root.children.filter((node) => node.name === 'Table'))).toEqual({
    T: undefined,
    NEW_TABLE: '',
  });
  expect(remarks(root.children.find((node) => node.attributes.ID === 'T')!.children)).toEqual({
    F: '',
    NEW_FIELD: '',
  });
  expect(remarks(root.children.filter((node) => node.name === 'Function'))).toEqual({
    RUN: undefined,
    NEW_RUN: '',
  });
});

test('an opaque native-looking child is not deleted by an unrelated function edit', () => {
  const xml =
    '<System Name="Opaque"><Subsystem ID="S"/><Function Type="XF000" ID="F" Name="Run" SubsystemID="S" Script="// body"><Tab Order="0001" Caption="extension" Vendor="kept"><Future/></Tab></Function></System>';
  const { document } = imported(xml);
  expect(document.functions[0]!.tabs).toBeUndefined();
  document.functions[0]!.description = 'Edited';
  const result = parseXml(exportLegacyDocumentXml(document));
  const tab = result.children.find((node) => node.name === 'Function')!.children[0]!;
  expect(tab.attributes).toMatchObject({ Caption: 'extension', Vendor: 'kept', Order: '0001' });
  expect(tab.children[0]!.name).toBe('Future');
  const originalTree = document.sourceTree;
  document.functions[0]!.type = 'XF200';
  // Whole-file validation needs a table first; the scoped exporter detects the
  // ambiguity even when no other definition validation has run.
  expect(() => exportRuntimeFunctionsXml(document)).toThrow('activate unprojected Tab');
  expect(document.sourceTree).toBe(originalTree);
});

test('an imported PDF-spelling diagram description survives editing and CP932 writeback with the Modeler spelling', () => {
  const bytes = Buffer.concat([
    Buffer.from('<?xml version="1.0" encoding="Shift_JIS"?><System Name="'),
    Buffer.from([0x93, 0xfa]),
    Buffer.from(
      '"><Subsystem ID="1" Name="Area" DatamodelDescription="old#EOL#note" Future="kept"><Unknown><![CDATA[x&y]]></Unknown></Subsystem></System>',
    ),
  ]);
  const { document, source } = imported(bytes, 'case.xead');
  expect(subsystemDiagramDescription(document.groups[0]!)).toBe('old\nnote');
  expect(() => editSubsystemDiagramDescription(document.groups[0]!, '#EOL#')).toThrow('#EOL#');
  const next = saveSubsystem(
    document,
    editSubsystemDiagramDescription(document.groups[0]!, '説明\n日本'),
    '1',
  );
  const output = exportLegacyDocument(next, bytes);
  const round = imported(Buffer.from(output), 'round.xead');
  expect(round.source.document.encoding).toBe('shift_jis');
  expect(round.document.name).toBe('日');
  expect(subsystemDiagramDescription(round.document.groups[0]!)).toBe('説明\n日本');
  expect(round.source.tree.children[0]!.attributes).toMatchObject({
    DatamodelDescription: '説明#EOL#日本',
    DatamodelDescriptions: '説明#EOL#日本',
    Future: 'kept',
  });
  expect(round.source.tree.children[0]!.children[0]!.content).toEqual([{ cdata: 'x&y' }]);
  expect(source.bytes).toEqual(bytes);
});
