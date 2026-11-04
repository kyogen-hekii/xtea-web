import { expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { importedApplyDefinition } from '../../../tests/fixtures/application-apply';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { applicationPlanToken } from './application-migration';
import { physicalTable, quoteIdentifier as q } from './application-store';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'xtea-o02-review2-'));
  const store = new ProjectStore(root);
  const id = store.create({ name: 'Review2' }).id;
  const definition = importedApplyDefinition();
  const document = definition.documents[0]!;
  const apply = () => {
    const plan = store.planApplication(id, document.id);
    return store.applyApplication(id, plan.revision, document.id, {
      planToken: plan.planToken,
      confirmDestructive: true,
    });
  };
  store.saveApplication(id, 0, definition);
  apply();
  const file = join(root, id, 'data.sqlite3');
  const db = openDatabase(file);
  const physical = physicalTable(db, document.id, 'STOCK');
  store.writeApplicationRecord(id, 'Maintain', 'create', {
    definitionRevision: 1,
    values: { SKU: 'kept', QTY: '999999999999999999.12', PHOTO: 'AAH/', MEMO: 'before' },
  });
  return { root, id, store, definition, document, file, db, physical, apply };
}

test('RV03: imported text/binary/decimal precision widening publishes metadata without replacing physical SQL or values', () => {
  const f = fixture();
  try {
    f.db.exec(
      'ALTER TABLE ' +
        q(f.physical) +
        " ADD COLUMN external TEXT CHECK(external IS NULL OR external='keep'); UPDATE " +
        q(f.physical) +
        " SET external='keep'; CREATE TABLE audit(value TEXT); CREATE TRIGGER audit AFTER UPDATE OF MEMO ON " +
        q(f.physical) +
        ' BEGIN INSERT INTO audit VALUES(NEW.MEMO); END',
    );
    const schema = f.db.prepare('SELECT * FROM sqlite_schema ORDER BY type,name').all();
    const rows = f.db.prepare('SELECT rowid,* FROM ' + q(f.physical)).all();
    const history = f.db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all();
    const versions = f.db
      .prepare('SELECT * FROM xtea_app_versions ORDER BY table_id,record_key')
      .all();
    const source = f.document.sourceTree;
    for (const field of f.document.tables[0]!.fields) field.size += 10;
    f.store.saveApplication(f.id, 1, f.definition);
    const plan = f.store.planApplication(f.id, f.document.id);
    expect(plan.changes.flatMap((change) => change.errors)).toEqual([]);
    expect(plan.changes.some((change) => change.destructive)).toBe(false);
    expect(plan.changes[0]!.differences.join()).toMatch(/型・桁・必須/);
    expect(f.db.prepare('SELECT rowid,* FROM ' + q(f.physical)).all()).toEqual(rows); // cancel
    f.store.applyApplication(f.id, 2, f.document.id, { planToken: plan.planToken });
    expect(f.db.prepare('SELECT * FROM sqlite_schema ORDER BY type,name').all()).toEqual(schema);
    expect(f.db.prepare('SELECT rowid,* FROM ' + q(f.physical)).all()).toEqual(rows);
    expect(f.db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all()).toEqual(history);
    expect(
      f.db.prepare('SELECT * FROM xtea_app_versions ORDER BY table_id,record_key').all(),
    ).toEqual(versions);
    expect(f.db.prepare('SELECT * FROM xtea_schema_archives').all()).toEqual([]);
    const restarted = new ProjectStore(f.root).application(f.id);
    expect(restarted.activeRevision).toBe(2);
    expect(restarted.definition.documents[0]!.sourceTree).toBe(source);
    expect(restarted.definition.documents[0]!.tables[0]!.attributes.Unrecognized).toBe('keep');
    expect(() => f.db.exec('UPDATE ' + q(f.physical) + " SET external='lost'")).toThrow(/CHECK/);
    const record = f.store.applicationRecord(f.id, 'Maintain', { SKU: 'kept' });
    f.store.writeApplicationRecord(f.id, 'Maintain', 'update', {
      definitionRevision: 2,
      key: record.key,
      revision: record.revision,
      values: { MEMO: 'a'.repeat(105) },
    });
    expect(f.db.prepare('SELECT * FROM audit').all()).toEqual([{ value: 'a'.repeat(105) }]);
    expect(f.db.prepare('SELECT rowid,* FROM ' + q(f.physical)).all()).toEqual(
      rows.map((row) => ({ ...row, MEMO: 'a'.repeat(105), UPDCOUNTER: 1 })),
    );
  } finally {
    f.db.close();
  }
});

test.each(['char-padding', 'decimal-scale'])(
  'D7/RV03: %s rebuild retains an unrelated CHECK and converts values without loss',
  (kind) => {
    const f = fixture();
    try {
      f.db.exec(
        'ALTER TABLE ' + q(f.physical) + ' ADD COLUMN external TEXT CHECK(external IS NULL)',
      );
      if (kind === 'char-padding') {
        const field = f.document.tables[0]!.fields.find((field) => field.id === 'MEMO')!;
        field.type = 'CHAR';
        field.size = 120;
      } else {
        const field = f.document.tables[0]!.fields.find((field) => field.id === 'QTY')!;
        field.size = 21;
        field.scale = 3;
      }
      f.store.saveApplication(f.id, 1, f.definition);
      const token = applicationPlanToken(f.db, 2, f.document.id);
      const before = f.db.prepare('SELECT rowid,* FROM ' + q(f.physical)).all();
      const plan = f.store.planApplication(f.id, f.document.id);
      expect(plan.changes.flatMap((change) => change.errors)).toEqual([]);
      expect(applicationPlanToken(f.db, 2, f.document.id)).toBe(token); // inspection rolled back
      f.apply();
      expect(f.db.prepare('SELECT rowid,* FROM ' + q(f.physical)).all()).toEqual(
        before.map((row) => ({
          ...row,
          ...(kind === 'char-padding'
            ? { MEMO: String(row.MEMO).padEnd(120) }
            : { QTY: '999999999999999999.120' }),
        })),
      );
      expect(
        f.db.prepare('SELECT COUNT(*) AS n FROM xtea_schema_archives').get()!.n,
      ).toBeGreaterThan(0);
      expect(
        f.db.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(f.physical)!.sql,
      ).toContain('CHECK(external IS NULL)');
      expect(() => f.db.exec('UPDATE ' + q(f.physical) + " SET external='bad'")).toThrow(/CHECK/);
      expect(f.store.application(f.id).activeRevision).toBe(2);
    } finally {
      f.db.close();
    }
  },
);

test('RV06: inspected tokens include accessible implicit rowids, including shadowed aliases and WITHOUT ROWID tables', () => {
  const f = fixture();
  try {
    f.db.exec(
      "CREATE TABLE extra(value TEXT); INSERT INTO extra(rowid,value) VALUES(10,'a'),(20,'b'); CREATE TABLE shadow(rowid TEXT, value TEXT); INSERT INTO shadow(_rowid_,rowid,value) VALUES(30,'label','c'); CREATE TABLE keyed(id TEXT PRIMARY KEY,value TEXT) WITHOUT ROWID; INSERT INTO keyed VALUES('k','d')",
    );
    const token = () => applicationPlanToken(f.db, 1, f.document.id);
    const original = token();
    f.db.exec('UPDATE extra SET rowid=40 WHERE rowid=10');
    expect(token()).not.toBe(original);
    const changed = token();
    f.db.exec('UPDATE shadow SET _rowid_=50 WHERE _rowid_=30');
    expect(token()).not.toBe(changed);
    const plan = f.store.planApplication(f.id, f.document.id);
    f.db.exec('UPDATE extra SET rowid=60 WHERE rowid=40');
    expect(() =>
      f.store.applyApplication(f.id, 1, f.document.id, { planToken: plan.planToken }),
    ).toThrow(/差分確認後/);
    expect(f.db.prepare('SELECT rowid,* FROM extra ORDER BY rowid').all()).toEqual([
      { rowid: 20, value: 'b' },
      { rowid: 60, value: 'a' },
    ]);
  } finally {
    f.db.close();
  }
});

test.each(['DELETE', 'WAL'])(
  'RV06: %s checkpoint restores sparse implicit rowids and audit relationships at a fresh path after late failure',
  (mode) => {
    const f = fixture();
    try {
      f.db.exec('PRAGMA journal_mode=' + mode);
      f.db.exec(
        "CREATE TABLE extra(value TEXT); INSERT INTO extra(rowid,value) VALUES(10,'a'),(20,'b'); CREATE TABLE audit(target INTEGER,note TEXT); INSERT INTO audit(rowid,target,note) VALUES(100,10,'first'),(200,20,'second'); CREATE TABLE shadow(rowid TEXT,value TEXT); INSERT INTO shadow(_rowid_,rowid,value) VALUES(30,'label','c'); CREATE TABLE keyed(id TEXT PRIMARY KEY,value TEXT) WITHOUT ROWID; INSERT INTO keyed VALUES('k','d')",
      );
      const extra = f.db.prepare('SELECT rowid,* FROM extra ORDER BY rowid').all();
      const audit = f.db.prepare('SELECT rowid,* FROM audit ORDER BY rowid').all();
      const shadow = f.db.prepare('SELECT _rowid_,* FROM shadow').all();
      const relation = f.db
        .prepare(
          'SELECT audit.rowid,audit.target,extra.value,audit.note FROM audit JOIN extra ON extra.rowid=audit.target ORDER BY audit.rowid',
        )
        .all();
      f.document.tables[0]!.fields.find((field) => field.id === 'MEMO')!.size = 120;
      f.store.saveApplication(f.id, 1, f.definition);
      f.db.exec(
        "CREATE TRIGGER fail_publish BEFORE UPDATE OF active ON xtea_application BEGIN SELECT RAISE(ABORT,'late rowid failure'); END",
      );
      const token = applicationPlanToken(f.db, 2, f.document.id);
      const backups = join(f.root, f.id, 'backups');
      const initial = readdirSync(backups);
      expect(() => f.apply()).toThrow('late rowid failure');
      expect(applicationPlanToken(f.db, 2, f.document.id)).toBe(token);
      const complete = readdirSync(backups).filter((name) => !initial.includes(name));
      expect(complete).toHaveLength(1);
      const bundle = join(backups, complete[0]!);
      const manifest = JSON.parse(readFileSync(join(bundle, 'checkpoint.json'), 'utf8'));
      const restore = join(mkdtempSync(join(tmpdir(), 'xtea-o02-rowid-restore-')), 'restored.db');
      copyFileSync(join(bundle, manifest.main), restore);
      const restored = openDatabase(restore);
      try {
        expect(applicationPlanToken(restored, 2, f.document.id)).toBe(token);
        expect(restored.prepare('SELECT rowid,* FROM extra ORDER BY rowid').all()).toEqual(extra);
        expect(restored.prepare('SELECT rowid,* FROM audit ORDER BY rowid').all()).toEqual(audit);
        expect(restored.prepare('SELECT _rowid_,* FROM shadow').all()).toEqual(shadow);
        expect(restored.prepare('SELECT * FROM keyed').all()).toEqual([{ id: 'k', value: 'd' }]);
        expect(
          restored
            .prepare(
              'SELECT audit.rowid,audit.target,extra.value,audit.note FROM audit JOIN extra ON extra.rowid=audit.target ORDER BY audit.rowid',
            )
            .all(),
        ).toEqual(relation);
        expect(restored.prepare('PRAGMA integrity_check').get()!.integrity_check).toBe('ok');
        expect(restored.prepare('SELECT active FROM xtea_application').get()!.active).toBe(1);
      } finally {
        restored.close();
      }
    } finally {
      f.db.close();
    }
  },
  20000,
);
