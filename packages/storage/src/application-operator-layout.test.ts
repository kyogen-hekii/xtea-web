import { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';
import { getQuickJS } from 'quickjs-emscripten';
import { newDocument, newField, newTable } from '@xtea/model';
import {
  compileDerbyOperatorRead,
  compileOperatorRead,
  withOperatorReadAuthorization,
} from './application-operator-sql';
import {
  executeTableOperator,
  privateDerbyLayoutPolicy,
  type OperatorReplay,
  type OperatorRequest,
  type PrivateOperatorStatementPolicy,
} from './application-table-operator';
import * as isolate from './application-operator-isolate';
import { installSqlReplay } from './application-sql-replay';
import { TableEvaluators } from './application-table-evaluator';
import { guestIntrinsics, scriptHostEnvironment } from './application-script-environment';

function setup() {
  const db = new DatabaseSync(':memory:');
  const document = newDocument('runtime', 'Layout', 'Layout');
  db.exec(`CREATE TABLE xtea_table_bindings(document TEXT, table_id TEXT, physical TEXT, definition TEXT);
    CREATE TABLE xtea_app_history(id TEXT, document TEXT, function_id TEXT, event TEXT, at TEXT, before_data TEXT, after_data TEXT);
    CREATE TABLE xtea_app_versions(document TEXT, table_id TEXT, record_key TEXT, token TEXT, PRIMARY KEY(document,table_id,record_key));`);
  const bind = db.prepare('INSERT INTO xtea_table_bindings VALUES(?,?,?,?)');
  function table(id: string, fields: [string, string][], physical: string) {
    const t = newTable(id, id);
    t.attributes.UpdateCounter = '*NONE';
    t.attributes.ModuleID = id;
    t.fields = fields.map(([name, type]) => ({
      ...newField(name, name),
      type,
      size: 20,
      scale: 2,
    }));
    t.keys = [{ type: 'PK', fields: ['ID'] }];
    document.tables.push(t);
    bind.run(document.id, id, physical, JSON.stringify(t));
  }
  table(
    'A',
    [
      ['NOTE', 'VARCHAR'],
      ['ID', 'INTEGER'],
      ['K', 'INTEGER'],
    ],
    'p_A',
  );
  table(
    'B',
    [
      ['ID', 'INTEGER'],
      ['K', 'INTEGER'],
      ['LABEL', 'VARCHAR'],
    ],
    'p_B',
  );
  table('I', [['ID', 'INTEGER']], 'p_I');
  table('Y', [['ID', 'INTEGER']], 'p_Y');
  table(
    'J',
    [
      ['ID', 'INTEGER'],
      ['V', 'INTEGER'],
    ],
    'p_J',
  );
  table(
    'T',
    [
      ['ID', 'INTEGER'],
      ['NOTE', 'VARCHAR'],
    ],
    'p_T',
  );
  table(
    'F',
    [
      ['ID', 'INTEGER'],
      ['V', 'INTEGER'],
    ],
    'p_F',
  );
  table(
    'Q',
    [
      ['ID', 'INTEGER'],
      ['N', 'DECIMAL'],
      ['BYTES', 'VARBINARY'],
    ],
    'p_Q',
  );
  table('X', [['ID', 'INTEGER']], 'p_X');
  db.exec(`CREATE TABLE p_A(NOTE TEXT,ID INTEGER PRIMARY KEY,K INTEGER);
    INSERT INTO p_A VALUES('z',1,30),('a',2,20),('m',3,10);
    CREATE TABLE p_B(ID INTEGER PRIMARY KEY,K INTEGER,LABEL TEXT);
    INSERT INTO p_B VALUES(1,30,'L1'),(2,20,'L2'),(3,10,'L3');
    CREATE TABLE p_I(ID INTEGER PRIMARY KEY); INSERT INTO p_I VALUES(1),(2);
    CREATE TABLE p_Y(ID INTEGER PRIMARY KEY); INSERT INTO p_Y VALUES(1);
    CREATE TABLE p_J(ID INTEGER PRIMARY KEY,V INTEGER); INSERT INTO p_J VALUES(1,20),(2,10);
    CREATE TABLE p_T(ID INTEGER PRIMARY KEY,NOTE TEXT); INSERT INTO p_T VALUES(2,'a'),(4,'a'||char(9)),(5,NULL);
    CREATE TABLE p_F(ID INTEGER PRIMARY KEY,V INTEGER); INSERT INTO p_F VALUES(1,4),(2,2);
    CREATE TABLE p_Q(ID INTEGER PRIMARY KEY,N TEXT,BYTES BLOB); INSERT INTO p_Q VALUES(1,'2.00',X'01'),(2,'10.00',X'0120');
    CREATE TABLE p_X(ID INTEGER PRIMARY KEY,PRIVATE TEXT); INSERT INTO p_X VALUES(1,'hidden');`);
  const outcome = vi.fn(() => -1 as const);
  const policy = privateDerbyLayoutPolicy(db, outcome);
  const named = (operation = 'select', name = 'T'): OperatorRequest => ({
    operation,
    table: name,
    keys: [],
    fields: '',
    order: '',
    distinct: false,
  });
  const run = (
    sqlText: string,
    statementPolicy?: PrivateOperatorStatementPolicy,
    operation = 'select',
  ) =>
    executeTableOperator(db, document, { ...named(operation), sqlText }, 'layout', {
      rawRows: true,
      statementPolicy,
    });
  const layout = (sql: string) => compileDerbyOperatorRead(db, document, sql);
  const metadata = (sql: string, mode?: PrivateOperatorStatementPolicy) => {
    const plan = mode
      ? layout(sql)
      : ({ kind: 'query', query: compileOperatorRead(db, document, sql) } as const);
    if (plan.kind !== 'query') throw new Error(plan.diagnostic.reason);
    return withOperatorReadAuthorization(
      db,
      document,
      () =>
        db
          .prepare(plan.query.sql)
          .columns()
          .map(({ name }) => name),
      plan.query.ctes,
    );
  };
  async function withVm<R>(
    mode: typeof policy | undefined,
    use: (run: (sql: string) => unknown) => R,
  ): Promise<R> {
    const vm = (await getQuickJS()).newContext();
    const evaluators = new TableEvaluators(db, document, 'layout');
    function define(name: string, call: (value: string) => unknown) {
      const handle = vm.newFunction(name, (input) =>
        vm.newString(JSON.stringify(call(vm.getString(input)) ?? null)),
      );
      vm.setProp(vm.global, name, handle);
      handle.dispose();
    }
    define('__table', (json) =>
      executeTableOperator(db, document, JSON.parse(json) as OperatorRequest, 'layout', {
        statementPolicy: mode,
      }),
    );
    define('__refuseGuestTransport', (message) => {
      throw Error(message);
    });
    define('__adapterRefusal', (message) => {
      throw Error(message);
    });
    define('__control', (json) => {
      if (JSON.parse(json).action !== 'commit') throw Error('Unexpected control');
      db.exec('COMMIT');
    });
    installSqlReplay(vm, db, document, 'layout', evaluators, (work) => work(), undefined, mode);
    const evaluate = (script: string) => {
      const handle = vm.unwrapResult(vm.evalCode(script));
      try {
        return vm.dump(handle) as unknown;
      } finally {
        handle.dispose();
      }
    };
    try {
      evaluate(`${guestIntrinsics}\n${scriptHostEnvironment('layout', [])}`);
      return use((script) => evaluate(`(()=>{${script}})()`));
    } finally {
      evaluators.close();
      vm.dispose();
    }
  }
  return { db, document, run, metadata, policy, outcome, layout, named, withVm };
}

const keys = (rows: unknown, name: string) => {
  expect(Array.isArray(rows)).toBe(true);
  if (!Array.isArray(rows)) throw Error('Expected rows');
  return rows.map((row) => row[name]);
};

test('D-06 one ordered layout feeds public keys, shifted ordinals, consumers and exact carriers', async () => {
  const f = setup();
  try {
    const join = 'FROM F a JOIN J b USING(ID)';
    const query = `SELECT a.* ${join} ORDER BY 1`;
    expect(f.metadata(query)).toEqual(['ID', 'V']);
    expect(f.metadata(query, f.policy)).toEqual(['V']);
    expect(f.run(query)).toEqual([
      { ID: '1', V: '4' },
      { ID: '2', V: '2' },
    ]);
    expect(f.run(query, f.policy)).toEqual([{ V: '2' }, { V: '4' }]);
    expect(f.run(`SELECT a.* ${join} ORDER BY a.ID`, f.policy)).toEqual([{ V: '4' }, { V: '2' }]);
    expect(f.run(`SELECT a.ID,a.* ${join} ORDER BY a.ID`, f.policy)).toEqual([
      { ID: '1', V: '4' },
      { ID: '2', V: '2' },
    ]);
    expect(f.run(query, f.policy, 'count')).toBe(2);
    expect(f.run(`SELECT a.* ${join} ORDER BY 2`)).toEqual([
      { ID: '2', V: '2' },
      { ID: '1', V: '4' },
    ]);
    expect(f.run(`SELECT a.* ${join} ORDER BY 2`, f.policy)).toBe(-1);
    await f.withVm(f.policy, (run) =>
      expect(
        run(`const op=instance.createTableOperator(${JSON.stringify(query)});
      op.execute(); op.next(); return [op.getValueOf('V'),op.hasValueOf('F','ID')];`),
      ).toEqual(['2', false]),
    );

    const cte = `WITH c(W) AS (SELECT a.* ${join}) SELECT c.* FROM c ORDER BY 1`;
    expect(() => f.run(cte)).toThrow(/columns|values/i);
    expect(f.run(cte, f.policy)).toEqual([{ W: '2' }, { W: '4' }]);
    expect(
      f.run(
        `SELECT d.* FROM (SELECT a.* ${join} UNION ALL SELECT V FROM J) d ORDER BY 1`,
        f.policy,
      ),
    ).toEqual([{ V: '2' }, { V: '4' }, { V: '10' }, { V: '20' }]);
    expect(f.run(`SELECT a.* ${join} UNION ALL SELECT ID,V FROM J`, f.policy)).toBe(-1);
    expect(
      f.run(
        `SELECT (SELECT V FROM (SELECT a.* ${join} WHERE a.ID=2) d) AS S FROM I WHERE ID=1`,
        f.policy,
      ),
    ).toEqual([{ S: '2' }]);
    expect(f.run(`SELECT DISTINCT a.* FROM A a JOIN B b USING(K,ID) ORDER BY 1`, f.policy)).toEqual(
      [{ NOTE: 'a' }, { NOTE: 'm' }, { NOTE: 'z' }],
    );
    const decimal = 'SELECT q.* FROM Q q JOIN I i USING(ID) ORDER BY 1';
    const plan = f.layout(decimal);
    expect(plan).toMatchObject({
      kind: 'query',
      query: { decimalByPosition: [true, false], sql: expect.stringContaining('xtea_decimal_key') },
      ordinals: [{ name: 'N' }],
    });
    expect(keys(f.run(decimal, f.policy), 'N')).toEqual(['2.00', '10.00']);
    const bytes = decimal.replace('ORDER BY 1', 'ORDER BY 2');
    expect(() => f.run(bytes, f.policy)).toThrow(
      new RegExp(`ORDER BY.*位置 ${bytes.lastIndexOf('2') + 1}`),
    );
  } finally {
    f.db.close();
  }
});

test('D-13 USING and NATURAL measured oracles, join chains, comma operands and outer representatives', () => {
  const f = setup();
  try {
    const using = 'SELECT * FROM A JOIN B USING(K,ID) ORDER BY ';
    const natural = 'SELECT * FROM A NATURAL JOIN B ORDER BY ';
    const derived = 'SELECT * FROM (SELECT * FROM A NATURAL JOIN B) d ORDER BY ';
    for (const [i, expected] of [
      ['1', ['3', '2', '1']],
      ['2', ['1', '2', '3']],
      ['3', ['2', '3', '1']],
    ] as const) {
      expect(f.metadata(using + i, f.policy)).toEqual(['K', 'ID', 'NOTE', 'LABEL']);
      expect(keys(f.run(using + i, f.policy), 'ID')).toEqual(expected);
      if (i === '1') expect(() => f.run(using + i)).toThrow(/文字列の取得位置/);
      else {
        expect(f.metadata(using + i)).toEqual(['NOTE', 'ID', 'K', 'LABEL']);
        expect(keys(f.run(using + i), 'ID')).toEqual(i === '2' ? ['1', '2', '3'] : ['3', '2', '1']);
      }
    }
    for (const [i, expected] of [
      ['1', ['1', '2', '3']],
      ['2', ['3', '2', '1']],
      ['3', ['2', '3', '1']],
    ] as const) {
      for (const text of [natural, derived]) {
        expect(f.metadata(text + i, f.policy)).toEqual(['ID', 'K', 'NOTE', 'LABEL']);
        expect(keys(f.run(text + i, f.policy), 'ID')).toEqual(expected);
      }
      if (i === '1') {
        expect(() => f.run(natural + i)).toThrow(/文字列の取得位置/);
        expect(() => f.run(derived + i)).toThrow(/文字列の取得位置/);
      } else {
        expect(f.metadata(natural + i)).toEqual(['NOTE', 'ID', 'K', 'ID', 'K', 'LABEL']);
        expect(() => f.run(natural + i)).toThrow(/同名/);
        expect(f.metadata(derived + i)).toEqual(['NOTE', 'ID', 'K', 'ID:1', 'K:1', 'LABEL']);
        expect(keys(f.run(derived + i), 'ID')).toEqual(
          i === '2'
            ? ['1', '1', '1', '2', '2', '2', '3', '3', '3']
            : ['3', '3', '3', '2', '2', '2', '1', '1', '1'],
        );
      }
    }
    expect(f.metadata('SELECT * FROM A JOIN B USING(K,ID) JOIN I USING(ID)', f.policy)).toEqual([
      'ID',
      'K',
      'NOTE',
      'LABEL',
    ]);
    expect(f.metadata('SELECT a.*, b.*, i.* FROM I i, A a JOIN B b USING(ID,K)', f.policy)).toEqual(
      ['NOTE', 'LABEL', 'ID'],
    );
    expect(f.metadata('SELECT a.*, b.LABEL FROM A a JOIN B b ON a.ID=b.ID', f.policy)).toEqual([
      'NOTE',
      'ID',
      'K',
      'LABEL',
    ]);
    f.db.exec(`INSERT INTO p_A VALUES('left',4,40); INSERT INTO p_B VALUES(5,50,'right')`);
    expect(f.run('SELECT * FROM A NATURAL LEFT JOIN B ORDER BY ID', f.policy)).toContainEqual({
      ID: '4',
      K: '40',
      NOTE: 'left',
      LABEL: null,
    });
    expect(
      f.run('SELECT * FROM A a RIGHT JOIN B b USING(K,ID) ORDER BY ID', f.policy),
    ).toContainEqual({ ID: '5', K: '50', NOTE: null, LABEL: 'right' });
    expect(
      f.run(
        'SELECT i.ID AS I,b.ID AS B FROM I i, A a RIGHT JOIN B b USING(K,ID) WHERE b.ID=5 ORDER BY 1',
        f.policy,
      ),
    ).toEqual([
      { I: '1', B: '5' },
      { I: '2', B: '5' },
    ]);
  } finally {
    f.db.close();
  }
});

test('D-09/D-14/D-18 authorized empty projection, direct EXISTS and its sibling have distinct outcomes', () => {
  const f = setup();
  const dispatch = vi.spyOn(isolate, 'runBoundedOperatorRead');
  const prepare = vi.spyOn(f.db, 'prepare');
  try {
    const join = 'FROM I a JOIN J b USING(ID)';
    const empty = `SELECT a.* ${join}`;
    const outer = 'SELECT t.ID FROM T t WHERE EXISTS ';
    expect(f.run(empty)).toEqual([{ ID: '1' }, { ID: '2' }]);
    expect(dispatch).toHaveBeenCalledTimes(1);
    dispatch.mockClear();
    prepare.mockClear();
    expect(f.run(empty, f.policy)).toBe(-1);
    expect(f.outcome).toHaveBeenLastCalledWith({
      clause: 'SELECT',
      reason: 'LANG_EMPTY_COLUMN_LIST',
      span: { source: 'raw-sql', offset: 7 },
    });
    const nested = `${outer}(SELECT 1 FROM (${empty}) d)`;
    expect(f.run(nested, f.policy)).toBe(-1);
    expect(f.outcome).toHaveBeenLastCalledWith(
      expect.objectContaining({ span: { source: 'raw-sql', offset: nested.indexOf('a.*') } }),
    );
    expect(dispatch).not.toHaveBeenCalled();
    expect(prepare.mock.calls.filter(([sql]) => /JOIN|EXISTS/i.test(sql))).toEqual([]);
    expect(f.run(`SELECT a.*,b.V ${join}`, f.policy)).toEqual([{ V: '20' }, { V: '10' }]);
    for (const sql of [
      `${outer}(${empty}) ORDER BY t.ID`,
      `${outer}(SELECT a.*,b.V ${join} ORDER BY 2) ORDER BY t.ID`,
    ]) {
      const layout = f.layout(sql);
      expect(layout).toMatchObject(
        sql.includes('b.V')
          ? {
              kind: 'query',
              query: { sql: expect.stringContaining('SELECT TRUE , "b" . "V"') },
              ordinals: [{ position: 2, name: 'V' }],
            }
          : { kind: 'query', query: { sql: expect.stringContaining('SELECT TRUE FROM') } },
      );
      if (sql.includes('b.V')) expect(() => f.run(sql)).toThrow(/列型/);
      else expect(keys(f.run(sql), 'ID')).toEqual(['2', '4', '5']);
      expect(keys(f.run(sql, f.policy), 'ID')).toEqual(['2', '4', '5']);
    }
    dispatch.mockClear();
    prepare.mockClear();
    const wrong = `${outer}(SELECT a.*,b.V ${join} ORDER BY 3) ORDER BY t.ID`;
    expect(() => f.run(wrong)).toThrow(/文字列|列型/);
    expect(f.run(wrong, f.policy)).toBe(-1);
    expect(f.outcome).toHaveBeenLastCalledWith({
      clause: 'ORDER BY',
      reason: 'LANG_COLUMN_OUT_OF_RANGE',
      span: { source: 'raw-sql', offset: wrong.indexOf('3') },
    });
    expect(f.run(`${outer}(SELECT nope.* ${join})`, f.policy)).toBe(-1);
    expect(f.outcome).toHaveBeenLastCalledWith(
      expect.objectContaining({ reason: 'LANG_EXPOSED_NAME_NOT_FOUND' }),
    );
    f.outcome.mockClear();
    expect(() => f.run(empty.replace('I a', 'X a'), f.policy)).toThrow(
      /PRIVATE|prohibit|authoriz/i,
    );
    expect(() => f.run(`${outer}(SELECT a.* FROM X a JOIN J b USING(ID))`, f.policy)).toThrow(
      /PRIVATE|prohibit|authoriz/i,
    );
    expect(() =>
      f.run(
        `${outer}(SELECT a.* ${join} ORDER BY 2) AND EXISTS (SELECT x.PRIVATE FROM X x)`,
        f.policy,
      ),
    ).toThrow(/PRIVATE|prohibit|authoriz/i);
    expect(f.outcome).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
    expect(prepare.mock.calls.filter(([sql]) => /JOIN|EXISTS/i.test(sql))).toEqual([]);
    f.db.exec('DELETE FROM p_J');
    expect(f.run(`${outer}(SELECT a.*,b.V ${join} ORDER BY 2)`, f.policy)).toEqual([]);
  } finally {
    prepare.mockRestore();
    dispatch.mockRestore();
    f.db.close();
  }
});

test('D-10/D-15 legacy whole-expression keys survive corrected nested FROM and projection shapes', async () => {
  const f = setup();
  try {
    const examples = [
      ['SELECT * FROM I JOIN Y USING(ID)', '* FROM "p_I" INNER JOIN "p_Y" USING ( ID )'],
      [
        'SELECT 1 FROM (SELECT * FROM I JOIN Y USING(ID)) d',
        '1 FROM ( SELECT * FROM "p_I" INNER JOIN "p_Y" USING ( ID ) ) AS "d"',
      ],
      ['SELECT Y.* FROM I NATURAL JOIN Y', '"p_Y" . * FROM "p_I" AS "NATURAL" INNER JOIN "p_Y"'],
      ['SELECT 1 FROM I NATURAL JOIN Y', '1 FROM "p_I" AS "NATURAL" INNER JOIN "p_Y"'],
    ];
    for (const [inner, text] of examples) {
      const sql = `SELECT CASE WHEN EXISTS (${inner}) THEN ID ELSE 0 END FROM T ORDER BY ID`;
      const expected = `CASE WHEN EXISTS ( SELECT ${text} ) THEN "ID" ELSE 0 END`;
      for (const mode of [undefined, f.policy]) {
        expect(f.metadata(sql, mode), sql).toEqual([expected]);
        expect(f.run(sql, mode), sql).toEqual([
          { [expected]: '2' },
          { [expected]: '4' },
          { [expected]: '5' },
        ]);
        await f.withVm(mode, (run) =>
          expect(
            run(
              `const op=instance.createTableOperator(${JSON.stringify(sql)}); op.execute(); op.next(); return op.getValueOf(${JSON.stringify(expected)});`,
            ),
          ).toBe('2'),
        );
      }
      expect(f.layout(sql)).toMatchObject({ query: { sql: expect.stringContaining(' ON ') } });
    }
    const direct = `SELECT CASE WHEN EXISTS (SELECT * FROM I i JOIN I j USING(ID)) THEN ID ELSE 0 END FROM T ORDER BY ID`;
    const legacy = f.metadata(direct);
    expect(f.metadata(direct, f.policy)).toEqual(legacy);
    expect(f.layout(direct)).toMatchObject({
      query: { sql: expect.stringContaining('SELECT TRUE FROM') },
    });
    const invalidOnMain =
      'SELECT CASE WHEN EXISTS (SELECT * FROM I NATURAL JOIN Y) THEN ID ELSE 0 END FROM T ORDER BY ID';
    expect(() => f.run(invalidOnMain)).toThrow(/列型/);
    expect(f.metadata(invalidOnMain, f.policy)).toEqual([
      `CASE WHEN EXISTS ( SELECT * FROM "p_I" AS "NATURAL" INNER JOIN "p_Y" ) THEN "ID" ELSE 0 END`,
    ]);
    const mismatch = invalidOnMain.replace('SELECT * FROM I', 'SELECT Y.* FROM I');
    f.db.exec('UPDATE p_Y SET ID=8');
    expect(keys(f.run(mismatch), f.metadata(mismatch)[0]!)).toEqual(['2', '4', '5']);
    expect(keys(f.run(mismatch, f.policy), f.metadata(mismatch, f.policy)[0]!)).toEqual([
      '0',
      '0',
      '0',
    ]);
  } finally {
    f.db.close();
  }
});

test('D-12/D-16/D-17 real named mint and trusted replay defer only authorized invalid ordinal', async () => {
  const f = setup();
  const dispatch = vi.spyOn(isolate, 'runBoundedOperatorRead');
  const prepare = vi.spyOn(f.db, 'prepare');
  try {
    const fragment = (n: number) =>
      `ID IN (SELECT d.V FROM (SELECT a.* FROM F a JOIN I b USING(ID) ORDER BY ${n}) d)`;
    for (const mode of [undefined, f.policy]) {
      for (const operation of ['Select', 'Count']) {
        for (const n of [1, 2]) {
          const invalid = n === 2 && mode !== undefined;
          await f.withVm(mode, (run) => {
            run(
              `const op=instance.createTableOperator('${operation}','T'); op.addKeyValue('ID >=', 0); op.addWhere(${JSON.stringify(fragment(n))}); ${operation === 'Select' ? "op.setOrderBy('ID');" : ''} globalThis.probe=op;`,
            );
            f.outcome.mockClear();
            dispatch.mockClear();
            prepare.mockClear();
            expect(
              run(
                'globalThis.token=probe.getSqlText(); return [typeof token,String(token).includes("ORDER BY ' +
                  n +
                  '")];',
              ),
            ).toEqual(['object', true]);
            expect(f.outcome).not.toHaveBeenCalled();
            expect(dispatch).not.toHaveBeenCalled();
            if (invalid)
              expect(prepare.mock.calls.some(([sql]) => sql.includes('JOIN'))).toBe(false);
            prepare.mockClear();
            const result =
              operation === 'Select'
                ? '[op.getValueOf("ID"),(op.next(),op.getValueOf("ID"))]'
                : 'count';
            const read = `const count=op.execute(); if(count<0) return count; if('${operation}'==='Select')op.next(); return ${result};`;
            for (const code of [
              'const op=probe;',
              'probe.addWhere("ID=5"); const op=instance.createTableOperator(token);',
              ...(operation === 'Select'
                ? ['const op=instance.createTableOperator("Select","T"); op.setSqlText(token);']
                : []),
            ]) {
              expect(run(code + read), code).toEqual(
                invalid ? -1 : operation === 'Select' ? ['2', '4'] : 2,
              );
            }
            if (invalid) {
              expect(dispatch).not.toHaveBeenCalled();
              expect(prepare.mock.calls.some(([sql]) => sql.includes('JOIN'))).toBe(false);
              expect(f.outcome).toHaveBeenLastCalledWith({
                clause: 'ORDER BY',
                reason: 'LANG_COLUMN_OUT_OF_RANGE',
                span: { source: 'raw-sql', offset: fragment(n).lastIndexOf('2') },
              });
            } else expect(dispatch).toHaveBeenCalled();
          });
        }
      }
    }
    const request = { ...f.named(), additionalWhere: fragment(2) };
    let pending: OperatorReplay | undefined;
    executeTableOperator(f.db, f.document, { ...request, renderSql: true }, '', {
      statementPolicy: f.policy,
      capture: (plan) => {
        pending = plan;
      },
    });
    expect(pending).toHaveProperty('deferredNamed');
    expect(() => executeTableOperator(f.db, f.document, request, '', { replay: pending })).toThrow(
      /policy/,
    );
    let legacy: OperatorReplay | undefined;
    executeTableOperator(f.db, f.document, { ...request, renderSql: true }, '', {
      capture: (plan) => {
        legacy = plan;
      },
    });
    expect(legacy).toHaveProperty('query');
    expect(() =>
      executeTableOperator(f.db, f.document, request, '', {
        replay: legacy,
        statementPolicy: f.policy,
      }),
    ).toThrow(/policy/);
    expect(f.layout('SELECT 1 FROM T WHERE ' + fragment(1))).toMatchObject({
      ordinals: [{ name: 'V', position: 1 }],
    });
    const main = compileOperatorRead(f.db, f.document, 'SELECT 1 FROM T WHERE ' + fragment(1));
    expect(main.sql).toContain('ORDER BY 1');
    // Original: getSqlText only renders; execute is the SQLException boundary.
    // Durable prefix then pending and continuation write through real operator API.
    await f.withVm(f.policy, (run) => {
      f.db.exec('BEGIN');
      run(
        `globalThis.write = id=>{const op=instance.createTableOperator('Insert','T'); op.addValue('ID',id); op.addValue('NOTE','written');return op.execute();}; write(6); instance.commit();`,
      );
      f.db.exec('BEGIN');
      run(
        `write(7); const op=instance.createTableOperator('Select','T'); op.addKeyValue('ID >=',0); op.addWhere(${JSON.stringify(fragment(2))}); globalThis.bad=op;`,
      );
      const snapshot = () => [
        f.db.prepare('SELECT * FROM p_T ORDER BY ID').all(),
        f.db.prepare('SELECT * FROM xtea_app_history').all(),
        f.db.prepare('SELECT * FROM xtea_app_versions').all(),
      ];
      const before = snapshot();
      dispatch.mockClear();
      prepare.mockClear();
      expect(run('globalThis.saved=bad.getSqlText(); return typeof saved;')).toBe('object');
      expect(snapshot()).toEqual(before);
      expect(run('return bad.execute();')).toBe(-1);
      expect(snapshot()).toEqual(before);
      expect(run('return instance.createTableOperator(saved).execute();')).toBe(-1);
      expect(snapshot()).toEqual(before);
      expect(dispatch).not.toHaveBeenCalled();
      expect(prepare.mock.calls.some(([sql]) => sql.includes('JOIN'))).toBe(false);
      run('write(8); instance.commit();');
      expect(f.db.isTransaction).toBe(false);
      expect(f.db.prepare('SELECT ID FROM p_T WHERE ID>=6 ORDER BY ID').all()).toEqual([
        { ID: 6 },
        { ID: 7 },
        { ID: 8 },
      ]);
      expect(f.db.prepare('SELECT * FROM xtea_app_history').all()).toHaveLength(3);
      expect(f.db.prepare('SELECT * FROM xtea_app_versions').all()).toHaveLength(3);
    });
  } finally {
    prepare.mockRestore();
    dispatch.mockRestore();
    f.db.close();
  }
});
