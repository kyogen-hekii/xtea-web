import { expect, test } from 'vitest';
import { newDocument, newField, newTable, type ModelTable } from './application';
import { tableIdentity } from './modeler-tables';
import { ExternalSyncConflict, previewExternalTable } from './modeler-external-sync';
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

test('merges local description and upstream name independently, but refuses overlapping names', () => {
  const { document, table, source } = fixture();
  const identity = tableIdentity(table);
  const tracked = previewExternalTable(document, identity, source).document;
  const local = tracked.tables[0]!.fields[0]!;
  local.description = 'Keep local notes';
  local.attributes.Descriptions = 'Keep local notes';
  const next = structuredClone(source);
  next.sha256 = '2'.repeat(64);
  next.table.fields[0]!.name = 'Remote renamed';
  const merged = previewExternalTable(tracked, identity, next).document.tables[0]!.fields[0]!;
  expect(merged).toMatchObject({
    name: 'Remote renamed',
    description: 'Keep local notes',
    attributes: { Descriptions: 'Keep local notes' },
  });
  local.name = 'Local renamed';
  expect(() => previewExternalTable(tracked, identity, next)).toThrow(ExternalSyncConflict);
});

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
  const retained = previewExternalTable(
    locallyEdited,
    identity,
    next,
    new Map([['field:TEXT', 'local']]),
  );
  expect(retained.retainedFields).toContain('TEXT');
  expect(retained.document.tables[0]!.fields.find(({ id }) => id === 'TEXT')?.name).toBe(
    'Local note',
  );
  expect(previewExternalTable(retained.document, identity, next).deletedFields).toEqual([]);
  next.table.keys.pop();
  expect(previewExternalTable(updated.document, identity, next).deletedKeys).toEqual(['other']);
});

test('review choices resolve overlapping edits and acknowledge upstream without discarding local values', () => {
  const { document, source } = fixture();
  const identity = tableIdentity(document.tables[0]!);
  const local = previewExternalTable(document, identity, source).document;
  local.tables[0]!.fields[0]!.name = 'Locally reviewed';
  const next = structuredClone(source);
  next.sha256 = '2'.repeat(64);
  next.table.fields[0]!.name = 'Upstream reviewed';
  expect(() => previewExternalTable(local, identity, next)).toThrow(ExternalSyncConflict);
  const keep = previewExternalTable(local, identity, next, new Map([['field:ID', 'local']]));
  expect(keep.document.tables[0]!.fields[0]!.name).toBe('Locally reviewed');
  expect(previewExternalTable(keep.document, identity, next).updatedFields).toEqual([]);
  const replace = previewExternalTable(local, identity, next, new Map([['field:ID', 'upstream']]));
  expect(replace.document.tables[0]!.fields[0]!.name).toBe('Upstream reviewed');
  expect(local.tables[0]!.fields[0]!.name).toBe('Locally reviewed');
});

test('tracked primary ID replacement preserves local endpoints and follows the new source ID', () => {
  const { document, source, table } = fixture();
  const id = tableIdentity(table);
  const first = previewExternalTable(document, id, source).document;
  source.table.keys[0]!.id = 'replacement';
  const next = previewExternalTable(first, id, source);
  expect(next.renamedPrimary).toEqual({ local: 'a', before: 'a', after: 'replacement' });
  expect(next.document.relationships).toEqual(document.relationships);
  expect(next.document.tables[0]!.keys[0]!.id).toBe('a');
  expect(next.document.tables[0]!.externalSync?.keys?.[0]?.upstream.id).toBe('replacement');
  source.table.keys[0]!.fields = ['TEXT'];
  expect(() => previewExternalTable(next.document, id, source)).toThrow(/使用中のキー replacement/);
});

test('a local deletion survives unchanged upstream and requires a choice after an upstream edit', () => {
  const { document, source, table } = fixture();
  const id = tableIdentity(table);
  const first = previewExternalTable(document, id, source).document;
  first.tables[0]!.keys.pop();
  first.tables[0]!.fields.pop();
  const next = previewExternalTable(first, id, source);
  expect(next.addedFields).toEqual([]);
  expect(next.addedKeys).toEqual([]);
  source.table.fields[1]!.description = 'Changed upstream';
  source.table.keys[1]!.attributes = { Remarks: 'Changed upstream' };
  expect(() => previewExternalTable(next.document, id, source)).toThrow(ExternalSyncConflict);
  const upstream = new Map([
    ['field:TEXT', 'upstream'],
    ['key:other', 'upstream'],
  ] as const);
  expect(previewExternalTable(next.document, id, source, upstream)).toMatchObject({
    addedFields: ['TEXT'],
    addedKeys: ['other'],
  });
  const local = new Map([
    ['field:TEXT', 'local'],
    ['key:other', 'local'],
  ] as const);
  const kept = previewExternalTable(next.document, id, source, local);
  expect(previewExternalTable(kept.document, id, source).addedFields).toEqual([]);
});

test('function document path templates substitute literal IDs and names without recursive expansion', () => {
  expect(
    functionDocumentReferences('<CURRENT>\\&ID&NAME.xlsx;docs/&NAME.pdf;;', 'F&NAME', '名称&ID'),
  ).toEqual(['<CURRENT>\\F&NAME名称&ID.xlsx', 'docs/名称&ID.pdf']);
});
