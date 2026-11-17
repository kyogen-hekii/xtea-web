import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { SQLInputValue } from 'node:sqlite';
import {
  newDocument,
  newTable,
  newField,
  newFunction,
  SqlParseError,
  parseSqlPredicate,
} from '@xtea/model';
import {
  binaryOperandRefusals,
  binaryResolvedComputedRefusals,
  binaryWildcardRefusals,
} from '../../../tests/fixtures/sql-binary-boundary';
import { computedBinaryExpressions } from '../../../tests/fixtures/sql-computed-binary';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier } from './application-store';
import { compileFixedWhere } from './application-fixed-where';
import { openDatabase } from './sqlite';
import { runBoundedOperatorRead } from './application-operator-isolate';
import { __sqliteHelperTest as helper } from './sqlite-helper';
import { executeTableOperator } from './application-table-operator';
import { sqlQueryAggregateNames } from './sql-query-aggregates';
const families = [
  'BINARY',
  'VARBINARY',
  'BYTEA',
  'CHAR FOR BIT DATA',
  'VARCHAR FOR BIT DATA',
  'LONG VARCHAR FOR BIT DATA',
  'LONGVARBINARY',
  'BLOB',
];
const vectors = [
  { ID: 1, B: Uint8Array.from([1]) },
  { ID: 2, B: Uint8Array.from([1, 32]) },
  { ID: 3, B: Uint8Array.from([1, 0]) },
  { ID: 4, B: null },
  { ID: 5, B: new Uint8Array() },
];
function fixture(kind = 'BINARY', empty = false) {
  helper.reset();
  const db = openDatabase(':memory:'),
    table = newTable('F', 'Binary boundary'),
    doc = newDocument('runtime', 'Bytes', 'Bytes');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 10 },
    { ...newField('B', 'B'), type: kind, size: 2 },
  ];
  doc.tables = [table];
  db.exec('CREATE TABLE F(ID INTEGER PRIMARY KEY,B BLOB)');
  for (const row of empty ? [] : vectors)
    db.prepare('INSERT INTO F VALUES(?,?)').run(row.ID, row.B);
  const before = db.prepare('SELECT * FROM F ORDER BY ID').all();
  const compile = (text: string, parameters?: readonly SQLInputValue[]) =>
    compileFixedWhere(db, table, text, 'r', { logicalTables: true, parameters }, doc);
  const replay = (text: string, ids: number[], parameters?: readonly SQLInputValue[]) => {
    const q = compile(text, parameters),
      sql = 'SELECT r.* FROM F r WHERE ' + q.sql + ' ORDER BY ID',
      expected = vectors.filter((row) => ids.includes(row.ID));
    expect(db.prepare(sql).all(...q.params), text).toEqual(expected);
    const counts = helper.counts();
    expect(runBoundedOperatorRead(db, sql, q.params), text).toEqual(
      expected.map((row) => ({
        ...row,
        ID: String(row.ID),
        B: row.B === null ? null : Buffer.from(row.B).toString('base64'),
      })),
    );
    expect(helper.counts().fallbacks).toBe(counts.fallbacks);
    helper.fallbackOnce();
    expect(runBoundedOperatorRead(db, sql, q.params), text).toEqual(
      expected.map((row) => ({
        ...row,
        ID: String(row.ID),
        B: row.B === null ? null : Buffer.from(row.B).toString('base64'),
      })),
    );
    expect(helper.counts().fallbacks).toBe(counts.fallbacks + 1);
    expect(db.prepare('SELECT * FROM F ORDER BY ID').all()).toEqual(before);
  };
  const refuse = (text: string, category: number | 'tuple') => {
    for (const route of ['main', 'persistent', 'one-shot']) {
      const counts = helper.counts();
      const request = () => {
        const q = compile(text);
        const sql = 'SELECT r.* FROM F r WHERE ' + q.sql;
        if (route === 'main') return db.prepare(sql).all(...q.params);
        if (route === 'one-shot') helper.fallbackOnce();
        return runBoundedOperatorRead(db, sql, q.params);
      };
      expect(request, text).toThrow(
        category === 'tuple'
          ? /複数列の集合演算にはtuple型adapter.*位置/s
          : new RegExp('D16\\(a\\).*区分' + category + '.*位置', 's'),
      );
      expect(helper.counts()).toEqual(counts);
    }
    expect(() => parseSqlPredicate(text, { table, tables: [table] })).toThrow(SqlParseError);
    expect(db.prepare('SELECT * FROM F ORDER BY ID').all()).toEqual(before);
  };
  return {
    db,
    table,
    doc,
    compile,
    replay,
    refuse,
    close() {
      db.close();
      helper.reset();
    },
  };
}
for (const family of families) {
  test.each(binaryWildcardRefusals)(
    `RV10 ${family} wildcard $reason survives all reader entry checks: $sql`,
    ({ sql, reason }) => {
      for (const empty of [false, true]) {
        const f = fixture(family, empty);
        try {
          f.refuse(sql, reason === 'binary' ? 1 : 'tuple');
        } finally {
          f.close();
        }
      }
    },
  );
  test(`RV10 ${family} plain wildcard EXISTS and nonbinary set values remain live in all three readers`, () => {
    const f = fixture(family);
    try {
      for (const sql of [
        'EXISTS(SELECT * FROM F)',
        'EXISTS(SELECT f.* FROM F f)',
        'EXISTS((SELECT * FROM F))',
        'EXISTS(SELECT * FROM (SELECT * FROM F) d)',
        'EXISTS(SELECT * FROM F WHERE ID=1)',
        'EXISTS(SELECT * FROM F f JOIN F g USING(ID))',
        'EXISTS(SELECT * FROM (SELECT ID FROM F WHERE ID=1) d EXCEPT SELECT * FROM (SELECT ID FROM F WHERE ID=2) e)',
        'EXISTS((SELECT * FROM (SELECT ID FROM F WHERE ID=1) d EXCEPT SELECT * FROM (SELECT ID FROM F WHERE ID=2) e))',
        'EXISTS(SELECT DISTINCT * FROM (SELECT ID FROM F) d OFFSET 1 ROW)',
      ])
        f.replay(sql, [1, 2, 3, 4, 5]);
      f.replay('EXISTS(SELECT * FROM F WHERE ID=99)', []);
      f.replay('NOT EXISTS(SELECT * FROM F WHERE ID=99)', [1, 2, 3, 4, 5]);
    } finally {
      f.close();
    }
  });
  test.each(binaryOperandRefusals)(
    `RV07 ${family} forbids ordered/reducing byte operand: %s`,
    (text) => {
      const f = fixture(family);
      try {
        f.refuse(text, 1);
      } finally {
        f.close();
      }
    },
  );
  test.each(binaryResolvedComputedRefusals)(
    `RV08 ${family} resolves every NULL-first input before publication: %s`,
    (text) => {
      const f = fixture(family);
      try {
        f.refuse(text, 3);
      } finally {
        f.close();
      }
    },
  );
  test.each(computedBinaryExpressions)(
    `RV04/05 retained ${family} computed byte refusal: %s`,
    (text) => {
      const f = fixture(family);
      try {
        f.refuse(text + ' IS NULL', 3);
      } finally {
        f.close();
      }
    },
  );
  test(`RV07 ${family} plain equality/null/count/selection retain raw bytes in every reader`, () => {
    const f = fixture(family);
    try {
      for (const [text, ids] of [
        ["B=X'01'", [1, 2]],
        ["B<>X'01'", [3, 5]],
        ["B IN(X'01',X'00')", [1, 2]],
        ["B NOT IN(X'01',X'00')", [3, 5]],
        ["B IN(X'01',NULL)", [1, 2]],
        ["B NOT IN(X'01',NULL)", []],
        ['B IS NULL', [4]],
        ['B IS NOT NULL', [1, 2, 3, 5]],
        ['ID=(SELECT COUNT(*) FROM F)', [5]],
        ['ID=(SELECT COUNT(ALL B) FROM F)', [4]],
        ['B=(SELECT B FROM F WHERE ID=2)', [1, 2]],
        ['B IN(SELECT B FROM F WHERE ID=2)', [1, 2]],
        ['EXISTS(SELECT B FROM F)', [1, 2, 3, 4, 5]],
        [
          'EXISTS(SELECT d.V FROM (SELECT NULL AS V FROM F UNION ALL SELECT B AS V FROM F) d)',
          [1, 2, 3, 4, 5],
        ],
        [
          'ID=(SELECT COUNT(ALL d.V) FROM (SELECT NULL AS V FROM F UNION ALL SELECT B AS V FROM F) d)',
          [4],
        ],
      ] as [string, number[]][])
        f.replay(text, ids);
      f.replay('B=?', [1, 2], [Uint8Array.from([1, 32, 32])]);
      f.replay('B<>?', [3, 5], [Uint8Array.from([1])]);
      f.replay('B IN(?,?)', [1, 2, 3], [Uint8Array.from([1]), Uint8Array.from([1, 0])]);
      f.replay('B NOT IN(?)', [3, 5], [Uint8Array.from([1])]);
    } finally {
      f.close();
    }
  });
}
test('RV07 ordinary save retains 01/0120/0100 in BINARY(2); no storage padding or ordering exception', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-rv07-save-')),
    store = new ProjectStore(root),
    id = store.create({ name: 'Raw saved bytes' }).id,
    doc = newDocument('runtime', 'SavedBytes', 'SavedBytes'),
    table = newTable('F', 'F');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 10, nullable: false },
    { ...newField('B', 'B'), type: 'BINARY', size: 2 },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const form = newFunction('EditBytes', table, 'XF200');
  doc.tables = [table];
  doc.functions = [form];
  store.saveApplication(id, 0, { formatVersion: 2, documents: [doc], mappings: [] });
  store.applyApplication(id, 1, doc.id);
  for (const [ID, B] of [
    ['1', 'AQ=='],
    ['2', 'ASA='],
    ['3', 'AQA='],
  ])
    store.writeApplicationRecord(id, form.id, 'create', {
      definitionRevision: 1,
      values: { ID: ID!, B: B! },
    });
  const db = openDatabase(join(root, id, 'data.sqlite3'));
  try {
    const physical = quoteIdentifier(physicalTable(db, doc.id, table.id));
    expect(db.prepare('SELECT ID,hex(B) AS B FROM ' + physical + ' ORDER BY ID').all()).toEqual([
      { ID: 1, B: '01' },
      { ID: 2, B: '0120' },
      { ID: 3, B: '0100' },
    ]);
    const before = db.prepare('SELECT * FROM ' + physical + ' ORDER BY ID').all(),
      text = 'ID=(SELECT ID FROM F ORDER BY B,ID FETCH FIRST ROW ONLY)';
    for (const route of ['main', 'persistent', 'one-shot']) {
      const counts = helper.counts();
      expect(() => {
        const q = compileFixedWhere(db, table, text, 'r', undefined, doc);
        const sql = 'SELECT * FROM ' + physical + ' r WHERE ' + q.sql;
        if (route === 'main') return db.prepare(sql).all(...q.params);
        if (route === 'one-shot') helper.fallbackOnce();
        return runBoundedOperatorRead(db, sql, q.params);
      }).toThrow(/D16\(a\).*区分1.*位置/s);
      expect(helper.counts()).toEqual(counts);
    }
    expect(db.prepare('SELECT * FROM ' + physical + ' ORDER BY ID').all()).toEqual(before);
  } finally {
    db.close();
    helper.reset();
    rmSync(root, { recursive: true, force: true });
  }
});
test('RV08 unsupported multi-column sets remain positioned refusals rather than a first-column escape', () => {
  const f = fixture();
  try {
    const text =
      'EXISTS(SELECT COALESCE(d.V,d.V) FROM (SELECT NULL AS K,NULL AS V FROM F UNION ALL SELECT ID AS K,B AS V FROM F) d)';
    expect(() => f.compile(text)).toThrow(/tuple.*位置/s);
    expect(() => parseSqlPredicate(text, { table: f.table, tables: [f.table] })).toThrow(
      SqlParseError,
    );
  } finally {
    f.close();
  }
});

test('RV07 retained byte equality passes the real typed TableOperator parser and both children', () => {
  const f = fixture();
  try {
    f.db.exec(
      'CREATE TABLE xtea_table_bindings(document TEXT,table_id TEXT,physical TEXT,definition TEXT)',
    );
    f.db
      .prepare('INSERT INTO xtea_table_bindings VALUES(?,?,?,?)')
      .run(f.doc.id, f.table.id, 'F', JSON.stringify(f.table));
    for (const where of ["B=X'01'", 'B IN(SELECT B FROM F WHERE ID=2)']) {
      const q = f.compile(where);
      let offset = 0;
      const sql =
        'SELECT r.* FROM F r WHERE ' +
        q.sql.replace(/\?/g, () => {
          const value = q.params[offset++]!;
          return value === null
            ? 'NULL'
            : value instanceof Uint8Array
              ? "X'" + Buffer.from(value).toString('hex') + "'"
              : "'" + String(value).replaceAll("'", "''") + "'";
        }) +
        ' ORDER BY ID';
      expect(offset).toBe(q.params.length);
      const run = () =>
        executeTableOperator(
          f.db,
          f.doc,
          {
            operation: 'Select',
            table: '',
            keys: [],
            order: '',
            fields: '',
            distinct: false,
            sqlText: sql,
          },
          '',
          { rawRows: true },
        );
      const expected = [
          { ID: '1', B: 'AQ==' },
          { ID: '2', B: 'ASA=' },
        ],
        counts = helper.counts();
      expect(run()).toEqual(expected);
      expect(helper.counts().fallbacks).toBe(counts.fallbacks);
      helper.fallbackOnce();
      expect(run()).toEqual(expected);
      expect(helper.counts().fallbacks).toBe(counts.fallbacks + 1);
    }
  } finally {
    f.close();
  }
});

test('RV07 retired binary sort/rank ABI is absent; ordinary query ordering remains registered', () => {
  expect(sqlQueryAggregateNames).not.toContain('xtea_query_binary_order');
  expect(sqlQueryAggregateNames).toContain('xtea_query_order');
});
