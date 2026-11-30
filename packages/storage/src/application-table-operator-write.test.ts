import { expect, test, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newDocument,
  newField,
  newFunction,
  newTable,
  type ModelDocument,
  type ModelTable,
} from '@xtea/model';
import { bindCredentialSqlPolicy } from './connection-sql-policy';
import { executionFixture } from '../../../tests/fixtures/execution';
import {
  borrowedAuditDelta,
  borrowedAuditEntry,
  borrowedIds,
  borrowedRead,
  borrowedVersionTokens,
  borrowedXf000Fixture,
  borrowedXf000Routes,
  deleteBorrowed,
  insertBorrowed,
  updateBorrowed,
} from '../../../tests/fixtures/owner-close-xf000';
import { bindTransactionGuard } from './connection-authorization';
import { StorageError } from './errors';
import { ProjectStore } from './index';
import { ScriptExecution } from './application-execution';
import { RuleExecution } from './application-rule-execution';
import { StatementDiagnosticStore } from './application-statement-diagnostics';
import { testApplicationWorkspacePort } from '../../../tests/fixtures/application-workspace-test-port';
import { ApplicationTransactionCoordinator } from './application-transaction-coordinator';
import { openDatabase, transaction } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { executeMigration } from './application-migration';
import { bindSession, newRuntimeSession } from './application-session';
import { evaluateLoginScript } from './application-rules';
import * as sqlReplayHost from './application-sql-replay';
import * as operatorIsolate from './application-operator-isolate';
import {
  bindOperatorStatementTurn,
  executeOperatorStatement,
  executeTableOperator,
  privateOperatorStatementPolicy,
  type OperatorStatementEffect,
  type OperatorReplay,
  type OperatorRequest,
} from './application-table-operator';
import {
  operatorParser,
  operatorRefusalKind,
  operatorStatementRefusal,
} from './application-operator-input';
import { isTerminalHostError } from './errors';
import { __sqliteHelperTest } from './sqlite-helper';

test('RV-10 rejected replay INSERT leaves the DB unchanged and a child timer can run', async () => {
  const f = executionFixture('ReplayTimer');
  f.child.attributes.TimerOption = 'CONSOLE';
  f.child.scripts[0]!.text = "instance.returnMap.put('TIMER_RAN',true);";
  f.root.scripts[0]!.text = `
    var op=instance.createTableOperator('Insert','${f.table.id}');
    op.setValueOf('ID',1); op.setValueOf('COUNT',99);
    op.setSqlText(op.getSqlText());
    var count=op.execute();
    if(count!==-1) throw Error('Expected rejected replay INSERT, got '+count);
    instance.callFunction('${f.child.id}');
    instance.returnMap.put('REPLAY_COUNT',count);
  `;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-replay-timer-')));
  const id = store.create({ name: f.document.id }).id;
  const path = join(store.root, id, 'data.sqlite3');
  const snapshot = () => {
    const db = openDatabase(path, true);
    try {
      return {
        rows: db
          .prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.table.id)))
          .all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      db.close();
    }
  };
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    store.writeApplicationRecord(
      id,
      f.document.functions.find((fn) => fn.type === 'XF200')!.id,
      'create',
      {
        definitionRevision: 1,
        values: { ID: '1', COUNT: '7' },
      },
    );
    const before = snapshot();
    let state = await store.startExecution(
      id,
      f.root.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      },
      'owner',
    );
    for (const choice of [0, 1]) {
      expect(state.pending?.dialog.kind, state.error ?? state.logs.join('\n')).toBe('timerConsole');
      expect(snapshot()).toEqual(before);
      state = await store.replyExecution(
        id,
        state.id,
        {
          stepId: state.pending!.stepId,
          cancel: false,
          values: {},
          choice,
        },
        'owner',
      );
    }
    expect(state).toMatchObject({
      status: 'completed',
      commits: 0,
      result: { TIMER_RAN: true, REPLAY_COUNT: -1 },
    });
    expect(snapshot()).toEqual(before);
  } finally {
    await store.closeExecutions();
  }
});

function setup(
  id: string,
  configure?: (table: ModelTable, document: ModelDocument) => void,
  commitProbe = false,
) {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-write-')));
  const project = store.create({ name: id }).id;
  const document = newDocument('runtime', id, id);
  const table = newTable(id + '_T', id);
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 9, nullable: false },
    { ...newField('AMOUNT', 'Amount'), type: 'DECIMAL', size: 22, scale: 2 },
    { ...newField('NOTE', 'Note'), size: 100 },
    { ...newField('DAY', 'Day'), type: 'DATE', size: 10 },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  document.tables = [table];
  configure?.(table, document);
  if (commitProbe) {
    const fn = newFunction('CommitProbe', table, 'XF000');
    fn.scripts = [
      {
        id: 'probe',
        name: 'probe',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `
      instance.createTableOperator('INSERT INTO ${table.id} (ID) VALUES (99)').execute();
      var p=instance.parmMap, op;
      try {
        if (p.get('MODE')==='ordinary') throw Error('ordinary caught error');
        if (p.get('MODE')==='raw') op=instance.createTableOperator(p.get('SQL'));
        else if (p.get('MODE')==='CopyDiagnostic') {
          const ev=instance.createTableEvaluator('${table.id}');
          ev.addKeyValue('AMOUNT >','0.1');
          const diagnostic=ev.getSQLToSelect();
          instance.createTableOperator(diagnostic).execute();
          const copy=String(diagnostic);
          instance.returnMap.put('HELPER_POS',copy.indexOf('xtea_number_key')+1);
          op=instance.createTableOperator(copy);
        } else if (p.get('MODE')==='CallDiagnostic' || p.get('MODE')==='SessionDiagnostic') {
          const ev=instance.createTableEvaluator('${table.id}');
          ev.addKeyValue('AMOUNT >','0.1');
          const diagnostic=ev.getSQLToSelect();
          p.put('DIAGNOSTIC',diagnostic);
          p.put('CONTROL',diagnostic);
          if(p.get('MODE')==='CallDiagnostic') instance.callFunction('DiagnosticChild');
          else session.executeFunction('DiagnosticChild',p);
          const mode=p.get('SQL');
          instance.returnMap.put('UNCHANGED',p.get('DIAGNOSTIC')===diagnostic);
          instance.returnMap.put('DELETED',!p.containsKey('DIAGNOSTIC'));
          instance.returnMap.put('CHILD_ACK',p.get('CHILD_ACK'));
          // An unrelated Map mutation must not invalidate a preserved slot.
          instance.returnMap.put('CONTROL',p.get('CONTROL')===diagnostic);
          if(mode!=='deleted') {
            const read=instance.createTableOperator(p.get('DIAGNOSTIC'));
            instance.returnMap.put('READ_COUNT',read.execute());
          }
        } else if (p.get('MODE').startsWith('Evaluator')) {
          var evaluator=instance.createTableEvaluator('${table.id}');
          evaluator.setOrderBy(p.get('SQL'));
          if (p.get('MODE')==='EvaluatorDiagnostic') evaluator.getSQLToSelect();
          else evaluator.select();
        } else if (p.get('MODE')==='Order') {
          op=instance.createTableOperator('Select','${table.id}');
          op.setOrderBy(p.get('SQL'));
        } else {
          op=instance.createTableOperator(p.get('MODE'),'${table.id}');
          if (p.get('MODE')==='Update') op.addValue('NOTE','changed');
          op.addWhere(p.get('SQL'));
        }
        if (op) instance.returnMap.put('COUNT',op.execute());
      } catch (e) { instance.returnMap.put('CAUGHT', /ordinary caught error/.test(String(e))); }
      try { instance.commit(); } catch (e) {}
    `,
      },
    ];
    const child = newFunction('DiagnosticChild', table, 'XF000');
    child.scripts = [
      {
        ...fn.scripts[0]!,
        text: `
        const p=instance.parmMap, sql=p.get('DIAGNOSTIC');
        if(typeof sql!=='string' || !sql.includes('xtea_number_key')) throw Error('Child must receive display text only');
        p.put('CHILD_ACK',true);
        if(p.get('SQL')==='replaced') p.put('DIAGNOSTIC',sql);
        if(p.get('SQL')==='deleted') p.remove('DIAGNOSTIC');
      `,
      },
    ];
    document.functions.push(fn, child);
  }
  store.saveApplication(project, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(project, 1, document.id);
  const db = openDatabase(join(store.root, project, 'data.sqlite3'));
  const physical = quote(physicalTable(db, document.id, table.id));
  const state = newRuntimeSession(db, document, 1);
  bindSession(db, state, document);
  function run(code: string) {
    evaluateLoginScript(db, {
      ...document,
      scripts: [
        { id: 'write', name: 'write', event: 'LoginScript', phase: '', attributes: {}, text: code },
      ],
    });
    return JSON.parse(state.attributes.Result ?? 'null') as unknown;
  }
  const start = (SQL: string, MODE = 'raw') =>
    store.startExecution(
      project,
      'CommitProbe',
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { SQL, MODE },
      },
      'owner',
    );
  return { db, table, document, physical, run, start, store, project };
}

test('FIX-1124c 1b keeps actual business constraints separate from replay text and host metadata', () => {
  const { db, document, table, physical } = setup('ConstraintOrigin');
  const request: OperatorRequest = {
    operation: 'insert',
    table: table.id,
    keys: [],
    fields: '',
    order: '',
    distinct: false,
    values: { ID: 1 },
  };
  const failure = (run: () => unknown) => {
    try {
      run();
    } catch (error) {
      return error;
    }
    throw new Error('Expected the original exception');
  };
  try {
    let plan: OperatorReplay | undefined;
    const display = executeTableOperator(db, document, { ...request, renderSql: true }, '', {
      capture: (compiled) => {
        plan = compiled;
      },
    });
    expect(typeof display).toBe('string');
    expect(plan).toBeDefined();
    db.exec(`BEGIN; INSERT INTO ${physical} (ID) VALUES (1);`);
    for (const [origin, options] of [
      ['verified-replay', { replay: plan }],
      ['raw-sql', {}],
    ] as const) {
      const input = { ...request, sqlText: String(display) };
      const error = failure(() =>
        executeTableOperator(db, document, input, '', { ...options, throwWriteFailure: true }),
      );
      expect(operatorStatementRefusal(error)).toEqual({
        kind: 'business-constraint',
        reason: 'primary-key',
        source: origin,
        offset: 0,
      });
      expect(executeTableOperator(db, document, input, '', options)).toBe(-1); // Legacy count unchanged.
    }
    // Same SQLite extended error class, but from the audit DML, not the RETURNING step.
    db.exec('CREATE UNIQUE INDEX audit_once ON xtea_app_history(operation)');
    expect(executeTableOperator(db, document, { ...request, values: { ID: 2 } })).toBe(1);
    const metadata = failure(() =>
      executeTableOperator(db, document, { ...request, values: { ID: 3 } }, '', {
        throwWriteFailure: true,
      }),
    );
    expect(metadata).toMatchObject({ code: 'ERR_SQLITE_ERROR', errcode: 2067 });
    expect(operatorStatementRefusal(metadata)).toBeUndefined();
    expect(db.prepare(`SELECT ID FROM ${physical} ORDER BY ID`).all()).toEqual([
      { ID: 1 },
      { ID: 2 },
    ]);
    expect(db.prepare('SELECT record_key FROM xtea_app_versions').all()).toEqual([
      { record_key: '["2"]' },
    ]);
    db.exec('ROLLBACK');
  } finally {
    db.close();
  }
});

function privateStatementFixture(
  id: string,
  configure?: (table: ModelTable, document: ModelDocument) => void,
) {
  const f = setup(id, configure);
  const path = String(f.db.prepare('PRAGMA database_list').get()!.file);
  const sidecar = path + '.statement-test';
  const diagnostics = new StatementDiagnosticStore(sidecar);
  const record = diagnostics.createRecord();
  const effects: OperatorStatementEffect[] = [];
  const session = newRuntimeSession(f.db, f.document, 1);
  const turn = Object.freeze({
    policy: privateOperatorStatementPolicy(f.db),
    record,
    onEffect: (effect: OperatorStatementEffect) => effects.push(effect),
  });
  const unbind = bindOperatorStatementTurn(f.db, turn);
  const observer = openDatabase(path, true);
  const snapshot = (conn: DatabaseSync = observer) => ({
    rows: conn.prepare(`SELECT ID,NOTE FROM ${f.physical} ORDER BY ID`).all(),
    audit: conn
      .prepare('SELECT operation,before_json,after_json FROM xtea_app_history ORDER BY rowid')
      .all(),
    versions: conn
      .prepare(
        'SELECT table_id,record_key,token FROM xtea_app_versions ORDER BY table_id,record_key',
      )
      .all(),
  });
  const script = (text: string, event = 'execute') => ({
    id: 'PrivateProbe',
    name: 'PrivateProbe',
    event,
    phase: '',
    attributes: {},
    text,
  });
  const run = (text: string) => {
    const fn = newFunction('PrivateProbe', f.table, 'XF000');
    fn.scripts = [script(text)];
    f.document.functions.push(fn);
    return new ScriptExecution(
      f.db,
      f.document,
      session,
      fn.id,
      {},
      () => {},
      () => {},
      undefined,
      undefined,
      undefined,
      true,
    );
  };
  const close = () => {
    unbind();
    diagnostics.close();
    observer.close();
    if (f.db.isOpen) f.db.close();
  };
  return {
    ...f,
    turn,
    session,
    sidecar,
    diagnostics,
    record,
    effects,
    observer,
    snapshot,
    run,
    close,
    script,
  };
}

test('FIX-1124c 1b r1: only source-illegal operator refusals append rejection diagnostics', () => {
  const f = privateStatementFixture('OriginR1', (table) => {
    table.fields.push(
      { ...newField('K', 'Bytes'), type: 'VARCHAR FOR BIT DATA', size: 12 },
      { ...newField('C', 'Text'), type: 'CLOB', size: 100 },
    );
  });
  const run = (operation: 'select' | 'update', sqlText: string) =>
    executeOperatorStatement(
      f.db,
      f.document,
      {
        operation,
        table: f.table.id,
        keys: [],
        fields: '',
        order: '',
        distinct: false,
        sqlText,
      },
      'OriginR1',
      f.turn,
    );
  try {
    const before = f.snapshot();
    const id = f.table.id;
    const cast = `UPDATE ${id} SET ID=CAST(K AS INTEGER)`;
    expect(run('update', cast)).toMatchObject({
      kind: 'rejected',
      diagnostic: { reason: 'binary-cast-type', position: cast.indexOf('CAST') + 1 },
    });
    expect(run('select', `SELECT ID FROM ${id} WHERE K < 1`)).toMatchObject({
      kind: 'rejected',
      diagnostic: { reason: 'mixed-byte-comparison' },
    });
    expect(run('select', `SELECT ID FROM ${id} WHERE C='a'`)).toMatchObject({
      kind: 'rejected',
      diagnostic: { reason: 'noncomparable-type' },
    });
    expect(run('select', `SELECT ID FROM ${id} WHERE C LIKE 'a%'`)).toMatchObject({
      kind: 'failure',
    });
    expect(f.diagnostics.read(f.record.id).map(({ reason }) => reason)).toEqual([
      'binary-cast-type',
      'mixed-byte-comparison',
      'noncomparable-type',
    ]);
    expect(f.effects).toEqual([]);
    expect(f.snapshot()).toEqual(before);
  } finally {
    f.close();
  }
});

test.each(['XF000', 'rule'] as const)(
  'FIX-1124c 1c r1: %s resolves the SQL constructor before executing the typed refusal',
  async (bridge) => {
    const f = privateStatementFixture('ResolveOnly', (table) => {
      table.fields.push({ ...newField('K', 'Bytes'), type: 'VARCHAR FOR BIT DATA', size: 12 });
    });
    const id = f.table.id;
    const bad = `UPDATE ${id} SET ID=CAST(K AS INTEGER)`;
    const text = `
      const p=instance.returnMap;
      p.put('A', instance.createTableOperator("INSERT INTO ${id} (ID,NOTE) VALUES (1,'prior')").execute());
      const op=session.createTableOperator(${JSON.stringify(bad)});
      p.put('CONSTRUCTED', String(op.getSqlText()) === ${JSON.stringify(bad)});
      p.put('COUNT',op.execute());
      instance.commit();
    `;
    try {
      const result = { A: 1, CONSTRUCTED: true, COUNT: -1 };
      if (bridge === 'XF000') {
        const done = await f.run(text).start();
        expect(done, done.error).toMatchObject({ status: 'completed', commits: 1, result });
      } else {
        const rules = new RuleExecution(f.db, f.document);
        const commit = vi.fn(({ action }: { action: string }) => {
          expect(action).toBe('commit');
          expect(f.snapshot().rows).toEqual([]);
          f.db.exec('COMMIT');
          return null;
        });
        try {
          rules.enableSyncControl(commit, () => {});
          f.db.exec('BEGIN');
          rules.run([f.script(text)], 'private SQL construction');
          expect(rules.returnMap()).toMatchObject(result);
          expect(commit).toHaveBeenCalledTimes(1);
        } finally {
          rules.close();
        }
      }
      const entries = f.diagnostics.read(f.record.id);
      expect(entries).toMatchObject([
        {
          attempt: 2,
          reason: 'binary-cast-type',
          position: bad.indexOf('CAST') + 1,
          source: 'raw-sql',
        },
      ]);
      expect(f.snapshot().rows).toEqual([{ ID: 1, NOTE: 'prior' }]);
      expect(f.snapshot().audit.map(({ operation }) => operation)).toEqual(['operator-insert']);
      expect(f.snapshot().versions.map(({ record_key }) => record_key)).toEqual(['["1"]']);
      expect(f.effects).toEqual([{ operation: 'insert', count: 1, tables: [id], lane: f.db }]);
    } finally {
      f.close();
    }
  },
);

test.each(['persistent', 'one-shot'] as const)(
  'FIX-1124c 1c r1: %s scalar cardinality rejects the statement, not the owner',
  async (reader) => {
    const f = privateStatementFixture('ScalarCardinality');
    const id = f.table.id;
    const query = `SELECT ID FROM ${id} WHERE NOTE=(SELECT NOTE FROM ${id})`;
    const before = f.snapshot();
    try {
      const text = `
        const p=instance.returnMap;
        instance.createTableOperator("INSERT INTO ${id} (ID,NOTE) VALUES (1,'A'),(2,'A')").execute();
        const op=instance.createTableOperator(${JSON.stringify(query)});
        p.put('COUNT',op.execute());
        instance.createTableOperator("INSERT INTO ${id} (ID,NOTE) VALUES (3,'B')").execute();
        instance.commit();
      `;
      const run = f.run(text);
      const { fallbacks } = __sqliteHelperTest.counts();
      if (reader === 'one-shot') __sqliteHelperTest.fallbackOnce();
      const done = await run.start();
      expect(done, done.error).toMatchObject({
        status: 'completed',
        commits: 1,
        result: { COUNT: -1 },
      });
      expect(__sqliteHelperTest.counts().fallbacks).toBe(
        fallbacks + (reader === 'one-shot' ? 1 : 0),
      );
      const entries = f.diagnostics.read(f.record.id);
      expect(entries).toMatchObject([
        { attempt: 2, reason: 'scalar-cardinality', source: 'raw-sql' },
      ]);
      expect(done.logs.filter((line) => line.includes(entries[0]!.id))).toHaveLength(1);
      const committed = f.snapshot();
      expect(committed.rows).toEqual([
        { ID: 1, NOTE: 'A' },
        { ID: 2, NOTE: 'A' },
        { ID: 3, NOTE: 'B' },
      ]);
      expect(committed.audit).toHaveLength(before.audit.length + 2);
      expect(committed.versions.map(({ record_key }) => record_key)).toEqual([
        '["1"]',
        '["2"]',
        '["3"]',
      ]);
      expect(f.effects.map(({ operation, count }) => [operation, count])).toEqual([
        ['insert', 2],
        ['insert', 1],
      ]);
    } finally {
      f.close();
    }
  },
);

test('FIX-1124c 1c later tuple rejection and replay survive A/B commit and repeated reply', async () => {
  const f = privateStatementFixture('StatementReply');
  const name = f.table.id;
  try {
    const run = f.run(`
      var p=instance.returnMap;
      instance.createTableOperator("INSERT INTO ${name} (ID,NOTE) VALUES (1,'A')").execute();
      var rejected=instance.createTableOperator("INSERT INTO ${name} (ID,NOTE) VALUES (2,'first'),(1,'duplicate secret')");
      var count; try {count=rejected.execute();} catch(e) {p.put('CAUGHT',true);}
      var replay=session.createTableOperator('Insert','${name}'); replay.setValueOf('ID',1);
      replay.setSqlText(replay.getSqlText());
      p.put('COUNTS',[count,replay.execute()]);
      var option=session.getOptionDialog(); option.addOption('continue'); option.request('After rejection');
      session.createTableOperator("INSERT INTO ${name} (ID,NOTE) VALUES (3,'B')").execute();
      instance.commit();
    `);
    const outside = f.snapshot();
    const waiting = await run.start();
    expect(waiting, waiting.error).toMatchObject({ status: 'waiting', commits: 0 });
    const pending = f.snapshot(f.db);
    expect(f.snapshot()).toEqual(outside);
    expect(pending.rows).toEqual([{ ID: 1, NOTE: 'A' }]);
    expect(pending.audit.map((entry) => entry.operation)).toEqual(['operator-insert']);
    expect(pending.versions.map((entry) => entry.record_key)).toEqual(['["1"]']);
    expect(Number(f.db.prepare('SELECT total_changes() n').get()!.n)).toBeGreaterThan(3);
    const entries = f.diagnostics.read(f.record.id);
    expect(entries.map(({ source, reason }) => [source, reason])).toEqual([
      ['raw-sql', 'primary-key'],
      ['verified-replay', 'primary-key'],
    ]);
    const reply = { stepId: waiting.pending!.stepId, choice: 0, cancel: false, values: {} };
    const done = await run.reply(reply);
    expect(done, done.error).toMatchObject({
      status: 'completed',
      commits: 1,
      result: { COUNTS: [-1, -1] },
    });
    expect(done.result).not.toHaveProperty('CAUGHT');
    expect(done.errorDiagnostics).toBeUndefined(); // No owner exception helper.
    for (const entry of entries)
      expect(done.logs.filter((line) => line.includes(entry.id))).toHaveLength(1);
    expect(done.logs.join('\n')).not.toContain('duplicate secret');
    expect(await run.reply(reply)).toEqual(done);
    expect(f.diagnostics.read(f.record.id)).toEqual(entries);
    expect(f.effects.map(({ operation, count }) => [operation, count])).toEqual([
      ['insert', 1],
      ['insert', 1],
    ]);
    const committed = f.snapshot();
    expect(committed.rows).toEqual([
      { ID: 1, NOTE: 'A' },
      { ID: 3, NOTE: 'B' },
    ]);
    expect(committed.versions).toEqual([
      ...pending.versions,
      expect.objectContaining({ record_key: '["3"]' }),
    ]);
    expect(committed.audit).toHaveLength(2);
    expect(committed.audit[0]).toEqual(pending.audit[0]);
    const reopened = new StatementDiagnosticStore(f.sidecar);
    try {
      expect(reopened.read(f.record.id)).toEqual(entries);
    } finally {
      reopened.close();
    }
  } finally {
    f.close();
  }
});

const uniqueConflictCases = [
  ['column', 'REPLACE'],
  ['table', 'REPLACE'],
  ['column', 'IGNORE'],
  ['table', 'IGNORE'],
  ['table', 'FAIL'],
  ['table', 'ROLLBACK'],
] as const;

test.each(uniqueConflictCases)(
  'RV-OC1C-06: private INSERT and UPDATE abort on retained %s UNIQUE ON CONFLICT %s',
  async (placement, policy) => {
    const f = privateStatementFixture('UniqueConflict');
    const id = f.table.id;
    const constraint = `UNIQUE${placement === 'table' ? '(NOTE)' : ''} ON CONFLICT ${policy}`;
    const insert = (sqlText: string) =>
      executeTableOperator(f.db, f.document, {
        operation: 'insert',
        table: id,
        keys: [],
        order: '',
        fields: '',
        distinct: false,
        sqlText,
      });
    try {
      f.db.exec(`DROP TABLE ${f.physical}; CREATE TABLE ${f.physical} (
        ID INTEGER PRIMARY KEY, AMOUNT TEXT, NOTE TEXT${placement === 'column' ? ' ' + constraint : ''},
        DAY TEXT, UPDCOUNTER INTEGER NOT NULL DEFAULT 0${placement === 'table' ? ', ' + constraint : ''}
      ) STRICT`);
      transaction(f.db, () => {
        expect(
          insert(`INSERT INTO ${id} (ID,NOTE) VALUES (1,'existing'),(2,'update candidate')`),
        ).toBe(2);
      });
      // Rebuild an unrelated field: the conflict policy really is retained by
      // migration, not a different policy installed only for this test.
      f.table.fields.find((field) => field.id === 'DAY')!.type = 'VARCHAR';
      transaction(f.db, () => executeMigration(f.db, f.document, 2, () => ''));
      const schema = () =>
        f.db
          .prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?")
          .get(physicalTable(f.db, f.document.id, id))!.sql;
      const installed = schema();
      expect(installed).toContain(constraint);
      const before = f.snapshot();
      expect(before.rows).toEqual([
        { ID: 1, NOTE: 'existing' },
        { ID: 2, NOTE: 'update candidate' },
      ]);
      expect(before.audit).toHaveLength(1);
      expect(before.versions.map(({ record_key }) => record_key)).toEqual(['["1"]', '["2"]']);
      expect(f.effects).toEqual([]);

      if (policy === 'REPLACE' || policy === 'IGNORE') {
        // With no statement attempt the public operator still obeys SQLite.
        f.db.exec('BEGIN');
        try {
          expect(insert(`INSERT INTO ${id} (ID,NOTE) VALUES (94,'existing')`)).toBe(
            policy === 'REPLACE' ? 1 : 0,
          );
          expect(f.snapshot(f.db).rows.map(({ ID }) => ID)).toEqual(
            policy === 'REPLACE' ? [2, 94] : [1, 2],
          );
        } finally {
          f.db.exec('ROLLBACK');
        }
      }
      const done = await f
        .run(`
        const t='${id}', p=instance.returnMap;
        const a=instance.createTableOperator("INSERT INTO "+t+" (ID,NOTE) VALUES (3,'A')").execute();
        const tuples=instance.createTableOperator("INSERT INTO "+t+" (ID,NOTE) VALUES (4,'must roll back'),(5,'existing')").execute();
        const named=session.createTableOperator('Insert',t); named.setValueOf('ID',6); named.setValueOf('NOTE','existing');
        const generated=named.execute();
        named.setSqlText(named.getSqlText()); const replay=named.execute();
        const update=instance.createTableOperator("UPDATE "+t+" SET NOTE='existing' WHERE ID=2").execute();
        const b=session.createTableOperator("INSERT INTO "+t+" (ID,NOTE) VALUES (7,'B')").execute();
        p.put('COUNTS',[a,tuples,generated,replay,update,b]);
        instance.commit();
      `)
        .start();
      expect(done, done.error).toMatchObject({
        status: 'completed',
        commits: 1,
        result: { COUNTS: [1, -1, -1, -1, -1, 1] },
      });
      const entries = f.diagnostics.read(f.record.id);
      expect(entries.map(({ attempt, reason, source }) => [attempt, reason, source])).toEqual([
        [2, 'unique', 'raw-sql'],
        [3, 'unique', 'generated-sql'],
        [4, 'unique', 'verified-replay'],
        [5, 'unique', 'raw-sql'],
      ]);
      expect(f.effects).toEqual(
        [1, 1].map((count) => ({ operation: 'insert', count, tables: [id], lane: f.db })),
      );
      const after = f.snapshot();
      expect(after.rows).toEqual([...before.rows, { ID: 3, NOTE: 'A' }, { ID: 7, NOTE: 'B' }]);
      expect(after.audit[0]).toEqual(before.audit[0]);
      expect(
        after.audit
          .slice(1)
          .map((entry) => [
            entry.operation,
            JSON.parse(String(entry.after_json)).rows.map((row: { ID: string }) => row.ID),
          ]),
      ).toEqual([
        ['operator-insert', ['3']],
        ['operator-insert', ['7']],
      ]);
      expect(after.versions).toEqual([
        ...before.versions,
        { table_id: id, record_key: '["3"]', token: expect.any(String) },
        { table_id: id, record_key: '["7"]', token: expect.any(String) },
      ]);
      expect(schema()).toBe(installed);
    } finally {
      f.close();
    }
  },
);

test.each([
  [
    'column PRIMARY KEY',
    'ID INTEGER PRIMARY KEY ON CONFLICT REPLACE, NOTE TEXT',
    "(1,'replace me')",
    'primary-key',
  ],
  [
    'table PRIMARY KEY',
    'ID INTEGER, NOTE TEXT, PRIMARY KEY(ID) ON CONFLICT IGNORE',
    "(1,'ignore me')",
    'primary-key',
  ],
  [
    'NOT NULL REPLACE',
    "ID INTEGER PRIMARY KEY, NOTE TEXT NOT NULL ON CONFLICT REPLACE DEFAULT 'not the supplied value'",
    '(2,NULL)',
    'not-null',
  ],
  [
    'NOT NULL IGNORE',
    'ID INTEGER PRIMARY KEY, NOTE TEXT NOT NULL ON CONFLICT IGNORE',
    '(2,NULL)',
    'not-null',
  ],
  [
    'table CHECK suffix',
    "ID INTEGER PRIMARY KEY, NOTE TEXT, CHECK(NOTE<>'bad') ON CONFLICT IGNORE",
    "(2,'bad')",
    'check',
  ],
])(
  'RV-OC1C-06: private INSERT rejects %s without changing the committed image',
  async (_form, ddl, tuple, reason) => {
    const f = privateStatementFixture('OtherConflict');
    const id = f.table.id;
    try {
      f.db.exec(`DROP TABLE ${f.physical}; CREATE TABLE ${f.physical} (${ddl}) STRICT;
      INSERT INTO ${f.physical} (ID, NOTE) VALUES (1,'kept');`);
      const before = f.snapshot();
      const done = await f
        .run(`
      instance.returnMap.put('COUNT',instance.createTableOperator("INSERT INTO ${id} (ID,NOTE) VALUES ${tuple}").execute());
      instance.commit();
    `)
        .start();
      expect(done, done.error).toMatchObject({
        status: 'completed',
        commits: 1,
        result: { COUNT: -1 },
      });
      expect(f.diagnostics.read(f.record.id)).toMatchObject([{ reason, source: 'raw-sql' }]);
      expect(f.snapshot()).toEqual(before);
      expect(f.effects).toEqual([]);
    } finally {
      f.close();
    }
  },
);

test('FIX-1124c 1c the diagnostic record is not limited by an inline log or notice cap', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'xtea-diagnostics-')), 'records.sqlite');
  const store = new StatementDiagnosticStore(path);
  const record = store.createRecord();
  const refusal = {
    kind: 'business-constraint',
    reason: 'unique',
    source: 'raw-sql',
    offset: 12,
  } as const;
  const entries = [];
  try {
    for (let i = 0; i < 225; i++) entries.push(record.append(record.nextAttempt(), refusal));
    expect(record.append(225, refusal)).toEqual(entries[224]);
  } finally {
    store.close();
  }
  const reopened = new StatementDiagnosticStore(path);
  try {
    const first = reopened.read(record.id);
    const second = reopened.read(record.id, first.at(-1)!.attempt);
    const last = reopened.read(record.id, second.at(-1)!.attempt);
    expect([...first, ...second, ...last]).toEqual(entries);
    expect(new Set(entries.map(({ id }) => id)).size).toBe(225);
    expect(reopened.read(record.id, 225)).toEqual([]);
  } finally {
    reopened.close();
  }
});

test.each(['audit', 'version', 'cleanup', 'infrastructure'] as const)(
  'FIX-1124c 1c %s fault poisons catch and commit',
  async (fault) => {
    const f = privateStatementFixture('StatementFault');
    const before = f.snapshot();
    const name = f.table.id;
    const table = fault === 'audit' ? 'xtea_app_history' : 'xtea_app_versions';
    let hits = 0;
    if (fault === 'audit' || fault === 'version')
      f.db.exec(
        `CREATE TEMP TRIGGER fault BEFORE INSERT ON ${table} WHEN ${fault === 'audit' ? "NEW.operation='operator-delete'" : `NEW.record_key='["2"]'`} BEGIN SELECT RAISE(ABORT,'metadata unavailable'); END`,
      );
    if (fault === 'cleanup') {
      const exec = f.db.exec.bind(f.db);
      vi.spyOn(f.db, 'exec').mockImplementation((sql) => {
        if (sql.startsWith('ROLLBACK TO operator_')) {
          hits++;
          throw new Error('savepoint unavailable');
        }
        return exec(sql);
      });
    }
    if (fault === 'infrastructure') {
      const prepare = f.db.prepare.bind(f.db);
      vi.spyOn(f.db, 'prepare').mockImplementation((sql) => {
        if (sql.startsWith('DELETE FROM ') && sql.includes('RETURNING')) {
          hits++;
          throw new Error('database unavailable');
        }
        return prepare(sql);
      });
    }
    try {
      const run = f.run(`
      instance.createTableOperator('INSERT INTO ${name} (ID) VALUES (1)').execute();
      try { instance.createTableOperator('${fault === 'cleanup' ? `INSERT INTO ${name} (ID) VALUES (2),(1)` : fault === 'version' ? `INSERT INTO ${name} (ID) VALUES (2)` : `DELETE FROM ${name} WHERE ID=1`}').execute(); } catch(e) {}
      try { instance.commit(); } catch(e) {}
      instance.returnMap.put('AFTER',true);
    `);
      const done = await run.start();
      expect(done).toMatchObject({ status: 'failed', commits: 0 });
      expect(done.error).toMatch(
        fault === 'cleanup'
          ? /保存点/
          : fault === 'infrastructure'
            ? /database unavailable/
            : /metadata unavailable/,
      );
      if (fault === 'cleanup' || fault === 'infrastructure') expect(hits).toBe(1);
      expect(f.snapshot()).toEqual(before);
      expect(f.diagnostics.read(f.record.id)).toEqual([]);
    } finally {
      vi.restoreAllMocks();
      f.close();
    }
  },
);

test('FIX-1124c 1c the generated Evaluator rejection releases only its statement on the borrowed lane', () => {
  const f = privateStatementFixture('StatementEvaluator', (table) => {
    const side = table.id;
    const rule = (id: string, event: string, text: string) => ({
      id,
      event,
      text,
      name: id,
      phase: '',
      attributes: {},
    });
    table.scripts = [
      {
        ...rule(
          'before',
          'BC',
          `instance.createTableOperator("INSERT INTO ${side} (ID,NOTE) VALUES (99,'before')").execute();`,
        ),
        phase: 'BR()',
      },
      rule('after', 'AC', "throw Error('unexpected AC');"),
    ];
  });
  const id = f.table.id;
  f.db.exec(
    `CREATE UNIQUE INDEX unique_actual_note ON ${f.physical}(NOTE); INSERT INTO ${f.physical}(ID,NOTE) VALUES(1,'taken')`,
  );
  const identity = {
    sessionId: f.session.id,
    projectId: 'fixture',
    definitionId: f.document.id,
    definitionRevision: 1,
  };
  const { port } = testApplicationWorkspacePort(f.db, identity);
  const tx = new ApplicationTransactionCoordinator(port, identity);
  const borrowed = tx.borrow('Probe');
  if (borrowed.kind !== 'owned') throw new Error('Test owner unavailable');
  const rules = new RuleExecution(f.db, f.document);
  try {
    rules.run(
      [
        f.script(`
      var e=instance.createTableEvaluator('${id}');
      e.getFieldOf('${id}_ID').setValue(2); e.getFieldOf('${id}_NOTE').setValue('taken');
      instance.returnMap.put('RESULT',e.insert());
      session.createTableOperator('INSERT INTO ${id} (ID) VALUES (3)').execute();
    `),
      ],
      'private generated DML',
    );
    expect(rules.returnMap()).toMatchObject({ RESULT: -1 });
    expect(f.diagnostics.read(f.record.id)).toMatchObject([
      { source: 'generated-sql', reason: 'unique' },
    ]);
    expect(tx.manual(borrowed.owner, f.snapshot).rows).toEqual([
      { ID: 1, NOTE: 'taken' },
      { ID: 3, NOTE: null },
      { ID: 99, NOTE: 'before' },
    ]);
    expect(f.snapshot().rows).toEqual([{ ID: 1, NOTE: 'taken' }]);
    expect(f.effects.map(({ count }) => count)).toEqual([1, 1]);
    expect(tx.rewind(borrowed.owner).kind).toBe('rewound');
    expect(tx.manual(borrowed.owner, f.snapshot)).toEqual(f.snapshot());
    expect(f.diagnostics.read(f.record.id)).toHaveLength(1);
  } finally {
    rules.close();
    f.close();
  }
});

function withOther(table: ModelTable, document: ModelDocument) {
  const other = newTable('Other', 'Other');
  other.fields = structuredClone(table.fields);
  other.keys = structuredClone(table.keys);
  document.tables.push(other);
}

test.each([
  ['XF000', 'raw'],
  ['XF000', 'replay'],
  ['rule', 'raw'],
  ['rule', 'replay'],
] as const)(
  'FIX-1124c 1c2 %s %s dispatch registers the authorized effective DELETE exactly once',
  async (bridge, source) => {
    const f = privateStatementFixture('Replacement', withOther);
    const sql = `DELETE FROM ${f.table.id} WHERE ID=1`;
    const other = quote(physicalTable(f.db, f.document.id, 'Other'));
    const text = `
    const a=instance.createTableOperator('Update','Other');
    a.addKeyValue('MISSING',0); a.addWhere('MISSING=0'); a.setValueOf('NOTE','unused');
    a.setDistinctFields('MISSING'); a.setOrderBy('ID');
    ${
      source === 'raw'
        ? `a.setSqlText('${sql}');`
        : `
      const mint=session.createTableOperator('Delete','${f.table.id}'); mint.addKeyValue('ID',1);
      a.setSqlText(mint.getSqlText());`
    }
    const count=a.execute(), zero=a.execute();
    const read=instance.createTableOperator('Count','Other').execute();
    instance.returnMap.put('RESULT',[count,zero,read]);
  `;
    try {
      f.db.exec(
        `INSERT INTO ${f.physical}(ID,NOTE) VALUES (1,'delete me'),(2,'keep'); INSERT INTO ${other}(ID,NOTE) VALUES(1,'different table');`,
      );
      const prefix = f.snapshot();
      if (bridge === 'XF000') {
        const owner = f.run(text + 'instance.commit();');
        expect(await owner.start()).toMatchObject({
          status: 'completed',
          commits: 1,
          result: { RESULT: [1, 0, 1] },
        });
      } else {
        const rules = new RuleExecution(f.db, f.document);
        const noteWrite = vi.fn();
        rules.enableSyncControl(() => {
          throw new Error('Unexpected owner control.');
        }, noteWrite);
        try {
          transaction(f.db, () => {
            rules.run([f.script(text)], 'table rule');
            expect(rules.returnMap()).toMatchObject({ RESULT: [1, 0, 1] });
            expect(f.snapshot()).toEqual(prefix);
          });
          expect(noteWrite).toHaveBeenCalledTimes(1);
        } finally {
          rules.close();
        }
      }
      const after = f.snapshot();
      expect(after.rows).toEqual([{ ID: 2, NOTE: 'keep' }]);
      expect(Number(f.db.prepare(`SELECT COUNT(*) AS n FROM ${other}`).get()!.n)).toBe(1);
      expect(after.audit).toHaveLength(1);
      expect(after.audit[0]).toMatchObject({
        operation: 'operator-delete',
        after_json: JSON.stringify({ table: f.table.id, rows: [] }),
      });
      expect(JSON.parse(String(after.audit[0]!.before_json))).toMatchObject({
        table: f.table.id,
        rows: [{ ID: '1', NOTE: 'delete me' }],
      });
      expect(after.versions).toEqual([
        { table_id: f.table.id, record_key: '["1"]', token: expect.any(String) },
      ]);
      expect(f.effects).toEqual([
        { operation: 'delete', count: 1, tables: [f.table.id], lane: f.db },
      ]);
      expect(f.diagnostics.read(f.record.id)).toEqual([]);
    } finally {
      f.close();
    }
  },
);

test.each(['all skipped', 'partly skipped', 'side effect'] as const)(
  'FIX-1124c 1c r1: DELETE %s accounts for only returned rows or rolls back',
  async (mode) => {
    const f = privateStatementFixture('ReturnedDelete');
    const id = f.table.id;
    try {
      f.db.exec(`INSERT INTO ${f.physical}(ID,NOTE) VALUES(1,'keep'),(2,'candidate');`);
      const version = f.db.prepare('INSERT INTO xtea_app_versions VALUES (?, ?, ?, ?)');
      version.run(f.document.id, id, '["1"]', 'first-token');
      version.run(f.document.id, id, '["2"]', 'second-token');
      f.db.exec(`CREATE TEMP TRIGGER skip_delete BEFORE DELETE ON ${f.physical}
        WHEN ${mode === 'all skipped' ? '1=1' : 'OLD.ID=1'}
        BEGIN
          ${mode === 'side effect' ? `UPDATE ${f.physical} SET NOTE='untracked' WHERE ID=2;` : ''}
          SELECT RAISE(IGNORE);
        END;`);
      const before = f.snapshot();
      const run = f.run(`
        try {
          const op=instance.createTableOperator('Delete','${id}');
          instance.returnMap.put('COUNT',op.execute());
        } catch(e) {}
        try { instance.commit(); } catch(e) {}
      `);
      const done = await run.start();
      if (mode === 'side effect') {
        expect(done).toMatchObject({
          status: 'failed',
          commits: 0,
          error: expect.stringContaining('更新対象外'),
        });
      } else {
        expect(done, done.error).toMatchObject({
          status: 'completed',
          commits: 1,
          result: { COUNT: mode === 'all skipped' ? 0 : 1 },
        });
      }
      const after = f.snapshot();
      if (mode === 'partly skipped') {
        expect(after.rows).toEqual([before.rows[0]]);
        expect(after.audit).toHaveLength(1);
        expect(after.audit[0]).toMatchObject({ operation: 'operator-delete' });
        expect(JSON.parse(String(after.audit[0]!.before_json))).toMatchObject({
          table: id,
          rows: [{ ID: '2', NOTE: 'candidate' }],
        });
        expect(JSON.parse(String(after.audit[0]!.after_json))).toEqual({ table: id, rows: [] });
        expect(after.versions).toEqual([
          before.versions[0],
          { ...before.versions[1], token: expect.any(String) },
        ]);
        expect(after.versions[1]!.token).not.toBe(before.versions[1]!.token);
        expect(f.effects).toEqual([{ operation: 'delete', count: 1, tables: [id], lane: f.db }]);
      } else {
        expect(after).toEqual(before);
        expect(f.effects).toEqual([]);
      }
      expect(f.diagnostics.read(f.record.id)).toEqual([]);
    } finally {
      f.close();
    }
  },
);

test('RV-OC1C-07: empty writes cannot fire retained row triggers or discard an earlier write', async () => {
  const f = privateStatementFixture('EmptyTrigger', withOther);
  const id = f.table.id;
  const other = quote(physicalTable(f.db, f.document.id, 'Other'));
  try {
    transaction(f.db, () => {
      expect(
        executeTableOperator(f.db, f.document, {
          operation: 'insert',
          table: id,
          keys: [],
          fields: '',
          order: '',
          distinct: false,
          values: { ID: 1, NOTE: 'kept' },
        }),
      ).toBe(1);
    });
    f.db.exec(`CREATE TABLE trigger_log(ID INTEGER);
      CREATE TRIGGER retained_delete AFTER DELETE ON ${f.physical} BEGIN
        INSERT INTO trigger_log VALUES (OLD.ID);
      END;
      CREATE TRIGGER retained_update AFTER UPDATE OF NOTE ON ${f.physical} BEGIN
        INSERT INTO trigger_log VALUES (NEW.ID);
      END;`);
    const before = f.snapshot();
    const done = await f
      .run(`
      const write=instance.createTableOperator("INSERT INTO Other (ID,NOTE) VALUES (7,'prior')").execute();
      const raw=instance.createTableOperator('DELETE FROM ${id} WHERE ID=99').execute();
      const named=session.createTableOperator('Delete','${id}'); named.addKeyValue('ID',99);
      const generated=named.execute();
      named.setSqlText(named.getSqlText()); const replay=named.execute();
      const update=instance.createTableOperator("UPDATE ${id} SET NOTE='unused' WHERE ID=99").execute();
      instance.returnMap.put('COUNTS',[write,raw,generated,replay,update]);
      instance.commit();
    `)
      .start();
    expect(done, done.error).toMatchObject({
      status: 'completed',
      commits: 1,
      result: { COUNTS: [1, 0, 0, 0, 0] },
    });
    const after = f.snapshot();
    expect(after.rows).toEqual(before.rows);
    expect(f.observer.prepare(`SELECT ID,NOTE FROM ${other}`).all()).toEqual([
      { ID: 7, NOTE: 'prior' },
    ]);
    expect(f.observer.prepare('SELECT ID FROM trigger_log').all()).toEqual([]);
    expect(after.audit).toHaveLength(before.audit.length + 1);
    expect(after.audit.slice(0, -1)).toEqual(before.audit);
    const audit = after.audit.at(-1)!;
    expect(audit.operation).toBe('operator-insert');
    expect(JSON.parse(String(audit.before_json))).toEqual({ table: 'Other', rows: [] });
    expect(JSON.parse(String(audit.after_json))).toMatchObject({
      table: 'Other',
      rows: [{ ID: '7', NOTE: 'prior' }],
    });
    expect(after.versions).toEqual([
      ...before.versions,
      { table_id: 'Other', record_key: '["7"]', token: expect.any(String) },
    ]);
    expect(f.effects).toEqual([{ operation: 'insert', count: 1, tables: ['Other'], lane: f.db }]);
    expect(f.diagnostics.read(f.record.id)).toEqual([]);
  } finally {
    f.close();
  }
});

test.each(['generated target', 'replay column'] as const)(
  'RV-OC1C-07: empty writes still require authorization of the %s',
  async (denial) => {
    const f = privateStatementFixture('EmptyWriteDenied', (table) => {
      table.fields.push({ ...newField('TXPASSWORD', 'Password'), size: 100 });
    });
    const id = f.table.id;
    try {
      f.db.exec(`INSERT INTO ${f.physical}(ID,NOTE,TXPASSWORD) VALUES (1,'keep','protected')`);
      f.document.attributes.UserTable = id;
      const before = f.snapshot();
      const run = f.run(`
        try {
          const w=instance.createTableOperator('${denial === 'generated target' ? 'Delete' : 'Update'}','${id}');
          w.addKeyValue('ID',99);
          ${denial === 'replay column' ? "w.setValueOf('TXPASSWORD','unused'); w.setSqlText(w.getSqlText());" : ''}
          w.execute();
        } catch(e) {}
        try { instance.commit(); } catch(e) {}
      `);
      // ScriptExecution binds the fixture's owner Session at construction.
      bindCredentialSqlPolicy(f.db, f.document, true);
      const done = await run.start();
      expect(done, done.error).toMatchObject({ status: 'failed', commits: 0 });
      expect(done.error).toMatch(/not authorized|TXPASSWORD.*prohibited/);
      expect(f.snapshot()).toEqual(before);
      expect(f.effects).toEqual([]);
      expect(f.diagnostics.read(f.record.id)).toEqual([]);
    } finally {
      f.close();
    }
  },
);

test.each(['OR REPLACE', 'OR IGNORE', 'UPSERT'] as const)(
  'RV-OC1C-06: a retained DELETE trigger with %s is refused before business execution',
  async (clause) => {
    const f = privateStatementFixture('ConflictTrigger');
    try {
      let entered = 0;
      f.db.function('track_business_trigger', () => ++entered);
      const triggerWrite =
        clause === 'UPSERT'
          ? `INSERT INTO ${f.physical} (ID,NOTE) VALUES (2,'ignored') ON CONFLICT(ID) DO NOTHING`
          : `INSERT ${clause} INTO ${f.physical} (ID,NOTE) VALUES (2,'replacement')`;
      f.db.exec(`INSERT INTO ${f.physical}(ID,NOTE) VALUES(1,'delete target'),(2,'conflict target');
        CREATE TRIGGER retained_conflict AFTER DELETE ON ${f.physical} WHEN OLD.ID=1 BEGIN
          SELECT track_business_trigger();
          ${triggerWrite};
        END;`);
      const before = f.snapshot();
      const done = await f
        .run(`
        try { instance.createTableOperator('DELETE FROM ${f.table.id} WHERE ID=1').execute(); } catch(e) {}
        try { instance.commit(); } catch(e) {}
      `)
        .start();
      expect(done).toMatchObject({
        status: 'failed',
        commits: 0,
        error: expect.stringContaining('トリガーによる更新対象外'),
      });
      expect(entered).toBe(0);
      expect(f.snapshot()).toEqual(before);
      expect(f.effects).toEqual([]);
      expect(f.diagnostics.read(f.record.id)).toEqual([]);
    } finally {
      f.close();
    }
  },
);

test.each(['update', 'insert'] as const)(
  'RV-OC1C-08: a writing trigger refuses a nonempty %s without losing a prior commit',
  async (operation) => {
    const f = privateStatementFixture('MatchedTrigger', withOther);
    const id = f.table.id;
    const other = quote(physicalTable(f.db, f.document.id, 'Other'));
    const enterTrigger = vi.fn(() => 1);
    const sql =
      operation === 'update'
        ? `UPDATE ${id} SET NOTE='refused update' WHERE ID=1`
        : `INSERT INTO ${id} (ID,NOTE) VALUES (2,'refused insert')`;
    try {
      transaction(f.db, () => {
        expect(
          executeTableOperator(f.db, f.document, {
            operation: 'insert',
            table: id,
            keys: [],
            fields: '',
            order: '',
            distinct: false,
            values: { ID: 1, NOTE: 'kept' },
          }),
        ).toBe(1);
      });
      f.db.function('track_business_trigger', enterTrigger);
      f.db.exec(`CREATE TABLE trigger_log(ID INTEGER);
        CREATE TRIGGER retained_write AFTER ${operation === 'update' ? 'UPDATE OF NOTE' : 'INSERT'} ON ${f.physical} BEGIN
          SELECT track_business_trigger();
          INSERT INTO trigger_log VALUES (NEW.ID);
        END;`);
      const before = f.snapshot();
      // A writing-trigger refusal is terminal, so commit the earlier write
      // before the refusal and prove that a guest catch can't commit again.
      const done = await f
        .run(`
        const earlier=instance.createTableOperator("INSERT INTO Other (ID,NOTE) VALUES (7,'earlier')");
        if (earlier.execute() !== 1) throw Error('Expected earlier write');
        instance.commit();
        const guarded=instance.createTableOperator(${JSON.stringify(sql)});
        try { guarded.execute(); } catch(e) {}
        try { instance.commit(); } catch(e) {}
      `)
        .start();
      expect(done, done.error).toMatchObject({
        status: 'failed',
        commits: 1,
        error: expect.stringContaining('トリガーによる更新対象外'),
      });
      expect(enterTrigger).not.toHaveBeenCalled();
      expect(f.observer.prepare('SELECT ID FROM trigger_log').all()).toEqual([]);
      expect(f.observer.prepare(`SELECT ID,NOTE FROM ${other}`).all()).toEqual([
        { ID: 7, NOTE: 'earlier' },
      ]);
      const after = f.snapshot();
      expect(after.rows).toEqual(before.rows);
      expect(after.audit).toEqual([
        ...before.audit,
        {
          operation: 'operator-insert',
          before_json: JSON.stringify({ table: 'Other', rows: [] }),
          after_json: expect.any(String),
        },
      ]);
      expect(JSON.parse(String(after.audit.at(-1)!.after_json))).toMatchObject({
        table: 'Other',
        rows: [{ ID: '7', NOTE: 'earlier' }],
      });
      expect(after.versions).toEqual([
        ...before.versions,
        { table_id: 'Other', record_key: '["7"]', token: expect.any(String) },
      ]);
      expect(f.effects).toEqual([{ operation: 'insert', count: 1, tables: ['Other'], lane: f.db }]);
      expect(f.diagnostics.read(f.record.id)).toEqual([]);
    } finally {
      f.close();
    }
  },
);

test('RV-OC1C-06: an authored OR REPLACE is not silently stripped on the private lane', async () => {
  const f = privateStatementFixture('GuestConflict');
  try {
    const before = f.snapshot();
    const done = await f
      .run(`
      try { instance.createTableOperator('INSERT OR REPLACE INTO ${f.table.id} (ID) VALUES (1)').execute(); } catch(e) {}
      try { instance.commit(); } catch(e) {}
    `)
      .start();
    expect(done).toMatchObject({
      status: 'failed',
      commits: 0,
      error: expect.stringContaining('SQLite固有の競合処理'),
    });
    expect(f.snapshot()).toEqual(before);
    expect(f.effects).toEqual([]);
    expect(f.diagnostics.read(f.record.id)).toEqual([]);
  } finally {
    f.close();
  }
});

test.each(['target', 'column'] as const)(
  'FIX-1124c 1c2 unauthorized %s cannot inherit the constructor grant',
  async (denial) => {
    const f = privateStatementFixture('ReplacementDeny', (table, document) => {
      withOther(table, document);
      table.fields.push({ ...newField('TXPASSWORD', 'Password'), size: 100 });
    });
    const { db, document, table, physical } = f;
    try {
      db.exec(`INSERT INTO ${physical}(ID,NOTE,TXPASSWORD) VALUES (1,'keep','protected')`);
      document.attributes.UserTable = table.id;
      const before = f.snapshot();
      const sql =
        denial === 'target'
          ? 'DELETE FROM xtea_app_history'
          : `UPDATE ${table.id} SET NOTE='changed' WHERE TXPASSWORD='protected'`;
      const run = f.run(`
      try { const op=instance.createTableOperator('Update','Other'); op.setSqlText(${JSON.stringify(sql)}); op.execute(); } catch(e) {}
      try { instance.commit(); } catch(e) {}
      instance.returnMap.put('TAIL',true);
    `);
      bindCredentialSqlPolicy(db, document, true);
      const result = await run.start();
      expect(result, result.error).toMatchObject({ status: 'failed', commits: 0 });
      expect(result.error).toMatch(
        denial === 'target' ? /定義されていないテーブル/ : /TXPASSWORD.*prohibited/,
      );
      expect(f.snapshot()).toEqual(before);
      expect(f.effects).toEqual([]);
      expect(f.diagnostics.read(f.record.id)).toEqual([]);
    } finally {
      f.close();
    }
  },
);

test('FIX-1124c 1c2 SELECT/COUNT vs DML, write vs WITH, and read-only native exception are distinct', async () => {
  const f = privateStatementFixture('ReplacementMethod', withOther);
  const t = f.table.id;
  const remote = structuredClone(f.table);
  remote.id = 'ReadOnly';
  remote.attributes.DB = 'bound-subdb';
  f.document.tables.push(remote);
  try {
    f.db.exec(`INSERT INTO ${f.physical}(ID) VALUES(1)`);
    const before = f.snapshot();
    const run = f.run(`
      const p=instance.returnMap;
      for (const op of ['Select','Count']) {
        const a=instance.createTableOperator(op,'Other'); a.setSqlText('DELETE FROM ${t} WHERE ID=1'); p.put(op,a.execute());
      }
      const w=session.createTableOperator('Update','Other');
      w.setSqlText('WITH Q AS (SELECT ID FROM ${t}) SELECT ID FROM Q'); p.put('WRITE',w.execute());
      const remote=instance.createTableOperator('Update','ReadOnly'); remote.setSqlText('DELETE FROM ${t}');
      try { remote.execute(); } catch(e) { p.put('READONLY',String(e).includes('読み取り専用')); }
      instance.commit();
    `);
    expect(await run.start()).toMatchObject({
      status: 'completed',
      commits: 1,
      result: { Select: -1, Count: -1, WRITE: -1, READONLY: true },
    });
    expect(f.diagnostics.read(f.record.id).map(({ reason }) => reason)).toEqual([
      'jdbc-query-requires-read',
      'jdbc-query-requires-read',
      'jdbc-update-requires-write',
    ]);
    expect(f.snapshot()).toEqual(before);
    expect(f.effects).toEqual([]);
  } finally {
    f.close();
  }
});

test('FIX-1124c 1c2 a write method with a positive D16 WITH remains terminal', async () => {
  const f = privateStatementFixture('ReplacementD16', withOther);
  try {
    const run = f.run(`
      try { const a=instance.createTableOperator('Update','Other'); a.setSqlText("WITH Q AS (SELECT ID FROM ${f.table.id}) SELECT X'01' || X'02' FROM Q"); a.execute(); } catch(e) {}
      try { instance.commit(); } catch(e) {}
    `);
    const result = await run.start();
    expect(result).toMatchObject({
      status: 'failed',
      commits: 0,
      error: expect.stringContaining('computed binary'),
    });
    expect(f.diagnostics.read(f.record.id)).toEqual([]);
    expect(f.effects).toEqual([]);
  } finally {
    f.close();
  }
});

test.each(['ordinary-script', 'hostile-hook'])(
  'RV-29 %s: XF000 TableOperator renders, commits and later matches typed SQL values',
  async (kind) => {
    const f = executionFixture('OperatorAtoms');
    f.table.fields.push(
      { ...newField('STAMP', 'Stamp'), type: 'VARCHAR', size: 64 },
      { ...newField('LONG_TEXT', 'Exact Long'), type: 'VARCHAR', size: 32 },
      { ...newField('FLAG', 'Flag'), type: 'BOOLEAN', size: 5 },
      { ...newField('PAYLOAD', 'Bytes'), type: 'BYTEA' },
    );
    const hooks =
      kind === 'hostile-hook'
        ? `
      const unexpected=()=>{throw Error('guest Date conversion hook called');};
      Object.defineProperty(stamp,'toJSON',{get:unexpected,enumerable:true});
      Date.prototype.getTime=Date.prototype.toISOString=Date.prototype.valueOf=unexpected;
      Date.prototype[Symbol.toPrimitive]=unexpected;
    `
        : '';
    const atoms = `
      const stamp=new Date(0);
      ${hooks}
      const seed=instance.createTableOperator('Select','${f.table.id}');
      seed.addKeyValue('ID',2);
      if(!seed.next()) throw Error('Missing byte[] source');
      const long=instance.parmMap.get('LONG_INPUT');
      if(typeof long!=='object' || String(long)!=='9007199254740993') throw Error('Missing Long box');
      const values={STAMP:stamp,COUNT:42,LONG_TEXT:long,
        FLAG:true,NOTE:null,PAYLOAD:seed.getValueOf('PAYLOAD')};
    `;
    f.root.scripts[0]!.text = `
      ${atoms}
      const op=instance.createTableOperator('Insert','${f.table.id}');
      op.setValueOf('ID',1);
      for(const key of Object.keys(values)) op.setValueOf(key,values[key]);
      instance.returnMap.put('SQL',op.getSqlText());
      if(op.execute()!==1) throw Error('Insert did not affect one row');
      instance.commit();
    `;
    f.child.scripts[0]!.text = `
      ${atoms}
      for(const key of Object.keys(values)) {
        const op=instance.createTableOperator('Select','${f.table.id}');
        op.addKeyValue(key,values[key]);
        op.addKeyValue('ID',1);
        if(key==='STAMP') instance.returnMap.put('SQL',op.getSqlText());
        instance.returnMap.put(key,op.next()?op.getValueOf('ID'):null);
      }
    `;
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-operator-atoms-')));
    const project = store.create({ name: 'TableOperator scalar writes' }).id;
    store.saveApplication(project, 0, f.definition);
    store.applyApplication(project, 1, f.document.id);
    const seedDb = openDatabase(join(store.root, project, 'data.sqlite3'));
    try {
      const physical = quote(physicalTable(seedDb, f.document.id, f.table.id));
      seedDb.prepare(`INSERT INTO ${physical} (ID, COUNT, PAYLOAD) VALUES (2, 0, X'00ff80')`).run();
    } finally {
      seedDb.close();
    }
    const start = (functionId: string) =>
      store.startExecution(
        project,
        functionId,
        {
          requestId: functionId,
          definitionRevision: 1,
          parameters: { LONG_INPUT: { $xteaLong: '9007199254740993' } },
        },
        'owner',
      );
    try {
      const written = await start(f.root.id);
      expect(written, JSON.stringify(written)).toMatchObject({
        status: 'completed',
        commits: 1,
        result: { RETURN_CODE: '00' },
      });
      expect(written.result?.SQL).toContain("'1970-01-01T00:00:00.000Z'");
      expect(written.result?.SQL).toContain("X'00ff80'");
      const db = openDatabase(join(store.root, project, 'data.sqlite3'));
      try {
        const physical = quote(physicalTable(db, f.document.id, f.table.id));
        expect(
          db
            .prepare(
              `SELECT ID,STAMP,COUNT,LONG_TEXT,FLAG,NOTE,hex(PAYLOAD) AS HEX FROM ${physical} WHERE ID=1`,
            )
            .all(),
        ).toEqual([
          {
            ID: 1,
            STAMP: '1970-01-01T00:00:00.000Z',
            COUNT: 42,
            LONG_TEXT: '9007199254740993',
            FLAG: 'true',
            NOTE: null,
            HEX: '00FF80',
          },
        ]);
      } finally {
        db.close();
      }
      const found = await start(f.child.id);
      expect(found, found.logs.join('\n')).toMatchObject({
        status: 'completed',
        commits: 0,
        result: {
          RETURN_CODE: '00',
          STAMP: '1',
          COUNT: '1',
          LONG_TEXT: '1',
          FLAG: '1',
          NOTE: '1',
          PAYLOAD: '1',
        },
      });
      expect(found.result?.SQL).toContain("'1970-01-01T00:00:00.000Z'");
    } finally {
      await store.closeExecutions();
    }
  },
);

test('RV-30 ordinary-script: invalid Date compares as text and cannot update NULL stamp rows', async () => {
  const f = executionFixture('InvalidStamp');
  f.table.fields.push({ ...newField('STAMP', 'Stamp'), type: 'VARCHAR', size: 64 });
  f.root.scripts[0]!.text = `
    const invalid=new Date('');
    function count(key,value) {
      const op=instance.createTableOperator('Select','${f.table.id}');
      op.addKeyValue(key,value);
      const sql=op.getSqlText(), direct=op.execute();
      op.setSqlText(sql);
      return {sql,direct,generated:op.execute()};
    }
    instance.returnMap.put('INVALID_EQ',count('STAMP',invalid));
    instance.returnMap.put('INVALID_NE',count('STAMP <>',invalid));
    instance.returnMap.put('NULL_EQ',count('STAMP =',null));
    instance.returnMap.put('NULL_NE',count('STAMP !=',null));
    instance.returnMap.put('VALID_EQ',count('STAMP',new Date(0)));
    const update=instance.createTableOperator('Update','${f.table.id}');
    update.setValueOf('NOTE','wrong update');
    update.addKeyValue('STAMP',invalid);
    const sql=update.getSqlText(), direct=update.execute();
    update.setSqlText(sql);
    instance.returnMap.put('UPDATE',{sql,direct,generated:update.execute()});
    instance.commit();
  `;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-invalid-stamp-')));
  const project = store.create({ name: 'TableOperator invalid Date' }).id;
  store.saveApplication(project, 0, f.definition);
  store.applyApplication(project, 1, f.document.id);
  const db = openDatabase(join(store.root, project, 'data.sqlite3'));
  try {
    const physical = quote(physicalTable(db, f.document.id, f.table.id));
    db.prepare(
      `INSERT INTO ${physical} (ID,COUNT,STAMP,NOTE) VALUES (1,0,NULL,'null stamp'),(2,0,?,'dated')`,
    ).run('1970-01-01T00:00:00.000Z');
    const snapshot = () => ({
      rows: db.prepare(`SELECT * FROM ${physical} ORDER BY ID`).all(),
      audit: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
      versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
    });
    const before = snapshot();
    const state = await store.startExecution(
      project,
      f.root.id,
      { requestId: 'invalid-stamp', definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(state, state.logs.join('\n')).toMatchObject({ status: 'completed', commits: 1 });
    expect(snapshot()).toEqual(before);
    expect(state.result).toMatchObject({
      RETURN_CODE: '00',
      INVALID_EQ: {
        sql: expect.stringMatching(/STAMP\s*= 'Invalid Date'/),
        direct: 0,
        generated: 0,
      },
      INVALID_NE: {
        sql: expect.stringMatching(/STAMP\s*<> 'Invalid Date'/),
        direct: 1,
        generated: 1,
      },
      NULL_EQ: { sql: expect.stringContaining('STAMP IS NULL'), direct: 1, generated: 1 },
      NULL_NE: { sql: expect.stringContaining('STAMP IS NOT NULL'), direct: 1, generated: 1 },
      VALID_EQ: {
        sql: expect.stringContaining("'1970-01-01T00:00:00.000Z'"),
        direct: 1,
        generated: 1,
      },
      UPDATE: { sql: expect.stringMatching(/"STAMP"\s*= 'Invalid Date'/), direct: 0, generated: 0 },
    });
  } finally {
    db.close();
    await store.closeExecutions();
  }
});

test('write overloads, SQL strings, typed expressions, addWhere and statement savepoints', () => {
  for (const id of ['Created', 'ImportedRenamed']) {
    const { db, table, physical, run } = setup(id);
    try {
      transaction(db, () => {
        expect(
          run(
            `const op=instance.createTableOperator('Insert','${table.id}'); op.addValue('ID',1); op.setValueOf('AMOUNT','999999999999999999.12'); op.addValue('NOTE',"O'Brien"); op.addValue('DAY',''); session.setAttribute('Result',JSON.stringify(op.execute()));`,
          ),
        ).toBe(1);
        expect(
          run(
            `const op=instance.createTableOperator("INSERT INTO ${table.id} (ID, AMOUNT, NOTE) VALUES (2, 999999999999999999.13, '二'), (3, -2.00, NULL)"); session.setAttribute('Result',JSON.stringify(op.execute()));`,
          ),
        ).toBe(2);
        expect(
          run(
            `const op=instance.createTableOperator('Update','${table.id}'); op.addValue('NOTE','changed'); op.addKeyValue('ID >=',2); op.addWhere('AMOUNT > 0'); session.setAttribute('Result',JSON.stringify(op.execute()));`,
          ),
        ).toBe(1);
        expect(
          run(
            `const op=instance.createTableOperator("UPDATE ${table.id} SET AMOUNT=AMOUNT+0.01 WHERE AMOUNT > 999999999999999999.12"); session.setAttribute('Result',JSON.stringify(op.execute()));`,
          ),
        ).toBe(1);
        expect(
          run(
            `const op=instance.createTableOperator('Delete','${table.id}'); op.addKeyValue('ID',999); session.setAttribute('Result',JSON.stringify(op.execute()));`,
          ),
        ).toBe(0);
        expect(
          run(
            `const op=instance.createTableOperator('Delete','${table.id}');op.addWhere('ID BETWEEN 900 AND 999 OR ID IN (998,999)');session.setAttribute('Result',JSON.stringify(op.execute()));`,
          ),
        ).toBe(0);
        expect(
          run(
            `const op=instance.createTableOperator('Update','${table.id}');op.addKeyValue('MISSING',9);op.setSqlText("UPDATE ${table.id} SET NOTE='changed' WHERE ID=999");session.setAttribute('Result',JSON.stringify(op.execute()));`,
          ),
        ).toBe(0);
        expect(
          run(
            `const op=instance.createTableOperator('Delete','${table.id}'); op.addWhere('ID=3'); session.setAttribute('Result',JSON.stringify(op.execute()));`,
          ),
        ).toBe(1);
        expect(
          run(
            `const op=instance.createTableOperator('Insert','${table.id}');op.addValue('ID',1);op.addValue('NOTE','duplicate'); session.setAttribute('Result',JSON.stringify(op.execute()));`,
          ),
        ).toBe(-1);
        expect(
          run(
            `const op=instance.createTableOperator(${JSON.stringify(`INSERT INTO ${table.id} (ID,NOTE) VALUES (99,'partial'),(1,'duplicate')`)});session.setAttribute('Result',JSON.stringify(op.execute()));`,
          ),
        ).toBe(-1);
        expect(db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n).toBe(5);
        expect(db.prepare('SELECT COUNT(*) AS n FROM xtea_app_versions').get()!.n).toBe(3);
        expect(
          db.prepare(`SELECT ID, AMOUNT, NOTE, DAY FROM ${physical} ORDER BY ID`).all(),
        ).toMatchObject([
          { ID: 1, AMOUNT: '999999999999999999.12', NOTE: "O'Brien", DAY: null },
          { ID: 2, AMOUNT: '999999999999999999.14', NOTE: 'changed' },
        ]);
        expect(() =>
          run(
            `const op=instance.createTableOperator('Update','${table.id}'); op.setSqlText('UPDATE ${table.id} SET NOTE=(SELECT token FROM xtea_app_versions)');op.execute();`,
          ),
        ).toThrow();
        expect(() =>
          run(
            `instance.createTableOperator('UPDATE','${table.id}').setSqlText('DELETE FROM ${table.id}'); const op=instance.createTableOperator('Update','${table.id}');op.setSqlText('DELETE FROM ${table.id}');op.execute();`,
          ),
        ).toThrow('操作種別');
      });
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${physical}`).get()!.n).toBe(2);
      const insert = db.prepare(`INSERT INTO ${physical} (ID) VALUES (?)`);
      transaction(db, () => {
        for (let n = 4; n <= 1106; n++) insert.run(n);
      });
      transaction(db, () => {
        expect(
          run(
            `const op=instance.createTableOperator('Update','${table.id}');op.addValue('NOTE','bulk');op.addWhere('ID>=4'); session.setAttribute('Result', JSON.stringify(op.execute()));`,
          ),
        ).toBe(1103);
      });
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${physical} WHERE NOTE='bulk'`).get()!.n).toBe(
        1103,
      );
      expect(() =>
        transaction(db, () => {
          expect(
            run(
              `const op=instance.createTableOperator('Delete','${table.id}');op.addWhere('ID>=4');session.setAttribute('Result',JSON.stringify(op.execute()));`,
            ),
          ).toBe(1103);
          throw new Error('abort');
        }),
      ).toThrow('abort');
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${physical}`).get()!.n).toBe(1105);
      const tuples = Array.from({ length: 1001 }, (_, index) => `(${index + 2000})`).join(',');
      transaction(db, () => {
        expect(
          run(
            `const op=instance.createTableOperator(${JSON.stringify(`INSERT INTO ${table.id} (ID) VALUES ${tuples}`)});session.setAttribute('Result',JSON.stringify(op.execute()));`,
          ),
        ).toBe(1001);
      });
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${physical}`).get()!.n).toBe(2106);
    } finally {
      db.close();
    }
  }
});

test.each([false, true])(
  'implicit INSERT follows installed physical columns, exact literals and atomic arity/constraint checks counter=%s',
  (counter) => {
    const { db, table, physical, run } = setup('Implicit', (table) => {
      table.attributes.UpdateCounter = counter ? 'VERSION' : '*NONE';
      table.fields.splice(1, 0, { ...newField('VIRTUAL', 'virtual'), virtual: true });
    });
    try {
      const columns = db
        .prepare('PRAGMA table_info(' + physical + ')')
        .all()
        .map((row) => String(row.name));
      expect(columns).toEqual(
        counter ? ['ID', 'AMOUNT', 'NOTE', 'DAY', 'VERSION'] : ['ID', 'AMOUNT', 'NOTE', 'DAY'],
      );
      const values = (id: number) => {
        const literals: Record<string, string> = {
          ID: String(id),
          AMOUNT: '999999999999999999.13',
          NOTE: "'implicit'",
          DAY: 'NULL',
          VERSION: '7',
        };
        return columns.map((column) => literals[column]).join(',');
      };
      const execute = (sql: string) =>
        run(
          `session.setAttribute('Result',JSON.stringify(instance.createTableOperator(${JSON.stringify(sql)}).execute()));`,
        );
      transaction(db, () => {
        expect(execute(`INSERT INTO ${table.id} VALUES (${values(1)})`)).toBe(1);
        expect(db.prepare(`SELECT * FROM ${physical}`).get()).toMatchObject({
          ID: 1,
          AMOUNT: '999999999999999999.13',
          NOTE: 'implicit',
          DAY: null,
          ...(counter ? { VERSION: 7 } : {}),
        });
        expect(() => execute(`INSERT INTO ${table.id} VALUES (2)`)).toThrow('列数');
        expect(execute(`INSERT INTO ${table.id} VALUES (${values(2)}),(${values(1)})`)).toBe(-1);
        expect(db.prepare(`SELECT COUNT(*) AS n FROM ${physical}`).get()!.n).toBe(1);
        expect(() => execute(`INSERT INTO ${table.id} SELECT * FROM ${table.id}`)).toThrow(
          'VALUES',
        );
      });
    } finally {
      db.close();
    }
  },
);

test.each(['VARBINARY', 'LONG VARCHAR FOR BIT DATA', 'BLOB'] as const)(
  '%s keys, raw equality and IN share Derby padding for reads and write targets',
  (type) => {
    const { db, physical, table, run } = setup('BinCompare', (table) => {
      table.fields.push({ ...newField('K', 'K'), type, size: 8 });
    });
    try {
      db.exec(`INSERT INTO ${physical}(ID,K) VALUES (1,X'01'),(2,X'0120'),(3,X'0121'),(4,NULL)`);
      const ids = (setup: string) =>
        run(
          `${setup}; var result=[]; while(op.next())result.push(Number(op.getValueOf('ID'))); session.setAttribute('Result',JSON.stringify(result));`,
        );
      expect(
        ids(
          `var op=instance.createTableOperator('Select','${table.id}'); op.addKeyValue('K','ASA=')`,
        ),
      ).toEqual([1, 2]);
      for (const where of [
        "K=X'0120'",
        "K IN (X'0120',NULL)",
        `K IN (SELECT K FROM ${table.id} WHERE ID=2)`,
      ])
        expect(
          ids(
            `var op=instance.createTableOperator(${JSON.stringify(`SELECT ID FROM ${table.id} WHERE ${where} ORDER BY ID`)})`,
          ),
        ).toEqual([1, 2]);
      transaction(db, () => {
        expect(
          run(
            `var op=instance.createTableOperator('Update','${table.id}'); op.addKeyValue('K','AQ==');op.addValue('NOTE','named');session.setAttribute('Result',JSON.stringify(op.execute()));`,
          ),
        ).toBe(2);
        expect(
          db.prepare(`SELECT ID FROM ${physical} WHERE NOTE='named' ORDER BY ID`).all(),
        ).toEqual([{ ID: 1 }, { ID: 2 }]);
        expect(
          run(
            `var op=instance.createTableOperator("UPDATE ${table.id} SET NOTE='raw' WHERE K IN (X'0120')");session.setAttribute('Result',JSON.stringify(op.execute()));`,
          ),
        ).toBe(2);
        expect(db.prepare(`SELECT ID FROM ${physical} WHERE NOTE='raw' ORDER BY ID`).all()).toEqual(
          [{ ID: 1 }, { ID: 2 }],
        );
      });
      expect(db.prepare(`SELECT hex(K) AS K FROM ${physical} ORDER BY ID`).all()).toEqual([
        { K: '01' },
        { K: '0120' },
        { K: '0121' },
        { K: '' },
      ]);
      for (const sql of [
        `SELECT ID FROM ${table.id} ORDER BY K`,
        `SELECT DISTINCT K FROM ${table.id}`,
        `SELECT K FROM ${table.id} GROUP BY K`,
      ])
        expect(() => run(`instance.createTableOperator(${JSON.stringify(sql)}).execute()`)).toThrow(
          `位置 ${sql.lastIndexOf(' K') + 2}`,
        );
      for (const call of [
        `var op=instance.createTableOperator('Select','${table.id}'); op.setOrderBy('K'); op.execute();`,
        `var op=instance.createTableOperator('Select','${table.id}'); op.setDistinctFields('K'); op.execute();`,
        `instance.createTableOperator('SELECT COUNT(DISTINCT K) AS N FROM ${table.id}').execute();`,
        `instance.createTableOperator('SELECT MIN(DISTINCT K) AS N FROM ${table.id}').execute();`,
      ])
        expect(() => run(call)).toThrow(/binary.*D16/);
      const snapshot = () =>
        [physical, 'xtea_app_history', 'xtea_app_versions'].map((name) =>
          db.prepare('SELECT * FROM ' + name + ' ORDER BY rowid').all(),
        );
      const before = snapshot();
      const update = `  UPDATE ${table.id} SET NOTE='raw' WHERE K > X'01'`;
      expect(() =>
        transaction(db, () =>
          run(
            `instance.createTableOperator('INSERT INTO ${table.id} (ID) VALUES (99)').execute();try {instance.createTableOperator(${JSON.stringify(update)}).execute();}catch(e){}try{instance.commit();}catch(e){}`,
          ),
        ),
      ).toThrow(`位置 ${update.lastIndexOf(' K') + 2}）`);
      expect(snapshot()).toEqual(before);
    } finally {
      db.close();
    }
  },
);

test('XF000 cannot commit after computed binary or translator budget refusals', async () => {
  const { db, physical, table, start, store } = setup(
    'ComputedBytes',
    (table) => {
      table.fields.push({ ...newField('K', 'K'), type: 'BLOB', size: 8 });
    },
    true,
  );
  try {
    db.exec(`INSERT INTO ${physical}(ID,K,AMOUNT) VALUES (1,X'01','16777217.00'),(2,X'0120',NULL)`);
    const snapshot = () =>
      [physical, 'xtea_app_history', 'xtea_app_versions'].map((name) =>
        db.prepare('SELECT * FROM ' + name + ' ORDER BY rowid').all(),
      );
    const before = snapshot();
    for (const [sql, token] of [
      [`SELECT ID FROM ${table.id} ORDER BY K || X'20'`, 'K ||'],
      [`SELECT COUNT(*) AS N FROM ${table.id} GROUP BY K || X'20'`, 'K ||'],
      [`SELECT DISTINCT K || X'20' AS B FROM ${table.id}`, 'K ||'],
      [`SELECT ID FROM ${table.id} WHERE K || X'20' = X'0120'`, 'K ||'],
      [`SELECT ID FROM ${table.id} WHERE X'0120' IN (K || X'20')`, 'K ||'],
      [`SELECT ID FROM ${table.id} WHERE COALESCE(K,X'20') = X'01'`, 'COALESCE('],
      [`SELECT K || X'20' AS B FROM ${table.id}`, 'K ||'],
      [`SELECT K FROM ${table.id} WHERE (K || X'20') IS NULL`, 'K ||'],
      [`SELECT COUNT(K || X'20') AS N FROM ${table.id}`, 'K ||'],
      [`SELECT CAST(NOTE AS BLOB) AS B FROM ${table.id}`, 'CAST('],
      [`SELECT CASE WHEN ID=1 THEN K ELSE NULL END AS B FROM ${table.id}`, 'CASE '],
      [`UPDATE ${table.id} SET NOTE='changed' WHERE (K || X'20') IS NOT NULL`, 'K ||'],
      [`UPDATE ${table.id} SET K=K || X'20' WHERE ID=1`, 'K ||'],
      [`UPDATE ${table.id} SET AMOUNT=CAST(AMOUNT AS REAL), K=K || X'20' WHERE ID=1`, 'K ||'],
      [`SELECT CAST(AMOUNT AS REAL), K || X'20' FROM ${table.id}`, 'K ||'],
      [
        `WITH C(B) AS (SELECT K FROM ${table.id}) SELECT CAST(1 AS REAL), B || X'20' FROM C`,
        'B ||',
      ],
      [`DELETE FROM ${table.id} WHERE (K || X'20') IS NULL`, 'K ||'],
      [`UPDATE ${table.id} SET K=COALESCE(K,X'20') WHERE ID=1`, 'COALESCE('],
      [`UPDATE ${table.id} SET K=CAST(NOTE AS BLOB) WHERE ID=1`, 'CAST('],
      [`INSERT INTO ${table.id} (ID,K) VALUES (4,X'01' || X'20')`, "X'01' ||"],
    ] as const) {
      const position = sql.indexOf(token) + 1;
      expect(await start(sql), sql).toMatchObject({
        status: 'failed',
        commits: 0,
        error: expect.stringMatching(new RegExp(`computed binary.*位置 ${position}）`)),
      });
      expect(snapshot()).toEqual(before);
    }
    for (const mode of ['Select', 'Update']) {
      const fragment = "AND (K || X'20') IS NOT NULL";
      expect(fragment.indexOf('K') + 1).toBe(6);
      expect(await start(fragment, mode)).toMatchObject({
        status: 'failed',
        commits: 0,
        error: expect.stringMatching(/computed binary.*位置 6）/),
      });
      expect(snapshot()).toEqual(before);
    }
    expect(await start('   K', 'EvaluatorDiagnostic')).toMatchObject({
      status: 'failed',
      commits: 0,
      error: expect.stringMatching(/ORDER BY.*位置 4）/),
    });
    expect(snapshot()).toEqual(before);
    for (const mode of ['Order', 'Evaluator', 'EvaluatorDiagnostic']) {
      expect(await start("  K || X'20'", mode)).toMatchObject({
        status: 'failed',
        commits: 0,
        error: expect.stringMatching(/computed binary.*位置 3）/),
      });
      expect(snapshot()).toEqual(before);
    }
    const deepPrefix = `UPDATE ${table.id} SET NOTE='changed' WHERE `;
    const deepRead = `  SELECT ID FROM ${table.id} WHERE `;
    const deepWhere = ' AND  ';
    const parens = '('.repeat(2048) + 'ID=1' + ')'.repeat(2048);
    const wide = `UPDATE ${table.id} SET AMOUNT='bad' WHERE ID IN (${Array(260).fill(1).join(',')})`;
    // Nine expression nodes precede the IN items, so item 248 is node 257.
    const betweenThenIn = 'ID BETWEEN (1) AND 2 AND ID IN (' + '1,'.repeat(247) + ' 42,1)';
    const laterPrefix = `UPDATE ${table.id} SET AMOUNT=CAST(AMOUNT AS REAL), NOTE=CASE WHEN ID IN (`;
    const laterBudget =
      laterPrefix +
      '1,'.repeat(247) +
      ' 42,' +
      '1,'.repeat(11) +
      "1) THEN 'changed' ELSE NOTE END WHERE ID=1";
    const overBudget: [sql: string, mode: string, diagnostic: string, position: number][] = [
      [deepRead + parens, 'raw', '式の入れ子がリソース制限', deepRead.length + 257],
      [deepWhere + parens, 'Select', '式の入れ子がリソース制限', deepWhere.length + 257],
      [deepWhere + parens, 'Update', '式の入れ子がリソース制限', deepWhere.length + 257],
      [parens, 'Order', '式の入れ子がリソース制限', 257],
      [parens, 'EvaluatorDiagnostic', '式の入れ子がリソース制限', 257],
      ...[
        "NOTE='a' || 'b' || 'c' || 'd'",
        "AMOUNT='1' || '2' || '3' || '4'",
        "K=K || X'20' || X'20' || X'20'",
      ].map((assignment): [string, string, string, number] => {
        const sql = `UPDATE ${table.id} SET ${assignment} WHERE ID=1`;
        return [sql, 'raw', '連結式がリソース制限', sql.lastIndexOf('||') + 1];
      }),
      [
        deepPrefix + '('.repeat(2048) + 'ID=1' + ')'.repeat(2048),
        'raw',
        '式の入れ子がリソース制限',
        deepPrefix.length + 257,
      ],
      [
        deepPrefix + 'CASE WHEN ID=1 THEN '.repeat(1500) + '1' + ' END'.repeat(1500),
        'raw',
        '式の入れ子がリソース制限',
        deepPrefix.length + 'CASE WHEN ID=1 THEN '.length * 256 + 1,
      ],
      [wide, 'raw', '式がリソース制限', wide.indexOf('IN (') + 'IN ('.length + 253 * 2 + 1],
      [laterBudget, 'raw', '式がリソース制限', laterBudget.indexOf('42,') + 1],
      [
        ' AND (ID IN (' + '1,'.repeat(253) + ' 42,1))',
        'Update',
        '式がリソース制限',
        ' AND (ID IN ('.length + 253 * 2 + 2,
      ],
      ...(
        [
          [deepPrefix + betweenThenIn, 'raw'],
          [' AND (' + betweenThenIn + ')', 'Update'],
        ] as const
      ).map(([sql, mode]): [string, string, string, number] => [
        sql,
        mode,
        '式がリソース制限',
        sql.indexOf('42,') + 1,
      ]),
      ['ID=1' + ' '.repeat(100_001), 'Update', '更新定義がリソース制限', 100_001],
    ];
    for (const [sql, mode, diagnostic, position] of overBudget) {
      expect(await start(sql, mode)).toMatchObject({
        status: 'failed',
        commits: 0,
        error: expect.stringMatching(new RegExp(`${diagnostic}.*位置 ${position}）`)),
      });
      expect(snapshot()).toEqual(before);
    }
    // Simulate unlocated V8 exhaustion on an input that passes the lexical cap.
    // The guard must distinguish it from ordinary syntax in both stages.
    const boundedRead = `SELECT ID FROM ${table.id} WHERE (ID=1)`;
    for (const phase of ['astify', 'sqlify'] as const) {
      const original = operatorParser[phase].bind(operatorParser);
      const parserCall = vi
        .spyOn(operatorParser, phase)
        .mockImplementation(
          (input: unknown, options?: Parameters<typeof operatorParser.astify>[1]) => {
            if (
              phase === 'astify'
                ? typeof input === 'string' && input.endsWith(`ID FROM ${table.id} WHERE (ID=1)`)
                : (input as { from?: { table: string }[] })?.from?.[0]?.table === table.id
            )
              throw new RangeError('Maximum call stack size exceeded');
            return original(input as never, options) as never;
          },
        );
      try {
        expect(await start(boundedRead, 'raw'), phase).toMatchObject({
          status: 'failed',
          commits: 0,
          error: expect.stringMatching(
            new RegExp(`式の入れ子がリソース制限.*位置 ${boundedRead.indexOf('(') + 1}）`),
          ),
        });
        expect(snapshot()).toEqual(before);
      } finally {
        parserCall.mockRestore();
      }
    }
    expect(
      await start(`UPDATE ${table.id} SET AMOUNT=CAST(AMOUNT AS REAL) WHERE ID=1`),
    ).toMatchObject({
      status: 'completed',
      commits: 1,
      result: { COUNT: 1 },
    });
    const after = snapshot();
    expect(after.map((rows, i) => rows.length - before[i]!.length)).toEqual([1, 2, 2]);
    expect(db.prepare(`SELECT AMOUNT FROM ${physical} WHERE ID=1`).get()).toEqual({
      AMOUNT: '16777216.00',
    });
    expect(db.prepare(`SELECT ID FROM ${physical} WHERE ID=99`).get()).toEqual({ ID: 99 });
  } finally {
    await store.closeExecutions();
    db.close();
  }
});

function decimalRealFixture(imported: boolean) {
  if (!imported)
    return setup('DecimalReal', (table) => {
      table.attributes.UpdateCounter = '*NONE';
      table.fields.push(
        { ...newField('EXACT_VALUE', 'Exact'), type: 'DECIMAL', size: 31, scale: 24 },
        { ...newField('NARROWED', 'Narrowed'), type: 'REAL', size: 8 },
        { ...newField('BYTES', 'Bytes'), type: 'BLOB', size: 8 },
      );
    });
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-real-import-')));
  const file = {
    name: 'decimal-real.xeaf',
    base64: Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><System Name="Imported">
      <Table ID="MEASURE_T" Name="Measure" UpdateCounter="*NONE">
        <Field ID="ID" Name="Key" Type="INTEGER" Size="9" Nullable="F"/>
        <Field ID="AMOUNT" Name="Amount" Type="DECIMAL" Size="22" Decimal="2"/>
        <Field ID="EXACT_VALUE" Name="Exact" Type="DECIMAL" Size="31" Decimal="24"/>
        <Field ID="NARROWED" Name="Narrowed" Type="REAL" Size="8"/>
        <Field ID="BYTES" Name="Bytes" Type="BLOB" Size="8"/>
        <Key Type="PK" Fields="ID"/>
      </Table>
      <Function ID="MEASURE_F" Name="Measure" Type="XF200" PrimaryTable="MEASURE_T"><Field DataSource="MEASURE_T.ID"/></Function>
    </System>`).toString('base64'),
  };
  const id = store.importLegacy({ name: 'Imported', files: [file] }).id;
  const initial = store.application(id);
  const document = initial.definition.documents[0]!;
  const table = document.tables[0]!;
  store.saveApplication(id, initial.revision, initial.definition);
  store.applyApplication(id, initial.revision + 1, document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  return { db, document, table, physical: quote(physicalTable(db, document.id, table.id)) };
}

test.each(['raw', 'replay'] as const)(
  'public %s replacement cannot hide an oversized addWhere',
  async (replacement) => {
    const f = setup('ReplacementLimit', (table, document) => {
      const probe = newFunction('QuotaProbe', table, 'XF000');
      probe.scripts = [
        {
          id: 'quota',
          name: 'quota',
          event: 'execute',
          phase: '',
          attributes: {},
          text: `
      const a=instance.createTableOperator('Update','${table.id}');
      a.addWhere(' '.repeat(100001));
      ${
        replacement === 'raw'
          ? `a.setSqlText('DELETE FROM ${table.id} WHERE ID=1');`
          : `const mint=instance.createTableOperator('Delete','${table.id}'); mint.addKeyValue('ID',1); a.setSqlText(mint.getSqlText());`
      }
      try { a.execute(); } catch(e) {}
      try { instance.commit(); } catch(e) {}
    `,
        },
      ];
      document.functions.push(probe);
    });
    try {
      f.db.exec(`INSERT INTO ${f.physical} (ID,NOTE) VALUES (1,'keep')`);
      const done = await f.store.startExecution(
        f.project,
        'QuotaProbe',
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        'owner',
      );
      expect(done).toMatchObject({
        status: 'failed',
        commits: 0,
        logs: [],
        error: expect.stringContaining('addWhere（位置 100001）'),
      });
      expect(f.db.prepare(`SELECT ID,NOTE FROM ${f.physical}`).all()).toEqual([
        { ID: 1, NOTE: 'keep' },
      ]);
      expect(f.db.prepare('SELECT * FROM xtea_app_history').all()).toEqual([]);
      expect(f.db.prepare('SELECT * FROM xtea_app_versions').all()).toEqual([]);
    } finally {
      await f.store.closeExecutions();
      f.db.close();
    }
  },
);

test('public writes preserve a retained audit trigger and an ordinary INSERT OR REPLACE', async () => {
  const f = setup('RetainedAudit', (table, document) => {
    const probe = newFunction('RetainedAuditProbe', table, 'XF000');
    probe.scripts = [
      {
        id: 'write',
        name: 'write',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `
      const update=instance.createTableOperator("UPDATE ${table.id} SET NOTE='after' WHERE ID=1").execute();
      const allowed=instance.createTableOperator("INSERT OR REPLACE INTO ${table.id} (ID,NOTE) VALUES (2,'inserted')").execute();
      const conflict=instance.createTableOperator("INSERT OR REPLACE INTO ${table.id} (ID,NOTE) VALUES (1,'must not replace')").execute();
      instance.returnMap.put('COUNTS',[update,allowed,conflict]); instance.commit();
    `,
      },
    ];
    const remove = newFunction('RetainedDeleteProbe', table, 'XF000');
    remove.scripts = [
      {
        ...probe.scripts[0]!,
        text: `
      const first=instance.createTableOperator('DELETE FROM ${table.id} WHERE ID=2').execute();
      instance.returnMap.put('DELETED',first); instance.commit();
      try {instance.createTableOperator('DELETE FROM ${table.id} WHERE ID=1').execute();} catch(e) {}
      try {instance.commit();} catch(e) {}
    `,
      },
    ];
    document.functions.push(probe, remove);
  });
  try {
    f.db.exec(`INSERT INTO ${f.physical}(ID,NOTE) VALUES(1,'before');
      CREATE TABLE audit (note TEXT);
      CREATE TABLE deletion_audit (id INTEGER PRIMARY KEY, note TEXT);
      INSERT INTO deletion_audit VALUES (1,'protected prior');
      CREATE TRIGGER kept_audit AFTER UPDATE OF NOTE ON ${f.physical} BEGIN INSERT INTO audit VALUES (NEW.NOTE); END;
      CREATE TRIGGER kept_delete AFTER DELETE ON ${f.physical} BEGIN
        INSERT OR /* retained spelling */ REPLACE INTO deletion_audit VALUES (OLD.ID,OLD.NOTE);
      END;`);
    const trigger = f.db.prepare("SELECT sql FROM sqlite_schema WHERE name='kept_audit'").get();
    f.table.fields.find((field) => field.id === 'NOTE')!.attributes.WebDefault = "'default'";
    f.store.saveApplication(f.project, 1, {
      formatVersion: 2,
      documents: [f.document],
      mappings: [],
    });
    f.store.applyApplication(f.project, 2, f.document.id);
    expect(f.db.prepare("SELECT sql FROM sqlite_schema WHERE name='kept_audit'").get()).toEqual(
      trigger,
    );
    const done = await f.store.startExecution(
      f.project,
      'RetainedAuditProbe',
      { requestId: randomUUID(), definitionRevision: 2, parameters: {} },
      'owner',
    );
    expect(done, done.error).toMatchObject({
      status: 'completed',
      commits: 1,
      result: { COUNTS: [1, 1, -1] },
      logs: [expect.stringContaining('primary-key')],
    });
    expect(f.db.prepare(`SELECT ID,NOTE FROM ${f.physical} ORDER BY ID`).all()).toEqual([
      { ID: 1, NOTE: 'after' },
      { ID: 2, NOTE: 'inserted' },
    ]);
    expect(f.db.prepare('SELECT note FROM audit').all()).toEqual([{ note: 'after' }]);
    expect(f.db.prepare('SELECT operation FROM xtea_app_history ORDER BY rowid').all()).toEqual([
      { operation: 'operator-update' },
      { operation: 'operator-insert' },
    ]);
    expect(
      f.db.prepare('SELECT record_key FROM xtea_app_versions ORDER BY record_key').all(),
    ).toEqual([{ record_key: '["1"]' }, { record_key: '["2"]' }]);
    const versions = () =>
      f.db.prepare('SELECT record_key,token FROM xtea_app_versions ORDER BY record_key').all();
    const before = versions();
    const removed = await f.store.startExecution(
      f.project,
      'RetainedDeleteProbe',
      {
        requestId: randomUUID(),
        definitionRevision: 2,
        parameters: {},
      },
      'owner',
    );
    expect(removed).toMatchObject({
      status: 'failed',
      commits: 1,
      logs: [],
      error: expect.stringContaining('トリガーによる更新対象外'),
    });
    expect(f.db.prepare(`SELECT ID,NOTE FROM ${f.physical} ORDER BY ID`).all()).toEqual([
      { ID: 1, NOTE: 'after' },
    ]);
    expect(f.db.prepare('SELECT id,note FROM deletion_audit ORDER BY id').all()).toEqual([
      { id: 1, note: 'protected prior' },
      { id: 2, note: 'inserted' },
    ]);
    expect(f.db.prepare('SELECT operation FROM xtea_app_history ORDER BY rowid').all()).toEqual([
      { operation: 'operator-update' },
      { operation: 'operator-insert' },
      { operation: 'operator-delete' },
    ]);
    expect(versions()[0]).toEqual(before[0]);
    expect(versions()[1]).not.toEqual(before[1]);
  } finally {
    await f.store.closeExecutions();
    f.db.close();
  }
});

test('public raw write construction defers a proved Derby rejection to execute', async () => {
  const { db, table, physical, start, store } = setup(
    'TypedPublicWrite',
    (table) => {
      table.fields.push({ ...newField('K', 'Bytes'), type: 'VARCHAR FOR BIT DATA', size: 12 });
    },
    true,
  );
  try {
    db.exec(`INSERT INTO ${physical}(ID,K) VALUES (1,X'01')`);
    const result = await start(`UPDATE ${table.id} SET ID=CAST(K AS INTEGER) WHERE ID=1`);
    expect(result, result.error).toMatchObject({
      status: 'completed',
      commits: 1,
      result: { COUNT: -1 },
      logs: [expect.stringContaining('binary-cast-type')],
    });
    expect(result.result).not.toHaveProperty('CAUGHT');
    expect(db.prepare(`SELECT ID FROM ${physical} ORDER BY ID`).all()).toEqual([
      { ID: 1 },
      { ID: 99 },
    ]);
    expect(db.prepare('SELECT record_key FROM xtea_app_versions').all()).toEqual([
      { record_key: '["99"]' },
    ]);
  } finally {
    await store.closeExecutions();
    db.close();
  }
});

test.each([false, true])(
  'FIX-1124c 1b2 private isolated CAST, native values and commit effects (imported=%s)',
  (imported) => {
    const { db, document, table, physical } = decimalRealFixture(imported);
    const observer = openDatabase(String(db.prepare('PRAGMA database_list').get()!.file), true);
    const policy = privateOperatorStatementPolicy(db);
    const input = (operation: string, sqlText?: string): OperatorRequest => ({
      operation,
      sqlText,
      table: table.id,
      keys: [],
      fields: '',
      order: '',
      distinct: false,
    });
    const run = (operation: string, text: string) =>
      executeTableOperator(db, document, input(operation, text), 'cast-probe', {
        statementPolicy: policy,
      });
    const read = `SELECT ID, CAST(EXACT_VALUE AS REAL) AS R FROM ${table.id} ORDER BY ID`;
    const roundTrip = `UPDATE ${table.id} SET AMOUNT=CAST(AMOUNT AS REAL) WHERE ID<=3`;
    const midpoint = '1.000000059604644775390626'; // Direct getFloat yields 1+2^-23; double-first yields 1.
    const binary32 = 1 + 2 ** -23;
    function snapshot(conn: DatabaseSync) {
      return {
        rows: conn.prepare(`SELECT * FROM ${physical} ORDER BY ID`).all(),
        history: conn
          .prepare(
            'SELECT function_id, operation, before_json, after_json FROM xtea_app_history ORDER BY rowid',
          )
          .all(),
        versions: Object.fromEntries(
          conn
            .prepare('SELECT record_key, token FROM xtea_app_versions ORDER BY record_key')
            .all()
            .map(({ record_key, token }) => [String(record_key), token]),
        ),
      };
    }
    const row = (id: number, state: ReturnType<typeof snapshot>) =>
      state.rows.find((entry) => entry.ID === id)!;
    const key = (id: number) => JSON.stringify([String(id)]);
    const auditRows = (state: ReturnType<typeof snapshot>, ids: number[]) =>
      JSON.stringify({
        table: table.id,
        rows: ids.map((id) =>
          Object.fromEntries(
            Object.entries(row(id, state)).map(([field, value]) => [
              field,
              value === null ? null : String(value),
            ]),
          ),
        ),
      });
    try {
      transaction(db, () => {
        for (const [id, amount, value] of [
          [1, '16777217.00', midpoint],
          [2, '0.10', '-' + midpoint],
          [3, null, null],
          [4, '99.00', '2'],
        ] as const) {
          // Bind the exact text through the existing write adapter; do not ask
          // the PEG's numeric literal path to preserve a float midpoint.
          const params = (value: string | null) => (value === null ? 'NULL' : `'${value}'`);
          expect(
            run(
              'insert',
              `INSERT INTO ${table.id} (ID,AMOUNT,EXACT_VALUE) VALUES (${id},${params(amount)},${params(value)})`,
            ),
          ).toBe(1);
        }
      });
      const prefix = snapshot(observer);
      expect(prefix.history).toHaveLength(4);
      expect(row(1, prefix).EXACT_VALUE).toBe(midpoint);
      expect(row(2, prefix).EXACT_VALUE).toBe('-' + midpoint);
      expect(Object.keys(prefix.versions)).toEqual([1, 2, 3, 4].map(key));
      db.exec('BEGIN');
      expect(run('insert', `INSERT INTO ${table.id} (ID) VALUES (99)`)).toBe(1);
      const before = snapshot(db);
      expect(snapshot(observer)).toEqual(prefix);
      expect(before.versions[key(99)]).toEqual(expect.any(String));
      expect(before.history.at(-1)).toMatchObject({
        operation: 'operator-insert',
        after_json: auditRows(before, [99]),
      });
      expect(() => executeTableOperator(db, document, input('update', roundTrip))).toThrow(
        /DECIMALを浮動小数点/,
      );
      expect(snapshot(db)).toEqual(before);
      expect(run('select', read)).toEqual([
        { ID: '1', R: String(binary32) },
        { ID: '2', R: String(-binary32) },
        { ID: '3', R: '' },
        { ID: '4', R: '2' },
        { ID: '99', R: '' },
      ]);
      expect(run('update', roundTrip)).toBe(3);
      const afterRoundTrip = snapshot(db);
      expect(afterRoundTrip.rows.map(({ ID, AMOUNT }) => [ID, AMOUNT])).toEqual([
        [1, '16777216.00'],
        [2, '0.10'],
        [3, null],
        [4, '99.00'],
        [99, null],
      ]);
      expect(afterRoundTrip.history).toEqual([
        ...before.history,
        {
          function_id: 'cast-probe',
          operation: 'operator-update',
          before_json: auditRows(before, [1, 2, 3]),
          after_json: auditRows(afterRoundTrip, [1, 2, 3]),
        },
      ]);
      expect(
        run('update', `UPDATE ${table.id} SET NARROWED=CAST(EXACT_VALUE AS REAL) WHERE ID=1`),
      ).toBe(1);
      const pending = snapshot(db);
      expect(row(1, pending).NARROWED).toBe(binary32);
      expect(pending.history).toEqual([
        ...afterRoundTrip.history,
        {
          function_id: 'cast-probe',
          operation: 'operator-update',
          before_json: auditRows(afterRoundTrip, [1]),
          after_json: auditRows(pending, [1]),
        },
      ]);
      for (const id of [1, 2, 3]) {
        expect(afterRoundTrip.versions[key(id)]).toEqual(expect.any(String));
        expect(afterRoundTrip.versions[key(id)]).not.toBe(prefix.versions[key(id)]);
      }
      expect(pending.versions).toEqual({
        ...afterRoundTrip.versions,
        [key(1)]: expect.any(String),
      });
      expect(pending.versions[key(1)]).not.toBe(afterRoundTrip.versions[key(1)]);
      expect(pending.versions[key(4)]).toBe(prefix.versions[key(4)]);
      expect(pending.versions[key(99)]).toBe(before.versions[key(99)]);
      expect(snapshot(observer)).toEqual(prefix);
      db.exec('COMMIT');
      expect(snapshot(observer)).toEqual(pending);
      expect(snapshot(db)).toEqual(pending);
      expect(() => executeTableOperator(db, document, input('select', read))).toThrow(
        /DECIMALを浮動小数点/,
      );

      db.exec('BEGIN');
      const combined = `UPDATE ${table.id} SET AMOUNT=CAST(AMOUNT AS REAL), BYTES=BYTES || X'20' WHERE ID=1`;
      try {
        run('update', combined);
        throw new Error('Expected the combined refusal');
      } catch (error) {
        expect(isTerminalHostError(error)).toBe(true);
        expect(operatorRefusalKind(error)).toBe('d16');
        expect(operatorStatementRefusal(error)).toEqual({
          kind: 'd16',
          reason: 'computed-binary',
          source: 'raw-sql',
          offset: combined.indexOf('BYTES ||'),
        });
      }
      const guarded = `SELECT xtea_sql_real_key(EXACT_VALUE) FROM ${table.id}`;
      expect(() => run('select', guarded)).toThrow(/内部関数 xtea_sql_real_key/);
      expect(snapshot(db)).toEqual(pending);
      db.exec('ROLLBACK');
      expect(snapshot(observer)).toEqual(pending);
    } finally {
      observer.close();
      db.close();
    }
  },
);

test('FIX-1124c 1b2 only a matching host policy can replay a private plan', () => {
  const { db, table, document } = setup('PrivateStatementPolicy');
  const request: OperatorRequest = {
    operation: 'select',
    table: table.id,
    keys: [],
    fields: '',
    order: '',
    distinct: false,
  };
  const policy = privateOperatorStatementPolicy(db);
  const other = openDatabase(':memory:');
  try {
    let replay: OperatorReplay | undefined;
    executeTableOperator(db, document, request, '', {
      statementPolicy: policy,
      capture: (plan) => {
        replay = plan;
      },
    });
    expect(replay).toBeDefined();
    expect(
      executeTableOperator(db, document, request, '', { statementPolicy: policy, replay }),
    ).toEqual([]);
    expect(() => executeTableOperator(db, document, request, '', { replay })).toThrow(
      /statement policy/,
    );
    expect(() =>
      executeTableOperator(db, document, request, '', { statementPolicy: { ...policy }, replay }),
    ).toThrow(/statement policy/);
    expect(() =>
      executeTableOperator(other, document, request, '', { statementPolicy: policy, replay }),
    ).toThrow(/statement policy/);
    expect(() =>
      executeTableOperator(db, document, request, '', {
        statementPolicy: privateOperatorStatementPolicy(db),
        replay,
      }),
    ).toThrow(/statement policy/);
  } finally {
    other.close();
    db.close();
  }
});

test.each(['CallDiagnostic', 'SessionDiagnostic'])(
  'RV-05 %s preserves replay only for untouched diagnostic Map slots',
  async (api) => {
    const { db, physical, table, run, start, store } = setup(
      'DiagnosticRoundTrip',
      undefined,
      true,
    );
    try {
      db.prepare(`INSERT INTO ${physical}(ID,AMOUNT) VALUES(1,'1.00')`).run();
      const snapshot = () =>
        [physical, 'xtea_app_history', 'xtea_app_versions'].map((name) =>
          db.prepare('SELECT * FROM ' + name + ' ORDER BY rowid').all(),
        );
      const before = snapshot();
      const display = run(
        `const ev=instance.createTableEvaluator('${table.id}');ev.addKeyValue('AMOUNT >','0.1');session.setAttribute('Result',JSON.stringify(ev.getSQLToSelect()));`,
      );
      const position = String(display).indexOf('xtea_number_key') + 1;
      expect(position).toBeGreaterThan(1);
      expect(await start('replaced', api)).toMatchObject({
        status: 'failed',
        commits: 0,
        error: expect.stringMatching(new RegExp(`内部関数 xtea_number_key.*位置 ${position}）`)),
      });
      expect(snapshot()).toEqual(before);
      // Successful controls each insert the same ID; clear that fixture row
      // between calls without disturbing the parent's in-VM identity probe.
      expect(await start('unchanged', api)).toMatchObject({
        status: 'completed',
        commits: 1,
        result: { UNCHANGED: true, DELETED: false, CHILD_ACK: true, CONTROL: true, READ_COUNT: 1 },
      });
      db.prepare(`DELETE FROM ${physical} WHERE ID=99`).run();
      expect(await start('deleted', api)).toMatchObject({
        status: 'completed',
        commits: 1,
        result: { UNCHANGED: false, DELETED: true, CHILD_ACK: true, CONTROL: true },
      });
    } finally {
      await store.closeExecutions();
      db.close();
    }
  },
);

test('guest SQL cannot call registered helpers before or after catching a refusal', async () => {
  const { db, physical, table, run, start, store } = setup(
    'GuestHelpers',
    (table) => {
      table.fields.push({ ...newField('K', 'K'), type: 'BLOB', size: 8 });
    },
    true,
  );
  try {
    db.function('registered_probe', () => 1);
    db.exec(`INSERT INTO ${physical}(ID,K) VALUES (1,X'01'),(2,X'0120'),(3,NULL)`);
    const snapshot = () =>
      [physical, 'xtea_app_history', 'xtea_app_versions'].map((name) =>
        db.prepare('SELECT * FROM ' + name + ' ORDER BY rowid').all(),
      );
    const before = snapshot();
    for (const sql of [
      `SELECT 'xtea_sql_binary_concat' AS Label, XTEA_SQL_BINARY_CONCAT(K,X'20') AS B FROM ${table.id}`,
      `SELECT "xtea_sql_binary_compare" (K,X'20') AS B FROM ${table.id}`,
      `SELECT xtea_fixed_unique(K,K) AS B FROM ${table.id}`,
      `SELECT xtea_decimal_sum(AMOUNT) AS B FROM ${table.id}`,
      `  UPDATE ${table.id} SET NOTE='xtea_upper' WHERE xtea_upper(NOTE) IS NULL`,
      `UPDATE ${table.id} SET K=xtea_sql_binary_concat(K,X'20') WHERE ID=1`,
    ]) {
      const call = /"?(?:xtea_\w+|registered_probe)"?\s*\(/i.exec(sql)!;
      expect(await start(sql), sql).toMatchObject({
        status: 'failed',
        commits: 0,
        error: expect.stringMatching(new RegExp(`内部関数.*位置 ${call.index + 1}）`)),
      });
      expect(snapshot()).toEqual(before);
    }
    // Non-namespaced function lives only on this test connection.
    expect(() =>
      run(
        `instance.createTableOperator('SELECT registered_probe() AS B FROM ${table.id}').execute();`,
      ),
    ).toThrow(/内部関数 registered_probe/);
    // Even identical text is untrusted after coercion; first replay the
    // authentic plan to rule out authorizing strings via a text-keyed cache.
    const evalDisplay = run(
      `const ev=instance.createTableEvaluator('${table.id}');ev.addKeyValue('AMOUNT >','0.1');session.setAttribute('Result',JSON.stringify(ev.getSQLToSelect()));`,
    );
    expect(evalDisplay).toEqual(expect.stringContaining('xtea_number_key'));
    const helperPosition = String(evalDisplay).indexOf('xtea_number_key') + 1;
    expect(await start('', 'CopyDiagnostic')).toMatchObject({
      status: 'failed',
      commits: 0,
      error: expect.stringMatching(
        new RegExp(`内部関数 xtea_number_key.*位置 ${helperPosition}）`),
      ),
    });
    expect(snapshot()).toEqual(before);
    expect(await start('AND xtea_sql_binary_key(K) IS NULL', 'Select')).toMatchObject({
      status: 'failed',
      commits: 0,
      error: expect.stringMatching(/内部関数.*位置 5）/),
    });
    expect(snapshot()).toEqual(before);
    for (const [condition, ids] of [
      ["K=X'01'", [1, 2]],
      ["K IN (X'01')", [1, 2]],
      ['K IS NULL', [3]],
      ['K IS NOT NULL', [1, 2]],
    ] as const) {
      const sql = `SELECT ID,'xtea_sql_binary_concat(K)' AS Label FROM ${table.id} WHERE ${condition} ORDER BY ID`;
      expect(
        run(
          `var op=instance.createTableOperator(${JSON.stringify(sql)}); var ids=[];while(op.next())ids.push(Number(op.getValueOf('ID')));session.setAttribute('Result',JSON.stringify(ids));`,
        ),
      ).toEqual(ids);
    }
    transaction(db, () => {
      expect(
        run(
          `var op=instance.createTableOperator("UPDATE ${table.id} SET NOTE='allowed' WHERE K IS NULL");session.setAttribute('Result',JSON.stringify(op.execute()));`,
        ),
      ).toBe(1);
    });
    expect(db.prepare(`SELECT ID FROM ${physical} WHERE NOTE='allowed'`).all()).toEqual([
      { ID: 3 },
    ]);
  } finally {
    await store.closeExecutions();
    db.close();
  }
});

test('unresolved branches retain the function position through CTEs and derived tables and roll back caught work', () => {
  const { db, physical, table, run } = setup('UnknownBranch');
  try {
    db.exec(`INSERT INTO ${physical}(ID,NOTE,AMOUNT) VALUES(1,'a',1)`);
    const snap = () =>
      [physical, 'xtea_app_history', 'xtea_app_versions'].map((name) =>
        db.prepare('SELECT * FROM ' + name + ' ORDER BY rowid').all(),
      );
    const before = snap();
    for (const sql of [
      `  SELECT 'mystery' AS marker,ID FROM ${table.id} WHERE (SELECT mystery(ID) AS val FROM ${table.id} UNION ALL SELECT AMOUNT FROM ${table.id})=1`,
      `WITH q(v) AS (SELECT AMOUNT FROM ${table.id} UNION ALL SELECT mystery(ID) FROM ${table.id}) SELECT ID FROM ${table.id} WHERE (SELECT v FROM (SELECT v FROM q) d)=1`,
      `SELECT SUM(DISTINCT ID) AS A, 'mystery' AS marker FROM ${table.id} WHERE 1 IN (SELECT mystery(ID) AS A FROM ${table.id} UNION ALL SELECT ID FROM ${table.id})`,
      `SELECT 'mystery' AS marker FROM ${table.id} ORDER BY ID NULLS FIRST, mystery(ID)`,
      `WITH d(v) AS (SELECT mystery(ID) FROM ${table.id} UNION SELECT AMOUNT FROM ${table.id}) SELECT v FROM d`,
      `WITH q(ID) AS (SELECT ID FROM ${table.id} UNION ALL SELECT mystery(ID) FROM ${table.id}) SELECT a.ID FROM ${table.id} a JOIN q USING(ID)`,
    ]) {
      const position = sql.indexOf('mystery(') + 1;
      expect(() =>
        transaction(db, () =>
          run(
            `instance.createTableOperator('INSERT INTO ${table.id} (ID) VALUES (99)').execute();try{instance.createTableOperator(${JSON.stringify(sql)}).execute();}catch(e){}try{instance.commit();}catch(e){}`,
          ),
        ),
      ).toThrow(`位置 ${position}）`);
      expect(snap()).toEqual(before);
    }
  } finally {
    db.close();
  }
});

test('S30-F1 plain VARCHAR MIN/MAX use Derby padded order', () => {
  const f = privateStatementFixture('TextExtrema', (table) => {
    table.fields.find((field) => field.id === 'NOTE')!.type = 'VARCHAR';
  });
  try {
    f.db
      .prepare(
        `INSERT INTO ${f.physical} (ID,NOTE,DAY) VALUES (1,?,'2026-11-24'),(2,?,'2026-11-24')`,
      )
      .run('a', 'a\t');
    for (const [items, row] of [
      ['MIN(NOTE) AS L,MAX(NOTE) AS H', { L: 'a\t', H: 'a' }],
      ['MIN(NOTE) AS L', { L: 'a\t' }],
      ['MAX(NOTE) AS H', { H: 'a' }],
      ['MIN(DAY) AS L,MAX(DAY) AS H', { L: '2026-11-24', H: '2026-11-24' }],
    ] as const) {
      const request: OperatorRequest = {
        operation: 'Select',
        table: f.table.id,
        keys: [],
        fields: '',
        order: '',
        distinct: false,
        sqlText: `SELECT ${items} FROM ${f.table.id}`,
      };
      // Inspect raw rows so Driver's getValueOf trim does not hide the order.
      expect(
        executeOperatorStatement(f.db, f.document, request, 'TextExtrema', f.turn, {
          rawRows: true,
        }),
      ).toEqual({ kind: 'success', value: [row], effect: undefined });
    }
    expect(f.diagnostics.read(f.record.id)).toEqual([]);
  } finally {
    f.close();
  }
});

test.each([
  ['MIN', 'raw'],
  ['MAX', 'raw'],
  ['MIN', 'fragment'],
  ['MAX', 'fragment'],
] as const)(
  'S30-F2 %s of bytes (%s) is a positive D16 refusal and blocks commit',
  async (name, form) => {
    const f = privateStatementFixture(`BinaryExtrema${name}`, (table) => {
      table.fields.push({ ...newField('K', 'K'), type: 'VARBINARY', size: 8 });
    });
    const prepare = vi.spyOn(f.db, 'prepare');
    const dispatch = vi.spyOn(operatorIsolate, 'runBoundedOperatorRead');
    try {
      f.db.exec(`INSERT INTO ${f.physical} (ID,K) VALUES (1,X'01'),(2,X'0120')`);
      const before = f.snapshot();
      const sql = `SELECT ${name}(K) AS H FROM ${f.table.id}`;
      const where = `AND (SELECT ${name}(K) FROM ${f.table.id}) IS NULL`;
      const read =
        form === 'raw'
          ? `instance.createTableOperator(${JSON.stringify(sql)}).execute();`
          : `const op=instance.createTableOperator('Select','${f.table.id}'); op.addKeyValue('ID >=',0); op.addWhere(${JSON.stringify(where)}); op.execute();`;
      const done = await f
        .run(`const w=instance.createTableOperator('Insert','${f.table.id}'); w.addValue('ID',99); w.execute();
      try { ${read} } catch(e) {}
      try { instance.commit(); } catch(e) {}`)
        .start();
      expect(done).toMatchObject({
        status: 'failed',
        commits: 0,
        error: expect.stringMatching(
          new RegExp(`D16.*区分1.*位置 ${(form === 'raw' ? sql : where).indexOf('(K') + 2}）`),
        ),
      });
      expect(f.diagnostics.read(f.record.id)).toEqual([]);
      expect(dispatch).not.toHaveBeenCalled();
      expect(
        prepare.mock.calls.some(
          ([sql]) => /(?:MIN|MAX)\s*\(/i.test(sql) && sql.includes(f.physical),
        ),
      ).toBe(false);
      expect(f.snapshot()).toEqual(before);
      expect(f.db.prepare(`SELECT hex(K) AS K FROM ${f.physical} ORDER BY ID`).all()).toEqual([
        { K: '01' },
        { K: '0120' },
      ]);
    } finally {
      dispatch.mockRestore();
      prepare.mockRestore();
      f.close();
    }
  },
);

test('non-comparable LONG VARCHAR refuses named and raw DISTINCT before pending writes can publish', () => {
  const { db, physical, table, run } = setup('LongNotes', (table) => {
    table.fields.find((field) => field.id === 'NOTE')!.type = 'LONG VARCHAR';
  });
  try {
    db.exec(
      `INSERT INTO ${physical}(ID,NOTE) VALUES (1,'a'),(2,'a '),(3,'a'||char(9)),(4,NULL),(5,NULL)`,
    );
    expect(
      run(
        `var op=instance.createTableOperator('SELECT COUNT(NOTE) AS N FROM ${table.id}'); op.next(); session.setAttribute('Result',JSON.stringify(Number(op.getValueOf('N'))));`,
      ),
    ).toBe(3);
    const snapshot = () =>
      [physical, 'xtea_app_history', 'xtea_app_versions'].map((name) =>
        db.prepare('SELECT * FROM ' + name + ' ORDER BY rowid').all(),
      );
    const baseline = snapshot();
    const joinSql = `SELECT a.NOTE FROM ${table.id} a JOIN ${table.id} b USING(NOTE)`;
    const usingPosition = joinSql.indexOf('USING(NOTE)') + 'USING('.length + 1;
    expect(() => run(`instance.createTableOperator(${JSON.stringify(joinSql)}).execute()`)).toThrow(
      `位置 ${usingPosition}）`,
    );
    for (const call of [
      `var op=instance.createTableOperator('Select','${table.id}'); op.setDistinctFields('NOTE'); op.addWhere('ID>3'); op.execute();`,
      `instance.createTableOperator('SELECT COUNT(DISTINCT NOTE) AS N FROM ${table.id} WHERE ID>3').execute();`,
      `instance.createTableOperator('WITH D(V) AS (SELECT NOTE FROM ${table.id}) SELECT COUNT(DISTINCT V) AS N FROM D').execute();`,
      `instance.createTableOperator('SELECT DISTINCT * FROM ${table.id}').execute();`,
      `instance.createTableOperator("SELECT COUNT(DISTINCT NULLIF(NOTE,'x')) AS N FROM ${table.id}").execute();`,
      `var op=instance.createTableOperator('Select','${table.id}'); op.addKeyValue('NOTE','a'); op.execute();`,
      `instance.createTableOperator("SELECT ID FROM ${table.id} WHERE NOTE='a'").execute();`,
      `instance.createTableOperator('SELECT a.ID FROM ${table.id} a JOIN ${table.id} b USING(NOTE)').execute();`,
      `instance.createTableOperator('SELECT COUNT(*) AS N FROM ${table.id} GROUP BY NOTE').execute();`,
      `instance.createTableOperator('SELECT ID FROM ${table.id} ORDER BY NOTE').execute();`,
      `instance.createTableOperator("SELECT CASE NOTE WHEN 'a' THEN 1 END AS K FROM ${table.id}").execute();`,
      `instance.createTableOperator("SELECT ID FROM ${table.id} WHERE 'a' IN (NOTE,'b')").execute();`,
      `instance.createTableOperator("SELECT ID FROM ${table.id} WHERE 'a' BETWEEN NOTE AND 'b'").execute();`,
    ]) {
      expect(() =>
        transaction(db, () =>
          run(
            `instance.createTableOperator('INSERT INTO ${table.id} (ID) VALUES (99)').execute(); try { ${call} } catch(e) {}`,
          ),
        ),
      ).toThrow('重複比較');
      expect(snapshot()).toEqual(baseline);
    }
    expect(
      run(
        `var op=instance.createTableOperator("SELECT COUNT(DISTINCT NULLIF(CAST(NOTE AS VARCHAR(24)),'x')) AS N FROM ${table.id}"); op.next(); session.setAttribute('Result',JSON.stringify(Number(op.getValueOf('N'))));`,
      ),
    ).toBe(2);
    expect(
      run(
        `var op=instance.createTableOperator('SELECT ID FROM ${table.id} WHERE NOTE IS NULL ORDER BY ID'); session.setAttribute('Result',JSON.stringify(op.execute()));`,
      ),
    ).toBe(2);
    for (const sql of [
      `SELECT ID FROM ${table.id} WHERE mystery(ID)=1`,
      `SELECT DISTINCT mystery(ID) AS K FROM ${table.id}`,
      `SELECT ID FROM ${table.id} ORDER BY mystery(ID)`,
    ])
      expect(() => run(`instance.createTableOperator(${JSON.stringify(sql)}).execute()`)).toThrow(
        /D16\(3\).*位置 \d+/,
      );
  } finally {
    db.close();
  }
});

test.each(['CHAR', 'VARCHAR'] as const)(
  '%s predicates share blank-padding across raw SELECT, aliases/CTEs/joins, UPDATE and DELETE without changing stored text',
  (type) => {
    const { db, document, table, physical, run } = setup('Pads', (table) => {
      table.attributes.UpdateCounter = '*NONE';
      table.fields.find((field) => field.id === 'NOTE')!.type = type;
    });
    try {
      db.prepare(`INSERT INTO ${physical}(ID,NOTE) VALUES (?,?)`).run(1, 'a   ');
      db.prepare(`INSERT INTO ${physical}(ID,NOTE) VALUES (?,?)`).run(2, 'a');
      db.prepare(`INSERT INTO ${physical}(ID,NOTE) VALUES (?,?)`).run(3, null);
      db.prepare(`INSERT INTO ${physical}(ID,NOTE) VALUES (?,?)`).run(4, 'a\t');
      const ids = (sql: string) =>
        run(
          `var op=instance.createTableOperator(${JSON.stringify(sql)}),a=[];while(op.next())a.push(Number(op.getValueOf('ID')));session.setAttribute('Result',JSON.stringify(a));`,
        );
      for (const condition of [
        "NOTE='a'",
        "'a'=NOTE",
        "NOTE IN ('a')",
        "NOTE BETWEEN 'a' AND 'a'",
        "NOTE NOT IN ('b') AND NOTE IS NOT NULL AND ID<3",
        'NOTE IN (SELECT NOTE FROM Pads_T WHERE ID=2)',
      ])
        expect(ids(`SELECT ID FROM ${table.id} WHERE ${condition} ORDER BY ID`)).toEqual([1, 2]);
      expect(
        ids(
          `WITH c AS (SELECT ID,NOTE AS K FROM ${table.id}) SELECT ID FROM c WHERE K='a' ORDER BY ID`,
        ),
      ).toEqual([1, 2]);
      expect(
        ids(
          `SELECT a.ID FROM ${table.id} a JOIN ${table.id} b ON a.NOTE=b.NOTE WHERE b.ID=2 ORDER BY a.ID`,
        ),
      ).toEqual([1, 2]);
      expect(
        ids(
          `SELECT a.ID FROM ${table.id} a JOIN ${table.id} b USING(NOTE) WHERE b.ID=2 ORDER BY a.ID`,
        ),
      ).toEqual([1, 2]);
      expect(ids(`SELECT ID FROM ${table.id} WHERE NOTE <> 'a' ORDER BY ID`)).toEqual([4]);
      expect(ids(`SELECT ID FROM ${table.id} WHERE NOTE NOT IN ('a',NULL) ORDER BY ID`)).toEqual(
        [],
      );
      transaction(db, () => {
        expect(
          run(
            `session.setAttribute('Result',JSON.stringify(instance.createTableOperator("UPDATE ${table.id} SET AMOUNT=1 WHERE NOTE='a'").execute()));`,
          ),
        ).toBe(2);
        expect(db.prepare(`SELECT NOTE FROM ${physical} WHERE ID=1`).get()!.NOTE).toBe('a   ');
        expect(
          run(
            `session.setAttribute('Result',JSON.stringify(instance.createTableOperator("DELETE FROM ${table.id} WHERE NOTE='a'").execute()));`,
          ),
        ).toBe(2);
      });
      expect(db.prepare(`SELECT ID FROM ${physical} ORDER BY ID`).all()).toEqual([
        { ID: 3 },
        { ID: 4 },
      ]);

      // No physical character column participates in these predicates. Type
      // information must survive expressions, NULL, derived aliases and a CTE.
      for (const condition of [
        "'a' = 'a '",
        "('a' || ' ') = 'a'",
        "CASE WHEN ID>0 THEN 'a ' ELSE NULL END = 'a'",
        "CASE 'a' WHEN NULL THEN 0 WHEN 'a ' THEN 1 ELSE 0 END = 1",
        "NULLIF('a ', 'a') IS NULL",
        "('a ' = NULL) IS NULL",
      ])
        expect(ids(`SELECT ID FROM ${table.id} WHERE ${condition} ORDER BY ID`), condition).toEqual(
          [3, 4],
        );
      expect(
        ids(
          `SELECT K.ID FROM (SELECT ID, 'a ' AS label FROM ${table.id}) K WHERE K.label='a' ORDER BY K.ID`,
        ),
      ).toEqual([3, 4]);
      expect(
        ids(
          `WITH c AS (SELECT ID, CASE WHEN ID=3 THEN NULL ELSE 'a ' END AS label FROM ${table.id}) SELECT ID FROM c WHERE label='a'`,
        ),
      ).toEqual([4]);
      for (const projected of [
        "'a '",
        "'a' || ' '",
        "'a ' AS label",
        "CASE WHEN ID=3 THEN 'a ' ELSE NULL END",
      ])
        expect(
          ids(
            `SELECT ID FROM ${table.id} WHERE (SELECT ${projected} FROM ${table.id} WHERE ID=3)='a' ORDER BY ID`,
          ),
          projected,
        ).toEqual([3, 4]);
      expect(() =>
        ids(
          `SELECT ID FROM ${table.id} WHERE (SELECT ('a' || ' ') FROM ${table.id} WHERE ID=3)='a'`,
        ),
      ).toThrow('空白補完');
      for (const absent of ['NULL', "'a '"])
        expect(
          ids(
            `SELECT ID FROM ${table.id} WHERE (SELECT ${absent} FROM ${table.id} WHERE ID=${absent === 'NULL' ? 3 : 0})='a'`,
          ),
        ).toEqual([]);
      expect(
        ids(
          `SELECT ID FROM ${table.id} WHERE (SELECT * FROM (SELECT 'a ' FROM ${table.id} WHERE ID=3) d)='a' ORDER BY ID`,
        ),
      ).toEqual([3, 4]);
      expect(
        ids(
          `SELECT ID FROM ${table.id} WHERE 'a' IN (SELECT 'a ' FROM ${table.id} WHERE ID=3) ORDER BY ID`,
        ),
      ).toEqual([3, 4]);
      for (const sql of [
        `WITH c(num,label) AS (SELECT ID,NULL FROM ${table.id} WHERE ID=3 UNION ALL SELECT ID,'a ' FROM ${table.id} WHERE ID=4) SELECT num AS ID FROM c WHERE label='a'`,
        `WITH c(num,label) AS (SELECT ID AS duplicate,'a ' AS duplicate FROM ${table.id}) SELECT num AS ID FROM c WHERE label='a' AND num=4`,
        `SELECT q.ID FROM (SELECT ID, 'a ' AS label, 1 AS label FROM ${table.id}) q WHERE q.label='a' AND q.ID=4`,
        `SELECT q.ID FROM (SELECT ID, 'a ' FROM ${table.id}) q WHERE q."'a '"='a' AND q.ID=4`,
      ])
        expect(ids(sql), sql).toEqual([4]);
      expect(
        ids(
          `SELECT a.ID FROM ${table.id} a WHERE (SELECT 'a ' FROM ${table.id} b WHERE b.ID=a.ID AND b.ID=3)='a'`,
        ),
      ).toEqual([3]);
      expect(
        ids(
          `SELECT ID FROM ${table.id} WHERE (SELECT 'a ' FROM ${table.id} ORDER BY ID LIMIT 1)='a' ORDER BY ID`,
        ),
      ).toEqual([3, 4]);
      expect(() =>
        ids(
          `SELECT ID FROM ${table.id} WHERE (SELECT 'a ' FROM ${table.id} WHERE ID=3 UNION ALL SELECT NULL FROM ${table.id} WHERE ID=4)='a' ORDER BY ID`,
        ),
      ).toThrow('複数行');
      expect(() =>
        ids(`SELECT ID FROM ${table.id} WHERE (SELECT AMOUNT FROM ${table.id})=0`),
      ).toThrow('複数行');
      expect(() =>
        ids(
          `SELECT ID FROM ${table.id} WHERE (SELECT 'a ' FROM ${table.id} WHERE ID=3 INTERSECT SELECT 'a ' FROM ${table.id} WHERE ID=4)='a' ORDER BY ID`,
        ),
      ).toThrow('空白補完');
      for (const tail of [
        `'a' IN (SELECT 'a ' FROM ${table.id} UNION ALL SELECT 'b' FROM ${table.id})`,
        `'a' IN (SELECT * FROM (SELECT 'a ' FROM ${table.id}) d)`,
      ])
        expect(ids(`SELECT ID FROM ${table.id} WHERE ${tail} ORDER BY ID`)).toEqual([3, 4]);
      expect(
        ids(
          `SELECT ID FROM ${table.id} WHERE 'z' NOT IN (SELECT 'a ' FROM ${table.id} UNION ALL SELECT NULL FROM ${table.id})`,
        ),
      ).toEqual([]);
      expect(
        ids(
          `SELECT ID FROM ${table.id} WHERE (SELECT 'a ' FROM ${table.id} UNION SELECT 'a' FROM ${table.id})='a' ORDER BY ID`,
        ),
      ).toEqual([3, 4]);
      expect(() =>
        ids(`SELECT ID FROM ${table.id} WHERE (SELECT 'a ', 1 FROM ${table.id})='a'`),
      ).toThrow('列型を解決');
      transaction(db, () => {
        const execute = (sql: string) =>
          run(
            `session.setAttribute('Result',JSON.stringify(instance.createTableOperator(${JSON.stringify(sql)}).execute()));`,
          );
        expect(execute(`UPDATE ${table.id} SET AMOUNT=9 WHERE 'a' = 'a ' AND ID='003'`)).toBe(1);
        expect(
          execute(
            `UPDATE ${table.id} SET AMOUNT=8 WHERE (CASE WHEN ID=3 THEN NULL ELSE 'a ' END)='a'`,
          ),
        ).toBe(1);
        expect(execute(`DELETE FROM ${table.id} WHERE 'a ' = NULL`)).toBe(0);
        for (const statement of [`UPDATE ${table.id} SET AMOUNT=99`, `DELETE FROM ${table.id}`])
          expect(() =>
            execute(`${statement} WHERE (SELECT 'a ' FROM ${table.id} WHERE ID=3)='a'`),
          ).toThrow();
        expect(db.prepare(`SELECT ID,AMOUNT FROM ${physical} ORDER BY ID`).all()).toEqual([
          { ID: 3, AMOUNT: '9.00' },
          { ID: 4, AMOUNT: '8.00' },
        ]);
        expect(
          execute(`DELETE FROM ${table.id} WHERE (CASE WHEN ID=3 THEN NULL ELSE 'a' END)='a '`),
        ).toBe(1);
        expect(execute(`DELETE FROM ${table.id} WHERE 'a'='a '`)).toBe(1);
      });
      expect(db.prepare(`SELECT ID FROM ${physical}`).all()).toEqual([]);
      db.prepare(
        `INSERT INTO ${physical}(ID,NOTE) VALUES (1,'a'),(2,'a '),(3,'b'),(4,NULL),(5,NULL)`,
      ).run();
      const named = (where: string, fields = 'NOTE') =>
        run(`
        var op=instance.createTableOperator('Select','${table.id}');
        op.setDistinctFields(${JSON.stringify(fields)});
        op.addWhere(${JSON.stringify(where)});
        var rows=[]; while(op.next()) rows.push(op.getValueOf('NOTE'));
        session.setAttribute('Result',JSON.stringify(rows));`);
      const count = (sql: string) =>
        run(`
        var op=instance.createTableOperator(${JSON.stringify(sql)});
        if(!op.next()) throw Error('missing aggregate');
        session.setAttribute('Result',JSON.stringify(Number(op.getValueOf('N'))));`);
      for (const [where, expected, distinctCount] of [
        ['ID<3', ['a'], 1],
        ['ID<4', ['a', 'b'], 2],
        ['ID>3', [''], 0],
        ['ID>0', ['a', 'b', ''], 2],
        ['ID<0', [], 0],
      ] as const) {
        expect(named(where), where).toEqual(expected);
        expect(count(`SELECT COUNT(DISTINCT NOTE) AS N FROM ${table.id} WHERE ${where}`)).toBe(
          distinctCount,
        );
      }
      expect(named('ID<3', 'NOTE,ID')).toEqual(['a', 'a']);
      db.prepare(`INSERT INTO ${physical}(ID,NOTE) VALUES (?,?)`).run(6, 'a\t');
      for (const [direction, wanted] of [
        ['ASC', [6, 2]],
        ['DESC', [2, 6]],
      ] as const) {
        expect(
          run(`var op=instance.createTableOperator('Select','${table.id}');
          op.setDistinctFields('NOTE,ID'); op.setOrderBy('NOTE ${direction}'); op.addWhere('ID IN (2,6)');
          var ids=[]; while(op.next()) ids.push(Number(op.getValueOf('ID'))); session.setAttribute('Result',JSON.stringify(ids));`),
        ).toEqual(wanted);
      }
      expect(count(`SELECT COUNT(DISTINCT NOTE) AS N FROM ${table.id} WHERE ID IN (1,2,6)`)).toBe(
        2,
      );
      db.prepare(`INSERT INTO ${physical}(ID,NOTE) VALUES (?,?),(?,?)`).run(7, '😀', 8, '\uFF10');
      for (const [set, expected] of [
        ['1,4', [1, 4]],
        ['2,6', [6, 2]],
        ['7,8', [7, 8]],
        ['1,3', [1, 3]],
      ] as const) {
        for (const direction of ['ASC', 'DESC'] as const) {
          const wanted = direction === 'ASC' ? expected : [...expected].reverse();
          const where = `ID IN (${set})`;
          const sql = `SELECT DISTINCT NOTE,ID FROM ${table.id} WHERE ${where} ORDER BY NOTE ${direction}`;
          expect(ids(sql), sql).toEqual(wanted);
          expect(
            run(`var op=instance.createTableOperator('Select','${table.id}');
            op.setDistinctFields('NOTE,ID'); op.setOrderBy('NOTE ${direction}'); op.addWhere('${where}');
            var values=[];while(op.next())values.push(Number(op.getValueOf('ID')));session.setAttribute('Result',JSON.stringify(values));`),
          ).toEqual(wanted);
        }
      }
      db.prepare(`DELETE FROM ${physical} WHERE ID>=6`).run();
      expect(
        executeTableOperator(
          db,
          document,
          {
            operation: 'Select',
            table: table.id,
            fields: 'NOTE',
            distinct: true,
            order: '',
            keys: [],
            additionalWhere: 'ID=2 OR ID>3',
          },
          '',
          { rawRows: true },
        ),
      ).toEqual([{ NOTE: 'a ' }, { NOTE: null }]);
      expect(
        count(
          `SELECT COUNT(DISTINCT CASE WHEN ID<3 THEN NOTE ELSE NULL END) AS N FROM ${table.id}`,
        ),
      ).toBe(1);
      expect(
        count(
          `WITH C(label) AS (SELECT NOTE FROM ${table.id} UNION ALL SELECT NOTE FROM ${table.id}) SELECT COUNT(DISTINCT label) AS N FROM C`,
        ),
      ).toBe(2);
      expect(
        count(`SELECT COUNT(DISTINCT D.NOTE) AS N FROM (SELECT NOTE FROM ${table.id}) D`),
      ).toBe(2);
      expect(
        count(
          `SELECT COUNT(NOTE) AS N FROM (SELECT NOTE FROM ${table.id} WHERE ID<3 UNION ALL SELECT NOTE FROM ${table.id} WHERE ID<3) D`,
        ),
      ).toBe(4);
      expect(
        ids(
          `SELECT ID FROM ${table.id} WHERE (SELECT MAX(DISTINCT NOTE) AS M FROM ${table.id})='b' ORDER BY ID`,
        ),
      ).toEqual([1, 2, 3, 4, 5]);
      const distinct = (where: string) => `(SELECT DISTINCT NOTE FROM ${table.id} WHERE ${where})`;
      expect(ids(`SELECT ID FROM ${table.id} WHERE ${distinct('ID<3')}='a' ORDER BY ID`)).toEqual([
        1, 2, 3, 4, 5,
      ]);
      for (const where of ['ID>3', 'ID<0'])
        expect(
          ids(`SELECT ID FROM ${table.id} WHERE ${distinct(where)} IS NULL ORDER BY ID`),
        ).toEqual([1, 2, 3, 4, 5]);
      for (const where of ['ID<4', 'ID<>3'])
        expect(() => ids(`SELECT ID FROM ${table.id} WHERE ${distinct(where)}='a'`)).toThrow(
          '異なる値',
        );
      expect(() =>
        ids(`SELECT ID FROM ${table.id} WHERE (SELECT NOTE FROM ${table.id} WHERE ID<3)='a'`),
      ).toThrow('複数行');
      expect(() =>
        ids(`SELECT ID FROM ${table.id} WHERE (SELECT NOTE FROM ${table.id} WHERE ID>3) IS NULL`),
      ).toThrow('複数行');
      expect(db.prepare(`SELECT NOTE FROM ${physical} WHERE ID=2`).get()!.NOTE).toBe('a ');
      const sources = [
        (where: string) =>
          `SELECT D.NOTE FROM (SELECT DISTINCT NOTE FROM ${table.id} WHERE ${where}) D`,
        (where: string) =>
          `WITH C(v) AS (SELECT DISTINCT NOTE FROM ${table.id} WHERE ${where}) SELECT v FROM C`,
        (where: string) => `SELECT NOTE FROM ${table.id} WHERE ${where} GROUP BY NOTE`,
        (where: string) => `SELECT NOTE AS label FROM ${table.id} WHERE ${where} GROUP BY label`,
        (where: string) => `SELECT NOTE FROM ${table.id} WHERE ${where} GROUP BY 1`,
        (where: string) =>
          `SELECT NULL AS NOTE FROM ${table.id} WHERE ID<0 UNION SELECT NOTE FROM ${table.id} WHERE ${where}`,
        (where: string) =>
          `SELECT * FROM (SELECT DISTINCT * FROM (SELECT NOTE FROM ${table.id} WHERE ${where}) P) D`,
        (where: string) =>
          `SELECT * FROM (SELECT * FROM (SELECT NOTE FROM ${table.id} WHERE ${where}) P GROUP BY 1) D`,
        (where: string) =>
          `SELECT NOTE FROM ${table.id} WHERE ${where} UNION ALL SELECT NOTE FROM ${table.id} WHERE ID<0 UNION SELECT NOTE FROM ${table.id} WHERE ID<0`,
      ];
      for (const relation of sources) {
        const predicate = (where: string, tail: string) =>
          `SELECT ID FROM ${table.id} WHERE (${relation(where)}) ${tail} ORDER BY ID`;
        expect(ids(predicate('ID<3', "='a'")), relation('ID<3')).toEqual([1, 2, 3, 4, 5]);
        expect(ids(predicate('ID>3', 'IS NULL'))).toEqual([1, 2, 3, 4, 5]);
        expect(() => ids(predicate('ID<4', "='a'"))).toThrow('複数行');
        expect(() => ids(predicate('ID<>3', "='a'"))).toThrow('複数行');
      }
      expect(
        ids(
          `SELECT ID FROM ${table.id} WHERE 'a' IN (SELECT 'a ' FROM ${table.id} UNION SELECT 'a' FROM ${table.id}) ORDER BY ID`,
        ),
      ).toEqual([1, 2, 3, 4, 5]);
      expect(
        ids(
          `SELECT ID FROM ${table.id} WHERE (SELECT DISTINCT NOTE FROM ${table.id} WHERE ID<3 LIMIT 1 OFFSET 1) IS NULL ORDER BY ID`,
        ),
      ).toEqual([1, 2, 3, 4, 5]);
      expect(
        ids(
          `SELECT ID FROM ${table.id} WHERE (SELECT D.label FROM (SELECT DISTINCT CASE WHEN ID=1 THEN 'a' ELSE 'a ' END AS label FROM ${table.id}) D)='a' ORDER BY ID`,
        ),
      ).toEqual([1, 2, 3, 4, 5]);
      expect(
        ids(
          `SELECT ID FROM ${table.id} WHERE (SELECT DISTINCT NOTE AS label FROM ${table.id} WHERE ID=2) || 'x' = 'a x' ORDER BY ID`,
        ),
      ).toEqual([1, 2, 3, 4, 5]);
      for (const [sql, diagnostic] of [
        [
          `SELECT ID FROM ${table.id} WHERE (SELECT 'a ' FROM ${table.id} UNION ALL SELECT NULL FROM ${table.id})='a'`,
          '複数行',
        ],
        [`SELECT ID FROM ${table.id} WHERE ${distinct('ID<4')}='a'`, '異なる値'],
        [`SELECT ID FROM ${table.id} WHERE 'a' IN (SELECT 'a ', ID FROM ${table.id})`, '列型'],
        [
          `SELECT ID FROM ${table.id} WHERE 'a' IN (SELECT 'a ' FROM ${table.id} UNION ALL SELECT ID FROM ${table.id})`,
          '互換性',
        ],
        [`SELECT ID FROM ${table.id} WHERE (${sources[0]!('ID<4')})='a'`, '複数行'],
        [`SELECT SUM(DISTINCT NOTE) AS N FROM ${table.id}`, '数値集約'],
        [`SELECT AVG(DISTINCT NOTE) AS N FROM ${table.id}`, '数値集約'],
        [`SELECT ID FROM ${table.id} WHERE (SELECT ('a' || ' ') FROM ${table.id})='a'`, '空白補完'],
        [`UPDATE ${table.id} SET AMOUNT=99 WHERE (SELECT 'a ' FROM ${table.id})='a'`, '単一表'],
        [`DELETE FROM ${table.id} WHERE NOTE IN (SELECT NOTE FROM ${table.id})`, '単一表'],
      ] as const) {
        const snapshot = () =>
          ['xtea_app_history', 'xtea_app_versions', physical].map((relation) =>
            db.prepare('SELECT * FROM ' + relation + ' ORDER BY rowid').all(),
          );
        const before = snapshot();
        const runRefusal = () => {
          expect(
            () =>
              transaction(db, () =>
                run(`
            instance.createTableOperator('INSERT INTO ${table.id} (ID,NOTE) VALUES (99,NULL)').execute();
            try {instance.createTableOperator(${JSON.stringify(sql)}).execute();} catch(e) {}
            instance.returnMap.put('ATTEMPTED_CONTINUE',true);
          `),
              ),
            sql,
          ).toThrow(diagnostic);
          expect(snapshot()).toEqual(before);
        };
        runRefusal();
        if (diagnostic === '複数行' || diagnostic === '異なる値') {
          __sqliteHelperTest.fallbackOnce();
          runRefusal();
        }
      }
    } finally {
      db.close();
    }
  },
);

for (const definition of borrowedXf000Routes) {
  for (const mode of [
    'setter',
    'null',
    'caught dereference',
    'uncaught dereference',
    'session null',
  ] as const)
    test(`2c ${definition}: ${mode} and transaction effects at the actual boundary`, async () => {
      const f = borrowedXf000Fixture(
        definition,
        `
        ${updateBorrowed(1, 'P')} instance.commit();
        ${updateBorrowed(1, 'A')} ${deleteBorrowed(2)}
        const held=instance.returnMap; held.put('NULL_VALUE',null);
        session.setAttribute('BEFORE',note(1)+':'+note(2));
        ${
          mode === 'setter'
            ? 'instance.setErrorAndCloseFunction();'
            : `
          const op=${mode === 'session null' ? 'session' : 'instance'}.createTableOperator('Select','MISSING');
          if(op!==null) throw Error('factory did not return null');
          held.put('FACTORY_NULL',true);
        `
        }
        session.setAttribute('AT_SIGNAL',note(1)+':'+note(2)+':'+held.get('RETURN_CODE'));
        ${mode === 'uncaught dereference' ? 'op.execute();' : ''}
        ${mode === 'caught dereference' ? `try{op.execute();}catch(e){held.put('DEREF',e.name);}` : ''}
        instance.executeScript("instance.returnMap.put('DYNAMIC',note(1));");
        ${insertBorrowed(3, 'B')} instance.commit(); ${insertBorrowed(4, 'C')}
        held.put('SAME',held===instance.returnMap);
        held.put('RETURN_CODE','00');
        ${borrowedRead}
      `,
      );
      try {
        const outcome = await f.run().start();
        expect(outcome).toMatchObject({
          kind: 'returned',
          result: {
            returnMap: { RETURN_CODE: mode === 'session null' ? '00' : '99', NULL_VALUE: null },
          },
        });
        if (outcome.kind !== 'returned') throw Error('Expected native Map');
        expect(f.session.attributes.BEFORE).toBe('A:missing');
        const session = mode === 'session null';
        expect(f.session.attributes.AT_SIGNAL).toBe(session ? 'A:missing:00' : 'P:seed 2:99');
        const rewinds = f.images.filter(({ kind }) => kind === 'rewind');
        const [prefix, b] = f.images.filter(({ kind }) => kind === 'commit');
        const durablePrefix = prefix!.durable;
        const seedVersions = borrowedVersionTokens(f.seed);
        const prefixVersions = borrowedVersionTokens(durablePrefix);
        expect(durablePrefix.rows).toEqual([{ ID: 1, NOTE: 'P' }, f.seed.rows[1]]);
        expect(durablePrefix.audit.slice(0, f.seed.audit.length)).toEqual(f.seed.audit);
        expect(borrowedAuditDelta(f.seed, durablePrefix)).toEqual([
          borrowedAuditEntry('update', 1, 'seed 1', 'P'),
        ]);
        expect(prefixVersions).toEqual({ ...seedVersions, '["1"]': expect.any(String) });
        expect(prefixVersions['["1"]']).not.toBe(seedVersions['["1"]']);
        expect(outcome.receipts).toEqual(f.workspace.receipts);
        expect(outcome.result.returnMap.FACTORY_NULL).toBe(mode === 'setter' ? undefined : true);
        if (mode === 'uncaught dereference') {
          expect(outcome.diagnostics).toEqual([
            expect.stringContaining('MISSING'),
            expect.stringContaining('execute'),
          ]);
          expect(outcome.result.returnMap).not.toHaveProperty('DYNAMIC');
          expect(rewinds).toHaveLength(3);
          expect(f.workspace.receipts).toHaveLength(1);
          expect(f.committed()).toEqual(durablePrefix);
          expect(f.pending()).toEqual(durablePrefix);
        } else {
          expect(outcome.result.returnMap).toMatchObject({
            DYNAMIC: session ? 'A' : 'P',
            SAME: true,
          });
          expect(outcome.result.returnMap.DEREF).toBe(
            mode === 'caught dereference' ? 'TypeError' : undefined,
          );
          expect(outcome.diagnostics).toEqual(
            mode === 'setter' || session ? [] : [expect.stringContaining('MISSING')],
          );
          expect(rewinds).toHaveLength(session ? 0 : 2);
          expect(f.workspace.receipts).toHaveLength(2);
          const durableB = b!.durable;
          expect(b!.before).toEqual(durableB);
          expect(f.committed()).toEqual(durableB);
          expect(durableB.rows).toEqual([
            ...(session ? [{ ID: 1, NOTE: 'A' }] : durablePrefix.rows),
            { ID: 3, NOTE: 'B' },
          ]);
          expect(durableB.audit.slice(0, durablePrefix.audit.length)).toEqual(durablePrefix.audit);
          expect(borrowedAuditDelta(durablePrefix, durableB)).toEqual([
            ...(session
              ? [
                  borrowedAuditEntry('update', 1, 'P', 'A'),
                  borrowedAuditEntry('delete', 2, 'seed 2', null),
                ]
              : []),
            borrowedAuditEntry('insert', 3, null, 'B'),
          ]);
          const versionsB = borrowedVersionTokens(durableB);
          expect(versionsB).toEqual({
            ...(session
              ? { '["1"]': expect.any(String), '["2"]': expect.any(String) }
              : prefixVersions),
            '["3"]': expect.any(String),
          });
          if (session) {
            expect(versionsB['["1"]']).not.toBe(prefixVersions['["1"]']);
            expect(versionsB['["2"]']).not.toBe(prefixVersions['["2"]']);
          }
          const tail = session ? f.pending() : rewinds[1]!.before;
          expect(tail.rows).toEqual([...durableB.rows, { ID: 4, NOTE: 'C' }]);
          expect(tail.audit.slice(0, durableB.audit.length)).toEqual(durableB.audit);
          expect(borrowedAuditDelta(durableB, tail)).toEqual([
            borrowedAuditEntry('insert', 4, null, 'C'),
          ]);
          expect(borrowedVersionTokens(tail)).toEqual({
            ...versionsB,
            '["4"]': expect.any(String),
          });
          if (!session) {
            expect(rewinds[1]!.after).toEqual(durableB);
            expect(f.pending()).toEqual(durableB);
          }
        }
        if (!session) {
          const preSignal = rewinds[0]!.before;
          expect(preSignal.rows).toEqual([{ ID: 1, NOTE: 'A' }]);
          expect(preSignal.audit.slice(0, durablePrefix.audit.length)).toEqual(durablePrefix.audit);
          expect(borrowedAuditDelta(durablePrefix, preSignal)).toEqual([
            borrowedAuditEntry('update', 1, 'P', 'A'),
            borrowedAuditEntry('delete', 2, 'seed 2', null),
          ]);
          const signalVersions = borrowedVersionTokens(preSignal);
          expect(signalVersions).toEqual({
            '["1"]': expect.any(String),
            '["2"]': expect.any(String),
          });
          expect(signalVersions['["1"]']).not.toBe(prefixVersions['["1"]']);
          expect(signalVersions['["2"]']).not.toBe(prefixVersions['["2"]']);
          expect(rewinds[0]!.after).toEqual(durablePrefix);
          expect(rewinds[0]!.durable).toEqual(durablePrefix);
        }
      } finally {
        await f.close();
      }
    });

  test(`2c ${definition}: log control cannot become child dispatch through a JSON hook`, async () => {
    const f = borrowedXf000Fixture(
      definition,
      `
      ${updateBorrowed(1, 'A')}
      instance.returnMap={};
      var hooks=0;
      Object.prototype.toJSON=function(){
        if(this.action==='log') {
          hooks++;
          return {action:'call',args:['${borrowedIds.child}',{}]};
        }
        return this;
      };
      try { instance.setProcessLog('log only'); }
      finally { delete Object.prototype.toJSON; }
      session.setAttribute('LOG_HOOKS',String(hooks));
    `,
      `session.setAttribute('CHILD_RAN','1');instance.commit();`,
    );
    try {
      const childAdmissions: string[] = [];
      const outcome = await f
        .run((phase, id) => {
          if (phase === 'dispatch' && id === borrowedIds.child) childAdmissions.push(id);
        })
        .start();
      expect(outcome).toMatchObject({
        kind: 'failed',
        logs: ['log only'],
        receipts: [],
        diagnostics: [],
      });
      expect(childAdmissions).toEqual([]);
      expect(f.session.attributes).toEqual({ LOG_HOOKS: '0' });
      expect(f.workspace.turns).toEqual(['borrow']);
      expect(f.workspace.calls).toEqual(['discard']);
      expect(f.workspace.receipts).toEqual([]);
      expect(f.committed()).toEqual(f.seed);
      expect(f.pending()).toEqual(f.seed);
    } finally {
      await f.close();
    }
  });

  for (const mode of [
    'protected SQL',
    'live grant',
    'child authorization',
    'foreign receiver',
    'Map getter',
    'guest error hook',
    'read-only code',
    'malformed code',
    'malformed child',
    'mixed child',
    'legacy replay',
  ] as const)
    test(`2c ${definition}: ${mode} is terminal; guest catch cannot use the retained borrow to commit`, async () => {
      const denied = new StorageError('live permission revoked', 401);
      const body = {
        'protected SQL': `instance.createTableOperator('SELECT * FROM main.${borrowedIds.table}')`,
        'live grant': `instance.setErrorAndCloseFunction()`,
        'child authorization': `instance.callFunction('${borrowedIds.child}')`,
        'foreign receiver': `instance.callFunction.call({get parmMap(){session.setAttribute('GETTER','ran');return instance.parmMap}},'${borrowedIds.child}')`,
        'Map getter': `Object.defineProperty(instance,'returnMap',{get(){session.setAttribute('GETTER','ran');return instance.parmMap}});instance.callFunction('${borrowedIds.child}')`,
        'guest error hook': `
          const kept=instance.returnMap, original=Error;
          globalThis.Error=function(message){session.setAttribute('ERROR_HOOK','ran');instance.returnMap=kept;instance.setErrorAndCloseFunction();return new original(message);};
          instance.returnMap={};instance.setErrorAndCloseFunction();`,
        'read-only code': `Object.defineProperty(instance.returnMap.data,'RETURN_CODE',{writable:false});instance.setErrorAndCloseFunction()`,
        'malformed code': `instance.cancelWithMessage('sticky');instance.returnMap.remove('RETURN_CODE')`,
        'malformed child': `instance.callFunction('${borrowedIds.child}')`,
        'mixed child': `instance.callFunction('BORROWED_Edit')`,
        'legacy replay': `instance.createTableOperator('Select','${borrowedIds.table}').getSqlText()`,
      }[mode];
      const f = borrowedXf000Fixture(
        definition,
        `
        ${updateBorrowed(1, 'A')}
        session.setAttribute('PENDING','1');
        try { ${body}; } catch (e) {}
        try { instance.commit(); } catch (e) {}
      `,
        `session.setAttribute('CHILD_RAN','1');${mode === 'malformed child' ? "instance.returnMap.put('RETURN_CODE',null);" : ''}`,
      );
      const install =
        mode === 'legacy replay' ? vi.spyOn(sqlReplayHost, 'installSqlReplay') : undefined;
      try {
        if (mode === 'live grant')
          bindTransactionGuard(f.db, () => {
            if (f.session.attributes.PENDING) throw denied;
          });
        const outcome = await f
          .run((phase, id) => {
            if (mode === 'child authorization' && phase === 'dispatch' && id === borrowedIds.child)
              throw denied;
          })
          .start();
        expect(outcome).toMatchObject({ kind: 'failed', diagnostics: [], receipts: [] });
        if (outcome.kind !== 'failed') throw Error('Expected terminal refusal');
        const diagnostic = {
          'protected SQL': '単一DB',
          'live grant': denied.message,
          'child authorization': denied.message,
          'foreign receiver': 'Incorrect XF000 call receiver',
          'Map getter': 'registered parameter and return Map slots',
          'guest error hook': 'registered return Map update refused',
          'read-only code': 'registered return Map update refused',
          'malformed code': 'RETURN_CODE must be',
          'malformed child': 'RETURN_CODE must be',
          'mixed child': 'mixed or unregistered frame',
          'legacy replay': 'SQL replay',
        }[mode];
        expect(outcome.error.message).toContain(diagnostic);
        if (mode === 'live grant' || mode === 'child authorization')
          expect(outcome.error).toBe(denied);
        expect(f.session.attributes).toEqual({
          PENDING: '1',
          ...(mode === 'malformed child' ? { CHILD_RAN: '1' } : {}),
        });
        expect(f.workspace.calls).toEqual(['discard']);
        expect(f.workspace.turns).toEqual(
          mode === 'malformed child' ? ['borrow', 'borrow'] : ['borrow'],
        );
        expect(f.committed()).toEqual(f.seed);
        expect(f.pending()).toEqual(f.seed);
        if (install) expect(install).not.toHaveBeenCalled();
      } finally {
        install?.mockRestore();
        await f.close();
      }
    });
}
