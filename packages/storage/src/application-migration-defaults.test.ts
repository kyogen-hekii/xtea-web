import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  computedBinaryExpressions,
  computedBinaryFixture,
} from '../../../tests/fixtures/sql-computed-binary';
import { incompatibleBlobCases } from '../../../tests/fixtures/sql-r11-cases';
import {
  multipleVolatilePredicates,
  singleVolatilePredicates,
  volatileDefault,
} from '../../../tests/fixtures/sql-volatile-order';
import { newDocument, newField, newTable, parseCreateTable } from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { inspectMigration, executeMigration } from './application-migration';
import { applicationTypeProblem } from './application-physical-values';
import { transaction, openDatabase } from './sqlite';
import { sqlNativeSysfun, type SqlNativeSysfun } from './sql-native-functions';

function assertComputedBinaryRefusal(
  expression: string,
  type: string,
  source: 'authored' | 'sql' | 'native',
) {
  const f = fixture('NULL', type);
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
    definitionSource(f, expression, type, source);
    const draft = structuredClone(f.document);
    expect(
      f
        .inspect()
        .flatMap((change) => change.errors)
        .join(),
    ).toMatch(/D16\(a\).*区分3.*位置/s);
    expect(() => f.apply()).toThrow('D16(a)区分3');
    expect(f.document).toEqual(draft);
    expect(snapshot()).toEqual(before);
  } finally {
    f.db.close();
  }
}
for (const source of ['authored', 'sql', 'native'] as const)
  test.each(computedBinaryExpressions)(
    `RV04/05 ${source} computed binary DEFAULT refuses atomically: %s`,
    (expression) => {
      assertComputedBinaryRefusal(
        'DATE(LENGTH(' + expression.replace(/\bB\b/g, "X'01'").replace(/\bID\b/g, '1') + '))',
        'DATE',
        source,
      );
    },
  );

for (const source of ['authored', 'sql', 'native'] as const) {
  test.each([
    "X'01'<X'0120'",
    "X'01'<=X'0120'",
    "X'01'>X'0100'",
    "X'01'>=X'0100'",
    "X'01' BETWEEN X'01' AND X'0120'",
    "X'01' NOT BETWEEN X'01' AND X'0120'",
  ])(`RV07 ${source} binary DEFAULT operand refuses before mutation: %s`, (condition) => {
    const f = fixture('NULL', 'DATE');
    try {
      f.apply();
      const before = f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all();
      const expression = 'DATE(CASE WHEN ' + condition + ' THEN 2 ELSE 3 END)';
      definitionSource(f, expression, 'DATE', source);
      const draft = structuredClone(f.document);
      expect(
        f
          .inspect()
          .flatMap((change) => change.errors)
          .join(),
      ).toMatch(/D16\(a\).*区分1.*位置/s);
      expect(() => f.apply()).toThrow('D16(a)');
      expect(f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all()).toEqual(before);
      expect(f.document).toEqual(draft);
    } finally {
      f.db.close();
    }
  });
  test.each([
    "X'01'=X'0120'",
    "X'01'<>X'0100'",
    "X'01' IN(X'0120',NULL)",
    "X'0100' NOT IN(X'01',X'0120')",
    "X'01' IS NOT NULL",
    "X'ff'=X'ff20'",
  ])(`RV07 ${source} binary DEFAULT keeps pad equality/IN and NULL checks: %s`, (condition) => {
    const expression = 'DATE(CASE WHEN ' + condition + ' THEN 2 ELSE 3 END)',
      f = fixture(expression, 'DATE');
    try {
      definitionSource(f, expression, 'DATE', source);
      expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
      f.apply();
      const physical = String(
        f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
      );
      f.db.exec('INSERT INTO "' + physical + "\"(ID) VALUES('one')");
      expect(f.db.prepare('SELECT V FROM "' + physical + '"').get()!.V).toBe('1970-01-02');
    } finally {
      f.db.close();
    }
  });
  test.each(['01', '0120', '0100'])(
    `RV07 ${source} BINARY(2) preserves raw DEFAULT/migration bytes or explicit SQLTools column refusal: %s`,
    (hex) => {
      const expression = "X'" + hex + "'",
        f = fixture(expression, 'BINARY');
      try {
        if (source === 'sql') {
          const before = structuredClone(f.document);
          expect(() => definitionSource(f, expression, 'CHAR(2) FOR BIT DATA', source)).toThrow(
            /FOR.*位置/s,
          );
          expect(f.document).toEqual(before);
          return;
        }
        definitionSource(f, expression, 'BINARY', source);
        f.document.tables[0]!.fields[1]!.size = 2;
        expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
        f.apply();
        const physical = String(
          f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
        );
        f.db.exec('INSERT INTO "' + physical + "\"(ID) VALUES('one')");
        expect(f.db.prepare('SELECT hex(V) AS V FROM "' + physical + '"').get()!.V).toBe(hex);
        f.document.tables[0]!.attributes.UpdateCounter = 'NEXT_COUNTER';
        f.apply();
        expect(f.db.prepare('SELECT hex(V) AS V FROM "' + physical + '"').get()!.V).toBe(hex);
      } finally {
        f.db.close();
      }
    },
  );
}

for (const source of ['authored', 'sql', 'native'] as const)
  test.each([
    ['DATE(IDENTITY_VAL_LOCAL())', null],
    ['DATE(LENGTH(CURRENT ISOLATION))', '1970-01-02'],
    ['DATE(COALESCE(IDENTITY_VAL_LOCAL(),7))', '1970-01-07'],
  ])(
    `S30 continuation ${source} connection state uses INSERT-time catalog: %s`,
    (expression, expected) => {
      const f = fixture(expression!, 'DATE');
      try {
        definitionSource(f, expression!, 'DATE', source);
        expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
        f.apply();
        const physical = String(
          f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
        );
        f.db.exec('INSERT INTO "' + physical + "\"(ID) VALUES('connection')");
        expect(f.db.prepare('SELECT V FROM "' + physical + '"').get()!.V).toBe(expected);
      } finally {
        f.db.close();
      }
    },
  );

for (const source of ['authored', 'sql', 'native'] as const)
  test.each([
    ["DATE(TRIM(DATE('2028-02-29')))", '2028-02-29'],
    ["DATE(CASE WHEN RTRIM(TRUE)='true' THEN 2 ELSE 1 END)", '1970-01-02'],
    ["DATE(LOCATE('f',TRIM(FALSE)))", '1970-01-01'],
    [
      "DATE(CASE WHEN CURRENT_DATE IS NOT NULL AND TRIM(TRUE)='true' THEN 2 ELSE 1 END)",
      '1970-01-02',
    ],
  ])(
    `S30 1111a ${source} TRIM implicit VARCHAR uses the shared CAST: %s`,
    (expression, expected) => {
      const f = fixture(expression, 'DATE');
      try {
        definitionSource(f, expression, 'DATE', source);
        expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
        f.apply();
        const physical = String(
          f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
        );
        f.db.exec('INSERT INTO "' + physical + "\"(ID) VALUES('trim')");
        expect(f.db.prepare('SELECT V FROM "' + physical + '"').get()!.V).toBe(expected);
      } finally {
        f.db.close();
      }
    },
  );

for (const source of ['authored', 'sql', 'native'] as const)
  test.each(['SMALLINT', 'BIGINT', 'DECIMAL(4,0)', 'REAL', 'DOUBLE'])(
    `S30 1111a ${source} LOCATE offset %s refuses atomically, including NULL/cold/dynamic arms`,
    (type) => {
      const f = fixture('NULL', 'DATE');
      try {
        f.apply();
        const physical = String(
          f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
        );
        f.db.exec('INSERT INTO "' + physical + "\"(ID) VALUES('kept')");
        const snapshot = () => ({
          schema: f.db.prepare('SELECT * FROM sqlite_schema ORDER BY type,name').all(),
          bindings: f.db.prepare('SELECT * FROM xtea_table_bindings').all(),
          rows: f.db.prepare('SELECT * FROM "' + physical + '" ORDER BY ID').all(),
        });
        const before = snapshot();
        const offset = 'CAST(1 AS ' + type + ')';
        for (const expression of [
          "DATE(LOCATE('a','abc'," + offset + '))',
          "DATE(LOCATE('a',CAST(NULL AS VARCHAR(5))," + offset + '))',
          "DATE(CASE WHEN TRUE THEN 1 ELSE LOCATE('a','abc'," + offset + ') END)',
          "DATE(LOCATE('a',CASE WHEN CURRENT_DATE IS NOT NULL THEN 'abc' ELSE 'xyz' END," +
            offset +
            '))',
        ]) {
          definitionSource(f, expression, 'DATE', source);
          const metadata = structuredClone(f.document);
          expect(
            f
              .inspect()
              .flatMap((change) => change.errors)
              .join(),
          ).toContain('LOCATEのoffsetはINTEGER');
          expect(() => f.apply()).toThrow('LOCATEのoffsetはINTEGER');
          expect(snapshot()).toEqual(before);
          expect(f.document).toEqual(metadata);
        }
        definitionSource(f, "DATE(LOCATE('b','abc',INTEGER(1)))", 'DATE', source);
        expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
        f.apply();
        f.db.exec('INSERT INTO "' + physical + "\"(ID) VALUES('valid')");
        expect(f.db.prepare('SELECT ID,V FROM "' + physical + '" ORDER BY ID').all()).toEqual([
          { ID: 'kept', V: null },
          { ID: 'valid', V: '1970-01-02' },
        ]);
      } finally {
        f.db.close();
      }
    },
  );

for (const source of ['authored', 'sql', 'native'] as const)
  test(`RV04 ${source} static LONG concatenation enforces 32700/32701 atomically`, () => {
    const expression = (right: number) =>
      "DATE(CASE WHEN LENGTH(CAST('" +
      'a'.repeat(16350) +
      "' AS LONG VARCHAR)||CAST('" +
      'b'.repeat(right) +
      "' AS LONG VARCHAR))=32700 THEN 1 ELSE 2 END)";
    const f = fixture('NULL', 'DATE');
    try {
      f.apply();
      const physical = String(
        f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
      );
      f.db.exec('INSERT INTO "' + physical + "\"(ID) VALUES('kept')");
      definitionSource(f, expression(16350), 'DATE', source);
      expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
      f.apply();
      f.db.exec('INSERT INTO "' + physical + "\"(ID) VALUES('boundary')");
      expect(f.db.prepare('SELECT V FROM "' + physical + '" WHERE ID=?').get('boundary')!.V).toBe(
        '1970-01-01',
      );
      definitionSource(f, expression(16351), 'DATE', source);
      const metadata = structuredClone(f.document);
      const snapshot = () => ({
        schema: f.db.prepare('SELECT * FROM sqlite_schema ORDER BY type,name').all(),
        bindings: f.db.prepare('SELECT * FROM xtea_table_bindings').all(),
        rows: f.db.prepare('SELECT rowid,* FROM "' + physical + '" ORDER BY ID').all(),
      });
      const before = snapshot();
      expect(
        f
          .inspect()
          .flatMap((change) => change.errors)
          .join(),
      ).toContain('32700');
      expect(() => f.apply()).toThrow('32700');
      expect(snapshot()).toEqual(before);
      expect(f.document).toEqual(metadata);
    } finally {
      f.db.close();
    }
  });

for (const source of ['authored', 'sql', 'native'] as const)
  test.each(singleVolatilePredicates)(
    `RV06 ${source} one-call/stable DEFAULT remains executable: %s`,
    (predicate) => {
      const expression = volatileDefault(predicate);
      if (computedBinaryFixture(expression)) {
        assertComputedBinaryRefusal(expression, 'DATE', source);
        return;
      }
      const f = fixture(expression, 'DATE');
      try {
        definitionSource(f, expression, 'DATE', source);
        expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
        f.apply();
        const physical = String(
          f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical,
        );
        f.db.exec('INSERT INTO "' + physical + "\"(ID) VALUES('single')");
        expect(f.db.prepare('SELECT V FROM "' + physical + '"').get()!.V).toBe('1970-01-01');
      } finally {
        f.db.close();
      }
    },
  );

const longPercentRun = '%'.repeat(258);
const polarityVariants = (condition: string) =>
  [
    ['positive', condition],
    ['NOT', 'NOT (' + condition + ')'],
    ['NOT NOT', 'NOT NOT (' + condition + ')'],
    ['De Morgan AND', 'NOT ((' + condition + ') AND TRUE)'],
    ['De Morgan OR', 'NOT ((' + condition + ') OR FALSE)'],
  ] as const;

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

// Deliberately changing, non-probabilistic inputs at the actual SQLite INSERT
// boundary. Preview samples use the safe fallback; they must not freeze SQL.
function controlledRandom(db: ReturnType<typeof openDatabase>) {
  let sequence: number[] = [],
    fallback = 0.25;
  const calls: number[] = [];
  const functions: string[] = [];
  db.function('xtea_sql_sysfun', { varargs: true, deterministic: false }, (name, ...args) => {
    functions.push(String(name));
    if (name !== 'RANDOM')
      return sqlNativeSysfun(
        String(name) as SqlNativeSysfun,
        args.map((arg) => (arg === null ? null : String(arg))),
      );
    const value = sequence.shift() ?? fallback;
    calls.push(value);
    return String(value);
  });
  return {
    calls,
    functions,
    reset(values: readonly number[], safe = 0.25) {
      sequence = [...values];
      fallback = safe;
      calls.length = 0;
      functions.length = 0;
    },
  };
}
// These historical sequence examples are now explicit RV06 category-1
// refusals, not deleted tests or a claim to reproduce their evaluation order.
const multipleCallOrderCases = new Set([
  'IN volatile list is eager before deterministic left',
  'NOT IN volatile list is supported',
  'searched CASE lazy branches',
  'simple CASE volatile WHEN values not selector',
  'LIKE receiver pattern escape once in order',
  'AND NULL left evaluates right once',
  'OR TRUE left skips right',
]);
const defaultEvaluationCases = [
  [
    'regeneration control: retained NULLIF in BETWEEN',
    'DATE(CASE WHEN NULLIF(CASE YEAR(CURRENT_DATE) WHEN YEAR(CURRENT_DATE) THEN 2 ELSE 3 END,1) BETWEEN 1 AND 3 THEN 2 ELSE 3 END)',
    'DATE',
    '1970-01-02',
    [],
    0,
  ],
  [
    'regeneration control: BETWEEN lower bound retained NULLIF shield',
    'DATE(CASE WHEN 2 BETWEEN NULLIF(CASE YEAR(CURRENT_DATE) WHEN YEAR(CURRENT_DATE) THEN 1 ELSE 0 END,4) AND 3 THEN 2 ELSE 3 END)',
    'DATE',
    '1970-01-02',
    [],
    0,
  ],
  [
    'regeneration control: BETWEEN upper bound retained NULLIF shield',
    'DATE(CASE WHEN 2 BETWEEN 1 AND NULLIF(CASE YEAR(CURRENT_DATE) WHEN YEAR(CURRENT_DATE) THEN 3 ELSE 4 END,5) THEN 2 ELSE 3 END)',
    'DATE',
    '1970-01-02',
    [],
    0,
  ],
  [
    'regeneration control: IN retained NULLIF shield',
    'DATE(CASE WHEN NULLIF(CASE YEAR(CURRENT_DATE) WHEN YEAR(CURRENT_DATE) THEN 2 ELSE 3 END,0) IN (1,2) THEN 2 ELSE 3 END)',
    'DATE',
    '1970-01-02',
    [],
    0,
  ],
  [
    'regeneration control: DEFAULT projection NOT IN retained NULLIF shield',
    'DATE(CASE WHEN NULLIF(CASE YEAR(CURRENT_DATE) WHEN YEAR(CURRENT_DATE) THEN 2 ELSE 3 END,0) NOT IN (0,1) THEN 2 ELSE 3 END)',
    'DATE',
    '1970-01-02',
    [],
    0,
  ],
  [
    'regeneration control: LIKE emits computed receiver once',
    "DATE(CASE WHEN (CASE YEAR(CURRENT_DATE) WHEN YEAR(CURRENT_DATE) THEN 'a' ELSE 'b' END) LIKE 'a' THEN 2 ELSE 3 END)",
    'DATE',
    '1970-01-02',
    [],
    0,
  ],
  [
    'receiver control: simple CASE outside COALESCE',
    'DATE(CASE YEAR(CURRENT_DATE) WHEN YEAR(CURRENT_DATE) THEN 2 ELSE 3 END)',
    'DATE',
    '1970-01-02',
    [],
    0,
  ],
  [
    'receiver control: later simple CASE argument',
    'DATE(COALESCE(2,CASE YEAR(CURRENT_DATE) WHEN YEAR(CURRENT_DATE) THEN 2 ELSE 3 END))',
    'DATE',
    '1970-01-02',
    [],
    0,
  ],
  [
    'receiver control: typed NULL is the receiver',
    'DATE(COALESCE(CAST(NULL AS INTEGER),CASE YEAR(CURRENT_DATE) WHEN YEAR(CURRENT_DATE) THEN 2 ELSE 3 END))',
    'DATE',
    '1970-01-02',
    [],
    0,
  ],
  [
    'receiver control: retained NULLIF cache',
    'DATE(COALESCE(NULLIF(2,1),4))',
    'DATE',
    '1970-01-02',
    [],
    0,
  ],
  [
    'receiver control: NULLIF left shields cleared selector',
    'DATE(COALESCE(NULLIF(CASE YEAR(CURRENT_DATE) WHEN YEAR(CURRENT_DATE) THEN 2 ELSE 3 END,1),4))',
    'DATE',
    '1970-01-02',
    [],
    0,
  ],
  [
    'receiver control: searched CASE',
    'DATE(COALESCE(CASE WHEN YEAR(CURRENT_DATE)>2000 THEN 2 ELSE 3 END,4))',
    'DATE',
    '1970-01-02',
    [],
    0,
  ],
  [
    'receiver control: BETWEEN owns no cleared cache',
    'DATE(COALESCE(CASE WHEN 2 BETWEEN 1 AND 3 THEN 2 ELSE 3 END,4))',
    'DATE',
    '1970-01-02',
    [],
    0,
  ],
  [
    'receiver control: IN owns no cleared cache',
    'DATE(COALESCE(CASE WHEN 2 IN (1,2) THEN 2 ELSE 3 END,4))',
    'DATE',
    '1970-01-02',
    [],
    0,
  ],
  [
    'receiver control: nested ordinary COALESCE',
    'DATE(COALESCE(COALESCE(2,3),4))',
    'DATE',
    '1970-01-02',
    [],
    0,
  ],
  [
    'RANDOM outside deterministic NULLIF',
    'DATE(NULLIF(2,1)+INTEGER(SYSFUN.RANDOM()*2))',
    'DATE',
    '1970-01-03',
    [0.75],
    1,
  ],
  [
    'RANDOM outside deterministic COALESCE',
    'DATE(COALESCE(2,3)+INTEGER(SYSFUN.RANDOM()*2))',
    'DATE',
    '1970-01-03',
    [0.75],
    1,
  ],
  [
    'RANDOM outside deterministic BETWEEN',
    'DATE(CASE WHEN 2 BETWEEN 1 AND 3 THEN INTEGER(SYSFUN.RANDOM()*2)+1 ELSE 4 END)',
    'DATE',
    '1970-01-02',
    [0.75],
    1,
  ],
  [
    'RANDOM outside deterministic simple CASE selector',
    'DATE(CASE 2 WHEN 2 THEN INTEGER(SYSFUN.RANDOM()*2)+1 ELSE 4 END)',
    'DATE',
    '1970-01-02',
    [0.75],
    1,
  ],
  [
    'RANDOM outside deterministic IN',
    'DATE(CASE WHEN 2 IN (1,2) THEN INTEGER(SYSFUN.RANDOM()*2)+1 ELSE 4 END)',
    'DATE',
    '1970-01-02',
    [0.75],
    1,
  ],
  [
    'IN singleton volatile right remains left-first equality',
    'DATE(CASE WHEN 2 IN (INTEGER(SYSFUN.RANDOM()*2)+1) THEN 2 ELSE 3 END)',
    'DATE',
    '1970-01-02',
    [0.75],
    1,
  ],
  [
    'IN volatile list is eager before deterministic left',
    'DATE(CASE WHEN 2 IN (INTEGER(SYSFUN.RANDOM()*2)+1,INTEGER(SYSFUN.RANDOM()*2)+1) THEN 2 ELSE 3 END)',
    'DATE',
    '1970-01-02',
    [0.75, 0.25],
    2,
  ],
  [
    'NOT IN volatile list is supported',
    'DATE(CASE WHEN 2 NOT IN (INTEGER(SYSFUN.RANDOM()*2)+1,INTEGER(SYSFUN.RANDOM()*2)+1) THEN 2 ELSE 3 END)',
    'DATE',
    '1970-01-03',
    [0.75, 0.25],
    2,
  ],
  [
    'searched CASE lazy branches',
    'DATE(CASE WHEN SYSFUN.RANDOM()<0.5 THEN INTEGER(SYSFUN.RANDOM()*2)+1 ELSE 1/0 END)',
    'DATE',
    '1970-01-02',
    [0.25, 0.75],
    2,
  ],
  [
    'simple CASE volatile WHEN values not selector',
    'DATE(CASE 2 WHEN INTEGER(SYSFUN.RANDOM()*2)+1 THEN 2 WHEN INTEGER(SYSFUN.RANDOM()*2)+1 THEN 3 ELSE 4 END)',
    'DATE',
    '1970-01-03',
    [0.25, 0.75],
    2,
  ],

  [
    'LIKE receiver pattern escape once in order',
    "DATE(CASE WHEN (CASE WHEN SYSFUN.RANDOM()<0.5 THEN 'a%' ELSE 'b' END) LIKE (CASE WHEN SYSFUN.RANDOM()<0.5 THEN 'b' ELSE 'a!%' END) ESCAPE (CASE WHEN SYSFUN.RANDOM()<0.5 THEN '!' ELSE '?' END) THEN 2 ELSE 3 END)",
    'DATE',
    '1970-01-02',
    [0.25, 0.75, 0.25],
    3,
  ],
  [
    'AND NULL left evaluates right once',
    'DATE(CASE WHEN (CASE WHEN SYSFUN.RANDOM()<0.5 THEN CAST(NULL AS BOOLEAN) ELSE FALSE END) AND SYSFUN.RANDOM()<0.5 THEN 2 ELSE 3 END)',
    'DATE',
    '1970-01-03',
    [0.25, 0.75],
    2,
  ],
  [
    'OR TRUE left skips right',
    'DATE(CASE WHEN SYSFUN.RANDOM()<0.5 OR SYSFUN.RANDOM()<0.5 THEN 2 ELSE 3 END)',
    'DATE',
    '1970-01-02',
    [0.25, 0.75],
    1,
  ],
  [
    'BOOLEAN character conversion once',
    'DATE(LENGTH(CAST(CASE WHEN SYSFUN.RANDOM()<0.5 THEN TRUE ELSE FALSE END AS VARCHAR(5))))',
    'DATE',
    '1970-01-04',
    [0.25, 0.75],
    1,
  ],
  [
    'TIMESTAMP DATE constructor once',
    "DATE(CASE WHEN SYSFUN.RANDOM()<0.5 THEN TIMESTAMP('2028-02-29 12:34:56') ELSE TIMESTAMP('2030-03-01 01:02:03') END)",
    'DATE',
    '2028-02-29',
    [0.25, 0.75],
    1,
  ],
  [
    'TIMESTAMP TIME constructor once',
    "TIME(CASE WHEN SYSFUN.RANDOM()<0.5 THEN TIMESTAMP('2028-02-29 12:34:56') ELSE TIMESTAMP('2030-03-01 01:02:03') END)",
    'TIME',
    '12:34:56',
    [0.25, 0.75],
    1,
  ],
  [
    'TIMESTAMP DATE CAST once',
    "DATE(CAST(CASE WHEN SYSFUN.RANDOM()<0.5 THEN TIMESTAMP('2028-02-29 12:34:56') ELSE TIMESTAMP('2030-03-01 01:02:03') END AS DATE))",
    'DATE',
    '2028-02-29',
    [0.25, 0.75],
    1,
  ],
  [
    'DATE TIMESTAMP CAST once',
    "TIMESTAMP(CAST(CASE WHEN SYSFUN.RANDOM()<0.5 THEN DATE('2028-02-29') ELSE DATE('2030-03-01') END AS TIMESTAMP))",
    'TIMESTAMP',
    '2028-02-29 00:00:00',
    [0.25, 0.75],
    1,
  ],
] as const;
for (const source of ['authored', 'sql', 'native'] as const)
  test.each(defaultEvaluationCases)(
    `1106c operand order ${source} %s`,
    (_name, expression, type, expected, sequence, count) => {
      const root = mkdtempSync(join(tmpdir(), 'xtea-default-order-'));
      const path = join(root, 'data.sqlite3');
      const f = fixture(expression, type, undefined, path);
      let db = f.db;
      try {
        definitionSource(f, expression, type, source);
        let rng = controlledRandom(db);
        const metadata = structuredClone(f.document);
        if (multipleCallOrderCases.has(_name)) {
          const snapshot = () => ({
            schema: db.prepare('SELECT * FROM sqlite_schema ORDER BY type,name').all(),
            bindings: db.prepare('SELECT * FROM xtea_table_bindings').all(),
          });
          const before = snapshot();
          expect(
            f
              .inspect()
              .flatMap((change) => change.errors)
              .join(),
          ).toContain('複数volatile呼出し');
          expect(() => f.apply()).toThrow('複数volatile呼出し');
          expect(rng.calls).toEqual([]);
          expect(f.document).toEqual(metadata);
          expect(snapshot()).toEqual(before);
          return;
        }
        expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
        transaction(db, () => f.apply());
        const q =
          '"' +
          String(db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical) +
          '"';
        rng.reset(sequence);
        db.exec('INSERT INTO ' + q + "(ID) VALUES('old')");
        expect(rng.calls).toEqual(sequence.slice(0, count));
        expect(db.prepare('SELECT V FROM ' + q).get()!.V).toBe(expected);
        const table = f.document.tables[0]!;
        table.fields.push({ ...table.fields[1]!, id: 'ADDED', name: 'Added' });
        table.attributes.UpdateCounter = 'NEXT_COUNTER';
        rng.reset([]);
        expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
        rng.reset(sequence);
        transaction(db, () => f.apply());
        // Apply's previews are intentionally sampled too; old published V is never re-evaluated.
        expect(db.prepare('SELECT V FROM ' + q + " WHERE ID='old'").get()!.V).toBe(expected);
        db.close();
        db = openDatabase(path);
        db.function('current_date', () => '2030-03-01');
        rng = controlledRandom(db);
        rng.reset([...sequence.slice(0, count), ...sequence.slice(0, count)]);
        db.exec('INSERT INTO ' + q + "(ID) VALUES('new')");
        expect(rng.calls).toEqual([...sequence.slice(0, count), ...sequence.slice(0, count)]);
        expect(db.prepare('SELECT V,ADDED FROM ' + q + " WHERE ID='new'").get()).toEqual({
          V: expected,
          ADDED: expected,
        });
        expect(db.prepare('SELECT V FROM ' + q + " WHERE ID='old'").get()!.V).toBe(expected);
        expect(table.fields[1]!.attributes.Default).toBe(
          metadata.tables[0]!.fields[1]!.attributes.Default,
        );
        expect(
          JSON.parse(
            String(db.prepare('SELECT definition FROM xtea_table_bindings').get()!.definition),
          ).fields[1].attributes.Default,
        ).toBe(table.fields[1]!.attributes.Default);
      } finally {
        if (db.isOpen) db.close();
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

for (const source of ['authored', 'sql', 'native'] as const)
  test.each([
    ['NULLIF', 'DATE(NULLIF(2,1)+INTEGER(SYSFUN.RAND(0)*2))'],
    ['COALESCE', 'DATE(COALESCE(2,3)+INTEGER(SYSFUN.RAND(0)*2))'],
    ['IN right', 'DATE(CASE WHEN 2 IN (INTEGER(SYSFUN.RAND(0)*2)+1) THEN 3 ELSE 4 END)'],
    ['simple CASE WHEN', 'DATE(CASE 2 WHEN INTEGER(SYSFUN.RAND(0)*2)+1 THEN 3 ELSE 4 END)'],
  ] as const)(
    `1106c operand order ${source} seeded RAND outside %s after reopen`,
    (_name, expression) => {
      const root = mkdtempSync(join(tmpdir(), 'xtea-default-seeded-order-'));
      const path = join(root, 'data.sqlite3');
      const f = fixture(expression, 'DATE', undefined, path);
      let db = f.db;
      try {
        definitionSource(f, expression, 'DATE', source);
        let rng = controlledRandom(db);
        expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
        transaction(db, () => f.apply());
        const q =
          '"' +
          String(db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical) +
          '"';
        rng.reset([]);
        db.exec('INSERT INTO ' + q + "(ID) VALUES('old')");
        expect(rng.functions).toEqual(['RAND']);
        expect(db.prepare('SELECT V FROM ' + q).get()!.V).toBe('1970-01-03');
        db.close();
        db = openDatabase(path);
        rng = controlledRandom(db);
        rng.reset([]);
        db.exec('INSERT INTO ' + q + "(ID) VALUES('new')");
        expect(rng.functions).toEqual(['RAND']);
        expect(db.prepare('SELECT V FROM ' + q + ' ORDER BY ID').all()).toEqual([
          { V: '1970-01-03' },
          { V: '1970-01-03' },
        ]);
      } finally {
        if (db.isOpen) db.close();
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

const volatileCacheBoundaryCases = [
  ...[
    ['IN/NOT IN', 'SYSFUN.RANDOM() IN (0,1)'],
    ['IN/NOT IN', 'SYSFUN.RAND(0) NOT IN (0,1)'],
    ['BETWEEN', 'SYSFUN.RANDOM() BETWEEN 0 AND 1'],
    ['BETWEEN', '0.5 NOT BETWEEN 0 AND SYSFUN.RAND(0)'],
    ['NULLIF', 'NULLIF(SYSFUN.RANDOM(),0)=2'],
    ['COALESCE', 'COALESCE(2,SYSFUN.RAND(0))=2'],
  ].flatMap(([construct, condition]) =>
    polarityVariants(condition!).map(
      ([, condition]) =>
        [construct!, 'DATE(CASE WHEN ' + condition + ' THEN 2 ELSE 3 END)'] as const,
    ),
  ),
  ['NULLIF', 'DATE(NULLIF(SYSFUN.RANDOM(),0))'],
  ['NULLIF', 'DATE(NULLIF(2,SYSFUN.RANDOM()))'],
  ['NULLIF', 'DATE(NULLIF(SYSFUN.RAND(0),0))'],
  ['NULLIF', 'DATE(NULLIF(2,SYSFUN.RAND(0)))'],
  [
    'NULLIF',
    "DATE(NULLIF(CASE WHEN SYSFUN.RANDOM()<0.5 THEN '2028-02-29' ELSE '2030-03-01' END,'2000-01-01'))",
  ],
  [
    'NULLIF',
    "DATE(LENGTH(NULLIF(CASE WHEN SYSFUN.RANDOM()<0.5 THEN X'ff00' ELSE X'ff' END,X'ff')))",
  ],
  ['COALESCE', 'DATE(COALESCE(SYSFUN.RANDOM(),3))'],
  ['COALESCE', 'DATE(COALESCE(CASE WHEN SYSFUN.RANDOM()<0.5 THEN 2 ELSE 1/0 END,3))'],
  ['COALESCE', 'DATE(COALESCE(2,SYSFUN.RANDOM()))'],
  ['COALESCE', 'DATE(COALESCE(CAST(NULL AS INTEGER),SYSFUN.RAND(0)))'],
  ['COALESCE', 'DATE(VALUE(2,3,SYSFUN.RAND(0)))'],
  [
    'COALESCE',
    "DATE(COALESCE(CASE WHEN SYSFUN.RANDOM()<0.5 THEN '2028-02-29' ELSE CHAR(1/0) END,'2000-01-01'))",
  ],
  [
    'COALESCE',
    "DATE(LENGTH(COALESCE(CASE WHEN SYSFUN.RANDOM()<0.5 THEN X'ff' ELSE CAST(CASE WHEN 1/0=0 THEN X'00' ELSE X'01' END AS VARCHAR(2) FOR BIT DATA) END,X'00')))",
  ],
  ['BETWEEN', 'DATE(CASE WHEN SYSFUN.RANDOM() BETWEEN 0 AND 1 THEN 2 ELSE 3 END)'],
  ['BETWEEN', 'DATE(CASE WHEN 0.5 BETWEEN SYSFUN.RANDOM() AND 1 THEN 2 ELSE 3 END)'],
  ['BETWEEN', 'DATE(CASE WHEN 0.5 BETWEEN 0 AND SYSFUN.RAND(0) THEN 2 ELSE 3 END)'],
  ['BETWEEN', 'DATE(CASE WHEN SYSFUN.RAND(0) NOT BETWEEN 0 AND 1 THEN 2 ELSE 3 END)'],
  ['BETWEEN', 'DATE(CASE WHEN 0.5 NOT BETWEEN SYSFUN.RANDOM() AND 1 THEN 2 ELSE 3 END)'],
  ['BETWEEN', 'DATE(CASE WHEN 0.5 NOT BETWEEN 0 AND SYSFUN.RANDOM() THEN 2 ELSE 3 END)'],
  ['simple CASE selector', 'DATE(CASE SYSFUN.RANDOM() WHEN 0 THEN 2 ELSE 3 END)'],
  ['simple CASE selector', 'DATE(CASE SYSFUN.RAND(0) WHEN 0 THEN 2 ELSE 3 END)'],
  [
    'simple CASE selector',
    'DATE(CASE (CASE WHEN TRUE THEN 2 ELSE SYSFUN.RANDOM() END) WHEN 2 THEN 2 ELSE 3 END)',
  ],
  ['IN/NOT IN', 'DATE(CASE WHEN SYSFUN.RANDOM() IN (0) THEN 2 ELSE 3 END)'],
  ['IN/NOT IN', 'DATE(CASE WHEN SYSFUN.RANDOM() IN (0,1) THEN 2 ELSE 3 END)'],
  ['IN/NOT IN', 'DATE(CASE WHEN SYSFUN.RAND(0) NOT IN (0) THEN 2 ELSE 3 END)'],
  ['IN/NOT IN', 'DATE(CASE WHEN SYSFUN.RAND(0) NOT IN (0,1) THEN 2 ELSE 3 END)'],
  // Reported RV05 and RV06, plus cleared simple-CASE receiver replay.
  ['BETWEEN', 'DATE(CASE WHEN NULLIF(SYSFUN.RANDOM(),0) BETWEEN 0 AND 0.5 THEN 2 ELSE 3 END)'],
  ['COALESCE', 'DATE(COALESCE(NULLIF(2,1)+SYSFUN.RANDOM(),3))'],
  ['COALESCE', 'DATE(COALESCE(CASE 2 WHEN INTEGER(SYSFUN.RANDOM()*2)+1 THEN 2 ELSE 3 END,4))'],
  ['COALESCE', 'DATE(COALESCE(NULLIF(INTEGER(SYSFUN.RANDOM()*2)+1,1),3))'],
  ['NULLIF', 'DATE(NULLIF(COALESCE(INTEGER(SYSFUN.RANDOM()*2)+1,3),1))'],
  // Whole-tree refusal happens before earlier volatile siblings, folded
  // conversion errors, or eager IN-list evaluation can execute.
  ['NULLIF', 'DATE(INTEGER(SYSFUN.RANDOM()*2)+NULLIF(2,SYSFUN.RAND(0)))'],
  ['COALESCE', "DATE(CAST('bad' AS INTEGER)+COALESCE(2,SYSFUN.RANDOM()))"],
  ['NULLIF', 'DATE(CASE WHEN 2 IN (NULLIF(SYSFUN.RANDOM(),0),3) THEN 2 ELSE 3 END)'],
  // Whole-tree refusal: neither dead arms nor constant seeds hide volatility.
  ['NULLIF', 'DATE(CASE WHEN FALSE THEN NULLIF(SYSFUN.RANDOM(),0) ELSE 2 END)'],
  ['COALESCE', 'DATE(CASE WHEN TRUE THEN 2 ELSE COALESCE(SYSFUN.RAND(0),3) END)'],
  ['COALESCE', "DATE(COALESCE(SYSFUN.RANDOM(),CAST('bad' AS INTEGER)))"],
  ['NULLIF', "DATE(NULLIF(SYSFUN.RANDOM(),CAST('bad' AS INTEGER)))"],
] as const;
for (const source of ['authored', 'sql', 'native'] as const)
  for (const pathKind of ['static', 'dynamic'] as const)
    test.each(volatileCacheBoundaryCases)(
      `1106c cache boundary ${source} ${pathKind} refuses %s: %s`,
      (construct, original) => {
        const expression =
          pathKind === 'static'
            ? original
            : 'DATE(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN ' + original + ' ELSE DATE(2) END)';
        if (computedBinaryFixture(expression)) {
          assertComputedBinaryRefusal(expression, 'DATE', source);
          return;
        }
        const root = mkdtempSync(join(tmpdir(), 'xtea-default-cache-refusal-'));
        const path = join(root, 'data.sqlite3');
        const f = fixture('DATE(2)', 'DATE', undefined, path);
        let db = f.db;
        try {
          f.apply();
          const q =
            '"' +
            String(db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical) +
            '"';
          db.exec('INSERT INTO ' + q + "(ID) VALUES('old')");
          db.function('current_date', () => '2030-03-01');
          const rng = controlledRandom(db);
          rng.reset([0.25, 0.75]);
          const snapshot = () => ({
            schema: db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all(),
            bindings: db.prepare('SELECT * FROM xtea_table_bindings').all(),
            rows: db.prepare('SELECT rowid,* FROM ' + q).all(),
            metadata: structuredClone(f.document),
          });
          const old = snapshot();
          if (source === 'sql' && construct === 'simple CASE selector') {
            expect(() => definitionSource(f, expression, 'DATE', source)).toThrow(construct);
            expect(snapshot()).toEqual(old);
          } else {
            definitionSource(f, expression, 'DATE', source);
            const pending = snapshot();
            expect(
              f
                .inspect()
                .flatMap((change) => change.errors)
                .join(),
            ).toContain(construct);
            expect(
              f
                .inspect()
                .flatMap((change) => change.errors)
                .join(),
            ).toContain('cache-sensitive');
            expect(() => transaction(db, () => f.apply())).toThrow(construct);
            expect(snapshot()).toEqual(pending);
            expect(snapshot().bindings).toEqual(old.bindings);
          }
          expect(rng.functions).toEqual([]);
          expect(db.prepare('SELECT V FROM ' + q).get()!.V).toBe('1970-01-02');
          db.close();
          db = openDatabase(path);
          const reopened = controlledRandom(db);
          db.exec('INSERT INTO ' + q + "(ID) VALUES('new')");
          expect(reopened.functions).toEqual([]);
          expect(db.prepare('SELECT V FROM ' + q + ' ORDER BY ID').all()).toEqual([
            { V: '1970-01-02' },
            { V: '1970-01-02' },
          ]);
          expect(db.prepare('SELECT * FROM xtea_table_bindings').all()).toEqual(old.bindings);
        } finally {
          if (db.isOpen) db.close();
          rmSync(root, { recursive: true, force: true });
        }
      },
    );

const stableSimpleCase = 'CASE YEAR(CURRENT_DATE) WHEN YEAR(CURRENT_DATE) THEN 2 ELSE 3 END';
const clearedReceiverCases = [
  ['reported clock selector', 'DATE(COALESCE(' + stableSimpleCase + ',4))'],
  ['constant selector', 'DATE(COALESCE(CASE 2 WHEN 2 THEN 2 ELSE 3 END,4))'],
  ['VALUE alias', 'DATE(VALUE(' + stableSimpleCase + ',4))'],
  ['arithmetic wrapper', 'DATE(COALESCE((' + stableSimpleCase + ')+1,4))'],
  [
    'NULLIF right is regenerated',
    'DATE(COALESCE(NULLIF(2,CASE YEAR(CURRENT_DATE) WHEN YEAR(CURRENT_DATE) THEN 1 ELSE 3 END),4))',
  ],
  ['nested COALESCE array', 'DATE(COALESCE(COALESCE(2,' + stableSimpleCase + '),4))'],
  [
    'searched CASE wrapper',
    'DATE(COALESCE(CASE WHEN TRUE THEN ' + stableSimpleCase + ' ELSE 4 END,5))',
  ],
  [
    'character result',
    "DATE(LENGTH(COALESCE(CASE YEAR(CURRENT_DATE) WHEN YEAR(CURRENT_DATE) THEN 'bb' ELSE 'a' END,'x')))",
  ],
  [
    'binary result',
    "DATE(LENGTH(COALESCE(CASE YEAR(CURRENT_DATE) WHEN YEAR(CURRENT_DATE) THEN X'ff00' ELSE X'ff' END,X'00')))",
  ],
] as const;
const regeneratingCallerCases = [
  ...[
    ['IN', '(' + stableSimpleCase + ') IN (0,1)', 'IN/NOT IN left operand'],
    ['NOT IN', '(' + stableSimpleCase + ') NOT IN (0,1)', 'IN/NOT IN left operand'],
    ['singleton IN', '(' + stableSimpleCase + ') IN (0)', 'IN/NOT IN left operand'],
    ['singleton NOT IN', '(' + stableSimpleCase + ') NOT IN (0)', 'IN/NOT IN left operand'],
    ['BETWEEN', '(' + stableSimpleCase + ') BETWEEN 1 AND 3', 'BETWEEN/NOT BETWEEN left operand'],
    [
      'NOT BETWEEN',
      '(' + stableSimpleCase + ') NOT BETWEEN 1 AND 3',
      'BETWEEN/NOT BETWEEN left operand',
    ],
    ['COALESCE', 'COALESCE(' + stableSimpleCase + ',4)=2', 'COALESCE/VALUE receiver'],
    [
      'BETWEEN lower bound',
      '2 BETWEEN (' + stableSimpleCase + ') AND 3',
      'BETWEEN/NOT BETWEEN bound',
    ],
    [
      'BETWEEN upper bound',
      '2 BETWEEN 1 AND (' + stableSimpleCase + ')',
      'BETWEEN/NOT BETWEEN bound',
    ],
    ['IN list', '2 IN (' + stableSimpleCase + ',3)', 'IN/NOT IN list operand'],
  ].flatMap(([name, condition, caller]) =>
    polarityVariants(condition!).map(
      ([polarity, condition]) =>
        [
          'D16 RV08 ' + name + ' ' + polarity,
          'DATE(CASE WHEN ' + condition + ' THEN 2 ELSE 3 END)',
          caller!,
        ] as const,
    ),
  ),
  ...clearedReceiverCases.map(
    ([name, expression]) => [name, expression, 'COALESCE/VALUE receiver'] as const,
  ),
  [
    'reported BETWEEN',
    'DATE(CASE WHEN (' + stableSimpleCase + ') BETWEEN 1 AND 3 THEN 2 ELSE 3 END)',
    'BETWEEN/NOT BETWEEN left operand',
  ],
  [
    'NOT BETWEEN',
    'DATE(CASE WHEN (' + stableSimpleCase + ') NOT BETWEEN 1 AND 3 THEN 2 ELSE 3 END)',
    'BETWEEN/NOT BETWEEN left operand',
  ],
  [
    'BETWEEN arithmetic',
    'DATE(CASE WHEN ((' + stableSimpleCase + ')+0) BETWEEN 1 AND 3 THEN 2 ELSE 3 END)',
    'BETWEEN/NOT BETWEEN left operand',
  ],
  [
    'BETWEEN retained-left does not shield NULLIF right',
    'DATE(CASE WHEN NULLIF(2,CASE YEAR(CURRENT_DATE) WHEN YEAR(CURRENT_DATE) THEN 1 ELSE 3 END) BETWEEN 1 AND 3 THEN 2 ELSE 3 END)',
    'BETWEEN/NOT BETWEEN left operand',
  ],
  [
    'BETWEEN regenerates nested COALESCE later argument',
    'DATE(CASE WHEN COALESCE(2,' + stableSimpleCase + ') BETWEEN 1 AND 3 THEN 2 ELSE 3 END)',
    'BETWEEN/NOT BETWEEN left operand',
  ],
] as const;
for (const source of ['authored', 'sql', 'native'] as const)
  for (const operation of ['replace', 'add-copy'] as const)
    test.each(regeneratingCallerCases)(
      `1106c receiver regeneration ${source} ${operation} refuses %s`,
      (_name, expression, caller) => {
        const root = mkdtempSync(join(tmpdir(), 'xtea-default-cleared-receiver-'));
        const path = join(root, 'data.sqlite3');
        const f = fixture('DATE(2)', 'DATE', undefined, path);
        let db = f.db;
        let clocks = 0;
        const clock = () =>
          db.function('current_date', () => {
            clocks++;
            return '2028-02-29';
          });
        try {
          f.apply();
          const q =
            '"' +
            String(db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical) +
            '"';
          db.exec('INSERT INTO ' + q + "(ID) VALUES('old')");
          const snapshot = () => ({
            schema: db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all(),
            bindings: db.prepare('SELECT * FROM xtea_table_bindings').all(),
            rows: db.prepare('SELECT rowid,* FROM ' + q).all(),
            metadata: structuredClone(f.document),
          });
          const old = snapshot();
          const retained = structuredClone(f.document.tables[0]!.fields[1]!);
          definitionSource(f, expression, 'DATE', source);
          if (operation === 'add-copy') {
            const table = f.document.tables[0]!;
            table.fields.push({ ...table.fields[1]!, id: 'ADDED', name: 'Added' });
            table.fields[1] = retained;
            table.attributes.UpdateCounter = 'NEXT_COUNTER';
          }
          clock();
          const rng = controlledRandom(db);
          const pending = snapshot();
          const reason = computedBinaryFixture(expression)
            ? 'D16(a)区分3'
            : caller + ': simple CASE selector';
          expect(
            f
              .inspect()
              .flatMap((change) => change.errors)
              .join(),
          ).toContain(reason);
          expect(
            f
              .inspect()
              .flatMap((change) => change.errors)
              .join(),
          ).toContain('D16(a)');
          expect(() => transaction(db, () => f.apply())).toThrow(reason);
          expect(snapshot()).toEqual(pending);
          expect(snapshot().bindings).toEqual(old.bindings);
          expect(clocks).toBe(0);
          expect(rng.functions).toEqual([]);
          db.close();
          db = openDatabase(path);
          clock();
          expect(snapshot()).toEqual(pending);
          expect(
            inspectMigration(db, f.document, () => '')
              .flatMap((change) => change.errors)
              .join(),
          ).toContain(reason);
          expect(snapshot()).toEqual(pending);
          expect(clocks).toBe(0);
          db.exec('INSERT INTO ' + q + "(ID) VALUES('new')");
          expect(db.prepare('SELECT rowid,* FROM ' + q + " WHERE ID='old'").all()).toEqual(
            old.rows,
          );
          expect(db.prepare('SELECT V FROM ' + q + ' ORDER BY ID').all()).toEqual([
            { V: '1970-01-02' },
            { V: '1970-01-02' },
          ]);
          expect(snapshot().schema).toEqual(old.schema);
          expect(snapshot().bindings).toEqual(old.bindings);
          expect(snapshot().metadata).toEqual(pending.metadata);
          expect(clocks).toBe(0);
        } finally {
          if (db.isOpen) db.close();
          rmSync(root, { recursive: true, force: true });
        }
      },
    );

for (const source of ['authored', 'sql', 'native'] as const)
  test.each(["DATE(CASE WHEN SYSFUN.RANDOM()<0.5 THEN 2 ELSE CAST('bad' AS INTEGER) END)"])(
    `1106c operand order ${source} folded bind failure precedes any draw: %s`,
    (expression) => {
      const f = fixture('NULL', 'DATE');
      try {
        f.apply();
        const q =
          '"' +
          String(f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical) +
          '"';
        f.db.exec('INSERT INTO ' + q + "(ID) VALUES('old')");
        definitionSource(f, expression, 'DATE', source);
        const rng = controlledRandom(f.db);
        const snapshot = () => ({
          schema: f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all(),
          bindings: f.db.prepare('SELECT * FROM xtea_table_bindings').all(),
          rows: f.db.prepare('SELECT rowid,* FROM ' + q).all(),
          metadata: structuredClone(f.document),
        });
        const before = snapshot();
        expect(
          f
            .inspect()
            .flatMap((change) => change.errors)
            .join(),
        ).toContain('数値形式');
        expect(() => transaction(f.db, () => f.apply())).toThrow('数値形式');
        expect(rng.functions).toEqual([]);
        expect(snapshot()).toEqual(before);
      } finally {
        f.db.close();
      }
    },
  );

for (const source of ['authored', 'sql', 'native'] as const)
  test(`RANDOM ${source} inspection samples do not freeze defaults; copy preserves old values and reopened INSERT draws again`, () => {
    const root = mkdtempSync(join(tmpdir(), 'xtea-default-random-'));
    const path = join(root, 'data.sqlite3');
    const expression = 'DATE(SYSFUN.RANDOM()*1000+1)';
    const f = fixture(expression, 'DATE', undefined, path);
    let db = f.db;
    const draws: string[] = [];
    const track = () =>
      db.function('xtea_sql_sysfun', { varargs: true, deterministic: false }, (name, ...args) => {
        const value = sqlNativeSysfun(
          String(name) as SqlNativeSysfun,
          args.map((v) => (v === null ? null : String(v))),
        );
        if (name === 'RANDOM') draws.push(value!);
        return value;
      });
    const day = (value: string) =>
      new Date(Date.UTC(1970, 0, 1) + Math.trunc(Number(value) * 1000) * 86400000)
        .toISOString()
        .slice(0, 10);
    try {
      definitionSource(f, expression, 'DATE', source);
      track();
      expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
      f.apply();
      // The existing Web dry-run validates default samples and staged copies;
      // those samples must never replace the stored expression or old values.
      expect(draws.length).toBeGreaterThan(0);
      const q =
        '"' + String(db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical) + '"';
      expect(
        String(db.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(q.slice(1, -1))!.sql),
      ).toContain("xtea_sql_sysfun('RANDOM')");
      draws.length = 0;
      db.exec('INSERT INTO ' + q + "(ID) VALUES('old')");
      expect(draws).toHaveLength(1);
      const original = day(draws[0]!);
      expect(db.prepare('SELECT V FROM ' + q).get()!.V).toBe(original);
      const table = f.document.tables[0]!;
      table.fields.push({ ...table.fields[1]!, id: 'ADDED', name: 'Added' });
      table.attributes.UpdateCounter = 'NEW_COUNTER';
      expect(f.inspect().flatMap((change) => change.errors)).toEqual([]);
      expect(db.prepare('SELECT V FROM ' + q).get()!.V).toBe(original);
      draws.length = 0;
      transaction(db, () => f.apply());
      expect(draws.length).toBeGreaterThan(0);
      const old = { V: original, ADDED: day(draws.at(-1)!) };
      expect(db.prepare('SELECT V,ADDED FROM ' + q).get()).toEqual(old);
      db.close();
      db = openDatabase(path);
      track();
      db.function('current_date', () => '2030-03-01');
      expect(inspectMigration(db, f.document, () => '').flatMap((change) => change.errors)).toEqual(
        [],
      );
      draws.length = 0;
      db.exec('INSERT INTO ' + q + "(ID) VALUES('new')");
      expect(draws).toHaveLength(2);
      expect(db.prepare('SELECT V,ADDED FROM ' + q + " WHERE ID='new'").get()).toEqual({
        V: day(draws[0]!),
        ADDED: day(draws[1]!),
      });
      expect(db.prepare('SELECT V,ADDED FROM ' + q + " WHERE ID='old'").get()).toEqual(old);
      expect(
        JSON.parse(
          String(db.prepare('SELECT definition FROM xtea_table_bindings').get()!.definition),
        ).fields[1].attributes.Default,
      ).toBe(table.fields[1]!.attributes.Default);
    } finally {
      if (db.isOpen) db.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

for (const source of ['authored', 'sql', 'native'] as const)
  test.each(['DOUBLE', 'TIME', 'TIMESTAMP', 'VARCHAR'])(
    `RANDOM ${source} DATE result cannot bind to incompatible %s column`,
    (type) => {
      const expression = 'DATE(SYSFUN.RANDOM()*100+1)';
      const f = fixture('NULL', type);
      try {
        f.apply();
        const before = f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all();
        definitionSource(f, expression, type, source);
        const metadata = structuredClone(f.document);
        expect(
          f
            .inspect()
            .flatMap((change) => change.errors)
            .join(),
        ).toContain('storable');
        expect(() => f.apply()).toThrow('storable');
        expect(f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all()).toEqual(
          before,
        );
        expect(f.document).toEqual(metadata);
      } finally {
        f.db.close();
      }
    },
  );

for (const source of ['authored', 'sql', 'native'] as const)
  test(`RAND ${source} single-call literal parameter bind error precedes incompatible result column`, () => {
    const f = fixture('NULL', 'DOUBLE');
    try {
      f.apply();
      definitionSource(
        f,
        'DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.RAND(2147483648) END)',
        'DOUBLE',
        source,
      );
      expect(
        f
          .inspect()
          .flatMap((change) => change.errors)
          .join(),
      ).toContain('整数CAST');
      expect(() => f.apply()).toThrow('整数CAST');
    } finally {
      f.db.close();
    }
  });

for (const source of ['authored', 'native'] as const)
  test.each(['UPPER', 'LOWER', 'UCASE', 'LCASE'])(
    `database-locale ${source} %s refusal retains metadata/schema/bindings/rows`,
    (name) => {
      const f = fixture('NULL', 'DATE');
      try {
        f.apply();
        const q =
          '"' +
          String(f.db.prepare('SELECT physical FROM xtea_table_bindings').get()!.physical) +
          '"';
        f.db.exec('INSERT INTO ' + q + "(ID) VALUES('kept')");
        definitionSource(f, 'DATE(LENGTH(' + name + "('i')))", 'DATE', source);
        const metadata = structuredClone(f.document);
        const snapshot = () => ({
          schema: f.db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all(),
          bindings: f.db.prepare('SELECT * FROM xtea_table_bindings').all(),
          rows: f.db.prepare('SELECT * FROM ' + q).all(),
        });
        const before = snapshot();
        expect(
          f
            .inspect()
            .flatMap((change) => change.errors)
            .join(),
        ).toContain('DB territory/case-mapping');
        expect(() => f.apply()).toThrow('D15');
        expect(snapshot()).toEqual(before);
        expect(f.document).toEqual(metadata);
      } finally {
        f.db.close();
      }
    },
  );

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
test.each(['DATE(APP.MY_DATE())', "DATE(UPPER('2028-02-29'))", 'DATE(UNRESOLVED_FUNCTION(0))'])(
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
    ["DATE(LENGTH(CAST(TIME('1.02') AS VARCHAR(8))))", 'DATE', '1970-01-08'],
    ["TIME(CAST(TIME('24.00.00') AS VARCHAR(8)))", 'TIME', '00:00:00'],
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
    ["DATE(LENGTH(NULLIF(CAST(X'ff' AS CHAR(2) FOR BIT DATA),X'ff')))", 'DATE', null],
    ["DATE(LENGTH(NULLIF(X'ff',CAST(X'ff' AS CHAR(3) FOR BIT DATA))))", 'DATE', null],
    ["DATE(LENGTH(NULLIF(CAST(X'ff' AS CHAR(2) FOR BIT DATA),X'ff00')))", 'DATE', '1970-01-02'],
    ["DATE(LENGTH(NULLIF(CAST(NULL AS CHAR(2) FOR BIT DATA),X'ff')))", 'DATE', null],
    [
      "DATE(LENGTH(NULLIF(CAST(X'ff' AS CHAR(2) FOR BIT DATA),CAST(NULL AS VARCHAR(3) FOR BIT DATA))))",
      'DATE',
      '1970-01-02',
    ],
    [
      "DATE(LENGTH(COALESCE(CAST(X'ff' AS CHAR(1) FOR BIT DATA),CAST(X'ff' AS CHAR(3) FOR BIT DATA))))",
      'DATE',
      '1970-01-03',
    ],
    [
      "DATE(LENGTH(COALESCE(CAST(X'ff' AS CHAR(1) FOR BIT DATA),CAST(NULL AS CHAR(3) FOR BIT DATA))))",
      'DATE',
      '1970-01-03',
    ],
    [
      "DATE(LENGTH(COALESCE(CAST(NULL AS CHAR(1) FOR BIT DATA),CAST(X'ff' AS CHAR(3) FOR BIT DATA))))",
      'DATE',
      '1970-01-03',
    ],
    [
      "DATE(LENGTH(COALESCE(CAST(X'ff' AS CHAR(1) FOR BIT DATA),CAST(X'ff' AS VARCHAR(3) FOR BIT DATA))))",
      'DATE',
      '1970-01-01',
    ],
    [
      'DATE(LENGTH(COALESCE(CAST(NULL AS CHAR(1) FOR BIT DATA),CAST(NULL AS CHAR(3) FOR BIT DATA))))',
      'DATE',
      null,
    ],
    ["DATE(LENGTH(COALESCE(X'',X''))+1)", 'DATE', '1970-01-01'],
    [
      "DATE(LENGTH(COALESCE(CAST(NULL AS CHAR(3) FOR BIT DATA),CAST(X'ff' AS CHAR(200) FOR BIT DATA)||CAST(X'00' AS CHAR(100) FOR BIT DATA))))",
      'DATE',
      '1970-10-27',
    ],
    [
      "DATE(LENGTH(COALESCE(CAST(X'ff' AS CHAR(1) FOR BIT DATA)||CAST(X'00' AS CHAR(1) FOR BIT DATA),CAST(X'ff' AS CHAR(3) FOR BIT DATA))))",
      'DATE',
      '1970-01-03',
    ],
    [
      "DATE(LENGTH(COALESCE(NULLIF(CAST(X'ff' AS CHAR(1) FOR BIT DATA),CAST(X'00' AS CHAR(3) FOR BIT DATA)),CAST(NULL AS CHAR(2) FOR BIT DATA))))",
      'DATE',
      '1970-01-02',
    ],
    ["DATE(LENGTH(CAST(X'ff0081' AS CHAR(5) FOR BIT DATA)))", 'DATE', '1970-01-05'],
    ["DATE(LENGTH(CAST(X'ff0081' AS VARCHAR(5) FOR BIT DATA)))", 'DATE', '1970-01-03'],
    ["DATE(LENGTH(CAST(X'ff0081' AS CHAR(1) FOR BIT DATA)))", 'DATE', '1970-01-01'],
    ["DATE(LENGTH(CAST(X'ff0081' AS VARCHAR(1) FOR BIT DATA)))", 'DATE', '1970-01-01'],
    ["DATE(LENGTH(CAST(X'' AS CHAR(3) FOR BIT DATA)))", 'DATE', '1970-01-03'],
    ['DATE(LENGTH(CAST(NULL AS CHAR(3) FOR BIT DATA)))', 'DATE', null],
    ['DATE(LENGTH(CAST(NULL AS VARCHAR(3) FOR BIT DATA)))', 'DATE', null],
    ["DATE(LENGTH(CAST(X'ff' AS VARCHAR(3) FOR BIT DATA)||X'81'))", 'DATE', '1970-01-02'],
    [
      "DATE(LENGTH(COALESCE(CAST(NULL AS VARCHAR(3) FOR BIT DATA),CAST(X'ff' AS VARCHAR(3) FOR BIT DATA))))",
      'DATE',
      '1970-01-01',
    ],
    ['DATE(SYSFUN.SIN(1)*10+11)', 'DATE', '1970-01-19'],
    ['DATE({fn SIN(1)}*10+11)', 'DATE', '1970-01-19'],
    ['DATE(SYSFUN.COS(1)*10+11)', 'DATE', '1970-01-16'],
    ['DATE({fn COS(1)}*10+11)', 'DATE', '1970-01-16'],
    ['DATE(SYSFUN.TAN(1)*10+1)', 'DATE', '1970-01-16'],
    ['DATE({fn TAN(1)}*10+1)', 'DATE', '1970-01-16'],
    ['DATE(SYSFUN.COT(1)*10+1)', 'DATE', '1970-01-07'],
    ['DATE({fn COT(1)}*10+1)', 'DATE', '1970-01-07'],
    ['DATE(SYSFUN.SIN(NULL))', 'DATE', null],
    ['DATE(SYSFUN.COS(NULL))', 'DATE', null],
    ['DATE(SYSFUN.TAN(NULL))', 'DATE', null],
    ['DATE(SYSFUN.COT(NULL))', 'DATE', null],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.COT(0) END)', 'DATE', '1970-01-02'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.SIN(1/0) END)', 'DATE', '1970-01-02'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.COS(1/0) END)', 'DATE', '1970-01-02'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.TAN(1/0) END)', 'DATE', '1970-01-02'],
    ['DATE(CASE WHEN SYSFUN.RANDOM()<1 THEN 2 ELSE 1/0 END)', 'DATE', '1970-01-02'],
    ['DATE(SYSFUN.SINH(1)+1)', 'DATE', '1970-01-02'],
    ['DATE(SYSFUN.COSH(1)+1)', 'DATE', '1970-01-02'],
    ['DATE(SYSFUN.TANH(1)*2+1)', 'DATE', '1970-01-02'],
    ['DATE(SYSFUN.SINH(NULL))', 'DATE', null],
    ['DATE(SYSFUN.COSH(NULL))', 'DATE', null],
    ['DATE(SYSFUN.TANH(NULL))', 'DATE', null],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.SINH(1000) END)', 'DATE', '1970-01-02'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.COSH(1000) END)', 'DATE', '1970-01-02'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.TANH(1/0) END)', 'DATE', '1970-01-02'],
    ['DATE(SYSFUN.ASIN(1)+1)', 'DATE', '1970-01-02'],
    ['DATE({fn ASIN(1)}+1)', 'DATE', '1970-01-02'],
    ['DATE(SYSFUN.ACOS(-1))', 'DATE', '1970-01-03'],
    ['DATE({fn ACOS(-1)})', 'DATE', '1970-01-03'],
    ['DATE(SYSFUN.ATAN(1)+2)', 'DATE', '1970-01-02'],
    ['DATE({fn ATAN(1)}+2)', 'DATE', '1970-01-02'],
    ['DATE(SYSFUN.ATAN2(1,-1)+1)', 'DATE', '1970-01-03'],
    ['DATE({fn ATAN2(1,-1)}+1)', 'DATE', '1970-01-03'],
    ['DATE(SYSFUN.LOG10(100)+1)', 'DATE', '1970-01-03'],
    ['DATE({fn LOG10(100)}+1)', 'DATE', '1970-01-03'],
    ['DATE(SYSFUN.ASIN(NULL))', 'DATE', null],
    ['DATE(SYSFUN.ACOS(NULL))', 'DATE', null],
    ['DATE(SYSFUN.ATAN(NULL))', 'DATE', null],
    ['DATE(SYSFUN.ATAN2(NULL,1))', 'DATE', null],
    ['DATE(SYSFUN.ATAN2(1,NULL))', 'DATE', null],
    ['DATE(SYSFUN.LOG10(NULL))', 'DATE', null],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.ASIN(2) END)', 'DATE', '1970-01-02'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.ACOS(2) END)', 'DATE', '1970-01-02'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.ATAN(1/0) END)', 'DATE', '1970-01-02'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.ATAN2(1,1/0) END)', 'DATE', '1970-01-02'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.LOG10(-1) END)', 'DATE', '1970-01-02'],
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
    ['DATE(PI())', 'DATE', '1970-01-03'],
    ['DATE(ACOS(-1))', 'DATE', '1970-01-03'],
    ['DATE(LENGTH(CHAR(CAST(1.2 AS REAL))))', 'DATE', '1970-01-24'],
    [
      'DATE(CASE WHEN CAST(CAST(0.1 AS REAL) AS DECIMAL(20,18))=0.1 THEN 1 ELSE 2 END)',
      'DATE',
      '1970-01-01',
    ],
    [
      'DATE(CASE WHEN CAST(CAST(1.2 AS REAL) AS DECIMAL(20,9))=1.2 THEN 1 ELSE 2 END)',
      'DATE',
      '1970-01-01',
    ],
    [
      'DATE(CAST(CAST(10000000000000 AS REAL) AS DECIMAL(20,0))-9999999799999)',
      'DATE',
      '1970-01-01',
    ],
    [
      'DATE(CAST(CAST(10000000000000000 AS REAL) AS DECIMAL(25,0))-10000000299999998)',
      'DATE',
      '1970-01-02',
    ],
    [
      'DATE(CASE WHEN CAST(CAST(-1.2345 AS REAL) AS DECIMAL(12,3))=-1.234 THEN 3 ELSE 2 END)',
      'DATE',
      '1970-01-03',
    ],
    ['DATE(CAST(CAST(NULL AS REAL) AS DECIMAL(20,10)))', 'DATE', null],
    [
      'DATE(CASE WHEN TRUE THEN 2 ELSE CAST(CAST(1e38 AS REAL) AS DECIMAL(10,2)) END)',
      'DATE',
      '1970-01-02',
    ],
    [
      'DATE(CASE WHEN CAST(CAST(1e-45 AS REAL) AS DECIMAL(31,31))=0 THEN 2 ELSE 3 END)',
      'DATE',
      '1970-01-02',
    ],
    ['DATE(CAST(2.5 AS FLOAT(23)))', 'DATE', '1970-01-02'],
    ["DATE(LENGTH(CAST(X'ff0020' AS BLOB(2))))", 'DATE', '1970-01-02'],
    ["DATE(LENGTH(CAST(X'ff0020' AS LONG VARCHAR FOR BIT DATA)))", 'DATE', '1970-01-03'],
    [
      "DATE(LENGTH(COALESCE(CAST(X'ff' AS VARCHAR(3000) FOR BIT DATA)||CAST(X'ff' AS VARCHAR(2000) FOR BIT DATA),CAST(X'ff' AS CHAR(1) FOR BIT DATA))))",
      'DATE',
      '1970-01-02',
    ],
    ["TIMESTAMP('2028-2-29 3.')", 'TIMESTAMP', '2028-02-29 03:00:00'],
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
      if (computedBinaryFixture(expression)) {
        assertComputedBinaryRefusal(expression, type, imported);
        return;
      }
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
    [
      'DATE(SYSFUN.ASIN(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 0 ELSE 1 END)+2)',
      'DATE',
      '1970-01-02',
      '1970-01-03',
    ],
    [
      'DATE({fn ASIN(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 0 ELSE 1 END)}+2)',
      'DATE',
      '1970-01-02',
      '1970-01-03',
    ],
    [
      'DATE(SYSFUN.ACOS(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 1 ELSE -1 END)+1)',
      'DATE',
      '1970-01-01',
      '1970-01-04',
    ],
    [
      'DATE({fn ACOS(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 1 ELSE -1 END)}+1)',
      'DATE',
      '1970-01-01',
      '1970-01-04',
    ],
    ['DATE(SYSFUN.ATAN(YEAR(CURRENT_DATE)-2028)*2+1)', 'DATE', '1970-01-01', '1970-01-03'],
    ['DATE({fn ATAN(YEAR(CURRENT_DATE)-2028)}*2+1)', 'DATE', '1970-01-01', '1970-01-03'],
    ['DATE(SYSFUN.ATAN2(YEAR(CURRENT_DATE)-2029,-1)+5)', 'DATE', '1970-01-02', '1970-01-07'],
    ['DATE({fn ATAN2(YEAR(CURRENT_DATE)-2029,-1)}+5)', 'DATE', '1970-01-02', '1970-01-07'],
    [
      'DATE(SYSFUN.LOG10(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 1 ELSE 100 END)+1)',
      'DATE',
      '1970-01-01',
      '1970-01-03',
    ],
    [
      'DATE({fn LOG10(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 1 ELSE 100 END)}+1)',
      'DATE',
      '1970-01-01',
      '1970-01-03',
    ],
    ['DATE(SYSFUN.SINH(YEAR(CURRENT_DATE)-2028)+1)', 'DATE', '1970-01-01', '1970-01-04'],
    ['DATE(SYSFUN.COSH(YEAR(CURRENT_DATE)-2028)+1)', 'DATE', '1970-01-02', '1970-01-04'],
    ['DATE(SYSFUN.TANH(YEAR(CURRENT_DATE)-2028)*2+1)', 'DATE', '1970-01-01', '1970-01-02'],
    [
      "DATE(LENGTH(CAST(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN X'ff' ELSE X'0081ff' END AS VARCHAR(5) FOR BIT DATA)))",
      'DATE',
      '1970-01-01',
      '1970-01-03',
    ],
    [
      "DATE(LENGTH(CAST(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN X'ff' ELSE X'0081ff' END AS CHAR(2) FOR BIT DATA)))",
      'DATE',
      '1970-01-02',
      '1970-01-02',
    ],
    [
      "DATE(LENGTH(CAST(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN X'ff' ELSE X'0081ff' END AS VARCHAR(2) FOR BIT DATA)))",
      'DATE',
      '1970-01-01',
      '1970-01-02',
    ],
    [
      "DATE(LENGTH(CAST(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN NULL ELSE X'ff' END AS VARCHAR(3) FOR BIT DATA)))",
      'DATE',
      null,
      '1970-01-01',
    ],
    [
      "DATE(LENGTH(CAST(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN NULL ELSE X'ff' END AS CHAR(3) FOR BIT DATA)))",
      'DATE',
      null,
      '1970-01-03',
    ],
    [
      "DATE(LENGTH((CASE WHEN YEAR(CURRENT_DATE)=2028 THEN X'ff' ELSE X'0081ff' END)||CAST(X'81' AS VARCHAR(3) FOR BIT DATA)))",
      'DATE',
      '1970-01-02',
      '1970-01-04',
    ],
    [
      "DATE(LENGTH(COALESCE(CAST(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN NULL ELSE X'ff' END AS VARCHAR(3) FOR BIT DATA),X'0081'))) ",
      'DATE',
      '1970-01-02',
      '1970-01-01',
    ],
    [
      "DATE(LENGTH(NULLIF(CAST(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN X'ff' ELSE X'00' END AS CHAR(2) FOR BIT DATA),X'ff')))",
      'DATE',
      null,
      '1970-01-02',
    ],
    [
      "DATE(LENGTH(NULLIF(X'ff',CAST(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN X'ff' ELSE X'00' END AS CHAR(3) FOR BIT DATA))))",
      'DATE',
      null,
      '1970-01-01',
    ],
    [
      "DATE(LENGTH(NULLIF(CAST(X'ff' AS CHAR(2) FOR BIT DATA),CASE WHEN YEAR(CURRENT_DATE)=2028 THEN CAST(NULL AS VARCHAR(3) FOR BIT DATA) ELSE X'ff' END)))",
      'DATE',
      '1970-01-02',
      null,
    ],
    [
      "DATE(LENGTH(COALESCE(CAST(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN X'ff' ELSE NULL END AS CHAR(1) FOR BIT DATA),CAST(X'0081' AS CHAR(3) FOR BIT DATA))))",
      'DATE',
      '1970-01-03',
      '1970-01-03',
    ],
    [
      "DATE(LENGTH(COALESCE(CAST(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN X'ff' ELSE NULL END AS CHAR(1) FOR BIT DATA),CAST(X'0081' AS VARCHAR(3) FOR BIT DATA))))",
      'DATE',
      '1970-01-01',
      '1970-01-02',
    ],
    [
      "DATE(LENGTH(COALESCE(CAST(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN NULL ELSE X'ff' END AS CHAR(1) FOR BIT DATA),CAST(NULL AS CHAR(3) FOR BIT DATA))))",
      'DATE',
      null,
      '1970-01-03',
    ],
    [
      "DATE(LENGTH(NULLIF(COALESCE(CAST(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN X'ff' ELSE X'00' END AS CHAR(1) FOR BIT DATA),CAST(NULL AS CHAR(3) FOR BIT DATA)),X'ff')))",
      'DATE',
      null,
      '1970-01-03',
    ],
    [
      "DATE(LENGTH(COALESCE(NULLIF(CAST(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN X'ff' ELSE X'00' END AS CHAR(1) FOR BIT DATA),CAST(X'00' AS CHAR(3) FOR BIT DATA)),CAST(NULL AS CHAR(2) FOR BIT DATA))))",
      'DATE',
      '1970-01-02',
      null,
    ],
    ['DATE(SYSFUN.SIN(YEAR(CURRENT_DATE)-2028)*10+11)', 'DATE', '1970-01-11', '1970-01-20'],
    ['DATE({fn SIN(YEAR(CURRENT_DATE)-2028)}*10+11)', 'DATE', '1970-01-11', '1970-01-20'],
    ['DATE(SYSFUN.COS(YEAR(CURRENT_DATE)-2028)*10+11)', 'DATE', '1970-01-21', '1970-01-06'],
    ['DATE({fn COS(YEAR(CURRENT_DATE)-2028)}*10+11)', 'DATE', '1970-01-21', '1970-01-06'],
    ['DATE(SYSFUN.TAN(YEAR(CURRENT_DATE)-2028)*2+11)', 'DATE', '1970-01-11', '1970-01-06'],
    ['DATE({fn TAN(YEAR(CURRENT_DATE)-2028)}*2+11)', 'DATE', '1970-01-11', '1970-01-06'],
    ['DATE(SYSFUN.COT(YEAR(CURRENT_DATE)-2027)*2+20)', 'DATE', '1970-01-21', '1970-01-05'],
    ['DATE({fn COT(YEAR(CURRENT_DATE)-2027)}*2+20)', 'DATE', '1970-01-21', '1970-01-05'],
    [
      'DATE(CASE WHEN SYSFUN.RANDOM()<1 THEN YEAR(CURRENT_DATE)-2026 ELSE 1/0 END)',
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
      if (computedBinaryFixture(expression)) {
        assertComputedBinaryRefusal(expression, type, imported);
        return;
      }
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
    ["DATE(LENGTH(CAST('x' AS CHAR(3) FOR BIT DATA)))", 'CASTの引数の型'],
    ['DATE(LENGTH(CAST(1 AS VARCHAR(3) FOR BIT DATA)))', 'CASTの引数の型'],
    ["DATE(LENGTH(CAST(X'ff' AS CHAR(3))))", 'CASTの引数の型'],
    [
      'DATE(CASE WHEN TRUE THEN 2 ELSE LENGTH(CAST(TRUE AS CHAR(3) FOR BIT DATA)) END)',
      'CASTの引数の型',
    ],
    ["DATE(LENGTH(CAST(X'ff' AS CHAR(255) FOR BIT DATA)))", '精度'],
    ["DATE(LENGTH(CAST(X'ff' AS VARCHAR(0) FOR BIT DATA)))", '精度'],
    ["DATE(LENGTH(NULLIF(CAST(X'ff' AS CHAR(2) FOR BIT DATA),'ff')))", '結果の型'],
    ["DATE(LENGTH(COALESCE(CAST(X'ff' AS CHAR(1) FOR BIT DATA),'ff')))", '結果の型'],
    [
      "DATE(CASE WHEN TRUE THEN 2 ELSE LENGTH(NULLIF(CAST(X'ff' AS CHAR(2) FOR BIT DATA),'ff')) END)",
      '結果の型',
    ],
    [
      "DATE(LENGTH(COALESCE(CAST(X'ff' AS CHAR(1) FOR BIT DATA),CAST(TRUE AS CHAR(3) FOR BIT DATA))))",
      'CASTの引数の型',
    ],
    ["DATE(LENGTH(CAST({t '1.02'} AS VARCHAR(8))))", 'D15'],
    ["TIME(CAST({t '24.00.00'} AS VARCHAR(8)))", 'D15'],
    ['DATE(SYSFUN.COT(0))', 'SYSFUNのDOUBLE結果'],
    ['DATE(SYSFUN.COT(5e-324))', 'SYSFUNのDOUBLE結果'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.SIN(1e400) END)', 'DOUBLE引数'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.COS(1e400) END)', 'DOUBLE引数'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.TAN(1e400) END)', 'DOUBLE引数'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.COT(1e400) END)', 'DOUBLE引数'],
    ['DATE(CASE SYSFUN.RANDOM() WHEN 0 THEN 2 ELSE 3 END)', 'NON_DETERMINISTIC_ILLEGAL'],
    ['DATE(SYSFUN.SINH(1000))', 'SYSFUNのDOUBLE結果'],
    ['DATE(SYSFUN.COSH(1000))', 'SYSFUNのDOUBLE結果'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.SINH(1e400) END)', 'DOUBLE引数'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.COSH(1e400) END)', 'DOUBLE引数'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.TANH(1e400) END)', 'DOUBLE引数'],
    ['DATE(SYSFUN.ASIN(2))', 'SYSFUNのDOUBLE結果'],
    ['DATE(SYSFUN.ACOS(-2))', 'SYSFUNのDOUBLE結果'],
    ['DATE(SYSFUN.LOG10(0))', 'SYSFUNのDOUBLE結果'],
    ['DATE(SYSFUN.ATAN2(NULL,1/0))', 'ゼロ除算'],
    ['DATE(SYSFUN.ATAN2(1/0,NULL))', 'ゼロ除算'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.ATAN2(1,1e400) END)', 'DOUBLE引数'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.ASIN(1e400) END)', 'DOUBLE引数'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.ACOS(1e400) END)', 'DOUBLE引数'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.ATAN(1e400) END)', 'DOUBLE引数'],
    ['DATE(CASE WHEN TRUE THEN 2 ELSE SYSFUN.LOG10(1e400) END)', 'DOUBLE引数'],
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
    ["DATE(CASE WHEN TRUE THEN 2 ELSE LENGTH(CAST(DATE('2028-02-29') AS CHAR(2))) END)", 'D15'],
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
    ['DATE({fn TIMESTAMPDIFF(SQL_TSI_DAY,DATE(1),DATE(2))})', 'D15'],
    ['TIMESTAMP({fn TIMESTAMPADD(SQL_TSI_MONTH,1,DATE(1))})', 'D15'],
    ['DATE(LENGTH(CAST(CAST(NULL AS BLOB) AS VARCHAR(3) FOR BIT DATA)))', 'LOBTypeCompiler'],
    ...multipleVolatilePredicates.map(
      (expression) => [volatileDefault(expression), '複数volatile呼出し'] as [string, string],
    ),
    ...incompatibleBlobCases.map(
      (expression) =>
        ['DATE(LENGTH(' + expression + '))', 'BLOB(java.sql.Blob)'] as [string, string],
    ),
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
      if (computedBinaryFixture(expression) && reason !== '精度') {
        assertComputedBinaryRefusal(expression, 'DATE', imported);
        return;
      }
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
        if (imported === 'sql' && ['NON_DETERMINISTIC_ILLEGAL', '精度'].includes(reason)) {
          // SQLTools rejects illegal selector/width syntax before producing a definition.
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
    'SYSFUN.ASIN(1)',
    'SYSFUN.ACOS(1)',
    'SYSFUN.ATAN(1)',
    'SYSFUN.ATAN2(1,2)',
    'SYSFUN.LOG10(1)',
    'SYSFUN.SINH(1)',
    'SYSFUN.COSH(1)',
    'SYSFUN.TANH(1)',
    'SYSFUN.SIN(1)',
    'SYSFUN.COS(1)',
    'SYSFUN.TAN(1)',
    'SYSFUN.COT(1)',
    'SYSFUN.RANDOM()',
    "CAST(X'ff' AS CHAR(3) FOR BIT DATA)",
    "CAST(X'ff' AS VARCHAR(3) FOR BIT DATA)",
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
    'REAL_DECIMAL_OVERFLOW',
    'LONG_CONCAT_OVERFLOW',
    'COALESCE_ARGUMENT',
    'COALESCE_SELECTED',
    'COALESCE_BOOLEAN',
    'EXP_OVERFLOW',
    'LOG_DOMAIN',
    'ASIN_DOMAIN',
    'ACOS_DOMAIN',
    'LOG10_DOMAIN',
    'ATAN_ARGUMENT',
    'ATAN2_ARGUMENT',
    'SINH_OVERFLOW',
    'COSH_OVERFLOW',
    'TANH_ARGUMENT',
    'COT_OVERFLOW',
    'BINARY_COALESCE_ARGUMENT',
    'BINARY_NULLIF_ARGUMENT',
  ] as const)(
    `1106b ${source} dynamic %s source NULL/lazy errors; reopened invalid INSERT preserves old data`,
    (operation) => {
      const receiver =
        'CASE WHEN YEAR(CURRENT_DATE)=2028 THEN CAST(NULL AS VARCHAR(10)) ELSE VARCHAR(CURRENT_DATE) END';
      const reviewCases: Partial<Record<typeof operation, string>> = {
        LONG_CONCAT_OVERFLOW:
          "DATE(CASE WHEN LENGTH(CAST(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN CAST('a' AS VARCHAR(2)) ELSE CAST('aa' AS VARCHAR(2)) END AS LONG VARCHAR)||CAST('" +
          'x'.repeat(32699) +
          "' AS LONG VARCHAR))>0 THEN 2 ELSE 3 END)",
        REAL_DECIMAL_OVERFLOW:
          'DATE(CAST(CAST(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 2 ELSE 1e38 END AS REAL) AS DECIMAL(10,2)))',
        DECIMAL_OVERFLOW:
          'DATE(((CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 1 ELSE 9999999999999999999999999999999 END)+1)-(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 0 ELSE 9999999999999999999999999999999 END))',
        COALESCE_ARGUMENT:
          'DATE(COALESCE(CAST(2 AS DECIMAL(31,1)),CAST(1/(YEAR(CURRENT_DATE)-2030) AS DECIMAL(31,0))))',
        COALESCE_SELECTED:
          'DATE(COALESCE(CAST(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 2 ELSE NULL END AS DECIMAL(31,1)),CAST(1000000000000000000000000000000 AS DECIMAL(31,0))))',
        COALESCE_BOOLEAN:
          "DATE(CASE WHEN COALESCE(TRUE,CAST(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 'false' ELSE 'bad' END AS BOOLEAN)) THEN 2 ELSE 3 END)",
        EXP_OVERFLOW: 'DATE(SYSFUN.EXP(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 0 ELSE 1000 END)+1)',
        BINARY_COALESCE_ARGUMENT:
          "DATE(LENGTH(COALESCE(CAST(X'ff' AS CHAR(1) FOR BIT DATA),CAST(CASE WHEN 1/(YEAR(CURRENT_DATE)-2030)=0 THEN X'ff' ELSE X'00' END AS CHAR(3) FOR BIT DATA)))-1)",
        BINARY_NULLIF_ARGUMENT:
          "DATE(CASE WHEN NULLIF(CAST(NULL AS CHAR(3) FOR BIT DATA),CAST(CASE WHEN 1/(YEAR(CURRENT_DATE)-2030)=0 THEN X'ff' ELSE X'00' END AS CHAR(3) FOR BIT DATA)) IS NULL THEN 2 ELSE 3 END)",
        COT_OVERFLOW: 'DATE(SYSFUN.COT(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 1 ELSE 0 END)+2)',
        LOG_DOMAIN: 'DATE(SYSFUN.LN(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 1 ELSE 0 END)+2)',
        ASIN_DOMAIN: 'DATE(SYSFUN.ASIN(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 0 ELSE 2 END)+2)',
        ACOS_DOMAIN: 'DATE(SYSFUN.ACOS(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 1 ELSE 2 END)+2)',
        LOG10_DOMAIN: 'DATE(SYSFUN.LOG10(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 1 ELSE 0 END)+2)',
        ATAN_ARGUMENT: 'DATE(SYSFUN.ATAN(1/(YEAR(CURRENT_DATE)-2030))+2)',
        ATAN2_ARGUMENT: 'DATE(SYSFUN.ATAN2(0,1/(YEAR(CURRENT_DATE)-2030))+2)',
        SINH_OVERFLOW:
          'DATE(SYSFUN.SINH(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 0 ELSE 1000 END)+2)',
        COSH_OVERFLOW:
          'DATE(SYSFUN.COSH(CASE WHEN YEAR(CURRENT_DATE)=2028 THEN 0 ELSE 1000 END)+1)',
        TANH_ARGUMENT: 'DATE(SYSFUN.TANH(1/(YEAR(CURRENT_DATE)-2030))+2)',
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
      if (computedBinaryFixture(expression)) {
        assertComputedBinaryRefusal(expression, 'DATE', source);
        return;
      }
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
        const retained =
          operation.startsWith('BINARY_') ||
          operation === 'REAL_DECIMAL_OVERFLOW' ||
          operation === 'LONG_CONCAT_OVERFLOW'
            ? {
                schema: db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all(),
                bindings: db
                  .prepare('SELECT * FROM xtea_table_bindings ORDER BY document,table_id')
                  .all(),
                metadata: structuredClone(f.document),
              }
            : undefined;
        expect(() => db.exec('INSERT INTO ' + q + "(ID) VALUES('invalid')")).toThrow(
          operation === 'LONG_CONCAT_OVERFLOW'
            ? '32700'
            : operation === 'SUBSTR'
              ? 'SUBSTRの位置'
              : operation === 'LOCATE'
                ? '文字の開始位置'
                : operation === 'LIKE'
                  ? 'ESCAPEシーケンス'
                  : operation === 'DIVIDE' ||
                      operation === 'COALESCE_ARGUMENT' ||
                      operation === 'ATAN_ARGUMENT' ||
                      operation === 'ATAN2_ARGUMENT' ||
                      operation === 'TANH_ARGUMENT' ||
                      operation === 'BINARY_COALESCE_ARGUMENT' ||
                      operation === 'BINARY_NULLIF_ARGUMENT'
                    ? 'ゼロ除算'
                    : operation === 'DECIMAL_OVERFLOW' ||
                        operation === 'REAL_DECIMAL_OVERFLOW' ||
                        operation === 'COALESCE_SELECTED'
                      ? 'DECIMAL CAST'
                      : operation === 'EXP_OVERFLOW' ||
                          operation === 'LOG_DOMAIN' ||
                          operation === 'ASIN_DOMAIN' ||
                          operation === 'ACOS_DOMAIN' ||
                          operation === 'LOG10_DOMAIN' ||
                          operation === 'SINH_OVERFLOW' ||
                          operation === 'COSH_OVERFLOW' ||
                          operation === 'COT_OVERFLOW'
                        ? 'SYSFUNのDOUBLE結果'
                        : 'BOOLEAN CAST',
        );
        expect(db.prepare('SELECT * FROM ' + q).all()).toEqual(before);
        if (retained) {
          expect(db.prepare('SELECT * FROM sqlite_master ORDER BY type,name').all()).toEqual(
            retained.schema,
          );
          expect(
            db.prepare('SELECT * FROM xtea_table_bindings ORDER BY document,table_id').all(),
          ).toEqual(retained.bindings);
          expect(f.document).toEqual(retained.metadata);
        }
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
