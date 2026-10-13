import { expect, test } from 'vitest';
import { modelDocumentSchema, validateApplication } from './application';
import {
  moveReference,
  nativeReferenceOrder,
  referenceProblems,
  referenceFetchedFields,
  hydrateRuntimeKeyIdentities,
} from './reference-editing';
import { definitionDiagnostics } from './definition-diagnostics';
import {
  completeReferenceFixture,
  importedReferenceEditorFixture,
} from '../../../tests/fixtures/reference-editor';

test('composite keys resolve prior aliases independently of business table IDs; moves preserve identity/metadata', () => {
  const definition = completeReferenceFixture();
  const doc = definition.documents[0]!;
  const table = doc.tables[0]!;
  expect(referenceProblems(doc, table)).toEqual([]);
  expect(validateApplication(definition).filter((issue) => issue.severity === 'error')).toEqual([]);
  table.references[0]!.attributes.Future = 'opaque';
  const moved = moveReference(table, 1, -1);
  expect(moved.references.map((ref) => ref.id)).toEqual(['second', 'first']);
  expect(moved.references[1]!.attributes.Future).toBe('opaque');
  expect(
    referenceProblems({ ...doc, tables: [moved, ...doc.tables.slice(1)] }, moved).some((problem) =>
      problem.message.includes('先行'),
    ),
  ).toBe(true);
  const restored = moveReference(moved, 0, 1);
  expect(
    referenceProblems({ ...doc, tables: [restored, ...doc.tables.slice(1)] }, restored),
  ).toEqual([]);
  expect(
    modelDocumentSchema.parse(
      JSON.parse(JSON.stringify({ ...doc, tables: [restored, ...doc.tables.slice(1)] })),
    ).tables[0]!.references[0]!.id,
  ).toBe('first');
});

test('all native mapping faults are visible in apply diagnostics and editor inspection without rejecting incomplete drafts', () => {
  for (const [edit, expected] of [
    [(table: typeof base) => (table.references[1]!.alias = 'catalog'), '重複'],
    [(table: typeof base) => (table.references[0]!.alias = table.id), '衝突'],
    [(table: typeof base) => (table.references[0]!.target = 'absent'), 'テーブルがありません'],
    [(table: typeof base) => (table.references[0]!.targetFields = ['SPACE']), '対応数'],
    [(table: typeof base) => (table.references[0]!.targetFields[0] = 'missing'), 'キー項目'],
    [(table: typeof base) => (table.references[0]!.displayFields = ['missing']), '取得項目'],
    [
      (table: typeof base) =>
        (table.references[0]!.fields = ['destination.NAME', 'destination.NAME']),
      '循環',
    ],
    [(table: typeof base) => (table.references[1]!.fields[0] = 'catalog.missing'), '参照元項目'],
    [(table: typeof base) => (table.references[0]!.attributes.Optional = 'sometimes'), 'T/F'],
    [(table: typeof base) => (table.references[0]!.attributes.Order = 'bad'), '整数'],
  ] as const) {
    const doc = structuredClone(original);
    edit(doc.tables[0]!);
    expect(() => modelDocumentSchema.parse(doc)).not.toThrow();
    expect(
      referenceProblems(doc, doc.tables[0]!).some((problem) => problem.message.includes(expected)),
    ).toBe(true);
    expect(definitionDiagnostics(doc).some((problem) => problem.message.includes(expected))).toBe(
      true,
    );
  }
  const doc = structuredClone(original);
  doc.tables[1]!.fields[0]!.type = 'DATE';
  expect(
    referenceProblems(doc, doc.tables[0]!).some((problem) => problem.message.includes('型')),
  ).toBe(true);
  doc.tables[1]!.fields[0]!.type = 'VARCHAR';
  doc.tables[1]!.fields[0]!.size = 10;
  expect(
    referenceProblems(doc, doc.tables[0]!).some(
      (problem) => problem.message.includes('桁数') && problem.severity === 'warning',
    ),
  ).toBe(true);
});
const original = completeReferenceFixture().documents[0]!;
const base = original.tables[0]!;

test('prior alias dependencies complete the minimal fetched closure without rejecting valid hidden keys', () => {
  const doc = completeReferenceFixture().documents[0]!;
  const table = doc.tables[0]!;
  table.references[0]!.displayFields = [];
  expect(referenceProblems(doc, table).filter((problem) => problem.severity === 'error')).toEqual(
    [],
  );
  expect(
    referenceProblems(doc, table).some((problem) => problem.message.includes('自動取得')),
  ).toBe(true);
  expect(referenceFetchedFields(doc, table, table.references[0]!)).toEqual([
    'SPACE',
    'TOKEN',
    'REGION',
    'NUMBER',
  ]);
  expect(table.references[0]!.displayFields).toEqual([]);
});

test('RV-05: unresolved or already-claimed key provenance remains canonically usable without stealing identities', () => {
  const doc = importedReferenceEditorFixture().documents[0]!;
  const table = doc.tables[0]!;
  const missing = structuredClone(table.keys[0]!);
  delete missing.id;
  table.keys.push(missing);
  const before = structuredClone(doc);
  expect(hydrateRuntimeKeyIdentities(doc)).toEqual(before); // original source is already claimed
  expect(() => modelDocumentSchema.parse(hydrateRuntimeKeyIdentities(doc))).not.toThrow();
  delete table.keys[0]!.id;
  expect(hydrateRuntimeKeyIdentities(doc)).toEqual(doc); // two indistinguishable projections
  expect(doc.sourceTree).toBe(before.sourceTree);
});

test('RV-05: key migration uses native table identity, not its business ID or position; non-imported/design definitions stay unchanged', () => {
  const doc = importedReferenceEditorFixture().documents[0]!;
  for (const key of doc.tables[0]!.keys) delete key.id;
  delete doc.tables[0]!.sourceNodeId;
  expect(hydrateRuntimeKeyIdentities(doc)).toEqual(doc);
  doc.sourceTree = '{';
  expect(hydrateRuntimeKeyIdentities(doc)).toBe(doc);
  doc.sourceTree = '';
  expect(hydrateRuntimeKeyIdentities(doc)).toBe(doc);
  doc.kind = 'design';
  expect(hydrateRuntimeKeyIdentities(doc)).toBe(doc);
});

test('Order uses native stable string ordering, not numeric or alphabetical alias order', () => {
  const items = ['20', '100', '', '20'].map((Order, index) => ({
    id: index,
    attributes: { Order },
  }));
  expect(nativeReferenceOrder(items).map((item) => item.id)).toEqual([2, 1, 0, 3]);
});
