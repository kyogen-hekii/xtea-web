import { expect, test } from 'vitest';
import {
  assignFieldDomain,
  deleteDomain,
  domainUses,
  domainChangeIssues,
  previewBulkDomainAssignment,
  newDocument,
  newField,
  newTable,
  previewDomainChange,
  validateApplication,
} from './index';

const domain = (id: string) => ({
  id,
  name: id,
  type: 'String',
  size: 10,
  scale: 0,
  sqlExpression: 'VARCHAR(10)',
  attributes: { Keep: 'raw' },
});
test('stable identities, multi-table propagation and relationship revalidation without mutation', () => {
  const doc = newDocument('design', 'D', 'design');
  const a = newTable('A', 'A');
  a.fields = [newField('F', 'F')];
  const b = newTable('B', 'B');
  b.fields = [newField('F', 'F')];
  b.references = [
    {
      id: 'R',
      target: 'A',
      alias: '',
      fields: ['F'],
      targetFields: ['F'],
      displayFields: [],
      enforce: true,
      attributes: {},
    },
  ];
  doc.tables = [a, b];
  doc.domains!.entries = [domain('one'), domain('two')];
  const linked = assignFieldDomain(assignFieldDomain(doc, 'A', 'F', 'one'), 'B', 'F', 'one');
  expect(domainUses(linked, 'one')).toEqual([
    { table: 'A', field: 'F' },
    { table: 'B', field: 'F' },
  ]);
  const preview = previewDomainChange(
    linked,
    {
      ...domain('one'),
      type: 'Number',
      size: 6,
      scale: 2,
      sqlExpression: 'NUMERIC(6,2)',
    },
    'edit',
  );
  expect(preview.issues).toEqual([]);
  expect(preview.document.tables.map((t) => t.fields[0])).toMatchObject([
    { type: 'Number', size: 6, scale: 2, domainId: 'one' },
    { type: 'Number', size: 6, scale: 2, domainId: 'one' },
  ]);
  expect(linked.tables[0]!.fields[0]!.type).toBe('String'); // cancellation discards preview
  expect(preview.document.domains!.entries[1]).toEqual(domain('two'));
  expect(() => deleteDomain(linked, 'one')).toThrow(/使用中/);
  expect(deleteDomain(linked, 'two').domains!.entries).toEqual([domain('one')]);
  const invalid = {
    ...linked,
    tables: [
      { ...linked.tables[0]!, fields: [{ ...linked.tables[0]!.fields[0]!, domainId: 'absent' }] },
      linked.tables[1]!,
    ],
  };
  expect(
    validateApplication({ formatVersion: 2, documents: [invalid], mappings: [] }).some((issue) =>
      issue.message.includes('データタイプ参照'),
    ),
  ).toBe(true);
  expect(() => assignFieldDomain(doc, 'A', 'F', 'absent')).toThrow();
  // Create must never turn into an edit just because the typed ID already exists.
  expect(() =>
    previewDomainChange(linked, { ...domain('one'), size: 100, attributes: {} }, 'create'),
  ).toThrow(/既に使用/);
  expect(linked.domains!.entries[0]!.attributes).toEqual({ Keep: 'raw' });
  expect(linked.tables.map((table) => table.fields[0]!.size)).toEqual([10, 10]);
  expect(() => previewDomainChange(linked, domain('missing'), 'edit')).toThrow(/見つかりません/);
  const created = previewDomainChange(linked, domain('third'), 'create').document;
  expect(created.domains!.entries).toEqual([...linked.domains!.entries, domain('third')]);
  expect(created.tables).toEqual(linked.tables);
  const broken = {
    ...linked,
    tables: [
      linked.tables[0]!,
      { ...linked.tables[1]!, references: [{ ...b.references[0]!, targetFields: ['missing'] }] },
    ],
  };
  expect(
    previewDomainChange(broken, { ...domain('one'), size: 5 }, 'edit').issues.some((issue) =>
      issue.message.includes('参照先'),
    ),
  ).toBe(true);
});

test('bulk reassigns only selected uses; previews physical reference mismatch and malformed mappings', () => {
  const doc = newDocument('design', 'D', 'design');
  const a = newTable('A', 'A');
  const b = newTable('B', 'B');
  a.fields = [{ ...newField('X', 'X'), attributes: { Hidden: 'yes' } }];
  b.fields = [newField('Y', 'Y'), newField('Z', 'Z')];
  doc.tables = [a, b];
  doc.domains!.entries = [domain('one'), { ...domain('two'), type: 'Number', size: 8 }];
  let linked = assignFieldDomain(doc, 'A', 'X', 'one');
  linked = assignFieldDomain(linked, 'B', 'Y', 'one');
  linked = assignFieldDomain(linked, 'B', 'Z', 'one');
  b.references = [
    {
      id: 'R',
      target: 'A',
      alias: '',
      fields: ['Y'],
      targetFields: ['X'],
      displayFields: [],
      enforce: true,
      attributes: {},
    },
  ];
  linked.tables[1]!.references = b.references;
  const preview = previewBulkDomainAssignment(linked, 'one', 'two', [{ table: 'B', field: 'Y' }]);
  expect(preview.issues.map((i) => i.message)).toContain(
    '参照 R: Y → X の型・桁・小数が一致しません。',
  );
  expect(preview.document.tables[1]!.fields).toMatchObject([
    { id: 'Y', domainId: 'two', type: 'Number', size: 8 },
    { id: 'Z', domainId: 'one', type: 'String', size: 10 },
  ]);
  expect(preview.document.tables[0]!.fields[0]!.attributes).toEqual({ Hidden: 'yes' });
  expect(linked.tables[1]!.fields[0]!.domainId).toBe('one');
  expect(() =>
    previewBulkDomainAssignment(linked, 'one', 'two', [{ table: 'B', field: 'missing' }]),
  ).toThrow(/選択項目/);
  expect(() =>
    previewBulkDomainAssignment(linked, 'one', 'two', [
      { table: 'B', field: 'Y' },
      { table: 'B', field: 'Y' },
    ]),
  ).toThrow(/選択項目/);
  expect(() =>
    previewBulkDomainAssignment(linked, 'one', 'missing', [{ table: 'B', field: 'Y' }]),
  ).toThrow(/一意/);
  linked.relationships = [
    {
      id: 'REL',
      type: 'REFFER',
      from: 'A',
      to: 'B',
      attributes: { TableKey1ID: 'missing', TableKey2ID: 'missing' },
    },
  ];
  expect(
    domainChangeIssues(linked).some((i) => i.target === 'REL' && i.message.includes('端点キーID')),
  ).toBe(true);
  linked.tables[0]!.keys = [{ id: 'K1', type: 'PK', fields: ['X'] }];
  linked.tables[1]!.keys = [{ id: 'K2', type: 'FK', fields: ['Y'] }];
  linked.relationships[0]!.attributes = { TableKey1ID: 'K1', TableKey2ID: 'K2' };
  expect(
    domainChangeIssues(linked).some((i) => i.target === 'REL' && i.message.includes('端点キーID')),
  ).toBe(false);
  linked.tables[1]!.fields[0]!.size = 9;
  expect(
    domainChangeIssues(linked).some(
      (i) => i.target === 'REL' && i.message.includes('型・桁・小数'),
    ),
  ).toBe(true);
  linked.tables[1]!.keys[0]!.fields.push('Z');
  linked.tables[1]!.fields[1]!.domainId = 'one';
  expect(
    domainChangeIssues(linked).some((i) => i.target === 'REL' && i.message.includes('曖昧')),
  ).toBe(true);
});

test('field-originated creation checks final assignment and relation cardinality; FAMILY superset stays valid', () => {
  const doc = newDocument('design', 'D', 'design');
  const from = newTable('FROM', 'FROM');
  const to = newTable('TO', 'TO');
  from.fields = [newField('A', 'A')];
  to.fields = [newField('B', 'B'), newField('C', 'C')];
  doc.tables = [from, to];
  doc.domains!.entries = [domain('D1'), domain('D2')];
  let linked = assignFieldDomain(doc, 'FROM', 'A', 'D1');
  linked = assignFieldDomain(linked, 'TO', 'B', 'D1');
  linked = assignFieldDomain(linked, 'TO', 'C', 'D2');
  linked.tables[0]!.keys = [{ id: '1', type: 'PK', fields: ['A'] }];
  linked.tables[1]!.keys = [{ id: '2', type: 'FK', fields: ['B', 'C'] }];
  linked.relationships = [
    {
      id: 'R',
      type: 'REFFER',
      from: 'FROM',
      to: 'TO',
      attributes: { TableKey1ID: '1', TableKey2ID: '2' },
    },
  ];
  expect(
    domainChangeIssues(linked).some((i) => i.target === 'R' && i.message.includes('項目数')),
  ).toBe(true);
  // Changing only the documented target key kind makes the strict superset a valid FAMILY.
  linked.tables[1]!.keys[0]!.type = 'SK';
  linked.relationships[0]!.type = 'FAMILY';
  expect(domainChangeIssues(linked).filter((i) => i.target === 'R')).toEqual([]);
  linked.tables[1]!.keys[0]!.fields = ['B'];
  linked.relationships[0]!.type = 'SUBTYPE';
  expect(domainChangeIssues(linked).filter((i) => i.target === 'R')).toEqual([]);
  const changed = previewDomainChange(
    linked,
    { ...domain('D3'), type: 'Number', size: 9 },
    'create',
    { table: 'FROM', field: 'A' },
  );
  expect(changed.uses).toEqual([{ table: 'FROM', field: 'A' }]);
  expect(changed.document.tables[0]!.fields[0]).toMatchObject({
    domainId: 'D3',
    type: 'Number',
    size: 9,
  });
  expect(changed.issues.some((i) => i.target === 'R' && i.message.includes('対応'))).toBe(true);
  expect(linked.tables[0]!.fields[0]!.domainId).toBe('D1'); // cancel leaves old candidate intact
  expect(linked.domains!.entries).toHaveLength(2);
  expect(() =>
    previewDomainChange(linked, domain('D3'), 'create', { table: 'FROM', field: 'missing' }),
  ).toThrow(/一意/);
  const orphan = {
    ...linked,
    tables: linked.tables.map((table) => ({
      ...table,
      fields: table.fields.map((field) =>
        field.id === 'C' ? { ...field, domainId: 'ORPHAN' } : field,
      ),
    })),
  };
  expect(() => previewDomainChange(orphan, domain('ORPHAN'), 'create')).toThrow(/未解決/);
});
