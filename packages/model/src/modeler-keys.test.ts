import { expect, test } from 'vitest';
import {
  addTableKey,
  addKeyComponent,
  moveKeyComponent,
  removeTableKey,
  keyDeleteBlock,
  keyComponentAddBlock,
  keyDefinitionProblems,
  keyRelationshipProblems,
  newDocument,
  newField,
  newTable,
  setPrimaryKeyFields,
  type ModelDocument,
} from './index';

function fixture(): ModelDocument {
  const doc = newDocument('design', 'D', 'Keys');
  const a = newTable('A', 'A');
  a.fields = ['a', 'b', 'c'].map((id) => ({ ...newField(id, id), domainId: id }));
  a.keys = [
    { type: 'PK', id: '1', fields: ['a'], sortKey: '' },
    {
      type: 'SK',
      id: '2',
      fields: ['a', 'b'],
      sortKey: '010',
      attributes: { Unknown: 'key' },
      components: [
        { field: 'a', sortKey: '0070', ascDesc: 'Z', attributes: { Unknown: 'a' } },
        { field: 'b', sortKey: '0090', ascDesc: 'D', attributes: { Unknown: 'b' } },
      ],
    },
  ];
  const b = { ...structuredClone(a), id: 'B' };
  doc.tables = [a, b];
  doc.relationships = [
    {
      id: 'R',
      from: 'A',
      to: 'B',
      type: 'SUBTYPE',
      attributes: { TableKey1ID: '2', TableKey2ID: '2' },
    },
  ];
  return doc;
}

test('native reorder preserves aligned component metadata and works on relationship-used keys', () => {
  const doc = fixture();
  const a = doc.tables[0]!;
  const before = structuredClone(a);
  const moved = moveKeyComponent(a, a.keys[1]!, 1, 0);
  expect(moved.keys[1]).toEqual({
    ...a.keys[1],
    fields: ['b', 'a'],
    components: [
      { field: 'b', sortKey: '0010', ascDesc: 'D', attributes: { Unknown: 'b' } },
      { field: 'a', sortKey: '0020', ascDesc: 'Z', attributes: { Unknown: 'a' } },
    ],
  });
  expect(a).toEqual(before);
  expect(keyDefinitionProblems(moved)).toEqual([]);
  expect(addKeyComponent(doc.relationships, moved, moved.keys[1]!, 'c')).toBe(moved);
  for (const [from, to] of [
    [0, 0],
    [-1, 0],
    [0, 3],
    [0.5, 1],
  ])
    expect(moveKeyComponent(a, a.keys[1]!, from!, to!)).toBe(a);
  const legacy = { ...a, keys: [{ type: 'SK', fields: ['a', 'b'] }] };
  expect(moveKeyComponent(legacy, legacy.keys[0]!, 0, 1).keys[0]).toEqual({
    type: 'SK',
    fields: ['b', 'a'],
    components: [
      { field: 'b', sortKey: '0010' },
      { field: 'a', sortKey: '0020' },
    ],
  });
});

test('PK deletion, referenced deletion, duplicate/unknown members and ambiguous PK edits are refused', () => {
  const doc = fixture();
  const a = doc.tables[0]!;
  expect(removeTableKey([], a, a.keys[0]!)).toBe(a);
  expect(keyDeleteBlock([], a.id, a.keys[0]!)).toContain('PK');
  expect(removeTableKey(doc.relationships, a, a.keys[1]!)).toBe(a);
  expect(removeTableKey([], a, a.keys[1]!).keys).toEqual([a.keys[0]]);
  expect(keyComponentAddBlock(a, a.keys[1]!, 'a')).toContain('既に');
  expect(keyComponentAddBlock(a, a.keys[1]!, 'missing')).toContain('一意');
  for (const fields of [['a', 'a'], ['missing']])
    expect(setPrimaryKeyFields([], a, fields)).toBe(a);
  const ambiguous = { ...a, fields: [...a.fields, newField('c', 'duplicate')] };
  expect(addKeyComponent([], ambiguous, ambiguous.keys[1]!, 'c')).toBe(ambiguous);
  expect(addTableKey(a, 'toString')).toBe(a);
});

test('relationship endpoints reject XK, FK/FK, empty keys, duplicate IDs and unequal FK arity', () => {
  const doc = fixture();
  expect(keyRelationshipProblems(doc)).toEqual([]);
  doc.tables[1]!.keys[1]!.type = 'XK';
  expect(keyRelationshipProblems(doc).some((p) => p.code === 'type')).toBe(true);
  doc.tables[0]!.keys[1]!.type = 'FK';
  doc.tables[1]!.keys[1]!.type = 'FK';
  expect(
    keyRelationshipProblems(doc)
      .map((p) => p.message)
      .join(),
  ).toContain('FK同士');
  doc.tables[0]!.keys[1]!.type = 'SK';
  doc.tables[1]!.keys[1]!.fields = ['a'];
  expect(
    keyRelationshipProblems(doc)
      .map((p) => p.message)
      .join(),
  ).toContain('構成項目数');
  doc.tables[1]!.keys[1]!.fields = [];
  expect(
    keyRelationshipProblems(doc)
      .map((p) => p.message)
      .join(),
  ).toContain('空');
  doc.tables[1]!.keys.push({ type: 'SK', id: '2', fields: ['a'] });
  expect(keyRelationshipProblems(doc).some((p) => p.code === 'endpoint')).toBe(true);
});

test('key defects carry rule/member/owner identities, and every excess PK is counted', () => {
  const table = fixture().tables[0]!;
  table.keys.push({ type: 'SK', id: '3', fields: ['a', 'a'] });
  const duplicate = keyDefinitionProblems(table).find(
    (p) => p.constraint?.rule === 'duplicate-member',
  );
  expect(duplicate?.constraint).toEqual({
    rule: 'duplicate-member',
    key: { id: '3', definition: table.keys[2] },
    member: 'a',
  });
  table.keys.push({ type: 'PK', id: '4', fields: ['b'] }, { type: 'PK', id: '5', fields: ['c'] });
  expect(
    keyDefinitionProblems(table).filter((p) => p.constraint?.rule === 'primary-count'),
  ).toHaveLength(2);
  const legacy = { type: 'SK', fields: ['a', 'a'], attributes: { Unknown: 'keep' } };
  table.keys.push(legacy);
  expect(
    keyDefinitionProblems(table)
      .filter((p) => p.constraint?.rule === 'duplicate-member')
      .at(-1)?.constraint?.key,
  ).toEqual({ definition: legacy });
});

test('domain identity warnings use order-independent multisets, not names or SQL types', () => {
  const doc = fixture();
  doc.tables[1]!.keys[1]!.fields.reverse();
  expect(keyRelationshipProblems(doc)).toEqual([]);
  doc.tables[1]!.fields[1]!.domainId = 'a';
  expect(keyRelationshipProblems(doc)).toEqual([
    expect.objectContaining({ code: 'domain', severity: 'warning' }),
  ]);
});
