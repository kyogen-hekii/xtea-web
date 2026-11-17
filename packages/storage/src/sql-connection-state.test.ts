import { expect, test } from 'vitest';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newDocument, newField, newFunction, newTable } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as q } from './application-store';
import { openDatabase } from './sqlite';
import { lowerSqlNativeExpression } from './application-migration';
import { runBoundedOperatorRead } from './application-operator-isolate';
import { __sqliteHelperTest as helper } from './sqlite-helper';
import { executeTableOperator } from './application-table-operator';

function setup(imported: boolean) {
  helper.reset();
  const root = mkdtempSync(join(tmpdir(), 's30-state-'));
  const store = new ProjectStore(root);
  const id = store.create({ name: 'Connection state' }).id;
  const doc = newDocument('runtime', 'State', 'State');
  const table = newTable('R', 'Rows');
  table.attributes.UpdateCounter = '*NONE';
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 10, nullable: false },
    {
      ...newField('I', 'Identity date'),
      type: 'DATE',
      size: 10,
      attributes: { Default: 'DATE(IDENTITY_VAL_LOCAL())' },
    },
    {
      ...newField('C', 'Isolation length date'),
      type: 'DATE',
      size: 10,
      attributes: { Default: 'DATE(LENGTH(CURRENT ISOLATION))' },
    },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  doc.tables = [table];
  doc.functions = [newFunction('EDIT', table, 'XF200')];
  const definition = imported
    ? (() => {
        const { bundle, sources } = importLegacyFiles({
          name: 'State',
          files: [
            {
              name: 'state.xeaf',
              base64: Buffer.from(exportRuntimeFunctionsXml(doc)).toString('base64'),
            },
          ],
        });
        return applicationFromLegacy(
          bundle,
          Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
        );
      })()
    : { formatVersion: 2 as const, documents: [doc], mappings: [] };
  const document = definition.documents[0]!;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  const path = join(root, id, 'data.sqlite3');
  let db = openDatabase(path);
  const physical = q(physicalTable(db, document.id, document.tables[0]!.id));
  const state = () => {
    const sql =
      "SELECT xtea_sql_connection('IDENTITY_VAL_LOCAL') AS I,xtea_sql_connection('CURRENT ISOLATION') AS C";
    const expected = [{ I: null, C: 'CS' }];
    expect(db.prepare(sql).all()).toEqual(expected);
    const counts = helper.counts();
    expect(runBoundedOperatorRead(db, sql)).toEqual(expected);
    expect(helper.counts().fallbacks).toBe(counts.fallbacks);
    helper.fallbackOnce();
    expect(runBoundedOperatorRead(db, sql)).toEqual(expected);
    expect(helper.counts().fallbacks).toBe(counts.fallbacks + 1);
  };
  return {
    store,
    id,
    root,
    path,
    definition,
    document,
    physical,
    state,
    get db() {
      return db;
    },
    reopen() {
      db.close();
      db = openDatabase(path);
    },
    snapshot() {
      return {
        application: store.application(id),
        schema: db.prepare('SELECT * FROM sqlite_schema ORDER BY type,name').all(),
        tables: db
          .prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
          .all()
          .map((row) => [row.name, db.prepare('SELECT * FROM ' + q(String(row.name))).all()]),
        backups: readdirSync(join(root, id, 'backups')).sort(),
      };
    },
    async close() {
      await store.closeExecutions();
      db.close();
      helper.reset();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('shared state descriptors are nullable DECIMAL(31,0) and fixed CHAR(2), not guessed rowids/host settings', () => {
  const identity = lowerSqlNativeExpression(
    { kind: 'register', connection: 'IDENTITY_VAL_LOCAL', sql: 'IDENTITY_VAL_LOCAL()' },
    () => 'NULL',
  );
  expect(identity.type).toBe('number');
  expect(identity.descriptor).toEqual({ family: 'decimal', precision: 31, scale: 0 });
  const isolation = lowerSqlNativeExpression(
    { kind: 'register', connection: 'CURRENT ISOLATION', sql: 'CURRENT ISOLATION' },
    () => 'NULL',
  );
  expect(isolation.type).toBe('string');
  expect(isolation.string).toMatchObject({ width: 2, family: 'CHAR', varying: false });
});

test.each([false, true])(
  'reachable state and DEFAULT lifecycle stay native on authored/imported %s',
  async (imported) => {
    const f = setup(imported);
    try {
      f.state();
      f.db.exec('CREATE TABLE ordinary_rowids(ID INTEGER PRIMARY KEY AUTOINCREMENT,V TEXT)');
      f.db.exec("INSERT INTO ordinary_rowids(V) VALUES('one')");
      expect(f.db.prepare('SELECT last_insert_rowid() AS N').get()!.N).toBe(1);
      f.state();
      f.db.exec("INSERT INTO ordinary_rowids(V) VALUES('two'),('three')");
      f.state();
      f.db.exec("BEGIN; INSERT INTO ordinary_rowids(ID,V) VALUES(500,'rollback'); ROLLBACK");
      f.state();
      f.db.exec(
        'CREATE TABLE control_numbers(N INTEGER); INSERT INTO control_numbers VALUES(999); UPDATE control_numbers SET N=N+1',
      );
      f.state();
      f.db.exec('INSERT INTO ' + f.physical + '(ID) VALUES(1),(2)');
      expect(f.db.prepare('SELECT ID,I,C FROM ' + f.physical + ' ORDER BY ID').all()).toEqual([
        { ID: 1, I: null, C: '1970-01-02' },
        { ID: 2, I: null, C: '1970-01-02' },
      ]);
      f.reopen();
      f.state();
      f.db.exec('INSERT INTO ' + f.physical + '(ID) VALUES(3)');
      expect(f.db.prepare('SELECT I,C FROM ' + f.physical + ' WHERE ID=3').get()).toEqual({
        I: null,
        C: '1970-01-02',
      });
      const before = f.snapshot();
      // Neither raw interface accepts an unknown isolation mutation. A rejected
      // setter cannot be followed by a fabricated report of a changed state.
      await expect(
        f.store.consoleSQL(f.id, { document: '', id: '' }, 'SET ISOLATION RR', true),
      ).rejects.toThrow();
      expect(() =>
        executeTableOperator(
          f.db,
          f.document,
          {
            operation: 'Select',
            table: '',
            keys: [],
            fields: '',
            order: '',
            distinct: false,
            sqlText: 'SET CURRENT ISOLATION = RR',
          },
          '',
        ),
      ).toThrow('SELECT');
      expect(f.snapshot()).toEqual(before);
      f.state();
    } finally {
      await f.close();
    }
  },
);

test.each([false, true])(
  'identity domain declaration stays editable but cannot publish on authored/imported %s',
  async (imported) => {
    const f = setup(imported);
    try {
      f.db.exec('INSERT INTO ' + f.physical + '(ID) VALUES(1)');
      const table = f.document.tables[0]!;
      table.fields[0]!.domainId = 'D';
      f.document.domains = {
        format: 1,
        entries: [
          {
            id: 'D',
            name: 'Identity',
            type: 'INTEGER',
            size: 10,
            scale: 0,
            sqlExpression: 'INTEGER GENERATED ALWAYS AS IDENTITY',
            attributes: { Unknown: 'kept' },
          },
        ],
      };
      const saved = f.store.saveApplication(f.id, 1, f.definition);
      const before = f.snapshot();
      expect(
        f.store
          .planApplication(f.id, f.document.id)
          .changes.flatMap((change) => change.errors)
          .join(),
      ).toContain('IDENTITY');
      expect(() => f.store.applyApplication(f.id, 2, f.document.id)).toThrow('IDENTITY');
      expect(f.snapshot()).toEqual(before);
      expect(new ProjectStore(f.root).application(f.id).definition).toEqual(saved.definition);
      expect(f.store.application(f.id).activeRevision).toBe(1);
      f.state();
    } finally {
      await f.close();
    }
  },
);
