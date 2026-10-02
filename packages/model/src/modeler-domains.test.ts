import { expect, test } from 'vitest';
import {
  assignFieldDomain,
  deleteDomain,
  domainUses,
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
