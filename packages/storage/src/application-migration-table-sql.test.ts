import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { newDocument, newField, newTable, type ModelTable } from '@xtea/model';
import { inspectMigration, executeMigration, applicationPlanToken } from './application-migration';
import { retainTableSQL } from './application-migration-table-sql';

const clauses = [
  [
    'column CHECK',
    'VALUE TEXT /* before clause */ CONSTRAINT col_guard CHECK (length("VALUE") > 0)',
    '',
    'col_guard',
  ],
  [
    'table CHECK',
    'VALUE TEXT',
    ", /* table marker */ CONSTRAINT table_guard CHECK ((length(VALUE) > 0) AND VALUE != 'bad,)')",
    'table_guard',
  ],
  [
    'virtual generated',
    'VALUE TEXT',
    ", derived TEXT GENERATED ALWAYS AS (VALUE /* exact definition */ || ',)!') VIRTUAL",
    'derived',
  ],
  [
    'stored generated',
    'VALUE TEXT',
    ", derived TEXT AS (VALUE /* exact definition */ || ',)!') STORED",
    'derived',
  ],
  [
    'outgoing FK',
    'VALUE TEXT CONSTRAINT parent_ref REFERENCES parent(ID) ON UPDATE CASCADE ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED',
    '',
    'parent_ref',
  ],
  [
    'table FK',
    'VALUE TEXT',
    ', CONSTRAINT table_parent FOREIGN KEY (VALUE) REFERENCES parent(ID) ON DELETE RESTRICT',
    'table_parent',
  ],
  [
    'column UNIQUE',
    'VALUE TEXT CONSTRAINT unique_value UNIQUE ON CONFLICT ABORT',
    '',
    'unique_value',
  ],
  [
    'table UNIQUE',
    'VALUE TEXT',
    ', CONSTRAINT unique_value UNIQUE (VALUE COLLATE NOCASE)',
    'unique_value',
  ],
  ['COLLATE', 'VALUE TEXT COLLATE NOCASE', '', 'COLLATE'],
] as const;
function fixture(
  value = 'VALUE TEXT',
  extra = '',
  options?: { strict?: boolean; dqs?: boolean; path?: string },
) {
  const db = new DatabaseSync(options?.path ?? ':memory:', {
    enableDoubleQuotedStringLiterals: options?.dqs ?? false,
  });
  db.exec(
    "PRAGMA foreign_keys=ON; CREATE TABLE parent(ID TEXT PRIMARY KEY); INSERT INTO parent VALUES('a');" +
      'CREATE TABLE records(ID TEXT NOT NULL,' +
      value +
      ',OTHER TEXT,UPDCOUNTER INTEGER NOT NULL DEFAULT 0' +
      extra +
      ',PRIMARY KEY(ID))' +
      (options?.strict === false ? '' : ' STRICT') +
      ';' +
      'CREATE TABLE xtea_table_bindings(document TEXT NOT NULL,table_id TEXT NOT NULL,physical TEXT NOT NULL UNIQUE,definition TEXT NOT NULL,PRIMARY KEY(document,table_id)) STRICT',
  );
  db.prepare('INSERT INTO records(rowid,ID,VALUE,OTHER) VALUES(?,?,?,?)').run(31, 'r', 'a', '7');
  const document = newDocument('runtime', 'RETENTION', 'Retention');
  const table = newTable('DATA', 'Data');
  table.fields = [
    { ...newField('ID', 'ID'), nullable: false },
    newField('VALUE', 'Value'),
    newField('OTHER', 'Other'),
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  document.tables = [table];
  db.prepare('INSERT INTO xtea_table_bindings VALUES(?,?,?,?)').run(
    document.id,
    table.id,
    'records',
    JSON.stringify(table),
  );
  const snapshot = () => ({
    schema: db.prepare('SELECT * FROM sqlite_schema ORDER BY type,name').all(),
    rows: db.prepare('SELECT rowid,* FROM records').all(),
    bindings: db.prepare('SELECT * FROM xtea_table_bindings').all(),
  });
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
  const retainedSQL = () => {
    const previous = JSON.parse(
      String(db.prepare('SELECT definition FROM xtea_table_bindings').get()!.definition),
    ) as ModelTable;
    const layout = retainTableSQL(
      db,
      'records',
      previous,
      previous,
      db.prepare('PRAGMA table_xinfo(records)').all(),
      Object.fromEntries(previous.fields.map((field) => [field.id, field.id])),
      (type) => (type === 'INTEGER' ? 'INTEGER' : 'TEXT'),
    );
    return [...layout.columns.values()]
      .flatMap((column) =>
        column.generated
          ? [column.raw]
          : column.clauses
              .filter((clause) => clause.keep && clause.kind !== 'DEFAULT')
              .map((clause) => clause.raw),
      )
      .concat(
        layout.constraints
          .filter((constraint) => !constraint.managed)
          .map((constraint) => constraint.raw),
      );
  };
  return { db, table, document, snapshot, inspect, apply, retainedSQL };
}

test('D7 unchanged modeled/extension DEFAULT atoms retain exact slices and actual insert behavior', () => {
  const raw = " /* before default */ CONSTRAINT default_name DEFAULT (( /* literal */ 'seed' ))";
  const extra = ", extension BLOB DEFAULT (X'00Ff80')";
  const f = fixture('VALUE TEXT' + raw, extra);
  try {
    const before = f.retainedSQL();
    f.table.fields[2]!.type = 'INTEGER';
    f.table.fields[2]!.size = 10;
    const snapshot = f.snapshot();
    expect(f.inspect()[0]!.errors).toEqual([]);
    expect(f.snapshot()).toEqual(snapshot);
    f.apply();
    expect(f.retainedSQL()).toEqual(before);
    const sql = String(
      f.db.prepare("SELECT sql FROM sqlite_master WHERE name='records'").get()!.sql,
    );
    expect(sql).toContain(raw);
    expect(sql).toContain(extra.slice(1));
    expect(f.inspect()[0]!.action).toBe('reuse');
    expect(f.inspect()[0]!.destructive).toBe(false);
    f.db.exec("INSERT INTO records(ID,OTHER) VALUES('new',8)");
    expect(f.db.prepare("SELECT VALUE,extension FROM records WHERE ID='new'").get()).toEqual({
      VALUE: 'seed',
      extension: new Uint8Array([0, 255, 128]),
    });
  } finally {
    f.db.close();
  }
});

test.each(['rename', 'remove', 'retype'])(
  'D7 unmanaged physical DEFAULT owning column %s refuses, rather than silently losing its SQL',
  (change) => {
    const f = fixture("VALUE TEXT DEFAULT '1'");
    try {
      if (change === 'rename') {
        f.table.fields[1]!.id = 'NEXT';
        f.table.fields[1]!.attributes.WebRenameFrom = 'VALUE';
      } else if (change === 'remove') f.table.fields.splice(1, 1);
      else {
        f.table.fields[1]!.type = 'INTEGER';
        f.table.fields[1]!.size = 10;
      }
      const before = f.snapshot();
      expect(f.inspect()[0]!.errors.join()).toMatch(/DEFAULT records\/VALUE.*変更:/);
      expect(() => f.apply()).toThrow(/DEFAULT records\/VALUE/);
      expect(f.snapshot()).toEqual(before);
    } finally {
      f.db.close();
    }
  },
);

test.each([
  ['(1+2)', 3],
  ['abs(-2)', 2],
  ['CAST(1 AS INTEGER)', 1],
  ['CASE WHEN TRUE THEN 1 ELSE 0 END', 1],
])(
  'RV01 SQLite physical DEFAULT outside native grammar is kept unnormalized: %s',
  (expression, expected) => {
    const f = fixture('VALUE TEXT', ', extension INTEGER DEFAULT (' + expression + ')');
    try {
      f.table.fields[2]!.type = 'INTEGER';
      f.table.fields[2]!.size = 10;
      const before = f.snapshot();
      expect(f.inspect()[0]!.errors).toEqual([]);
      expect(f.snapshot()).toEqual(before);
      f.apply();
      expect(
        String(f.db.prepare("SELECT sql FROM sqlite_master WHERE name='records'").get()!.sql),
      ).toContain('extension INTEGER DEFAULT (' + expression + ')');
      f.db.exec("INSERT INTO records(ID,OTHER) VALUES('new',8)");
      expect(f.db.prepare("SELECT extension FROM records WHERE ID='new'").get()!.extension).toBe(
        expected,
      );
    } finally {
      f.db.close();
    }
  },
);

test('RV01 untouched datetime and custom-function defaults retain SQL and behavior without evaluating while planning/copying', () => {
  const f = fixture('VALUE TEXT', ", stamp TEXT /* exact */ DEFAULT (datetime('now'))");
  try {
    let calls = 0;
    f.db.function('probe_default', () => {
      calls++;
      return 'fresh';
    });
    // SQLite cannot ADD a nonconstant default to a populated table. The test
    // creates it externally while empty, then puts the original row back.
    f.db.exec(
      'DELETE FROM records; ALTER TABLE records ADD COLUMN external TEXT DEFAULT (probe_default());' +
        "INSERT INTO records(ID,VALUE,OTHER) VALUES('r','a','7')",
    );
    calls = 0;
    const raw = "stamp TEXT /* exact */ DEFAULT (datetime('now'))";
    const before = f.snapshot();
    f.table.fields[2]!.type = 'INTEGER';
    f.table.fields[2]!.size = 10;
    expect(f.inspect()[0]!.errors).toEqual([]);
    expect(f.snapshot()).toEqual(before);
    expect(calls).toBe(0);
    f.apply();
    expect(calls).toBe(0);
    expect(
      String(f.db.prepare("SELECT sql FROM sqlite_master WHERE name='records'").get()!.sql),
    ).toContain(raw);
    f.db.exec("INSERT INTO records(ID,OTHER) VALUES('new',8)");
    expect(calls).toBe(1);
    expect(f.db.prepare("SELECT stamp,external FROM records WHERE ID='new'").get()).toMatchObject({
      stamp: expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/),
      external: 'fresh',
    });
  } finally {
    f.db.close();
  }
});

test.each(['rename', 'remove', 'retype'])(
  'RV01 SQLite-only default owning column %s refuses before mutation',
  (change) => {
    const f = fixture("VALUE TEXT DEFAULT (datetime('now'))");
    try {
      if (change === 'rename') {
        f.table.fields[1]!.id = 'NEXT';
        f.table.fields[1]!.attributes.WebRenameFrom = 'VALUE';
      } else if (change === 'remove') f.table.fields.splice(1, 1);
      else {
        f.table.fields[1]!.type = 'INTEGER';
        f.table.fields[1]!.size = 10;
      }
      const before = f.snapshot();
      expect(f.inspect()[0]!.errors.join()).toContain('DEFAULT records/VALUE');
      expect(() => f.apply()).toThrow(/DEFAULT records\/VALUE/);
      expect(f.snapshot()).toEqual(before);
    } finally {
      f.db.close();
    }
  },
);

for (const [kind, column, extra, name] of clauses) {
  test(`D7 retain ${kind} across unrelated-column type rebuild: exact sqlite_schema slices and behavior`, () => {
    const f = fixture(column, extra);
    try {
      const originalSQL = f.retainedSQL();
      const schemaBefore = String(
        f.db.prepare("SELECT sql FROM sqlite_schema WHERE name='records'").get()!.sql,
      );
      f.table.fields[2]!.type = 'INTEGER';
      f.table.fields[2]!.size = 10;
      const before = f.snapshot();
      const plan = f.inspect();
      expect(plan[0]!.errors).toEqual([]);
      expect(plan[0]!.differences.join()).toContain(name);
      expect(f.snapshot()).toEqual(before);
      f.apply();
      expect(f.retainedSQL()).toEqual(originalSQL);
      const schemaAfter = String(
        f.db.prepare("SELECT sql FROM sqlite_schema WHERE name='records'").get()!.sql,
      );
      for (const raw of originalSQL) {
        expect(schemaBefore).toContain(raw);
        expect(schemaAfter).toContain(raw);
      }
      expect(f.db.prepare('SELECT rowid,ID,VALUE,OTHER FROM records').all()).toEqual([
        { rowid: 31, ID: 'r', VALUE: 'a', OTHER: 7 },
      ]);
      if (kind.includes('CHECK'))
        expect(() => f.db.exec("INSERT INTO records(ID,VALUE) VALUES('bad','')")).toThrow(/CHECK/);
      if (kind.includes('generated')) {
        expect(f.db.prepare('SELECT derived FROM records').get()!.derived).toBe('a,)!');
        f.db.exec("UPDATE records SET VALUE='updated'");
        expect(f.db.prepare('SELECT derived FROM records').get()!.derived).toBe('updated,)!');
        expect(() => f.db.exec("UPDATE records SET derived='overwrite'")).toThrow(/generated/);
      }
      if (kind.includes('FK'))
        expect(() => f.db.exec("INSERT INTO records(ID,VALUE) VALUES('missing','absent')")).toThrow(
          /FOREIGN KEY/,
        );
      if (kind.includes('UNIQUE'))
        expect(() =>
          f.db
            .prepare("INSERT INTO records(ID,VALUE) VALUES('dup',?)")
            .run(kind === 'table UNIQUE' ? 'A' : 'a'),
        ).toThrow(/UNIQUE/);
      if (kind === 'COLLATE')
        expect(f.db.prepare("SELECT ID FROM records WHERE VALUE='A'").all()).toEqual([{ ID: 'r' }]);
    } finally {
      f.db.close();
    }
  });

  for (const change of ['rename', 'drop', 'retype'])
    test(`D7 ${kind} refuses ${change} of a referenced column by clause and change`, () => {
      const f = fixture(column, extra);
      try {
        const field = f.table.fields[1]!;
        if (change === 'rename') {
          field.id = 'NEXT';
          field.attributes.WebRenameFrom = 'VALUE';
        }
        if (change === 'drop') f.table.fields.splice(1, 1);
        if (change === 'retype') {
          field.type = 'INTEGER';
          field.size = 10;
        }
        const before = f.snapshot();
        const errors = f.inspect()[0]!.errors.join();
        expect(errors).toContain(name);
        expect(errors).toContain('変更:');
        expect(errors).toContain('VALUE');
        expect(() => f.apply()).toThrow();
        expect(f.snapshot()).toEqual(before);
      } finally {
        f.db.close();
      }
    });

  for (const change of ['null', 'default', 'key', 'counter'])
    test(`D7 ${kind} survives ${change} change without dropping/renaming/retyping its referenced columns`, () => {
      const f = fixture(column, extra);
      try {
        const original = f.retainedSQL();
        if (change === 'null') f.table.fields[1]!.nullable = false;
        if (change === 'default') f.table.fields[1]!.attributes.WebDefault = 'a';
        if (change === 'key') f.table.keys[0]!.fields = ['VALUE', 'ID'];
        if (change === 'counter') f.table.attributes.UpdateCounter = 'NEXT_COUNTER';
        expect(f.inspect()[0]!.errors).toEqual([]);
        f.apply();
        expect(f.retainedSQL()).toEqual(original);
      } finally {
        f.db.close();
      }
    });
}

test('D7 a column CHECK owns its column even when its expression refers only to another column', () => {
  const f = fixture('VALUE TEXT CONSTRAINT owner_guard CHECK(length(OTHER)>0)');
  try {
    f.table.fields[1]!.type = 'INTEGER';
    f.table.fields[1]!.size = 10;
    expect(f.inspect()[0]!.errors.join()).toMatch(/owner_guard.*VALUE/);
  } finally {
    f.db.close();
  }
});

test.each(['CHECK', 'FK'])(
  'D7 kept %s rejects a deliberately violating source row and rolls back the whole copy',
  (kind) => {
    const f = fixture(
      kind === 'CHECK'
        ? 'VALUE TEXT CONSTRAINT valid_value CHECK(length(VALUE)>0)'
        : 'VALUE TEXT CONSTRAINT parent_ref REFERENCES parent(ID)',
    );
    try {
      if (kind === 'CHECK')
        f.db.exec(
          "PRAGMA ignore_check_constraints=ON; UPDATE records SET VALUE=''; PRAGMA ignore_check_constraints=OFF",
        );
      else
        f.db.exec(
          "PRAGMA foreign_keys=OFF; UPDATE records SET VALUE='missing'; PRAGMA foreign_keys=ON",
        );
      f.table.fields[2]!.type = 'INTEGER';
      f.table.fields[2]!.size = 10;
      const before = f.snapshot();
      expect(f.inspect()[0]!.errors.join()).toMatch(/CHECK|FOREIGN KEY/);
      expect(f.snapshot()).toEqual(before);
      expect(() => f.apply()).toThrow(/CHECK|FOREIGN KEY/);
      expect(f.snapshot()).toEqual(before);
    } finally {
      f.db.close();
    }
  },
);

test.each([
  [
    'quoted identifier',
    'VALUE TEXT CONSTRAINT uncertain CHECK("missing" IS NOT NULL)',
    { dqs: true },
  ],
  [
    'unknown type header',
    'VALUE FUTURE_TYPE CONSTRAINT uncertain CHECK(length(VALUE)>0)',
    { strict: false },
  ],
] as const)(
  'D7 %s is refused when the parse/dependency proof is uncertain',
  (_kind, definition, options) => {
    const f = fixture(definition, '', options);
    try {
      f.table.fields[2]!.type = 'INTEGER';
      f.table.fields[2]!.size = 10;
      const before = f.snapshot();
      const errors = f.inspect()[0]!.errors.join();
      expect(errors).toMatch(/未対応|確定できません/);
      expect(errors).toContain('変更:');
      expect(() => f.apply()).toThrow();
      expect(f.snapshot()).toEqual(before);
    } finally {
      f.db.close();
    }
  },
);

test('D7 quoted Unicode owning columns and literal punctuation are preserved rather than guessed as references', () => {
  const f = fixture(
    'VALUE TEXT',
    ', "値" TEXT CONSTRAINT unicode_guard CHECK("値" IS NULL OR "値" NOT IN (\'bad\',\'CHECK), GENERATED, VALUE\'))',
  );
  try {
    const original = f.retainedSQL();
    f.table.fields[2]!.type = 'INTEGER';
    f.table.fields[2]!.size = 10;
    expect(f.inspect()[0]!.errors).toEqual([]);
    f.apply();
    expect(f.retainedSQL()).toEqual(original);
    expect(() => f.db.exec('UPDATE records SET "値"=\'bad\'')).toThrow(/CHECK/);
  } finally {
    f.db.close();
  }
});

test('D7 retained AUTOINCREMENT keeps a deleted high-water mark and binds it into stale-plan inspection', () => {
  const f = fixture();
  try {
    f.db.exec(
      'DROP TABLE records; CREATE TABLE records(ID INTEGER PRIMARY KEY AUTOINCREMENT,VALUE TEXT,OTHER TEXT,UPDCOUNTER INTEGER NOT NULL DEFAULT 0) STRICT;' +
        "INSERT INTO records(ID,VALUE,OTHER) VALUES(100,'old','7'); DELETE FROM records; INSERT INTO records(ID,VALUE,OTHER) VALUES(1,'a','7')",
    );
    f.table.fields[0]!.type = 'INTEGER';
    f.table.fields[0]!.size = 10;
    f.db.prepare('UPDATE xtea_table_bindings SET definition=?').run(JSON.stringify(f.table));
    const token = applicationPlanToken(f.db, 1, f.document.id);
    f.db.exec("UPDATE sqlite_sequence SET seq=120 WHERE name='records'");
    expect(applicationPlanToken(f.db, 1, f.document.id)).not.toBe(token);
    f.table.fields[2]!.type = 'INTEGER';
    f.table.fields[2]!.size = 10;
    const original = f.retainedSQL();
    expect(f.inspect()[0]!.errors).toEqual([]);
    f.apply();
    expect(f.retainedSQL()).toEqual(original);
    f.db.exec("INSERT INTO records(VALUE,OTHER) VALUES('next',8)");
    expect(f.db.prepare("SELECT ID FROM records WHERE VALUE='next'").get()!.ID).toBe(121);
  } finally {
    f.db.close();
  }
});

test.each(['table', 'column'])(
  'D7 modeled %s PK changes preserve a physical constraint name without blanket-refusing key edits',
  (kind) => {
    const f = fixture();
    try {
      f.db.exec(
        'DROP TABLE records; CREATE TABLE records(' +
          (kind === 'column'
            ? 'ID TEXT CONSTRAINT "stable key" PRIMARY KEY,'
            : 'ID TEXT NOT NULL,') +
          'VALUE TEXT,OTHER TEXT,UPDCOUNTER INTEGER NOT NULL DEFAULT 0' +
          (kind === 'table' ? ', CONSTRAINT "stable key" PRIMARY KEY(ID)' : '') +
          ') STRICT;' +
          "INSERT INTO records(rowid,ID,VALUE,OTHER) VALUES(31,'r','a','7')",
      );
      f.table.keys[0]!.fields = ['VALUE', 'ID'];
      expect(f.inspect()[0]!.errors).toEqual([]);
      f.apply();
      expect(
        f.db.prepare("SELECT sql FROM sqlite_schema WHERE name='records'").get()!.sql,
      ).toContain('CONSTRAINT "stable key" PRIMARY KEY ("VALUE","ID")');
      expect(f.db.prepare('SELECT rowid,ID,VALUE FROM records').all()).toEqual([
        { rowid: 31, ID: 'r', VALUE: 'a' },
      ]);
    } finally {
      f.db.close();
    }
  },
);

test('D7 dependency extraction prepares but never evaluates expressions, and an unavailable function fails closed by clause', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-clause-functions-'));
  const file = join(root, 'data.sqlite3');
  const f = fixture('VALUE TEXT', '', { path: file });
  let clone: DatabaseSync | undefined;
  try {
    let calls = 0;
    f.db.function('custom_check', { deterministic: true, varargs: true }, () => {
      calls++;
      return 1;
    });
    f.db.exec(
      'ALTER TABLE records ADD COLUMN marker TEXT CONSTRAINT opaque CHECK(custom_check(VALUE)=1)',
    );
    const before = calls;
    f.retainedSQL();
    expect(calls).toBe(before);
    clone = new DatabaseSync(file); // Same SQLite pages, deliberately no registered functions.
    f.table.fields[2]!.type = 'INTEGER';
    f.table.fields[2]!.size = 10;
    const errors = inspectMigration(clone, f.document, () => '')[0]!.errors.join();
    expect(errors).toContain('opaque');
    expect(errors).toContain('custom_check');
    expect(errors).toContain('変更:');
  } finally {
    clone?.close();
    f.db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('D7 interleaved generated columns retain physical order and positional SELECT-star trigger/view behavior', () => {
  const f = fixture();
  try {
    f.db.exec(
      "DROP TABLE records; CREATE TABLE records(ID TEXT NOT NULL, derived TEXT AS (VALUE || '!') VIRTUAL,VALUE TEXT,OTHER TEXT,UPDCOUNTER INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(ID)) STRICT;" +
        "INSERT INTO records(rowid,ID,VALUE,OTHER) VALUES(31,'r','a','7');" +
        'CREATE VIEW positional AS SELECT * FROM records; CREATE TABLE mirror AS SELECT * FROM records WHERE 0;' +
        'CREATE TRIGGER positional_copy AFTER UPDATE ON records BEGIN INSERT INTO mirror SELECT * FROM records; END',
    );
    const order = () =>
      f.db
        .prepare('PRAGMA table_xinfo(records)')
        .all()
        .map((column) => column.name);
    const before = order();
    const original = f.retainedSQL();
    // A type change is now a named refusal for SELECT-star dependencies. A
    // required-column rebuild still exercises the physical-order invariant.
    f.table.fields[2]!.nullable = false;
    expect(f.inspect()[0]!.errors).toEqual([]);
    f.apply();
    expect(order()).toEqual(before);
    expect(f.retainedSQL()).toEqual(original);
    f.db.exec("UPDATE records SET VALUE='after'");
    expect(f.db.prepare('SELECT ID,derived,VALUE,OTHER FROM mirror').all()).toEqual([
      { ID: 'r', derived: 'after!', VALUE: 'after', OTHER: '7' },
    ]);
    expect(f.db.prepare('SELECT derived,VALUE,OTHER FROM positional').all()).toEqual([
      { derived: 'after!', VALUE: 'after', OTHER: '7' },
    ]);
  } finally {
    f.db.close();
  }
});

test.each(['stage', 'archive'])(
  'RV-O02-1104A-01 %s copy verifies row count even when SQLite raises no conflict error',
  (phase) => {
    const f = fixture();
    f.db.prepare('INSERT INTO records(ID,VALUE,OTHER) VALUES(?,?,?)').run('s', 'b', '8');
    const exec = f.db.exec.bind(f.db);
    // Real SQLite failure stimuli, injected only into the test connection. A
    // RAISE(IGNORE) trigger can suppress INSERT OR ABORT without an exception.
    const spy = vi.spyOn(f.db, 'exec').mockImplementation((sql) => {
      exec(sql);
      const created = /^CREATE TABLE "(xtea_(stage|archive)_[^"]+)"/.exec(sql);
      if (created?.[2] !== phase) return;
      const name = '"' + created[1] + '"';
      if (phase === 'stage')
        exec(
          'CREATE TRIGGER discard_copy BEFORE INSERT ON ' +
            name +
            " WHEN NEW.ID='s' BEGIN SELECT RAISE(IGNORE); END",
        );
      else exec('DELETE FROM ' + name + ' WHERE rowid=(SELECT MIN(rowid) FROM ' + name + ')');
    });
    try {
      f.table.fields[2]!.type = 'INTEGER';
      f.table.fields[2]!.size = 10;
      const before = f.snapshot();
      expect(f.inspect()[0]!.errors.join()).toMatch(/コピー行数が一致しません.*元 2 \/ コピー 1/);
      expect(f.snapshot()).toEqual(before);
      expect(() => f.apply()).toThrow(/コピー行数が一致しません/);
      expect(f.snapshot()).toEqual(before);
    } finally {
      spy.mockRestore();
      f.db.close();
    }
  },
);

test('D7 generated column chains keep every exact definition and reject a transitive source retype', () => {
  const f = fixture(
    'VALUE TEXT',
    ", first_gen TEXT AS (VALUE || '1') VIRTUAL, second_gen TEXT AS (first_gen || '2') STORED",
  );
  try {
    const original = f.retainedSQL();
    f.table.fields[2]!.type = 'INTEGER';
    f.table.fields[2]!.size = 10;
    expect(f.inspect()[0]!.errors).toEqual([]);
    f.apply();
    expect(f.retainedSQL()).toEqual(original);
    expect(f.db.prepare('SELECT second_gen FROM records').get()!.second_gen).toBe('a12');
    f.table.fields[1]!.type = 'INTEGER';
    expect(f.inspect()[0]!.errors.join()).toContain('first_gen');
  } finally {
    f.db.close();
  }
});
