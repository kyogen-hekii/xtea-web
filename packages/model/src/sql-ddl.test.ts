import { expect, test } from 'vitest';
import { newDocument } from './application';
import { addTableFromSQL, parseCreateTable, sqlTokens } from './sql-ddl';

test.each([
  'CHAR',
  'VARCHAR',
  'TEXT',
  'INTEGER',
  'SMALLINT',
  'BIGINT',
  'DOUBLE',
  'DECIMAL',
  'NUMERIC',
  'REAL',
  'DATE',
  'TIME',
  'TIMETZ',
  'TIMESTAMP',
  'TIMESTAMPTZ',
])('help-listed type %s maps to a canonical definition', (type) => {
  const parsed = parseCreateTable(`CREATE TABLE T (ID INTEGER PRIMARY KEY, V ${type})`);
  expect(parsed.table.fields[1]!.type).toBe(type === 'TEXT' ? 'LONG VARCHAR' : type);
  expect(parsed.table.fields[0]!.nullable).toBe(false);
});
test('quoted identifiers, escaped strings, precision, composite constraints and ignored foreign keys', () => {
  const { table, notices } = parseCreateTable(`-- definition only
    CREATE TABLE "Order" ("Key" VARCHAR(20) NOT NULL, Seq SMALLINT, Amount NUMERIC(14,3) DEFAULT (-2.500), Label TEXT DEFAULT 'a;''b', Peer INTEGER REFERENCES Parent(ID) ON DELETE SET NULL,
    CONSTRAINT pk PRIMARY KEY("Key", Seq), CONSTRAINT uq UNIQUE(Label), FOREIGN KEY (Peer) REFERENCES Parent(ID) ON UPDATE CASCADE); /* end */`);
  expect(table.fields[2]).toMatchObject({
    type: 'NUMERIC',
    size: 14,
    scale: 3,
    attributes: { Default: '-2.500' },
  });
  expect(table.fields[3]!.attributes.Default).toBe("'a;''b'");
  expect(table.keys).toEqual([
    { type: 'PK', fields: ['Key', 'Seq'] },
    { type: 'SK', fields: ['Label'] },
  ]);
  expect(table.fields[1]!.nullable).toBe(false);
  expect(notices).toHaveLength(2);
  expect(table.references).toEqual([]);
});
test.each([
  'CREATE TABLE T (a MYSTERY)',
  'CREATE TABLE T (a INTEGER CHECK(a>0))',
  'CREATE TABLE T (a INTEGER GENERATED ALWAYS AS (1))',
  'CREATE TABLE T (a INTEGER); DELETE FROM T',
  'CREATE TABLE T (a INTEGER DEFAULT random())',
  'CREATE TABLE T (a INTEGER, A VARCHAR)',
  'CREATE TABLE T (a INTEGER, PRIMARY KEY(missing))',
  'CREATE TABLE T (a INTEGER PRIMARY KEY, PRIMARY KEY(a))',
  'CREATE TABLE T (a DECIMAL(2,3))',
  'CREATE TABLE T AS SELECT 1',
  'CREATE TEMP TABLE T (a INTEGER)',
  'CREATE TABLE T (a INTEGER) STRICT',
  'CREATE TABLE T (a INTEGER,)',
  "CREATE TABLE T (a INTEGER DEFAULT 'unclosed)",
])('unsupported or ambiguous DDL fails atomically: %s', (sql) =>
  expect(() => parseCreateTable(sql)).toThrow(),
);
test('ordinary document addition chooses a subsystem and rejects duplicate table IDs without mutating input', () => {
  const document = newDocument('runtime', 'Authored', 'Authored');
  document.groups = [{ id: 'S', name: 'Subsystem' }];
  const before = structuredClone(document);
  const added = addTableFromSQL(document, 'S', 'CREATE TABLE T (ID INTEGER PRIMARY KEY)');
  expect(document).toEqual(before);
  expect(added.document.tables[0]!.group).toBe('S');
  expect(() => addTableFromSQL(added.document, 'S', 'CREATE TABLE t (ID INTEGER)')).toThrow('重複');
  expect(() => addTableFromSQL(document, 'missing', 'CREATE TABLE t (ID INTEGER)')).toThrow(
    'サブシステム',
  );
});
test('shared-adapter typed/default constants and standard timezone aliases are parsed without evaluation', () => {
  const { table, notices } = parseCreateTable(
    "CREATE TABLE T (ID INTEGER PRIMARY KEY, Z TIME WITH TIME ZONE, STAMP TIMESTAMP WITH TIME ZONE, LOCAL TIME WITHOUT TIME ZONE, D DATE DEFAULT ((DATE '2024-02-29')), S VARCHAR(20) DEFAULT N'文字', REF INTEGER REFERENCES P(ID) NOT NULL)",
  );
  expect(table.fields.map((f) => f.type)).toEqual([
    'INTEGER',
    'TIMETZ',
    'TIMESTAMPTZ',
    'TIME',
    'DATE',
    'VARCHAR',
    'INTEGER',
  ]);
  expect(table.fields[4]!.attributes.Default).toBe("DATE '2024-02-29'");
  expect(table.fields[5]!.attributes.Default).toBe("N'文字'");
  expect(table.fields[6]!.nullable).toBe(false);
  expect(notices).toHaveLength(1);
  expect(() => parseCreateTable('CREATE TABLE T (CONSTRAINT missing A INTEGER)')).toThrow(
    'テーブル制約',
  );
  expect(() => parseCreateTable('CREATE TABLE T (A INTEGER NULL NOT NULL)')).toThrow('競合');
});
test('single-statement lexer handles comments and quoted delimiters, refuses malformed input', () => {
  expect(sqlTokens("SELECT ';' /* ; */; -- end")).toEqual(['SELECT', "';'"]);
  expect(() => sqlTokens('SELECT 1; SELECT 2')).toThrow('1文');
  expect(() => sqlTokens('SELECT /* unclosed')).toThrow('コメント');
});
