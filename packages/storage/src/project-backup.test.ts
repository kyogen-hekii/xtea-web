import { createHash, randomUUID } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  existsSync,
  utimesSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';

import { newDocument, type ProjectBackup } from '@xtea/model';
import { exportRuntimeFunctionsXml } from '@xtea/legacy-import';
import { ProjectStore } from './index';
import { captureProjectBackup, ProjectRestores } from './project-backup';
import { openDatabase, endTransaction } from './sqlite';
import { __sqliteHelperTest as helper } from './sqlite-helper';
import { runBoundedOperatorRead } from './application-operator-isolate';
import { physicalTable } from './application-store';
import { getNextNumber } from './application-numbering';
import { numberingFixture } from '../../../tests/fixtures/numbering';
import { portableReportAssetsFixture } from '../../../tests/fixtures/portable-report-assets';
import { inspectReportGraphics } from '../../../tests/fixtures/report-graphics-inspection';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';

const root = () => mkdtempSync(join(tmpdir(), 'xtea-backup-'));

test('export creation sweeps only marked dead-owner siblings before checkpoint creation', () => {
  const directory = root();
  const store = new ProjectStore(directory);
  const id = store.create({ name: 'Export recovery' }).id;
  const project = join(directory, id);
  const dead = 1_900_000_001;
  helper.setReclaimProbe((pid) => pid === dead);
  const stale = mkdtempSync(join(project, '.subdb-'));
  const inFlight = mkdtempSync(join(project, '.backup-export-'));
  const advertised = join(project, 'backups', 'published');
  mkdirSync(advertised, { recursive: true });
  writeFileSync(join(advertised, 'checkpoint.json'), 'published');
  writeFileSync(
    join(stale, '.xtea-retained.json'),
    JSON.stringify({
      format: 'xtea-retained-copy',
      version: 1,
      ownerPid: dead,
      childPid: dead,
    }),
  );
  const writer = new DatabaseSync(join(project, 'data.sqlite3'));
  try {
    expect(() => captureProjectBackup(project, writer, store.application(id).definition)).toThrow(
      'Checkpoint requires a saved DB and its writer transaction.',
    );
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(inFlight)).toBe(true);
    expect(readFileSync(join(advertised, 'checkpoint.json'), 'utf8')).toBe('published');
  } finally {
    writer.close();
    helper.reset();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('unconfirmed helper exit keeps export and checkpoint directories private', () => {
  const directory = root();
  const store = new ProjectStore(directory);
  const id = store.create({ name: 'Unconfirmed backup' }).id;
  try {
    helper.killOnAckOnce();
    helper.forceExitUnconfirmedOnce();
    expect(() => store.exportBackup(id)).toThrow(
      'SQLite backup helper exited after acknowledgment.',
    );
    const names = readdirSync(join(directory, id));
    expect(names.filter((name) => name.startsWith('.pending-checkpoint-'))).toHaveLength(1);
    expect(names.filter((name) => name.startsWith('.backup-export-'))).toHaveLength(1);
    expect(store.application(id)).toBeDefined();
    const probe = new DatabaseSync(':memory:');
    try {
      probe.exec('CREATE TABLE probe(n INTEGER)');
      expect(runBoundedOperatorRead(probe, 'SELECT 1 AS n')).toEqual([{ n: '1' }]);
    } finally {
      probe.close();
    }
    const reclaimed = readdirSync(join(directory, id));
    expect(reclaimed.filter((name) => name.startsWith('.pending-checkpoint-'))).toEqual([]);
    expect(reclaimed.filter((name) => name.startsWith('.backup-export-'))).toEqual([]);
    expect(store.application(id)).toBeDefined();
  } finally {
    helper.reset();
    rmSync(directory, { recursive: true, force: true });
  }
});
const bytes = (bundle: ProjectBackup) => Buffer.from(JSON.stringify(bundle));
function replace(bundle: ProjectBackup, path: string, value: Buffer) {
  const file = bundle.files.find((f) => f.path === path)!;
  Object.assign(file, {
    base64: value.toString('base64'),
    size: value.length,
    sha256: createHash('sha256').update(value).digest('hex'),
  });
}
function dump(file: string) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const schema = db
      .prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name')
      .all();
    const tables = db
      .prepare("SELECT name,sql FROM sqlite_schema WHERE type='table' ORDER BY name")
      .all();
    return {
      schema,
      rows: tables.map((t) => {
        const query = db.prepare(
          'SELECT ' +
            (/WITHOUT ROWID/i.test(String(t.sql)) ? '*' : 'rowid,*') +
            ' FROM "' +
            String(t.name).replaceAll('"', '""') +
            '"',
        );
        query.setReadBigInts(true);
        query.setReturnArrays(true);
        return [t.name, query.all()];
      }),
    };
  } finally {
    db.close();
  }
}
for (const mode of ['DELETE', 'WAL'])
  test(`complete ${mode} snapshot/restoration to another root preserves history, sparse rowids, typed values, audit, assets and independent reserved numbers after restart`, () => {
    const store = new ProjectStore(root()),
      f = numberingFixture('Whole');
    const id = store.create({ name: 'Whole authored' }).id;
    f.definition.documents.push(newDocument('design', 'Design', 'Design only'));
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const assets = portableReportAssetsFixture().assets;
    for (const [revision, asset] of assets.entries()) store.putAsset(id, revision, asset);
    f.document.name = 'Unpublished draft';
    store.saveApplication(id, 1, f.definition);
    const file = join(store.root, id, 'data.sqlite3'),
      db = openDatabase(file);
    try {
      db.exec('PRAGMA journal_mode=' + mode);
      db.prepare(
        'INSERT INTO "' +
          physicalTable(db, f.document.id, f.numbers.id) +
          "\" (IDNUMBER,NRCURRENT,NRNUMDIGIT,TXPREFIX,FGWITHCD) VALUES(?,9,3,'P','F')",
      ).run('PLAIN'.padEnd(16));
      db.exec(`CREATE TABLE typed (label TEXT, i INTEGER, r REAL, b BLOB, n TEXT);
      INSERT INTO typed(rowid,label,i,r,b,n) VALUES(10,'  日本語  ',9223372036854775806,1.125,X'00ff0d80',NULL),(20,'second',-4,-0.125,X'01','');
      CREATE TABLE audit (owner INTEGER, label TEXT); INSERT INTO audit(rowid,owner,label) VALUES(100,10,'before'),(200,20,'before');
      CREATE TRIGGER typed_audit AFTER UPDATE ON typed BEGIN INSERT INTO audit(owner,label) VALUES(new.rowid,new.label); END;
      CREATE TABLE compound(a TEXT,b INTEGER,v BLOB,PRIMARY KEY(a,b)) WITHOUT ROWID; INSERT INTO compound VALUES('key',4,X'00fe');
      CREATE TABLE shadowed(rowid TEXT,_rowid_ TEXT,oid TEXT,v BLOB); INSERT INTO shadowed VALUES('a','b','c',X'ff00');`);
      db.exec('BEGIN IMMEDIATE');
      expect(getNextNumber(db, f.document, 'PLAIN')).toBe('P009');
      db.exec("UPDATE typed SET label='not committed'");
      endTransaction(db, false);
    } finally {
      db.close();
    }
    const before = dump(file),
      journal = dump(file + '.numbers'),
      state = store.application(id);
    const bundle = store.exportBackup(id),
      target = new ProjectStore(root());
    // Compare both the main database and numbering journal with the unchanged
    // one-shot online-backup path before performing the existing restore checks.
    helper.fallbackFor(2);
    const oneShot = store.exportBackup(id);
    expect(bundle.files).toEqual(oneShot.files);
    expect(bundle.assets).toEqual(oneShot.assets);
    expect(bundle.files.map((f) => f.path)).toContain('data.sqlite3.numbers');
    const preview = target.previewBackup(bytes(bundle));
    expect(preview).toMatchObject({ revisions: 2, assets: 3, numbering: true, migrations: [] });
    expect(target.list().projects).toEqual([]);
    const restored = target.confirmRestore(preview.id);
    expect(restored.id).not.toBe(id);
    const reopened = new ProjectStore(target.root),
      restoredFile = join(target.root, restored.id, 'data.sqlite3');
    expect(reopened.application(restored.id)).toEqual(state);
    expect(dump(restoredFile)).toEqual(before);
    expect(dump(restoredFile + '.numbers')).toEqual(journal);
    for (const asset of assets)
      expect(reopened.projectAsset(restored.id, asset.path)).toEqual(asset);
    expect(
      readFileSync(join(target.root, restored.id, 'recovery', 'original-backup.json')),
    ).toEqual(bytes(bundle));
    const next = openDatabase(restoredFile);
    try {
      expect(getNextNumber(next, f.document, 'PLAIN')).toBe('P010');
      next.exec("UPDATE typed SET label='restored edit' WHERE rowid=10");
      expect(next.prepare('SELECT owner,label FROM audit WHERE rowid>200').get()).toMatchObject({
        owner: 10,
        label: 'restored edit',
      });
    } finally {
      next.close();
    }
    const created = reopened.writeApplicationRecord(
      restored.id,
      f.document.functions[1]!.id,
      'create',
      { definitionRevision: 1, values: { LABEL: 'Edited after restore' } },
    );
    expect(created).toBeDefined();
    expect(dump(file)).toEqual(before);
    expect(dump(file + '.numbers')).toEqual(journal);
    expect(
      readdirSync(join(store.root, id)).filter((n) => n.startsWith('.backup-export-')),
    ).toEqual([]);
  });

for (const form of ['authored', 'imported', 'design-only', 'unsaved'])
  test(`${form} uses the same archive path, exact definitions/provenance, revisions and restart; restored report consumes image/font/attachment`, async () => {
    const store = new ProjectStore(root()),
      f = portableReportAssetsFixture();
    const id =
      form === 'imported'
        ? store.importLegacy({
            name: form,
            files: [
              {
                name: 'original.xeaf',
                base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
              },
            ],
          }).id
        : store.create({ name: form }).id;
    if (form !== 'unsaved') {
      const definition = form === 'imported' ? store.application(id).definition : f.definition;
      if (form === 'design-only')
        definition.documents = [newDocument('design', 'OnlyDesign', 'Only design')];
      store.saveApplication(id, 0, definition);
      if (form !== 'design-only') store.applyApplication(id, 1, definition.documents[0]!.id);
    }
    for (const [revision, asset] of f.assets.entries()) store.putAsset(id, revision, asset);
    const sourceState = store.application(id),
      sourceDump = dump(join(store.root, id, 'data.sqlite3'));
    const target = new ProjectStore(root()),
      bundle = store.exportBackup(id);
    const restored = target.confirmRestore(target.previewBackup(bytes(bundle)).id);
    const reopened = new ProjectStore(target.root);
    expect(reopened.application(restored.id)).toEqual(sourceState);
    expect(dump(join(target.root, restored.id, 'data.sqlite3'))).toEqual(sourceDump);
    if (form === 'imported') {
      expect(reopened.legacy(restored.id)).toEqual(store.legacy(id));
      for (const file of bundle.files.filter((f) => f.path.startsWith('sources/')))
        expect(readFileSync(join(target.root, restored.id, file.path))).toEqual(
          Buffer.from(file.base64, 'base64'),
        );
    }
    if (form === 'authored' || form === 'imported') {
      const state = await reopened.startExecution(
        restored.id,
        f.root.id,
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        'restored',
      );
      expect(state.status, state.error).toBe('completed');
      const pdf = await inspectReportGraphics(
        reopened.executionOutput(restored.id, state.id, state.outputs![0]!.id, 'restored').bytes,
      );
      expect(pdf.unicodeText).toContain('日本語');
      expect(pdf.operators.join('\n')).toContain('/Image-');
    }
    const edited = structuredClone(sourceState.definition);
    edited.documents[0]!.name = 'Restored editing';
    reopened.saveApplication(restored.id, sourceState.revision, edited);
    expect(
      new ProjectStore(target.root).application(restored.id).definition.documents[0]!.name,
    ).toBe('Restored editing');
    expect(store.application(id)).toEqual(sourceState);
  });

test('S08 backup and restore retain opaque table attributes in imported and Web drafts', () => {
  for (const imported of [false, true]) {
    const store = new ProjectStore(root());
    const f = portableReportAssetsFixture();
    const id = imported
      ? store.importLegacy({
          name: 'Opaque imported',
          files: [
            {
              name: 'opaque.xeaf',
              base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
            },
          ],
        }).id
      : store.create({ name: 'Opaque Web' }).id;
    const definition = imported ? store.application(id).definition : f.definition;
    const document = definition.documents[0]!;
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, document.id);
    document.tables[0]!.attributes.RangeKey = ';';
    document.tables[0]!.attributes.ActiveWhere = "STATE = 'unterminated";
    store.saveApplication(id, 1, definition);
    const source = store.application(id);
    expect(source.activeRevision).toBe(1);
    expect(source.revision).toBe(2);
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      const active = JSON.parse(
        String(
          db.prepare('SELECT definition FROM xtea_definition_versions WHERE revision = 1').get()!
            .definition,
        ),
      );
      expect(active.documents[0].tables[0].attributes).not.toHaveProperty('RangeKey');
      expect(active.documents[0].tables[0].attributes).not.toHaveProperty('ActiveWhere');
    } finally {
      db.close();
    }
    const invalid = structuredClone(source.definition);
    invalid.documents[0]!.tables[0]!.attributes.RangeKey = 1 as unknown as string;
    expect(() => store.saveApplication(id, 2, invalid)).toThrow();
    invalid.documents[0]!.tables[0]!.attributes.RangeKey = 'x'.repeat(2_000_001);
    expect(() => store.saveApplication(id, 2, invalid)).toThrow();
    invalid.documents[0]!.tables[0]!.attributes.RangeKey = '\u0000';
    expect(() => store.saveApplication(id, 2, invalid)).toThrow('XML');
    expect(store.application(id)).toEqual(source);
    const target = new ProjectStore(root());
    const restored = target.confirmRestore(target.previewBackup(bytes(store.exportBackup(id))).id);
    expect(new ProjectStore(target.root).application(restored.id)).toEqual(source);
    expect(
      target.application(restored.id).definition.documents[0]!.tables[0]!.attributes,
    ).toMatchObject({
      RangeKey: ';',
      ActiveWhere: "STATE = 'unterminated",
    });
  }
});

test('malformed manifests, traversal, duplicates, missing assets/files, invalid metadata, inactive revisions, SQLite and versions fail closed after private staging', () => {
  const store = new ProjectStore(root()),
    id = store.create({ name: 'Existing' }).id;
  store.putAsset(id, 0, portableReportAssetsFixture().assets[2]!);
  const original = store.exportBackup(id),
    before = dump(join(store.root, id, 'data.sqlite3'));
  const cases: ((b: ProjectBackup) => void)[] = [
    (b) => {
      b.version = 99 as 1;
    },
    (b) => {
      b.files[0]!.sha256 = '0'.repeat(64);
    },
    (b) => {
      b.files[0]!.path = '../outside';
    },
    (b) => {
      b.files.push(b.files[0]!);
    },
    (b) => {
      b.files = b.files.filter((f) => f.path !== 'data.sqlite3');
    },
    (b) => {
      b.assets = [];
    },
    (b) => {
      b.assets.push(b.assets[0]!);
    },
    (b) => replace(b, 'project.json', Buffer.from('{"formatVersion":9}')),
    (b) => replace(b, 'initial.json', Buffer.from('{}')),
    (b) => replace(b, 'data.sqlite3', Buffer.from('not SQLite')),
    (b) => {
      const temporary = join(root(), 'bad.sqlite3');
      writeFileSync(
        temporary,
        Buffer.from(b.files.find((f) => f.path === 'data.sqlite3')!.base64, 'base64'),
      );
      const db = new DatabaseSync(temporary);
      db.exec('PRAGMA user_version=99');
      db.close();
      replace(b, 'data.sqlite3', readFileSync(temporary));
    },
  ];
  for (const mutate of cases) {
    const bundle = structuredClone(original);
    mutate(bundle);
    expect(() => store.previewBackup(bytes(bundle))).toThrow();
    expect(store.list().projects.map((p) => p.id)).toEqual([id]);
    expect(readdirSync(join(store.root, '.project-restores'))).toEqual([]);
    expect(dump(join(store.root, id, 'data.sqlite3'))).toEqual(before);
  }
});

test('staged migration failure, publication failure, explicit cancel, expiry and restart-orphan cleanup leave current projects untouched', () => {
  const store = new ProjectStore(root()),
    id = store.create({ name: 'Unchanged' }).id;
  const bundle = bytes(store.exportBackup(id)),
    before = store.list();
  const failing = new ProjectRestores(store.root, () => {
    throw new Error('injected after staging');
  });
  expect(() => failing.preview(bundle)).toThrow('injected after staging');
  expect(readdirSync(join(store.root, '.project-restores'))).toEqual([]);
  const cancelled = store.previewBackup(bundle);
  store.cancelRestore(cancelled.id);
  expect(() => store.confirmRestore(cancelled.id)).toThrow();
  const staged = store.previewBackup(bundle);
  const stagedId = readdirSync(join(store.root, '.project-restores', staged.id))[0]!;
  const collision = join(store.root, stagedId);
  writeFileSync(collision, 'unrelated target file');
  expect(() => store.confirmRestore(staged.id)).toThrow('既に存在');
  expect(readFileSync(collision, 'utf8')).toBe('unrelated target file');
  expect(store.list()).toEqual(before);
  expect(readdirSync(join(store.root, '.project-restores'))).toEqual([]);
  let now = Date.now();
  const expiring = new ProjectRestores(
    store.root,
    () => {},
    () => now,
  );
  const expired = expiring.preview(bundle);
  now += 600_001;
  expect(() => expiring.confirm(expired.id)).toThrow('期限切れ');
  const orphan = store.previewBackup(bundle),
    path = join(store.root, '.project-restores', orphan.id);
  utimesSync(path, new Date(0), new Date(0));
  new ProjectRestores(store.root, () => {});
  expect(existsSync(path)).toBe(false);
  expect(store.list()).toEqual(before);
});

test('supported version-0 / xtea_content migration preserves original archive and old table and does not migrate again on reopen', () => {
  const store = new ProjectStore(root()),
    id = store.create({ name: 'Old content' }).id;
  const bundle = store.exportBackup(id),
    file = join(root(), 'old.sqlite3');
  writeFileSync(
    file,
    Buffer.from(bundle.files.find((f) => f.path === 'data.sqlite3')!.base64, 'base64'),
  );
  const old = new DatabaseSync(file);
  old.exec(
    "DROP TABLE IF EXISTS xtea_assets; DROP TABLE IF EXISTS xtea_asset_state; PRAGMA user_version=0; CREATE TABLE xtea_content(path TEXT PRIMARY KEY,mime TEXT,bytes BLOB); INSERT INTO xtea_content VALUES('con.html','text/html',X'00ff0d80')",
  );
  old.close();
  replace(bundle, 'data.sqlite3', readFileSync(file));
  bundle.assets = [
    {
      path: 'con.html',
      size: 4,
      sha256: createHash('sha256')
        .update(Buffer.from([0, 255, 13, 128]))
        .digest('hex'),
    },
  ];
  const target = new ProjectStore(root()),
    preview = target.previewBackup(bytes(bundle));
  expect(preview.migrations).toHaveLength(2);
  const restored = target.confirmRestore(preview.id),
    restoredFile = join(target.root, restored.id, 'data.sqlite3');
  const before = dump(restoredFile);
  expect(new ProjectStore(target.root).projectAsset(restored.id, 'con.html').base64).toBe(
    'AP8NgA==',
  );
  new ProjectStore(target.root).application(restored.id);
  expect(dump(restoredFile)).toEqual(before);
  expect(readFileSync(join(target.root, restored.id, 'recovery/original-backup.json'))).toEqual(
    bytes(bundle),
  );
});

test('busy writers and retained input waits reject snapshots without leaking uncommitted work; shared-copy failure cleans private artifacts', async () => {
  const store = new ProjectStore(root()),
    id = store.create({ name: 'Busy' }).id,
    f = numberingFixture();
  f.launch.scripts[0]!.text =
    "var d=session.getOptionDialog();d.addOption('Continue');d.request('Backup wait');";
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const waiting = await store.startExecution(
    id,
    f.launch.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  expect(waiting.status).toBe('waiting');
  expect(() => store.exportBackup(id)).toThrow('入力待ち');
  await store.cancelExecution(id, waiting.id, 'owner');
  const file = join(store.root, id, 'data.sqlite3'),
    db = openDatabase(file);
  db.exec("CREATE TABLE secret(v TEXT); BEGIN IMMEDIATE; INSERT INTO secret VALUES('uncommitted')");
  try {
    expect(() => store.exportBackup(id)).toThrow('書込中');
  } finally {
    db.exec('ROLLBACK');
    db.close();
  }
  const prepare = DatabaseSync.prototype.prepare;
  const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (
    this: DatabaseSync,
    sql: string,
  ) {
    if (this.location()?.includes('.pending-checkpoint-') && sql.includes('sqlite_schema'))
      throw new Error('injected checkpoint validation');
    return prepare.call(this, sql);
  });
  try {
    expect(() => store.exportBackup(id)).toThrow('injected checkpoint validation');
  } finally {
    spy.mockRestore();
  }
  expect(
    readdirSync(join(store.root, id)).filter(
      (n) => n.startsWith('.backup') || n.startsWith('.pending'),
    ),
  ).toEqual([]);
  const bundle = store.exportBackup(id),
    target = new ProjectStore(root()),
    restored = target.confirmRestore(target.previewBackup(bytes(bundle)).id);
  const reader = openDatabase(join(target.root, restored.id, 'data.sqlite3'));
  try {
    expect(reader.prepare('SELECT * FROM secret').all()).toEqual([]);
  } finally {
    reader.close();
  }
}, 30_000);

test('pre-detail stored definitions migrate only in the restored project, preserving every raw historical revision and recovery artifact across reopen', () => {
  const store = new ProjectStore(root()),
    id = store.create({ name: 'Old details' }).id;
  const definition = headerDetailFixture('OldDetails');
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, definition.documents[0]!.id);
  const file = join(store.root, id, 'data.sqlite3'),
    db = openDatabase(file);
  const old = structuredClone(definition);
  for (const fn of old.documents[0]!.functions)
    if (['XF300', 'XF310'].includes(fn.type)) delete (fn as Partial<typeof fn>).details;
  db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=1').run(
    JSON.stringify(old),
  );
  db.close();
  const before = dump(file),
    bundle = store.exportBackup(id);
  expect(dump(file)).toEqual(before);
  const target = new ProjectStore(root()),
    preview = target.previewBackup(bytes(bundle));
  expect(preview.migrations.join(' ')).toContain('旧詳細定義');
  const restored = target.confirmRestore(preview.id),
    restoredFile = join(target.root, restored.id, 'data.sqlite3');
  const read = openDatabase(restoredFile);
  try {
    expect(
      JSON.parse(
        String(
          read.prepare('SELECT definition FROM xtea_definition_versions WHERE revision=1').get()!
            .definition,
        ),
      ),
    ).toEqual(old);
  } finally {
    read.close();
  }
  const snapshot = dump(restoredFile),
    artifacts = readdirSync(join(target.root, restored.id, 'backups'));
  new ProjectStore(target.root).application(restored.id);
  new ProjectStore(target.root).application(restored.id);
  expect(dump(restoredFile)).toEqual(snapshot);
  expect(readdirSync(join(target.root, restored.id, 'backups'))).toEqual(artifacts);
  expect(dump(file)).toEqual(before);
});

test('inactive corrupt revisions and a missing or substituted numbered sidecar are rejected after staging without publication', () => {
  const store = new ProjectStore(root()),
    id = store.create({ name: 'Number lineage' }).id,
    f = numberingFixture('Lineage');
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.saveApplication(id, 1, f.definition);
  store.applyApplication(id, 2, f.document.id);
  const bundle = store.exportBackup(id),
    target = new ProjectStore(root());
  const missing = structuredClone(bundle);
  missing.files = missing.files.filter((f) => f.path !== 'data.sqlite3.numbers');
  expect(() => target.previewBackup(bytes(missing))).toThrow('確定記録');
  const altered = structuredClone(bundle),
    file = join(root(), 'corrupt.sqlite3');
  writeFileSync(
    file,
    Buffer.from(altered.files.find((f) => f.path === 'data.sqlite3')!.base64, 'base64'),
  );
  const db = new DatabaseSync(file);
  db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=1').run('{}');
  db.close();
  replace(altered, 'data.sqlite3', readFileSync(file));
  expect(() => target.previewBackup(bytes(altered))).toThrow();
  const substituted = structuredClone(bundle),
    sidecar = join(root(), 'numbers');
  writeFileSync(
    sidecar,
    Buffer.from(substituted.files.find((f) => f.path === 'data.sqlite3.numbers')!.base64, 'base64'),
  );
  const log = new DatabaseSync(sidecar);
  log.prepare('UPDATE identity SET id=?').run(randomUUID());
  log.close();
  replace(substituted, 'data.sqlite3.numbers', readFileSync(sidecar));
  expect(() => target.previewBackup(bytes(substituted))).toThrow('識別子');
  expect(target.list().projects).toEqual([]);
  expect(readdirSync(join(target.root, '.project-restores'))).toEqual([]);
});
