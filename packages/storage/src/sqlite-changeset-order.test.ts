import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { orderChangesetInserts } from './sqlite-changeset-order';

test('workspace changesets keep the local INSERT order and the original conflict checks', () => {
  using local = new DatabaseSync(':memory:');
  using main = new DatabaseSync(':memory:');
  const schema = 'CREATE TABLE items (id TEXT NOT NULL PRIMARY KEY, value BLOB, n INTEGER)';
  for (const db of [local, main]) {
    db.exec(schema);
    db.exec("INSERT INTO items VALUES ('read', x'00', 1)");
  }
  using session = local.createSession();
  local.exec("UPDATE items SET value=x'23' WHERE id='read'");
  const insert = local.prepare('INSERT INTO items VALUES (?, ?, ?)');
  const ids = Array.from({ length: 40 }, (_, i) => `key-${39 - i}`);
  for (const id of ids) insert.run(id, Buffer.alloc(155, 0xe9), 9007199254740993n);
  const sql = 'SELECT id, hex(value) AS value, CAST(n AS TEXT) AS n FROM items ORDER BY rowid';
  const delta = orderChangesetInserts(local, session.changeset());
  expect(main.applyChangeset(delta)).toBe(true);
  expect(main.prepare(sql).all()).toEqual(local.prepare(sql).all());
  expect(main.applyChangeset(delta)).toBe(false);
});
