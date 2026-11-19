import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { provenanceErrors } from '../../../tools/o09-comparison';
import reference from '../../../docs/inventory/driver-sql-connections-1113a-reference.json';
import {
  o09SqlConnections,
  nativeConnectionCase,
  nativeSqlCase,
  sqlRows,
} from '../../../tests/fixtures/o09-sql-connections';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';
import { subDbPath } from './subdb';
const stores: { store: ProjectStore; root: string }[] = [];
afterEach(async () => {
  for (const { store, root } of stores.splice(0)) {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});
const headerRows = (rows: Record<string, unknown>[]) =>
  sqlRows(rows, ['ID', 'TITLE']).map((row) => ({ ...row, ID: String(row.ID).trimEnd() }));
test('W13 actual original SQL/connection provenance and boundaries are qualified without claiming a pinned Editor', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  for (const side of ['binary', 'pinned'] as const) {
    const v = reference[side];
    expect(v.connectionFacts).toEqual({
      setupReturned: true,
      manualAutoCommit: false,
      autoAutoCommit: true,
      subReadOnly: true,
      sameMainHandle: true,
      sameSubHandle: true,
    });
    const cancel = v.sqlConsoleCases.find((c) => c.case === 'query-cancel')!;
    expect(cancel.queryEntered).toBe(true);
    expect(cancel.executingStack!.length).toBeGreaterThan(0);
    expect(cancel.cancelUnsupported).toBe('java.sql.SQLFeatureNotSupportedException');
    expect(cancel.console.sqlExecuted).toBe(true);
    expect(cancel.rowsAfter).toEqual(cancel.rowsBefore);
    const missing = v.connectionCases.find((c) => c.case === 'missing-source')!;
    expect(missing.setupReturned).toBe(true);
    expect(missing.connectedSecondaryCount).toBe(0);
    expect(missing.readError).toBe('java.lang.IndexOutOfBoundsException');
    const commit = v.connectionCases.find((c) => c.case === 'commit-failure-boundary')!;
    expect(commit.error).toBe('java.awt.HeadlessException');
    expect(commit.delegateStillOpen).toBe(true);
    expect(commit.insideAtBoundary).toHaveLength(2);
    expect(commit.afterExplicitCleanup).toHaveLength(1);
  }
  expect(reference.binary.connectionCases).toEqual(reference.pinned.connectionCases);
  for (const item of reference.binary.sqlConsoleCases) {
    const other = reference.pinned.sqlConsoleCases.find((c) => c.case === item.case)!;
    expect(item.rowsBefore).toEqual(other.rowsBefore);
    expect(item.rowsAfter).toEqual(other.rowsAfter);
    expect(item.console.sqlExecuted).toBe(other.console.sqlExecuted);
  }
});
async function setup(imported: boolean, operation: 'read' | 'write' | 'checkpoint' = 'read') {
  const model = o09SqlConnections(imported, operation),
    root = mkdtempSync(join(tmpdir(), 'o09-sql-connections-')),
    store = new ProjectStore(join(root, 'projects'));
  stores.push({ store, root });
  const id = store.create({ name: 'Original connection projections' }).id;
  const remotes = model.document.tables.filter((t) => t.attributes.DB === 'READ');
  for (const t of remotes) delete t.attributes.DB;
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  const create = (table: string, values: Record<string, string>) =>
    store.writeApplicationRecord(id, table + '_FORM', 'create', { definitionRevision: 1, values });
  create(model.remote, { ID: '1', COUNT: '8', NOTE: 'saved main row' });
  create(model.header, { ID: 'H', TITLE: 'Local header' });
  const path = join(store.root, id, 'data.sqlite3'),
    db = openDatabase(path);
  const archived = physicalTable(db, model.document.id, model.remote),
    main = physicalTable(db, model.document.id, model.main);
  db.close();
  // Match the native omitted INSERT, not a form's explicit nullable draft value.
  await store.consoleSQL(
    id,
    { document: '', id: '' },
    'INSERT INTO ' + q(main) + "(ID,LABEL) VALUES(1,'one'),(2,'two')",
    true,
  );
  const source = join(root, 'source.sqlite3'),
    writer = new DatabaseSync(source);
  writer.exec(
    "CREATE TABLE REMOTE_ROWS(ID INTEGER PRIMARY KEY,COUNT INTEGER NOT NULL,NOTE VARCHAR(50) NOT NULL);INSERT INTO REMOTE_ROWS VALUES(1,7,'external');CREATE TABLE REMOTE_HEADER(ID TEXT NOT NULL PRIMARY KEY,TITLE VARCHAR(50) NOT NULL)",
  );
  writer.prepare('INSERT INTO REMOTE_HEADER VALUES(?,?)').run('H'.padEnd(8), 'Snapshot header');
  writer.close();
  for (const t of remotes) t.attributes.DB = 'READ';
  store.saveApplication(id, 1, model.definition);
  const binding = store.bindSubDb(id, 'READ', source, model.document.id);
  store.applyApplication(id, 2, model.document.id, { confirmDestructive: true });
  const snapshot = join(store.root, id, subDbPath(binding)),
    bytes = readFileSync(snapshot),
    sourceBytes = readFileSync(source);
  const local = () => {
    const observer = openDatabase(path, true);
    try {
      return observer.prepare('SELECT ID,COUNT,NOTE FROM ' + q(archived) + ' ORDER BY ID').all();
    } finally {
      observer.close();
    }
  };
  const run = () =>
    store.startExecution(
      id,
      model.root,
      { requestId: randomUUID(), definitionRevision: 2, parameters: {} },
      'owner',
    );
  const preserved = () => {
    expect(readFileSync(snapshot)).toEqual(bytes);
    expect(readFileSync(source)).toEqual(sourceBytes);
    expect(sqlRows(local(), ['ID', 'COUNT', 'NOTE'])).toEqual(
      nativeConnectionCase('routing').localCopy,
    );
  };
  return {
    ...model,
    store,
    id,
    path,
    rootPath: root,
    source,
    binding,
    snapshot,
    bytes,
    local,
    run,
    preserved,
  };
}
for (const imported of [false, true]) {
  test(`W13 actual unsupported query is atomic on both consoles imported=${imported}`, async () => {
    const f = await setup(imported),
      db = openDatabase(f.path, true),
      physical = physicalTable(db, f.document.id, f.main);
    db.close();
    await expect(
      f.store.consoleSQL(
        f.id,
        { document: '', id: '' },
        'SELECT APP.MY_OWN_FUNCTION() FROM ' + q(physical),
        false,
      ),
    ).rejects.toThrow();
    const observer = openDatabase(f.path, true);
    try {
      expect(
        sqlRows(observer.prepare('SELECT ID,LABEL,V FROM ' + q(physical) + ' ORDER BY ID').all(), [
          'ID',
          'LABEL',
          'V',
        ]),
      ).toEqual(nativeSqlCase('query-failure').rowsAfter);
    } finally {
      observer.close();
    }
    f.preserved();
  });
  test(`W13 original main/read-only routing and local copy imported=${imported}`, async () => {
    const f = await setup(imported),
      state = await f.run(),
      native = nativeConnectionCase('routing');
    expect(state.status, state.error).toBe('completed');
    const actual = JSON.parse(String(state.result?.DATA));
    expect(actual.main).toEqual(native.main);
    expect(actual.remote).toEqual(native.remote);
    expect(headerRows(actual.header)).toEqual(headerRows(native.header!));
    f.preserved();
  });
  test(`W13 original read-only write refusal has no main or secondary effect imported=${imported}`, async () => {
    const f = await setup(imported, 'write'),
      state = await f.run(),
      native = nativeConnectionCase('read-only-write');
    expect(state.status).toBe('completed');
    expect(state.result?.RETURN_CODE).toBe('99');
    expect(state.logs.join('\n')).toContain('READ');
    expect(native.sourceAfter).toEqual(native.sourceBefore);
    f.preserved();
  });
  test(`W13 actual checkpoint and retained secondary read survive caller cancellation imported=${imported}`, async () => {
    const f = await setup(imported, 'checkpoint'),
      state = await f.run(),
      native = nativeConnectionCase('checkpoint-rollback');
    expect(state.status, state.error).toBe('waiting');
    expect(headerRows(JSON.parse(state.pending!.dialog.title))).toEqual(
      headerRows(native.heldRead!),
    );
    const entries = Reflect.get(f.store, 'executions') as Map<string, { execution: object }>,
      owned = Reflect.get(entries.get(state.id)!.execution, 'db') as DatabaseSync;
    const physical = physicalTable(owned, f.document.id, f.log);
    expect(
      sqlRows(owned.prepare('SELECT ID,LABEL FROM ' + q(physical) + ' ORDER BY ID').all(), [
        'ID',
        'LABEL',
      ]),
    ).toEqual(native.inside);
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
    await f.store.cancelExecution(f.id, state.id, 'owner');
    const observer = openDatabase(f.path, true);
    try {
      expect(
        sqlRows(observer.prepare('SELECT ID,LABEL FROM ' + q(physical) + ' ORDER BY ID').all(), [
          'ID',
          'LABEL',
        ]),
      ).toEqual(native.afterRollback);
    } finally {
      observer.close();
    }
    f.preserved();
  });
  test(`O09-1113A-13 W13 rollback retains original pending Session attribute imported=${imported}`, async () => {
    const f = await setup(imported, 'checkpoint'),
      state = await f.run();
    expect(state.status, state.error).toBe('waiting');
    await f.store.cancelExecution(f.id, state.id, 'owner');
    expect(f.store.activeApplication(f.id, 'owner').session.attributes).toEqual(
      nativeConnectionCase('checkpoint-rollback').attributes,
    );
  });
  test(`W13 missing source admission remains a stronger Web publication contract imported=${imported}`, async () => {
    const f = await setup(imported),
      before = f.store.subDbs(f.id);
    expect(() =>
      f.store.bindSubDb(f.id, 'READ', join(f.rootPath, 'missing.sqlite'), f.document.id),
    ).toThrow();
    expect(f.store.subDbs(f.id)).toEqual(before);
    f.preserved();
    // Native setup returns main-success despite zero sub handles; never label this Web refusal native parity.
    expect(nativeConnectionCase('missing-source').connectedSecondaryCount).toBe(0);
  });
  test(`W13 snapshot rebind is not original live reconnect imported=${imported}`, async () => {
    const f = await setup(imported),
      before = await f.run();
    expect(before.status, before.error).toBe('completed');
    const native = nativeConnectionCase('reconnect'),
      writer = new DatabaseSync(f.source);
    writer.exec("UPDATE REMOTE_ROWS SET COUNT=9,NOTE='replacement' WHERE ID=1");
    writer.close();
    const old = new DatabaseSync(f.snapshot, { readOnly: true });
    try {
      expect(
        sqlRows(old.prepare('SELECT ID,COUNT,NOTE FROM REMOTE_ROWS ORDER BY ID').all(), [
          'ID',
          'COUNT',
          'NOTE',
        ]),
      ).toEqual(nativeConnectionCase('routing').remote);
    } finally {
      old.close();
    }
    expect(native.oldLiveRead).toEqual(native.remote);
    expect(native.oldMainStillOpen).toBe(true);
    expect(native.oldSubStillOpen).toBe(true);
    const next = f.store.bindSubDb(f.id, 'READ', f.source, f.document.id);
    expect(next.sha256).not.toBe(f.binding.sha256);
    const after = await f.run();
    expect(after.status, after.error).toBe('completed');
    expect(JSON.parse(String(after.result?.DATA)).remote).toEqual(native.remote);
    expect(sqlRows(f.local(), ['ID', 'COUNT', 'NOTE'])).toEqual(
      nativeConnectionCase('routing').localCopy,
    );
    expect(readFileSync(f.snapshot)).toEqual(f.bytes);
  });
}
