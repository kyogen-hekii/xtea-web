import { expect, test } from 'vitest';
import {
  addTableField,
  copyTableFields,
  deleteTableField,
  fieldDependencies,
  fieldIdentity,
  fieldWriteProblems,
  hydrateFieldIdentities,
  saveTableField,
  tableFieldProperties,
} from './modeler-fields';
import {
  newDocument,
  newField,
  newTable,
  type ModelDocument,
  type ModelField,
} from './application';
import { assignFieldDomain, previewDomainChange } from './modeler-domains';
import { moveTableField } from './modeler-field-order';
import { nativeDefinitionsOf, newNativeDefinition } from './native-definitions';
import { definitionHistory, recordDefinition, travelDefinition } from './definition-history';

function fixture() {
  const doc = newDocument('design', 'design', 'Fields');
  const table = newTable('T', 'Table');
  table.fields = [
    {
      ...newField('A', 'First'),
      nullable: true,
      attributes: { Extra: 'retain', NoUpdate: 'false', ShowOnModel: 'false' },
    },
    newField('B', 'Second'),
  ];
  table.keys = [{ type: 'PK', fields: ['A'] }];
  doc.tables = [table];
  doc.domains = {
    format: 1,
    entries: [
      {
        id: 'D1',
        name: 'One',
        type: 'String',
        size: 10,
        scale: 0,
        sqlExpression: 'CHAR(10)',
        attributes: { Extra: 'domain' },
      },
      {
        id: 'D2',
        name: 'Two',
        type: 'String',
        size: 10,
        scale: 0,
        sqlExpression: 'VARCHAR(10)',
        attributes: {},
      },
    ],
  };
  return hydrateFieldIdentities(doc);
}
test('single/multiple field copy separates identities, preserves attributes/domain, target order and IO but not keys; one history step', () => {
  const doc = fixture();
  const source = doc.tables[0]!;
  source.fields[1] = {
    ...source.fields[1]!,
    domainId: 'D1',
    type: 'String',
    size: 10,
    description: 'two lines\nhere',
    attributes: {
      Default: "'value'",
      Alias: 'VALUE',
      AttributeType: 'DERIVABLE',
      NoUpdate: 'true',
      Extra: 'retain',
    },
  };
  const target = newTable('OTHER', 'Other');
  target.fields = [newField('FIELD_1', 'Existing')];
  doc.tables.push(target);
  const io = newNativeDefinition('IOTable', 'function:F', { TableID: target.id });
  doc.nativeDefinitions = { format: 1, entries: [io] };
  const before = structuredClone(doc);
  const copied = copyTableFields(doc, 'T', source.fields.map(fieldIdentity), 'OTHER', 0);
  expect(doc).toEqual(before);
  const fields = copied.tables[1]!.fields;
  expect(fields.map((field) => field.id)).toEqual(['FIELD_2', 'FIELD_3', 'FIELD_1']);
  expect(fields[1]).toMatchObject({
    name: 'Second のコピー',
    domainId: 'D1',
    type: 'String',
    size: 10,
    description: 'two lines\nhere',
    attributes: source.fields[1]!.attributes,
  });
  expect(fields.map((field) => field.attributes.SortKey)).toEqual(['0010', '0020', '0030']);
  expect(fields.every((field) => !field.sourceNodeId)).toBe(true);
  expect(copied.tables[0]).toEqual(source);
  expect(copied.tables[1]!.keys).toEqual(target.keys);
  expect(
    nativeDefinitionsOf(copied)
      .entries.filter((entry) => entry.kind === 'IOTableField')
      .map((entry) => entry.attributes),
  ).toEqual([
    { FieldID: 'FIELD_2', Descriptions: '' },
    { FieldID: 'FIELD_3', Descriptions: '' },
  ]);
  const history = recordDefinition(definitionHistory(doc), copied);
  expect(history.past).toHaveLength(1);
  const undone = travelDefinition(history, 'undo');
  expect(undone.present).toEqual(doc);
  expect(travelDefinition(undone, 'redo').present).toEqual(copied);
  const same = copyTableFields(doc, 'T', [fieldIdentity(source.fields[0]!)]);
  expect(same.tables[0]!.fields.map((field) => field.id)).toEqual(['A', 'FIELD_1', 'B']);
  expect(same.tables[0]!.keys).toEqual(source.keys);
});

test('field copy rejects stale, repeated, ambiguous and over-limit selections atomically', () => {
  const doc = fixture();
  for (const selected of [
    [],
    ['missing'],
    [fieldIdentity(doc.tables[0]!.fields[0]!), fieldIdentity(doc.tables[0]!.fields[0]!)],
  ])
    expect(() => copyTableFields(doc, 'T', selected)).toThrow();
  expect(() =>
    copyTableFields(doc, 'T', [fieldIdentity(doc.tables[0]!.fields[0]!)], 'T', -1),
  ).toThrow();
  const source = doc.tables[0]!;
  source.fields = Array.from({ length: 2000 }, (_, index) =>
    newField(`F${index}`, `Field ${index}`),
  );
  expect(() => copyTableFields(doc, 'T', [fieldIdentity(source.fields[0]!)])).toThrow('2000');
  expect(source.fields).toHaveLength(2000);
});

test('canonical native properties: PK forces effective NoUpdate and display, never nullable or stored flags', () => {
  const doc = fixture();
  const table = doc.tables[0]!;
  const field = table.fields[0]!;
  expect(tableFieldProperties(table, field)).toMatchObject({
    pk: true,
    noUpdate: true,
    showOnModel: true,
    configuredShowOnModel: false,
  });
  expect(field.nullable).toBe(true);
  for (const AttributeType of ['NATIVE', 'INHERITED', 'DERIVABLE']) {
    const next = saveTableField(doc, 'T', fieldIdentity(field), {
      ...field,
      name: 'Name',
      description: 'line\ntwo',
      attributes: { ...field.attributes, Alias: 'PHYSICAL', AttributeType, Default: '0' },
    });
    expect(next.tables[0]!.fields[0]).toMatchObject({
      nullable: true,
      description: 'line\ntwo',
      attributes: {
        Extra: 'retain',
        NoUpdate: 'false',
        ShowOnModel: 'false',
        AttributeType,
        Default: '0',
        Alias: 'PHYSICAL',
      },
    });
  }
  expect(doc.tables[0]!.fields[0]).toEqual(field);
});
test('add/remove/reorder are immutable, ordered, inherit common domain identity and retain keys/provenance', () => {
  const doc = fixture();
  const added = addTableField(doc, 'T');
  const table = added.tables[0]!;
  expect(table.fields[2]).toMatchObject({
    id: 'FIELD_3',
    domainId: 'D1',
    type: 'String',
    size: 10,
    nullable: false,
    attributes: { AttributeType: 'NATIVE', SortKey: '0030', ShowOnModel: 'true' },
  });
  expect(table.fields.map((field) => field.attributes.SortKey)).toEqual(['0010', '0020', '0030']);
  const moved = moveTableField(table, 'FIELD_3', 'up', 'SortKey');
  expect(moved.fields.map((field) => field.id)).toEqual(['A', 'FIELD_3', 'B']);
  expect(moved.keys).toBe(table.keys);
  const removed = deleteTableField(
    { ...added, tables: [moved] },
    'T',
    fieldIdentity(moved.fields[1]!),
  );
  expect(removed.tables[0]!.fields.map((field) => field.id)).toEqual(['A', 'B']);
  expect(removed.tables[0]!.fields.map((field) => field.attributes.SortKey)).toEqual([
    '0010',
    '0020',
  ]);
  expect(doc.tables[0]!.fields).toHaveLength(2);
  expect(() => deleteTableField(doc, 'T', fieldIdentity(doc.tables[0]!.fields[0]!))).toThrow(
    'キー',
  );
});
test('native default domain uses stable SortKey ordering and field-count limit rejects without mutations', () => {
  const doc = fixture();
  doc.domains!.entries[0]!.attributes.SortKey = '0200';
  doc.domains!.entries[1]!.attributes.SortKey = '0010';
  const added = addTableField(doc, 'T');
  expect(added.tables[0]!.fields.at(-1)!.domainId).toBe('D2');
  doc.tables[0]!.fields = Array.from({ length: 2000 }, (_, index) =>
    newField(`F${index}`, `Field ${index}`),
  );
  expect(() => addTableField(doc, 'T')).toThrow('2000');
  expect(doc.tables[0]!.fields).toHaveLength(2000);
});

test('safe ID changes, duplicates, invalid values and provenance removal are rejected without mutations', () => {
  const doc = fixture();
  const field = doc.tables[0]!.fields[1]!;
  const renamed = saveTableField(doc, 'T', fieldIdentity(field), { ...field, id: 'RENAMED' });
  expect(renamed.tables[0]!.fields[1]!.id).toBe('RENAMED');
  for (const id of ['A', 'bad id'])
    expect(() => saveTableField(doc, 'T', fieldIdentity(field), { ...field, id })).toThrow();
  const invalidPatches: Partial<ModelField>[] = [
    { name: '' },
    { type: '' },
    { description: '\u0001' },
    { attributes: { AttributeType: 'OTHER' } },
    { attributes: { NoUpdate: 'yes' } },
  ];
  for (const patch of invalidPatches)
    expect(() => saveTableField(doc, 'T', fieldIdentity(field), { ...field, ...patch })).toThrow();
  expect(() =>
    saveTableField(doc, 'T', fieldIdentity(doc.tables[0]!.fields[0]!), {
      ...doc.tables[0]!.fields[0]!,
      id: 'KEY_RENAMED',
    }),
  ).toThrow('キー');
  const sourced = { ...field, sourceNodeId: 'native-field' };
  expect(() =>
    saveTableField(
      { ...doc, tables: [{ ...doc.tables[0]!, fields: [sourced] }] },
      'T',
      fieldIdentity(sourced),
      field,
    ),
  ).toThrow('識別情報');
  expect(doc.tables[0]!.fields[1]!.id).toBe('B');
});
test('domain assignment/creation propagates by identity and field write boundary blocks broken references and relations atomically', () => {
  let doc = assignFieldDomain(fixture(), 'T', 'A', 'D1');
  const target = newTable('U', 'Target');
  target.fields = [{ ...newField('X', 'Foreign'), domainId: 'D1', type: 'String', size: 10 }];
  target.keys = [{ type: 'FK', id: '2', fields: ['X'] }];
  doc.tables[0]!.keys[0]!.id = '1';
  doc.tables.push(target);
  doc.relationships = [
    {
      id: 'R',
      from: 'T',
      to: 'U',
      type: 'REFFER',
      attributes: { TableKey1ID: '1', TableKey2ID: '2' },
    },
  ];
  const assigned = assignFieldDomain(doc, 'U', 'X', 'D2');
  expect(fieldWriteProblems(doc, assigned).join('\n')).toContain('関連');
  expect(() =>
    saveTableField(doc, 'U', fieldIdentity(target.fields[0]!), assigned.tables[1]!.fields[0]!),
  ).toThrow('関連');
  const bad = structuredClone(doc);
  bad.tables[1]!.fields[0]!.domainId = 'MISSING';
  expect(fieldWriteProblems(doc, bad).join('\n')).toContain('データタイプ参照');
  const propagated = previewDomainChange(
    doc,
    { ...doc.domains!.entries[0]!, size: 20 },
    'edit',
  ).document;
  expect(fieldWriteProblems(doc, propagated)).toEqual([]);
  expect(
    propagated.tables.flatMap((table) =>
      table.fields.filter((field) => field.domainId === 'D1').map((field) => field.size),
    ),
  ).toEqual([20, 20]);
  expect(doc.tables[1]!.fields[0]!.size).toBe(10);
  const create = previewDomainChange(doc, { ...doc.domains!.entries[1]!, id: 'NEW' }, 'create', {
    table: 'T',
    field: 'B',
  });
  expect(create.document.tables[0]!.fields[1]!.domainId).toBe('NEW');
});
test('native I/O field lifecycle: add defaults, safe blank rename/remove, instructions protect deletion', () => {
  const doc = fixture();
  const io = newNativeDefinition('IOTable', 'function:F', { ID: '1', TableID: 'T' });
  const ioField = newNativeDefinition('IOTableField', io.id, { FieldID: 'B', Descriptions: '' });
  doc.nativeDefinitions = { format: 1, entries: [io, ioField] };
  const added = addTableField(doc, 'T');
  expect(
    nativeDefinitionsOf(added).entries.some(
      (entry) => entry.kind === 'IOTableField' && entry.attributes.FieldID === 'FIELD_3',
    ),
  ).toBe(true);
  const renamed = saveTableField(doc, 'T', 'web:B', { ...doc.tables[0]!.fields[1]!, id: 'C' });
  expect(nativeDefinitionsOf(renamed).entries[1]!.attributes).toMatchObject({ FieldID: 'C' });
  const removed = deleteTableField(doc, 'T', 'web:B');
  expect(nativeDefinitionsOf(removed).entries).toEqual([io]);
  const instructed: ModelDocument = {
    ...doc,
    nativeDefinitions: {
      format: 1,
      entries: [io, { ...ioField, attributes: { ...ioField.attributes, Descriptions: 'read me' } }],
    },
  };
  expect(
    fieldDependencies(instructed, instructed.tables[0]!, instructed.tables[0]!.fields[1]!),
  ).toContainEqual(expect.stringContaining('IOTableField'));
  expect(() => deleteTableField(instructed, 'T', 'web:B')).toThrow('IOTableField');
  const direct = { ...doc, tables: [{ ...doc.tables[0]!, fields: [doc.tables[0]!.fields[0]!] }] };
  expect(fieldWriteProblems(doc, direct).join('\n')).toContain('IOTableField');
});
test('read-through migration recovers only unique source identity once; malformed imports remain visible during reordering', () => {
  const doc = fixture();
  delete doc.fieldIdentityVersion;
  doc.tables[0]!.sourceNodeId = 'table';
  doc.sourceTree = JSON.stringify({
    id: 'root',
    name: 'System',
    attributes: {},
    text: '',
    children: [
      {
        id: 'table',
        name: 'Table',
        attributes: { ID: 'T' },
        text: '',
        children: [
          { id: 'fieldA', name: 'TableField', attributes: { ID: 'A' }, text: '', children: [] },
        ],
      },
    ],
  });
  const migrated = hydrateFieldIdentities(doc);
  expect(migrated.tables[0]!.fields[0]!.sourceNodeId).toBe('fieldA');
  migrated.tables[0]!.fields[0] = {
    ...newField('A', ''),
    attributes: { SortKey: '0010', AttributeType: 'UNKNOWN' },
  };
  expect(hydrateFieldIdentities(migrated).tables[0]!.fields[0]!.sourceNodeId).toBeUndefined();
  const moved = {
    ...migrated,
    tables: [moveTableField(migrated.tables[0]!, 'A', 'down', 'SortKey')],
  };
  expect(fieldWriteProblems(migrated, moved)).toEqual([]);
});
