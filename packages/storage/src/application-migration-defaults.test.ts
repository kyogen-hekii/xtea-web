import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { newDocument, newField, newTable } from '@xtea/model';
import { inspectMigration, executeMigration } from './application-migration';
import { applicationTypeProblem } from './application-physical-values';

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
  "X'00FF'",
  '(SELECT 1)',
  '(1) NOT NULL',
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

test.each(['ARRAY', 'JAVA_OBJECT', 'STRUCT', 'XML', 'SQLXML', 'OTHER'])(
  'physical %s has no shared scalar adapter and stays visibly refused, not silently TEXT',
  (type) => {
    const field = { ...newField('V', 'Value'), type };
    expect(applicationTypeProblem(field)).toContain('未対応のデータ型');
    const f = fixture('NULL', type);
    try {
      expect(
        f
          .inspect()
          .flatMap((change) => change.errors)
          .join(),
      ).toContain(type);
    } finally {
      f.db.close();
    }
  },
);
