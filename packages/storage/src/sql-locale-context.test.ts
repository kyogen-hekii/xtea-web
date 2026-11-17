import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test } from 'vitest';
import {
  newDocument,
  newField,
  newTable,
  parseCreateTable,
  type SqlCompatibilityContext,
  type SqlLocaleProfile,
} from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { openDatabase, closeDatabase } from './sqlite';
import { ProjectStore } from './index';
import { sqlNativeCastConstant, sqlNativeNumberCast } from './sql-native-functions';
import { writeSqlContext } from './sql-compatibility-context';
import { inspectMigration, executeMigration } from './application-migration';
import { compileFixedWhere } from './application-fixed-where';
import { bindSession, newRuntimeSession } from './application-session';
import { runBoundedOperatorRead } from './application-operator-isolate';
import { __sqliteHelperTest as helper } from './sqlite-helper';
const en: SqlLocaleProfile = 'java8-en-US-long-utc-v1',
  ja: SqlLocaleProfile = 'java8-ja-JP-long-utc-v1';
const context = (profile: SqlLocaleProfile | null): SqlCompatibilityContext => ({
  version: 1,
  connectionUser: 'DB_USER',
  currentSchema: 'BUSINESS',
  sqlAuthorization: true,
  currentRole: null,
  territory: profile === en ? 'en_US' : profile === ja ? 'ja_JP' : null,
  formatProfile: profile,
});
const formats = [
  {
    profile: en,
    date: 'February 29, 2028',
    time: '13:70:61 PM UTC',
    stamp: 'February 29, 2028 11:00:00 PM GMT-2:00',
    day: '2028-02-29',
    clock: '02:11:01',
    timestamp: '2028-03-01 01:00:00',
  },
  {
    profile: ja,
    date: '2028/02/29',
    time: '26:11:01 UTC',
    stamp: '2028/02/29 24:00:00 UTC',
    day: '2028-02-29',
    clock: '02:11:01',
    timestamp: '2028-03-01 00:00:00',
  },
] as const;
type DefinitionRoute = 'authored' | 'sql' | 'native';
for (const sample of formats)
  for (const source of ['authored', 'sql', 'native'] as const)
    test(`S30 context-preserving TRIM cast ${sample.profile} ${source} DEFAULT rechecks calendar availability`, () => {
      reviewDefaultReset(
        source,
        "DATE(LENGTH(TRIM(TIMESTAMP('2028-02-29 13:02:03'))))",
        'DATE',
        '1970-01-21',
        true,
        sample.profile,
      );
    });
const bindingsDDL =
  'CREATE TABLE xtea_table_bindings(document TEXT NOT NULL,table_id TEXT NOT NULL,physical TEXT NOT NULL UNIQUE,definition TEXT NOT NULL,PRIMARY KEY(document,table_id)) STRICT';
function reviewDefaultReset(
  source: DefinitionRoute,
  expression: string,
  type: string,
  expected: string | null,
  dependent: boolean,
  profile: SqlLocaleProfile = ja,
) {
  const root = mkdtempSync(join(tmpdir(), 'xtea-rv567-')),
    file = join(root, 'data.sqlite3');
  let db = openDatabase(file);
  const document = newDocument('runtime', 'REVIEW', 'Review');
  document.tables = [sourceTable(expression, type, source)];
  try {
    db.exec(bindingsDDL);
    writeSqlContext(db, 0, context(profile));
    executeMigration(db, document, 1, () => '');
    const physical = String(db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical);
    const schema = db.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(physical)!.sql,
      definition = db.prepare('SELECT definition FROM xtea_table_bindings').get()!.definition;
    db.exec('INSERT INTO "' + physical + '"(ID) VALUES(1)');
    expect(db.prepare('SELECT V FROM "' + physical + '" WHERE ID=1').get()!.V, expression).toBe(
      expected,
    );
    closeDatabase(db);
    db = openDatabase(file);
    writeSqlContext(db, 1, context(null));
    const before = db.prepare('SELECT * FROM "' + physical + '" ORDER BY ID').all();
    if (dependent) {
      expect(() => db.exec('INSERT INTO "' + physical + '"(ID) VALUES(2),(3)'), expression).toThrow(
        'D15',
      );
      expect(db.prepare('SELECT * FROM "' + physical + '" ORDER BY ID').all()).toEqual(before);
      expect(
        inspectMigration(db, document, () => '')
          .flatMap((change) => change.errors)
          .join(),
        expression,
      ).toContain('D15');
    } else {
      db.exec('INSERT INTO "' + physical + '"(ID) VALUES(2),(3)');
      expect(db.prepare('SELECT V FROM "' + physical + '" ORDER BY ID').all(), expression).toEqual([
        { V: expected },
        { V: expected },
        { V: expected },
      ]);
      expect(
        inspectMigration(db, document, () => '').flatMap((change) => change.errors),
        expression,
      ).toEqual([]);
    }
    expect(db.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(physical)!.sql).toBe(
      schema,
    );
    expect(db.prepare('SELECT definition FROM xtea_table_bindings').get()!.definition).toBe(
      definition,
    );
    writeSqlContext(db, 2, context(profile));
    db.exec('INSERT INTO "' + physical + '"(ID) VALUES(4)');
    expect(db.prepare('SELECT V FROM "' + physical + '" WHERE ID=4').get()!.V, expression).toBe(
      expected,
    );
  } finally {
    closeDatabase(db);
    rmSync(root, { recursive: true, force: true });
  }
}
for (const source of ['authored', 'sql', 'native'] as const) {
  test(
    'RV06 range refusal preserves editable definitions, schema, bindings and seeded rows: ' +
      source,
    () => {
      const db = openDatabase(':memory:'),
        document = newDocument('runtime', 'RANGE', 'Range');
      document.tables = [sourceTable('DATE(1)', 'DATE', source)];
      try {
        db.exec(bindingsDDL);
        writeSqlContext(db, 0, context(ja));
        executeMigration(db, document, 1, () => '');
        const physical = String(
          db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
        );
        db.exec('INSERT INTO "' + physical + '"(ID) VALUES(1),(2)');
        const snapshot = () => ({
          schema: db.prepare('SELECT type,name,sql FROM sqlite_schema ORDER BY type,name').all(),
          bindings: db.prepare('SELECT * FROM xtea_table_bindings').all(),
          rows: db.prepare('SELECT * FROM "' + physical + '" ORDER BY ID').all(),
        });
        const before = snapshot();
        for (const [expression, type] of [
          ["DATE('02/30/2028')", 'DATE'],
          ["DATE(CAST('02/30/2028' AS DATE))", 'DATE'],
          ["TIME('25:00:00')", 'TIME'],
          ["DATE(CASE WHEN TRUE THEN 1 ELSE DAY(DATE('02/30/2028')) END)", 'DATE'],
        ]) {
          document.tables = [sourceTable(expression!, type!, source)];
          const editable = document.tables[0]!.fields[1]!.attributes.Default;
          expect(
            inspectMigration(db, document, () => '')
              .flatMap((change) => change.errors)
              .join(),
            expression,
          ).toContain('範囲');
          expect(() => executeMigration(db, document, 2, () => ''), expression).toThrow('範囲');
          expect(snapshot()).toEqual(before);
          expect(document.tables[0]!.fields[1]!.attributes.Default).toBe(editable);
        }
        document.tables = [
          sourceTable(
            "DATE(CASE WHEN CURRENT_DATE IS NOT NULL THEN '02/30/2028' ELSE '01/01/2028' END)",
            'DATE',
            source,
          ),
        ];
        expect(() => executeMigration(db, document, 3, () => '')).toThrow('範囲');
        expect(snapshot()).toEqual(before);
      } finally {
        closeDatabase(db);
      }
    },
  );
  test('RV06 dynamic range DEFAULT rolls back omitted multi-row INSERT: ' + source, () => {
    const db = openDatabase(':memory:'),
      document = newDocument('runtime', 'RANGEINSERT', 'Range');
    document.tables = [
      sourceTable(
        "DATE(CASE WHEN CURRENT SCHEMA='VALID' THEN '2028-01-01' ELSE '02/30/2028' END)",
        'DATE',
        source,
      ),
    ];
    try {
      db.exec(bindingsDDL);
      writeSqlContext(db, 0, { ...context(ja), currentSchema: 'VALID' });
      executeMigration(db, document, 1, () => '');
      const physical = String(
        db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
      );
      db.exec('INSERT INTO "' + physical + '"(ID) VALUES(1)');
      writeSqlContext(db, 1, context(ja));
      const before = db.prepare('SELECT * FROM "' + physical + '"').all();
      expect(() => db.exec('INSERT INTO "' + physical + '"(ID) VALUES(2),(3)')).toThrow('範囲');
      expect(db.prepare('SELECT * FROM "' + physical + '"').all()).toEqual(before);
    } finally {
      closeDatabase(db);
    }
  });
  test(
    'RV07 literal / constructor / CAST and cold literal dependencies survive reopen/reset: ' +
      source,
    () => {
      for (const [expression, expected, dependent] of [
        ["DATE '01/01/2028'", '0006-07-21', true],
        ["DATE(DATE '01/01/2028')", '0006-07-21', true],
        ["DATE(DATE '02/30/2028')", '0009-12-19', true],
        ["TIMESTAMP(CAST(DATE '01/01/2028' AS TIMESTAMP))", '0006-07-21 00:00:00', true],
        ["DATE('01/01/2028')", '2028-01-01', false],
        ["DATE(CAST('01/01/2028' AS DATE))", '2028-01-01', false],
        ["DATE(CASE WHEN TRUE THEN 1 ELSE DAY(DATE '01/01/2028') END)", '1970-01-01', true],
        ["DATE(CASE WHEN TRUE THEN 1 ELSE DAY(DATE('01/01/2028')) END)", '1970-01-01', false],
      ] as const)
        reviewDefaultReset(
          source,
          expression,
          expression.startsWith('TIMESTAMP(') ? 'TIMESTAMP' : 'DATE',
          expected,
          dependent,
        );
    },
  );
  for (const profile of [en, ja])
    test(
      'RV08 only real calendar use guards DEFAULTs after reset: ' + source + ' ' + profile,
      () => {
        for (const [expression, type, expected, dependent] of [
          ['TIMESTAMP(CAST(NULL AS TIMESTAMP))', 'TIMESTAMP', null, false],
          [
            "TIMESTAMP(CAST('2028-01-01 00:00:00' AS TIMESTAMP))",
            'TIMESTAMP',
            '2028-01-01 00:00:00',
            false,
          ],
          [
            "TIMESTAMP(CAST(TIMESTAMP('2028-01-01 00:00:00') AS TIMESTAMP))",
            'TIMESTAMP',
            '2028-01-01 00:00:00',
            false,
          ],
          [
            "TIMESTAMP(CAST(DATE('2028-01-01') AS TIMESTAMP))",
            'TIMESTAMP',
            '2028-01-01 00:00:00',
            false,
          ],
          [
            'DATE(CASE WHEN TRUE THEN 1 ELSE YEAR(CAST(NULL AS TIMESTAMP)) END)',
            'DATE',
            '1970-01-01',
            false,
          ],
          [
            "TIMESTAMP(CASE WHEN TRUE THEN TIMESTAMP('2028-01-01 00:00:00') ELSE CAST('2028-01-01 00:00:00'||'' AS TIMESTAMP) END)",
            'TIMESTAMP',
            '2028-01-01 00:00:00',
            true,
          ],
          [
            "DATE(CASE WHEN TRUE THEN 1 ELSE LENGTH(CAST(TIMESTAMP('2028-01-01 00:00:00') AS VARCHAR(29))) END)",
            'DATE',
            '1970-01-01',
            true,
          ],
          [
            "DATE(CASE WHEN TRUE THEN 1 ELSE YEAR({fn TIMESTAMPADD(SQL_TSI_DAY,1,DATE('2028-01-01'))}) END)",
            'DATE',
            '1970-01-01',
            true,
          ],
        ] as const)
          reviewDefaultReset(source, expression, type, expected, dependent, profile);
      },
    );
}
test('RV06 runtime range failures and RV07 literal modes replay identically in all three readers', () => {
  const db = openDatabase(':memory:'),
    table = newTable('ROWS', 'Rows'),
    document = newDocument('runtime', 'REVIEWREAD', 'Review');
  table.fields = [{ ...newField('ID', 'ID'), type: 'INTEGER' }, newField('S', 'String')];
  document.tables = [table];
  db.exec(
    "CREATE TABLE ROWS(ID INTEGER,S TEXT);INSERT INTO ROWS VALUES(1,'02/28/2028'),(2,'02/30/2028')",
  );
  const compile = (text: string) => {
    const query = compileFixedWhere(db, table, text, 'r', { logicalTables: true }, document);
    return {
      sql: 'SELECT ID FROM ROWS r WHERE ' + query.sql + ' ORDER BY ID',
      params: query.params,
    };
  };
  const replay = (query: ReturnType<typeof compile>, ids: string[]) => {
    expect(db.prepare(query.sql).all(...query.params)).toEqual(
      ids.map((ID) => ({ ID: Number(ID) })),
    );
    const counts = helper.counts();
    expect(runBoundedOperatorRead(db, query.sql, query.params)).toEqual(ids.map((ID) => ({ ID })));
    expect(helper.counts().fallbacks).toBe(counts.fallbacks);
    helper.fallbackOnce();
    expect(runBoundedOperatorRead(db, query.sql, query.params)).toEqual(ids.map((ID) => ({ ID })));
    expect(helper.counts().fallbacks).toBe(counts.fallbacks + 1);
  };
  try {
    writeSqlContext(db, 0, context(ja));
    const bad = compile("DATE(S)=DATE('2028-02-28')");
    expect(() => db.prepare(bad.sql).all(...bad.params)).toThrow('範囲');
    expect(() => runBoundedOperatorRead(db, bad.sql, bad.params)).toThrow('範囲');
    helper.fallbackOnce();
    expect(() => runBoundedOperatorRead(db, bad.sql, bad.params)).toThrow('範囲');
    const literal = compile("DATE '01/01/2028'=DATE('2028-01-01')"),
      escape = compile("{d '01/01/2028'}=DATE '0006-07-21'"),
      constructor = compile("DATE('01/01/2028')=DATE('2028-01-01')"),
      cast = compile("CAST('01/01/2028' AS DATE)=DATE('2028-01-01')");
    replay(literal, []);
    replay(escape, ['1', '2']);
    replay(compile("DATE(DATE '01/01/2028')=DATE '0006-07-21'"), ['1', '2']);
    replay(compile("DATE(DATE '02/30/2028')=DATE '0009-12-19'"), ['1', '2']);
    replay(constructor, ['1', '2']);
    replay(cast, ['1', '2']);
    // Literal syntax reaches the locale even when its primary USA spelling has
    // an invalid range; the constructor must instead keep its range failure.
    replay(compile("YEAR(DATE '02/30/2028')<2028"), ['1', '2']);
    writeSqlContext(db, 1, context(null));
    expect(() => compile("DATE '01/01/2028'=DATE('2028-01-01')")).toThrow('D15');
    expect(() => db.prepare(literal.sql).all(...literal.params)).toThrow('D15');
    expect(() => runBoundedOperatorRead(db, literal.sql, literal.params)).toThrow('D15');
    helper.fallbackOnce();
    expect(() => runBoundedOperatorRead(db, literal.sql, literal.params)).toThrow('D15');
    replay(constructor, ['1', '2']);
    replay(cast, ['1', '2']);
    expect(db.prepare('SELECT * FROM ROWS ORDER BY ID').all()).toEqual([
      { ID: 1, S: '02/28/2028' },
      { ID: 2, S: '02/30/2028' },
    ]);
  } finally {
    helper.reset();
    closeDatabase(db);
  }
});

function sourceTable(expression: string, type: string, source: 'authored' | 'sql' | 'native') {
  const table = newTable('ROWS', 'Rows');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 10, nullable: false },
    {
      ...newField('V', 'Value'),
      type,
      size: type === 'DATE' ? 10 : type === 'TIME' ? 8 : 29,
      attributes: { Default: expression },
    },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  if (source === 'sql')
    return parseCreateTable(
      'CREATE TABLE ROWS(ID INTEGER PRIMARY KEY,V ' + type + ' DEFAULT ' + expression + ')',
    ).table;
  if (source === 'native') {
    const escaped = expression
      .replaceAll('&', '&amp;')
      .replaceAll('"', '&quot;')
      .replaceAll('<', '&lt;');
    const xml =
      '<System Name="Locale"><Table ID="ROWS" Name="Rows"><Field ID="ID" Name="ID" Type="INTEGER" Size="10" Nullable="F"/><Field ID="V" Name="Value" Type="' +
      type +
      '" Size="29" Default="' +
      escaped +
      '"/><Key Type="PK" Fields="ID"/></Table></System>';
    const imported = importLegacyFiles({
      name: 'Locale defaults',
      files: [{ name: 'locale.xeaf', base64: Buffer.from(xml).toString('base64') }],
    });
    return applicationFromLegacy(
      imported.bundle,
      Object.fromEntries(imported.sources.map((source) => [source.document.id, source.tree])),
    ).documents.find((doc) => doc.kind === 'runtime')!.tables[0]!;
  }
  return table;
}
for (const sample of formats)
  for (const source of ['authored', 'sql', 'native'] as const)
    test.each([
      ["DATE('" + sample.date + "')", 'DATE', sample.day],
      ["DATE '" + sample.date + "'", 'DATE', sample.day],
      ["'" + sample.date + "'", 'DATE', sample.day],
      ["TIME('" + sample.time + "')", 'TIME', sample.clock],
      ["TIMESTAMP('" + sample.stamp + "')", 'TIMESTAMP', sample.timestamp],
      ["DATE(CAST('" + sample.date + "' AS DATE))", 'DATE', sample.day],
      ["TIME(CAST('" + sample.time + "' AS TIME))", 'TIME', sample.clock],
      ["DATE(YEAR('" + sample.date + "')-2027)", 'DATE', '1970-01-01'],
      ["DATE(HOUR('" + sample.time + "'))", 'DATE', '1970-01-02'],
      ["DATE(LENGTH(UPPER(VARCHAR('ß'))))", 'DATE', '1970-01-02'],
      ["DATE(LENGTH(LOWER(VARCHAR('İ'))))", 'DATE', '1970-01-02'],
      ["DATE(LENGTH({fn UCASE(VARCHAR('ﬃ'))}))", 'DATE', '1970-01-03'],
      ["DATE(LENGTH(LCASE(VARCHAR('ΟΣ'))))", 'DATE', '1970-01-02'],
      ["DATE(LENGTH(UPPER('ß')))", 'DATE', '1970-01-01'], // CHAR descriptor width, not VARCHAR physical length.
      ["DATE(CASE WHEN 1=1 THEN 1 ELSE LENGTH(UPPER('ß')) END)", 'DATE', '1970-01-01'],
      ['DATE(LENGTH(LOWER(CAST(NULL AS VARCHAR(20)))))', 'DATE', null],
    ])(
      sample.profile + ' ' + source + ' apply/copy/reopen DEFAULT %s',
      (expression, type, expected) => {
        const root = mkdtempSync(join(tmpdir(), 'xtea-locale-default-')),
          file = join(root, 'data.sqlite3');
        let db = openDatabase(file);
        const document = newDocument('runtime', 'LOCALE', 'Locale');
        const table = sourceTable(expression!, type!, source),
          originalDefault = table.fields[1]!.attributes.Default,
          base = structuredClone(table);
        base.fields = [base.fields[0]!];
        document.tables = [base];
        db.exec(
          'CREATE TABLE xtea_table_bindings(document TEXT NOT NULL,table_id TEXT NOT NULL,physical TEXT NOT NULL UNIQUE,definition TEXT NOT NULL,PRIMARY KEY(document,table_id)) STRICT',
        );
        try {
          executeMigration(db, document, 1, () => '');
          const physical = String(
            db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
          );
          db.exec('INSERT INTO "' + physical + '"(ID) VALUES(1)');
          document.tables = [table];
          writeSqlContext(db, 0, context(null));
          expect(
            inspectMigration(db, document, () => '')
              .flatMap((change) => change.errors)
              .join(),
          ).toContain('D15');
          writeSqlContext(db, 1, context(sample.profile));
          expect(
            inspectMigration(db, document, () => '').flatMap((change) => change.errors),
          ).toEqual([]);
          executeMigration(db, document, 2, () => '');
          expect(db.prepare('SELECT V FROM "' + physical + '" WHERE ID=1').get()?.V).toBe(expected);
          const before = db.prepare('SELECT * FROM "' + physical + '" ORDER BY ID').all();
          const physicalDefault = db
            .prepare('PRAGMA table_info("' + physical + '")')
            .all()
            .find((column) => column.name === 'V')!.dflt_value;
          expect(String(physicalDefault)).toContain('xtea_sql_');
          expect(String(physicalDefault)).not.toContain(sample.profile);
          closeDatabase(db);
          db = openDatabase(file);
          db.exec('INSERT INTO "' + physical + '"(ID) VALUES(2)');
          expect(
            db.prepare('SELECT V,typeof(V) AS storage FROM "' + physical + '" WHERE ID=2').get(),
          ).toEqual({ V: expected, storage: expected === null ? 'null' : 'text' });
          writeSqlContext(db, 2, context(null));
          expect(() => db.exec('INSERT INTO "' + physical + '"(ID) VALUES(3)')).toThrow('D15');
          expect(db.prepare('SELECT * FROM "' + physical + '" WHERE ID=1').all()).toEqual(before);
          expect(db.prepare('SELECT COUNT(*) AS n FROM "' + physical + '"').get()?.n).toBe(2);
          writeSqlContext(db, 3, context(sample.profile));
          expect(
            inspectMigration(db, document, () => '').flatMap((change) => change.errors),
          ).toEqual([]);
          expect(
            db
              .prepare('PRAGMA table_info("' + physical + '")')
              .all()
              .find((column) => column.name === 'V')!.dflt_value,
          ).toBe(physicalDefault);
          expect(document.tables[0]!.fields[1]!.attributes.Default).toBe(originalDefault);
        } finally {
          closeDatabase(db);
          rmSync(root, { recursive: true, force: true });
        }
      },
    );

for (const sample of formats)
  for (const source of ['authored', 'sql', 'native'] as const)
    test(
      sample.profile + ' preserves literal-fold/JDBC boundaries and lazy extraction: ' + source,
      () => {
        for (const [expression, type, expected] of [
          ["TIME('24:00:00')", 'TIME', '24:00:00'],
          ["TIME(CAST('24:00:00' AS TIME))", 'TIME', '24:00:00'],
          ["TIME(CAST('24:00:00'||'' AS TIME))", 'TIME', '00:00:00'],
          ["DATE(CAST('1582-10-10' AS DATE))", 'DATE', '1582-10-10'],
          ["DATE(CAST('1582-10-10'||'' AS DATE))", 'DATE', '1582-10-20'],
          [
            "TIMESTAMP(CAST('2028-02-29 24:00:00.5' AS TIMESTAMP))",
            'TIMESTAMP',
            '2028-02-29 24:00:00.5',
          ],
          ["DATE(DAY('1582-10-10'))", 'DATE', '1970-01-20'],
          ["DATE(DAY(DATE('1582-10-10')))", 'DATE', '1970-01-10'],
          ["DATE(HOUR('24:00:00')+1)", 'DATE', '1970-01-01'],
          ["DATE(HOUR(TIME('24:00:00')))", 'DATE', '1970-01-24'],
          [
            "DATE(CASE WHEN CURRENT_DATE=DATE('1900-01-01') THEN YEAR('bad') ELSE 1 END)",
            'DATE',
            '1970-01-01',
          ],
          ['DATE(LENGTH(LOWER(TRUE)))', 'DATE', '1970-01-04'],
          ["DATE(LENGTH(UPPER(DATE('2028-02-29'))))", 'DATE', '1970-01-10'],
        ]) {
          const db = openDatabase(':memory:'),
            document = newDocument('runtime', 'BOUNDARY', 'Boundary');
          document.tables = [sourceTable(expression!, type!, source)];
          db.exec(
            'CREATE TABLE xtea_table_bindings(document TEXT NOT NULL,table_id TEXT NOT NULL,physical TEXT NOT NULL UNIQUE,definition TEXT NOT NULL,PRIMARY KEY(document,table_id)) STRICT',
          );
          try {
            writeSqlContext(db, 0, context(sample.profile));
            executeMigration(db, document, 1, () => '');
            const physical = String(
              db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
            );
            db.exec('INSERT INTO "' + physical + '"(ID) VALUES(1)');
            expect(db.prepare('SELECT V FROM "' + physical + '"').get()?.V, expression).toBe(
              expected,
            );
          } finally {
            closeDatabase(db);
          }
        }
      },
    );

for (const sample of formats)
  test(
    sample.profile +
      ' predicates, nested subqueries and format ABI share main/persistent/one-shot results',
    () => {
      helper.reset();
      const db = openDatabase(':memory:');
      const table = newTable('ROWS', 'Rows');
      table.fields = [
        { ...newField('ID', 'ID'), type: 'INTEGER', size: 10 },
        newField('V', 'Value'),
        newField('T', 'Date text'),
        { ...newField('DAY', 'Day'), type: 'DATE', size: 10 },
      ];
      const document = newDocument('runtime', 'LOCALE', 'Locale');
      document.tables = [table];
      const session = newRuntimeSession(db, document, 1);
      session.attributes.LocaleDate = sample.date;
      bindSession(db, session, document);
      const rows = [
        { ID: '1', V: 'Straße', T: sample.date, DAY: sample.day },
        { ID: '2', V: 'ΟΣ', T: sample.date, DAY: sample.day },
        { ID: '3', V: 'İ', T: sample.date, DAY: sample.day },
        { ID: '4', V: null, T: null, DAY: null },
      ];
      db.exec('CREATE TABLE ROWS(ID INTEGER,V TEXT,T TEXT,DAY TEXT)');
      for (const row of rows)
        db.prepare('INSERT INTO ROWS VALUES(?,?,?,?)').run(Number(row.ID), row.V, row.T, row.DAY);
      const replay = (sql: string, params: (string | number | null)[]) => {
        const main = db
          .prepare(sql)
          .all(...params)
          .map((row): Record<string, unknown> => ({
            ...row,
            ...(row.ID === undefined ? {} : { ID: String(row.ID) }),
          }));
        const counts = helper.counts();
        expect(runBoundedOperatorRead(db, sql, params)).toEqual(main);
        expect(helper.counts().fallbacks).toBe(counts.fallbacks);
        helper.fallbackOnce();
        expect(runBoundedOperatorRead(db, sql, params)).toEqual(main);
        expect(helper.counts().fallbacks).toBe(counts.fallbacks + 1);
        return main;
      };
      const run = (text: string) => {
        const query = compileFixedWhere(db, table, text, 'r', { logicalTables: true }, document);
        return replay(
          'SELECT ID,V,T,DAY FROM ROWS r WHERE ' + query.sql + ' ORDER BY ID',
          query.params as (string | number | null)[],
        ).map((row) => Number(row.ID));
      };
      try {
        writeSqlContext(db, 0, context(null));
        expect(() => run("DAY='" + sample.date + "'")).toThrow('D15');
        expect(() => run("UPPER(V)='STRASSE'")).toThrow('D15');
        writeSqlContext(db, 1, context(sample.profile));
        expect(run("DAY='" + sample.date + "'")).toEqual([1, 2, 3]);
        expect(run('DAY=DATE(T)')).toEqual([1, 2, 3]);
        expect(run('DAY=SESSION_ATTRIBUTE:LocaleDate')).toEqual([1, 2, 3]);
        expect(run('DAY=USER_ATTRIBUTE:LocaleDate')).toEqual([1, 2, 3]);
        expect(run('YEAR(T)=2028')).toEqual([1, 2, 3]);
        expect(run("HOUR('24:00:00')=0 AND HOUR(TIME('24:00:00'))=24")).toEqual([1, 2, 3, 4]);
        expect(run("DAY('1582-10-10')=20 AND DAY(DATE('1582-10-10'))=10")).toEqual([1, 2, 3, 4]);
        expect(run("UPPER(V)='STRASSE'")).toEqual([1]);
        expect(run("LOWER(V)='ος'")).toEqual([2]);
        expect(run('DAY IN (SELECT DATE(q.T) FROM ROWS q WHERE q.ID=1)')).toEqual([1, 2, 3]);
        expect(
          run("DAY IN (SELECT DATE('" + sample.date + "') FROM ROWS q WHERE UCASE(q.V)='STRASSE')"),
        ).toEqual([1, 2, 3]);
        expect(
          run("UPPER(VARCHAR('ß'))='SS' AND UPPER(VARCHAR('ß'))<>'SSS' AND UPPER('ß')='SS'"),
        ).toEqual([1, 2, 3, 4]);
        expect(
          run(
            "VARCHAR('SS')=(SELECT d.X FROM (SELECT UPPER(VARCHAR('ß')) AS X FROM ROWS q ORDER BY 1 FETCH FIRST 1 ROW ONLY) d ORDER BY d.X FETCH FIRST 1 ROW ONLY)",
          ),
        ).toEqual([1, 2, 3, 4]);
        expect(
          run(
            "LENGTH(UPPER(VARCHAR('ß')))=2 AND LENGTH(UPPER('ß'))=1 AND LENGTH(LOWER(VARCHAR('İ')))=2",
          ),
        ).toEqual([1, 2, 3, 4]);
        expect(run("TIME('" + sample.time + "')=TIME '" + sample.clock + "'")).toEqual([
          1, 2, 3, 4,
        ]);
        expect(
          run("TIMESTAMP('" + sample.stamp + "')=TIMESTAMP '" + sample.timestamp + "'"),
        ).toEqual([1, 2, 3, 4]);
        for (const [type, value] of [
          ['DATE', sample.day],
          ['TIME', sample.clock],
          ['TIMESTAMP', sample.timestamp],
        ]) {
          const formatted = replay('SELECT xtea_sql_locale_format(?,?) AS V', [type!, value!]);
          expect(formatted[0]!.V).toBe(
            type === 'DATE'
              ? sample.date
              : type === 'TIME'
                ? sample.profile === en
                  ? '2:11:01 AM UTC'
                  : '2:11:01 UTC'
                : sample.profile === en
                  ? 'March 1, 2028 1:00:00 AM UTC'
                  : '2028/03/01 0:00:00 UTC',
          );
        }
        expect(
          db
            .prepare('SELECT * FROM ROWS ORDER BY ID')
            .all()
            .map((row) => ({ ...row, ID: String(row.ID) })),
        ).toEqual(rows);
      } finally {
        helper.reset();
        closeDatabase(db);
      }
    },
  );

for (const sample of formats)
  for (const source of ['authored', 'sql', 'native'] as const)
    test(
      sample.profile +
        ' rejects range/profile forms before staging and preserves rows/metadata: ' +
        source,
      () => {
        const invalidDate = sample.profile === en ? 'February 29, 1500' : '1500/02/29';
        const invalidTime = sample.profile === en ? '1:00:00 PM PST' : '13:00:00 PST';
        for (const [expression, type, reason] of [
          ["DATE('" + invalidDate + "')", 'DATE', '範囲外'],
          ["TIME('" + invalidTime + "')", 'TIME', 'profile'],
        ]) {
          const db = openDatabase(':memory:'),
            document = newDocument('runtime', 'LOCALE', 'Locale');
          const table = sourceTable(expression!, type!, source),
            original = table.fields[1]!.attributes.Default,
            base = structuredClone(table);
          base.fields = [base.fields[0]!];
          document.tables = [base];
          db.exec(
            'CREATE TABLE xtea_table_bindings(document TEXT NOT NULL,table_id TEXT NOT NULL,physical TEXT NOT NULL UNIQUE,definition TEXT NOT NULL,PRIMARY KEY(document,table_id)) STRICT',
          );
          try {
            writeSqlContext(db, 0, context(sample.profile));
            executeMigration(db, document, 1, () => '');
            const physical = String(
              db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
            );
            db.exec('INSERT INTO "' + physical + '"(ID) VALUES(1)');
            document.tables = [table];
            const schema = db.prepare('SELECT * FROM sqlite_schema ORDER BY name').all(),
              rows = db.prepare('SELECT * FROM "' + physical + '"').all(),
              bindings = db.prepare('SELECT * FROM xtea_table_bindings').all();
            expect(
              inspectMigration(db, document, () => '')
                .flatMap((change) => change.errors)
                .join(),
            ).toContain(reason);
            expect(() => executeMigration(db, document, 2, () => '')).toThrow(reason);
            expect(db.prepare('SELECT * FROM sqlite_schema ORDER BY name').all()).toEqual(schema);
            expect(db.prepare('SELECT * FROM "' + physical + '"').all()).toEqual(rows);
            expect(db.prepare('SELECT * FROM xtea_table_bindings').all()).toEqual(bindings);
            expect(document.tables[0]!.fields[1]!.attributes.Default).toBe(original);
          } finally {
            closeDatabase(db);
          }
        }
      },
    );

test.each([en, ja])(
  'profile settings/history/backup and unconfirmed portable recovery round-trip: %s',
  async (profile) => {
    const root = mkdtempSync(join(tmpdir(), 'xtea-locale-recovery-')),
      store = new ProjectStore(root);
    try {
      const id = store.create({ name: 'Locale recovery' }).id;
      store.saveSqlCompatibilityContext(id, 0, context(null));
      store.saveSqlCompatibilityContext(id, 1, context(profile));
      expect(() => store.saveSqlCompatibilityContext(id, 1, context(null))).toThrow('再読込');
      expect(new ProjectStore(root).sqlCompatibilityContext(id)).toMatchObject({
        revision: 2,
        context: context(profile),
      });
      const backup = store.exportBackup(id),
        preview = store.previewBackup(Buffer.from(JSON.stringify(backup)));
      const restored = store.confirmRestore(preview.id);
      expect(store.sqlCompatibilityContext(restored.id)).toMatchObject({
        revision: 2,
        context: context(profile),
      });
      const portable = store.exportAssets(id),
        target = store.create({ name: 'Unconfirmed locale candidate' }).id;
      expect(portable.sqlContext).toEqual(context(profile));
      store.importAssets(target, 0, store.application(target).revision, portable);
      const imported = store.sqlCompatibilityContext(target);
      expect(imported).toMatchObject({
        revision: 0,
        context: null,
        portableCandidate: context(profile),
      });
      store.saveSqlCompatibilityContext(target, 0, imported.portableCandidate);
      expect(store.sqlCompatibilityContext(target)).toMatchObject({
        revision: 1,
        context: context(profile),
      });
      const db = openDatabase(join(root, restored.id, 'data.sqlite3'));
      try {
        expect(db.prepare('SELECT COUNT(*) AS n FROM xtea_sql_context_versions').get()?.n).toBe(2);
      } finally {
        closeDatabase(db);
      }
    } finally {
      await store.closeExecutions();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test('RV05 adapter uses Java trim and pinned English casing only for CastNode folded targets', () => {
  for (const target of [
    'BIT',
    'BOOLEAN',
    'DATE',
    'TIME',
    'TIMESTAMP',
    'TINYINT',
    'SMALLINT',
    'INTEGER',
    'BIGINT',
    'REAL',
    'DOUBLE',
  ]) {
    expect(sqlNativeCastConstant(target, '\u0000\te ß\r\u001f')).toBe('E SS');
    expect(sqlNativeCastConstant(target, '\u00a0e\u00a0')).toBe('\u00a0E\u00a0');
    expect(sqlNativeCastConstant(target, 'ა')).toBe('ა'); // Java8, not modern host Georgian casing.
  }
  for (const target of ['CHAR', 'VARCHAR', 'CLOB', 'DECIMAL', 'NUMERIC', 'BINARY', 'OTHER'])
    expect(sqlNativeCastConstant(target, '\te ß ')).toBe('\te ß ');
  expect(sqlNativeCastConstant('DATE', null)).toBeNull();
  for (const family of ['real', 'double'] as const) {
    expect(
      sqlNativeNumberCast(
        ' 1e1 ',
        { family, precision: family === 'real' ? 7 : 15, scale: 0, foldedConstant: true },
        true,
      ),
    ).toBe('10.0');
    expect(() =>
      sqlNativeNumberCast(
        'NaN',
        { family, precision: family === 'real' ? 7 : 15, scale: 0, foldedConstant: true },
        true,
      ),
    ).toThrow();
  }
});

for (const sample of formats)
  for (const source of ['authored', 'sql', 'native'] as const)
    test(
      'RV05 folded cast e/E DEFAULTs share preprocessing at apply and INSERT: ' +
        sample.profile +
        '/' +
        source,
      () => {
        for (const exponent of ['e', 'E']) {
          const date =
            sample.profile === en ? 'January 1, 2' + exponent + '3' : '2' + exponent + '3/01/01';
          const time = '1' + exponent + '1:02:03 ' + (sample.profile === en ? 'AM ' : '') + 'UTC';
          const stamp = date + ' ' + (sample.profile === en ? '1:02:03 PM UTC' : '13:02:03 UTC');
          for (const [expression, type, expected] of [
            ["DATE(CAST('" + date + "' AS DATE))", 'DATE', '2000-01-01'],
            ["TIME(CAST('" + time + "' AS TIME))", 'TIME', '10:02:03'],
            ["TIMESTAMP(CAST('" + stamp + "' AS TIMESTAMP))", 'TIMESTAMP', '2000-01-01 13:02:03'],
            ["TIME('" + time + "')", 'TIME', '10:02:03'],
            ...['SMALLINT', 'INTEGER', 'BIGINT', 'DOUBLE'].map((target) => [
              ['REAL', 'DOUBLE'].includes(target)
                ? 'DATE(' + target + "(' 1" + exponent + "1 '))"
                : "DATE(CAST(' 1" + exponent + "1 ' AS " + target + '))',
              'DATE',
              '1970-01-10',
            ]),
            ["DATE(CASE WHEN CAST('falſe' AS BOOLEAN) THEN 2 ELSE 1 END)", 'DATE', '1970-01-01'],
            [
              "DATE(CASE WHEN CAST(' unknown ' AS BOOLEAN) IS NULL THEN 1 ELSE 2 END)",
              'DATE',
              '1970-01-01',
            ],
          ] as const) {
            const db = openDatabase(':memory:'),
              document = newDocument('runtime', 'PREPROCESS', 'Preprocess');
            document.tables = [sourceTable(expression!, type!, source)];
            const original = document.tables[0]!.fields[1]!.attributes.Default;
            db.exec(
              'CREATE TABLE xtea_table_bindings(document TEXT NOT NULL,table_id TEXT NOT NULL,physical TEXT NOT NULL UNIQUE,definition TEXT NOT NULL,PRIMARY KEY(document,table_id)) STRICT',
            );
            try {
              writeSqlContext(db, 0, context(sample.profile));
              executeMigration(db, document, 1, () => '');
              const physical = String(
                db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
              );
              db.exec('INSERT INTO "' + physical + '"(ID) VALUES(1),(2)');
              expect(
                db
                  .prepare('SELECT V FROM "' + physical + '" ORDER BY ID')
                  .all()
                  .map((row) => row.V),
                expression,
              ).toEqual([expected, expected]);
              expect(document.tables[0]!.fields[1]!.attributes.Default).toBe(original);
            } finally {
              closeDatabase(db);
            }
          }
        }
      },
    );

for (const sample of formats)
  test(
    'RV05 constructors/nonconstant casts stay distinct in main/persistent/one-shot: ' +
      sample.profile,
    () => {
      const db = openDatabase(':memory:'),
        table = newTable('ROWS', 'Rows'),
        document = newDocument('runtime', 'PREPROCESSREAD', 'Preprocess');
      table.fields = [{ ...newField('ID', 'ID'), type: 'INTEGER', nullable: false }];
      document.tables = [table];
      db.exec('CREATE TABLE ROWS(ID INTEGER); INSERT INTO ROWS VALUES(1),(2)');
      try {
        writeSqlContext(db, 0, context(sample.profile));
        const replay = (text: string, fails = false) => {
          let query: ReturnType<typeof compileFixedWhere>;
          try {
            query = compileFixedWhere(db, table, text, 'r', { logicalTables: true }, document);
          } catch (error) {
            if (!fails) throw error;
            expect(error).toBeInstanceOf(Error);
            return;
          }
          const sql = 'SELECT ID FROM ROWS r WHERE ' + query.sql + ' ORDER BY ID';
          if (fails) expect(() => db.prepare(sql).all(...query.params)).toThrow();
          else expect(db.prepare(sql).all(...query.params), text).toEqual([{ ID: 1 }, { ID: 2 }]);
          const counts = helper.counts();
          if (fails) expect(() => runBoundedOperatorRead(db, sql, query.params)).toThrow();
          else
            expect(runBoundedOperatorRead(db, sql, query.params), text).toEqual([
              { ID: '1' },
              { ID: '2' },
            ]);
          expect(helper.counts().fallbacks).toBe(counts.fallbacks);
          helper.fallbackOnce();
          if (fails) expect(() => runBoundedOperatorRead(db, sql, query.params)).toThrow();
          else
            expect(runBoundedOperatorRead(db, sql, query.params), text).toEqual([
              { ID: '1' },
              { ID: '2' },
            ]);
          expect(helper.counts().fallbacks).toBe(counts.fallbacks + 1);
        };
        for (const exponent of ['e', 'E']) {
          const date =
              sample.profile === en ? 'January 1, 2' + exponent + '3' : '2' + exponent + '3/01/01',
            time = '1' + exponent + '1:02:03 ' + (sample.profile === en ? 'AM ' : '') + 'UTC',
            stamp = date + ' ' + (sample.profile === en ? '1:02:03 PM UTC' : '13:02:03 UTC');
          replay("CAST('" + date + "' AS DATE)=DATE('2000-01-01')");
          replay("CAST('" + time + "' AS TIME)=TIME('10:02:03')");
          replay("CAST('" + stamp + "' AS TIMESTAMP)=TIMESTAMP('2000-01-01 13:02:03')");
          replay("TIME('" + time + "')=TIME('10:02:03')");
          replay(
            "DATE('" + date + "')=DATE('" + (exponent === 'E' ? '2000-01-01' : '0002-01-01') + "')",
            sample.profile === ja && exponent === 'e',
          );
          replay(
            "CAST('" +
              date +
              "'||'' AS DATE)=DATE('" +
              (exponent === 'E' ? '2000-01-01' : '0002-01-01') +
              "')",
            sample.profile === ja && exponent === 'e',
          );
          replay("CAST('" + time + "'||'' AS TIME)=TIME('10:02:03')", exponent === 'e');
          replay("TIMESTAMP('" + stamp + "')=TIMESTAMP('2000-01-01 13:02:03')", exponent === 'e');
          for (const target of ['SMALLINT', 'INTEGER', 'BIGINT', 'DOUBLE'])
            replay(
              ['REAL', 'DOUBLE'].includes(target)
                ? target + "(' 1" + exponent + "1 ')=10"
                : "CAST(' 1" + exponent + "1 ' AS " + target + ')=10',
            );
        }
        replay("CAST('falſe' AS BOOLEAN)=FALSE AND CAST('UNKNOWN' AS BOOLEAN) IS NULL");
        for (const expression of ["CAST('NaN' AS INTEGER)=0", "CAST('Infinity' AS BIGINT)>0"])
          expect(() =>
            compileFixedWhere(db, table, expression, 'r', { logicalTables: true }, document),
          ).toThrow();
      } finally {
        helper.reset();
        closeDatabase(db);
      }
    },
  );

for (const source of ['authored', 'sql', 'native'] as const)
  test(
    'RV05 folded special numeric names refuse atomically while runtime errors stay lazy: ' + source,
    () => {
      for (const expression of [
        "DATE(CAST('NaN' AS INTEGER)+1)",
        "DATE(CASE WHEN CAST('Infinity' AS BIGINT)>0 THEN 1 ELSE 2 END)",
      ]) {
        const db = openDatabase(':memory:'),
          document = newDocument('runtime', 'SPECIALCAST', 'Cast');
        document.tables = [sourceTable(expression, 'DATE', source)];
        db.exec(
          'CREATE TABLE xtea_table_bindings(document TEXT NOT NULL,table_id TEXT NOT NULL,physical TEXT NOT NULL UNIQUE,definition TEXT NOT NULL,PRIMARY KEY(document,table_id)) STRICT',
        );
        try {
          const schema = db.prepare('SELECT * FROM sqlite_schema ORDER BY name').all();
          expect(
            inspectMigration(db, document, () => '').flatMap((item) => item.errors).length,
          ).toBeGreaterThan(0);
          expect(() => executeMigration(db, document, 1, () => '')).toThrow();
          expect(db.prepare('SELECT * FROM sqlite_schema ORDER BY name').all()).toEqual(schema);
        } finally {
          closeDatabase(db);
        }
      }
    },
  );

for (const sample of formats)
  for (const source of ['authored', 'sql', 'native'] as const)
    for (const varying of [false, true])
      test(
        'RV04 selected COALESCE width is strict after eager selection: ' +
          sample.profile +
          '/' +
          source +
          '/' +
          varying,
        () => {
          const root = mkdtempSync(join(tmpdir(), 'xtea-rv04-')),
            path = join(root, 'data.sqlite3');
          let db = openDatabase(path);
          const character = (value: string) =>
            varying ? "VARCHAR('" + value + "')" : "'" + value + "'";
          const small = varying ? 'VARCHAR(1)' : 'CHAR(1)';
          const expression =
            "DATE(LENGTH(COALESCE(CASE WHEN CURRENT_DATE=DATE('2028-01-01') THEN " +
            character('x') +
            ' ELSE CAST(NULL AS ' +
            small +
            ') END,UPPER(' +
            character('ß') +
            '))))';
          const document = newDocument('runtime', 'RESULTS', 'Results');
          document.tables = [sourceTable(expression, 'DATE', source)];
          db.exec(
            'CREATE TABLE xtea_table_bindings(document TEXT NOT NULL,table_id TEXT NOT NULL,physical TEXT NOT NULL UNIQUE,definition TEXT NOT NULL,PRIMARY KEY(document,table_id)) STRICT',
          );
          try {
            writeSqlContext(db, 0, context(sample.profile));
            db.function('current_date', () => '2028-01-01');
            executeMigration(db, document, 1, () => '');
            const physical = String(
              db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
            );
            db.exec('INSERT INTO "' + physical + '"(ID) VALUES(1)');
            expect(db.prepare('SELECT V FROM "' + physical + '"').get()?.V).toBe('1970-01-01');
            for (const reopen of [false, true]) {
              if (reopen) {
                closeDatabase(db);
                db = openDatabase(path);
              }
              db.function('current_date', () => '2028-01-02');
              const rows = db.prepare('SELECT * FROM "' + physical + '"').all(),
                schema = db.prepare('SELECT * FROM sqlite_schema ORDER BY name').all(),
                bindings = db.prepare('SELECT * FROM xtea_table_bindings').all();
              expect(() => db.exec('INSERT INTO "' + physical + '"(ID) VALUES(2),(3)')).toThrow(
                '幅',
              );
              expect(db.prepare('SELECT * FROM "' + physical + '"').all()).toEqual(rows);
              expect(db.prepare('SELECT * FROM sqlite_schema ORDER BY name').all()).toEqual(schema);
              expect(db.prepare('SELECT * FROM xtea_table_bindings').all()).toEqual(bindings);
            }
            const invalid =
              'DATE(LENGTH(COALESCE(UPPER(' + character('ß') + '),' + character('x') + ')))';
            document.tables = [sourceTable(invalid, 'DATE', source)];
            const original = document.tables[0]!.fields[1]!.attributes.Default;
            const schema = db.prepare('SELECT * FROM sqlite_schema ORDER BY name').all(),
              rows = db.prepare('SELECT * FROM "' + physical + '"').all(),
              bindings = db.prepare('SELECT * FROM xtea_table_bindings').all();
            expect(
              inspectMigration(db, document, () => '')
                .flatMap((change) => change.errors)
                .join(),
            ).toContain('幅');
            expect(() => executeMigration(db, document, 2, () => '')).toThrow('幅');
            expect(db.prepare('SELECT * FROM sqlite_schema ORDER BY name').all()).toEqual(schema);
            expect(db.prepare('SELECT * FROM "' + physical + '"').all()).toEqual(rows);
            expect(db.prepare('SELECT * FROM xtea_table_bindings').all()).toEqual(bindings);
            expect(document.tables[0]!.fields[1]!.attributes.Default).toBe(original);
          } finally {
            closeDatabase(db);
            rmSync(root, { recursive: true, force: true });
          }
        },
      );

for (const sample of formats)
  for (const source of ['authored', 'sql', 'native'] as const)
    test(
      'RV04 source-specific CASE/NULLIF/COALESCE result policies: ' + sample.profile + '/' + source,
      () => {
        for (const [string, length] of [
          ["COALESCE(VARCHAR('x'),UPPER(VARCHAR('ß')))", 1],
          ["COALESCE('x',UPPER('ß'))", 1],
          ["COALESCE(VARCHAR('x'),NULLIF(UPPER(VARCHAR('ß')),VARCHAR('x')))", 1],
          ["COALESCE(NULLIF(UPPER(VARCHAR('ß')),VARCHAR('SS')),VARCHAR('x'))", 1],
          [
            "CASE WHEN 1=1 THEN VARCHAR('x') ELSE COALESCE(UPPER(VARCHAR('ß')),VARCHAR('x')) END",
            1,
          ],
          ["COALESCE(UPPER(VARCHAR('ß')),VARCHAR('long'))", 2],
          ["COALESCE(UPPER('ß'),'long')", 4],
          ["NULLIF(UPPER(VARCHAR('ß')),VARCHAR('x'))", 2],
          ["NULLIF(UPPER('ß'),'x')", 1],
          ["CASE WHEN 1=1 THEN UPPER(VARCHAR('ß')) ELSE VARCHAR('x') END", 2],
          ["CASE WHEN 1=1 THEN UPPER('ß') ELSE 'x' END", 1],
          ["CASE WHEN 1=1 THEN UPPER('ß') ELSE VARCHAR('x') END", 1],
          ["CASE WHEN 1=1 THEN VARCHAR('x') ELSE SUBSTR(UPPER(VARCHAR('abc')),0) END", 1],
        ] as const) {
          const db = openDatabase(':memory:'),
            document = newDocument('runtime', 'RESULTCONTROL', 'Results');
          document.tables = [sourceTable('DATE(LENGTH(' + string + '))', 'DATE', source)];
          db.exec(
            'CREATE TABLE xtea_table_bindings(document TEXT NOT NULL,table_id TEXT NOT NULL,physical TEXT NOT NULL UNIQUE,definition TEXT NOT NULL,PRIMARY KEY(document,table_id)) STRICT',
          );
          try {
            writeSqlContext(db, 0, context(sample.profile));
            executeMigration(db, document, 1, () => '');
            const physical = String(
              db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
            );
            db.exec('INSERT INTO "' + physical + '"(ID) VALUES(1)');
            expect(db.prepare('SELECT V FROM "' + physical + '"').get()?.V, string).toBe(
              '1970-01-' + String(length).padStart(2, '0'),
            );
          } finally {
            closeDatabase(db);
          }
        }
      },
    );

for (const sample of formats)
  test(
    'RV04 main/persistent/one-shot selected width, eager arguments and conditional policies: ' +
      sample.profile,
    () => {
      const db = openDatabase(':memory:'),
        table = newTable('ROWS', 'Rows'),
        document = newDocument('runtime', 'RESULTREAD', 'Results');
      table.fields = [{ ...newField('ID', 'ID'), type: 'INTEGER', nullable: false }];
      document.tables = [table];
      db.exec('CREATE TABLE ROWS(ID INTEGER);INSERT INTO ROWS VALUES(1),(2)');
      try {
        writeSqlContext(db, 0, context(sample.profile));
        const replay = (text: string, error?: string) => {
          const query = compileFixedWhere(db, table, text, 'r', { logicalTables: true }, document),
            sql = 'SELECT ID FROM ROWS r WHERE ' + query.sql + ' ORDER BY ID';
          if (error) expect(() => db.prepare(sql).all(...query.params), text).toThrow(error);
          else expect(db.prepare(sql).all(...query.params), text).toEqual([{ ID: 1 }, { ID: 2 }]);
          const counts = helper.counts();
          if (error)
            expect(() => runBoundedOperatorRead(db, sql, query.params), text).toThrow(error);
          else
            expect(runBoundedOperatorRead(db, sql, query.params), text).toEqual([
              { ID: '1' },
              { ID: '2' },
            ]);
          expect(helper.counts().fallbacks).toBe(counts.fallbacks);
          helper.fallbackOnce();
          if (error)
            expect(() => runBoundedOperatorRead(db, sql, query.params), text).toThrow(error);
          else
            expect(runBoundedOperatorRead(db, sql, query.params), text).toEqual([
              { ID: '1' },
              { ID: '2' },
            ]);
          expect(helper.counts().fallbacks).toBe(counts.fallbacks + 1);
        };
        for (const text of [
          "COALESCE(UPPER(VARCHAR('ß')),VARCHAR('x'))='SS'",
          "COALESCE(UPPER('ß'),'x')='S'",
          "COALESCE(CAST(NULL AS VARCHAR(1)),UPPER(VARCHAR('ß')))='SS'",
          "COALESCE(NULLIF(UPPER(VARCHAR('ß')),VARCHAR('x')),VARCHAR('x'))='SS'",
          "COALESCE(CASE WHEN 1=1 THEN UPPER(VARCHAR('ß')) ELSE VARCHAR('x') END,VARCHAR('x'))='SS'",
        ])
          replay(text, '幅');
        for (const text of [
          "COALESCE(VARCHAR('x'),UPPER(VARCHAR('ß')))='x'",
          "COALESCE('x',UPPER('ß'))='x'",
          "COALESCE(VARCHAR('x'),NULLIF(UPPER(VARCHAR('ß')),VARCHAR('x')))='x'",
          "COALESCE(NULLIF(UPPER(VARCHAR('ß')),VARCHAR('SS')),VARCHAR('x'))='x'",
          "CASE WHEN 1=1 THEN VARCHAR('x') ELSE COALESCE(UPPER(VARCHAR('ß')),VARCHAR('x')) END='x'",
          "COALESCE(UPPER(VARCHAR('ß')),VARCHAR('long'))='SS'",
          "COALESCE(UPPER('ß'),'long')='SS'",
          "NULLIF(UPPER(VARCHAR('ß')),VARCHAR('x'))='SS'",
          "NULLIF(UPPER('ß'),'x')='SS'",
          "CASE WHEN 1=1 THEN UPPER(VARCHAR('ß')) ELSE VARCHAR('x') END='SS'",
          "CASE WHEN 1=1 THEN UPPER('ß') ELSE 'x' END='SS'",
          "CASE WHEN 1=1 THEN UPPER('ß') ELSE VARCHAR('x') END='S'",
          "CASE WHEN 1=1 THEN VARCHAR('x') ELSE SUBSTR(UPPER(VARCHAR('abc')),0) END='x'",
        ])
          replay(text);
        replay("COALESCE(VARCHAR('x'),SUBSTR(UPPER(VARCHAR('abc')),0))='x'", 'SUBSTR');
        replay("NULLIF(VARCHAR('x'),SUBSTR(UPPER(VARCHAR('abc')),0))='x'", 'SUBSTR');
      } finally {
        helper.reset();
        closeDatabase(db);
      }
    },
  );

for (const sample of formats)
  for (const source of ['authored', 'sql', 'native'] as const)
    test(
      'RV03 all bind-time temporal dependencies survive reset/change/reopen: ' +
        sample.profile +
        '/' +
        source,
      () => {
        for (const [expression, type, expected] of [
          [
            "DATE(CASE WHEN 1=1 THEN DATE('2028-01-01') ELSE DATE('" + sample.date + "') END)",
            'DATE',
            '2028-01-01',
          ],
          [
            "DATE(CASE WHEN 1=1 THEN DATE('2028-01-01') ELSE DATE '" + sample.date + "' END)",
            'DATE',
            '2028-01-01',
          ],
          [
            "DATE(CASE WHEN 1=1 THEN DATE('2028-01-01') ELSE CAST('" +
              sample.date +
              "' AS DATE) END)",
            'DATE',
            '2028-01-01',
          ],
          [
            "DATE(CASE WHEN 1=1 THEN DATE('2028-01-01') ELSE '" + sample.date + "' END)",
            'DATE',
            '2028-01-01',
          ],
          [
            "DATE(CASE WHEN 1=1 THEN CAST(NULL AS DATE) ELSE DATE('" + sample.date + "') END)",
            'DATE',
            null,
          ],
          [
            "TIME(CASE WHEN 1=1 THEN TIME('01:00:00') ELSE TIME('" + sample.time + "') END)",
            'TIME',
            '01:00:00',
          ],
          [
            "TIMESTAMP(CASE WHEN 1=1 THEN TIMESTAMP('2028-01-01 01:00:00') ELSE TIMESTAMP('" +
              sample.stamp +
              "') END)",
            'TIMESTAMP',
            '2028-01-01 01:00:00',
          ],
        ] as const) {
          const root = mkdtempSync(join(tmpdir(), 'xtea-rv03-')),
            path = join(root, 'data.sqlite3');
          let db = openDatabase(path);
          const document = newDocument('runtime', 'DEPENDENCIES', 'Dependencies');
          document.tables = [sourceTable(expression!, type!, source)];
          const original = document.tables[0]!.fields[1]!.attributes.Default;
          db.exec(
            'CREATE TABLE xtea_table_bindings(document TEXT NOT NULL,table_id TEXT NOT NULL,physical TEXT NOT NULL UNIQUE,definition TEXT NOT NULL,PRIMARY KEY(document,table_id)) STRICT',
          );
          try {
            writeSqlContext(db, 0, context(sample.profile));
            executeMigration(db, document, 1, () => '');
            const physical = String(
              db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
            );
            db.exec('INSERT INTO "' + physical + '"(ID) VALUES(1)');
            expect(db.prepare('SELECT V FROM "' + physical + '"').get()?.V).toBe(expected);
            let revision = 1;
            for (const changed of [null, sample.profile === en ? ja : en]) {
              writeSqlContext(db, revision++, context(changed));
              for (const reopen of [false, true]) {
                if (reopen) {
                  closeDatabase(db);
                  db = openDatabase(path);
                }
                const rows = db.prepare('SELECT * FROM "' + physical + '"').all(),
                  schema = db.prepare('SELECT * FROM sqlite_schema ORDER BY name').all(),
                  bindings = db.prepare('SELECT * FROM xtea_table_bindings').all();
                expect(
                  inspectMigration(db, document, () => '').flatMap((item) => item.errors).length,
                  expression,
                ).toBeGreaterThan(0);
                expect(
                  () => db.exec('INSERT INTO "' + physical + '"(ID) VALUES(2),(3)'),
                  expression,
                ).toThrow();
                expect(db.prepare('SELECT * FROM "' + physical + '"').all()).toEqual(rows);
                expect(db.prepare('SELECT * FROM sqlite_schema ORDER BY name').all()).toEqual(
                  schema,
                );
                expect(db.prepare('SELECT * FROM xtea_table_bindings').all()).toEqual(bindings);
                expect(document.tables[0]!.fields[1]!.attributes.Default).toBe(original);
              }
            }
            writeSqlContext(db, revision, context(sample.profile));
            db.exec('INSERT INTO "' + physical + '"(ID) VALUES(4)');
            expect(db.prepare('SELECT COUNT(*) AS n FROM "' + physical + '"').get()?.n).toBe(2);
          } finally {
            closeDatabase(db);
            rmSync(root, { recursive: true, force: true });
          }
        }
      },
    );

for (const sample of formats)
  test(
    'RV03 runtime conversion and bindCastNodeOnly EXTRACT errors stay lazy: ' + sample.profile,
    () => {
      for (const expression of [
        "DATE(CASE WHEN 1=1 THEN DATE('2028-01-01') ELSE DATE('not'||' a date') END)",
        "DATE(CASE WHEN 1=1 THEN 1 ELSE YEAR('not a date') END)",
      ]) {
        const db = openDatabase(':memory:'),
          document = newDocument('runtime', 'LAZY', 'Lazy');
        document.tables = [sourceTable(expression, 'DATE', 'authored')];
        db.exec(
          'CREATE TABLE xtea_table_bindings(document TEXT NOT NULL,table_id TEXT NOT NULL,physical TEXT NOT NULL UNIQUE,definition TEXT NOT NULL,PRIMARY KEY(document,table_id)) STRICT',
        );
        try {
          writeSqlContext(db, 0, context(sample.profile));
          executeMigration(db, document, 1, () => '');
          const physical = String(
            db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
          );
          writeSqlContext(db, 1, context(null));
          db.exec('INSERT INTO "' + physical + '"(ID) VALUES(1)');
          writeSqlContext(db, 2, context(sample.profile === en ? ja : en));
          db.exec('INSERT INTO "' + physical + '"(ID) VALUES(2)');
          expect(db.prepare('SELECT COUNT(*) AS n FROM "' + physical + '"').get()?.n).toBe(2);
        } finally {
          closeDatabase(db);
        }
      }
    },
  );

for (const sample of formats)
  test(
    'merged O02 calendar/display families use selected SQL profile in all readers and DEFAULTs: ' +
      sample.profile,
    () => {
      const db = openDatabase(':memory:'),
        table = newTable('ROWS', 'Rows'),
        document = newDocument('runtime', 'MERGED', 'Merged');
      table.fields = [{ ...newField('ID', 'ID'), type: 'INTEGER', nullable: false }];
      document.tables = [table];
      db.exec('CREATE TABLE ROWS(ID INTEGER); INSERT INTO ROWS VALUES(1),(2)');
      try {
        writeSqlContext(db, 0, context(sample.profile));
        const stamp = sample.date + (sample.profile === en ? ' 1:02:03 PM UTC' : ' 13:02:03 UTC');
        for (const text of [
          "{fn TIMESTAMPADD(SQL_TSI_MONTH,1,DATE('" +
            sample.date +
            "'))}=TIMESTAMP '2028-03-29 00:00:00'",
          "{fn TIMESTAMPDIFF(SQL_TSI_DAY,DATE('2028-02-29'),DATE('2028-03-01'))}=1",
          "CAST(TIMESTAMP('2028-02-29 24:00:00') AS VARCHAR(29))='2028-03-01 00:00:00.0'",
          "CAST('" + stamp + "'||'' AS TIMESTAMP)=TIMESTAMP '2028-02-29 13:02:03'",
        ]) {
          const query = compileFixedWhere(db, table, text, 'r', { logicalTables: true }, document),
            sql = 'SELECT ID FROM ROWS r WHERE ' + query.sql + ' ORDER BY ID';
          expect(db.prepare(sql).all(...query.params), text).toEqual([{ ID: 1 }, { ID: 2 }]);
          const counts = helper.counts();
          expect(runBoundedOperatorRead(db, sql, query.params)).toEqual([{ ID: '1' }, { ID: '2' }]);
          expect(helper.counts().fallbacks).toBe(counts.fallbacks);
          helper.fallbackOnce();
          expect(runBoundedOperatorRead(db, sql, query.params)).toEqual([{ ID: '1' }, { ID: '2' }]);
          expect(helper.counts().fallbacks).toBe(counts.fallbacks + 1);
        }
        writeSqlContext(db, 1, context(null));
        expect(() =>
          compileFixedWhere(
            db,
            table,
            "{fn TIMESTAMPADD(SQL_TSI_DAY,1,DATE('2028-02-29'))} IS NULL",
            'r',
            undefined,
            document,
          ),
        ).toThrow('D15');
      } finally {
        helper.reset();
        closeDatabase(db);
      }
      for (const source of ['authored', 'sql', 'native'] as const) {
        const store = openDatabase(':memory:'),
          doc = newDocument('runtime', 'MERGEDDEFAULT', 'Merged');
        doc.tables = [
          sourceTable(
            "DATE(CASE WHEN 1=1 THEN 1 ELSE YEAR({fn TIMESTAMPADD(SQL_TSI_YEAR,1,DATE('2028-02-29'))}) END)",
            'DATE',
            source,
          ),
        ];
        store.exec(
          'CREATE TABLE xtea_table_bindings(document TEXT NOT NULL,table_id TEXT NOT NULL,physical TEXT NOT NULL UNIQUE,definition TEXT NOT NULL,PRIMARY KEY(document,table_id)) STRICT',
        );
        try {
          writeSqlContext(store, 0, context(sample.profile));
          executeMigration(store, doc, 1, () => '');
          const physical = String(
            store.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
          );
          store.exec('INSERT INTO "' + physical + '"(ID) VALUES(1)');
          writeSqlContext(store, 1, context(null));
          const rows = store.prepare('SELECT * FROM "' + physical + '"').all();
          expect(() => store.exec('INSERT INTO "' + physical + '"(ID) VALUES(2)')).toThrow('D15');
          expect(store.prepare('SELECT * FROM "' + physical + '"').all()).toEqual(rows);
        } finally {
          closeDatabase(store);
        }
      }
    },
  );

test('native callbacks refuse corrupted territory/profile pairs, and NULL skips context lookup', () => {
  const db = openDatabase(':memory:');
  try {
    writeSqlContext(db, 0, context(en));
    db.prepare('UPDATE xtea_sql_context_versions SET context=?').run(
      JSON.stringify({ ...context(en), territory: 'ja_JP' }),
    );
    expect(() =>
      db.prepare("SELECT xtea_sql_temporal('DATE','string',0,'2028-02-29')").get(),
    ).toThrow('territory/profile');
    expect(() => db.prepare("SELECT xtea_sql_case(1,'text')").get()).toThrow('territory/profile');
    expect(
      db
        .prepare("SELECT xtea_sql_case(1,NULL) AS V,xtea_sql_temporal('DATE','string',0,NULL) AS D")
        .get(),
    ).toEqual({ V: null, D: null });
  } finally {
    closeDatabase(db);
  }
});

test.each(['authored', 'sql', 'native'] as const)(
  'a changed profile reparses a formerly constant locale DEFAULT and fails atomically: %s',
  (source) => {
    const db = openDatabase(':memory:'),
      document = newDocument('runtime', 'LOCALE', 'Locale');
    document.tables = [sourceTable("DATE('February 29, 2028')", 'DATE', source)];
    db.exec(
      'CREATE TABLE xtea_table_bindings(document TEXT NOT NULL,table_id TEXT NOT NULL,physical TEXT NOT NULL UNIQUE,definition TEXT NOT NULL,PRIMARY KEY(document,table_id)) STRICT',
    );
    try {
      writeSqlContext(db, 0, context(en));
      executeMigration(db, document, 1, () => '');
      const physical = String(
        db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
      );
      db.exec('INSERT INTO "' + physical + '"(ID) VALUES(1)');
      const rows = db.prepare('SELECT * FROM "' + physical + '"').all(),
        ddl = db.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(physical)!.sql;
      writeSqlContext(db, 1, context(ja));
      expect(() => db.exec('INSERT INTO "' + physical + '"(ID) VALUES(2)')).toThrow('LONG日時');
      expect(db.prepare('SELECT * FROM "' + physical + '"').all()).toEqual(rows);
      expect(db.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(physical)!.sql).toBe(ddl);
      expect(
        inspectMigration(db, document, () => '')
          .flatMap((change) => change.errors)
          .join(),
      ).toContain('LONG日時');
    } finally {
      closeDatabase(db);
    }
  },
);
