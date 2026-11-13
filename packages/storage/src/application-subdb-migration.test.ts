import { test, expect } from 'vitest';
import reference from '../../../docs/inventory/driver-sql-connections-1113a-reference.json';
import { provenanceErrors } from '../../../tools/o09-comparison';
import { nativeConnectionCase, sqlRows } from '../../../tests/fixtures/o09-sql-connections';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { executionFixture } from '../../../tests/fixtures/execution';
import { promptListFixture } from '../../../tests/fixtures/prompt-list';
import { numberingFixture } from '../../../tests/fixtures/numbering';
import { newDocument, newField, newFunction, newTable } from '@xtea/model';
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

test('S07 SQL-form INSERT, UPDATE and DELETE refuse a real-applied sub-DB before data, history or numbering changes', async () => {
  const f = numberingFixture('SqlRemote');
  f.document.editorSystem!.subDBs = [{ id: 'READ', attributes: { ID: 'READ' } }];
  const control = newFunction('ControlEdit', f.numbers, 'XF200');
  f.document.functions.push(control);
  const root = mkdtempSync(join(tmpdir(), 'i04-sql-write-'));
  const store = new ProjectStore(join(root, 'projects'));
  const id = store.create({ name: 'SQL write refusal' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(id, control.id, 'create', {
    definitionRevision: 1,
    values: { IDNUMBER: 'PLAIN', NRCURRENT: '7', NRNUMDIGIT: '3', TXPREFIX: 'N', FGWITHCD: 'F' },
  });
  store.writeApplicationRecord(id, f.document.id + '_Edit', 'create', {
    definitionRevision: 1,
    values: { LABEL: 'main shadow' },
  });
  const path = join(store.root, id, 'data.sqlite3');
  const main = new DatabaseSync(path);
  const shadow = physicalTable(main, f.document.id, f.rows.id);
  const numbers = physicalTable(main, f.document.id, f.numbers.id);
  main.close();
  const source = join(root, 'source.sqlite');
  const remote = new DatabaseSync(source);
  remote.exec(
    `CREATE TABLE "${f.rows.id}"(ID TEXT NOT NULL PRIMARY KEY,LABEL TEXT NOT NULL UNIQUE)`,
  );
  remote.prepare(`INSERT INTO "${f.rows.id}" VALUES(?,?)`).run('remote'.padEnd(30), 'snapshot');
  remote.close();
  f.rows.attributes = { DB: 'READ' };
  f.launch.scripts[0]!.text = `var errors=[];for(var sql of ["INSERT INTO ${f.rows.id} (ID,LABEL) VALUES ('bad','bad')","UPDATE ${f.rows.id} SET LABEL='bad' WHERE ID='remote'","DELETE FROM ${f.rows.id} WHERE ID='remote'"]) {try {instance.createTableOperator(sql).execute();errors.push('allowed');} catch(error) {errors.push(String(error));}} instance.returnMap.put('ERRORS',JSON.stringify(errors));`;
  store.saveApplication(id, 1, f.definition);
  const binding = store.bindSubDb(id, 'READ', source, f.document.id);
  store.applyApplication(id, 2, f.document.id);
  const snapshot = join(store.root, id, subDbPath(binding));
  const beforeSnapshot = readFileSync(snapshot);
  const readState = () => {
    const db = new DatabaseSync(path, { readOnly: true });
    const journal = new DatabaseSync(path + '.numbers', { readOnly: true });
    try {
      return {
        shadow: db.prepare('SELECT * FROM "' + shadow.replaceAll('"', '""') + '"').all(),
        numbers: db.prepare('SELECT * FROM "' + numbers.replaceAll('"', '""') + '"').all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
        events: journal.prepare('SELECT * FROM events ORDER BY sequence').all(),
      };
    } finally {
      db.close();
      journal.close();
    }
  };
  const before = readState();
  expect(before.events.length).toBeGreaterThan(0);
  const result = await store.startExecution(
    id,
    f.launch.id,
    { requestId: randomUUID(), definitionRevision: 2, parameters: {} },
    'owner',
  );
  expect(result.status, result.error).toBe('completed');
  const errors = JSON.parse(String(result.result!.ERRORS)) as string[];
  expect(errors).toHaveLength(3);
  for (const error of errors) {
    expect(error).toContain('READ');
    expect(error).toContain(f.rows.id);
  }
  expect(readState()).toEqual(before);
  expect(readFileSync(snapshot)).toEqual(beforeSnapshot);
});

test('real-applied sub-DB self-reference checks its own snapshot for acyclic graphs', () => {
  for (const cyclic of [false, true]) {
    const f = setup(
      'RemoteTree' + cyclic,
      `CREATE TABLE source_rows(ID INTEGER PRIMARY KEY,COUNT INTEGER NOT NULL,NOTE TEXT,PARENT INTEGER);INSERT INTO source_rows VALUES(1,1,'one',${cyclic ? '2' : 'NULL'}),(2,2,'two',1)`,
    );
    f.table.fields.push({ ...newField('PARENT', 'Parent'), type: 'INTEGER', size: 8 });
    f.table.references.push({
      id: 'parent',
      target: f.table.id,
      alias: 'parent',
      fields: ['PARENT'],
      targetFields: ['ID'],
      displayFields: ['NOTE'],
      enforce: true,
      attributes: { Acyclic: 'true' },
    });
    f.makeRemote();
    f.store.saveApplication(f.id, 0, f.definition);
    const binding = f.store.bindSubDb(f.id, 'READ', f.source, f.document.id);
    const snapshot = join(f.store.root, f.id, subDbPath(binding));
    const before = readFileSync(snapshot);
    if (cyclic) expect(() => f.store.applyApplication(f.id, 1, f.document.id)).toThrow(/循環/);
    else {
      expect(f.store.applyApplication(f.id, 1, f.document.id).activeRevision).toBe(1);
      expect(f.store.applicationList(f.id, f.document.id + '_List', {}).total).toBe(2);
    }
    expect(readFileSync(snapshot)).toEqual(before);
  }
});

test('main XF310 reads remote reference membership, rejects stale bindings and saves only after reload', () => {
  const f = promptListFixture('RemoteAggregateReference');
  f.document.editorSystem!.subDBs = [{ id: 'READ', attributes: { ID: 'READ' } }];
  const aggregate = structuredClone(f.inquiry);
  aggregate.id = f.document.id + '_Aggregate';
  aggregate.type = 'XF310';
  aggregate.details = [aggregate.details[0]!];
  aggregate.details[0]!.columns.push({
    source: 'names.TITLE',
    caption: 'Remote label',
    visible: true,
    options: '',
  });
  f.document.functions.push(aggregate);
  const root = mkdtempSync(join(tmpdir(), 'i04-aggregate-ref-'));
  const store = new ProjectStore(join(root, 'projects'));
  const id = store.create({ name: 'Aggregate reference' }).id;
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
  create('_LookupEdit', { ID: '7', TITLE: 'Local shadow' });
  create('_Edit', { ID: '1', OWNER: 'H', TERM: 'Before', STATE: 'A', CHANNEL: 'beta', REF: '7' });
  const beforeApply = new DatabaseSync(join(store.root, id, 'data.sqlite3'));
  const shadow = physicalTable(beforeApply, f.document.id, f.lookup.id);
  beforeApply.close();
  f.lookup.attributes = { DB: 'READ' };
  const nested = newTable(f.document.id + '_Nested', 'Nested reference');
  nested.attributes = { DB: 'NESTED' };
  nested.fields = [{ ...newField('ID', 'ID'), type: 'INTEGER', nullable: false }];
  nested.keys = [{ type: 'PK', fields: ['ID'] }];
  f.document.tables.push(nested);
  f.document.editorSystem!.subDBs.push({ id: 'NESTED', attributes: { ID: 'NESTED' } });
  f.lookup.references.push({
    id: 'nested',
    target: nested.id,
    alias: 'nested',
    fields: ['ID'],
    targetFields: ['ID'],
    displayFields: [],
    enforce: false,
    attributes: {},
  });
  f.rows.references[0]!.attributes.FixedWhere = "TITLE LIKE 'Remote %'";
  store.saveApplication(id, 1, f.definition);
  const source = join(root, 'lookup.sqlite');
  const writer = new DatabaseSync(source);
  writer.exec(
    `CREATE TABLE "${f.lookup.id}"(ID INTEGER PRIMARY KEY,TITLE TEXT,SECRET TEXT);INSERT INTO "${f.lookup.id}" VALUES(7,'Remote one','hidden'); CREATE TABLE "${nested.id}"(ID INTEGER PRIMARY KEY);INSERT INTO "${nested.id}" VALUES(7)`,
  );
  writer.close();
  const original = store.bindSubDb(id, 'READ', source, f.document.id);
  const nestedBinding = store.bindSubDb(id, 'NESTED', source, f.document.id);
  const nestedPath = join(store.root, id, subDbPath(nestedBinding));
  const nestedBytes = readFileSync(nestedPath);
  const snapshotPath = join(store.root, id, subDbPath(original));
  const snapshotBytes = readFileSync(snapshotPath);
  store.applyApplication(id, 2, f.document.id);
  const snapshot = store.applicationAggregate(id, aggregate.id, { ID: 'H' });
  expect(snapshot.rows[0]!.values['names.TITLE']).toBe('Remote one');
  const input = {
    key: snapshot.header.key,
    revision: snapshot.revision,
    definitionRevision: 2,
    header: {},
    rows: snapshot.rows.map((row) => ({
      operation: 'update' as const,
      key: row.key,
      revision: row.revision,
      values: { TERM: 'After' },
    })),
  };
  const replacement = new DatabaseSync(source);
  replacement.exec(`UPDATE "${f.lookup.id}" SET TITLE='Remote two'`);
  replacement.close();
  store.bindSubDb(id, 'READ', source, f.document.id);
  // A successful rebind in this store retires the retained frame (I05 C9), so the
  // stale save is refused as a closed screen. A rebind from a separate CLI store,
  // which cannot close server frames, is refused by the binding check instead
  // (connection-lifecycle.test.ts).
  expect(() => store.writeApplicationAggregate(id, aggregate.id, input)).toThrow(/読み直して/);
  const refreshed = store.applicationAggregate(id, aggregate.id, { ID: 'H' });
  expect(refreshed.rows[0]!.values['names.TITLE']).toBe('Remote two');
  expect(
    store.writeApplicationAggregate(id, aggregate.id, {
      ...input,
      revision: refreshed.revision,
      rows: refreshed.rows.map((row) => ({
        operation: 'update' as const,
        key: row.key,
        revision: row.revision,
        values: { TERM: 'After' },
      })),
    }).updated,
  ).toBe(true);
  expect(
    store.applicationRecord(id, f.document.id + '_Edit', { ID: '1' }).values[f.rows.id + '.TERM'],
  ).toBe('After');
  expect(readFileSync(snapshotPath)).toEqual(snapshotBytes);
  expect(readFileSync(nestedPath)).toEqual(nestedBytes);
  const db = new DatabaseSync(join(store.root, id, 'data.sqlite3'));
  try {
    expect(
      db.prepare('SELECT TITLE FROM "' + shadow.replaceAll('"', '""') + '"').get()!.TITLE,
    ).toBe('Local shadow');
  } finally {
    db.close();
  }
});

test('a remote alias chain protects main delete without reading local shadows', () => {
  const document = newDocument('runtime', 'AliasGraph', 'Alias graph');
  document.editorSystem!.subDBs = [
    { id: 'MID', attributes: { ID: 'MID' } },
    { id: 'CHILD', attributes: { ID: 'CHILD' } },
  ];
  const parent = newTable('Parent', 'Parent');
  parent.fields = [{ ...newField('ID', 'ID'), nullable: false }];
  parent.keys = [{ type: 'PK', fields: ['ID'] }];
  const middle = newTable('Middle', 'Middle');
  middle.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', nullable: false },
    { ...newField('PARENT', 'Parent'), nullable: false },
  ];
  middle.keys = [{ type: 'PK', fields: ['ID'] }];
  const child = newTable('Child', 'Child');
  child.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', nullable: false },
    { ...newField('LINK', 'Link'), type: 'INTEGER', nullable: false },
  ];
  child.keys = [{ type: 'PK', fields: ['ID'] }];
  child.references = [
    {
      id: 'middle',
      target: middle.id,
      alias: 'middle',
      fields: ['LINK'],
      targetFields: ['ID'],
      displayFields: ['PARENT'],
      enforce: true,
      attributes: {},
    },
    {
      id: 'parent',
      target: parent.id,
      alias: 'parent',
      fields: ['middle.PARENT'],
      targetFields: ['ID'],
      displayFields: [],
      enforce: true,
      attributes: {},
    },
  ];
  document.tables = [parent, middle, child];
  const edit = newFunction('ParentEdit', parent, 'XF200');
  const start = newFunction('Start', parent, 'XF000');
  start.table = '';
  document.functions = [edit, start];
  const definition = { formatVersion: 2 as const, documents: [document], mappings: [] };
  const root = mkdtempSync(join(tmpdir(), 'i04-alias-graph-'));
  const store = new ProjectStore(join(root, 'projects'));
  const id = store.create({ name: 'Remote alias graph' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  const parentRow = store.writeApplicationRecord(id, edit.id, 'create', {
    definitionRevision: 1,
    values: { ID: 'P' },
  })!;
  middle.attributes = { DB: 'MID' };
  child.attributes = { DB: 'CHILD' };
  store.saveApplication(id, 1, definition);
  const source = join(root, 'source.sqlite');
  const remote = new DatabaseSync(source);
  remote.exec(
    "CREATE TABLE Middle(ID INTEGER PRIMARY KEY,PARENT TEXT NOT NULL);INSERT INTO Middle VALUES(7,'P');CREATE TABLE Child(ID INTEGER PRIMARY KEY,LINK INTEGER NOT NULL);INSERT INTO Child VALUES(1,7)",
  );
  remote.close();
  const middleBinding = store.bindSubDb(id, 'MID', source, document.id);
  const childBinding = store.bindSubDb(id, 'CHILD', source, document.id);
  const bytes = [middleBinding, childBinding].map((binding) =>
    readFileSync(join(store.root, id, subDbPath(binding))),
  );
  store.applyApplication(id, 2, document.id);
  const current = store.applicationRecord(id, edit.id, parentRow.key);
  const request = {
    definitionRevision: 2,
    key: current.key,
    revision: current.revision,
    values: {},
  };
  expect(() => store.writeApplicationRecord(id, edit.id, 'delete', request)).toThrow(/参照/);
  store.unbindSubDb(id, 'MID', document.id);
  expect(() => store.writeApplicationRecord(id, edit.id, 'delete', request)).toThrow(/MID/);
  expect(store.applicationRecord(id, edit.id, { ID: 'P' }).key).toEqual({ ID: 'P' });
  expect(
    [middleBinding, childBinding].map((binding) =>
      readFileSync(join(store.root, id, subDbPath(binding))),
    ),
  ).toEqual(bytes);
});

test('actual imported definitions and business data preserve their local copy while reading the bound sub-DB', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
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
  const native = nativeConnectionCase('imported-local-copy'),
    values = store.applicationList(id, 'CatalogList', {}).records[0]!.values;
  expect([{ ID: String(values['CATALOG.ID']), NOTE: values['CATALOG.NOTE'] }]).toEqual(
    native.remote,
  );
  const db = new DatabaseSync(join(store.root, id, 'data.sqlite3'));
  try {
    expect(db.prepare('SELECT NOTE FROM "legacy_CATALOG"').get()!.NOTE).toBe('imported shadow');
    expect(
      sqlRows(db.prepare('SELECT ID,NOTE,UPDCOUNTER FROM "legacy_CATALOG" ORDER BY ID').all(), [
        'ID',
        'NOTE',
        'UPDCOUNTER',
      ]),
    ).toEqual(native.localCopy);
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

test('genuine apply and ordinary list reads validate snapshot views without source DDL or writes', () => {
  const f = setup('AppliedView');
  const writer = new DatabaseSync(f.source);
  writer.exec('CREATE VIEW source_view AS SELECT ID,COUNT,NOTE FROM source_rows');
  writer.close();
  const base = structuredClone(f.table);
  base.id += '_Base';
  base.attributes = { DB: 'READ', ModuleID: 'source_rows' };
  f.document.tables.push(base);
  f.table.attributes = { DB: 'READ', ModuleID: 'source_view' };
  f.store.saveApplication(f.id, 0, f.definition);
  const binding = f.store.bindSubDb(f.id, 'READ', f.source, f.document.id);
  const snapshot = join(f.store.root, f.id, subDbPath(binding));
  const before = readFileSync(snapshot);
  f.store.applyApplication(f.id, 1, f.document.id);
  expect(
    f.store.applicationList(f.id, f.document.id + '_List', {}).records[0]!.values[
      f.table.id + '.NOTE'
    ],
  ).toBe('external');
  expect(() =>
    f.store.writeApplicationRecord(f.id, f.document.id + '_Edit', 'create', {
      definitionRevision: 1,
      values: { ID: '2', COUNT: '1', NOTE: 'denied' },
    }),
  ).toThrow(/READ/);
  expect(readFileSync(snapshot)).toEqual(before);
});

test('rebind validates the whole mixed connected graph, ordered aliases and nested/retained callers atomically', async () => {
  const root = mkdtempSync(join(tmpdir(), 'i04-rebind-graph-'));
  const store = new ProjectStore(join(root, 'projects'));
  const id = store.create({ name: 'Mixed rebind graph' }).id;
  const document = newDocument('runtime', 'MixedGraph', 'Mixed graph');
  document.editorSystem!.subDBs = ['READ', 'OTHER', 'DISCONNECTED'].map((id) => ({
    id,
    attributes: { ID: id },
  }));
  const table = (id: string) => ({
    ...newTable(id, id),
    fields: ['ID', 'REF'].map((id) => ({
      ...newField(id, id),
      type: 'INTEGER',
      size: 8,
      nullable: id !== 'ID',
    })),
    keys: [{ type: 'PK' as const, fields: ['ID'] }],
  });
  const main = table('MainCaller'),
    bridge = table('RemoteBridge'),
    leaf = table('RemoteLeaf'),
    target = table('MainTarget');
  const ref = (id: string, target: string, fields: string[]) => ({
    id,
    target,
    alias: id,
    fields,
    targetFields: ['ID'],
    displayFields: ['REF'],
    enforce: true,
    attributes: {},
  });
  main.references = [ref('bridge', bridge.id, ['REF']), ref('leaf', leaf.id, ['bridge.REF'])];
  bridge.references = [ref('target', target.id, ['REF'])];
  leaf.references = [ref('target', target.id, ['REF'])];
  const child = newFunction('NestedReader', bridge, 'XF000');
  child.table = '';
  child.scripts = [
    {
      id: 'read',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `var op=instance.createTableOperator('Select','${bridge.id}');op.next();instance.returnMap.put('REF',String(op.getValueOf('REF')));`,
    },
  ];
  const caller = newFunction('ParentCaller', main, 'XF000');
  caller.table = '';
  caller.scripts = [
    {
      id: 'call',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.callFunction('${child.id}');if(instance.returnMap.get('REF')!=='1')throw Error('nested snapshot changed');`,
    },
  ];
  const unrelated = table('UnrelatedSnapshot');
  document.tables = [main, bridge, leaf, target, unrelated];
  document.functions = [caller, child];
  const definition = { formatVersion: 2 as const, documents: [document], mappings: [] };
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  const path = join(store.root, id, 'data.sqlite3');
  const db = new DatabaseSync(path);
  const physical = new Map(
    document.tables.map((t) => [t.id, physicalTable(db, document.id, t.id)]),
  );
  for (const name of physical.values()) db.exec('INSERT INTO "' + name + '"(ID,REF) VALUES(1,1)');
  db.close();
  const source = join(root, 'bridge.sqlite'),
    other = join(root, 'leaf.sqlite');
  for (const [file, name] of [
    [source, 'bridge_rows'],
    [other, 'leaf_rows'],
  ]) {
    const remote = new DatabaseSync(file!);
    remote.exec(
      'CREATE TABLE ' +
        name +
        '(ID INTEGER PRIMARY KEY, REF INTEGER); INSERT INTO ' +
        name +
        ' VALUES(1,1)',
    );
    remote.close();
  }
  bridge.attributes = { DB: 'READ', ModuleID: 'bridge_rows' };
  leaf.attributes = { DB: 'OTHER', ModuleID: 'leaf_rows' };
  unrelated.attributes = { DB: 'DISCONNECTED', ModuleID: 'leaf_rows' };
  store.saveApplication(id, 1, definition);
  const first = store.bindSubDb(id, 'READ', source, document.id);
  store.bindSubDb(id, 'OTHER', other, document.id);
  store.bindSubDb(id, 'DISCONNECTED', other, document.id);
  store.applyApplication(id, 2, document.id, { confirmDestructive: true });
  store.unbindSubDb(id, 'DISCONNECTED', document.id); // Unrelated graph is deliberately unavailable.
  const directory = join(store.root, id),
    snapshot = join(directory, subDbPath(first));
  const before = readFileSync(snapshot),
    files = readdirSync(join(directory, 'subdb')).sort();
  const held = new DatabaseSync(path);
  try {
    const attached = resolveSubDbTable(held, document, bridge);
    // MAIN?remote missing primary, remote?MAIN missing target, then ordered
    // MAIN?alias?OTHER missing target. Each schema is individually compatible.
    for (const sql of ['DELETE FROM bridge_rows', 'UPDATE bridge_rows SET REF=99']) {
      const bad = new DatabaseSync(source);
      bad.exec(sql);
      bad.close();
      expect(() => store.bindSubDb(id, 'READ', source, document.id)).toThrow(/\u53c2\u7167\u5148/);
      expect(() =>
        execFileSync(
          process.execPath,
          [
            resolve('node_modules/tsx/dist/cli.mjs'),
            resolve('tools/subdb.ts'),
            'bind',
            id,
            'READ',
            source,
            '--document',
            document.id,
          ],
          { env: { ...process.env, XTEA_DATA_DIR: store.root }, encoding: 'utf8', stdio: 'pipe' },
        ),
      ).toThrow(/\u53c2\u7167\u5148/);
      const reset = new DatabaseSync(source);
      reset.exec('DELETE FROM bridge_rows;INSERT INTO bridge_rows VALUES(1,1)');
      reset.close();
      expect(store.subDbs(id).find((row) => row.id === 'READ')!.file).toBe(subDbPath(first));
      expect(readdirSync(join(directory, 'subdb')).sort()).toEqual(files);
      expect(readFileSync(snapshot)).toEqual(before);
      expect(held.prepare('SELECT REF FROM ' + attached.from).get()?.REF).toBe(1);
      const nested = await store.startExecution(
        id,
        caller.id,
        {
          definitionRevision: store.activeApplication(id, 'owner').revision,
          requestId: randomUUID(),
          parameters: {},
        },
        'owner',
      );
      expect(nested.status, nested.error).toBe('completed');
      expect(nested.result?.REF).toBe('1');
    }
    store.unbindSubDb(id, 'OTHER', document.id);
    expect(() => store.bindSubDb(id, 'READ', source, document.id)).toThrow(/OTHER/);
    expect(store.subDbs(id).find((row) => row.id === 'READ')!.file).toBe(subDbPath(first));
    store.bindSubDb(id, 'OTHER', other, document.id);
    // Change the MAIN target and the OTHER snapshot together so only traversal
    // through the ordered alias exposes a missing OTHER row during READ rebind.
    const live = new DatabaseSync(path);
    live.exec('INSERT INTO "' + physical.get(target.id) + '"(ID,REF) VALUES(2,2)');
    live.close();
    const badAlias = new DatabaseSync(source);
    badAlias.exec('UPDATE bridge_rows SET REF=2');
    badAlias.close();
    expect(() => store.bindSubDb(id, 'READ', source, document.id)).toThrow(/\u53c2\u7167\u5148/);
    expect(store.subDbs(id).find((row) => row.id === 'READ')!.file).toBe(subDbPath(first));
    expect(readdirSync(join(directory, 'subdb')).sort()).toEqual(files);
    const fixed = new DatabaseSync(source);
    fixed.exec('UPDATE bridge_rows SET REF=1; INSERT INTO bridge_rows VALUES(2,1)');
    fixed.close();
    const second = store.bindSubDb(id, 'READ', source, document.id);
    expect(second.sha256).not.toBe(first.sha256);
    expect(held.prepare('SELECT COUNT(*) AS n FROM ' + attached.from).get()?.n).toBe(1);
    expect(() => resolveSubDbTable(held, document, bridge)).toThrow(/\u4e00\u81f4/);
    const fresh = new DatabaseSync(path);
    try {
      expect(
        fresh
          .prepare('SELECT COUNT(*) AS n FROM ' + resolveSubDbTable(fresh, document, bridge).from)
          .get()?.n,
      ).toBe(2);
    } finally {
      fresh.close();
    }
  } finally {
    held.close();
  }
});
