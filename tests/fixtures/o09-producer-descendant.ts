/** Unit-owned active descendant: own uncommitted writer, never a user DB. */
import { resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sqlitePath } from '../../packages/storage/src/sqlite-path';
const file = resolve(process.argv[2] ?? '');
if (!file.startsWith(resolve('.scratch') + sep)) throw Error('Fixture file outside scratch');
// This owned child is only a real pending SQLite writer, not an application
// session. Loading SQL compatibility/runtime bindings here consumed seconds of
// the parent's unchanged readiness deadline without exercising that contract.
const db = new DatabaseSync(sqlitePath(file));
db.exec(
  'CREATE TABLE Pending(ID INTEGER PRIMARY KEY);BEGIN IMMEDIATE;INSERT INTO Pending VALUES(1)',
);
process.send?.({ pid: process.pid, file });
setInterval(() => {}, 1000);
process.on('disconnect', () => {
  /* Deliberately remain active: direct-parent kill must not count as tree cleanup. */
});
