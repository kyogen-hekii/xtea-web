import { expect, test, vi } from 'vitest';
import * as consoleProcess from './sql-console-process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseCreateTable, newDocument, type ApplicationDefinition } from '@xtea/model';
import { ProjectStore } from './index';
import { executionFixture } from '../../../tests/fixtures/execution';
import { randomUUID } from 'node:crypto';
import { physicalTable, quoteIdentifier as q } from './application-store';
import { applicationSqlValue } from './application-physical-values';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'xtea-e18-'));
  const store = new ProjectStore(root);
  const project = store.create({ name: 'SQL tools' });
  const document = newDocument('runtime', 'Console', 'Console');
  document.tables = [
    parseCreateTable('CREATE TABLE ITEMS (ID INTEGER PRIMARY KEY, LABEL VARCHAR(50) UNIQUE)').table,
  ];
  const definition: ApplicationDefinition = {
    formatVersion: 2,
    documents: [document],
    mappings: [],
  };
  store.saveApplication(project.id, 0, definition);
  store.applyApplication(project.id, 1, document.id);
  const db = new DatabaseSync(join(root, project.id, 'data.sqlite3'));
  const physical = physicalTable(db, document.id, 'ITEMS');
  const run = (sql: string, confirmed = false) =>
    store.consoleSQL(project.id, { document: '', id: '' }, sql, confirmed);
  const modules = () => store.consoleModules(project.id, { document: '', id: '' });
  return {
    root,
    store,
    project,
    document,
    db,
    physical,
    run,
    modules,
    async close() {
      await store.closeExecutions();
      db.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
test('RV-02 a parent connection close failure cannot launch an untracked SQL writer', async () => {
  const f = fixture();
  const original = DatabaseSync.prototype.close;
  const spawn = vi.spyOn(consoleProcess, 'runConsoleProcess');
  const close = vi.spyOn(DatabaseSync.prototype, 'close').mockImplementationOnce(function (
    this: DatabaseSync,
  ) {
    original.call(this);
    throw new Error('injected parent close');
  });
  try {
    expect(() =>
      f.run(`INSERT INTO ${q(f.physical)}(ID,LABEL) VALUES(1,'must not run')`, true),
    ).toThrow('injected parent close');
    expect(spawn).not.toHaveBeenCalled();
    close.mockRestore();
    expect(f.db.prepare('SELECT * FROM ' + q(f.physical)).all()).toEqual([]);
    expect(f.store.application(f.project.id).revision).toBe(1);
  } finally {
    close.mockRestore();
    spawn.mockRestore();
    await f.close();
  }
});
test('columns, duplicate column names, empty results, truncation, exact integers, updates and rollback messages', async () => {
  const f = fixture();
  try {
    expect((await f.run('SELECT 1 AS x, 2 AS x')).rows).toEqual([['1', '2']]);
    expect(await f.run('SELECT 1 AS empty WHERE 0')).toMatchObject({
      columns: ['empty'],
      rows: [],
      updateCount: null,
    });
    expect(
      await f.run(
        'WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<210) SELECT x FROM n',
      ),
    ).toMatchObject({ rowLimit: 200, truncated: true });
    const table = q(f.physical);
    await expect(f.run(`INSERT INTO ${table}(ID,LABEL) VALUES(1,'one')`)).rejects.toThrow('確認');
    expect(
      (await f.run(`INSERT INTO ${table}(ID,LABEL) VALUES(1,'one'),(2,'two')`, true)).updateCount,
    ).toBe('2');
    await expect(f.run(`UPDATE ${table} SET LABEL='same'`, true)).rejects.toThrow('UNIQUE');
    expect((await f.run(`SELECT ID,LABEL FROM ${table} ORDER BY ID`)).rows).toEqual([
      ['1', 'one'],
      ['2', 'two'],
    ]);
    expect(
      await f.run(`UPDATE ${table} SET LABEL='changed' WHERE ID=1 RETURNING LABEL`, true),
    ).toMatchObject({ updateCount: '1', rows: [['changed']] });
    expect(() => f.run(`DELETE FROM ${table}; DELETE FROM xtea_application`, true)).toThrow('1文');
  } finally {
    await f.close();
  }
});
test('internal data, schema, PRAGMA, ATTACH, transactions and indirect trigger/FK writes cannot bypass protection', async () => {
  const f = fixture();
  try {
    const table = q(f.physical);
    await f.run(`INSERT INTO ${table}(ID,LABEL) VALUES(1,'one')`, true);
    const before = f.db.prepare('SELECT * FROM xtea_application').all();
    for (const sql of [
      'UPDATE xtea_application SET active=NULL',
      'DELETE FROM xtea_definition_versions',
      'PRAGMA writable_schema=ON',
      "ATTACH ':memory:' AS other",
      'BEGIN',
      `ALTER TABLE ${table} ADD COLUMN HACK TEXT`,
      `DROP TABLE ${table}`,
      'CREATE TABLE surprise(x)',
      "SELECT load_extension('outside')",
    ])
      await expect(f.run(sql, true), sql).rejects.toThrow();
    f.db.exec(
      `CREATE TABLE xtea_protected_audit(value TEXT); INSERT INTO xtea_protected_audit VALUES('preserve'); CREATE TRIGGER trap AFTER UPDATE ON ${table} BEGIN UPDATE xtea_protected_audit SET value='lost'; END`,
    );
    await expect(f.run(`UPDATE ${table} SET LABEL='lost'`, true)).rejects.toThrow('保護');
    expect((await f.run(`SELECT LABEL FROM ${table}`)).rows).toEqual([['one']]);
    f.db.exec(
      `DROP TRIGGER trap; CREATE TRIGGER trap AFTER DELETE ON ${table} BEGIN DELETE FROM xtea_application; END`,
    );
    await expect(f.run(`DELETE FROM ${table}`, true)).rejects.toThrow('保護');
    expect(f.db.prepare('SELECT * FROM xtea_application').all()).toEqual(before);
    expect(f.db.prepare('SELECT * FROM xtea_protected_audit').get()!.value).toBe('preserve');
    f.db.exec(
      `DROP TRIGGER trap; CREATE TABLE xtea_protected_child(id INTEGER REFERENCES ${table}(ID) ON DELETE CASCADE); INSERT INTO xtea_protected_child VALUES(1)`,
    );
    await expect(f.run(`DELETE FROM ${table}`, true)).rejects.toThrow('保護');
    expect(f.db.prepare('SELECT * FROM xtea_protected_child').all()).toHaveLength(1);
    expect((await f.run(`SELECT LABEL FROM ${table}`)).rows).toEqual([['one']]);
    f.db.exec(
      `CREATE VIEW proxy AS SELECT ID,LABEL FROM ${table}; CREATE TRIGGER proxy_write INSTEAD OF UPDATE ON proxy BEGIN DELETE FROM xtea_application; END`,
    );
    await expect(f.run("UPDATE proxy SET LABEL='lost'", true)).rejects.toThrow('保護');
    expect(f.db.prepare('SELECT * FROM xtea_application').all()).toEqual(before);
  } finally {
    await f.close();
  }
});
test('bounded binary/results and truncated DML RETURNING drain to commit; OR FAIL rolls all rows back', async () => {
  const f = fixture();
  try {
    expect((await f.run("SELECT X'00FF' AS bytes")).rows).toEqual([[{ base64: 'AP8=' }]]);
    expect((await f.run('SELECT zeroblob(1000000)')).truncated).toBe(true);
    const table = q(f.physical);
    const result = await f.run(
      `WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<210) INSERT INTO ${table}(ID,LABEL) SELECT x,'row '||x FROM n RETURNING ID`,
      true,
    );
    expect(result.rows).toHaveLength(200);
    expect(result).toMatchObject({ updateCount: '210', truncated: true });
    expect((await f.run(`SELECT COUNT(*) FROM ${table}`)).rows).toEqual([['210']]);
    await expect(
      f.run(`INSERT OR FAIL INTO ${table}(ID,LABEL) VALUES(211,'new'),(1,'duplicate')`, true),
    ).rejects.toThrow('UNIQUE');
    expect((await f.run(`SELECT COUNT(*) FROM ${table}`)).rows).toEqual([['210']]);
  } finally {
    await f.close();
  }
});
test('console business updates preserve every protected table, original bytes and definition revisions', async () => {
  const f = fixture();
  try {
    f.db.exec(
      "CREATE TABLE legacy_data_import(report TEXT,original BLOB); INSERT INTO legacy_data_import VALUES('{}',X'00FF'); CREATE TABLE workspace_files(bytes BLOB); INSERT INTO workspace_files VALUES(X'0102'); CREATE TABLE xtea_audit(value TEXT); INSERT INTO xtea_audit VALUES('keep')",
    );
    const snapshot = () =>
      f.db
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type='table' AND (name LIKE 'xtea_%' OR name LIKE 'workspace_%' OR name='legacy_data_import') ORDER BY name",
        )
        .all()
        .map((row) => [row.name, f.db.prepare('SELECT * FROM ' + q(String(row.name))).all()]);
    const before = snapshot();
    await f.run(`INSERT INTO ${q(f.physical)}(ID,LABEL) VALUES(1,'business')`, true);
    for (const name of ['legacy_data_import', 'workspace_files', 'xtea_audit', 'xtea_app_history'])
      await expect(f.run('DELETE FROM ' + q(name), true)).rejects.toThrow('保護');
    await f.modules();
    f.store.consoleDatabases(f.project.id);
    expect(snapshot()).toEqual(before);
  } finally {
    await f.close();
  }
});
test('console reads do not initialize or migrate control-plane storage on a design-only DB', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-e18-initial-'));
  const store = new ProjectStore(root);
  const id = store.create({ name: 'Not applied' }).id;
  const db = new DatabaseSync(join(root, id, 'data.sqlite3'));
  try {
    const before = db.prepare('SELECT * FROM sqlite_schema ORDER BY name').all();
    expect(store.consoleDatabases(id)).toHaveLength(1);
    expect(await store.consoleModules(id, { document: '', id: '' })).toEqual([]);
    expect((await store.consoleSQL(id, { document: '', id: '' }, 'SELECT 1', false)).rows).toEqual([
      ['1'],
    ]);
    expect(db.prepare('SELECT * FROM sqlite_schema ORDER BY name').all()).toEqual(before);
  } finally {
    await store.closeExecutions();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
test('console honors the existing input-wait exclusion without touching uncommitted execution data', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-e18-wait-'));
  const store = new ProjectStore(root);
  const id = store.create({ name: 'Waiting' }).id;
  const f = executionFixture('ConsoleWait');
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const waiting = await store.startExecution(
      id,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(waiting.status).toBe('waiting');
    expect(() => store.consoleSQL(id, { document: '', id: '' }, 'SELECT 1', false)).toThrow(
      '入力待ち',
    );
    expect(() => store.consoleModules(id, { document: '', id: '' })).toThrow('入力待ち');
    await store.cancelExecution(id, waiting.id, 'owner');
    expect((await store.consoleSQL(id, { document: '', id: '' }, 'SELECT 1', false)).rows).toEqual([
      ['1'],
    ]);
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});
test('RV-01 actual O02 removal protects registered physical archives from direct, trigger and view writes', async () => {
  const f = fixture();
  try {
    await f.run(`INSERT INTO ${q(f.physical)}(ID,LABEL) VALUES(1,'recovery data')`, true);
    const state = f.store.application(f.project.id);
    state.definition.documents[0]!.tables = [];
    f.store.saveApplication(f.project.id, 1, state.definition);
    f.store.applyApplication(f.project.id, 2, f.document.id, {
      planToken: f.store.planApplication(f.project.id, f.document.id).planToken,
      confirmDestructive: true,
    });
    expect(
      f.db.prepare('SELECT physical FROM xtea_schema_archives WHERE physical=?').get(f.physical),
    ).toBeDefined();
    const before = f.db.prepare('SELECT * FROM ' + q(f.physical)).all();
    expect(await f.modules()).toContainEqual({
      physical: f.physical,
      name: 'N/A',
      rows: '1',
      archive: true,
    });
    await expect(f.run('DELETE FROM ' + q(f.physical), true)).rejects.toThrow('保護');
    f.db.exec(
      `CREATE TABLE driver(id INTEGER); INSERT INTO driver VALUES(1); CREATE TRIGGER archive_trap AFTER DELETE ON driver BEGIN DELETE FROM ${q(f.physical)}; END; CREATE VIEW archive_view AS SELECT * FROM ${q(f.physical)}; CREATE TRIGGER archive_view_trap INSTEAD OF DELETE ON archive_view BEGIN DELETE FROM ${q(f.physical)}; END`,
    );
    await expect(f.run('DELETE FROM driver', true)).rejects.toThrow('保護');
    await expect(f.run('DELETE FROM archive_view', true)).rejects.toThrow('保護');
    expect(f.db.prepare('SELECT * FROM ' + q(f.physical)).all()).toEqual(before);
    expect(f.db.prepare('SELECT * FROM driver').all()).toHaveLength(1);
  } finally {
    await f.close();
  }
});
test('main module Editor names/N/A/counts and read-only bound SQLite modules/queries', async () => {
  const f = fixture();
  try {
    f.db.exec('CREATE TABLE unmanaged(ID INTEGER PRIMARY KEY,NOTE TEXT)');
    expect(
      (await f.run("INSERT INTO unmanaged VALUES(1,'ordinary business')", true)).updateCount,
    ).toBe('1');
    expect(await f.modules()).toContainEqual({
      physical: 'unmanaged',
      name: 'N/A',
      rows: '1',
      archive: false,
    });
    const state = f.store.application(f.project.id);
    state.definition.documents[0]!.editorSystem!.subDBs = [
      { id: 'READ', attributes: { ID: 'READ' } },
    ];
    state.definition.documents[0]!.tables.push({
      ...parseCreateTable('CREATE TABLE REMOTE (ID INTEGER PRIMARY KEY)').table,
      name: 'Remote name',
      attributes: { DB: 'READ' },
    });
    f.store.saveApplication(f.project.id, 1, state.definition);
    const path = join(f.root, 'source.sqlite');
    const source = new DatabaseSync(path);
    source.exec(
      'CREATE TABLE REMOTE(ID INTEGER PRIMARY KEY); INSERT INTO REMOTE VALUES(1); CREATE TABLE unknown(x)',
    );
    source.close();
    f.store.bindSubDb(f.project.id, 'READ', path, f.document.id);
    const selected = { document: f.document.id, id: 'READ' };
    expect(f.store.consoleDatabases(f.project.id)).toHaveLength(2);
    expect(await f.modules()).toContainEqual({
      physical: f.physical,
      name: 'ITEMS',
      rows: '0',
      archive: false,
    });
    expect(await f.store.consoleModules(f.project.id, selected)).toEqual([
      { physical: 'REMOTE', name: 'Remote name', rows: '1', archive: false },
      { physical: 'unknown', name: 'N/A', rows: '0', archive: false },
    ]);
    expect(
      (await f.store.consoleSQL(f.project.id, selected, 'SELECT * FROM REMOTE', false)).rows,
    ).toEqual([['1']]);
    await expect(
      f.store.consoleSQL(f.project.id, selected, 'DELETE FROM REMOTE', true),
    ).rejects.toThrow('読取専用');
    expect(
      (await f.store.consoleSQL(f.project.id, selected, 'SELECT * FROM REMOTE', false)).rows,
    ).toEqual([['1']]);
  } finally {
    await f.close();
  }
});
test('all help types apply through ordinary migration, keeping defaults and values in shared physical adapter', async () => {
  const f = fixture();
  try {
    const state = f.store.application(f.project.id);
    const parsed = parseCreateTable(
      'CREATE TABLE TYPES (ID INTEGER PRIMARY KEY, F DOUBLE DEFAULT 1.25, R REAL, TZ TIMETZ, TS TIMESTAMPTZ, C CHAR(2), V VARCHAR(8), L TEXT, S SMALLINT, B BIGINT, D DECIMAL(8,2), N NUMERIC(8,3), DAY DATE, TM TIME, STAMP TIMESTAMP)',
    );
    state.definition.documents[0]!.tables.push(parsed.table);
    f.store.saveApplication(f.project.id, 1, state.definition);
    f.store.applyApplication(f.project.id, 2, f.document.id);
    const physical = physicalTable(f.db, f.document.id, 'TYPES');
    await f.run(`INSERT INTO ${q(physical)}(ID) VALUES(1)`, true);
    expect((await f.run(`SELECT F FROM ${q(physical)}`)).rows).toEqual([[1.25]]);
    for (const [id, value] of [
      ['R', '1.25'],
      ['TZ', '12:34:56+09:00'],
      ['TS', '2026-11-02 12:34:56+09:00'],
    ])
      expect(
        applicationSqlValue(
          parsed.table.fields.find((field) => field.id === id)!,
          value!,
        ),
      ).toBe(id === 'R' ? Number(value) : value);
    expect((await f.run(`SELECT F > 1, F < 2 FROM ${q(physical)}`)).rows).toEqual([['1', '1']]);
    for (const [id, value] of [
      ['R', 'NaN'],
      ['R', '1e40'],
      ['F', 'Infinity'],
      ['TZ', '25:00:00+09:00'],
      ['TS', '2026-02-30 12:00:00+09:00'],
      ['TS', '12:00:00+09:00'],
    ])
      expect(() =>
        applicationSqlValue(
          parsed.table.fields.find((field) => field.id === id)!,
          value!,
        ),
      ).toThrow();
  } finally {
    await f.close();
  }
});
