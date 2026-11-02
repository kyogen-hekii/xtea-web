import { readFileSync } from 'node:fs';
import { withNativeReaderOwner } from '../../../tests/fixtures/legacy-reader-owner';
import { expect, test } from 'vitest';
import {
  importedFunctionDefinitionFixture,
  newFunctionDefinitionFixture,
} from '../../../tests/fixtures/function-definition-editor';
import {
  newDocument,
  newField,
  newTable,
  newFunction,
  nativeDefinitionDescriptors,
  functionAttributeMatrix,
  functionAttributeValue,
  type ModelDocument,
  type XmlNode,
  type NativeDefinition,
} from '@xtea/model';
import {
  applicationFromLegacy,
  importLegacyFiles,
  exportLegacyDocumentXml as exportWholeXml,
  exportLegacyDocument as exportWholeBytes,
  exportNativeDefinitionsXml,
} from './index';
const exportLegacyDocumentXml = (document: ModelDocument) =>
  exportWholeXml(withNativeReaderOwner(document));
const exportLegacyDocument = (document: ModelDocument, bytes?: Uint8Array) =>
  exportWholeBytes(withNativeReaderOwner(document), bytes);
import { decodeXml, parseXml } from './xml';

function imported(xml: string | Uint8Array, kind: ModelDocument['kind'] = 'runtime') {
  const { bundle, sources } = importLegacyFiles({
    name: 'round trip',
    files: [
      {
        name: `input.${kind === 'design' ? 'xead' : 'xeaf'}`,
        base64: Buffer.from(xml).toString('base64'),
      },
    ],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
}
const rootOf = (document: ModelDocument) => parseXml(exportLegacyDocumentXml(document));
const nodes = (root: XmlNode, kind: string): XmlNode[] => [
  ...(root.name === kind ? [root] : []),
  ...root.children.flatMap((child) => nodes(child, kind)),
];
const attrs = (root: XmlNode, kind: string) => nodes(root, kind).map((node) => node.attributes);

for (const kind of ['design', 'runtime'] as const) {
  test(`${kind}: system, terms, logs, system children, scripts and unknown mixed content survive edits`, () => {
    const document = imported(
      `<System Name="Before" Unknown="root" LoginScript="old" ScriptFunctions="old">
      <Future>before<!--comment--><?keep body?><Inner Flag="yes"/>after</Future>
      <Terms ID="1" Header="old" Descriptions="one#EOL#two" SortKey="010"><Unknown/></Terms>
      <MaintenanceLog ID="1" Headder="old" SortKey="020" Extra="keep"><Unknown/></MaintenanceLog>
      <SubDB ID="Sdb1" Name="old" SecretExtra="keep"><Unknown/></SubDB><PrintFont ID="Font1" Name="old"/>
    </System>`,
      kind,
    );
    const snapshot = document.sourceTree;
    document.name = 'Edited';
    document.attributes.Unknown = 'edited root';
    document.system!.description = '日本語\n<&"\r\t';
    document.system!.version = '2';
    document.system!.refFiles = 'a;b';
    document.system!.docFileFormat = '<CURRENT>/docs';
    document.system!.terms[0]!.header = 'edited term';
    document.system!.terms[0]!.description = 'edited\nterm';
    document.maintenanceLogs![0]!.headder = 'edited log';
    document.maintenanceLogs![0]!.description = 'edited\nlog';
    document.editorSystem!.subDBs[0]!.attributes.Name = 'edited db';
    document.editorSystem!.printFonts[0]!.attributes.Name = 'edited font';
    document.scripts[0]!.text = 'edited\nlogin';
    document.scripts[1]!.text = 'edited\nfunctions';
    const output = rootOf(document);
    expect(output.attributes).toMatchObject({
      Name: 'Edited',
      Unknown: 'edited root',
      LoginScript: 'edited#EOL#login',
      ScriptFunctions: 'edited#EOL#functions',
    });
    expect(attrs(output, 'Terms')[0]).toMatchObject({
      ID: '1',
      Header: 'edited term',
      Descriptions: 'edited#EOL#term',
    });
    expect(attrs(output, 'MaintenanceLog')[0]).toMatchObject({
      ID: '1',
      Headder: 'edited log',
      Extra: 'keep',
    });
    expect(attrs(output, 'SubDB')[0]).toMatchObject({ Name: 'edited db', SecretExtra: 'keep' });
    expect(attrs(output, 'PrintFont')[0]).toMatchObject({ Name: 'edited font' });
    const future = nodes(output, 'Future')[0]!;
    expect(future.text).toBe('beforeafter');
    expect(future.content).toEqual([
      'before',
      { comment: 'comment' },
      { instruction: { target: 'keep', body: 'body' } },
      { nodeId: future.children[0]!.id },
      'after',
    ]);
    const round = imported(exportLegacyDocumentXml(document), kind);
    expect(round.system).toMatchObject({
      ...document.system,
      terms: [expect.objectContaining({ header: 'edited term', description: 'edited\nterm' })],
    });
    expect(document.sourceTree).toBe(snapshot);
  });
}

test('runtime: edited/add/delete fields and tables, binary types, keys, references and scripts round trip', () => {
  const document = imported(`<System Name="tables"><Unknown/>
    <Table ID="T" Name="old" Extra="keep"><Field ID="OLD" Type="INTEGER" Size="10"/>
      <Field ID="PAYLOAD" Type="BYTEA" ByteaTypeField="KIND" Size="20" Nullable="F" Extra="field"><Unknown/></Field>
      <Field ID="KIND" Type="VARCHAR" Size="40"/>
      <Key Type="PK" Fields="OLD" Extra="key"><Unknown/></Key>
      <Refer ToTable="U" WithKeyFields="OLD" ToKeyFields="ID" Fields="ID" Extra="refer"><Unknown/></Refer>
      <Script Name="old" EventP="BR" Text="old" Extra="script"><Unknown/></Script><Future/>
    </Table><Table ID="U"><Field ID="ID" Type="INTEGER" Size="10"/><Key Type="PK" Fields="ID"/></Table>
    <Table ID="REMOVE"><Field ID="ID"/></Table></System>`);
  const table = document.tables[0]!;
  table.name = 'edited table';
  table.description = 'edited\nremarks';
  table.fields[0]!.id = 'ID';
  table.fields[0]!.name = 'edited ID';
  table.fields[1]!.name = 'edited bytes';
  table.fields[1]!.type = 'BINARY';
  table.fields[1]!.attributes.ByteaTypeField = 'KIND';
  table.fields[1]!.size = 64;
  table.fields[1]!.nullable = true;
  table.fields.push({ ...newField('BLOB', 'Blob'), type: 'BLOB', size: 0 });
  table.fields.push({
    ...newField('BYTEA', 'Bytes'),
    type: 'BYTEA',
    attributes: { ByteaTypeField: 'KIND' },
  });
  table.keys[0]!.fields = ['ID'];
  table.references[0]!.fields = ['ID'];
  table.scripts[0]!.text = 'edited\nscript';
  table.scripts[0]!.name = 'edited script';
  document.tables.pop();
  const added = newTable('NEW', 'new table');
  added.fields = [newField('ID', 'id')];
  document.tables.push(added);
  const xml = exportLegacyDocumentXml(document);
  const output = parseXml(xml);
  expect(attrs(output, 'Table').map((a) => a.ID)).toEqual(['T', 'U', 'NEW']);
  expect(attrs(output, 'Key')[0]).toMatchObject({ Fields: 'ID', Extra: 'key' });
  expect(attrs(output, 'Refer')[0]).toMatchObject({ WithKeyFields: 'ID', Extra: 'refer' });
  expect(attrs(output, 'Script')[0]).toMatchObject({ Text: 'edited#EOL#script', Extra: 'script' });
  expect(nodes(output, 'Unknown')).toHaveLength(5);
  const round = imported(xml);
  expect(round.tables[0]).toMatchObject({
    name: table.name,
    description: table.description,
    fields: table.fields.map(({ sourceNodeId: _id, attributes: _attrs, ...field }) =>
      expect.objectContaining(field),
    ),
    keys: [expect.objectContaining({ fields: ['ID'] })],
    scripts: [expect.objectContaining({ text: 'edited\nscript', name: 'edited script' })],
  });
  expect(round.tables[0]!.fields[1]!.attributes.ByteaTypeField).toBe('KIND');
  expect(round.tables[0]!.fields.map((field) => field.type)).toEqual([
    'INTEGER',
    'BINARY',
    'VARCHAR',
    'BLOB',
    'BYTEA',
  ]);
});

test('feature-scoped descriptor overlays write every attribute; complete reader contracts are tested separately', () => {
  const document = newDocument('design', 'D', 'Design');
  document.functions = [newFunction('F', newTable('T', 'Function'), 'XF000')];
  const entries: NativeDefinition[] = [];
  const parents = new Map<string, string>([
    ['System', '$system'],
    ['System/Function', 'function:F'],
  ]);
  for (const [kind, spec] of Object.entries(nativeDefinitionDescriptors)) {
    const id = `entry-${kind}`;
    parents.set(spec.path, id);
    const parentId = parents.get(spec.path.slice(0, spec.path.lastIndexOf('/')))!;
    expect(parentId).toBeDefined();
    entries.push({
      id,
      kind,
      parentId,
      attributes: Object.fromEntries(
        spec.attributes.map((name) => [name, name === 'ID' ? kind : `value-${name}`]),
      ),
    } as NativeDefinition);
  }
  document.nativeDefinitions = { format: 1, entries };
  const assertEntries = (root: XmlNode, prefix: string) => {
    for (const entry of entries) {
      const output = nodes(root, entry.kind)[0]!;
      for (const [key, value] of Object.entries(entry.attributes))
        expect(output.attributes[key], `${entry.kind}@${key}`).toBe(prefix + value);
    }
  };
  assertEntries(parseXml(exportNativeDefinitionsXml(document)), '');
  const round = imported(exportNativeDefinitionsXml(document), 'design');
  for (const entry of round.nativeDefinitions!.entries)
    entry.attributes = Object.fromEntries(
      Object.entries(entry.attributes).map(([key, value]) => [key, `edited-${value}`]),
    );
  assertEntries(parseXml(exportNativeDefinitionsXml(round)), 'edited-');
});

for (const type of ['XF000', 'XF100', 'XF110', 'XF200', 'XF290', 'XF300', 'XF310', 'XF390']) {
  test(`${type}: Web-created and imported edited function metadata and supported children round trip`, () => {
    const document = newDocument('runtime', 'R', 'Runtime');
    const table = newTable('T', 'Table');
    table.fields = [newField('ID', 'id')];
    table.keys = [{ type: 'PK', fields: ['ID'] }];
    document.tables = [table];
    const fn = newFunction('F', table, type);
    fn.fields = [];
    fn.columns = [];
    fn.filters = [];
    fn.buttons = [];
    document.functions = [fn];
    document.editorSystem!.printFonts = [
      {
        id: 'Font1',
        attributes: { FontName: 'Dialog', PDFFontName: 'Helvetica', PDFEncoding: 'Cp1252' },
      },
    ];
    const field = {
      source: 'T.ID',
      caption: 'Value',
      options: '',
      visible: true,
      attributes: { Extra: 'keep' },
    };
    if (['XF200', 'XF300', 'XF310'].includes(type)) fn.fields = [field];
    if (['XF100', 'XF110'].includes(type)) fn.columns = [field];
    if (['XF100', 'XF110'].includes(type)) fn.filters = [field];
    if (type === 'XF200') {
      fn.tabs = [{ id: 'tab', caption: 'Tab', attributes: {} }];
      fn.fields.push({ ...field, tab: 'tab' });
    }
    if (type === 'XF110') {
      fn.attributes.BatchTable = 'T';
      fn.batchFields = [field];
    }
    if (['XF290', 'XF390'].includes(type))
      fn.phrases = [
        {
          id: 'p',
          attributes: { Value: 'Text', FontID: 'Font1', FontSize: '12', Block: 'HEADER' },
        },
      ];
    if (['XF300', 'XF310', 'XF390'].includes(type))
      fn.details = [
        {
          id: 'd',
          name: 'Detail',
          table: 'T',
          headerFields: ['ID'],
          keyFields: ['ID'],
          columns: [field],
          filters: [],
          buttons: [],
          scripts: [],
          attributes: type === 'XF390' ? { FontSize: '12' } : {},
        },
      ];
    fn.scripts =
      type === 'XF000'
        ? [
            {
              id: 'execute',
              name: 'Function',
              event: 'execute',
              phase: '',
              text: 'one\ntwo',
              attributes: {},
            },
          ]
        : [];
    document.menus = [
      {
        id: 'M',
        name: 'Menu',
        functions: ['F'],
        options: [{ functionId: 'F', index: '0', optionName: 'Choice' }],
      },
    ];
    document.groups = [{ id: 'S', name: 'Subsystem' }];
    fn.group = 'S';
    let round = imported(exportLegacyDocumentXml(document));
    expect(round.functions[0]).toMatchObject({ name: fn.name, type, group: 'S' });
    expect(round.menus[0]).toMatchObject({
      id: 'M',
      options: [expect.objectContaining({ functionId: 'F', optionName: 'Choice' })],
    });
    expect(round.groups[0]!.name).toBe('Subsystem');
    round.functions[0]!.name = 'Edited';
    round = imported(exportLegacyDocumentXml(round));
    expect(round.functions[0]!.name).toBe('Edited');
    expect(round.functions[0]!.fields.map((item) => item.source)).toEqual(
      fn.fields.map((item) => item.source),
    );
    expect(round.functions[0]!.columns.map((item) => item.source)).toEqual(
      (type === 'XF310' ? fn.details[0]!.columns : fn.columns).map((item) => item.source),
    );
    if (fn.phrases) expect(round.functions[0]!.phrases![0]!.attributes.Value).toBe('Text');
    if (fn.tabs) expect(round.functions[0]!.tabs![0]!.caption).toBe('Tab');
    if (fn.details.length)
      expect(round.functions[0]!.details[0]!.columns[0]!.caption).toBe('Value');
    if (type === 'XF000') expect(round.functions[0]!.scripts[0]!.text).toBe('one\ntwo');
  });
}

test('source encoding, BOM and line-break meaning survive UTF-8, UTF-16LE/BE and CP932', () => {
  const xml =
    '<?xml version="1.0" encoding="UTF-16"?><System Name="日本語"><Future Text="a&#13;&#10;b"/></System>';
  const le = Buffer.from(xml, 'utf16le');
  for (const bytes of [
    Buffer.concat([Buffer.from([0xff, 0xfe]), le]),
    Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(le).swap16()]),
  ]) {
    const document = imported(bytes);
    document.name = '編集';
    const output = exportLegacyDocument(document, bytes);
    expect(Buffer.from(output).subarray(0, 2)).toEqual(bytes.subarray(0, 2));
    expect(imported(output).name).toBe('編集');
    expect(attrs(parseXml(decodeXml(output).text), 'Future')[0]!.Text).toBe('a\r\nb');
  }
  const cp = Buffer.concat([
    Buffer.from('<?xml version="1.0" encoding="Shift_JIS"?><System Name="'),
    Buffer.from([0x93, 0xfa, 0x96, 0x7b]),
    Buffer.from('"/>'),
  ]);
  const document = imported(cp);
  document.name = '日本語';
  const output = exportLegacyDocument(document, cp);
  expect(decodeXml(output).encoding).toBe('shift_jis');
  expect(imported(output).name).toBe('日本語');
  document.name = '😀';
  expect(() => exportLegacyDocument(document, cp)).toThrow('cannot be represented');
  expect(imported(exportLegacyDocument(document)).name).toBe('😀');
  const bom = Buffer.from([0xef, 0xbb, 0xbf]);
  expect(
    Buffer.from(
      exportLegacyDocument(document, Buffer.concat([bom, Buffer.from('<System/>')])),
    ).subarray(0, 3),
  ).toEqual(bom);
});

test('invalid XML, ambiguous identities, incomplete keys/references/tabs and unrepresentable scripts refuse output', () => {
  const document = newDocument('runtime', 'R', 'Runtime');
  const table = newTable('T', 'Table');
  table.fields = [newField('ID', 'ID')];
  document.tables = [table];
  table.keys = [{ type: 'PK', fields: ['missing'] }];
  expect(() => exportLegacyDocumentXml(document)).toThrow('Key');
  table.keys = [];
  document.tables.push(table);
  expect(() => exportLegacyDocumentXml(document)).toThrow('duplicate ID');
  document.tables.pop();
  document.name = '\u0000';
  expect(() => exportLegacyDocumentXml(document)).toThrow('XML');
  document.name = 'valid';
  document.scripts = [
    { id: 's', event: 'unrepresentable', phase: '', text: 'code', name: '', attributes: {} },
  ];
  expect(() => exportLegacyDocumentXml(document)).toThrow('cannot be represented');
  document.scripts = [];
  table.references = [
    {
      id: 'r',
      target: 'MISSING',
      alias: '',
      fields: ['ID'],
      targetFields: ['ID'],
      displayFields: [],
      enforce: false,
      attributes: {},
    },
  ];
  expect(() => exportLegacyDocumentXml(document)).toThrow('Refer');
  table.references = [];
  document.functions = [newFunction('F', table, 'XF200')];
  document.functions[0]!.fields[0]!.tab = 'missing';
  expect(() => exportLegacyDocumentXml(document)).toThrow('Tab');
  document.functions = [];
  document.attributes = {
    A: 'x'.repeat(1_800_000),
    B: 'x'.repeat(1_800_000),
    C: 'x'.repeat(1_800_000),
  };
  expect(() => exportLegacyDocument(document)).toThrow('5 MiB');
});

test('design: table/domain/key/relation/diagram properties and source-only styles/instances survive whole-file edits', () => {
  const document = imported(
    `<System Name="Design"><DataType ID="1" Name="Domain" BasicType="String" Length="20" Decimal="0"/>
    <Subsystem ID="1" Name="Before"><SubsystemTable TableID="1" BoxPosition="10,20" ExtDivLoc="600" ShowOnModel="true"><Instance Text="source-only" SortKey="010"/></SubsystemTable><SubsystemRelationship RelationshipID="1" TerminalIndex1="17" TerminalIndex2="20"/></Subsystem>
    <Table ID="1" Name="Before" SortKey="010" SubsystemID="1"><TableField ID="1" Name="Before" DataTypeID="1" SortKey="0010" NotNull="false" Extra="keep"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="1" SortKey="010" Extra="part"/></TableKey></Table>
    <Table ID="2"><TableField ID="2" DataTypeID="1" SortKey="0020"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="2" SortKey="0010"/></TableKey></Table>
    <Relationship ID="1" Type="SUBTYPE" Table1ID="1" Table2ID="2" TableKey1ID="1" TableKey2ID="1"><Unknown/></Relationship>
    <Function ID="1" Name="Before" Summary="before"><IOPanel ID="1" Size="100,30" ImageText="Text"><IOPanelStyle Value="0,4,UL"/></IOPanel><IOSpool ID="2" Size="200,30" ImageText="Text"><IOSpoolStyle Value="0,4,FG,BLUE"/></IOSpool></Function></System>`,
    'design',
  );
  document.domains!.entries[0]!.name = 'Edited domain';
  document.tables[0]!.name = 'Edited table';
  document.tables[0]!.code = '020';
  document.tables[0]!.fields[0]!.name = 'Edited field';
  document.tables[0]!.fields[0]!.nullable = false;
  document.tables[0]!.keys[0]!.components![0]!.sortKey = '020';
  document.relationships[0]!.attributes.ExistWhen1 = 'value > 0';
  document.groups[0]!.name = 'Edited subsystem';
  document.groups[0]!.description = 'edited\nsubsystem';
  document.diagrams[0]!.attributes.DatamodelDescription = 'edited diagram';
  document.diagrams[0]!.nodes[0]!.attributes.BoxPosition = '20,30';
  document.diagrams[0]!.nodes[0]!.x = 30;
  document.diagrams[0]!.nodes[0]!.y = 60;
  document.functions[0]!.name = 'Edited function';
  document.functions[0]!.attributes.Summary = 'edited summary';
  const xml = exportLegacyDocumentXml(document);
  const root = parseXml(xml);
  expect(attrs(root, 'Instance')[0]).toMatchObject({ Text: 'source-only', SortKey: '010' });
  expect(attrs(root, 'IOPanelStyle')[0]!.Value).toBe('0,4,UL');
  expect(attrs(root, 'IOSpoolStyle')[0]!.Value).toBe('0,4,FG,BLUE');
  const round = imported(xml, 'design');
  expect(round.domains!.entries[0]!.name).toBe('Edited domain');
  expect(round.tables[0]).toMatchObject({
    name: 'Edited table',
    code: '020',
    fields: [expect.objectContaining({ name: 'Edited field', nullable: false })],
  });
  expect(round.tables[0]!.keys[0]!.components![0]).toMatchObject({
    sortKey: '020',
    attributes: { Extra: 'part' },
  });
  expect(round.relationships[0]!.attributes.ExistWhen1).toBe('value > 0');
  expect(round.groups[0]).toMatchObject({
    name: 'Edited subsystem',
    description: 'edited\nsubsystem',
  });
  expect(round.diagrams[0]).toMatchObject({
    attributes: { DatamodelDescription: 'edited diagram' },
    nodes: [expect.objectContaining({ x: 30, y: 60 })],
  });
  expect(round.functions[0]).toMatchObject({
    name: 'Edited function',
    attributes: { Summary: 'edited summary' },
  });
});

test('inventory enumerates every indexed element and attribute in both formats', () => {
  const index = JSON.parse(
    readFileSync(new URL('../../../docs/inventory/details.json', import.meta.url), 'utf8'),
  );
  const inventory = readFileSync(
    new URL('../../../docs/legacy-export-inventory.md', import.meta.url),
    'utf8',
  );
  let count = 0;
  for (const source of ['modeler/help/XeadFileFormat.pdf', 'driver/help/XeafFileFormat.pdf']) {
    const section = inventory.split(`## ${source}\n`)[1]!.split('\n## ')[0]!;
    const rows = index.xmlAttributes.filter((row: { source: string }) => row.source === source);
    count += rows.length;
    for (const row of rows) {
      const line = section.split('\n').find((line) => line.startsWith(`| \`${row.scope}\` |`));
      expect(line, `${source}:${row.scope}@${row.attribute}`).toContain(`\`${row.attribute}\``);
    }
  }
  expect(count).toBe(533);
});

for (const mode of ['new', 'imported'] as const) {
  test(`${mode}: whole-document orchestration retains every runtime function matrix value`, () => {
    const document = withNativeReaderOwner(
      (mode === 'new' ? newFunctionDefinitionFixture() : importedFunctionDefinitionFixture())
        .documents[0]!,
    );
    document.editorSystem!.printFonts = [
      {
        id: 'Font1',
        attributes: { FontName: 'Dialog', PDFFontName: 'Helvetica', PDFEncoding: 'Cp1252' },
      },
    ];
    for (const fn of document.functions) {
      for (const detail of fn.details) {
        if (detail.attributes.FontID) detail.attributes.FontID = 'Font1';
        if (fn.type === 'XF390') detail.attributes.FontSize ??= '12';
      }
      fn.name = 'Edited ' + fn.type;
      fn.description = 'Edited remarks';
    }
    const round = imported(exportLegacyDocumentXml(document));
    document.functions.forEach((fn, index) => {
      const actual = round.functions[index]!;
      for (const name of functionAttributeMatrix[fn.type]!)
        expect(functionAttributeValue(actual, name), `${fn.type}@${name}`).toBe(
          functionAttributeValue(fn, name),
        );
      expect(actual.description).toBe('Edited remarks');
    });
  });
}

test('fresh fields reusing deleted IDs never inherit unknown metadata; older ambiguous provenance refuses', () => {
  const document = imported(
    '<System><Table ID="T"><Field ID="A" Name="Old" Extra="secret"><Unknown/></Field><Key Type="PK" Fields="A"><UnknownKey/></Key></Table></System>',
  );
  document.tables[0]!.fields = [newField('A', 'Replacement')];
  const xml = exportLegacyDocumentXml(document);
  expect(xml).not.toContain('secret');
  expect(xml).not.toContain('<Unknown>');
  expect(xml).toContain('<UnknownKey>');
  const older = imported('<System><Table ID="T"><Field ID="A" Extra="keep"/></Table></System>');
  delete older.fieldIdentityVersion;
  delete older.tables[0]!.fields[0]!.sourceNodeId;
  expect(exportLegacyDocumentXml(older)).toContain('Extra="keep"');
  older.tables[0]!.fields[0]!.id = 'RENAMED';
  expect(() => exportLegacyDocumentXml(older)).toThrow('Reimport this older source');
});
