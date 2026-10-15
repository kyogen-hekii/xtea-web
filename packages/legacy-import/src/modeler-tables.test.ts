import { expect, test } from 'vitest';
import {
  copyTable,
  definitionHistory,
  recordDefinition,
  travelDefinition,
  createTable,
  deleteTable,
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

function importDoc(xml: string): ModelDocument {
  const { bundle, sources } = importLegacyFiles({
    name: 'table tests',
    files: [{ name: 'tables.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((entry) => [entry.document.id, entry.tree])),
  ).documents[0]!;
}
const xml = `<System Name="Tables"><TableType ID="MT" Name="Master"/><Subsystem ID="S" Name="Owner"><SubsystemTable TableID="A"/></Subsystem><Table ID="A" Name="Original" Alias="OLD" TableTypeID="MT" SubsystemID="S" SortKey="010" SynchFile="file.xead" Descriptions="one#EOL#two" Extra="survives"><TableField ID="1" Name="First" Mystery="f"/><TableKey ID="1" Type="PK" Mystery="k"><TableKeyField FieldID="1" SortKey="0010" Mystery="part"/></TableKey><Refer ToTable="A" WithKeyFields="1" Mystery="ref"/><Script Name="OnSave" Text="return true;" Future="script"/></Table></System>`;

test('RV-02 unchanged imported table confirmation preserves omitted attributes and redo', () => {
  const initial = importDoc(
    '<System Name="No-op"><Table ID="T" Name="Original" Future="keep"><Extension Value="unknown"/></Table></System>',
  );
  const table = initial.tables[0]!;
  expect(table.attributes).not.toHaveProperty('SubsystemID');
  expect(table.attributes).not.toHaveProperty('Descriptions');
  const changed = saveTable(initial, tableIdentity(table), { ...table, name: 'Changed' });
  let history = recordDefinition(definitionHistory(initial), changed);
  history = travelDefinition(history, 'undo');
  const prior = history;
  const confirmed = saveTable(
    history.present,
    tableIdentity(table),
    structuredClone(history.present.tables[0]!),
  );
  expect(confirmed).toBe(history.present);
  expect(confirmed).toEqual(initial);
  history = recordDefinition(history, confirmed);
  expect(history).toBe(prior);
  expect(travelDefinition(history, 'redo').present).toEqual(changed);
  expect(saveTable(initial, tableIdentity(table), structuredClone(table))).toBe(initial);
});

test('copy clones unknown metadata with fresh identities, rebinds self references and leaves original untouched', () => {
  const doc = importDoc(xml);
  const original = doc.tables[0]!;
  const { document: copied, table } = copyTable(doc, tableIdentity(original));
  expect(doc.tables).toHaveLength(1);
  expect(table).toMatchObject({
    id: 'A_COPY_1',
    group: 'S',
    attributes: { Extra: 'survives', SynchFile: 'file.xead' },
    fields: [{ attributes: { Mystery: 'f' } }],
    keys: [{ attributes: { Mystery: 'k' }, components: [{ attributes: { Mystery: 'part' } }] }],
    references: [{ target: 'A_COPY_1', attributes: { ToTable: 'A_COPY_1' } }],
  });
  expect(table.sourceNodeId).toBeUndefined();
  expect(table.scripts[0]!.id).not.toBe(original.scripts[0]!.id);
  const edited = saveTable(copied, tableIdentity(table), {
    ...table,
    name: 'Independent',
    scripts: [{ ...table.scripts[0]!, text: 'return false;' }],
  });
  expect(edited.tables[0]!.name).toBe('Original');
  const tree = exportNativeDefinitionTree(edited);
  const nodes = tree.children.filter((node) => node.name === 'Table');
  expect(nodes).toHaveLength(2);
  expect(nodes[0]!.attributes).toMatchObject({ ID: 'A', Name: 'Original', Extra: 'survives' });
  expect(nodes[1]!.attributes).toMatchObject({
    ID: 'A_COPY_1',
    Name: 'Independent',
    Extra: 'survives',
  });
  expect(nodes[1]!.children.find((node) => node.name === 'Refer')?.attributes.ToTable).toBe(
    'A_COPY_1',
  );
  expect(
    nodes[1]!.children.find((node) => node.name === 'TableKey')?.children[0]!.attributes,
  ).toMatchObject({ FieldID: '1', Mystery: 'part' });
  expect(nodes[1]!.children[0]!.id).not.toBe(nodes[0]!.children[0]!.id);
  expect(nodes[0]!.children.find((node) => node.name === 'Script')?.attributes.Text).toBe(
    'return true;',
  );
  expect(nodes[1]!.children.find((node) => node.name === 'Script')?.attributes).toMatchObject({
    Text: 'return false;',
    Future: 'script',
  });
  expect(doc.sourceTree).toBe(copied.sourceTree);
  const reimported = importDoc(exportNativeDefinitionsXml(edited));
  expect(reimported.tables.map((item) => item.name)).toEqual(['Original', 'Independent']);
  expect(reimported.tables[1]!.keys[0]!.fields).toEqual(['1']);
  expect(reimported.tables[1]!.references[0]!.target).toBe('A_COPY_1');
});

test('ID-less and duplicate imports stay separately addressable; unsafe mutation and deletion fail atomically', () => {
  const doc = importDoc(
    `<System Name="Duplicates"><Table ID="X" Name="one"/><Table ID="X" Name="two"/><Table Name="no ID"/></System>`,
  );
  expect(doc.tables.map((table) => table.id)).toEqual([
    'X',
    'X',
    `native:${doc.tables[2]!.sourceNodeId}`,
  ]);
  const second = doc.tables[1]!;
  const changed = saveTable(doc, tableIdentity(second), { ...second, name: 'changed' });
  expect(changed.tables.map((table) => table.name)).toEqual(['one', 'changed', 'no ID']);
  expect(() => deleteTable(doc, tableIdentity(second))).toThrow('曖昧');
  const repaired = saveTable(doc, tableIdentity(doc.tables[2]!), { ...doc.tables[2]!, id: 'Y' });
  const exported = exportNativeDefinitionTree(repaired);
  expect(
    exported.children.filter((node) => node.name === 'Table').map((node) => node.attributes.ID),
  ).toEqual(['X', 'X', 'Y']);
});

test('canonical IOTable, relationships, cross-subsystem membership and function owner block deletion/ID changes', () => {
  const doc = importDoc(
    `<System Name="Uses"><Subsystem ID="S"><SubsystemTable TableID="A"/></Subsystem><Subsystem ID="T"><SubsystemTable TableID="A"/></Subsystem><Table ID="A" Name="A" SubsystemID="S"/><Table ID="B" Name="B"/><Relationship ID="R" Table1ID="A" Table2ID="B"/><Function ID="F" Name="uses"><IOTable ID="1" TableID="A"/></Function></System>`,
  );
  const table = doc.tables[0]!;
  expect(() => deleteTable(doc, tableIdentity(table))).toThrow('参照');
  expect(() => saveTable(doc, tableIdentity(table), { ...table, id: 'NEW' })).toThrow('参照');
  expect(() => deleteTable(doc, tableIdentity(doc.tables[1]!))).toThrow('関連');
  const standalone = importDoc('<System Name="Safe"><Table ID="Z" Name="Independent"/></System>');
  expect(deleteTable(standalone, tableIdentity(standalone.tables[0]!)).tables).toHaveLength(0);
});

test('Web-created tables export and reimport without requiring data or a native template', () => {
  const doc = importDoc('<System Name="Blank"/>');
  const { document, table } = createTable(doc);
  const renamed = saveTable(document, tableIdentity(table), { ...table, id: 'NEW', name: 'New' });
  const native = exportNativeDefinitionTree(renamed);
  expect(native.children.find((node) => node.name === 'Table')?.attributes.ID).toBe('NEW');
  expect(
    native.children
      .find((node) => node.name === 'Table')
      ?.children.some((node) => node.name === 'TableKey'),
  ).toBe(true);
  expect(
    native.children
      .find((node) => node.name === 'Table')
      ?.children.find((node) => node.name === 'TableField')?.attributes.NotNull,
  ).toBe('true');
  expect(importDoc(exportNativeDefinitionsXml(renamed)).tables[0]!.fields[0]!.nullable).toBe(false);
  const original = importDoc(
    '<System Name="Editable"><Table ID="OLD" Name="Safe"><TableField ID="1" Name="Code"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="1"/></TableKey></Table></System>',
  );
  const safe = saveTable(original, tableIdentity(original.tables[0]!), {
    ...original.tables[0]!,
    id: 'RENAMED',
  });
  expect(
    exportNativeDefinitionTree(safe).children.find((node) => node.name === 'Table')?.attributes.ID,
  ).toBe('RENAMED');
  const removed = deleteTable(original, tableIdentity(original.tables[0]!));
  expect(
    exportNativeDefinitionTree(removed).children.filter((node) => node.name === 'Table'),
  ).toHaveLength(0);
});
