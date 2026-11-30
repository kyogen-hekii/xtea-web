import { expect, test } from 'vitest';
import {
  canvasStyles,
  editERInstanceDecoration,
  editDiagramPlacement,
  editTableIOFieldStructure,
  moveCanvasStyle,
  modelerNativeStructure,
  moveModelRelation,
  moveProcedureIO,
  newDocument,
  newTable,
  procedureIOFields,
  procedureIOs,
  setTableIOField,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportLegacyDocumentXml,
  exportNativeDefinitionsXml,
  importLegacyFiles,
} from './index';

function load(xml: string) {
  const { bundle, sources } = importLegacyFiles({
    name: 'Structure',
    files: [{ name: 'structure.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
}

test('moves a native IO with its children to another function and keeps extension ownership on round-trip', () => {
  const xml =
    '<System Name="Structure"><Function ID="F"><IOSpool ID="1" SortKey="0010" Name="Spool" Size="20,5" Background="WHITE" ImageText="abc" Extra="yes"><IOSpoolStyle Value="0,2,UL"/><Extra>child</Extra></IOSpool></Function><Function ID="G"/></System>';
  const doc = load(xml);
  const io = procedureIOs(doc, 0)[0]!;
  const moved = modelerNativeStructure(doc, io.id, { functionId: 'G' });
  expect(procedureIOs(moved, 0)).toEqual([]);
  expect(procedureIOs(moved, 1)[0]?.id).toBe(io.id);
  const output = exportNativeDefinitionsXml(moved);
  expect(output).toMatch(
    /<Function[^>]*ID="G"[\s\S]*<IOSpool[^>]*Extra="yes"[\s\S]*<Extra>child<\/Extra>/,
  );
  const reloaded = load(output);
  expect(procedureIOs(reloaded, 0)).toEqual([]);
  expect(canvasStyles(reloaded, procedureIOs(reloaded, 1)[0]!.id)).toHaveLength(1);
  const blocked = load(
    xml.replace(
      '</System>',
      '<Task ID="T"><TaskAction><TaskFunctionIO FunctionID="F" IOID="1"/></TaskAction></Task></System>',
    ),
  );
  expect(() =>
    modelerNativeStructure(blocked, procedureIOs(blocked, 0)[0]!.id, { functionId: 'G' }),
  ).toThrow(/参照/);
  const siblings = load(
    '<System Name="Structure"><Department ID="1" SortKey="0010" Name="One"/><Department ID="2" SortKey="0020" Name="Two"/></System>',
  );
  const reordered = modelerNativeStructure(siblings, siblings.nativeDefinitions!.entries[0]!.id, {
    direction: 1,
  });
  expect(
    reordered.nativeDefinitions!.entries.map(
      (entry) => 'SortKey' in entry.attributes && entry.attributes.SortKey,
    ),
  ).toEqual(['0020', '0010']);
});

test('physical add/remove/order of native diagram places is local, checked, and round-trips without resurrecting deleted extensions', () => {
  const doc = load(
    `<System Name="Structure"><Subsystem ID="1"><SubsystemTable TableID="2"><Extra>old box</Extra></SubsystemTable><SubsystemTable TableID="3"/><SubsystemRelationship RelationshipID="4"><Extra>old line</Extra></SubsystemRelationship></Subsystem><Table ID="2"/><Table ID="3"/><Relationship ID="4" Type="1:n" Table1ID="2" Table2ID="3"/></System>`,
  );
  expect(() => editDiagramPlacement(doc, '1', 'table', '2', 'delete')).toThrow(/接続/);
  let next = editDiagramPlacement(doc, '1', 'relationship', '4', 'delete');
  next = editDiagramPlacement(next, '1', 'table', '2', 'delete');
  expect(() => editDiagramPlacement(next, '1', 'relationship', '4', 'add')).toThrow(/関連先/);
  next = editDiagramPlacement(next, '1', 'table', '2', 'add');
  next = editDiagramPlacement(next, '1', 'table', '2', -1);
  next = editDiagramPlacement(next, '1', 'relationship', '4', 'add');
  const xml = exportNativeDefinitionsXml(next);
  expect(xml).not.toMatch(/old (box|line)/);
  const result = load(xml);
  expect(result.diagrams[0]!.nodes.map((node) => node.table)).toEqual(['2', '3']);
  expect(result.diagrams[0]!.relations.map((relation) => relation.relationship)).toEqual(['4']);
  expect(doc.diagrams[0]!.nodes[0]!.sourceNodeId).toBeDefined();
  expect(result.relationships).toHaveLength(1);
});

test('root relationship reorder retains each native owner and independent placement order', () => {
  const doc = load(
    `<System><Subsystem ID="1"><SubsystemRelationship RelationshipID="4"/></Subsystem><Table ID="2"/><Table ID="3"/><Relationship ID="4" Table1ID="2" Table2ID="3" Flag="first"><Extra/></Relationship><Extension/><Relationship ID="5" Table1ID="2" Table2ID="3" Flag="second"/></System>`,
  );
  const [first, second] = doc.relationships;
  const reordered = moveModelRelation(doc, second!, -1);
  expect(reordered.relationships).toEqual([second, first]);
  expect(reordered.diagrams).toBe(doc.diagrams);
  const xml = exportNativeDefinitionsXml(reordered);
  expect(xml).toMatch(
    /Flag="second"[\s\S]*<Extension><\/Extension>[\s\S]*Flag="first"[\s\S]*<Extra><\/Extra>/,
  );
  expect(load(xml).relationships.map((row) => row.id)).toEqual(['5', '4']);
  expect(() => moveModelRelation(doc, { ...first!, from: '99' }, 1)).toThrow(/変更済み/);
});

test('new documents create native table placements through the same structural operation', () => {
  const doc = newDocument('design', 'new', 'New');
  doc.tables = [newTable('2', 'First'), newTable('3', 'Second')];
  doc.groups = [{ id: '1', name: 'Diagram' }];
  doc.diagrams = [
    {
      id: '1',
      name: 'Diagram',
      nodes: [],
      relations: [],
      nativeRelationsExplicit: true,
      attributes: {},
    },
  ];
  const next = editDiagramPlacement(doc, '1', 'table', '3', 'add');
  expect(load(exportNativeDefinitionsXml(next)).diagrams[0]!.nodes[0]).toMatchObject({
    table: '3',
    x: 48,
    y: 48,
  });
});

test('a placement added in the Web editor passes the native download reader checks', () => {
  const document = load(
    '<System Name="Structure"><Subsystem ID="1"/><TableType ID="2"/><DataType ID="6" BasicType="String" Length="20" Decimal="0"/><Table ID="3" SubsystemID="1" TableTypeID="2"><TableField ID="5" DataTypeID="6" SortKey="0010"/><TableKey ID="4" Type="PK"><TableKeyField FieldID="5" SortKey="0010"/></TableKey></Table></System>',
  );
  const next = editDiagramPlacement(document, '1', 'table', '3', 'add');
  const result = load(exportLegacyDocumentXml(next));
  expect(result.diagrams[0]!.nodes[0]).toMatchObject({ table: '3', x: 48, y: 48 });
  expect(result.tables[0]!.keys[0]!.fields).toEqual(['5']);
});

test('edits and disables a native ER instance annotation without removing slide rows', () => {
  const doc = load(
    '<System Name="ER"><Subsystem ID="S"><SubsystemTable TableID="T" ShowInstance="true" Instance="old"><Instance SortKey="1" Text="slide"/></SubsystemTable></Subsystem><Table ID="T"/></System>',
  );
  const updated = editERInstanceDecoration(doc, 'S', 'T', false, 'first\nsecond');
  const reopened = load(exportNativeDefinitionsXml(updated));
  expect(reopened.diagrams[0]?.nodes[0]).toMatchObject({
    instance: 'first#EOL#second',
    attributes: { ShowInstance: 'false' },
    samples: [{ text: 'slide' }],
  });
  expect(doc.diagrams[0]?.nodes[0]?.instance).toBe('old');
});

test('moving a native style layer changes precedence without losing its metadata', () => {
  const doc = load(
    '<System Name="Structure"><Function ID="F"><IOSpool ID="1" ImageText="test"><IOSpoolStyle Value="0,4,FG,RED"/><IOSpoolStyle Value="0,4,FG,BLUE" Custom="with blue"/></IOSpool></Function></System>',
  );
  const io = procedureIOs(doc, 0)[0]!;
  const styles = canvasStyles(doc, io.id);
  const next = moveCanvasStyle(doc, 0, io.id, styles[1]!.id, -1);
  const xml = exportNativeDefinitionsXml(next);
  expect(xml).toContain('Value="0,4,FG,BLUE" Custom="with blue"');
  const roundtrip = load(xml);
  expect(
    canvasStyles(roundtrip, procedureIOs(roundtrip, 0)[0]!.id).map(
      (entry) => entry.attributes.Value,
    ),
  ).toEqual(['0,4,FG,BLUE', '0,4,FG,RED']);
});

test('I/O and field operation order survive native exchange; attached metadata and ambiguous adds refuse', () => {
  const doc = load(
    `<System Name="Structure"><Table ID="T"><TableField ID="X"/><TableField ID="Y"/><TableField ID="Z"/></Table><Function ID="F"><IOPanel ID="1" SortKey="0010"/><IOTable ID="2" SortKey="0020" TableID="T"><IOTableField FieldID="X" Descriptions="before" Legacy="keep"/><IOTableField FieldID="Y" Descriptions="delete"/></IOTable></Function><Task ID="T"><TaskAction><TaskFunctionIO FunctionID="F" IOID="2"/></TaskAction></Task></System>`,
  );
  const io = procedureIOs(doc, 0)[1]!;
  expect(() => editTableIOFieldStructure(doc, 0, io.id, 'X', 'delete')).toThrow(/XML/);
  expect(() => editTableIOFieldStructure(doc, 0, io.id, 'missing', 'add')).toThrow(/不明/);
  let next = editTableIOFieldStructure(doc, 0, io.id, 'Z', 'add');
  next = editTableIOFieldStructure(next, 0, io.id, 'Y', 'delete');
  next = setTableIOField(next, 0, io.id, 'Z', 'new');
  next = editTableIOFieldStructure(next, 0, io.id, 'Z', -1);
  next = moveProcedureIO(next, 0, io.id, -1);
  const xml = exportNativeDefinitionsXml(next);
  expect(xml).toContain('Legacy="keep"');
  expect(xml).toContain('FunctionID="F" IOID="2"');
  const imported = load(xml);
  const entries = procedureIOs(imported, 0);
  expect(entries.map((entry) => entry.attributes.ID)).toEqual(['2', '1']);
  expect(
    procedureIOFields(imported, entries[0]!).map(
      (entry) =>
        entry.kind === 'IOTableField' && [entry.attributes.FieldID, entry.attributes.Descriptions],
    ),
  ).toEqual([
    ['Z', 'new'],
    ['X', 'before'],
  ]);
});
