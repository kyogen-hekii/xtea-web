import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import {
  bindTransactionGuard,
  closeDatabase,
  endTransaction,
  onTransactionRollback,
  openDatabase,
  transaction,
} from './sqlite';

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

test('I05 C5: failed SQL commit retains rollback effects until a successful checkpoint', () => {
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

for (const code of ['SQLITE_BUSY', 'SQLITE_IOERR'])
  test(`I05 C5/C6: ${code} during commit preserves or restores effects according to SQLite transaction state`, () => {
    for (const implicitRollback of [false, true]) {
      const db = new DatabaseSync(':memory:');
      const restored: string[] = [];
      const exec = db.exec.bind(db);
      db.exec('CREATE TABLE item(id INTEGER); BEGIN; INSERT INTO item VALUES (1)');
      onTransactionRollback(db, () => restored.push('restored'));
      const failure = Object.assign(new Error(code), { code });
      const mock = vi.spyOn(db, 'exec').mockImplementation((sql) => {
        if (sql === 'COMMIT') {
          if (implicitRollback) exec('ROLLBACK');
          throw failure;
        }
        return exec(sql);
      });
      try {
        expect(() => endTransaction(db, true)).toThrow(failure);
        expect(db.isTransaction).toBe(!implicitRollback);
        expect(restored).toEqual(implicitRollback ? ['restored'] : []);
        endTransaction(db, false);
        expect(restored).toEqual(['restored']);
        expect(db.prepare('SELECT * FROM item').all()).toEqual([]);
        mock.mockRestore();
        transaction(db, () => db.exec('INSERT INTO item VALUES (2)'));
        expect(db.prepare('SELECT * FROM item').all()).toEqual([{ id: 2 }]);
      } finally {
        mock.mockRestore();
        closeDatabase(db);
      }
    }
  });

test('I05 C6: operation auto-rollback and a throwing effect restore every sibling exactly once', () => {
  const db = new DatabaseSync(':memory:');
  const restored: string[] = [];
  try {
    db.exec('CREATE TABLE item(id INTEGER)');
    expect(() =>
      transaction(db, () => {
        db.exec('INSERT INTO item VALUES (1)');
        onTransactionRollback(db, () => restored.push('first'));
        onTransactionRollback(db, () => {
          restored.push('broken');
          throw Error('effect cleanup');
        });
        onTransactionRollback(db, () => restored.push('last'));
        // Emulate SQLite's automatic transaction rollback on an I/O error.
        db.exec('ROLLBACK');
        throw Error('SQLITE_IOERR');
      }),
    ).toThrow('SQLite transaction and rollback failed');
    expect(restored).toEqual(['last', 'broken', 'first']);
    expect(db.isTransaction).toBe(false);
    endTransaction(db, false);
    expect(restored).toHaveLength(3);
    expect(db.prepare('SELECT * FROM item').all()).toEqual([]);
  } finally {
    closeDatabase(db);
  }
});

test('I05 C4/C6: disposal closes SQL despite callback or SQL rollback failure', () => {
  for (const sqlFailure of [false, true]) {
    const db = new DatabaseSync(':memory:');
    const restored: string[] = [];
    db.exec('BEGIN');
    onTransactionRollback(db, () => restored.push('last'));
    onTransactionRollback(db, () => {
      restored.push('broken');
      if (!sqlFailure) throw Error('callback failed');
    });
    const exec = db.exec.bind(db);
    const mock = vi.spyOn(db, 'exec').mockImplementation((sql) => {
      if (sqlFailure && sql === 'ROLLBACK') throw Error('rollback I/O failure');
      return exec(sql);
    });
    try {
      expect(() => closeDatabase(db)).toThrow(sqlFailure ? 'rollback I/O' : 'callback failed');
      expect(db.isOpen).toBe(false);
      expect(restored).toEqual(['broken', 'last']);
      closeDatabase(db);
      expect(restored).toHaveLength(2);
    } finally {
      mock.mockRestore();
      if (db.isOpen) db.close();
    }
  }
});

test('I05 C7: actual SQLITE_BUSY on BEGIN/COMMIT retains only the owning transaction and permits explicit fresh retry', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-i05-busy-'));
  const writer = new DatabaseSync(join(root, 'data.sqlite3'), { timeout: 0 });
  const other = new DatabaseSync(join(root, 'data.sqlite3'), { timeout: 0 });
  let restored = 0;
  try {
    writer.exec('CREATE TABLE item(id INTEGER); INSERT INTO item VALUES (1)');
    other.exec('BEGIN IMMEDIATE');
    expect(() => transaction(writer, () => writer.exec('INSERT INTO item VALUES (2)'))).toThrow(
      /locked/,
    );
    expect(writer.isTransaction).toBe(false);
    expect(other.isTransaction).toBe(true);
    other.exec('ROLLBACK; BEGIN; SELECT * FROM item');
    writer.exec('BEGIN IMMEDIATE; INSERT INTO item VALUES (2)');
    onTransactionRollback(writer, () => restored++);
    expect(() => endTransaction(writer, true)).toThrow(/locked/);
    expect(writer.isTransaction).toBe(true);
    expect(restored).toBe(0);
    endTransaction(writer, false);
    expect(restored).toBe(1);
    expect(other.prepare('SELECT * FROM item').all()).toEqual([{ id: 1 }]);
    other.exec('ROLLBACK');
    transaction(writer, () => writer.exec('INSERT INTO item VALUES (3)'));
    expect(other.prepare('SELECT * FROM item').all()).toEqual([{ id: 1 }, { id: 3 }]);
  } finally {
    closeDatabase(writer);
    closeDatabase(other);
    rmSync(root, { recursive: true, force: true });
  }
});

test('connection ownership initialization runs before recovery and closes on failure', () => {
  const opened: DatabaseSync[] = [];
  expect(() =>
    openDatabase(':memory:', false, (db) => {
      opened.push(db);
      throw Error('scope initialization failure');
    }),
  ).toThrow('scope initialization failure');
  expect(opened[0]?.isOpen).toBe(false);
});

test('I05 C4: PRAGMA setup failure closes the newly opened connection', () => {
  const original = DatabaseSync.prototype.exec;
  const opened: DatabaseSync[] = [];
  const mock = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (
    this: DatabaseSync,
    sql,
  ) {
    opened.push(this);
    if (sql === 'PRAGMA foreign_keys = ON') throw Error('initialization I/O failure');
    return original.call(this, sql);
  });
  try {
    expect(() => openDatabase(':memory:')).toThrow('initialization I/O failure');
    expect(opened[0]?.isOpen).toBe(false);
  } finally {
    mock.mockRestore();
  }
});
