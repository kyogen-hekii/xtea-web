import { expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { runBoundedOperatorRead } from './application-operator-isolate';

// Exercise production transfer ceilings, not widened test-time guest deadlines.
test('TableOperator read returns 1001 complete rows; 100001 rows refuse as a whole and the connection recovers', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE rows (id INTEGER PRIMARY KEY);
      INSERT INTO rows WITH RECURSIVE n(id) AS (SELECT 1 UNION ALL SELECT id+1 FROM n WHERE id<100001) SELECT id FROM n;`);
    const rows = runBoundedOperatorRead(db, 'SELECT id FROM rows WHERE id<=1001 ORDER BY id');
    expect(rows).toHaveLength(1001);
    expect(rows[1000]).toEqual({ id: '1001' });
    expect(() => runBoundedOperatorRead(db, 'SELECT id FROM rows')).toThrow('リソース制限');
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
    expect(db.prepare('SELECT COUNT(*) AS n FROM cells').get()!.n).toBe(2);
    expect(runBoundedOperatorRead(db, 'SELECT length(value) AS n FROM cells LIMIT 1')).toEqual([
      { n: '8000001' },
    ]);
  } finally {
    db.close();
  }
});
