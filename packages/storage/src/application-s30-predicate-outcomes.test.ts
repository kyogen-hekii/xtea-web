import { afterEach, expect, test, vi } from 'vitest';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { s30PredicateAudit } from '../../../tests/fixtures/s30-predicate-audit';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as q } from './application-store';
import { openDatabase } from './sqlite';
import * as consoleProcess from './sql-console-process';

const entries: { store: ProjectStore; path: string; db?: ReturnType<typeof openDatabase> }[] = [];
afterEach(async () => {
  for (const entry of entries.splice(0)) {
    try {
      await entry.store.closeExecutions();
    } finally {
      entry.db?.close();
      rmSync(entry.path, { recursive: true, force: true });
    }
  }
});
async function setup(imported: boolean) {
  const model = s30PredicateAudit(imported);
  const path = mkdtempSync(join(tmpdir(), 'xtea-s30-audit-'));
  const store = new ProjectStore(path);
  const id = store.create({ name: 'Predicate outcomes' }).id;
  const entry: (typeof entries)[number] = { store, path };
  entries.push(entry); // Cleanup is registered before apply/setup can fail.
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  const db = (entry.db = openDatabase(join(path, id, 'data.sqlite3')));
  const table = q(physicalTable(db, model.document.id, model.table.id));
  const sql = (
    text: string,
    confirmed = false,
    options: Parameters<ProjectStore['consoleSQL']>[4] = {},
  ) => store.consoleSQL(id, { document: '', id: '' }, text, confirmed, options);
  await sql(
    `INSERT INTO ${table}(ID,S,A,B) VALUES(1,' x  ','1.25',X'ff0080'),(2,NULL,'2.50',X''),(3,'excluded','9.00',NULL)`,
    true,
  );

  // Exercise S30 through the actual saved/imported definition reader first.
  // E18 intentionally executes raw SQLite SQL, not generated internal S30 SQL:
  // do not pretend the console exposes Derby's catalog or byte concatenation.
  expect(
    store
      .applicationList(id, model.list.id, {})
      .records.map((record) => record.values[model.table.id + '.ID']),
  ).toEqual(['1', '2']);
  const selection = `SELECT ID FROM ${table} WHERE LENGTH(B)>=0 AND COALESCE(NULLIF(TRIM(S),'missing'),'fallback') IN('x','fallback')`;
  const read = () =>
    sql(`SELECT ID,S,A,hex(B) AS BYTES FROM ${table} WHERE ID IN(${selection}) ORDER BY ID`);
  const snapshot = () => ({
    application: store.application(id),
    schema: db.prepare('SELECT * FROM sqlite_schema ORDER BY type,name').all(),
    tables: db
      .prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
      .all()
      .map((row) => [
        row.name,
        db.prepare('SELECT * FROM ' + q(String(row.name)) + ' ORDER BY rowid').all(),
      ]),
    backups: readdirSync(join(path, id, 'backups')).sort(),
  });
  return {
    ...model,
    path,
    store,
    id,
    db,
    table,
    tableId: model.table.id,
    sql,
    selection,
    read,
    snapshot,
  };
}
const expectedRows = [
  ['1', ' x  ', '1.25', 'FF0080'],
  ['2', null, '2.50', ''],
];

test.each([false, true])('S30 E18 normal authored/imported %s', async (imported) => {
  const f = await setup(imported);
  const before = f.snapshot();
  const reply = await f.read();
  expect(reply.rows).toEqual(expectedRows);
  expect(reply.columns).toHaveLength(4);
  // Also execute the saved/imported definition's ordinary list reader.
  const list = f.store.applicationList(f.id, f.list.id, {});
  expect(list.records.map((record) => record.values[f.tableId + '.ID'])).toEqual(['1', '2']);
  expect(list.records.map((record) => record.values[f.tableId + '.S'])).toEqual([' x  ', null]);
  expect(f.snapshot()).toEqual(before);
});
test.each([false, true])('S30 E18 failure authored/imported %s', async (imported) => {
  const f = await setup(imported);
  expect((await f.read()).rows).toEqual(expectedRows);
  const before = f.snapshot();
  // Both selected rows attempt the same PK: a real SQL error after provisional
  // work, not an unsupported syntax/refusal standing in for failure semantics.
  await expect(
    f.sql(`UPDATE ${f.table} SET ID=99 WHERE ID IN(${f.selection})`, true),
  ).rejects.toMatchObject({ outcome: 'rolled-back' });
  expect(f.snapshot()).toEqual(before);
  expect((await f.read()).rows).toEqual(expectedRows);
  f.db.exec('BEGIN IMMEDIATE; ROLLBACK');
});
test.each([false, true])('S30 E18 cancel authored/imported %s', async (imported) => {
  const f = await setup(imported);
  expect((await f.read()).rows).toEqual(expectedRows);
  const before = f.snapshot();
  const controller = new AbortController();
  let started = false;
  const original = consoleProcess.runConsoleProcess;
  const spy = vi.spyOn(consoleProcess, 'runConsoleProcess').mockImplementation((job, options) =>
    original(job, {
      ...options,
      onStarted: () => {
        started = true;
        controller.abort();
      },
    }),
  );
  try {
    await expect(
      f.sql(`UPDATE ${f.table} SET S='provisional' WHERE ID IN(${f.selection})`, true, {
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ outcome: 'rolled-back' });
  } finally {
    spy.mockRestore();
  }
  expect(started).toBe(true);
  expect(f.snapshot()).toEqual(before);
  // Promise completion includes actual child reap; successor locks/read work.
  f.db.exec('BEGIN IMMEDIATE; ROLLBACK');
  expect((await f.read()).rows).toEqual(expectedRows);
});
test.each([false, true])('S30 E18 conflict authored/imported %s', async (imported) => {
  const f = await setup(imported);
  expect((await f.read()).rows).toEqual(expectedRows);
  const before = f.snapshot();
  f.db.exec(`BEGIN IMMEDIATE; UPDATE ${f.table} SET S='winner' WHERE ID=1`);
  const winner = f.db.prepare('SELECT ID,S,A,B FROM ' + f.table + ' ORDER BY ID').all();
  try {
    await expect(
      Promise.resolve().then(() =>
        f.sql(`UPDATE ${f.table} SET S='loser' WHERE ID IN(${f.selection})`, true),
      ),
    ).rejects.toThrow();
  } finally {
    if (f.db.isTransaction) f.db.exec('COMMIT');
  }
  expect(f.db.prepare('SELECT ID,S,A,B FROM ' + f.table + ' ORDER BY ID').all()).toEqual(winner);
  expect((await f.sql('SELECT S FROM ' + f.table + ' ORDER BY ID')).rows).toEqual([
    ['winner'],
    [null],
    ['excluded'],
  ]);
  const after = f.snapshot();
  expect(after.application).toEqual(before.application);
  expect(after.schema).toEqual(before.schema);
  expect(after.backups).toEqual(before.backups);
  // All platform/control tables remain byte-for-byte values; only the real
  // second writer's one business row wins. Console writes have no audit claim.
  expect(after.tables.filter(([name]) => q(String(name)) !== f.table)).toEqual(
    before.tables.filter(([name]) => q(String(name)) !== f.table),
  );
  f.db.exec('BEGIN IMMEDIATE; ROLLBACK');
});
