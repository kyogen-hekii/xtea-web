import { expect, test } from 'vitest';
import {
  newDocument,
  newTable,
  newField,
  newFunction,
  newDetail,
  sourceField,
  referenceProblems,
  systemFields,
  editFunctionAttribute,
  type XmlNode,
} from '@xtea/model';
import {
  applicationFromLegacy,
  importLegacyFiles,
  exportLegacyDocumentXml,
  exportNativeDefinitionsXml,
  exportRuntimeFunctionsXml,
} from './index';
import { parseXml } from './xml';
const children = (root: XmlNode, kind: string) =>
  root.children.filter((node) => node.name === kind);
const javaInt = (value: string | undefined) =>
  value !== undefined &&
  /^\+?\d+$/.test(value) &&
  Number(value) >= 0 &&
  Number(value) <= 2147483647;
function imported(xml: string, kind: 'design' | 'runtime' = 'design') {
  const { bundle, sources } = importLegacyFiles({
    name: 'Reader',
    files: [
      {
        name: `reader.${kind === 'design' ? 'xead' : 'xeaf'}`,
        base64: Buffer.from(xml).toString('base64'),
      },
    ],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
}
function complete(kind: 'design' | 'runtime' = 'design') {
  const doc = newDocument(kind, 'reader', 'Reader');
  doc.groups = [{ id: 'web-subsystem', name: 'Application' }];
  if (kind === 'design')
    doc.nativeDefinitions!.entries = [
      {
        id: 'table-type',
        kind: 'TableType',
        parentId: '$system',
        attributes: { ID: 'table-type', Name: 'Table type' },
      },
    ];
  for (const id of ['Left', 'Right']) {
    const table = newTable(id, id);
    table.group = 'web-subsystem';
    if (kind === 'design') table.attributes.TableTypeID = 'table-type';
    table.fields = [newField('ID', 'Identifier')];
    table.keys = [{ id: 'primary', type: 'PK', fields: ['ID'] }];
    doc.tables.push(table);
  }
  return doc;
}
for (const kind of ['design', 'runtime'] as const) {
  test(`RV-01 ${kind}: root format version is directly parseable by the original Float reader`, () => {
    const doc = newDocument(kind, 'D', 'New');
    expect(doc.attributes.FormatVersion).toBeUndefined();
    const root = parseXml(exportLegacyDocumentXml(doc));
    expect(root.attributes.FormatVersion).toBe('1.2');
    expect(Number.isFinite(Math.fround(Number(root.attributes.FormatVersion)))).toBe(true);
    for (const invalid of ['', 'NaN', 'Infinity', '1.2junk', '9', '-1']) {
      doc.attributes.FormatVersion = invalid;
      expect(() => exportLegacyDocumentXml(doc), invalid).toThrow('FormatVersion');
    }
    doc.attributes.FormatVersion = '1.1 ';
    expect(parseXml(exportLegacyDocumentXml(doc)).attributes.FormatVersion).toBe('1.1 ');
  });
  for (const owner of ['Table', 'Function'] as const)
    test(`RV-03 ${kind}: ${owner} without a subsystem cannot produce a file`, () => {
      const doc = newDocument(kind, 'D', 'Missing owner');
      if (owner === 'Table') doc.tables = [newTable('T', 'Table')];
      else doc.functions = [newFunction('F', newTable('T', 'Table'), 'XF000')];
      expect(() => exportLegacyDocumentXml(doc)).toThrow('Subsystem owner');
      doc.groups = [{ id: 'other', name: 'Other' }];
      expect(() => exportLegacyDocumentXml(doc)).toThrow('Subsystem owner');
    });
}

test('RV-02: new relationship and term IDs are stable Java ints and diagram/key references resolve in emitted XML', () => {
  const doc = complete();
  const relationId = '5489d47c-c152-42ce-b61e-8d539ee02396';
  doc.relationships = [
    {
      id: relationId,
      type: 'SUBTYPE',
      from: 'Left',
      to: 'Right',
      attributes: { TableKey1ID: 'primary', TableKey2ID: 'primary' },
    },
  ];
  doc.system!.terms = [
    {
      id: 'web-term',
      header: 'Term',
      description: '',
      htmlFileName: '',
      sortKey: '10',
      attributes: {},
    },
  ];
  doc.diagrams = [
    {
      id: 'web-subsystem',
      name: 'Application',
      nodes: [{ table: 'Left', x: 30, y: 40, visible: true, instance: '', attributes: {} }],
      relations: [
        {
          relationship: relationId,
          visible: true,
          sourceIndex: 17,
          targetIndex: 20,
          attributes: {},
        },
      ],
      attributes: {},
    },
  ];
  const before = structuredClone(doc);
  const first = parseXml(exportLegacyDocumentXml(doc)),
    second = parseXml(exportLegacyDocumentXml(doc));
  const relation = children(first, 'Relationship')[0]!,
    term = children(first, 'Terms')[0]!;
  expect(javaInt(relation.attributes.ID)).toBe(true);
  expect(javaInt(term.attributes.ID)).toBe(true);
  expect(children(second, 'Relationship')[0]!.attributes.ID).toBe(relation.attributes.ID);
  expect(children(second, 'Terms')[0]!.attributes.ID).toBe(term.attributes.ID);
  const subsystem = children(first, 'Subsystem')[0]!;
  const diagramRelation = children(subsystem, 'SubsystemRelationship')[0]!;
  expect(diagramRelation.attributes.RelationshipID).toBe(relation.attributes.ID);
  const tables = children(first, 'Table');
  for (const [tableAttribute, keyAttribute] of [
    ['Table1ID', 'TableKey1ID'],
    ['Table2ID', 'TableKey2ID'],
  ]) {
    const table = tables.find(
      (node) => node.attributes.ID === relation.attributes[tableAttribute!],
    )!;
    expect(table).toBeDefined();
    const key = children(table, 'TableKey').find(
      (node) => node.attributes.ID === relation.attributes[keyAttribute!],
    )!;
    expect(key).toBeDefined();
    const fieldIds = children(table, 'TableField').map((node) => node.attributes.ID);
    for (const part of children(key, 'TableKeyField'))
      expect(fieldIds).toContain(part.attributes.FieldID);
  }
  const box = children(subsystem, 'SubsystemTable')[0]!;
  expect(tables.map((node) => node.attributes.ID)).toContain(box.attributes.TableID);
  expect(javaInt(box.attributes.ExtDivLoc)).toBe(true);
  expect(box.attributes.BoxPosition).toMatch(/^\d+,\d+$/);
  expect(doc).toEqual(before);
});

test('stable native identities survive term reordering; collisions refuse rather than renumber another owner', () => {
  const doc = complete();
  doc.system!.terms = [
    {
      id: 'first',
      header: 'First',
      description: '',
      htmlFileName: '',
      sortKey: '10',
      attributes: {},
    },
    {
      id: 'second',
      header: 'Second',
      description: '',
      htmlFileName: '',
      sortKey: '20',
      attributes: {},
    },
  ];
  doc.relationships = [
    {
      id: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',
      type: 'SUBTYPE',
      from: 'Left',
      to: 'Right',
      attributes: { TableKey1ID: 'primary', TableKey2ID: 'primary' },
    },
  ];
  const first = parseXml(exportLegacyDocumentXml(doc));
  const termId = children(first, 'Terms').find((node) => node.attributes.Header === 'First')!
    .attributes.ID;
  const relationshipId = children(first, 'Relationship')[0]!.attributes.ID!;
  doc.system!.terms.reverse();
  expect(
    children(parseXml(exportLegacyDocumentXml(doc)), 'Terms').find(
      (node) => node.attributes.Header === 'First',
    )!.attributes.ID,
  ).toBe(termId);
  doc.relationships.push({
    id: relationshipId,
    type: 'SUBTYPE',
    from: 'Right',
    to: 'Left',
    attributes: { TableKey1ID: 'primary', TableKey2ID: 'primary' },
  });
  expect(() => exportLegacyDocumentXml(doc)).toThrow('native identity collision');
  doc.relationships[1]!.id = String(Number(relationshipId) + 1);
  expect(
    children(parseXml(exportLegacyDocumentXml(doc)), 'Relationship').map(
      (node) => node.attributes.ID,
    ),
  ).toContain(relationshipId);
});

test('RV-02: imported numeric IDs retain their original spelling; invalid imported IDs refuse', () => {
  const doc = imported(
    '<System FormatVersion="1.2"><Subsystem ID="1"/><TableType ID="8"/><DataType ID="4" BasicType="String" Length="20" Decimal="0"/><Table ID="2" SubsystemID="1" TableTypeID="8"><TableField ID="3" DataTypeID="4" SortKey="0010"/><TableKey ID="5" Type="PK"><TableKeyField FieldID="3" SortKey="0010"/></TableKey></Table><Relationship ID="007" Type="SUBTYPE" Table1ID="2" Table2ID="2" TableKey1ID="5" TableKey2ID="5"/><Terms ID="009" Header="Existing"/></System>',
  );
  const root = parseXml(exportLegacyDocumentXml(doc));
  expect(children(root, 'Relationship')[0]!.attributes.ID).toBe('007');
  expect(children(root, 'Terms')[0]!.attributes.ID).toBe('009');
  for (const fragment of [
    '<Terms ID="bad"/>',
    '<MaintenanceLog ID="bad"/>',
    '<Relationship ID="bad" Table1ID="2" Table2ID="2"/>',
  ]) {
    const invalid = imported(
      `<System><Subsystem ID="1"/><Table ID="2" SubsystemID="1"/>${fragment}</System>`,
    );
    expect(() => exportLegacyDocumentXml(invalid)).toThrow('imported native ID');
  }
});

test('RV-03: Task RoleID must resolve to exactly one emitted Role', () => {
  const doc = complete();
  doc.nativeDefinitions!.entries = [
    {
      id: 'task',
      kind: 'Task',
      parentId: '$system',
      attributes: { ID: 'task', RoleID: 'missing' },
    },
  ];
  expect(() => exportLegacyDocumentXml(doc)).toThrow('RoleID');
  doc.nativeDefinitions!.entries.push(
    { id: 'department', kind: 'Department', parentId: '$system', attributes: { ID: 'department' } },
    { id: 'table-type', kind: 'TableType', parentId: '$system', attributes: { ID: 'table-type' } },
    {
      id: 'role',
      kind: 'Role',
      parentId: '$system',
      attributes: { ID: 'missing', Name: 'Role', DepartmentID: 'department' },
    },
  );
  const root = parseXml(exportLegacyDocumentXml(doc));
  expect(children(root, 'Task')[0]!.attributes.RoleID).toBe(
    children(root, 'Role')[0]!.attributes.ID,
  );
});

test('RV-04: two XF310 details cannot be flattened by either complete or scoped export', () => {
  const doc = complete('runtime');
  const fn = newFunction('F', doc.tables[0]!, 'XF310');
  fn.details = [
    newDetail('first', doc.tables[0]!, doc.tables[1]!),
    newDetail('second', doc.tables[0]!, doc.tables[1]!),
  ];
  doc.functions = [fn];
  expect(() => exportRuntimeFunctionsXml(doc)).toThrow('one detail slot');
  expect(() => exportLegacyDocumentXml(doc)).toThrow('明細は1つ');
});

test('audit: every new integer-ID namespace and workflow/IO/diagram reference is directly readable', () => {
  const doc = complete();
  const fn = newFunction('function', doc.tables[0]!, 'XF000');
  fn.attributes.FunctionTypeID = 'function-type';
  doc.functions = [fn];
  doc.tables[0]!.attributes.TableTypeID = 'table-type';
  doc.nativeDefinitions!.entries = [
    {
      id: 'dept',
      kind: 'Department',
      parentId: '$system',
      attributes: { ID: 'department', Name: 'Department' },
    },
    {
      id: 'tt',
      kind: 'TaskType',
      parentId: '$system',
      attributes: { ID: 'task-type', Name: 'Task type' },
    },
    {
      id: 'tbl',
      kind: 'TableType',
      parentId: '$system',
      attributes: { ID: 'table-type', Name: 'Table type' },
    },
    {
      id: 'ft',
      kind: 'FunctionType',
      parentId: '$system',
      attributes: { ID: 'function-type', Name: 'Function type' },
    },
    {
      id: 'role',
      kind: 'Role',
      parentId: '$system',
      attributes: { ID: 'role', Name: 'Role', DepartmentID: 'department' },
    },
    {
      id: 'task',
      kind: 'Task',
      parentId: '$system',
      attributes: { ID: 'task', Name: 'Task', RoleID: 'role', TaskTypeID: 'task-type' },
    },
    { id: 'action', kind: 'TaskAction', parentId: 'task', attributes: { Label: 'Action' } },
    {
      id: 'call',
      kind: 'TaskFunctionIO',
      parentId: 'action',
      attributes: { FunctionID: 'function', IOID: 'panel' },
    },
    {
      id: 'area',
      kind: 'SubjectArea',
      parentId: '$system',
      attributes: { ID: 'area', Name: 'Area' },
    },
    {
      id: 'node1',
      kind: 'DataflowNode',
      parentId: 'area',
      attributes: { ID: 'left-node', RoleID: 'role', Type: 'Subject' },
    },
    {
      id: 'node2',
      kind: 'DataflowNode',
      parentId: 'area',
      attributes: { ID: 'right-node', TaskID: 'task', Type: 'Process' },
    },
    {
      id: 'line',
      kind: 'DataflowLine',
      parentId: 'area',
      attributes: { ID: 'line', NodeID1: 'left-node', NodeID2: 'right-node' },
    },
    {
      id: 'panel',
      kind: 'IOPanel',
      parentId: 'function:function',
      attributes: { ID: 'panel', Name: 'Panel' },
    },
    {
      id: 'io',
      kind: 'IOTable',
      parentId: 'function:function',
      attributes: { ID: 'table-io', TableID: 'Left' },
    },
    { id: 'io-field', kind: 'IOTableField', parentId: 'io', attributes: { FieldID: 'ID' } },
  ];
  const root = parseXml(exportLegacyDocumentXml(doc));
  const role = children(root, 'Role')[0]!,
    task = children(root, 'Task')[0]!,
    area = children(root, 'SubjectArea')[0]!,
    outputFunction = children(root, 'Function')[0]!;
  for (const node of [
    ...root.children.filter((node) =>
      [
        'Department',
        'TaskType',
        'TableType',
        'FunctionType',
        'Role',
        'Task',
        'SubjectArea',
        'Function',
        'Table',
        'DataType',
      ].includes(node.name),
    ),
    ...area.children,
    ...outputFunction.children,
  ])
    expect(javaInt(node.attributes.ID), node.name).toBe(true);
  expect(role.attributes.DepartmentID).toBe(children(root, 'Department')[0]!.attributes.ID);
  expect(task.attributes.RoleID).toBe(role.attributes.ID);
  expect(task.attributes.TaskTypeID).toBe(children(root, 'TaskType')[0]!.attributes.ID);
  expect(outputFunction.attributes.FunctionTypeID).toBe(
    children(root, 'FunctionType')[0]!.attributes.ID,
  );
  const call = children(children(task, 'TaskAction')[0]!, 'TaskFunctionIO')[0]!;
  expect(call.attributes.FunctionID).toBe(outputFunction.attributes.ID);
  expect(call.attributes.IOID).toBe(children(outputFunction, 'IOPanel')[0]!.attributes.ID);
  expect(javaInt(call.attributes.IOIDSeq)).toBe(true);
  expect(children(outputFunction, 'IOPanel')[0]!.attributes.Size).toBe('100,30');
  const io = children(outputFunction, 'IOTable')[0]!,
    table = children(root, 'Table').find((node) => node.attributes.ID === io.attributes.TableID)!;
  expect(children(table, 'TableField').map((node) => node.attributes.ID)).toContain(
    children(io, 'IOTableField')[0]!.attributes.FieldID,
  );
  const line = children(area, 'DataflowLine')[0]!,
    nodeIds = children(area, 'DataflowNode').map((node) => node.attributes.ID);
  expect(nodeIds).toContain(line.attributes.NodeID1);
  expect(nodeIds).toContain(line.attributes.NodeID2);
  expect(area.attributes.BoundarySize).toBe('700,500');
});

test('audit: runtime counter IDs and DB/font references are validated without renaming executable identifiers', () => {
  const doc = complete('runtime');
  doc.editorSystem!.subDBs = [{ id: 'Sdb1', attributes: { Name: 'fixture only' } }];
  doc.editorSystem!.printFonts = [
    {
      id: 'Font1',
      attributes: { FontName: 'Dialog', PDFFontName: 'Helvetica', PDFEncoding: 'Cp1252' },
    },
  ];
  doc.tables[0]!.attributes.DB = 'Sdb1';
  doc.scripts = [
    {
      id: 'login',
      event: 'LoginScript',
      phase: '',
      name: 'Login',
      text: "var fontId = 'Font1';",
      attributes: {},
    },
  ];
  const fn = newFunction('report', doc.tables[0]!, 'XF290');
  fn.phrases = [
    {
      id: 'phrase',
      attributes: { Value: 'Text', FontID: 'Font1', FontSize: '12', Block: 'HEADER' },
    },
  ];
  doc.functions = [fn];
  const root = parseXml(exportLegacyDocumentXml(doc)),
    db = children(root, 'SubDB')[0]!,
    font = children(root, 'PrintFont')[0]!;
  expect(root.attributes.LoginScript).toBe("var fontId = 'Font1';");
  expect(db.attributes.ID).toBe('Sdb1');
  expect(font.attributes.ID).toBe('Font1');
  expect(javaInt(db.attributes.ID!.slice(3))).toBe(true);
  expect(javaInt(font.attributes.ID!.slice(4))).toBe(true);
  expect(children(root, 'Table')[0]!.attributes.DB).toBe(db.attributes.ID);
  expect(children(children(root, 'Function')[0]!, 'Phrase')[0]!.attributes.FontID).toBe(
    font.attributes.ID,
  );
  for (const tag of ['<SubDB ID="bad"/>', '<PrintFont ID="bad"/>'])
    expect(() => exportLegacyDocumentXml(imported(`<System>${tag}</System>`, 'runtime'))).toThrow(
      'counter suffix',
    );
  const invalid = structuredClone(doc);
  invalid.editorSystem!.printFonts[0]!.id = 'web-font';
  expect(() => exportLegacyDocumentXml(invalid)).toThrow('counter suffix');
  doc.functions[0]!.phrases![0]!.attributes.FontID = 'missing';
  expect(() => exportLegacyDocumentXml(doc)).toThrow('PrintFont reference');
});

test('audit: native geometry, action numbers and out-of-range imported IDs are refused directly', () => {
  for (const fragment of [
    '<Subsystem ID="bad"/>',
    '<DataType ID="2147483648" BasicType="String" Length="20" Decimal="0"/>',
  ])
    expect(() => exportLegacyDocumentXml(imported(`<System>${fragment}</System>`))).toThrow(
      'native ID',
    );
  expect(() =>
    exportLegacyDocumentXml(
      imported(
        '<System><Subsystem ID="1"/><Function ID="2" SubsystemID="1"><IOPanel ID="0" Size="100,30"/></Function></System>',
      ),
    ),
  ).toThrow('reserved');
  const doc = complete();
  doc.nativeDefinitions!.entries.push({
    id: 'area',
    kind: 'SubjectArea',
    parentId: '$system',
    attributes: { ID: 'area', BoundaryPosition: '2147483648,0', BoundarySize: '700,500' },
  });
  expect(() => exportLegacyDocumentXml(doc)).toThrow('integer pair');
  const source = imported(
    '<System><Department ID="3"/><Role ID="1" DepartmentID="3"/><Task ID="2" RoleID="1"><TaskAction SortKey="0010" IndentLevel="invalid"/></Task></System>',
  );
  expect(() => exportLegacyDocumentXml(source)).toThrow('IndentLevel');
});

test('audit: table/field/key/relation known deletions do not resurrect native metadata', () => {
  const doc = imported(
    '<System><Subsystem ID="1"/><TableType ID="8"/><DataType ID="4" BasicType="String" Length="20" Decimal="0"/><Table ID="2" SubsystemID="1" TableTypeID="8" Alias="old" SynchFile="old.xead" Future="keep"><TableField ID="3" DataTypeID="4" SortKey="0010" Alias="old" NoUpdate="true" Default="old" Future="keep"/><TableKey ID="5" Type="PK" SortKey="010"><TableKeyField FieldID="3" SortKey="0010" AscDesc="A"/></TableKey></Table><Relationship ID="6" Table1ID="2" Table2ID="2" TableKey1ID="5" TableKey2ID="5" ExistWhen1="old"/></System>',
  );
  const table = doc.tables[0]!;
  delete table.attributes.Alias;
  delete table.attributes.SynchFile;
  delete table.fields[0]!.attributes.Alias;
  delete table.fields[0]!.attributes.NoUpdate;
  delete table.fields[0]!.attributes.Default;
  delete table.keys[0]!.sortKey;
  delete table.keys[0]!.components![0]!.ascDesc;
  delete doc.relationships[0]!.attributes.ExistWhen1;
  const root = parseXml(exportLegacyDocumentXml(doc)),
    output = children(root, 'Table')[0]!,
    field = children(output, 'TableField')[0]!,
    key = children(output, 'TableKey')[0]!;
  expect(output.attributes.SynchFile).toBeUndefined();
  expect(output.attributes.Alias).toBeUndefined();
  for (const name of ['Alias', 'NoUpdate', 'Default'])
    expect(field.attributes[name]).toBeUndefined();
  expect(output.attributes.Future).toBe('keep');
  expect(field.attributes.Future).toBe('keep');
  expect(key.attributes.SortKey).toBeUndefined();
  expect(children(key, 'TableKeyField')[0]!.attributes.AscDesc).toBeUndefined();
  expect(children(root, 'Relationship')[0]!.attributes.ExistWhen1).toBeUndefined();
});

test('RV-05: DocFile and other known design attribute deletions reach both native writers without losing extensions', () => {
  const doc = imported(
    '<System FormatVersion="1.2"><Subsystem ID="1"/><Function ID="2" SubsystemID="1" Name="Function" DocFile="old.pdf" Summary="old summary" Parameters="old parameters" Future="keep"><Extension Flag="keep"/></Function></System>',
  );
  delete doc.functions[0]!.attributes.DocFile;
  delete doc.functions[0]!.attributes.Summary;
  delete doc.functions[0]!.attributes.Parameters;
  for (const xml of [exportNativeDefinitionsXml(doc), exportLegacyDocumentXml(doc)]) {
    const fn = children(parseXml(xml), 'Function')[0]!;
    for (const name of ['DocFile', 'Summary', 'Parameters'])
      expect(Object.hasOwn(fn.attributes, name)).toBe(false);
    expect(fn.attributes.Future).toBe('keep');
    expect(children(fn, 'Extension')[0]!.attributes.Flag).toBe('keep');
    const round = imported(xml).functions[0]!;
    expect(round.attributes.DocFile).toBeUndefined();
    expect(round.attributes.Summary).toBeUndefined();
  }
});

const areaXml = (id: string, endpoint = '1', terminal = '9') =>
  `<SubjectArea ID="${id}" Name="Area ${id}" BoundarySetting="H"><DataflowNode ID="1" Type="Subject" Position="10,20" SlideNumber="01"/><DataflowNode ID="2" Type="Folder" Position="30,40" SlideNumber="02"/><DataflowLine ID="3" NodeID1="${endpoint}" NodeID2="2" TerminalPosIndex1="0" TerminalPosIndex2="${terminal}" SlideNumber="03"/></SubjectArea>`;

test('RV-06: copied SubjectAreas preserve their child IDs and resolve endpoints only in their own area', () => {
  const doc = imported(`<System>${areaXml('10')}${areaXml('11')}</System>`);
  const root = parseXml(exportLegacyDocumentXml(doc));
  for (const area of children(root, 'SubjectArea')) {
    expect(children(area, 'DataflowNode').map((node) => node.attributes.ID)).toEqual(['1', '2']);
    expect(children(area, 'DataflowLine')[0]!.attributes).toMatchObject({
      ID: '3',
      NodeID1: '1',
      NodeID2: '2',
    });
  }
  const web = newDocument('design', 'copied', 'Copied areas');
  web.nativeDefinitions!.entries = structuredClone(doc.nativeDefinitions!.entries);
  for (const entry of web.nativeDefinitions!.entries) delete entry.sourceId;
  for (const area of children(parseXml(exportLegacyDocumentXml(web)), 'SubjectArea'))
    expect(children(area, 'DataflowNode').map((node) => node.attributes.ID)).toEqual(['1', '2']);
  // The endpoint exists in area 11, but must not resolve from area 10.
  const cross = imported(
    `<System>${areaXml('10', '99')}${areaXml('11').replace('ID="1"', 'ID="99"')}</System>`,
  );
  expect(() => exportLegacyDocumentXml(cross)).toThrow('NodeID1');
  const duplicate = imported(
    `<System>${areaXml('10').replace('</SubjectArea>', '<DataflowNode ID="1" Type="Subject" Position="0,0"/></SubjectArea>')}</System>`,
  );
  expect(() => exportLegacyDocumentXml(duplicate)).toThrow('unique native Java int');
  const lineDuplicate = imported(
    `<System>${areaXml('10').replace('</SubjectArea>', '<DataflowLine ID="3" NodeID1="1" NodeID2="2" TerminalPosIndex1="0" TerminalPosIndex2="1"/></SubjectArea>')}</System>`,
  );
  expect(() => exportLegacyDocumentXml(lineDuplicate)).toThrow('unique native Java int');
});

const designOwners =
  '<Department ID="1"/><Role ID="2" DepartmentID="1"/><Task ID="3" RoleID="2"/><Subsystem ID="4"/><TableType ID="5"/><DataType ID="6" BasicType="String" Length="20" Decimal="0"/>';
const designTable =
  '<Table ID="7" SubsystemID="4" TableTypeID="5"><TableField ID="8" DataTypeID="6" SortKey="0010"/><TableKey ID="9" Type="PK"><TableKeyField FieldID="8" SortKey="0010"/></TableKey></Table>';

test.each([undefined, '', 'missing'])(
  'RV-07: missing/empty/dangling mandatory references refuse (%s)',
  (value) => {
    const attribute = (name: string) => (value === undefined ? '' : ` ${name}="${value}"`);
    for (const [xml, expected] of [
      [`<Department ID="1"/><Role ID="2"${attribute('DepartmentID')}/>`, 'DepartmentID'],
      [
        designOwners + designTable.replace(' TableTypeID="5"', attribute('TableTypeID')),
        'TableTypeID',
      ],
      [
        designOwners +
          `<SubjectArea ID="10" BoundarySetting="H"><DataflowNode ID="11" Type="Process" Position="0,0"${attribute('TaskID')}/></SubjectArea>`,
        'TaskID',
      ],
      [designOwners + designTable.replace(' DataTypeID="6"', attribute('DataTypeID')), 'DataType'],
      [
        designOwners +
          designTable +
          `<Relationship ID="12" Table1ID="7" Table2ID="7" TableKey2ID="9"${attribute('TableKey1ID')}/>`,
        'TableKey1ID',
      ],
    ])
      expect(() => exportLegacyDocumentXml(imported(`<System>${xml}</System>`)), expected).toThrow(
        expected,
      );
  },
);

test('RV-07: Modeler requires a table key; optional classifications and non-Process TaskID remain optional', () => {
  const withoutKey = designTable.replace(/<TableKey .*<\/TableKey>/, '');
  expect(() =>
    exportLegacyDocumentXml(imported(`<System>${designOwners}${withoutKey}</System>`)),
  ).toThrow('at least one TableKey');
  const doc = imported(
    `<System>${designOwners}${designTable}<SubjectArea ID="10" BoundarySetting="H"><DataflowNode ID="11" Type="Subject" Position="0,0"/></SubjectArea></System>`,
  );
  const root = parseXml(exportLegacyDocumentXml(doc));
  expect(children(root, 'Task')[0]!.attributes.TaskTypeID).toBeUndefined();
  expect(
    children(children(root, 'SubjectArea')[0]!, 'DataflowNode')[0]!.attributes.TaskID,
  ).toBeUndefined();
});

for (const type of ['XF100', 'XF110', 'XF200', 'XF300', 'XF310']) {
  test.each([undefined, '', 'abc', '2.5', '2147483648'])(
    `RV-08 ${type}: Button Number must be a required native integer (%s)`,
    (value) => {
      const doc = complete('runtime');
      const fn = newFunction('F', doc.tables[0]!, type);
      const button = {
        caption: 'Close',
        action: 'EXIT',
        position: 0,
        ...(value === undefined ? {} : { number: value }),
      };
      if (type === 'XF300') {
        const detail = newDetail('rows', doc.tables[0]!, doc.tables[1]!);
        detail.buttons = [button];
        fn.details = [detail];
      } else {
        fn.buttons = [button];
        if (type === 'XF310') fn.details = [newDetail('rows', doc.tables[0]!, doc.tables[1]!)];
      }
      doc.functions = [fn];
      expect(() => exportLegacyDocumentXml(doc)).toThrow('Number');
      button.number = '+2';
      const root = parseXml(exportLegacyDocumentXml(doc));
      const outputFunction = children(root, 'Function')[0]!;
      const owner = type === 'XF300' ? children(outputFunction, 'Detail')[0]! : outputFunction;
      expect(children(owner, 'Button')[0]!.attributes.Number).toBe('+2');
    },
  );
}

for (const type of ['XF290', 'XF390']) {
  test.each([undefined, '', 'invalid', '12.5', '2147483648'])(
    `RV-08 ${type}: phrase FontSize is required (%s)`,
    (value) => {
      const doc = complete('runtime');
      const fn = newFunction('F', doc.tables[0]!, type);
      fn.phrases = [
        {
          id: 'phrase',
          attributes: {
            Block: 'HEADER',
            Value: 'Text',
            ...(value === undefined ? {} : { FontSize: value }),
          },
        },
      ];
      doc.functions = [fn];
      expect(() => exportLegacyDocumentXml(doc)).toThrow('FontSize');
      fn.phrases[0]!.attributes.FontSize = '12';
      const root = parseXml(exportLegacyDocumentXml(doc));
      expect(
        children(children(root, 'Function')[0]!, type === 'XF290' ? 'Phrase' : 'HeaderPhrase')[0]!
          .attributes.FontSize,
      ).toBe('12');
    },
  );
}

test.each(['0', '9', '10', '-1', '2147483647'])(
  'RV-09: dataflow terminals use the actual ten-element array (%s)',
  (value) => {
    const doc = imported(`<System>${areaXml('10', '1', value)}</System>`);
    if (value === '0' || value === '9') {
      const area = children(parseXml(exportLegacyDocumentXml(doc)), 'SubjectArea')[0]!;
      expect(children(area, 'DataflowLine')[0]!.attributes.TerminalPosIndex2).toBe(value);
    } else expect(() => exportLegacyDocumentXml(doc)).toThrow('TerminalPosIndex2');
    const left = imported(
      `<System>${areaXml('10').replace('TerminalPosIndex1="0"', `TerminalPosIndex1="${value}"`)}</System>`,
    );
    if (value !== '0' && value !== '9')
      expect(() => exportLegacyDocumentXml(left)).toThrow('TerminalPosIndex1');
    else expect(() => exportLegacyDocumentXml(left)).not.toThrow();
  },
);

test('reader audit: task indentation respects the original twenty-slot parent array', () => {
  const task = (actions: string) =>
    imported(
      `<System><Department ID="1"/><Role ID="2" DepartmentID="1"/><Task ID="3" RoleID="2">${actions}</Task></System>`,
    );
  const action = (level: string, sort: string) =>
    `<TaskAction IndentLevel="${level}" SortKey="${sort}"/>`;
  for (const level of ['-1', '20', '2147483648', 'invalid', ''])
    expect(() => exportLegacyDocumentXml(task(action(level, '0010')))).toThrow('IndentLevel');
  for (const actions of [
    action('0', '0010') + action('0', '0020'),
    action('0', '0010') + action('5', '0020') + action('4', '0030'),
  ])
    expect(() => exportLegacyDocumentXml(task(actions))).toThrow('parent action');
  // A higher level attaches to the previous node; do not invent a stricter contiguous-level rule.
  expect(() =>
    exportLegacyDocumentXml(task(action('0', '0010') + action('19', '0020'))),
  ).not.toThrow();
  expect(() =>
    exportLegacyDocumentXml(task(action('0', '0010') + action('1', '0020') + action('1', '0030'))),
  ).not.toThrow();
});

test('reader audit: preserved IO styles and FunctionUsedByThis ordering are parseable, not merely opaque XML', () => {
  const xml = (style: string, sort: string) =>
    `<System><Subsystem ID="1"/><Function ID="2" SubsystemID="1"><FunctionUsedByThis FunctionID="2" SortKey="${sort}"/><IOPanel ID="1" Size="100,30" ImageText="Text"><IOPanelStyle Value="${style}"/></IOPanel></Function></System>`;
  for (const style of [
    '',
    'bad,1,UL',
    '0,2147483648,UL',
    '0,2',
    '0,2,FG',
    '-1,2,UL',
    '0,6,UL',
    '3,2,BG,BLUE',
  ])
    expect(() => exportLegacyDocumentXml(imported(xml(style, '0010')))).toThrow('Value');
  expect(() => exportLegacyDocumentXml(imported(xml('0,2,UL', 'bad')))).toThrow('SortKey');
  for (const style of [
    '0,2,UL',
    '0,2,FG,BLUE',
    ',0,,2,UL,',
    '0,5,UL',
    '8,8,FG,BLUE',
    '8,0,UL',
    '0,9,unknown',
  ]) {
    const root = parseXml(exportLegacyDocumentXml(imported(xml(style, '-10'))));
    expect(
      children(children(children(root, 'Function')[0]!, 'IOPanel')[0]!, 'IOPanelStyle')[0]!
        .attributes.Value,
    ).toBe(style);
  }
});

test('reader audit: hidden boundaries and caught SlideNumber fallbacks remain readable, as do tokenizer-compatible coordinates', () => {
  const xml = `<System><SubjectArea ID="2147483647" BoundarySetting="H"><DataflowNode ID="1" Type="Subject" Position=",+1,,2,ignored" SlideNumber="not a number"/></SubjectArea></System>`;
  const root = parseXml(exportLegacyDocumentXml(imported(xml)));
  const area = children(root, 'SubjectArea')[0]!;
  expect(area.attributes.BoundaryPosition).toBeUndefined();
  expect(area.attributes.ID).toBe('2147483647');
  expect(children(area, 'DataflowNode')[0]!.attributes).toMatchObject({
    Position: ',+1,,2,ignored',
    SlideNumber: 'not a number',
  });
});

test('reader audit: XF390 detail FontSize is mandatory while empty CaptionFontSize uses the native default', () => {
  const doc = complete('runtime');
  const fn = newFunction('F', doc.tables[0]!, 'XF390');
  fn.details = [newDetail('rows', doc.tables[0]!, doc.tables[1]!)];
  doc.functions = [fn];
  for (const value of [undefined, '', 'bad', '12.5']) {
    fn.details[0]!.attributes = value === undefined ? {} : { FontSize: value };
    expect(() => exportLegacyDocumentXml(doc)).toThrow('FontSize');
  }
  fn.details[0]!.attributes = { FontSize: '12', CaptionFontSize: '' };
  expect(() => exportLegacyDocumentXml(doc)).not.toThrow();
  fn.details[0]!.attributes.CaptionFontSize = 'bad';
  expect(() => exportLegacyDocumentXml(doc)).toThrow('CaptionFontSize');
});

test('reader audit: Editor table/PK fallbacks, detail ownership, fields and scoped aliases must resolve', () => {
  const doc = complete('runtime');
  const fn = newFunction('F', doc.tables[0]!, 'XF300');
  fn.details = [newDetail('rows', doc.tables[0]!, doc.tables[1]!)];
  doc.functions = [fn];
  const exported = parseXml(exportLegacyDocumentXml(doc));
  expect(children(children(exported, 'Function')[0]!, 'Detail')[0]!.attributes.Table).toBe('Right');
  for (const mutate of [
    (copy: typeof doc) => {
      copy.tables[0]!.keys = [];
    },
    (copy: typeof doc) => {
      copy.functions[0]!.details[0]!.table = 'missing';
    },
    (copy: typeof doc) => {
      copy.functions[0]!.details[0]!.columns[0]!.source = 'Left.MISSING';
    },
    (copy: typeof doc) => {
      copy.functions[0]!.fields[0]!.source = 'unknown.ID';
    },
  ]) {
    const copy = structuredClone(doc);
    mutate(copy);
    expect(() => exportLegacyDocumentXml(copy)).toThrow(/PK fallback|Table|Field|alias/);
  }
  // The Editor resolver also accepts literal table IDs without a Refer alias.
  const direct = structuredClone(doc);
  direct.functions[0]!.fields[0]!.source = 'Right.ID';
  expect(() => exportLegacyDocumentXml(direct)).not.toThrow();
  // Explicit key lists in primary-table panes do not need an unrelated PK.
  const explicit = complete('runtime');
  explicit.tables[0]!.keys = [];
  explicit.functions = [newFunction('F', explicit.tables[0]!, 'XF100')];
  explicit.functions[0]!.attributes.KeyFields = 'ID';
  expect(() => exportLegacyDocumentXml(explicit)).not.toThrow();
});

test('reader audit: original ten-digit fractional TableField order is a Java long, not an int', () => {
  for (const sort of ['0010', '9985000000', '0000000010', '-000000010', '9223372036854775807']) {
    const doc = imported(
      `<System>${designOwners}${designTable.replace('SortKey="0010"', `SortKey="${sort}"`)}</System>`,
    );
    const field = children(
      children(parseXml(exportLegacyDocumentXml(doc)), 'Table')[0]!,
      'TableField',
    )[0]!;
    expect(field.attributes.SortKey).toBe(sort);
  }
  for (const sort of ['10', 'bad', '9223372036854775808', '0010.5']) {
    const doc = imported(
      `<System>${designOwners}${designTable.replace('SortKey="0010"', `SortKey="${sort}"`)}</System>`,
    );
    expect(() => exportLegacyDocumentXml(doc)).toThrow('SortKey');
  }
});

test('reader audit: native signed integer IDs preserve the full original Java range', () => {
  for (const id of ['-2147483648', '2147483647', '+0007']) {
    const doc = imported(`<System><Terms ID="${id}" Header="Term"/></System>`);
    expect(children(parseXml(exportLegacyDocumentXml(doc)), 'Terms')[0]!.attributes.ID).toBe(id);
  }
  for (const id of ['-2147483649', '2147483648'])
    expect(() => exportLegacyDocumentXml(imported(`<System><Terms ID="${id}"/></System>`))).toThrow(
      'native ID',
    );
});

test('reader audit: original subsystem terminal array accepts automatic/-1 and 0..40 only', () => {
  for (const terminal of ['-2', '-1', '0', '40', '41']) {
    const owners = designOwners.replace(
      '<Subsystem ID="4"/>',
      `<Subsystem ID="4"><SubsystemTable TableID="7" BoxPosition="10,20" ExtDivLoc="600"/><SubsystemRelationship RelationshipID="12" TerminalIndex1="${terminal}" TerminalIndex2="0"/></Subsystem>`,
    );
    const doc = imported(
      `<System>${owners}${designTable}<Relationship ID="12" Table1ID="7" Table2ID="7" TableKey1ID="9" TableKey2ID="9"/></System>`,
    );
    if (terminal === '-2' || terminal === '41')
      expect(() => exportLegacyDocumentXml(doc)).toThrow('TerminalIndex1');
    else expect(() => exportLegacyDocumentXml(doc)).not.toThrow();
  }
});

test('reader audit: either automatic subsystem endpoint recomputes both terminal array indices', () => {
  const owners = designOwners.replace(
    '<Subsystem ID="4"/>',
    '<Subsystem ID="4"><SubsystemTable TableID="7" BoxPosition="10,20" ExtDivLoc="600"/><SubsystemRelationship RelationshipID="12" TerminalIndex1="41" TerminalIndex2="-01"/></Subsystem>',
  );
  const doc = imported(
    `<System>${owners}${designTable}<Relationship ID="12" Table1ID="7" Table2ID="7" TableKey1ID="9" TableKey2ID="9"/></System>`,
  );
  expect(() => exportLegacyDocumentXml(doc)).not.toThrow();
});

test('reader audit: TaskFunctionIO panel/spool preview needs its function classification, unlike the boundary sentinel', () => {
  const xml = (io: string, classification = '') =>
    `<System>${designOwners}<Task ID="13" RoleID="2"><TaskAction IndentLevel="0" SortKey="0010"><TaskFunctionIO FunctionID="14" IOID="${io}" IOIDSeq="0" SortKey="0010"/></TaskAction></Task><Function ID="14" SubsystemID="4"${classification}><IOPanel ID="1" Size="100,30"/></Function></System>`;
  expect(() => exportLegacyDocumentXml(imported(xml('1')))).toThrow('FunctionTypeID');
  expect(() => exportLegacyDocumentXml(imported(xml('0')))).not.toThrow();
  expect(() =>
    exportLegacyDocumentXml(
      imported(
        xml('1', ' FunctionTypeID="15"').replace('</System>', '<FunctionType ID="15"/></System>'),
      ),
    ),
  ).not.toThrow();
});

for (const kind of ['design', 'runtime'] as const) {
  test(`reader audit ${kind}: consumed native tags cannot hide in extensions; unconsumed same-name extensions remain opaque`, () => {
    const ignored = imported(
      '<System><Extension><Field ID="opaque" Size="opaque"/><IOPanelStyle Value="opaque"/></Extension></System>',
      kind,
    );
    expect(exportLegacyDocumentXml(ignored)).toContain('Value="opaque"');
    const consumed =
      kind === 'design'
        ? `<System>${designOwners}<Function ID="14" SubsystemID="4"><IOPanel ID="1" Size="100,30"><Extension><IOPanelStyle Value="opaque"/></Extension></IOPanel></Function></System>`
        : '<System><Subsystem ID="S"/><Table ID="T" SubsystemID="S"><Extension><Field ID="opaque" Size="opaque"/></Extension></Table></System>';
    expect(() => exportLegacyDocumentXml(imported(consumed, kind))).toThrow('scope');
  });
}

test('reader audit: in-range dataflow terminals must actually exist for the endpoint shape/event position', () => {
  for (const type of [
    'Subject',
    'Folder',
    'Ledger',
    'Drum',
    'Store1',
    'Store2',
    'Tray',
    'Casher',
    'Safe',
    'Sofa',
    'Basket',
  ]) {
    const xml = areaXml('10').replace('Type="Subject"', `Type="${type}"`);
    expect(() => exportLegacyDocumentXml(imported(`<System>${xml}</System>`))).not.toThrow();
  }
  for (const event of ['', 'L', 'R', 'invalid']) {
    const xml = areaXml('10').replace(
      'Type="Subject"',
      `Type="Process" TaskID="3" EventPos="${event}"`,
    );
    const doc = imported(`<System>${designOwners}${xml}</System>`);
    if (event === 'invalid') expect(() => exportLegacyDocumentXml(doc)).toThrow('Type/EventPos');
    else expect(() => exportLegacyDocumentXml(doc)).not.toThrow();
    const otherTerminal = imported(
      `<System>${designOwners}${xml.replace('TerminalPosIndex1="0"', 'TerminalPosIndex1="2"')}</System>`,
    );
    expect(() => exportLegacyDocumentXml(otherTerminal)).not.toThrow();
  }
  expect(() =>
    exportLegacyDocumentXml(
      imported(`<System>${areaXml('10').replace('Type="Subject"', 'Type="unknown"')}</System>`),
    ),
  ).toThrow('Type/EventPos');
});

test('RV-08: clearing imported Button Number or Phrase FontSize cannot revive the source value', () => {
  const table =
    '<Subsystem ID="S"/><Table ID="T" SubsystemID="S"><Field ID="ID" Type="VARCHAR" Size="20"/><Key Type="PK" Fields="ID"/></Table>';
  for (const number of [undefined, '', 'bad']) {
    const doc = imported(
      `<System>${table}<Function ID="F" SubsystemID="S" Type="XF100" PrimaryTable="T"><Button Position="0" Number="2" Caption="Close" Action="EXIT"/></Function></System>`,
      'runtime',
    );
    doc.functions[0]!.buttons[0]!.number = number;
    expect(() => exportLegacyDocumentXml(doc)).toThrow('Number');
  }
  for (const fontSize of [undefined, '', 'bad']) {
    const doc = imported(
      `<System>${table}<Function ID="F" SubsystemID="S" Type="XF290" PrimaryTable="T"><Phrase Block="HEADER" FontSize="12" Value="Text"/></Function></System>`,
      'runtime',
    );
    if (fontSize === undefined) delete doc.functions[0]!.phrases![0]!.attributes.FontSize;
    else doc.functions[0]!.phrases![0]!.attributes.FontSize = fontSize;
    expect(() => exportLegacyDocumentXml(doc)).toThrow('FontSize');
  }
});

test('reader audit: Phrase Block is required, while unresolved optional function calls retain native N/A behavior', () => {
  const doc = complete('runtime');
  const fn = newFunction('F', doc.tables[0]!, 'XF290');
  fn.phrases = [{ id: 'phrase', attributes: { FontSize: '12', Value: 'Text' } }];
  doc.functions = [fn];
  expect(() => exportLegacyDocumentXml(doc)).toThrow('Block');
  const list = newFunction('F', doc.tables[0]!, 'XF100');
  list.attributes.DetailFunction = 'not-defined';
  list.buttons = [{ caption: 'Call', action: 'CALL(not-defined)', position: 0, number: '2' }];
  doc.functions = [list];
  expect(exportLegacyDocumentXml(doc)).toContain('DetailFunction="not-defined"');
});

for (const mode of ['new', 'imported'] as const) {
  test(`RV-10 ${mode}: design menu options, preloads and startup follow converted Function IDs in XML and on reimport`, () => {
    const doc =
      mode === 'new'
        ? newDocument('design', 'menus', 'Menus without tables')
        : imported(
            '<System FormatVersion="1.2"><Subsystem ID="1"/><Function ID="2" Name="Existing" SubsystemID="1"/><Menu ID="M" Future="keep"><Option FunctionID="2" Index="0" Future="keep"/></Menu></System>',
          );
    if (mode === 'new') doc.groups = [{ id: '1', name: 'Application' }];
    const owner = doc.tables[0] ?? { ...newTable('unused', 'Unused'), group: '1' };
    for (const id of ['Start', 'Continue']) {
      const fn = newFunction(id, owner, 'XF000');
      fn.name = id;
      doc.functions.push(fn);
    }
    doc.attributes.WebStartFunction = 'Start';
    const menu = doc.menus[0] ?? {
      id: 'M',
      name: 'Menu',
      functions: [],
      options: [],
      attributes: {},
    };
    const beforeIds = [...doc.functions.map((fn) => fn.id), 'Start'];
    menu.options = [
      ...(menu.options ?? []),
      ...['Start', 'Continue', 'Start'].map((functionId, index) => ({
        functionId,
        identity: crypto.randomUUID(),
        index: String((mode === 'imported' ? 1 : 0) + index),
      })),
    ];
    menu.functions = menu.options.map((entry) => entry.functionId);
    menu.attributes = { ...menu.attributes, FunctionsToBeLoaded: ';' + beforeIds.join(';;') + ';' };
    doc.menus = [menu];
    const before = structuredClone(doc);
    const xml = exportLegacyDocumentXml(doc),
      root = parseXml(xml);
    const functions = children(root, 'Function');
    const idMap = new Map(
      doc.functions.map((fn, index) => [fn.id, functions[index]!.attributes.ID!]),
    );
    for (const id of idMap.values()) expect(javaInt(id)).toBe(true);
    expect(idMap.get('Start')).not.toBe('Start');
    const outputMenu = children(root, 'Menu')[0]!;
    expect(children(outputMenu, 'Option').map((node) => node.attributes.FunctionID)).toEqual(
      menu.options.map((entry) => idMap.get(entry.functionId)),
    );
    expect(outputMenu.attributes.FunctionsToBeLoaded).toBe(
      ';' + beforeIds.map((id) => idMap.get(id)).join(';;') + ';',
    );
    expect(root.attributes.WebStartFunction).toBe(idMap.get('Start'));
    const round = imported(xml);
    expect(round.menus[0]!.options!.map((entry) => entry.functionId)).toEqual(
      menu.options.map((entry) => idMap.get(entry.functionId)),
    );
    expect(
      round.menus[0]!.options!.every((entry) =>
        round.functions.some((fn) => fn.id === entry.functionId),
      ),
    ).toBe(true);
    expect(round.attributes.WebStartFunction).toBe(
      round.functions.find((fn) => fn.name === 'Start')!.id,
    );
    if (mode === 'imported') {
      expect(functions[0]!.attributes.ID).toBe('2');
      expect(outputMenu.attributes.Future).toBe('keep');
      expect(children(outputMenu, 'Option')[0]!.attributes.Future).toBe('keep');
    }
    expect(doc).toEqual(before);
  });
}

test('RV-10 audit: design reference tables/fields, qualified dependencies, byte companions and system/menu table bindings follow ID conversion', () => {
  const doc = complete();
  const left = doc.tables[0]!;
  for (const table of doc.tables) table.fields.push(newField('NEXT', 'Next'));
  const third = newTable('Third', 'Third');
  third.group = left.group;
  third.attributes.TableTypeID = 'table-type';
  third.fields = [newField('ID', 'Identifier')];
  third.keys = [{ id: 'primary', type: 'PK', fields: ['ID'] }];
  doc.tables.push(third);
  left.fields[0]!.attributes.ByteaTypeField = 'NEXT';
  left.references = [
    {
      id: 'first',
      target: 'Right',
      alias: 'prior',
      fields: ['Left.ID'],
      targetFields: ['ID'],
      displayFields: [],
      enforce: false,
      attributes: { Order: '0010' },
    },
    {
      id: 'second',
      target: 'Third',
      alias: '',
      fields: ['prior.NEXT'],
      targetFields: [],
      displayFields: [],
      enforce: false,
      attributes: { Order: '0020' },
    },
    {
      id: 'third',
      target: 'Right',
      alias: 'final',
      fields: ['Third.ID'],
      targetFields: ['ID'],
      displayFields: [],
      enforce: false,
      attributes: { Order: '0030' },
    },
  ];
  const fn = newFunction('Start', left, 'XF000');
  doc.functions = [fn];
  doc.menus = [
    {
      id: 'M',
      name: 'Menu',
      functions: ['Start'],
      attributes: { CrossCheckersToBeLoaded: ';Left;;Right;Third;' },
    },
  ];
  for (const key of [...systemFields.control, 'CurrencyTable', 'CurrencyDetailTable'])
    doc.attributes[key] = 'Right';
  // Opaque text/extension attributes must not be searched for matching IDs.
  doc.attributes.Future = 'Right';
  left.fields[0]!.attributes.FutureField = 'NEXT';
  const xml = exportLegacyDocumentXml(doc),
    root = parseXml(xml);
  const tables = children(root, 'Table');
  const [outLeft, outRight, outThird] = tables;
  const [leftId, leftNext] = children(outLeft!, 'TableField');
  const [rightId, rightNext] = children(outRight!, 'TableField');
  const thirdId = children(outThird!, 'TableField')[0]!;
  const refs = children(outLeft!, 'Refer');
  expect(refs[0]!.attributes).toMatchObject({
    ToTable: outRight!.attributes.ID,
    ToKeyFields: rightId!.attributes.ID,
    Fields: rightNext!.attributes.ID,
    WithKeyFields: `${outLeft!.attributes.ID}.${leftId!.attributes.ID}`,
    TableAlias: 'prior',
  });
  expect(refs[1]!.attributes).toMatchObject({
    ToTable: outThird!.attributes.ID,
    ToKeyFields: '',
    Fields: thirdId.attributes.ID,
    WithKeyFields: `prior.${rightNext!.attributes.ID}`,
    TableAlias: '',
  });
  expect(refs[2]!.attributes.WithKeyFields).toBe(
    `${outThird!.attributes.ID}.${thirdId.attributes.ID}`,
  );
  expect(leftId!.attributes.ByteaTypeField).toBe(leftNext!.attributes.ID);
  expect(leftId!.attributes.FutureField).toBe('NEXT');
  expect(root.attributes.Future).toBe('Right');
  for (const key of [...systemFields.control, 'CurrencyTable', 'CurrencyDetailTable'])
    expect(root.attributes[key]).toBe(outRight!.attributes.ID);
  expect(children(root, 'Menu')[0]!.attributes.CrossCheckersToBeLoaded).toBe(
    `;${outLeft!.attributes.ID};;${outRight!.attributes.ID};${outThird!.attributes.ID};`,
  );
  const round = imported(xml),
    table = round.tables[0]!;
  expect(referenceProblems(round, table).filter((problem) => problem.severity === 'error')).toEqual(
    [],
  );
  expect(table.references.map((ref) => ref.target)).toEqual([
    round.tables[1]!.id,
    round.tables[2]!.id,
    round.tables[1]!.id,
  ]);
  for (const ref of table.references)
    for (const value of ref.fields) expect(sourceField(round, table, value)).toBeDefined();
  expect(table.fields[0]!.attributes.ByteaTypeField).toBe(table.fields[1]!.id);
  expect(() => exportLegacyDocumentXml(round)).not.toThrow();
});

test.each(['FunctionsToBeLoaded', 'CrossCheckersToBeLoaded', 'WebStartFunction', 'NumberingTable'])(
  'RV-10: dangling modeled %s refuses instead of emitting an unmapped target',
  (attribute) => {
    const doc = complete();
    doc.functions = [newFunction('Start', doc.tables[0]!, 'XF000')];
    doc.menus = [{ id: 'M', name: 'Menu', functions: ['Start'], attributes: {} }];
    if (attribute.endsWith('ToBeLoaded')) doc.menus[0]!.attributes![attribute] = 'missing';
    else doc.attributes[attribute] = 'missing';
    expect(() => exportLegacyDocumentXml(doc)).toThrow(attribute);
  },
);

test('guard audit: normal function attribute edits preserve readable design extensions and retarget declared references', () => {
  const doc = imported(
    `<System>${designOwners}${designTable}<Function ID="14" SubsystemID="4" PrimaryTable="7" KeyFields="8"/></System>`,
  );
  const added = newFunction('Start', doc.tables[0]!, 'XF000');
  doc.functions.push(added);
  doc.functions[0] = editFunctionAttribute(doc.functions[0]!, 'HeaderFunction', 'Start');
  doc.functions[0] = editFunctionAttribute(doc.functions[0]!, 'HeaderKeyFields', '8');
  doc.functions[0] = editFunctionAttribute(doc.functions[0]!, 'OrderBy', '8(D)');
  const round = imported(exportLegacyDocumentXml(doc));
  expect(round.functions[0]!.attributes.HeaderFunction).toBe(round.functions[1]!.id);
  expect(round.functions[0]!.table).toBe(round.tables[0]!.id);
  expect(round.functions[0]!.headerKeys).toEqual([round.tables[0]!.fields[0]!.id]);
  expect(round.functions[0]!.attributes.OrderBy).toBe(round.tables[0]!.fields[0]!.id + '(D)');
  doc.functions[0] = editFunctionAttribute(doc.functions[0]!, 'HeaderFunction', 'not-defined');
  expect(() => exportLegacyDocumentXml(doc)).not.toThrow(); // Original optional-call N/A fallback.
});

test.each(['PrimaryTable', 'KeyFields', 'HeaderKeyFields', 'OrderBy'])(
  'guard audit: unresolved %s design extension text survives because Modeler never consumes it',
  (attribute) => {
    const doc = imported(
      `<System>${designOwners}${designTable}<Function ID="14" SubsystemID="4" PrimaryTable="7" KeyFields="8"/></System>`,
    );
    doc.functions[0] = editFunctionAttribute(doc.functions[0]!, attribute, 'missing');
    const round = imported(exportLegacyDocumentXml(doc));
    if (attribute === 'PrimaryTable') expect(round.functions[0]!.table).toBe('missing');
    else if (attribute === 'HeaderKeyFields')
      expect(round.functions[0]!.headerKeys).toEqual(['missing']);
    else expect(round.functions[0]!.attributes[attribute]).toBe('missing');
  },
);

for (const kind of ['TableKey', 'IOPanel', 'IOSpool', 'IOWebPage', 'IOTable']) {
  test(`RV-11: out-of-owner ${kind} and its opaque descendants survive; the same tag hidden inside its real owner refuses`, () => {
    const child =
      kind === 'TableKey'
        ? '<TableKeyField FieldID="opaque"/>'
        : kind === 'IOTable'
          ? '<IOTableField FieldID="opaque"/>'
          : `<${kind}Field Name="opaque"/>`;
    const extension = `<Extension Flag="keep">before<${kind} ID="opaque" Size="opaque" Future="keep">${child}<Unknown Value="keep"/></${kind}>after</Extension>`;
    const xml = exportLegacyDocumentXml(
      imported(`<System FormatVersion="1.2">${extension}</System>`),
    );
    const output = children(parseXml(xml), 'Extension')[0]!;
    const preserved = children(output, kind)[0]!;
    expect(preserved.attributes).toMatchObject({ ID: 'opaque', Size: 'opaque', Future: 'keep' });
    expect(preserved.children.map((node) => node.name)).toContain('Unknown');
    expect(output.text).toContain('before');
    expect(output.text).toContain('after');
    const round = imported(xml);
    expect(round.nativeDefinitions!.entries).toEqual([]);
    expect(exportLegacyDocumentXml(round)).toContain('ID="opaque"');
    const consumed =
      kind === 'TableKey'
        ? `<System>${designOwners}${designTable.replace('</Table>', extension + '</Table>')}</System>`
        : `<System><Subsystem ID="1"/><Function ID="2" SubsystemID="1">${extension}</Function></System>`;
    expect(() => exportLegacyDocumentXml(imported(consumed))).toThrow('scope');
  });
}

test('RV-11: truly global native tags remain consumed even when nested in extensions', () => {
  expect(() =>
    exportLegacyDocumentXml(
      imported('<System><Extension><Table ID="opaque"/></Extension></System>'),
    ),
  ).toThrow('scope');
});
