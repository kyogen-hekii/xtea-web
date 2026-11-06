import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { newDocument, newField, newTable, parseCreateTable } from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { inspectMigration, executeMigration } from './application-migration';
import { applicationTypeProblem } from './application-physical-values';
import { transaction, openDatabase } from './sqlite';

const longPercentRun = '%'.repeat(258);

function fixture(expression: string, type = 'VARCHAR', webDefault?: string, path = ':memory:') {
  const db = openDatabase(path);
  db.exec(
    'CREATE TABLE xtea_table_bindings(document TEXT NOT NULL,table_id TEXT NOT NULL,physical TEXT NOT NULL UNIQUE,definition TEXT NOT NULL,PRIMARY KEY(document,table_id)) STRICT',
  );
  const document = newDocument('runtime', 'DEFAULTS', 'Defaults');
  const table = newTable('ROWS', 'Rows');
  table.fields = [
    { ...newField('ID', 'ID'), nullable: false },
    {
      ...newField('V', 'Value'),
      type,
      size: type === 'BIGINT' ? 19 : 100,
      attributes: {
        Default: expression,
        ...(webDefault === undefined ? {} : { WebDefault: webDefault }),
      },
    },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  document.tables = [table];
  return {
    db,
    document,
    inspect: () => inspectMigration(db, document, () => ''),
    apply: () => executeMigration(db, document, 1, () => ''),
  };
}

function definitionSource(
  f: ReturnType<typeof fixture>,
  expression: string,
  type: string,
  kind: 'authored' | 'sql' | 'native',
) {
  if (kind === 'authored') f.document.tables[0]!.fields[1]!.attributes.Default = expression;
  if (kind === 'sql')
    f.document.tables = [
      parseCreateTable(
        'CREATE TABLE ROWS (ID VARCHAR(100) PRIMARY KEY,V ' + type + ' DEFAULT ' + expression + ')',
      ).table,
    ];
  if (kind === 'native') {
    const escaped = expression
      .replaceAll('&', '&amp;')
      .replaceAll('"', '&quot;')
      .replaceAll('<', '&lt;')
      // XML attribute references retain SQL control units; literal whitespace
      // would be normalized by the XML parser before Default reaches storage.
      .replaceAll('\t', '&#9;')
      .replaceAll('\n', '&#10;')
      .replaceAll('\r', '&#13;');
    const xml = `<System ID="DEFAULTS" Name="Defaults"><Table ID="ROWS" Name="Rows" Custom="kept"><Field ID="ID" Name="ID" Type="VARCHAR" Size="100" Nullable="F" Order="10"/><Field ID="V" Name="Value" Type="${type}" Size="100" Default="${escaped}" Nullable="T" Order="20"/><Key Type="PK" Fields="ID"/></Table></System>`;
    const { bundle, sources } = importLegacyFiles({
      name: 'Native defaults',
      files: [{ name: 'defaults.xeaf', base64: Buffer.from(xml).toString('base64') }],
    });
    f.document.tables = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    ).documents.find((document) => document.kind === 'runtime')!.tables;
  }
}

for (const [expression, type, expected] of [
  ['(( /* safe comment */ +9.223372036854775807e18))', 'BIGINT', 9223372036854775807n],
  ["((N'a''b)('))", 'VARCHAR', "a'b)("],
  ["DATE '2028-02-29'", 'DATE', '2028-02-29'],
  ["TIME '23:59:58'", 'TIME', '23:59:58'],
  ["TIMESTAMP '2028-02-29 23:59:58'", 'TIMESTAMP', '2028-02-29 23:59:58'],
  ['(((TRUE)))', 'BOOLEAN', 'true'],
  ['false', 'BOOLEAN', 'false'],
  ['((NULL))', 'VARCHAR', null],
  ['-.5e1', 'DOUBLE', -5],
] as const)
  test(`E18 shared parse-only SQL default: ${expression}`, () => {
    const f = fixture(expression, type);
    try {
      expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
      f.apply();
      const physical = String(
        f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
      );
      f.db.exec('INSERT INTO "' + physical + "\"(ID) VALUES('one')");
      const statement = f.db.prepare('SELECT V FROM "' + physical + '"');
      statement.setReadBigInts(true);
      expect(statement.get()!.V).toBe(expected);
    } finally {
      f.db.close();
    }
  });

test.each(['CURRENT_DATE', 'CURRENT_TIME', 'CURRENT_TIMESTAMP'])(
  'E18 current default %s remains dynamic SQL, never a guessed publication timestamp',
  (expression) => {
    const type =
      expression === 'CURRENT_DATE' ? 'DATE' : expression === 'CURRENT_TIME' ? 'TIME' : 'TIMESTAMP';
    const f = fixture(expression, type);
    try {
      expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
      f.apply();
      const physical = String(
        f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
      );
      expect(
        f.db
          .prepare('PRAGMA table_info("' + physical + '")')
          .all()
          .find((column) => column.name === 'V')!.dflt_value,
      ).toBe(expression);
    } finally {
      f.db.close();
    }
  },
);

test.each([
  '((1) + (2))',
  'random()',
  "NEXTVAL('sequence')",
  'CAST(1 AS INTEGER)',
  "X'0'",
  "X'GG'",
  "X'00' || X'01'",
  'CASE WHEN 1=1 THEN 1 ELSE 0 END',
  '(SELECT 1)',
  '(1) NOT NULL',
  '1) --',
  "'safe') /* close wrapper */ --",
  '1, injected TEXT',
  'NULL DEFAULT 5',
  '1); DROP TABLE xtea_table_bindings; --',
  '((1)',
])(
  'E18 opaque/dialect/executable or extra-clause default refuses before mutation: %s',
  (expression) => {
    const f = fixture(expression);
    try {
      const schema = f.db.prepare('SELECT * FROM sqlite_schema').all();
      const errors = f
        .inspect()
        .flatMap((change) => change.errors)
        .join();
      expect(errors).toContain('V: SQLiteで安全に解釈できない既定値SQL');
      expect(errors).toContain('共有SQL adapter');
      expect(f.db.prepare('SELECT * FROM sqlite_schema').all()).toEqual(schema);
      expect(() => f.apply()).toThrow(/既定値SQL/);
      expect(f.db.prepare('SELECT * FROM sqlite_schema').all()).toEqual(schema);
    } finally {
      f.db.close();
    }
  },
);

for (const type of ['BYTEA', 'BINARY', 'VARBINARY', 'BLOB', 'VARCHAR FOR BIT DATA'])
  test.each(["X''", "X'00ff80'"])(
    `E18 binary default uses the existing ${type} value adapter: %s`,
    (expression) => {
      const f = fixture(expression, type);
      try {
        expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
        f.apply();
        const physical = String(
          f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
        );
        f.db.exec('INSERT INTO "' + physical + "\"(ID) VALUES('row')");
        expect(f.db.prepare('SELECT V FROM "' + physical + '"').get()!.V).toEqual(
          new Uint8Array(Buffer.from(expression.slice(2, -1), 'hex')),
        );
        expect(
          f.db
            .prepare('PRAGMA table_info("' + physical + '")')
            .all()
            .find((column) => column.name === 'V')!.dflt_value,
        ).toBe(expression);
      } finally {
        f.db.close();
      }
    },
  );

test.each([
  ['TRUE', 'BOOLEAN', 'TEXT', 'TRUE', 'true', 'text', true],
  ['FALSE', 'BOOLEAN', 'TEXT', 'FALSE', 'false', 'text', true],
  ["'a'", 'CHAR', 'TEXT', "'a'", 'a    ', 'text', true],
  ['2.0', 'DECIMAL', 'TEXT', '2.00', '2.00', 'text', true],
  ["X'00'", 'BLOB', 'BLOB', "'AA=='", new Uint8Array([0]), 'blob', true],
  ['42', 'BIGINT', 'INTEGER', "'42'", 42n, 'integer', false],
  ['1.25', 'DOUBLE', 'REAL', "'1.25'", 1.25, 'real', false],
  ['0.1', 'REAL', 'REAL', '0.1', Math.fround(0.1), 'real', true],
  ["DATE '2028-02-29'", 'DATE', 'TEXT', "'2028-02-29'", '2028-02-29', 'text', false],
  ["TIME '12:30:00'", 'TIME', 'TEXT', "'12:30:00'", '12:30:00', 'text', false],
  [
    "TIMESTAMP '2028-02-29 12:30:00'",
    'TIMESTAMP',
    'TEXT',
    "'2028-02-29 12:30:00'",
    '2028-02-29 12:30:00',
    'text',
    false,
  ],
  [
    "TIMESTAMP '2028-02-29 12:30:00'",
    'TIMESTAMP',
    'TEXT',
    "'2028-02-29T12:30:00'",
    '2028-02-29 12:30:00',
    'text',
    true,
  ],
  ['NULL', 'VARCHAR', 'TEXT', 'NULL', null, 'null', false],
] as const)(
  'RV03 %s/%s owned default equality means actual stored value + storage class',
  (native, type, physicalType, raw, expected, storage, drift) => {
    const f = fixture(native, type);
    try {
      const field = f.document.tables[0]!.fields[1]!;
      if (type === 'CHAR') field.size = 5;
      if (type === 'DECIMAL') {
        field.size = 6;
        field.scale = 2;
      }
      f.apply();
      const physical = String(
        f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
      );
      const q = '"' + physical + '"';
      f.db.exec(
        'DROP TABLE ' +
          q +
          '; CREATE TABLE ' +
          q +
          '(ID TEXT NOT NULL,V ' +
          physicalType +
          ' DEFAULT (' +
          raw +
          '),UPDCOUNTER INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(ID)) STRICT',
      );
      f.db.prepare('INSERT INTO ' + q + '(ID,V) VALUES(?,?)').run('old', expected);
      const before = f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all();
      const plan = f.inspect();
      expect(plan.flatMap((change) => change.errors)).toEqual([]);
      expect(plan[0]!.differences.some((text) => text.startsWith('初期値変更: V'))).toBe(drift);
      expect(f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all()).toEqual(before);
      // Force both equivalent and drifted cases through table-clause retention.
      f.document.tables[0]!.attributes.UpdateCounter = 'NEXT_COUNTER';
      expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
      f.apply();
      f.db.exec('INSERT INTO ' + q + "(ID) VALUES('new')");
      const read = f.db.prepare('SELECT V,typeof(V) AS storage FROM ' + q + ' ORDER BY ID');
      read.setReadBigInts(true);
      expect(read.all()).toEqual([
        { V: expected, storage },
        { V: expected, storage },
      ]);
      if (!drift)
        expect(
          String(f.db.prepare('SELECT sql FROM sqlite_master WHERE name=?').get(physical)!.sql),
        ).toContain('DEFAULT (' + raw + ')');
    } finally {
      f.db.close();
    }
  },
);

test.each([
  'TIME(DATE(NULL))',
  "TIMESTAMP(TIMESTAMP('2028-02-29 12:30:45'), TIME('01.23'))",
  'DATE(TIME(NULL))',
  'TIMESTAMP(DATE(NULL))',
  'TIMESTAMP(TIME(NULL))',
  'TIMESTAMP(TIME(NULL),NULL)',
  'TIMESTAMP(TIMESTAMP(NULL),NULL)',
  'TIMESTAMP(NULL,DATE(NULL))',
  'TIMESTAMP(NULL,TIMESTAMP(NULL))',
  'TIMESTAMP(NULL,TIME(DATE(NULL)))',
  "TIME(DATE '2028-02-29')",
  'DATE(TRUE)',
  "TIME(X'00')",
  'TIMESTAMP(CURRENT_DATE)',
  'TIME(CURRENT_DATE)',
  'DATE(CURRENT_TIME)',
])(
  'RV05 invalid constructor types refuse before evaluation with all stored state unchanged: %s',
  (expression) => {
    const type = expression.startsWith('DATE(')
      ? 'DATE'
      : expression.startsWith('TIME(')
        ? 'TIME'
        : 'TIMESTAMP';
    const baseline =
      type === 'DATE'
        ? "DATE('2028-02-29')"
        : type === 'TIME'
          ? "TIME('01.23')"
          : "TIMESTAMP('2028-02-29 12:30:45')";
    const f = fixture(baseline, type);
    try {
      f.apply();
      const physical = String(
        f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
      );
      f.db.exec('INSERT INTO "' + physical + "\"(ID) VALUES('kept')");
      f.document.tables[0]!.fields[1]!.attributes.Default = expression;
      const snapshot = () => ({
        schema: f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all(),
        bindings: f.db.prepare('SELECT * FROM xtea_table_bindings').all(),
        rows: f.db.prepare('SELECT rowid,* FROM "' + physical + '"').all(),
      });
      const before = snapshot();
      const errors = f
        .inspect()
        .flatMap((change) => change.errors)
        .join();
      expect(errors).toContain('引数の型');
      expect(errors).not.toContain('locale');
      expect(snapshot()).toEqual(before);
      expect(() => f.apply()).toThrow(/引数の型/);
      expect(snapshot()).toEqual(before);
    } finally {
      f.db.close();
    }
  },
);
test.each([
  ['TIME(TIMESTAMP(NULL))', 'TIME'],
  ['DATE(TIMESTAMP(NULL))', 'DATE'],
  ['DATE(DATE(NULL))', 'DATE'],
  ['TIME(TIME(NULL))', 'TIME'],
  ['TIMESTAMP(TIMESTAMP(NULL))', 'TIMESTAMP'],
  ['TIMESTAMP(DATE(NULL),TIME(NULL))', 'TIMESTAMP'],
  ["TIMESTAMP(NULL,TIME('01.23'))", 'TIMESTAMP'],
  ["TIMESTAMP(DATE('2028-02-29'),NULL)", 'TIMESTAMP'],
] as const)(
  'RV05 valid typed/untyped NULL construction remains available: %s',
  (expression, type) => {
    const f = fixture(expression, type);
    try {
      expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
      f.apply();
      const physical = String(
        f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
      );
      f.db.exec('INSERT INTO "' + physical + "\"(ID) VALUES('new')");
      expect(f.db.prepare('SELECT V,typeof(V) AS storage FROM "' + physical + '"').get()).toEqual({
        V: null,
        storage: 'null',
      });
    } finally {
      f.db.close();
    }
  },
);

test.each([
  ['TIMESTAMP(020280229123045)', 'TIMESTAMP', '2028-02-29 12:30:45'],
  ['TIMESTAMP(+020280229123045)', 'TIMESTAMP', '2028-02-29 12:30:45'],
  ['TIMESTAMP(00000000020280229123045)', 'TIMESTAMP', '2028-02-29 12:30:45'],
  ['TIMESTAMP(020280229123045.)', 'TIMESTAMP', '2028-02-29 12:30:45'],
  ["TIMESTAMP('20280229123045')", 'TIMESTAMP', '2028-02-29 12:30:45'],
  ["TIMESTAMP('09990101000000')", 'TIMESTAMP', '0999-01-01 00:00:00'],
  ['DATE(02028060)', 'DATE', '7522-08-22'],
  ['DATE(0000002)', 'DATE', '1970-01-02'],
  ['DATE(+0000002)', 'DATE', '1970-01-02'],
  ['DATE(0002.900)', 'DATE', '1970-01-02'],
  ['DATE(0002e0)', 'DATE', '1970-01-02'],
  ["DATE('2028060')", 'DATE', '2028-02-29'],
  ["TIME('01.23')", 'TIME', '01:23:00'],
  ['DATE(TIMESTAMP(020280229123045))', 'DATE', '2028-02-29'],
  ['TIME(TIMESTAMP(020280229123045))', 'TIME', '12:30:45'],
  ["TIMESTAMP(DATE(0002),TIME('01.23'))", 'TIMESTAMP', '1970-01-02 01:23:00'],
] as const)(
  'RV04 %s uses the operand value/kind for omitted INSERTs',
  (expression, type, expected) => {
    const f = fixture(expression, type);
    try {
      const before = f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all();
      expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
      expect(f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all()).toEqual(before);
      expect(f.document.tables[0]!.fields[1]!.attributes.Default).toBe(expression);
      f.apply();
      const physical = String(
        f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
      );
      f.db.exec('INSERT INTO "' + physical + "\"(ID) VALUES('new')");
      expect(f.db.prepare('SELECT V,typeof(V) AS storage FROM "' + physical + '"').get()).toEqual({
        V: expected,
        storage: 'text',
      });
      expect(f.inspect()[0]!.destructive).toBe(false);
    } finally {
      f.db.close();
    }
  },
);
test.each([
  ["TIMESTAMP('020280229123045')", 'TIMESTAMP'],
  ["TIMESTAMP('+20280229123045')", 'TIMESTAMP'],
  ["TIMESTAMP('00000000020280229123045')", 'TIMESTAMP'],
  ['TIMESTAMP(09990101000000)', 'TIMESTAMP'],
  ['TIMESTAMP(020280229123045.0)', 'TIMESTAMP'],
  ['TIMESTAMP(020280229123045.00)', 'TIMESTAMP'],
  ['TIMESTAMP(020280229123045e0)', 'TIMESTAMP'],
  ['TIMESTAMP(020280229123045.0e0)', 'TIMESTAMP'],
  ["DATE('0000002')", 'DATE'],
  ['TIME(01.23)', 'TIME'],
  ['TIME(1.23e0)', 'TIME'],
  ["TIMESTAMP('2028-02-29',01.23)", 'TIMESTAMP'],
  ["TIMESTAMP(020280229,'12:30:45')", 'TIMESTAMP'],
  ['TIMESTAMP(NULL,01.23)', 'TIMESTAMP'],
  ['TIMESTAMP(020280229,NULL)', 'TIMESTAMP'],
] as const)(
  'RV04 %s is not reinterpreted as a valid timestamp/string clock',
  (expression, type) => {
    const baseline =
      type === 'TIMESTAMP'
        ? "TIMESTAMP('2028-02-29 12:30:45')"
        : type === 'DATE'
          ? "DATE('2028-02-29')"
          : "TIME('01.23')";
    const f = fixture(baseline, type);
    try {
      f.apply();
      const physical = String(
        f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
      );
      f.db.exec('INSERT INTO "' + physical + "\"(ID) VALUES('old')");
      f.document.tables[0]!.fields[1]!.attributes.Default = expression;
      const snapshot = () => ({
        schema: f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all(),
        bindings: f.db.prepare('SELECT * FROM xtea_table_bindings').all(),
        rows: f.db.prepare('SELECT rowid,* FROM "' + physical + '"').all(),
      });
      const before = snapshot();
      const errors = f
        .inspect()
        .flatMap((change) => change.errors)
        .join();
      expect(errors).toContain('V: SQLiteで安全に解釈できない既定値SQL');
      if (expression.startsWith('TIME(')) expect(errors).toContain('TIME(number)');
      expect(snapshot()).toEqual(before);
      expect(() => f.apply()).toThrow(/既定値SQL/);
      expect(snapshot()).toEqual(before);
    } finally {
      f.db.close();
    }
  },
);

test.each([
  ["DATE('2028-02-29')", 'DATE', '2028-02-29'],
  ["DATE('2/29/2028')", 'DATE', '2028-02-29'],
  ["DATE('29.02.2028')", 'DATE', '2028-02-29'],
  ["DATE('2028060')", 'DATE', '2028-02-29'],
  ['DATE(1)', 'DATE', '1970-01-01'],
  ['DATE(2.9)', 'DATE', '1970-01-02'],
  ['DATE(1.999999999999999999e0)', 'DATE', '1970-01-02'],
  ['DATE(1.999999999999999999)', 'DATE', '1970-01-01'],
  ["DATE(TIMESTAMP('2028-02-29 12:30:00'))", 'DATE', '2028-02-29'],
  ["TIME('12:30')", 'TIME', '12:30:00'],
  ["TIME('12.30.45')", 'TIME', '12:30:45'],
  ["TIME('1:30 PM')", 'TIME', '13:30:00'],
  ["TIME('12:15 AM')", 'TIME', '00:15:00'],
  ["TIME(TIMESTAMP('2028-02-29-12.30.45.123'))", 'TIME', '12:30:45'],
  ["TIMESTAMP('20280229123045')", 'TIMESTAMP', '2028-02-29 12:30:45'],
  ['TIMESTAMP(20280229123045)', 'TIMESTAMP', '2028-02-29 12:30:45'],
  ["TIMESTAMP('2028-02-29-12.30.45.123')", 'TIMESTAMP', '2028-02-29 12:30:45.123'],
  ["TIMESTAMP(DATE('2028-02-29'), TIME('12:30:45'))", 'TIMESTAMP', '2028-02-29 12:30:45'],
  ["{d '2028-02-29'}", 'DATE', '2028-02-29'],
  ["{t '12:30:45'}", 'TIME', '12:30:45'],
  ["{ts '2028-02-29 12:30:45.123'}", 'TIMESTAMP', '2028-02-29 12:30:45.123'],
  ['DATE(NULL)', 'DATE', null],
  ['TIMESTAMP(NULL,NULL)', 'TIMESTAMP', null],
] as const)(
  'original context-free default %s is materialized without executing imported SQL',
  (expression, type, expected) => {
    const f = fixture(expression, type);
    try {
      expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
      f.apply();
      const physical = String(
        f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
      );
      f.db.exec('INSERT INTO "' + physical + "\"(ID) VALUES('new')");
      expect(f.db.prepare('SELECT V FROM "' + physical + '"').get()!.V).toBe(expected);
      expect(f.inspect()[0]!.destructive).toBe(false);
    } finally {
      f.db.close();
    }
  },
);
test.each([
  'CURRENT DATE',
  'CURRENT TIME',
  'CURRENT TIMESTAMP',
  'DATE(CURRENT_TIMESTAMP)',
  'TIME(CURRENT_TIMESTAMP)',
  'TIMESTAMP(CURRENT_DATE,CURRENT_TIME)',
])('original dynamic temporal spelling stays dynamic: %s', (expression) => {
  const type =
    expression.startsWith('DATE(') || expression === 'CURRENT DATE'
      ? 'DATE'
      : expression.startsWith('TIME(') || expression === 'CURRENT TIME'
        ? 'TIME'
        : 'TIMESTAMP';
  const f = fixture(expression, type);
  try {
    expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
    f.apply();
    const physical = String(
      f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
    );
    expect(
      f.db
        .prepare('PRAGMA table_info("' + physical + '")')
        .all()
        .find((column) => column.name === 'V')!.dflt_value,
    ).toBe('CURRENT_' + type);
  } finally {
    f.db.close();
  }
});
test.each([
  'USER',
  'CURRENT_USER',
  'SESSION_USER',
  'CURRENT_ROLE',
  'CURRENT SCHEMA',
  'CURRENT SQLID',
])(
  'original DB register %s is not guessed from a Web identity (D15 explicit DB context decision)',
  (expression) => {
    const f = fixture("'baseline'");
    f.document.tables[0]!.fields[1]!.size = 200; // native schema register requires width >=128
    try {
      f.apply();
      const physical = String(
        f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
      );
      f.db.exec('INSERT INTO "' + physical + "\"(ID) VALUES('kept')");
      f.document.tables[0]!.fields[1]!.attributes.Default = expression;
      const snapshot = () => ({
        schema: f.db.prepare('SELECT * FROM sqlite_master').all(),
        bindings: f.db.prepare('SELECT * FROM xtea_table_bindings').all(),
        rows: f.db.prepare('SELECT rowid,* FROM "' + physical + '"').all(),
      });
      const before = snapshot();
      expect(
        f
          .inspect()
          .flatMap((change) => change.errors)
          .join(),
      ).toContain('D15');
      expect(() => f.apply()).toThrow(/D15/);
      expect(snapshot()).toEqual(before);
    } finally {
      f.db.close();
    }
  },
);
test.each(['DATE(APP.MY_DATE())', "DATE(UPPER('2028-02-29'))", 'DATE(ACOS(0))'])(
  'open native constructor expression %s stays visibly refused without mutation (not a claim of invalid original SQL)',
  (expression) => {
    const f = fixture('NULL', 'DATE');
    try {
      f.apply();
      const physical = String(
        f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
      );
      f.db.exec('INSERT INTO "' + physical + "\"(ID) VALUES('kept')");
      f.document.tables[0]!.fields[1]!.attributes.Default = expression;
      const snapshot = () => ({
        schema: f.db.prepare('SELECT * FROM sqlite_master').all(),
        bindings: f.db.prepare('SELECT * FROM xtea_table_bindings').all(),
        rows: f.db.prepare('SELECT rowid,* FROM "' + physical + '"').all(),
      });
      const before = snapshot();
      expect(
        f
          .inspect()
          .flatMap((change) => change.errors)
          .join(),
      ).toMatch(/E18|循環小数/);
      expect(() => f.apply()).toThrow(/E18|循環小数/);
      expect(snapshot()).toEqual(before);
    } finally {
      f.db.close();
    }
  },
);
test.each([
  "DATE('February 29, 2028')",
  "TIME('午後1時30分')",
  "TIMESTAMP('29 février 2028 13:30:00')",
])(
  'original localized value %s requires explicit DB territory, never the host locale',
  (expression) => {
    const f = fixture(
      'NULL',
      expression.startsWith('TIMESTAMP')
        ? 'TIMESTAMP'
        : expression.startsWith('TIME')
          ? 'TIME'
          : 'DATE',
    );
    try {
      f.apply();
      const physical = String(
        f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
      );
      f.db.exec('INSERT INTO "' + physical + "\"(ID) VALUES('kept')");
      f.document.tables[0]!.fields[1]!.attributes.Default = expression;
      const snapshot = () => ({
        schema: f.db.prepare('SELECT * FROM sqlite_master').all(),
        bindings: f.db.prepare('SELECT * FROM xtea_table_bindings').all(),
        rows: f.db.prepare('SELECT rowid,* FROM "' + physical + '"').all(),
      });
      const before = snapshot();
      expect(
        f
          .inspect()
          .flatMap((change) => change.errors)
          .join(),
      ).toContain('DB日時context');
      expect(() => f.apply()).toThrow(/D15/);
      expect(snapshot()).toEqual(before);
    } finally {
      f.db.close();
    }
  },
);

for (const imported of ['authored', 'sql', 'native'] as const)
  test.each([
    ["DATE(LENGTH('🙂'))", 'DATE', '1970-01-02'],
    ['DATE(LENGTH(4))', 'DATE', '1970-01-04'],
    ["DATE(LENGTH(DATE('2028-02-29')))", 'DATE', '1970-01-04'],
    ["DATE(SUBSTR('🙂2028-02-29',3,10))", 'DATE', '2028-02-29'],
    ["DATE({fn SUBSTRING('🙂2028-02-29',3,10)})", 'DATE', '2028-02-29'],
    ["DATE(LOCATE('2','🙂2028'))", 'DATE', '1970-01-03'],
    ["DATE(LOCATE('','abc',NULL))", 'DATE', '1970-01-01'],
    ["DATE(TRIM(' 2028-02-29 '))", 'DATE', '2028-02-29'],
    ["DATE(TRIM(BOTH 'x' FROM 'x2028-02-29x'))", 'DATE', '2028-02-29'],
    ["DATE(TRIM(LEADING FROM ' 2028-02-29'))", 'DATE', '2028-02-29'],
    ["DATE(RTRIM('2028-02-29 '))", 'DATE', '2028-02-29'],
    ['DATE(LENGTH(CAST(NULL AS VARCHAR(10))))', 'DATE', null],
    ['DATE(SUBSTR(CAST(NULL AS VARCHAR(5)),0))', 'DATE', null],
    ['DATE(SUBSTR(CAST(NULL AS VARCHAR(5)),-1,999))', 'DATE', null],
    ['DATE(SUBSTR(CAST(NULL AS VARCHAR(5)),2147483648,1))', 'DATE', null],
    ["DATE(SUBSTR('abc',NULL,2147483648))", 'DATE', null],
    ["DATE(LOCATE(CAST(NULL AS VARCHAR(5)),'abc',0))", 'DATE', null],
    ["DATE(LOCATE('a',CAST(NULL AS VARCHAR(5)),-1))", 'DATE', null],
    ["DATE(TRIM(CAST(NULL AS CHAR(1)) FROM 'abc'))", 'DATE', null],
    ['DATE(CAST(NULL AS INTEGER)/0)', 'DATE', null],
    ['DATE(CAST(CAST(2 AS SMALLINT) AS INTEGER))', 'DATE', '1970-01-02'],
    ["DATE(CAST(CAST('2.9' AS SMALLINT) AS INTEGER))", 'DATE', '1970-01-02'],
    ['DATE(CAST(CAST(2 AS CHAR(2)) AS INTEGER))', 'DATE', '1970-01-02'],
    ['DATE(CAST(CAST(02 AS CHAR(1)) AS INTEGER))', 'DATE', '1970-01-02'],
    ['DATE(LENGTH(CAST(02 AS CHAR(1))))', 'DATE', '1970-01-01'],
    ["DATE(CAST(DATE('0001-01-01') AS VARCHAR(10)))", 'DATE', '0001-01-01'],
    ["DATE(CAST(DATE('1582-10-10') AS VARCHAR(10)))", 'DATE', '1582-10-10'],
    ["TIME(CAST(TIME('24:00:00') AS VARCHAR(8)))", 'TIME', '00:00:00'],
    [
      "DATE(CAST(CASE WHEN TRUE THEN DATE('1582-10-10') ELSE DATE('2028-02-29') END AS CHAR(10)))",
      'DATE',
      '1582-10-10',
    ],
    [
      "TIME(CAST(CASE WHEN TRUE THEN TIME('24:00:00') ELSE TIME('12:30:45') END AS CHAR(8)))",
      'TIME',
      '00:00:00',
    ],
    ['DATE(CAST(CAST(NULL AS DATE) AS CHAR(10)))', 'DATE', null],
    ['TIME(CAST(CAST(NULL AS TIME) AS CHAR(8)))', 'TIME', null],
    ["DATE(LENGTH(CAST({d '2028-2-29'} AS VARCHAR(10))))", 'DATE', '1970-01-10'],
    ["DATE(LENGTH(CAST({t '1.02'} AS VARCHAR(8))))", 'DATE', '1970-01-08'],
    ["TIME(CAST({t '24.00.00'} AS VARCHAR(8)))", 'TIME', '00:00:00'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE CAST(99999 AS DECIMAL(2,0)) END)', 'DATE', '1970-01-02'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE CAST(1/0 AS INTEGER) END)', 'DATE', '1970-01-02'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE LENGTH(DATE(1/0)) END)', 'DATE', '1970-01-02'],
    ["DATE('2028-' || '02-29')", 'DATE', '2028-02-29'],
    ["DATE('1'||'2'+3)", 'DATE', '1970-01-15'],
    ["DATE('1'+2)", 'DATE', '1970-01-03'],
    ["DATE(('1.99'+1.0)*100)", 'DATE', '1970-10-26'],
    ['DATE(CAST(1 AS INTEGER))', 'DATE', '1970-01-01'],
    ["DATE(CAST('2.9' AS INTEGER)*2)", 'DATE', '1970-01-04'],
    ["DATE(CAST('2028-02-29 padding' AS VARCHAR(10)))", 'DATE', '2028-02-29'],
    ["DATE(CAST('2028-02-29' AS CHAR(12)))", 'DATE', '2028-02-29'],
    ["DATE(CAST(' 2028-02-29 ' AS DATE))", 'DATE', '2028-02-29'],
    ["TIME(CAST(TIMESTAMP('2028-02-29 24:00:00') AS TIME))", 'TIME', '00:00:00'],
    ["TIMESTAMP(CAST(DATE('2028-02-29') AS TIMESTAMP))", 'TIMESTAMP', '2028-02-29 00:00:00'],
    [
      'DATE(1000000000000000000000000000001/2-499999999999999999999999999999+0.5)',
      'DATE',
      '1970-01-01',
    ],
    [
      'DATE(CAST(1000000000000000000000000000001 AS DECIMAL(31,0))/2-499999999999999999999999999999+0.5)',
      'DATE',
      '1970-01-01',
    ],
    [
      'DATE((CASE WHEN TRUE THEN 1000000000000000000000000000001 ELSE CAST(NULL AS DECIMAL(31,0)) END)/2-499999999999999999999999999999+0.5)',
      'DATE',
      '1970-01-01',
    ],
    [
      'DATE(COALESCE(CAST(NULL AS DECIMAL(31,0)),1000000000000000000000000000001)/2-499999999999999999999999999999+0.5)',
      'DATE',
      '1970-01-01',
    ],
    [
      "DATE('1000000000000000000000000000001'/CAST(2 AS DECIMAL(31,0))-499999999999999999999999999999+0.5)",
      'DATE',
      '1970-01-01',
    ],
    [
      "DATE(1000000000000000000000000000001/'2'-499999999999999999999999999999+0.5)",
      'DATE',
      '1970-01-01',
    ],
    [
      'DATE(1000000000000000000000000000001/2.0-499999999999999999999999999999+0.5)',
      'DATE',
      '1970-01-01',
    ],
    ['DATE(CAST(NULL AS DECIMAL(31,0))/2)', 'DATE', null],
    ['DATE((5/2)+1)', 'DATE', '1970-01-03'],
    ['DATE((5e0/2)+1)', 'DATE', '1970-01-03'],
    ["TIMESTAMP(CAST(DATE('1582-10-10') AS TIMESTAMP))", 'TIMESTAMP', '1582-10-20 00:00:00'],
    ["DATE('1582-10-10')", 'TIMESTAMP', '1582-10-20 00:00:00'],
    ["DATE(TIMESTAMP('1582-10-10 24:00:00'))", 'DATE', '1582-10-20'],
    ["DATE('1582-10-10 24:00:00')", 'DATE', '1582-10-10'],
    ["TIMESTAMP('1582-10-10',TIME('24:00:00'))", 'TIMESTAMP', '1582-10-20 24:00:00'],
    ["TIMESTAMP(DATE('1582-10-10'),TIME('24:00:00'))", 'TIMESTAMP', '1582-10-10 24:00:00'],
    ["TIMESTAMP(CAST('1582-10-10' AS DATE),TIME('24:00:00'))", 'TIMESTAMP', '1582-10-10 24:00:00'],
    ["TIMESTAMP('1582-10-04',TIME('24:00:00'))", 'TIMESTAMP', '1582-10-04 24:00:00'],
    ["TIMESTAMP('1582-10-05',TIME('24:00:00'))", 'TIMESTAMP', '1582-10-15 24:00:00'],
    ["TIMESTAMP('1582-10-14',TIME('24:00:00'))", 'TIMESTAMP', '1582-10-24 24:00:00'],
    ["TIMESTAMP('1582-10-15',TIME('24:00:00'))", 'TIMESTAMP', '1582-10-15 24:00:00'],
    ["TIMESTAMP('10/10/1582',TIME('24:00:00'))", 'TIMESTAMP', '1582-10-20 24:00:00'],
    ["TIMESTAMP('10.10.1582',TIME('24:00:00'))", 'TIMESTAMP', '1582-10-20 24:00:00'],
    ['DATE(4.0/3)', 'DATE', '1970-01-01'],
    ['DATE((4.0/3)*3)', 'DATE', '1970-01-03'],
    ['DATE(CAST(0.1/3 AS DECIMAL(10,5))*1000)', 'DATE', '1970-02-02'],
    ['DATE(((-4.0/3)*3)+5)', 'DATE', '1970-01-01'],
    ['DATE((CAST(4 AS DECIMAL(31,0))/3)*6)', 'DATE', '1970-01-06'],
    ['DATE(CAST(4.0/3 AS DECIMAL(31,29))*3)', 'DATE', '1970-01-03'],
    ['DATE(SQRT(4))', 'DATE', '1970-01-02'],
    ['DATE(ABSVAL(-2))', 'DATE', '1970-01-02'],
    ['DATE(MOD(8,3))', 'DATE', '1970-01-02'],
    ['DATE(COALESCE(NULL,2))', 'DATE', '1970-01-02'],
    ['DATE(VALUE(NULL,2))', 'DATE', '1970-01-02'],
    [
      "DATE(NULLIF(CAST('2028-02-29' AS VARCHAR(10)),CAST('2028-02-29' AS CHAR(12))))",
      'DATE',
      null,
    ],
    [
      "DATE(NULLIF(CAST('2028-02-29' AS CHAR(12)),CAST('2028-02-29' AS VARCHAR(10))))",
      'DATE',
      null,
    ],
    [
      "DATE(NULLIF(CAST('2028-02-29' AS VARCHAR(10)),CAST('2030-03-01' AS CHAR(12))))",
      'DATE',
      '2028-02-29',
    ],
    [
      "DATE(NULLIF(CAST('2028-02-29' AS VARCHAR(10)),CAST(NULL AS CHAR(12))))",
      'DATE',
      '2028-02-29',
    ],
    [
      'DATE(COALESCE(CAST(2 AS DECIMAL(31,1)),CAST(1000000000000000000000000000000 AS DECIMAL(31,0))))',
      'DATE',
      '1970-01-02',
    ],
    ["DATE(CASE WHEN 'a' BETWEEN 'a\t' AND 'z' THEN 2 ELSE 3 END)", 'DATE', '1970-01-02'],
    ["DATE(CASE WHEN 'a'>'a\t' THEN 2 ELSE 3 END)", 'DATE', '1970-01-02'],
    ["DATE(CASE WHEN 'a\t'<'a' THEN 2 ELSE 3 END)", 'DATE', '1970-01-02'],
    ["DATE(CASE WHEN CHAR(DOUBLE(0)*-1) LIKE '0.0%' THEN 2 ELSE 3 END)", 'DATE', '1970-01-02'],
    ['DATE(LENGTH(TRIM(CHAR(DOUBLE(0)*-1))))', 'DATE', '1970-01-03'],
    ["DATE(LENGTH(TRIM(CHAR(DOUBLE('-0.0')))))", 'DATE', '1970-01-03'],
    [
      'DATE(CASE WHEN TRUE THEN 2 ELSE (9999999999999999999999999999999+1)-9999999999999999999999999999999 END)',
      'DATE',
      '1970-01-02',
    ],
    ['DATE(NULLIF(2,2))', 'DATE', null],
    ['DATE(NULLIF(2,3))', 'DATE', '1970-01-02'],
    ['DATE(CASE WHEN TRUE THEN 1 ELSE 2 END)', 'DATE', '1970-01-01'],
    ['DATE(CASE WHEN true THEN 2 ELSE 3 END)', 'DATE', '1970-01-02'],
    ['DATE(CASE WHEN 9007199254740993=9007199254740992e0 THEN 2 ELSE 3 END)', 'DATE', '1970-01-02'],
    ['DATE(CASE WHEN NULL THEN 9 ELSE 2 END)', 'DATE', '1970-01-02'],
    ['DATE(CASE 10 WHEN 9 THEN 99 WHEN 10 THEN 2 ELSE 3 END)', 'DATE', '1970-01-02'],
    ['DATE(CASE WHEN (1+1=2) AND NOT (NULL IS NOT NULL) THEN 2 ELSE 3 END)', 'DATE', '1970-01-02'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE 1/0 END)', 'DATE', '1970-01-02'],
    ['DATE(CASE WHEN TRUE THEN CAST(NULL AS INTEGER) ELSE 1 END)', 'DATE', null],
    ['DATE(CASE WHEN 2 IN (1,2,CAST(NULL AS INTEGER)) THEN 2 ELSE 3 END)', 'DATE', '1970-01-02'],
    [
      'DATE(CASE WHEN 2 NOT IN (1,3,CAST(NULL AS INTEGER)) THEN 2 ELSE 3 END)',
      'DATE',
      '1970-01-03',
    ],
    ['DATE(CASE WHEN 2 BETWEEN 1 AND 2 THEN 2 ELSE 3 END)', 'DATE', '1970-01-02'],
    ['DATE(CASE WHEN 2 NOT BETWEEN 3 AND 4 THEN 2 ELSE 3 END)', 'DATE', '1970-01-02'],
    ['DATE(CASE 2 WHEN 1,2 THEN 2 ELSE 3 END)', 'DATE', '1970-01-02'],
    ['DATE(CASE 2 WHEN IN (1,2) THEN 2 ELSE 3 END)', 'DATE', '1970-01-02'],
    ['DATE(CASE 2 WHEN BETWEEN 1 AND 3 THEN 2 ELSE 3 END)', 'DATE', '1970-01-02'],
    ['DATE(CASE WHEN FALSE AND 1/0=0 THEN 2 ELSE 3 END)', 'DATE', '1970-01-03'],
    ['DATE(CASE WHEN TRUE OR 1/0=0 THEN 2 ELSE 3 END)', 'DATE', '1970-01-02'],
    ["DATE({fn CONCAT('2028-','02-29')})", 'DATE', '2028-02-29'],
    ["DATE(LENGTH({fn CONCAT(SUBSTR('🙂',1,1),SUBSTR('🙂',2,1))}))", 'DATE', '1970-01-02'],
    ["DATE({fn CONCAT(CAST(NULL AS VARCHAR(10)),'x')})", 'DATE', null],
    ['DATE(SYSFUN.LN(1)+2)', 'DATE', '1970-01-02'],
    ['DATE(SYSFUN.LOG(10)+1)', 'DATE', '1970-01-03'],
    ['DATE({fn LOG(10)}+1)', 'DATE', '1970-01-03'],
    ['DATE(SYSFUN.LN(NULL))', 'DATE', null],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.LOG(-1) END)', 'DATE', '1970-01-02'],
    ['DATE(SYSFUN.EXP(1))', 'DATE', '1970-01-02'],
    ['DATE({fn EXP(1)})', 'DATE', '1970-01-02'],
    ['DATE(SYSFUN.EXP(NULL))', 'DATE', null],
    ['DATE(SYSFUN.EXP(-1000)+2)', 'DATE', '1970-01-02'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.EXP(1000) END)', 'DATE', '1970-01-02'],
    ['DATE(SYSFUN.RAND(0)*10+1)', 'DATE', '1970-01-08'],
    ['DATE({fn RAND(1)}*10+1)', 'DATE', '1970-01-08'],
    ['DATE(SYSFUN.RAND(NULL))', 'DATE', null],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.RAND(1/0) END)', 'DATE', '1970-01-02'],
    [
      'DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.RAND(SYSFUN.DEGREES(1e308)) END)',
      'DATE',
      '1970-01-02',
    ],
    ['DATE(SYSFUN.PI())', 'DATE', '1970-01-03'],
    ['DATE({fn PI()})', 'DATE', '1970-01-03'],
    ['DATE(SYSFUN.CEIL(1.1))', 'DATE', '1970-01-02'],
    ['DATE({fn CEILING(1.1)})', 'DATE', '1970-01-02'],
    ['DATE(SYSFUN.FLOOR(2.9))', 'DATE', '1970-01-02'],
    ['DATE(SYSFUN.SIGN(-2)+3)', 'DATE', '1970-01-02'],
    ['DATE(SYSFUN.SIGN(CAST(NULL AS DOUBLE)))', 'DATE', null],
    ['DATE(SYSFUN.DEGREES(SYSFUN.PI()))', 'DATE', '1970-06-29'],
    ['DATE({fn RADIANS(180)})', 'DATE', '1970-01-03'],
    ['DATE(LENGTH(CHAR(SYSFUN.SIGN(2))))', 'DATE', '1970-01-11'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.DEGREES(1e308) END)', 'DATE', '1970-01-02'],
    [`DATE(CASE WHEN 'a' LIKE '${longPercentRun}' THEN 2 ELSE 3 END)`, 'DATE', '1970-01-02'],
    [`DATE(CASE WHEN '🙂' LIKE '${longPercentRun}__' THEN 2 ELSE 3 END)`, 'DATE', '1970-01-02'],
    [
      `DATE(CASE WHEN 'a%' LIKE '${longPercentRun}_!%' ESCAPE '!' THEN 2 ELSE 3 END)`,
      'DATE',
      '1970-01-02',
    ],
    [
      `DATE(CASE WHEN CAST(NULL AS VARCHAR(1)) LIKE '${longPercentRun}' THEN 2 ELSE 3 END)`,
      'DATE',
      '1970-01-03',
    ],
    [`DATE(CASE WHEN 'a' LIKE '${longPercentRun}___' THEN 2 ELSE 3 END)`, 'DATE', '1970-01-03'],
    ["DATE(CASE WHEN '🙂' LIKE '__' THEN 2 ELSE 3 END)", 'DATE', '1970-01-02'],
    ["DATE(CASE WHEN '🙂' NOT LIKE '_' THEN 2 ELSE 3 END)", 'DATE', '1970-01-02'],
    ["DATE(CASE 'a_b' WHEN LIKE 'a#_b' ESCAPE '#' THEN 2 ELSE 3 END)", 'DATE', '1970-01-02'],
    ["DATE(CASE WHEN 'abc' LIKE 'b#q' ESCAPE '#' THEN 2 ELSE 3 END)", 'DATE', '1970-01-03'],
    ["DATE(CASE WHEN 'abc' LIKE '%z#q' ESCAPE '#' THEN 2 ELSE 3 END)", 'DATE', '1970-01-03'],
    ["DATE(CASE WHEN '' LIKE '%' ESCAPE '%' THEN 2 ELSE 3 END)", 'DATE', '1970-01-02'],
    ["DATE(LENGTH(CAST('abc' AS CLOB)))", 'DATE', '1970-01-03'],
    ["DATE(LENGTH(CAST('abc' AS CLOB(2))))", 'DATE', '1970-01-02'],
    ["DATE(CAST(CAST('2028-02-29' AS CLOB) AS VARCHAR(10)))", 'DATE', '2028-02-29'],
    ["DATE(LENGTH(TRIM(CAST(' abc ' AS CLOB))))", 'DATE', '1970-01-03'],
    ["DATE(LENGTH(SUBSTR(CAST('🙂abc' AS CLOB),3,3)))", 'DATE', '1970-01-03'],
    ["DATE(LENGTH(COALESCE(CAST(NULL AS CLOB),CAST('abc' AS CLOB))))", 'DATE', '1970-01-03'],
    ["DATE(CASE WHEN CAST('abc' AS CLOB) LIKE 'a%' THEN 2 ELSE 3 END)", 'DATE', '1970-01-02'],
    ['DATE(LENGTH(CAST(TRUE AS CLOB(6))))', 'DATE', '1970-01-04'],
    ["DATE(CASE WHEN FALSE THEN DATE('2028-02-29') ELSE '2030-03-01' END)", 'DATE', '2030-03-01'],
    ["TIME(CASE WHEN FALSE THEN TIME('24:00:00') ELSE '01:02:03' END)", 'TIME', '01:02:03'],
    [
      "TIMESTAMP(CASE WHEN FALSE THEN TIMESTAMP('2028-02-29 01:02:03') ELSE '2030-03-01 02:03:04' END)",
      'TIMESTAMP',
      '2030-03-01 02:03:04',
    ],
    [
      "DATE(CASE WHEN (CASE WHEN FALSE THEN FALSE ELSE ' true ' END) THEN 2 ELSE 3 END)",
      'DATE',
      '1970-01-02',
    ],
    ["DATE(CASE WHEN CAST('UNKNOWN' AS BOOLEAN) IS NULL THEN 2 ELSE 3 END)", 'DATE', '1970-01-02'],
    ["TIME(CAST('24:'||'00:00' AS TIME))", 'TIME', '00:00:00'],
    ["DATE(CAST('1582-'||'10-10' AS DATE))", 'DATE', '1582-10-20'],
    ["TIME({fn CONCAT('24:','00:00')})", 'TIME', '00:00:00'],
    ["DATE(INTEGER('2.9'))", 'DATE', '1970-01-02'],
    ['DATE(INT(2))', 'DATE', '1970-01-02'],
    ['DATE(SMALLINT(2))', 'DATE', '1970-01-02'],
    ['DATE(BIGINT(2))', 'DATE', '1970-01-02'],
    ["DATE(DOUBLE('2.9'))", 'DATE', '1970-01-02'],
    ["DATE(DOUBLE('1')+CAST(1 AS REAL))", 'DATE', '1970-01-02'],
    ["DATE(DOUBLE(CAST('1' AS VARCHAR(20)))+DOUBLE(1))", 'DATE', '1970-01-02'],
    ["DATE(CAST(CAST('1' AS CLOB(20)) AS VARCHAR(20))+1)", 'DATE', '1970-01-02'],
    ["DATE(DOUBLE(CAST(CAST('1' AS CLOB(20)) AS VARCHAR(20)))+1)", 'DATE', '1970-01-02'],
    // SQLBinary.getLength(): byte count, never the dynamic callback's -2 tag.
    ["DATE(LENGTH(X'01020304')+3)", 'DATE', '1970-01-07'],
    ["DATE(LENGTH(X'')+1)", 'DATE', '1970-01-01'],
    ["DATE(LENGTH(X'ff')+1)", 'DATE', '1970-01-02'],
    ["DATE(LENGTH(X'ff0080')+1)", 'DATE', '1970-01-04'],
    ['DATE(LENGTH(CHAR(2)))', 'DATE', '1970-01-11'],
    ['DATE(LENGTH(CHAR(SMALLINT(2))))', 'DATE', '1970-01-06'],
    ['DATE(LENGTH(CHAR(BIGINT(2))))', 'DATE', '1970-01-20'],
    // G:6965–6973 -> CastNode:224–266: datatype-function length is
    // precision+1+(scale>0?1:0). TypeId:77–89 gives DOUBLE internal precision 52.
    // NumericTypeCompiler.getCastToCharWidth(54) is a separate implicit path.
    ['DATE(LENGTH(CHAR(DOUBLE(2))))', 'DATE', '1970-02-22'],
    ['DATE(LENGTH(CHAR(CAST(2 AS DECIMAL(4,0)))))', 'DATE', '1970-01-05'],
    ['DATE(LENGTH(CHAR(CAST(2 AS DECIMAL(4,2)))))', 'DATE', '1970-01-06'],
    ['DATE(LENGTH(CHAR(DOUBLE(2),54)))', 'DATE', '1970-02-23'],
    // CastNode:544–557 / 724–728 versus SQLReal:478–490: bind-folded
    // numeric constants differ from numeric row/expression DVDs. SQL CHAR ->
    // REAL is illegal (CharTypeCompiler:54–65); legal DOUBLE(string) stays double-first.
    [
      'DATE(CASE WHEN CAST(CAST(1.000000059604644775390625000001 AS REAL) AS DOUBLE)=1 THEN 2 ELSE 3 END)',
      'DATE',
      '1970-01-02',
    ],
    [
      "DATE(CASE WHEN CAST(CAST(DOUBLE('1.000000059604644775390625000001') AS REAL) AS DOUBLE)=1 THEN 2 ELSE 3 END)",
      'DATE',
      '1970-01-02',
    ],
    [
      'DATE(CASE WHEN CAST(CAST(1.000000059604644775390625000001+0 AS REAL) AS DOUBLE)=1.0000001192092896 THEN 2 ELSE 3 END)',
      'DATE',
      '1970-01-02',
    ],
    [
      "DATE(CASE WHEN CAST(CAST(DOUBLE('1.000000059604644775390625000001'||'') AS REAL) AS DOUBLE)=1 THEN 2 ELSE 3 END)",
      'DATE',
      '1970-01-02',
    ],
    ['DATE({fn LENGTH(CHAR(2))})', 'DATE', '1970-01-01'],
    ["DATE(LENGTH(VARCHAR('🙂')))", 'DATE', '1970-01-02'],
    ["DATE(YEAR(DATE('1970-01-01'))-1968)", 'DATE', '1970-01-02'],
    ["DATE(MONTH('2028-02-29'))", 'DATE', '1970-01-02'],
    ["DATE(DAY(DATE('1582-10-10')))", 'DATE', '1970-01-10'],
    ["DATE(HOUR(TIME('24:00:00')))", 'DATE', '1970-01-24'],
    ["DATE(MINUTE(TIME('01:02:03')))", 'DATE', '1970-01-02'],
    ["DATE(SECOND(TIMESTAMP('2028-02-29 24:00:00.5'))*4)", 'DATE', '1970-01-02'],
    ['DATE(YEAR(CAST(NULL AS DATE)))', 'DATE', null],
    ['DATE(SECOND(CAST(NULL AS TIMESTAMP)))', 'DATE', null],
    ['DATE(1+2)', 'DATE', '1970-01-03'],
    ['DATE(1+2*3)', 'DATE', '1970-01-07'],
    ['DATE((1+2)*3)', 'DATE', '1970-01-09'],
    ['DATE(ABS(-2))', 'DATE', '1970-01-02'],
    ['DATE(+(ABS(-2)))', 'DATE', '1970-01-02'],
    ['DATE(-(-2))', 'DATE', '1970-01-02'],
    ['DATE(5/2)', 'DATE', '1970-01-02'],
    ['DATE(5.0/2)', 'DATE', '1970-01-02'],
    ['DATE(2.9e0+0.1e0)', 'DATE', '1970-01-03'],
    ['DATE(ABS(NULL))', 'DATE', null],
    ['DATE(NULL+1)', 'DATE', null],
    ["DATE('0001001')", 'DATE', '0001-01-01'],
    ["DATE('0099365')", 'DATE', '0099-12-31'],
    ["DATE('1500365')", 'DATE', '1500-12-30'],
    ["DATE('1500366')", 'DATE', '1500-12-31'],
    ["DATE('1582277')", 'DATE', '1582-10-04'],
    ["DATE('1582278')", 'DATE', '1582-10-15'],
    ["DATE('1582355')", 'DATE', '1582-12-31'],
    ["TIME('24:00:00')", 'TIME', '24:00:00'],
    ["TIME('12 AM')", 'TIME', '24:00:00'],
    ["'12 AM'", 'TIME', '24:00:00'],
    ["TIME({ts '2028-02-29 24:00:00'})", 'TIME', '00:00:00'],
    ["{ts '2028-02-29 24:00:00'}", 'TIME', '00:00:00'],
    ["TIME('12:00 AM')", 'TIME', '24:00:00'],
    ["{t '24:00:00'}", 'TIME', '24:00:00'],
    ["TIMESTAMP('2028-02-29 24:00:00.123')", 'TIMESTAMP', '2028-02-29 24:00:00.123'],
    ["TIMESTAMP(DATE('2028-02-29'),TIME('12 AM'))", 'TIMESTAMP', '2028-02-29 24:00:00'],
    ["TIME(TIMESTAMP('2028-02-29 24:00:00.123'))", 'TIME', '00:00:00'],
    ["DATE(TIMESTAMP('2028-02-29 24:00:00'))", 'DATE', '2028-02-29'],
    ["TIMESTAMP('2028-02-29','24:00:00')", 'TIMESTAMP', '2028-02-29 00:00:00'],
    ["TIMESTAMP('2028-02-29',TIME('24:00:00'))", 'TIMESTAMP', '2028-02-29 24:00:00'],
  ] as const)(
    `1106a ${imported} %s: apply/add/copy/reopen/omitted INSERT share temporal values`,
    (expression, type, expected) => {
      const root = mkdtempSync(join(tmpdir(), 'xtea-default-temporal-'));
      const path = join(root, 'data.sqlite3');
      const f = fixture(expression, type, undefined, path);
      let db = f.db;
      try {
        definitionSource(f, expression, type, imported);
        const table = f.document.tables[0]!;
        expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
        f.apply();
        const physical = String(
          db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
        );
        const q = '"' + physical + '"';
        db.exec('INSERT INTO ' + q + "(ID) VALUES('before')");
        expect(db.prepare('SELECT V,typeof(V) AS storage FROM ' + q).get()).toEqual({
          V: expected,
          storage: expected === null ? 'null' : 'text',
        });
        // A new field exercises migration's missing-column DEFAULT copy path.
        table.fields.push({ ...table.fields[1]!, id: 'ADDED', name: 'Added' });
        table.attributes.UpdateCounter = 'NEXT_COUNTER';
        expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
        transaction(db, () => f.apply());
        expect(db.prepare('SELECT V,ADDED FROM ' + q).get()).toEqual({
          V: expected,
          ADDED: expected,
        });
        db.close();
        db = openDatabase(path);
        db.exec('INSERT INTO ' + q + "(ID) VALUES('after')");
        expect(
          db.prepare('SELECT V,ADDED,typeof(V) AS storage FROM ' + q + ' ORDER BY ID').all(),
        ).toEqual([
          { V: expected, ADDED: expected, storage: expected === null ? 'null' : 'text' },
          { V: expected, ADDED: expected, storage: expected === null ? 'null' : 'text' },
        ]);
        expect(
          inspectMigration(db, f.document, () => '').flatMap((change) => change.errors),
        ).toEqual([]);
        expect(inspectMigration(db, f.document, () => '')[0]!.destructive).toBe(false);
        const definition = JSON.parse(
          String(db.prepare('SELECT definition FROM xtea_table_bindings').get()!.definition),
        );
        expect(definition.fields[1].attributes.Default).toBe(table.fields[1]!.attributes.Default);
        if (imported === 'native') expect(definition.attributes.Custom).toBe('kept');
      } finally {
        if (db.isOpen) db.close();
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

for (const imported of ['authored', 'sql', 'native'] as const)
  test.each([
    [
      "DATE(CASE WHEN CURRENT_DATE=DATE('2028-02-29') THEN N'1500365' ELSE N'1582278' END)",
      'DATE',
      '1500-12-30',
      '1582-10-15',
    ],
    [
      "DATE(CASE WHEN CAST(CURRENT_DATE AS CHAR(12))='2028-02-29' THEN DATE('1500-12-30') ELSE CURRENT_DATE END)",
      'DATE',
      '1500-12-30',
      '2030-03-01',
    ],
    [
      "DATE(CASE WHEN CURRENT_DATE=DATE('2028-02-29') THEN DATE('1500-12-30') ELSE CURRENT_DATE END)",
      'DATE',
      '1500-12-30',
      '2030-03-01',
    ],
    [
      'DATE(CASE YEAR(CURRENT_DATE) WHEN 2027,2028 THEN 2 ELSE 3 END)',
      'DATE',
      '1970-01-02',
      '1970-01-03',
    ],
    [
      'DATE(CASE WHEN YEAR(CURRENT_DATE) IN (2027,2028) THEN 2 ELSE 3 END)',
      'DATE',
      '1970-01-02',
      '1970-01-03',
    ],
    [
      'DATE(CASE WHEN YEAR(CURRENT_DATE) BETWEEN 2027 AND 2029 THEN 2 ELSE 3 END)',
      'DATE',
      '1970-01-02',
      '1970-01-03',
    ],
    [
      'DATE(CASE YEAR(CURRENT_DATE) WHEN NOT IN (2029,2030) THEN 2 ELSE 3 END)',
      'DATE',
      '1970-01-02',
      '1970-01-03',
    ],
    ['DATE(LENGTH(CHAR(DOUBLE(YEAR(CURRENT_DATE)))))', 'DATE', '1970-02-22', '1970-02-22'],
    [
      'DATE(LENGTH(CHAR(CAST(YEAR(CURRENT_DATE) AS DECIMAL(4,0)))))',
      'DATE',
      '1970-01-05',
      '1970-01-05',
    ],
    [
      'DATE(CASE WHEN CAST(CAST(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 1.000000059604644775390625000001 ELSE -1.000000059604644775390625000001 END AS REAL) AS DOUBLE)=1.0000001192092896 THEN 2 ELSE 3 END)',
      'DATE',
      '1970-01-02',
      '1970-01-03',
    ],
    [
      'DATE(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN CAST(CAST(1.000000059604644775390625000001 AS REAL) AS DOUBLE)+1 ELSE CAST(CAST(1.000000059604644775390625000001 AS REAL) AS DOUBLE)+2 END)',
      'DATE',
      '1970-01-02',
      '1970-01-03',
    ],
    [
      "DATE(DOUBLE(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN '1' ELSE '2' END)+1)",
      'DATE',
      '1970-01-02',
      '1970-01-03',
    ],
    [
      "DATE(DOUBLE(CAST(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN CAST('1' AS CLOB(20)) ELSE CAST('2' AS CLOB(20)) END AS VARCHAR(20)))+1)",
      'DATE',
      '1970-01-02',
      '1970-01-03',
    ],
    ['DATE(SECOND(CURRENT_TIMESTAMP)/2e0)', 'DATE', '1970-01-29', '1970-01-01'],
    ['DATE(MINUTE(CURRENT_TIME)+1)', 'DATE', '1970-03-01', '1970-01-03'],
    ["DATE({fn CONCAT(VARCHAR(CURRENT_DATE),'')})", 'DATE', '2028-02-29', '2030-03-01'],
    [
      "DATE(LENGTH({fn CONCAT(SUBSTR(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN '🙂x' ELSE '😀' END,1,1),SUBSTR(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN '🙂x' ELSE '😀' END,2))}))",
      'DATE',
      '1970-01-03',
      '1970-01-02',
    ],
    ['DATE(SYSFUN.CEIL(YEAR(CURRENT_DATE)-2026.5))', 'DATE', '1970-01-02', '1970-01-04'],
    ['DATE(SYSFUN.FLOOR(YEAR(CURRENT_DATE)-2026.5)+1)', 'DATE', '1970-01-02', '1970-01-04'],
    ['DATE(SYSFUN.SIGN(YEAR(CURRENT_DATE)-2029)+3)', 'DATE', '1970-01-02', '1970-01-04'],
    ['DATE({fn CEILING(YEAR(CURRENT_DATE)-2026.5)})', 'DATE', '1970-01-02', '1970-01-04'],
    [
      `DATE(CASE WHEN VARCHAR(CURRENT_DATE) LIKE '${longPercentRun}' THEN 2 ELSE 3 END)`,
      'DATE',
      '1970-01-02',
      '1970-01-02',
    ],
    [
      `DATE(CASE WHEN VARCHAR(CURRENT_DATE) LIKE '${longPercentRun}02-29' THEN 2 ELSE 3 END)`,
      'DATE',
      '1970-01-02',
      '1970-01-03',
    ],
    [
      `DATE(CASE WHEN (CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 'a%' ELSE 'ab' END) LIKE '${longPercentRun}_!%' ESCAPE '!' THEN 2 ELSE 3 END)`,
      'DATE',
      '1970-01-02',
      '1970-01-03',
    ],
    [
      `DATE(CASE WHEN (CASE WHEN YEAR(CURRENT_DATE)=2028 THEN CAST(NULL AS VARCHAR(10)) ELSE 'a' END) LIKE '${longPercentRun}' THEN 2 ELSE 3 END)`,
      'DATE',
      '1970-01-03',
      '1970-01-02',
    ],
    [
      `DATE(CASE WHEN (CASE WHEN YEAR(CURRENT_DATE)=2028 THEN '🙂' ELSE 'abc' END) LIKE '${longPercentRun}___' THEN 2 ELSE 3 END)`,
      'DATE',
      '1970-01-03',
      '1970-01-02',
    ],
    [
      "DATE(CASE WHEN (CASE WHEN YEAR(CURRENT_DATE)=2028 THEN '🙂' ELSE 'x' END) LIKE '__' THEN 2 ELSE 3 END)",
      'DATE',
      '1970-01-02',
      '1970-01-03',
    ],
    [
      "DATE(CASE WHEN (CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 'a_b' ELSE 'axb' END) LIKE 'a#_b' ESCAPE '#' THEN 2 ELSE 3 END)",
      'DATE',
      '1970-01-02',
      '1970-01-03',
    ],
    [
      "DATE(CASE WHEN (CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 'a#q' ELSE 'abc' END) LIKE (CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 'a##q' ELSE 'b#q' END) ESCAPE '#' THEN 2 ELSE 3 END)",
      'DATE',
      '1970-01-02',
      '1970-01-03',
    ],
    [
      'DATE(CAST(CAST(VARCHAR(CURRENT_DATE) AS CLOB) AS VARCHAR(10)))',
      'DATE',
      '2028-02-29',
      '2030-03-01',
    ],
    [
      "DATE(LENGTH(SUBSTR(CAST(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN '🙂ab' ELSE '🙂a' END AS CLOB(1K)),3)))",
      'DATE',
      '1970-01-02',
      '1970-01-01',
    ],
    [
      "DATE(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN DATE('2028-02-29') ELSE '2030-03-01' END)",
      'DATE',
      '2028-02-29',
      '2030-03-01',
    ],
    [
      "TIME(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN TIME('24:00:00') ELSE '01:02:03' END)",
      'TIME',
      '24:00:00',
      '01:02:03',
    ],
    [
      "TIMESTAMP(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN TIMESTAMP('2028-02-29 01:02:03') ELSE '2030-03-01 02:03:04' END)",
      'TIMESTAMP',
      '2028-02-29 01:02:03',
      '2030-03-01 02:03:04',
    ],
    [
      "DATE(CASE WHEN (CASE WHEN YEAR(CURRENT_DATE)=2028 THEN TRUE ELSE 'false' END) THEN 2 ELSE 3 END)",
      'DATE',
      '1970-01-02',
      '1970-01-03',
    ],
    [
      "DATE(CASE WHEN CAST(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 'unknown' ELSE 'true' END AS BOOLEAN) IS NULL THEN 2 ELSE 3 END)",
      'DATE',
      '1970-01-02',
      '1970-01-03',
    ],
    [
      "TIME(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN '24:00:00' ELSE '01:02:03' END)",
      'TIME',
      '00:00:00',
      '01:02:03',
    ],
    [
      "DATE(CAST(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN '1582-10-10' ELSE '1582-10-14' END AS DATE))",
      'DATE',
      '1582-10-20',
      '1582-10-24',
    ],
    [
      'DATE(SYSFUN.RAND(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 0 ELSE -1 END)*10+1)',
      'DATE',
      '1970-01-08',
      '1970-01-03',
    ],
    ['DATE(YEAR(CURRENT_DATE)-2026)', 'DATE', '1970-01-02', '1970-01-04'],
    ['DATE(DAY({fn CURDATE()}))', 'DATE', '1970-01-29', '1970-01-01'],
    ['DATE(HOUR({fn CURTIME()}))', 'DATE', '1970-01-23', '1970-01-01'],
    [
      "DATE(INTEGER(VARCHAR(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN '2' ELSE '3' END)))",
      'DATE',
      '1970-01-02',
      '1970-01-03',
    ],
    [
      'DATE((CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 1000000000000000000000000000001 ELSE 1000000000000000000000000000003 END)/2-499999999999999999999999999999+0.5)',
      'DATE',
      '1970-01-01',
      '1970-01-02',
    ],
    [
      'DATE(CASE WHEN CAST(YEAR(CURRENT_DATE) AS DECIMAL(31,0))+1000000000000000000000000000000=1000000000000000000000000002028 THEN 1 ELSE 2 END)',
      'DATE',
      '1970-01-01',
      '1970-01-02',
    ],
    [
      "DATE(LENGTH(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN CAST('🙂x' AS VARCHAR(3)) ELSE CAST('🙂' AS VARCHAR(2)) END))",
      'DATE',
      '1970-01-03',
      '1970-01-02',
    ],
    [
      "DATE(LOCATE('x',CASE WHEN YEAR(CURRENT_DATE)=2028 THEN CAST('🙂x' AS VARCHAR(3)) ELSE CAST('🙂yx' AS VARCHAR(4)) END))",
      'DATE',
      '1970-01-03',
      '1970-01-04',
    ],
    [
      "DATE(LENGTH(SUBSTR(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN CAST('🙂x' AS VARCHAR(3)) ELSE CAST('🙂yx' AS VARCHAR(4)) END,3)))",
      'DATE',
      '1970-01-01',
      '1970-01-02',
    ],
    [
      "DATE(CASE WHEN SUBSTR(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN '🙂' ELSE '😀' END,1,1)||SUBSTR(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN '🙂' ELSE '😀' END,2,1)='🙂' THEN 1 ELSE 2 END)",
      'DATE',
      '1970-01-01',
      '1970-01-02',
    ],
    [
      "DATE(TRIM(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 'x' ELSE 'y' END FROM CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 'x2028-02-29x' ELSE 'y2030-03-01y' END))",
      'DATE',
      '2028-02-29',
      '2030-03-01',
    ],
    [
      "DATE(CASE WHEN LENGTH(CAST(CASE WHEN CURRENT_DATE=DATE('2028-02-29') THEN TRUE ELSE FALSE END AS VARCHAR(5)))=4 THEN CURRENT_DATE ELSE DATE('2001-01-01') END)",
      'DATE',
      '2028-02-29',
      '2001-01-01',
    ],
    [
      "DATE(CASE WHEN (CASE WHEN CURRENT_DATE=DATE('2028-02-29') THEN 0.1 ELSE 0.2 END)=0.1 THEN 2 ELSE 3 END)",
      'DATE',
      '1970-01-02',
      '1970-01-03',
    ],
    [
      "DATE(LENGTH(CAST('🙂'||CAST(CURRENT_DATE AS VARCHAR(10)) AS VARCHAR(30))))",
      'DATE',
      '1970-01-12',
      '1970-01-12',
    ],
    ['DATE(CAST(CURRENT_DATE AS VARCHAR(10)))', 'DATE', '2028-02-29', '2030-03-01'],
    ['TIME(CAST(CURRENT_TIME AS VARCHAR(8)))', 'TIME', '23:59:58', '01:02:03'],
    ['TIME(CAST(CURRENT_TIME AS CHAR(8)))', 'TIME', '23:59:58', '01:02:03'],
    [
      "DATE(CASE WHEN SUBSTR(CASE WHEN CURRENT_DATE=DATE('2028-02-29') THEN CAST(NULL AS VARCHAR(10)) ELSE CAST(CURRENT_DATE AS VARCHAR(10)) END,1,10) IS NULL THEN CURRENT_DATE ELSE DATE('2001-01-01') END)",
      'DATE',
      '2028-02-29',
      '2001-01-01',
    ],
    [
      'DATE(NULLIF(CAST(CURRENT_DATE AS VARCHAR(10)),CAST(CURRENT_DATE AS CHAR(12))))',
      'DATE',
      null,
      null,
    ],
    [
      'DATE(NULLIF(CAST(CURRENT_DATE AS CHAR(12)),CAST(CURRENT_DATE AS VARCHAR(10))))',
      'DATE',
      null,
      null,
    ],
    [
      "DATE(NULLIF(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN CAST(CURRENT_DATE AS VARCHAR(10)) ELSE CAST('2001-01-01' AS VARCHAR(10)) END, CAST(CURRENT_DATE AS CHAR(12))))",
      'DATE',
      null,
      '2001-01-01',
    ],
    [
      'DATE(COALESCE(CAST(YEAR(CURRENT_DATE)-YEAR(CURRENT_DATE)+2 AS DECIMAL(31,1)),CAST(1000000000000000000000000000000 AS DECIMAL(31,0))))',
      'DATE',
      '1970-01-02',
      '1970-01-02',
    ],
    [
      'DATE(COALESCE(CAST(YEAR(CURRENT_DATE)-2026 AS DECIMAL(31,1)),CAST(1000000000000000000000000000000 AS DECIMAL(31,0))))',
      'DATE',
      '1970-01-02',
      '1970-01-04',
    ],
    [
      "DATE(CASE WHEN (CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 'a' ELSE 'A' END) BETWEEN 'a\t' AND 'z' THEN 2 ELSE 3 END)",
      'DATE',
      '1970-01-02',
      '1970-01-03',
    ],
    [
      "DATE(CASE WHEN (CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 'a' ELSE 'A' END)>'a\t' THEN 2 ELSE 3 END)",
      'DATE',
      '1970-01-02',
      '1970-01-03',
    ],
    [
      'DATE(LENGTH(TRIM(CHAR(DOUBLE(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 0 ELSE 1 END)*-1))))',
      'DATE',
      '1970-01-03',
      '1970-01-04',
    ],
    [
      'DATE(SYSFUN.LN(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 1 ELSE 10 END)+2)',
      'DATE',
      '1970-01-02',
      '1970-01-04',
    ],
    [
      'DATE({fn LOG(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 1 ELSE 10 END)}+2)',
      'DATE',
      '1970-01-02',
      '1970-01-04',
    ],
    ['DATE(SYSFUN.EXP(YEAR(CURRENT_DATE)-2028))', 'DATE', '1970-01-01', '1970-01-07'],
    ['DATE({fn EXP(YEAR(CURRENT_DATE)-2028)})', 'DATE', '1970-01-01', '1970-01-07'],
    ['DATE(COALESCE(CAST(NULL AS DATE),CURRENT_DATE))', 'DATE', '2028-02-29', '2030-03-01'],
    [
      "TIMESTAMP(CAST(CURRENT_DATE AS VARCHAR(10)) || ' 24:00:00')",
      'TIMESTAMP',
      '2028-02-29 24:00:00',
      '2030-03-01 24:00:00',
    ],
    [
      "DATE(CASE WHEN LENGTH(CAST(CURRENT_DATE AS VARCHAR(10)))=10 THEN CURRENT_DATE ELSE DATE('2001-01-01') END)",
      'DATE',
      '2028-02-29',
      '2030-03-01',
    ],
    [
      "DATE(CASE WHEN CURRENT_DATE=DATE('2028-02-29') THEN '1500365' ELSE '1582278' END)",
      'DATE',
      '1500-12-30',
      '1582-10-15',
    ],
    [
      "TIMESTAMP(CASE WHEN CURRENT_DATE=DATE('2028-02-29') THEN '2028-02-29' ELSE '2030-03-01' END, TIME('12:30:45'))",
      'TIMESTAMP',
      '2028-02-29 12:30:45',
      '2030-03-01 12:30:45',
    ],
    [
      "TIMESTAMP(CURRENT_DATE,'12:30:45')",
      'TIMESTAMP',
      '2028-02-29 12:30:45',
      '2030-03-01 12:30:45',
    ],
    [
      "TIMESTAMP(CAST(CASE WHEN CURRENT_TIME=TIME('23:59:58') THEN DATE('1582-10-10') ELSE DATE('1582-10-14') END AS TIMESTAMP))",
      'TIMESTAMP',
      '1582-10-20 00:00:00',
      '1582-10-24 00:00:00',
    ],
    ["DATE(TIMESTAMP(DATE('1582-10-10'),CURRENT_TIME))", 'DATE', '1582-10-20', '1582-10-20'],
    [
      "TIMESTAMP('1582-10-10',CURRENT_TIME)",
      'TIMESTAMP',
      '1582-10-20 23:59:58',
      '1582-10-20 01:02:03',
    ],
    [
      "TIMESTAMP(DATE('1582-10-10'),CURRENT_TIME)",
      'TIMESTAMP',
      '1582-10-10 23:59:58',
      '1582-10-10 01:02:03',
    ],
    [
      "TIMESTAMP(CASE WHEN CURRENT_TIME=TIME('23:59:58') THEN '1582-10-10' ELSE '1582-10-14' END,CURRENT_TIME)",
      'TIMESTAMP',
      '1582-10-20 23:59:58',
      '1582-10-24 01:02:03',
    ],
    [
      "TIMESTAMP(CAST(CASE WHEN CURRENT_TIME=TIME('23:59:58') THEN DATE('1582-10-10') ELSE DATE('1582-10-14') END AS VARCHAR(10)),CURRENT_TIME)",
      'TIMESTAMP',
      '1582-10-20 23:59:58',
      '1582-10-24 01:02:03',
    ],
    [
      "TIMESTAMP('1500-12-30',CURRENT_TIME)",
      'TIMESTAMP',
      '1500-12-30 23:59:58',
      '1500-12-30 01:02:03',
    ],
    [
      "TIMESTAMP(CURRENT_DATE,TIME('12 AM'))",
      'TIMESTAMP',
      '2028-02-29 24:00:00',
      '2030-03-01 24:00:00',
    ],
    ["DATE(TIMESTAMP(CURRENT_DATE,TIME('24:00:00')))", 'DATE', '2028-02-29', '2030-03-01'],
    ["TIME(TIMESTAMP(CURRENT_DATE,TIME('24:00:00')))", 'TIME', '00:00:00', '00:00:00'],
    ["TIME(TIMESTAMP('1500-12-30',CURRENT_TIME))", 'TIME', '23:59:58', '01:02:03'],
    [
      'TIMESTAMP(CURRENT_DATE,CURRENT_TIME)',
      'TIMESTAMP',
      '2028-02-29 23:59:58',
      '2030-03-01 01:02:03',
    ],
  ] as const)(
    `1106a ${imported} shared clock composition %s stays dynamic through copy and reopen`,
    (expression, type, before, after) => {
      const root = mkdtempSync(join(tmpdir(), 'xtea-default-clock-'));
      const path = join(root, 'data.sqlite3');
      const f = fixture(expression, type, undefined, path);
      let db = f.db;
      const clock = (date: string, time: string) => {
        db.function('current_date', () => date);
        db.function('current_time', () => time);
        db.function('current_timestamp', () => date + ' ' + time);
      };
      try {
        definitionSource(f, expression, type, imported);
        clock('2028-02-29', '23:59:58');
        expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
        f.apply();
        const physical = String(
          db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
        );
        const q = '"' + physical + '"';
        db.exec('INSERT INTO ' + q + "(ID) VALUES('old')");
        expect(db.prepare('SELECT V FROM ' + q).get()!.V).toBe(before);
        f.document.tables[0]!.attributes.UpdateCounter = 'NEW_COUNTER';
        expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
        transaction(db, () => f.apply());
        expect(db.prepare('SELECT V FROM ' + q).get()!.V).toBe(before);
        expect(f.inspect()[0]!.destructive).toBe(false);
        db.close();
        db = openDatabase(path);
        clock('2030-03-01', '01:02:03');
        db.exec('INSERT INTO ' + q + "(ID) VALUES('new')");
        expect(
          db.prepare('SELECT V,typeof(V) AS storage FROM ' + q + ' ORDER BY ID').all(),
        ).toEqual([
          { V: after, storage: after === null ? 'null' : 'text' },
          { V: before, storage: before === null ? 'null' : 'text' },
        ]);
        expect(inspectMigration(db, f.document, () => '')[0]!.destructive).toBe(false);
      } finally {
        if (db.isOpen) db.close();
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

for (const imported of ['authored', 'native'] as const)
  test.each([
    'DATE(MY_DATE())',
    'DATE(APP.MY_DATE())',
    'DATE(CASE WHEN TRUE THEN 2 ELSE MY_DATE() END)',
    'TIMESTAMP(NULL,TIME(MY_DATE()))',
    "DATE(CASE WHEN FALSE THEN {fn USER()} ELSE '2028-02-29' END)",
  ])(
    `${imported}: unavailable routine/context %s refuses without executing imported SQL or mutating state`,
    (expression) => {
      const type = expression.startsWith('TIMESTAMP') ? 'TIMESTAMP' : 'DATE';
      const f = fixture('NULL', type);
      let calls = 0;
      try {
        f.db.function('my_date', () => {
          calls++;
          return '2';
        });
        f.apply();
        const physical = String(
          f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
        );
        f.db.exec('INSERT INTO "' + physical + "\"(ID) VALUES('kept')");
        definitionSource(f, expression, type, imported);
        const snapshot = () => ({
          schema: f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all(),
          bindings: f.db.prepare('SELECT * FROM xtea_table_bindings').all(),
          rows: f.db.prepare('SELECT rowid,* FROM "' + physical + '"').all(),
        });
        const before = snapshot();
        expect(
          f
            .inspect()
            .flatMap((change) => change.errors)
            .join(),
        ).toMatch(/ABI|D15/);
        expect(() => f.apply()).toThrow(/ABI|D15/);
        expect(snapshot()).toEqual(before);
        expect(calls).toBe(0);
      } finally {
        f.db.close();
      }
    },
  );

for (const imported of ['authored', 'sql', 'native'] as const)
  test.each([
    "TIME(CAST(TIME('24:00:00') AS CHAR(8)))",
    "DATE(CAST(DATE('1582-10-10') AS CHAR(10)))",
    "TIME(CAST({t '24:00:00'} AS CHAR(8)))",
    "DATE(CAST({d '1582-10-10'} AS CHAR(10)))",
    "TIME(CAST(CAST('24:00:00' AS TIME) AS CHAR(8)))",
    "DATE(CAST(CAST('1582-10-10' AS DATE) AS CHAR(10)))",
    "TIME(CAST(TIME('12:30:45') AS CHAR(8)))",
    "DATE(CAST(DATE('2028-02-29') AS CHAR(10)))",
    "DATE(CASE WHEN TRUE THEN 2 ELSE LENGTH(CAST(DATE('1582-10-10') AS CHAR(10))) END)",
    "DATE(CASE WHEN TRUE THEN 2 ELSE LENGTH(CAST(TIME('24:00:00') AS CHAR(8))) END)",
    'DATE(CAST(DATE(NULL) AS CHAR(10)))',
    'DATE(LENGTH(CAST(TIMESTAMP(NULL) AS CHAR(29))))',
  ])(
    `RV07 ${imported} bind-folded temporal CHAR refuses atomically and retains metadata: %s`,
    (expression) => {
      const type = expression.startsWith('TIME(') ? 'TIME' : 'DATE';
      const f = fixture('NULL', type);
      try {
        f.apply();
        const physical = String(
          f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
        );
        f.db.exec('INSERT INTO "' + physical + "\"(ID) VALUES('kept')");
        definitionSource(f, expression, type, imported);
        const metadata = structuredClone(f.document);
        const snapshot = () => ({
          schema: f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all(),
          bindings: f.db.prepare('SELECT * FROM xtea_table_bindings').all(),
          rows: f.db.prepare('SELECT rowid,* FROM "' + physical + '"').all(),
        });
        const before = snapshot();
        expect(
          f
            .inspect()
            .flatMap((change) => change.errors)
            .join(),
        ).toContain('JDBC toString/calendar');
        expect(snapshot()).toEqual(before);
        expect(() => f.apply()).toThrow('JDBC toString/calendar');
        expect(snapshot()).toEqual(before);
        expect(f.document).toEqual(metadata);
      } finally {
        f.db.close();
      }
    },
  );

for (const imported of ['authored', 'sql', 'native'] as const)
  test.each([
    [
      "DATE(CASE WHEN TRUE THEN 2 ELSE CASE WHEN 'abc' LIKE '%' ESCAPE 'xy' THEN 3 ELSE 4 END END)",
      'LIKE ESCAPE',
    ],
    [
      "DATE(CASE WHEN CAST(NULL AS VARCHAR(10)) LIKE '%' ESCAPE CAST(NULL AS VARCHAR(1)) THEN 2 ELSE 3 END)",
      'LIKE ESCAPE',
    ],
    ["DATE(CASE WHEN 'azx' LIKE '%z#q' ESCAPE '#' THEN 2 ELSE 3 END)", 'ESCAPEシーケンス'],
    ["DATE(CAST('2028-02-29' AS CLOB))", 'CLOB'],
    ["DATE(CASE WHEN TRUE THEN 2 ELSE LENGTH(CAST(CAST('1' AS CLOB) AS INTEGER)) END)", 'CLOB'],
    ["DATE(CASE WHEN CAST('x' AS CLOB)='x' THEN 2 ELSE 3 END)", 'CLOBの比較'],
    ["DATE(YEAR(CAST('2028-02-29' AS CLOB)))", 'CLOB'],
    ['DATE(SYSFUN.DEGREES(1e308))', 'SYSFUNのDOUBLE結果'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.SIGN(1' + '0'.repeat(400) + ') END)', 'DOUBLE CAST'],
    ["DATE(CASE WHEN TRUE THEN DATE('2028-02-29') ELSE '2028-02-30' END)", '日時定数'],
    ["DATE(CASE WHEN (CASE WHEN TRUE THEN TRUE ELSE 'bad' END) THEN 2 ELSE 3 END)", 'BOOLEAN CAST'],
    ["DATE(LENGTH(CASE WHEN TRUE THEN CAST('abc' AS CLOB) ELSE 'abc' END))", 'CLOBと別Java系列'],
    [
      "DATE(CASE WHEN TRUE THEN DATE('2028-02-29') ELSE TIMESTAMP('2028-02-29 01:02:03') END)",
      '型が互換',
    ],
    [
      "DATE(CAST(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN '2028-02-29 01:02:03' ELSE '2030-03-01 02:03:04' END AS TIMESTAMP))",
      'JDBC Calendar/profile',
    ],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.RAND(2147483648) END)', '整数CAST'],
    ['DATE(CASE SYSFUN.RAND(0) WHEN 0 THEN 2 ELSE 3 END)', 'NON_DETERMINISTIC_ILLEGAL'],
    ['DATE((0.1/3)*1000)', 'DECIMAL CAST'],
    [`DATE(((((0.+0.)+4.0)/3)*1${'0'.repeat(29)}-1${'3'.repeat(28)}0)+1)`, 'DECIMAL CAST'],
    ['DATE((9999999999999999999999999999999+1)-9999999999999999999999999999999)', 'DECIMAL CAST'],
    ['DATE((9999999999999999999999999999999*2)/2-9999999999999999999999999999998)', 'DECIMAL CAST'],
    [
      'DATE(COALESCE(CAST(NULL AS DECIMAL(31,1)),CAST(1000000000000000000000000000000 AS DECIMAL(31,0))))',
      'DECIMAL CAST',
    ],
    ['DATE(SYSFUN.LOG(0))', 'SYSFUNのDOUBLE結果'],
    ['DATE(SYSFUN.LN(-1))', 'SYSFUNのDOUBLE結果'],
    ['DATE(SYSFUN.EXP(1000))', 'SYSFUNのDOUBLE結果'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE CAST(32768 AS SMALLINT) END)', '整数CAST'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE CAST(-32769 AS SMALLINT) END)', '整数CAST'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE CAST(2147483648 AS INTEGER) END)', '整数CAST'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE CAST(9223372036854775808 AS BIGINT) END)', '整数CAST'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE CAST(CAST(32768 AS INTEGER) AS SMALLINT) END)', '整数CAST'],
    ["DATE(CASE WHEN TRUE THEN 2 ELSE CAST(CAST('32768' AS INTEGER) AS SMALLINT) END)", '整数CAST'],
    [
      'DATE(CASE WHEN TRUE THEN 2 ELSE LENGTH(CAST(CAST(123 AS SMALLINT) AS CHAR(2))) END)',
      '文字CAST',
    ],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE 1e999 END)', 'DOUBLE'],
    ["DATE(CASE WHEN TRUE THEN 2 ELSE LENGTH(DATE('2028-02-30')) END)", '日時定数'],
    ["DATE(CASE WHEN TRUE THEN 2 ELSE LENGTH(TIME('24:00:01')) END)", '時刻'],
    ["DATE(CASE WHEN TRUE THEN 2 ELSE LENGTH(TIMESTAMP('2028-02-30 12:00:00')) END)", '日時定数'],
    [
      "DATE(CASE WHEN TRUE THEN 2 ELSE LENGTH(CAST(DATE('2028-02-29') AS CHAR(2))) END)",
      '文字CAST',
    ],
    [
      "DATE(CASE WHEN LENGTH(CAST(CURRENT_DATE AS VARCHAR(7)))=7 THEN CURRENT_DATE ELSE DATE('2001-01-01') END)",
      '文字CAST',
    ],
    [
      "DATE(CASE WHEN LENGTH(CAST(CURRENT_TIME AS CHAR(7)))=7 THEN CURRENT_DATE ELSE DATE('2001-01-01') END)",
      '文字CAST',
    ],

    ["DATE(CAST(CASE WHEN CURRENT_DATE=DATE('2028-02-29') THEN 2 ELSE 3 END AS CHAR(1)))", 'D15'],
    ["DATE(LENGTH(CAST(TIMESTAMP('2028-02-29 12:30:45') AS VARCHAR(29))))", 'JDBC getString'],
    ["DATE(LENGTH(CAST(TIMESTAMP('2028-02-29 24:00:00.120') AS CHAR(29))))", 'JDBC toString'],
    [
      "DATE(CASE WHEN TRUE THEN 2 ELSE LENGTH(CAST(TIMESTAMP('2028-02-29 12:30:45') AS VARCHAR(29))) END)",
      'JDBC getString',
    ],
    ['DATE(LENGTH(CAST(TIMESTAMP(NULL) AS VARCHAR(29))))', 'JDBC getString'],
    ['DATE(CAST(CURRENT_TIMESTAMP AS VARCHAR(29)))', 'JDBC getString'],
    ["DATE(CAST('1' AS CLOB(20))+1)", 'CLOBから数値'],
    ["DATE(1+COALESCE(CAST('1' AS CLOB(20)),CAST(NULL AS CLOB(20))))", 'CLOBから数値'],
    ["DATE(CASE WHEN TRUE THEN 2 ELSE TRIM(CAST('1' AS CLOB(20)))+1 END)", 'CLOBから数値'],
    [
      "DATE(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN CAST('1' AS CLOB(20)) ELSE CAST('2' AS CLOB(20)) END+1)",
      'CLOBから数値',
    ],
    ["DATE('1'+DOUBLE(1))", '文字からREAL/DOUBLE'],
    ["DATE(DOUBLE(1)+'1')", '文字からREAL/DOUBLE'],
    ["DATE('1'+CAST(1 AS REAL))", '文字からREAL/DOUBLE'],
    ["DATE(CAST(1 AS REAL)+'1')", '文字からREAL/DOUBLE'],
    ['DATE(CAST(NULL AS VARCHAR(20))+CAST(1 AS REAL))', '文字からREAL/DOUBLE'],
    ["DATE(CASE WHEN TRUE THEN 2 ELSE '1'+DOUBLE(1) END)", '文字からREAL/DOUBLE'],
    [
      "DATE(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN '1' ELSE '2' END+CAST(1 AS REAL))",
      '文字からREAL/DOUBLE',
    ],
    [
      "DATE(CAST(1 AS REAL)+(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN '1' ELSE '2' END))",
      '文字からREAL/DOUBLE',
    ],
    [
      "DATE(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN '1' ELSE '2' END+DOUBLE(1))",
      '文字からREAL/DOUBLE',
    ],
    [
      "DATE(DOUBLE(1)+(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN '1' ELSE '2' END))",
      '文字からREAL/DOUBLE',
    ],
    ["DATE(CAST('2' AS DOUBLE))", 'CASTの引数の型'],
    ["DATE(CAST('1.000000059604644775390625000001' AS REAL))", 'CASTの引数の型'],
    ["DATE(CAST('1'||'2' AS REAL))", 'CASTの引数の型'],
    ["DATE(CASE WHEN TRUE THEN 2 ELSE CAST('2' AS DOUBLE) END)", 'CASTの引数の型'],
    ["DATE(CAST(CAST('2' AS VARCHAR(2)) AS DOUBLE))", 'CASTの引数の型'],
    ['DATE(CAST(CAST(NULL AS VARCHAR(2)) AS DOUBLE))', 'CASTの引数の型'],
    ["DATE(CAST('1'||'2' AS DOUBLE))", 'CASTの引数の型'],
    ['DATE(CAST(2 AS VARCHAR(10)))', 'CASTの引数の型'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE LENGTH(CAST(2 AS VARCHAR(10))) END)', 'CASTの引数の型'],
    ['DATE(CAST(2e0 AS CHAR(10)))', 'CASTの引数の型'],
    ['DATE(CAST(CAST(2 AS DOUBLE) AS CHAR(10)))', 'CASTの引数の型'],
    ['DATE(CAST(SQRT(4) AS CHAR(10)))', 'CASTの引数の型'],
    ['DATE(CAST(CASE WHEN TRUE THEN 2 ELSE 3e0 END AS CHAR(10)))', 'CASTの引数の型'],
    ['DATE(CAST(COALESCE(2,3e0) AS CHAR(10)))', 'CASTの引数の型'],
    ['DATE(CAST(CAST(NULL AS DOUBLE) AS CHAR(10)))', 'CASTの引数の型'],
    ['DATE(SUBSTR(CAST(NULL AS VARCHAR(5)),1/0))', 'ゼロ除算'],
    ["DATE(SUBSTR('abc',NULL,1/0))", 'ゼロ除算'],
    ["DATE(LOCATE(CAST(NULL AS VARCHAR(5)),'abc',2147483648))", 'INTEGER引数'],
    ['DATE(LOCATE(CAST(NULL AS VARCHAR(5)),CAST(1/0 AS CHAR(5)),0))', 'ゼロ除算'],
    ['DATE(TRIM(CAST(NULL AS CHAR(1)) FROM CAST(1/0 AS CHAR(5))))', 'ゼロ除算'],
    ["DATE(TRIM('xy' FROM CAST(NULL AS VARCHAR(5))))", 'TRIM文字'],
    [
      "DATE(CASE WHEN SUBSTR(CASE WHEN CURRENT_DATE=DATE('2028-02-29') THEN CAST(NULL AS VARCHAR(10)) ELSE CAST(CURRENT_DATE AS VARCHAR(10)) END,0) IS NULL THEN CURRENT_DATE ELSE DATE('2001-01-01') END)",
      'SUBSTRの位置',
    ],
    [
      "DATE(CASE WHEN LOCATE('x',CASE WHEN CURRENT_DATE=DATE('2028-02-29') THEN CAST(NULL AS VARCHAR(10)) ELSE CAST(CURRENT_DATE AS VARCHAR(10)) END,0) IS NULL THEN CURRENT_DATE ELSE DATE('2001-01-01') END)",
      '文字の開始位置',
    ],
  ])(
    `RV03–06 ${imported} atomic refusal keeps original metadata and all seeded state: %s`,
    (expression, reason) => {
      const f = fixture('NULL', 'DATE');
      try {
        f.apply();
        const physical = String(
          f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
        );
        f.db.exec('INSERT INTO "' + physical + "\"(ID) VALUES('kept')");
        const snapshot = () => ({
          schema: f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all(),
          bindings: f.db.prepare('SELECT * FROM xtea_table_bindings').all(),
          rows: f.db.prepare('SELECT rowid,* FROM "' + physical + '"').all(),
        });
        const before = snapshot();
        const originalMetadata = structuredClone(f.document);
        if (imported === 'sql' && reason === 'NON_DETERMINISTIC_ILLEGAL') {
          // SQLTools rejects the illegal selector before producing a definition.
          expect(() => definitionSource(f, expression, 'DATE', imported)).toThrow(reason);
          expect(f.document).toEqual(originalMetadata);
          expect(snapshot()).toEqual(before);
          return;
        }
        definitionSource(f, expression, 'DATE', imported);
        const metadata = structuredClone(f.document);
        expect(
          f
            .inspect()
            .flatMap((change) => change.errors)
            .join(),
        ).toContain(reason);
        expect(snapshot()).toEqual(before);
        expect(() => f.apply()).toThrow(reason);
        expect(snapshot()).toEqual(before);
        expect(f.document).toEqual(metadata);
      } finally {
        f.db.close();
      }
    },
  );

test.each([
  ['DATE(CASE WHEN FALSE THEN CAST(USER AS INTEGER) ELSE 2 END)', 'DATE'],
  ['DATE(2147483647+1)', 'DATE'],
  ['DATE(9223372036854775807+1)', 'DATE'],
  ['DATE(ABS(-2147483648))', 'DATE'],
  ['DATE(CASE WHEN 1 IN (1,1/0) THEN 2 ELSE 3 END)', 'DATE'],
  ['DATE(CASE WHEN 1 IN (1,CAST(32768 AS SMALLINT)) THEN 2 ELSE 3 END)', 'DATE'],
  ['DATE(1/0)', 'DATE'],
  ['DATE(1.0/3)', 'DATE'],
  ['DATE(1000000000000000000000000000001/0)', 'DATE'],
  ['DATE(CAST(-32768 AS SMALLINT)/CAST(-1 AS SMALLINT)+32769)', 'DATE'],
  ['DATE(NULL/NULL)', 'DATE'],
  ['DATE((NULL+NULL)/2)', 'DATE'],
  ['DATE((+NULL)/2)', 'DATE'],
  ['DATE((CASE WHEN TRUE THEN 4.0 ELSE -NULL END)/3)', 'DATE'],
  ["TIMESTAMP('1582-10-32',TIME('24:00:00'))", 'TIMESTAMP'],
  ["TIMESTAMP('1582-10-10',TIME('24:00:01'))", 'TIMESTAMP'],
  ["DATE(('2'||'.9')+1)", 'DATE'],
  ["DATE(CASE WHEN FALSE THEN CAST('bad' AS INTEGER) ELSE 2 END)", 'DATE'],
  ['DATE(CASE WHEN FALSE THEN TRUE ELSE 2 END)', 'DATE'],
  ['DATE(CASE WHEN TRUE THEN NULL ELSE NULL END)', 'DATE'],
  ['DATE(COALESCE(2,1/0))', 'DATE'],
  ['DATE(SQRT(-1))', 'DATE'],

  ["DATE(SUBSTR('abc',0,1))", 'DATE'],
  ["DATE(SUBSTR('abc',1,4))", 'DATE'],
  ["DATE(TRIM('xy' FROM 'xy2028-02-29xy'))", 'DATE'],
  ["DATE(LENGTH({d 'bad'}))", 'DATE'],
  ['DATE(CASE WHEN TRUE THEN 2 ELSE APP.MY_DATE() END)', 'DATE'],
  [
    "DATE(CASE WHEN FALSE THEN CAST('February 29, 2028' AS DATE) ELSE DATE('2028-02-29') END)",
    'DATE',
  ],
  ['DATE(MOD(NULL,1.0))', 'DATE'],
  ['DATE(CAST(1 AS BOOLEAN))', 'DATE'],
  ['DATE(CAST(1 AS INTEGER(3)))', 'DATE'],
  ["DATE(CAST('2028-02-29' AS CHAR(255)))", 'DATE'],
  ["DATE(CAST('1' AS CHAR(1,1)))", 'DATE'],
  ['TIMESTAMP(NULL,TIME(CASE WHEN FALSE THEN DATE(NULL) ELSE DATE(NULL) END))', 'TIMESTAMP'],
  ['TIME(1+2)', 'TIME'],
  ["TIME(+'12:30:00')", 'TIME'],
  ["DATE(+'2028-02-29')", 'DATE'],
  ["TIMESTAMP(NULL,TIME(+'12:30:00'))", 'TIMESTAMP'],
  ['TIMESTAMP(NULL,TIME(1+2))', 'TIMESTAMP'],
  ["DATE('1500060')", 'DATE'],
  ["DATE('1582356')", 'DATE'],
  ["DATE('0001366')", 'DATE'],
  ["TIME('24:00:01')", 'TIME'],
  ["TIME('24:01:00')", 'TIME'],
  ["TIMESTAMP('2028-02-29 24:00:01')", 'TIMESTAMP'],
] as const)(
  '1106a original invalid temporal %s preserves complete seeded state on refusal',
  (expression, type) => {
    const f = fixture('NULL', type);
    try {
      f.apply();
      const physical = String(
        f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
      );
      f.db.exec('INSERT INTO "' + physical + "\"(ID) VALUES('kept')");
      f.document.tables[0]!.fields[1]!.attributes.Default = expression;
      const snapshot = () => ({
        schema: f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all(),
        bindings: f.db.prepare('SELECT * FROM xtea_table_bindings').all(),
        rows: f.db.prepare('SELECT rowid,* FROM "' + physical + '"').all(),
      });
      const before = snapshot();
      expect(
        f
          .inspect()
          .flatMap((change) => change.errors)
          .join(),
      ).toContain('既定値SQL');
      expect(() => f.apply()).toThrow(/既定値SQL/);
      expect(snapshot()).toEqual(before);
    } finally {
      f.db.close();
    }
  },
);

test('removing an owned defaulted field still archives its values instead of treating it as an unmanaged clause', () => {
  const f = fixture("'one'");
  try {
    f.apply();
    const physical = String(
      f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
    );
    f.db.exec('INSERT INTO "' + physical + "\"(ID) VALUES('old')");
    f.document.tables[0]!.fields.splice(1, 1);
    expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
    f.apply();
    expect(
      f.db
        .prepare('PRAGMA table_xinfo("' + physical + '")')
        .all()
        .some((column) => column.name === 'V'),
    ).toBe(false);
    const archive = String(
      f.db.prepare('SELECT physical FROM xtea_schema_archives ORDER BY rowid DESC LIMIT 1').get()!
        .physical,
    );
    expect(f.db.prepare('SELECT ID,V FROM "' + archive + '"').all()).toEqual([
      { ID: 'old', V: 'one' },
    ]);
  } finally {
    f.db.close();
  }
});

test('retaining unchanged SQL spelling does not hide a missing or externally changed owned default', () => {
  for (const stored of [" DEFAULT 'two'", '']) {
    const f = fixture("'one'");
    try {
      f.apply();
      const physical = String(
        f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
      );
      const q = '"' + physical + '"';
      f.db.exec(
        'DROP TABLE ' +
          q +
          '; CREATE TABLE ' +
          q +
          '(ID TEXT NOT NULL,V TEXT' +
          stored +
          ',UPDCOUNTER INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(ID)) STRICT',
      );
      f.db.prepare('INSERT INTO ' + q + '(ID,V) VALUES(?,?)').run('old', 'kept');
      const before = f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all();
      expect(f.inspect()[0]!.differences.join()).toContain('初期値変更: V');
      expect(f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all()).toEqual(before);
      f.apply();
      expect(f.db.prepare('SELECT V FROM ' + q + " WHERE ID='old'").get()!.V).toBe('kept');
      f.db.exec('INSERT INTO ' + q + "(ID) VALUES('new')");
      expect(f.db.prepare('SELECT V FROM ' + q + " WHERE ID='new'").get()!.V).toBe('one');
    } finally {
      f.db.close();
    }
  }
});

test('a valid binary atom is not an implicit binary-to-text default conversion', () => {
  const f = fixture("X'00FF'", 'VARCHAR');
  try {
    const before = f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all();
    expect(
      f
        .inspect()
        .flatMap((change) => change.errors)
        .join(),
    ).toContain('共通バイナリ型adapter');
    expect(() => f.apply()).toThrow(/バイナリ/);
    expect(f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all()).toEqual(before);
  } finally {
    f.db.close();
  }
});

for (const from of ['BYTEA', 'BINARY', 'VARBINARY', 'BLOB', 'VARCHAR FOR BIT DATA'])
  for (const to of ['BYTEA', 'BINARY', 'VARBINARY', 'BLOB'])
    test(`integrated shared binary adapter: ${from} → ${to} preserves NULL, empty and non-text bytes`, () => {
      const f = fixture('NULL', from);
      try {
        f.apply();
        const physical = String(
          f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
        );
        const q = '"' + physical.replaceAll('"', '""') + '"';
        for (const [id, bytes] of [
          ['null', null],
          ['empty', Buffer.alloc(0)],
          ['bytes', Buffer.from([0, 255, 128, 1])],
        ] as const)
          f.db.prepare('INSERT INTO ' + q + '(ID,V) VALUES(?,?)').run(id, bytes);
        const rows = () =>
          f.db.prepare('SELECT rowid,ID,V,typeof(V) AS storage FROM ' + q + ' ORDER BY ID').all();
        const before = rows();
        f.document.tables[0]!.fields[1]!.type = to;
        // Force a real copy as well as a carrier change (all carriers use BLOB).
        f.document.tables[0]!.attributes.UpdateCounter = 'NEXT_COUNTER';
        const schema = f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all();
        expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
        expect(rows()).toEqual(before);
        expect(f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all()).toEqual(
          schema,
        );
        f.db.exec('BEGIN');
        try {
          f.apply();
          f.db.exec('COMMIT');
        } catch (error) {
          f.db.exec('ROLLBACK');
          throw error;
        }
        expect(rows()).toEqual(before);
        f.document.tables[0]!.fields[1]!.type = 'VARBINARY';
        f.document.tables[0]!.fields[1]!.size = 2;
        const applied = f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all();
        expect(
          f
            .inspect()
            .flatMap((change) => change.errors)
            .join(),
        ).toContain('バイナリ');
        expect(f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all()).toEqual(
          applied,
        );
        expect(rows()).toEqual(before);
      } finally {
        f.db.close();
      }
    });

test('explicit Web literal is not reinterpreted as SQL and remains the deliberate override', () => {
  const f = fixture('unavailable_external_function()', 'VARCHAR', "literal' SQL() ;");
  try {
    expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
    f.apply();
    const physical = String(
      f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
    );
    f.db.exec('INSERT INTO "' + physical + "\"(ID) VALUES('one')");
    expect(f.db.prepare('SELECT V FROM "' + physical + '"').get()!.V).toBe("literal' SQL() ;");
  } finally {
    f.db.close();
  }
});

// S03 c37d4064 supplies a real CLOB value adapter. This is a logical CLOB
// backed explicitly by TEXT, not O02 silently accepting an unknown raw type.
for (const [expression, expected] of [
  ['NULL', null],
  ["'NULL'", 'NULL'],
  ["''", ''],
  ["'0123'", '0123'],
  ["' 日本😀 ''quoted'' '", " 日本😀 'quoted' "],
  ["(( /* shared grammar */ N'日本😀'))", '日本😀'],
] as const)
  test(`integrated CLOB default ${expression} applies through the shared adapter and stores the exact omitted-INSERT value/class`, () => {
    const f = fixture(expression, 'CLOB');
    try {
      const field = f.document.tables[0]!.fields[1]!;
      expect(applicationTypeProblem(field)).toBeNull();
      expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
      f.apply();
      const binding = f.db.prepare('SELECT physical,definition FROM xtea_table_bindings').get()!;
      const physical = '"' + String(binding.physical) + '"';
      expect(
        JSON.parse(String(binding.definition)).fields.find(
          (item: { id: string }) => item.id === 'V',
        ).type,
      ).toBe('CLOB');
      expect(
        f.db
          .prepare('PRAGMA table_info(' + physical + ')')
          .all()
          .find((column) => column.name === 'V')!.type,
      ).toBe('TEXT');
      f.db.exec('INSERT INTO ' + physical + "(ID) VALUES('omitted')");
      expect(f.db.prepare('SELECT V,typeof(V) AS storage FROM ' + physical).get()).toEqual({
        V: expected,
        storage: expected === null ? 'null' : 'text',
      });
      expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
      expect(f.inspect()[0]!.differences).toEqual([]);
    } finally {
      f.db.close();
    }
  });

for (const type of ['VARCHAR', 'LONG VARCHAR'])
  test(`integrated ${type} to CLOB and back retypes without trimming Unicode/empty/NULL or changing storage class`, () => {
    const f = fixture('NULL', type);
    try {
      f.apply();
      const physical =
        '"' +
        String(f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical) +
        '"';
      for (const [id, value, rowid] of [
        ['null', null, 7],
        ['empty', '', 19],
        ['unicode', ' 日本😀 ', 31],
      ] as const)
        f.db
          .prepare('INSERT INTO ' + physical + '(rowid,ID,V) VALUES(?,?,?)')
          .run(rowid, id, value);
      const rows = () =>
        f.db
          .prepare('SELECT rowid,ID,V,typeof(V) AS storage FROM ' + physical + ' ORDER BY ID')
          .all();
      const original = rows();
      const field = f.document.tables[0]!.fields[1]!;
      for (const target of ['CLOB', type]) {
        field.type = target;
        f.document.tables[0]!.attributes.UpdateCounter =
          target === 'CLOB' ? 'CLOB_COUNTER' : 'TEXT_COUNTER';
        expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
        expect(rows()).toEqual(original);
        f.apply();
        expect(rows()).toEqual(original);
        expect(
          JSON.parse(
            String(f.db.prepare('SELECT definition FROM xtea_table_bindings').get()!.definition),
          ).fields[1].type,
        ).toBe(target);
      }
    } finally {
      f.db.close();
    }
  });

test('integrated CLOB lossless width change succeeds; lossy narrowing refuses with schema, rows and bindings unchanged', () => {
  const f = fixture('NULL', 'CLOB');
  try {
    f.apply();
    const physical =
      '"' + String(f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical) + '"';
    const text = ' 日本😀 ';
    for (const [id, value] of [
      ['unicode', text],
      ['empty', ''],
      ['null', null],
    ] as const)
      f.db.prepare('INSERT INTO ' + physical + '(ID,V) VALUES(?,?)').run(id, value);
    const rows = () =>
      f.db
        .prepare('SELECT rowid,ID,V,typeof(V) AS storage FROM ' + physical + ' ORDER BY ID')
        .all();
    const original = rows();
    const field = f.document.tables[0]!.fields[1]!;
    field.size = text.length; // S03's size boundary is Java/JS UTF-16 length.
    expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
    f.apply();
    expect(rows()).toEqual(original);
    const schema = f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all();
    const bindings = f.db.prepare('SELECT * FROM xtea_table_bindings').all();
    field.size = text.length - 1;
    expect(
      f
        .inspect()
        .flatMap((change) => change.errors)
        .join(),
    ).toMatch(/桁数/);
    expect(() => f.apply()).toThrow(/桁数/);
    expect(f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all()).toEqual(schema);
    expect(f.db.prepare('SELECT * FROM xtea_table_bindings').all()).toEqual(bindings);
    expect(rows()).toEqual(original);
  } finally {
    f.db.close();
  }
});

test('integrated CLOB does not reinterpret text as native binary during retype', () => {
  const f = fixture('NULL', 'CLOB');
  try {
    f.apply();
    const physical =
      '"' + String(f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical) + '"';
    f.db.prepare('INSERT INTO ' + physical + '(ID,V) VALUES(?,?)').run('text', 'AQI=');
    const snapshot = () => ({
      schema: f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all(),
      bindings: f.db.prepare('SELECT * FROM xtea_table_bindings').all(),
      rows: f.db.prepare('SELECT * FROM ' + physical).all(),
    });
    const before = snapshot();
    f.document.tables[0]!.fields[1]!.type = 'BLOB';
    expect(
      f
        .inspect()
        .flatMap((change) => change.errors)
        .join(),
    ).toContain('バイナリ');
    // executeMigration is a low-level publisher; its caller owns rollback.
    expect(() => transaction(f.db, () => f.apply())).toThrow(/バイナリ/);
    expect(snapshot()).toEqual(before);
  } finally {
    f.db.close();
  }
});

test('integrated CLOB unmanaged default on an untouched column keeps its exact SQL and omitted-INSERT behavior', () => {
  const f = fixture('', 'CLOB');
  try {
    // Absence, not an explicit empty Default attribute, denotes unmanaged SQL.
    delete f.document.tables[0]!.fields[1]!.attributes.Default;
    f.apply();
    const name = String(f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical);
    const physical = '"' + name + '"';
    const raw =
      " /* clob default */ CONSTRAINT \"keep CLOB default\" DEFAULT (( /* exact */ ' 日本😀 ''external'' ' ))";
    f.db.exec(
      'DROP TABLE ' +
        physical +
        '; CREATE TABLE ' +
        physical +
        '(ID TEXT NOT NULL,V TEXT' +
        raw +
        ',UPDCOUNTER INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(ID)) STRICT',
    );
    f.db
      .prepare('INSERT INTO ' + physical + '(rowid,ID,V) VALUES(?,?,?)')
      .run(41, 'old', ' old 日本 ');
    const sql = () =>
      String(f.db.prepare('SELECT sql FROM sqlite_master WHERE name=?').get(name)!.sql);
    const defaultSQL = () =>
      f.db
        .prepare('PRAGMA table_info(' + physical + ')')
        .all()
        .find((column) => column.name === 'V')!.dflt_value;
    const exact = defaultSQL();
    expect(sql()).toContain(raw);
    f.document.tables[0]!.attributes.UpdateCounter = 'NEXT_COUNTER'; // Rebuild, leave CLOB untouched.
    expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
    f.apply();
    expect(sql()).toContain(raw);
    expect(defaultSQL()).toBe(exact);
    f.db.exec('INSERT INTO ' + physical + "(ID) VALUES('omitted')");
    expect(
      f.db.prepare('SELECT ID,V,typeof(V) AS storage FROM ' + physical + ' ORDER BY ID').all(),
    ).toEqual([
      { ID: 'old', V: ' old 日本 ', storage: 'text' },
      { ID: 'omitted', V: " 日本😀 'external' ", storage: 'text' },
    ]);
    expect(f.inspect()[0]!.differences).toEqual([]);
    const before = {
      sql: sql(),
      bindings: f.db.prepare('SELECT * FROM xtea_table_bindings').all(),
      rows: f.db.prepare('SELECT * FROM ' + physical).all(),
    };
    f.document.tables[0]!.fields[1]!.type = 'VARCHAR'; // Unmanaged owning-column edits still refuse.
    expect(
      f
        .inspect()
        .flatMap((change) => change.errors)
        .join(),
    ).toContain('DEFAULT');
    expect(() => f.apply()).toThrow(/DEFAULT/);
    expect({
      sql: sql(),
      bindings: f.db.prepare('SELECT * FROM xtea_table_bindings').all(),
      rows: f.db.prepare('SELECT * FROM ' + physical).all(),
    }).toEqual(before);
  } finally {
    f.db.close();
  }
});

for (const expression of ['random()', "'日本' || '語'", "CAST('text' AS CLOB)", "X'00ff'"])
  test(`integrated CLOB still refuses unsupported modeled default ${expression} before mutation`, () => {
    const f = fixture(expression, 'CLOB');
    try {
      expect(applicationTypeProblem(f.document.tables[0]!.fields[1]!)).toBeNull();
      const before = f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all();
      const errors = f
        .inspect()
        .flatMap((change) => change.errors)
        .join();
      expect(errors).toMatch(expression.startsWith('X') ? /バイナリ/ : /既定値SQL/);
      expect(() => f.apply()).toThrow(expression.startsWith('X') ? /バイナリ/ : /既定値SQL/);
      expect(f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all()).toEqual(before);
      expect(f.db.prepare('SELECT * FROM xtea_table_bindings').all()).toEqual([]);
    } finally {
      f.db.close();
    }
  });

for (const source of ['authored', 'native'] as const)
  test.each([
    'INTEGER(2)',
    'INT(2)',
    'SMALLINT(2)',
    'BIGINT(2)',
    "DOUBLE('2')",
    "CHAR('2')",
    "VARCHAR('2')",
    'DECIMAL(1,5,2)',
    "YEAR(DATE('2028-02-29'))",
    'SYSFUN.PI()',
    "XMLPARSE(DOCUMENT '<v/>' PRESERVE WHITESPACE)",
    'APP.MY_DATE()',
  ])(`1106b ${source} original root refusal retains original metadata: %s`, (expression) => {
    const f = fixture('NULL', 'DATE');
    try {
      f.apply();
      const physical = String(
        f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
      );
      f.db.exec('INSERT INTO "' + physical + "\"(ID) VALUES('kept')");
      definitionSource(f, expression, 'DATE', source);
      const metadata = structuredClone(f.document);
      const snapshot = () => ({
        schema: f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all(),
        bindings: f.db.prepare('SELECT * FROM xtea_table_bindings').all(),
        rows: f.db.prepare('SELECT * FROM "' + physical + '"').all(),
      });
      const before = snapshot();
      expect(
        f
          .inspect()
          .flatMap((change) => change.errors)
          .join(),
      ).toContain('DB2DefaultOption');
      expect(() => f.apply()).toThrow('DB2DefaultOption');
      expect(snapshot()).toEqual(before);
      expect(f.document).toEqual(metadata);
    } finally {
      f.db.close();
    }
  });
for (const source of ['authored', 'sql', 'native'] as const)
  test.each([
    'SUBSTR',
    'LOCATE',
    'BOOLEAN',
    'LIKE',
    'DIVIDE',
    'DECIMAL_OVERFLOW',
    'COALESCE_ARGUMENT',
    'COALESCE_SELECTED',
    'COALESCE_BOOLEAN',
    'EXP_OVERFLOW',
    'LOG_DOMAIN',
  ] as const)(
    `1106b ${source} dynamic %s source NULL/lazy errors; reopened invalid INSERT preserves old data`,
    (operation) => {
      const receiver =
        'CASE WHEN YEAR(CURRENT_DATE)=2028 THEN CAST(NULL AS VARCHAR(10)) ELSE VARCHAR(CURRENT_DATE) END';
      const reviewCases: Partial<Record<typeof operation, string>> = {
        DECIMAL_OVERFLOW:
          'DATE(((CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 1 ELSE 9999999999999999999999999999999 END)+1)-(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 0 ELSE 9999999999999999999999999999999 END))',
        COALESCE_ARGUMENT:
          'DATE(COALESCE(CAST(2 AS DECIMAL(31,1)),CAST(1/(YEAR(CURRENT_DATE)-2030) AS DECIMAL(31,0))))',
        COALESCE_SELECTED:
          'DATE(COALESCE(CAST(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 2 ELSE NULL END AS DECIMAL(31,1)),CAST(1000000000000000000000000000000 AS DECIMAL(31,0))))',
        COALESCE_BOOLEAN:
          "DATE(CASE WHEN COALESCE(TRUE,CAST(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 'false' ELSE 'bad' END AS BOOLEAN)) THEN 2 ELSE 3 END)",
        EXP_OVERFLOW: 'DATE(SYSFUN.EXP(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 0 ELSE 1000 END)+1)',
        LOG_DOMAIN: 'DATE(SYSFUN.LN(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 1 ELSE 0 END)+2)',
      };
      const expression =
        reviewCases[operation] ??
        (operation === 'DIVIDE'
          ? 'DATE(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 2 ELSE 1/0 END)'
          : operation === 'BOOLEAN'
            ? "DATE(CASE WHEN (CASE WHEN YEAR(CURRENT_DATE)=2028 THEN TRUE ELSE 'bad'||VARCHAR(CURRENT_DATE) END) THEN 2 ELSE 3 END)"
            : operation === 'LIKE'
              ? "DATE(CASE WHEN (CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 'abc' ELSE 'azx' END) LIKE '%z#q' ESCAPE '#' THEN 2 ELSE 3 END)"
              : 'DATE(CASE WHEN ' +
                (operation === 'SUBSTR'
                  ? 'SUBSTR(' + receiver + ',0)'
                  : "LOCATE('x'," + receiver + ',0)') +
                " IS NULL THEN CURRENT_DATE ELSE DATE('2001-01-01') END)");
      const root = mkdtempSync(join(tmpdir(), 'xtea-default-runtime-range-'));
      const path = join(root, 'data.sqlite3');
      const f = fixture(expression, 'DATE', undefined, path);
      let db = f.db;
      try {
        definitionSource(f, expression, 'DATE', source);
        db.function('current_date', () => '2028-02-29');
        expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
        f.apply();
        const physical = String(
            db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
          ),
          q = '"' + physical + '"';
        db.exec('INSERT INTO ' + q + "(ID) VALUES('old')");
        f.document.tables[0]!.attributes.UpdateCounter = 'NEW_COUNTER';
        transaction(db, () => f.apply());
        db.close();
        db = openDatabase(path);
        db.function('current_date', () => '2030-03-01');
        const before = db.prepare('SELECT * FROM ' + q).all();
        expect(() => db.exec('INSERT INTO ' + q + "(ID) VALUES('invalid')")).toThrow(
          operation === 'SUBSTR'
            ? 'SUBSTRの位置'
            : operation === 'LOCATE'
              ? '文字の開始位置'
              : operation === 'LIKE'
                ? 'ESCAPEシーケンス'
                : operation === 'DIVIDE' || operation === 'COALESCE_ARGUMENT'
                  ? 'ゼロ除算'
                  : operation === 'DECIMAL_OVERFLOW' || operation === 'COALESCE_SELECTED'
                    ? 'DECIMAL CAST'
                    : operation === 'EXP_OVERFLOW' || operation === 'LOG_DOMAIN'
                      ? 'SYSFUNのDOUBLE結果'
                      : 'BOOLEAN CAST',
        );
        expect(db.prepare('SELECT * FROM ' + q).all()).toEqual(before);
        expect(db.prepare('SELECT V FROM ' + q).get()!.V).toBe(
          operation === 'BOOLEAN' || operation === 'DIVIDE' || reviewCases[operation] !== undefined
            ? '1970-01-02'
            : operation === 'LIKE'
              ? '1970-01-03'
              : '2028-02-29',
        );
        expect(
          JSON.parse(
            String(db.prepare('SELECT definition FROM xtea_table_bindings').get()!.definition),
          ).fields[1].attributes.Default,
        ).toBe(f.document.tables[0]!.fields[1]!.attributes.Default);
      } finally {
        if (db.isOpen) db.close();
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

test('integrated CLOB NULL default still obeys the shared required-field constraint', () => {
  const f = fixture('NULL', 'CLOB');
  try {
    f.document.tables[0]!.fields[1]!.nullable = false;
    const before = f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all();
    expect(
      f
        .inspect()
        .flatMap((change) => change.errors)
        .join(),
    ).toContain('Valueを入力してください');
    expect(() => f.apply()).toThrow('Valueを入力してください');
    expect(f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all()).toEqual(before);
  } finally {
    f.db.close();
  }
});

test.each([
  'FLOAT',
  'DOUBLE PRECISION',
  'TEXT',
  'LONGVARCHAR',
  'NCLOB',
  'NUMBER',
  'DATETIME',
  'JSON',
  'ARRAY',
  'JAVA_OBJECT',
  'STRUCT',
  'XML',
  'SQLXML',
  'OTHER',
])(
  'physical %s has no shared scalar adapter and stays visibly refused, not silently TEXT',
  (type) => {
    const field = { ...newField('V', 'Value'), type };
    expect(applicationTypeProblem(field)).toContain('未対応のデータ型');
    const f = fixture('NULL', type);
    try {
      const before = f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all();
      expect(
        f
          .inspect()
          .flatMap((change) => change.errors)
          .join(),
      ).toContain(type);
      expect(() => f.apply()).toThrow(type);
      expect(f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all()).toEqual(before);
    } finally {
      f.db.close();
    }
  },
);
