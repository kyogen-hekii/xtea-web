import { expect, test } from 'vitest';
import {
  assignToSubsystem,
  saveSubsystem,
  deleteSubsystem,
  modelDocumentSchema,
} from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles, exportNativeDefinitionTree } from './index';

const xml = `<System Name="Design"><Subsystem ID="A" Name="Alpha" Keep="yes"><SubsystemTable TableID="T"/><UnknownChild Value="retain"/></Subsystem><Subsystem ID="B" Name="Beta"/><Table ID="T" Name="Table" SubsystemID="A" Keep="table"/><Function ID="F" Name="Function" SubsystemID="A" Keep="function"><FunctionUsedByThis FunctionID="F"/></Function></System>`;
test('native subsystem metadata, owner reassignments and unknown children roundtrip without touching original provenance', () => {
  const { bundle, sources } = importLegacyFiles({
    name: 'subsystems',
    files: [{ name: 'sample.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  const original = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
  const before = original.sourceTree;
  expect(() => deleteSubsystem(original, 'A')).toThrow();
  const renamed = saveSubsystem(
    original,
    { ...original.groups[0]!, id: 'C', name: 'Changed', description: 'line one\nline two' },
    'A',
  );
  const assigned = assignToSubsystem(renamed, 'tables', 'T', 'B');
  const exported = exportNativeDefinitionTree(modelDocumentSchema.parse(assigned));
  expect(
    exported.children.find((node) => node.name === 'Subsystem' && node.attributes.ID === 'C'),
  ).toMatchObject({
    attributes: { Keep: 'yes', Name: 'Changed', Descriptions: 'line one#EOL#line two' },
    children: expect.arrayContaining([
      expect.objectContaining({ name: 'UnknownChild', attributes: { Value: 'retain' } }),
    ]),
  });
  expect(exported.children.find((node) => node.name === 'Table')?.attributes).toMatchObject({
    SubsystemID: 'B',
    Keep: 'table',
  });
  expect(exported.children.find((node) => node.name === 'Function')?.attributes).toMatchObject({
    SubsystemID: 'C',
    Keep: 'function',
  });
  expect(
    exported.children.find((node) => node.name === 'Subsystem' && node.attributes.ID === 'B')
      ?.children,
  ).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        name: 'SubsystemTable',
        attributes: expect.objectContaining({ TableID: 'T' }),
      }),
    ]),
  );
  expect(original.sourceTree).toBe(before);
});

test('moving a function with duplicate IO to a subsystem adds each displayed table and eligible relationship once, including native export', () => {
  const xml = `<System Name="Relationships"><Subsystem ID="A" Name="Target"><SubsystemTable TableID="T"/><UnknownChild Keep="yes"/></Subsystem><Subsystem ID="B" Name="Source"/><Table ID="T" Name="First" SubsystemID="A"/><Table ID="U" Name="Second" SubsystemID="B"/><Relationship ID="R" Table1ID="T" Table2ID="U" Type="FAMILY"/><Function ID="F" Name="Reader" SubsystemID="B"><IOTable ID="1" TableID="U" OpR="+"/><IOTable ID="2" TableID="U" OpU="+"/></Function></System>`;
  const { bundle, sources } = importLegacyFiles({
    name: 'relationships',
    files: [{ name: 'relations.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  const doc = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
  const moved = assignToSubsystem(doc, 'functions', 'F', 'A');
  const diagram = moved.diagrams.find((item) => item.id === 'A')!;
  expect(diagram.nativeRelationsExplicit).toBe(true);
  expect(diagram.nodes.map((item) => item.table)).toEqual(['T', 'U']);
  expect(diagram.relations.map((item) => item.relationship)).toEqual(['R']);
  expect(diagram.relations[0]).toMatchObject({ sourceIndex: -1, targetIndex: -1, visible: true });
  expect(moved.functions[0]!.group).toBe('A');
  expect(moved.nativeDefinitions).toBe(doc.nativeDefinitions);
  expect(doc.diagrams[0]!.nodes).toHaveLength(1);
  const tableMoved = assignToSubsystem(doc, 'tables', 'U', 'A');
  expect(tableMoved.diagrams[0]!.nodes.map((item) => item.table)).toEqual(['T', 'U']);
  expect(tableMoved.diagrams[0]!.relations.map((item) => item.relationship)).toEqual(['R']);
  expect(tableMoved.tables.find((item) => item.id === 'U')?.group).toBe('A');
  const exported = exportNativeDefinitionTree(moved);
  const target = exported.children.find(
    (item) => item.name === 'Subsystem' && item.attributes.ID === 'A',
  )!;
  expect(
    target.children.filter(
      (child) => child.name === 'SubsystemTable' && child.attributes.TableID === 'U',
    ),
  ).toHaveLength(1);
  expect(
    target.children.filter(
      (child) => child.name === 'SubsystemRelationship' && child.attributes.RelationshipID === 'R',
    ),
  ).toHaveLength(1);
  expect(target.children.find((child) => child.name === 'UnknownChild')?.attributes.Keep).toBe(
    'yes',
  );
  expect(exported.children.find((item) => item.name === 'Function')?.attributes.SubsystemID).toBe(
    'A',
  );
});
