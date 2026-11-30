import { expect, test } from 'vitest';
import { newDocument, newField, newTable, type ModelTable } from './application';
import { saveSubsystem } from './modeler-subsystems';
import { saveDesignFunction } from './modeler-design-functions';
import { nativeDefinitionsOf, newNativeDefinition } from './native-definitions';
import { modelerMergeOptions, previewModelerMerge } from './modeler-merge';
import { businessFlow } from './modeler-business-flow';

const fn = (doc: ReturnType<typeof newDocument>, ID: string, group: string) =>
  saveDesignFunction(
    doc,
    { ID, Name: 'Writer', Descriptions: '', DocFile: '', FunctionTypeID: '' },
    undefined,
    group,
  );

test('rebinds an imported role, procedure, flow, canvas and diagram layout without copying foreign identity', () => {
  const fresh = (group: string) =>
    saveSubsystem(newDocument('design', group, group), {
      id: group,
      sortKey: 'stock',
      name: 'Stock',
    });
  const destination = fn(fresh('dst'), 'F2', 'dst');
  destination.functions[0]!.attributes.SortKey = 'F';
  destination.tables = [{ ...newTable('T2', 'Local'), group: 'dst', code: 'ITEM' }];
  destination.diagrams[0]!.nodes = [
    { table: 'T2', x: 1, y: 1, visible: true, instance: '', attributes: {} },
  ];
  const localRole = newNativeDefinition('Role', '$system', {
    ID: '80',
    SortKey: 'ops',
    Name: 'Local',
  });
  const spare = newNativeDefinition('Role', '$system', {
    ID: '81',
    SortKey: 'other',
    Name: 'Keep',
  });
  destination.nativeDefinitions!.entries.push(localRole, spare);
  const before = structuredClone(destination);
  const source = fn(fresh('src'), 'F', 'src');
  const table: ModelTable = {
    ...newTable('T', 'Item'),
    group: 'src',
    code: 'ITEM',
    fields: [
      {
        ...newField('att', 'Attachment'),
        type: 'BYTEA',
        attributes: { Alias: 'ATT', ByteaTypeField: 'mime' },
      },
      { ...newField('mime', 'Format'), attributes: { Alias: 'TYPE' } },
    ],
  };
  source.tables.push(table);
  source.diagrams[0]!.nodes = [
    {
      table: 'T',
      x: -155,
      y: 250,
      visible: false,
      instance: '',
      attributes: { ExtDivLoc: '350' },
      samples: [{ sourceId: 'sample', sortKey: '1', text: 'example' }],
    },
  ];
  const dept = newNativeDefinition('Department', '$system', {
    ID: '32',
    SortKey: 'unit',
    Name: 'Unit',
  });
  const role = newNativeDefinition('Role', '$system', {
    ID: '73',
    SortKey: 'ops',
    Name: 'Operations',
    DepartmentID: '32',
  });
  const task = newNativeDefinition('Task', '$system', {
    ID: '62',
    SortKey: 'write',
    Name: 'Write',
    RoleID: '73',
  });
  const action = newNativeDefinition('TaskAction', task.id, { SortKey: '10', Label: 'Open' });
  const link = newNativeDefinition('TaskFunctionIO', action.id, {
    FunctionID: 'F',
    IOID: '4',
    IOIDSeq: '1',
  });
  const io = newNativeDefinition('IOPanel', 'function:F', {
    ID: '4',
    ImageText: 'Hi',
    Size: '80,20',
  });
  const style = newNativeDefinition('IOPanelStyle', io.id, { Value: '0,2,FG,BLUE' });
  const flow = newNativeDefinition('SubjectArea', '$system', {
    ID: '54',
    SortKey: 'flow',
    Name: 'Operations',
    BoundaryPosition: '0,0',
    BoundarySize: '800,500',
    BoundarySetting: '1',
  });
  const a = newNativeDefinition('DataflowNode', flow.id, {
    ID: '71',
    Type: 'Subject',
    RoleID: '73',
    Position: '0,0',
  });
  const b = newNativeDefinition('DataflowNode', flow.id, {
    ID: '72',
    Type: 'Process',
    TaskID: '62',
    Position: '180,70',
  });
  const arrow = newNativeDefinition('DataflowLine', flow.id, {
    ID: '92',
    NodeID1: '71',
    NodeID2: '72',
    TerminalPosIndex1: '3',
    TerminalPosIndex2: '6',
    ShowArrow2: 'true',
  });
  source.nativeDefinitions!.entries.push(
    dept,
    role,
    task,
    action,
    link,
    io,
    style,
    flow,
    a,
    b,
    arrow,
  );
  const opts = modelerMergeOptions(source).map(({ kind, index }) => ({ kind, index }));
  expect(
    previewModelerMerge(
      destination,
      source,
      opts.filter((item) => item.kind !== 'department'),
    ).document,
  ).toBeUndefined();
  const preview = previewModelerMerge(destination, source, opts);
  expect(preview.log.filter((e) => e.level === 'error')).toEqual([]);
  const merged = preview.document!;
  expect(destination).toEqual(before);
  expect(merged.diagrams[0]?.nodes[0]).toMatchObject({
    table: 'T2',
    x: -155,
    y: 250,
    visible: false,
    samples: [{ sortKey: '1', text: 'example' }],
  });
  expect(merged.diagrams[0]?.nodes[0]?.samples?.[0]?.sourceId).toBeUndefined();
  const [attachment, companion] = merged.tables[0]!.fields;
  expect(attachment?.attributes.ByteaTypeField).toBe(companion?.id);
  const entries = nativeDefinitionsOf(merged).entries;
  expect(entries.find((e) => e.id === localRole.id)?.attributes).toMatchObject({
    ID: '80',
    DepartmentID: '1',
    Name: 'Operations',
  });
  expect(entries).toContainEqual(spare);
  expect(entries.find((e) => e.kind === 'TaskFunctionIO')?.attributes).toMatchObject({
    FunctionID: 'F2',
    IOID: '4',
  });
  expect(entries.find((e) => e.kind === 'IOPanelStyle')?.attributes.Value).toBe('0,2,FG,BLUE');
  const drawing = businessFlow(merged, entries.find((e) => e.kind === 'SubjectArea')!.id);
  expect(drawing.diagnostics.size).toBe(0);
  expect(drawing.lines[0]?.attributes).toMatchObject({ NodeID1: '1', NodeID2: '2' });
  expect(drawing.nodes[0]?.attributes.RoleID).toBe('80');
  const repeated = previewModelerMerge(merged, source, opts);
  expect(repeated.log.some((row) => row.message.includes('追記しません'))).toBe(true);
  expect(businessFlow(repeated.document!, drawing.area!.id).nodes).toHaveLength(2);
  const changedDonor = structuredClone(source);
  const donorNode = changedDonor.nativeDefinitions!.entries.find(
    (entry) => entry.kind === 'DataflowNode',
  )!;
  donorNode.attributes.Descriptions = 'Different drawing';
  const appended = previewModelerMerge(merged, changedDonor, opts);
  expect(appended.log.some((row) => row.level === 'warning' && row.message.includes('追記'))).toBe(
    true,
  );
  const combined = businessFlow(appended.document!, drawing.area!.id);
  expect(combined.nodes).toHaveLength(4);
  expect(combined.nodes.map((node) => node.attributes.Position)).toEqual([
    '0,0',
    '180,70',
    '840,0',
    '1020,70',
  ]);
  expect(appended.document!.modelerMergeLog?.entries).toEqual(appended.log);
  expect(combined.lines.map((line) => [line.attributes.NodeID1, line.attributes.NodeID2])).toEqual([
    ['1', '2'],
    ['3', '4'],
  ]);
});

test('rebinds a forward table reference by visible table and field IDs and refuses missing dependencies', () => {
  const source = newDocument('design', 'donor', 'Donor');
  const target = {
    ...newTable('B', 'Parent'),
    code: 'PARENT',
    fields: [{ ...newField('p', 'ID'), attributes: { Alias: 'ID' } }],
  };
  const owner = {
    ...newTable('A', 'Child'),
    code: 'CHILD',
    fields: [{ ...newField('c', 'Parent ID'), attributes: { Alias: 'PID' } }],
  };
  owner.references.push({
    id: 'foreign-node',
    target: 'B',
    alias: 'parent',
    fields: ['c'],
    targetFields: ['p'],
    displayFields: ['p'],
    enforce: false,
    attributes: { Order: '0010' },
  });
  owner.references.push({
    ...owner.references[0]!,
    id: 'foreign-next',
    alias: 'next',
    fields: ['parent.p'],
    attributes: { Order: '0020', Optional: 'T' },
  });
  owner.scripts.push({
    id: 'foreign-script',
    name: 'Prepare',
    phase: 'BR()',
    event: 'BR',
    text: '// preserve this definition',
    attributes: { Order: '0020', Hold: 'T' },
  });
  source.tables = [owner, target];
  const local = newDocument('design', 'local', 'Local');
  const onlyOwner = [{ kind: 'table' as const, index: 0 }];
  expect(previewModelerMerge(local, source, onlyOwner).document).toBeUndefined();
  const both = previewModelerMerge(local, source, [
    ...onlyOwner,
    { kind: 'table', index: 1 },
  ]).document!;
  const [child, parent] = both.tables;
  expect(child?.references[0]).toMatchObject({
    target: parent?.id,
    fields: [child?.fields[0]?.id],
    targetFields: [parent?.fields[0]?.id],
    displayFields: [parent?.fields[0]?.id],
  });
  expect(child?.references[0]?.id).not.toBe('foreign-node');
  expect(child?.references[1]).toMatchObject({
    fields: [`parent.${parent?.fields[0]?.id}`],
    attributes: { Optional: 'T' },
  });
  expect(child?.scripts).toEqual([{ ...owner.scripts[0], id: 'merge-script:1' }]);
  const selection = [...onlyOwner, { kind: 'table' as const, index: 1 }];
  expect(previewModelerMerge(both, source, selection).document?.tables[0]?.scripts).toEqual(
    child?.scripts,
  );
  owner.references.reverse();
  expect(previewModelerMerge(local, source, selection).document).toBeUndefined();
  expect(local.tables).toEqual([]);
});
