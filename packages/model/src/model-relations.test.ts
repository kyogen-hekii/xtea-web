import { expect, test } from 'vitest';
import {
  addModelRelation,
  addRuntimeModelReference,
  classifyModelRelation,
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
