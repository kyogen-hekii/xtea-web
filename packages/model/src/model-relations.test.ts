import { expect, test } from 'vitest';
import type { XmlNode } from './legacy';
import {
  addModelRelation,
  addRuntimeModelReference,
  classifyModelRelation,
  updateModelRelation,
  removeModelRelation,
  modelRelationDiagnostics,
  modelRelationTerminals,
  modelRelationEndpointLabel,
  modelRelationWriteProblems,
  keyCompositionBlock,
  newDocument,
  newField,
  newTable,
  type ModelDocument,
  type ModelTable,
} from './index';

function fixture(): ModelDocument {
  const doc = newDocument('design', 'D', '設計');
  doc.domains = {
    format: 1,
    entries: ['A', 'B', 'C'].map((id) => ({
      id,
      name: id,
      type: 'VARCHAR',
      size: 10,
      scale: 0,
      sqlExpression: '',
      attributes: {},
    })),
  };
  const table = (id: string, fields: [string, string][], type: string): ModelTable => {
    const item = newTable(id, id);
    item.fields = fields.map(([field, domainId]) => ({ ...newField(field, field), domainId }));
    item.keys = [{ id: '1', type, fields: fields.map(([field]) => field) }];
    return item;
  };
  doc.tables = [
    table(
      'P',
      [
        ['A1', 'A'],
        ['B1', 'B'],
      ],
      'SK',
    ),
    table(
      'C',
      [
        ['B2', 'B'],
        ['A2', 'A'],
      ],
      'PK',
    ),
  ];
  return doc;
}
const classify = (doc: ModelDocument) => classifyModelRelation(doc, 'P', '1', 'C', '1');
test('domain identity maps reordered, renamed fields; subtype, family and reference', () => {
  const doc = fixture();
  expect(classify(doc)).toMatchObject({
    type: 'SUBTYPE',
    pairs: [
      { from: 'A1', to: 'A2', domainId: 'A' },
      { from: 'B1', to: 'B2', domainId: 'B' },
    ],
  });
  doc.tables[0]!.name = 'renamed';
  doc.tables[1]!.fields[0]!.name = 'renamed';
  expect(classify(doc).type).toBe('SUBTYPE');
  doc.tables[1]!.fields.push({ ...newField('C2', 'C2'), domainId: 'C' });
  doc.tables[1]!.keys[0]!.fields.push('C2');
  expect(classify(doc).type).toBe('FAMILY');
  doc.tables[1]!.keys[0]!.type = 'FK';
  expect(classify(doc).type).toBeUndefined();
  doc.tables[1]!.keys[0]!.fields.pop();
  expect(classify(doc).type).toBe('REFFER');
});
test('mismatch, XK, missing endpoints, duplicate key fields and domain ambiguity reject without mutation', () => {
  const doc = fixture();
  expect(classifyModelRelation(doc, 'P', '1', 'P', '1').diagnostics).toBeTruthy();
  expect(classifyModelRelation(doc, 'P', '1', 'X', '1').type).toBeUndefined();
  doc.tables.push({ ...doc.tables[1]! });
  expect(classify(doc).type).toBeUndefined();
  doc.tables.pop();
  doc.tables[1]!.keys.push({ ...doc.tables[1]!.keys[0]! });
  expect(classify(doc).type).toBeUndefined();
  doc.tables[1]!.keys.pop();
  expect(classifyModelRelation(doc, 'P', 'none', 'C', '1').type).toBeUndefined();
  doc.tables[1]!.fields[1]!.domainId = 'C';
  expect(classify(doc).type).toBeUndefined();
  doc.tables[1]!.fields[0]!.domainId = 'A';
  expect(classify(doc).type).toBeUndefined();
  doc.tables[1]!.fields[0]!.domainId = 'B';
  doc.tables[1]!.fields[1]!.domainId = undefined;
  expect(classify(doc).type).toBeUndefined();
  doc.tables[1]!.fields[1]!.domainId = 'A';
  doc.tables[1]!.keys[0]!.fields = ['A2', 'A2'];
  expect(classify(doc).type).toBeUndefined();
  doc.tables[1]!.keys[0]!.type = 'XK';
  expect(classify(doc).type).toBeUndefined();
  doc.tables[1]!.keys[0]!.type = 'PK';
  doc.tables[1]!.keys[0]!.fields = ['B2', 'A2'];
  doc.domains!.entries.push({ ...doc.domains!.entries[0]! });
  expect(classify(doc).type).toBeUndefined();
});
test('runtime PK connection still creates actual reference fields without a fabricated design relationship', () => {
  const doc = newDocument('runtime', 'runtime', '実行定義');
  const parent = newTable('P', '親');
  parent.fields = [{ ...newField('ID', '識別子'), nullable: false }];
  parent.keys = [{ type: 'PK', fields: ['ID'], id: '1' }];
  const child = newTable('C', '子');
  child.fields = [{ ...newField('ID', '識別子'), nullable: false }];
  child.keys = [{ type: 'PK', fields: ['ID'], id: '1' }];
  doc.tables = [parent, child];
  const next = addRuntimeModelReference(doc, 'P', 'C', 'ref');
  expect(next.relationships).toBe(doc.relationships);
  expect(next.tables[0]).toBe(parent);
  expect(next.tables[1]!.fields[1]).toMatchObject({
    id: 'P_ID',
    name: '親・識別子',
    nullable: true,
  });
  expect(next.tables[1]!.references).toEqual([
    {
      id: 'ref',
      target: 'P',
      alias: '',
      fields: ['P_ID'],
      targetFields: ['ID'],
      displayFields: [],
      enforce: true,
      attributes: {},
    },
  ]);
  expect(doc.tables[1]!.references).toEqual([]);
  expect(() => addRuntimeModelReference(doc, 'P', 'P', 'ref')).toThrow();
  expect(() => addRuntimeModelReference(doc, 'missing', 'C', 'ref')).toThrow();
  expect(() => addRuntimeModelReference(next, 'P', 'C', 'another')).toThrow('同名の項目');
});

test('explicit endpoints avoid arbitrary candidate; persisted mapping and old attributes survive', () => {
  const doc = fixture();
  doc.tables[1]!.keys.push({ id: '2', type: 'FK', fields: ['B2', 'A2'] });
  doc.relationships.push({
    id: 'old',
    from: 'P',
    to: 'C',
    type: 'OTHER',
    attributes: { ExistWhen1: 'condition', Unknown: 'value' },
  });
  const next = addModelRelation(doc, 'P', '1', 'C', '2', 'new');
  expect(next.relationships[0]).toBe(doc.relationships[0]);
  expect(next.relationships[1]).toMatchObject({
    type: 'REFFER',
    attributes: { TableKey1ID: '1', TableKey2ID: '2' },
    mapping: {
      format: 1,
      pairs: [
        { from: 'A1', to: 'A2', domainId: 'A' },
        { from: 'B1', to: 'B2', domainId: 'B' },
      ],
    },
  });
  expect(next.tables).toBe(doc.tables);
  expect(() => addModelRelation(next, 'P', '1', 'C', '2', 'another')).toThrow();
});

test('reverse/permuted drags normalize FAMILY and REFFER endpoints without relying on names', () => {
  const doc = fixture();
  expect(classifyModelRelation(doc, 'C', '1', 'P', '1').type).toBe('SUBTYPE');
  doc.tables[1]!.fields.push({ ...newField('EXTRA', 'unrelated name'), domainId: 'C' });
  doc.tables[1]!.keys[0]!.fields.unshift('EXTRA');
  const family = addModelRelation(doc, 'C', '1', 'P', '1', 'F').relationships[0]!;
  expect(family).toMatchObject({
    type: 'FAMILY',
    from: 'P',
    to: 'C',
    attributes: { TableKey1ID: '1', TableKey2ID: '1' },
  });
  expect(family.mapping!.pairs).toEqual(classify(doc).pairs);
  expect(modelRelationDiagnostics({ ...doc, relationships: [family] }, family)).toEqual([]);
  doc.tables[1]!.keys[0]!.fields.shift();
  doc.tables[1]!.keys[0]!.type = 'FK';
  const reverse = addModelRelation(doc, 'C', '1', 'P', '1', 'R');
  expect(reverse.relationships[0]).toMatchObject({
    type: 'REFFER',
    from: 'P',
    to: 'C',
    mapping: {
      pairs: [
        { from: 'A1', to: 'A2', domainId: 'A' },
        { from: 'B1', to: 'B2', domainId: 'B' },
      ],
    },
  });
  expect(() => addModelRelation(reverse, 'C', '1', 'P', '1', 'duplicate')).toThrow('既に存在');
  doc.tables[0]!.keys[0]!.type = 'FK';
  const before = structuredClone(doc);
  expect(() => addModelRelation(doc, 'C', '1', 'P', '1', 'bad')).toThrow();
  expect(doc).toEqual(before);
});

test('explicit edits preserve source identity, native conditions and unknown attrs; stale edits and removals reject', () => {
  let doc = addModelRelation(fixture(), 'P', '1', 'C', '1', 'R');
  const relation = doc.relationships[0]!;
  relation.sourceNodeId = 'native-owner';
  relation.attributes = {
    ...relation.attributes,
    Extra: 'keep',
    ExistWhen1: 'one',
    ExistWhen2: 'two',
  };
  doc.tables[1]!.keys.push({ id: '2', type: 'FK', fields: ['A2', 'B2'] });
  const edited = updateModelRelation(doc, relation, 'C', '2', 'P', '1');
  expect(edited.relationships[0]).toMatchObject({
    sourceNodeId: 'native-owner',
    type: 'REFFER',
    from: 'P',
    to: 'C',
    attributes: {
      Extra: 'keep',
      ExistWhen1: 'one',
      ExistWhen2: 'two',
      TableKey1ID: '1',
      TableKey2ID: '2',
    },
  });
  expect(() => updateModelRelation(edited, relation, 'P', '1', 'C', '1')).toThrow('変更済み');
  expect(() => removeModelRelation(edited, relation)).toThrow('変更済み');
  expect(keyCompositionBlock(edited.relationships, 'C', edited.tables[1]!.keys[1]!)).toBeTruthy();
  doc = removeModelRelation(edited, edited.relationships[0]!);
  expect(doc.relationships).toEqual([]);
  expect(doc.tables).toBe(edited.tables);
  expect(keyCompositionBlock(doc.relationships, 'C', doc.tables[1]!.keys[1]!)).toBeUndefined();
});

test('existing inconsistent definitions are diagnosed, never normalized; mapping validation is order-independent', () => {
  const doc = addModelRelation(fixture(), 'P', '1', 'C', '1', 'R');
  const relation = doc.relationships[0]!;
  relation.mapping!.pairs.reverse();
  doc.tables[0]!.keys[0]!.fields.reverse();
  expect(modelRelationDiagnostics(doc, relation)).toEqual([]);
  const invalid = structuredClone(doc);
  invalid.relationships[0]!.mapping!.pairs[0]!.to = 'missing';
  const snapshot = structuredClone(invalid);
  expect(modelRelationWriteProblems(doc, invalid).join()).toContain('項目対応');
  expect(modelRelationTerminals(invalid, invalid.relationships[0]!).target.cardinality).toBe('?');
  expect(invalid).toEqual(snapshot);
  invalid.relationships[0]!.type = 'FAMILY';
  expect(modelRelationDiagnostics(invalid, invalid.relationships[0]!).join()).toContain(
    '関連種別・方向',
  );
  expect(modelRelationWriteProblems(invalid, { ...invalid, name: 'unrelated metadata' })).toEqual(
    [],
  );
  invalid.tables[1]!.fields.push({ ...newField('ORPHAN', 'orphan'), domainId: 'missing-domain' });
  invalid.tables[1]!.keys[0]!.fields.push('ORPHAN');
  expect(classify(invalid).type).toBeUndefined();
});

test('semantic terminals follow native endpoints, opposite key nullability and conditional existence', () => {
  const doc = addModelRelation(fixture(), 'P', '1', 'C', '1', 'R');
  const relation = doc.relationships[0]!;
  for (const table of doc.tables) for (const field of table.fields) field.nullable = false;
  expect(modelRelationTerminals(doc, relation)).toEqual({
    source: { shape: 'one', cardinality: '1' },
    target: { shape: 'one', cardinality: '1' },
  });
  doc.tables[1]!.fields[0]!.nullable = true;
  expect(modelRelationTerminals(doc, relation).source.cardinality).toBe('0..1');
  expect(modelRelationTerminals(doc, relation).target.cardinality).toBe('1');
  relation.attributes.ExistWhen2 = 'condition';
  expect(modelRelationTerminals(doc, relation).target.cardinality).toBe('0..1');
  expect(modelRelationEndpointLabel(doc, relation, 'target')).toBe(
    'C [PK] #1 (B2, A2) ; condition',
  );
  doc.tables[1]!.keys[0]!.type = 'FK';
  relation.type = 'REFFER';
  expect(modelRelationTerminals(doc, relation).target).toEqual({
    shape: 'broken',
    cardinality: '多',
  });
  doc.tables[1]!.keys[0]!.type = 'PK';
  doc.tables[1]!.fields.push({ ...newField('C2', 'extra'), domainId: 'C' });
  doc.tables[1]!.keys[0]!.fields.push('C2');
  relation.type = 'FAMILY';
  expect(modelRelationTerminals(doc, relation).target).toEqual({
    shape: 'many',
    cardinality: '多',
  });
});

const invalidIdentities: [string, (doc: ModelDocument) => void][] = [
  [
    'missing domain',
    (doc) => {
      doc.tables[0]!.fields[0]!.domainId = undefined;
    },
  ],
  [
    'unknown domain',
    (doc) => {
      doc.tables[1]!.fields[0]!.domainId = 'absent';
    },
  ],
  [
    'duplicate domain dictionary',
    (doc) => {
      doc.domains!.entries.push({ ...doc.domains!.entries[0]! });
    },
  ],
  [
    'duplicate key domain',
    (doc) => {
      doc.tables[1]!.fields[0]!.domainId = 'A';
    },
  ],
  [
    'duplicate field identity',
    (doc) => {
      doc.tables[0]!.fields.push({ ...doc.tables[0]!.fields[0]! });
    },
  ],
  [
    'missing key field',
    (doc) => {
      doc.tables[0]!.keys[0]!.fields.push('absent');
    },
  ],
  [
    'duplicate key component',
    (doc) => {
      doc.tables[0]!.keys[0]!.fields.push('A1');
    },
  ],
  [
    'empty key',
    (doc) => {
      doc.tables[0]!.keys[0]!.fields = [];
    },
  ],
  [
    'missing table',
    (doc) => {
      doc.tables.pop();
    },
  ],
  [
    'duplicate table',
    (doc) => {
      doc.tables.push({ ...doc.tables[0]! });
    },
  ],
  [
    'missing key',
    (doc) => {
      doc.tables[0]!.keys = [];
    },
  ],
  [
    'duplicate key identity',
    (doc) => {
      doc.tables[0]!.keys.push({ ...doc.tables[0]!.keys[0]! });
    },
  ],
  [
    'XK',
    (doc) => {
      doc.tables[0]!.keys[0]!.type = 'XK';
    },
  ],
  [
    'nonmatching domain sets',
    (doc) => {
      doc.tables[0]!.fields[0]!.domainId = 'C';
    },
  ],
];
test.each(invalidIdentities)(
  '%s rejects creation without mutating any content',
  (_name, invalidate) => {
    const doc = fixture();
    invalidate(doc);
    const before = structuredClone(doc);
    expect(() => addModelRelation(doc, 'P', '1', 'C', '1', 'bad')).toThrow();
    expect(doc).toEqual(before);
  },
);

test('saved semantic defects cannot hide new endpoint changes; unmanaged metadata cannot disappear', () => {
  const doc = addModelRelation(fixture(), 'P', '1', 'C', '1', 'R');
  doc.relationships[0]!.attributes.Extra = 'keep';
  const invalid = structuredClone(doc);
  invalid.relationships[0]!.type = 'FAMILY';
  const unrelated = structuredClone(invalid);
  unrelated.relationships[0]!.attributes.ExistWhen1 = 'condition';
  expect(modelRelationWriteProblems(invalid, unrelated)).toEqual([]);
  const endpointChanged = structuredClone(invalid);
  endpointChanged.tables[1]!.fields[0]!.domainId = 'C';
  expect(modelRelationWriteProblems(invalid, endpointChanged).length).toBeGreaterThan(0);
  const removedMetadata = structuredClone(doc);
  delete removedMetadata.relationships[0]!.attributes.Extra;
  expect(modelRelationWriteProblems(doc, removedMetadata).join()).toContain('未知属性');
  doc.relationships[0]!.sourceNodeId = 'native-owner';
  const lostIdentity = structuredClone(doc);
  delete lostIdentity.relationships[0]!.sourceNodeId;
  expect(modelRelationWriteProblems(doc, lostIdentity).join()).toContain('関連識別情報');
});

test('M10-RV-01: missing mappings and claimed native provenance never exempt a new document', () => {
  const doc = addModelRelation(fixture(), 'P', '1', 'C', '1', 'R');
  delete doc.relationships[0]!.mapping;
  expect(modelRelationWriteProblems(undefined, doc)).toEqual([]);
  doc.relationships[0]!.type = 'FAMILY';
  expect(modelRelationWriteProblems(undefined, doc).join()).toContain('関連種別・方向');
  doc.relationships[0]!.type = 'SUBTYPE';
  doc.relationships[0]!.sourceNodeId = 'claimed-owner';
  expect(modelRelationWriteProblems(undefined, doc).join()).toContain('関連識別情報');
});

function transferFixture() {
  const doc = addModelRelation(fixture(), 'P', '1', 'C', '1', 'R');
  const node = (id: string, name: string, children: XmlNode[] = []): XmlNode => ({
    id,
    name,
    path: '',
    text: '',
    attributes: {},
    children,
  });
  const owner = node('native-owner', 'Relationship');
  owner.attributes = { ID: 'R', Type: 'SUBTYPE', Extra: 'keep' };
  doc.relationships[0]!.sourceNodeId = owner.id;
  doc.relationships[0]!.attributes.Extra = 'keep';
  doc.sourceTree = JSON.stringify(node('system', 'System', [owner]));
  return doc;
}

test('M10-RV-03: a real transferred owner is not a semantic baseline or an immutable business ID', () => {
  const doc = transferFixture();
  const before = structuredClone(doc);
  expect(modelRelationWriteProblems(undefined, doc)).toEqual([]);
  delete doc.relationships[0]!.mapping;
  expect(modelRelationWriteProblems(undefined, doc)).toEqual([]);
  doc.relationships[0]!.type = 'FAMILY';
  expect(modelRelationWriteProblems(undefined, doc).join()).toContain('関連種別・方向');
  doc.relationships[0]!.type = 'SUBTYPE';
  doc.relationships[0]!.id = 'Edited since XML import';
  expect(modelRelationWriteProblems(undefined, doc)).toEqual([]);
  doc.relationships[0]!.mapping = structuredClone(before.relationships[0]!.mapping!);
  doc.relationships[0]!.mapping.pairs[0]!.to = 'missing';
  expect(modelRelationWriteProblems(undefined, doc).join()).toContain('項目対応');
  doc.relationships[0]!.mapping = structuredClone(before.relationships[0]!.mapping!);
  doc.tables[0]!.fields[0]!.domainId = 'missing';
  expect(modelRelationWriteProblems(undefined, doc).join()).toContain('データタイプ');
  expect(modelRelationWriteProblems(undefined, before)).toEqual([]);
});

const invalidTransferOwners: [string, (root: XmlNode, doc: ModelDocument) => void][] = [
  [
    'missing owner',
    (root) => {
      root.children = [];
    },
  ],
  [
    'wrong kind',
    (root) => {
      root.children[0]!.name = 'Table';
    },
  ],
  [
    'non-System root',
    (root) => {
      root.name = 'Other';
    },
  ],
  [
    'nested owner',
    (root) => {
      root.children = [
        { ...root.children[0]!, id: 'wrapper', name: 'Other', children: root.children },
      ];
    },
  ],
  [
    'duplicate root owner',
    (root) => {
      root.children.push(structuredClone(root.children[0]!));
    },
  ],
  [
    'ID collision in another kind',
    (root) => {
      root.children.push({ ...structuredClone(root.children[0]!), name: 'Table' });
    },
  ],
  [
    'ID collision in a descendant',
    (root) => {
      root.children[0]!.children.push({ ...structuredClone(root.children[0]!), name: 'Other' });
    },
  ],
  [
    'malformed node',
    (root) => {
      root.children[0]!.children = null as unknown as XmlNode[];
    },
  ],
  [
    'deleted owner',
    (_root, doc) => {
      doc.deletedDefinitionSources = { format: 1, ownerIds: ['native-owner'] };
    },
  ],
];
test.each(invalidTransferOwners)('M10-RV-03: reject %s without mutation', (_name, invalidate) => {
  const doc = transferFixture();
  const root = JSON.parse(doc.sourceTree) as XmlNode;
  invalidate(root, doc);
  doc.sourceTree = JSON.stringify(root);
  const before = structuredClone(doc);
  expect(modelRelationWriteProblems(undefined, doc).join()).toContain('関連識別情報');
  expect(doc).toEqual(before);
});
test.each(['{', 'null', '[]', '{"name":"System","children":[null]}'])(
  'M10-RV-03: malformed transfer tree %s cannot establish an owner',
  (sourceTree) => {
    const doc = { ...transferFixture(), sourceTree };
    expect(modelRelationWriteProblems(undefined, doc).join()).toContain('関連識別情報');
  },
);

test('M10-RV-03: transfer cannot alias an owner or rebind provenance in an existing document', () => {
  const doc = transferFixture();
  const duplicate = structuredClone(doc);
  duplicate.relationships.push({ ...structuredClone(doc.relationships[0]!), id: 'COPY' });
  expect(modelRelationWriteProblems(undefined, duplicate).join()).toContain('識別情報が重複');
  const previous = { ...doc, relationships: [] };
  expect(modelRelationWriteProblems(previous, doc).join()).toContain('関連識別情報');
  const rebound = structuredClone(doc);
  const root = JSON.parse(rebound.sourceTree) as XmlNode;
  root.children[0]!.id = 'replacement-owner';
  rebound.sourceTree = JSON.stringify(root);
  rebound.relationships[0]!.sourceNodeId = 'replacement-owner';
  expect(modelRelationWriteProblems(doc, rebound).join()).toContain('関連識別情報');
});

test('M10-RV-02: diagnostics exclude only a uniquely resolved owner, never every duplicate alias', () => {
  const previous = addModelRelation(fixture(), 'P', '1', 'C', '1', 'R');
  previous.relationships[0]!.sourceNodeId = 'native-owner';
  expect(modelRelationDiagnostics(previous, structuredClone(previous.relationships[0]!))).toEqual(
    [],
  );
  const next = structuredClone(previous);
  next.relationships.push({ ...structuredClone(next.relationships[0]!), id: 'COPY' });
  const before = structuredClone(next);
  for (const relation of next.relationships) {
    const diagnostics = modelRelationDiagnostics(next, relation).join();
    expect(diagnostics).toContain('識別情報が重複');
    expect(diagnostics).toContain('既に存在');
  }
  expect(modelRelationWriteProblems(previous, next).join()).toContain('識別情報が重複');
  expect(next).toEqual(before);
});

test('explicit repair of reversed imported orientation swaps side-bound condition attributes', () => {
  const doc = fixture();
  doc.tables[1]!.fields.push({ ...newField('PART', 'Part'), domainId: 'C' });
  doc.tables[1]!.keys[0]!.fields.push('PART');
  const old = {
    id: 'R',
    from: 'C',
    to: 'P',
    type: 'FAMILY',
    attributes: {
      TableKey1ID: '1',
      TableKey2ID: '1',
      ExistWhen1: 'child',
      ExistWhen2: 'parent',
      Extra: 'keep',
    },
  };
  doc.relationships = [old];
  expect(modelRelationDiagnostics(doc, old).join()).toContain('方向');
  expect(
    updateModelRelation(doc, old, 'C', '1', 'P', '1').relationships[0]!.attributes,
  ).toMatchObject({ ExistWhen1: 'parent', ExistWhen2: 'child', Extra: 'keep' });
  expect(old.from).toBe('C');
});

test('duplicate imported IDs may be removed by stable source identity without deleting another owner', () => {
  const doc = fixture();
  doc.relationships = ['node1', 'node2'].map((sourceNodeId) => ({
    id: 'R',
    sourceNodeId,
    from: 'P',
    to: 'C',
    type: 'UNKNOWN',
    attributes: { Extra: sourceNodeId },
  }));
  doc.diagrams = [
    {
      id: 'S',
      name: 'S',
      attributes: {},
      nodes: [],
      relations: [
        { relationship: 'R', visible: true, sourceIndex: -1, targetIndex: -1, attributes: {} },
      ],
    },
  ];
  const next = removeModelRelation(doc, doc.relationships[0]!);
  expect(next.relationships).toEqual([doc.relationships[1]]);
  expect(next.diagrams).toBe(doc.diagrams);
  expect(removeModelRelation(next, next.relationships[0]!).diagrams[0]!.relations).toEqual([]);
});
