import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  addModelRelation,
  assignFieldDomain,
  newDocument,
  newField,
  newTable,
  setRelationshipConditions,
  relationshipDefinitionProblems,
  type ModelDocument,
} from '@xtea/model';
import { exportNativeDefinitionsXml } from '@xtea/legacy-import';
import { ProjectStore } from './index';
import { compositeConditionRepairXml } from '../../../tests/fixtures/modeler-condition-repair';

function xml(type: string, invalid = false) {
  return `<System Name="Conditions" Extra="root"><DataType ID="D" Name="Shared" BasicType="String" Length="10"/><DataType ID="E" Name="Extra" BasicType="String" Length="10"/><Table ID="P" Name="Parent"><TableField ID="X" Name="X" DataTypeID="D" NotNull="true"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="X"/></TableKey></Table><Table ID="C" Name="Child"><TableField ID="Y" Name="Y" DataTypeID="${invalid ? 'E' : 'D'}" NotNull="false"/>${type === 'FAMILY' ? '<TableField ID="Z" Name="Z" DataTypeID="E"/>' : ''}<TableKey ID="2" Type="${type === 'REFFER' ? 'FK' : 'SK'}"><TableKeyField FieldID="Y"/>${type === 'FAMILY' ? '<TableKeyField FieldID="Z"/>' : ''}</TableKey></Table><Relationship ID="R" Type="${type}" Table1ID="P" TableKey1ID="1" Table2ID="C" TableKey2ID="2" ExistWhen1="original" ExistWhen2="other" Extra="relationship"><Future Flag="keep"/></Relationship></System>`;
}
function fixture(type = 'SUBTYPE', invalid = false) {
  const directory = mkdtempSync(join(tmpdir(), 'xtea-conditions-'));
  const store = new ProjectStore(directory);
  const id = store.importLegacy({
    name: 'Conditions',
    files: [
      { name: 'conditions.xead', base64: Buffer.from(xml(type, invalid)).toString('base64') },
    ],
  }).id;
  return { store, id, directory };
}
function save(store: ProjectStore, id: string, revision: number, document: ModelDocument) {
  return store.saveApplication(id, revision, {
    ...store.application(id).definition,
    documents: [document],
  });
}
for (const type of ['FAMILY', 'REFFER', 'SUBTYPE'])
  test(`${type}: import/edit/save/reopen/export both conditions; unknown XML and history preserved`, () => {
    const { store, id, directory } = fixture(type);
    const initial = store.application(id);
    const document = initial.definition.documents[0]!;
    const sourceTree = document.sourceTree;
    const next = setRelationshipConditions(document, 'R', 'when "日本語" < & >\nline', ' ');
    expect(document.relationships[0]!.attributes.ExistWhen1).toBe('original');
    const saved = save(store, id, initial.revision, next);
    const loaded = new ProjectStore(directory).application(id);
    expect(loaded.revision).toBe(saved.revision);
    expect(loaded.definition.documents[0]!.relationships).toEqual(next.relationships);
    expect(loaded.definition.documents[0]!.sourceTree).toBe(sourceTree);
    expect(loaded.issues.filter((issue) => issue.severity === 'error')).toEqual([]);
    const output = exportNativeDefinitionsXml(loaded.definition.documents[0]!);
    expect(output).toContain('ExistWhen1="when &quot;日本語&quot; &lt; &amp; &gt;');
    expect(output).toContain('ExistWhen2=" "');
    expect(output).toContain('Extra="relationship"');
    expect(output).toContain('<Future Flag="keep"');
    const cleared = save(store, id, loaded.revision, setRelationshipConditions(next, 'R', '', ''));
    expect(cleared.definition.documents[0]!.relationships[0]!.attributes).toMatchObject({
      ExistWhen1: '',
      ExistWhen2: '',
      Extra: 'relationship',
    });
    expect(initial.definition.documents[0]!.relationships[0]!.attributes.ExistWhen2).toBe('other');
  });

test('RV-M11-01: imported composite repairs save/reload incrementally; transferring a defect is atomic rejection', () => {
  const directory = mkdtempSync(join(tmpdir(), 'xtea-composite-repair-'));
  const store = new ProjectStore(directory);
  const id = store.importLegacy({
    name: 'Composite repair',
    files: [
      { name: 'repair.xead', base64: Buffer.from(compositeConditionRepairXml).toString('base64') },
    ],
  }).id;
  const initial = store.application(id);
  const original = initial.definition.documents[0]!;
  const swapped = assignFieldDomain(assignFieldDomain(original, 'C', 'Y', 'E2'), 'C', 'W', 'E1');
  expect(() => save(store, id, initial.revision, swapped)).toThrow('関連');
  expect(store.application(id)).toEqual(initial);
  const partial = assignFieldDomain(original, 'C', 'Y', 'D1');
  const first = save(store, id, initial.revision, partial);
  const loaded = new ProjectStore(directory).application(id);
  expect(loaded.revision).toBe(first.revision);
  expect(loaded.issues.some((issue) => issue.target === 'R' && issue.severity === 'error')).toBe(
    true,
  );
  expect(loaded.definition.documents[0]!.tables[1]!.fields.map((field) => field.domainId)).toEqual([
    'D1',
    'E2',
  ]);
  const transferred = assignFieldDomain(assignFieldDomain(partial, 'C', 'Y', 'E1'), 'C', 'W', 'D2');
  expect(() => save(store, id, first.revision, transferred)).toThrow('関連');
  expect(store.application(id)).toEqual(loaded);
  const repaired = assignFieldDomain(partial, 'C', 'W', 'D2');
  const after = save(store, id, first.revision, repaired);
  expect(after.issues.filter((issue) => issue.severity === 'error')).toEqual([]);
  expect(after.definition.documents[0]!.relationships).toEqual(original.relationships);
  expect(after.definition.documents[0]!.sourceTree).toBe(original.sourceTree);
});

test('first Web save rejects invalid relationship definitions and accepts a corrected immutable candidate', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-new-conditions-')));
  const id = store.create({ name: 'Web conditions' }).id;
  const doc = newDocument('design', 'D', 'New design');
  doc.domains = {
    format: 1,
    entries: [
      {
        id: 'shared',
        name: 'Shared',
        type: 'VARCHAR',
        size: 100,
        scale: 0,
        sqlExpression: '',
        attributes: {},
      },
    ],
  };
  doc.tables = ['one', 'two'].map((tableId) => {
    const table = newTable(tableId, tableId);
    table.fields = [{ ...newField('key', 'Key'), domainId: 'shared' }];
    table.keys = [{ id: '1', type: 'PK', fields: ['key'] }];
    return table;
  });
  const valid = setRelationshipConditions(
    addModelRelation(doc, 'one', '1', 'two', '1', 'R'),
    'R',
    'new forward',
    'new reverse',
  );
  for (const alter of [
    (next: ModelDocument) => {
      next.relationships[0]!.type = 'FAMILY';
    },
    (next: ModelDocument) => {
      next.relationships[0]!.attributes.TableKey1ID = 'missing';
    },
    (next: ModelDocument) => {
      next.relationships[0]!.mapping!.pairs[0]!.to = 'missing';
    },
  ]) {
    const invalid = structuredClone(valid);
    alter(invalid);
    expect(() => save(store, id, 0, invalid)).toThrow('関連');
    expect(store.application(id).revision).toBe(0);
  }
  const saved = save(store, id, 0, valid);
  expect(saved.issues.filter((issue) => issue.severity === 'error')).toEqual([]);
  expect(saved.definition.documents[0]!.relationships).toEqual(valid.relationships);
});

test('persistence protects new domain/type/physical/endpoint defects and failed-save revision atomicity', () => {
  const { store, id } = fixture('REFFER');
  const initial = store.application(id);
  const document = initial.definition.documents[0]!;
  const candidates = [
    (next: ModelDocument) => {
      next.relationships[0]!.type = 'FAMILY';
    },
    (next: ModelDocument) => {
      next.relationships[0]!.attributes.TableKey2ID = 'missing';
    },
    (next: ModelDocument) => {
      next.tables[1]!.fields[0]!.domainId = 'E';
    },
    (next: ModelDocument) => {
      next.tables[1]!.fields[0]!.scale = 2;
    },
    (next: ModelDocument) => {
      next.relationships[0]!.mapping = {
        format: 1,
        pairs: [{ from: 'X', to: 'not-Y', domainId: 'D' }],
      };
    },
  ];
  for (const alter of candidates) {
    const invalid = setRelationshipConditions(
      structuredClone(document),
      'R',
      'attempt',
      'attempt2',
    );
    alter(invalid);
    expect(() => save(store, id, initial.revision, invalid)).toThrow(/関連|データタイプ/);
    expect(store.application(id).revision).toBe(initial.revision);
    expect(store.application(id).definition).toEqual(initial.definition);
  }
  const next = setRelationshipConditions(document, 'R', 'saved', 'saved2');
  const saved = save(store, id, initial.revision, next);
  expect(() =>
    save(store, id, initial.revision, setRelationshipConditions(next, 'R', 'stale', 'stale')),
  ).toThrow();
  expect(store.application(id).revision).toBe(saved.revision);
  expect(store.application(id).definition).toEqual(saved.definition);
});

test('imported invalid relationships remain visible/saveable, and can be repaired without normalization', () => {
  const { store, id } = fixture('SUBTYPE', true);
  const initial = store.application(id);
  const document = initial.definition.documents[0]!;
  expect(relationshipDefinitionProblems(document).length).toBeGreaterThan(0);
  expect(initial.issues.some((issue) => issue.target === 'R' && issue.severity === 'error')).toBe(
    true,
  );
  const next = setRelationshipConditions(document, 'R', 'changed', 'changed2');
  const saved = save(store, id, initial.revision, next);
  expect(saved.definition.documents[0]!.tables).toEqual(document.tables);
  expect(saved.definition.documents[0]!.relationships[0]!.attributes.Extra).toBe('relationship');
  const repaired = structuredClone(next);
  repaired.tables[1]!.fields[0]!.domainId = 'D';
  const after = save(store, id, saved.revision, repaired);
  expect(after.issues.filter((issue) => issue.severity === 'error')).toEqual([]);
});
