import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { newDocument, newField, newTable, type ProjectBackup } from '@xtea/model';
import { ProjectStore } from './index';
import { transaction } from './sqlite';
import { physicalTable } from './application-store';
import {
  attachSubDb,
  ensureSubDb,
  subDbBindings,
  subDbPath,
  subDbSchema,
  unbindSubDb,
} from './subdb';
import { runBoundedOperatorRead } from './application-operator-isolate';
import { __sqliteHelperTest as helper } from './sqlite-helper';
import { executeTableOperator, type OperatorRequest } from './application-table-operator';
import { withOperatorReadAuthorization } from './application-operator-sql';
import { bindSession, newRuntimeSession } from './application-session';
import { evaluateLoginScript } from './application-rules';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'xtea-subdb-'));
  const store = new ProjectStore(join(root, 'projects'));
  const project = store.create({ name: 'Independent database' });
  const document = newDocument('runtime', 'DifferentSystem', 'System');
  document.editorSystem!.subDBs = [
    {
      id: 'REMOTE',
      attributes: { ID: 'REMOTE', Name: 'jdbc:postgresql://old/example', Password: 'inert' },
    },
  ];
  store.saveApplication(project.id, 0, { formatVersion: 2, documents: [document], mappings: [] });
  const source = join(root, 'source with spaces.sqlite');
  const writer = new DatabaseSync(source);
  writer.exec(
    "PRAGMA journal_mode=WAL; CREATE TABLE records(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO records VALUES (7,'wal row')",
  );
  return {
    root,
    store,
    project,
    document,
    source,
    writer,
    close: () => {
      writer.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
const serialize = (bundle: ProjectBackup) => Buffer.from(JSON.stringify(bundle));

test('sub-DB copy creation sweeps marked dead-owner siblings without touching in-flight copies', () => {
  const f = fixture();
  try {
    const directory = join(f.store.root, f.project.id);
    const dead = 1_900_000_001;
    helper.setReclaimProbe((pid) => pid === dead);
    const stale = mkdtempSync(join(directory, '.pending-checkpoint-'));
    const inFlight = mkdtempSync(join(directory, '.backup-export-'));
    writeFileSync(
      join(stale, '.xtea-retained.json'),
      JSON.stringify({
        format: 'xtea-retained-copy',
        version: 1,
        ownerPid: dead,
        childPid: dead,
      }),
    );
    expect(f.store.bindSubDb(f.project.id, 'REMOTE', f.source)).toBeDefined();
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(inFlight)).toBe(true);
  } finally {
    helper.reset();
    f.close();
  }
});

test('unconfirmed helper exit retains the private sub-DB copy without publishing a binding', () => {
  const f = fixture();
  try {
    helper.killOnAckOnce();
    helper.forceExitUnconfirmedOnce();
    expect(() => f.store.bindSubDb(f.project.id, 'REMOTE', f.source)).toThrow(/読取元をSQLite/);
    const directory = join(f.store.root, f.project.id);
    expect(readdirSync(directory).filter((name) => name.startsWith('.subdb-'))).toHaveLength(1);
    expect(f.store.subDbs(f.project.id)[0]!.status).toBe('postgresql-unconfigured');
    expect(runBoundedOperatorRead(f.writer, 'SELECT count(*) AS n FROM records')).toEqual([
      { n: '1' },
    ]);
    expect(readdirSync(directory).filter((name) => name.startsWith('.subdb-'))).toEqual([]);
    expect(f.store.subDbs(f.project.id)[0]!.status).toBe('postgresql-unconfigured');
  } finally {
    helper.reset();
    f.close();
  }
});

test('local binding snapshots committed WAL, preserves JDBC metadata, and isolates projects with the same ID', () => {
  const f = fixture();
  try {
    const first = f.store.bindSubDb(f.project.id, 'REMOTE', f.source);
    const path = join(f.store.root, f.project.id, subDbPath(first));
    const snapshot = new DatabaseSync(path, { readOnly: true });
    try {
      expect(snapshot.prepare('SELECT * FROM records').all()).toEqual([{ id: 7, name: 'wal row' }]);
    } finally {
      snapshot.close();
    }
    expect(
      f.store.application(f.project.id).definition.documents[0]!.editorSystem!.subDBs[0]!.attributes
        .Name,
    ).toBe('jdbc:postgresql://old/example');
    expect(f.store.subDbs(f.project.id)).toEqual([
      {
        document: 'DifferentSystem',
        id: 'REMOTE',
        status: 'bound',
        file: subDbPath(first),
        size: first.size,
      },
    ]);
    const other = f.store.create({ name: 'Other project' });
    f.store.saveApplication(other.id, 0, {
      formatVersion: 2,
      documents: [f.document],
      mappings: [],
    });
    f.writer.exec("INSERT INTO records VALUES (8,'other')");
    const second = f.store.bindSubDb(other.id, 'REMOTE', f.source);
    expect(second.sha256).not.toBe(first.sha256);
    expect(f.store.subDbs(f.project.id)[0]).toMatchObject({ file: subDbPath(first) });
    expect(f.store.subDbs(other.id)[0]).toMatchObject({ file: subDbPath(second) });
    expect(f.store.unbindSubDb(other.id, 'REMOTE')).toBe(true);
    expect(f.store.subDbs(other.id)[0]!.status).toBe('postgresql-unconfigured');
    expect(existsSync(join(f.store.root, other.id, subDbPath(second)))).toBe(true);
    expect(f.store.subDbs(f.project.id)[0]!.status).toBe('bound');
  } finally {
    f.close();
  }
});

test('the same sub-DB ID in two systems is scoped per document and ambiguous commands fail closed', () => {
  const f = fixture();
  try {
    const second = newDocument('runtime', 'SecondSystem', 'System');
    second.editorSystem!.subDBs = [{ id: 'REMOTE', attributes: { ID: 'REMOTE' } }];
    const state = f.store.application(f.project.id);
    f.store.saveApplication(f.project.id, state.revision, {
      formatVersion: 2,
      documents: [f.document, second],
      mappings: [],
    });
    expect(() => f.store.bindSubDb(f.project.id, 'REMOTE', f.source)).toThrow(/--document/);
    const first = f.store.bindSubDb(f.project.id, 'REMOTE', f.source, f.document.id);
    const directory = join(f.store.root, f.project.id);
    const before = readFileSync(join(directory, subDbPath(first)));
    // RV-I04-R1-02: ambiguity comes from declarations even with only one bound row.
    expect(() => f.store.unbindSubDb(f.project.id, 'REMOTE')).toThrow(/--document/);
    expect(f.store.subDbs(f.project.id)[0]).toMatchObject({
      status: 'bound',
      file: subDbPath(first),
    });
    expect(readFileSync(join(directory, subDbPath(first)))).toEqual(before);
    expect(() => unbindSubDb(directory, 'REMOTE', f.document.id, state.revision)).toThrow(
      /定義が変更/,
    );
    expect(f.store.unbindSubDb(f.project.id, 'REMOTE', second.id)).toBe(false);
    expect(f.store.unbindSubDb(f.project.id, 'REMOTE', f.document.id)).toBe(true);
    expect(f.store.bindSubDb(f.project.id, 'REMOTE', f.source, f.document.id)).toEqual(first);
    f.writer.exec("INSERT INTO records VALUES (8,'second system')");
    const other = f.store.bindSubDb(f.project.id, 'REMOTE', f.source, second.id);
    expect(first.sha256).not.toBe(other.sha256);
    expect(f.store.subDbs(f.project.id)).toMatchObject([
      { document: f.document.id, id: 'REMOTE', file: subDbPath(first) },
      { document: second.id, id: 'REMOTE', file: subDbPath(other) },
    ]);
    const main = new DatabaseSync(join(directory, 'data.sqlite3'));
    try {
      const a = attachSubDb(main, directory, f.document.id, 'REMOTE');
      const b = attachSubDb(main, directory, second.id, 'REMOTE');
      expect(a.schema).not.toBe(b.schema);
      expect(main.prepare('SELECT COUNT(*) AS n FROM ' + a.table('records')).get()).toEqual({
        n: 1,
      });
      expect(main.prepare('SELECT COUNT(*) AS n FROM ' + b.table('records')).get()).toEqual({
        n: 2,
      });
    } finally {
      main.close();
    }
    expect(() => f.store.unbindSubDb(f.project.id, 'REMOTE')).toThrow(/--document/);
    expect(f.store.unbindSubDb(f.project.id, 'REMOTE', second.id)).toBe(true);
    expect(f.store.subDbs(f.project.id)[0]).toMatchObject({ status: 'bound' });
  } finally {
    f.close();
  }
});

test('bad sources and identifiers cannot replace an existing binding or publish a partial snapshot', () => {
  const f = fixture();
  try {
    const binding = f.store.bindSubDb(f.project.id, 'REMOTE', f.source);
    const directory = join(f.store.root, f.project.id);
    const before = readFileSync(join(directory, subDbPath(binding)));
    const bad = join(f.root, 'bad.sqlite');
    writeFileSync(bad, Buffer.alloc(512, 9));
    expect(() => f.store.bindSubDb(f.project.id, 'REMOTE', bad)).toThrow(/SQLite/);
    expect(() => f.store.bindSubDb(f.project.id, 'REMOTE', join(f.root, 'missing'))).toThrow(
      /SQLite/,
    );
    expect(() => f.store.bindSubDb(f.project.id, '../escape', f.source)).toThrow(/ID/);
    expect(f.store.subDbs(f.project.id)[0]).toMatchObject({
      status: 'bound',
      file: subDbPath(binding),
    });
    expect(readFileSync(join(directory, subDbPath(binding)))).toEqual(before);
    expect(readdirSync(directory).filter((name) => name.startsWith('.subdb-'))).toEqual([]);
    const managed = join(directory, subDbPath(binding));
    writeFileSync(managed, Buffer.alloc(before.length, 9));
    expect(f.store.subDbs(f.project.id)[0]!.status).toBe('missing');
    expect(() => f.store.exportBackup(f.project.id)).toThrow(/サブDB/);
    const main = new DatabaseSync(join(directory, 'data.sqlite3'));
    try {
      expect(() => attachSubDb(main, directory, f.document.id, 'REMOTE')).toThrow(/ハッシュ/);
      rmSync(managed);
      expect(() => attachSubDb(main, directory, f.document.id, 'REMOTE')).toThrow(/ありません/);
    } finally {
      main.close();
    }
  } finally {
    f.close();
  }
});

test('managed snapshot is attached read-only with separately quoted schema and table', () => {
  const f = fixture();
  try {
    f.writer.exec(
      'CREATE TABLE "odd""name" (value TEXT); INSERT INTO "odd""name" VALUES (\'remote\')',
    );
    const binding = f.store.bindSubDb(f.project.id, 'REMOTE', f.source);
    const directory = join(f.store.root, f.project.id);
    const main = new DatabaseSync(join(directory, 'data.sqlite3'));
    try {
      main.exec('CREATE TABLE "odd""name" (value TEXT); INSERT INTO "odd""name" VALUES (\'main\')');
      const before = readFileSync(join(directory, subDbPath(binding)));
      const attached = attachSubDb(main, directory, f.document.id, 'REMOTE');
      expect(main.prepare('SELECT value FROM ' + attached.table('odd"name')).get()).toEqual({
        value: 'remote',
      });
      main.exec('BEGIN IMMEDIATE');
      expect(main.prepare('SELECT value FROM "odd""name"').get()).toEqual({ value: 'main' });
      expect(() =>
        main.exec('INSERT INTO ' + attached.table('odd"name') + " VALUES ('bad')"),
      ).toThrow(/readonly/i);
      expect(() => main.exec('DROP TABLE ' + attached.table('odd"name'))).toThrow(/readonly/i);
      main.exec('ROLLBACK');
      expect(readFileSync(join(directory, subDbPath(binding)))).toEqual(before);
    } finally {
      main.close();
    }
  } finally {
    f.close();
  }
});

test('generated TableOperator select/count resolves managed sub-DB rather than a main lookalike; writes and cross-DB SQL refuse', () => {
  const f = fixture();
  try {
    f.writer.exec(
      'ALTER TABLE records ADD COLUMN private TEXT; UPDATE records SET private=\'hidden\'; CREATE TABLE secret(x TEXT); INSERT INTO secret VALUES(\'hidden table\'); CREATE TABLE "odd""table" (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO "odd""table" VALUES (11,\'quoted\')',
    );
    const binding = f.store.bindSubDb(f.project.id, 'REMOTE', f.source);
    const directory = join(f.store.root, f.project.id);
    const bytes = readFileSync(join(directory, subDbPath(binding)));
    const db = new DatabaseSync(join(directory, 'data.sqlite3'));
    try {
      const fields = [
        { ...newField('id', 'id'), type: 'INTEGER', size: 8, nullable: false },
        { ...newField('name', 'name'), size: 30 },
      ];
      const mainTable = {
        ...newTable('LocalRecords', 'Local'),
        fields,
        keys: [{ type: 'PK', fields: ['id'] }],
      };
      const remoteTable = {
        ...newTable('RemoteRecords', 'Remote'),
        fields: structuredClone(fields),
        keys: [{ type: 'PK', fields: ['id'] }],
        attributes: { DB: 'REMOTE', ModuleID: 'records' },
      };
      f.document.tables.push(mainTable, remoteTable);
      db.exec(
        "CREATE TABLE records(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO records VALUES (7,'wrong main')",
      );
      db.prepare('INSERT INTO xtea_table_bindings VALUES (?,?,?,?)').run(
        f.document.id,
        mainTable.id,
        'records',
        JSON.stringify(mainTable),
      );
      const request = (operation: string, table = remoteTable.id): OperatorRequest => ({
        operation,
        table,
        keys: [],
        order: '',
        fields: '',
        distinct: false,
      });
      expect(executeTableOperator(db, f.document, request('select'))).toMatchObject([
        { id: '7', name: 'wal row' },
      ]);
      expect(executeTableOperator(db, f.document, request('count'))).toBe(1);
      const session = newRuntimeSession(db, f.document, 1);
      bindSession(db, session, f.document);
      evaluateLoginScript(db, {
        ...f.document,
        scripts: [
          {
            id: 'probe',
            name: '',
            event: 'LoginScript',
            phase: '',
            attributes: {},
            text: `const op=instance.createTableOperator('Select','RemoteRecords'); op.next(); session.setAttribute('remoteResult',op.getValueOf('name'));`,
          },
        ],
      });
      expect(session.attributes.remoteResult).toBe('wal row');
      expect(
        executeTableOperator(db, f.document, {
          ...request('select'),
          keys: [{ field: 'id', value: 7, prefix: '', postfix: '' }],
        }),
      ).toMatchObject([{ id: '7', name: 'wal row' }]);
      const schema = String(
        db
          .prepare('PRAGMA database_list')
          .all()
          .find((row) => String(row.name).startsWith('xtea_sub_'))!.name,
      );
      const remote = { schema, physical: 'records', fields: ['id', 'name'] };
      expect(() => db.exec(`INSERT INTO "${schema}".records (id,name) VALUES (9,'bad')`)).toThrow(
        /readonly/i,
      );
      remoteTable.attributes.ModuleID = 'odd"table';
      expect(executeTableOperator(db, f.document, request('select'))).toMatchObject([
        { id: '11', name: 'quoted' },
      ]);
      remoteTable.attributes.ModuleID = 'records';
      expect(() =>
        withOperatorReadAuthorization(
          db,
          f.document,
          () => db.prepare(`SELECT sql FROM "${schema}".sqlite_schema`),
          [],
          undefined,
          remote,
        ),
      ).toThrow();
      expect(() =>
        withOperatorReadAuthorization(
          db,
          f.document,
          () => db.prepare(`SELECT private FROM "${schema}".records`),
          [],
          undefined,
          remote,
        ),
      ).toThrow();
      expect(() =>
        withOperatorReadAuthorization(
          db,
          f.document,
          () => db.prepare(`SELECT x FROM "${schema}".secret`),
          [],
          undefined,
          remote,
        ),
      ).toThrow();
      for (const operation of ['insert', 'update', 'delete'])
        expect(() => executeTableOperator(db, f.document, request(operation))).toThrow(
          /REMOTE.*RemoteRecords/,
        );
      expect(
        executeTableOperator(db, f.document, {
          ...request('select'),
          sqlText: 'SELECT id,name FROM RemoteRecords',
        }),
      ).toEqual([{ id: '7', name: 'wal row' }]);
      expect(() =>
        executeTableOperator(db, f.document, {
          ...request('select'),
          sqlText: 'SELECT * FROM RemoteRecords',
        }),
      ).toThrow(); // The undeclared private column is not authorized.
      expect(() =>
        executeTableOperator(db, f.document, {
          ...request('select'),
          sqlText:
            'SELECT LocalRecords.id FROM LocalRecords JOIN RemoteRecords ON LocalRecords.id=RemoteRecords.id',
        }),
      ).toThrow();
      expect(
        executeTableOperator(db, f.document, { ...request('select'), additionalWhere: 'id=7' }),
      ).toEqual([{ id: '7', name: 'wal row' }]);
      db.exec("BEGIN IMMEDIATE; UPDATE records SET name='uncommitted main' WHERE id=7");
      expect(executeTableOperator(db, f.document, request('select', mainTable.id))).toMatchObject([
        { id: '7', name: 'uncommitted main' },
      ]);
      expect(executeTableOperator(db, f.document, request('select'))).toMatchObject([
        { id: '7', name: 'wal row' },
      ]);
      db.exec('ROLLBACK');
      expect(readFileSync(join(directory, subDbPath(binding)))).toEqual(bytes);
      remoteTable.fields[1]!.attributes.PhysicalID = 'OTHER';
      expect(() => executeTableOperator(db, f.document, request('select'))).toThrow(/PhysicalID/);
      delete remoteTable.fields[1]!.attributes.PhysicalID;
      f.writer.exec("INSERT INTO records(id,name) VALUES (8,'new snapshot')");
      f.store.bindSubDb(f.project.id, 'REMOTE', f.source);
      expect(() => executeTableOperator(db, f.document, request('select'))).toThrow(/一致/);
    } finally {
      if (db.isTransaction) db.exec('ROLLBACK');
      db.close();
    }
    const reopened = new DatabaseSync(join(directory, 'data.sqlite3'));
    try {
      expect(
        executeTableOperator(reopened, f.document, {
          operation: 'count',
          table: 'RemoteRecords',
          keys: [],
          order: '',
          fields: '',
          distinct: false,
        }),
      ).toBe(2);
    } finally {
      reopened.close();
    }
    f.store.unbindSubDb(f.project.id, 'REMOTE');
    const unbound = new DatabaseSync(join(directory, 'data.sqlite3'));
    try {
      expect(() =>
        executeTableOperator(unbound, f.document, {
          operation: 'select',
          table: 'RemoteRecords',
          keys: [],
          order: '',
          fields: '',
          distinct: false,
        }),
      ).toThrow(/PostgreSQLのサーバー割当がありません: REMOTE/);
      expect(unbound.prepare('SELECT name FROM records').get()!.name).toBe('wrong main');
    } finally {
      unbound.close();
    }
  } finally {
    f.close();
  }
});

test('a managed immutable snapshot ignores unverified WAL sidecars without changing the source', () => {
  const f = fixture();
  try {
    const binding = f.store.bindSubDb(f.project.id, 'REMOTE', f.source);
    const directory = join(f.store.root, f.project.id);
    const snapshot = join(directory, subDbPath(binding));
    const original = readFileSync(snapshot);
    const injected = new DatabaseSync(snapshot);
    try {
      injected.exec("PRAGMA wal_autocheckpoint=0; INSERT INTO records VALUES (99,'sidecar only')");
      expect(injected.prepare('SELECT COUNT(*) n FROM records').get()!.n).toBe(2);
      expect(readFileSync(snapshot)).toEqual(original);
      const main = new DatabaseSync(join(directory, 'data.sqlite3'));
      try {
        const remote = ensureSubDb(main, directory, f.document.id, 'REMOTE');
        expect(main.prepare('SELECT id,name FROM ' + remote.table('records')).all()).toEqual([
          { id: 7, name: 'wal row' },
        ]);
        expect(() => main.exec('DELETE FROM ' + remote.table('records'))).toThrow(/readonly/i);
      } finally {
        main.close();
      }
    } finally {
      injected.close();
    }
  } finally {
    f.close();
  }
});

test('managed attachment reuse rejects spoofed schemas and the SQLite attachment limit explicitly', () => {
  const f = fixture();
  try {
    const binding = f.store.bindSubDb(f.project.id, 'REMOTE', f.source);
    const directory = join(f.store.root, f.project.id);
    const mainPath = join(directory, 'data.sqlite3');
    const spoof = new DatabaseSync(mainPath);
    try {
      const schema = subDbSchema(f.document.id, 'REMOTE');
      spoof.prepare(`ATTACH DATABASE ? AS "${schema}"`).run(join(directory, subDbPath(binding)));
      expect(() => ensureSubDb(spoof, directory, f.document.id, 'REMOTE')).toThrow(/管理情報/);
    } finally {
      spoof.close();
    }
    const main = new DatabaseSync(mainPath);
    try {
      transaction(main, () => {
        for (let index = 0; index < 10; index++)
          main
            .prepare('INSERT INTO xtea_subdb_bindings VALUES (?,?,?,?)')
            .run(f.document.id, 'OTHER_' + index, binding.sha256, binding.size);
      });
      const first = ensureSubDb(main, directory, f.document.id, 'REMOTE');
      expect(ensureSubDb(main, directory, f.document.id, 'REMOTE').schema).toBe(first.schema);
      for (let index = 0; index < 9; index++)
        ensureSubDb(main, directory, f.document.id, 'OTHER_' + index);
      expect(() => ensureSubDb(main, directory, f.document.id, 'OTHER_9')).toThrow(/上限/);
      expect(main.prepare('SELECT COUNT(*) n FROM xtea_subdb_bindings').get()!.n).toBe(11);
    } finally {
      main.close();
    }
  } finally {
    f.close();
  }
});

test('bounded SQL child snapshots explicit managed attachments with the current uncommitted main connection', () => {
  const f = fixture();
  try {
    const binding = f.store.bindSubDb(f.project.id, 'REMOTE', f.source);
    const directory = join(f.store.root, f.project.id);
    const bytes = readFileSync(join(directory, subDbPath(binding)));
    const main = new DatabaseSync(join(directory, 'data.sqlite3'));
    try {
      main.exec('PRAGMA journal_mode=WAL; CREATE TABLE pending (value TEXT)');
      const remote = attachSubDb(main, directory, f.document.id, 'REMOTE');
      main.exec("BEGIN IMMEDIATE; INSERT INTO pending VALUES ('uncommitted')");
      const sql =
        'SELECT value FROM main.pending UNION ALL SELECT name AS value FROM ' +
        remote.table('records');
      expect(runBoundedOperatorRead(main, sql, [], [remote.schema])).toEqual([
        { value: 'uncommitted' },
        { value: 'wal row' },
      ]);
      expect(() => runBoundedOperatorRead(main, sql)).toThrow();
      expect(() => runBoundedOperatorRead(main, sql, [], ['main'])).toThrow(/接続先/);
      expect(() => runBoundedOperatorRead(main, sql, [], [remote.schema, remote.schema])).toThrow(
        /接続先/,
      );
      for (const forbidden of [
        'INSERT INTO ' + remote.table('records') + " VALUES (8,'escape')",
        'PRAGMA writable_schema=ON',
        "ATTACH DATABASE ':memory:' AS external_db",
      ])
        expect(() => runBoundedOperatorRead(main, forbidden, [], [remote.schema])).toThrow(
          /authoriz/i,
        );
      main.exec('ROLLBACK');
      expect(main.prepare('SELECT * FROM pending').all()).toEqual([]);
      expect(readFileSync(join(directory, subDbPath(binding)))).toEqual(bytes);
    } finally {
      if (main.isTransaction) main.exec('ROLLBACK');
      main.close();
    }
  } finally {
    f.close();
  }
});

test('whole backup restores bindings and validates missing, extra, corrupt and old-format snapshots before publication', () => {
  const f = fixture();
  try {
    const preI04 = f.store.exportBackup(f.project.id);
    expect(preI04.files.some((file) => file.path.startsWith('subdb/'))).toBe(false);
    const binding = f.store.bindSubDb(f.project.id, 'REMOTE', f.source);
    const bundle = f.store.exportBackup(f.project.id);
    expect(bundle.files.map((file) => file.path)).toContain(subDbPath(binding));
    // A valid restore stage has two UUID directories; on Windows the full
    // content-addressed snapshot path can exceed MAX_PATH even when main fits.
    const target = new ProjectStore(join(f.root, 'restore-' + 'x'.repeat(87)));
    expect(target.confirmRestore(target.previewBackup(serialize(preI04)).id)).toBeDefined();
    const preview = target.previewBackup(serialize(bundle));
    const restored = target.confirmRestore(preview.id);
    expect(target.subDbs(restored.id)[0]).toMatchObject({
      status: 'bound',
      file: subDbPath(binding),
    });
    const restoredPath = join(target.root, restored.id, subDbPath(binding));
    if (process.platform === 'win32') expect(restoredPath.length).toBeGreaterThan(260);
    expect(readFileSync(restoredPath)).toEqual(
      readFileSync(join(f.store.root, f.project.id, subDbPath(binding))),
    );
    const restoredMain = new DatabaseSync(join(target.root, restored.id, 'data.sqlite3'));
    try {
      const attached = attachSubDb(
        restoredMain,
        join(target.root, restored.id),
        f.document.id,
        'REMOTE',
      );
      expect(restoredMain.prepare('SELECT name FROM ' + attached.table('records')).get()).toEqual({
        name: 'wal row',
      });
      expect(() => restoredMain.exec('DELETE FROM ' + attached.table('records'))).toThrow(
        /readonly/i,
      );
    } finally {
      restoredMain.close();
    }
    const missing = structuredClone(bundle);
    missing.files = missing.files.filter((file) => file.path !== subDbPath(binding));
    expect(() => target.previewBackup(serialize(missing))).toThrow(/サブDB/);
    const duplicate = structuredClone(bundle);
    duplicate.files.push(
      structuredClone(duplicate.files.find((file) => file.path === subDbPath(binding))!),
    );
    expect(() => target.previewBackup(serialize(duplicate))).toThrow(/重複/);
    const corrupt = structuredClone(bundle);
    corrupt.files.find((file) => file.path === subDbPath(binding))!.base64 =
      Buffer.from('bad').toString('base64');
    expect(() => target.previewBackup(serialize(corrupt))).toThrow(/サイズ|ハッシュ/);
    // Even a self-consistent manifest and binding must not admit non-SQLite bytes.
    const invalid = structuredClone(bundle);
    const fake = Buffer.alloc(4096, 9);
    const sha256 = createHash('sha256').update(fake).digest('hex');
    const mainFile = invalid.files.find((file) => file.path === 'data.sqlite3')!;
    const mainPath = join(f.root, 'invalid-backup-main.sqlite3');
    writeFileSync(mainPath, Buffer.from(mainFile.base64, 'base64'));
    const main = new DatabaseSync(mainPath);
    main.prepare('UPDATE xtea_subdb_bindings SET sha256=?,size=?').run(sha256, fake.length);
    main.close();
    const updated = readFileSync(mainPath);
    Object.assign(mainFile, {
      size: updated.length,
      sha256: createHash('sha256').update(updated).digest('hex'),
      base64: updated.toString('base64'),
    });
    Object.assign(
      invalid.files.find((file) => file.path === subDbPath(binding))!,
      {
        path: 'subdb/' + sha256 + '.sqlite3',
        size: fake.length,
        sha256,
        base64: fake.toString('base64'),
      },
    );
    expect(() => target.previewBackup(serialize(invalid))).toThrow(/検証・移行|SQLite/);
    const extra = structuredClone(bundle);
    const contents = Buffer.from('extra');
    extra.files.push({
      path: 'subdb/' + 'a'.repeat(64) + '.sqlite3',
      size: contents.length,
      sha256: createHash('sha256').update(contents).digest('hex'),
      base64: contents.toString('base64'),
    });
    expect(() => target.previewBackup(serialize(extra))).toThrow(/サブDB/);
    expect(target.list().projects).toHaveLength(2);
    expect(f.store.unbindSubDb(f.project.id, 'REMOTE')).toBe(true);
    const oldShape = f.store.exportBackup(f.project.id);
    expect(oldShape.files.some((file) => file.path.startsWith('subdb/'))).toBe(false);
    expect(target.confirmRestore(target.previewBackup(serialize(oldShape)).id)).toBeDefined();
  } finally {
    f.close();
  }
});

test('a DB-tagged local binding is refused rather than treated as the sub-DB', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(
      'CREATE TABLE xtea_table_bindings(document TEXT,table_id TEXT,physical TEXT,definition TEXT)',
    );
    db.prepare('INSERT INTO xtea_table_bindings VALUES(?,?,?,?)').run(
      'doc',
      'rows',
      'local_copy',
      JSON.stringify({ attributes: { DB: 'OTHER' } }),
    );
    db.prepare('INSERT INTO xtea_table_bindings VALUES(?,?,?,?)').run(
      'doc',
      'main',
      'main_rows',
      JSON.stringify({ attributes: {} }),
    );
    expect(() => physicalTable(db, 'doc', 'rows')).toThrow(/OTHER.*rows/);
    expect(physicalTable(db, 'doc', 'main')).toBe('main_rows');
    expect(subDbBindings(db)).toEqual([]);
  } finally {
    db.close();
  }
});
