import { expect, test } from 'vitest';
import { newDocument } from './application';
import {
  addTableFromSQL,
  parseCreateTable,
  parseSqlDefaultExpression,
  parseSqlDefault,
  validateSqlDefaultArguments,
  sqlTokens,
  sqlTokenSpans,
} from './sql-ddl';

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
test.each(["X''", "X'00ff80'", "x'CAFE'"])(
  'shared DEFAULT binary atom validates exact hex without evaluation: %s',
  (atom) => {
    expect(
      parseCreateTable('CREATE TABLE T (V VARCHAR DEFAULT ((' + atom + ')))').table.fields[0]!
        .attributes.Default,
    ).toBe(atom.replace(/^x/, 'X'));
  },
);
test.each(["X'0'", "X'GG'", "X'00 01'", "X'00''01'", "X'00' || X'01'"])(
  'shared DEFAULT malformed/executable binary expression stays refused: %s',
  (atom) => {
    expect(() => parseCreateTable('CREATE TABLE T (V VARCHAR DEFAULT ' + atom + ')')).toThrow();
  },
);
test.each([
  ["DATE('2028-02-29')", 'temporal'],
  ["TIME('12:30:00')", 'temporal'],
  ["TIMESTAMP('2028-02-29','12:30:00')", 'temporal'],
  ["TIMESTAMP(DATE('2028-02-29'), TIME('12:30:00'))", 'temporal'],
  ["{d '2028-02-29'}", 'atom'],
  ["{t '12:30:00'}", 'atom'],
  ["{ts '2028-02-29 12:30:00'}", 'atom'],
  ['CURRENT DATE', 'current'],
  ['CURRENT TIME', 'current'],
  ['CURRENT TIMESTAMP', 'current'],
  ['USER', 'register'],
  ['CURRENT_USER', 'register'],
  ['SESSION_USER', 'register'],
  ['CURRENT_ROLE', 'register'],
  ['CURRENT SCHEMA', 'register'],
  ['CURRENT SQLID', 'register'],
])('bundled Derby original DEFAULT production %s is shared with CREATE TABLE', (text, kind) => {
  const node = parseSqlDefault(text);
  expect(node.kind).toBe(kind);
  expect(
    parseCreateTable('CREATE TABLE T (V VARCHAR DEFAULT ' + text + ')').table.fields[0]!.attributes
      .Default,
  ).toBe(node.sql);
});
test.each([
  ['020280229123045', 'number', 'exact'],
  ['+020280229123045', 'number', 'exact'],
  ['020280229123045.', 'number', 'exact'],
  ['020280229123045.00', 'number', 'exact'],
  ['020280229123045e0', 'number', 'approximate'],
  ["'020280229123045'", 'string', undefined],
  ["'+20280229123045'", 'string', undefined],
  ["'20280229123045'", 'string', undefined],
] as const)(
  'RV04 shared DEFAULT parser keeps argument kind without normalizing source: %s',
  (source, valueKind, numericKind) => {
    const text = 'TIMESTAMP(' + source + ')';
    const node = parseSqlDefault(text);
    if (node.kind !== 'temporal') throw new Error('missing temporal constructor');
    expect(node.args[0]).toMatchObject({ kind: 'atom', valueKind, sql: source });
    expect('numericKind' in node.args[0]! ? node.args[0].numericKind : undefined).toBe(numericKind);
    expect(
      parseCreateTable('CREATE TABLE T (V TIMESTAMP DEFAULT ' + text + ')').table.fields[0]!
        .attributes.Default,
    ).toBe(text);
  },
);
// TimeTypeCompiler:43–63; TimestampOperatorNode:94–101; unary binding types.
// Unary numeric TIMESTAMP remains the separately approved RV04 compatibility path.
const constructorSlots = [
  [
    'DATE argument',
    (arg: string) => 'DATE(' + arg + ')',
    ['number', 'string', 'DATE', 'TIMESTAMP', 'null'],
  ],
  ['TIME argument', (arg: string) => 'TIME(' + arg + ')', ['string', 'TIME', 'TIMESTAMP', 'null']],
  [
    'unary TIMESTAMP argument',
    (arg: string) => 'TIMESTAMP(' + arg + ')',
    ['number', 'string', 'TIMESTAMP', 'null'],
  ],
  [
    'binary TIMESTAMP first',
    (arg: string) => 'TIMESTAMP(' + arg + ',TIME(NULL))',
    ['string', 'DATE', 'null'],
  ],
  [
    'binary TIMESTAMP second',
    (arg: string) => 'TIMESTAMP(DATE(NULL),' + arg + ')',
    ['string', 'TIME', 'null'],
  ],
] as const;
const constructorArguments = [
  ['NULL', 'null'],
  ["'2028-02-29'", 'string'],
  ['020280229123045', 'number'],
  ['1.23e0', 'number'],
  ['TRUE', 'boolean'],
  ["X'00'", 'binary'],
  ['DATE(NULL)', 'DATE'],
  ['TIME(NULL)', 'TIME'],
  ['TIMESTAMP(NULL)', 'TIMESTAMP'],
  ["DATE '2028-02-29'", 'DATE'],
  ["TIME '01:23:00'", 'TIME'],
  ["TIMESTAMP '2028-02-29 12:30:45'", 'TIMESTAMP'],
  ["{d '2028-02-29'}", 'DATE'],
  ["{t '01:23:00'}", 'TIME'],
  ["{ts '2028-02-29 12:30:45'}", 'TIMESTAMP'],
  ['CURRENT_DATE', 'DATE'],
  ['CURRENT_TIME', 'TIME'],
  ['CURRENT_TIMESTAMP', 'TIMESTAMP'],
  ['USER', 'string'],
  ['CURRENT SCHEMA', 'string'],
] as const;
for (const [slot, build, allowed] of constructorSlots)
  test.each(constructorArguments)(
    'RV05 static type matrix ' + slot + ': %s is %s',
    (argument, type) => {
      const node = parseSqlDefault(build(argument));
      if (node.kind !== 'temporal') throw new Error('missing constructor');
      if ((allowed as readonly string[]).includes(type))
        expect(validateSqlDefaultArguments(node)).toBe(node.type);
      else expect(() => validateSqlDefaultArguments(node)).toThrow(/引数の型/);
    },
  );
test.each([
  'TIMESTAMP(NULL,TIME(DATE(NULL)))',
  'TIMESTAMP(DATE(TIME(NULL)),NULL)',
  'DATE(TIME(DATE(NULL)))',
  'TIME(DATE(TIMESTAMP(NULL)))',
])('RV05 validates every nested constructor before any outer NULL can propagate: %s', (text) => {
  expect(() => validateSqlDefaultArguments(parseSqlDefault(text))).toThrow(/引数の型/);
});

test('shared default-expression entry point rejects every extra-clause escape, retains atoms only', () => {
  expect(parseSqlDefaultExpression("(( /* exact */ X'00Ff'))")).toBe("X'00Ff'");
  expect(parseSqlDefaultExpression("(( 'name,(value)' ))")).toBe("'name,(value)'");
  for (const expression of [
    '1 NOT NULL',
    '1) --',
    "'safe') /* close wrapper */ --",
    'NULL UNIQUE',
    '1, injected INTEGER',
    '1) STRICT; --',
    '(1+2)',
    'abs(-2)',
    'CAST(1 AS INTEGER)',
    'CASE WHEN TRUE THEN 1 ELSE 0 END',
    '(SELECT 1)',
  ])
    expect(() => parseSqlDefaultExpression(expression)).toThrow();
});
test('shared token spans permit a name-only replacement without changing SQL operator/literal adjacency', () => {
  const sql = `CREATE /* header */ INDEX "名" ON records(VALUE || '!') WHERE VALUE != 'excluded' AND CAST(VALUE AS BLOB)>=X'00'; -- end`;
  const spans = sqlTokenSpans(sql);
  for (const token of spans) expect(sql.slice(token.start, token.end)).toBe(token.text);
  const name = spans.find((token) => token.text === '"名"')!;
  expect(sql.slice(0, name.start) + '"fresh"' + sql.slice(name.end)).toBe(
    sql.replace('"名"', '"fresh"'),
  );
});
test('single-statement lexer handles comments and quoted delimiters, refuses malformed input', () => {
  expect(sqlTokens("SELECT ';' /* ; */; -- end")).toEqual(['SELECT', "';'"]);
  expect(() => sqlTokens('SELECT 1; SELECT 2')).toThrow('1文');
  expect(() => sqlTokens('SELECT /* unclosed')).toThrow('コメント');
});
