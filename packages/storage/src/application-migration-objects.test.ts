import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { newDocument, newField, newTable, type ModelTable } from '@xtea/model';
import { inspectMigration, executeMigration } from './application-migration';
import { migrationObjects, unmanagedTableClauses } from './application-migration-objects';

function fixture(extra = '', value = 'VALUE TEXT') {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  const document = newDocument('runtime', 'OWNERSHIP', 'Ownership');
  const table = newTable('LOGICAL', 'Logical');
  table.fields = [{ ...newField('ID', 'ID'), nullable: false }, newField('VALUE', 'Value')];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  document.tables = [table];
  db.exec(
    "CREATE TABLE parent(ID TEXT PRIMARY KEY); INSERT INTO parent VALUES('p');" +
      'CREATE TABLE records(ID TEXT NOT NULL,' +
      value +
      ',UPDCOUNTER INTEGER NOT NULL DEFAULT 0' +
      extra +
      ',PRIMARY KEY(ID)) STRICT;' +
      'CREATE TABLE xtea_table_bindings(document TEXT NOT NULL,table_id TEXT NOT NULL,physical TEXT NOT NULL UNIQUE,definition TEXT NOT NULL,PRIMARY KEY(document,table_id)) STRICT',
  );
  db.prepare('INSERT INTO records(rowid,ID,VALUE) VALUES(?,?,?)').run(31, 'a', '1');
  db.prepare('INSERT INTO xtea_table_bindings VALUES(?,?,?,?)').run(
    document.id,
    table.id,
    'records',
    JSON.stringify(table),
  );
  const inspect = () => inspectMigration(db, document, () => '');
  const apply = () => {
    db.exec('BEGIN');
    try {
      executeMigration(db, document, 2, () => '');
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
  const snapshot = () => ({
    schema: db.prepare('SELECT * FROM sqlite_schema ORDER BY type,name').all(),
    rows: db.prepare('SELECT rowid,* FROM records').all(),
    bindings: db.prepare('SELECT * FROM xtea_table_bindings').all(),
  });
  return { db, document, table, inspect, apply, snapshot };
}

const changes: Record<string, (table: ModelTable) => void> = {
  rename: (table) => {
    table.fields[1]!.id = 'RENAMED';
    table.fields[1]!.attributes.WebRenameFrom = 'VALUE';
  },
  remove: (table) => {
    table.fields.splice(1, 1);
  },
  retype: (table) => {
    table.fields[1]!.type = 'INTEGER';
    table.fields[1]!.size = 10;
  },
  required: (table) => {
    table.fields[1]!.nullable = false;
  },
  default: (table) => {
    table.fields[1]!.attributes.WebDefault = '1';
  },
  key: (table) => {
    table.keys[0]!.fields = ['VALUE', 'ID'];
  },
  counter: (table) => {
    table.attributes.UpdateCounter = 'NEXT_COUNTER';
  },
  'nonconstant-add': (table) => {
    table.fields.push({
      ...newField('STAMP', 'Stamp'),
      type: 'TIMESTAMP',
      attributes: { Default: 'CURRENT_TIMESTAMP' },
    });
  },
};
const clauses = [
  [
    'CHECK',
    ',extension TEXT CONSTRAINT guard CHECK(VALUE IS NULL OR length(VALUE)>0)',
    'VALUE TEXT',
    /guard/,
  ],
  ['generated', ",derived TEXT AS (VALUE || ':derived') VIRTUAL", 'VALUE TEXT', /derived/],
  ['outgoing-FK', ',external_key TEXT REFERENCES parent(ID)', 'VALUE TEXT', /records#0/],
  ['UNIQUE', ',extension TEXT UNIQUE', 'VALUE TEXT', /sqlite_autoindex_records/],
  ['collation', '', 'VALUE TEXT COLLATE NOCASE', /COLLATE/],
] as const;
for (const [kind, extra, value, named] of clauses)
  for (const [change, mutate] of Object.entries(changes))
    test(`D7 ${kind}/${change}: keep or refuse by actual column dependencies`, () => {
      const f = fixture(extra, value);
      try {
        mutate(f.table);
        const before = f.snapshot();
        const plan = f.inspect();
        const errors = plan.flatMap((entry) => entry.errors).join('\n');
        const refused =
          ['CHECK', 'generated', 'collation'].includes(kind) &&
          ['rename', 'remove', 'retype'].includes(change);
        expect(f.snapshot()).toEqual(before);
        if (refused) {
          expect(errors).toMatch(named);
          expect(errors).toContain('変更:');
          expect(errors).toContain('VALUE');
          expect(() => f.apply()).toThrow(/保持できません/);
          expect(f.snapshot()).toEqual(before);
        } else {
          expect(errors).toBe('');
          f.apply();
          expect(f.db.prepare('SELECT ID FROM records').get()!.ID).toBe('a');
        }
      } finally {
        f.db.close();
      }
    });

test('D7 incoming FK is introspected, named and refused even when its target columns are unchanged', () => {
  const f = fixture();
  try {
    f.db.exec(
      "CREATE TABLE incoming(id TEXT REFERENCES records(ID)); INSERT INTO incoming VALUES('a')",
    );
    f.table.fields[1]!.nullable = false;
    const before = f.snapshot();
    expect(f.inspect()[0]!.errors.join()).toMatch(/被参照外部キー incoming#0/);
    expect(() => f.apply()).toThrow(/incoming#0/);
    expect(f.snapshot()).toEqual(before);
    expect(f.db.prepare('SELECT * FROM incoming').all()).toEqual([{ id: 'a' }]);
  } finally {
    f.db.close();
  }
});

test('D7 auto-increment and generated columns without GENERATED keyword come from SQLite, not textual reference guesses', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(
      'CREATE TABLE auto(ID INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT AS (ID + 1));' +
        'CREATE TABLE quoted("CHECK" TEXT,"COLLATE" TEXT, v TEXT DEFAULT \'CHECK COLLATE AUTOINCREMENT\')',
    );
    expect(unmanagedTableClauses(db, 'auto').join()).toMatch(/生成列 auto.v/);
    expect(unmanagedTableClauses(db, 'auto').join()).toMatch(/AUTOINCREMENT/);
    expect(unmanagedTableClauses(db, 'quoted')).toEqual([]);
  } finally {
    db.close();
  }
});

test.each(['add', 'widen', 'index', 'rename-table', 'remove-table'])(
  'D7 %s keeps unmanaged constraints and objects without rebuilding the physical table',
  (kind) => {
    const f = fixture(
      ",extension TEXT CONSTRAINT guard CHECK(VALUE IS NULL OR VALUE!='bad')" +
        ",derived TEXT AS (VALUE || ':derived') VIRTUAL,external_key TEXT REFERENCES parent(ID)",
    );
    try {
      f.db.exec(
        'CREATE INDEX outside ON records(VALUE COLLATE NOCASE);' +
          'CREATE VIEW external_view AS SELECT ID,VALUE,derived FROM records;' +
          'CREATE TABLE audit(value TEXT); CREATE TRIGGER external_trigger AFTER UPDATE OF VALUE ON records' +
          ' BEGIN INSERT INTO audit VALUES(NEW.VALUE); END',
      );
      const objects = f.db
        .prepare(
          "SELECT * FROM sqlite_schema WHERE name IN ('outside','external_view','external_trigger') ORDER BY name",
        )
        .all();
      const rows = f.db.prepare('SELECT rowid,* FROM records').all();
      if (kind === 'add') f.table.fields.push(newField('ADDED', 'Added'));
      if (kind === 'widen') f.table.fields[1]!.size += 10;
      if (kind === 'index') f.table.keys.push({ type: 'XK', fields: ['VALUE'] });
      if (kind === 'rename-table') {
        f.table.id = 'NEXT';
        f.table.attributes.WebRenameFrom = 'LOGICAL';
      }
      if (kind === 'remove-table') f.document.tables = [];
      const plan = f.inspect();
      expect(plan.flatMap((entry) => entry.errors)).toEqual([]);
      if (kind !== 'remove-table') expect(plan[0]!.differences.join()).toContain('保持');
      f.apply();
      expect(
        f.db
          .prepare(
            "SELECT * FROM sqlite_schema WHERE name IN ('outside','external_view','external_trigger') ORDER BY name",
          )
          .all(),
      ).toEqual(objects);
      expect(
        f.db
          .prepare('SELECT rowid,ID,VALUE,UPDCOUNTER,extension,derived,external_key FROM records')
          .all(),
      ).toEqual(rows);
      expect(() => f.db.exec("UPDATE records SET VALUE='bad'")).toThrow(/CHECK/);
      expect(() => f.db.exec("UPDATE records SET external_key='missing'")).toThrow(/FOREIGN KEY/);
      f.db.exec("UPDATE records SET VALUE='after'");
      expect(f.db.prepare('SELECT * FROM external_view').all()).toEqual([
        { ID: 'a', VALUE: 'after', derived: 'after:derived' },
      ]);
      expect(f.db.prepare('SELECT * FROM audit').all()).toEqual([{ value: 'after' }]);
    } finally {
      f.db.close();
    }
  },
);

test('D7 compatible rebuild preserves exact index/trigger/view SQL, sparse rowids and behavior, including expression/partial indexes', () => {
  const f = fixture();
  try {
    f.db.exec(
      'CREATE TABLE audit(value TEXT);' +
        'CREATE INDEX external_index ON records(VALUE COLLATE NOCASE DESC);' +
        'CREATE INDEX expression_index ON records(length(VALUE)) WHERE VALUE IS NOT NULL;' +
        'CREATE VIEW external_view AS SELECT ID,VALUE,length(VALUE) AS size FROM records;' +
        'CREATE VIEW nested_view AS SELECT * FROM external_view;' +
        'CREATE TRIGGER external_trigger AFTER UPDATE OF VALUE ON records BEGIN INSERT INTO audit VALUES(NEW.VALUE); END',
    );
    const retained = () =>
      f.db
        .prepare(
          "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name IN ('external_index','expression_index','external_view','nested_view','external_trigger') ORDER BY name",
        )
        .all();
    const original = retained();
    const behavior = () => {
      f.db.exec('SAVEPOINT behavior');
      try {
        f.db.exec("UPDATE records SET VALUE='after'");
        return {
          view: f.db.prepare('SELECT * FROM nested_view').all(),
          audit: f.db.prepare('SELECT * FROM audit').all(),
          matches: f.db
            .prepare(
              "SELECT ID FROM records INDEXED BY external_index WHERE VALUE COLLATE NOCASE='AFTER'",
            )
            .all(),
          expressions: f.db
            .prepare(
              'SELECT ID FROM records INDEXED BY expression_index WHERE length(VALUE)=5 AND VALUE IS NOT NULL',
            )
            .all(),
        };
      } finally {
        f.db.exec('ROLLBACK TO behavior; RELEASE behavior');
      }
    };
    const before = f.snapshot();
    const previousBehavior = behavior();
    f.table.fields[1]!.attributes.WebDefault = '1';
    const plan = f.inspect();
    expect(plan[0]!.errors).toEqual([]);
    expect(plan[0]!.differences.join()).toMatch(/保持.*view nested_view/);
    expect(f.snapshot()).toEqual(before);
    expect(f.db.prepare('PRAGMA legacy_alter_table').get()!.legacy_alter_table).toBe(0);
    f.apply();
    expect(retained()).toEqual(original);
    expect(behavior()).toEqual(previousBehavior);
    expect(f.db.prepare('SELECT rowid,ID,VALUE FROM records').all()).toEqual([
      { rowid: 31, ID: 'a', VALUE: '1' },
    ]);
    expect(f.db.prepare('PRAGMA legacy_alter_table').get()!.legacy_alter_table).toBe(0);
  } finally {
    f.db.close();
  }
});

test.each(
  ['index', 'expression-index', 'view', 'nested-view', 'trigger', 'quoted-view'].flatMap((kind) =>
    ['rename', 'remove', 'retype'].map((change) => [kind, change]),
  ),
)('D7 %s/%s column dependency cannot disappear or turn into a string', (kind, change) => {
  const f = fixture();
  try {
    const sql: Record<string, string> = {
      index: 'CREATE INDEX dependent ON records(VALUE)',
      'expression-index':
        'CREATE INDEX dependent ON records(length(VALUE)) WHERE VALUE IS NOT NULL',
      view: 'CREATE VIEW dependent AS SELECT VALUE FROM records',
      'nested-view':
        'CREATE VIEW upstream AS SELECT VALUE FROM records; CREATE VIEW dependent AS SELECT * FROM upstream',
      trigger:
        'CREATE TABLE audit(v TEXT); CREATE TRIGGER dependent AFTER UPDATE ON records BEGIN INSERT INTO audit VALUES(NEW.VALUE); END',
      'quoted-view': 'CREATE VIEW dependent AS SELECT "VALUE" FROM records',
    };
    f.db.exec(sql[kind]!);
    changes[change!]!(f.table);
    const before = f.snapshot();
    const errors = f
      .inspect()
      .flatMap((entry) => entry.errors)
      .join('\n');
    expect(errors).toMatch(/dependent|upstream/);
    expect(errors).toContain('変更:');
    expect(errors).toMatch(
      change === 'rename'
        ? /VALUE.*RENAMED/
        : change === 'retype'
          ? /型変更.*VALUE/
          : /項目除去.*VALUE/,
    );
    expect(f.snapshot()).toEqual(before);
    expect(() => f.apply()).toThrow();
    expect(f.snapshot()).toEqual(before);
    expect(f.db.prepare('PRAGMA legacy_alter_table').get()!.legacy_alter_table).toBe(0);
  } finally {
    f.db.close();
  }
});

test('D7 unrelated type rebuild keeps expression index/view/trigger SQL and behavior without rewriting expressions', () => {
  const f = fixture();
  try {
    f.db.exec("ALTER TABLE records ADD COLUMN OTHER TEXT; UPDATE records SET OTHER='7'");
    f.table.fields.push(newField('OTHER', 'Other'));
    f.db.prepare('UPDATE xtea_table_bindings SET definition=?').run(JSON.stringify(f.table));
    f.db.exec(
      'CREATE INDEX expr ON records(length(VALUE)) WHERE VALUE IS NOT NULL;' +
        'CREATE VIEW derived AS SELECT ID,VALUE*2 AS doubled FROM records;' +
        "CREATE TABLE audit(v TEXT); CREATE TRIGGER audit AFTER UPDATE ON records BEGIN INSERT INTO audit VALUES(NEW.VALUE || '!'); END",
    );
    const sql = () =>
      f.db
        .prepare(
          "SELECT type,name,sql FROM sqlite_schema WHERE name IN ('expr','derived','audit') ORDER BY type,name",
        )
        .all();
    const originalSQL = sql();
    const behavior = () => {
      f.db.exec('SAVEPOINT effects');
      try {
        f.db.exec('UPDATE records SET VALUE=2');
        return [
          f.db.prepare('SELECT * FROM derived').all(),
          f.db.prepare('SELECT * FROM audit').all(),
          f.db
            .prepare(
              'SELECT ID FROM records INDEXED BY expr WHERE length(VALUE)=1 AND VALUE IS NOT NULL',
            )
            .all(),
        ];
      } finally {
        f.db.exec('ROLLBACK TO effects; RELEASE effects');
      }
    };
    const before = behavior();
    f.table.fields[2]!.type = 'INTEGER';
    f.table.fields[2]!.size = 10;
    expect(f.inspect()[0]!.errors).toEqual([]);
    f.apply();
    expect(sql()).toEqual(originalSQL);
    expect(behavior()).toEqual(before);
    expect(f.db.prepare('SELECT rowid,VALUE,OTHER FROM records').all()).toEqual([
      { rowid: 31, VALUE: '1', OTHER: 7 },
    ]);
  } finally {
    f.db.close();
  }
});

test.each([
  ['partial predicate', 'CREATE INDEX dependent ON records(ID) WHERE CAST(VALUE AS INTEGER)>0'],
  [
    'index expression',
    'CREATE INDEX dependent ON records(CASE WHEN VALUE IS NULL THEN 0 ELSE length(VALUE) END)',
  ],
  [
    'trigger header',
    'CREATE TRIGGER dependent AFTER UPDATE OF "value" ON records BEGIN SELECT 1; END',
  ],
  [
    'trigger write',
    "CREATE TABLE source(v TEXT); CREATE TRIGGER dependent AFTER INSERT ON source BEGIN UPDATE records SET VALUE='2'; END",
  ],
  [
    'trigger insert/default',
    "CREATE TABLE source(v TEXT); CREATE TRIGGER dependent AFTER INSERT ON source BEGIN INSERT INTO records(ID) VALUES('new'); END",
  ],
])('D7 %s is a resolved dependency even without a SELECT of that column', (_kind, sql) => {
  const f = fixture();
  try {
    f.db.exec(sql);
    changes.retype!(f.table);
    const before = f.snapshot();
    const errors = f.inspect()[0]!.errors.join();
    expect(errors).toContain('dependent');
    expect(errors).toContain('型変更: VALUE');
    expect(f.snapshot()).toEqual(before);
    expect(() => f.apply()).toThrow(/dependent/);
    expect(f.snapshot()).toEqual(before);
  } finally {
    f.db.close();
  }
});

test('nested view refusals follow resolved relations even when projected column aliases differ', () => {
  const f = fixture();
  try {
    f.db.exec(
      'CREATE VIEW upstream AS SELECT VALUE AS renamed FROM records; CREATE VIEW dependent AS SELECT renamed AS result FROM upstream; CREATE VIEW third AS SELECT result FROM dependent',
    );
    changes.retype!(f.table);
    const before = f.snapshot();
    const errors = f.inspect()[0]!.errors.join();
    for (const name of ['upstream', 'dependent', 'third'])
      expect(errors).toContain('view ' + name + ': 参照列を保持できません。変更: 型変更: VALUE');
    expect(() => f.apply()).toThrow(/dependent/);
    expect(f.snapshot()).toEqual(before);
  } finally {
    f.db.close();
  }
});

test.each(['keep', 'refuse'])(
  'RV02 index multi-character operators/BLOB literals keep original source adjacency: %s',
  (mode) => {
    const f = fixture();
    try {
      f.db.exec(
        "CREATE INDEX /* header */ dependent ON records((VALUE || '!')) WHERE VALUE != 'excluded' AND VALUE <= 'z' AND CAST(VALUE AS BLOB) >= X'00'",
      );
      const sql = String(
        f.db.prepare("SELECT sql FROM sqlite_master WHERE name='dependent'").get()!.sql,
      );
      const behavior = () =>
        f.db
          .prepare(
            "SELECT ID FROM records INDEXED BY dependent WHERE VALUE || '!'='1!' AND VALUE != 'excluded' AND VALUE <= 'z' AND CAST(VALUE AS BLOB) >= X'00'",
          )
          .all();
      const previous = behavior();
      const before = f.snapshot();
      if (mode === 'keep') f.table.fields[0]!.attributes.WebDefault = 'next';
      else changes.retype!(f.table);
      const errors = f.inspect()[0]!.errors.join();
      expect(f.snapshot()).toEqual(before);
      if (mode === 'refuse') {
        expect(errors).toContain('index dependent: 参照列を保持できません。変更: 型変更: VALUE');
        expect(() => f.apply()).toThrow(/dependent/);
        expect(f.snapshot()).toEqual(before);
      } else {
        expect(errors).toBe('');
        f.apply();
        expect(
          f.db.prepare("SELECT sql FROM sqlite_master WHERE name='dependent'").get()!.sql,
        ).toBe(sql);
        expect(behavior()).toEqual(previous);
      }
    } finally {
      f.db.close();
    }
  },
);

test('D7 index dependency compilation never invokes a function or mutates sqlite_master', () => {
  const f = fixture();
  try {
    let calls = 0;
    f.db.function('opaque', { deterministic: true }, (_value) => {
      calls++;
      return 1;
    });
    f.db.exec('CREATE INDEX dependent ON records(opaque(VALUE))');
    calls = 0;
    const before = f.snapshot();
    expect([...migrationObjects(f.db).dependencies.get('dependent')!]).toContain(
      JSON.stringify(['main', 'records', 'VALUE']),
    );
    expect(calls).toBe(0);
    expect(f.snapshot()).toEqual(before);
  } finally {
    f.db.close();
  }
});

test('D7 SQLite virtual-table format is not silently replaced by an ordinary STRICT table', () => {
  const f = fixture();
  try {
    f.db.exec('DROP TABLE records; CREATE VIRTUAL TABLE records USING fts5(ID,VALUE,UPDCOUNTER)');
    f.db.prepare('INSERT INTO records(ID,VALUE) VALUES(?,?)').run('a', '1');
    f.table.fields[1]!.attributes.WebDefault = 'changed';
    const before = f.snapshot();
    const errors = f.inspect()[0]!.errors.join();
    expect(errors).toContain('通常テーブルではない物理オブジェクト records / virtual');
    expect(errors).toContain('変更:');
    expect(() => f.apply()).toThrow(/records \/ virtual/);
    expect(f.snapshot()).toEqual(before);
    expect(f.db.prepare("SELECT ID FROM records WHERE records MATCH '1'").all()).toEqual([
      { ID: 'a' },
    ]);
  } finally {
    f.db.close();
  }
});

test.each(['opaque', 'ambiguous-source-name'])(
  'D7 %s dependency inspection fails closed with the object and proposed change',
  (kind) => {
    const f = fixture();
    try {
      f.db.exec(
        kind === 'opaque'
          ? 'CREATE VIEW unresolved AS SELECT unknown_function(VALUE) FROM records'
          : 'CREATE VIEW unresolved AS SELECT VALUE FROM records; CREATE TRIGGER unresolved AFTER UPDATE ON records BEGIN SELECT 1; END',
      );
      f.table.fields[1]!.attributes.WebDefault = 'changed';
      const before = f.snapshot();
      const errors = f.inspect()[0]!.errors.join();
      expect(errors).toContain('unresolved');
      expect(errors).toContain('変更:');
      expect(f.snapshot()).toEqual(before);
      expect(() => f.apply()).toThrow(/unresolved/);
      expect(f.snapshot()).toEqual(before);
    } finally {
      f.db.close();
    }
  },
);
