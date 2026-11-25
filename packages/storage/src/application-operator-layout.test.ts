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
  bindOperatorStatementTurn,
  bindRuntimeOperatorStatements,
  consumeOperatorStatement,
  dispatchTableOperator,
  executeOperatorStatement,
  executeTableOperator,
  operatorStatementTurn,
  privateDerbyLayoutPolicy,
  privateOperatorStatementPolicy,
  type OperatorStatementTurn,
  type OperatorReplay,
  type OperatorRequest,
  type PrivateOperatorStatementPolicy,
} from './application-table-operator';
import * as isolate from './application-operator-isolate';
import { installSqlReplay } from './application-sql-replay';
import { TableEvaluators } from './application-table-evaluator';
import { guestIntrinsics, scriptHostEnvironment } from './application-script-environment';
import { registerQueryFunctions } from './application-sql';
import { StatementDiagnosticStore } from './application-statement-diagnostics';
import { bindCredentialSqlPolicy } from './connection-sql-policy';
import { operatorRefusalKind, operatorStatementRefusal } from './application-operator-input';
import {
  BoundOperatorRead,
  extremaCandidates,
  subqueryFacts,
  verifyBoundOperatorRead,
} from './application-operator-bound';

function setup() {
  const db = new DatabaseSync(':memory:');
  registerQueryFunctions(db);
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
  const inspect = (sql: string, input?: Parameters<typeof compileDerbyOperatorRead>[3]) => {
    const view = new BoundOperatorRead();
    let plan: ReturnType<typeof compileDerbyOperatorRead> | undefined;
    let error: unknown;
    try {
      plan = compileDerbyOperatorRead(db, document, sql, input, view);
    } catch (failure) {
      error = failure;
    }
    const root = view.blocks.get(0);
    if (!root) throw error ?? Error('missing binding');
    return { view, plan, error, root, diagnostics: verifyBoundOperatorRead(view) };
  };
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
    turn?: OperatorStatementTurn,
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
    define('__table', (json) => {
      const input = JSON.parse(json) as OperatorRequest;
      return turn
        ? dispatchTableOperator(db, document, input, 'layout', () => {}, turn)
        : executeTableOperator(db, document, input, 'layout', { statementPolicy: mode });
    });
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
    installSqlReplay(vm, db, document, 'layout', evaluators, (work) => work(), turn, mode);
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
  function activate(verifyAll = true) {
    const diagnostics = new StatementDiagnosticStore(':memory:');
    const record = diagnostics.createRecord();
    const turn = { policy: privateOperatorStatementPolicy(db, verifyAll), record };
    const unbind = bindOperatorStatementTurn(db, turn);
    return {
      turn,
      diagnostics: () => diagnostics.read(record.id),
      close: () => {
        unbind();
        diagnostics.close();
      },
      run: (sqlText: string) =>
        consumeOperatorStatement(
          executeOperatorStatement(
            db,
            document,
            { ...named(), sqlText, sqlConstructor: true },
            'layout',
            turn,
            { rawRows: true },
          ),
          turn,
          () => {},
        ),
      withVm: <R>(use: (run: (sql: string) => unknown) => R) => withVm(undefined, use, turn),
    };
  }
  function activateRuntime() {
    const notice = vi.fn<(message: string) => void>();
    const close = bindRuntimeOperatorStatements(db, notice);
    const turn = operatorStatementTurn(db)!;
    return {
      notice,
      close,
      withVm: <R>(use: (run: (sql: string) => unknown) => R) => withVm(undefined, use, turn),
    };
  }
  return {
    db,
    document,
    table,
    run,
    metadata,
    policy,
    outcome,
    layout,
    inspect,
    named,
    withVm,
    activate,
    activateRuntime,
  };
}

test('RV-01 installed authority follows FROM occurrences, not a global name match', async () => {
  const f = setup();
  f.table(
    'People',
    [
      ['IDUSER', 'INTEGER'],
      ['TXPASSWORD', 'VARCHAR'],
    ],
    'p_People',
  );
  f.table(
    'Orders',
    [
      ['ID', 'INTEGER'],
      ['USER_ID', 'INTEGER'],
      ['TXPASSWORD', 'VARCHAR'],
    ],
    'p_Orders',
  );
  f.table('PeopleView', [['LABEL', 'VARCHAR']], 'p_view');
  f.db.exec(`CREATE TABLE p_People(IDUSER INTEGER PRIMARY KEY, TXPASSWORD TEXT);
    CREATE TABLE p_Orders(ID INTEGER PRIMARY KEY, USER_ID INTEGER, TXPASSWORD TEXT);
    INSERT INTO p_People VALUES(1, 'credential');
    INSERT INTO p_Orders VALUES(2,1,'business');
    CREATE VIEW p_view AS SELECT TXPASSWORD AS LABEL FROM p_People;`);
  f.document.attributes.UserTable = 'People';
  bindCredentialSqlPolicy(f.db, f.document, true);
  const active = f.activateRuntime();
  const dispatch = vi.spyOn(isolate, 'runBoundedOperatorRead');
  const prepare = vi.spyOn(f.db, 'prepare');
  try {
    const from = 'FROM Orders o JOIN People p ON o.USER_ID=p.IDUSER';
    const run = (sql: string) =>
      active.withVm((evalScript) =>
        evalScript(`const op=instance.createTableOperator('Select','Orders');
        op.setSqlText(${JSON.stringify(sql)}); const result = op.execute();
        return result < 0 ? result : [result, op.next(), op.getValueOf('TXPASSWORD')];`),
      );
    expect(f.run('SELECT o.TXPASSWORD ' + from)).toEqual([{ TXPASSWORD: 'business' }]);
    expect(await run('SELECT o.TXPASSWORD ' + from)).toEqual([1, true, 'business']);
    expect(await run('SELECT o.TXPASSWORD, MAX(o.ID) AS H ' + from)).toBe(-1);
    expect(active.notice).toHaveBeenCalledTimes(1);
    expect(active.notice).toHaveBeenCalledWith(
      expect.stringContaining('invalid-col-ref-non-grouped-select-list'),
    );
    active.notice.mockClear();
    dispatch.mockClear();
    prepare.mockClear();
    for (const [sql, reason] of [
      ['SELECT p.TXPASSWORD ' + from, /TXPASSWORD.*prohibited/i],
      [
        'SELECT o.ID ' + from + ' WHERE p.TXPASSWORD IS NOT NULL ORDER BY 2',
        /TXPASSWORD.*prohibited/i,
      ],
      ['SELECT o.* ' + from + ' ORDER BY p.TXPASSWORD, 9', /TXPASSWORD.*prohibited/i],
      ['SELECT LABEL FROM PeopleView ORDER BY 2', /TXPASSWORD.*prohibited/i],
      [
        'SELECT ID FROM Orders UNION ALL SELECT IDUSER FROM People p ORDER BY p.TXPASSWORD',
        /保護された項目/,
      ],
      [
        "SELECT p.IDUSER FROM People p WHERE 'a'=(SELECT MAX(NOTE) FROM T GROUP BY p.TXPASSWORD)",
        /TXPASSWORD.*prohibited/i,
      ],
      ['SELECT p.TXPASSWORD, ROW_NUMBER() OVER (ORDER BY p.IDUSER) AS N ' + from, /保護された項目/],
    ] as const)
      await expect(run(sql), sql).rejects.toThrow(reason);
    expect(active.notice).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
    expect(
      prepare.mock.calls.filter(([sql]) => /(?:\bJOIN\b|ORDER BY 2|ROW_NUMBER)/i.test(sql)),
    ).toEqual([]);
  } finally {
    dispatch.mockRestore();
    prepare.mockRestore();
    active.close();
    f.db.close();
  }
});

test('RV-02 global aggregate staging retains the final routed integer and DATE projection keys', async () => {
  const f = setup();
  f.document.tables
    .find(({ id }) => id === 'T')!
    .fields.push({ ...newField('DAY', 'Day'), type: 'DATE', size: 10 });
  f.db.exec("ALTER TABLE p_T ADD COLUMN DAY TEXT; UPDATE p_T SET DAY='2026-11-24'");
  const active = f.activate();
  try {
    for (const [field, value] of [
      ['ID', '2'],
      ['DAY', '2026-11-24'],
    ] as const) {
      const sql = `SELECT MIN(T.${field}) FROM T HAVING COUNT(*)>0`;
      const key = `MIN ( "p_T" . ${field} )`;
      const view = new BoundOperatorRead();
      const compiled = compileDerbyOperatorRead(f.db, f.document, sql, undefined, view, {});
      expect(f.metadata(sql)).toEqual([key]);
      expect(view.blocks.get(0)?.visible[0]).toMatchObject({ publicName: key });
      if (compiled.kind !== 'query') throw Error(compiled.diagnostic.reason);
      expect(
        withOperatorReadAuthorization(
          f.db,
          f.document,
          () =>
            f.db
              .prepare(compiled.query.sql)
              .columns()
              .map(({ name }) => name),
          compiled.query.ctes,
        ),
      ).toEqual([key]);
      expect(active.run(sql)).toEqual(f.run(sql));
      expect(active.run(sql)).toEqual([{ [key]: value }]);
      await active.withVm((run) =>
        expect(
          run(`const op=instance.createTableOperator(${JSON.stringify(sql)});
        op.next(); return op.getValueOf(${JSON.stringify(key)});`),
        ).toBe(value),
      );
    }
  } finally {
    active.close();
    f.db.close();
  }
});

test('RV-03 Derby ORDER candidates distinguish delimited aliases and stop at the current relation', () => {
  const f = setup();
  const active = f.activate();
  try {
    const quoted = 'SELECT ID AS X,K AS "id",MAX(NOTE) AS H FROM A GROUP BY ID,K ORDER BY ';
    expect(keys(active.run(quoted + 'ID'), 'X')).toEqual(['1', '2', '3']);
    expect(keys(active.run(quoted + '"id"'), 'X')).toEqual(['3', '2', '1']);
    expect(active.run(quoted.replace('AS "id"', 'AS id') + 'ID')).toBe(-1);
    const derived =
      'SELECT d.K,d.ID,MAX(d.NOTE) AS H FROM (SELECT ID AS K,K AS ID,NOTE FROM A) d GROUP BY d.K,d.ID ORDER BY ';
    expect(keys(active.run(derived + 'ID'), 'K')).toEqual(['3', '2', '1']);
    expect(keys(active.run(derived + 'K'), 'K')).toEqual(['1', '2', '3']);
    const cte =
      'WITH d(K,"id",NOTE) AS (SELECT ID,K,NOTE FROM A) SELECT d.K AS ID,d."id" AS V,MAX(d.NOTE) AS H FROM d GROUP BY d.K,d."id" ORDER BY ';
    expect(keys(active.run(cte + 'ID'), 'ID')).toEqual(['1', '2', '3']);
    expect(keys(active.run(cte + '"id"'), 'ID')).toEqual(['3', '2', '1']);
    const onlyDelimited = 'SELECT d."id" AS V FROM (SELECT K AS "id" FROM A) d ORDER BY ';
    expect(keys(active.run(onlyDelimited + 'd."id"'), 'V')).toEqual(['10', '20', '30']);
    expect(active.run(onlyDelimited + 'd.ID')).toBe(-1);
    expect(active.diagnostics().map(({ reason }) => reason)).toEqual([
      'duplicate-column-for-order-by',
      'column-not-found',
    ]);
  } finally {
    active.close();
    f.db.close();
  }
});

test('RV-04 D-06, block-local U6 and general 1c validation are independent', () => {
  const f = setup();
  const numeric = 'SELECT ID,MAX(ID) AS H FROM T';
  const distinct = 'SELECT ID,MAX(DISTINCT NOTE) AS H FROM T';
  const plain = 'SELECT ID,MAX(NOTE) AS H FROM T';
  const nested = numeric + ' WHERE EXISTS (SELECT MAX(NOTE) FROM T)';
  const joined = 'SELECT a.* FROM F a JOIN I USING(ID) ORDER BY ';
  try {
    const u6 = f.activate(false);
    try {
      for (const sql of [numeric, distinct, nested, 'SELECT ID,MAX(ID) AS H FROM T GROUP BY 1'])
        expect(u6.run(sql), sql).toEqual(f.run(sql));
      expect(
        u6.run("SELECT ID,MAX(ID) AS H,'x' AS L FROM T UNION ALL SELECT 9,9,MAX(NOTE) FROM T"),
      ).toEqual([
        { ID: '5', H: '5', L: 'x' },
        { ID: '9', H: '9', L: 'a' },
      ]);
      expect(u6.run(plain)).toBe(-1);
      expect(u6.run('SELECT ID FROM T HAVING MAX(NOTE) IS NOT NULL')).toBe(-1);
      expect(u6.run('SELECT ID FROM T ORDER BY MAX(NOTE)')).toBe(-1);
      expect(u6.run("SELECT 1 AS N FROM T HAVING MAX(NOTE)='a'")).toEqual([{ N: '1' }]);
      expect(u6.run(joined + '1')).toEqual([{ V: '2' }, { V: '4' }]);
      expect(u6.run(joined + '2')).toBe(-1);
      expect(u6.diagnostics().map(({ reason }) => reason)).toEqual([
        'invalid-col-ref-non-grouped-select-list',
        'invalid-col-ref-non-grouped-select-list',
        'invalid-col-ref-non-grouped-select-list',
        'order-column-position',
      ]);
    } finally {
      u6.close();
    }
    const both = f.activate();
    try {
      for (const sql of [numeric, distinct, plain, nested]) expect(both.run(sql), sql).toBe(-1);
      expect(both.run(joined + '1')).toEqual([{ V: '2' }, { V: '4' }]);
      expect(both.run(joined + '2')).toBe(-1);
      expect(both.diagnostics()).toHaveLength(5);
    } finally {
      both.close();
    }
  } finally {
    f.db.close();
  }
});

test.each(['authorized', 'revoked'] as const)(
  'RV-05 activated 1c Count replay of a D-17 ordinal: %s',
  async (grant) => {
    const f = setup();
    const active = f.activateRuntime();
    const dispatch = vi.spyOn(isolate, 'runBoundedOperatorRead');
    const prepare = vi.spyOn(f.db, 'prepare');
    try {
      const where = 'ID IN (SELECT d.V FROM (SELECT a.* FROM F a JOIN I b USING(ID) ORDER BY 2) d)';
      const targetPrepares = () =>
        prepare.mock.calls.filter(([sql]) => /SELECT COUNT\(\*\) AS n FROM "p_T"|JOIN/i.test(sql));
      const write = (id: number) =>
        `const w=instance.createTableOperator('Insert','T'); w.addValue('ID',${id}); w.addValue('NOTE','written'); w.execute();`;
      await active.withVm((run) => {
        if (grant === 'authorized') {
          f.db.exec('BEGIN');
          run(write(6) + 'instance.commit();');
          f.db.exec('BEGIN');
          run(write(7));
          expect(
            run(`const c=instance.createTableOperator('Count','T'); c.addKeyValue('ID >=',0);
          c.addWhere(${JSON.stringify(where.replace('BY 2', 'BY 1'))}); return c.execute();`),
          ).toBe(2);
          expect(dispatch).toHaveBeenCalledOnce();
          expect(targetPrepares()).toHaveLength(1);
        }
        dispatch.mockClear();
        prepare.mockClear();
        expect(
          run(`const c=instance.createTableOperator('Count','T'); c.addKeyValue('ID >=',0);
        c.addWhere(${JSON.stringify(where)}); globalThis.count=c; globalThis.token=c.getSqlText(); return typeof token;`),
        ).toBe('object');
        expect(active.notice).not.toHaveBeenCalled();
        expect(dispatch).not.toHaveBeenCalled();
        expect(targetPrepares()).toEqual([]);
        if (grant === 'revoked') {
          const source = f.document.tables.find(({ id }) => id === 'F')!;
          source.fields = source.fields.filter(({ id }) => id !== 'V');
          expect(() => run('return instance.createTableOperator(token).execute();')).toThrow(
            /\.V.*prohibited/i,
          );
          expect(() => run('return count.execute();')).toThrow(/\.V.*prohibited/i);
          expect(active.notice).not.toHaveBeenCalled();
        } else {
          expect(run('return count.execute();')).toBe(-1);
          expect(run('return instance.createTableOperator(token).execute();')).toBe(-1);
          expect(active.notice).toHaveBeenCalledTimes(2);
          for (const [message] of active.notice.mock.calls) {
            expect(message).toContain(
              `order-column-position、位置 ${where.lastIndexOf('2') + 1}、`,
            );
          }
          expect(f.db.isTransaction).toBe(true);
        }
        expect(dispatch).not.toHaveBeenCalled();
        expect(targetPrepares()).toEqual([]);
        if (grant === 'authorized') {
          run(write(8) + 'instance.commit();');
          expect(f.db.isTransaction).toBe(false);
          expect(f.db.prepare('SELECT ID FROM p_T WHERE ID>=6 ORDER BY ID').all()).toEqual([
            { ID: 6 },
            { ID: 7 },
            { ID: 8 },
          ]);
          expect(f.db.prepare('SELECT * FROM xtea_app_history').all()).toHaveLength(3);
          expect(
            f.db.prepare('SELECT record_key FROM xtea_app_versions ORDER BY record_key').all(),
          ).toEqual([{ record_key: '["6"]' }, { record_key: '["7"]' }, { record_key: '["8"]' }]);
        }
      });
    } finally {
      prepare.mockRestore();
      dispatch.mockRestore();
      active.close();
      if (f.db.isTransaction) f.db.exec('ROLLBACK');
      f.db.close();
    }
  },
);

test('U6 activated statement contract preserves keys and uses Derby extrema in every clause', async () => {
  const f = setup();
  const active = f.activate();
  try {
    const where = ' FROM T WHERE ID<5';
    expect(f.run(`SELECT MIN(NOTE) AS L,MAX(NOTE) AS H${where}`)).toEqual([{ L: 'a', H: 'a\t' }]);
    for (const [projection, expected] of [
      ['MIN(NOTE)', 'a\t'],
      ['max( note )', 'a'],
      ['MIN("NOTE")', 'a\t'],
      ['MIN(T.NOTE)', 'a\t'],
      ['MAX(NOTE) AS H', 'a'],
      ['DISTINCT MIN(NOTE)', 'a\t'],
      ['MAX(DISTINCT NOTE)', 'a'],
      ["MAX(NOTE) || 'x'", 'ax'],
      ["MAX(CASE WHEN EXISTS (SELECT * FROM I JOIN Y USING(ID)) THEN NOTE ELSE 'z' END)", 'a'],
    ] as const) {
      const sql = `SELECT ${projection}${where}`;
      const [name] = f.metadata(sql);
      const view = new BoundOperatorRead();
      const compiled = compileDerbyOperatorRead(f.db, f.document, sql, undefined, view, {});
      expect(compiled, sql).toMatchObject({ kind: 'query' });
      expect(view.blocks.get(0)?.visible[0]?.publicName).toBe(name);
      if (compiled.kind !== 'query') throw new Error('Expected SQL');
      withOperatorReadAuthorization(
        f.db,
        f.document,
        () => {
          expect(
            f.db
              .prepare(compiled.query.sql)
              .columns()
              .map((column) => column.name),
          ).toEqual([name]);
        },
        compiled.query.ctes,
      );
      expect(active.run(sql), sql).toEqual([{ [name!]: expected }]);
    }
    expect(active.run('SELECT MIN(d.NOTE) FROM T d WHERE ID<5')).toEqual([
      { [f.metadata('SELECT MIN(d.NOTE) FROM T d WHERE ID<5')[0]!]: 'a\t' },
    ]);
    expect(active.run('SELECT d."MIN ( NOTE )" FROM (SELECT MIN(NOTE) FROM T) d')).toEqual([
      { 'MIN ( NOTE )': 'a\t' },
    ]);
    expect(active.run('WITH c(H) AS (SELECT MIN(NOTE) FROM T) SELECT c.H FROM c')).toEqual([
      { H: 'a\t' },
    ]);
    expect(
      active.run('SELECT MIN(NOTE) FROM T UNION ALL SELECT MAX(NOTE) AS OTHER FROM T'),
    ).toEqual([{ 'MIN ( NOTE )': 'a\t' }, { 'MIN ( NOTE )': 'a' }]);
    expect(
      active.run('SELECT ID FROM T WHERE NOTE=(SELECT MAX(NOTE) FROM T WHERE ID<5) AND ID<5'),
    ).toEqual([{ ID: '2' }]);
    expect(active.run('SELECT MIN(NOTE) AS L,MAX(NOTE) AS H FROM T WHERE ID=5')).toEqual([
      { L: null, H: null },
    ]);
    expect(active.run('SELECT MIN(ID) AS L,MAX(ID) AS H FROM T')).toEqual([{ L: '2', H: '5' }]);
    expect(active.run('SELECT MIN(N,10) AS N FROM Q ORDER BY ID')).toEqual([
      { N: '2' },
      { N: '10' },
    ]);
    const decimals = 'SELECT MIN(N) AS L,MAX(N) AS H FROM Q';
    expect(active.run(decimals)).toEqual([{ L: '2', H: '10' }]);
    expect(active.run(decimals)).toEqual(f.run(decimals));
    const window = 'OVER(ORDER BY ID ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)';
    const running = `SELECT MIN(NOTE) ${window} AS L,MAX(NOTE) ${window} AS H FROM T ORDER BY ID`;
    expect(active.run(running)).toEqual([
      { L: 'a', H: 'a' },
      { L: 'a', H: 'a\t' },
      { L: 'a', H: 'a\t' },
    ]);
    expect(active.run(running)).toEqual(f.run(running));
    for (const sql of [
      'SELECT d.* FROM (SELECT MIN(T.NOTE) FROM T AS T) d JOIN I ON I.ID=1',
      'SELECT d.* FROM (SELECT MIN(T.NOTE) FROM T) d JOIN T AS T ON T.ID=2',
      'SELECT d.* FROM (SELECT MIN(NOTE) FROM T UNION ALL SELECT MAX(NOTE) AS OTHER FROM T) d',
    ]) {
      const [name] = f.metadata(sql);
      expect(active.run(sql), sql).toEqual([
        { [name!]: 'a\t' },
        ...(sql.includes('UNION') ? [{ [name!]: 'a' }] : []),
      ]);
    }
    await active.withVm((run) => {
      expect(
        run(`const op=instance.createTableOperator('SELECT MIN(NOTE),MAX(NOTE) FROM T'); op.next();
        return [op.getValueOf('MIN ( NOTE )'),op.getValueOf('MAX ( NOTE )')];`),
      ).toEqual(['a', 'a']);
      expect(
        run(`const op=instance.createTableOperator('SELECT MIN(NOTE) AS "XTEA_EXTREMA_LABEL:?" FROM T'); op.next();
        return op.getValueOf('XTEA_EXTREMA_LABEL:?');`),
      ).toBe('a');
      for (const [extremum, count] of [
        ['MIN', 3],
        ['MAX', 0],
      ] as const) {
        const fragment = `AND (SELECT ${extremum}(NOTE) FROM T)='a\t'`;
        expect(
          run(`const op=instance.createTableOperator('Select','T'); op.addKeyValue('ID >=',0);
          op.addWhere(${JSON.stringify(fragment)}); const sql=op.getSqlText(); const selected=[];
          for (const read of [op,instance.createTableOperator(sql)]) {
            read.execute(); const ids=[]; while(read.next()) ids.push(read.getValueOf('ID')); selected.push(ids);
          } return selected;`),
        ).toEqual(Array.from({ length: 2 }, () => (count ? ['2', '4', '5'] : [])));
        expect(
          run(`const op=instance.createTableOperator('Count','T'); op.addKeyValue('ID >=',0);
          op.addWhere(${JSON.stringify(fragment)}); return [op.execute(),instance.createTableOperator(op.getSqlText()).execute()];`),
        ).toEqual([count, count]);
      }
    });
    expect(active.diagnostics()).toEqual([]);
    const request = { ...f.named(), additionalWhere: "(SELECT MAX(NOTE) FROM T)='a'" };
    let replay: OperatorReplay | undefined;
    executeTableOperator(f.db, f.document, { ...request, renderSql: true }, 'layout', {
      statementPolicy: active.turn.policy,
      capture: (plan) => {
        replay = plan;
      },
    });
    expect(replay).toHaveProperty('query');
    expect(() => executeTableOperator(f.db, f.document, request, 'layout', { replay })).toThrow(
      /statement policy/,
    );
    expect(() =>
      executeTableOperator(f.db, f.document, request, 'layout', {
        replay,
        statementPolicy: active.turn.policy,
      }),
    ).toThrow(/statement policy/);
    expect(
      executeOperatorStatement(f.db, f.document, request, 'layout', active.turn, { replay }),
    ).toMatchObject({ kind: 'success', value: [{ ID: '2' }, { ID: '4' }, { ID: '5' }] });
  } finally {
    active.close();
    f.db.close();
  }
});

test('U6 activated grouping, hidden aggregates, and D-06 composition', () => {
  const f = setup();
  const active = f.activate();
  try {
    const shape =
      'SELECT a.*,MAX(b.LABEL) AS H FROM A a JOIN B b USING(ID,K) GROUP BY a.NOTE ORDER BY 1';
    f.db.exec(
      "UPDATE p_A SET NOTE='one'; UPDATE p_B SET LABEL=CASE ID WHEN 2 THEN 'a'||char(9) ELSE 'a' END",
    );
    expect(f.metadata(shape)).toEqual(['NOTE', 'ID', 'K', 'H']);
    expect(active.run(shape)).toEqual([{ NOTE: 'one', H: 'a' }]);
    expect(active.run('SELECT a.* FROM F a JOIN I b USING(ID) ORDER BY 1')).toEqual([
      { V: '2' },
      { V: '4' },
    ]);
    expect(active.run('SELECT * FROM A NATURAL JOIN B ORDER BY 1')).toEqual([
      { ID: '1', K: '30', NOTE: 'one', LABEL: 'a' },
      { ID: '2', K: '20', NOTE: 'one', LABEL: 'a\t' },
      { ID: '3', K: '10', NOTE: 'one', LABEL: 'a' },
    ]);
    expect(active.run(shape.replace('a.*,', 'a.ID,a.*,'))).toBe(-1);
    expect(
      active.run(
        'SELECT T.ID+1 AS I,MAX(NOTE) AS H FROM T GROUP BY ID+1 HAVING ID+1>3 ORDER BY ID+1',
      ),
    ).toEqual([
      { I: '5', H: 'a\t' },
      { I: '6', H: null },
    ]);
    for (const constant of ['1', '0', '(1)', '-1', '2147483648']) {
      expect(active.run(`SELECT MAX(NOTE) AS H FROM T GROUP BY ${constant}`), constant).toEqual([
        { H: 'a' },
      ]);
      expect(
        active.run(`SELECT MAX(NOTE) AS H FROM T WHERE ID<0 GROUP BY ${constant}`),
        constant,
      ).toEqual([]);
    }
    expect(
      active.run('SELECT NOTE,MIN(NOTE) AS L,MAX(NOTE) AS H FROM T GROUP BY NOTE ORDER BY NOTE'),
    ).toEqual([
      { NOTE: 'a\t', L: 'a\t', H: 'a\t' },
      { NOTE: 'a', L: 'a', H: 'a' },
      { NOTE: null, L: null, H: null },
    ]);
    expect(active.run('SELECT MAX(NOTE) AS ID FROM T GROUP BY NOTE ORDER BY ID')).toEqual([
      { ID: 'a\t' },
      { ID: 'a' },
      { ID: null },
    ]);
    expect(
      keys(active.run('SELECT ID AS X,MAX(NOTE) AS H FROM T GROUP BY ID ORDER BY ID DESC'), 'X'),
    ).toEqual(['5', '4', '2']);
    expect(
      keys(
        active.run('SELECT ID AS X,ID AS ID,MAX(NOTE) AS H FROM T GROUP BY ID ORDER BY ID DESC'),
        'X',
      ),
    ).toEqual(['5', '4', '2']);
    const group =
      'SELECT d.*,MAX(d.NOTE) AS H FROM (SELECT ID,NOTE FROM T) d GROUP BY d.ID,d.NOTE ORDER BY d.ID';
    const grouped = [
      { ID: '2', NOTE: 'a', H: 'a' },
      { ID: '4', NOTE: 'a\t', H: 'a\t' },
      { ID: '5', NOTE: null, H: null },
    ];
    expect(active.run(group)).toEqual(grouped);
    expect(active.run(group.replace('d.*', '*'))).toEqual(grouped);
    expect(
      active.run(
        "SELECT O.ID FROM T O WHERE O.ID=2 AND 'a'=(SELECT MAX(I.NOTE) FROM T I GROUP BY I.ID HAVING MAX(I.NOTE)='a' AND O.ID=2)",
      ),
    ).toEqual([{ ID: '2' }]);
    expect(
      active.run(
        'SELECT MAX(t.NOTE) AS H FROM T t GROUP BY t.ID HAVING EXISTS(SELECT 1 FROM I u WHERE u.ID=t.ID)',
      ),
    ).toEqual([{ H: 'a' }]);
    expect(
      active.run('SELECT MAX(NOTE) AS H,(SELECT u.ID FROM I u WHERE u.ID=1) AS N FROM T'),
    ).toEqual([{ H: 'a', N: '1' }]);
    for (const sql of [
      "SELECT 1 AS N FROM T HAVING MAX(NOTE)='a'",
      'SELECT 1 AS N FROM T ORDER BY MAX(NOTE)',
      'SELECT 1 AS N FROM T WHERE ID<0 ORDER BY MAX(NOTE)',
      'SELECT 1 AS N FROM T WHERE ID<0 HAVING MAX(NOTE) IS NULL',
      'SELECT d.N FROM (SELECT 1 AS N FROM T ORDER BY MAX(NOTE)) d',
      'SELECT 1 AS N FROM T HAVING 1=1',
    ])
      expect(active.run(sql), sql).toEqual([{ N: '1' }]);
    expect(active.run("SELECT 1 AS N FROM T WHERE ID<0 HAVING MAX(NOTE)='a'")).toEqual([]);
    expect(active.run('SELECT +MAX(N) AS H FROM Q HAVING 1=1')).toEqual([{ H: '10' }]);
    expect(
      active.run(
        'SELECT 1 AS N,ROW_NUMBER() OVER () AS R FROM T HAVING MAX(NOTE) IS NOT NULL ORDER BY R',
      ),
    ).toEqual([{ N: '1', R: '1' }]);
    f.db.exec("INSERT INTO p_T VALUES(6,'a'||char(10)),(8,'a'||char(8))");
    const ordered =
      'SELECT (ID<6) AS G,MIN(NOTE) AS L FROM T GROUP BY (ID<6) ORDER BY MAX(NOTE) DESC';
    expect(keys(active.run(ordered), 'G')).toEqual(['1', '0']);
    expect(keys(active.run(ordered.replace(',MIN(NOTE) AS L', '')), 'G')).toEqual(['1', '0']);
    expect(active.diagnostics().map(({ reason }) => reason)).toEqual([
      'invalid-col-ref-grouped-select-list',
    ]);
  } finally {
    active.close();
    f.db.close();
  }
});

test('U6 activated compile refusals append diagnostics without prepare, dispatch or rewind', async () => {
  const f = setup();
  const active = f.activate();
  const dispatch = vi.spyOn(isolate, 'runBoundedOperatorRead');
  const prepare = vi.spyOn(f.db, 'prepare');
  try {
    const invalid = [
      ['SELECT ID,MAX(NOTE) AS H FROM T', 'ID', 'invalid-col-ref-non-grouped-select-list'],
      ['SELECT ID+1,MAX(NOTE) AS H FROM T', 'ID', 'invalid-col-ref-non-grouped-select-list'],
      ['SELECT ID,MAX(ID) AS H FROM T', 'ID,', 'invalid-col-ref-non-grouped-select-list'],
      ['SELECT ID,MAX(DISTINCT NOTE) AS H FROM T', 'ID', 'invalid-col-ref-non-grouped-select-list'],
      [
        'SELECT ID,MAX(DISTINCT NOTE) AS H,MIN(NOTE) AS L FROM T',
        'ID',
        'invalid-col-ref-non-grouped-select-list',
      ],
      ['SELECT ID,MAX(NOTE) AS H FROM T GROUP BY 1', 'ID', 'invalid-col-ref-grouped-select-list'],
      [
        'SELECT d.*,MAX(NOTE) AS H FROM (SELECT ID,NOTE FROM T) d GROUP BY NOTE',
        'd.*',
        'invalid-col-ref-grouped-select-list',
      ],
      [
        'SELECT b.ID,MAX(a.NOTE) AS H FROM T a JOIN T b ON a.ID=b.ID GROUP BY a.ID',
        'b.ID,',
        'invalid-col-ref-grouped-select-list',
      ],
      [
        'SELECT MAX(NOTE) AS ID FROM T GROUP BY NOTE HAVING ID=1',
        'ID=1',
        'invalid-col-having-clause',
      ],
      [
        'SELECT MAX(NOTE) AS H FROM T GROUP BY NOTE HAVING H IS NULL',
        'H IS NULL',
        'column-not-found',
      ],
      [
        'SELECT MAX(NOTE) AS H FROM T GROUP BY NOTE ORDER BY ID',
        'ID',
        'invalid-col-ref-grouped-select-list',
      ],
      [
        'SELECT MAX(NOTE) AS ID FROM T GROUP BY NOTE ORDER BY ID+1',
        'ID+1',
        'invalid-col-ref-grouped-select-list',
      ],
      ['SELECT MAX(NOTE) AS H FROM T GROUP BY NOTE ORDER BY 2', '2', 'order-column-position'],
      [
        'SELECT a.ID AS X,b.ID AS ID,MAX(a.NOTE) AS H FROM T a JOIN T b ON 1=1 GROUP BY a.ID,b.ID ORDER BY ID',
        'ID',
        'duplicate-column-for-order-by',
      ],
      ['SELECT a.* FROM I a JOIN J b USING(ID)', 'a.*', 'empty-column-list'],
      [
        'SELECT MAX(NOTE),(SELECT MAX(u.ID) FROM I u) FROM T',
        '(SELECT MAX(u.ID)',
        'invalid-non-grouped-select-list',
      ],
      [
        "SELECT O.ID FROM T O WHERE 'a'=(SELECT MAX(I.NOTE) FROM T I GROUP BY I.ID+O.ID)",
        'O.ID)',
        'column-not-found',
      ],
      [
        'SELECT MAX(t.NOTE) FROM T t GROUP BY t.ID HAVING EXISTS(SELECT 1 FROM I u WHERE u.ID=t.NOTE)',
        't.NOTE)',
        'invalid-col-having-clause',
      ],
    ] as const;
    for (const [sql, token, reason] of invalid) {
      expect(active.run(sql), sql).toBe(-1);
      expect(active.diagnostics().at(-1), sql).toMatchObject({
        reason,
        position: sql.lastIndexOf(token) + 1,
      });
    }
    expect(active.diagnostics()).toHaveLength(invalid.length);
    expect(dispatch).not.toHaveBeenCalled();
    expect(prepare.mock.calls.filter(([sql]) => /MAX\s*\(|JOIN\s+/i.test(sql))).toEqual([]);
    await active.withVm((run) => {
      const fragment =
        'ID IN (SELECT d.V FROM (SELECT a.* FROM F a JOIN I b USING(ID) ORDER BY 2) d)';
      const write = (id: number) =>
        `const w=instance.createTableOperator('Insert','T'); w.addValue('ID',${id}); w.addValue('NOTE','written'); w.execute();`;
      f.db.exec('BEGIN');
      run(write(6) + 'instance.commit();');
      f.db.exec('BEGIN');
      run(write(7));
      run(
        `const op=instance.createTableOperator('Select','T'); op.addKeyValue('ID >=',0); op.addWhere(${JSON.stringify(fragment)}); globalThis.op=op;`,
      );
      prepare.mockClear();
      dispatch.mockClear();
      expect(run('globalThis.saved=op.getSqlText(); return typeof saved;')).toBe('object');
      expect(active.diagnostics()).toHaveLength(invalid.length);
      expect(
        run('return [op.execute(),instance.createTableOperator(saved).execute(),op.next()];'),
      ).toEqual([-1, -1, false]);
      expect(active.diagnostics().slice(invalid.length)).toEqual(
        Array.from({ length: 3 }, () =>
          expect.objectContaining({
            reason: 'order-column-position',
            position: fragment.lastIndexOf('2') + 1,
          }),
        ),
      );
      expect(dispatch).not.toHaveBeenCalled();
      expect(prepare.mock.calls.filter(([sql]) => /JOIN\s+/.test(sql))).toEqual([]);
      run(
        `const cur=instance.createTableOperator('SELECT ID FROM T ORDER BY ID'); cur.next(); globalThis.cur=cur;`,
      );
      dispatch.mockClear();
      prepare.mockClear();
      expect(
        run(`cur.setSqlText('SELECT ID,MAX(NOTE) AS H FROM T');
        return [cur.execute(),cur.getValueOf('ID'),cur.next(),cur.getValueOf('ID')];`),
      ).toEqual([-1, '2', true, '4']);
      expect(active.diagnostics().at(-1)).toMatchObject({
        reason: 'invalid-col-ref-non-grouped-select-list',
        position: 8,
      });
      expect(dispatch).not.toHaveBeenCalled();
      expect(prepare.mock.calls.filter(([sql]) => /MAX\s*\(/i.test(sql))).toEqual([]);
      expect(f.db.isTransaction).toBe(true);
      run(write(8) + 'instance.commit();');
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
    active.close();
    if (f.db.isTransaction) f.db.exec('ROLLBACK');
    f.db.close();
  }
});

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
    expect(f.run(query, undefined, 'count')).toBe(1);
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

    const constant = 'SELECT d.* FROM (SELECT ID, 42 FROM F) d JOIN I USING(ID) ORDER BY 1';
    expect(f.metadata(constant)).toEqual(['ID', '42']);
    expect(f.metadata(constant, f.policy)).toEqual(['42']);
    expect(f.run(constant, f.policy)).toEqual([{ '42': '42' }, { '42': '42' }]);
    const computed = `SELECT d.* FROM (SELECT ID, CASE WHEN ID>0 THEN NOTE ELSE 'z' END FROM T) d JOIN I USING(ID)`;
    const caseKey = `CASE WHEN "ID" > 0 THEN "NOTE" ELSE 'z' END`;
    expect(f.metadata(computed)).toEqual(['ID', caseKey]);
    expect(f.metadata(computed, f.policy)).toEqual([caseKey]);
    expect(f.run(computed, f.policy)).toEqual([{ [caseKey]: 'a' }]);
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
    await f.withVm(f.policy, (run) =>
      expect(
        run(`const op=instance.createTableOperator(${JSON.stringify(decimal)});
        op.execute(); op.next(); const first=op.getValueOf('N'); op.next();
        return [first instanceof DecimalBox, String(first), String(op.getValueOf('N'))];`),
      ).toEqual([true, '2.00', '10.00']),
    );
    const bytes = decimal.replace('ORDER BY 1', 'ORDER BY 2');
    const dispatch = vi.spyOn(isolate, 'runBoundedOperatorRead');
    const prepare = vi.spyOn(f.db, 'prepare');
    try {
      expect(() => f.run(bytes, f.policy)).toThrow(
        new RegExp(`ORDER BY.*位置 ${bytes.lastIndexOf('2') + 1}`),
      );
      expect(dispatch).not.toHaveBeenCalled();
      expect(prepare.mock.calls.filter(([sql]) => sql.includes('JOIN'))).toEqual([]);
    } finally {
      prepare.mockRestore();
      dispatch.mockRestore();
    }
    f.db.exec(`UPDATE p_Q SET N=CASE ID WHEN 1 THEN '10.00' ELSE '2.00' END`);
    const set =
      'SELECT q.* FROM Q q JOIN I i USING(ID) WHERE q.ID=1 UNION ALL SELECT y.N,y.BYTES FROM Q y WHERE y.ID=2 ORDER BY 1';
    expect(f.layout(set)).toMatchObject({ kind: 'query', ordinals: [{ position: 1, name: 'N' }] });
    expect(keys(f.run(set, f.policy), 'N')).toEqual(['2.00', '10.00']);
    expect(() => f.run(set.replace('ORDER BY 1', 'ORDER BY 2'), f.policy)).toThrow(/ORDER BY/);
  } finally {
    f.db.close();
  }
});

test('RV-U6I-02: computed-byte policy follows the expanded CTE slots', () => {
  const f = setup();
  const dispatch = vi.spyOn(isolate, 'runBoundedOperatorRead');
  const prepare = vi.spyOn(f.db, 'prepare');
  try {
    const prefix = 'WITH c(AMOUNT,BITS,ITEM_ID) AS (SELECT q.*,i.ID FROM Q q JOIN I i USING(ID)) ';
    const integer = prefix + 'SELECT ITEM_ID+1 AS V FROM c';
    expect(() => f.run(integer)).toThrow(/computed binary/); // The public lane still uses its legacy scan.
    expect(f.run(integer, f.policy)).toEqual([{ V: '2' }, { V: '3' }]);
    expect(dispatch).toHaveBeenCalledTimes(1);
    dispatch.mockClear();
    prepare.mockClear();
    const binary = prefix + 'SELECT BITS+1 AS V FROM c';
    let refusal: unknown;
    try {
      f.run(binary, f.policy);
    } catch (error) {
      refusal = error;
    }
    expect(operatorRefusalKind(refusal)).toBe('d16');
    expect(operatorStatementRefusal(refusal)).toEqual({
      source: 'raw-sql',
      kind: 'undecided',
      reason: 'computed-binary-binding',
      offset: binary.indexOf('BITS+1'),
    });
    f.document.tables
      .find((table) => table.id === 'Q')!
      .fields.push({ ...newField('MEMO', 'MEMO'), type: 'CLOB' });
    f.db.exec('ALTER TABLE p_Q ADD COLUMN MEMO TEXT');
    const mixed = 'SELECT CASE WHEN ID=1 THEN BYTES ELSE MEMO END FROM Q';
    for (const mode of [undefined, f.policy])
      expect(() => f.run(mixed, mode)).toThrow(/区分3.*computed binary/);
    expect(f.outcome).not.toHaveBeenCalled();
    expect(prepare.mock.calls.filter(([sql]) => /JOIN/.test(sql))).toEqual([]);
    expect(dispatch).not.toHaveBeenCalled();
  } finally {
    prepare.mockRestore();
    dispatch.mockRestore();
    f.db.close();
  }
});

test('RV-u6-05: finite DECIMAL RANGE refuses byte extrema before the text collector', () => {
  const f = setup();
  const dispatch = vi.spyOn(isolate, 'runBoundedOperatorRead');
  const prepare = vi.spyOn(f.db, 'prepare');
  try {
    const frame = 'OVER (ORDER BY N RANGE BETWEEN 1 PRECEDING AND CURRENT ROW)';
    const control = `SELECT MIN(N) ${frame}+1 AS V FROM Q ORDER BY ID`;
    expect(f.run(control, f.policy)).toEqual([{ V: '3' }, { V: '11' }]);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(prepare.mock.calls.some(([sql]) => sql.includes('xtea_range_eval'))).toBe(true);
    // COUNT does not forward its operand; a byte argument is still countable.
    expect(f.run(`SELECT COUNT(BYTES) ${frame}+1 AS V FROM Q ORDER BY ID`, f.policy)).toEqual([
      { V: '2' },
      { V: '2' },
    ]);
    dispatch.mockClear();
    prepare.mockClear();
    for (const fn of ['MIN', 'MAX']) {
      const sql = `SELECT ${fn}(BYTES) ${frame}+1 AS V FROM Q`;
      expect(() => f.run(sql)).toThrow(/D16\(a\)区分3.*computed binary/);
      let refusal: unknown;
      try {
        f.run(sql, f.policy);
      } catch (error) {
        refusal = error;
      }
      const offset = sql.indexOf(fn);
      if (!(refusal instanceof Error)) throw new Error('Expected a positioned RANGE refusal');
      expect(refusal.message).toMatch(new RegExp(`D16\\(a\\)区分3.*位置 ${offset + 1}）`));
      expect(operatorRefusalKind(refusal)).toBe('d16');
      expect(operatorStatementRefusal(refusal)).toEqual({
        source: 'raw-sql',
        kind: 'undecided',
        reason: 'computed-binary-binding',
        offset,
      });
    }
    expect(f.outcome).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
    expect(prepare.mock.calls.filter(([sql]) => /AS "V"|xtea_range_/i.test(sql))).toEqual([]);
  } finally {
    prepare.mockRestore();
    dispatch.mockRestore();
    f.db.close();
  }
});

test.each([
  [
    'native ROWS window',
    'SELECT MIN(BYTES) OVER (ORDER BY ID ROWS BETWEEN CURRENT ROW AND CURRENT ROW)+1 AS V FROM Q',
  ],
  [
    'native peer-only RANGE',
    'SELECT MAX(BYTES) OVER (ORDER BY N RANGE BETWEEN CURRENT ROW AND CURRENT ROW)+1 AS V FROM Q',
  ],
  ['CASE with a DECIMAL alternative', 'SELECT CASE WHEN N>0 THEN BYTES ELSE N END AS V FROM Q'],
  ['COALESCE with a DECIMAL alternative', 'SELECT COALESCE(N,BYTES)+1 AS V FROM Q'],
  ['NULLIF with a byte first operand', 'SELECT NULLIF(BYTES,BYTES) AS V FROM Q'],
  ['CAST to DECIMAL', 'SELECT CAST(BYTES AS DECIMAL(20,2))+1 AS V FROM Q'],
  ['CAST to bytes', 'SELECT CAST(N AS BLOB) AS V FROM Q'],
  [
    'UNION ALL followed by a DECIMAL arm',
    'SELECT d.V+1 AS V FROM (SELECT BYTES AS V FROM Q UNION ALL SELECT N FROM Q) d',
  ],
  [
    'UNION ALL followed by a byte arm',
    'SELECT d.V+1 AS V FROM (SELECT N AS V FROM Q UNION ALL SELECT BYTES FROM Q) d',
  ],
  [
    'compound with a DECIMAL ORDER wrapper',
    'SELECT d.V+1 AS V FROM (SELECT BYTES AS V,N FROM Q UNION ALL SELECT BYTES,N FROM Q ORDER BY 2) d',
  ],
  ['derived joined star', 'SELECT d.BYTES+1 AS V FROM (SELECT q.* FROM Q q JOIN I i USING(ID)) d'],
  [
    'CTE column rename',
    'WITH c(K) AS (SELECT BYTES FROM Q UNION ALL SELECT N FROM Q) SELECT K+1 AS V FROM c',
  ],
  ['scalar result', 'SELECT (SELECT BYTES FROM Q WHERE ID=1)+1 AS V FROM I'],
  [
    'parenthesized scalar concatenation',
    "SELECT (SELECT (BYTES||'x') FROM Q WHERE ID=1) AS V FROM I",
  ],
] as const)('RV-u6-05 sweep: %s cannot erase computed-byte evidence', (_route, sql) => {
  const f = setup();
  const dispatch = vi.spyOn(isolate, 'runBoundedOperatorRead');
  const prepare = vi.spyOn(f.db, 'prepare');
  try {
    for (const mode of [undefined, f.policy]) {
      let refusal: unknown;
      try {
        f.run(sql, mode);
      } catch (error) {
        refusal = error;
      }
      expect(operatorRefusalKind(refusal)).toBe('d16');
      // Stage 1b narrows positive native proof separately from the
      // unchanged terminal byte policy; none is an ordinary rejection here.
      expect(operatorStatementRefusal(refusal)).toMatchObject({
        reason: /^computed-binary(?:-binding)?$/,
        kind: expect.stringMatching(/^(d16|undecided)$/),
      });
    }
    expect(f.outcome).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
    expect(prepare.mock.calls.filter(([sql]) => /AS "V"/i.test(sql))).toEqual([]);
  } finally {
    prepare.mockRestore();
    dispatch.mockRestore();
    f.db.close();
  }
});

test('RV-u6-05 sweep: compound byte provenance is not a comparability grant', () => {
  const f = setup();
  try {
    f.document.tables
      .find((table) => table.id === 'Q')!
      .fields.push({ ...newField('MEMO', 'MEMO'), type: 'CLOB' });
    f.db.exec('ALTER TABLE p_Q ADD COLUMN MEMO TEXT');
    const source = '(SELECT BYTES AS B FROM Q UNION ALL SELECT MEMO FROM Q) d';
    expect(() => f.run(`SELECT ABS(d.B+1) AS V FROM ${source}`, f.policy)).toThrow(
      /区分3.*computed binary/,
    );
    expect(() => f.run(`SELECT COALESCE(d.B,0) AS V FROM ${source}`, f.policy)).toThrow(
      /区分3.*computed binary/,
    );
    expect(() => f.run(`SELECT d.B AS V FROM ${source} WHERE d.B=X'01'`, f.policy)).toThrow(
      /比較・重複比較できません/,
    );
    expect(() => f.run('SELECT BYTES AS V FROM Q UNION SELECT BYTES FROM Q', f.policy)).toThrow(
      /区分1/,
    );
  } finally {
    f.db.close();
  }
});

test('RV-u6-05 sweep: native windows and bound result slots still transport plain bytes', () => {
  const f = setup();
  try {
    const bytes = [{ V: 'AQ==' }, { V: 'ASA=' }];
    expect(
      f.run('SELECT (SELECT BYTES FROM Q WHERE ID=1) AS V FROM I WHERE ID=1', f.policy),
    ).toEqual([bytes[0]]);
    expect(
      f.run(
        'SELECT MIN(BYTES) OVER (ORDER BY ID ROWS BETWEEN CURRENT ROW AND CURRENT ROW) AS V FROM Q ORDER BY ID',
        f.policy,
      ),
    ).toEqual(bytes);
    expect(
      f.run(
        'SELECT d.BYTES AS V FROM (SELECT q.* FROM Q q JOIN I i USING(ID)) d ORDER BY d.N',
        f.policy,
      ),
    ).toEqual(bytes);
    expect(
      f.run(
        'SELECT d.V FROM (SELECT BYTES AS V FROM Q WHERE ID=1 UNION ALL SELECT BYTES FROM Q WHERE ID=2) d',
        f.policy,
      ),
    ).toEqual(bytes);
  } finally {
    f.db.close();
  }
});

test('RV-U6I-03: compound width and DECIMAL order come from both arms’ slots', () => {
  const f = setup();
  try {
    const set =
      'SELECT q.* FROM Q q JOIN I i USING(ID) UNION ALL SELECT d.* FROM (SELECT N,BYTES FROM Q) d ORDER BY 1';
    expect(f.metadata(set, f.policy)).toEqual(['N', 'BYTES']);
    expect(keys(f.run(set, f.policy), 'N')).toEqual(['2.00', '2.00', '10.00', '10.00']);
    // A deduplicating set needs a per-slot DECIMAL conversion; the right
    // wildcard can be emitted explicitly from that same width/slot vector.
    const union =
      'SELECT q.N FROM Q q JOIN I i USING(ID) UNION SELECT d.* FROM (SELECT N FROM Q) d ORDER BY 1';
    expect(f.metadata(union, f.policy)).toEqual(['N']);
    expect(keys(f.run(union, f.policy), 'N').map(Number)).toEqual([2, 10]);
    expect(f.run(set.replace('SELECT N,BYTES FROM Q', 'SELECT N FROM Q'), f.policy)).toBe(-1);
    expect(f.outcome).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'LANG_UNION_UNMATCHED_COLUMNS' }),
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
    expect(f.run(`SELECT a.*,b.V ${join}`)).toEqual([
      { ID: '1', V: '20' },
      { ID: '2', V: '10' },
    ]);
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
    expect(() => f.run('SELECT a.ID FROM X a JOIN X b USING(PRIVATE)', f.policy)).toThrow(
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
    const quiet = `${outer}(${empty}) ORDER BY t.ID`;
    const notExists = quiet.replace('WHERE EXISTS', 'WHERE NOT EXISTS');
    expect(f.run(notExists, f.policy)).toEqual([]);
    const outerStar = 'SELECT t.ID FROM T t WHERE EXISTS (SELECT t.* FROM I) ORDER BY t.ID';
    expect(f.run(outerStar, f.policy)).toEqual([{ ID: '2' }, { ID: '4' }, { ID: '5' }]);
    expect(f.layout(outerStar)).toMatchObject({
      query: { sql: expect.stringContaining('SELECT TRUE FROM') },
    });
    f.db.exec('DELETE FROM p_J');
    for (const policy of [undefined, f.policy]) expect(f.run(quiet, policy)).toEqual([]);
    expect(f.run(notExists, f.policy)).toEqual([{ ID: '2' }, { ID: '4' }, { ID: '5' }]);
    expect(f.run(`${outer}(SELECT a.*,b.V ${join} ORDER BY 2)`, f.policy)).toEqual([]);
  } finally {
    prepare.mockRestore();
    dispatch.mockRestore();
    f.db.close();
  }
});

test('RV-U6I-01: an ORDER expression cannot hide a physical read behind an output alias', () => {
  const f = setup();
  const dispatch = vi.spyOn(isolate, 'runBoundedOperatorRead');
  const prepare = vi.spyOn(f.db, 'prepare');
  try {
    expect(f.run('SELECT ID AS PRIVATE FROM X ORDER BY PRIVATE', f.policy)).toEqual([
      { PRIVATE: '1' },
    ]);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(prepare.mock.calls.some(([sql]) => sql.includes('ORDER BY'))).toBe(true);
    dispatch.mockClear();
    prepare.mockClear();
    for (const operand of ['PRIVATE', '"PRIVATE"']) {
      expect(() => f.run(`SELECT ID AS PRIVATE FROM X ORDER BY ${operand}+1, 2`, f.policy)).toThrow(
        /\.PRIVATE|authoriz/i,
      );
    }
    expect(f.outcome).not.toHaveBeenCalled();
    expect(prepare.mock.calls.filter(([sql]) => sql.includes('ORDER BY'))).toEqual([]);
    expect(dispatch).not.toHaveBeenCalled();
  } finally {
    prepare.mockRestore();
    dispatch.mockRestore();
    f.db.close();
  }
});

test('D-09 raw empty projection fails without touching a pending write', async () => {
  const f = setup();
  const dispatch = vi.spyOn(isolate, 'runBoundedOperatorRead');
  const prepare = vi.spyOn(f.db, 'prepare');
  try {
    const sql =
      'SELECT t.ID FROM T t WHERE EXISTS (SELECT 1 FROM (SELECT a.* FROM I a JOIN J b USING(ID)) d)';
    expect(keys(f.run(sql), 'ID')).toEqual(['2', '4', '5']);
    await f.withVm(f.policy, (run) => {
      const write = (id: number) =>
        run(`const op=instance.createTableOperator('Insert','T');
        op.addValue('ID',${id}); op.addValue('NOTE','written'); return op.execute();`);
      const snapshot = () => ({
        rows: f.db.prepare('SELECT * FROM p_T ORDER BY ID').all(),
        history: f.db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all(),
        versions: f.db.prepare('SELECT * FROM xtea_app_versions ORDER BY record_key').all(),
      });
      f.db.exec('BEGIN');
      expect(write(6)).toBe(1);
      run('instance.commit();');
      const durable = snapshot();
      f.db.exec('BEGIN');
      expect(write(7)).toBe(1);
      const pending = snapshot();
      dispatch.mockClear();
      prepare.mockClear();
      expect(run(`return instance.createTableOperator(${JSON.stringify(sql)}).execute();`)).toBe(
        -1,
      );
      expect(f.outcome).toHaveBeenCalledExactlyOnceWith({
        clause: 'SELECT',
        reason: 'LANG_EMPTY_COLUMN_LIST',
        span: { source: 'raw-sql', offset: sql.indexOf('a.*') },
      });
      expect(dispatch).not.toHaveBeenCalled();
      expect(prepare.mock.calls.filter(([prepared]) => /JOIN|EXISTS/.test(prepared))).toEqual([]);
      expect(f.db.isTransaction).toBe(true);
      expect(snapshot()).toEqual(pending);
      expect(write(8)).toBe(1);
      run('instance.commit();');
      expect(f.db.isTransaction).toBe(false);
      const committed = snapshot();
      expect(committed.rows.slice(-3).map((row) => row.ID)).toEqual([6, 7, 8]);
      expect(committed.history).toHaveLength(durable.history.length + 2);
      expect(committed.history).toEqual(expect.arrayContaining(durable.history));
      expect(committed.versions).toHaveLength(durable.versions.length + 2);
      expect(committed.versions).toEqual(expect.arrayContaining(durable.versions));
    });
  } finally {
    prepare.mockRestore();
    dispatch.mockRestore();
    if (f.db.isTransaction) f.db.exec('ROLLBACK');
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
    // IN itself cannot distinguish the inner sort; run that same SELECT in
    // isolation against the two modes and pin the order of V's values.
    const inner = 'SELECT a.* FROM F a JOIN I b USING(ID) ORDER BY 1';
    expect(keys(f.run(inner), 'V')).toEqual(['4', '2']);
    expect(keys(f.run(inner, f.policy), 'V')).toEqual(['2', '4']);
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

test('D-16 replay of a deferred named request rechecks the original star authorization', async () => {
  const f = setup();
  const dispatch = vi.spyOn(isolate, 'runBoundedOperatorRead');
  const prepare = vi.spyOn(f.db, 'prepare');
  try {
    const fragment =
      'ID IN (SELECT d.V FROM (SELECT a.* FROM F a JOIN I b USING(ID) ORDER BY 2) d)';
    await f.withVm(f.policy, (run) => {
      expect(
        run(`const op=instance.createTableOperator('Select','T');
        op.addKeyValue('ID >=',0); op.addWhere(${JSON.stringify(fragment)});
        globalThis.saved=op.getSqlText(); return typeof saved;`),
      ).toBe('object');
      expect(f.outcome).not.toHaveBeenCalled();
      // Change the current definition but leave the physical wildcard intact.
      // The request was admitted at mint; it must not return a cached -1.
      const source = f.document.tables.find((table) => table.id === 'F')!;
      source.fields = source.fields.filter((field) => field.id !== 'V');
      prepare.mockClear();
      expect(() => run('return instance.createTableOperator(saved).execute();')).toThrow(
        /\.V|authoriz/i,
      );
      expect(f.outcome).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
      expect(prepare.mock.calls.filter(([sql]) => sql.includes('JOIN'))).toEqual([]);
    });
  } finally {
    prepare.mockRestore();
    dispatch.mockRestore();
    f.db.close();
  }
});

test('bound names compare the legacy whole slot across layout, aliases, CTEs and sets', () => {
  const f = setup();
  try {
    for (const sql of [
      'SELECT MIN(NOTE),max( note ) FROM T',
      'SELECT MIN("NOTE") FROM T',
      'SELECT MIN(T.NOTE) FROM T',
      'SELECT MIN(d.NOTE) FROM T d',
      'SELECT DISTINCT MIN(NOTE) FROM T',
      'SELECT MAX(DISTINCT NOTE) FROM T',
      'SELECT MAX(NOTE) AS L FROM T',
      `SELECT MAX(NOTE) || 'x' FROM T`,
      `SELECT MAX(CASE WHEN EXISTS (SELECT 1 FROM I) THEN NOTE ELSE 'z' END) FROM T`,
      `SELECT CASE WHEN EXISTS (SELECT Y.* FROM I NATURAL JOIN Y) THEN ID ELSE 0 END FROM T`,
      'SELECT d.* FROM (SELECT MIN(T.NOTE) FROM T AS T) d JOIN T ON 1=1',
      'SELECT d.* FROM (SELECT MIN(T.NOTE) FROM T) d JOIN T AS T ON 1=1',
      'WITH c(H) AS (SELECT MIN(NOTE) FROM T) SELECT c.H FROM c',
      'SELECT MIN(NOTE) FROM T UNION ALL SELECT MAX(NOTE) AS OTHER FROM T',
      'SELECT d.* FROM (SELECT MIN(NOTE) FROM T UNION ALL SELECT MAX(NOTE) AS OTHER FROM T) d',
      'SELECT NULL FROM I UNION SELECT NOTE FROM T',
      `SELECT ID AS "XTEA_EXTREMA_LABEL:?", 'XTEA_EXTREMA_LABEL:ID', MAX(NOTE) AS H FROM T GROUP BY ID ORDER BY ID`,
    ]) {
      const { root, plan, error, diagnostics } = f.inspect(sql);
      expect(error, sql).toBeUndefined();
      expect(plan, sql).toEqual(f.layout(sql));
      expect(diagnostics, sql).toEqual([]);
      expect(
        root.visible.map((slot) => slot.publicName),
        sql,
      ).toEqual(f.metadata(sql));
    }
    const wrap = f.inspect('SELECT d."MIN ( NOTE )" FROM (SELECT MIN(NOTE) FROM T) d');
    expect(wrap.root.visible[0]).toMatchObject({
      publicName: 'MIN ( NOTE )',
      expression: { kind: 'column', binding: { name: 'MIN ( NOTE )' } },
    });
    const cte = f.inspect('WITH c(H) AS (SELECT MIN(NOTE) FROM T) SELECT c.H FROM c');
    expect(cte.view.blocks.get(cte.root.children[0]!)?.visible[0]?.publicName).toBe('MIN ( NOTE )');
    expect(cte.root.from[0]?.columns[0]?.name).toBe('H');
    const set = f.inspect(
      'SELECT MIN(NOTE) AS N FROM T UNION ALL SELECT MAX(NOTE) AS OTHER FROM T ORDER BY 1',
    );
    expect(set.root.order[0]?.target).toMatchObject({
      kind: 'visible',
      slot: { publicName: 'N', slot: 0 },
    });
    expect(set.view.blocks.get(set.root.children[0]!)?.visible[0]?.publicName).toBe('OTHER');
  } finally {
    f.db.close();
  }
});

test('pure grouping verifier checks identities, GROUP local visibility and HAVING replacements', () => {
  const f = setup();
  try {
    const cases = [
      [
        'SELECT ID,MAX(NOTE) AS H FROM T',
        'SELECT',
        'ID',
        'LANG_INVALID_COL_REF_NON_GROUPED_SELECT_LIST',
      ],
      [
        'SELECT ID+1,MAX(NOTE) FROM T',
        'SELECT',
        'ID',
        'LANG_INVALID_COL_REF_NON_GROUPED_SELECT_LIST',
      ],
      ['SELECT ID+1,MAX(NOTE) FROM T GROUP BY ID', null],
      ['SELECT T.ID+1,MAX(NOTE) FROM T GROUP BY ID+1', null],
      [
        'SELECT T.ID+1,MAX(NOTE) FROM T GROUP BY 1+ID',
        'SELECT',
        'T.ID',
        'LANG_INVALID_COL_REF_GROUPED_SELECT_LIST',
      ],
      [
        'SELECT d.*, MAX(d.NOTE) AS H FROM (SELECT ID,NOTE FROM T) d GROUP BY d.ID,d.NOTE ORDER BY d.ID',
        null,
      ],
      [
        'SELECT d.*, MAX(d.NOTE) AS H FROM (SELECT ID,NOTE FROM T) d GROUP BY d.ID ORDER BY d.ID',
        'SELECT',
        'd.*',
        'LANG_INVALID_COL_REF_GROUPED_SELECT_LIST',
      ],
      [
        'SELECT *,MAX(NOTE) AS H FROM T GROUP BY ID',
        'SELECT',
        '*',
        'LANG_INVALID_COL_REF_GROUPED_SELECT_LIST',
      ],
      [
        'SELECT DISTINCT d.*,MAX(d.NOTE) AS H FROM (SELECT ID,NOTE FROM T) d GROUP BY d.ID',
        'SELECT',
        'd.*',
        'LANG_INVALID_COL_REF_GROUPED_SELECT_LIST',
      ],
      [
        'SELECT b.ID,MAX(a.NOTE) FROM T a JOIN T b ON a.ID=b.ID GROUP BY a.ID',
        'SELECT',
        'b.ID',
        'LANG_INVALID_COL_REF_GROUPED_SELECT_LIST',
      ],
      ['SELECT a.ID,MAX(a.NOTE) FROM T a JOIN T b ON a.ID=b.ID GROUP BY a.ID', null],
      [
        'WITH c AS (SELECT ID,NOTE FROM T) SELECT b.ID,MAX(b.NOTE) FROM c a JOIN c b ON a.ID=b.ID GROUP BY a.ID',
        'SELECT',
        'b.ID',
        'LANG_INVALID_COL_REF_GROUPED_SELECT_LIST',
      ],
      ['SELECT MAX(NOTE) FROM T GROUP BY ID+1 HAVING ID+1>2 ORDER BY ID+1', null],
      [
        'SELECT MAX(NOTE) FROM T GROUP BY ID+1 HAVING ID>2',
        'HAVING',
        'ID',
        'LANG_INVALID_COL_HAVING_CLAUSE',
      ],
      [
        'SELECT MAX(NOTE) FROM T GROUP BY ID+1 ORDER BY ID',
        'ORDER BY',
        'ID',
        'LANG_INVALID_COL_REF_GROUPED_SELECT_LIST',
      ],
      [
        'SELECT ID,MAX(NOTE) FROM T GROUP BY 1',
        'SELECT',
        'ID',
        'LANG_INVALID_COL_REF_GROUPED_SELECT_LIST',
      ],
      ['SELECT MAX(NOTE) FROM T GROUP BY 1', null],
      [
        'SELECT MAX(NOTE) AS ID FROM T GROUP BY NOTE HAVING ID=1',
        'HAVING',
        'ID',
        'LANG_INVALID_COL_HAVING_CLAUSE',
      ],
      [
        'SELECT MAX(NOTE) AS H FROM T GROUP BY NOTE HAVING H IS NULL',
        'HAVING',
        'H',
        'LANG_COLUMN_NOT_FOUND',
      ],
      ['SELECT MAX(NOTE) FROM T HAVING ID=1', 'HAVING', 'ID', 'LANG_INVALID_COL_HAVING_CLAUSE'],
      [
        'SELECT MAX(NOTE) FROM T ORDER BY ID',
        'ORDER BY',
        'ID',
        'LANG_INVALID_COL_REF_NON_GROUPED_SELECT_LIST',
      ],
      ['SELECT MAX(NOTE) FROM T ORDER BY 2', 'ORDER BY', '2', 'LANG_COLUMN_OUT_OF_RANGE'],
      [
        'SELECT a.*,MAX(b.LABEL) AS H FROM A a JOIN B b USING(ID,K) GROUP BY a.NOTE ORDER BY 1',
        null,
      ],
      [
        'SELECT a.ID,a.*,MAX(b.LABEL) AS H FROM A a JOIN B b USING(ID,K) GROUP BY a.NOTE ORDER BY 1',
        'SELECT',
        'a.ID',
        'LANG_INVALID_COL_REF_GROUPED_SELECT_LIST',
      ],
    ] as const;
    for (const [sql, clause, token, reason] of cases) {
      const { diagnostics } = f.inspect(sql);
      if (!clause) expect(diagnostics, sql).toEqual([]);
      else {
        const found = diagnostics.find(
          (diagnostic) => diagnostic.clause === clause && diagnostic.reason === reason,
        );
        expect(found, sql).toBeDefined();
        expect(sql.slice(found!.span.offset, found!.span.end), sql).toBe(token);
      }
    }
    const bare = 'SELECT ID,MAX(NOTE) AS H FROM T';
    expect(f.run(bare)).toEqual([{ ID: '4', H: 'a\t' }]);
    expect(f.run(bare, f.policy)).toEqual(f.run(bare));
    const grouped = f.inspect('SELECT MAX(NOTE) FROM T GROUP BY 1');
    expect(grouped.root.groups?.[0]).toMatchObject({ kind: 'literal', value: '1' });
  } finally {
    f.db.close();
  }
});

test('bound ORDER candidates, hidden aggregates and correlation are distinct from SQLite execution', () => {
  const f = setup();
  try {
    const order =
      'SELECT a.ID AS X,b.ID AS ID,MAX(a.NOTE) AS H FROM T a JOIN T b ON 1=1 GROUP BY a.ID,b.ID ORDER BY ';
    expect(f.inspect(order + 'ID').diagnostics).toMatchObject([
      { clause: 'ORDER BY', reason: 'LANG_DUPLICATE_COLUMN_FOR_ORDER_BY' },
    ]);
    expect(f.inspect(order + 'X').root.order[0]?.target).toMatchObject({
      kind: 'visible',
      slot: { slot: 0 },
    });
    expect(f.inspect(order + 'b.ID').root.order[0]?.target).toMatchObject({
      kind: 'visible',
      slot: { slot: 1 },
    });
    expect(
      f.inspect(order.replace('b.ID AS ID', 'a.ID AS ID') + 'ID').root.order[0]?.target,
    ).toMatchObject({ kind: 'visible', slot: { slot: 0 } });
    expect(
      f.inspect('SELECT ID AS X,MAX(NOTE) AS H FROM T GROUP BY ID ORDER BY ID').root.order[0]
        ?.target,
    ).toMatchObject({ kind: 'visible', slot: { publicName: 'X' } });
    const alias = 'SELECT MAX(NOTE) AS ID FROM T GROUP BY NOTE ORDER BY ';
    expect(f.inspect(alias + 'ID').root.order[0]?.target).toMatchObject({
      kind: 'visible',
      slot: { publicName: 'ID' },
    });
    for (const suffix of ['T.ID', 'ID+1'])
      expect(f.inspect(alias + suffix).diagnostics).toMatchObject([
        { clause: 'ORDER BY', reason: 'LANG_INVALID_COL_REF_GROUPED_SELECT_LIST' },
      ]);
    expect(f.inspect('SELECT DISTINCT ID FROM T ORDER BY NOTE').diagnostics).toMatchObject([
      { reason: 'LANG_DISTINCT_ORDER_BY' },
    ]);
    expect(f.inspect('SELECT ID,NOTE FROM T ORDER BY "NULL"').diagnostics).toMatchObject([
      { clause: 'ORDER BY', reason: 'LANG_COLUMN_NOT_FOUND' },
    ]);
    expect(
      f.inspect('SELECT ID AS "NULL",NOTE FROM T ORDER BY "NULL"').root.order[0]?.target,
    ).toMatchObject({ kind: 'visible', slot: { slot: 0, publicName: 'NULL' } });
    expect(
      f.inspect('SELECT ID AS X FROM T UNION ALL SELECT ID FROM I ORDER BY T.ID').diagnostics,
    ).toMatchObject([{ reason: 'LANG_QUALIFIED_COLUMN_NAME_NOT_ALLOWED' }]);
    expect(f.inspect('SELECT 1 AS N FROM T ORDER BY MAX(NOTE)').root.hidden[0]).toMatchObject({
      slot: 1,
      provenance: 'hidden-order',
      expression: { kind: 'aggregate', operator: 'MAX' },
    });
    expect(f.inspect('SELECT ID FROM T ORDER BY MAX(NOTE)').diagnostics).toMatchObject([
      { clause: 'SELECT', reason: 'LANG_INVALID_COL_REF_NON_GROUPED_SELECT_LIST' },
    ]);
    expect(f.inspect('SELECT ID FROM T HAVING 1=1').diagnostics).toMatchObject([
      { clause: 'SELECT', reason: 'LANG_INVALID_COL_REF_NON_GROUPED_SELECT_LIST' },
    ]);
    expect(f.inspect('SELECT 1 AS N FROM T HAVING MAX(NOTE) IS NULL').diagnostics).toEqual([]);
    expect(f.inspect('SELECT ID,ROW_NUMBER() OVER () AS N FROM T').diagnostics).toEqual([]);
    for (const [sql, reason] of [
      [
        "SELECT O.ID FROM T O WHERE 'a'=(SELECT MAX(I.NOTE) FROM T I GROUP BY I.ID+O.ID)",
        'LANG_COLUMN_NOT_FOUND',
      ],
      [
        "SELECT O.ID FROM T O WHERE O.ID=2 AND 'a'=(SELECT MAX(I.NOTE) FROM T I GROUP BY I.ID HAVING MAX(I.NOTE)='a' AND O.ID=2)",
        null,
      ],
      [
        'SELECT MAX(V) FROM F t GROUP BY t.ID HAVING EXISTS(SELECT 1 FROM I u WHERE u.ID=t.ID)',
        null,
      ],
      [
        'SELECT MAX(V) FROM F t GROUP BY t.ID HAVING EXISTS(SELECT 1 FROM I u WHERE u.ID=t.V)',
        'LANG_INVALID_COL_HAVING_CLAUSE',
      ],
      ['SELECT MAX(NOTE),(SELECT u.ID FROM I u WHERE u.ID=1) FROM T', null],
      [
        'SELECT MAX(NOTE),(SELECT u.ID FROM I u WHERE u.ID=T.ID) FROM T',
        'LANG_INVALID_NON_GROUPED_SELECT_LIST',
      ],
      [
        'SELECT MAX(NOTE),(SELECT MAX(u.ID) FROM I u) FROM T',
        'LANG_INVALID_NON_GROUPED_SELECT_LIST',
      ],
      ['SELECT MAX(NOTE) FROM T WHERE ID=(SELECT MAX(ID) FROM I)', null],
    ] as const) {
      const inspection = f.inspect(sql);
      if (reason) expect(inspection.diagnostics, sql).toMatchObject([{ reason }]);
      else expect(inspection.diagnostics, sql).toEqual([]);
    }
    const fragment =
      'ID IN (SELECT d.V FROM (SELECT a.*,MAX(b.V) AS H FROM F a JOIN J b USING(ID)) d)';
    const prefix = 'SELECT ID FROM T WHERE ';
    expect(
      f.inspect(prefix + fragment, {
        kind: 'where',
        text: fragment,
        statementOffset: prefix.length,
      }).diagnostics,
    ).toMatchObject([
      {
        clause: 'SELECT',
        span: { offset: fragment.indexOf('a.*') },
        reason: 'LANG_INVALID_COL_REF_NON_GROUPED_SELECT_LIST',
      },
    ]);
  } finally {
    f.db.close();
  }
});

test('RV-U6I-04: the pure verifier rejects a window in this block’s HAVING only', () => {
  const f = setup();
  try {
    const sql = 'SELECT MAX(NOTE) FROM T HAVING ROW_NUMBER() OVER ()=1';
    const { view } = f.inspect(sql);
    expect(verifyBoundOperatorRead(view)).toMatchObject([
      {
        kind: 'derby-invalid',
        clause: 'HAVING',
        reason: 'LANG_WINDOW_FUNCTION_CONTEXT_ERROR',
        span: { source: 'raw-sql', offset: sql.indexOf('ROW_NUMBER') },
      },
    ]);
    expect(f.inspect('SELECT ID,ROW_NUMBER() OVER () AS N FROM T').diagnostics).toEqual([]);
    expect(
      f.inspect('SELECT MAX(NOTE) FROM T HAVING EXISTS (SELECT ROW_NUMBER() OVER () FROM I)')
        .diagnostics,
    ).toEqual([]);
  } finally {
    f.db.close();
  }
});

test('U6 candidates are private sidecar information, not execution or verifier activation', () => {
  const f = setup();
  try {
    for (const [sql, count] of [
      ['SELECT MIN(NOTE),MAX(NOTE) FROM T', 2],
      ['SELECT DISTINCT MAX(NOTE) FROM T', 1],
      ['SELECT MAX(DISTINCT NOTE) FROM T', 0],
      ['SELECT ID,MAX(DISTINCT NOTE),MAX(NOTE) FROM T', 1],
      ['SELECT MAX(ID) FROM T', 0],
      ['SELECT MIN(ID,2) FROM T', 0],
      ['SELECT (SELECT MAX(NOTE) FROM T) FROM I', 0],
      ['SELECT 1 AS N FROM T HAVING MAX(NOTE) IS NULL ORDER BY MIN(NOTE)', 2],
    ] as const) {
      const { root } = f.inspect(sql);
      expect(extremaCandidates(root).character, sql).toHaveLength(count);
    }
    const nested = f.inspect('SELECT (SELECT MAX(NOTE) FROM T) FROM I');
    const expression = nested.root.visible[0]!.expression;
    expect(expression.kind).toBe('subquery');
    if (expression.kind !== 'subquery') throw Error('subquery expected');
    expect(subqueryFacts(nested.view, expression.block)).toMatchObject({
      hasAggregate: true,
      correlations: [],
    });
    expect(extremaCandidates(nested.view.blocks.get(expression.block)!).character).toHaveLength(1);
    for (const fn of ['MIN', 'MAX']) {
      const sql = `SELECT ${fn}(BYTES) FROM Q`;
      const { root } = f.inspect(sql);
      const [operand] = extremaCandidates(root).binary;
      expect(sql.slice(operand!.offset, operand!.end)).toBe('BYTES');
      expect(f.run(sql, f.policy)).toEqual(f.run(sql));
    }
  } finally {
    f.db.close();
  }
});
