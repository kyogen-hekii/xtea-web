import { expect, test } from 'vitest';
import {
  copyTable,
  deleteTable,
  newField,
  saveTable,
  tableIdentity,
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
    name: 'counterexamples',
    files: [{ name: 'model.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((item) => [item.document.id, item.tree])),
  ).documents[0]!;
}
const fields = `<System Name="Fields"><Table ID="T" Name="Table"><TableField ID="A" Name="Old" NotNull="false" Trace="old"/><TableField ID="B" Name="Key" NotNull="true" Trace="key"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="B"/></TableKey></Table></System>`;

test('new/edited/copied nullable constraints round-trip by native NotNull without rewriting unchanged originals', () => {
  const doc = imported(fields);
  const source = doc.tables[0]!;
  const { document: copied, table } = copyTable(doc, tableIdentity(source));
  const changed = saveTable(copied, tableIdentity(table), {
    ...table,
    fields: table.fields.map((field) => (field.id === 'B' ? { ...field, nullable: true } : field)),
  });
  const nodes = exportNativeDefinitionTree(changed).children.filter(
    (node) => node.name === 'Table',
  );
  expect(nodes[0]!.children.find((node) => node.attributes.ID === 'B')?.attributes.NotNull).toBe(
    'true',
  );
  expect(nodes[1]!.children.find((node) => node.attributes.ID === 'B')?.attributes).toMatchObject({
    NotNull: 'false',
    Trace: 'key',
  });
  expect(
    imported(exportNativeDefinitionsXml(changed)).tables.map(
      (item) => item.fields.find((field) => field.id === 'B')!.nullable,
    ),
  ).toEqual([false, true]);
});

test('delete A then add C preserves B identity and metadata, both on original and copy', () => {
  const doc = imported(fields);
  const { document: copied, table: clone } = copyTable(doc, tableIdentity(doc.tables[0]!));
  const change = (table: ModelDocument['tables'][number]) => ({
    ...table,
    fields: [...table.fields.filter((field) => field.id !== 'A'), newField('C', 'New')],
  });
  const edited = saveTable(copied, tableIdentity(clone), change(clone));
  const tree = exportNativeDefinitionTree(edited);
  const tables = tree.children.filter((node) => node.name === 'Table');
  expect(
    tables[0]!.children
      .filter((node) => node.name === 'TableField')
      .map((node) => node.attributes.ID),
  ).toEqual(['A', 'B']);
  expect(
    tables[1]!.children
      .filter((node) => node.name === 'TableField')
      .map((node) => node.attributes.ID),
  ).toEqual(['B', 'C']);
  expect(tables[1]!.children.find((node) => node.attributes.ID === 'B')?.attributes.Trace).toBe(
    'key',
  );
  expect(
    tables[1]!.children.find((node) => node.attributes.ID === 'C')?.attributes.Trace,
  ).toBeUndefined();
  const reimported = imported(exportNativeDefinitionsXml(edited));
  expect(reimported.tables[1]!.fields.map((field) => field.id)).toEqual(['B', 'C']);
  const alone = saveTable(doc, tableIdentity(doc.tables[0]!), change(doc.tables[0]!));
  expect(
    exportNativeDefinitionTree(alone)
      .children.find((node) => node.name === 'Table')
      ?.children.filter((node) => node.name === 'TableField')
      .map((node) => node.attributes.ID),
  ).toEqual(['B', 'C']);
});

test('replacing a middle key preserves surviving key provenance on originals and copies', () => {
  const doc = imported(
    `<System Name="Keys"><Table ID="T" Name="Keys"><TableField ID="A" Name="A"/><TableKey ID="1" Type="PK" Trace="first"><TableKeyField FieldID="A"/></TableKey><TableKey ID="2" Type="SK" Trace="removed"/><TableKey ID="3" Type="XK" Trace="survivor"><TableKeyField FieldID="A"><Future Value="keep"/></TableKeyField></TableKey></Table></System>`,
  );
  const { document: copied, table: clone } = copyTable(doc, tableIdentity(doc.tables[0]!));
  const replace = (table: ModelDocument['tables'][number]) => ({
    ...table,
    keys: [...table.keys.filter((key) => key.id !== '2'), { id: '4', type: 'SK', fields: [] }],
  });
  for (const [input, target] of [
    [doc, doc.tables[0]!],
    [copied, clone],
  ] as const) {
    const changed = saveTable(input, tableIdentity(target), replace(target));
    const node = exportNativeDefinitionTree(changed).children.find(
      (child) => child.name === 'Table' && child.attributes.ID === target.id,
    )!;
    const keys = node.children.filter((child) => child.name === 'TableKey');
    expect(keys.map((key) => key.attributes.ID)).toEqual(['1', '3', '4']);
    expect(keys.map((key) => key.attributes.Trace)).toEqual(['first', 'survivor', undefined]);
    expect(keys[1]!.children[0]!.children[0]!.attributes.Value).toBe('keep');
    const roundtrip = imported(exportNativeDefinitionsXml(changed));
    const restored = roundtrip.tables.find((item) => item.id === target.id)!;
    expect(restored.keys.map((key) => key.id)).toEqual(['1', '3', '4']);
    expect(restored.keys[1]!.attributes?.Trace).toBe('survivor');
    expect(restored.keys[2]!.attributes?.Trace).toBeUndefined();
  }
});

test('new key components do not inherit deleted component metadata', () => {
  const doc = imported(
    `<System Name="Components"><Table ID="T" Name="T"><TableField ID="A"/><TableField ID="B"/><TableField ID="C"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="A" Trace="removed"/><TableKeyField FieldID="B" Trace="survivor"/></TableKey></Table></System>`,
  );
  const source = doc.tables[0]!;
  const changed = saveTable(doc, tableIdentity(source), {
    ...source,
    keys: [{ ...source.keys[0]!, fields: ['B', 'C'], components: undefined }],
  });
  const parts = exportNativeDefinitionTree(changed).children[0]!.children.find(
    (child) => child.name === 'TableKey',
  )!.children;
  expect(parts.map((part) => part.attributes.FieldID)).toEqual(['B', 'C']);
  expect(parts.map((part) => part.attributes.Trace)).toEqual(['survivor', undefined]);
  expect(imported(exportNativeDefinitionsXml(changed)).tables[0]!.keys[0]!.fields).toEqual([
    'B',
    'C',
  ]);
});

test('editing only the original does not change the copy template or its unknown descendants', () => {
  const doc = imported(
    `<System Name="Templates"><Table ID="T" Name="Original"><TableField ID="A" Name="A"><Future Value="keep"/></TableField><TableField ID="B" Name="B"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="B"/></TableKey></Table></System>`,
  );
  const { document: copied, table: clone } = copyTable(doc, tableIdentity(doc.tables[0]!));
  const source = copied.tables[0]!;
  const changed = saveTable(copied, tableIdentity(source), {
    ...source,
    fields: source.fields.filter((field) => field.id !== 'A'),
  });
  const nodes = exportNativeDefinitionTree(changed).children.filter(
    (child) => child.name === 'Table',
  );
  expect(
    nodes[0]!.children
      .filter((child) => child.name === 'TableField')
      .map((child) => child.attributes.ID),
  ).toEqual(['B']);
  const copiedField = nodes[1]!.children.find((child) => child.attributes.ID === 'A')!;
  expect(copiedField.children[0]!.attributes.Value).toBe('keep');
  expect(clone.fields.map((field) => field.id)).toEqual(['A', 'B']);
  const roundtrip = exportNativeDefinitionTree(imported(exportNativeDefinitionsXml(changed)));
  expect(
    roundtrip.children
      .filter((child) => child.name === 'Table')[1]!
      .children.find((child) => child.attributes.ID === 'A')!.children[0]!.attributes.Value,
  ).toBe('keep');
  expect(doc.sourceTree).toBe(changed.sourceTree);
});

test('removing a canonical relationship releases its native and diagram references before deletion or ID change', () => {
  const doc = imported(
    `<System Name="Relations"><Subsystem ID="S"><SubsystemTable TableID="A"/><SubsystemRelationship RelationshipID="R"/></Subsystem><Table ID="A" Name="A" SubsystemID="S"/><Table ID="B" Name="B"/><Relationship ID="R" Table1ID="A" Table2ID="B" Type="FAMILY" Extra="native"/></System>`,
  );
  const a = doc.tables[0]!;
  expect(() => deleteTable(doc, tableIdentity(a))).toThrow('関連');
  const released = { ...doc, relationships: [] };
  const savedTree = exportNativeDefinitionTree(released);
  expect(savedTree.children.filter((node) => node.name === 'Relationship')).toHaveLength(0);
  expect(
    savedTree.children
      .find((node) => node.name === 'Subsystem')
      ?.children.filter((node) => node.name === 'SubsystemRelationship'),
  ).toHaveLength(0);
  const removed = deleteTable(released, tableIdentity(a));
  expect(
    exportNativeDefinitionTree(removed)
      .children.filter((node) => node.name === 'Table')
      .map((node) => node.attributes.ID),
  ).toEqual(['B']);
  const renamed = saveTable(released, tableIdentity(a), { ...a, id: 'NEW' });
  const reimported = imported(exportNativeDefinitionsXml(renamed));
  expect(reimported.relationships).toHaveLength(0);
  expect(reimported.tables.map((table) => table.id)).toEqual(['NEW', 'B']);
});

test('duplicate native relationship IDs are retained by source identity and deleted individually', () => {
  const doc = imported(
    `<System Name="Duplicate"><Table ID="A" Name="A"/><Table ID="B" Name="B"/><Relationship ID="R" Table1ID="A" Table2ID="B" Trace="first"/><Relationship ID="R" Table1ID="B" Table2ID="A" Trace="second"/></System>`,
  );
  const changed = { ...doc, relationships: [doc.relationships[1]!] };
  const native = exportNativeDefinitionTree(changed).children.filter(
    (node) => node.name === 'Relationship',
  );
  expect(native).toHaveLength(1);
  expect(native[0]!.attributes).toMatchObject({ Table1ID: 'B', Trace: 'second' });
});
