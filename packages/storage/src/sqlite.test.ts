import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { bindTransactionGuard, endTransaction, onTransactionRollback, transaction } from './sqlite';

test('non-SQL effects follow connection checkpoints, not released inner savepoints', () => {
  const a = new DatabaseSync(':memory:');
  const b = new DatabaseSync(':memory:');
  const restored: string[] = [];
  try {
    a.exec('BEGIN; SAVEPOINT nested');
    b.exec('BEGIN');
    onTransactionRollback(a, () => restored.push('a1'));
    onTransactionRollback(a, () => restored.push('a2'));
    onTransactionRollback(b, () => restored.push('b'));
    a.exec('RELEASE nested');
    expect(restored).toEqual([]);
    endTransaction(a, false);
    expect(restored).toEqual(['a2', 'a1']);
    endTransaction(b, true);
    b.exec('BEGIN');
    endTransaction(b, false);
    expect(restored).toEqual(['a2', 'a1']);
  } finally {
    a.close();
    b.close();
  }
});

test('trusted connection guard prevents a revoked transaction checkpoint and restores non-SQL effects', () => {
  for (const failureAt of [1, 2]) {
    const db = new DatabaseSync(':memory:');
    let restored = false,
      calls = 0;
    try {
      db.exec('CREATE TABLE item(id INTEGER)');
      bindTransactionGuard(db, () => {
        if (++calls === failureAt) throw Error('revoked');
      });
      expect(() =>
        transaction(db, () => {
          db.exec('INSERT INTO item VALUES (1)');
          onTransactionRollback(db, () => {
            restored = true;
          });
        }),
      ).toThrow('revoked');
      expect(db.isTransaction).toBe(false);
      expect(db.prepare('SELECT * FROM item').all()).toEqual([]);
      expect(restored).toBe(true);
      bindTransactionGuard(db);
      transaction(db, () => db.exec('INSERT INTO item VALUES (2)'));
      expect(db.prepare('SELECT * FROM item').all()).toEqual([{ id: 2 }]);
    } finally {
      db.close();
    }
  }
});

test('failed SQL commit retains rollback effects until a successful checkpoint', () => {
  const db = new DatabaseSync(':memory:');
  let restored = false;
  try {
    db.exec(`
      PRAGMA foreign_keys=ON;
      CREATE TABLE parent(id INTEGER PRIMARY KEY);
      CREATE TABLE child(id INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED);
      BEGIN;
      INSERT INTO child VALUES (1);
    `);
    onTransactionRollback(db, () => {
      restored = true;
    });
    expect(() => endTransaction(db, true)).toThrow('FOREIGN KEY constraint failed');
    expect(restored).toBe(false);
    expect(db.isTransaction).toBe(true);
    endTransaction(db, false);
    expect(restored).toBe(true);
    expect(db.prepare('SELECT * FROM child').all()).toEqual([]);
  } finally {
    db.close();
  }
});
