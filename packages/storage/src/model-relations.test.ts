import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  addModelRelation,
  modelRelationDiagnostics,
  removeModelRelation,
  updateModelRelation,
  newDocument,
  newField,
  newTable,
} from '@xtea/model';
import { exportNativeDefinitionsXml, exportNativeDefinitionTree } from '@xtea/legacy-import';
import { ProjectStore, StorageError } from './index';

test('design-only relation round trips through draft storage without applying business DB', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-relations-'));
  const store = new ProjectStore(root);
  // Only the real import boundary may establish an inconsistent legacy baseline.
  const xml = `<System Name="Relations"><DataType ID="D1" Name="Shared" BasicType="String" Length="10"/><Table ID="A" Name="A"><TableField ID="K" Name="Key" DataTypeID="D1"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="K"/></TableKey></Table><Table ID="B" Name="B"><TableField ID="K" Name="Key" DataTypeID="D1"/><TableKey ID="1" Type="FK"><TableKeyField FieldID="K"/></TableKey></Table><Relationship ID="legacy" Type="UNKNOWN" Table1ID="A" Table2ID="B" ExistWhen1="x" Extra="keep"/></System>`;
  const project = store.importLegacy({
    name: '関連',
    files: [{ name: 'relations.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  const doc = store.application(project.id).definition.documents[0]!;
  const next = addModelRelation(doc, 'A', '1', 'B', '1', 'R');
  store.saveApplication(project.id, 0, { formatVersion: 2, documents: [next], mappings: [] });
  const reloaded = new ProjectStore(root).application(project.id);
  expect(reloaded.activeDocument).toBeFalsy();
  expect(reloaded.definition.documents[0]!.relationships).toEqual(next.relationships);
  expect(reloaded.definition.documents[0]!.tables).toEqual(next.tables);
});

test('all types persist normalized endpoints; API rejects changed semantics/stale mappings atomically and supports removal', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-relations-all-'));
  const store = new ProjectStore(root);
  const project = store.create({ name: 'All relationship semantics' });
  let doc = newDocument('design', 'D', 'Design only');
  doc.domains = {
    format: 1,
    entries: ['A', 'B'].map((id) => ({
      id,
      name: id,
      type: 'VARCHAR',
      size: 10,
      scale: 0,
      sqlExpression: '',
      attributes: {},
    })),
  };
  const parent = newTable('P', 'Reference source');
  parent.fields = [
    { ...newField('ONE', 'different name'), domainId: 'A', size: 10, nullable: false },
  ];
  parent.keys = [{ id: 'p', type: 'PK', fields: ['ONE'] }];
  const child = newTable('C', 'Child');
  child.fields = [
    { ...newField('TWO', 'distinct'), domainId: 'A', size: 10 },
    { ...newField('PART', 'part'), domainId: 'B', size: 10 },
  ];
  child.keys = [
    { id: 'f', type: 'PK', fields: ['PART', 'TWO'] },
    { id: 's', type: 'SK', fields: ['TWO'] },
    { id: 'r', type: 'FK', fields: ['TWO'] },
  ];
  doc.tables = [parent, child];
  for (const [key, id] of [
    ['f', 'F'],
    ['s', 'S'],
    ['r', 'R'],
  ] as const)
    doc = addModelRelation(doc, 'C', key, 'P', 'p', id);
  const first = store.saveApplication(project.id, 0, {
    formatVersion: 2,
    documents: [doc],
    mappings: [],
  });
  const loaded = new ProjectStore(root).application(project.id);
  expect(loaded.activeDocument).toBeFalsy();
  expect(loaded.definition.documents[0]!.relationships).toEqual(doc.relationships);
  expect(doc.relationships.map((relation) => relation.type)).toEqual([
    'FAMILY',
    'SUBTYPE',
    'REFFER',
  ]);
  const invalid = structuredClone(doc);
  invalid.relationships[0]!.mapping!.pairs[0]!.to = 'PART';
  expect(() =>
    store.saveApplication(project.id, first.revision, {
      ...first.definition,
      documents: [invalid],
    }),
  ).toThrow('項目対応');
  invalid.relationships = structuredClone(doc.relationships);
  invalid.relationships[2]!.type = 'SUBTYPE';
  expect(() =>
    store.saveApplication(project.id, first.revision, {
      ...first.definition,
      documents: [invalid],
    }),
  ).toThrow('関連種別・方向');
  expect(store.application(project.id).revision).toBe(first.revision);
  expect(store.application(project.id).definition.documents[0]!.relationships).toEqual(
    doc.relationships,
  );
  const removed = removeModelRelation(doc, doc.relationships[0]!);
  const edited = updateModelRelation(removed, removed.relationships[0]!, 'C', 'f', 'P', 'p');
  const saved = store.saveApplication(project.id, first.revision, {
    ...first.definition,
    documents: [edited],
  });
  expect(saved.definition.documents[0]!.relationships.map((relation) => relation.type)).toEqual([
    'FAMILY',
    'REFFER',
  ]);
  expect(
    saved.definition.documents[0]!.relationships.map((relation) =>
      modelRelationDiagnostics(saved.definition.documents[0]!, relation),
    ),
  ).toEqual([[], []]);
});

function equalKeyDocument() {
  const doc = newDocument('design', 'RV', 'Save boundary');
  doc.domains = {
    format: 1,
    entries: [
      {
        id: 'D',
        name: 'Shared',
        type: 'VARCHAR',
        size: 10,
        scale: 0,
        sqlExpression: '',
        attributes: {},
      },
    ],
  };
  doc.tables = ['A', 'B'].map((id) => ({
    ...newTable(id, id),
    fields: [{ ...newField('K', 'Key'), domainId: 'D', size: 10 }],
    keys: [{ id: '1', type: 'PK', fields: ['K'] }],
  }));
  return doc;
}

for (const sourceNodeId of [undefined, 'forged-native-owner']) {
  test(`M10-RV-01: initial normal PUT rejects unmapped wrong type, provenance=${sourceNodeId ?? 'none'}`, () => {
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-rv01-')));
    const project = store.create({ name: 'Initial normal PUT' });
    const before = store.application(project.id);
    const doc = equalKeyDocument();
    doc.relationships = [
      {
        id: 'R',
        sourceNodeId,
        from: 'A',
        to: 'B',
        type: 'FAMILY',
        attributes: { TableKey1ID: '1', TableKey2ID: '1' },
      },
    ];
    expect(() =>
      store.saveApplication(project.id, before.revision, {
        ...before.definition,
        documents: [...before.definition.documents, doc],
      }),
    ).toThrow(StorageError);
    expect(store.application(project.id)).toEqual(before);
    // Even a correctly classified relationship may not claim invented native provenance.
    if (sourceNodeId) {
      doc.relationships[0]!.type = 'SUBTYPE';
      expect(() =>
        store.saveApplication(project.id, before.revision, {
          ...before.definition,
          documents: [...before.definition.documents, doc],
        }),
      ).toThrow('関連識別情報');
      expect(store.application(project.id)).toEqual(before);
    } else {
      doc.relationships[0]!.type = 'SUBTYPE';
      const saved = store.saveApplication(project.id, before.revision, {
        ...before.definition,
        documents: [...before.definition.documents, doc],
      });
      expect(saved.revision).toBe(before.revision + 1);
      expect(saved.definition.documents.at(-1)!.relationships[0]!.mapping).toBeUndefined();
    }
  });
}

const nativeRelationship = `<System Name="Native owner"><DataType ID="D" Name="Shared" BasicType="String" Length="10"/><Table ID="A" Name="A"><TableField ID="X" Name="X" DataTypeID="D"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="X"/></TableKey></Table><Table ID="B" Name="B"><TableField ID="Y" Name="Y" DataTypeID="D"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="Y"/></TableKey><TableKey ID="2" Type="SK"><TableKeyField FieldID="Y"/></TableKey></Table><Relationship ID="R" Type="SUBTYPE" Table1ID="A" Table2ID="B" TableKey1ID="1" TableKey2ID="1" Extra="keep"><Unknown Value="retained"/></Relationship></System>`;

test('M10-RV-03: native-derived Web JSON transfers to a fresh project, reloads and exports losslessly', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-rv03-transfer-'));
  const store = new ProjectStore(root);
  const source = store.importLegacy({
    name: 'JSON source',
    files: [{ name: 'native.xead', base64: Buffer.from(nativeRelationship).toString('base64') }],
  });
  const exported = store.application(source.id).definition;
  const destination = store.create({ name: 'JSON destination' });
  const before = store.application(destination.id);
  // ApplicationStudio exports/imports canonical JSON, then saves it with the ordinary PUT.
  const transferred = JSON.parse(JSON.stringify(exported));
  const saved = store.saveApplication(destination.id, before.revision, transferred);
  expect(saved.revision).toBe(before.revision + 1);
  const reloaded = new ProjectStore(root).application(destination.id);
  expect(reloaded).toEqual(saved);
  expect(reloaded.activeDocument).toBeNull();
  const original = exported.documents[0]!;
  const document = reloaded.definition.documents[0]!;
  expect(document.relationships).toEqual(original.relationships);
  expect(document.sourceTree).toBe(original.sourceTree);
  expect(exportNativeDefinitionsXml(document)).toBe(exportNativeDefinitionsXml(original));
  const relation = exportNativeDefinitionTree(document).children.find(
    (node) => node.name === 'Relationship',
  )!;
  expect(relation.attributes).toMatchObject({ Type: 'SUBTYPE', Extra: 'keep' });
  expect(relation.children[0]!.attributes.Value).toBe('retained');
  expect(store.application(source.id).definition).toEqual(exported);
});

test('M10-RV-03: transferred provenance cannot exempt wrong types, missing owners or duplicate owners', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-rv03-reject-')));
  const source = store.importLegacy({
    name: 'JSON source with real tree',
    files: [{ name: 'native.xead', base64: Buffer.from(nativeRelationship).toString('base64') }],
  });
  const exported = store.application(source.id).definition;
  const destination = store.create({ name: 'JSON rejection destination' });
  const before = store.application(destination.id);
  for (const variant of ['wrong type', 'missing owner', 'duplicate owner']) {
    const candidate = structuredClone(exported);
    const doc = candidate.documents[0]!;
    if (variant === 'wrong type') doc.relationships[0]!.type = 'FAMILY';
    if (variant === 'missing owner') doc.relationships[0]!.sourceNodeId = 'forged-owner';
    if (variant === 'duplicate owner') {
      const copy = { ...structuredClone(doc.relationships[0]!), id: 'COPY' };
      copy.attributes.TableKey2ID = '2';
      doc.relationships.push(copy);
    }
    expect(() => store.saveApplication(destination.id, before.revision, candidate)).toThrow(
      StorageError,
    );
    expect(new ProjectStore(store.root).application(destination.id)).toEqual(before);
  }
  // Canonical endpoint edits may legitimately differ from the retained original XML.
  const doc = exported.documents[0]!;
  const edited = updateModelRelation(doc, doc.relationships[0]!, 'A', '1', 'B', '2');
  const saved = store.saveApplication(destination.id, before.revision, {
    ...exported,
    documents: [edited],
  });
  expect(saved.definition.documents[0]!.sourceTree).toBe(doc.sourceTree);
  expect(
    exportNativeDefinitionTree(saved.definition.documents[0]!).children.find(
      (node) => node.name === 'Relationship',
    )!.attributes,
  ).toMatchObject({ TableKey2ID: '2', Extra: 'keep' });
});

test.each(['1', '2'])(
  'M10-RV-02: duplicate native owner with another business ID/key %s rejects atomically; original remains editable/exportable',
  (targetKey) => {
    const root = mkdtempSync(join(tmpdir(), 'xtea-rv02-'));
    const store = new ProjectStore(root);
    const project = store.importLegacy({
      name: 'Actual import',
      files: [{ name: 'owner.xead', base64: Buffer.from(nativeRelationship).toString('base64') }],
    });
    const initial = store.application(project.id);
    const baseline = store.saveApplication(project.id, initial.revision, initial.definition);
    const before = store.application(project.id);
    const doc = before.definition.documents[0]!;
    const originalXml = exportNativeDefinitionsXml(doc);
    const duplicate = structuredClone(before.definition);
    const copy = { ...structuredClone(doc.relationships[0]!), id: 'COPY' };
    copy.attributes.TableKey2ID = targetKey;
    duplicate.documents[0]!.relationships.push(copy);
    expect(() => store.saveApplication(project.id, baseline.revision, duplicate)).toThrow(
      '識別情報',
    );
    const after = new ProjectStore(root).application(project.id);
    expect(after).toEqual(before);
    expect(exportNativeDefinitionsXml(after.definition.documents[0]!)).toBe(originalXml);
    const edited = updateModelRelation(doc, doc.relationships[0]!, 'A', '1', 'B', '2');
    const saved = store.saveApplication(project.id, before.revision, {
      ...before.definition,
      documents: [edited],
    });
    expect(saved.definition.documents[0]!.relationships).toHaveLength(1);
    expect(saved.definition.documents[0]!.relationships[0]!.sourceNodeId).toBe(
      doc.relationships[0]!.sourceNodeId,
    );
    const native = exportNativeDefinitionTree(saved.definition.documents[0]!).children.filter(
      (node) => node.name === 'Relationship',
    );
    expect(native).toHaveLength(1);
    expect(native[0]!.attributes).toMatchObject({ ID: 'R', TableKey2ID: '2', Extra: 'keep' });
    expect(native[0]!.children[0]!.attributes.Value).toBe('retained');
  },
);

test('distinct imported owners with the same business ID remain preservable and individually removable', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-distinct-owners-')));
  const xml = nativeRelationship.replace(
    '</System>',
    '<Relationship ID="R" Type="SUBTYPE" Table1ID="A" Table2ID="B" TableKey1ID="1" TableKey2ID="2" Extra="second"/></System>',
  );
  const project = store.importLegacy({
    name: 'Duplicate business IDs',
    files: [{ name: 'distinct.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  const initial = store.application(project.id);
  const saved = store.saveApplication(project.id, initial.revision, initial.definition);
  const doc = saved.definition.documents[0]!;
  expect(doc.relationships[0]!.sourceNodeId).not.toBe(doc.relationships[1]!.sourceNodeId);
  const removed = removeModelRelation(doc, doc.relationships[0]!);
  const final = store.saveApplication(project.id, saved.revision, {
    ...saved.definition,
    documents: [removed],
  });
  expect(final.definition.documents[0]!.relationships).toEqual([doc.relationships[1]]);
  const native = exportNativeDefinitionTree(final.definition.documents[0]!).children.filter(
    (node) => node.name === 'Relationship',
  );
  expect(native).toHaveLength(1);
  expect(native[0]!.attributes.Extra).toBe('second');
});
