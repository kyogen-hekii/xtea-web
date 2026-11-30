import { expect, test } from 'vitest';
import { newDocument, newField, newTable, type ModelTable } from './application';
import { tableIdentity } from './modeler-tables';
import { previewExternalTable } from './modeler-external-sync';
import { functionDocumentReferences } from './system-content';

function fixture() {
  const document = newDocument('design', 'design', 'Destination');
  const table = newTable('PART', 'Local');
  table.fields = [
    { ...newField('ID', 'old'), sourceNodeId: 'local-1' },
    newField('EXTRA', 'Local-only'),
  ];
  table.keys = [
    { id: 'a', type: 'PK', fields: ['ID'] },
    { id: 'local', type: 'XK', fields: ['EXTRA'] },
  ];
  document.tables = [table];
  document.relationships.push({
    id: 'local-relation',
    from: 'PART',
    to: 'PART',
    type: 'REFFER',
    attributes: { TableKey1ID: 'a', TableKey2ID: 'a' },
  });
  const remote: ModelTable = {
    ...newTable('PART', 'Upstream'),
    fields: [
      { ...newField('ID', 'new'), sourceNodeId: 'foreign-1' },
      { ...newField('TEXT', 'Added'), sourceNodeId: 'foreign-2' },
    ],
    keys: [
      { id: 'a', type: 'PK', fields: ['ID'] },
      { id: 'other', type: 'XK', fields: ['TEXT'] },
    ],
  };
  return {
    document,
    table,
    source: {
      table: remote,
      domains: [],
      name: 'Source',
      sha256: '1'.repeat(64),
      path: 'shared/parts.xead',
      tableCount: 1,
    },
  };
}

test('external sync tracks source content, keeps destination identities, additions, keys and relationships', () => {
  const { document, table, source } = fixture();
  const preview = previewExternalTable(document, tableIdentity(table), source);
  expect(preview).toMatchObject({
    changedSource: true,
    addedFields: ['TEXT'],
    updatedFields: ['ID'],
    retainedFields: ['EXTRA'],
    addedKeys: ['other'],
  });
  expect(preview.document.relationships).toEqual(document.relationships);
  const result = preview.document.tables[0]!;
  expect(result.name).toBe('Local');
  expect(result.fields[0]).toMatchObject({ name: 'new', sourceNodeId: 'local-1' });
  expect(result.fields[2]).not.toHaveProperty('sourceNodeId');
  expect(result.keys.map((key) => key.id)).toEqual(['a', 'local', 'other']);
  const again = previewExternalTable(preview.document, tableIdentity(result), source);
  expect(again).toMatchObject({ changedSource: false, updatedFields: [], addedFields: [] });
  expect(
    previewExternalTable(again.document, tableIdentity(result), {
      ...source,
      sha256: '2'.repeat(64),
    }).changedSource,
  ).toBe(true);
});

test('refuses ambiguous IDs, incompatible domains and conflicting primary keys without editing anything', () => {
  const { document, table, source } = fixture();
  const before = structuredClone(document);
  const copy = structuredClone(source);
  copy.table.fields.push(copy.table.fields[0]!);
  expect(() => previewExternalTable(document, tableIdentity(table), copy)).toThrow(/重複/);
  copy.table.fields.pop();
  copy.table.fields[0]!.domainId = '01';
  expect(() => previewExternalTable(document, tableIdentity(table), copy)).toThrow(
    /データタイプ 01/,
  );
  delete copy.table.fields[0]!.domainId;
  copy.table.keys[0]!.fields = ['TEXT'];
  expect(() => previewExternalTable(document, tableIdentity(table), copy)).toThrow(/競合/);
  expect(document).toEqual(before);
});

test('replaces and deletes tracked keys and fields but refuses a simultaneous local change', () => {
  const { document, source } = fixture();
  source.table.fields.push(newField('SPARE', 'Spare upstream field'));
  const identity = tableIdentity(document.tables[0]!);
  const saved = previewExternalTable(document, identity, source).document;
  const next = structuredClone(source);
  next.sha256 = '2'.repeat(64);
  next.table.keys[1]!.fields = ['SPARE'];
  next.table.fields = next.table.fields.filter(({ id }) => id !== 'TEXT');
  const updated = previewExternalTable(saved, identity, next);
  expect(updated).toMatchObject({ deletedFields: ['TEXT'], updatedKeys: ['other'] });
  expect(updated.document.tables[0]!.keys[2]!.fields).toEqual(['SPARE']);
  const locallyEdited = structuredClone(saved);
  locallyEdited.tables[0]!.fields.find(({ id }) => id === 'TEXT')!.name = 'Local note';
  expect(() => previewExternalTable(locallyEdited, identity, next)).toThrow(/TEXT/);
  next.table.keys.pop();
  expect(previewExternalTable(updated.document, identity, next).deletedKeys).toEqual(['other']);
});

test('function document path templates substitute literal IDs and names without recursive expansion', () => {
  expect(
    functionDocumentReferences('<CURRENT>\\&ID&NAME.xlsx;docs/&NAME.pdf;;', 'F&NAME', '名称&ID'),
  ).toEqual(['<CURRENT>\\F&NAME名称&ID.xlsx', 'docs/名称&ID.pdf']);
});
