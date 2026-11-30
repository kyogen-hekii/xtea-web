import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';
import { getQuickJS } from 'quickjs-emscripten';
import { newDocument, newField, newTable, type ModelTable } from '@xtea/model';
import { ProjectStore } from './index';
import { subDbPath } from './subdb';
import {
  bindOperatorStatementTurn,
  dispatchTableOperator,
  executeOperatorStatement,
  executeTableOperator,
  privateDerbyLayoutPolicy,
  privateOperatorStatementPolicy,
  type OperatorRequest,
} from './application-table-operator';
import * as isolate from './application-operator-isolate';
import { StatementDiagnosticStore } from './application-statement-diagnostics';
import { operatorStatementRefusal } from './application-operator-input';
import { isTerminalHostError } from './errors';
import { guestIntrinsics, scriptHostEnvironment } from './application-script-environment';
import { installSqlReplay } from './application-sql-replay';
import { TableEvaluators } from './application-table-evaluator';
import { BoundOperatorRead, extremaCandidates } from './application-operator-bound';
import {
  compileDerbyOperatorRead,
  compileOperatorRead,
  observeUnparsedDecimalReads,
  withOperatorReadAuthorization,
} from './application-operator-sql';

function fixture(paddedExtrema = false) {
  const root = mkdtempSync(join(tmpdir(), 'xtea-subdb-sql-'));
  const store = new ProjectStore(join(root, 'projects'));
  const project = store.create({ name: 'SQL connections' });
  const document = newDocument('runtime', 'IndependentSystem', 'System');
  document.editorSystem!.subDBs = [
    { id: 'READ', attributes: { ID: 'READ', Name: 'jdbc:server:inert' } },
    { id: 'OTHER', attributes: { ID: 'OTHER', Name: 'jdbc:other:inert' } },
  ];
  const id = { ...newField('ID', 'ID'), type: 'INTEGER', size: 8, nullable: false };
  const amount = { ...newField('AMOUNT', 'Amount'), type: 'DECIMAL', size: 22, scale: 2 };
  const label = { ...newField('LABEL', 'Label'), size: 40 };
  const bytes = { ...newField('BYTES', 'Bytes'), type: 'BLOB' };
  const table = (
    logical: string,
    db: string,
    physical: string,
    fields: ModelTable['fields'],
  ): ModelTable => ({
    ...newTable(logical, logical),
    fields,
    keys: [{ type: 'PK', fields: ['ID'] }],
    attributes: db ? { DB: db, ModuleID: physical } : {},
  });
  const main = table('MAIN_T', '', '', [id, label]);
  const a = table('REMOTE_A', 'READ', 'ledger', [id, amount, label, bytes]);
  const b = table('REMOTE_B', 'READ', 'details', [id, label]);
  const other = table('REMOTE_OTHER', 'OTHER', 'details', [id, label]);
  document.tables = [main, a, b, other];
  store.saveApplication(project.id, 0, { formatVersion: 2, documents: [document], mappings: [] });
  const source = join(root, 'source.sqlite');
  const writer = new DatabaseSync(source);
  writer.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE ledger(ID INTEGER PRIMARY KEY, AMOUNT TEXT, LABEL TEXT, BYTES BLOB, PRIVATE TEXT);
    INSERT INTO ledger VALUES(1,'999999999999999999.12','alpha',X'00ff','hidden'),(2,'999999999999999999.13','beta',X'01','hidden');
    CREATE TABLE details(ID INTEGER PRIMARY KEY, LABEL TEXT);
    INSERT INTO details VALUES(1,'first'),(2,'second');
    CREATE TABLE secret(ID INTEGER); INSERT INTO secret VALUES(42);`);
  if (paddedExtrema)
    writer.exec(`UPDATE ledger SET LABEL = CASE ID WHEN 1 THEN 'a' ELSE 'a'||char(9) END,
      BYTES = CASE ID WHEN 1 THEN X'01' ELSE X'0120' END;
      UPDATE details SET LABEL = CASE ID WHEN 1 THEN 'a' ELSE 'a'||char(9) END`);
  const binding = store.bindSubDb(project.id, 'READ', source);
  store.bindSubDb(project.id, 'OTHER', source);
  const directory = join(store.root, project.id);
  const db = new DatabaseSync(join(directory, 'data.sqlite3'));
  db.exec(`CREATE TABLE IF NOT EXISTS xtea_table_bindings(document TEXT NOT NULL, table_id TEXT NOT NULL, physical TEXT NOT NULL UNIQUE, definition TEXT NOT NULL, PRIMARY KEY(document,table_id)) STRICT;
    CREATE TABLE ledger(ID INTEGER PRIMARY KEY,LABEL TEXT); INSERT INTO ledger VALUES(1,'main lookalike');
    CREATE TABLE legacy_remote(ID INTEGER PRIMARY KEY,LABEL TEXT); INSERT INTO legacy_remote VALUES(1,'legacy copy');`);
  const bind = db.prepare('INSERT INTO xtea_table_bindings VALUES(?,?,?,?)');
  bind.run(document.id, main.id, 'ledger', JSON.stringify(main));
  bind.run(document.id, a.id, 'legacy_remote', JSON.stringify(a));
  const request = (sql: string, operation = 'select'): OperatorRequest => ({
    operation,
    table: a.id,
    keys: [],
    fields: '',
    order: '',
    distinct: false,
    sqlText: sql,
  });
  const run = (sql: string, operation = 'select') =>
    executeTableOperator(db, document, request(sql, operation));
  return {
    root,
    store,
    project,
    document,
    db,
    writer,
    binding,
    directory,
    a,
    b,
    other,
    main,
    run,
    close: () => {
      if (db.isTransaction) db.exec('ROLLBACK');
      db.close();
      writer.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('raw SELECT and Count use a bound sub-DB, with aliases, joins, CTEs, typed decimals and binary columns', () => {
  const f = fixture();
  try {
    expect(f.run('SELECT ID,LABEL FROM REMOTE_A ORDER BY ID')).toEqual([
      { ID: '1', LABEL: 'alpha' },
      { ID: '2', LABEL: 'beta' },
    ]);
    expect(f.run('SELECT REMOTE_A.ID FROM REMOTE_A ORDER BY REMOTE_A.ID')).toEqual([
      { ID: '1' },
      { ID: '2' },
    ]);
    expect(f.run('SELECT COUNT(*) AS N FROM REMOTE_A', 'count')).toBe(2);
    expect(
      f.run(
        'SELECT ID,AMOUNT FROM REMOTE_A WHERE AMOUNT>999999999999999999.12 ORDER BY AMOUNT DESC',
      ),
    ).toEqual([{ ID: '2', AMOUNT: { $xteaDecimal: '999999999999999999.13' } }]);
    expect(f.run('SELECT SUM(AMOUNT) AS TOTAL FROM REMOTE_A')).toEqual([
      { TOTAL: { $xteaDecimal: '1999999999999999998.25' } },
    ]);
    expect(
      f.run(
        'SELECT a.ID AS ID,b.LABEL AS DESCRIPTION FROM REMOTE_A a JOIN REMOTE_B b ON a.ID=b.ID ORDER BY a.ID',
      ),
    ).toEqual([
      { ID: '1', DESCRIPTION: 'first' },
      { ID: '2', DESCRIPTION: 'second' },
    ]);
    expect(f.run('WITH c AS (SELECT ID FROM REMOTE_A WHERE ID=2) SELECT c.ID FROM c')).toEqual([
      { ID: '2' },
    ]);
    expect(
      f.run('WITH REMOTE_A(ID) AS (SELECT ID FROM REMOTE_B WHERE ID=2) SELECT ID FROM REMOTE_A'),
    ).toEqual([{ ID: '2' }]);
    expect(
      f.run("SELECT a.ID AS ID FROM REMOTE_A a JOIN REMOTE_A b ON a.ID=b.ID WHERE b.LABEL='alpha'"),
    ).toEqual([{ ID: '1' }]);
    expect(
      f.run(
        'SELECT ID FROM REMOTE_A WHERE ID=1 UNION SELECT ID FROM REMOTE_B WHERE ID=2 ORDER BY ID',
      ),
    ).toEqual([{ ID: '1' }, { ID: '2' }]);
    expect(
      f.run("SELECT ID FROM REMOTE_A WHERE ID IN (SELECT ID FROM REMOTE_B WHERE LABEL='second')"),
    ).toEqual([{ ID: '2' }]);
    expect(f.run('SELECT BYTES FROM REMOTE_A WHERE ID=1')).toEqual([
      { BYTES: { $xteaNativeBytes: 'AP8=', kind: 'blob' } },
    ]);
  } finally {
    f.close();
  }
});

test('RV-I04-R2B-01: qualified wildcards use the logical sub-DB relation, including quoted identifiers and aliases', () => {
  const f = fixture();
  try {
    const expected = [
      { ID: '1', LABEL: 'first' },
      { ID: '2', LABEL: 'second' },
    ];
    for (const sql of [
      'SELECT REMOTE_B.* FROM REMOTE_B ORDER BY REMOTE_B.ID',
      'SELECT "REMOTE_B".* FROM "REMOTE_B" ORDER BY "REMOTE_B".ID',
      'SELECT b.* FROM REMOTE_B AS b ORDER BY b.ID',
      'WITH c AS (SELECT REMOTE_B.* FROM REMOTE_B) SELECT c.* FROM c ORDER BY c.ID',
      'SELECT REMOTE_B.* FROM REMOTE_B JOIN REMOTE_A USING (ID) ORDER BY REMOTE_B.ID',
    ])
      expect(f.run(sql), sql).toEqual(expected);
    const quoted = { ...structuredClone(f.b), id: 'Remote-Table' };
    f.document.tables.push(quoted);
    expect(f.run('SELECT "Remote-Table".* FROM "Remote-Table" ORDER BY "Remote-Table".ID')).toEqual(
      expected,
    );
    f.document.tables.pop();
    // Another relation's user alias may equal the first relation's physical name.
    // Qualification must continue to follow the original logical names.
    expect(
      f.run(
        'SELECT REMOTE_B.*, details.LABEL AS other FROM REMOTE_B JOIN REMOTE_A details ON REMOTE_B.ID=details.ID ORDER BY REMOTE_B.ID',
      ),
    ).toEqual([
      { ID: '1', LABEL: 'first', other: 'alpha' },
      { ID: '2', LABEL: 'second', other: 'beta' },
    ]);
    expect(
      f.run(
        "SELECT REMOTE_B.* FROM REMOTE_B WHERE EXISTS (SELECT 1 FROM REMOTE_A details WHERE details.ID=REMOTE_B.ID AND details.LABEL='alpha')",
      ),
    ).toEqual([{ ID: '1', LABEL: 'first' }]);
    for (const sql of [
      'SELECT REMOTE_A.* FROM REMOTE_A',
      'SELECT "REMOTE_A".* FROM "REMOTE_A"',
      'SELECT a.* FROM REMOTE_A a',
    ])
      expect(() => f.run(sql), sql).toThrow(/PRIVATE|prohibit|authoriz/i);
    expect(() =>
      f.run('SELECT REMOTE_B.* FROM REMOTE_B JOIN MAIN_T ON REMOTE_B.ID=MAIN_T.ID'),
    ).toThrow(/異なるDB/);
  } finally {
    f.close();
  }
});

test('D-04/D-07 bound attached names use legacy implicit aliases and nested physical roots', () => {
  const f = fixture();
  try {
    for (const sql of [
      'SELECT MIN(REMOTE_B.LABEL) FROM REMOTE_B',
      `SELECT MAX(CASE WHEN EXISTS (SELECT 1 FROM REMOTE_B) THEN REMOTE_A.LABEL ELSE 'REMOTE_B.LABEL' END) FROM REMOTE_A`,
    ]) {
      const view = new BoundOperatorRead();
      const previous = compileOperatorRead(f.db, f.document, sql);
      const [name] = withOperatorReadAuthorization(
        f.db,
        f.document,
        () =>
          f.db
            .prepare(previous.sql)
            .columns()
            .map((column) => column.name),
        previous.ctes,
        undefined,
        previous.remote,
      );
      expect(compileDerbyOperatorRead(f.db, f.document, sql, undefined, view)).toMatchObject({
        kind: 'query',
      });
      const block = view.blocks.get(0)!;
      expect(block.visible[0]?.publicName).toBe(name);
      expect(extremaCandidates(block).character).toHaveLength(1);
      if (sql.startsWith('SELECT MIN')) {
        expect(name).toBe('MIN ( "REMOTE_B" . LABEL )');
        expect(block.from[0]).toMatchObject({
          root: expect.stringContaining('"details" AS "REMOTE_B"'),
          qualifierReplacement: '"REMOTE_B"',
        });
      } else
        expect(name).toContain(
          `FROM "${previous.remote[0]!.schema}"."details" AS "REMOTE_B" ) THEN "REMOTE_A" . "LABEL" ELSE 'REMOTE_B.LABEL'`,
        );
    }
  } finally {
    f.close();
  }
});

test('D-04/D-07 attached statement activation preserves names, routing and the D16 boundary', async () => {
  const f = fixture(true);
  const diagnostics = new StatementDiagnosticStore(':memory:');
  const record = diagnostics.createRecord();
  const policy = privateOperatorStatementPolicy(f.db);
  const prepare = vi.spyOn(f.db, 'prepare');
  const dispatch = vi.spyOn(isolate, 'runBoundedOperatorRead');
  const request = (sqlText: string, table = f.a.id): OperatorRequest => ({
    operation: 'select',
    table,
    keys: [],
    fields: '',
    order: '',
    distinct: false,
    sqlText,
    sqlConstructor: true,
  });
  const withTurn = async (
    testTurn: (turn: { policy: typeof policy; record: typeof record }) => unknown,
  ) => {
    const turn = { policy, record };
    const unbind = bindOperatorStatementTurn(f.db, turn);
    try {
      await testTurn(turn);
    } finally {
      unbind();
    }
  };
  try {
    const attached = compileOperatorRead(f.db, f.document, 'SELECT ID FROM REMOTE_A').remote[0]!;
    const target = `"${attached.schema}"."ledger"`;
    const snapshot = () => [
      f.db.prepare(`SELECT ID,LABEL,hex(BYTES) AS K FROM ${target} ORDER BY ID`).all(),
      f.db.prepare('SELECT * FROM main.ledger').all(),
    ];
    const before = snapshot();
    expect(before[0]).toEqual([
      { ID: 1, LABEL: 'a', K: '01' },
      { ID: 2, LABEL: 'a\t', K: '0120' },
    ]);
    await withTurn(async (turn) => {
      for (const [items, row] of [
        ['MIN(LABEL) AS L,MAX(LABEL) AS H', { L: 'a\t', H: 'a' }],
        ['MIN(LABEL) AS L', { L: 'a\t' }],
        ['MAX(LABEL) AS H', { H: 'a' }],
      ] as const) {
        prepare.mockClear();
        dispatch.mockClear();
        const text = `SELECT ${items} FROM REMOTE_A`;
        expect(
          executeOperatorStatement(f.db, f.document, request(text), 'Attached', turn, {
            rawRows: true,
          }),
        ).toMatchObject({ kind: 'success', value: [row] });
        expect(
          prepare.mock.calls.some(
            ([sql]) => sql.includes(target) && /xtea_query_(min|max)/i.test(sql),
          ),
        ).toBe(true);
        expect(dispatch).toHaveBeenCalledOnce();
      }
      for (const [sql, table, value] of [
        ['SELECT MIN(REMOTE_B.LABEL) FROM REMOTE_B', f.b.id, 'a\t'],
        [
          "SELECT MAX(CASE WHEN EXISTS (SELECT 1 FROM REMOTE_B) THEN REMOTE_A.LABEL ELSE 'REMOTE_B.LABEL' END) FROM REMOTE_A",
          f.a.id,
          'a',
        ],
      ] as const) {
        const legacy = compileOperatorRead(f.db, f.document, sql);
        const [name] = withOperatorReadAuthorization(
          f.db,
          f.document,
          () =>
            f.db
              .prepare(legacy.sql)
              .columns()
              .map(({ name }) => name),
          legacy.ctes,
          undefined,
          legacy.remote,
        );
        expect(
          executeOperatorStatement(f.db, f.document, request(sql, table), 'Attached', turn, {
            rawRows: true,
          }),
        ).toMatchObject({ kind: 'success', value: [{ [name!]: value }] });
        const vm = (await getQuickJS()).newContext();
        try {
          const define = (name: string, run: (json: string) => unknown) => {
            const handle = vm.newFunction(name, (json) =>
              vm.newString(JSON.stringify(run(vm.getString(json)) ?? null)),
            );
            vm.setProp(vm.global, name, handle);
            handle.dispose();
          };
          define('__table', (json) =>
            dispatchTableOperator(f.db, f.document, JSON.parse(json), 'Attached', () => {}, turn),
          );
          for (const name of ['__refuseGuestTransport', '__adapterRefusal'])
            define(name, (message) => {
              throw new Error(message);
            });
          const result = vm.unwrapResult(
            vm.evalCode(`${guestIntrinsics}\n${scriptHostEnvironment('Attached', [])}\n(() => {
            const op=instance.createTableOperator(${JSON.stringify(sql)}); op.next(); return op.getValueOf(${JSON.stringify(name)});
          })()`),
          );
          try {
            expect(vm.dump(result)).toBe('a');
          } finally {
            result.dispose();
          }
        } finally {
          vm.dispose();
        }
      }
      const joined = 'SELECT REMOTE_B.* FROM REMOTE_B JOIN REMOTE_A USING(ID) ORDER BY REMOTE_B.ID';
      expect(f.run(joined)).toEqual([
        { ID: '1', LABEL: 'a' },
        { ID: '2', LABEL: 'a' },
      ]);
      expect(
        executeOperatorStatement(f.db, f.document, request(joined, f.b.id), 'Attached', turn, {
          rawRows: true,
        }),
      ).toMatchObject({ kind: 'success', value: [{ LABEL: 'a' }, { LABEL: 'a\t' }] });
    });
    for (const name of ['MIN', 'MAX'])
      await withTurn((turn) => {
        const text = `SELECT ${name}(BYTES) AS H FROM REMOTE_A`;
        prepare.mockClear();
        dispatch.mockClear();
        const rejected = executeOperatorStatement(
          f.db,
          f.document,
          request(text),
          'Attached',
          turn,
        );
        expect(rejected).toMatchObject({
          kind: 'failure',
          error: expect.objectContaining({ message: expect.stringMatching(/D16.*区分1/) }),
        });
        expect('error' in rejected && operatorStatementRefusal(rejected.error)).toEqual({
          kind: 'd16',
          reason: 'plain-byte-extrema',
          source: 'raw-sql',
          offset: text.indexOf('BYTES'),
        });
        expect(
          prepare.mock.calls.some(([sql]) => sql.includes(target) && /(?:MIN|MAX)\s*\(/i.test(sql)),
        ).toBe(false);
        expect(dispatch).not.toHaveBeenCalled();
      });
    prepare.mockClear();
    dispatch.mockClear();
    const denied = 'SELECT a.* FROM REMOTE_A a JOIN REMOTE_B b USING(ID) ORDER BY 9';
    expect(() =>
      compileDerbyOperatorRead(f.db, f.document, denied, undefined, undefined, {}),
    ).toThrow(/PRIVATE.*prohibited/i);
    for (const text of ['SELECT PRIVATE FROM REMOTE_A', 'SELECT MIN(PRIVATE) FROM REMOTE_A']) {
      let error: unknown;
      try {
        compileDerbyOperatorRead(f.db, f.document, text, undefined, undefined, {});
      } catch (failure) {
        error = failure;
      }
      expect(isTerminalHostError(error)).toBe(true);
      expect(error).toMatchObject({ message: expect.stringContaining('列型を解決できません') });
    }
    const cross = 'SELECT a.ID FROM REMOTE_A a JOIN MAIN_T b ON a.ID=b.ID GROUP BY LABEL';
    let error: unknown;
    try {
      compileDerbyOperatorRead(f.db, f.document, cross, undefined, undefined, {
        selectedDatabase: 'READ',
      });
    } catch (failure) {
      error = failure;
    }
    expect(error).toMatchObject({ message: expect.stringContaining('異なるDB') });
    expect(isTerminalHostError(error)).toBe(false);
    expect(prepare.mock.calls.some(([sql]) => /\bJOIN\b/i.test(sql))).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
    expect(diagnostics.read(record.id)).toEqual([]);
    expect(snapshot()).toEqual(before);
  } finally {
    diagnostics.close();
    prepare.mockRestore();
    dispatch.mockRestore();
    f.close();
  }
});

test('D-11 joined star checks installed attached columns before layout and named mint', async () => {
  const f = fixture();
  const vm = (await getQuickJS()).newContext();
  const dispatch = vi.spyOn(isolate, 'runBoundedOperatorRead');
  const outcome = vi.fn(() => -1 as const);
  const policy = privateDerbyLayoutPolicy(f.db, outcome);
  const evals = new TableEvaluators(f.db, f.document, 'layout');
  try {
    const good = 'SELECT REMOTE_B.* FROM REMOTE_B JOIN REMOTE_A USING(ID) ORDER BY REMOTE_B.ID';
    const denied = 'SELECT a.* FROM REMOTE_A a JOIN REMOTE_B b USING(ID)';
    const request: OperatorRequest = {
      operation: 'select',
      table: f.b.id,
      keys: [],
      fields: '',
      order: '',
      distinct: false,
    };
    expect(f.run(good)).toEqual([
      { ID: '1', LABEL: 'first' },
      { ID: '2', LABEL: 'second' },
    ]);
    expect(
      executeTableOperator(f.db, f.document, { ...request, sqlText: good }, '', {
        statementPolicy: policy,
      }),
    ).toEqual([{ LABEL: 'first' }, { LABEL: 'second' }]);
    expect(dispatch).toHaveBeenCalledTimes(2);
    dispatch.mockClear();
    for (const statementPolicy of [undefined, policy]) {
      const run = (input: OperatorRequest) =>
        executeTableOperator(f.db, f.document, input, '', { statementPolicy });
      expect(() => run({ ...request, sqlText: denied })).toThrow(/PRIVATE|prohibit|authoriz/i);
      // Select a constant from a derived block so neither mode needs the
      // removed ID slot to bind EXISTS; the denial must be for PRIVATE.
      const named = { ...request, additionalWhere: `EXISTS (SELECT 1 FROM (${denied}) d)` };
      expect(() => run(named)).toThrow(/PRIVATE|prohibit|authoriz/i);
      installSqlReplay(
        vm,
        f.db,
        f.document,
        'layout',
        evals,
        (work) => work(),
        undefined,
        statementPolicy,
      );
      expect(() =>
        vm
          .unwrapResult(
            vm.evalCode(`__mintNamedSql(${JSON.stringify(JSON.stringify(named))}, 'display')`),
          )
          .dispose(),
      ).toThrow(/PRIVATE|prohibit|authoriz/i);
    }
    expect(() =>
      executeTableOperator(
        f.db,
        f.document,
        { ...request, sqlText: 'SELECT REMOTE_B.* FROM REMOTE_B JOIN MAIN_T USING(ID)' },
        '',
        { statementPolicy: policy },
      ),
    ).toThrow(/異なるDB/);
    expect(outcome).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  } finally {
    evals.close();
    vm.dispose();
    dispatch.mockRestore();
    f.close();
  }
});

test('raw SQL cannot cross DB IDs, access undeclared data, reach main copies or escape its authorizer', () => {
  const f = fixture();
  try {
    const snapshot = readFileSync(join(f.directory, subDbPath(f.binding)));
    const main = f.db.prepare('SELECT * FROM ledger').all();
    for (const sql of [
      'SELECT a.ID FROM REMOTE_A a JOIN MAIN_T b ON a.ID=b.ID',
      'SELECT b.ID FROM MAIN_T b JOIN REMOTE_A a ON a.ID=b.ID',
      'SELECT ID FROM REMOTE_A WHERE ID IN (SELECT ID FROM MAIN_T)',
      'WITH unused AS (SELECT ID FROM MAIN_T) SELECT ID FROM REMOTE_A',
      'SELECT ID FROM REMOTE_A UNION ALL SELECT ID FROM REMOTE_OTHER',
      'SELECT a.ID FROM REMOTE_A a JOIN REMOTE_OTHER b ON a.ID=b.ID',
      'SELECT PRIVATE FROM REMOTE_A',
      'SELECT * FROM REMOTE_A',
      'SELECT ID FROM secret',
      'SELECT ID FROM legacy_remote',
      'SELECT ID FROM main.ledger',
      "SELECT load_extension('unsafe') FROM REMOTE_A",
      'SELECT ID FROM REMOTE_A; DELETE FROM MAIN_T',
      "ATTACH DATABASE ':memory:' AS bad",
      'PRAGMA writable_schema=ON',
    ])
      expect(() => f.run(sql), sql).toThrow();
    expect(f.db.prepare('SELECT * FROM ledger').all()).toEqual(main);
    expect(readFileSync(join(f.directory, subDbPath(f.binding)))).toEqual(snapshot);
    const duplicate = { ...structuredClone(f.a), id: 'REMOTE_ALIAS' };
    f.document.tables.push(duplicate);
    expect(() => f.run('SELECT a.ID FROM REMOTE_A a JOIN REMOTE_ALIAS b ON a.ID=b.ID')).toThrow(
      /同じ物理表/,
    );
    f.document.tables.pop();
    f.a.fields.find((field) => field.id === 'LABEL')!.attributes.PhysicalID = 'different_column';
    expect(() => f.run('SELECT ID FROM REMOTE_A')).toThrow(/PhysicalID/);
  } finally {
    f.close();
  }
});

test('sub-DB SQL uses uncommitted main separately, refuses stale/missing bindings and retains decimal fallback protection', () => {
  const f = fixture();
  try {
    f.db.exec("BEGIN IMMEDIATE; UPDATE ledger SET LABEL='uncommitted' WHERE ID=1");
    expect(f.run('SELECT ID,LABEL FROM MAIN_T')).toEqual([{ ID: '1', LABEL: 'uncommitted' }]);
    expect(f.run('SELECT ID,LABEL FROM REMOTE_A WHERE ID=1')).toEqual([
      { ID: '1', LABEL: 'alpha' },
    ]);
    const query = compileOperatorRead(f.db, f.document, 'SELECT ID FROM REMOTE_A');
    const safeFallback = "SELECT ID FROM REMOTE_A WHERE LABEL NOT GLOB 'z*' ORDER BY ID";
    const decimalFallback = "SELECT ID FROM REMOTE_A WHERE AMOUNT NOT GLOB 'z*'";
    expect(() => compileOperatorRead(f.db, f.document, safeFallback)).toThrow('D16(3)');
    expect(() => f.run(safeFallback)).toThrow('D16(3)');
    const characterFallback = "SELECT ID FROM REMOTE_A WHERE LABEL NOT GLOB 'z*' AND LABEL='alpha'";
    expect(() => compileOperatorRead(f.db, f.document, characterFallback)).toThrow(/空白補完/);
    expect(() => f.run(characterFallback)).toThrow(/空白補完/);
    expect(() => compileOperatorRead(f.db, f.document, decimalFallback)).toThrow('D16(3)');
    expect(() => f.run(decimalFallback)).toThrow('D16(3)');
    const observer = observeUnparsedDecimalReads(f.db, f.document, query.remote);
    const target = query.remote[0]!;
    observer.onRead(target.physical, 'AMOUNT', target.schema);
    expect(observer.assert).toThrow(/DECIMAL/);
    expect(() =>
      withOperatorReadAuthorization(
        f.db,
        f.document,
        () => f.db.prepare(`SELECT LABEL FROM main.ledger`),
        [],
        undefined,
        query.remote,
      ),
    ).toThrow();
    f.db.exec('ROLLBACK');
    expect(f.db.prepare('SELECT LABEL FROM ledger').get()!.LABEL).toBe('main lookalike');
    f.store.unbindSubDb(f.project.id, 'READ');
    // Unbinding reveals the retained JDBC dialect, not a fallback main table.
    expect(() => f.run('SELECT ID FROM REMOTE_A')).toThrow(/READ: 対応していないDB方言/);
  } finally {
    f.close();
  }
});

test('generated snapshot addWhere shares raw authorization for nested predicates, Count and qualified fields', () => {
  const f = fixture();
  try {
    const input: OperatorRequest = {
      operation: 'select',
      table: f.a.id,
      keys: [],
      fields: 'ID,LABEL',
      order: '',
      distinct: false,
      additionalWhere: "REMOTE_A.ID IN (SELECT ID FROM REMOTE_B WHERE LABEL='second')",
    };
    expect(executeTableOperator(f.db, f.document, input)).toEqual([{ ID: '2', LABEL: 'beta' }]);
    expect(
      executeTableOperator(f.db, f.document, { ...input, operation: 'count', fields: '' }),
    ).toBe(1);
    expect(
      executeTableOperator(f.db, f.document, {
        ...input,
        additionalWhere: 'AMOUNT>999999999999999999.12',
      }),
    ).toEqual([{ ID: '2', LABEL: 'beta' }]);
    for (const additionalWhere of [
      'PRIVATE IS NOT NULL',
      'ID IN (SELECT ID FROM MAIN_T)',
      'ID IN (SELECT ID FROM REMOTE_OTHER)',
      'ID IN (SELECT ID FROM secret)',
      '1=1; DELETE FROM REMOTE_A',
    ])
      expect(
        () => executeTableOperator(f.db, f.document, { ...input, additionalWhere }),
        additionalWhere,
      ).toThrow();
    expect(f.db.prepare('SELECT LABEL FROM ledger').get()?.LABEL).toBe('main lookalike');
  } finally {
    f.close();
  }
});

test('snapshot views authorize declared same-DB expansion and validate logical uniqueness without source constraints', () => {
  const f = fixture();
  try {
    f.writer
      .exec(`CREATE VIEW public_view AS SELECT ledger.ID,details.LABEL FROM ledger JOIN details USING(ID);
      CREATE VIEW nested_view AS SELECT ID,LABEL FROM public_view;
      CREATE VIEW binary_view AS SELECT ID,BYTES FROM ledger;
      CREATE VIEW wide_view AS SELECT ID,LABEL,AMOUNT FROM ledger;
      CREATE VIEW schema_view AS SELECT rootpage AS ID,name AS LABEL FROM sqlite_schema WHERE type='table';
      CREATE VIEW hidden_view AS SELECT ID,PRIVATE AS LABEL FROM ledger;
      CREATE VIEW secret_view AS SELECT ID,'secret' AS LABEL FROM secret;
      CREATE VIEW duplicate_view AS SELECT ID,LABEL FROM public_view UNION ALL SELECT ID,LABEL FROM public_view;`);
    f.store.bindSubDb(f.project.id, 'READ', join(f.root, 'source.sqlite'));
    const view = (id: string, physical: string) => ({
      ...structuredClone(f.b),
      id,
      attributes: { DB: 'READ', ModuleID: physical },
    });
    const publicView = view('PublicView', 'public_view'),
      nested = view('NestedView', 'nested_view');
    const binaryView = {
      ...view('BinaryView', 'binary_view'),
      fields: f.a.fields.filter((field) => ['ID', 'BYTES'].includes(field.id)),
    };
    const wideView = view('WideView', 'wide_view');
    f.document.tables.push(publicView, nested, binaryView, wideView);
    const outcome = vi.fn(() => -1 as const);
    const statementPolicy = privateDerbyLayoutPolicy(f.db, outcome);
    const privateRead = (sqlText: string) =>
      executeTableOperator(
        f.db,
        f.document,
        {
          operation: 'select',
          table: nested.id,
          keys: [],
          fields: '',
          order: '',
          distinct: false,
          sqlText,
        },
        '',
        { statementPolicy },
      );
    expect(privateRead('SELECT ID,LABEL FROM NestedView ORDER BY ID')).toEqual([
      { ID: '1', LABEL: 'first' },
      { ID: '2', LABEL: 'second' },
    ]);
    expect(() => privateRead('SELECT * FROM WideView')).toThrow(/AMOUNT|prohibit|authoriz/i);
    expect(f.run('SELECT ID,LABEL FROM WideView ORDER BY ID')).toEqual([
      { ID: '1', LABEL: 'alpha' },
      { ID: '2', LABEL: 'beta' },
    ]);
    expect(
      executeTableOperator(f.db, f.document, {
        operation: 'select',
        table: wideView.id,
        keys: [],
        fields: '',
        order: '',
        distinct: false,
      }),
    ).toEqual([
      { ID: '1', LABEL: 'alpha' },
      { ID: '2', LABEL: 'beta' },
    ]);
    expect(() => f.run('SELECT AMOUNT FROM WideView')).toThrow();
    expect(f.run('SELECT BYTES FROM BinaryView WHERE ID=1')).toEqual([
      { BYTES: { $xteaNativeBytes: 'AP8=', kind: 'blob' } },
    ]);
    expect(f.run('SELECT ID,LABEL FROM NestedView ORDER BY ID')).toEqual([
      { ID: '1', LABEL: 'first' },
      { ID: '2', LABEL: 'second' },
    ]);
    expect(
      executeTableOperator(f.db, f.document, {
        operation: 'count',
        table: publicView.id,
        keys: [],
        fields: '',
        order: '',
        distinct: false,
        additionalWhere: 'ID=2',
      }),
    ).toBe(1);
    for (const physical of ['hidden_view', 'secret_view', 'duplicate_view']) {
      const invalid = view('InvalidView', physical);
      f.document.tables.push(invalid);
      expect(() => f.run('SELECT ID,LABEL FROM InvalidView'), physical).toThrow();
      expect(() => privateRead('SELECT ID,LABEL FROM InvalidView'), physical).toThrow();
      f.document.tables.pop();
    }
    const internal = {
      ...view('DeclaredInternal', 'sqlite_schema'),
      fields: [{ ...newField('rootpage', 'rootpage'), type: 'INTEGER' }, newField('name', 'name')],
    };
    f.document.tables.push(internal, view('SchemaView', 'schema_view'));
    expect(() => f.run('SELECT ID,LABEL FROM SchemaView')).toThrow();
    f.document.tables.splice(-2);
    binaryView.keys = [];
    expect(() => f.run('SELECT ID FROM BinaryView')).toThrow(/主キー/);
    // Even a declared dependency does not grant its undeclared columns.
    f.document.tables.splice(f.document.tables.indexOf(publicView), 1);
    expect(() => f.run('SELECT ID FROM NestedView')).toThrow();
    expect(() => privateRead('SELECT ID FROM NestedView')).toThrow();
    expect(outcome).not.toHaveBeenCalled();
  } finally {
    f.close();
  }
});
