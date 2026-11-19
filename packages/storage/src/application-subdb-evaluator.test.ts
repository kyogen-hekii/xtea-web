import { expect, test } from 'vitest';
import {
  regenerableQueryCases,
  regenerationPayloads,
} from '../../../tests/fixtures/sql-regeneration';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { newDocument, newField, newTable, type ModelTable } from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase, transaction } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { bindSession, newRuntimeSession } from './application-session';
import { evaluateLoginScript } from './application-rules';
import { subDbPath } from './subdb';
import { TableEvaluators } from './application-table-evaluator';
import { compileFixedWhere } from './application-fixed-where';
import { evaluatorReadReplay, executeTableOperator } from './application-table-operator';
import { evaluatorDiagnostic } from './application-evaluator-diagnostic';
import { referenceTable } from './application-reference-table';
import { runBoundedOperatorRead } from './application-operator-isolate';
import { sqlNativeSysfun, type SqlNativeSysfun } from './sql-native-functions';

test('O02/S30 merge catalog math, RNG and raw-byte helpers replay in main and both actual children', async () => {
  const { __sqliteHelperTest: helper } = await import('./sqlite-helper');
  helper.reset();
  const db = openDatabase(':memory:');
  const table = newTable('REPLAY', 'Replay');
  table.fields = [{ ...newField('ID', 'ID'), type: 'INTEGER', size: 10 }];
  db.exec('CREATE TABLE REPLAY(ID INTEGER);INSERT INTO REPLAY VALUES(1),(2)');
  const expected = [{ ID: '1' }, { ID: '2' }];
  const cases: [SqlNativeSysfun, string[]][] = [
    ['ACOS', ['0.5']],
    ['ASIN', ['0.5']],
    ['ATAN', ['2']],
    ['ATAN2', ['1', '-1']],
    ['LOG10', ['100']],
    ['SINH', ['1']],
    ['COSH', ['1']],
    ['TANH', ['1']],
    ['SIN', ['1e300']],
    ['COS', ['1e300']],
    ['TAN', ['1e300']],
    ['COT', ['1']],
    ['RAND', ['0']],
  ];
  const read = (sql: string, params: readonly (string | number | null)[], mode: string) => {
    if (mode === 'main')
      return db
        .prepare(sql)
        .all(...params)
        .map((row) => ({ ID: String(row.ID) }));
    const before = helper.counts().fallbacks;
    if (mode === 'one-shot') helper.fallbackOnce();
    const result = runBoundedOperatorRead(db, sql, [...params]);
    expect(helper.counts().fallbacks).toBe(before + (mode === 'one-shot' ? 1 : 0));
    return result;
  };
  try {
    for (const [name, args] of cases) {
      // The independent source golden tests own math accuracy; this test proves
      // the single catalog implementation/dependencies are linked identically.
      const result = sqlNativeSysfun(name, args)!;
      const query = compileFixedWhere(
        db,
        table,
        'SYSFUN.' +
          name +
          '(' +
          args.map((arg) => (/e/i.test(arg) ? "DOUBLE('" + arg + "')" : arg)).join(',') +
          ')=' +
          result,
        'r',
        { logicalTables: true },
      );
      const sql = 'SELECT ID FROM REPLAY r WHERE ' + query.sql + ' ORDER BY ID';
      for (const mode of ['main', 'persistent', 'one-shot'])
        expect(
          read(sql, query.params as (string | number | null)[], mode),
          mode + ': ' + name,
        ).toEqual(expected);
    }
    const beforeRefusal = helper.counts();
    expect(() =>
      compileFixedWhere(db, table, 'SYSFUN.RANDOM()>=0 AND SYSFUN.RANDOM()<1', 'r', {
        logicalTables: true,
      }),
    ).toThrow('複数volatile呼出し');
    expect(helper.counts()).toEqual(beforeRefusal);
    // Independent statements retain both source-domain bounds without two calls.
    for (const text of [
      'SYSFUN.RANDOM()>=0',
      'SYSFUN.RANDOM()<1',
      'CASE WHEN TRUE THEN SYSFUN.COS(0) ELSE SYSFUN.ASIN(2) END=1',
    ]) {
      const query = compileFixedWhere(db, table, text, 'r', { logicalTables: true });
      for (const mode of ['main', 'persistent', 'one-shot'])
        expect(
          read(
            'SELECT ID FROM REPLAY r WHERE ' + query.sql + ' ORDER BY ID',
            query.params as (string | number | null)[],
            mode,
          ),
        ).toEqual(expected);
    }
    for (const expression of [
      "xtea_sql_binary_length(xtea_sql_binary_concat(X'ff',X'0080'))='3'",
      "xtea_sql_binary_compare(xtea_sql_nullif('binary',X'ff00',X'ff'),X'ff00')=0",
      "xtea_sql_binary_length(xtea_sql_binary_normalize('CHAR FOR BIT DATA',3,xtea_sql_coalesce_receiver(X'ff',X'00',X'01')))='3'",
    ])
      for (const mode of ['main', 'persistent', 'one-shot'])
        expect(
          read('SELECT ID FROM REPLAY WHERE ' + expression + ' ORDER BY ID', [], mode),
          mode + ': ' + expression,
        ).toEqual(expected);
    expect(helper.counts().starts).toBeGreaterThan(0);
    expect(db.prepare('SELECT * FROM REPLAY ORDER BY ID').all()).toEqual([{ ID: 1 }, { ID: 2 }]);
  } finally {
    helper.reset();
    db.close();
  }
});

test('O02/S30 merge cache-sensitive predicates refuse before main/persistent/one-shot SQL while ordinary receivers replay', async () => {
  const { __sqliteHelperTest: helper } = await import('./sqlite-helper');
  helper.reset();
  const db = openDatabase(':memory:');
  const table = newTable('REPLAY', 'Replay');
  table.fields = [{ ...newField('ID', 'ID'), type: 'INTEGER', size: 10 }];
  db.exec('CREATE TABLE REPLAY(ID INTEGER);INSERT INTO REPLAY VALUES(1),(2)');
  const document = newDocument('runtime', 'Replay', 'Replay');
  document.tables = [table];
  const read = (mode: string, text: string) => {
    const query = compileFixedWhere(db, table, text, 'r', { logicalTables: true }, document);
    const sql = 'SELECT ID FROM REPLAY r WHERE ' + query.sql + ' ORDER BY ID';
    if (mode === 'main')
      return db
        .prepare(sql)
        .all(...query.params)
        .map((row) => ({ ID: String(row.ID) }));
    if (mode === 'one-shot') helper.fallbackOnce();
    return runBoundedOperatorRead(db, sql, query.params);
  };
  try {
    for (const mode of ['main', 'persistent', 'one-shot']) {
      const before = helper.counts();
      for (const text of [
        'NULLIF(SYSFUN.RANDOM(),0)>0',
        'COALESCE(2,SYSFUN.RAND(0))=2',
        'SYSFUN.RANDOM() BETWEEN 0 AND 1',
        'ID BETWEEN SYSFUN.RANDOM() AND 3',
        'SYSFUN.RANDOM() IN (0,1)',
        'ID IN (1,SYSFUN.RANDOM())',
        'ID=(SELECT COALESCE(SUM(SYSFUN.RANDOM()),2) FROM REPLAY s)',
        'ID IN (SELECT SYSFUN.RANDOM() FROM REPLAY s)',
      ])
        expect(() => read(mode, text), mode + ': ' + text).toThrow(
          /nondeterministic|NON_DETERMINISTIC_ILLEGAL/,
        );
      expect(() => read(mode, 'COALESCE(CASE ID WHEN ID THEN 2 ELSE 3 END,4)=2')).toThrow(
        'COALESCE/VALUE receiver',
      );
      expect(helper.counts()).toEqual(before);
      for (const text of ['NULLIF(ID,0)=ID', 'COALESCE(2,CASE ID WHEN ID THEN 2 ELSE 3 END)=2'])
        expect(read(mode, text)).toEqual([{ ID: '1' }, { ID: '2' }]);
    }
    expect(db.prepare('SELECT * FROM REPLAY ORDER BY ID').all()).toEqual([{ ID: 1 }, { ID: 2 }]);
  } finally {
    helper.reset();
    db.close();
  }
});

test('O02 regenerating callers refuse cleared selectors and retain harmless reuse in main and both children', async () => {
  const { __sqliteHelperTest: helper } = await import('./sqlite-helper');
  helper.reset();
  const db = openDatabase(':memory:');
  const table = newTable('REGEN', 'Regeneration');
  table.fields = [
    { ...newField('K', 'K'), type: 'INTEGER', size: 10 },
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 10 },
    { ...newField('C', 'C'), type: 'VARCHAR', size: 10 },
  ];
  table.keys = [{ type: 'PK', fields: ['K', 'ID'] }];
  const document = newDocument('runtime', 'Regeneration', 'Regeneration');
  document.tables = [table];
  db.exec(
    "CREATE TABLE REGEN(K INTEGER,ID INTEGER,C TEXT,PRIMARY KEY(K,ID));INSERT INTO REGEN VALUES(1,1,'a'),(2,2,'abc')",
  );
  const read = (mode: string, text: string) => {
    const query = compileFixedWhere(db, table, text, 'r', { logicalTables: true }, document);
    const sql = 'SELECT ID FROM REGEN r WHERE ' + query.sql + ' ORDER BY ID';
    if (mode === 'main')
      return db
        .prepare(sql)
        .all(...query.params)
        .map((row) => ({ ID: String(row.ID) }));
    const before = helper.counts().fallbacks;
    if (mode === 'one-shot') helper.fallbackOnce();
    const rows = runBoundedOperatorRead(db, sql, query.params);
    expect(helper.counts().fallbacks).toBe(before + (mode === 'one-shot' ? 1 : 0));
    return rows;
  };
  const rejected = [
    // RV08: inspect operands independently of NOT parity, including De Morgan,
    // quantified duals and cache/plan-sensitive volatile operands.
    ...[
      ['IN/NOT IN left operand', '(CASE ID WHEN ID THEN 2 ELSE 3 END) IN (0,1)'],
      ['IN/NOT IN left operand', '(CASE ID WHEN ID THEN 2 ELSE 3 END) NOT IN (0,1)'],
      ['BETWEEN/NOT BETWEEN left operand', '(CASE ID WHEN ID THEN 2 ELSE 3 END) BETWEEN 1 AND 3'],
      [
        'BETWEEN/NOT BETWEEN left operand',
        '(CASE ID WHEN ID THEN 2 ELSE 3 END) NOT BETWEEN 1 AND 3',
      ],
      ['COALESCE/VALUE receiver', 'COALESCE(CASE ID WHEN ID THEN 2 ELSE 3 END,4)=2'],
      ['ANY/SOME/ALL', '(CASE ID WHEN ID THEN 2 ELSE 3 END)=ALL(VALUES(2))'],
      ['ANY/SOME/ALL', '(CASE ID WHEN ID THEN 2 ELSE 3 END)=ANY(VALUES(2))'],
      ['ANY/SOME/ALL', '(CASE ID WHEN ID THEN 2 ELSE 3 END)=SOME(VALUES(2))'],
      ['IN/NOT IN left operand', '(CASE ID WHEN ID THEN 2 ELSE 3 END) IN (SELECT ID FROM REGEN s)'],
      ['nondeterministic', 'SYSFUN.RANDOM() IN (0,1)'],
      ['nondeterministic', 'SYSFUN.RANDOM() BETWEEN 0 AND 1'],
      ['nondeterministic', 'NULLIF(SYSFUN.RANDOM(),0)=0'],
      ['nondeterministic', 'COALESCE(2,SYSFUN.RAND(0))=2'],
      ['nondeterministic', 'ID=SYSFUN.RAND(0)'],
      ['nondeterministic', 'SYSFUN.RANDOM()=ALL(VALUES(2))'],
      ['nondeterministic', 'ID=ALL(SELECT SYSFUN.RANDOM() FROM REGEN s)'],
      ['nondeterministic', 'ID=ANY(SELECT SYSFUN.RANDOM() FROM REGEN s)'],
      ['nondeterministic', 'ID=SOME(SELECT SYSFUN.RANDOM() FROM REGEN s)'],
      ['comparison bound', 'ID<>(CASE 2 WHEN 2 THEN 3 ELSE 4 END)'],
      ['IN/NOT IN left operand', '(CASE 2 WHEN 2 THEN 2 ELSE 3 END) IN (ID)'],
    ].flatMap(([reason, text]) =>
      [
        text!,
        'NOT (' + text + ')',
        'NOT NOT (' + text + ')',
        'NOT ((' + text + ') AND K>0)',
        'NOT ((' + text + ') OR K<0)',
      ].map((text) => [reason!, text]),
    ),
    // D16 supersedes round 7's ordinary-result acceptance of plan-sensitive forms.
    ['IN/NOT IN left operand', '(CASE ID WHEN ID THEN 2 ELSE 3 END) IN (1,2)'],
    ['BETWEEN/NOT BETWEEN bound', 'K>=0 AND ID BETWEEN (CASE 2 WHEN 2 THEN 1 ELSE 2 END) AND 3'],
    ['IN/NOT IN list operand', 'ID IN (CASE 2 WHEN 2 THEN 1 ELSE 2 END,3)'],
    ['comparison bound', 'K>0 AND ID=(CASE 2 WHEN 2 THEN 1 ELSE 2 END)'],
    [
      'BETWEEN/NOT BETWEEN bound',
      'K>=0 AND ID BETWEEN (CASE 2 WHEN 2 THEN 1 ELSE 2 END) AND (CASE 3 WHEN 3 THEN 2 ELSE 3 END)',
    ],
    [
      'BETWEEN/NOT BETWEEN bound',
      'K>=0 AND ID NOT BETWEEN (CASE 2 WHEN 2 THEN 3 ELSE 4 END) AND 4',
    ],
    ['BETWEEN/NOT BETWEEN left operand', '(CASE ID WHEN ID THEN 2 ELSE 3 END) BETWEEN 1 AND 3'],
    ['BETWEEN/NOT BETWEEN left operand', '(CASE ID WHEN ID THEN 2 ELSE 3 END) NOT BETWEEN 1 AND 3'],
    ['NOT IN left operand', '(CASE ID WHEN ID THEN 2 ELSE 3 END) NOT IN (0,1)'],
    [
      'ALL nullable left',
      '(CASE ID WHEN 1 THEN CAST(NULL AS INTEGER) ELSE 3 END)=ALL(SELECT ID FROM REGEN s)',
    ],
    [
      'NOT IN left operand',
      '(CASE ID WHEN 1 THEN CAST(NULL AS INTEGER) ELSE 3 END) NOT IN (SELECT ID FROM REGEN s)',
    ],
    ['COALESCE/VALUE receiver', 'COALESCE(CASE ID WHEN ID THEN 2 ELSE 3 END,4)=2'],
    // RV07: visible over-refusals, not claims that Derby regenerates these.
    ['ALL nullable left', '(CASE ID WHEN ID THEN 2 ELSE 3 END)=ALL(VALUES(2))'],
    [
      'NOT IN left operand',
      'CASE WHEN (CASE ID WHEN ID THEN 2 ELSE 3 END) NOT IN(0,1) THEN 2 ELSE 3 END=2',
    ],
  ];
  const controls: [string, string[]][] = [
    ['NULLIF(CASE ID WHEN ID THEN 2 ELSE 3 END,1) BETWEEN 1 AND 3', ['1', '2']],
    ['NULLIF(CASE ID WHEN ID THEN 2 ELSE 3 END,1) NOT IN (0,1)', ['1', '2']],
    ['NULLIF(CASE ID WHEN ID THEN 2 ELSE 3 END,1) NOT IN (0)', ['1', '2']],
    ["C LIKE 'a%'", ['1', '2']],
    ["(CASE ID WHEN ID THEN 'a' ELSE 'b' END) LIKE 'a'", ['1', '2']],
    [
      'CASE (CASE ID WHEN ID THEN 2 ELSE 3 END) WHEN 0 THEN 0 WHEN 2 THEN 2 ELSE 3 END=2',
      ['1', '2'],
    ],
    ['NULLIF(CASE ID WHEN ID THEN 2 ELSE 3 END,1)=2', ['1', '2']],
    ['(CASE ID WHEN ID THEN 2 ELSE 3 END)=2 AND (CASE ID WHEN ID THEN 2 ELSE 3 END)=2', ['1', '2']],
    // Preserve retained NULLIF shields, including singleton/<> duals.
    ['ID<>NULLIF(CASE 2 WHEN 2 THEN 3 ELSE 4 END,0)', ['1', '2']],
    ['NOT (NULLIF(CASE ID WHEN ID THEN 2 ELSE 3 END,0) IN (0,1))', ['1', '2']],
    ['NOT NOT (NULLIF(CASE ID WHEN ID THEN 2 ELSE 3 END,0) IN (1,2))', ['1', '2']],
    ['NOT ((NULLIF(CASE ID WHEN ID THEN 2 ELSE 3 END,0) IN (0,1)) AND K>0)', ['1', '2']],
    ['NOT ((NULLIF(CASE ID WHEN ID THEN 2 ELSE 3 END,0) IN (0,1)) OR K<0)', ['1', '2']],
    ['NULLIF(CASE ID WHEN ID THEN 2 ELSE 3 END,0)=ANY(VALUES(2))', ['1', '2']],
    ['NOT (NULLIF(CASE ID WHEN ID THEN 2 ELSE 3 END,0)<>ALL(VALUES(2)))', ['1', '2']],
  ];
  try {
    const before = db.prepare('SELECT * FROM REGEN ORDER BY ID').all();
    const schema = db.prepare('SELECT * FROM sqlite_schema ORDER BY type,name').all();
    const definition = structuredClone(document);
    let probes = 0;
    db.function('xtea_sql_sysfun', { varargs: true, deterministic: false }, () => {
      probes++;
      return '0.25';
    });
    for (const mode of ['main', 'persistent', 'one-shot']) {
      const counts = helper.counts();
      for (const [reason, text] of rejected) {
        expect(() => read(mode, text!), mode + ': ' + text).toThrow(reason);
        expect(() => read(mode, text!), mode + ': ' + text).toThrow(/D16\(a\).*位置/s);
        expect(document).toEqual(definition);
        expect(db.prepare('SELECT * FROM REGEN ORDER BY ID').all()).toEqual(before);
        expect(db.prepare('SELECT * FROM sqlite_schema ORDER BY type,name').all()).toEqual(schema);
        expect(probes).toBe(0);
      }
      expect(helper.counts()).toEqual(counts);
      for (const [text, ids] of controls)
        expect(read(mode, text), mode + ': ' + text).toEqual(ids.map((ID) => ({ ID })));
    }
    expect(db.prepare('SELECT * FROM REGEN ORDER BY ID').all()).toEqual(before);
  } finally {
    helper.reset();
    db.close();
  }
});

test.each(
  (['main', 'persistent', 'one-shot'] as const).flatMap((mode) =>
    (['cleared', 'volatile', 'shielded', 'ordinary'] as const).map((kind) => [mode, kind] as const),
  ),
)(
  'RV-O02-1111A-01 %s %s query graph paths preserve atomicity and real control reads',
  async (mode, kind) => {
    const { __sqliteHelperTest: helper } = await import('./sqlite-helper');
    helper.reset();
    const db = openDatabase(':memory:');
    const table = newTable('BOUND', 'Bound');
    table.fields = ['K', 'ID'].map((id) => ({ ...newField(id, id), type: 'INTEGER', size: 10 }));
    table.keys = [{ type: 'PK', fields: ['K', 'ID'] }];
    const document = newDocument('runtime', 'Bound', 'Bound');
    document.tables = [table];
    db.exec(
      'CREATE TABLE BOUND(K INTEGER,ID INTEGER,PRIMARY KEY(K,ID));INSERT INTO BOUND VALUES(1,1),(2,2)',
    );
    let probes = 0;
    db.function('xtea_sql_sysfun', { varargs: true, deterministic: false }, () => {
      probes++;
      return '0.25';
    });
    const read = (mode: string, text: string) => {
      const query = compileFixedWhere(db, table, text, 'r', { logicalTables: true }, document);
      const sql = 'SELECT ID FROM BOUND r WHERE ' + query.sql + ' ORDER BY ID';
      if (mode === 'main')
        return db
          .prepare(sql)
          .all(...query.params)
          .map((row) => ({ ID: String(row.ID) }));
      const before = helper.counts().fallbacks;
      if (mode === 'one-shot') helper.fallbackOnce();
      const rows = runBoundedOperatorRead(db, sql, query.params);
      expect(helper.counts().fallbacks).toBe(before + (mode === 'one-shot' ? 1 : 0));
      return rows;
    };
    const snapshot = () => ({
      definition: structuredClone(document),
      rows: db.prepare('SELECT * FROM BOUND ORDER BY ID').all(),
      schema: db.prepare('SELECT * FROM sqlite_schema ORDER BY type,name').all(),
    });
    try {
      const before = snapshot();
      const counts = helper.counts();
      const rejected = kind === 'cleared' || kind === 'volatile';
      for (const [path, text, ids] of regenerableQueryCases('BOUND', regenerationPayloads[kind])) {
        if (rejected) {
          expect(() => read(mode, text), mode + ': ' + kind + ': ' + path).toThrow(
            /D16\(a\).*位置/s,
          );
          expect(helper.counts()).toEqual(counts);
          expect(probes).toBe(0);
        } else
          expect(read(mode, text), mode + ': ' + kind + ': ' + path).toEqual(
            ids.map((ID) => ({ ID: String(ID) })),
          );
        expect(snapshot()).toEqual(before);
      }
    } finally {
      helper.reset();
      db.close();
    }
  },
);

test('RV-S30-1106C-06..10 widths, REAL ConstantNode/DVD paths and derived binding in main and both actual children', async () => {
  const { __sqliteHelperTest: helper } = await import('./sqlite-helper');
  helper.reset();
  // reset tears down readers, not cumulative diagnostic counters.
  const beforeCounts = helper.counts();
  const db = openDatabase(':memory:');
  const table = newTable('RECORDS', 'Records');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 10 },
    { ...newField('N', 'Exact'), type: 'DECIMAL', size: 31, scale: 30 },
    { ...newField('T', 'Character'), type: 'VARCHAR', size: 64 },
  ];
  const aux = newTable('AUX', 'Auxiliary');
  aux.fields = [{ ...newField('K', 'K'), type: 'INTEGER', size: 10 }];
  const document = newDocument('runtime', 'BindingPaths', 'Binding paths');
  document.tables = [table, aux];
  // Independent IEEE facts: midpoint is 1+2^-24; the exact decimal is just
  // above it, but its binary64 representation is the exact midpoint.
  const midpoint = '1.000000059604644775390625000001';
  const rows = [
    { ID: '1', N: midpoint, T: midpoint },
    { ID: '2', N: '-' + midpoint, T: '-' + midpoint },
    { ID: '3', N: null, T: null },
  ];
  db.exec(
    'CREATE TABLE RECORDS(ID INTEGER,N TEXT,T TEXT); CREATE TABLE AUX(K INTEGER); INSERT INTO AUX VALUES(1)',
  );
  for (const row of rows)
    db.prepare('INSERT INTO RECORDS VALUES(?,?,?)').run(Number(row.ID), row.N, row.T);
  const before = db.prepare('SELECT * FROM RECORDS ORDER BY ID').all();
  const cases: [string, number[]][] = [
    ['LENGTH(CHAR(DOUBLE(ID)))=53', [1, 2, 3]],
    ['LENGTH(CHAR(CAST(ID AS DECIMAL(4,0))))=5', [1, 2, 3]],
    ['LENGTH(CHAR(CAST(ID AS DECIMAL(4,2))))=6', [1, 2, 3]],
    ['LENGTH(CHAR(DOUBLE(ID),54))=54', [1, 2, 3]],
    ['LENGTH(CHAR(SMALLINT(ID)))=6', [1, 2, 3]],
    ['LENGTH(CHAR(BIGINT(ID)))=20', [1, 2, 3]],
    [`ID=1 AND CAST(CAST(${midpoint} AS REAL) AS DOUBLE)=1`, [1]],
    [`ID=1 AND CAST(CAST(DOUBLE('${midpoint}') AS REAL) AS DOUBLE)=1`, [1]],
    ['CAST(CAST(N AS REAL) AS DOUBLE)=1.0000001192092896', [1]],
    ['CAST(CAST(DOUBLE(T) AS REAL) AS DOUBLE)=1', [1]],
    ['CAST(CAST(N AS REAL) AS DOUBLE)=-1.0000001192092896', [2]],
    ['CAST(CAST(DOUBLE(T) AS REAL) AS DOUBLE)=-1', [2]],
    [`ID=1 AND CAST(CAST(${midpoint}+0 AS REAL) AS DOUBLE)=1.0000001192092896`, [1]],
    [`ID=1 AND CAST(CAST(DOUBLE('${midpoint}'||'') AS REAL) AS DOUBLE)=1`, [1]],
    [`CASE WHEN ID=1 THEN CAST(CAST(${midpoint} AS REAL) AS DOUBLE) ELSE 0 END=1`, [1]],
    ['CAST(N AS REAL) IS NULL', [3]],
    ['ID=(SELECT MOD(d.N,2) FROM (SELECT ID+1 AS N FROM RECORDS WHERE ID=2) d)', [1]],
    ['ID=(SELECT MOD(COALESCE(d.N,0),2) FROM (SELECT ID+1 AS N FROM RECORDS WHERE ID=2) d)', [1]],
    ['ID=(SELECT SUM(d.N) FROM (SELECT (SELECT K FROM AUX) AS N FROM RECORDS WHERE ID=2) d)', [1]],
    [
      'ID IN (SELECT d.K FROM (SELECT ID AS K FROM RECORDS i WHERE EXISTS (SELECT K FROM AUX a WHERE a.K=i.ID)) d)',
      [1],
    ],
    ['ID IN (SELECT i.ID FROM RECORDS i WHERE i.ID=RECORDS.ID)', [1, 2, 3]],
    ['ID IN (SELECT d.K FROM (SELECT ID AS K FROM RECORDS d) d)', [1, 2, 3]],
    ['ID IN (SELECT d.K FROM (VALUES (1)) d(K) UNION SELECT d.K FROM (VALUES (2)) d(K))', [1, 2]],
  ];
  try {
    for (const [text, ids] of cases) {
      const expected = rows.filter((row) => ids.includes(Number(row.ID)));
      const query = compileFixedWhere(db, table, text, 'r', { logicalTables: true }, document);
      const sql = 'SELECT ID,N,T FROM RECORDS r WHERE ' + query.sql + ' ORDER BY ID';
      expect(
        db
          .prepare(sql)
          .all(...query.params)
          .map((row) => ({ ...row, ID: String(row.ID) })),
        'main: ' + text,
      ).toEqual(expected);
      const fallbacks = helper.counts().fallbacks;
      expect(runBoundedOperatorRead(db, sql, query.params), 'persistent: ' + text).toEqual(
        expected,
      );
      expect(helper.counts().fallbacks).toBe(fallbacks);
      helper.fallbackOnce();
      expect(runBoundedOperatorRead(db, sql, query.params), 'one-shot: ' + text).toEqual(expected);
      expect(helper.counts().fallbacks).toBe(fallbacks + 1);
    }
    // CastNode's CHAR -> REAL Float.valueOf branch is an adapter contract,
    // not a claim that SQL REAL(...) or explicit CHAR -> REAL is legal:
    // G:7484–7498 / CharTypeCompiler:54–65 exclude those public forms.
    const adapterCases = [
      { character: true, foldedConstant: true, text: midpoint, expected: '1.0000001192092896' },
      { character: true, foldedConstant: false, text: midpoint, expected: '1.0' },
      { character: false, foldedConstant: true, text: midpoint, expected: '1.0' },
      { character: false, foldedConstant: false, text: midpoint, expected: '1.0000001192092896' },
      { character: true, foldedConstant: true, text: '1e-50', expected: '0.0' },
    ];
    for (const profile of adapterCases) {
      const sql =
        'SELECT ID,N,T FROM RECORDS WHERE ID=1 AND xtea_sql_number_cast(?,?,?)=? ORDER BY ID';
      const params = [
        JSON.stringify({
          family: 'real',
          precision: 7,
          scale: 0,
          sourceFamily: 'decimal',
          foldedConstant: profile.foldedConstant,
        }),
        Number(profile.character),
        profile.text,
        profile.expected,
      ];
      expect(
        db
          .prepare(sql)
          .all(...params)
          .map((row) => ({ ...row, ID: String(row.ID) })),
      ).toEqual([rows[0]]);
      const fallbacks = helper.counts().fallbacks;
      expect(runBoundedOperatorRead(db, sql, params)).toEqual([rows[0]]);
      expect(helper.counts().fallbacks).toBe(fallbacks);
      helper.fallbackOnce();
      expect(runBoundedOperatorRead(db, sql, params)).toEqual([rows[0]]);
      expect(helper.counts().fallbacks).toBe(fallbacks + 1);
    }
    const counts = helper.counts();
    expect(counts.starts).toBeGreaterThan(beforeCounts.starts);
    expect(counts.fallbacks - beforeCounts.fallbacks).toBe(cases.length + adapterCases.length);
    for (const text of [
      `CAST('${midpoint}' AS REAL)=1`,
      `REAL('${midpoint}')=1`,
      'CAST(T AS REAL)=1',
      'ID=(SELECT MOD(d.N,2) FROM (SELECT CAST(ID AS DECIMAL(4,0)) AS N FROM RECORDS WHERE ID=2) d)',
      'ID=(SELECT MOD(d.N,2) FROM (SELECT CAST(ID AS REAL) AS N FROM RECORDS WHERE ID=2) d)',
      'ID=(SELECT CASE WHEN TRUE THEN 1 ELSE MOD(d.N,2) END FROM (SELECT CAST(ID AS DECIMAL(4,0)) AS N FROM RECORDS) d)',
      'ID=(SELECT d.K FROM (VALUES (1)) d(K) CROSS JOIN (VALUES (2)) D(K))',
      'ID=(SELECT d.K FROM (VALUES (1)) d(K), RECORDS d)',
      'ID=(SELECT d.ID FROM RECORDS d CROSS JOIN (VALUES (2)) d(K))',
      'ID IN (SELECT d.K FROM (SELECT RECORDS.ID AS K FROM RECORDS i WHERE i.ID=1) d)',
      'ID IN (SELECT d.K FROM RECORDS s CROSS JOIN (SELECT s.ID AS K FROM RECORDS i) d)',
      'ID IN (SELECT d.K FROM (SELECT N AS K FROM AUX) d)',
      'ID IN (SELECT d.K FROM (SELECT ID AS K FROM RECORDS i WHERE EXISTS (SELECT K FROM AUX a WHERE a.K=RECORDS.ID)) d)',
    ])
      expect(
        () => compileFixedWhere(db, table, text, 'r', { logicalTables: true }, document),
        text,
      ).toThrow();
    // Rejected source never reaches main or either child, even in a dead arm.
    expect(helper.counts()).toEqual(counts);
    expect(db.prepare('SELECT * FROM RECORDS ORDER BY ID').all()).toEqual(before);
  } finally {
    helper.reset();
    db.close();
  }
});

test.each(['CLOB', 'VARCHAR'] as const)(
  'AUDIT-S30-1106C-01/02 %s counterexamples refuse for main/persistent/one-shot routes before SQL, legal bridges still replay',
  async (type) => {
    const { __sqliteHelperTest: helper } = await import('./sqlite-helper');
    helper.reset();
    const beforeCounts = helper.counts();
    const db = openDatabase(':memory:');
    const table = newTable('AUDIT_ROWS', 'Audit rows');
    table.fields = [
      { ...newField('ID', 'ID'), type: 'INTEGER', size: 10 },
      { ...newField('C', 'C'), type, size: 20 },
    ];
    db.exec(
      "CREATE TABLE AUDIT_ROWS(ID INTEGER,C TEXT); INSERT INTO AUDIT_ROWS VALUES(1,'1'),(2,NULL)",
    );
    const before = db.prepare('SELECT * FROM AUDIT_ROWS ORDER BY ID').all();
    const read = (mode: 'main' | 'persistent' | 'one-shot', text: string) => {
      // Every route must bind definitions first, including diagnostics replayed
      // in either actual child; a refused definition never launches a read.
      const query = compileFixedWhere(db, table, text, 'r', { logicalTables: true });
      const sql = 'SELECT ID,C FROM AUDIT_ROWS r WHERE ' + query.sql + ' ORDER BY ID';
      if (mode === 'main')
        return db
          .prepare(sql)
          .all(...query.params)
          .map((row) => ({ ...row, ID: String(row.ID) }));
      if (mode === 'one-shot') helper.fallbackOnce();
      const fallbacks = helper.counts().fallbacks;
      const result = runBoundedOperatorRead(db, sql, query.params);
      expect(helper.counts().fallbacks).toBe(fallbacks + (mode === 'one-shot' ? 1 : 0));
      return result;
    };
    try {
      for (const mode of ['main', 'persistent', 'one-shot'] as const) {
        for (const text of [
          'LENGTH(C)=1',
          'CAST(C AS VARCHAR(20))+ID=2',
          'DOUBLE(CAST(C AS VARCHAR(20)))+ID=2',
          'ID=(SELECT LENGTH(d.C) FROM (SELECT SUBSTR(C,1) AS C FROM AUDIT_ROWS WHERE ID=1) d)',
        ])
          expect(read(mode, text), mode + ': ' + text).toEqual([{ ID: '1', C: '1' }]);
        expect(read(mode, 'C IS NULL')).toEqual([{ ID: '2', C: null }]);
        const counts = helper.counts();
        const invalid = [
          'C+CAST(ID AS REAL)=2',
          'CAST(ID AS DOUBLE)+C=2',
          'CASE WHEN FALSE THEN C+CAST(ID AS REAL) ELSE 2 END=2',
          'ID=(SELECT C+d.N FROM (SELECT CAST(ID AS DOUBLE) AS N FROM AUDIT_ROWS WHERE ID=1) d)',
        ];
        if (type === 'CLOB')
          invalid.push(
            'C+ID=2',
            'ID=(SELECT d.C+0 FROM (SELECT CAST(C AS CLOB(20)) AS C FROM AUDIT_ROWS) d)',
            'ID=(SELECT d.C+0 FROM (SELECT C FROM AUDIT_ROWS UNION ALL SELECT C FROM AUDIT_ROWS) d)',
            'TRIM(C)+ID=2',
          );
        for (const text of invalid)
          expect(() => read(mode, text), mode + ': ' + text).toThrow(
            /CLOBから数値|文字からREAL\/DOUBLE/,
          );
        expect(helper.counts()).toEqual(counts);
      }
      expect(helper.counts().starts).toBeGreaterThan(0);
      expect(helper.counts().fallbacks - beforeCounts.fallbacks).toBe(5);
      expect(db.prepare('SELECT * FROM AUDIT_ROWS ORDER BY ID').all()).toEqual(before);
    } finally {
      helper.reset();
      db.close();
    }
  },
);

const quantifiedProfiles = (['CHAR', 'VARCHAR', 'TIMESTAMP'] as const).flatMap((type) =>
  ['=', '<>', '!=', '<', '>', '<=', '>='].flatMap((operator) =>
    ['ANY', 'SOME', 'ALL'].map((quantifier) => ({
      type,
      column: type === 'TIMESTAMP' ? ('STAMP' as const) : ('LABEL' as const),
      operator,
      quantifier,
    })),
  ),
);
test.each(quantifiedProfiles)(
  'RV-S30-1106C-05 raw main/persistent/one-shot $type $operator $quantifier: padding/fractions, NULL, empty and UNKNOWN',
  async ({ type, column, operator, quantifier }) => {
    const { __sqliteHelperTest: helper } = await import('./sqlite-helper');
    helper.reset();
    const beforeCounts = helper.counts();
    const db = openDatabase(':memory:');
    const table = newTable('QUANTIFIED', 'Quantified comparisons');
    table.fields = [
      { ...newField('ID', 'ID'), type: 'INTEGER' },
      { ...newField('LABEL', 'Label'), type: type === 'TIMESTAMP' ? 'VARCHAR' : type, size: 8 },
      { ...newField('STAMP', 'Timestamp'), type: 'TIMESTAMP', size: 29 },
    ];
    // Independent source oracle: SQLChar compares blank-padded UTF-16 and
    // SQLTimestamp compares nanoseconds, so .1 == .10, .0 == no fraction.
    const rows = [
      { ID: '1', LABEL: 'a', STAMP: '2028-02-29 12:30:00.1' },
      { ID: '2', LABEL: 'a ', STAMP: '2028-02-29 12:30:00' },
      { ID: '3', LABEL: 'b', STAMP: '2028-02-29 12:30:00.10' },
      { ID: '4', LABEL: null, STAMP: '2028-02-29 12:30:00.0' },
      { ID: '5', LABEL: 'a\t', STAMP: null },
    ];
    db.exec('CREATE TABLE QUANTIFIED(ID INTEGER,LABEL TEXT,STAMP TEXT)');
    for (const row of rows)
      db.prepare('INSERT INTO QUANTIFIED VALUES(?,?,?)').run(Number(row.ID), row.LABEL, row.STAMP);
    const snapshot = db.prepare('SELECT * FROM QUANTIFIED ORDER BY ID').all();
    const nullId = column === 'LABEL' ? '4' : '5';
    const peers = column === 'LABEL' ? ['1', '2'] : ['1', '3'];
    const sets = [
      peers,
      [...peers, nullId],
      [nullId],
      [],
      rows.map((row) => row.ID).filter((id) => id !== nullId),
    ];
    const compare = (left: string | null, right: string | null): boolean | null => {
      if (left === null || right === null) return null;
      let order: number;
      if (column === 'STAMP') {
        const rank = (value: string) => (value.endsWith('.1') || value.endsWith('.10') ? 1 : 0);
        order = rank(left) - rank(right);
      } else {
        const width = Math.max(left.length, right.length);
        const a = left.padEnd(width, ' '),
          b = right.padEnd(width, ' ');
        order = a < b ? -1 : a > b ? 1 : 0;
      }
      return operator === '='
        ? order === 0
        : operator === '<>' || operator === '!='
          ? order !== 0
          : operator === '<'
            ? order < 0
            : operator === '>'
              ? order > 0
              : operator === '<='
                ? order <= 0
                : order >= 0;
    };
    try {
      let cells = 0;
      for (const ids of sets) {
        const members = rows.filter((row) => ids.includes(row.ID));
        const states = rows.map((row) => {
          const values = members.map((member) => compare(row[column], member[column]));
          return quantifier === 'ALL'
            ? values.includes(false)
              ? false
              : values.includes(null)
                ? null
                : true
            : values.includes(true)
              ? true
              : values.includes(null)
                ? null
                : false;
        });
        for (const not of [false, true]) {
          const condition =
            column +
            ' ' +
            operator +
            ' ' +
            quantifier +
            ' (SELECT q.' +
            column +
            ' FROM QUANTIFIED q WHERE ' +
            (ids.length ? 'q.ID IN (' + ids.join(',') + ')' : 'q.ID<0') +
            ')';
          const text = not ? 'NOT (' + condition + ')' : condition;
          const expected = rows.filter((_row, index) => states[index] === !not);
          const query = compileFixedWhere(db, table, text, 'r', { logicalTables: true });
          const sql = 'SELECT ID,LABEL,STAMP FROM QUANTIFIED r WHERE ' + query.sql + ' ORDER BY ID';
          const main = db
            .prepare(sql)
            .all(...query.params)
            .map((row) => ({ ...row, ID: String(row.ID) }));
          expect(main, 'main: ' + text).toEqual(expected);
          const fallbacks = helper.counts().fallbacks;
          expect(runBoundedOperatorRead(db, sql, query.params), 'persistent: ' + text).toEqual(
            expected,
          );
          expect(helper.counts().fallbacks).toBe(fallbacks);
          helper.fallbackOnce();
          expect(runBoundedOperatorRead(db, sql, query.params), 'one-shot: ' + text).toEqual(
            expected,
          );
          expect(helper.counts().fallbacks).toBe(fallbacks + 1);
          cells++;
        }
      }
      expect(cells).toBe(10);
      expect(helper.counts().starts).toBeGreaterThan(beforeCounts.starts);
      expect(helper.counts().fallbacks - beforeCounts.fallbacks).toBe(cells);
      expect(db.prepare('SELECT * FROM QUANTIFIED ORDER BY ID').all()).toEqual(snapshot);
    } finally {
      helper.reset();
      db.close();
    }
  },
);

function setup(
  prefix = 'AttachedEval',
  options: {
    views?: boolean;
    lookupId?: string;
    timestamps?: boolean;
    booleans?: boolean;
    numbers?: boolean;
    reals?: boolean;
    texts?: boolean;
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'i04-evaluator-'));
  const store = new ProjectStore(join(root, 'projects'));
  const id = store.create({ name: 'Evaluator connections' }).id;
  const document = newDocument('runtime', prefix, 'Evaluator connections');
  document.editorSystem!.subDBs = [
    { id: 'FIRST', attributes: { ID: 'FIRST' } },
    { id: 'SECOND', attributes: { ID: 'SECOND' } },
  ];
  const integer = (name: string, nullable = true) => ({
    ...newField(name, name),
    type: 'INTEGER',
    size: 8,
    nullable,
  });
  const table = (name: string, fields: ModelTable['fields']) => ({
    ...newTable(prefix + name, name),
    fields,
    keys: [{ type: 'PK', fields: ['ID'] }],
  });
  const lookup = table('Catalog', [
    integer('ID', false),
    newField('LABEL', 'Label'),
    integer('FLAG'),
  ]);
  if (options.lookupId) lookup.id = options.lookupId;
  if (options.timestamps)
    lookup.fields.push({ ...newField('STAMP', 'Timestamp'), type: 'TIMESTAMP', size: 29 });
  if (options.booleans)
    lookup.fields.push({ ...newField('ENABLED', 'Enabled'), type: 'BOOLEAN', size: 5 });
  if (options.reals)
    lookup.fields.push({ ...newField('NREAL', 'REAL value'), type: 'REAL', size: 7 });
  if (options.numbers)
    lookup.fields.push(
      { ...newField('APPROX', 'Approximate'), type: 'DOUBLE', size: 15 },
      { ...newField('BIG', 'Big integer'), type: 'BIGINT', size: 19 },
      { ...newField('EXACT', 'Exact decimal'), type: 'DECIMAL', size: 31, scale: 3 },
    );
  const owner = table('Owner', [integer('ID', false), integer('REF'), newField('LABEL', 'Label')]);
  const rows = table('Orders', [
    integer('ID', false),
    integer('REF'),
    integer('OWNER'),
    newField('NAME', 'Name'),
    integer('STATE'),
  ]);
  owner.references = [
    {
      id: 'catalog',
      target: lookup.id,
      alias: 'catalog',
      fields: ['REF'],
      targetFields: ['ID'],
      displayFields: ['LABEL'],
      enforce: false,
      attributes: { Optional: 'T' },
    },
  ];
  rows.references = [
    {
      id: 'remote',
      target: lookup.id,
      alias: 'catalog',
      fields: ['REF'],
      targetFields: ['ID'],
      displayFields: ['LABEL'],
      enforce: false,
      attributes: { Optional: 'T', FixedWhere: 'FLAG=1' },
    },
    {
      id: 'local',
      target: owner.id,
      alias: 'owner',
      fields: ['OWNER'],
      targetFields: ['ID'],
      displayFields: ['LABEL'],
      enforce: false,
      attributes: { Optional: 'T' },
    },
  ];
  rows.scripts = [
    {
      id: 'beforeCreate',
      name: '',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: "session.setAttribute('unexpectedWriteRule','ran');",
    },
    ...['BR()', 'BR(catalog)', 'AR(catalog)', 'BR(owner)', 'AR(owner)', 'AR()'].map((phase) => ({
      id: phase,
      name: '',
      event: 'AR',
      phase,
      attributes: {},
      text: `trace.push('${phase}');`,
    })),
  ];
  document.tables = [rows, lookup, owner];
  const definition = { formatVersion: 2 as const, documents: [document], mappings: [] };
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  const physical = (item: ModelTable) => quote(physicalTable(db, document.id, item.id));
  const localOrders = physical(rows),
    localLookup = physical(lookup),
    localOwner = physical(owner);
  db.exec(`INSERT INTO ${localOrders} (ID,REF,OWNER,NAME,STATE) VALUES (1,1,1,'main shadow',1);
    INSERT INTO ${localLookup} (ID,LABEL,FLAG) VALUES(1,'local catalog',1);
    INSERT INTO ${localOwner} (ID,REF,LABEL) VALUES(1,1,'main owner')`);
  const sourceA = join(root, 'orders.sqlite'),
    sourceB = join(root, 'catalog.sqlite');
  const a = new DatabaseSync(sourceA);
  a.exec(
    "CREATE TABLE source_orders(ID INTEGER PRIMARY KEY,REF INTEGER,OWNER INTEGER,NAME TEXT,STATE INTEGER,PRIVATE TEXT,UPDCOUNTER INTEGER); INSERT INTO source_orders VALUES(1,1,1,'snapshot row',1,'private',5),(2,2,1,'missing reference',1,'private',6),(3,NULL,1,'null reference',1,'private',7),(4,1,1,'inactive',0,'private',8)",
  );
  if (options.views)
    a.exec(
      'ALTER TABLE source_orders RENAME TO base_orders; CREATE VIEW source_orders AS SELECT ID,REF,OWNER,NAME,STATE,UPDCOUNTER FROM base_orders',
    );
  a.close();
  const b = new DatabaseSync(sourceB);
  b.exec(
    "CREATE TABLE source_catalog(ID INTEGER PRIMARY KEY,LABEL TEXT,FLAG INTEGER,PRIVATE TEXT); INSERT INTO source_catalog VALUES(1,'snapshot catalog',1,'private'),(2,'filtered',0,'private')",
  );
  if (options.timestamps)
    b.exec(
      "ALTER TABLE source_catalog ADD COLUMN STAMP TEXT; UPDATE source_catalog SET STAMP=CASE ID WHEN 1 THEN '2028-02-29 12:30:00.1' ELSE '2028-02-29 12:30:00' END; INSERT INTO source_catalog VALUES(3,'fraction peer',1,'private','2028-02-29 12:30:00.10'),(4,'zero peer',1,'private','2028-02-29 12:30:00.0'),(5,'NULL peer',1,'private',NULL)",
    );
  if (options.booleans)
    b.exec(
      "ALTER TABLE source_catalog ADD COLUMN ENABLED TEXT; UPDATE source_catalog SET ENABLED=CASE ID WHEN 1 THEN 'true' ELSE 'false' END",
    );
  if (options.numbers)
    b.exec(
      "ALTER TABLE source_catalog ADD COLUMN APPROX REAL; ALTER TABLE source_catalog ADD COLUMN BIG INTEGER; ALTER TABLE source_catalog ADD COLUMN EXACT TEXT; UPDATE source_catalog SET APPROX=9007199254740992.0,BIG=CASE ID WHEN 1 THEN 9007199254740992 ELSE 9007199254740993 END,EXACT=CASE ID WHEN 1 THEN '9007199254740992.000' ELSE '9007199254740992.001' END",
    );
  if (options.reals)
    b.exec(
      'ALTER TABLE source_catalog ADD COLUMN NREAL REAL; UPDATE source_catalog SET NREAL=CASE ID WHEN 1 THEN 16777216 ELSE 1 END',
    );
  if (options.texts) {
    b.prepare('UPDATE source_catalog SET LABEL=? WHERE ID=1').run('😀');
    b.prepare('UPDATE source_catalog SET LABEL=? WHERE ID=2').run('a\t');
    const insert = b.prepare(
      "INSERT INTO source_catalog(ID,LABEL,FLAG,PRIVATE) VALUES(?,?,1,'private')",
    );
    insert.run(3, 'a');
    insert.run(4, null);
    insert.run(5, 'a  \u0001');
  }
  if (options.views)
    b.exec(
      'ALTER TABLE source_catalog RENAME TO base_catalog; CREATE VIEW source_catalog AS SELECT ID,LABEL,FLAG' +
        (options.timestamps ? ',STAMP' : '') +
        (options.booleans ? ',ENABLED' : '') +
        (options.numbers ? ',APPROX,BIG,EXACT' : '') +
        (options.reals ? ',NREAL' : '') +
        ' FROM base_catalog',
    );
  b.close();
  const first = store.bindSubDb(id, 'FIRST', sourceA, document.id);
  const second = store.bindSubDb(id, 'SECOND', sourceB, document.id);
  // Synthetic pre-I04 applied metadata is runtime evidence, not migration evidence.
  rows.attributes = {
    DB: 'FIRST',
    ModuleID: 'source_orders',
    ActiveWhere: 'STATE=1',
    RangeKey: ';',
    DetailRowNumberAuto: 'T',
  };
  lookup.attributes = {
    DB: 'SECOND',
    ModuleID: 'source_catalog',
    ActiveWhere: 'FLAG=0',
    RangeKey: ';',
  };
  if (options.views)
    for (const [item, physical] of [
      [rows, 'base_orders'],
      [lookup, 'base_catalog'],
    ] as const)
      document.tables.push({
        ...structuredClone(item),
        id: item.id + '_Backing',
        name: item.name + ' backing',
        references: [],
        scripts: [],
        attributes: { DB: item.attributes.DB!, ModuleID: physical },
      });
  transaction(db, () => {
    db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=1').run(
      JSON.stringify(definition),
    );
    const binding = db.prepare(
      'UPDATE xtea_table_bindings SET definition=? WHERE document=? AND table_id=?',
    );
    for (const item of [rows, lookup]) binding.run(JSON.stringify(item), document.id, item.id);
  });
  const session = newRuntimeSession(db, document, 1);
  bindSession(db, session, document);
  const run = (text: string) => {
    evaluateLoginScript(db, {
      ...document,
      scripts: [
        {
          id: 'probe',
          name: '',
          event: 'LoginScript',
          phase: '',
          attributes: {},
          text: `var trace=[]; ${text}`,
        },
      ],
    });
    return JSON.parse(session.attributes.Result ?? 'null');
  };
  const referenceSql = (value = '1') => `(()=>{
    const evaluator=instance.createTableEvaluator(${JSON.stringify(rows.id)});
    evaluator.setValueOf(${JSON.stringify(rows.id + '_REF')},${JSON.stringify(value)});
    return evaluator.getReferTableList()[0].getSelectSQL();
  })()`;
  return {
    root,
    store,
    id,
    db,
    document,
    rows,
    referenceSql,
    lookup,
    owner,
    session,
    run,
    localOrders,
    localLookup,
    localOwner,
    snapshots: [first, second].map((item) => join(store.root, id, subDbPath(item))),
  };
}

test('S30 K1/K2 REAL and character coercion replay identically in main/persistent/one-shot readers with immutable snapshots', () => {
  const f = setup('RealCoercion', { views: true, reals: true });
  try {
    const bytes = f.snapshots.map((path) => readFileSync(path));
    f.rows.references[0]!.displayFields = ['LABEL', 'FLAG', 'NREAL'];
    const expected = [{ ID: '1', LABEL: 'snapshot catalog', FLAG: '1', NREAL: '16777216' }];
    const execute = (where: string, fail = false) => {
      f.rows.references[0]!.attributes.FixedWhere = where;
      const compiled = compileFixedWhere(f.db, f.lookup, where, 'r', undefined, f.document);
      const main = () =>
        f.db
          .prepare(
            'SELECT ID,LABEL,FLAG,NREAL FROM ' +
              referenceTable(f.db, f.document, f.lookup) +
              ' r WHERE ID=1 AND ' +
              compiled.sql,
          )
          .all(...compiled.params)
          .map((row) =>
            Object.fromEntries(Object.entries(row).map(([key, value]) => [key, String(value)])),
          );
      const sql = evaluatorDiagnostic(f.db, f.document, f.rows, {
        kind: 'reference',
        index: 0,
        values: { [f.rows.id + '.REF']: '1' },
      });
      const persistent = () => {
        try {
          return f.run(
            `var op=instance.createTableOperator(${f.referenceSql()});var count=op.execute();var rows=[];while(op.next())rows.push({ID:String(op.getValueOf('ID')),LABEL:String(op.getValueOf('LABEL')),FLAG:String(op.getValueOf('FLAG')),NREAL:String(op.getValueOf('NREAL'))});session.setAttribute('Result',JSON.stringify({count,rows}));`,
          );
        } catch (error) {
          throw new Error(where + '\n' + sql, { cause: error });
        }
      };
      const one = () =>
        executeTableOperator(
          f.db,
          f.document,
          {
            operation: 'Select',
            table: '',
            keys: [],
            order: '',
            fields: '',
            distinct: false,
          },
          '',
          { rawRows: true, replay: evaluatorReadReplay(sql) },
        );
      if (fail) {
        expect(main, where).toThrow();
        expect(persistent, where).toThrow();
        expect(one, where).toThrow();
      } else {
        expect(main(), where).toEqual(expected);
        expect(persistent(), where).toEqual({ count: 1, rows: expected });
        const rows = one();
        expect(Array.isArray(rows)).toBe(true);
        if (Array.isArray(rows))
          expect(
            rows.map((row) =>
              Object.fromEntries(Object.keys(expected[0]!).map((key) => [key, String(row[key])])),
            ),
            where,
          ).toEqual(expected);
      }
    };
    f.session.attributes.Skip = '1';
    for (const where of [
      `ID IN (SELECT d.K FROM (SELECT ID AS K,LABEL AS L FROM ${f.lookup.id}) d WHERE d.L='snapshot catalog')`,
      `ID IN (SELECT d.K FROM (SELECT ID AS K FROM ${f.lookup.id} UNION VALUES (NULL)) d WHERE d.K=1)`,
      `ID IN ((SELECT ID AS N FROM ${f.lookup.id} ORDER BY N DESC FETCH FIRST ROW ONLY) UNION VALUES (1) ORDER BY N FETCH FIRST ROW ONLY)`,
      `ID IN (SELECT a.ID FROM (${f.lookup.id} a JOIN ${f.lookup.id} b ON a.ID=b.ID) WHERE a.ID=1)`,
      "ID+1=(SELECT LOCATE('.',CHAR(d.N)) FROM (VALUES (1) UNION ALL VALUES (CAST(2 AS DECIMAL(4,2)))) d(N) WHERE d.N=1)",
      'ID=(SELECT d.K FROM (VALUES (2),(1)) d(K) ORDER BY d.K DESC OFFSET SESSION_ATTRIBUTE:Skip ROWS FETCH FIRST ROW ONLY)',
      'CAST(NREAL+1 AS DOUBLE)=16777216',
      'NREAL=16777217',
      'NREAL IN (16777217)',
      'LENGTH(NREAL+1)=4',
      'CAST(NREAL+CAST(1 AS DOUBLE) AS DOUBLE)=16777217',
      `ID=(SELECT CAST(AVG(NREAL) AS INTEGER)/8388608 FROM ${f.lookup.id} p)`,
      'MOD(CAST(CHAR(ID) AS VARCHAR(8)),ID)=0',
      'CAST(CHAR(ID) AS VARCHAR(8))+ID=2',
    ])
      execute(where);
    for (const where of [
      'NREAL/0>0',
      'NREAL/CAST(1000000000000000000000000000000 AS REAL)/CAST(1000000000000000000000000000000 AS REAL)>0',
      'NREAL*CAST(1000000000000000000000000000000 AS REAL)*100>0',
      'MOD(LABEL,ID)=0',
    ])
      execute(where, true);
    expect(f.snapshots.map((path) => readFileSync(path))).toEqual(bytes);
    expect(f.db.prepare('SELECT LABEL FROM ' + f.localLookup).all()).toEqual([
      { LABEL: 'local catalog' },
    ]);
  } finally {
    f.db.close();
  }
});

test.each(['XTEA_SQ_1', 'xTeA_sQ_1'])(
  'RV-S30-1106B-03/04 view reference execution and bounded diagnostic replay preserve correlation with %s',
  (lookupId) => {
    const f = setup('ViewCorrelation', { views: true, lookupId });
    try {
      const bytes = f.snapshots.map((path) => readFileSync(path));
      f.rows.references[0]!.attributes.FixedWhere = `EXISTS (SELECT 1 FROM ${f.lookup.id} r WHERE r.FLAG=${f.lookup.id}.ID)`;
      const result = f.run(`
      var accepted=instance.createTableEvaluator('${f.rows.id}');accepted.addKeyValue('ID',1);accepted.next();
      var a=accepted.request('reference',{index:0,values:{'${f.rows.id}.REF':'1'}});
      var ap=instance.createTableOperator(accepted.getReferTableList()[0].getSelectSQL());var ac=ap.execute();ap.next();
      var denied=instance.createTableEvaluator('${f.rows.id}');denied.addKeyValue('ID',2);denied.next();
      var d=denied.request('reference',{index:0,values:{'${f.rows.id}.REF':'2'}});
      var dp=instance.createTableOperator(denied.getReferTableList()[0].getSelectSQL());var dc=dp.execute();
      session.setAttribute('Result',JSON.stringify({a,d,ac,dc,label:ap.getValueOf('LABEL'),deniedLabel:denied.getValueOf('catalog_LABEL')}));
    `);
      expect(result).toEqual({
        a: { ID: '1', LABEL: 'snapshot catalog', FLAG: '1' },
        d: null,
        ac: 1,
        dc: 0,
        label: 'snapshot catalog',
        deniedLabel: '',
      });
      expect(f.db.prepare('SELECT NAME FROM ' + f.localOrders).all()).toEqual([
        { NAME: 'main shadow' },
      ]);
      expect(f.db.prepare('SELECT LABEL FROM ' + f.localLookup).all()).toEqual([
        { LABEL: 'local catalog' },
      ]);
      expect(f.snapshots.map((path) => readFileSync(path))).toEqual(bytes);
    } finally {
      f.db.close();
    }
  },
);

test.each(['TIMESTAMP', 'BOOLEAN'] as const)(
  'RV-S30-1106B-01 %s typed subqueries are identical in view reference execution and persistent/one-shot diagnostic children',
  (family) => {
    const f = setup('TypedChild', {
      views: true,
      timestamps: family === 'TIMESTAMP',
      booleans: family === 'BOOLEAN',
    });
    try {
      const bytes = f.snapshots.map((path) => readFileSync(path));
      f.rows.references[0]!.attributes.FixedWhere =
        family === 'TIMESTAMP'
          ? `STAMP = (SELECT STAMP FROM ${f.lookup.id} other WHERE other.ID=3) OR (ID=2 AND STAMP <> (SELECT STAMP FROM ${f.lookup.id} zero_peer WHERE zero_peer.ID=4))`
          : `ENABLED = (SELECT DISTINCT TRUE FROM ${f.lookup.id} inner_bool)`;
      const result = f.run(`
      var yes=instance.createTableEvaluator('${f.rows.id}');yes.addKeyValue('ID',1);yes.next();
      var y=instance.createTableOperator(yes.getReferTableList()[0].getSelectSQL());var yc=y.execute();y.next();
      var no=instance.createTableEvaluator('${f.rows.id}');no.addKeyValue('ID',2);no.next();
      var n=instance.createTableOperator(no.getReferTableList()[0].getSelectSQL());var nc=n.execute();
      session.setAttribute('Result',JSON.stringify({yc,nc,label:y.getValueOf('LABEL'),yes:yes.getValueOf('catalog_LABEL'),no:no.getValueOf('catalog_LABEL')}));
    `);
      expect(result).toEqual({
        yc: 1,
        nc: 0,
        label: 'snapshot catalog',
        yes: 'snapshot catalog',
        no: '',
      });
      // Standalone TableOperator uses the other (one-shot) child, outside the script-owned connection.
      for (const [ref, expected] of [
        ['1', [{ ID: '1', LABEL: 'snapshot catalog' }]],
        ['2', []],
        ['5', []],
      ] as const) {
        const sql = evaluatorDiagnostic(f.db, f.document, f.rows, {
          kind: 'reference',
          index: 0,
          values: { [f.rows.id + '.REF']: ref },
        });
        const rows = executeTableOperator(
          f.db,
          f.document,
          {
            operation: 'Select',
            table: '',
            keys: [],
            order: '',
            fields: '',
            distinct: false,
          },
          '',
          { rawRows: true, replay: evaluatorReadReplay(sql) },
        );
        expect(Array.isArray(rows)).toBe(true);
        if (Array.isArray(rows))
          expect(rows.map((row) => ({ ID: String(row.ID), LABEL: row.LABEL }))).toEqual(expected);
      }
      expect(f.snapshots.map((path) => readFileSync(path))).toEqual(bytes);
    } finally {
      f.db.close();
    }
  },
);

test('SubDB Evaluator diagnostic replay applies Derby VARCHAR order and NULL placement', () => {
  const f = setup('DiagnosticOrder', { texts: true });
  try {
    expect(
      f.run(`
      const ev=instance.createTableEvaluator('${f.lookup.id}'), ordered=[];
      for (const order of ['LABEL,ID','LABEL(D),ID']) {
        ev.setOrderBy(order);
        const op=instance.createTableOperator(ev.getSQLToSelect()), ids=[];
        op.execute(); while(op.next()) ids.push(op.getValueOf('ID'));
        ordered.push(ids);
      }
      session.setAttribute('Result',JSON.stringify(ordered));
    `),
    ).toEqual([
      ['2', '5', '3', '1', '4'],
      ['4', '1', '3', '5', '2'],
    ]);
  } finally {
    f.db.close();
  }
});

test('RV-S30-1106B-05 expression BETWEEN diagnostics replay with aligned binds in both bounded SQL children', () => {
  const f = setup('BetweenReplay');
  try {
    const bytes = f.snapshots.map((path) => readFileSync(path));
    const cases: [string, boolean][] = [
      ['ID + 1 BETWEEN 2 AND 4', true],
      ['ID + 1 NOT BETWEEN 2 AND 4', false],
      ['LENGTH(LABEL) BETWEEN 10 AND 20', true],
      ['LENGTH(LABEL) NOT BETWEEN 10 AND 20', false],
      ['ID + 1 BETWEEN ID * 2 AND ID + 2', true],
    ];
    for (const [where, accepted] of cases) {
      f.rows.references[0]!.attributes.FixedWhere = where;
      const sql = evaluatorDiagnostic(f.db, f.document, f.rows, {
        kind: 'reference',
        index: 0,
        values: { [f.rows.id + '.REF']: '1' },
      });
      const persistent = f.run(`
        var op=instance.createTableOperator(${f.referenceSql()});var count=op.execute();
        var rows=[];while(op.next())rows.push({ID:String(op.getValueOf('ID')),LABEL:op.getValueOf('LABEL')});
        session.setAttribute('Result',JSON.stringify({count,rows}));
      `);
      const expected = accepted ? [{ ID: '1', LABEL: 'snapshot catalog' }] : [];
      expect(persistent, where).toEqual({ count: expected.length, rows: expected });
      const oneShot = executeTableOperator(
        f.db,
        f.document,
        {
          operation: 'Select',
          table: '',
          keys: [],
          order: '',
          fields: '',
          distinct: false,
        },
        '',
        { rawRows: true, replay: evaluatorReadReplay(sql) },
      );
      expect(Array.isArray(oneShot)).toBe(true);
      if (Array.isArray(oneShot))
        expect(
          oneShot.map((row) => ({ ID: String(row.ID), LABEL: row.LABEL })),
          where,
        ).toEqual(expected);
    }
    expect(f.db.prepare('SELECT LABEL FROM ' + f.localLookup).all()).toEqual([
      { LABEL: 'local catalog' },
    ]);
    expect(f.snapshots.map((path) => readFileSync(path))).toEqual(bytes);
  } finally {
    f.db.close();
  }
});

test('1106c full native catalog registration replays typed functions in main, persistent and one-shot view readers', () => {
  const f = setup('CatalogBridge', {
    views: true,
    timestamps: true,
    booleans: true,
    numbers: true,
  });
  try {
    const before = f.snapshots.map((path) => readFileSync(path));
    const expected = {
      ID: '1',
      LABEL: 'snapshot catalog',
      FLAG: '1',
      STAMP: '2028-02-29 12:30:00.1',
      ENABLED: 'true',
      APPROX: '9007199254740992',
      BIG: '9007199254740992',
      EXACT: '9007199254740992.000',
    };
    const predicates = [
      "TRIM(SUBSTR(LABEL,1,8)) = 'snapshot'",
      "LOCATE('catalog',LABEL) = 10",
      '{fn LENGTH(LABEL)} = 16',
      "LABEL || CHAR(ID) = 'snapshot catalog1'",
      'YEAR(STAMP)=2028',
      'SECOND(STAMP)=0.1',
      "TIME(STAMP)=TIME('12:30:00')",
      "CAST(ENABLED AS CHAR(5))='true'",
      'CASE WHEN ENABLED THEN ID ELSE 0 END=1',
      "COALESCE(NULLIF(LABEL,'snapshot catalog'),'missing')='missing'",
      'SYSFUN.SIGN(EXACT)=1',
      '{fn FLOOR(EXACT)}=9007199254740992.0',
      'CASE WHEN ID=1 THEN BIG ELSE 1/0 END=9007199254740992',
      "CASE WHEN ID=1 THEN CAST('1' AS INTEGER)+ID ELSE 0 END=2",
      `ID=(SELECT COUNT(*) FROM ${f.lookup.id} i WHERE i.ID=1)`,
      `ID=(SELECT SUM(i.ID) FROM ${f.lookup.id} i WHERE i.ID=1)`,
      `ID=(SELECT AVG(i.ID) FROM ${f.lookup.id} i WHERE i.ID=1)`,
      `ID=(SELECT MIN(i.ID) FROM ${f.lookup.id} i)`,
      `ID=(SELECT MAX(i.ID) FROM ${f.lookup.id} i WHERE i.ID=1)`,
      `ID IN (SELECT i.FLAG FROM ${f.lookup.id} i GROUP BY i.FLAG HAVING COUNT(*)>=1)`,
      `ID IN (SELECT i.ID FROM ${f.lookup.id} i LEFT JOIN ${f.lookup.id} p ON p.ID=i.ID WHERE p.ID=1)`,
      `ID IN (SELECT i.ID FROM ${f.lookup.id} i ORDER BY i.ID FETCH FIRST ROW ONLY)`,
      'ID=ANY (VALUES (1),(CAST(NULL AS INTEGER)))',
      `ID<ALL (SELECT i.ID FROM ${f.lookup.id} i WHERE i.ID>1)`,
      'ID IN (VALUES (1),(2) UNION VALUES (1))',
      'ID IN (VALUES (1),(1) INTERSECT ALL VALUES (1),(2))',
      'ID IN (VALUES (1),(1) EXCEPT ALL VALUES (1))',
    ];
    const fields = Object.keys(expected);
    f.rows.references[0]!.displayFields = fields.filter((name) => name !== 'ID');
    for (const where of predicates) {
      f.rows.references[0]!.attributes.FixedWhere = where;
      const compiled = compileFixedWhere(f.db, f.lookup, where, 'r', undefined, f.document);
      const statement = f.db.prepare(
        'SELECT ' +
          fields.map((name) => 'r.' + quote(name)).join(',') +
          ' FROM ' +
          referenceTable(f.db, f.document, f.lookup) +
          ' r WHERE r.ID=1 AND ' +
          compiled.sql,
      );
      statement.setReadBigInts(true);
      const main = statement.all(...compiled.params);
      expect(
        main.map((row) =>
          Object.fromEntries(
            Object.entries(row).map(([k, v]) => [k, v === null ? null : String(v)]),
          ),
        ),
        where,
      ).toEqual([expected]);
      const sql = evaluatorDiagnostic(f.db, f.document, f.rows, {
        kind: 'reference',
        index: 0,
        values: { [f.rows.id + '.REF']: '1' },
      });
      let persistent: unknown;
      try {
        persistent = f.run(
          `var op=instance.createTableOperator(${f.referenceSql()});var count=op.execute();var rows=[];while(op.next()){var r={};${fields.map((name) => `r.${name}=String(op.getValueOf('${name}'));`).join('')}rows.push(r);}session.setAttribute('Result',JSON.stringify({count,rows}));`,
        );
      } catch (error) {
        throw new Error(where, { cause: error });
      }
      expect(persistent, where).toEqual({ count: 1, rows: [expected] });
      const oneShot = executeTableOperator(
        f.db,
        f.document,
        {
          operation: 'Select',
          table: '',
          keys: [],
          order: '',
          fields: '',
          distinct: false,
        },
        '',
        { rawRows: true, replay: evaluatorReadReplay(sql) },
      );
      expect(Array.isArray(oneShot)).toBe(true);
      if (Array.isArray(oneShot))
        expect(
          oneShot.map((row) =>
            Object.fromEntries(
              fields.map((name) => [name, row[name] === null ? null : String(row[name])]),
            ),
          ),
          where,
        ).toEqual([expected]);
    }
    const overflow = `ID=(SELECT SUM(2147483647) FROM ${f.lookup.id} i)`;
    f.rows.references[0]!.attributes.FixedWhere = overflow;
    const bad = compileFixedWhere(f.db, f.lookup, overflow, 'r', undefined, f.document);
    expect(() =>
      f.db
        .prepare(
          'SELECT ID FROM ' + referenceTable(f.db, f.document, f.lookup) + ' r WHERE ' + bad.sql,
        )
        .all(...bad.params),
    ).toThrow('範囲外');
    const diagnostic = evaluatorDiagnostic(f.db, f.document, f.rows, {
      kind: 'reference',
      index: 0,
      values: { [f.rows.id + '.REF']: '1' },
    });
    expect(() =>
      f.run(`var op=instance.createTableOperator(${f.referenceSql()});op.execute();`),
    ).toThrow('範囲外');
    expect(() =>
      executeTableOperator(
        f.db,
        f.document,
        {
          operation: 'Select',
          table: '',
          keys: [],
          order: '',
          fields: '',
          distinct: false,
        },
        '',
        { rawRows: true, replay: evaluatorReadReplay(diagnostic) },
      ),
    ).toThrow('範囲外');
    expect(f.snapshots.map((path) => readFileSync(path))).toEqual(before);
    expect(f.db.prepare('SELECT LABEL FROM ' + f.localLookup).all()).toEqual([
      { LABEL: 'local catalog' },
    ]);
  } finally {
    f.db.close();
  }
});

test.each(['BIG', 'EXACT'])(
  'RV-S30-1106B-06 %s DISTINCT cardinality precedes DOUBLE coercion in main and persistent/one-shot replay',
  (projection) => {
    const f = setup('DistinctReplay', { views: true, numbers: true });
    try {
      const bytes = f.snapshots.map((path) => readFileSync(path));
      for (const conflict of [false, true]) {
        const where = `APPROX = (SELECT DISTINCT ${projection} FROM ${f.lookup.id} p${conflict ? '' : ' WHERE p.ID=1'})`;
        f.rows.references[0]!.attributes.FixedWhere = where;
        const compiled = compileFixedWhere(f.db, f.lookup, where, 'r', undefined, f.document);
        const main = () =>
          f.db
            .prepare(
              'SELECT ID,LABEL FROM ' +
                referenceTable(f.db, f.document, f.lookup) +
                ' r WHERE ' +
                compiled.sql +
                ' ORDER BY ID',
            )
            .all(...compiled.params);
        const sql = evaluatorDiagnostic(f.db, f.document, f.rows, {
          kind: 'reference',
          index: 0,
          values: { [f.rows.id + '.REF']: '1' },
        });
        const persistent = () =>
          f.run(`
          var op=instance.createTableOperator(${f.referenceSql()});var count=op.execute();
          var rows=[];while(op.next())rows.push({ID:String(op.getValueOf('ID')),LABEL:op.getValueOf('LABEL')});
          session.setAttribute('Result',JSON.stringify({count,rows}));
        `);
        const oneShot = () =>
          executeTableOperator(
            f.db,
            f.document,
            {
              operation: 'Select',
              table: '',
              keys: [],
              order: '',
              fields: '',
              distinct: false,
            },
            '',
            { rawRows: true, replay: evaluatorReadReplay(sql) },
          );
        if (conflict) {
          expect(main, where).toThrow('異なる値');
          expect(persistent, where).toThrow('異なる値');
          expect(oneShot, where).toThrow('異なる値');
        } else {
          expect(main()).toEqual([
            { ID: 1, LABEL: 'snapshot catalog' },
            { ID: 2, LABEL: 'filtered' },
          ]);
          expect(persistent()).toEqual({
            count: 1,
            rows: [{ ID: '1', LABEL: 'snapshot catalog' }],
          });
          const replay = oneShot();
          expect(Array.isArray(replay)).toBe(true);
          if (Array.isArray(replay))
            expect(replay.map((row) => ({ ID: String(row.ID), LABEL: row.LABEL }))).toEqual([
              { ID: '1', LABEL: 'snapshot catalog' },
            ]);
        }
      }
      expect(f.db.prepare('SELECT LABEL FROM ' + f.localLookup).all()).toEqual([
        { LABEL: 'local catalog' },
      ]);
      expect(f.snapshots.map((path) => readFileSync(path))).toEqual(bytes);
    } finally {
      f.db.close();
    }
  },
);

test('RV-S30-1106B-02 main and both bounded children share O02 LIKE/ESCAPE and padded UTF-16 comparison', () => {
  const f = setup('NativeTextReplay', { views: true, texts: true });
  try {
    const bytes = f.snapshots.map((path) => readFileSync(path));
    f.session.attributes.Escape = 'ab';
    const labels = ['😀', 'a\t', 'a', null, 'a  \u0001'];
    // Public TableOperator values use Driver's <=U+0020 prompt trim after SQL;
    // raw main/one-shot values below must still preserve every control unit.
    const publicLabels = ['😀', 'a', 'a', '', 'a'];
    const cases: [string, number, boolean | string][] = [
      ["LABEL LIKE '_'", 1, false],
      ["LABEL LIKE '__'", 1, true],
      ["LABEL LIKE '!a' ESCAPE '!'", 1, 'シーケンス'],
      ["LABEL LIKE 'z!q' ESCAPE '!'", 1, false],
      ["LABEL LIKE '%z!q' ESCAPE '!'", 1, false],
      ["LABEL LIKE '" + '%'.repeat(258) + "'", 1, true],
      ['LABEL LIKE NULL', 4, false],
      ['LABEL NOT LIKE NULL', 4, false],
      ['LABEL LIKE NULL ESCAPE NULL', 4, 'ESCAPEはNULL'],
      ['LABEL LIKE NULL ESCAPE SESSION_ATTRIBUTE:Escape', 4, 'UTF-16で1文字'],
      ["LABEL < 'a'", 2, true],
      ["LABEL > 'a'", 2, false],
      ["LABEL > 'a\t'", 3, true],
      ["LABEL = 'a '", 3, true],
      ["LABEL < 'a'", 5, true],
    ];
    for (const [where, id, accepted] of cases) {
      f.rows.references[0]!.attributes.FixedWhere = where;
      const compiled = compileFixedWhere(
        f.db,
        f.lookup,
        `ID=${id} AND (${where})`,
        'r',
        undefined,
        f.document,
      );
      const main = () =>
        f.db
          .prepare(
            'SELECT ID,LABEL FROM ' +
              referenceTable(f.db, f.document, f.lookup) +
              ' r WHERE ' +
              compiled.sql,
          )
          .all(...compiled.params);
      const sql = evaluatorDiagnostic(f.db, f.document, f.rows, {
        kind: 'reference',
        index: 0,
        values: { [f.rows.id + '.REF']: String(id) },
      });
      const persistent = () =>
        f.run(`
        var op=instance.createTableOperator(${f.referenceSql(String(id))});var count=op.execute();
        var rows=[];while(op.next())rows.push({ID:String(op.getValueOf('ID')),LABEL:op.getValueOf('LABEL')});
        session.setAttribute('Result',JSON.stringify({count,rows}));
      `);
      const oneShot = () =>
        executeTableOperator(
          f.db,
          f.document,
          {
            operation: 'Select',
            table: '',
            keys: [],
            order: '',
            fields: '',
            distinct: false,
          },
          '',
          { rawRows: true, replay: evaluatorReadReplay(sql) },
        );
      if (typeof accepted === 'string') {
        expect(main, where).toThrow(accepted);
        expect(persistent, where).toThrow(accepted);
        expect(oneShot, where).toThrow(accepted);
      } else {
        const expected = accepted ? [{ ID: String(id), LABEL: labels[id - 1] }] : [];
        expect(
          main().map((row) => ({ ID: String(row.ID), LABEL: row.LABEL })),
          where,
        ).toEqual(expected);
        expect(persistent(), where).toEqual({
          count: expected.length,
          rows: accepted ? [{ ID: String(id), LABEL: publicLabels[id - 1] }] : [],
        });
        const replay = oneShot();
        expect(Array.isArray(replay)).toBe(true);
        if (Array.isArray(replay))
          expect(
            replay.map((row) => ({ ID: String(row.ID), LABEL: row.LABEL })),
            where,
          ).toEqual(expected);
      }
    }
    expect(f.db.prepare('SELECT LABEL FROM ' + f.localLookup).all()).toEqual([
      { LABEL: 'local catalog' },
    ]);
    expect(f.snapshots.map((path) => readFileSync(path))).toEqual(bytes);
  } finally {
    f.db.close();
  }
});

test('merged O02 binary DECIMAL width uses the single numeric executor in main and both bounded children', () => {
  const f = setup('NativeNumberReplay', { views: true, numbers: true });
  try {
    const bytes = f.snapshots.map((path) => readFileSync(path));
    for (const [where, failure] of [
      ['0.1234567890123456789012345678901 * 0.1 = 0.0123456789012345678901234567890', false],
      ['(0.1/3)*1000 > 0', true],
      ['EXACT * EXACT > 0', true],
    ] as const) {
      f.rows.references[0]!.attributes.FixedWhere = where;
      const compiled = compileFixedWhere(
        f.db,
        f.lookup,
        'ID=1 AND (' + where + ')',
        'r',
        undefined,
        f.document,
      );
      const main = () =>
        f.db
          .prepare(
            'SELECT ID,LABEL FROM ' +
              referenceTable(f.db, f.document, f.lookup) +
              ' r WHERE ' +
              compiled.sql,
          )
          .all(...compiled.params);
      const sql = evaluatorDiagnostic(f.db, f.document, f.rows, {
        kind: 'reference',
        index: 0,
        values: { [f.rows.id + '.REF']: '1' },
      });
      const persistent = () =>
        f.run(
          `var op=instance.createTableOperator(${f.referenceSql()});var count=op.execute();op.next();session.setAttribute('Result',JSON.stringify({count,label:op.getValueOf('LABEL')}));`,
        );
      const oneShot = () =>
        executeTableOperator(
          f.db,
          f.document,
          {
            operation: 'Select',
            table: '',
            keys: [],
            order: '',
            fields: '',
            distinct: false,
          },
          '',
          { rawRows: true, replay: evaluatorReadReplay(sql) },
        );
      if (failure) {
        expect(main, where).toThrow('範囲外');
        expect(persistent, where).toThrow('範囲外');
        expect(oneShot, where).toThrow('範囲外');
      } else {
        expect(main()).toEqual([{ ID: 1, LABEL: 'snapshot catalog' }]);
        expect(persistent()).toEqual({ count: 1, label: 'snapshot catalog' });
        const replay = oneShot();
        expect(Array.isArray(replay)).toBe(true);
        if (Array.isArray(replay))
          expect(replay.map((row) => ({ ID: String(row.ID), LABEL: row.LABEL }))).toEqual([
            { ID: '1', LABEL: 'snapshot catalog' },
          ]);
      }
    }
    expect(f.snapshots.map((path) => readFileSync(path))).toEqual(bytes);
  } finally {
    f.db.close();
  }
});

test('S30 subqueries use the declared read-only snapshot and reference diagnostics replay in the bounded operator', () => {
  const f = setup('SubqueryDb');
  try {
    const bytes = f.snapshots.map((path) => readFileSync(path));
    const compiled = compileFixedWhere(
      f.db,
      f.rows,
      `ID IN (SELECT ID FROM ${f.rows.id} other WHERE other.STATE = 1)`,
      'r',
      undefined,
      f.document,
    );
    expect(
      f.db
        .prepare(
          'SELECT r.ID,r.NAME FROM ' +
            referenceTable(f.db, f.document, f.rows) +
            ' AS r WHERE ' +
            compiled.sql +
            ' ORDER BY r.ID',
        )
        .all(...compiled.params),
    ).toEqual([
      { ID: 1, NAME: 'snapshot row' },
      { ID: 2, NAME: 'missing reference' },
      { ID: 3, NAME: 'null reference' },
    ]);
    f.rows.references[0]!.attributes.FixedWhere = `LABEL <> 'filtered' AND EXISTS (SELECT ID FROM ${f.lookup.id} inner_lookup WHERE inner_lookup.ID = ${f.lookup.id}.ID) AND ABS(ID) = (SELECT DISTINCT ABS(ID) FROM ${f.lookup.id} unique_lookup WHERE unique_lookup.FLAG = 1) AND SQRT(ID) = 1 AND LENGTH(LABEL) > 0`;
    expect(
      f.run(`
      var ev=instance.createTableEvaluator('${f.rows.id}');ev.addKeyValue('ID',1);ev.next();
      var sql=ev.getReferTableList()[0].getSelectSQL();
      var op=instance.createTableOperator(sql);op.next();
      session.setAttribute('Result',JSON.stringify([ev.getValueOf('catalog_LABEL'),op.getValueOf('LABEL')]));
    `),
    ).toEqual(['snapshot catalog', 'snapshot catalog']);
    expect(f.snapshots.map((path) => readFileSync(path))).toEqual(bytes);
  } finally {
    f.db.close();
  }
});

test('Evaluator reads primary and referenced tables across connections with dormant metadata, FixedWhere, events and diagnostic SQL', () => {
  const f = setup();
  try {
    const bytes = f.snapshots.map((path) => readFileSync(path));
    const result = f.run(`
      var ev=instance.createTableEvaluator('${f.rows.id}');ev.addKeyValue('ID>=',1);ev.setOrderBy('ID');
      var count=ev.select(), sql=ev.getSQLToSelect(), selected=[];
      var op=instance.createTableOperator(sql), diagnosticCount=op.execute();
      op.next(); var implicitCounter=String(op.getValueOf('UPDCOUNTER'));
      while(ev.next()) selected.push([ev.getValueOf('${f.rows.id}_ID'),ev.getValueOf('${f.rows.id}_NAME'),ev.getValueOf('catalog_LABEL'),ev.getValueOf('owner_LABEL')]);
      var m=instance.createTableEvaluator('${f.owner.id}');m.next();
      var mainReference=m.getValueOf('catalog_LABEL');
      var r=instance.createTableEvaluator('${f.rows.id}');r.addKeyValue('ID',1);r.next();
      var refsql=r.getReferTableList()[0].getSelectSQL(), refop=instance.createTableOperator(refsql);refop.next();
      var unique=instance.createTableOperator(r.getSQLToCheckSKDuplication(['NAME'],false));unique.next();
      var detail=instance.createTableOperator(r.getSQLToGetLastDetailRowNumberValue());detail.next();
      var directly=r.request('reference',{index:0,values:{'${f.rows.id}.REF':'1'}});
      session.setAttribute('Result',JSON.stringify({count,diagnosticCount,sql,implicitCounter,selected,mainReference,refValue:refop.getValueOf('LABEL'),unique:unique.getValueOf('NAME'),detail:detail.getValueOf('ID'),directly,trace}));
    `) as {
      count: number;
      diagnosticCount: number;
      sql: string;
      implicitCounter: string;
      selected: unknown[];
      mainReference: unknown;
      refValue: unknown;
      unique: unknown;
      detail: unknown;
      directly: Record<string, unknown>;
      trace: string[];
    };
    expect(result.count).toBe(4);
    expect(result.diagnosticCount).toBe(4);
    expect(result.implicitCounter).toBe('5');
    expect(result.sql.split(quote('UPDCOUNTER'))).toHaveLength(2);
    expect(result.selected).toEqual([
      [1, 'snapshot row', 'snapshot catalog', 'main owner'],
      [2, 'missing reference', '', 'main owner'],
      [3, 'null reference', '', 'main owner'],
      [4, 'inactive', 'snapshot catalog', 'main owner'],
    ]);
    expect(result.mainReference).toBe('snapshot catalog');
    expect(result.refValue).toBe('snapshot catalog');
    expect(result.unique).toBe('snapshot row');
    expect(result.detail).toBe('4');
    expect(result.directly).not.toHaveProperty('PRIVATE');
    expect(result.trace).toContain('AR(catalog)');
    expect(result.trace).toContain('AR(owner)');
    expect(f.db.prepare('SELECT NAME FROM ' + f.localOrders).get()!.NAME).toBe('main shadow');
    expect(f.db.prepare('SELECT LABEL FROM ' + f.localLookup).get()!.LABEL).toBe('local catalog');
    expect(f.snapshots.map((path) => readFileSync(path))).toEqual(bytes);
  } finally {
    f.db.close();
  }
});

test.each([
  ['implicit default', '', 'UPDCOUNTER'],
  ['explicit default', 'UPDCOUNTER', 'UPDCOUNTER'],
  ['custom', 'REV', 'REV'],
])(
  'real-applied sub-DB Evaluator diagnostic SQL projects the declared %s counter only once',
  (_label, attribute, counter) => {
    const root = mkdtempSync(join(tmpdir(), 'i04-diagnostic-counter-'));
    const store = new ProjectStore(join(root, 'projects'));
    const id = store.create({ name: 'Diagnostic counter' }).id;
    const document = newDocument('runtime', 'CounterDocument', 'Counter document');
    document.editorSystem!.subDBs = [{ id: 'READ', attributes: { ID: 'READ' } }];
    const table = newTable('RemoteRows', 'Rows');
    table.attributes = {
      DB: 'READ',
      ModuleID: 'source_rows',
      ...(attribute ? { UpdateCounter: attribute } : {}),
    };
    table.fields = [
      { ...newField('ID', 'ID'), type: 'INTEGER', size: 8, nullable: false },
      { ...newField('NAME', 'Name'), size: 60, nullable: false },
      { ...newField(counter, counter), type: 'INTEGER', size: 10, nullable: false },
    ];
    table.keys = [{ type: 'PK', fields: ['ID'] }];
    document.tables = [table];
    const source = join(root, 'remote.sqlite');
    const sourceDb = new DatabaseSync(source);
    sourceDb.exec(
      'CREATE TABLE source_rows(ID INTEGER PRIMARY KEY,NAME TEXT NOT NULL,' +
        quote(counter) +
        " INTEGER NOT NULL); INSERT INTO source_rows VALUES(1,'snapshot row',7)",
    );
    sourceDb.close();
    store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
    const binding = store.bindSubDb(id, 'READ', source, document.id);
    const snapshot = join(store.root, id, subDbPath(binding));
    const before = readFileSync(snapshot);
    store.applyApplication(id, 1, document.id);
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      const session = newRuntimeSession(db, document, 1);
      bindSession(db, session, document);
      evaluateLoginScript(db, {
        ...document,
        scripts: [
          {
            id: 'counter',
            name: '',
            event: 'LoginScript',
            phase: '',
            attributes: {},
            text: `var e=instance.createTableEvaluator('${table.id}');e.addKeyValue('ID',1);
        var selected=e.select();e.next();var evaluatorValue=String(e.getValueOf('${table.id}_${counter}'));
        var sql=e.getSQLToSelect(),op=instance.createTableOperator(sql),count=op.execute();
        var found=op.next(),operatorValue=String(op.getValueOf('${counter}'));
        session.setAttribute('Result',JSON.stringify({selected,evaluatorValue,sql,count,found,operatorValue}));`,
          },
        ],
      });
      const result = JSON.parse(session.attributes.Result!) as {
        selected: number;
        evaluatorValue: string;
        sql: string;
        count: number;
        found: boolean;
        operatorValue: string;
      };
      expect(result).toMatchObject({
        selected: 1,
        evaluatorValue: '7',
        count: 1,
        found: true,
        operatorValue: '7',
      });
      expect(result.sql.split(quote(counter))).toHaveLength(2);
      expect(readFileSync(snapshot)).toEqual(before);
    } finally {
      db.close();
    }
  },
);

test.each([false, true])(
  'main Evaluator writes validate correlated remote references (view=%s) and roll back while the snapshot stays unchanged',
  (views) => {
    const f = setup('RemoteWriteReference', { views });
    try {
      const before = f.snapshots.map((path) => readFileSync(path));
      f.owner.references[0]!.enforce = true;
      f.owner.references[0]!.attributes.Optional = 'F';
      f.owner.references[0]!.attributes.FixedWhere = `EXISTS (SELECT 1 FROM ${f.lookup.id} inner_ref WHERE inner_ref.ID=${f.lookup.id}.ID AND inner_ref.FLAG=1)`;
      f.db.exec('BEGIN IMMEDIATE');
      const result = f.run(`
      var valid=instance.createTableEvaluator('${f.owner.id}');
      valid.setValueOf('${f.owner.id}_ID',2);valid.setValueOf('${f.owner.id}_REF',1);valid.setValueOf('${f.owner.id}_LABEL','transactional');
      var preview=valid.insert(true),inserted=valid.insert();
      var missing=instance.createTableEvaluator('${f.owner.id}');
      missing.setValueOf('${f.owner.id}_ID',3);missing.setValueOf('${f.owner.id}_REF',2);missing.setValueOf('${f.owner.id}_LABEL','invalid');
      var rejected=missing.insert(),error=missing.getFieldOf('${f.owner.id}_REF').isError();
      var read=instance.createTableEvaluator('${f.owner.id}');read.addKeyValue('ID',2);read.next();
      session.setAttribute('Result',JSON.stringify({preview,inserted,rejected,error,label:read.getValueOf('catalog_LABEL')}));
    `);
      expect(result).toEqual({
        preview: 0,
        inserted: 1,
        rejected: 0,
        error: true,
        label: 'snapshot catalog',
      });
      expect(f.db.prepare('SELECT COUNT(*) AS n FROM ' + f.localOwner).get()!.n).toBe(2);
      // Incoming snapshot rows refer to owner 1; newly inserted owner 2 is unreferenced.
      f.rows.references[1]!.enforce = true;
      const deleted = f.run(`
      var blocked=instance.createTableEvaluator('${f.owner.id}');blocked.addKeyValue('ID',1);blocked.next();
      var n=blocked.delete(),error=blocked.getFieldOf('${f.owner.id}_ID').getError();
      var allowed=instance.createTableEvaluator('${f.owner.id}');allowed.addKeyValue('ID',2);allowed.next();
      session.setAttribute('Result',JSON.stringify({n,error,allowed:allowed.delete()}));`);
      expect(deleted).toEqual({ n: 0, error: expect.stringContaining('参照'), allowed: 1 });
      expect(f.db.prepare('SELECT ID FROM ' + f.localOwner).all()).toEqual([{ ID: 1 }]);
      f.db.exec('ROLLBACK');
      expect(f.db.prepare('SELECT COUNT(*) AS n FROM ' + f.localOwner).get()!.n).toBe(1);
      expect(f.snapshots.map((path) => readFileSync(path))).toEqual(before);
    } finally {
      if (f.db.isTransaction) f.db.exec('ROLLBACK');
      f.db.close();
    }
  },
);

test('Evaluator rejects all sub-DB write and check-only operations before events, savepoints, history or counters', () => {
  const f = setup();
  try {
    const before = {
      snapshots: f.snapshots.map((path) => readFileSync(path)),
      history: f.db.prepare('SELECT * FROM xtea_app_history').all(),
      versions: f.db.prepare('SELECT * FROM xtea_app_versions').all(),
    };
    f.db.exec('BEGIN IMMEDIATE');
    const result = f.run(`
      var e=instance.createTableEvaluator('${f.rows.id}');e.addKeyValue('ID',1);e.next();
      var errors=[];for (var action of ['insert','update','delete']) for (var preview of [true,false]) {
        try {e[action](preview);errors.push('allowed');} catch(error) {errors.push(String(error));}
      }
      session.setAttribute('Result',JSON.stringify(errors));
    `) as string[];
    expect(result).toHaveLength(6);
    expect(
      result.every((message) => message.includes('FIRST') && message.includes(f.rows.id)),
    ).toBe(true);
    expect(f.session.attributes.unexpectedWriteRule).toBeUndefined();
    expect(f.db.isTransaction).toBe(true);
    expect(f.db.prepare('SELECT * FROM xtea_app_history').all()).toEqual(before.history);
    expect(f.db.prepare('SELECT * FROM xtea_app_versions').all()).toEqual(before.versions);
    f.db.exec('ROLLBACK');
    expect(f.snapshots.map((path) => readFileSync(path))).toEqual(before.snapshots);
    expect(f.db.prepare('SELECT NAME FROM ' + f.localOrders).get()!.NAME).toBe('main shadow');
  } finally {
    if (f.db.isTransaction) f.db.exec('ROLLBACK');
    f.db.close();
  }
});

test('unbound Evaluator connections refuse before guest events and never use local copies', () => {
  const f = setup();
  try {
    const evaluations = new TableEvaluators(f.db, f.document, 'F');
    f.store.unbindSubDb(f.id, 'FIRST', f.document.id);
    expect(() => evaluations.request({ action: 'create', args: [f.rows.id] })).toThrow(/FIRST/);
    expect(f.session.attributes.unexpectedWriteRule).toBeUndefined();
    expect(f.db.prepare('SELECT NAME FROM ' + f.localOrders).get()!.NAME).toBe('main shadow');
    // Even a main evaluator with a remote reference must fail before read scripts.
    f.store.unbindSubDb(f.id, 'SECOND', f.document.id);
    expect(() => evaluations.request({ action: 'create', args: [f.owner.id] })).toThrow(/SECOND/);
    evaluations.close();
  } finally {
    f.db.close();
  }
});

test('Evaluator rejects unsupported physical mappings and a corrupted managed snapshot', () => {
  const f = setup();
  try {
    const evaluations = new TableEvaluators(f.db, f.document, 'F');
    f.rows.fields.find((field) => field.id === 'NAME')!.attributes.PhysicalID = 'renamed';
    expect(() => evaluations.request({ action: 'create', args: [f.rows.id] })).toThrow(
      /PhysicalID/,
    );
    delete f.rows.fields.find((field) => field.id === 'NAME')!.attributes.PhysicalID;
    const original = readFileSync(f.snapshots[0]!);
    original[original.length - 1] = original[original.length - 1]! ^ 1;
    writeFileSync(f.snapshots[0]!, original);
    expect(() => evaluations.request({ action: 'create', args: [f.rows.id] })).toThrow(/ハッシュ/);
    expect(f.db.prepare('SELECT NAME FROM ' + f.localOrders).get()!.NAME).toBe('main shadow');
    evaluations.close();
  } finally {
    f.db.close();
  }
});

test.each([true, false])(
  'Evaluator incoming graph preflight precedes guest BD for checkOnly=%s',
  (checkOnly) => {
    const f = setup('EarlyIncoming');
    try {
      f.rows.references[1]!.enforce = true;
      f.owner.scripts.push({
        id: 'probeBD',
        name: '',
        event: 'BD',
        phase: 'BR()',
        attributes: {},
        text: "session.setAttribute('bdRan','yes');throw Error('GUEST BD RAN');",
      });
      f.store.unbindSubDb(f.id, 'FIRST', f.document.id);
      const history = f.db.prepare('SELECT * FROM xtea_app_history').all();
      const versions = f.db.prepare('SELECT * FROM xtea_app_versions').all();
      f.db.exec('BEGIN IMMEDIATE');
      const result =
        f.run(`var e=instance.createTableEvaluator('${f.owner.id}');e.addKeyValue('ID',1);e.next();
      var error='';try{e.delete(${checkOnly});}catch(e){error=String(e);}session.setAttribute('Result',JSON.stringify(error));`);
      expect(result).toContain('FIRST');
      expect(result).not.toContain('GUEST BD RAN');
      expect(f.session.attributes.bdRan).toBeUndefined();
      expect(f.db.prepare('SELECT ID FROM ' + f.localOwner).all()).toEqual([{ ID: 1 }]);
      expect(f.db.prepare('SELECT * FROM xtea_app_history').all()).toEqual(history);
      expect(f.db.prepare('SELECT * FROM xtea_app_versions').all()).toEqual(versions);
      expect(TableEvaluators.inOperation(f.db)).toBe(false);
    } finally {
      if (f.db.isTransaction) f.db.exec('ROLLBACK');
      f.db.close();
    }
  },
);
