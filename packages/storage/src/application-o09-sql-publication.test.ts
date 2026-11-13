import { afterEach, expect, test, vi } from 'vitest';
import * as consoleProcess from './sql-console-process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { o09SqlPublication } from '../../../tests/fixtures/o09-sql-publication';
import reference from '../../../docs/inventory/driver-sql-connections-1113a-reference.json';
import { provenanceErrors } from '../../../tools/o09-comparison';
import {
  nativeSqlCase,
  nativeConsoleRows,
  sqlRows,
} from '../../../tests/fixtures/o09-sql-connections';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';
const entries: { store: ProjectStore; path: string; db?: ReturnType<typeof openDatabase> }[] = [];
afterEach(async () => {
  for (const f of entries.splice(0)) {
    await f.store.closeExecutions();
    f.db?.close();
    rmSync(f.path, { recursive: true, force: true });
  }
});
async function setup(imported: boolean) {
  expect(provenanceErrors('.', reference)).toEqual([]);
  const model = o09SqlPublication(imported),
    path = mkdtempSync(join(tmpdir(), 'xtea-o09-publish-')),
    store = new ProjectStore(path),
    id = store.create({ name: 'SQL publication' }).id;
  const entry: { store: ProjectStore; path: string; db?: ReturnType<typeof openDatabase> } = {
    store,
    path,
  };
  entries.push(entry);
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  const db = openDatabase(join(path, id, 'data.sqlite3'));
  entry.db = db;
  const table = q(physicalTable(db, model.document.id, model.table.id));
  const sql = (
    text: string,
    confirmed = false,
    options: Parameters<ProjectStore['consoleSQL']>[4] = {},
  ) => store.consoleSQL(id, { document: '', id: '' }, text, confirmed, options);
  await sql(`INSERT INTO ${table}(ID,LABEL) VALUES(1,'one'),(2,'two')`, true);
  const snapshot = () => ({
    application: store.application(id),
    schema: db.prepare('SELECT * FROM sqlite_schema ORDER BY type,name').all(),
    tables: db
      .prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
      .all()
      .map((row) => [row.name, db.prepare('SELECT * FROM ' + q(String(row.name))).all()]),
  });
  const changed = (expression: string) => {
    const definition = structuredClone(model.definition);
    definition.documents[0]!.tables[0]!.fields.find(
      (field) => field.id === 'V',
    )!.attributes.Default = expression;
    return definition;
  };
  return { ...model, store, id, db, table, sql, snapshot, changed };
}
test.each([false, true])('O09 E18 normal authored/imported %s', async (imported) => {
  const f = await setup(imported);
  const reply = await f.sql(
    `SELECT COALESCE(NULLIF(LABEL,'never'),'fallback') AS TEXT FROM ${f.table} WHERE ID IN (SELECT ID FROM ${f.table} WHERE ABS(ID)=1)`,
  );
  expect(reply.rows).toEqual([['one']]);
  expect(reply.rows).toEqual(nativeConsoleRows(nativeSqlCase('predicate-default').console.message));
  expect(
    sqlRows(f.db.prepare('SELECT ID,LABEL,V FROM ' + f.table + ' ORDER BY ID').all(), [
      'ID',
      'LABEL',
      'V',
    ]),
  ).toEqual(nativeSqlCase('predicate-default').rowsAfter);
  expect(f.db.prepare('SELECT ID,V FROM ' + f.table + ' ORDER BY ID').all()).toEqual([
    { ID: 1, V: '1970-01-07' },
    { ID: 2, V: '1970-01-07' },
  ]);
});
test.each([false, true])('O09 E18 failure authored/imported %s', async (imported) => {
  const f = await setup(imported),
    before = f.snapshot();
  await expect(
    f.sql(`INSERT INTO ${f.table}(ID,LABEL) VALUES(3,'provisional'),(1,'collision')`, true),
  ).rejects.toMatchObject({ outcome: 'rolled-back' });
  expect(f.snapshot()).toEqual(before);
  expect(
    sqlRows(f.db.prepare('SELECT ID,LABEL,V FROM ' + f.table + ' ORDER BY ID').all(), [
      'ID',
      'LABEL',
      'V',
    ]),
  ).toEqual(nativeSqlCase('statement-failure').rowsAfter);
});
test.each([false, true])('O09 E18 cancel authored/imported %s', async (imported) => {
  const f = await setup(imported),
    before = f.snapshot(),
    controller = new AbortController();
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
      f.sql(`UPDATE ${f.table} SET LABEL=LABEL||'+'`, true, { signal: controller.signal }),
    ).rejects.toMatchObject({ outcome: 'rolled-back' });
  } finally {
    spy.mockRestore();
  }
  expect(started).toBe(true);
  expect(f.snapshot()).toEqual(before);
  f.db.exec('BEGIN IMMEDIATE; ROLLBACK');
  expect((await f.sql('SELECT LABEL FROM ' + f.table + ' ORDER BY ID')).rows).toEqual([
    ['one'],
    ['two'],
  ]);
});
test.each([false, true])('O09 E18 conflict authored/imported %s', async (imported) => {
  const f = await setup(imported);
  f.db.exec(`BEGIN IMMEDIATE; UPDATE ${f.table} SET LABEL='winner' WHERE ID=1`);
  try {
    await expect(
      Promise.resolve().then(() => f.sql(`UPDATE ${f.table} SET LABEL='loser' WHERE ID=1`, true)),
    ).rejects.toThrow();
  } finally {
    if (f.db.isTransaction) f.db.exec('COMMIT');
  }
  expect((await f.sql('SELECT LABEL FROM ' + f.table + ' ORDER BY ID')).rows).toEqual([
    ['winner'],
    ['two'],
  ]);
  expect(
    sqlRows(f.db.prepare('SELECT ID,LABEL,V FROM ' + f.table + ' ORDER BY ID').all(), [
      'ID',
      'LABEL',
      'V',
    ]),
  ).toEqual(nativeSqlCase('writer-conflict').rowsAfter);
});
test.each([false, true])('O09 O02 normal authored/imported %s', async (imported) => {
  const f = await setup(imported);
  f.store.saveApplication(f.id, 1, f.changed('DATE(9)'));
  const plan = f.store.planApplication(f.id, f.document.id);
  expect(plan.blockingIssues).toEqual([]);
  f.store.applyApplication(f.id, 2, f.document.id, {
    planToken: plan.planToken,
    confirmDestructive: true,
  });
  await f.sql(`INSERT INTO ${f.table}(ID,LABEL) VALUES(3,'new-default')`, true);
  expect(
    sqlRows(f.db.prepare('SELECT ID,V FROM ' + f.table + ' ORDER BY ID').all(), ['ID', 'V']),
  ).toEqual(sqlRows(nativeSqlCase('default-change').rowsAfter, ['ID', 'V']));
  expect(f.db.prepare('SELECT ID,V FROM ' + f.table + ' ORDER BY ID').all()).toEqual([
    { ID: 1, V: '1970-01-07' },
    { ID: 2, V: '1970-01-07' },
    { ID: 3, V: '1970-01-09' },
  ]);
});
test.each([false, true])('O09 O02 failure authored/imported %s', async (imported) => {
  const f = await setup(imported);
  f.store.saveApplication(f.id, 1, f.changed('APP.MY_OWN_FUNCTION()'));
  const before = f.snapshot();
  expect(() => f.store.applyApplication(f.id, 2, f.document.id)).toThrow();
  expect(f.snapshot()).toEqual(before);
  expect(
    sqlRows(f.db.prepare('SELECT ID,LABEL,V FROM ' + f.table + ' ORDER BY ID').all(), [
      'ID',
      'LABEL',
      'V',
    ]),
  ).toEqual(nativeSqlCase('default-failure').rowsAfterStatement);
  expect(
    f.store
      .application(f.id)
      .definition.documents[0]!.tables[0]!.fields.find((field) => field.id === 'V')!.attributes
      .Default,
  ).toBe('APP.MY_OWN_FUNCTION()');
});
test.each([false, true])('O09 O02 cancel authored/imported %s', async (imported) => {
  const f = await setup(imported);
  f.store.saveApplication(f.id, 1, f.changed('DATE(9)'));
  const before = f.snapshot(),
    plan = f.store.planApplication(f.id, f.document.id);
  expect(plan.revision).toBe(2);
  expect(plan.blockingIssues).toEqual([]);
  expect(f.snapshot()).toEqual(before); // Withhold apply after preview; no in-flight synchronous cancellation claim.
  await f.sql(`INSERT INTO ${f.table}(ID,LABEL) VALUES(3,'old-default')`, true);
  expect(
    sqlRows(f.db.prepare('SELECT ID,V FROM ' + f.table + ' ORDER BY ID').all(), ['ID', 'V']),
  ).toEqual(sqlRows(nativeSqlCase('default-withheld').rowsAfter, ['ID', 'V']));
  expect(f.db.prepare('SELECT V FROM ' + f.table + ' WHERE ID=3').get()).toEqual({
    V: '1970-01-07',
  });
});
test.each([false, true])('O09 O02 conflict authored/imported %s', async (imported) => {
  const f = await setup(imported);
  f.store.saveApplication(f.id, 1, f.changed('DATE(9)'));
  f.store.applyApplication(f.id, 2, f.document.id);
  const before = f.snapshot();
  expect(() => f.store.applyApplication(f.id, 1, f.document.id)).toThrow();
  expect(f.snapshot()).toEqual(before);
  await f.sql(`INSERT INTO ${f.table}(ID,LABEL) VALUES(3,'winner-default')`, true);
  expect(
    sqlRows(f.db.prepare('SELECT ID,V FROM ' + f.table + ' ORDER BY ID').all(), ['ID', 'V']),
  ).toEqual(sqlRows(nativeSqlCase('default-change').rowsAfter, ['ID', 'V']));
  expect(f.db.prepare('SELECT V FROM ' + f.table + ' WHERE ID=3').get()).toEqual({
    V: '1970-01-09',
  });
});
