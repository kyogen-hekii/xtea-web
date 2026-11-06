import { expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { newDocument, newField, newFunction, newTable, type AggregateWrite } from '@xtea/model';
import {
  applicationFromLegacy,
  exportLegacyDocumentXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { compileFixedWhere } from './application-fixed-where';
import { inspectReferencePredicate } from './application-reference-predicate';
import { evaluatorDiagnostic } from './application-evaluator-diagnostic';
import { bindSession, newRuntimeSession } from './application-session';
import { ProjectStore } from './index';
import { openDatabase, transaction } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

function expressionFixture() {
  const db = new DatabaseSync(':memory:');
  const document = newDocument('runtime', 'EXPR', '条件式');
  const table = newTable('RECORDS', '記録');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 10 },
    { ...newField('FLAG', '印'), type: 'CHAR', size: 3 },
    { ...newField('TEXT', '文字列'), size: 500 },
    { ...newField('DAY', '日付'), type: 'DATE', size: 10 },
    { ...newField('AMOUNT', '金額'), type: 'DECIMAL', size: 20, scale: 2 },
    { ...newField('OTHER', '別の金額'), type: 'DECIMAL', size: 20, scale: 3 },
    { ...newField('ENABLED', '真偽'), type: 'BOOLEAN', size: 5 },
    { ...newField('VIRTUAL', '計算'), virtual: true },
  ];
  document.tables = [table];
  const session = newRuntimeSession(db, document, 1);
  session.attributes = { Cutoff: '2028-02-29', Minimum: '2', Text: "x' OR ID > 0 --" };
  bindSession(db, session, document);
  db.exec(
    'CREATE TABLE records (ID INTEGER, FLAG TEXT, TEXT TEXT, DAY TEXT, AMOUNT TEXT, OTHER TEXT, ENABLED TEXT)',
  );
  const insert = db.prepare('INSERT INTO records VALUES (?,?,?,?,?,?,?)');
  insert.run(1, 'T  ', 'Alpha%_*?[x]', null, '-999999999999999999.12', '0.000', 'true');
  insert.run(2, '   ', 'alpha', '2028-02-29', '-0.00', '0.000', 'false');
  insert.run(3, 'F  ', "x' OR ID > 0 --", '2028-03-01', '999999999999999999.12', '1.000', 'true');
  insert.run(4, null, null, null, '999999999999999999.13', '2.000', null);
  const run = (text: string) => {
    const compiled = compileFixedWhere(db, table, text, 'r');
    return db
      .prepare('SELECT ID FROM records AS r WHERE ' + compiled.sql + ' ORDER BY ID')
      .all(...compiled.params)
      .map((row) => row.ID);
  };
  return { db, table, run, session, document };
}

test('fixed predicates preserve SQL precedence, null logic, CHAR padding, exact decimals and typed field comparisons', () => {
  const { db, run } = expressionFixture();
  try {
    expect(run("FLAG = 'T' OR ID >= 3 AND NOT (ID = 4)")).toEqual([1, 3]);
    expect(run("(FLAG = 'T' OR ID >= 3) AND ID != 3")).toEqual([1, 4]);
    expect(run("FLAG = ''")).toEqual([2]);
    expect(run("FLAG = '   '")).toEqual([2]);
    expect(run('FLAG IS NULL')).toEqual([4]);
    expect(run('FLAG = NULL')).toEqual([]);
    expect(run("FLAG <> 'T'")).toEqual([2, 3]);
    expect(run('NOT (FLAG = NULL)')).toEqual([]);
    expect(run('ID IN (1,3,NULL)')).toEqual([1, 3]);
    expect(run('ID NOT IN (1,NULL)')).toEqual([]);
    expect(run('records.id BETWEEN +002 AND 3')).toEqual([2, 3]);
    expect(run('ID NOT BETWEEN 2 AND 3')).toEqual([1, 4]);
    expect(run('AMOUNT > 999999999999999999.12')).toEqual([4]);
    expect(run('AMOUNT IN (0.00,999999999999999999.13)')).toEqual([2, 4]);
    expect(run('AMOUNT < OTHER')).toEqual([1]);
    expect(run('AMOUNT = OTHER')).toEqual([2]);
    expect(run('AMOUNT > ID')).toEqual([3, 4]);
    expect(run('ENABLED = TRUE')).toEqual([1, 3]);
    expect(run('ID >= -0')).toEqual([1, 2, 3, 4]);
  } finally {
    db.close();
  }
});

test('shared Derby row arithmetic and LENGTH return source-defined count/order/every value, with typed NULL and failures', () => {
  const { db, table } = expressionFixture();
  try {
    db.exec('UPDATE records SET OTHER=NULL WHERE ID=4');
    const expected = [
      [1, 'T  ', 'Alpha%_*?[x]', null, '-999999999999999999.12', '0.000', 'true'],
      [2, '   ', 'alpha', '2028-02-29', '-0.00', '0.000', 'false'],
      [3, 'F  ', "x' OR ID > 0 --", '2028-03-01', '999999999999999999.12', '1.000', 'true'],
      [4, null, null, null, '999999999999999999.13', null, null],
    ];
    const values = (text: string) => {
      const query = compileFixedWhere(db, table, text, 'r');
      return db
        .prepare(
          'SELECT ID,FLAG,TEXT,DAY,AMOUNT,OTHER,ENABLED FROM records r WHERE ' +
            query.sql +
            ' ORDER BY ID',
        )
        .all(...query.params)
        .map((row) => [row.ID, row.FLAG, row.TEXT, row.DAY, row.AMOUNT, row.OTHER, row.ENABLED]);
    };
    // NumericTypeCompiler:383–510, SQLDecimal:825–864; expected IDs are derived
    // from the Derby integer/BigDecimal rules, never from the Web query result.
    const cases: [string, number[]][] = [
      ['1 = 1', [1, 2, 3, 4]],
      ['1 = 0', []],
      ['ID + 1 > 2', [2, 3, 4]],
      ['ID - 1 = 2', [3]],
      ['ID * 2 IN (2,6)', [1, 3]],
      ['ID / 2 = 1', [2, 3]],
      ['MOD(ID,2) = 1', [1, 3]],
      ['ABS(-ID) = 3', [3]],
      ['ABSVAL(-ID) = 2', [2]],
      ['+ID = 2', [2]],
      ['SQRT(ID) = 2', [4]],
      ['(ID + 1) * 2 = 6', [2]],
      ['ID IN (SQRT(1),2)', [1, 2]],
      ['AMOUNT + 0.01 > 999999999999999999.12', [3, 4]],
      ['AMOUNT / 3 = 333333333333333333.04', [3]],
      ['AMOUNT / 3 > -0.001 AND AMOUNT / 3 < 0.001', [2]],
      ['AMOUNT - OTHER < 0', [1]],
      ['OTHER + ID IS NULL', [4]],
      ['LENGTH(FLAG) = 3', [1, 2, 3]],
      ['LENGTH(ID) = 4', [1, 2, 3, 4]],
      ['LENGTH(AMOUNT) = 11', [1, 2, 3, 4]],
      ['LENGTH(TEXT) = 5', [2]],
      ["LENGTH('😀') = 2", [1, 2, 3, 4]],
      ['LENGTH(DAY) = 4', [2, 3]],
      ['LENGTH(ENABLED) = 1', [1, 2, 3]],
      ['LENGTH(NULL) IS NULL', [1, 2, 3, 4]],
      ['ABS(NULL) IS NULL', [1, 2, 3, 4]],
      ['ID = (SELECT ABS(i.ID) FROM RECORDS i WHERE i.ID=3)', [3]],
      ['ID IN (SELECT DISTINCT i.ID+1 FROM RECORDS i WHERE i.ID<3)', [2, 3]],
    ];
    for (const [sql, ids] of cases)
      expect(values(sql), sql).toEqual(expected.filter((row) => ids.includes(Number(row[0]))));
    expect(() => values('ID + 2147483647 > 0')).toThrow('範囲外');
    table.fields.push({ ...newField('BIN', 'Binary'), type: 'BLOB', size: 20 });
    db.exec('ALTER TABLE records ADD COLUMN BIN BLOB');
    db.prepare('UPDATE records SET BIN=? WHERE ID=1').run(new Uint8Array([0, 255]));
    const binary = compileFixedWhere(db, table, 'LENGTH(BIN) = 2', 'r');
    expect(
      db
        .prepare('SELECT * FROM records r WHERE ' + binary.sql + ' ORDER BY ID')
        .all(...binary.params),
    ).toEqual([
      {
        ID: 1,
        FLAG: 'T  ',
        TEXT: 'Alpha%_*?[x]',
        DAY: null,
        AMOUNT: '-999999999999999999.12',
        OTHER: '0.000',
        ENABLED: 'true',
        BIN: new Uint8Array([0, 255]),
      },
    ]);
    expect(() => values('ID / (ID-ID) > 0')).toThrow('ゼロ除算');
    expect(() => values('SQRT(-ID) > 0')).toThrow('範囲外');
    expect(() => values('MOD(AMOUNT,2) = 0')).toThrow('整数');
    expect(values('ID > 0')).toEqual(expected);
    db.exec('UPDATE records SET OTHER=NULL');
    expect(() => values('OTHER + ID/(ID-ID) > 0')).toThrow('ゼロ除算');
  } finally {
    db.close();
  }
});

test('RV-S30-1106B-05 BETWEEN keeps every expression occurrence and its binds in SQL order', () => {
  const db = new DatabaseSync(':memory:');
  const table = newTable('T', 'Between');
  table.fields = [{ ...newField('ID', 'ID'), type: 'INTEGER', size: 10 }, newField('TEXT', 'Text')];
  const rows = [
    { ID: 1, TEXT: 'a' },
    { ID: 2, TEXT: 'bb' },
    { ID: 3, TEXT: 'ccc' },
    { ID: 4, TEXT: null },
    { ID: null, TEXT: 'dddd' },
  ];
  db.exec('CREATE TABLE t(ID INTEGER,TEXT TEXT)');
  for (const row of rows) db.prepare('INSERT INTO t VALUES(?,?)').run(row.ID, row.TEXT);
  const cases: [string, (number | null)[]][] = [
    ['ID + 1 BETWEEN 2 AND 4', [1, 2, 3]],
    ['ID + 1 NOT BETWEEN 2 AND 4', [4]],
    ['LENGTH(TEXT) BETWEEN 2 AND 3', [2, 3]],
    ['LENGTH(TEXT) NOT BETWEEN 2 AND 3', [1, null]],
    ["LENGTH(TEXT) + 1 BETWEEN LENGTH('bb') AND LENGTH('ccc') + 1", [1, 2, 3]],
    ['(ID + 1) * 2 BETWEEN ID * 2 + 1 AND ID + 4', [1, 2]],
    ['ID + 1 BETWEEN ID * 2 AND ID + 2', [1]],
    ['ID + 1 BETWEEN NULL AND 4', []],
    ['ID + 1 NOT BETWEEN NULL AND 4', [4]],
  ];
  try {
    for (const [text, ids] of cases) {
      const query = compileFixedWhere(db, table, text, 'r');
      expect(
        db
          .prepare('SELECT r.* FROM t r WHERE ' + query.sql + ' ORDER BY rowid')
          .all(...query.params),
        text,
      ).toEqual(rows.filter((row) => ids.includes(row.ID)));
    }
    expect(db.prepare('SELECT * FROM t ORDER BY rowid').all()).toEqual(rows);
  } finally {
    db.close();
  }
});

test('BIGINT scalar/correlated comparisons never round through SQLite REAL or Number callbacks', () => {
  const { db, table, run } = expressionFixture();
  try {
    table.fields.push({ ...newField('BIG', 'Big'), type: 'BIGINT', size: 19 });
    db.exec(
      'ALTER TABLE records ADD COLUMN BIG INTEGER; UPDATE records SET BIG=9223372036854775807 WHERE ID=1; UPDATE records SET BIG=9223372036854775806 WHERE ID=2',
    );
    expect(run('BIG = (SELECT BIG FROM RECORDS i WHERE i.ID = 1)')).toEqual([1]);
    expect(run('BIG IN (SELECT BIG FROM RECORDS i WHERE i.ID = 2)')).toEqual([2]);
    expect(run('BIG > ID')).toEqual([1, 2]);
    expect(run('BIG > (SELECT BIG FROM RECORDS i WHERE i.ID = 2)')).toEqual([1]);
    expect(() => run('BIG + 1 > 0')).toThrow('範囲外');
    db.exec('UPDATE records SET BIG=-9223372036854775808 WHERE ID=1');
    expect(() => run('ABS(BIG) >= 0')).toThrow('範囲外');
    table.fields.push({ ...newField('SMALL', 'Small'), type: 'SMALLINT', size: 5 });
    db.exec(
      'ALTER TABLE records ADD COLUMN SMALL INTEGER; UPDATE records SET SMALL=-32768 WHERE ID=1',
    );
    expect(() => run('ABS(SMALL) >= 0')).toThrow('範囲外');
    expect(() => run('SMALL + SMALL >= 0')).toThrow('範囲外');
  } finally {
    db.close();
  }
});

test('LIKE wildcards/escape and session attributes remain bound values even when they contain SQL syntax', () => {
  const { db, run } = expressionFixture();
  try {
    expect(run("TEXT LIKE 'Alpha%'")).toEqual([1]);
    expect(run("TEXT LIKE 'alpha%'")).toEqual([2]);
    expect(run("TEXT LIKE 'Alpha!%!_*?[x]' ESCAPE '!'")).toEqual([1]);
    expect(run("TEXT NOT LIKE 'alpha%'")).toEqual([1, 3]);
    expect(run("TEXT LIKE '_____'")).toEqual([2]);
    expect(run('FLAG = "T"')).toEqual([1]);
    expect(run("TEXT = 'x'' OR ID > 0 --'")).toEqual([3]);
    expect(run("TEXT = 'SESSION_ATTRIBUTE:Text'")).toEqual([3]);
    expect(run("DAY >= 'SESSION_ATTRIBUTE:Cutoff' AND ID >= SESSION_ATTRIBUTE:Minimum")).toEqual([
      2, 3,
    ]);
    expect(() => run("DAY >= 'SESSION_ATTRIBUTE:Missing'")).toThrow('初期化');
    expect(() => run('ID = USER_ATTRIBUTE:EmployeeNo')).toThrow('初期化');
  } finally {
    db.close();
  }
});

test('fixed USER_ATTRIBUTE uses named session attributes, not login properties, and stays parameterized', () => {
  const { db, run, session } = expressionFixture();
  try {
    session.user = { ID: '1', EmployeeNo: '1' };
    session.attributes.EmployeeNo = '2';
    session.attributes.Scope = "x' OR ID > 0 --";
    expect(run('ID = USER_ATTRIBUTE:EmployeeNo')).toEqual([2]);
    expect(run("TEXT = 'USER_ATTRIBUTE:Scope'")).toEqual([3]);
    expect(run('ID = SESSION_ATTRIBUTE:EmployeeNo')).toEqual([2]);
    delete session.attributes.EmployeeNo;
    expect(() => run('ID = USER_ATTRIBUTE:EmployeeNo')).toThrow('初期化');
    // A trusted identity is not a fallback for an absent fixed-where attribute.
  } finally {
    db.close();
  }
});

test('D15 refuses SQL identity and locale-dependent temporal predicates, while ISO/USA/European values and quoted words stay bound data', () => {
  const { db, table, run, session } = expressionFixture();
  try {
    for (const value of [
      'USER',
      'CURRENT_USER',
      'SESSION_USER',
      'CURRENT_ROLE',
      'CURRENT SCHEMA',
      'CURRENT SQLID',
      '{fn USER()}',
    ])
      expect(() => run('TEXT = ' + value), value).toThrow('D15');
    expect(() => run("DAY = 'February 29, 2028'")).toThrow('D15');
    expect(run("DAY = '02/29/2028'")).toEqual([2]);
    expect(run("DAY = '29.02.2028'")).toEqual([2]);
    expect(run("DAY BETWEEN '02/29/2028' AND '2028-03-01'")).toEqual([2, 3]);
    session.attributes.Locale = 'February 29, 2028';
    expect(() => run('DAY = SESSION_ATTRIBUTE:Locale')).toThrow('D15');
    expect(() =>
      compileFixedWhere(db, table, 'DAY = SESSION_ATTRIBUTE:Locale', undefined, {
        inspectAttribute: () => {},
      }),
    ).not.toThrow();
    db.prepare('UPDATE records SET TEXT=? WHERE ID=2').run('CURRENT_USER');
    expect(run("TEXT = 'CURRENT_USER'")).toEqual([2]);
    expect(db.prepare('SELECT count(*) n FROM records').get()!.n).toBe(4);
  } finally {
    db.close();
  }
});

test('unsupported expressions never become executable SQL or lose a restrictive condition', () => {
  const { db, table } = expressionFixture();
  try {
    for (const expression of [
      'ID = 1; DELETE FROM records',
      'ID = 1 -- comment',
      'ID = 1 /* comment */',
      'ID IN (SELECT ID FROM outside_project)',
      'ID = UNSUPPORTED(1)',
      'ID ** 1 > 2',
      'ID = 1 OR',
      'ID IN ()',
      'ID BETWEEN 1 OR 2',
      'other.ID = 1',
      'VIRTUAL = 1',
      "TEXT = 'open",
      'ID = 1 UNION SELECT 2',
      'AMOUNT = TEXT',
      'ID LIKE 1',
      'ID = 1e2',
      'ID NOT = 1',
      '('.repeat(33) + 'ID = 1' + ')'.repeat(33),
    ])
      expect(() => compileFixedWhere(db, table, expression)).toThrow('固定検索条件');
    expect(() => compileFixedWhere(db, table, 'ID=1 '.repeat(4000))).toThrow('16000');
    expect(() => compileFixedWhere(db, table, Array(200).fill('ID=1').join(' OR '))).toThrow('512');
    expect(db.prepare('SELECT COUNT(*) AS n FROM records').get()!.n).toBe(4);
  } finally {
    db.close();
  }
});

test('RV-S30-1106B-02 LIKE underscore counts UTF-16 units through the shared O02 helper', () => {
  const { db, run } = expressionFixture();
  try {
    db.prepare('UPDATE records SET TEXT=? WHERE ID=1').run('😀');
    expect(run("TEXT LIKE '_'")).toEqual([]);
  } finally {
    db.close();
  }
});
test('RV-S30-1106B-02 non-special escaped character raises the shared invalid LIKE sequence error', () => {
  const { db, run } = expressionFixture();
  try {
    expect(() => run("TEXT LIKE '!a' ESCAPE '!'")).toThrow('ESCAPEシーケンス');
  } finally {
    db.close();
  }
});

test('RV-S30-1106B-02 predicates preserve NULL, UTF-16 ESCAPE width and reached-only LIKE errors', () => {
  const { db, table, run, session } = expressionFixture();
  try {
    db.prepare('UPDATE records SET TEXT=? WHERE ID=1').run('😀');
    db.prepare('UPDATE records SET TEXT=? WHERE ID=2').run('');
    db.prepare('UPDATE records SET TEXT=? WHERE ID=3').run('a%_!');
    expect(run("TEXT LIKE '__'")).toEqual([1]);
    expect(run("TEXT LIKE 'a!%!_!!' ESCAPE '!'")).toEqual([3]);
    expect(run("TEXT NOT LIKE '_'")).toEqual([1, 2, 3]);
    expect(run('TEXT LIKE NULL')).toEqual([]);
    expect(run('TEXT NOT LIKE NULL')).toEqual([]);
    expect(run("TEXT IS NULL AND TEXT LIKE '%' ESCAPE '!'")).toEqual([]);
    expect(run("TEXT LIKE 'z!q' ESCAPE '!'")).toEqual([]); // suffix never reached
    expect(run("TEXT LIKE '%z!q' ESCAPE '!'")).toEqual([]); // pruned by remaining length/mismatch
    expect(run("TEXT LIKE '" + '%'.repeat(258) + "'")).toEqual([1, 2, 3]);
    expect(() => run("TEXT LIKE '!q' ESCAPE '!'")).toThrow('シーケンス');
    expect(() => run("TEXT LIKE '%' ESCAPE NULL")).toThrow('ESCAPEはNULL');
    expect(() => run('TEXT IS NULL AND TEXT LIKE NULL ESCAPE NULL')).toThrow('ESCAPEはNULL');
    for (const escape of ['', 'ab', '😀'])
      expect(() => run(`TEXT LIKE '%' ESCAPE '${escape}'`), escape).toThrow('UTF-16で1文字');
    session.attributes.Escape = '😀';
    expect(() => run('TEXT IS NULL AND TEXT LIKE NULL ESCAPE SESSION_ATTRIBUTE:Escape')).toThrow(
      'UTF-16で1文字',
    );
    session.attributes.Escape = '!';
    session.attributes.Pattern = 'a!%!_!!';
    const bound = compileFixedWhere(
      db,
      table,
      'TEXT LIKE SESSION_ATTRIBUTE:Pattern ESCAPE SESSION_ATTRIBUTE:Escape',
      'r',
    );
    expect(bound.sql).toContain('xtea_sql_like');
    expect(bound.sql).not.toContain('GLOB');
    expect(bound.params).toEqual(['a!%!_!!', 1, '!']);
    expect(run('TEXT LIKE SESSION_ATTRIBUTE:Pattern ESCAPE SESSION_ATTRIBUTE:Escape')).toEqual([3]);
    expect(db.prepare('SELECT ID,TEXT FROM records ORDER BY ID').all()).toEqual([
      { ID: 1, TEXT: '😀' },
      { ID: 2, TEXT: '' },
      { ID: 3, TEXT: 'a%_!' },
      { ID: 4, TEXT: null },
    ]);
  } finally {
    db.close();
  }
});

test('merged O02 numeric boundaries apply to typed predicate rows and constant subexpressions', () => {
  const { db, run } = expressionFixture();
  try {
    expect(
      run('0.1234567890123456789012345678901 * 0.1 = 0.0123456789012345678901234567890'),
    ).toEqual([1, 2, 3, 4]);
    expect(() => run('(0.1/3)*1000 > 0')).toThrow('範囲外');
    expect(() => run('AMOUNT * AMOUNT > 0')).toThrow('範囲外');
    expect(db.prepare('SELECT AMOUNT FROM records WHERE ID=1').get()!.AMOUNT).toBe(
      '-999999999999999999.12',
    );
  } finally {
    db.close();
  }
});

test('RV-S30-1106B-01 TIMESTAMP literal/field/subquery/IN/DISTINCT compare nanos and retain every stored value', () => {
  const db = new DatabaseSync(':memory:');
  const document = newDocument('runtime', 'Timestamp', 'Timestamp');
  const stamp = (id: string) => ({ ...newField(id, id), type: 'TIMESTAMP', size: 29 });
  const table = newTable('EVENTS', 'Events');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 10 },
    stamp('STAMP'),
    stamp('OTHER'),
  ];
  const lookup = newTable('LOOKUP', 'Lookup');
  lookup.fields = [{ ...newField('OWNER', 'Owner'), type: 'INTEGER', size: 10 }, stamp('STAMP')];
  document.tables = [table, lookup];
  const t = '2028-02-29 12:30:00';
  const rows = [
    { ID: 1, STAMP: t + '.1', OTHER: t + '.10' },
    { ID: 2, STAMP: t, OTHER: t + '.0' },
    { ID: 3, STAMP: null, OTHER: t + '.1' },
    { ID: 4, STAMP: t + '.100000001', OTHER: t + '.10' },
    { ID: 5, STAMP: t + '.000000001', OTHER: null },
    { ID: 6, STAMP: '2028-03-01 00:00:00', OTHER: '2028-02-29 24:00:00' },
  ];
  db.exec(
    'CREATE TABLE events(ID INTEGER,STAMP TEXT,OTHER TEXT); CREATE TABLE lookup(OWNER INTEGER,STAMP TEXT); CREATE TABLE xtea_table_bindings(document TEXT,table_id TEXT,physical TEXT,definition TEXT)',
  );
  for (const row of rows)
    db.prepare('INSERT INTO events VALUES(?,?,?)').run(row.ID, row.STAMP, row.OTHER);
  for (const [owner, value] of [
    [1, t + '.10'],
    [1, t + '.1'],
    [2, t + '.0'],
    [2, t],
    [3, null],
    [3, null],
    [4, t + '.1'],
    [5, t + '.1'],
    [6, '2028-02-29 24:00:00'],
  ] as const)
    db.prepare('INSERT INTO lookup VALUES(?,?)').run(owner, value);
  for (const owner of [table, lookup])
    db.prepare('INSERT INTO xtea_table_bindings VALUES(?,?,?,?)').run(
      document.id,
      owner.id,
      owner.id.toLowerCase(),
      '{}',
    );
  const cases: [string, number[]][] = [
    [`STAMP = '${t}.10'`, [1]],
    [`STAMP <> '${t}.10'`, [2, 4, 5, 6]],
    [`STAMP = '${t}.0'`, [2]],
    ['STAMP = OTHER', [1, 2]],
    ['STAMP <> OTHER', [4, 6]],
    ['STAMP > OTHER', [4, 6]],
    ['STAMP < OTHER', []],
    [`STAMP > '${t}.10'`, [4, 6]],
    [`STAMP < '${t}.10'`, [2, 5]],
    [`STAMP BETWEEN '${t}.10' AND '${t}.100000001'`, [1, 4]],
    [`STAMP IN ('${t}.10','${t}.0',NULL)`, [1, 2]],
    [`STAMP NOT IN ('${t}.10',NULL)`, []],
    ['STAMP = NULL', []],
    ['STAMP IS NULL', [3]],
    ['STAMP IN (SELECT STAMP FROM LOOKUP)', [1, 2]],
    ['STAMP NOT IN (SELECT STAMP FROM LOOKUP)', []],
    ['STAMP NOT IN (SELECT STAMP FROM LOOKUP WHERE STAMP IS NOT NULL)', [4, 5, 6]],
    ['STAMP IN (SELECT STAMP FROM LOOKUP l WHERE l.OWNER = EVENTS.ID)', [1, 2]],
    ['STAMP = (SELECT DISTINCT STAMP FROM LOOKUP l WHERE l.OWNER = EVENTS.ID)', [1, 2]],
    ['STAMP = (SELECT STAMP FROM LOOKUP l WHERE l.OWNER = EVENTS.ID AND l.OWNER > 3)', []],
    ['STAMP <> (SELECT STAMP FROM LOOKUP l WHERE l.OWNER = EVENTS.ID AND l.OWNER > 3)', [4, 5, 6]],
    ['EXISTS (SELECT 1 FROM LOOKUP l WHERE l.OWNER=EVENTS.ID AND l.STAMP=EVENTS.STAMP)', [1, 2]],
  ];
  try {
    for (const [text, ids] of cases) {
      const predicate = compileFixedWhere(db, table, text, 'r', undefined, document);
      expect(
        db
          .prepare('SELECT r.* FROM events r WHERE ' + predicate.sql + ' ORDER BY r.ID')
          .all(...predicate.params),
        text,
      ).toEqual(rows.filter((row) => ids.includes(row.ID)));
    }
    const error = compileFixedWhere(
      db,
      table,
      'STAMP = (SELECT DISTINCT STAMP FROM LOOKUP WHERE OWNER IN (1,2))',
      'r',
      undefined,
      document,
    );
    expect(() =>
      db.prepare('SELECT * FROM events r WHERE ' + error.sql).all(...error.params),
    ).toThrow('異なる値');
    expect(db.prepare('SELECT * FROM events ORDER BY ID').all()).toEqual(rows);
  } finally {
    db.close();
  }
});

test.each(['XTEA_SQ_1', 'xTeA_sQ_1'])(
  'RV-S30-1106B-03 execution and reference diagnostic replay reserve ASCII-equivalent outer alias %s',
  (alias) => {
    const { db, table, document, lookup } = subqueryFixture();
    try {
      db.exec('ALTER TABLE lookup ADD COLUMN ID INTEGER; UPDATE lookup SET ID=OWNER');
      lookup.fields.push({ ...newField('ID', 'ID'), type: 'INTEGER', size: 10 });
      db.prepare('UPDATE xtea_table_bindings SET table_id=? WHERE table_id=?').run(alias, table.id);
      table.id = alias;
      const condition = `EXISTS (SELECT 1 FROM LOOKUP l WHERE l.OWNER=${alias}.ID)`;
      const compiled = compileFixedWhere(db, table, condition, alias, undefined, document);
      expect(
        db
          .prepare(
            'SELECT ID,TEXT FROM records AS ' +
              quote(alias) +
              ' WHERE ' +
              compiled.sql +
              ' ORDER BY ID',
          )
          .all(...compiled.params),
      ).toEqual([
        { ID: 1, TEXT: 'Alpha%_*?[x]' },
        { ID: 2, TEXT: 'alpha' },
        { ID: 3, TEXT: "x' OR ID > 0 --" },
      ]);
      const parent = newTable('REQUEST', 'Request');
      parent.fields = [{ ...newField('REF', 'Reference'), type: 'INTEGER', size: 10 }];
      parent.references = [
        {
          id: 'ref',
          target: table.id,
          alias: 'ref',
          fields: ['REF'],
          targetFields: ['ID'],
          displayFields: ['TEXT'],
          enforce: false,
          attributes: { FixedWhere: condition },
        },
      ];
      document.tables.push(parent);
      for (const [id, expected] of [
        [2, [{ ID: 2, TEXT: 'alpha' }]],
        [4, []],
      ] as const) {
        const sql = evaluatorDiagnostic(db, document, parent, {
          kind: 'reference',
          index: 0,
          values: { 'REQUEST.REF': String(id) },
        });
        expect(db.prepare(sql).all()).toEqual(expected);
      }
    } finally {
      db.close();
    }
  },
);

// Derby grammar: sqlgrammar.jj:6753–6765,8731–8825. Expected SQL three-valued
// results are specified independently of SQLite (NULL never equals a value;
// IN with an unmatched NULL is UNKNOWN, scalar empty = NULL, >1 row = error).
function subqueryFixture() {
  const f = expressionFixture();
  const lookup = newTable('LOOKUP', 'Lookup');
  lookup.fields = [
    { ...newField('K', 'Key'), type: 'INTEGER', size: 10 },
    { ...newField('OWNER', 'Owner'), type: 'INTEGER', size: 10 },
    { ...newField('LABEL', 'Label'), type: 'CHAR', size: 7 },
    { ...newField('N', 'Number'), type: 'DECIMAL', size: 22, scale: 3 },
  ];
  f.document.tables.push(lookup);
  f.db.exec(`CREATE TABLE lookup(K INTEGER, OWNER INTEGER, LABEL TEXT, N TEXT);
    INSERT INTO lookup VALUES(1,1,'T      ','-999999999999999999.120'),(3,2,'F      ','0.000'),(NULL,3,NULL,'999999999999999999.120');
    CREATE TABLE xtea_table_bindings(document TEXT, table_id TEXT, physical TEXT, definition TEXT);`);
  for (const [id, physical] of [
    [f.table.id, 'records'],
    [lookup.id, 'lookup'],
  ])
    f.db
      .prepare('INSERT INTO xtea_table_bindings VALUES(?,?,?,?)')
      .run(f.document.id, id!, physical!, '{}');
  const run = (text: string) => {
    const compiled = compileFixedWhere(f.db, f.table, text, 'r', undefined, f.document);
    return f.db
      .prepare('SELECT r.* FROM records r WHERE ' + compiled.sql + ' ORDER BY r.ID')
      .all(...compiled.params);
  };
  return { ...f, run, lookup };
}

test('project IN/NOT IN, EXISTS/NOT EXISTS and correlated aliases preserve every returned row/value including NULL', () => {
  const { db, run } = subqueryFixture();
  try {
    const rows = [
      {
        ID: 1,
        FLAG: 'T  ',
        TEXT: 'Alpha%_*?[x]',
        DAY: null,
        AMOUNT: '-999999999999999999.12',
        OTHER: '0.000',
        ENABLED: 'true',
      },
      {
        ID: 2,
        FLAG: '   ',
        TEXT: 'alpha',
        DAY: '2028-02-29',
        AMOUNT: '-0.00',
        OTHER: '0.000',
        ENABLED: 'false',
      },
      {
        ID: 3,
        FLAG: 'F  ',
        TEXT: "x' OR ID > 0 --",
        DAY: '2028-03-01',
        AMOUNT: '999999999999999999.12',
        OTHER: '1.000',
        ENABLED: 'true',
      },
      {
        ID: 4,
        FLAG: null,
        TEXT: null,
        DAY: null,
        AMOUNT: '999999999999999999.13',
        OTHER: '2.000',
        ENABLED: null,
      },
    ];
    expect(run('ID IN (SELECT K FROM LOOKUP)')).toEqual([rows[0], rows[2]]);
    expect(run('ID NOT IN (SELECT K FROM LOOKUP)')).toEqual([]);
    expect(run('ID NOT IN (SELECT K FROM LOOKUP WHERE K IS NOT NULL)')).toEqual([rows[1], rows[3]]);
    expect(run('EXISTS (SELECT 1 FROM LOOKUP AS l WHERE l.K = RECORDS.ID)')).toEqual([
      rows[0],
      rows[2],
    ]);
    expect(run('NOT EXISTS (SELECT * FROM LOOKUP l WHERE l.K = RECORDS.ID)')).toEqual([
      rows[1],
      rows[3],
    ]);
    expect(run('ID IN (SELECT K FROM LOOKUP l WHERE l.OWNER = RECORDS.ID)')).toEqual([rows[0]]);
    expect(run('EXISTS (SELECT K FROM LOOKUP l WHERE l.K = ID)')).toEqual([rows[0], rows[2]]);
    expect(
      run(
        'ID = (SELECT (SELECT K FROM LOOKUP inner_l WHERE inner_l.OWNER = 1) FROM LOOKUP outer_l WHERE outer_l.OWNER = 1)',
      ),
    ).toEqual([rows[0]]);
    expect(run('ID = (SELECT OWNER FROM LOOKUP l WHERE l.K = RECORDS.ID)')).toEqual([rows[0]]);
    expect(run('ID = (SELECT RECORDS.ID FROM LOOKUP l WHERE l.K = 1)')).toEqual(rows);
    expect(() => run('ID = (SELECT RECORDS.ID FROM LOOKUP)')).toThrow('複数行');
    expect(run('ID = (SELECT K FROM LOOKUP l WHERE l.OWNER = 3)')).toEqual([]);
    expect(run('ID = (SELECT K FROM LOOKUP l WHERE l.OWNER = 99)')).toEqual([]);
    expect(run('NOT (ID = (SELECT K FROM LOOKUP l WHERE l.OWNER = 99))')).toEqual([]);
    expect(
      run(
        'EXISTS (SELECT 1 FROM LOOKUP l WHERE EXISTS (SELECT 1 FROM LOOKUP inner_scope WHERE inner_scope.OWNER = RECORDS.ID AND inner_scope.K = l.K))',
      ),
    ).toEqual([rows[0], rows[1]]);
    // Numeric scales compare exactly; CHAR operands have different declared widths.
    expect(run('AMOUNT IN (SELECT N FROM LOOKUP)')).toEqual([rows[0], rows[1], rows[2]]);
    expect(run('FLAG IN (SELECT LABEL FROM LOOKUP)')).toEqual([rows[0], rows[2]]);
    expect(run('AMOUNT = (SELECT N FROM LOOKUP l WHERE l.OWNER = RECORDS.ID)')).toEqual([
      rows[0],
      rows[1],
      rows[2],
    ]);
    expect(() => run('ID = (SELECT K FROM LOOKUP)')).toThrow('複数行');
    expect(run('ID = 2 OR EXISTS (SELECT 1 FROM LOOKUP l WHERE l.K = RECORDS.ID)')).toEqual([
      rows[0],
      rows[1],
      rows[2],
    ]);
  } finally {
    db.close();
  }
});

test('typed Boolean projections preserve IN/scalar/empty/DISTINCT/correlation and every returned value without guessing types', () => {
  const { db, run } = subqueryFixture();
  try {
    const rows = [
      {
        ID: 1,
        FLAG: 'T  ',
        TEXT: 'Alpha%_*?[x]',
        DAY: null,
        AMOUNT: '-999999999999999999.12',
        OTHER: '0.000',
        ENABLED: 'true',
      },
      {
        ID: 2,
        FLAG: '   ',
        TEXT: 'alpha',
        DAY: '2028-02-29',
        AMOUNT: '-0.00',
        OTHER: '0.000',
        ENABLED: 'false',
      },
      {
        ID: 3,
        FLAG: 'F  ',
        TEXT: "x' OR ID > 0 --",
        DAY: '2028-03-01',
        AMOUNT: '999999999999999999.12',
        OTHER: '1.000',
        ENABLED: 'true',
      },
      {
        ID: 4,
        FLAG: null,
        TEXT: null,
        DAY: null,
        AMOUNT: '999999999999999999.13',
        OTHER: '2.000',
        ENABLED: null,
      },
    ];
    const cases: [string, number[]][] = [
      ['ENABLED IN (SELECT TRUE FROM LOOKUP)', [1, 3]],
      ['ENABLED NOT IN (SELECT TRUE FROM LOOKUP)', [2]],
      ['ENABLED IN (SELECT FALSE FROM LOOKUP)', [2]],
      ['ENABLED NOT IN (SELECT FALSE FROM LOOKUP)', [1, 3]],
      ['ENABLED = (SELECT TRUE FROM LOOKUP WHERE OWNER=1)', [1, 3]],
      ['ENABLED = (SELECT FALSE FROM LOOKUP WHERE OWNER=1)', [2]],
      ['ENABLED = (SELECT TRUE FROM LOOKUP WHERE OWNER=99)', []],
      ['ENABLED IN (SELECT TRUE FROM LOOKUP WHERE OWNER=99)', []],
      ['ENABLED NOT IN (SELECT TRUE FROM LOOKUP WHERE OWNER=99)', [1, 2, 3, 4]],
      ['ENABLED = (SELECT DISTINCT TRUE FROM LOOKUP)', [1, 3]],
      ['ENABLED = (SELECT DISTINCT FALSE FROM LOOKUP)', [2]],
      ['ENABLED = (SELECT TRUE FROM LOOKUP l WHERE l.OWNER=RECORDS.ID)', [1, 3]],
      [
        'ENABLED = (SELECT (SELECT FALSE FROM LOOKUP b WHERE b.OWNER=1) FROM LOOKUP a WHERE a.OWNER=1)',
        [2],
      ],
      ['NOT (ENABLED IN (SELECT TRUE FROM LOOKUP))', [2]],
    ];
    for (const [text, ids] of cases)
      expect(run(text), text).toEqual(rows.filter((row) => ids.includes(row.ID)));
    expect(() => run('ENABLED = (SELECT TRUE FROM LOOKUP)')).toThrow('複数行');
    expect(() => run('ID = (SELECT TRUE FROM LOOKUP WHERE OWNER=1)')).toThrow('BOOLEAN');
    expect(() => run("ENABLED = (SELECT 'true' FROM LOOKUP WHERE OWNER=1)")).toThrow('型付きSQL');
    expect(db.prepare('SELECT * FROM records ORDER BY ID').all()).toEqual(rows);
  } finally {
    db.close();
  }
});

test('Derby DISTINCT scalar subqueries check one unique typed value, including padded VARCHAR, NULL and exact numeric equality', () => {
  const { db, table, document, lookup, run } = subqueryFixture();
  try {
    lookup.fields.find((field) => field.id === 'LABEL')!.type = 'VARCHAR';
    db.exec("INSERT INTO lookup VALUES(1,4,'T ', '-999999999999999999.120'),(NULL,5,NULL,'0.000')");
    expect(run('ID IN (SELECT DISTINCT K FROM LOOKUP)').map((row) => row.ID)).toEqual([1, 3]);
    expect(run('ID IN (SELECT ALL K FROM LOOKUP)').map((row) => row.ID)).toEqual([1, 3]);
    expect(
      run('FLAG = (SELECT DISTINCT LABEL FROM LOOKUP l WHERE l.K = 1)').map((row) => row.ID),
    ).toEqual([1]);
    expect(
      run('ID = (SELECT DISTINCT K FROM LOOKUP l WHERE l.K = 1)').map((row) => row.ID),
    ).toEqual([1]);
    expect(
      run('AMOUNT = (SELECT DISTINCT N FROM LOOKUP l WHERE l.K = 1)').map((row) => row.ID),
    ).toEqual([1]);
    expect(run('ID = (SELECT DISTINCT K FROM LOOKUP l WHERE l.K IS NULL)')).toEqual([]);
    expect(run('ID = (SELECT DISTINCT K FROM LOOKUP l WHERE l.OWNER = 99)')).toEqual([]);
    expect(() => run('ID = (SELECT K FROM LOOKUP l WHERE l.K IS NULL)')).toThrow('複数行');
    expect(() => run('ID = (SELECT DISTINCT K FROM LOOKUP)')).toThrow('異なる値');
    expect(() => run('FLAG = (SELECT LABEL FROM LOOKUP l WHERE l.K = 1)')).toThrow('複数行');
    expect(run('EXISTS (SELECT DISTINCT LABEL FROM LOOKUP)').map((row) => row.ID)).toEqual([
      1, 2, 3, 4,
    ]);
    expect(db.prepare('SELECT LABEL FROM lookup WHERE OWNER=4').get()!.LABEL).toBe('T ');
    // The actual returned first value, not a numeric/JSON/space-normalized substitute.
    const selected = compileFixedWhere(
      db,
      table,
      'ID = (SELECT DISTINCT K FROM LOOKUP l WHERE l.K = 1)',
      'r',
      undefined,
      document,
    );
    expect(selected.params).toEqual([1n]);
  } finally {
    db.close();
  }
});

test.each(['BIGINT', 'DECIMAL'])(
  'RV-S30-1106B-06 scalar DISTINCT preserves %s uniqueness before DOUBLE comparison conversion',
  (type) => {
    const db = new DatabaseSync(':memory:');
    const table = newTable('T', 'Outer');
    table.fields = [
      { ...newField('ID', 'ID'), type: 'INTEGER', size: 10 },
      { ...newField('APPROX', 'Approximate'), type: 'DOUBLE', size: 15 },
    ];
    const lookup = newTable('LOOKUP', 'Projection');
    lookup.fields = [
      { ...newField('OWNER', 'Owner'), type: 'INTEGER', size: 10 },
      {
        ...newField('EXACT', 'Exact'),
        type,
        size: type === 'BIGINT' ? 19 : 31,
        scale: type === 'BIGINT' ? 0 : 3,
      },
    ];
    const document = { ...newDocument('runtime', 'Distinct', 'Distinct'), tables: [table, lookup] };
    const projected =
      type === 'BIGINT'
        ? [9007199254740992n, 9007199254740993n]
        : ['9007199254740992.000', '9007199254740992.001'];
    const rows = [
      { ID: 1, APPROX: 9007199254740992 },
      { ID: 2, APPROX: 0 },
      { ID: 3, APPROX: null },
    ];
    db.exec(
      'CREATE TABLE t(ID INTEGER,APPROX REAL); CREATE TABLE lookup(OWNER INTEGER,EXACT ' +
        (type === 'BIGINT' ? 'INTEGER' : 'TEXT') +
        '); CREATE TABLE xtea_table_bindings(document TEXT,table_id TEXT,physical TEXT,definition TEXT)',
    );
    for (const row of rows) db.prepare('INSERT INTO t VALUES(?,?)').run(row.ID, row.APPROX);
    const insert = db.prepare('INSERT INTO lookup VALUES(?,?)');
    insert.run(1, projected[0]!);
    insert.run(1, projected[1]!);
    insert.run(2, projected[1]!);
    insert.run(2, type === 'BIGINT' ? projected[1]! : '9007199254740992.0010');
    insert.run(3, null);
    insert.run(3, null);
    insert.run(5, projected[1]!);
    insert.run(6, projected[0]!);
    insert.run(6, null);
    for (const owner of [table, lookup])
      db.prepare('INSERT INTO xtea_table_bindings VALUES(?,?,?,?)').run(
        document.id,
        owner.id,
        owner.id.toLowerCase(),
        '{}',
      );
    const run = (text: string) => {
      const query = compileFixedWhere(db, table, text, 'r', undefined, document);
      return db
        .prepare('SELECT r.* FROM t r WHERE ' + query.sql + ' ORDER BY r.ID')
        .all(...query.params);
    };
    try {
      // Both values coerce to the same DOUBLE, but are distinct in their own type.
      expect(() => run('APPROX = (SELECT DISTINCT EXACT FROM LOOKUP WHERE OWNER=1)')).toThrow(
        '異なる値',
      );
      expect(() =>
        run('APPROX = (SELECT DISTINCT EXACT FROM LOOKUP p WHERE p.OWNER=T.ID)'),
      ).toThrow('異なる値');
      expect(() =>
        run(
          'APPROX = (SELECT (SELECT DISTINCT EXACT FROM LOOKUP WHERE OWNER=1) FROM T p WHERE p.ID=2)',
        ),
      ).toThrow('異なる値');
      expect(() => run('APPROX = (SELECT DISTINCT EXACT FROM LOOKUP WHERE OWNER=6)')).toThrow(
        '異なる値',
      );
      // Duplicates are scalar; comparison subsequently converts to DOUBLE. The
      // first exact carrier is kept, including BIGINT beyond Number's safe range.
      expect(run('APPROX = (SELECT DISTINCT EXACT FROM LOOKUP WHERE OWNER=2)')).toEqual([rows[0]]);
      expect(run('APPROX = (SELECT DISTINCT EXACT FROM LOOKUP WHERE OWNER=5)')).toEqual([rows[0]]);
      expect(
        run(
          'APPROX = (SELECT (SELECT DISTINCT EXACT FROM LOOKUP WHERE OWNER=2) FROM T p WHERE p.ID=2)',
        ),
      ).toEqual([rows[0]]);
      expect(run('APPROX = (SELECT DISTINCT EXACT FROM LOOKUP WHERE OWNER=3)')).toEqual([]);
      expect(run('APPROX = (SELECT DISTINCT EXACT FROM LOOKUP WHERE OWNER=4)')).toEqual([]);
      expect(db.prepare('SELECT * FROM t ORDER BY ID').all()).toEqual(rows);
      const saved = db.prepare('SELECT EXACT FROM lookup WHERE OWNER=1');
      saved.setReadBigInts(true);
      expect(saved.all().map((row) => row.EXACT)).toEqual(projected);
    } finally {
      db.close();
    }
  },
);

test('subqueries bind values/attributes once, resolve lexical shadowing and refuse unknown/project-external references', () => {
  const { db, table, document, run, session } = subqueryFixture();
  try {
    session.attributes.Minimum = '1';
    expect(
      run('ID IN (SELECT K FROM LOOKUP l WHERE l.OWNER = SESSION_ATTRIBUTE:Minimum)').map(
        (row) => row.ID,
      ),
    ).toEqual([1]);
    const text =
      "EXISTS (SELECT 1 FROM RECORDS inner_row WHERE inner_row.TEXT = 'x'' OR ID > 0 --' AND inner_row.ID = RECORDS.ID)";
    const compiled = compileFixedWhere(db, table, text, 'r', undefined, document);
    expect(compiled.sql).not.toContain("x' OR");
    expect(compiled.params).toEqual(['1', "x' OR ID > 0 --"]);
    expect(run(text).map((row) => row.ID)).toEqual([3]);
    const collision = compileFixedWhere(
      db,
      table,
      'ID IN (SELECT K FROM LOOKUP l WHERE l.OWNER = RECORDS.ID)',
      'xtea_sq_1',
      undefined,
      document,
    );
    expect(
      db
        .prepare('SELECT ID FROM records AS xtea_sq_1 WHERE ' + collision.sql)
        .all(...collision.params),
    ).toEqual([{ ID: 1 }]);
    // An inner SQL alias masks the outer table name, as in Derby's binder.
    expect(
      run('EXISTS (SELECT 1 FROM LOOKUP RECORDS WHERE RECORDS.K = RECORDS.OWNER)').map(
        (row) => row.ID,
      ),
    ).toEqual([1, 2, 3, 4]);
    for (const invalid of [
      'ID IN (SELECT K FROM outside_project)',
      'ID IN (SELECT CAST(1 AS XML) FROM LOOKUP)',
      "ID = (SELECT '1' FROM LOOKUP)",
      'TEXT = (SELECT 1 FROM LOOKUP)',
      'ID IN (SELECT K FROM main.LOOKUP)',
      'ID IN (SELECT physical FROM xtea_table_bindings)',
      'ID IN (SELECT K FROM LOOKUP l WHERE missing.K = 1)',
      'ID IN (SELECT K, OWNER FROM LOOKUP)',
      'ID IN (SELECT K FROM LOOKUP UNION SELECT ID FROM RECORDS)',
      'ID IN (SELECT K FROM LOOKUP ORDER BY K)',
      'ID IN (SELECT * FROM LOOKUP)',
      'ID IN (SELECT K FROM LOOKUP, RECORDS)',
      'ID IN (SELECT K FROM LOOKUP); DELETE FROM RECORDS',
    ])
      expect(
        () => compileFixedWhere(db, table, invalid, 'r', undefined, document),
        invalid,
      ).toThrow('固定検索条件');
    expect(db.prepare('SELECT count(*) n FROM records').get()!.n).toBe(4);
  } finally {
    db.close();
  }
});

test('publication inspects project subquery scopes and nested dynamic attributes without a session, binding or business query', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const table = newTable('PrimaryRows', 'Primary');
    table.fields = [{ ...newField('ID', 'ID'), type: 'INTEGER' }];
    const target = newTable('Targets', 'Targets');
    target.fields = [{ ...newField('K', 'K'), type: 'INTEGER' }];
    const document = {
      ...newDocument('runtime', 'Inspection', 'Inspection'),
      tables: [table, target],
    };
    const ref = {
      id: 'ref',
      target: table.id,
      alias: 'ref',
      fields: ['ID'],
      targetFields: ['ID'],
      displayFields: [],
      enforce: false,
      attributes: {
        FixedWhere: 'ID IN (SELECT K FROM Targets t WHERE t.K >= SESSION_ATTRIBUTE:Minimum)',
      },
    };
    expect(inspectReferencePredicate(db, table, ref, document)).toEqual({ dynamic: true });
    ref.attributes.FixedWhere = 'ID IN (SELECT K FROM Targets t WHERE t.K >= 1)';
    expect(inspectReferencePredicate(db, table, ref, document)).toEqual({ dynamic: false });
    ref.attributes.FixedWhere = 'ID IN (SELECT K FROM OtherProject)';
    expect(() => inspectReferencePredicate(db, table, ref, document)).toThrow('定義内');
    expect(db.prepare('SELECT count(*) n FROM sqlite_schema').get()!.n).toBe(0);
  } finally {
    db.close();
  }
});

test('Derby character comparison pads variable/fixed fields and orders UTF-16 without changing stored values', () => {
  const { db, table, run } = expressionFixture();
  try {
    table.fields.push({ ...newField('SHORT', 'Short'), type: 'CHAR', size: 1 });
    db.exec(
      "ALTER TABLE records ADD COLUMN SHORT TEXT; UPDATE records SET SHORT='T', TEXT='T' WHERE ID=1; UPDATE records SET TEXT='T ' WHERE ID=2; UPDATE records SET TEXT='😀' WHERE ID=3; UPDATE records SET TEXT='\uE000' WHERE ID=4;",
    );
    expect(run('FLAG = SHORT')).toEqual([1]);
    expect(run("TEXT = 'T'")).toEqual([1, 2]);
    // Java UTF-16 high surrogate D83D sorts before BMP E000; SQLite UTF-8 does not.
    expect(run("TEXT < '\uE000'")).toEqual([1, 2, 3]);
    expect(db.prepare('SELECT TEXT FROM records WHERE ID=2').get()!.TEXT).toBe('T ');
    table.fields.find((field) => field.id === 'SHORT')!.size = 10;
    db.prepare('UPDATE records SET TEXT=?, SHORT=? WHERE ID=1').run('a', 'a  \u0001');
    db.prepare('UPDATE records SET TEXT=?, SHORT=? WHERE ID=2').run('a  \u0001', 'a');
    expect(run('TEXT > SHORT')).toEqual([1]);
    expect(run('TEXT < SHORT')).toEqual([2]);
  } finally {
    db.close();
  }
});

function setup(prefix = 'SCOPE', count = 60) {
  const root = mkdtempSync(join(tmpdir(), 'xtea-fixed-'));
  const store = new ProjectStore(root);
  const id = store.create({ name: prefix }).id;
  const definition = headerDetailFixture(prefix);
  const document = definition.documents[0]!;
  const table = document.tables[1]!;
  const list = newFunction(prefix + '_FILTERED', table, 'XF100');
  list.attributes = { FixedWhere: "OWNER = 'A' AND SEQ >= 10", OrderBy: 'SEQ(A)' };
  const edit = newFunction(prefix + '_FILTERED_EDIT', table, 'XF200');
  edit.attributes.FixedWhere = "OWNER = 'A' AND SEQ >= 10";
  document.functions.push(list, edit);
  document.functions[1]!.attributes.FixedWhere = "CODE = 'A'";
  document.functions[1]!.details[0]!.attributes.FixedWhere = "SEQ >= 10 OR OWNER = 'B'";
  document.functions[5]!.attributes.HeaderFixedWhere = "CODE = 'A'";
  document.functions[5]!.details[0]!.attributes.FixedWhere = "SEQ >= 10 AND LABEL <> 'closed'";
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, prefix);
  for (const code of ['A', 'B'])
    store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: code, TITLE: code + '計画' },
    });
  const db = openDatabase(join(root, id, 'data.sqlite3'));
  const insert = db.prepare(
    'INSERT INTO ' +
      quote(physicalTable(db, prefix, table.id)) +
      ' (YEAR,OWNER,SEQ,LABEL,COST) VALUES (?,?,?,?,?)',
  );
  transaction(db, () => {
    for (const code of ['A', 'B'])
      for (let seq = 1; seq <= count; seq++)
        insert.run(2026, code.padEnd(8), seq, '行' + seq, '12.34');
  });
  db.close();
  return { store, id, root, definition };
}

test.each([false, true])(
  'authored/imported (%s) subquery definitions share save/reload/apply/header/detail/reference and direct-key isolation',
  (native) => {
    const prefix = native ? 'NATIVE_SUBQUERY' : 'AUTHORED_SUBQUERY';
    const root = mkdtempSync(join(tmpdir(), 'xtea-fixed-project-'));
    const store = new ProjectStore(root),
      id = store.create({ name: prefix }).id;
    let definition = headerDetailFixture(prefix);
    // Native XML has no Web-only enforced-reference flag; use its native non-enforced contract.
    definition.documents[0]!.tables[1]!.references[0]!.enforce = false;
    if (native) {
      definition.documents[0]!.groups = [{ id: 'scope', name: 'Scope' }];
      for (const table of definition.documents[0]!.tables) table.group = 'scope';
      for (const fn of definition.documents[0]!.functions) {
        fn.group = 'scope';
        // This storage fixture exercises reads, not native numbered button metadata.
        fn.buttons = [];
        for (const detail of fn.details) detail.buttons = [];
      }
      const { bundle, sources } = importLegacyFiles({
        name: prefix,
        files: [
          {
            name: prefix + '.xeaf',
            base64: Buffer.from(exportLegacyDocumentXml(definition.documents[0]!)).toString(
              'base64',
            ),
          },
        ],
      });
      definition = applicationFromLegacy(
        bundle,
        Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
      );
    }
    const document = definition.documents[0]!;
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, document.id);
    for (const code of ['A', 'B']) {
      store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
        definitionRevision: 1,
        values: { TENANT: '2026', CODE: code, TITLE: code + '計画' },
      });
      for (const seq of ['1', '2'])
        store.writeApplicationRecord(id, prefix + '_TASK_EDIT', 'create', {
          definitionRevision: 1,
          values: { YEAR: '2026', OWNER: code, SEQ: seq, LABEL: code + seq },
        });
    }
    const headerWhere = `CODE IN (SELECT CODE FROM ${prefix}_PROJECT p WHERE p.TITLE = 'A計画')`;
    const detailWhere = `SEQ = (SELECT SEQ FROM ${prefix}_TASK d WHERE d.OWNER = ${prefix}_TASK.OWNER AND d.SEQ = 2)`;
    const inquiry = document.functions.find((fn) => fn.id === prefix + '_INQUIRY')!;
    inquiry.attributes.FixedWhere = headerWhere;
    inquiry.details[0]!.attributes.FixedWhere = detailWhere;
    const batch = document.functions.find((fn) => fn.id === prefix + '_BATCH')!;
    batch.attributes.HeaderFixedWhere = headerWhere;
    batch.details[0]!.attributes.FixedWhere = detailWhere;
    document.tables[1]!.references[0]!.attributes.FixedWhere = `EXISTS (SELECT 1 FROM ${prefix}_PROJECT p WHERE p.CODE = ${prefix}_PROJECT.CODE)`;
    store.saveApplication(id, 1, definition);
    const loaded = new ProjectStore(root).application(id);
    expect(
      loaded.definition.documents[0]!.functions.find((fn) => fn.id === inquiry.id)!.details[0]!
        .attributes.FixedWhere,
    ).toBe(detailWhere);
    store.applyApplication(id, 2, document.id);
    const key = { TENANT: '2026', CODE: 'A' };
    expect(store.applicationList(id, inquiry.id, {}).records.map((row) => row.key)).toEqual([key]);
    const detail = store.applicationDetail(id, inquiry.id, inquiry.details[0]!.id, key, {});
    expect(detail.records.map((row) => row.values[prefix + '_TASK.LABEL'])).toEqual(['A2']);
    expect(detail.records[0]!.values['project.TITLE']).toBe('A計画');
    expect(() => store.applicationRecord(id, inquiry.id, { ...key, CODE: 'B' })).toThrow(
      '見つかりません',
    );
    expect(store.applicationAggregate(id, batch.id, key).rows.map((row) => row.key.SEQ)).toEqual([
      '2',
    ]);
    expect(() => store.applicationAggregate(id, batch.id, { ...key, CODE: 'B' })).toThrow(
      '見つかりません',
    );
    // An identically named table in another project cannot supply this project's subquery.
    const other = store.create({ name: prefix + ' other' }).id;
    store.saveApplication(other, 0, headerDetailFixture(prefix));
    store.applyApplication(other, 1, prefix);
    store.writeApplicationRecord(other, prefix + '_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: 'B', TITLE: 'A計画' },
    });
    expect(store.applicationList(id, inquiry.id, {}).records.map((row) => row.key)).toEqual([key]);
  },
);

test('fixed predicates precede totals and pagination and cannot be bypassed by search, parent OR, or direct record keys', () => {
  const { store, id } = setup('RENAMED');
  const first = store.applicationList(id, 'RENAMED_FILTERED', { readAll: true });
  expect(first.total).toBe(51);
  expect(first.records).toHaveLength(50);
  expect(first.records[0]!.key.SEQ).toBe('10');
  expect(
    store.applicationList(id, 'RENAMED_FILTERED', { offset: 50 }).records.map((row) => row.key.SEQ),
  ).toEqual(['60']);
  expect(
    store
      .applicationList(id, 'RENAMED_FILTERED', { search: '行1' })
      .records.every((row) => Number(row.key.SEQ) >= 10 && row.key.OWNER === 'A'),
  ).toBe(true);
  expect(store.applicationList(id, 'RENAMED_FILTERED', { search: "' OR 1=1 --" }).total).toBe(0);
  const key = { TENANT: '2026', CODE: 'A' };
  const detail = store.applicationDetail(id, 'RENAMED_INQUIRY', 'tasks', key, {});
  expect(detail.total).toBe(51);
  expect(detail.records.every((row) => row.key.OWNER === 'A')).toBe(true);
  expect(store.applicationList(id, 'RENAMED_INQUIRY', {}).total).toBe(1);
  expect(() => store.applicationRecord(id, 'RENAMED_INQUIRY', { ...key, CODE: 'B' })).toThrow(
    '見つかりません',
  );
  expect(() =>
    store.applicationDetail(id, 'RENAMED_INQUIRY', 'tasks', { ...key, CODE: 'B' }, {}),
  ).toThrow('見つかりません');
  expect(() =>
    store.applicationRecord(id, 'RENAMED_FILTERED_EDIT', { YEAR: '2026', OWNER: 'B', SEQ: '10' }),
  ).toThrow('見つかりません');
});

test('updates/deletes enforce the stored record scope; a valid update may leave the read condition', () => {
  const { store, id, definition } = setup('SCOPE', 12);
  const hidden = store.applicationRecord(id, 'SCOPE_TASK_EDIT', {
    YEAR: '2026',
    OWNER: 'B',
    SEQ: '10',
  });
  for (const operation of ['update', 'delete'] as const)
    expect(() =>
      store.writeApplicationRecord(id, 'SCOPE_FILTERED_EDIT', operation, {
        definitionRevision: 1,
        key: hidden.key,
        revision: hidden.revision,
        values: {},
      }),
    ).toThrow('見つかりません');
  expect(store.applicationRecord(id, 'SCOPE_TASK_EDIT', hidden.key).revision).toBe(hidden.revision);
  definition.documents[0]!.functions.at(-1)!.attributes.FixedWhere += " AND LABEL <> 'closed'";
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, 'SCOPE');
  const visible = store.applicationRecord(id, 'SCOPE_FILTERED_EDIT', { ...hidden.key, OWNER: 'A' });
  store.writeApplicationRecord(id, 'SCOPE_FILTERED_EDIT', 'update', {
    definitionRevision: 2,
    key: visible.key,
    revision: visible.revision,
    values: { LABEL: 'closed' },
  });
  expect(() => store.applicationRecord(id, 'SCOPE_FILTERED_EDIT', visible.key)).toThrow(
    '見つかりません',
  );
  expect(
    store.applicationRecord(id, 'SCOPE_TASK_EDIT', visible.key).values['SCOPE_TASK.LABEL'],
  ).toBe('closed');
});

test('header/detail BR scripts can initialize dynamic fixed conditions before the corresponding SQL read', () => {
  const { store, id, definition } = setup('DYNAMIC', 12);
  const fn = definition.documents[0]!.functions[1]!;
  fn.attributes.FixedWhere = "CODE = 'SESSION_ATTRIBUTE:Owner'";
  fn.scripts.push({
    id: 'owner',
    name: '',
    event: 'BR',
    phase: '',
    attributes: {},
    text: "session.setAttribute('Owner', 'A');",
  });
  fn.details[0]!.attributes.FixedWhere = 'SEQ >= SESSION_ATTRIBUTE:Minimum';
  fn.details[0]!.scripts.push({
    id: 'minimum',
    name: '',
    event: 'BR',
    phase: '',
    attributes: { ReadScope: 'QUERY' },
    text: "session.setAttribute('Minimum', '10');",
  });
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, 'DYNAMIC');
  expect(store.applicationDetail(id, fn.id, 'tasks', { TENANT: '2026', CODE: 'A' }, {}).total).toBe(
    3,
  );
});

test('XF310 header and detail predicates independently bound the atomic edit set and reject hidden row writes', () => {
  const { store, id } = setup('BATCH', 12);
  expect(store.applicationList(id, 'BATCH_BATCH', {}).total).toBe(1);
  expect(() =>
    store.applicationAggregate(id, 'BATCH_BATCH', { TENANT: '2026', CODE: 'B' }),
  ).toThrow('見つかりません');
  const current = store.applicationAggregate(id, 'BATCH_BATCH', { TENANT: '2026', CODE: 'A' });
  expect(current.rows.map((row) => row.key.SEQ)).toEqual(['10', '11', '12']);
  const write: AggregateWrite = {
    definitionRevision: 1,
    key: current.header.key,
    revision: current.revision,
    header: {},
    rows: current.rows.map((row) => ({
      operation: 'update',
      key: row.key,
      revision: row.revision,
      values: { LABEL: 'closed' },
    })),
  };
  const hidden = store.applicationRecord(id, 'BATCH_TASK_EDIT', {
    YEAR: '2026',
    OWNER: 'A',
    SEQ: '1',
  });
  const forged = structuredClone(write);
  forged.header = { TITLE: '拒否される変更' };
  forged.rows.push({ operation: 'delete', key: hidden.key, revision: hidden.revision, values: {} });
  expect(() => store.writeApplicationAggregate(id, 'BATCH_BATCH', forged)).toThrow('属さない');
  expect(store.applicationAggregate(id, 'BATCH_BATCH', current.header.key).revision).toBe(
    current.revision,
  );
  store.writeApplicationAggregate(id, 'BATCH_BATCH', write);
  expect(store.applicationAggregate(id, 'BATCH_BATCH', current.header.key).rows).toHaveLength(0);
  expect(store.applicationRecord(id, 'BATCH_TASK_EDIT', hidden.key).revision).toBe(hidden.revision);
  expect(
    store.applicationRecord(id, 'BATCH_TASK_EDIT', { ...hidden.key, OWNER: 'B', SEQ: '10' }).values[
      'BATCH_TASK.LABEL'
    ],
  ).toBe('行10');
});
