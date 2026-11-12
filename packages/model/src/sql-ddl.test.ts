import { expect, test } from 'vitest';
import {
  multipleVolatilePredicates,
  singleVolatilePredicates,
  volatileDefault,
} from '../../../tests/fixtures/sql-volatile-order';
import { newDocument, newTable } from './application';
import { incompatibleBlobCases } from '../../../tests/fixtures/sql-r11-cases';
import {
  addTableFromSQL,
  parseCreateTable,
  parseSqlDefaultExpression,
  parseSqlPredicate,
  parseSqlDefault,
  validateSqlDefaultArguments,
  validateSqlDefaultCacheSafety,
  validateSqlVolatileEvaluation,
  sqlSysfunNames,
  sqlSysfunVolatility,
  validateSqlRegeneratedOperand,
  sqlTokens,
  sqlTokenSpans,
} from './sql-ddl';

test('RV06 catalog explicitly classifies every routine; fixed RAND seeds remain volatile', () => {
  expect(Object.keys(sqlSysfunVolatility).sort()).toEqual([...sqlSysfunNames].sort());
  expect(
    Object.entries(sqlSysfunVolatility)
      .filter(([, value]) => value === 'volatile')
      .map(([name]) => name)
      .sort(),
  ).toEqual(['RAND', 'RANDOM']);
});
test.each(multipleVolatilePredicates)(
  'RV06 DEFAULT multi-call refusal preserves AST: %s',
  (text) => {
    const node = parseSqlDefault(volatileDefault(text)),
      before = structuredClone(node);
    expect(() => validateSqlDefaultCacheSafety(node)).toThrow(
      /複数volatile呼出し.*D16\(a\).*区分1.*ADR 0008/,
    );
    expect(node).toEqual(before);
  },
);
test.each(singleVolatilePredicates)(
  'RV06 existing single-call/stable DEFAULT remains legal: %s',
  (text) => {
    const node = parseSqlDefault(volatileDefault(text));
    expect(() => validateSqlDefaultCacheSafety(node)).not.toThrow();
    expect(() => validateSqlDefaultCacheSafety(node)).not.toThrow();
  },
);
test('RV06 graph aliases are not extra calls, but distinct call objects are; inputs propagate volatility', () => {
  const call = { kind: 'sysfun', name: 'RANDOM', args: [], sql: 'SYSFUN.RANDOM()' };
  expect(() =>
    validateSqlVolatileEvaluation({
      value: call,
      outputs: [{ value: call }],
      selector: call,
      betweenLeft: call,
    }),
  ).not.toThrow();
  expect(() => validateSqlVolatileEvaluation({ left: call, right: structuredClone(call) })).toThrow(
    '複数volatile呼出し',
  );
  expect(() =>
    validateSqlVolatileEvaluation({
      kind: 'concat',
      args: [
        { kind: 'input', slot: 0, nondeterministic: true },
        { kind: 'input', slot: 1, nondeterministic: true },
      ],
    }),
  ).toThrow('複数volatile呼出し');
  expect(() => validateSqlVolatileEvaluation(call)).not.toThrow();
});

test.each(incompatibleBlobCases)(
  'RV03 BLOB/bit CASE is a check-time type error, including NULL/dead branches: %s',
  (expression) => {
    const node = parseSqlDefault('DATE(LENGTH(' + expression + '))');
    const before = structuredClone(node);
    expect(() => validateSqlDefaultArguments(node)).toThrow(
      /ConditionalNode.*BLOB\(java.sql.Blob\).*byte\[\]/,
    );
    expect(node).toEqual(before);
  },
);

test('regenerable input slots are followed except through NULLIF retained left, never its right', () => {
  const input = {
    kind: 'input',
    slot: 0,
    target: 'INTEGER',
    size: 10,
    scale: 0,
    sql: 'input',
  } as const;
  const zero = parseSqlDefault('0');
  const slots: number[] = [];
  const check = (slot: number) => {
    slots.push(slot);
    throw new Error('hidden D16 risk');
  };
  expect(() => validateSqlRegeneratedOperand(input, 'bound', check)).toThrow('hidden D16 risk');
  expect(slots).toEqual([0]);
  slots.length = 0;
  expect(() =>
    validateSqlRegeneratedOperand(
      { kind: 'scalar', name: 'NULLIF', args: [input, zero], sql: '' },
      'bound',
      check,
    ),
  ).not.toThrow();
  expect(slots).toEqual([]);
  expect(() =>
    validateSqlRegeneratedOperand(
      { kind: 'scalar', name: 'NULLIF', args: [zero, input], sql: '' },
      'bound',
      check,
    ),
  ).toThrow('hidden D16 risk');
  expect(slots).toEqual([0]);
});
const cacheCase = 'CASE 2 WHEN 2 THEN 2 ELSE 3 END';
test.each(
  [
    '(' + cacheCase + ') IN (0,1)',
    '(' + cacheCase + ') NOT IN (0,1)',
    '(' + cacheCase + ') IN (0)',
    '(' + cacheCase + ') NOT IN (0)',
    '(' + cacheCase + ') BETWEEN 1 AND 3',
    '(' + cacheCase + ') NOT BETWEEN 1 AND 3',
    'COALESCE(' + cacheCase + ',4)=2',
    'SYSFUN.RANDOM() IN (0,1)',
    'SYSFUN.RANDOM() BETWEEN 0 AND 1',
    'NULLIF(SYSFUN.RANDOM(),0)=0',
    'COALESCE(2,SYSFUN.RAND(0))=2',
  ].flatMap((condition) => [
    condition,
    'NOT (' + condition + ')',
    'NOT NOT (' + condition + ')',
    'NOT ((' + condition + ') AND TRUE)',
    'NOT ((' + condition + ') OR FALSE)',
  ]),
)(
  'D16 RV08 shared DEFAULT check refuses any polarity without changing its tree: %s',
  (condition) => {
    const node = parseSqlDefault('DATE(CASE WHEN ' + condition + ' THEN 2 ELSE 3 END)');
    const before = structuredClone(node);
    expect(() => validateSqlDefaultCacheSafety(node)).toThrow('D16(a)');
    expect(node).toEqual(before);
  },
);
test.each([
  "DATE(XMLPARSE(DOCUMENT '<v/>' PRESERVE WHITESPACE))",
  "DATE(XMLSERIALIZE(XMLPARSE(DOCUMENT '<v/>' PRESERVE WHITESPACE) AS VARCHAR(100)))",
  "DATE(XMLQUERY('/v' PASSING BY REF XMLPARSE(DOCUMENT '<v/>' PRESERVE WHITESPACE) EMPTY ON EMPTY))",
  "DATE(CASE WHEN XMLEXISTS('/v' PASSING BY REF XMLPARSE(DOCUMENT '<v/>' PRESERVE WHITESPACE)) THEN 2 ELSE 3 END)",
  'DATE(APP.MY_DATE())',
  'DATE(OTHER.PICK_VALUE(2))',
])(
  'D16 category 3 XML/uncatalogued Java SQL routines report a positioned specification refusal: %s',
  (text) => {
    expect(() => parseSqlDefault(text)).toThrow(/D16\(a\).*区分3.*位置/s);
  },
);

test.each(['PI()', 'COS(0)', '"PI"()', 'cos(0)'])(
  'ordinary SYSFUN fallback is canonical, not a rare Java refusal: %s',
  (text) => expect(parseSqlDefault('DATE(' + text + ')').sql).toMatch(/DATE\(SYSFUN\.(PI|COS)\(/),
);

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

test.each([
  'DATE(1+2)',
  'DATE(1+2*3)',
  'DATE((1+2)*3)',
  'DATE(ABS(-1))',
  'DATE(-(-2))',
  'DATE(5/2)',
  'DATE(ABS(NULL))',
  'DATE(+(ABS(-2)))',
])(
  'shared argument numeric grammar %s remains nested under an original temporal constructor',
  (text) => {
    const node = parseSqlDefault(text);
    expect(validateSqlDefaultArguments(node)).toBe('DATE');
    expect(
      parseCreateTable('CREATE TABLE T(V DATE DEFAULT ' + text + ')').table.fields[0]!.attributes
        .Default,
    ).toBe(node.sql);
  },
);
test.each([
  'TIME(1+2)',
  "DATE(ABS('1'))",
  "TIME(+'12:30:00')",
  "DATE(+'2028-02-29')",
  "TIMESTAMP(NULL,TIME(+'12:30:00'))",
  'DATE(TRUE+NULL)',
  'TIMESTAMP(NULL,TIME(1+2))',
  "DATE(NULL+TIME('12:30:00'))",
])('numeric AST %s validates types before values/NULL propagation', (text) => {
  expect(() => validateSqlDefaultArguments(parseSqlDefault(text))).toThrow(/引数の型/);
});
test.each([
  "DATE('2028-' || '02-29')",
  "DATE('1'+2)",
  'DATE(CAST(1 AS INTEGER))',
  'DATE(CAST(4 AS DECIMAL(31,0))/3)',
  'DATE(SQRT(4))',
  'DATE(ABSVAL(-2))',
  'DATE(MOD(8,3))',
  'DATE(COALESCE(NULL,2))',
  'DATE(VALUE(NULL,2))',
  'DATE(NULLIF(2,3))',
  'DATE(CASE WHEN (1+1=2) AND NOT (NULL IS NOT NULL) THEN 2 ELSE 3 END)',
  'DATE(CASE 10 WHEN 9 THEN 99 WHEN 10 THEN 2 ELSE 3 END)',
  "DATE(LENGTH('🙂'))",
  "DATE(LOCATE('2','🙂2028'))",
  "DATE(SUBSTR('🙂2028-02-29',3,10))",
  "DATE(TRIM(BOTH 'x' FROM 'x2028-02-29x'))",
  "DATE({fn SUBSTRING('2028-02-29',1,10)})",
])('case 7 shared argument AST survives CREATE TABLE without a second grammar: %s', (text) => {
  const node = parseSqlDefault(text);
  expect(validateSqlDefaultArguments(node)).toBe('DATE');
  expect(
    parseCreateTable('CREATE TABLE T(V DATE DEFAULT ' + text + ')').table.fields[0]!.attributes
      .Default,
  ).toBe(node.sql);
});
test.each([
  'DATE(CAST(TRUE AS INTEGER))',
  'DATE(CASE WHEN 1 THEN 2 ELSE 3 END)',
  'DATE(CASE WHEN TRUE THEN 2 ELSE FALSE END)',
  'DATE(CASE WHEN TRUE THEN NULL ELSE NULL END)',
  'TIME(CASE WHEN TRUE THEN DATE(NULL) ELSE DATE(NULL) END)',
  'DATE(COALESCE(NULL,NULL))',
  'DATE(SUBSTR(1,1))',
  "DATE(LOCATE('x',1))",
  "DATE(TRIM('x' FROM 1))",
])('case 7 validates every static slot before NULL/branch evaluation: %s', (text) => {
  expect(() => validateSqlDefaultArguments(parseSqlDefault(text))).toThrow();
});

test.each([
  ["CAST('2' AS INTEGER)", true],
  ["CAST('2' AS DECIMAL(5,0))", true],
  ["CAST('2' AS DOUBLE)", false],
  ["CAST(CAST('2' AS VARCHAR(2)) AS DOUBLE)", false],
  ['CAST(CAST(NULL AS VARCHAR(2)) AS DOUBLE)', false],
  ["CAST(CASE WHEN TRUE THEN '2' ELSE '3' END AS DOUBLE)", false],
  ["CAST('1'||'2' AS DOUBLE)", false],
  ['CAST(2 AS DOUBLE)', true],
  ['CAST(2 AS CHAR(10))', true],
  ['CAST(2.0 AS CHAR(10))', true],
  ['CAST(2 AS VARCHAR(10))', false],
  ['CAST(2e0 AS CHAR(10))', false],
  ['CAST(CAST(2 AS DOUBLE) AS CHAR(10))', false],
  ['CAST(SQRT(4) AS CHAR(10))', false],
  ['CAST(CASE WHEN TRUE THEN 2 ELSE 3e0 END AS CHAR(10))', false],
  ['CAST(COALESCE(2,3e0) AS CHAR(10))', false],
  ['CAST(NULLIF(2,3e0) AS CHAR(10))', true],
  ['CAST(CASE WHEN 1e0=1 THEN 2 ELSE 3 END AS CHAR(10))', true],
  ['CAST(CAST(NULL AS DOUBLE) AS CHAR(10))', false],
  ["CAST(DATE('2028-02-29') AS VARCHAR(10))", true],
  ["CAST(TIME('24:00:00') AS VARCHAR(8))", true],
] as const)(
  'RV05 explicit CAST family legality (not datatype-function rules): %s',
  (cast, allowed) => {
    const live = parseSqlDefault('DATE(' + cast + ')');
    const dead = parseSqlDefault('DATE(CASE WHEN TRUE THEN 2 ELSE LENGTH(' + cast + ') END)');
    for (const node of [live, dead]) {
      if (allowed) expect(validateSqlDefaultArguments(node)).toBe('DATE');
      else expect(() => validateSqlDefaultArguments(node)).toThrow(/CASTの引数の型/);
    }
  },
);

test('original internal-SQL restriction and JDBC register/length profiles stay distinct', () => {
  expect(() => parseSqlDefault('DATE(GETCURRENTCONNECTION())')).toThrow(/INTERNAL_SQL_ILLEGAL/);
  expect(validateSqlDefaultArguments(parseSqlDefault('DATE({fn USER()})'))).toBe('DATE');
  expect(validateSqlDefaultArguments(parseSqlDefault("DATE({fn LENGTH('a ')})"))).toBe('DATE');
  for (const type of ['CHAR(255)', 'VARCHAR(32673)', 'CHAR(1,1)', 'VARCHAR(1,0)'])
    expect(() => parseSqlDefault("DATE(CAST('1' AS " + type + '))')).toThrow(/CAST/);
});

test.each([
  "DATE(INTEGER('2.9'))",
  'DATE(INT(2))',
  'DATE(SMALLINT(2))',
  'DATE(BIGINT(2))',
  "DATE(DOUBLE('2.9'))",
  'DATE(LENGTH(CHAR(DOUBLE(2))))',
  "DATE(LENGTH(VARCHAR('🙂')))",
  "DATE(YEAR(DATE('2028-02-29')))",
  "DATE(MONTH('02/29/2028'))",
  "DATE(DAY(DATE('1582-10-10')))",
  "DATE(HOUR(TIME('24:00:00')))",
  "DATE(MINUTE('01.02.03'))",
  "DATE(SECOND(TIMESTAMP('2028-02-29 24:00:00.5')))",
  'DATE(YEAR({fn CURDATE()}))',
  'DATE(HOUR({fn CURTIME()}))',
  "DATE({fn LENGTH(CHAR('a',3))})",
  'DATE(INTEGER(CAST(NULL AS INTEGER)))',
])('1106b grammar/binder allow nested function, never a second default grammar: %s', (text) => {
  const node = parseSqlDefault(text);
  expect(validateSqlDefaultArguments(node)).toBe('DATE');
  expect(
    parseCreateTable('CREATE TABLE T(V DATE DEFAULT ' + text + ')').table.fields[0]!.attributes
      .Default,
  ).toBe(node.sql);
});
test.each([
  'DATE(VARCHAR(2))',
  'DATE(INTEGER(TRUE))',
  'DATE(INTEGER(NULL))',
  'DATE(YEAR(TIME(NULL)))',
  'DATE(HOUR(DATE(NULL)))',
])('1106b static function type error is visible before values: %s', (text) =>
  expect(() => validateSqlDefaultArguments(parseSqlDefault(text))).toThrow(/原本|NULL|型/),
);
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
])('1106b root function is refused by original DEFAULT grammar: %s', (text) =>
  expect(() => parseSqlDefault(text)).toThrow('DB2DefaultOption'),
);

test.each([
  'DATE(CASE 2 WHEN 1,2 THEN 2 ELSE 3 END)',
  'DATE(CASE 2 WHEN IN (1,2) THEN 2 ELSE 3 END)',
  'DATE(CASE WHEN 2 NOT IN (1,3) THEN 2 ELSE 3 END)',
  'DATE(CASE WHEN 2 BETWEEN 1 AND 3 THEN 2 ELSE 3 END)',
  'DATE(CASE 2 WHEN NOT BETWEEN 3 AND 4 THEN 2 ELSE 3 END)',
])('1106b wider CASE retains shared parse/import path: %s', (text) =>
  expect(validateSqlDefaultArguments(parseSqlDefault(text))).toBe('DATE'),
);
test.each([
  "DATE(CASE WHEN 1 IN (1,'x') THEN 2 ELSE 3 END)",
  'DATE(CASE WHEN 1 IN () THEN 2 ELSE 3 END)',
  'DATE(CASE WHEN 2 BETWEEN 1 THEN 2 ELSE 3 END)',
])('1106b wider predicates fail visibly for bad types/syntax: %s', (text) =>
  expect(() => validateSqlDefaultArguments(parseSqlDefault(text))).toThrow(),
);

test.each([
  "DATE({fn LENGTH garbage 'a')})",
  "DATE({fn CASE WHEN TRUE THEN 'a' ELSE 'b' END})",
  'DATE({fn APP.MY_DATE()})',
])(
  'JDBC grammar never skips an opener or accepts arbitrary expression/routine escapes: %s',
  (text) => expect(() => parseSqlDefault(text)).toThrow(/必要|escapedValueFunction/),
);

test.each([
  "DATE({fn CONCAT('2028-','02-29')})",
  "DATE(CASE WHEN 'abc' LIKE 'a%' THEN 2 ELSE 3 END)",
  "DATE(CASE WHEN 'abc' NOT LIKE 'a_' THEN 2 ELSE 3 END)",
  "DATE(CASE 'a_b' WHEN LIKE 'a#_b' ESCAPE '#' THEN 2 ELSE 3 END)",
  'DATE(SYSFUN.PI())',
  'DATE({fn PI()})',
  'DATE(SYSFUN.SIGN(-2))',
  'DATE(SYSFUN.CEIL(1.5))',
  'DATE({fn CEILING(1.5)})',
  'DATE(SYSFUN.FLOOR(2.5))',
  'DATE(SYSFUN.DEGREES(1))',
  'DATE({fn RADIANS(180)})',
  'DATE("SYSFUN"."PI"())',
  "DATE(LENGTH(CAST('abc' AS CLOB)))",
  "DATE(LENGTH(CAST('abc' AS CLOB(1K))))",
  "DATE(CAST(CAST('2028-02-29' AS CLOB) AS VARCHAR(10)))",
])('continuation source-legal function arguments share the DDL AST: %s', (text) => {
  const node = parseSqlDefault(text);
  expect(validateSqlDefaultArguments(node)).toBe('DATE');
  expect(
    parseCreateTable('CREATE TABLE T(V DATE DEFAULT ' + text + ')').table.fields[0]!.attributes
      .Default,
  ).toBe(node.sql);
});
test.each([
  "DATE(CASE WHEN 1 LIKE '%' THEN 2 ELSE 3 END)",
  "DATE(CASE WHEN 'abc' LIKE 1 THEN 2 ELSE 3 END)",
  "DATE(CASE WHEN 'abc' LIKE '%' ESCAPE 1 THEN 2 ELSE 3 END)",
  'DATE(SYSFUN.PI(1))',
  'DATE(SYSFUN.SIGN())',
  'DATE(SYSFUN.SIGN(TRUE))',
  "DATE(SYSFUN.SIGN('2'))",
  "DATE({fn CONCAT('x',1)})",
  "DATE(CAST('2028-02-29' AS CLOB))",
  "TIME(CAST('12:30:00' AS CLOB))",
  "DATE(CAST(CAST('1' AS CLOB) AS INTEGER))",
  'DATE(CAST(1 AS CLOB))',
  'DATE(CAST(CURRENT_DATE AS CLOB))',
  "DATE(YEAR(CAST('2028-02-29' AS CLOB)))",
  "DATE(CASE WHEN CAST('x' AS CLOB)='x' THEN 2 ELSE 3 END)",
  "DATE(CASE WHEN TRUE THEN 2 ELSE LENGTH(NULLIF(CAST('x' AS CLOB),'x')) END)",
  "DATE(CAST('x' AS CLOB(0)))",
  "DATE(CAST('x' AS CLOB(2G)))",
])('continuation original binder/syntax refusals stay visible: %s', (text) =>
  expect(() => validateSqlDefaultArguments(parseSqlDefault(text))).toThrow(),
);
test.each([
  [1, 'REAL'],
  [23, 'REAL'],
  [24, 'DOUBLE'],
  [52, 'DOUBLE'],
] as const)('FLOAT(%s) has the source binary-precision family %s', (precision, family) => {
  const node = parseSqlDefault(`DATE(CAST(1 AS FLOAT(${precision})))`);
  expect(node.sql).toBe(`DATE(CAST(1 AS ${family}))`);
  expect(parseSqlDefault(node.sql)).toEqual(node);
});
test.each([0, 53, -1, 1.5])('FLOAT(%s) is not a valid Derby precision', (precision) => {
  expect(() => parseSqlDefault(`DATE(CAST(1 AS FLOAT(${precision})))`)).toThrow('FLOAT');
});
test.each([
  "DATE(LENGTH(CAST(X'ff0020' AS BLOB(2))))",
  "DATE(LENGTH(CAST('abc' AS LONG VARCHAR)))",
  "DATE(LENGTH(CAST(X'ff' AS BLOB(1K))))",
  "DATE(LENGTH(CAST(X'ff' AS LONG VARCHAR FOR BIT DATA)))",
])('remaining binary CASTs retain canonical reopenable metadata: %s', (text) => {
  const node = parseSqlDefault(text);
  expect(validateSqlDefaultArguments(node)).toBe('DATE');
  expect(parseSqlDefault(node.sql)).toEqual(node);
});
test.each([
  'DATE(LENGTH(CAST(CAST(NULL AS BLOB) AS VARCHAR(2) FOR BIT DATA)))',
  "DATE(LENGTH(COALESCE(CAST(NULL AS BLOB),X'00')))",
  'DATE(LENGTH(NULLIF(CAST(NULL AS BLOB),CAST(NULL AS BLOB))))',
  "DATE(LENGTH(CAST(X'00' AS BLOB(0))))",
  "DATE(CAST('2028-02-29' AS LONG VARCHAR))",
  "DATE(CAST(CAST('1' AS LONG VARCHAR) AS INTEGER))",
])('LOB/compiler legality is independent of NULL: %s', (text) => {
  expect(() => validateSqlDefaultArguments(parseSqlDefault(text))).toThrow();
});

test('SYSFUN body availability is not mislabeled as missing application routine material', () => {
  expect(validateSqlDefaultArguments(parseSqlDefault('DATE(SYSFUN.SIN(1))'))).toBe('DATE');
  expect(parseSqlDefault('DATE(PI())').sql).toBe('DATE(SYSFUN.PI())');
  expect(() => parseSqlDefault('DATE({fn CEIL(1)})')).toThrow('escapedValueFunction');
  expect(() => parseSqlDefault("DATE(CONCAT('a','b'))")).toThrow('ABI/catalog');
});

test.each([
  "DATE(CASE WHEN TRUE THEN DATE('2028-02-29') ELSE '2030-03-01' END)",
  "TIME(CASE WHEN TRUE THEN TIME('24:00:00') ELSE '01:02:03' END)",
  "TIMESTAMP(CASE WHEN TRUE THEN TIMESTAMP('2028-02-29 01:02:03') ELSE '2030-03-01 02:03:04' END)",
  "DATE(CASE WHEN (CASE WHEN TRUE THEN TRUE ELSE 'false' END) THEN 2 ELSE 3 END)",
])('mixed CASE result families use source dominant types: %s', (text) => {
  const node = parseSqlDefault(text);
  expect(validateSqlDefaultArguments(node)).toBe(
    text.startsWith('DATE') ? 'DATE' : text.startsWith('TIME(') ? 'TIME' : 'TIMESTAMP',
  );
});
test.each([
  "DATE(CASE WHEN TRUE THEN DATE('2028-02-29') ELSE TIMESTAMP('2028-02-29 01:02:03') END)",
  "DATE(LENGTH(CASE WHEN TRUE THEN CAST('abc' AS CLOB) ELSE 'abc' END))",
])('other CASE/scalar compatibility is not guessed from CAST convertibility: %s', (text) =>
  expect(() => validateSqlDefaultArguments(parseSqlDefault(text))).toThrow(),
);

test.each([
  'DATE(SYSFUN.RAND(0))',
  'DATE({fn RAND(1)})',
  'DATE(CASE YEAR(CURRENT_DATE) WHEN SYSFUN.RAND(1) THEN 2 ELSE 3 END)',
])('RAND is allowed outside the simple CASE selector: %s', (text) =>
  expect(validateSqlDefaultArguments(parseSqlDefault(text))).toBe('DATE'),
);
test.each([
  'DATE(CASE SYSFUN.RAND(0) WHEN 0 THEN 2 ELSE 3 END)',
  'DATE(CASE (CASE WHEN TRUE THEN 0 ELSE {fn RAND(1)} END) WHEN 0 THEN 2 ELSE 3 END)',
])('RAND selector reliability is checked before canonicalization: %s', (text) =>
  expect(() => parseSqlDefault(text)).toThrow('NON_DETERMINISTIC_ILLEGAL'),
);
test.each([
  [
    "DATE(XMLSERIALIZE(XMLPARSE(DOCUMENT '<v>2028-02-29</v>' PRESERVE WHITESPACE) AS VARCHAR(100)))",
    'XML_DOC_ANY/sequence carrier',
  ],
  [
    "DATE(XMLSERIALIZE(XMLQUERY('string(/v)' PASSING BY REF XMLPARSE(DOCUMENT '<v>2028-02-29</v>' PRESERVE WHITESPACE) EMPTY ON EMPTY) AS VARCHAR(100)))",
    'XML_DOC_ANY/sequence carrier',
  ],
])('original-legal families keep explicit context/adapter refusals: %s', (text, reason) =>
  expect(() => parseSqlDefault(text)).toThrow(reason),
);

test.each([
  'DATE(SYSFUN.EXP(1))',
  'DATE({fn EXP(YEAR(CURRENT_DATE)-2028)})',
  'DATE("SYSFUN"."EXP"(1))',
])('fdlibm EXP has source-legal nested spelling: %s', (text) =>
  expect(validateSqlDefaultArguments(parseSqlDefault(text))).toBe('DATE'),
);

test.each(['DATE(SYSFUN.LN(1))', 'DATE(SYSFUN.LOG(1))', 'DATE({fn LOG(1)})'])(
  'fdlibm natural log aliases are source-legal: %s',
  (text) => expect(validateSqlDefaultArguments(parseSqlDefault(text))).toBe('DATE'),
);

test.each(['ASIN', 'ACOS', 'ATAN', 'ATAN2', 'LOG10'])(
  '1106c %s legal nested catalog/JDBC signatures and source refusals',
  (name) => {
    const args = name === 'ATAN2' ? '1,2' : '1';
    for (const call of ['SYSFUN.' + name + '(' + args + ')', '{fn ' + name + '(' + args + ')}']) {
      expect(validateSqlDefaultArguments(parseSqlDefault('DATE(' + call + ')'))).toBe('DATE');
      expect(() => parseSqlDefault(call)).toThrow(
        call.startsWith('{') ? 'JDBC日時リテラル' : 'DB2DefaultOption',
      );
    }
    expect(() => parseSqlDefault('DATE(SYSFUN.' + name + '())')).toThrow('引数数');
    expect(() => parseSqlDefault('DATE(SYSFUN.' + name + '(1,2,3))')).toThrow('引数数');
    expect(() =>
      validateSqlDefaultArguments(
        parseSqlDefault(
          'DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.' +
            name +
            '(' +
            (name === 'ATAN2' ? '1,' : '') +
            'TRUE) END)',
        ),
      ),
    ).toThrow('DOUBLE引数');
  },
);

test.each(['SINH', 'COSH', 'TANH'])('1106c %s catalog-only spelling/type/arity', (name) => {
  expect(validateSqlDefaultArguments(parseSqlDefault('DATE(SYSFUN.' + name + '(1))'))).toBe('DATE');
  expect(() => parseSqlDefault('SYSFUN.' + name + '(1)')).toThrow('DB2DefaultOption');
  expect(() => parseSqlDefault('DATE({fn ' + name + '(1)})')).toThrow('escapedValueFunction');
  expect(() => parseSqlDefault('DATE(SYSFUN.' + name + '())')).toThrow('引数数');
  expect(() => parseSqlDefault('DATE(SYSFUN.' + name + '(1,2))')).toThrow('引数数');
  expect(() =>
    validateSqlDefaultArguments(
      parseSqlDefault('DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.' + name + '(TRUE) END)'),
    ),
  ).toThrow('DOUBLE引数');
});

test.each(['CHAR(3)', 'VARCHAR(3)'])(
  'binary CAST %s FOR BIT DATA retains SQL spelling and byte family',
  (target) => {
    const text = "DATE(LENGTH(CAST(X'ff0081' AS " + target + ' FOR BIT DATA)))';
    const node = parseSqlDefault(text);
    expect(node.sql).toContain(target + ' FOR BIT DATA');
    expect(validateSqlDefaultArguments(node)).toBe('DATE');
    expect(() =>
      validateSqlDefaultArguments(
        parseSqlDefault("DATE(LENGTH(CAST('x' AS " + target + ' FOR BIT DATA)))'),
      ),
    ).toThrow('CASTの引数の型');
  },
);
test.each([
  "DATE(LENGTH(CAST(X'ff' AS CHAR(0) FOR BIT DATA)))",
  "DATE(LENGTH(CAST(X'ff' AS CHAR(255) FOR BIT DATA)))",
  "DATE(LENGTH(CAST(X'ff' AS VARCHAR(32673) FOR BIT DATA)))",
  "DATE(LENGTH(CAST(X'ff' AS VARCHAR FOR BIT DATA)))",
  "DATE(LENGTH(CAST(X'ff' AS CHAR(2,1) FOR BIT DATA)))",
  "DATE(LENGTH(CAST(X'ff' AS CHAR(2) FOR DATA)))",
  "DATE(LENGTH(CAST(X'ff' AS INTEGER FOR BIT DATA)))",
])('binary CAST refuses original-illegal width/syntax: %s', (text) =>
  expect(() => parseSqlDefault(text)).toThrow(),
);

test.each(['SIN', 'COS', 'TAN', 'COT'])('source trigonometry %s catalog/JDBC binding', (name) => {
  expect(validateSqlDefaultArguments(parseSqlDefault('DATE(SYSFUN.' + name + '(1))'))).toBe('DATE');
  expect(validateSqlDefaultArguments(parseSqlDefault('DATE({fn ' + name + '(1)})'))).toBe('DATE');
  expect(() => parseSqlDefault('SYSFUN.' + name + '(1)')).toThrow('DB2DefaultOption');
  expect(() => parseSqlDefault('DATE(SYSFUN.' + name + '())')).toThrow('引数数');
  expect(() =>
    validateSqlDefaultArguments(
      parseSqlDefault('DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.' + name + '(TRUE) END)'),
    ),
  ).toThrow('DOUBLE引数');
});
test('RANDOM zero-argument catalog entry is legal, nondeterministic and has no JDBC alias', () => {
  expect(validateSqlDefaultArguments(parseSqlDefault('DATE(SYSFUN.RANDOM()*100+1)'))).toBe('DATE');
  expect(() => parseSqlDefault('SYSFUN.RANDOM()')).toThrow('DB2DefaultOption');
  expect(() => parseSqlDefault('DATE(SYSFUN.RANDOM(1))')).toThrow('引数数');
  expect(() => parseSqlDefault('DATE({fn RANDOM()})')).toThrow('escapedValueFunction');
  expect(() => parseSqlDefault('DATE(CASE SYSFUN.RANDOM() WHEN 0 THEN 2 ELSE 3 END)')).toThrow(
    'NON_DETERMINISTIC_ILLEGAL',
  );
  expect(() =>
    parseSqlDefault(
      'DATE(CASE (CASE WHEN TRUE THEN 0 ELSE SYSFUN.RANDOM() END) WHEN 0 THEN 2 ELSE 3 END)',
    ),
  ).toThrow('NON_DETERMINISTIC_ILLEGAL');
});

test('simple CASE cache provenance survives SQL import canonicalization without accepting volatile selectors', () => {
  const expression = 'DATE(COALESCE(CASE 2 WHEN INTEGER(SYSFUN.RANDOM()*2)+1 THEN 2 ELSE 3 END,4))';
  const imported = parseCreateTable('CREATE TABLE T(V DATE DEFAULT ' + expression + ')').table
    .fields[0]!.attributes.Default!;
  expect(imported).toContain('CASE 2 WHEN');
  const node = parseSqlDefault(imported);
  expect(node.kind).toBe('temporal');
  if (node.kind === 'temporal' && node.args[0]!.kind === 'scalar')
    expect(node.args[0]!.args[0]).toMatchObject({ kind: 'case', simpleCase: true });
  else throw new Error('expected nested COALESCE');
  expect(() => parseSqlDefault('DATE(CASE SYSFUN.RANDOM() WHEN 0 THEN 2 ELSE 3 END)')).toThrow(
    'NON_DETERMINISTIC_ILLEGAL',
  );
});

test.each([
  'DATE(CASE WHEN SYSFUN.RANDOM() BETWEEN 0 AND 1 THEN 2 ELSE 3 END)',
  'DATE(CASE WHEN 0.5 NOT BETWEEN 0 AND SYSFUN.RAND(0) THEN 2 ELSE 3 END)',
  'DATE(CASE 2 WHEN BETWEEN 0 AND SYSFUN.RANDOM() THEN 2 ELSE 3 END)',
])('BETWEEN cache provenance survives CREATE TABLE canonicalization: %s', (expression) => {
  const imported = parseCreateTable('CREATE TABLE T(V DATE DEFAULT ' + expression + ')').table
    .fields[0]!.attributes.Default!;
  expect(imported).toContain('BETWEEN');
  const collect = (node: ReturnType<typeof parseSqlDefault>): string[] => [
    ...('between' in node && node.between ? [node.between] : []),
    ...('args' in node ? node.args.flatMap(collect) : []),
  ];
  expect(collect(parseSqlDefault(imported))).toContain('BETWEEN');
});

test('simple CASE selector provenance does not include volatile WHEN values', () => {
  const node = parseSqlDefault('DATE(CASE 2 WHEN SYSFUN.RANDOM() THEN 2 ELSE 3 END)');
  if (node.kind !== 'temporal' || node.args[0]!.kind !== 'case') throw new Error('expected CASE');
  expect(node.args[0]!.selector).toMatchObject({ kind: 'atom', sql: '2' });
});
test.each(['UPPER', 'LOWER', 'UCASE', 'LCASE'])(
  '%s requires an explicit profile at semantic binding',
  (name) => {
    expect(() => parseSqlDefault('DATE(LENGTH(' + name + "('i')))")).not.toThrow();
    const table = newTable('T', 'T'),
      text = name + "('i')='I'";
    expect(() => parseSqlPredicate(text, { table })).toThrow('D15');
    expect(() =>
      parseSqlPredicate(text, {
        table,
        sqlContext: {
          version: 1,
          connectionUser: 'DB',
          currentSchema: 'DB',
          sqlAuthorization: false,
          currentRole: null,
          territory: 'en_US',
          formatProfile: 'java8-en-US-long-utc-v1',
        },
      }),
    ).not.toThrow();
  },
);

test('constructor numeric expressions have a bounded shared-parser operation budget', () => {
  expect(() =>
    parseSqlDefault('DATE(CASE 1 WHEN ' + Array(33).fill('1').join(',') + ' THEN 2 ELSE 3 END)'),
  ).toThrow('WHENは32値');
  expect(() => parseSqlDefault('DATE(' + Array(34).fill('1').join('+') + ')')).toThrow(/32演算/);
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
