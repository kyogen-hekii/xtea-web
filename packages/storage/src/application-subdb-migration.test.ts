import { test, expect } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { executionFixture } from '../../../tests/fixtures/execution';
import { promptListFixture } from '../../../tests/fixtures/prompt-list';
import { newField, newTable } from '@xtea/model';
import { mutateBackupSqlite } from '../../../tests/fixtures/project-backup-tamper';
import { ProjectStore } from './index';
import { physicalTable } from './application-store';
import { resolveSubDbTable, subDbPath, subDbTableBindingName } from './subdb';

function setup(
  prefix = 'IndependentMigration',
  ddl = "CREATE TABLE source_rows(ID INTEGER PRIMARY KEY,COUNT INTEGER NOT NULL,NOTE TEXT,SECRET TEXT); INSERT INTO source_rows VALUES(1,7,'external','hidden')",
) {
  const f = executionFixture(prefix);
  f.document.editorSystem!.subDBs = [
    { id: 'READ', attributes: { ID: 'READ', Name: 'jdbc:original' } },
  ];
  const root = mkdtempSync(join(tmpdir(), 'i04-migrate-'));
  const store = new ProjectStore(join(root, 'projects'));
  const id = store.create({ name: 'Generic sub-DB application' }).id;
  const source = join(root, 'source.sqlite');
  const writer = new DatabaseSync(source);
  writer.exec(ddl);
  writer.close();
  const makeRemote = () => {
    f.table.attributes = { DB: 'READ', ModuleID: 'source_rows' };
  };
  return { ...f, root, store, id, source, makeRemote, path: join(store.root, id, 'data.sqlite3') };
}
const serialize = (bundle: ReturnType<ProjectStore['exportBackup']>) =>
  Buffer.from(JSON.stringify(bundle));

test('apply a newly created bound sub-DB without local shadow/remote DDL; backup, restore and unbind remain safe', () => {
  const f = setup();
  f.makeRemote();
  f.store.saveApplication(f.id, 0, f.definition);
  const binding = f.store.bindSubDb(f.id, 'READ', f.source, f.document.id);
  const snapshot = join(f.store.root, f.id, subDbPath(binding));
  const original = readFileSync(snapshot);
  const plan = f.store.planApplication(f.id, f.document.id);
  expect(plan.changes.flatMap((item) => item.errors)).toEqual([]);
  expect(
    f.store.applyApplication(f.id, 1, f.document.id, {
      planToken: plan.planToken,
      confirmDestructive: true,
    }).activeRevision,
  ).toBe(1);
  const db = new DatabaseSync(f.path);
  try {
    const row = db
      .prepare('SELECT physical FROM xtea_table_bindings WHERE document=? AND table_id=?')
      .get(f.document.id, f.table.id)!;
    expect(row.physical).toBe(subDbTableBindingName(f.document.id, f.table.id));
    expect(
      db.prepare('SELECT 1 FROM sqlite_schema WHERE name=?').get(row.physical!),
    ).toBeUndefined();
    expect(() => physicalTable(db, f.document.id, f.table.id)).toThrow(/READ/);
  } finally {
    db.close();
  }
  expect(
    f.store.applicationList(f.id, f.document.id + '_List', {}).records[0]!.values[
      f.table.id + '.NOTE'
    ],
  ).toBe('external');
  expect(f.store.planApplication(f.id, f.document.id).changes[0]!.action).toBe('reuse');
  expect(() =>
    f.store.writeApplicationRecord(f.id, f.document.id + '_Edit', 'create', {
      definitionRevision: 1,
      values: { ID: '2', COUNT: '3', NOTE: 'forbidden' },
    }),
  ).toThrow(/READ/);
  expect(readFileSync(snapshot)).toEqual(original);
  const backup = f.store.exportBackup(f.id);
  const target = new ProjectStore(join(f.root, 'restored'));
  for (const sql of [
    `UPDATE xtea_table_bindings SET physical='invalid-marker' WHERE table_id='${f.table.id}'`,
    `UPDATE xtea_table_bindings SET definition=json_set(definition,'$.attributes.ModuleID','other') WHERE table_id='${f.table.id}'`,
    `UPDATE xtea_table_bindings SET definition=json_set(definition,'$.fields[0].attributes.PhysicalID','other') WHERE table_id='${f.table.id}'`,
    `CREATE TABLE "${subDbTableBindingName(f.document.id, f.table.id)}"(x TEXT)`,
  ])
    expect(
      () => target.previewBackup(mutateBackupSqlite(backup, 'data.sqlite3', sql)),
      sql,
    ).toThrow();
  const restored = target.confirmRestore(target.previewBackup(serialize(backup)).id);
  expect(
    target.applicationList(restored.id, f.document.id + '_List', {}).records[0]!.values[
      f.table.id + '.NOTE'
    ],
  ).toBe('external');
  target.unbindSubDb(restored.id, 'READ', f.document.id);
  expect(() => target.applicationList(restored.id, f.document.id + '_List', {})).toThrow(/READ/);
  const unbound = target.exportBackup(restored.id);
  expect(unbound.files.some((file) => file.path.startsWith('subdb/'))).toBe(false);
  expect(target.confirmRestore(target.previewBackup(serialize(unbound)).id)).toBeDefined();
});

test('restore rejects a self-consistent snapshot with incompatible data or schema before publication', () => {
  const f = setup('ForgedSnapshot');
  f.makeRemote();
  f.store.saveApplication(f.id, 0, f.definition);
  const original = f.store.bindSubDb(f.id, 'READ', f.source, f.document.id);
  f.store.applyApplication(f.id, 1, f.document.id);
  const backup = f.store.exportBackup(f.id);
  const target = new ProjectStore(join(f.root, 'restore-forged'));
  for (const [index, ddl] of [
    "CREATE TABLE source_rows(ID INTEGER PRIMARY KEY,COUNT TEXT NOT NULL,NOTE TEXT);INSERT INTO source_rows VALUES(1,'wrong','bad')",
    "CREATE TABLE source_rows(ID INTEGER PRIMARY KEY,COUNT INTEGER NOT NULL,NOTE TEXT);INSERT INTO source_rows VALUES(1,'not-an-integer','bad')",
  ].entries()) {
    const path = join(f.root, 'forged-' + index + '.sqlite');
    const writer = new DatabaseSync(path);
    writer.exec(ddl);
    writer.close();
    const bytes = readFileSync(path),
      hash = createHash('sha256').update(bytes).digest('hex');
    const forged = JSON.parse(
      mutateBackupSqlite(
        backup,
        'data.sqlite3',
        `UPDATE xtea_subdb_bindings SET sha256='${hash}',size=${bytes.length} WHERE id='READ'`,
      ).toString(),
    ) as typeof backup;
    const file = forged.files.find((item) => item.path === subDbPath(original))!;
    Object.assign(file, {
      path: 'subdb/' + hash + '.sqlite3',
      sha256: hash,
      size: bytes.length,
      base64: bytes.toString('base64'),
    });
    expect(() => target.previewBackup(serialize(forged))).toThrow(/サブDB/);
    expect(target.list().projects).toHaveLength(0);
  }
});

function migratedWithMainArchive(prefix: string) {
  const f = setup(prefix);
  f.store.saveApplication(f.id, 0, f.definition);
  f.store.applyApplication(f.id, 1, f.document.id);
  f.store.writeApplicationRecord(f.id, f.document.id + '_Edit', 'create', {
    definitionRevision: 1,
    values: { ID: '1', COUNT: '8', NOTE: 'saved main row' },
  });
  const db = new DatabaseSync(f.path);
  const physical = physicalTable(db, f.document.id, f.table.id);
  const original = db.prepare('SELECT * FROM "' + physical.replaceAll('"', '""') + '"').all();
  db.close();
  f.makeRemote();
  f.store.saveApplication(f.id, 1, f.definition);
  const binding = f.store.bindSubDb(f.id, 'READ', f.source, f.document.id);
  f.store.applyApplication(f.id, 2, f.document.id);
  return { ...f, physical, original, binding };
}

test('RV-I04-R2D-01 legacy-format active binding refuses incompatible rebind atomically', () => {
  const f = migratedWithMainArchive('LegacyRebind');
  const db = new DatabaseSync(f.path);
  db.prepare('UPDATE xtea_table_bindings SET physical=? WHERE document=? AND table_id=?').run(
    f.physical,
    f.document.id,
    f.table.id,
  );
  db.close();
  const directory = join(f.store.root, f.id);
  const oldSnapshot = readFileSync(join(directory, subDbPath(f.binding)));
  const oldFiles = readdirSync(join(directory, 'subdb')).sort();
  for (const [index, ddl] of [
    "CREATE TABLE source_rows(ID INTEGER PRIMARY KEY,COUNT TEXT NOT NULL,NOTE TEXT);INSERT INTO source_rows VALUES(1,'wrong','bad')",
    "CREATE TABLE source_rows(ID INTEGER PRIMARY KEY,COUNT INTEGER NOT NULL,NOTE TEXT);INSERT INTO source_rows VALUES(1,'invalid','bad')",
  ].entries()) {
    const path = join(f.root, 'bad-legacy-rebind-' + index + '.sqlite');
    const source = new DatabaseSync(path);
    source.exec(ddl);
    source.close();
    expect(() => f.store.bindSubDb(f.id, 'READ', path, f.document.id)).toThrow(/サブDB/);
    expect(f.store.subDbs(f.id)[0]!.file).toBe(subDbPath(f.binding));
    expect(readdirSync(join(directory, 'subdb')).sort()).toEqual(oldFiles);
    expect(readFileSync(join(directory, subDbPath(f.binding)))).toEqual(oldSnapshot);
  }
  expect(
    f.store.applicationList(f.id, f.document.id + '_List', {}).records[0]!.values[
      f.table.id + '.NOTE'
    ],
  ).toBe('external');
  const source = new DatabaseSync(f.source);
  source.exec("UPDATE source_rows SET NOTE='compatible replacement'");
  source.close();
  const next = f.store.bindSubDb(f.id, 'READ', f.source, f.document.id);
  expect(next.sha256).not.toBe(f.binding.sha256);
  expect(
    f.store.applicationList(f.id, f.document.id + '_List', {}).records[0]!.values[
      f.table.id + '.NOTE'
    ],
  ).toBe('compatible replacement');
  expect(readFileSync(join(directory, subDbPath(f.binding)))).toEqual(oldSnapshot);
  const after = new DatabaseSync(f.path);
  try {
    expect(after.prepare('SELECT * FROM "' + f.physical.replaceAll('"', '""') + '"').all()).toEqual(
      f.original,
    );
  } finally {
    after.close();
  }
  const target = new ProjectStore(join(f.root, 'restore-compatible-legacy'));
  const restored = target.confirmRestore(
    target.previewBackup(serialize(f.store.exportBackup(f.id))).id,
  );
  expect(
    target.applicationList(restored.id, f.document.id + '_List', {}).records[0]!.values[
      f.table.id + '.NOTE'
    ],
  ).toBe('compatible replacement');
});

test.each([
  [
    'schema',
    "CREATE TABLE source_rows(ID INTEGER PRIMARY KEY,COUNT TEXT NOT NULL,NOTE TEXT);INSERT INTO source_rows VALUES(1,'wrong','bad')",
    /サブDB.*物理型/,
  ],
  [
    'values',
    "CREATE TABLE source_rows(ID INTEGER PRIMARY KEY,COUNT INTEGER NOT NULL,NOTE TEXT);INSERT INTO source_rows VALUES(1,'invalid','bad')",
    /サブDB.*値が型/,
  ],
])(
  'RV-I04-R2D-01 runtime and backup refuse a pre-existing legacy binding with incompatible %s',
  (_label, ddl, error) => {
    const f = migratedWithMainArchive('LegacyExisting');
    const badPath = join(f.root, 'existing-bad.sqlite');
    const source = new DatabaseSync(badPath);
    source.exec(ddl);
    source.close();
    const bytes = readFileSync(badPath),
      hash = createHash('sha256').update(bytes).digest('hex');
    const directory = join(f.store.root, f.id);
    writeFileSync(join(directory, 'subdb', hash + '.sqlite3'), bytes);
    const db = new DatabaseSync(f.path);
    db.prepare('UPDATE xtea_table_bindings SET physical=? WHERE document=? AND table_id=?').run(
      f.physical,
      f.document.id,
      f.table.id,
    );
    db.prepare('UPDATE xtea_subdb_bindings SET sha256=?,size=? WHERE document=? AND id=?').run(
      hash,
      bytes.length,
      f.document.id,
      'READ',
    );
    db.close();
    expect(() => f.store.applicationList(f.id, f.document.id + '_List', {})).toThrow(error);
    expect(() => f.store.exportBackup(f.id)).toThrow(error);
    expect(readFileSync(join(directory, 'subdb', hash + '.sqlite3'))).toEqual(bytes);
    const after = new DatabaseSync(f.path);
    try {
      expect(
        after.prepare('SELECT * FROM "' + f.physical.replaceAll('"', '""') + '"').all(),
      ).toEqual(f.original);
    } finally {
      after.close();
    }
    expect(f.store.unbindSubDb(f.id, 'READ', f.document.id)).toBe(true);
    const target = new ProjectStore(join(f.root, 'restore-unbound-legacy'));
    const restored = target.confirmRestore(
      target.previewBackup(serialize(f.store.exportBackup(f.id))).id,
    );
    expect(() => target.applicationList(restored.id, f.document.id + '_List', {})).toThrow(/READ/);
  },
);

test('RV-I04-R2D-01 legacy runtime validation is specific to the exact definition and connection', () => {
  const f = migratedWithMainArchive('LegacyCache');
  const db = new DatabaseSync(f.path);
  try {
    db.prepare('UPDATE xtea_table_bindings SET physical=? WHERE document=? AND table_id=?').run(
      f.physical,
      f.document.id,
      f.table.id,
    );
    const first = resolveSubDbTable(db, f.document, f.table);
    expect(db.prepare('SELECT NOTE FROM ' + first.from).get()!.NOTE).toBe('external');
    expect(resolveSubDbTable(db, f.document, f.table).from).toBe(first.from);
    const changed = structuredClone(f.table);
    changed.fields.find((field) => field.id === 'COUNT')!.type = 'VARCHAR';
    expect(() => resolveSubDbTable(db, f.document, changed)).toThrow(/サブDB.*物理型/);
    expect(resolveSubDbTable(db, f.document, f.table).from).toBe(first.from);
    const source = new DatabaseSync(f.source);
    source.exec("UPDATE source_rows SET NOTE='new legacy snapshot'");
    source.close();
    f.store.bindSubDb(f.id, 'READ', f.source, f.document.id);
    expect(() => resolveSubDbTable(db, f.document, f.table)).toThrow(/一致/);
    expect(db.prepare('SELECT NOTE FROM ' + first.from).get()!.NOTE).toBe('external');
  } finally {
    db.close();
  }
  const fresh = new DatabaseSync(f.path);
  try {
    const remote = resolveSubDbTable(fresh, f.document, f.table);
    expect(fresh.prepare('SELECT NOTE FROM ' + remote.from).get()!.NOTE).toBe(
      'new legacy snapshot',
    );
  } finally {
    fresh.close();
  }
});

test('RV-I04-R2D-01 restore refuses incompatible snapshots when a marker is replaced with the preserved main archive', () => {
  const f = migratedWithMainArchive('LegacyRestore');
  const backup = f.store.exportBackup(f.id);
  const target = new ProjectStore(join(f.root, 'restore-forged-legacy'));
  for (const [index, ddl] of [
    "CREATE TABLE source_rows(ID INTEGER PRIMARY KEY,COUNT TEXT NOT NULL,NOTE TEXT);INSERT INTO source_rows VALUES(1,'wrong','bad')",
    "CREATE TABLE source_rows(ID INTEGER PRIMARY KEY,COUNT INTEGER NOT NULL,NOTE TEXT);INSERT INTO source_rows VALUES(1,'invalid','bad')",
  ].entries()) {
    const path = join(f.root, 'bad-legacy-restore-' + index + '.sqlite');
    const source = new DatabaseSync(path);
    source.exec(ddl);
    source.close();
    const bytes = readFileSync(path),
      hash = createHash('sha256').update(bytes).digest('hex');
    const sql = `UPDATE xtea_table_bindings SET physical=(SELECT physical FROM xtea_schema_archives WHERE document='${f.document.id}' AND table_id='${f.table.id}') WHERE document='${f.document.id}' AND table_id='${f.table.id}'; UPDATE xtea_subdb_bindings SET sha256='${hash}',size=${bytes.length} WHERE id='READ'`;
    const forged = JSON.parse(
      mutateBackupSqlite(backup, 'data.sqlite3', sql).toString(),
    ) as typeof backup;
    const file = forged.files.find((item) => item.path === subDbPath(f.binding))!;
    Object.assign(file, {
      path: 'subdb/' + hash + '.sqlite3',
      sha256: hash,
      size: bytes.length,
      base64: bytes.toString('base64'),
    });
    expect(() => target.previewBackup(serialize(forged))).toThrow(/サブDB/);
    expect(target.list().projects).toHaveLength(0);
  }
  expect(f.store.application(f.id).activeRevision).toBe(2);
});

test('switching an existing main binding to sub-DB archives the original table unchanged and refuses a silent switch back', () => {
  const f = setup('ExistingData');
  f.store.saveApplication(f.id, 0, f.definition);
  f.store.applyApplication(f.id, 1, f.document.id);
  f.store.writeApplicationRecord(f.id, f.document.id + '_Edit', 'create', {
    definitionRevision: 1,
    values: { ID: '1', COUNT: '9', NOTE: 'local original' },
  });
  const db = new DatabaseSync(f.path);
  const oldPhysical = physicalTable(db, f.document.id, f.table.id);
  const before = db.prepare('SELECT * FROM "' + oldPhysical.replaceAll('"', '""') + '"').all();
  db.close();
  f.makeRemote();
  f.store.saveApplication(f.id, 1, f.definition);
  const binding = f.store.bindSubDb(f.id, 'READ', f.source, f.document.id);
  const bytes = readFileSync(join(f.store.root, f.id, subDbPath(binding)));
  f.store.applyApplication(f.id, 2, f.document.id);
  const check = new DatabaseSync(f.path);
  try {
    expect(
      check.prepare('SELECT * FROM "' + oldPhysical.replaceAll('"', '""') + '"').all(),
    ).toEqual(before);
    expect(
      check
        .prepare('SELECT physical FROM xtea_schema_archives WHERE document=? AND table_id=?')
        .get(f.document.id, f.table.id)!.physical,
    ).toBe(oldPhysical);
  } finally {
    check.close();
  }
  expect(
    f.store.applicationList(f.id, f.document.id + '_List', {}).records[0]!.values[
      f.table.id + '.NOTE'
    ],
  ).toBe('external');
  expect(readFileSync(join(f.store.root, f.id, subDbPath(binding)))).toEqual(bytes);
  const backup = f.store.exportBackup(f.id);
  const target = new ProjectStore(join(f.root, 'restore-existing'));
  const restored = target.confirmRestore(target.previewBackup(serialize(backup)).id);
  const restoredDb = new DatabaseSync(join(target.root, restored.id, 'data.sqlite3'));
  try {
    expect(
      restoredDb.prepare('SELECT * FROM "' + oldPhysical.replaceAll('"', '""') + '"').all(),
    ).toEqual(before);
  } finally {
    restoredDb.close();
  }
  f.table.attributes = {};
  f.store.saveApplication(f.id, 2, f.definition);
  expect(() => f.store.applyApplication(f.id, 3, f.document.id)).toThrow(/主DBへの移行/);
  expect(f.store.application(f.id).activeRevision).toBe(2);
  const after = new DatabaseSync(f.path);
  try {
    expect(
      after.prepare('SELECT * FROM "' + oldPhysical.replaceAll('"', '""') + '"').all(),
    ).toEqual(before);
  } finally {
    after.close();
  }
});

test('pre-I04 DB-tagged local bindings migrate to versioned markers without mutating the old table', () => {
  const f = setup('OlderBinding');
  f.store.saveApplication(f.id, 0, f.definition);
  f.store.applyApplication(f.id, 1, f.document.id);
  f.store.writeApplicationRecord(f.id, f.document.id + '_Edit', 'create', {
    definitionRevision: 1,
    values: { ID: '1', COUNT: '8', NOTE: 'historical local' },
  });
  const db = new DatabaseSync(f.path);
  const old = physicalTable(db, f.document.id, f.table.id);
  const previous = db.prepare('SELECT * FROM "' + old.replaceAll('"', '""') + '"').all();
  f.makeRemote();
  // Simulate a prior release that persisted DB-tagged metadata against a main copy.
  db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=1').run(
    JSON.stringify(f.definition),
  );
  db.prepare('UPDATE xtea_table_bindings SET definition=? WHERE document=? AND table_id=?').run(
    JSON.stringify(f.table),
    f.document.id,
    f.table.id,
  );
  db.close();
  f.store.bindSubDb(f.id, 'READ', f.source, f.document.id);
  f.store.saveApplication(f.id, 1, f.definition);
  expect(f.store.applyApplication(f.id, 2, f.document.id).activeRevision).toBe(2);
  const after = new DatabaseSync(f.path);
  try {
    expect(after.prepare('SELECT * FROM "' + old.replaceAll('"', '""') + '"').all()).toEqual(
      previous,
    );
    expect(
      after.prepare('SELECT physical FROM xtea_table_bindings WHERE table_id=?').get(f.table.id)!
        .physical,
    ).toBe(subDbTableBindingName(f.document.id, f.table.id));
    expect(
      after.prepare('SELECT physical FROM xtea_schema_archives WHERE table_id=?').get(f.table.id)!
        .physical,
    ).toBe(old);
  } finally {
    after.close();
  }
  const backup = f.store.exportBackup(f.id);
  const target = new ProjectStore(join(f.root, 'legacy-restore'));
  const restored = target.confirmRestore(target.previewBackup(serialize(backup)).id);
  expect(
    target.applicationList(restored.id, f.document.id + '_List', {}).records[0]!.values[
      f.table.id + '.NOTE'
    ],
  ).toBe('external');
  const restoredDb = new DatabaseSync(join(target.root, restored.id, 'data.sqlite3'));
  try {
    expect(restoredDb.prepare('SELECT * FROM "' + old.replaceAll('"', '""') + '"').all()).toEqual(
      previous,
    );
  } finally {
    restoredDb.close();
  }
});

test('actual imported definitions and business data preserve their local copy while reading the bound sub-DB', () => {
  const root = mkdtempSync(join(tmpdir(), 'i04-real-import-'));
  const store = new ProjectStore(join(root, 'projects'));
  const xml = `<System Name="ImportExample"><Table ID="CATALOG" Name="Catalog"><Field ID="ID" Name="ID" Type="INTEGER" Size="8" Nullable="F"/><Field ID="NOTE" Name="Note" Type="VARCHAR" Size="40" Nullable="T"/><Key Type="PK" Fields="ID"/></Table><Function ID="CatalogList" Type="XF100" Name="Browse" PrimaryTable="CATALOG"><Column DataSource="CATALOG.ID"/><Column DataSource="CATALOG.NOTE"/></Function></System>`;
  const id = store.importLegacy({
    name: 'Imported application',
    files: [{ name: 'source.xeaf', base64: Buffer.from(xml).toString('base64') }],
  }).id;
  const data = {
    format: 'xtea-data',
    version: 1,
    source: {
      database: 'Apache Derby',
      databaseVersion: '10',
      schema: 'GENERIC',
      definitionSha256: createHash('sha256').update(xml).digest('hex'),
      snapshotSha256: 'a'.repeat(64),
    },
    tables: [
      {
        name: 'CATALOG',
        columns: [
          { name: 'ID', type: 'INTEGER', size: 8, scale: 0, nullable: false },
          { name: 'NOTE', type: 'VARCHAR', size: 40, scale: 0, nullable: true },
          { name: 'UPDCOUNTER', type: 'INTEGER', size: 10, scale: 0, nullable: true },
        ],
        primaryKey: ['ID'],
        rows: [['1', 'imported shadow', '0']],
      },
    ],
  };
  store.importLegacyData(id, { base64: Buffer.from(JSON.stringify(data)).toString('base64') });
  const state = store.application(id),
    document = state.definition.documents[0]!;
  document.editorSystem!.subDBs = [{ id: 'READ', attributes: { ID: 'READ' } }];
  const table = document.tables.find((item) => item.id === 'CATALOG')!;
  table.attributes = { ...table.attributes, DB: 'READ', ModuleID: 'source_catalog' };
  store.saveApplication(id, state.revision, state.definition);
  const source = join(root, 'catalog.sqlite');
  const writer = new DatabaseSync(source);
  writer.exec(
    "CREATE TABLE source_catalog(ID INTEGER PRIMARY KEY,NOTE TEXT);INSERT INTO source_catalog VALUES(1,'snapshot catalog')",
  );
  writer.close();
  const binding = store.bindSubDb(id, 'READ', source, document.id);
  const original = readFileSync(join(store.root, id, subDbPath(binding)));
  const applied = store.applyApplication(id, state.revision + 1, document.id);
  expect(applied.activeRevision).toBe(state.revision + 1);
  expect(store.applicationList(id, 'CatalogList', {}).records[0]!.values['CATALOG.NOTE']).toBe(
    'snapshot catalog',
  );
  const db = new DatabaseSync(join(store.root, id, 'data.sqlite3'));
  try {
    expect(db.prepare('SELECT NOTE FROM "legacy_CATALOG"').get()!.NOTE).toBe('imported shadow');
    expect(() => physicalTable(db, document.id, table.id)).toThrow(/READ/);
  } finally {
    db.close();
  }
  expect(readFileSync(join(store.root, id, subDbPath(binding)))).toEqual(original);
  const target = new ProjectStore(join(root, 'restore'));
  const restored = target.confirmRestore(
    target.previewBackup(serialize(store.exportBackup(id))).id,
  );
  expect(
    target.applicationList(restored.id, 'CatalogList', {}).records[0]!.values['CATALOG.NOTE'],
  ).toBe('snapshot catalog');
  const restoredDb = new DatabaseSync(join(target.root, restored.id, 'data.sqlite3'));
  try {
    expect(restoredDb.prepare('SELECT NOTE FROM "legacy_CATALOG"').get()!.NOTE).toBe(
      'imported shadow',
    );
  } finally {
    restoredDb.close();
  }
});

test('actual mixed apply validates remote references while allowing main writes and prompt candidates', () => {
  const f = promptListFixture('AppliedReferences');
  f.document.editorSystem!.subDBs = [{ id: 'READ', attributes: { ID: 'READ' } }];
  f.lookup.attributes = { DB: 'READ', ModuleID: 'source_lookup' };
  const root = mkdtempSync(join(tmpdir(), 'i04-real-reference-'));
  const store = new ProjectStore(join(root, 'projects'));
  const id = store.create({ name: 'Mixed application' }).id;
  store.saveApplication(id, 0, f.definition);
  const source = join(root, 'lookup.sqlite');
  const writer = new DatabaseSync(source);
  writer.exec(
    "CREATE TABLE source_lookup(ID INTEGER PRIMARY KEY,TITLE TEXT); INSERT INTO source_lookup VALUES(7,'Remote label')",
  );
  writer.close();
  const binding = store.bindSubDb(id, 'READ', source, f.document.id);
  const before = readFileSync(join(store.root, id, subDbPath(binding)));
  expect(store.applyApplication(id, 1, f.document.id).activeRevision).toBe(1);
  const create = (suffix: string, values: Record<string, string>) =>
    store.writeApplicationRecord(id, f.document.id + suffix, 'create', {
      definitionRevision: 1,
      values,
    });
  create('_CodesEdit', {
    IDUSERKUBUN: 'STATE',
    KBUSERKUBUN: 'A',
    TXUSERKUBUN: 'Active',
    SQLIST: '1',
  });
  create('_HeaderEdit', { ID: 'H' });
  create('_Edit', { ID: '1', OWNER: 'H', TERM: 'Main row', STATE: 'A', CHANNEL: 'beta', REF: '7' });
  expect(
    store
      .applicationFieldOptions(id, f.list.id)
      .filterMetadata?.filterPromptLists?.['3']?.items.map((item) => item.label),
  ).toEqual(['Remote label']);
  expect(
    store
      .applicationList(id, f.list.id, { filters: '{"2":"beta","3":"Remote label"}' })
      .records.map((row) => row.key),
  ).toEqual([{ ID: '1' }]);
  expect(() =>
    create('_Edit', {
      ID: '2',
      OWNER: 'H',
      TERM: 'Bad row',
      STATE: 'A',
      CHANNEL: 'beta',
      REF: '99',
    }),
  ).toThrow();
  expect(readFileSync(join(store.root, id, subDbPath(binding)))).toEqual(before);
  const backup = store.exportBackup(id),
    target = new ProjectStore(join(root, 'restore'));
  const restored = target.confirmRestore(target.previewBackup(serialize(backup)).id);
  expect(
    target
      .applicationList(restored.id, f.list.id, { filters: '{"2":"beta","3":"Remote label"}' })
      .records.map((row) => row.key),
  ).toEqual([{ ID: '1' }]);
});

test('apply rejects broken main-to-remote references without replacing the active graph or local data', () => {
  const f = promptListFixture('GraphMigration');
  f.document.editorSystem!.subDBs = [{ id: 'READ', attributes: { ID: 'READ' } }];
  const root = mkdtempSync(join(tmpdir(), 'i04-graph-migration-'));
  const store = new ProjectStore(join(root, 'projects'));
  const id = store.create({ name: 'Graph migration' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const create = (suffix: string, values: Record<string, string>) =>
    store.writeApplicationRecord(id, f.document.id + suffix, 'create', {
      definitionRevision: 1,
      values,
    });
  create('_CodesEdit', {
    IDUSERKUBUN: 'STATE',
    KBUSERKUBUN: 'A',
    TXUSERKUBUN: 'Active',
    SQLIST: '1',
  });
  create('_HeaderEdit', { ID: 'H' });
  create('_LookupEdit', { ID: '99', TITLE: 'Original lookup' });
  create('_Edit', {
    ID: '1',
    OWNER: 'H',
    TERM: 'Main row',
    STATE: 'A',
    CHANNEL: 'beta',
    REF: '99',
  });
  const path = join(store.root, id, 'data.sqlite3');
  const db = new DatabaseSync(path);
  const local = physicalTable(db, f.document.id, f.lookup.id);
  const before = db.prepare('SELECT * FROM "' + local.replaceAll('"', '""') + '"').all();
  db.close();
  f.lookup.attributes = { DB: 'READ', ModuleID: 'source_lookup' };
  store.saveApplication(id, 1, f.definition);
  const source = join(root, 'lookup.sqlite');
  const writer = new DatabaseSync(source);
  writer.exec(
    "CREATE TABLE source_lookup(ID INTEGER PRIMARY KEY,TITLE TEXT);INSERT INTO source_lookup VALUES(7,'other')",
  );
  writer.close();
  store.bindSubDb(id, 'READ', source, f.document.id);
  expect(() => store.applyApplication(id, 2, f.document.id)).toThrow(/参照先/);
  expect(store.application(id).activeRevision).toBe(1);
  expect(
    store.applicationList(id, f.list.id, { filters: '{"2":"beta"}' }).records[0]!.values[
      'names.TITLE'
    ],
  ).toBe('Original lookup');
  const original = new DatabaseSync(path);
  try {
    expect(original.prepare('SELECT * FROM "' + local.replaceAll('"', '""') + '"').all()).toEqual(
      before,
    );
  } finally {
    original.close();
  }
  const corrected = new DatabaseSync(source);
  corrected.exec("INSERT INTO source_lookup VALUES(99,'Remote lookup')");
  corrected.close();
  store.bindSubDb(id, 'READ', source, f.document.id);
  expect(store.applyApplication(id, 2, f.document.id).activeRevision).toBe(2);
  expect(
    store.applicationList(id, f.list.id, { filters: '{"2":"beta"}' }).records[0]!.values[
      'names.TITLE'
    ],
  ).toBe('Remote lookup');
  const check = new DatabaseSync(path);
  try {
    expect(check.prepare('SELECT * FROM "' + local.replaceAll('"', '""') + '"').all()).toEqual(
      before,
    );
  } finally {
    check.close();
  }
});

test('compatible remote revalidation and unrelated main-table DDL coexist without changing the snapshot', () => {
  const f = setup('MixedApplication');
  f.makeRemote();
  f.store.saveApplication(f.id, 0, f.definition);
  const binding = f.store.bindSubDb(f.id, 'READ', f.source, f.document.id);
  f.store.applyApplication(f.id, 1, f.document.id);
  const snapshot = join(f.store.root, f.id, subDbPath(binding));
  const before = readFileSync(snapshot);
  const local = newTable('LocalLedger', 'Local records');
  local.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 8, nullable: false },
    newField('NOTE', 'Note'),
  ];
  local.keys = [{ type: 'PK', fields: ['ID'] }];
  f.document.tables.push(local);
  f.store.saveApplication(f.id, 1, f.definition);
  const plan = f.store.planApplication(f.id, f.document.id);
  expect(plan.changes.find((change) => change.table === f.table.id)!.action).toBe('reuse');
  expect(plan.changes.flatMap((change) => change.errors)).toEqual([]);
  expect(f.store.applyApplication(f.id, 2, f.document.id).activeRevision).toBe(2);
  const db = new DatabaseSync(f.path);
  try {
    expect(physicalTable(db, f.document.id, local.id)).toBeTruthy();
    expect(() => physicalTable(db, f.document.id, f.table.id)).toThrow(/READ/);
  } finally {
    db.close();
  }
  expect(readFileSync(snapshot)).toEqual(before);
});

test('removing a versioned remote table never archives a nonexistent marker or deletes its snapshot', () => {
  const f = setup('RemoveRemote');
  f.makeRemote();
  f.store.saveApplication(f.id, 0, f.definition);
  const binding = f.store.bindSubDb(f.id, 'READ', f.source, f.document.id);
  f.store.applyApplication(f.id, 1, f.document.id);
  const snapshot = join(f.store.root, f.id, subDbPath(binding));
  const before = readFileSync(snapshot);
  f.document.tables = [];
  f.document.functions = [];
  f.document.menus = [];
  f.store.saveApplication(f.id, 1, f.definition);
  const plan = f.store.planApplication(f.id, f.document.id);
  expect(plan.changes.find((change) => change.table === f.table.id)).toMatchObject({
    action: 'remove',
    destructive: false,
  });
  expect(f.store.applyApplication(f.id, 2, f.document.id).activeRevision).toBe(2);
  const db = new DatabaseSync(f.path);
  try {
    expect(db.prepare('SELECT * FROM xtea_table_bindings').all()).toHaveLength(0);
    expect(db.prepare('SELECT * FROM xtea_schema_archives').all()).toHaveLength(0);
  } finally {
    db.close();
  }
  expect(readFileSync(snapshot)).toEqual(before);
  const target = new ProjectStore(join(f.root, 'remove-restore'));
  expect(
    target.confirmRestore(target.previewBackup(serialize(f.store.exportBackup(f.id))).id),
  ).toBeDefined();
  expect(f.store.unbindSubDb(f.id, 'READ', f.document.id)).toBe(true);
  expect(readFileSync(snapshot)).toEqual(before);
});

test('sub-DB secondary unique keys must be backed by a non-partial physical unique index', () => {
  const f = setup('RemoteUnique');
  f.makeRemote();
  f.table.keys.push({ type: 'SK', fields: ['COUNT'] });
  f.store.saveApplication(f.id, 0, f.definition);
  f.store.bindSubDb(f.id, 'READ', f.source, f.document.id);
  expect(
    f.store
      .planApplication(f.id, f.document.id)
      .changes.flatMap((change) => change.errors)
      .join(),
  ).toContain('ユニークキー');
  expect(() => f.store.applyApplication(f.id, 1, f.document.id)).toThrow(/ユニークキー/);
  const source = new DatabaseSync(f.source);
  source.exec('CREATE UNIQUE INDEX idx_count ON source_rows(COUNT COLLATE NOCASE)');
  source.close();
  f.store.bindSubDb(f.id, 'READ', f.source, f.document.id);
  expect(() => f.store.applyApplication(f.id, 1, f.document.id)).toThrow(/ユニークキー/);
  const corrected = new DatabaseSync(f.source);
  corrected.exec('DROP INDEX idx_count; CREATE UNIQUE INDEX idx_count ON source_rows(COUNT)');
  corrected.close();
  f.store.bindSubDb(f.id, 'READ', f.source, f.document.id);
  expect(f.store.applyApplication(f.id, 1, f.document.id).activeRevision).toBe(1);
});

test('rebinding one ID validates every active table assigned to that ID', () => {
  const f = setup(
    'TwoRemoteTables',
    "CREATE TABLE source_rows(ID INTEGER PRIMARY KEY,COUNT INTEGER NOT NULL,NOTE TEXT,SECRET TEXT); CREATE TABLE source_more(ID INTEGER PRIMARY KEY,COUNT INTEGER NOT NULL,NOTE TEXT); INSERT INTO source_rows VALUES(1,7,'old','hidden'); INSERT INTO source_more VALUES(2,8,'detail')",
  );
  f.makeRemote();
  const more = structuredClone(f.table);
  more.id = f.document.id + '_More';
  more.attributes = { DB: 'READ', ModuleID: 'source_more' };
  f.document.tables.push(more);
  f.store.saveApplication(f.id, 0, f.definition);
  const first = f.store.bindSubDb(f.id, 'READ', f.source, f.document.id);
  f.store.applyApplication(f.id, 1, f.document.id);
  const source = new DatabaseSync(f.source);
  source.exec('DROP TABLE source_more');
  source.close();
  expect(() => f.store.bindSubDb(f.id, 'READ', f.source, f.document.id)).toThrow(
    /More.*物理テーブル/,
  );
  expect(f.store.subDbs(f.id)[0]!.file).toBe(subDbPath(first));
  expect(
    f.store.applicationList(f.id, f.document.id + '_List', {}).records[0]!.values[
      f.table.id + '.NOTE'
    ],
  ).toBe('old');
  const target = new ProjectStore(join(f.root, 'two-table-restore'));
  const restored = target.confirmRestore(
    target.previewBackup(serialize(f.store.exportBackup(f.id))).id,
  );
  expect(
    target.applicationList(restored.id, f.document.id + '_List', {}).records[0]!.values[
      f.table.id + '.NOTE'
    ],
  ).toBe('old');
});

test('sub-DB numbering-table apply is refused before provisioning a journal or publishing', () => {
  const f = setup('RemoteNumbering');
  f.makeRemote();
  f.document.attributes.NumberingTable = f.table.id;
  f.store.saveApplication(f.id, 0, f.definition);
  f.store.bindSubDb(f.id, 'READ', f.source, f.document.id);
  const plan = f.store.planApplication(f.id, f.document.id);
  expect(plan.changes.flatMap((change) => change.errors).join()).toMatch(/採番.*更新先/);
  expect(() => f.store.applyApplication(f.id, 1, f.document.id)).toThrow(/採番.*更新先/);
  expect(f.store.application(f.id).activeRevision).toBeNull();
  expect(existsSync(f.path + '.numbers')).toBe(false);
});

test.each([
  ['missing field', 'CREATE TABLE source_rows(ID INTEGER PRIMARY KEY,COUNT INTEGER NOT NULL)'],
  [
    'wrong affinity',
    'CREATE TABLE source_rows(ID INTEGER PRIMARY KEY,COUNT TEXT NOT NULL,NOTE TEXT)',
  ],
  [
    'wrong update counter type',
    'CREATE TABLE source_rows(ID INTEGER PRIMARY KEY,COUNT INTEGER NOT NULL,NOTE TEXT,UPDCOUNTER TEXT)',
  ],
  [
    'wrong stored value',
    "CREATE TABLE source_rows(ID INTEGER PRIMARY KEY,COUNT INTEGER NOT NULL,NOTE TEXT);INSERT INTO source_rows VALUES(1,'invalid','bad')",
  ],
  [
    'integer precision overflow',
    "CREATE TABLE source_rows(ID INTEGER PRIMARY KEY,COUNT INTEGER NOT NULL,NOTE TEXT);INSERT INTO source_rows VALUES(1,123456789,'too many digits')",
  ],
  ['missing NOT NULL', 'CREATE TABLE source_rows(ID INTEGER PRIMARY KEY,COUNT INTEGER,NOTE TEXT)'],
  [
    'unsupported collation',
    'CREATE TABLE source_rows(ID INTEGER PRIMARY KEY,COUNT INTEGER NOT NULL,NOTE TEXT COLLATE NOCASE)',
  ],
  [
    'nullable descending primary',
    'CREATE TABLE source_rows(ID INTEGER PRIMARY KEY DESC,COUNT INTEGER NOT NULL,NOTE TEXT)',
  ],
  [
    'wrong primary key',
    'CREATE TABLE source_rows(ID INTEGER,COUNT INTEGER NOT NULL,NOTE TEXT,PRIMARY KEY(COUNT))',
  ],
])(
  'incompatible sub-DB %s rejects apply before changing active definitions or data',
  (_label, ddl) => {
    const f = setup('Incompatible', ddl);
    f.makeRemote();
    f.store.saveApplication(f.id, 0, f.definition);
    const binding = f.store.bindSubDb(f.id, 'READ', f.source, f.document.id);
    const path = join(f.store.root, f.id, subDbPath(binding));
    const original = readFileSync(path);
    expect(
      f.store
        .planApplication(f.id, f.document.id)
        .changes.flatMap((item) => item.errors)
        .join(),
    ).toContain('サブDB');
    expect(() => f.store.applyApplication(f.id, 1, f.document.id)).toThrow();
    expect(f.store.application(f.id).activeRevision).toBeNull();
    expect(readFileSync(path)).toEqual(original);
  },
);

test('rebind validates all active schemas atomically; retained old attachments never read the replacement', () => {
  const f = setup('SafeRebind');
  f.makeRemote();
  f.store.saveApplication(f.id, 0, f.definition);
  const first = f.store.bindSubDb(f.id, 'READ', f.source, f.document.id);
  f.store.applyApplication(f.id, 1, f.document.id);
  const directory = join(f.store.root, f.id);
  const oldBytes = readFileSync(join(directory, subDbPath(first)));
  const existing = readdirSync(join(directory, 'subdb')).sort();
  const held = new DatabaseSync(f.path);
  try {
    const attached = resolveSubDbTable(held, f.document, f.table);
    expect(held.prepare('SELECT NOTE FROM ' + attached.from).get()!.NOTE).toBe('external');
    const bad = join(f.root, 'bad-rebind.sqlite');
    const invalid = new DatabaseSync(bad);
    invalid.exec(
      "CREATE TABLE source_rows(ID INTEGER PRIMARY KEY,COUNT TEXT NOT NULL,NOTE TEXT);INSERT INTO source_rows VALUES(1,'wrong','bad')",
    );
    invalid.close();
    expect(() => f.store.bindSubDb(f.id, 'READ', bad, f.document.id)).toThrow(/物理型/);
    const invalidValues = join(f.root, 'bad-values.sqlite');
    const valuesDb = new DatabaseSync(invalidValues);
    valuesDb.exec(
      "CREATE TABLE source_rows(ID INTEGER PRIMARY KEY,COUNT INTEGER NOT NULL,NOTE TEXT);INSERT INTO source_rows VALUES(1,'not-an-integer','bad')",
    );
    valuesDb.close();
    expect(() => f.store.bindSubDb(f.id, 'READ', invalidValues, f.document.id)).toThrow(/値が型/);
    expect(f.store.subDbs(f.id)[0]!.file).toBe(subDbPath(first));
    expect(readdirSync(join(directory, 'subdb')).sort()).toEqual(existing);
    expect(readFileSync(join(directory, subDbPath(first)))).toEqual(oldBytes);
    expect(
      f.store.applicationList(f.id, f.document.id + '_List', {}).records[0]!.values[
        f.table.id + '.NOTE'
      ],
    ).toBe('external');
    const next = new DatabaseSync(f.source);
    next.exec("UPDATE source_rows SET NOTE='replacement'");
    next.close();
    const second = f.store.bindSubDb(f.id, 'READ', f.source, f.document.id);
    expect(second.sha256).not.toBe(first.sha256);
    expect(() => resolveSubDbTable(held, f.document, f.table)).toThrow(/一致/);
    expect(
      f.store.applicationList(f.id, f.document.id + '_List', {}).records[0]!.values[
        f.table.id + '.NOTE'
      ],
    ).toBe('replacement');
    expect(readFileSync(join(directory, subDbPath(first)))).toEqual(oldBytes);
  } finally {
    held.close();
  }
});

test('missing bindings and a rebind after inspection fail closed without publication', () => {
  const f = setup('StaleSnapshot');
  f.makeRemote();
  f.store.saveApplication(f.id, 0, f.definition);
  expect(() => f.store.applyApplication(f.id, 1, f.document.id)).toThrow(/READ/);
  f.store.bindSubDb(f.id, 'READ', f.source, f.document.id);
  const inspected = f.store.planApplication(f.id, f.document.id);
  expect(inspected.changes.flatMap((item) => item.errors)).toEqual([]);
  const source = new DatabaseSync(f.source);
  source.exec("UPDATE source_rows SET NOTE='changed after inspection'");
  source.close();
  f.store.bindSubDb(f.id, 'READ', f.source, f.document.id);
  expect(() =>
    f.store.applyApplication(f.id, 1, f.document.id, {
      planToken: inspected.planToken,
      confirmDestructive: true,
    }),
  ).toThrow(/差分/);
  expect(f.store.application(f.id).activeRevision).toBeNull();
});
