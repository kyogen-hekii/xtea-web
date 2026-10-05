import { describe, expect, it } from 'vitest';
import { newDocument, newTable, type ModelDocument } from './application';
import {
  changeFunctionCall,
  functionCalls,
  moveFunctionCall,
  removeFunctionCall,
} from './modeler-function-links';
import {
  assignToSubsystem,
  deleteSubsystem,
  orderedSubsystems,
  saveSubsystem,
  subsystemFunctionHierarchy,
  subsystemMetrics,
} from './modeler-subsystems';

function fixture(): ModelDocument {
  const doc = newDocument('design', 'design', 'Design');
  doc.groups = [
    { id: 'A', name: 'Alpha' },
    { id: 'B', name: 'Beta' },
  ];
  doc.diagrams = [
    {
      id: 'A',
      name: 'Alpha',
      attributes: {},
      relations: [],
      nodes: [
        { table: 'T', x: 0, y: 0, visible: true, instance: '', attributes: {} },
        { table: 'T', x: 10, y: 10, visible: true, instance: '', attributes: {} },
      ],
    },
    { id: 'B', name: 'Beta', attributes: {}, relations: [], nodes: [] },
  ];
  doc.tables = [{ ...newTable('T', 'Table'), group: 'B' }];
  const fn = (id: string, group: string): ModelDocument['functions'][number] => ({
    id,
    name: id,
    type: '',
    group,
    table: '',
    headerKeys: [],
    details: [],
    description: '',
    columns: [],
    fields: [],
    filters: [],
    buttons: [],
    scripts: [],
    attributes: {},
  });
  doc.functions = [fn('F', 'A'), fn('G', 'B'), fn('H', 'A')];
  doc.nativeDefinitions = {
    format: 1,
    entries: [
      {
        kind: 'IOTable',
        id: 'io1',
        parentId: 'function:F',
        attributes: { TableID: 'T', OpC: '+', OpR: '+' },
      },
      {
        kind: 'IOTable',
        id: 'io2',
        parentId: 'function:H',
        attributes: { TableID: 'T', OpC: '+', OpU: '+' },
      },
      {
        kind: 'FunctionUsedByThis',
        id: 'link1',
        parentId: 'function:F',
        attributes: { FunctionID: 'G', LaunchEvent: 'GO', SortKey: '1' },
      },
      {
        kind: 'FunctionUsedByThis',
        id: 'link2',
        parentId: 'function:H',
        attributes: { FunctionID: 'G' },
      },
      {
        kind: 'FunctionUsedByThis',
        id: 'cycle',
        parentId: 'function:G',
        attributes: { FunctionID: 'G' },
      },
    ],
  };
  return doc;
}
describe('subsystem design operations', () => {
  it('counts distinct external tables per operation and distinct called functions, ignoring duplicates', () => {
    expect(subsystemMetrics(fixture(), 'A')).toEqual({
      tables: 0,
      functions: 2,
      c: 1,
      r: 1,
      u: 1,
      d: 0,
      externalFunctions: 1,
    });
    expect(subsystemMetrics(fixture(), 'B')).toEqual({
      tables: 1,
      functions: 1,
      c: 0,
      r: 0,
      u: 0,
      d: 0,
      externalFunctions: 0,
    });
    const doc = fixture();
    doc.diagrams[0]!.nodes = [];
    expect(subsystemMetrics(doc, 'A').c).toBe(0);
  });
  it('guards deletion and validation without mutating source; renames propagate to children and diagrams', () => {
    const doc = fixture();
    expect(() => deleteSubsystem(doc, 'B')).toThrow();
    expect(() => saveSubsystem(doc, { id: 'bad id', name: 'Invalid' }, 'A')).toThrow();
    expect(() => saveSubsystem(doc, { id: 'B', name: 'Duplicate' }, 'A')).toThrow();
    expect(doc.groups[0]!.id).toBe('A');
    const renamed = saveSubsystem(
      doc,
      { id: 'C', name: 'Renamed', description: 'Hello', sortKey: '1' },
      'A',
    );
    expect(renamed.groups[0]?.id).toBe('C');
    expect(renamed.diagrams[0]?.nodes).toEqual(doc.diagrams[0]?.nodes);
    expect(renamed.functions[0]?.group).toBe('C');
    expect(doc.functions[0]?.group).toBe('A');
    expect(() => deleteSubsystem(renamed, 'C')).toThrow();
  });
  it('assigns by identity, preserves fields/links/order, creates target display once and rejects ambiguous IDs', () => {
    const doc = fixture();
    const assigned = assignToSubsystem(doc, 'tables', 'T', 'A');
    expect(assigned.tables[0]?.group).toBe('A');
    expect(assigned.diagrams[0]?.nodes).toHaveLength(2);
    expect(assigned.nativeDefinitions).toBe(doc.nativeDefinitions);
    expect(assignToSubsystem(doc, 'functions', 'G', 'A').diagrams[0]?.nodes).toHaveLength(2);
    expect(() => assignToSubsystem(doc, 'tables', 'T', 'missing')).toThrow();
    expect(() =>
      assignToSubsystem({ ...doc, tables: [...doc.tables, doc.tables[0]!] }, 'tables', 'T', 'A'),
    ).toThrow();
    expect(doc.tables[0]?.group).toBe('B');
  });
  it('sorts subsystem rows and independent function roots by native SortKey without moving canonical arrays', () => {
    const doc = fixture();
    doc.groups[0]!.sortKey = '020';
    doc.groups[1]!.sortKey = '010';
    expect(orderedSubsystems(doc).map((item) => item.id)).toEqual(['B', 'A']);
    doc.groups[0]!.sortKey = '010';
    expect(orderedSubsystems(doc).map((item) => item.id)).toEqual(['A', 'B']);
    doc.functions[0]!.attributes.SortKey = '020';
    doc.functions[2]!.attributes.SortKey = '010';
    expect(subsystemFunctionHierarchy(doc).map((item) => item.id)).toEqual(['H', 'F']);
    expect(doc.functions.map((item) => item.id)).toEqual(['F', 'G', 'H']);
    expect(doc.groups.map((item) => item.id)).toEqual(['A', 'B']);
  });
  it('keeps read-only subsystem metrics and hierarchy usable for runtime documents without exposing design link edits', () => {
    const runtime = { ...fixture(), kind: 'runtime' as const };
    expect(functionCalls(runtime, 0)[0]?.target).toEqual({ status: 'found', index: 1 });
    expect(subsystemMetrics(runtime, 'A').externalFunctions).toBe(1);
    expect(subsystemFunctionHierarchy(runtime).map((node) => node.id)).toEqual(['F', 'H']);
    expect(subsystemFunctionHierarchy(runtime)[0]?.children[0]?.event).toBe('GO');
    expect(() => changeFunctionCall(runtime, 0, undefined, 'G', 'GO')).toThrow(/設計モデル/);
    expect(() => removeFunctionCall(runtime, 0, 'link1')).toThrow(/設計モデル/);
    expect(() => moveFunctionCall(runtime, 0, 'link1', 1)).toThrow(/設計モデル/);
    expect(
      runtime.nativeDefinitions?.entries.find((entry) => entry.id === 'link1')?.attributes,
    ).toMatchObject({ FunctionID: 'G', LaunchEvent: 'GO' });
  });
  it('shows native roots, shared edges, cycles and disconnected components', () => {
    const doc = fixture();
    expect(subsystemFunctionHierarchy(doc).map((node) => node.id)).toEqual(['F', 'H']);
    expect(subsystemFunctionHierarchy(doc)[0]?.children[0]?.children[0]?.recursive).toBe(true);
    doc.functions.push({ ...doc.functions[0]!, id: 'I' });
    expect(subsystemFunctionHierarchy(doc).map((node) => node.id)).toEqual(['F', 'H', 'I']);
    doc.nativeDefinitions!.entries.push({
      kind: 'FunctionUsedByThis',
      id: 'cycle2',
      parentId: 'function:I',
      attributes: { FunctionID: 'I' },
    });
    expect(subsystemFunctionHierarchy(doc).some((node) => node.id === 'I')).toBe(true);
  });
});
