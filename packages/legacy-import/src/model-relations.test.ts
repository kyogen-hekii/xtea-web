import { expect, test } from 'vitest';
import {
  addModelRelation,
  modelRelationDiagnostics,
  removeModelRelation,
  updateModelRelation,
  type ModelDocument,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportNativeDefinitionTree,
  exportNativeDefinitionsXml,
  importLegacyFiles,
} from './index';

function imported(xml: string): ModelDocument {
  const { bundle, sources } = importLegacyFiles({
    name: 'relations',
    files: [{ name: 'relations.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((item) => [item.document.id, item.tree])),
  ).documents[0]!;
}
const xml = `<System Name="Relations"><DataType ID="D" Name="Identity" BasicType="String" Length="10"/><DataType ID="E" Name="Part" BasicType="String" Length="10"/>
<Table ID="P" Name="Parent"><TableField ID="X" Name="Other name" DataTypeID="D" NotNull="true"/><TableKey ID="p" Type="PK"><TableKeyField FieldID="X"/></TableKey></Table>
<Table ID="C" Name="Child"><TableField ID="Y" Name="Distinct" DataTypeID="D" NotNull="true"/><TableField ID="Z" Name="Part" DataTypeID="E"/><TableKey ID="s" Type="SK"><TableKeyField FieldID="Y"/></TableKey><TableKey ID="f" Type="PK"><TableKeyField FieldID="Z"/><TableKeyField FieldID="Y"/></TableKey><TableKey ID="r" Type="FK"><TableKeyField FieldID="Y"/></TableKey></Table>
<Relationship ID="S" Type="SUBTYPE" Table1ID="P" Table2ID="C" TableKey1ID="p" TableKey2ID="s" ExistWhen1="condition" Extra="keep"><UnknownChild Attr="preserved"/></Relationship>
<Relationship ID="F" Type="FAMILY" Table1ID="P" Table2ID="C" TableKey1ID="p" TableKey2ID="f"/>
<Relationship ID="R" Type="REFFER" Table1ID="P" Table2ID="C" TableKey1ID="p" TableKey2ID="r"/>
<Subsystem ID="G"><SubsystemTable TableID="P"/><SubsystemTable TableID="C"/><SubsystemRelationship RelationshipID="S" TerminalIndex1="23" TerminalIndex2="20"/></Subsystem></System>`;

test('native all semantic types share Web classification and survive XML export/reimport without normalization', () => {
  const doc = imported(xml);
  expect(doc.relationships.map((relation) => modelRelationDiagnostics(doc, relation))).toEqual([
    [],
    [],
    [],
  ]);
  const before = structuredClone(doc.relationships);
  const roundtrip = imported(exportNativeDefinitionsXml(doc));
  expect(roundtrip.relationships.map(({ sourceNodeId: _source, ...relation }) => relation)).toEqual(
    before.map(({ sourceNodeId: _source, ...relation }) => relation),
  );
  expect(
    exportNativeDefinitionTree(roundtrip).children.find((node) => node.name === 'Relationship')!
      .children[0]!.attributes,
  ).toEqual({ Attr: 'preserved' });
  expect(doc.relationships).toEqual(before);
});

test('native edit preserves unmanaged attributes/children and removal releases diagram references; Web recreation exports native REFFER', () => {
  const doc = imported(xml);
  // Remove competing explicit endpoints first, then deliberately rebind the imported owner.
  const released = removeModelRelation(doc, doc.relationships[2]!);
  const edited = updateModelRelation(released, released.relationships[0]!, 'C', 'r', 'P', 'p');
  const native = exportNativeDefinitionTree(edited).children.filter(
    (node) => node.name === 'Relationship',
  );
  expect(native[0]!.attributes).toMatchObject({
    Type: 'REFFER',
    Table1ID: 'P',
    Table2ID: 'C',
    TableKey1ID: 'p',
    TableKey2ID: 'r',
    Extra: 'keep',
    ExistWhen1: 'condition',
  });
  expect(native[0]!.children[0]!.attributes.Attr).toBe('preserved');
  const removed = removeModelRelation(edited, edited.relationships[0]!);
  expect(removed.diagrams[0]!.relations).toEqual([]);
  const recreated = addModelRelation(removed, 'C', 'r', 'P', 'p', 'NEW');
  const reimported = imported(exportNativeDefinitionsXml(recreated));
  expect(reimported.relationships.map((relation) => relation.type)).toEqual(['FAMILY', 'REFFER']);
  expect(modelRelationDiagnostics(reimported, reimported.relationships[1]!)).toEqual([]);
  expect(reimported.tables).toHaveLength(2);
  expect(recreated.sourceTree).toBe(doc.sourceTree);
});

test('inconsistent imported type and unknown spelling are retained, diagnosed and exportable', () => {
  const doc = imported(
    xml.replace('Type="SUBTYPE"', 'Type="Alien"').replace('Type="FAMILY"', 'Type="SUBTYPE"'),
  );
  expect(modelRelationDiagnostics(doc, doc.relationships[0]!).join()).toContain('未対応');
  expect(modelRelationDiagnostics(doc, doc.relationships[1]!).join()).toContain('関連種別・方向');
  const reloaded = imported(exportNativeDefinitionsXml(doc));
  expect(reloaded.relationships[0]!.type).toBe('Alien');
  expect(reloaded.relationships[1]!.type).toBe('SUBTYPE');
});

test('incomplete native relationships retain absent IDs/endpoints for diagnosis and correction', () => {
  const doc = imported(
    '<System Name="Incomplete"><Relationship Extra="keep"><UnknownChild/></Relationship></System>',
  );
  const relation = doc.relationships[0]!;
  expect(relation.from).toBe('');
  expect(relation.to).toBe('');
  expect(modelRelationDiagnostics(doc, relation).join()).toContain('未設定');
  const native = exportNativeDefinitionTree(doc).children.find(
    (node) => node.name === 'Relationship',
  )!;
  expect(native.attributes).toEqual({ Extra: 'keep' });
  expect(native.children[0]!.name).toBe('UnknownChild');
  expect(imported(exportNativeDefinitionsXml(doc)).relationships[0]!.attributes).toEqual({
    Extra: 'keep',
  });
});
