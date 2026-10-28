import { expect, test, vi } from 'vitest';
import * as childProcess from 'node:child_process';

vi.mock('node:child_process', { spy: true });
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readdirSync, readFileSync, copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { newField } from '@xtea/model';
import {
  authoredApplyDefinition,
  importedApplyDefinition,
} from '../../../tests/fixtures/application-apply';
import { numberingFixture } from '../../../tests/fixtures/numbering';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { __sqliteHelperTest as helper } from './sqlite-helper';
import { physicalTable, quoteIdentifier as q } from './application-store';
import { reserveNumber, type NumberTarget } from './numbering-journal';

function snapshot(db: DatabaseSync) {
  return JSON.parse(
    JSON.stringify(
      {
        schema: db
          .prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name')
          .all(),
        tables: db
          .prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
          .all()
          .map((row) => {
            const statement = db.prepare('SELECT * FROM ' + q(String(row.name)));
            statement.setReadBigInts(true);
            return [row.name, statement.all()];
          }),
      },
      (_key, value) => (typeof value === 'bigint' ? String(value) : value),
    ),
  );
}
function fixture(definition = authoredApplyDefinition(), publish = true) {
  const root = mkdtempSync(join(tmpdir(), 'xtea-o02-review-'));
  const store = new ProjectStore(root);
  const id = store.create({ name: 'Review' }).id;
  const document = definition.documents[0]!;
  store.saveApplication(id, 0, definition);
  const apply = () => {
    const plan = store.planApplication(id, document.id);
    return store.applyApplication(id, plan.revision, document.id, {
      planToken: plan.planToken,
      confirmDestructive: true,
    });
  };
  if (publish) apply();
  const file = join(root, id, 'data.sqlite3');
  const db = openDatabase(file);
  const save = () => store.saveApplication(id, store.application(id).revision, definition);
  const backups = () => {
    const dir = join(root, id, 'backups');
    return existsSync(dir)
      ? readdirSync(dir, { withFileTypes: true })
          .filter((entry) => entry.isDirectory() && entry.name.startsWith('before-apply-'))
          .map((entry) => join(dir, entry.name))
      : [];
  };
  return { root, store, id, document, definition, file, db, apply, save, backups };
}
function seed(f: ReturnType<typeof fixture>) {
  f.store.writeApplicationRecord(f.id, 'DAYS_EDIT', 'create', {
    definitionRevision: 1,
    values: { DAY: '2028-02-29', TITLE: 'parent' },
  });
  f.store.writeApplicationRecord(f.id, 'ENTRY_EDIT', 'create', {
    definitionRevision: 1,
    values: { DAY: '2028-02-29', SEQ: '7', NOTE: 'before' },
  });
}
function renameNote(f: ReturnType<typeof fixture>) {
  const table = f.document.tables[0]!;
  const note = table.fields.find((field) => field.id === 'NOTE')!;
  note.id = 'TEXT';
  note.attributes.WebRenameFrom = 'NOTE';
  for (const key of table.keys) key.fields = key.fields.map((id) => (id === 'NOTE' ? 'TEXT' : id));
  for (const fn of f.document.functions)
    for (const field of [...fn.fields, ...fn.columns, ...fn.filters])
      if (field.source === table.id + '.NOTE') field.source = table.id + '.TEXT';
}

test.each(['ab\t ', 'ab\n ', 'ab\u3000 ', 'ab\u00a0 '])(
  'RV01: CHAR shrink refuses non-padding %j without changing any values/history/version',
  (value) => {
    const definition = authoredApplyDefinition();
    const field = definition.documents[0]!.tables[0]!.fields.find((field) => field.id === 'NOTE')!;
    field.type = 'CHAR';
    field.size = 4;
    const f = fixture(definition);
    try {
      f.store.writeApplicationRecord(f.id, 'DAYS_EDIT', 'create', {
        definitionRevision: 1,
        values: { DAY: '2028-02-29', TITLE: 'parent' },
      });
      f.store.writeApplicationRecord(f.id, 'ENTRY_EDIT', 'create', {
        definitionRevision: 1,
        values: { DAY: '2028-02-29', SEQ: '7', NOTE: value },
      });
      // Seed the exact stored/imported bytes, independently of CHAR presentation.
      const physical = physicalTable(f.db, f.document.id, 'ENTRIES');
      f.db.prepare('UPDATE ' + q(physical) + ' SET NOTE=?').run(value);
      expect(f.db.prepare('SELECT NOTE FROM ' + q(physical)).get()!.NOTE).toBe(value);
      field.size = 2;
      f.save();
      const before = snapshot(f.db);
      expect(
        f.store
          .planApplication(f.id, f.document.id)
          .changes.flatMap((change) => change.errors)
          .join(),
      ).toMatch(/桁数/);
      expect(snapshot(f.db)).toEqual(before);
      expect(() => f.apply()).toThrow(/桁数/);
      expect(snapshot(f.db)).toEqual(before);
      expect(f.store.application(f.id).activeRevision).toBe(1);
    } finally {
      f.db.close();
    }
  },
);

test.each(['CHAR', 'VARCHAR'])(
  'RV01: only known CHAR U+0020 padding, not %s text, can be discarded',
  (type) => {
    const definition = authoredApplyDefinition();
    const field = definition.documents[0]!.tables[0]!.fields.find((field) => field.id === 'NOTE')!;
    field.type = type;
    field.size = 4;
    const f = fixture(definition);
    try {
      f.store.writeApplicationRecord(f.id, 'DAYS_EDIT', 'create', {
        definitionRevision: 1,
        values: { DAY: '2028-02-29', TITLE: 'parent' },
      });
      f.store.writeApplicationRecord(f.id, 'ENTRY_EDIT', 'create', {
        definitionRevision: 1,
        values: { DAY: '2028-02-29', SEQ: '7', NOTE: 'ab  ' },
      });
      field.type = 'CHAR';
      field.size = 2;
      f.save();
      const before = snapshot(f.db);
      if (type === 'VARCHAR') {
        expect(() => f.apply()).toThrow(/桁数/);
        expect(snapshot(f.db)).toEqual(before);
      } else {
        f.apply();
        const physical = physicalTable(f.db, f.document.id, 'ENTRIES');
        expect(f.db.prepare('SELECT NOTE FROM ' + q(physical)).get()!.NOTE).toBe('ab');
        const archive = f.db
          .prepare('SELECT physical FROM xtea_schema_archives WHERE revision=2')
          .get()!;
        expect(f.db.prepare('SELECT NOTE FROM ' + q(String(archive.physical))).get()!.NOTE).toBe(
          'ab  ',
        );
        field.size = 5;
        f.save();
        f.apply();
        expect(f.db.prepare('SELECT NOTE FROM ' + q(physical)).get()!.NOTE).toBe('ab   ');
      }
    } finally {
      f.db.close();
    }
  },
);

test.each(['body', 'insert', 'delete', 'update-of', 'cross-table', 'star-arity'])(
  'RV02: %s trigger dependency cannot silently break after a schema change',
  (kind) => {
    const f = fixture();
    try {
      seed(f);
      const physical = physicalTable(f.db, f.document.id, 'ENTRIES');
      f.db.exec('CREATE TABLE audit(value TEXT); CREATE TABLE driver(go TEXT)');
      const event =
        kind === 'cross-table'
          ? 'UPDATE ON driver'
          : kind === 'update-of'
            ? 'UPDATE OF "NOTE" ON ' + q(physical)
            : (kind === 'insert' ? 'INSERT' : kind === 'delete' ? 'DELETE' : 'UPDATE') +
              ' ON ' +
              q(physical);
      const body =
        kind === 'cross-table'
          ? 'INSERT INTO audit SELECT NOTE FROM ' + q(physical)
          : kind === 'update-of'
            ? "INSERT INTO audit VALUES ('fired')"
            : 'INSERT INTO audit VALUES(' + (kind === 'delete' ? 'OLD' : 'NEW') + '.NOTE)';
      if (kind === 'star-arity') {
        f.db.exec(
          'CREATE TABLE mirror AS SELECT * FROM ' +
            q(physical) +
            ' WHERE 0; CREATE TRIGGER audit_star AFTER UPDATE ON ' +
            q(physical) +
            ' BEGIN INSERT INTO mirror SELECT * FROM ' +
            q(physical) +
            '; END',
        );
        f.document.tables[0]!.fields.push(newField('APPENDED', '追加'));
      } else {
        f.db.exec('CREATE TRIGGER "audit trigger" AFTER ' + event + ' BEGIN ' + body + '; END');
        renameNote(f);
      }
      f.save();
      const before = snapshot(f.db);
      expect(
        f.store
          .planApplication(f.id, f.document.id)
          .changes.flatMap((change) => change.errors)
          .join(),
      ).toMatch(/トリガー|trigger/);
      expect(snapshot(f.db)).toEqual(before);
      expect(() => f.apply()).toThrow(/トリガー|trigger/);
      expect(snapshot(f.db)).toEqual(before);
      expect(f.store.application(f.id).activeRevision).toBe(1);
      if (kind === 'cross-table') {
        f.db.exec("INSERT INTO driver VALUES ('0'); UPDATE driver SET go='1'");
        expect(f.db.prepare('SELECT * FROM audit').all()).toEqual([{ value: 'before' }]);
      } else if (kind === 'insert') {
        f.db
          .prepare('INSERT INTO ' + q(physical) + '(DAY,SEQ,NOTE) VALUES (?,?,?)')
          .run('2028-02-29', 8, 'after refusal');
        expect(f.db.prepare('SELECT * FROM audit').all()).toEqual([{ value: 'after refusal' }]);
      } else if (kind === 'delete') {
        f.db.exec('DELETE FROM ' + q(physical));
        expect(f.db.prepare('SELECT * FROM audit').all()).toEqual([{ value: 'before' }]);
      } else {
        f.db.prepare('UPDATE ' + q(physical) + ' SET NOTE=?').run('after refusal');
        if (kind === 'star-arity')
          expect(f.db.prepare('SELECT NOTE FROM mirror').all()).toEqual([
            { NOTE: 'after refusal' },
          ]);
        else
          expect(f.db.prepare('SELECT * FROM audit').all()).toEqual([
            { value: kind === 'update-of' ? 'fired' : 'after refusal' },
          ]);
      }
    } finally {
      f.db.close();
    }
  },
);

test('RV02: compatible rebuild keeps trigger SQL and successful post-apply update/audit effects', () => {
  const f = fixture();
  try {
    seed(f);
    const physical = physicalTable(f.db, f.document.id, 'ENTRIES');
    const sql =
      'CREATE TRIGGER/* retained comment */ "audit NOTE" AFTER UPDATE OF NOTE/* column */ ON ' +
      q(physical) +
      " BEGIN INSERT INTO audit VALUES(NEW.NOTE || ':NOTE'); END";
    f.db.exec('CREATE TABLE audit(value TEXT); ' + sql);
    const retainedSQL = f.db
      .prepare("SELECT sql FROM sqlite_schema WHERE name='audit NOTE'")
      .get()!.sql;
    const history = f.db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all();
    // A real SQL nullability change, not metadata-only size widening.
    f.document.tables[0]!.fields.find((field) => field.id === 'NOTE')!.nullable = false;
    f.save();
    f.apply();
    expect(f.db.prepare("SELECT sql FROM sqlite_schema WHERE name='audit NOTE'").get()!.sql).toBe(
      retainedSQL,
    );
    expect(f.db.prepare('SELECT * FROM audit').all()).toEqual([]);
    expect(f.db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all()).toEqual(history);
    const record = f.store.applicationRecord(f.id, 'ENTRY_EDIT', { DAY: '2028-02-29', SEQ: '7' });
    f.store.writeApplicationRecord(f.id, 'ENTRY_EDIT', 'update', {
      definitionRevision: 2,
      key: record.key,
      revision: record.revision,
      values: { NOTE: 'after' },
    });
    expect(f.db.prepare('SELECT * FROM audit').all()).toEqual([{ value: 'after:NOTE' }]);
    expect(f.db.prepare('SELECT NOTE,UPDCOUNTER FROM ' + q(physical)).all()).toEqual([
      { NOTE: 'after', UPDCOUNTER: 1 },
    ]);
  } finally {
    f.db.close();
  }
});

test.each(['add', 'widen', 'add-and-widen'])(
  'RV03: %s retains CHECK/FKs/generated columns/indexes/triggers/rowids',
  (kind) => {
    const f = fixture();
    try {
      seed(f);
      const physical = physicalTable(f.db, f.document.id, 'ENTRIES');
      f.db.exec(
        "CREATE TABLE parent(id TEXT PRIMARY KEY); INSERT INTO parent VALUES ('p'); ALTER TABLE " +
          q(physical) +
          " ADD COLUMN extension TEXT CHECK(extension IS NULL OR extension='keep'); ALTER TABLE " +
          q(physical) +
          ' ADD COLUMN external_key TEXT REFERENCES parent(id); UPDATE ' +
          q(physical) +
          " SET extension='keep', external_key='p'; ALTER TABLE " +
          q(physical) +
          " ADD COLUMN generated_value TEXT AS (NOTE || '!') VIRTUAL; CREATE INDEX external_index ON " +
          q(physical) +
          '(NOTE); CREATE TABLE incoming(day TEXT,seq INTEGER,FOREIGN KEY(day,seq) REFERENCES ' +
          q(physical) +
          "(DAY,SEQ)); INSERT INTO incoming VALUES ('2028-02-29',7); CREATE TABLE audit(value TEXT); CREATE TRIGGER audit AFTER UPDATE OF NOTE ON " +
          q(physical) +
          ' BEGIN INSERT INTO audit VALUES(NEW.NOTE); END',
      );
      const old = f.db.prepare('SELECT rowid,* FROM ' + q(physical)).all();
      const objects = f.db
        .prepare(
          "SELECT name,sql FROM sqlite_schema WHERE type IN ('index','trigger') ORDER BY name",
        )
        .all();
      const history = f.db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all();
      if (kind !== 'add')
        f.document.tables[0]!.fields.find((field) => field.id === 'NOTE')!.size = 300;
      if (kind !== 'widen')
        f.document.tables[0]!.fields.push(newField('OPTIONAL', '任意'), {
          ...newField('CONSTANT', '既定値'),
          nullable: false,
          attributes: { WebDefault: 'literal' },
        });
      f.save();
      const before = snapshot(f.db);
      const plan = f.store.planApplication(f.id, f.document.id);
      expect(plan.changes.flatMap((change) => change.errors)).toEqual([]);
      expect(plan.changes.find((change) => change.table === 'ENTRIES')!.destructive).toBe(false);
      expect(snapshot(f.db)).toEqual(before); // cancellation
      f.store.applyApplication(f.id, 2, f.document.id, { planToken: plan.planToken }); // no destructive consent needed
      expect(physicalTable(f.db, f.document.id, 'ENTRIES')).toBe(physical);
      expect(f.db.prepare('SELECT rowid,* FROM ' + q(physical)).all()).toEqual(
        kind === 'widen'
          ? old
          : old.map((row) => ({ ...row, OPTIONAL: null, CONSTANT: 'literal' })),
      );
      expect(
        f.db
          .prepare(
            "SELECT name,sql FROM sqlite_schema WHERE type IN ('index','trigger') ORDER BY name",
          )
          .all(),
      ).toEqual(objects);
      expect(f.db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all()).toEqual(history);
      expect(f.db.prepare('SELECT * FROM audit').all()).toEqual([]);
      expect(() => f.db.exec('UPDATE ' + q(physical) + " SET extension='wrong'")).toThrow(/CHECK/);
      expect(() => f.db.exec('UPDATE ' + q(physical) + " SET external_key='missing'")).toThrow(
        /FOREIGN KEY/,
      );
      f.db.exec('UPDATE ' + q(physical) + " SET NOTE='after'");
      expect(f.db.prepare('SELECT * FROM audit').all()).toEqual([{ value: 'after' }]);
      expect(
        f.db.prepare('SELECT generated_value FROM ' + q(physical)).get()!.generated_value,
      ).toBe('after!');
      expect(f.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(new ProjectStore(f.root).application(f.id).activeRevision).toBe(2);
    } finally {
      f.db.close();
    }
  },
);

test.each(
  [false, true].flatMap((imported) =>
    ['missing-table', 'duplicate-function', 'missing-column'].map((defect) => ({
      imported,
      defect,
    })),
  ),
)(
  'RV05: first publication rejects $defect, imported=$imported, without backup/schema/data effects',
  ({ imported, defect }) => {
    const definition = imported ? importedApplyDefinition() : authoredApplyDefinition();
    const document = definition.documents[0]!;
    if (defect === 'missing-table') document.functions[0]!.table = 'MISSING';
    else if (defect === 'duplicate-function')
      document.functions.push(structuredClone(document.functions[0]!));
    else document.functions[0]!.columns[0]!.source = 'missing.FIELD';
    const f = fixture(definition, false);
    try {
      const before = snapshot(f.db);
      expect(f.store.planApplication(f.id, f.document.id).blockingIssues.length).toBeGreaterThan(0);
      expect(snapshot(f.db)).toEqual(before);
      expect(() => f.apply()).toThrow(/テーブル|重複|参照項目/);
      expect(snapshot(f.db)).toEqual(before);
      expect(f.store.application(f.id).activeRevision).toBeNull();
      expect(f.backups()).toEqual([]);
    } finally {
      f.db.close();
    }
  },
);

test('RV04: a durable numbering race before the final writer lock rejects without leaving a recovery artifact', async () => {
  const model = numberingFixture('CheckpointRace');
  const f = fixture(model.definition);
  try {
    const physical = physicalTable(f.db, f.document.id, model.numbers.id);
    f.db
      .prepare(
        'INSERT INTO ' +
          q(physical) +
          '(IDNUMBER,NRCURRENT,NRNUMDIGIT,TXPREFIX,FGWITHCD) VALUES(?,?,?,?,?)',
      )
      .run('PLAIN'.padEnd(16), 41, 4, 'N', 'F');
    const result = await f.store.startExecution(
      f.id,
      model.launch.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(result.status, result.error).toBe('completed');
    const log = new DatabaseSync(f.file + '.numbers');
    const target = JSON.parse(
      String(log.prepare('SELECT target FROM events LIMIT 1').get()!.target),
    ) as NumberTarget;
    log.close();
    model.rows.fields.push(newField('ADDED', '追加'));
    f.save();
    const plan = f.store.planApplication(f.id, f.document.id);
    const backups = f.backups();
    const exec = DatabaseSync.prototype.exec;
    let begins = 0;
    let raced = false;
    let afterRace: unknown;
    DatabaseSync.prototype.exec = function (sql) {
      if (!raced && this.location() === f.file && sql === 'BEGIN IMMEDIATE' && ++begins === 2) {
        raced = true;
        reserveNumber(f.db, target, (state) => ({
          state: {
            ...state,
            NRCURRENT: String(Number(state.NRCURRENT) + 1),
            UPDCOUNTER: String(Number(state.UPDCOUNTER) + 1),
          },
          result: undefined,
        }));
        afterRace = snapshot(f.db);
      }
      return exec.call(this, sql);
    };
    try {
      expect(() =>
        f.store.applyApplication(f.id, 2, f.document.id, {
          planToken: plan.planToken,
          confirmDestructive: true,
        }),
      ).toThrow('DBが変更');
    } finally {
      DatabaseSync.prototype.exec = exec;
    }
    expect(raced).toBe(true);
    expect(snapshot(f.db)).toEqual(afterRace);
    expect(f.store.application(f.id).activeRevision).toBe(1);
    expect(f.backups()).toEqual(backups);
    expect(
      readdirSync(join(f.root, f.id)).filter((name) => name.startsWith('.pending-checkpoint-')),
    ).toEqual([]);
    f.apply();
    expect(f.store.application(f.id).activeRevision).toBe(2);
  } finally {
    f.db.close();
  }
}, 20000);

test('RV04: numbered checkpoint holds both locks, removes partial copies, and restores after a late publication failure', async () => {
  const model = numberingFixture('CheckpointReview');
  const f = fixture(model.definition);
  try {
    const physical = physicalTable(f.db, f.document.id, model.numbers.id);
    f.db
      .prepare(
        'INSERT INTO ' +
          q(physical) +
          '(IDNUMBER,NRCURRENT,NRNUMDIGIT,TXPREFIX,FGWITHCD) VALUES(?,?,?,?,?)',
      )
      .run('PLAIN'.padEnd(16), 41, 4, 'N', 'F');
    const result = await f.store.startExecution(
      f.id,
      model.launch.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(result.status, result.error).toBe('completed');
    model.rows.fields.push(newField('ADDED', '追加'));
    f.save();
    f.db.exec(
      "CREATE TABLE external_rows(value TEXT); INSERT INTO external_rows(rowid,value) VALUES(10,'a'),(20,'b'); CREATE TABLE external_audit(target INTEGER); INSERT INTO external_audit(rowid,target) VALUES(100,10),(200,20); CREATE TRIGGER fail_publish BEFORE UPDATE OF active ON xtea_application BEGIN SELECT RAISE(ABORT,'late numbered failure'); END",
    );
    const externalRows = f.db.prepare('SELECT rowid,* FROM external_rows ORDER BY rowid').all();
    const externalAudit = f.db.prepare('SELECT rowid,* FROM external_audit ORDER BY rowid').all();
    const before = snapshot(f.db);
    const log = new DatabaseSync(f.file + '.numbers');
    const journalBefore = snapshot(log);
    const target = JSON.parse(
      String(log.prepare('SELECT target FROM events LIMIT 1').get()!.target),
    ) as NumberTarget;
    log.close();
    const initialBackups = f.backups();
    const { execFileSync: copy } = await vi.importActual<typeof childProcess>('node:child_process');
    let checkedLocks = false;
    let failedCopy = false;
    const copySpy = vi
      .spyOn(childProcess, 'execFileSync')
      .mockImplementation((file, args, options) => {
        const from = args?.at(-2);
        if (from === f.file) {
          const other = new DatabaseSync(f.file, { timeout: 0 });
          const otherLog = new DatabaseSync(f.file + '.numbers', { timeout: 0 });
          try {
            // Even a raw A→B→A mutation cannot surround the committed reader's copy.
            expect(() =>
              other.exec(
                'BEGIN IMMEDIATE; UPDATE ' +
                  q(physical) +
                  ' SET NRCURRENT=NRCURRENT+1; UPDATE ' +
                  q(physical) +
                  ' SET NRCURRENT=NRCURRENT-1; COMMIT',
              ),
            ).toThrow(/locked/);
            expect(() => otherLog.exec('BEGIN IMMEDIATE')).toThrow(/locked/);
            checkedLocks = true;
          } finally {
            other.close();
            otherLog.close();
          }
        }
        if (from === f.file + '.numbers') {
          failedCopy = true;
          throw new Error('injected journal copy failure');
        }
        return copy(file, args, options);
      });
    try {
      // This regression deliberately instruments the unchanged one-shot copy.
      // Persistent-child crash cleanup and locking are covered separately.
      helper.fallbackFor(2);
      expect(() => f.apply()).toThrow('injected journal copy failure');
    } finally {
      helper.reset();
      copySpy.mockRestore();
    }
    expect(checkedLocks).toBe(true);
    expect(failedCopy).toBe(true);
    expect(f.backups()).toEqual(initialBackups);
    expect(
      readdirSync(join(f.root, f.id)).filter((name) => name.startsWith('.pending-checkpoint-')),
    ).toEqual([]);
    expect(snapshot(f.db)).toEqual(before);
    expect(() => f.apply()).toThrow('late numbered failure');
    expect(snapshot(f.db)).toEqual(before);
    const complete = f.backups().filter((path) => !initialBackups.includes(path));
    expect(complete).toHaveLength(1);
    const manifest = JSON.parse(readFileSync(join(complete[0]!, 'checkpoint.json'), 'utf8'));
    expect(manifest).toEqual({
      format: 'xtea-checkpoint',
      version: 1,
      main: 'data.sqlite3',
      numbers: 'data.sqlite3.numbers',
    });
    const restore = join(mkdtempSync(join(tmpdir(), 'xtea-o02-restored-')), 'restored.sqlite3');
    copyFileSync(join(complete[0]!, manifest.main), restore);
    copyFileSync(join(complete[0]!, manifest.numbers), restore + '.numbers');
    const restored = openDatabase(restore);
    try {
      expect(snapshot(restored)).toEqual(before);
      expect(restored.prepare('SELECT rowid,* FROM external_rows ORDER BY rowid').all()).toEqual(
        externalRows,
      );
      expect(restored.prepare('SELECT rowid,* FROM external_audit ORDER BY rowid').all()).toEqual(
        externalAudit,
      );
      expect(
        restored
          .prepare(
            'SELECT a.rowid,a.target,r.value FROM external_audit a JOIN external_rows r ON r.rowid=a.target ORDER BY a.rowid',
          )
          .all(),
      ).toEqual([
        { rowid: 100, target: 10, value: 'a' },
        { rowid: 200, target: 20, value: 'b' },
      ]);
      const savedLog = new DatabaseSync(restore + '.numbers');
      try {
        expect(snapshot(savedLog)).toEqual(journalBefore);
      } finally {
        savedLog.close();
      }
      const next = reserveNumber(restored, target, (state) => ({
        state: {
          ...state,
          NRCURRENT: String(Number(state.NRCURRENT) + 1),
          UPDCOUNTER: String(Number(state.UPDCOUNTER) + 1),
        },
        result: Number(state.NRCURRENT) + 1,
      }));
      expect(next).toBe(43);
      expect(restored.prepare('SELECT NRCURRENT FROM ' + q(physical)).get()!.NRCURRENT).toBe(43);
      expect(
        restored
          .prepare(
            "SELECT count(*) AS n FROM xtea_app_history WHERE operation='number-reservation'",
          )
          .get()!.n,
      ).toBe(2);
    } finally {
      restored.close();
    }
    const currentLog = new DatabaseSync(f.file + '.numbers');
    try {
      expect(snapshot(currentLog)).toEqual(journalBefore);
    } finally {
      currentLog.close();
    }
    f.db.exec('DROP TRIGGER fail_publish');
    f.apply();
    expect(f.store.application(f.id).activeRevision).toBe(2);
  } finally {
    f.db.close();
  }
}, 20000);
