import { expect, test } from 'vitest';
import { withNativeReaderOwner } from '../../../tests/fixtures/legacy-reader-owner';
import { newDocument, newField, newTable, type XmlNode } from '@xtea/model';
import {
  applicationFromLegacy,
  exportLegacyDocumentXml as exportWholeXml,
  importLegacyFiles,
} from './index';
const exportLegacyDocumentXml = (document: import('@xtea/model').ModelDocument) =>
  exportWholeXml(withNativeReaderOwner(document));
import { parseXml } from './xml';

function imported(xml: string, kind: 'runtime' | 'design' = 'runtime') {
  const result = importLegacyFiles({
    name: 'Review',
    files: [
      {
        name: `review.${kind === 'runtime' ? 'xeaf' : 'xead'}`,
        base64: Buffer.from(xml).toString('base64'),
      },
    ],
  });
  return applicationFromLegacy(
    result.bundle,
    Object.fromEntries(result.sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
}
const find = (node: XmlNode, name: string): XmlNode[] => [
  ...(node.name === name ? [node] : []),
  ...node.children.flatMap((child) => find(child, name)),
];

test('clearing owned native attributes does not resurrect credentials, binary companions, script holds or menu settings', () => {
  const document = imported(`<System Name="Clear" DatabasePassword="old-secret" Unknown="keep">
    <SubDB ID="Sdb1" Password="old-secret" Extension="keep"/><PrintFont ID="Font1" PDFEncoding="old" Extension="keep"/>
    <Subsystem ID="S" Name="Group" Remarks="old"/>
    <Table ID="T" DB="db" ModuleID="old" Extra="keep"><Field ID="ID" Type="INTEGER" Size="10"/>
      <Field ID="A" Type="BYTEA" ByteaTypeField="ID" NoUpdate="T" Extra="keep"/>
      <Refer ToTable="U" WithKeyFields="ID" ToKeyFields="ID" Optional="T"/>
      <Script Name="table" Text="old" Hold="T"/></Table>
    <Table ID="U"><Field ID="ID" Type="INTEGER" Size="10"/><Key Type="PK" Fields="ID"/></Table>
    <Function ID="F" Type="XF000"><Script Name="child" Text="old" Hold="T"/></Function>
    <Menu ID="M" Name="Menu" HelpURL="old" FunctionsToBeLoaded="F"><Option FunctionID="F" OptionName="old" Index="0"/></Menu></System>`);
  delete document.attributes.DatabasePassword;
  delete document.attributes.Unknown; // Unknown source metadata is not a managed deletion.
  delete document.editorSystem!.subDBs[0]!.attributes.Password;
  delete document.editorSystem!.printFonts[0]!.attributes.PDFEncoding;
  delete document.tables[0]!.attributes.DB;
  delete document.tables[0]!.attributes.ModuleID;
  delete document.tables[0]!.fields[1]!.attributes.ByteaTypeField;
  delete document.tables[0]!.fields[1]!.attributes.NoUpdate;
  delete document.tables[0]!.references[0]!.attributes.Optional;
  delete document.tables[0]!.scripts[0]!.attributes.Hold;
  delete document.functions[0]!.scripts[0]!.attributes.Hold;
  delete document.menus[0]!.helpUrl;
  delete document.menus[0]!.attributes!.HelpURL;
  delete document.menus[0]!.attributes!.FunctionsToBeLoaded;
  delete document.menus[0]!.options![0]!.optionName;
  delete document.menus[0]!.options![0]!.attributes!.OptionName;
  document.diagrams[0]!.attributes.Remarks = 'edited diagram remarks';
  const root = parseXml(exportLegacyDocumentXml(document));
  expect(root.attributes.DatabasePassword).toBeUndefined();
  expect(root.attributes.Unknown).toBe('keep');
  expect(find(root, 'SubDB')[0]!.attributes).toMatchObject({ ID: 'Sdb1', Extension: 'keep' });
  expect(find(root, 'SubDB')[0]!.attributes.Password).toBeUndefined();
  expect(find(root, 'PrintFont')[0]!.attributes.PDFEncoding).toBeUndefined();
  expect(find(root, 'Table')[0]!.attributes.DB).toBeUndefined();
  expect(find(root, 'Table')[0]!.attributes.ModuleID).toBeUndefined();
  expect(find(root, 'Field')[1]!.attributes.ByteaTypeField).toBeUndefined();
  expect(find(root, 'Field')[1]!.attributes.NoUpdate).toBeUndefined();
  expect(find(root, 'Refer')[0]!.attributes.Optional).toBeUndefined();
  expect(find(root, 'Script').every((node) => node.attributes.Hold === undefined)).toBe(true);
  expect(find(root, 'Menu')[0]!.attributes.HelpURL).toBeUndefined();
  expect(find(root, 'Menu')[0]!.attributes.FunctionsToBeLoaded).toBeUndefined();
  expect(find(root, 'Option')[0]!.attributes.OptionName).toBeUndefined();
  expect(find(root, 'Subsystem')[0]!.attributes.Remarks).toBe('edited diagram remarks');
});

test('qualified and dependent reference keys retain native fallback primary keys and automatic dependency fields', () => {
  const document = newDocument('runtime', 'R', 'References');
  const field = (id: string) => ({ ...newField(id, id), type: 'INTEGER', size: 10 });
  for (const id of ['T', 'U', 'V']) {
    const table = newTable(id, id);
    table.fields = [field('ID'), field('NEXT')];
    table.keys = [{ type: 'PK', fields: ['ID'] }];
    document.tables.push(table);
  }
  document.tables[0]!.references = [
    {
      id: 'first',
      target: 'U',
      alias: 'prior',
      fields: ['T.ID'],
      targetFields: [],
      displayFields: [],
      enforce: false,
      attributes: { Order: '0010' },
    },
    {
      id: 'second',
      target: 'V',
      alias: 'next',
      fields: ['prior.NEXT'],
      targetFields: ['ID'],
      displayFields: [],
      enforce: false,
      attributes: { Order: '0020' },
    },
  ];
  const root = parseXml(exportLegacyDocumentXml(document));
  expect(find(root, 'Refer').map((node) => node.attributes)).toMatchObject([
    { WithKeyFields: 'T.ID', ToKeyFields: '', Fields: 'NEXT' },
    { WithKeyFields: 'prior.NEXT', ToKeyFields: 'ID' },
  ]);
  expect(imported(exportLegacyDocumentXml(document)).tables[0]!.references[1]!.fields).toEqual([
    'prior.NEXT',
  ]);
});

test('edited text-form design scripts update mixed text links without dropping unknown child nodes', () => {
  const document = imported(
    '<System><Table ID="1"><Script Name="text">old<Unknown Value="keep"/>tail</Script></Table></System>',
    'design',
  );
  document.tables[0]!.scripts[0]!.text = 'edited\ntext';
  const xml = exportLegacyDocumentXml(document);
  expect(imported(xml, 'design').tables[0]!.scripts[0]!.text).toBe('edited\ntext');
  expect(find(parseXml(xml), 'Unknown')[0]!.attributes.Value).toBe('keep');
});

test('Web-created diagram positions, visibility, instances and relation terminals are materialized and editable after reimport', () => {
  const document = newDocument('design', 'D', 'Diagram');
  for (const id of ['T', 'U']) {
    const table = newTable(id, id);
    table.fields = [newField('A', 'Value')];
    document.tables.push(table);
  }
  document.tables[0]!.position = { x: 123, y: 456 };
  document.relationships = [{ id: 'R', type: 'SUBTYPE', from: 'T', to: 'U', attributes: {} }];
  document.groups = [{ id: 'S', name: 'Subsystem' }];
  document.diagrams = [
    {
      id: 'S',
      name: 'Diagram',
      attributes: {},
      nodes: [{ table: 'T', x: 30, y: 40, visible: false, instance: 'row', attributes: {} }],
      relations: [
        { relationship: 'R', visible: false, sourceIndex: 17, targetIndex: 20, attributes: {} },
      ],
    },
  ];
  const first = imported(exportLegacyDocumentXml(document), 'design');
  expect(first.tables[0]!.position).toEqual({ x: 123, y: 456 });
  expect(first.diagrams[0]!.nodes[0]).toMatchObject({
    x: 30,
    y: 40,
    visible: false,
    instance: 'row',
  });
  expect(first.diagrams[0]!.relations[0]).toMatchObject({
    visible: false,
    sourceIndex: 17,
    targetIndex: 20,
  });
  Object.assign(first.diagrams[0]!.nodes[0]!, { x: 60, y: 80, visible: true, instance: 'edited' });
  Object.assign(first.diagrams[0]!.relations[0]!, {
    visible: true,
    sourceIndex: 23,
    targetIndex: 26,
  });
  const second = imported(exportLegacyDocumentXml(first), 'design');
  expect(second.diagrams[0]!.nodes[0]).toMatchObject({
    x: 60,
    y: 80,
    visible: true,
    instance: 'edited',
  });
  expect(second.diagrams[0]!.relations[0]).toMatchObject({
    visible: true,
    sourceIndex: 23,
    targetIndex: 26,
  });
});

test('literal reserved line-break tokens refuse output instead of changing script or description meaning', () => {
  const document = newDocument('runtime', 'R', 'Token');
  document.scripts = [
    {
      id: 'login',
      name: 'Login',
      event: 'LoginScript',
      phase: '',
      text: "var literal = '#EOL#';",
      attributes: {},
    },
  ];
  expect(() => exportLegacyDocumentXml(document)).toThrow('cannot represent literal #EOL#');
  document.scripts = [];
  document.system!.description = 'literal #EOL#';
  expect(() => exportLegacyDocumentXml(document)).toThrow('cannot represent literal #EOL#');
  const source = imported('<System Descriptions="one#EOL#two" LoginScript="one#EOL#two"/>');
  const round = imported(exportLegacyDocumentXml(source));
  expect(round.system!.description).toBe('one\ntwo');
  expect(round.scripts[0]!.text).toBe('one\ntwo');
});

test('native-only format boundaries and missing system-child identities refuse rather than drop content', () => {
  const document = newDocument('runtime', 'R', 'Invalid');
  document.domains!.entries = [
    {
      id: 'D',
      name: 'Domain',
      type: 'String',
      size: 20,
      scale: 0,
      sqlExpression: '',
      attributes: {},
    },
  ];
  expect(() => exportLegacyDocumentXml(document)).toThrow('require .xead');
  expect(() =>
    exportLegacyDocumentXml(imported('<System><SubDB Name="missing ID"/></System>')),
  ).toThrow('SubDB');
  const design = newDocument('design', 'D', 'Incomplete');
  const table = newTable('T', 'Table');
  table.fields = [{ ...newField('A', 'Value'), domainId: 'MISSING' }];
  design.tables = [table];
  expect(() => exportLegacyDocumentXml(design)).toThrow('DataType');
  delete table.fields[0]!.domainId;
  design.diagrams = [{ id: 'MISSING', name: '', nodes: [], relations: [], attributes: {} }];
  expect(() => exportLegacyDocumentXml(design)).toThrow('Subsystem owner');
  design.diagrams = [];
  design.relationships = [{ id: 'R', type: 'SUBTYPE', from: 'T', to: 'MISSING', attributes: {} }];
  expect(() => exportLegacyDocumentXml(design)).toThrow('endpoint');
});
