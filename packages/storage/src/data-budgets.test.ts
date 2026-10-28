import { expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { runBoundedOperatorRead } from './application-operator-isolate';
import { __sqliteHelperTest as helper } from './sqlite-helper';

function errorText(operation: () => unknown) {
  try {
    operation();
  } catch (error) {
    return String(error);
  }
  throw new Error('Expected an error');
}

// Exercise production transfer ceilings, not widened test-time guest deadlines.
test('the 128 MB snapshot ceiling rejects before attempting serialization', () => {
  const fake = {
    prepare(sql: string) {
      if (sql === 'PRAGMA database_list') return { all: () => [{ name: 'main' }] };
      if (sql === 'PRAGMA page_count') return { get: () => ({ page_count: 31_251 }) };
      if (sql === 'PRAGMA page_size') return { get: () => ({ page_size: 4_096 }) };
      throw new Error('Unexpected query: ' + sql);
    },
    serialize() {
      throw new Error('Oversized snapshot must not be serialized');
    },
  } as unknown as DatabaseSync;
  expect(() => runBoundedOperatorRead(fake, 'SELECT 1')).toThrow(
    'TableOperator SQL: DBスナップショットのリソース制限を超えました。',
  );
});

test('TableOperator read returns 1001 complete rows; 100001 rows refuse as a whole and the connection recovers', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE rows (id INTEGER PRIMARY KEY);
      INSERT INTO rows WITH RECURSIVE n(id) AS (SELECT 1 UNION ALL SELECT id+1 FROM n WHERE id<100001) SELECT id FROM n;`);
    const rows = runBoundedOperatorRead(db, 'SELECT id FROM rows WHERE id<=1001 ORDER BY id');
    expect(rows).toHaveLength(1001);
    expect(rows[1000]).toEqual({ id: '1001' });
    expect(() => runBoundedOperatorRead(db, 'SELECT id FROM rows')).toThrow('リソース制限');
    const persistentError = errorText(() => runBoundedOperatorRead(db, 'SELECT id FROM rows'));
    helper.fallbackOnce();
    expect(errorText(() => runBoundedOperatorRead(db, 'SELECT id FROM rows'))).toBe(
      persistentError,
    );
    expect(db.prepare('SELECT COUNT(*) AS n FROM rows').get()!.n).toBe(100001);
    expect(runBoundedOperatorRead(db, 'SELECT id FROM rows WHERE id=100001')).toEqual([
      { id: '100001' },
    ]);
  } finally {
    db.close();
  }
});

test('TableOperator 16M transfer-text ceiling refuses without partial result and subsequent reads still work', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE cells (value TEXT)');
    const value = 'x'.repeat(8_000_001);
    const insert = db.prepare('INSERT INTO cells VALUES (?)');
    insert.run(value);
    insert.run(value);
    expect(() => runBoundedOperatorRead(db, 'SELECT value FROM cells')).toThrow('リソース制限');
    const persistentError = errorText(() => runBoundedOperatorRead(db, 'SELECT value FROM cells'));
    helper.fallbackOnce();
    expect(errorText(() => runBoundedOperatorRead(db, 'SELECT value FROM cells'))).toBe(
      persistentError,
    );
    expect(db.prepare('SELECT COUNT(*) AS n FROM cells').get()!.n).toBe(2);
    expect(runBoundedOperatorRead(db, 'SELECT length(value) AS n FROM cells LIMIT 1')).toEqual([
      { n: '8000001' },
    ]);
  } finally {
    db.close();
  }
});

test('the 24 MB encoded reply ceiling keeps the one-shot error and never returns a partial row', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE cells (value TEXT)');
    db.prepare('INSERT INTO cells VALUES (?)').run('\u0001'.repeat(4_000_001));
    const sql = 'SELECT value FROM cells';
    const error = errorText(() => runBoundedOperatorRead(db, sql));
    expect(error).toContain('SQLite隔離実行に失敗しました');
    expect(error).toContain('ENOBUFS');
    helper.fallbackOnce();
    expect(errorText(() => runBoundedOperatorRead(db, sql))).toBe(error);
    expect(runBoundedOperatorRead(db, 'SELECT length(value) AS n FROM cells')).toEqual([
      { n: '4000001' },
    ]);
  } finally {
    db.close();
  }
});
