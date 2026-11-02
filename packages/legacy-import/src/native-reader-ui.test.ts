import { expect, test } from 'vitest';
import {
  changeClassification,
  changeRoleTask,
  addProtocolAction,
  attachProcedureTool,
  saveDesignFunction,
  saveTableIO,
  newTableIOValues,
  changeFunctionCall,
  newNativeDefinition,
  addModelRelation,
  moveDiagramTables,
  setDiagramRelation,
  moveTableField,
  withMenuEntries,
  editableMenuEntries,
  newReference,
  moveReference,
  type ModelDocument,
  type NativeDefinition,
} from '@xtea/model';
import { nativeRelationUiFixture, replaceUiTable } from '../../../tests/fixtures/legacy-reader-ui';
import { applicationFromLegacy, exportLegacyDocumentXml, importLegacyFiles } from './index';

function imported(xml: string): ModelDocument {
  const { bundle, sources } = importLegacyFiles({
    name: 'UI guard audit',
    files: [{ name: 'ui.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
}
function flow() {
  let { document } = nativeRelationUiFixture();
  for (const kind of ['Department', 'TaskType', 'FunctionType'] as const)
    document = changeClassification(document, kind, {
      ID: kind,
      Name: kind,
      SortKey: '0010',
      Descriptions: '',
    });
  document = changeRoleTask(document, 'Role', {
    ID: 'role',
    Name: 'Role',
    SortKey: '0010',
    Descriptions: '',
    DepartmentID: 'Department',
  });
  const role = document.nativeDefinitions!.entries.find((entry) => entry.kind === 'Role')!;
  document = changeRoleTask(
    document,
    'Task',
    { ID: 'task', Name: 'Task', SortKey: '0010', Descriptions: '', TaskTypeID: 'TaskType' },
    role.id,
  );
  const task = document.nativeDefinitions!.entries.find((entry) => entry.kind === 'Task')!;
  const action = document.nativeDefinitions!.entries.find((entry) => entry.kind === 'TaskAction')!;
  document = addProtocolAction(document, task.id, action.id).document;
  document = saveDesignFunction(
    document,
    {
      ID: 'operation',
      Name: 'Operation',
      Descriptions: '',
      FunctionTypeID: 'FunctionType',
      DocFile: '',
    },
    undefined,
    'UI',
  );
  document = saveTableIO(document, 0, newTableIOValues(document, 0, document.tables[0]!.id));
  const io = document.nativeDefinitions!.entries.find((entry) => entry.kind === 'IOTable')!;
  document = attachProcedureTool(document, task.id, action.id, 0, io.id);
  document = changeFunctionCall(document, 0, undefined, document.functions[0]!.id, '');
  const area = newNativeDefinition('SubjectArea', '$system', { ID: 'area' });
  const node = newNativeDefinition('DataflowNode', area.id, {
    ID: 'node',
    Type: 'Process',
    TaskID: 'task',
    Position: '0,0',
  });
  const peer = newNativeDefinition('DataflowNode', area.id, {
    ID: 'peer',
    Type: 'Subject',
    RoleID: 'role',
    Position: '20,20',
  });
  const line = newNativeDefinition('DataflowLine', area.id, {
    ID: 'line',
    NodeID1: 'node',
    NodeID2: 'peer',
    TerminalPosIndex1: '0',
    TerminalPosIndex2: '9',
  });
  const panel = newNativeDefinition('IOPanel', 'function:operation', {
    ID: '2',
    Size: '100,30',
    ImageText: 'Text',
  });
  const spool = newNativeDefinition('IOSpool', 'function:operation', { ID: '3', Size: '200,30' });
  document.nativeDefinitions!.entries.push(area, node, peer, line, panel, spool);
  document = attachProcedureTool(document, task.id, action.id, 0, panel.id);
  return { document, task, action, area, node, peer, line, panel, spool };
}
function entry(document: ModelDocument, kind: NativeDefinition['kind']) {
  return document.nativeDefinitions!.entries.find((item) => item.kind === kind)!;
}
function attrs(document: ModelDocument, kind: NativeDefinition['kind']) {
  return entry(document, kind).attributes as Record<string, string>;
}

const invalidFlows: [string, (document: ModelDocument) => void, RegExp][] = [
  [
    'Role department',
    (doc) => {
      attrs(doc, 'Role').DepartmentID = '';
    },
    /DepartmentID/,
  ],
  [
    'Task role',
    (doc) => {
      attrs(doc, 'Task').RoleID = 'missing';
    },
    /RoleID/,
  ],
  [
    'table classification',
    (doc) => {
      doc.tables[0]!.attributes.TableTypeID = '';
    },
    /TableTypeID/,
  ],
  [
    'empty key collection',
    (doc) => {
      doc.tables[0]!.keys = [];
    },
    /TableKey/,
  ],
  [
    'missing key field',
    (doc) => {
      doc.tables[0]!.keys[0]!.fields = ['missing'];
    },
    /Key/,
  ],
  [
    'missing field domain',
    (doc) => {
      doc.tables[0]!.fields[0]!.domainId = 'missing';
    },
    /DataType/,
  ],
  [
    'Process task',
    (doc) => {
      attrs(doc, 'DataflowNode').TaskID = '';
    },
    /TaskID/,
  ],
  [
    'area-local endpoint',
    (doc) => {
      attrs(doc, 'DataflowLine').NodeID1 = 'missing';
    },
    /NodeID1/,
  ],
  [
    'terminal array bound',
    (doc) => {
      attrs(doc, 'DataflowLine').TerminalPosIndex2 = '10';
    },
    /TerminalPosIndex2/,
  ],
  [
    'missing shape point',
    (doc) => {
      attrs(doc, 'DataflowNode').EventPos = 'invalid';
    },
    /Type\/EventPos/,
  ],
  [
    'protocol int',
    (doc) => {
      attrs(doc, 'TaskAction').SortKey = 'invalid';
    },
    /SortKey/,
  ],
  [
    'protocol array',
    (doc) => {
      attrs(doc, 'TaskAction').IndentLevel = '20';
    },
    /IndentLevel/,
  ],
  [
    'IO sequence',
    (doc) => {
      attrs(doc, 'TaskFunctionIO').IOIDSeq = 'invalid';
    },
    /IOIDSeq/,
  ],
  [
    'FunctionUsedByThis order',
    (doc) => {
      attrs(doc, 'FunctionUsedByThis').SortKey = 'invalid';
    },
    /SortKey/,
  ],
  [
    'IO dimensions',
    (doc) => {
      attrs(doc, 'IOPanel').Size = '100,invalid';
    },
    /integer pair/,
  ],
  [
    'spool dimensions',
    (doc) => {
      attrs(doc, 'IOSpool').Size = '';
    },
    /integer pair/,
  ],
  [
    'task panel classification',
    (doc) => {
      doc.functions[0]!.attributes.FunctionTypeID = '';
    },
    /FunctionTypeID/,
  ],
  [
    'IO table ownership',
    (doc) => {
      attrs(doc, 'IOTable').TableID = 'missing';
    },
    /TableID/,
  ],
  [
    'IO field ownership',
    (doc) => {
      attrs(doc, 'IOTableField').FieldID = 'missing';
    },
    /FieldID/,
  ],
];
for (const [name, corrupt, error] of invalidFlows)
  test(`guard audit: actual UI/model workflow passes before ${name} becomes unreadable`, () => {
    const { document } = flow();
    expect(() => exportLegacyDocumentXml(document)).not.toThrow();
    const broken = structuredClone(document);
    corrupt(broken);
    expect(() => exportLegacyDocumentXml(broken)).toThrow(error);
  });

test('guard audit: procedure attachment preserves the original empty first sequence and numeric duplicate suffix', () => {
  const f = flow();
  const io = entry(f.document, 'IOTable');
  const next = attachProcedureTool(f.document, f.task.id, f.action.id, 0, io.id);
  const sequences = next
    .nativeDefinitions!.entries.filter((item) => item.kind === 'TaskFunctionIO')
    .map((item) => item.attributes.IOIDSeq);
  expect(sequences).toEqual(['', '', '1']);
  const round = imported(exportLegacyDocumentXml(next));
  expect(
    round
      .nativeDefinitions!.entries.filter((item) => item.kind === 'TaskFunctionIO')
      .map((item) => item.attributes.IOIDSeq),
  ).toEqual(['', '', '1']);
});

test('guard audit: normal protocol creation can reach the native 20-slot limit, but not exceed it or add another level-zero root', () => {
  let { document, task, action } = flow();
  // Use the original root and remove the initial demonstration child before extending it.
  document.nativeDefinitions!.entries = document.nativeDefinitions!.entries.filter(
    (item) => item.kind !== 'TaskAction' || item.id === action.id,
  );
  let parent = action.id;
  for (let level = 1; level <= 19; level++) {
    const added = addProtocolAction(document, task.id, parent);
    document = added.document;
    parent = added.id;
  }
  expect(() => exportLegacyDocumentXml(document)).not.toThrow();
  expect(() =>
    exportLegacyDocumentXml(addProtocolAction(document, task.id, parent).document),
  ).toThrow('IndentLevel');
  expect(() => exportLegacyDocumentXml(addProtocolAction(document, task.id).document)).toThrow(
    'parent action',
  );
});

test('guard audit: normal diagram drag/terminal edits pass; corrupted dimensions, coordinates and terminal indices do not', () => {
  const f = nativeRelationUiFixture();
  let doc = addModelRelation(
    f.document,
    f.parentId,
    f.parentKey,
    f.childId,
    f.keys.SUBTYPE,
    'edge',
  );
  doc = moveDiagramTables(
    doc,
    'UI',
    new Map([
      [f.parentId, { x: 30, y: 40 }],
      [f.childId, { x: 300, y: 400 }],
    ]),
  );
  doc = setDiagramRelation(doc, 'UI', 'edge', { sourceIndex: 40, targetIndex: 0 });
  expect(() => exportLegacyDocumentXml(doc)).not.toThrow();
  for (const [key, value, error] of [
    ['ExtDivLoc', 'bad', /ExtDivLoc/],
    ['BoxPosition', '2147483648,0', /BoxPosition/],
  ] as const) {
    const broken = imported(exportLegacyDocumentXml(doc));
    broken.diagrams[0]!.nodes[0]!.attributes[key] = value;
    // Imported coordinate fallback is unchanged, so the source lexical failure remains visible.
    if (key === 'BoxPosition') broken.diagrams[0]!.nodes[0]!.x = 30;
    expect(() => exportLegacyDocumentXml(broken)).toThrow(error);
  }
  const broken = imported(exportLegacyDocumentXml(doc));
  broken.diagrams[0]!.relations[0]!.attributes.TerminalIndex1 = '41';
  expect(() => exportLegacyDocumentXml(broken)).toThrow('TerminalIndex1');
});

test('guard audit: real field reorder helpers pass; malformed persisted field order refuses', () => {
  const { document } = nativeRelationUiFixture();
  const child = document.tables[1]!;
  const moved = replaceUiTable(
    document,
    moveTableField(child, child.fields[1]!.id, 'up', 'SortKey'),
  );
  expect(() => exportLegacyDocumentXml(moved)).not.toThrow();
  const broken = imported(exportLegacyDocumentXml(moved));
  broken.tables[1]!.fields[0]!.attributes.SortKey = '10';
  expect(() => exportLegacyDocumentXml(broken)).toThrow('SortKey');
});

test('guard audit: normal source import preserves native styles/instances; malformed consumed style offsets/slide orders refuse', () => {
  const { document } = flow();
  const source = exportLegacyDocumentXml(document)
    .replace('</IOPanel>', '<IOPanelStyle Value="0,4,UL"/></IOPanel>')
    .replace('</SubsystemTable>', '<Instance SortKey="10" Text="slide"/></SubsystemTable>');
  expect(() => exportLegacyDocumentXml(imported(source))).not.toThrow();
  expect(() =>
    exportLegacyDocumentXml(imported(source.replace('Value="0,4,UL"', 'Value="0,100,UL"'))),
  ).toThrow('style offsets');
  expect(() =>
    exportLegacyDocumentXml(
      imported(source.replace('<Instance SortKey="10"', '<Instance SortKey="bad"')),
    ),
  ).toThrow('SortKey');
});

test('guard audit: menu and reference editor transactions pass before declared targets become dangling', () => {
  let { document } = flow();
  const menu = {
    id: 'M',
    name: 'Menu',
    functions: ['operation'],
    attributes: {
      FunctionsToBeLoaded: 'operation',
      CrossCheckersToBeLoaded: document.tables[0]!.id,
    },
  };
  document.menus = [withMenuEntries(menu, editableMenuEntries(menu))];
  document.attributes.WebStartFunction = 'operation';
  document.attributes.NumberingTable = document.tables[0]!.id;
  let table = document.tables[1]!;
  table = { ...table, references: [newReference('reference', table, document.tables[0]!)] };
  // The child PK is composite, but this reference joins just the shared identity.
  table.references[0]!.fields = ['ID'];
  table = moveReference(table, 0, 1); // Boundary move is deliberately a no-op.
  document = replaceUiTable(document, table);
  expect(() => exportLegacyDocumentXml(document)).not.toThrow();
  for (const target of [
    'menu',
    'preload',
    'cross-checker',
    'startup',
    'control table',
    'reference',
    'companion',
  ]) {
    const bad = structuredClone(document);
    if (target === 'menu') bad.menus[0]!.options![0]!.functionId = 'missing';
    if (target === 'preload') bad.menus[0]!.attributes!.FunctionsToBeLoaded = 'missing';
    if (target === 'cross-checker') bad.menus[0]!.attributes!.CrossCheckersToBeLoaded = 'missing';
    if (target === 'startup') bad.attributes.WebStartFunction = 'missing';
    if (target === 'control table') bad.attributes.NumberingTable = 'missing';
    if (target === 'reference') bad.tables[1]!.references[0]!.target = 'missing';
    if (target === 'companion') bad.tables[1]!.fields[0]!.attributes.ByteaTypeField = 'missing';
    expect(() => exportLegacyDocumentXml(bad), target).toThrow(/missing|missing.*Field/);
  }
});
