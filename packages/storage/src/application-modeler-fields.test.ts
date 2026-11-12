import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  addTableField,
  copyTableFields,
  deleteTableField,
  fieldIdentity,
  saveTableField,
  assignFieldDomain,
  previewDomainChange,
  domainChangeIssues,
  copyTableIO,
  deleteTableIO,
  functionTableIO,
  newDocument,
  newField,
  newTable,
  newFunction,
  type ModelDocument,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportNativeDefinitionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { ProjectStore } from './index';

function imported(xml: string) {
  const { bundle, sources } = importLegacyFiles({
    name: 'fields',
    files: [{ name: 'fields.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
}
const xml =
  '<System Name="Fields"><DataType ID="D" Name="Shared" BasicType="String" Length="10" Decimal="0" Extra="domain"/><Table ID="T" Name="Table"><TableField ID="A" Name="Key" DataTypeID="D" NotNull="false" NoUpdate="false" ShowOnModel="false" Extra="field"/><TableField ID="B" Name="Editable" DataTypeID="D" AttributeType="NATIVE" SortKey="0020"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="A"/></TableKey></Table><Function ID="F" Name="Reader"><IOTable ID="1" TableID="T"><IOTableField FieldID="A" Descriptions="read"/><IOTableField FieldID="B" Descriptions=""/></IOTable></Function></System>';

test('native field copy saves/reloads and exports independent fields and IO without duplicating keys', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-field-copy-'));
  const store = new ProjectStore(root);
  const id = store.create({ name: 'Copy' }).id;
  const original = imported(xml);
  const copied = copyTableFields(original, 'T', original.tables[0]!.fields.map(fieldIdentity));
  store.saveApplication(id, 0, { formatVersion: 2, documents: [copied], mappings: [] });
  const loaded = new ProjectStore(root).application(id);
  expect(loaded.activeRevision).toBeNull();
  expect(loaded.definition.documents[0]).toEqual(copied);
  const exported = exportNativeDefinitionsXml(loaded.definition.documents[0]!);
  const roundtrip = imported(exported);
  expect(roundtrip.tables[0]!.fields.map((field) => field.name)).toEqual([
    'Key',
    'Editable',
    'Key のコピー',
    'Editable のコピー',
  ]);
  expect(roundtrip.tables[0]!.fields[2]).toMatchObject({
    domainId: 'D',
    nullable: true,
    attributes: { Extra: 'field', NoUpdate: 'false', ShowOnModel: 'false' },
  });
  expect(roundtrip.tables[0]!.keys).toHaveLength(1);
  expect(roundtrip.tables[0]!.keys[0]!.fields).toEqual(['A']);
  expect(exported).toContain('FieldID="FIELD_1" Descriptions=""');
  expect(exported).toContain('FieldID="FIELD_2" Descriptions=""');
});

test('field edits persist/reload/export separately from apply; runtime data and historical revisions are unchanged', () => {
  const directory = mkdtempSync(join(tmpdir(), 'xtea-fields-'));
  const store = new ProjectStore(directory);
  const id = store.create({ name: 'Fields' }).id;
  const runtime = newDocument('runtime', 'runtime', 'Runtime');
  const table = newTable('ROWS', 'Rows');
  table.fields = [{ ...newField('ID', 'ID'), nullable: false }, newField('VALUE', 'Value')];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  runtime.tables = [table];
  runtime.functions = [newFunction('FORM', table, 'XF200')];
  let doc = imported(xml);
  const first = store.saveApplication(id, 0, {
    formatVersion: 2,
    documents: [runtime, doc],
    mappings: [],
  });
  store.applyApplication(id, first.revision, runtime.id);
  const record = store.writeApplicationRecord(id, 'FORM', 'create', {
    definitionRevision: first.revision,
    values: { ID: 'one', VALUE: 'business' },
  })!;
  const field = doc.tables[0]!.fields[1]!;
  doc = saveTableField(doc, 'T', fieldIdentity(field), {
    ...field,
    id: 'EDITED',
    name: 'Edited',
    description: 'one\ntwo',
    nullable: false,
    attributes: {
      ...field.attributes,
      Alias: 'COL',
      AttributeType: 'DERIVABLE',
      NoUpdate: 'true',
      ShowOnModel: 'false',
      Default: '42',
    },
  });
  doc = addTableField(doc, 'T');
  doc = deleteTableField(doc, 'T', fieldIdentity(doc.tables[0]!.fields.at(-1)!));
  const next = store.saveApplication(id, first.revision, {
    ...first.definition,
    documents: [runtime, doc],
  });
  const loaded = new ProjectStore(directory).application(id);
  expect(loaded.activeRevision).toBe(first.revision);
  expect(loaded.definition.documents[1]!.tables[0]!.fields[1]).toMatchObject({
    id: 'EDITED',
    sourceNodeId: field.sourceNodeId,
    nullable: false,
    description: 'one\ntwo',
    attributes: {
      Alias: 'COL',
      AttributeType: 'DERIVABLE',
      Default: '42',
      NoUpdate: 'true',
      ShowOnModel: 'false',
    },
  });
  expect(loaded.definition.documents[1]!.tables[0]!.fields[0]).toMatchObject({
    nullable: true,
    attributes: { Extra: 'field', ShowOnModel: 'false', NoUpdate: 'false' },
  });
  expect(loaded.definition.documents[1]!.sourceTree).toBe(doc.sourceTree);
  expect(exportNativeDefinitionsXml(loaded.definition.documents[1]!)).toContain('Alias="COL"');
  expect(store.applicationRecord(id, 'FORM', record.key).values['ROWS.VALUE']).toBe('business');
  expect(() => store.saveApplication(id, first.revision, first.definition)).toThrow();
  expect(store.application(id).revision).toBe(next.revision);
  const db = new DatabaseSync(join(directory, id, 'data.sqlite3'));
  const historical = JSON.parse(
    String(
      db
        .prepare('SELECT definition FROM xtea_definition_versions WHERE revision=?')
        .get(first.revision)!.definition,
    ),
  );
  expect(historical.documents[1].tables[0].fields[1].id).toBe('B');
  db.close();
});
test('direct API field deletion, ID/provenance tampering, duplicate IDs and missing native metadata fail atomically', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-fields-guard-')));
  const id = store.create({ name: 'Guard' }).id;
  const first = store.saveApplication(id, 0, {
    formatVersion: 2,
    documents: [imported(xml)],
    mappings: [],
  });
  const attempts: ((doc: ModelDocument) => void)[] = [
    (doc) => {
      doc.tables[0]!.fields.shift();
    },
    (doc) => {
      doc.tables[0]!.fields[0]!.id = 'NEW_KEY';
    },
    (doc) => {
      delete doc.tables[0]!.fields[1]!.sourceNodeId;
    },
    (doc) => {
      doc.tables[0]!.fields[1]!.id = 'A';
    },
    (doc) => {
      delete doc.tables[0]!.fields[0]!.attributes.Extra;
    },
    (doc) => {
      doc.tables[0]!.fields[1]!.domainId = 'missing';
    },
    (doc) => {
      doc.tables[0]!.fields[1]!.size = 999;
    },
    (doc) => {
      doc.domains!.entries[0]!.size = 999;
    },
  ];
  for (const attempt of attempts) {
    const candidate = structuredClone(first.definition);
    attempt(candidate.documents[0]!);
    expect(() => store.saveApplication(id, first.revision, candidate)).toThrow();
    expect(store.application(id).revision).toBe(first.revision);
  }
});
test.each([
  ['attribute', '<IOTableField FieldID="A" Descriptions="" Future="keep"/>'],
  ['child', '<IOTableField FieldID="A" Descriptions=""><Future Value="keep"/></IOTableField>'],
])(
  'RV-01 source/template %s metadata survives direct API deletion attempts, including removed projected rows',
  (_kind, fieldXml) => {
    for (const copyOnly of [false, true]) {
      const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-fields-rv01-')));
      const id = store.create({ name: 'Protected metadata' }).id;
      let doc = imported(
        `<System Name="Protected"><Table ID="T" Name="T"><TableField ID="A" Name="A"/></Table><Function ID="F" Name="F"><IOTable ID="1" TableID="T" SortKey="0010">${fieldXml}</IOTable></Function></System>`,
      );
      if (copyOnly) {
        const original = functionTableIO(doc, 0)[0]!;
        doc = deleteTableIO(copyTableIO(doc, 0, original.id), 0, original.id);
      }
      const saved = store.saveApplication(id, 0, {
        formatVersion: 2,
        documents: [doc],
        mappings: [],
      });
      expect(() => deleteTableField(doc, 'T', fieldIdentity(doc.tables[0]!.fields[0]!))).toThrow(
        'IOTableField',
      );
      for (const removeProjectedRow of [false, true]) {
        const invalid = structuredClone(saved.definition);
        const candidate = invalid.documents[0]!;
        candidate.tables[0]!.fields = [];
        if (removeProjectedRow)
          candidate.nativeDefinitions!.entries = candidate.nativeDefinitions!.entries.filter(
            (entry) => entry.kind !== 'IOTableField',
          );
        expect(() => store.saveApplication(id, saved.revision, invalid)).toThrow(
          /IOTableField.*未知属性/,
        );
        expect(store.application(id).revision).toBe(saved.revision);
      }
      expect(exportNativeDefinitionsXml(store.application(id).definition.documents[0]!)).toContain(
        'Future',
      );
      expect(store.application(id).definition.documents[0]!.sourceTree).toBe(doc.sourceTree);
    }
  },
);

test('initial Web field dimensions and unmapped relationships are validated independently', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-fields-initial-')));
  const id = store.create({ name: 'Initial fields' }).id;
  const doc = newDocument('design', 'D', 'Design');
  const table = newTable('T', 'Table');
  table.fields = [{ ...newField('F', 'Field'), domainId: 'D1', size: 100 }];
  doc.tables = [table];
  doc.domains = {
    format: 1,
    entries: [
      {
        id: 'D1',
        name: 'Shared',
        type: 'VARCHAR',
        size: 10,
        scale: 0,
        sqlExpression: '',
        attributes: {},
      },
    ],
  };
  doc.relationships = [
    { id: 'legacy', from: 'T', to: 'T', type: 'UNKNOWN', attributes: { Extra: 'keep' } },
  ];
  const definition = { formatVersion: 2 as const, documents: [doc], mappings: [] };
  expect(() => store.saveApplication(id, 0, definition)).toThrow('データタイプ参照');
  expect(store.application(id).revision).toBe(0);
  table.fields[0]!.size = 10;
  expect(() => store.saveApplication(id, 0, definition)).toThrow('関連');
  expect(store.application(id).revision).toBe(0);
  expect(
    domainChangeIssues(doc).some(
      (issue) => issue.target === 'legacy' && issue.severity === 'error',
    ),
  ).toBe(true);
  doc.relationships = [];
  const saved = store.saveApplication(id, 0, definition);
  expect(saved.definition.documents[0]!.tables[0]!.fields[0]!.size).toBe(10);
});

test('direct domain assignment rejects a logical relationship mismatch; shared propagation saves as one revision', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-fields-domain-')));
  const xml =
    '<System Name="Related"><DataType ID="D1" Name="One" BasicType="String" Length="10" Decimal="0"/><DataType ID="D2" Name="Two" BasicType="String" Length="10" Decimal="0"/><Table ID="A" Name="A"><TableField ID="X" Name="X" DataTypeID="D1"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="X"/></TableKey></Table><Table ID="B" Name="B"><TableField ID="Y" Name="Y" DataTypeID="D1"/><TableKey ID="2" Type="FK"><TableKeyField FieldID="Y"/></TableKey></Table><Relationship ID="R" Type="REFFER" Table1ID="A" TableKey1ID="1" Table2ID="B" TableKey2ID="2"/></System>';
  const id = store.importLegacy({
    name: 'Domains',
    files: [{ name: 'domains.xead', base64: Buffer.from(xml).toString('base64') }],
  }).id;
  const doc = store.application(id).definition.documents[0]!;
  const first = store.saveApplication(id, 0, { formatVersion: 2, documents: [doc], mappings: [] });
  const invalid = assignFieldDomain(doc, 'B', 'Y', 'D2');
  expect(() =>
    store.saveApplication(id, first.revision, { ...first.definition, documents: [invalid] }),
  ).toThrow('関連');
  expect(store.application(id).revision).toBe(first.revision);
  const valid = previewDomainChange(
    doc,
    { ...doc.domains!.entries[0]!, size: 30 },
    'edit',
  ).document;
  store.saveApplication(id, first.revision, { ...first.definition, documents: [valid] });
  expect(
    store.application(id).definition.documents[0]!.tables.map((table) => table.fields[0]!.size),
  ).toEqual([30, 30]);
});
