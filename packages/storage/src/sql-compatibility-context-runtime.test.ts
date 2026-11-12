import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  newDocument,
  newField,
  newTable,
  parseCreateTable,
  type SqlCompatibilityContext,
} from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { openDatabase, closeDatabase } from './sqlite';
import { readSqlContext, writeSqlContext } from './sql-compatibility-context';
import { inspectMigration, executeMigration } from './application-migration';
import { compileFixedWhere } from './application-fixed-where';
import { runBoundedOperatorRead } from './application-operator-isolate';
import { __sqliteHelperTest as helper } from './sqlite-helper';
const context: SqlCompatibilityContext = {
  version: 1,
  connectionUser: 'DB_OWNER',
  currentSchema: 'BUSINESS',
  sqlAuthorization: true,
  currentRole: 'Sales "lead"',
  territory: null,
  formatProfile: null,
};
const registers = [
  'USER',
  'CURRENT_USER',
  'SESSION_USER',
  'CURRENT SCHEMA',
  'CURRENT SQLID',
  'CURRENT_ROLE',
] as const;
const expected = ['DB_OWNER', 'DB_OWNER', 'DB_OWNER', 'BUSINESS', 'BUSINESS', '"Sales ""lead"""'];
for (const kind of ['authored', 'sql', 'native'] as const)
  test.each(registers)(
    kind + ' DEFAULT %s is dynamic through apply, add-copy, reopen and context change',
    (register) => {
      const root = mkdtempSync(join(tmpdir(), 'xtea-register-'));
      const path = join(root, 'data.sqlite3');
      let db = openDatabase(path);
      const document = newDocument('runtime', 'CONTEXT', 'SQL context');
      const table = newTable('ROWS', 'Rows');
      const base = { ...newField('ID', 'ID'), type: 'INTEGER', size: 10, nullable: false };
      table.fields = [base];
      table.keys = [{ type: 'PK', fields: ['ID'] }];
      document.tables = [table];
      db.exec(
        'CREATE TABLE xtea_table_bindings(document TEXT NOT NULL,table_id TEXT NOT NULL,physical TEXT NOT NULL UNIQUE,definition TEXT NOT NULL,PRIMARY KEY(document,table_id)) STRICT',
      );
      try {
        executeMigration(db, document, 1, () => '');
        const physical = String(
          db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
        );
        db.exec('INSERT INTO "' + physical + '"(ID) VALUES(1)');
        const value = {
          ...newField('V', 'Value'),
          type: 'VARCHAR',
          size: 128,
          attributes: { Default: register },
        };
        table.fields.push(value);
        if (kind === 'sql')
          document.tables = [
            parseCreateTable(
              'CREATE TABLE ROWS(ID INTEGER PRIMARY KEY,V VARCHAR(128) DEFAULT ' + register + ')',
            ).table,
          ];
        if (kind === 'native') {
          const xml =
            '<System Name="Context"><Table ID="ROWS" Name="Rows"><Field ID="ID" Name="ID" Type="INTEGER" Size="10" Nullable="F"/><Field ID="V" Name="Value" Type="VARCHAR" Size="128" Default="' +
            register +
            '"/><Key Type="PK" Fields="ID"/></Table></System>';
          const imported = importLegacyFiles({
            name: 'Native context',
            files: [{ name: 'context.xeaf', base64: Buffer.from(xml).toString('base64') }],
          });
          document.tables = applicationFromLegacy(
            imported.bundle,
            Object.fromEntries(imported.sources.map((source) => [source.document.id, source.tree])),
          ).documents.find((doc) => doc.kind === 'runtime')!.tables;
        }
        expect(
          inspectMigration(db, document, () => '')
            .flatMap((change) => change.errors)
            .join(),
        ).toContain('D15');
        expect(() => executeMigration(db, document, 2, () => '')).toThrow('D15');
        expect(db.prepare('SELECT * FROM "' + physical + '"').all()).toEqual([
          { ID: 1, UPDCOUNTER: 0 },
        ]);
        writeSqlContext(db, 0, context);
        expect(inspectMigration(db, document, () => '').flatMap((change) => change.errors)).toEqual(
          [],
        );
        executeMigration(db, document, 2, () => '');
        expect(db.prepare('SELECT V FROM "' + physical + '"').get()?.V).toBe(
          expected[registers.indexOf(register)],
        );
        const ddl = String(
          db.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(physical)?.sql,
        );
        expect(ddl).toContain('xtea_sql_register');
        expect(ddl).not.toContain('DB_OWNER');
        closeDatabase(db);
        db = openDatabase(path);
        writeSqlContext(db, 1, {
          ...context,
          connectionUser: 'NEXT_USER',
          currentSchema: 'NEXT_SCHEMA',
          currentRole: null,
        });
        db.exec('INSERT INTO "' + physical + '"(ID) VALUES(2)');
        const next =
          register === 'CURRENT_ROLE'
            ? null
            : register.startsWith('CURRENT S')
              ? 'NEXT_SCHEMA'
              : 'NEXT_USER';
        expect(db.prepare('SELECT V FROM "' + physical + '" WHERE ID=2').get()?.V).toBe(next);
        expect(db.prepare('SELECT V FROM "' + physical + '" WHERE ID=1').get()?.V).toBe(
          expected[registers.indexOf(register)],
        );
        expect(inspectMigration(db, document, () => '').flatMap((change) => change.errors)).toEqual(
          [],
        );
        writeSqlContext(db, 2, null);
        expect(() => db.exec('INSERT INTO "' + physical + '"(ID) VALUES(3)')).toThrow('D15');
        expect(db.prepare('SELECT COUNT(*) AS n FROM "' + physical + '"').get()?.n).toBe(2);
      } finally {
        closeDatabase(db);
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

test.each([
  ['CURRENT_ROLE', 'VARCHAR'],
  ['DATE(CASE WHEN 1=1 THEN 1 ELSE LENGTH(CURRENT_ROLE) END)', 'DATE'],
])('roles-off DEFAULT %s refuses before staging, including a dead arm', (expression, type) => {
  const db = openDatabase(':memory:');
  const document = newDocument('runtime', 'CONTEXT', 'Context');
  const table = newTable('ROWS', 'Rows');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', nullable: false },
    { ...newField('V', 'Value'), type: type!, attributes: { Default: expression! } },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  document.tables = [table];
  db.exec(
    "CREATE TABLE xtea_table_bindings(document TEXT NOT NULL,table_id TEXT NOT NULL,physical TEXT NOT NULL UNIQUE,definition TEXT NOT NULL,PRIMARY KEY(document,table_id)) STRICT; CREATE TABLE preserved(id INTEGER,value TEXT); INSERT INTO preserved VALUES(1,'unchanged')",
  );
  try {
    writeSqlContext(db, 0, { ...context, sqlAuthorization: false, currentRole: null });
    const before = db.prepare('SELECT * FROM sqlite_schema ORDER BY name').all();
    expect(
      inspectMigration(db, document, () => '')
        .flatMap((change) => change.errors)
        .join(),
    ).toContain('SQL authorization');
    expect(() => executeMigration(db, document, 1, () => '')).toThrow('SQL authorization');
    expect(db.prepare('SELECT * FROM sqlite_schema ORDER BY name').all()).toEqual(before);
    expect(db.prepare('SELECT * FROM preserved').all()).toEqual([{ id: 1, value: 'unchanged' }]);
  } finally {
    closeDatabase(db);
  }
});

for (const [register, next] of [
  ['USER', null],
  ['CURRENT_ROLE', null],
  ['CURRENT_ROLE', { ...context, sqlAuthorization: false, currentRole: null }],
] as const)
  for (const nullable of [false, true])
    test(
      'RV01 cold ' +
        register +
        ' dependency is checked after ' +
        (next ? 'roles off' : 'unset') +
        ', NULL=' +
        nullable +
        ', including reopen',
      () => {
        const root = mkdtempSync(join(tmpdir(), 'xtea-default-dependency-')),
          path = join(root, 'data.sqlite3');
        let db = openDatabase(path);
        const document = newDocument('runtime', 'CONTEXT', 'Context'),
          table = newTable('ROWS', 'Rows');
        const expression =
          'DATE(CASE WHEN 1=1 THEN ' +
          (nullable ? 'CAST(NULL AS INTEGER)' : '1') +
          ' ELSE LENGTH(' +
          register +
          ') END)';
        table.fields = [
          { ...newField('ID', 'ID'), type: 'INTEGER', nullable: false },
          { ...newField('V', 'Value'), type: 'DATE', attributes: { Default: expression } },
        ];
        table.keys = [{ type: 'PK', fields: ['ID'] }];
        document.tables = [table];
        db.exec(
          'CREATE TABLE xtea_table_bindings(document TEXT NOT NULL,table_id TEXT NOT NULL,physical TEXT NOT NULL UNIQUE,definition TEXT NOT NULL,PRIMARY KEY(document,table_id)) STRICT',
        );
        try {
          writeSqlContext(db, 0, context);
          executeMigration(db, document, 1, () => '');
          const physical = String(
            db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
          );
          db.exec('INSERT INTO "' + physical + '"(ID) VALUES(1)');
          expect(db.prepare('SELECT V FROM "' + physical + '"').get()?.V).toBe(
            nullable ? null : '1970-01-01',
          );
          expect(
            String(db.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(physical)?.sql),
          ).toContain('xtea_sql_default_context');
          writeSqlContext(db, 1, next);
          for (const reopen of [false, true]) {
            if (reopen) {
              closeDatabase(db);
              db = openDatabase(path);
            }
            const rows = db.prepare('SELECT * FROM "' + physical + '"').all(),
              schema = db.prepare('SELECT * FROM sqlite_schema ORDER BY name').all();
            expect(() => db.exec('INSERT INTO "' + physical + '"(ID) VALUES(2),(3)')).toThrow(
              next ? 'SQL authorization' : 'D15',
            );
            expect(db.prepare('SELECT * FROM "' + physical + '"').all()).toEqual(rows);
            expect(db.prepare('SELECT * FROM sqlite_schema ORDER BY name').all()).toEqual(schema);
            expect(table.fields[1]!.attributes.Default).toBe(expression);
          }
          writeSqlContext(db, 2, context);
          db.exec('INSERT INTO "' + physical + '"(ID) VALUES(4)');
          expect(db.prepare('SELECT COUNT(*) AS n FROM "' + physical + '"').get()?.n).toBe(2);
        } finally {
          closeDatabase(db);
          rmSync(root, { recursive: true, force: true });
        }
      },
    );

test('RV01 availability guard preserves unrelated cold errors and SQLite value types', () => {
  const db = openDatabase(':memory:');
  try {
    writeSqlContext(db, 0, context);
    expect(
      db
        .prepare(
          `SELECT xtea_sql_default_context('["CURRENT_ROLE"]',CASE WHEN 1=1 THEN 'safe' ELSE xtea_sql_register('not-a-register') END) AS V`,
        )
        .get()?.V,
    ).toBe('safe');
    const document = newDocument('runtime', 'LAZY', 'Lazy default'),
      table = newTable('ROWS', 'Rows');
    table.fields = [
      { ...newField('ID', 'ID'), type: 'INTEGER', nullable: false },
      {
        ...newField('V', 'V'),
        type: 'DATE',
        attributes: { Default: 'DATE(CASE WHEN 1=1 THEN 1 ELSE YEAR(CURRENT_ROLE) END)' },
      },
    ];
    table.keys = [{ type: 'PK', fields: ['ID'] }];
    document.tables = [table];
    db.exec(
      'CREATE TABLE xtea_table_bindings(document TEXT NOT NULL,table_id TEXT NOT NULL,physical TEXT NOT NULL UNIQUE,definition TEXT NOT NULL,PRIMARY KEY(document,table_id)) STRICT',
    );
    executeMigration(db, document, 1, () => '');
    const physical = String(db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical);
    db.exec('INSERT INTO "' + physical + '"(ID) VALUES(1)');
    expect(db.prepare('SELECT V FROM "' + physical + '"').get()?.V).toBe('1970-01-01');
    db.exec(
      `CREATE TABLE values_kept(i INTEGER DEFAULT(xtea_sql_default_context('["USER"]',9223372036854775807)),b BLOB DEFAULT(xtea_sql_default_context('["USER"]',X'00FF'))); INSERT INTO values_kept DEFAULT VALUES`,
    );
    expect(db.prepare('SELECT CAST(i AS TEXT) AS i,hex(b) AS b FROM values_kept').get()).toEqual({
      i: '9223372036854775807',
      b: '00FF',
    });
  } finally {
    closeDatabase(db);
  }
});

test.each(['authored', 'native'] as const)(
  'RV02 illegal CURRENT_ROLE escape refuses predicates and temporal-root DEFAULT atomically: %s',
  (kind) => {
    const db = openDatabase(':memory:'),
      document = newDocument('runtime', 'ESCAPES', 'Escapes');
    const table = newTable('ROWS', 'Rows');
    table.fields = [{ ...newField('ID', 'ID'), type: 'INTEGER', nullable: false }];
    table.keys = [{ type: 'PK', fields: ['ID'] }];
    document.tables = [table];
    const expression = 'DATE(LENGTH({fn CURRENT_ROLE()}))';
    db.exec(
      'CREATE TABLE xtea_table_bindings(document TEXT NOT NULL,table_id TEXT NOT NULL,physical TEXT NOT NULL UNIQUE,definition TEXT NOT NULL,PRIMARY KEY(document,table_id)) STRICT',
    );
    try {
      writeSqlContext(db, 0, context);
      executeMigration(db, document, 1, () => '');
      const physical = String(
        db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
      );
      db.exec('INSERT INTO "' + physical + '"(ID) VALUES(1)');
      table.fields.push({
        ...newField('V', 'V'),
        type: 'DATE',
        attributes: { Default: expression },
      });
      if (kind === 'native') {
        const imported = importLegacyFiles({
          name: 'Escape',
          files: [
            {
              name: 'escape.xeaf',
              base64: Buffer.from(
                '<System Name="Escape"><Table ID="ROWS" Name="Rows"><Field ID="ID" Name="ID" Type="INTEGER" Nullable="F"/><Field ID="V" Name="V" Type="DATE" Default="' +
                  expression +
                  '"/><Key Type="PK" Fields="ID"/></Table></System>',
              ).toString('base64'),
            },
          ],
        });
        document.tables = applicationFromLegacy(
          imported.bundle,
          Object.fromEntries(imported.sources.map((source) => [source.document.id, source.tree])),
        ).documents.find((doc) => doc.kind === 'runtime')!.tables;
      }
      const schema = db.prepare('SELECT * FROM sqlite_schema ORDER BY name').all(),
        rows = db.prepare('SELECT * FROM "' + physical + '"').all(),
        bindings = db.prepare('SELECT * FROM xtea_table_bindings').all();
      expect(() =>
        compileFixedWhere(
          db,
          document.tables[0]!,
          'CURRENT_ROLE={fn CURRENT_ROLE()}',
          undefined,
          undefined,
          document,
        ),
      ).toThrow('CURRENT_ROLE');
      expect(
        inspectMigration(db, document, () => '')
          .flatMap((change) => change.errors)
          .join(),
      ).toContain('CURRENT_ROLE');
      expect(() => executeMigration(db, document, 2, () => '')).toThrow('CURRENT_ROLE');
      expect(() =>
        parseCreateTable(
          'CREATE TABLE ROWS(ID INTEGER PRIMARY KEY,V DATE DEFAULT ' + expression + ')',
        ),
      ).toThrow('CURRENT_ROLE');
      expect(db.prepare('SELECT * FROM sqlite_schema ORDER BY name').all()).toEqual(schema);
      expect(db.prepare('SELECT * FROM "' + physical + '"').all()).toEqual(rows);
      expect(db.prepare('SELECT * FROM xtea_table_bindings').all()).toEqual(bindings);
      expect(document.tables[0]!.fields[1]!.attributes.Default).toBe(expression);
    } finally {
      closeDatabase(db);
    }
  },
);

test.each(['USER', 'CURRENT_USER', 'SESSION_USER'])(
  'RV02 legal JDBC %s escape executes in predicates and temporal-root DEFAULT with roles off',
  (name) => {
    const db = openDatabase(':memory:'),
      document = newDocument('runtime', 'LEGAL', 'Legal escape'),
      table = newTable('ROWS', 'Rows');
    table.fields = [
      { ...newField('ID', 'ID'), type: 'INTEGER', nullable: false },
      {
        ...newField('V', 'V'),
        type: 'DATE',
        attributes: { Default: 'DATE(LENGTH({fn ' + name + '()}))' },
      },
    ];
    table.keys = [{ type: 'PK', fields: ['ID'] }];
    document.tables = [table];
    db.exec(
      'CREATE TABLE xtea_table_bindings(document TEXT NOT NULL,table_id TEXT NOT NULL,physical TEXT NOT NULL UNIQUE,definition TEXT NOT NULL,PRIMARY KEY(document,table_id)) STRICT',
    );
    try {
      writeSqlContext(db, 0, { ...context, sqlAuthorization: false, currentRole: null });
      executeMigration(db, document, 1, () => '');
      const physical = String(
        db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
      );
      db.exec('INSERT INTO "' + physical + '"(ID) VALUES(1)');
      expect(db.prepare('SELECT V FROM "' + physical + '"').get()?.V).toBe('1970-01-08');
      const compiled = compileFixedWhere(
        db,
        table,
        name + '={fn ' + name + '()}',
        'R',
        undefined,
        document,
      );
      expect(
        db
          .prepare('SELECT ID FROM "' + physical + '" R WHERE ' + compiled.sql)
          .all(...compiled.params),
      ).toEqual([{ ID: 1 }]);
    } finally {
      closeDatabase(db);
    }
  },
);

test('dynamic register assignment pads CHAR, preserves SQL NULL and atomically rejects a later too-wide value', () => {
  const db = openDatabase(':memory:');
  try {
    writeSqlContext(db, 0, { ...context, connectionUser: 'AB' });
    db.exec(
      "CREATE TABLE rows(v TEXT DEFAULT(xtea_sql_register_assignment('CHAR',4,xtea_sql_register('USER')))); INSERT INTO rows DEFAULT VALUES",
    );
    expect(db.prepare('SELECT v,typeof(v) AS storage FROM rows').all()).toEqual([
      { v: 'AB  ', storage: 'text' },
    ]);
    writeSqlContext(db, 1, { ...context, connectionUser: 'ABCDE' });
    expect(() => db.exec('INSERT INTO rows DEFAULT VALUES')).toThrow('文字数');
    expect(db.prepare('SELECT v FROM rows').all()).toEqual([{ v: 'AB  ' }]);
  } finally {
    closeDatabase(db);
  }
});

test('all SQL registers use the same values in main, persistent and one-shot predicates, nested projections and ordinary named columns', () => {
  helper.reset();
  const db = openDatabase(':memory:');
  const table = newTable('ROWS', 'Rows');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 10 },
    newField('V', 'Value'),
    newField('USER', 'Ordinary qualified column'),
  ];
  const document = newDocument('runtime', 'CONTEXT', 'SQL context');
  document.tables = [table];
  db.exec(
    "CREATE TABLE ROWS(ID INTEGER,V TEXT,USER TEXT); INSERT INTO ROWS VALUES(1,'DB_OWNER','column'),(2,'BUSINESS','column'),(3,'\"Sales \"\"lead\"\"\"','column'),(4,NULL,NULL)",
  );
  const run = (text: string) => {
    const query = compileFixedWhere(db, table, text, 'r', { logicalTables: true }, document);
    const sql = 'SELECT ID,V,USER FROM ROWS r WHERE ' + query.sql + ' ORDER BY ID';
    const main = db
      .prepare(sql)
      .all(...query.params)
      .map((row) => ({ ...row, ID: String(row.ID) }));
    const start = helper.counts();
    expect(runBoundedOperatorRead(db, sql, query.params)).toEqual(main);
    expect(helper.counts().fallbacks).toBe(start.fallbacks);
    helper.fallbackOnce();
    expect(runBoundedOperatorRead(db, sql, query.params)).toEqual(main);
    expect(helper.counts().fallbacks).toBe(start.fallbacks + 1);
    return main.map((row) => Number(row.ID));
  };
  try {
    expect(() => run('V=CURRENT_USER')).toThrow('D15');
    writeSqlContext(db, 0, context);
    for (let i = 0; i < registers.length; i++) {
      const register = registers[i]!;
      const ids = [i < 3 ? 1 : i < 5 ? 2 : 3];
      expect(run('V=' + register), register).toEqual(ids);
      expect(run('V=(SELECT ' + register + ' FROM ROWS q WHERE q.ID=1)'), register).toEqual(ids);
      expect(run('LENGTH(' + register + ')=' + expected[i]!.length), register).toEqual([
        1, 2, 3, 4,
      ]);
    }
    expect(run("ROWS.USER='column' AND CURRENT_USER=SESSION_USER")).toEqual([1, 2, 3]);
    writeSqlContext(db, 1, { ...context, currentRole: null });
    expect(run('CURRENT_ROLE IS NULL')).toEqual([1, 2, 3, 4]);
    writeSqlContext(db, 2, { ...context, sqlAuthorization: false, currentRole: null });
    expect(() => run('CURRENT_ROLE IS NULL')).toThrow('SQL authorization');
    expect(() => run("CASE WHEN ID=99 THEN CURRENT_ROLE ELSE 'safe' END='safe'")).toThrow(
      'SQL authorization',
    );
    expect(() => run("DATE('February 29, 2028')=DATE('2028-02-29')")).toThrow('D15');
    expect(readSqlContext(db).revision).toBe(3);
  } finally {
    helper.reset();
    closeDatabase(db);
  }
});
