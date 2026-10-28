import { expect, test } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { newFunction } from '@xtea/model';
import { numberingFixture } from '../../../tests/fixtures/numbering';
import { mutateBackupSqlite } from '../../../tests/fixtures/project-backup-tamper';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { getNextNumber, setNextNumber } from './application-numbering';
import { openDatabase } from './sqlite';

const root = () => mkdtempSync(join(tmpdir(), 'xtea-number-key-upgrade-'));
function oldProducer(suffix: string, pending: boolean) {
  const store = new ProjectStore(root());
  const id = store.create({ name: 'Old numbering producer' }).id;
  const model = numberingFixture('Upgrade');
  model.document.functions.push(newFunction('ControlEdit', model.numbers, 'XF200'));
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  const codes = ['K', 'K' + suffix];
  for (const [index, code] of codes.entries())
    store.writeApplicationRecord(id, 'ControlEdit', 'create', {
      definitionRevision: 1,
      values: {
        IDNUMBER: code,
        NRCURRENT: '5',
        NRNUMDIGIT: '3',
        TXPREFIX: 'N' + index,
        FGWITHCD: 'F',
      },
    });
  const bundle = store.exportBackup(id);
  const path = join(store.root, id, 'data.sqlite3');
  const db = openDatabase(path);
  const physical = quote(physicalTable(db, model.document.id, model.numbers.id));
  const versions = db.prepare('SELECT * FROM xtea_app_versions ORDER BY record_key').all();
  if (pending) db.exec('BEGIN IMMEDIATE');
  expect(getNextNumber(db, model.document, codes[0])).toBe('N0005');
  expect(getNextNumber(db, model.document, codes[1])).toBe('N1005');
  expect(getNextNumber(db, model.document, codes[1])).toBe('N1006');
  setNextNumber(db, model.document, codes[1], 23);
  if (pending) db.exec('ROLLBACK'); // Leave the independent journal ahead of the main DB.
  db.close();

  // Reproduce the actual old producer, including its version-key alias writes.
  // Do not call any new recovery code while constructing this v1 input.
  const log = new DatabaseSync(path + '.numbers');
  const events = log.prepare('SELECT * FROM events ORDER BY sequence').all();
  log.exec('BEGIN');
  for (const event of events) {
    const target = JSON.parse(String(event.target));
    delete target.keyVersion;
    target.recordKey = JSON.stringify([target.key.trimEnd()]);
    log
      .prepare('UPDATE events SET target=? WHERE sequence=?')
      .run(JSON.stringify(target), event.sequence!);
    event.target = JSON.stringify(target);
  }
  log.exec('COMMIT');
  log.close();
  const raw = new DatabaseSync(path);
  if (!pending) {
    raw.exec('BEGIN');
    raw.exec('DELETE FROM xtea_app_versions');
    for (const row of versions)
      raw
        .prepare('INSERT INTO xtea_app_versions VALUES (?,?,?,?)')
        .run(row.document!, row.table_id!, row.record_key!, row.token!);
    for (const event of events) {
      const target = JSON.parse(String(event.target));
      raw
        .prepare(
          'INSERT INTO xtea_app_versions VALUES (?,?,?,?) ON CONFLICT(document,table_id,record_key) DO UPDATE SET token=excluded.token',
        )
        .run(target.document, target.table, target.recordKey, event.id!);
    }
    raw.exec('COMMIT');
  }
  const sourceVersions = raw
    .prepare('SELECT * FROM xtea_app_versions ORDER BY document,table_id,record_key')
    .all();
  const sourceHistory = raw.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all();
  raw.close();
  for (const file of bundle.files.filter((file) => file.path.startsWith('data.sqlite3'))) {
    const bytes = readFileSync(join(store.root, id, file.path));
    Object.assign(file, {
      size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      base64: bytes.toString('base64'),
    });
  }
  return { store, id, model, codes, path, physical, events, bundle, sourceVersions, sourceHistory };
}
function snapshot(db: DatabaseSync, physical: string) {
  return {
    rows: db.prepare('SELECT * FROM ' + physical + ' ORDER BY IDNUMBER').all(),
    versions: db
      .prepare('SELECT * FROM xtea_app_versions ORDER BY document,table_id,record_key')
      .all(),
    history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
    migrations: db
      .prepare('SELECT * FROM xtea_numbering_key_migrations ORDER BY journal,sequence')
      .all(),
    checkpoint: db.prepare('SELECT * FROM xtea_numbering_checkpoint').all(),
  };
}
function assertUpgrade(f: ReturnType<typeof oldProducer>, store: ProjectStore, id: string) {
  const path = join(store.root, id, 'data.sqlite3');
  let db = openDatabase(path);
  try {
    const upgraded = snapshot(db, f.physical);
    expect(upgraded.rows.map((row) => [row.IDNUMBER, row.NRCURRENT, row.UPDCOUNTER])).toEqual([
      [f.codes[0]!.padEnd(16), 6, 1],
      [f.codes[1]!.padEnd(16), 23, 3],
    ]);
    expect(upgraded.versions.map((row) => row.record_key)).toEqual(
      f.codes.map((code) => JSON.stringify([code])).sort(),
    );
    expect(new Set(upgraded.versions.map((row) => row.token)).size).toBe(2);
    for (const original of f.sourceHistory) expect(upgraded.history).toContainEqual(original);
    expect(upgraded.history).toHaveLength(
      f.sourceHistory.filter((row) => row.operation !== 'number-reservation').length +
        f.events.length,
    );
    expect(
      upgraded.history.filter((row) => row.operation === 'number-reservation').map((row) => row.id),
    ).toEqual(f.events.map((row) => row.id));
    expect(upgraded.migrations).toHaveLength(1);
    expect(upgraded.migrations[0]).toMatchObject({ version: 2, sequence: 4 });
    expect(JSON.parse(String(upgraded.migrations[0]!.original_versions))).toEqual(f.sourceVersions);
    expect(upgraded.checkpoint[0]!.sequence).toBe(4);
    db.close();
    db = openDatabase(path);
    expect(snapshot(db, f.physical)).toEqual(upgraded); // No audit/token/migration churn.
    const bare = store.applicationRecord(id, 'ControlEdit', { IDNUMBER: f.codes[0]! });
    expect(getNextNumber(db, f.model.document, f.codes[1])).toBe('N1023');
    expect(store.applicationRecord(id, 'ControlEdit', bare.key).revision).toBe(bare.revision);
    expect(
      store.writeApplicationRecord(id, 'ControlEdit', 'update', {
        definitionRevision: 1,
        key: bare.key,
        revision: bare.revision,
        values: { TXPREFIX: 'form' },
      })!.key,
    ).toEqual(bare.key);
    const unicode = store.applicationRecord(id, 'ControlEdit', { IDNUMBER: f.codes[1]! });
    expect(getNextNumber(db, f.model.document, f.codes[0])).toBe('form006');
    expect(store.applicationRecord(id, 'ControlEdit', unicode.key).revision).toBe(unicode.revision);
    expect(db.prepare('SELECT COUNT(*) AS n FROM xtea_numbering_key_migrations').get()!.n).toBe(1);
  } finally {
    if (db.isOpen) db.close();
  }
}

for (const suffix of ['\u3000', '\u00a0', '\u00a0\u3000'])
  for (const pending of [false, true]) {
    test(`RV04 v1 ${pending ? 'pending' : 'applied'} Unicode journal (${JSON.stringify(suffix)}) upgrades live, preserves source events and is idempotent`, () => {
      const f = oldProducer(suffix, pending);
      const journal = readFileSync(f.path + '.numbers');
      const main = readFileSync(f.path);
      expect(() => openDatabase(f.path, true)).toThrow('移行');
      expect(readFileSync(f.path)).toEqual(main);
      expect(readFileSync(f.path + '.numbers')).toEqual(journal);
      assertUpgrade(f, f.store, f.id);
      // New reservations append, but all four original event payloads are exact.
      const log = new DatabaseSync(f.path + '.numbers', { readOnly: true });
      try {
        expect(
          log.prepare('SELECT * FROM events WHERE sequence<=4 ORDER BY sequence').all(),
        ).toEqual(f.events);
        for (const row of log.prepare('SELECT target FROM events WHERE sequence>4').all())
          expect(JSON.parse(String(row.target)).keyVersion).toBe(2);
      } finally {
        log.close();
      }
    });
    test(`RV04 v1 ${pending ? 'pending' : 'applied'} Unicode backup (${JSON.stringify(suffix)}) restores without changing the source, keeps audit and numbering position`, () => {
      const f = oldProducer(suffix, pending);
      const main = readFileSync(f.path),
        journal = readFileSync(f.path + '.numbers');
      const bytes = Buffer.from(JSON.stringify(f.bundle));
      const target = new ProjectStore(root());
      const preview = target.previewBackup(bytes);
      expect(preview.migrations).toContain('採番レコードキー v1 → v2（原本・旧更新版保持）');
      const restored = target.confirmRestore(preview.id);
      expect(readFileSync(f.path)).toEqual(main);
      expect(readFileSync(f.path + '.numbers')).toEqual(journal);
      expect(
        readFileSync(join(target.root, restored.id, 'recovery', 'original-backup.json')),
      ).toEqual(bytes);
      assertUpgrade(f, target, restored.id);
      // A migrated project's provenance survives another backup and restore.
      const roundtrip = target.exportBackup(restored.id);
      const next = new ProjectStore(root());
      const nextPreview = next.previewBackup(Buffer.from(JSON.stringify(roundtrip)));
      expect(nextPreview.migrations).not.toContain(
        '採番レコードキー v1 → v2（原本・旧更新版保持）',
      );
      const again = next.confirmRestore(nextPreview.id);
      const db = openDatabase(join(next.root, again.id, 'data.sqlite3'));
      try {
        expect(db.prepare('SELECT COUNT(*) AS n FROM xtea_numbering_key_migrations').get()!.n).toBe(
          1,
        );
      } finally {
        db.close();
      }
    });
  }

test('RV04 a later real bare-key token and later Unicode business edits survive applied-key migration', () => {
  const f = oldProducer('\u3000', false);
  const raw = new DatabaseSync(f.path);
  const laterToken = createHash('sha256').update('later real bare-key write').digest('hex');
  raw.prepare('UPDATE xtea_app_versions SET token=? WHERE record_key=?').run(laterToken, '["K"]');
  raw
    .prepare('UPDATE ' + f.physical + ' SET NRCURRENT=31,TXPREFIX=? WHERE IDNUMBER=?')
    .run('later', f.codes[1]!.padEnd(16));
  const before = raw.prepare('SELECT * FROM ' + f.physical + ' ORDER BY IDNUMBER').all();
  const versions = raw
    .prepare('SELECT * FROM xtea_app_versions ORDER BY document,table_id,record_key')
    .all();
  raw.close();
  let db = openDatabase(f.path);
  try {
    const upgraded = snapshot(db, f.physical);
    expect(upgraded.rows).toEqual(before);
    expect(upgraded.history).toEqual(f.sourceHistory);
    expect(upgraded.versions.find((row) => row.record_key === '["K"]')!.token).toBe(laterToken);
    expect(JSON.parse(String(upgraded.migrations[0]!.original_versions))).toEqual(versions);
    db.close();
    db = openDatabase(f.path);
    expect(snapshot(db, f.physical)).toEqual(upgraded);
  } finally {
    if (db.isOpen) db.close();
  }
});

test('RV04 late legacy replay failure rolls back all main-DB recovery changes and succeeds once after repair', () => {
  const f = oldProducer('\u00a0', true);
  const raw = new DatabaseSync(f.path);
  raw.exec(
    'CREATE TRIGGER stop_unicode BEFORE UPDATE ON ' +
      f.physical +
      " WHEN NEW.NRCURRENT=7 BEGIN SELECT RAISE(ABORT,'late legacy recovery failure'); END",
  );
  const before = raw.prepare('SELECT * FROM ' + f.physical + ' ORDER BY IDNUMBER').all();
  raw.close();
  const journal = readFileSync(f.path + '.numbers');
  expect(() => openDatabase(f.path)).toThrow('late legacy recovery failure');
  expect(readFileSync(f.path + '.numbers')).toEqual(journal);
  const failed = new DatabaseSync(f.path);
  try {
    expect(failed.prepare('SELECT * FROM ' + f.physical + ' ORDER BY IDNUMBER').all()).toEqual(
      before,
    );
    expect(
      failed.prepare('SELECT * FROM xtea_app_versions ORDER BY document,table_id,record_key').all(),
    ).toEqual(f.sourceVersions);
    expect(failed.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all()).toEqual(
      f.sourceHistory,
    );
    expect(
      failed
        .prepare(
          "SELECT name FROM sqlite_schema WHERE name IN ('xtea_numbering_checkpoint','xtea_numbering_key_migrations')",
        )
        .all(),
    ).toEqual([]);
    failed.exec('DROP TRIGGER stop_unicode');
  } finally {
    failed.close();
  }
  assertUpgrade(f, f.store, f.id);
});

test('RV04 malformed legacy live input is refused before any main-DB publication', () => {
  const f = oldProducer('\u3000', true);
  const log = new DatabaseSync(f.path + '.numbers');
  log.exec(`UPDATE events SET target=json_set(target,'$.recordKey','["OTHER"]') WHERE sequence=4`);
  log.close();
  const main = readFileSync(f.path),
    journal = readFileSync(f.path + '.numbers');
  expect(() => openDatabase(f.path)).toThrow('レコードキー');
  expect(readFileSync(f.path)).toEqual(main);
  expect(readFileSync(f.path + '.numbers')).toEqual(journal);
});

test('RV04 v1 compatibility accepts only the exact old algorithm, not arbitrary aliases or a v2 downgrade-free mismatch', () => {
  const f = oldProducer('\u3000', true);
  for (const sql of [
    `UPDATE events SET target=json_set(target,'$.recordKey','["OTHER"]') WHERE sequence=4`,
    `UPDATE events SET target=json_set(target,'$.keyVersion',2) WHERE sequence=4`,
    `UPDATE events SET target=json_set(target,'$.keyVersion',3) WHERE sequence=4`,
    `UPDATE events SET after_state=json_set(after_state,'$.UPDCOUNTER','77') WHERE sequence=4`,
  ]) {
    const target = new ProjectStore(root());
    expect(() =>
      target.previewBackup(mutateBackupSqlite(f.bundle, 'data.sqlite3.numbers', sql)),
    ).toThrow();
    expect(target.list().projects).toEqual([]);
  }
});
