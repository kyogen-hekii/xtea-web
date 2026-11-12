import { expect, test, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { generateModelerSqliteDdl, newDocument, newField, newTable } from '@xtea/model';
import {
  previewModelerSqlite,
  applyModelerSqlitePreview,
  compareModelerSqlite,
} from './modeler-sqlite';

function fixture() {
  const doc = newDocument('design', 'design', 'SQLite design');
  const parent = newTable('P', 'Parent');
  parent.fields = [newField('A', 'Account'), newField('B', 'Period')];
  parent.fields[0]!.type = 'INTEGER';
  parent.keys = [
    { id: 'PK', type: 'PK', fields: ['B', 'A'] },
    { id: 'SK', type: 'SK', fields: ['A'] },
  ];
  const child = newTable('C', 'Child');
  child.fields = [
    newField('X', 'LocalAccount'),
    newField('Y', 'LocalPeriod'),
    newField('V', 'Value'),
  ];
  child.fields[0]!.type = 'INTEGER';
  child.keys = [
    { id: 'FK', type: 'FK', fields: ['X', 'Y'] },
    { id: 'IX', type: 'XK', fields: ['V'], components: [{ field: 'V', ascDesc: 'D' }] },
  ];
  doc.domains = {
    format: 1,
    entries: [
      {
        id: 'DA',
        name: 'Account',
        type: 'INTEGER',
        size: 100,
        scale: 0,
        sqlExpression: 'BIGINT',
        attributes: {},
      },
      {
        id: 'DB',
        name: 'Period',
        type: 'VARCHAR',
        size: 100,
        scale: 0,
        sqlExpression: 'VARCHAR(100)',
        attributes: {},
      },
    ],
  };
  parent.fields[0]!.domainId = child.fields[0]!.domainId = 'DA';
  parent.fields[1]!.domainId = child.fields[1]!.domainId = 'DB';
  doc.tables = [parent, child];
  doc.relationships = [
    {
      id: 'R',
      from: 'P',
      to: 'C',
      type: 'REFFER',
      attributes: { TableKey1ID: 'PK', TableKey2ID: 'FK' },
    },
  ];
  return doc;
}

test('exact preview applies privately, ordered PRAGMA columns/PK/UNIQUE/index/FK match and memory DB closes each time', () => {
  const doc = fixture();
  const preview = generateModelerSqliteDdl(doc);
  expect(preview.diagnostics).toEqual([]);
  const close = vi.spyOn(DatabaseSync.prototype, 'close');
  try {
    for (let index = 0; index < 2; index++)
      expect(applyModelerSqlitePreview(doc, preview.sql)).toEqual({
        matches: true,
        differences: [],
        tables: 2,
      });
    expect(close).toHaveBeenCalledTimes(2);
  } finally {
    close.mockRestore();
  }
});

test('only the literal SQLite internal prefix is excluded, not user table names starting with sqlitex', () => {
  const doc = fixture();
  doc.tables[0]!.attributes.Alias = 'SQLITEXDESIGN';
  const preview = previewModelerSqlite(doc);
  expect(applyModelerSqlitePreview(doc, preview.sql)).toEqual({
    matches: true,
    differences: [],
    tables: 2,
  });
});

test('all original relationship directions and conditional exclusions apply and compare in real SQLite', () => {
  for (const type of ['FAMILY', 'REFFER', 'SUBTYPE'])
    for (const endpoint of ['', 'ExistWhen1', 'ExistWhen2']) {
      const doc = fixture();
      doc.relationships[0]!.type = type;
      if (endpoint) doc.relationships[0]!.attributes[endpoint] = ' ';
      if (type !== 'REFFER')
        doc.tables[1]!.keys[0] = {
          id: 'FK',
          type: type === 'FAMILY' ? 'PK' : 'SK',
          fields: type === 'FAMILY' ? ['X', 'V', 'Y'] : ['X', 'Y'],
        };
      const preview = generateModelerSqliteDdl(doc);
      expect(preview.diagnostics.filter((item) => item.severity === 'error')).toEqual([]);
      expect(applyModelerSqlitePreview(doc, preview.sql)).toEqual({
        matches: true,
        differences: [],
        tables: 2,
      });
    }
});

test('PRAGMA comparison lists a deliberately different design, including types/nullability/PK order/unique/index/FK', () => {
  const doc = fixture();
  const preview = generateModelerSqliteDdl(doc);
  const different = structuredClone(preview.structure);
  different[0]!.columns[0]!.type = 'REAL';
  different[0]!.columns[1]!.notNull = false;
  different[0]!.columns[1]!.pk = 2;
  different[0]!.uniques = [['PERIOD']];
  different[1]!.indexes[0]!.descending = [false];
  different[1]!.foreignKeys[0]!.targetColumns.reverse();
  different.push({ name: 'ABSENT', columns: [], uniques: [], indexes: [], foreignKeys: [] });
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(preview.sql);
    const result = compareModelerSqlite(db, different);
    expect(result.matches).toBe(false);
    expect(result.differences).toHaveLength(5);
    for (const label of ['テーブル', '項目', 'UNIQUE', 'INDEX', 'FOREIGN KEY'])
      expect(result.differences.some((difference) => difference.includes(label))).toBe(true);
    expect(result.differences.join('\n')).toContain('REAL');
    expect(result.differences.join('\n')).toContain('ABSENT');
  } finally {
    db.close();
  }
});

test('shared runtime defaults preserve exact decimal precision/scale and quoted function-like text', () => {
  const doc = fixture();
  const field = doc.tables[1]!.fields[2]!;
  field.type = 'DECIMAL';
  field.size = 24;
  field.scale = 2;
  field.attributes.Default = '12345678901234567890.12';
  const preview = previewModelerSqlite(doc);
  expect(preview.diagnostics).toEqual([]);
  expect(preview.sql).toContain("DEFAULT '12345678901234567890.12'");
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(preview.sql);
    db.exec('INSERT INTO "C" DEFAULT VALUES');
    expect(db.prepare('SELECT "VALUE" FROM "C"').get()!.VALUE).toBe('12345678901234567890.12');
  } finally {
    db.close();
  }
  expect(applyModelerSqlitePreview(doc, preview.sql).matches).toBe(true);
  field.type = 'VARCHAR';
  field.scale = 0;
  field.size = 100;
  field.attributes.Default = "'xtea_foo('";
  expect(previewModelerSqlite(doc).sql).toContain("DEFAULT 'xtea_foo('");
  field.type = 'DOUBLE';
  field.attributes.Default = 'RAND()';
  const refused = previewModelerSqlite(doc);
  expect(refused.sql).toBe('');
  expect(refused.diagnostics.some((item) => item.severity === 'error')).toBe(true);
  expect(field.attributes.Default).toBe('RAND()');
});

test('invalid or tampered SQL is refused before opening; failed application destroys its private memory DB', () => {
  const doc = fixture();
  const preview = generateModelerSqliteDdl(doc);
  const close = vi.spyOn(DatabaseSync.prototype, 'close');
  try {
    expect(() =>
      applyModelerSqlitePreview(doc, preview.sql + "ATTACH DATABASE 'other' AS other;"),
    ).toThrow('変更');
    expect(close).not.toHaveBeenCalled();
    doc.tables[0]!.attributes.Alias = 'sqlite_forbidden';
    const invalid = generateModelerSqliteDdl(doc);
    expect(invalid.sql).not.toBe('');
    expect(() => applyModelerSqlitePreview(doc, invalid.sql)).toThrow('適用に失敗');
    expect(close).toHaveBeenCalledTimes(1);
    expect(applyModelerSqlitePreview(fixture(), preview.sql).matches).toBe(true);
    expect(close).toHaveBeenCalledTimes(2);
  } finally {
    close.mockRestore();
  }
});
