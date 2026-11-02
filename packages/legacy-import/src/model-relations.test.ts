import { expect, test } from 'vitest';
import {
  addModelRelation,
  addTableField,
  assignFieldDomain,
  addKeyComponent,
  modelRelationDiagnostics,
  removeModelRelation,
  updateModelRelation,
  type ModelDocument,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportNativeDefinitionTree,
  exportNativeDefinitionsXml,
  exportLegacyDocumentXml,
  importLegacyFiles,
} from './index';
import { parseXml } from './xml';
import { nativeRelationUiFixture } from '../../../tests/fixtures/legacy-reader-ui';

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

for (const type of ['SUBTYPE', 'FAMILY', 'REFFER'] as const) {
  test(`RV-12: UI addModelRelation ${type} exports complete native keys/domains and reimports with the same meaning`, () => {
    const f = nativeRelationUiFixture();
    const doc = addModelRelation(
      f.document,
      f.childId,
      f.keys[type],
      f.parentId,
      f.parentKey,
      `new-${type}`,
    );
    const relation = doc.relationships[0]!;
    expect(relation.type).toBe(type);
    expect(relation.mapping!.pairs).toHaveLength(1);
    const before = structuredClone(doc);
    const output = exportLegacyDocumentXml(doc),
      root = parseXml(output);
    const native = root.children.find((node) => node.name === 'Relationship')!;
    expect(native.attributes.Type).toBe(type);
    const tables = [1, 2].map((side) =>
      root.children.find(
        (node) =>
          node.name === 'Table' && node.attributes.ID === native.attributes[`Table${side}ID`],
      )!,
    );
    const keys = tables.map((table, index) =>
      table.children.find(
        (node) =>
          node.name === 'TableKey' &&
          node.attributes.ID === native.attributes[`TableKey${index + 1}ID`],
      )!,
    );
    expect(keys.map((key) => key.attributes.Type)).toEqual(
      [relation.from, relation.to].map(
        (id, index) =>
          doc.tables
            .find((table) => table.id === id)!
            .keys.find((key) => key.id === relation.attributes[`TableKey${index + 1}ID`])!.type,
      ),
    );
    const source = tables[0]!.children.find(
      (node) =>
        node.name === 'TableField' &&
        node.attributes.ID === keys[0]!.children[0]!.attributes.FieldID,
    )!;
    expect(
      keys[1]!.children.some((part) =>
        tables[1]!.children.some(
          (field) =>
            field.name === 'TableField' &&
            field.attributes.ID === part.attributes.FieldID &&
            field.attributes.DataTypeID === source.attributes.DataTypeID,
        ),
      ),
    ).toBe(true);
    const round = imported(output);
    expect(round.relationships[0]!.type).toBe(type);
    expect(modelRelationDiagnostics(round, round.relationships[0]!)).toEqual([]);
    expect(() => exportLegacyDocumentXml(round)).not.toThrow();
    expect(doc).toEqual(before);
  });
  test(`RV-12: UI updateModelRelation on an imported owner rebinds to ${type} without blocking whole export`, () => {
    const f = nativeRelationUiFixture();
    const created = addModelRelation(
      f.document,
      f.parentId,
      f.parentKey,
      f.childId,
      f.keys.SUBTYPE,
      'relation',
    );
    created.relationships[0]!.attributes.Future = 'keep';
    const original = imported(exportLegacyDocumentXml(created));
    const p = original.tables[0]!,
      c = original.tables[1]!;
    const target = c.keys.find(
      (key) => key.type === (type === 'REFFER' ? 'FK' : type === 'FAMILY' ? 'PK' : 'SK'),
    )!;
    const edited = updateModelRelation(
      original,
      original.relationships[0]!,
      c.id,
      target.id!,
      p.id,
      p.keys[0]!.id!,
    );
    expect(edited.relationships[0]!.mapping!.pairs).toHaveLength(1);
    expect(edited.relationships[0]!.type).toBe(type);
    const round = imported(exportLegacyDocumentXml(edited));
    expect(round.relationships[0]!.type).toBe(type);
    expect(round.relationships[0]!.id).toBe(original.relationships[0]!.id);
    expect(round.relationships[0]!.attributes.Future).toBe('keep');
    expect(modelRelationDiagnostics(round, round.relationships[0]!)).toEqual([]);
  });
}

test.each(['from', 'to', 'domainId', 'type', 'direction', 'duplicate-pair'] as const)(
  'RV-12: an actual helper-derived mapping rejects real %s inconsistencies',
  (defect) => {
    const f = nativeRelationUiFixture();
    const doc = addModelRelation(
      f.document,
      f.parentId,
      f.parentKey,
      f.childId,
      f.keys.SUBTYPE,
      'relation',
    );
    const relation = doc.relationships[0]!;
    if (defect === 'type') relation.type = 'FAMILY';
    else if (defect === 'direction') [relation.from, relation.to] = [relation.to, relation.from];
    else if (defect === 'duplicate-pair')
      relation.mapping!.pairs.push({ ...relation.mapping!.pairs[0]! });
    else relation.mapping!.pairs[0]![defect] = 'missing';
    expect(() => exportLegacyDocumentXml(doc)).toThrow('inconsistent native mapping');
  },
);

test('RV-12: equivalent derived correspondence survives pair reordering', () => {
  const f = nativeRelationUiFixture();
  let doc = assignTwoDomainKeys(f.document);
  doc = addModelRelation(
    doc,
    doc.tables[0]!.id,
    doc.tables[0]!.keys[0]!.id!,
    doc.tables[1]!.id,
    doc.tables[1]!.keys[0]!.id!,
    'relation',
  );
  doc.relationships[0]!.mapping!.pairs.reverse();
  expect(() => exportLegacyDocumentXml(doc)).not.toThrow();
});
function assignTwoDomainKeys(document: ModelDocument): ModelDocument {
  // The two-key version is produced by the same UI field/domain/key transactions.
  const id = document.tables[0]!.id;
  let next = addTableField(document, id);
  const field = next.tables[0]!.fields.at(-1)!;
  next = assignFieldDomain(next, id, field.id, 'part');
  const first = next.tables[0]!;
  const changed = addKeyComponent([], first, first.keys[0]!, field.id);
  return { ...next, tables: [changed, next.tables[1]!] };
}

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
