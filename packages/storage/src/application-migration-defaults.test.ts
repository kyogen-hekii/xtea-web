import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { newDocument, newField, newTable } from '@xtea/model';
import { inspectMigration, executeMigration } from './application-migration';
import { applicationTypeProblem } from './application-physical-values';
import { transaction } from './sqlite';

function fixture(expression: string, type = 'VARCHAR', webDefault?: string) {
  const db = new DatabaseSync(':memory:');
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
  'original DB register %s is not guessed from a Web identity (named S12/E18 owner)',
  (expression) => {
    const f = fixture(expression);
    f.document.tables[0]!.fields[1]!.size = 200; // native schema register requires width >=128
    try {
      const before = f.db.prepare('SELECT * FROM sqlite_master').all();
      expect(
        f
          .inspect()
          .flatMap((change) => change.errors)
          .join(),
      ).toContain('S12/E18');
      expect(() => f.apply()).toThrow(/S12\/E18/);
      expect(f.db.prepare('SELECT * FROM sqlite_master').all()).toEqual(before);
    } finally {
      f.db.close();
    }
  },
);
test.each(['DATE(1+2)', 'DATE(ABS(-1))', "TIMESTAMP(CURRENT_DATE,'12:30:45')"])(
  'original constructor expression/context %s has a named E18 adapter owner',
  (expression) => {
    const f = fixture(expression, expression.startsWith('TIMESTAMP') ? 'TIMESTAMP' : 'DATE');
    try {
      expect(
        f
          .inspect()
          .flatMap((change) => change.errors)
          .join(),
      ).toContain('E18');
    } finally {
      f.db.close();
    }
  },
);
test.each(["TIME('24:00:00')", "TIME('12 AM')", "DATE('1500365')", "DATE('February 29, 2028')"])(
  'original locale/calendar/time value %s names the shared temporal adapter owner, never guesses',
  (expression) => {
    const f = fixture(expression, expression.startsWith('TIME') ? 'TIME' : 'DATE');
    try {
      expect(
        f
          .inspect()
          .flatMap((change) => change.errors)
          .join(),
      ).toContain('E18/S03');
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
