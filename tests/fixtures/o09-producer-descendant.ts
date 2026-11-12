/** Unit-owned active descendant: own uncommitted writer, never a user DB. */
import { resolve, sep } from 'node:path';
import { openDatabase } from '../../packages/storage/src/sqlite';
const file = resolve(process.argv[2] ?? '');
if (!file.startsWith(resolve('.scratch') + sep)) throw Error('Fixture file outside scratch');
const db = openDatabase(file);
db.exec(
  'CREATE TABLE Pending(ID INTEGER PRIMARY KEY);BEGIN IMMEDIATE;INSERT INTO Pending VALUES(1)',
);
process.send?.({ pid: process.pid, file });
setInterval(() => {}, 1000);
process.on('disconnect', () => {
  /* Deliberately remain active: direct-parent kill must not count as tree cleanup. */
});
