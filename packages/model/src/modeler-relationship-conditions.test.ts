import { expect, test } from 'vitest';
import {
  addModelRelation,
  assignFieldDomain,
  fieldWriteProblems,
  newDocument,
  newField,
  newTable,
  relationshipConstraintEligibility,
  relationshipDefinitionProblems,
  relationshipExistence,
  relationshipExistenceLabel,
  relationshipWriteProblems,
  setRelationshipConditions,
  validateApplication,
  type ModelDocument,
} from './index';

function fixture(type = 'SUBTYPE'): ModelDocument {
  const document = newDocument('design', 'design', 'Design');
  document.domains = {
    format: 1,
    entries: ['shared', 'extra'].map((id) => ({
      id,
      name: id,
      type: 'VARCHAR',
      size: 100,
      scale: 0,
      sqlExpression: '',
      attributes: {},
    })),
  };
  document.tables = ['Origin', 'Destination'].map((id, index) => {
    const table = newTable(id, id);
    table.fields = [
      { ...newField(index ? 'Renamed' : 'Code', 'Key'), domainId: 'shared', nullable: false },
    ];
    table.keys = [
      { id: 'key', type: index && type === 'REFFER' ? 'FK' : 'SK', fields: [table.fields[0]!.id] },
    ];
    return table;
  });
  if (type === 'FAMILY') {
    document.tables[1]!.fields.push({
      ...newField('Sequence', 'Sequence'),
      domainId: 'extra',
      nullable: false,
    });
    document.tables[1]!.keys[0]!.fields.push('Sequence');
  }
  return addModelRelation(document, 'Origin', 'key', 'Destination', 'key', 'relation');
}

test('RV-M11-01: independent composite domain defects can be repaired one member at a time, never transferred', () => {
  const document = fixture('REFFER');
  document.domains!.entries = ['D1', 'D2', 'E1', 'E2'].map((id) => ({
    ...document.domains!.entries[0]!,
    id,
  }));
  document.tables[0]!.fields = ['X', 'Z'].map((id, index) => ({
    ...newField(id, id),
    domainId: ['D1', 'D2'][index],
  }));
  document.tables[1]!.fields = ['Y', 'W'].map((id, index) => ({
    ...newField(id, id),
    domainId: ['E1', 'E2'][index],
  }));
  document.tables.forEach((table) => {
    table.keys[0]!.fields = table.fields.map((field) => field.id);
  });
  delete document.relationships[0]!.mapping;
  const snapshot = structuredClone(document);
  // Even while both sides remain broken, equal defect counts or the same missing
  // source domains must not exempt moving a target defect to a different field.
  const swapped = assignFieldDomain(
    assignFieldDomain(document, 'Destination', 'Y', 'E2'),
    'Destination',
    'W',
    'E1',
  );
  expect(relationshipWriteProblems(document, swapped).length).toBeGreaterThan(0);
  expect(fieldWriteProblems(document, swapped).length).toBeGreaterThan(0);
  const partial = assignFieldDomain(document, 'Destination', 'Y', 'D1');
  expect(relationshipDefinitionProblems(partial).some((issue) => issue.severity === 'error')).toBe(
    true,
  );
  expect(relationshipWriteProblems(document, partial)).toEqual([]);
  expect(fieldWriteProblems(document, partial)).toEqual([]);
  const transferred = assignFieldDomain(
    assignFieldDomain(partial, 'Destination', 'Y', 'E1'),
    'Destination',
    'W',
    'D2',
  );
  expect(relationshipWriteProblems(partial, transferred).length).toBeGreaterThan(0);
  expect(fieldWriteProblems(partial, transferred).length).toBeGreaterThan(0);
  const repaired = assignFieldDomain(partial, 'Destination', 'W', 'D2');
  expect(relationshipWriteProblems(partial, repaired)).toEqual([]);
  expect(fieldWriteProblems(partial, repaired)).toEqual([]);
  expect(relationshipDefinitionProblems(repaired)).toEqual([]);
  expect(document).toEqual(snapshot);
});

for (const type of ['FAMILY', 'REFFER', 'SUBTYPE']) {
  test(`${type}: both opaque attributes are immutable, lossless, exact-empty and independent`, () => {
    const document = fixture(type);
    const original = document.relationships[0]!;
    original.attributes.Future = 'retained';
    const snapshot = structuredClone(document);
    const text = '<script>globalThis.conditionExecuted = true</script>\n日本語 & "test"';
    const changed = setRelationshipConditions(document, original.id, text, ' ');
    expect(document).toEqual(snapshot); // discard/cancel never touches input
    expect(changed.tables).toBe(document.tables);
    expect(changed.relationships[0]!.mapping).toBe(original.mapping);
    expect(changed.relationships[0]!.attributes).toMatchObject({
      ExistWhen1: text,
      ExistWhen2: ' ',
      Future: 'retained',
    });
    expect(relationshipExistence(changed, changed.relationships[0]!)).toMatchObject([
      { side: 1, table: 'Origin', condition: text, optional: true, oppositeKeyNullable: false },
      { side: 2, table: 'Destination', condition: ' ', optional: true, oppositeKeyNullable: false },
    ]);
    expect(relationshipExistenceLabel(changed, changed.relationships[0]!)).toContain('条件あり');
    expect(relationshipDefinitionProblems(changed)).toEqual([]);
    expect(relationshipConstraintEligibility(original)).toEqual({
      forward: true,
      reverse: type === 'SUBTYPE',
    });
    const one = setRelationshipConditions(document, original.id, 'condition', '');
    expect(relationshipConstraintEligibility(one.relationships[0]!)).toEqual({
      forward: false,
      reverse: type === 'SUBTYPE',
    });
    const two = setRelationshipConditions(document, original.id, '', 'condition');
    expect(relationshipConstraintEligibility(two.relationships[0]!)).toEqual({
      forward: true,
      reverse: false,
    });
    expect(relationshipConstraintEligibility(changed.relationships[0]!)).toEqual({
      forward: false,
      reverse: false,
    });
    const cleared = setRelationshipConditions(changed, original.id, '', '');
    expect(cleared.relationships[0]!.attributes.Future).toBe('retained');
    expect(
      relationshipExistence(cleared, cleared.relationships[0]!).every(
        (end) => end.optional === false,
      ),
    ).toBe(true);
  });
  test(`${type}: terminal optionality uses opposite endpoint key nullability, not its own key`, () => {
    const document = fixture(type);
    document.tables[1]!.fields.at(-1)!.nullable = true;
    const relation = document.relationships[0]!;
    expect(relationshipExistence(document, relation).map((end) => end.optional)).toEqual([
      true,
      false,
    ]);
    // Native DDL condition checks do not depend on nullability.
    expect(relationshipConstraintEligibility(relation)).toEqual({
      forward: true,
      reverse: type === 'SUBTYPE',
    });
    document.tables[1]!.fields.forEach((field) => {
      field.nullable = false;
    });
    document.tables[0]!.fields[0]!.nullable = true;
    expect(relationshipExistence(document, relation).map((end) => end.optional)).toEqual([
      false,
      true,
    ]);
  });
}

test('missing/ambiguous endpoints are unknown, not mandatory; no fabricated SQL eligibility for unknown type', () => {
  const document = fixture();
  const relation = document.relationships[0]!;
  document.tables[1]!.keys.push({ ...document.tables[1]!.keys[0]! });
  expect(relationshipExistence(document, relation)[0]!.optional).toBeUndefined();
  expect(relationshipDefinitionProblems(document)[0]!.message).toContain('一意');
  expect(relationshipConstraintEligibility({ ...relation, type: 'FUTURE' })).toEqual({
    forward: false,
    reverse: false,
  });
  expect(() => setRelationshipConditions(document, 'missing', '', '')).toThrow();
  document.relationships.push({ ...relation });
  expect(() => setRelationshipConditions(document, relation.id, '', '')).toThrow();
});

for (const defect of [
  'type',
  'domain',
  'physical',
  'mapping',
  'table',
  'key',
  'field',
  'ambiguous-domain',
] as const) {
  test(`shared diagnostics and write guard: ${defect} without normalization`, () => {
    const before = fixture('REFFER');
    const invalid = structuredClone(before);
    const relation = invalid.relationships[0]!;
    const target = invalid.tables[1]!;
    if (defect === 'type') relation.type = 'FAMILY';
    if (defect === 'domain') target.fields[0]!.domainId = 'extra';
    if (defect === 'physical') target.fields[0]!.type = 'INTEGER';
    if (defect === 'mapping') relation.mapping!.pairs[0]!.to = 'nonexistent';
    if (defect === 'table') relation.to = 'missing';
    if (defect === 'key') relation.attributes.TableKey2ID = 'missing';
    if (defect === 'field') target.keys[0]!.fields = ['missing'];
    if (defect === 'ambiguous-domain')
      invalid.domains!.entries.push({ ...invalid.domains!.entries[0]! });
    const snapshot = structuredClone(invalid);
    const problems = relationshipDefinitionProblems(invalid);
    expect(
      problems.some((problem) => problem.severity === 'error' && problem.target === relation.id),
    ).toBe(true);
    expect(validateApplication({ formatVersion: 2, documents: [invalid], mappings: [] })).toEqual(
      expect.arrayContaining(problems),
    );
    expect(relationshipWriteProblems(before, invalid).length).toBeGreaterThan(0);
    expect(relationshipWriteProblems(undefined, invalid).length).toBeGreaterThan(0);
    // Lossless imported defect can remain; unrelated metadata/condition edits do not hide it.
    expect(
      relationshipWriteProblems(
        invalid,
        setRelationshipConditions(invalid, relation.id, 'text', 'text'),
      ),
    ).toEqual([]);
    expect(relationshipWriteProblems(invalid, before)).toEqual([]);
    expect(invalid).toEqual(snapshot);
  });
}
