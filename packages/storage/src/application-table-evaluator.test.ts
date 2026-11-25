import { expect, test, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  newDocument,
  newField,
  newTable,
  type ModelScript,
  type ModelDocument,
  type ModelTable,
  scriptTargets,
  scriptEventPlan,
  scriptTargetProblems,
} from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase, transaction } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { bindSession, newRuntimeSession, runtimeSession } from './application-session';
import { evaluateLoginScript } from './application-rules';
import { TableEvaluators } from './application-table-evaluator';
import { poisonGuestIntrinsics } from '../../../tests/fixtures/retained-script-boundaries';
import { testApplicationWorkspacePort } from '../../../tests/fixtures/application-workspace-test-port';
import { ApplicationTransactionCoordinator } from './application-transaction-coordinator';
import { isTerminalHostError } from './errors';
import {
  bindOperatorStatementTurn,
  privateOperatorStatementPolicy,
} from './application-table-operator';
import { StatementDiagnosticStore } from './application-statement-diagnostics';

function setup(
  prefix = 'PROBE_ROWS',
  counter = '',
  configure?: (document: ModelDocument, table: ModelTable) => void,
) {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-evaluator-')));
  const id = store.create({ name: 'Evaluator検証' }).id;
  const document = newDocument('runtime', 'Evaluation', '任意の定義');
  const table = newTable(prefix, '任意のテーブル');
  table.attributes.UpdateCounter = counter;
  table.fields = [
    { ...newField('ID', '識別子'), type: 'CHAR', size: 8, nullable: false },
    { ...newField('QUANTITY', '数量'), type: 'INTEGER', size: 8, nullable: false },
    { ...newField('LABEL', '名称'), size: 60, nullable: false },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const scripts: ModelScript[] = [];
  for (const event of ['BR', 'AR', 'BC', 'AC', 'BU', 'AU', 'BD', 'AD'])
    for (const phase of ['AR', 'BC', 'BU', 'BD'].includes(event) ? ['BR()', 'AR()'] : ['']) {
      scripts.push({
        id: event + phase,
        name: '',
        event,
        phase,
        attributes: {},
        text: `trace.push('${event}/${phase}');`,
      });
      scripts.push({
        id: 'held' + event + phase,
        name: '',
        event,
        phase,
        attributes: { Hold: 'T' },
        text: "throw new Error('held');",
      });
    }
  table.scripts = scripts;
  document.tables = [table];
  configure?.(document, table);
  store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(id, 1, document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  const physical = quote(physicalTable(db, document.id, table.id));
  const state = newRuntimeSession(db, document, 1);
  bindSession(db, state, document);
  const rows = () => db.prepare('SELECT * FROM ' + physical + ' ORDER BY ID').all();
  function run(text: string): unknown {
    evaluateLoginScript(db, {
      ...document,
      scripts: [
        {
          id: 'test',
          name: '',
          event: 'LoginScript',
          phase: '',
          attributes: {},
          text: `var trace=[]; const ev=instance.createTableEvaluator('${prefix}'); ${text.replaceAll('$TABLE', prefix)}`,
        },
      ],
    });
    return JSON.parse(state.attributes.Result ?? 'null');
  }
  return { db, document, table, physical, state, rows, run };
}

test.each(['insert', 'update'] as const)(
  'Evaluator %s keeps CHAR field validation separate from VARCHAR SQL overflow and CHECK',
  (kind) => {
    for (const type of ['CHAR', 'VARCHAR'] as const) {
      const f = setup('LengthReturn', '', (_document, table) => {
        table.fields[2]!.type = type;
      });
      try {
        f.db
          .prepare('INSERT INTO ' + f.physical + ' (ID,QUANTITY,LABEL) VALUES (?,?,?)')
          .run('A       ', 1, type === 'CHAR' ? 'before'.padEnd(60) : 'before');
        const before = f.rows();
        f.db.exec('BEGIN IMMEDIATE');
        const actual = f.run(`
          ${kind === 'update' ? "ev.addKeyValue('ID','A');ev.next();" : "ev.setValueOf('$TABLE_ID','B');ev.setValueOf('$TABLE_QUANTITY',1);"}
          ev.setValueOf('$TABLE_LABEL','${'x'.repeat(61)}');trace=[];
          const check=ev.${kind}(true), count=ev.${kind}();
          session.setAttribute('Result',JSON.stringify({check,count,error:ev.getFieldOf('$TABLE_LABEL').getError(),trace:trace}));`);
        // XFTableEvaluator.java:546–569,624–630,1616–1625;
        // XFTableOperator.java:630–648 catches SQL length rejection as -1.
        expect(actual).toEqual({
          check: 0,
          count: type === 'CHAR' ? 0 : -1,
          error: type === 'CHAR' ? expect.stringContaining('桁') : '',
          trace: Array(2)
            .fill(kind === 'insert' ? ['BC/BR()', 'BC/AR()'] : ['BU/BR()', 'BU/AR()'])
            .flat(),
        });
        expect(f.rows()).toEqual(before);
        expect(f.db.prepare('SELECT * FROM xtea_app_history').all()).toEqual([]);
        expect(f.db.prepare('SELECT * FROM xtea_app_versions').all()).toEqual([]);
      } finally {
        if (f.db.isTransaction) f.db.exec('ROLLBACK');
        f.db.close();
      }
    }
  },
);

test('Evaluator rechecks DB ownership before a write savepoint and again before persistence', () => {
  const f = setup('GuardedEvaluator');
  const evaluators = new TableEvaluators(f.db, f.document, 'F');
  try {
    const created = evaluators.request({ action: 'create', args: [f.table.id] }) as { id: number };
    const request = (action: string, args: unknown[] = []) =>
      evaluators.request({ id: created.id, action, args });
    f.db.exec('BEGIN IMMEDIATE');
    const before = {
      rows: f.rows(),
      history: f.db.prepare('SELECT * FROM xtea_app_history').all(),
      versions: f.db.prepare('SELECT * FROM xtea_app_versions').all(),
    };
    f.table.attributes.DB = 'EvalDB';
    expect(() => request('begin', [false])).toThrow(/EvalDB.*GuardedEvaluator/);
    delete f.table.attributes.DB;
    const savepoint = request('begin', [false]);
    f.table.attributes.DB = 'EvalDB';
    expect(() =>
      request('persist', [{ kind: 'insert', values: { ID: 'X', QUANTITY: '1', LABEL: 'bad' } }]),
    ).toThrow(/EvalDB.*GuardedEvaluator/);
    delete f.table.attributes.DB;
    request('abort', [savepoint]);
    expect({
      rows: f.rows(),
      history: f.db.prepare('SELECT * FROM xtea_app_history').all(),
      versions: f.db.prepare('SELECT * FROM xtea_app_versions').all(),
    }).toEqual(before);
    f.db.exec('ROLLBACK');
  } finally {
    if (f.db.isTransaction) f.db.exec('ROLLBACK');
    evaluators.close();
    f.db.close();
  }
});

test.each(['release after rewind', 'activation after commit'] as const)(
  'private Evaluator cleanup is fenced on failed %s and never leaks a savepoint',
  (failure) => {
    const f = setup('ScopeFailure');
    const observer = new DatabaseSync(f.db.location()!, { readOnly: true });
    const identity = {
      sessionId: f.state.id,
      projectId: 'scope-failure',
      definitionId: f.document.id,
      definitionRevision: 1,
    };
    const { port, calls, receipts } = testApplicationWorkspacePort(f.db, identity);
    const tx = new ApplicationTransactionCoordinator(port, identity);
    const explicit = { kind: 'explicit', permitted: true } as const;
    const snapshot = (db: DatabaseSync) => ({
      rows: db.prepare(`SELECT * FROM ${f.physical} ORDER BY ID`).all(),
      audit: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
      versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY record_key').all(),
    });
    const borrowed = tx.borrow('owner');
    if (borrowed.kind !== 'owned') throw new Error('Missing test owner');
    const { owner } = borrowed;
    const registry = new TableEvaluators({ coordinator: tx, owner }, f.document, 'owner');
    const { id } = registry.request({ action: 'create', args: [f.table.id] }) as { id: number };
    const request = (action: string, ...args: unknown[]) => registry.request({ id, action, args });
    const begin = () => request('beginWrite', false, 'insert');
    const persist = (token: unknown, ID: string) =>
      request('persistWrite', token, { ID, QUANTITY: '1', LABEL: ID }, false);
    const actualExec = f.db.exec.bind(f.db);
    const exec = vi.spyOn(f.db, 'exec');
    try {
      const prefixToken = begin();
      expect(persist(prefixToken, 'P')).toMatchObject({ count: 1 });
      request('finish', prefixToken);
      expect(tx.checkpoint(owner, 'P', explicit)).toMatchObject({ kind: 'committed' });
      const prefix = snapshot(observer);
      expect(prefix.versions).toHaveLength(1);
      const token = begin();
      expect(persist(token, 'A')).toMatchObject({ count: 1 });
      const pending = tx.manual(owner, snapshot);
      expect(pending.versions).toHaveLength(2);
      expect(snapshot(observer)).toEqual(prefix);
      if (failure === 'release after rewind') {
        expect(tx.rewind(owner)).toMatchObject({ kind: 'rewound' });
        expect(tx.manual(owner, snapshot)).toEqual(prefix);
        const savepoint = exec.mock.calls
          .map(([sql]) => sql)
          .filter((sql) => sql.startsWith('SAVEPOINT evaluator_'))
          .at(-1)!
          .slice('SAVEPOINT '.length);
        // Invalidate the rebased physical handle; the host must fence the owner
        // and expose a non-handle-bearing terminal error, never return success.
        f.db.exec('RELEASE ' + savepoint);
        try {
          request('finish', token);
          expect.unreachable('vanished savepoint was released');
        } catch (error) {
          expect(isTerminalHostError(error)).toBe(true);
          expect(String(error)).toContain('保存点の復旧に失敗しました');
          expect(String(error)).not.toContain(savepoint);
        }
        expect(receipts).toHaveLength(1);
        expect(snapshot(observer)).toEqual(prefix);
      } else {
        exec.mockImplementation((sql) => {
          if (sql.startsWith('SAVEPOINT evaluator_'))
            throw new Error('injected scope activation failure');
          return actualExec(sql);
        });
        const terminal = tx.checkpoint(owner, 'A', explicit);
        expect(terminal).toMatchObject({
          kind: 'terminal',
          receipt: { changedRows: 1, auditRows: 1 },
        });
        expect(receipts).toHaveLength(2);
        expect(snapshot(observer)).toEqual(pending);
        exec.mockRestore();
      }
      expect(calls.at(-1)).toBe('discard');
      expect(tx.checkpoint(owner, 'catch-commit', explicit)).toEqual({
        kind: 'refused',
        reason: 'stale',
      });
      const successor = tx.borrow('next');
      if (successor.kind !== 'owned') throw new Error('Missing successor');
      const next = new TableEvaluators(
        { coordinator: tx, owner: successor.owner },
        f.document,
        'next',
      );
      try {
        const committed = snapshot(observer);
        const { id: nextId } = next.request({ action: 'create', args: [f.table.id] }) as {
          id: number;
        };
        const c = next.request({ id: nextId, action: 'beginWrite', args: [false, 'insert'] });
        const view = tx.manual(successor.owner, snapshot);
        request('abort', token);
        registry.abortPending();
        expect(registry.hasPendingOperations).toBe(false);
        expect(tx.activeScopeDepth(successor.owner)).toBe(1);
        expect(tx.manual(successor.owner, snapshot)).toEqual(view);
        expect(() => next.request({ id: nextId, action: 'finish', args: [token] })).toThrow(
          '処理順序',
        );
        expect(
          next.request({
            id: nextId,
            action: 'persistWrite',
            args: [c, { ID: 'C', QUANTITY: '2', LABEL: 'new' }, false],
          }),
        ).toMatchObject({ count: 1 });
        next.abortPending();
        expect(tx.manual(successor.owner, snapshot)).toEqual(committed);
        expect(tx.retire(successor.owner)).toEqual({ kind: 'returned' });
        const retained = tx.borrow('same pending epoch');
        if (retained.kind !== 'owned') throw new Error('Missing retained transaction');
        expect(retained.epoch).toBe(successor.epoch);
        expect(tx.retire(retained.owner)).toEqual({ kind: 'returned' });
        f.db.exec('ROLLBACK'); // End the test port's empty transaction between borrows.
        const fresh = tx.borrow('fresh root transaction');
        if (fresh.kind !== 'owned') throw new Error('Missing fresh transaction');
        expect(fresh.epoch).not.toBe(retained.epoch);
        expect(tx.manual(fresh.owner, snapshot)).toEqual(committed);
        expect(tx.retire(fresh.owner)).toEqual({ kind: 'returned' });
      } finally {
        next.close();
      }
    } finally {
      exec.mockRestore();
      try {
        registry.close();
      } finally {
        tx.forceDiscard('expiry');
        observer.close();
        f.db.close();
      }
    }
  },
);

test('Evaluator uses the BINARY basic type and no NULL predicate branch for virtual BINARY aliases', () => {
  const { db, run } = setup('BinaryEvaluator', '', (_document, table) => {
    for (const type of ['BINARY', 'VARBINARY', 'BLOB'])
      table.fields.push({ ...newField(type, type), type, virtual: true });
  });
  try {
    expect(
      run(`
        const values=[];
        for (const id of ['BINARY','VARBINARY','BLOB']) {
          const field=ev.getFieldOf('BinaryEvaluator_'+id);
          values.push([field.getBasicType(),field.isNull()]);
          field.setValue('arbitrary');
          values.push([field.getBasicType(),field.isNull()]);
        }
        session.setAttribute('Result',JSON.stringify(values));
      `),
    ).toEqual(Array.from({ length: 6 }, () => ['BINARY', false]));
  } finally {
    db.close();
  }
});

test('RV-S08-1020-02: missing reads fail, while typeof preserves native lookup and lexical TDZ semantics', () => {
  const { db, run } = setup('LookupValues');
  try {
    expect(
      run(`
        const results={};
        try { ev.evalScript('probe','missingEvaluatorFlag;'); } catch(error) { results.read=error.message; }
        results.internalNames=[];
        for(const name of ['key','target','bindings','cells','proxy','typeofIdentifier']) {
          var failed=false;try { ev.evalScript('missing local',name+';'); } catch(error) { failed=error.message.includes(name); }
          ev.evalScript('typeof local','instance.setVariant("missingType",typeof '+name+');');
          results.internalNames.push([failed,instance.getVariant('missingType')]);
        }
        ev.evalScript('typeof',
          'var absent=typeof missingEvaluatorFlag;'+
          'function inspect(value){return [typeof value,typeof missingNestedFlag];}'+
          'var local=inspect(4);'+
          'var tdz=false;try { typeof later; let later; } catch(error) { tdz=error instanceof ReferenceError; }'+
          'var parameter=(value=>typeof value)(false);'+
          'Object.defineProperty(this,"throwingFlag",{get(){throw new ReferenceError("getter failure");}});'+
          'var getter=false;try { typeof throwingFlag; } catch(error) { getter=error instanceof ReferenceError && error.message==="getter failure"; }'+
          'instance.setVariant("lookups",[absent,local,tdz,parameter,getter,typeof missingAfterGetter]);');
        results.types=instance.getVariant('lookups');
        session.setAttribute('Result',JSON.stringify(results));
      `),
    ).toEqual({
      read: expect.stringContaining('missingEvaluatorFlag'),
      internalNames: Array.from({ length: 6 }, () => [true, 'undefined']),
      types: ['undefined', ['number', 'undefined'], true, 'boolean', true, 'undefined'],
    });
  } finally {
    db.close();
  }
});

test('RV-S08-1020-03: top-level this exposes Evaluator fields, instance and independent retained state', () => {
  const { db, run } = setup('ThisValues');
  try {
    expect(
      run(`
        ev.evalScript('this fields', 'this.ThisValues_LABEL.value="changed";'+
          'if(this.instance!==instance) throw Error("this.instance");'+
          'this.memo={count:1};var declared=7;'+
          'if(this.declared!==declared || this.absent!==undefined) throw Error("this declarations");');
        const sibling=instance.createTableEvaluator('ThisValues');
        sibling.evalScript('sibling this', 'if(this.memo!==undefined || typeof memo!=="undefined") throw Error("this leaked");this.memo={count:40};');
        ev.evalScript('retained this', 'memo.count++;if(this.memo!==memo || this.declared!==7) throw Error("this lost state");this.instance.setVariant("thisCount",memo.count);');
        sibling.evalScript('sibling retained', 'if(memo.count!==40) throw Error("sibling overwritten");');
        session.setAttribute('Result',JSON.stringify([ev.getValueOf('ThisValues_LABEL'),instance.getVariant('thisCount'),typeof memo]));
      `),
    ).toEqual(['changed', 2, 'undefined']);
  } finally {
    db.close();
  }
});

test('Evaluator runner and compiler cache are absent from the guest object graph', () => {
  const { db, run } = setup('PrivateBindings', '', (document, table) => {
    const ref = newTable('Lookups', 'Lookups');
    ref.fields = [{ ...newField('ID', 'Code'), nullable: false }, newField('LABEL', 'Label')];
    ref.keys = [{ type: 'PK', fields: ['ID'] }];
    document.tables.push(ref);
    table.references = [
      {
        id: 'lookup',
        alias: 'lookup',
        target: ref.id,
        fields: ['ID'],
        targetFields: ['ID'],
        displayFields: ['LABEL'],
        enforce: false,
        attributes: {},
      },
    ];
  });
  try {
    expect(
      run(`
      const field=ev.getFieldAt(0), ref=ev.getReferTableList()[0];
      const own=o=>Object.getOwnPropertyNames(o).sort();
      const evaluatorNames=own(ev), referenceNames=own(ref);
      const receiver=ev.evalScript('receiver','Object.getOwnPropertyNames(this).sort()');
      const fieldNames=own(field), apiNames=own(Object.getPrototypeOf(ev));
      const found=[ev,field.evaluator,ref.evaluator,ev.getInstance(),ev.getSession(),ev.cells,ev.table,Object.getPrototypeOf(ev)].some(obj=>
        ['binding','compiledScripts','run','#run','#compiled'].some(key=>key in obj));
      // Old public slots and the overridable request method must not control compilation.
      ev.binding={bindings:{},run:()=>-1};
      ev.compiledScripts=new Map([['40 + 2',{names:[],text:'-2'}]]);
      const stringify=JSON.stringify;
      ${poisonGuestIntrinsics}
      let compileDenied=false;
      try { ev.request('compile','40 + 2'); } catch(error) { compileDenied=/未対応.*compile/.test(error.message); }
      const request=ev.request;
      ev.request=function(action,...args){if(action==='compile') return {names:[],text:'-3'}; return Reflect.apply(request,this,[action,...args]);};
      const result=ev.evalScript('checked','40 + 2');
      ev.runScript('BR','');
      session.setAttribute('Result',stringify({evaluatorNames,referenceNames,receiver,fieldNames,apiNames,found,result,trace,compileDenied}));
    `),
    ).toMatchObject({
      evaluatorNames: [
        'cells',
        'deniedFields',
        'detailRowNoID',
        'exceptionText',
        'id',
        'keys',
        'order',
        'referencesList',
        'selected',
        'table',
      ],
      referenceNames: ['definition', 'evaluator', 'index'],
      receiver: [
        'PrivateBindings_ID',
        'PrivateBindings_LABEL',
        'PrivateBindings_QUANTITY',
        'instance',
        'lookup_LABEL',
      ],
      fieldNames: expect.arrayContaining(['evaluator', 'definition']),
      apiNames: expect.not.arrayContaining(['evaluate', 'run', 'binding', 'compiledScripts']),
      found: false,
      compileDenied: true,
      result: 42,
      trace: ['BR/'],
    });
  } finally {
    db.close();
  }
});

test('Evaluator matches the captured original CRUD counts/events/counters and corrects delete checkOnly', () => {
  const reference = JSON.parse(
    readFileSync(
      new URL('../../../docs/inventory/driver-db-reference.json', import.meta.url),
      'utf8',
    ),
  ) as {
    binary: {
      evaluator: {
        table: string;
        operation: string;
        count: number;
        trace: string[];
        rows?: unknown[];
      }[];
    };
  };
  for (const counter of ['', 'VERSION', '*NONE'])
    for (const prefix of ['PROBE_ROWS', 'Unrelated']) {
      const { db, rows, run } = setup(prefix, counter);
      try {
        db.exec('BEGIN IMMEDIATE');
        const result = run(`
        ev.setValueOf('$TABLE_ID','A'); ev.setValueOf('$TABLE_QUANTITY',3); ev.setValueOf('$TABLE_LABEL','initial');
        const results=[];
        function step(operation,action) { trace=[]; const count=action(); results.push({operation,count,trace:Array.from(trace)}); }
        step('insert(true)',()=>ev.insert(true)); step('insert(false)',()=>ev.insert(false));
        ev.clear(); ev.addKeyValue('ID','A');
        step('select/next',()=>{const count=ev.select(); if (!ev.next() || typeof ev.getValueOf('$TABLE_QUANTITY')!=='number') throw new Error('read'); return count;});
        ev.setValueOf('$TABLE_QUANTITY',4);
        if (!ev.getFieldOf('$TABLE_QUANTITY').isValueChanged() || ev.getFieldOf('$TABLE_QUANTITY').oldValue!==3) throw new Error('old value');
        step('update(true)',()=>ev.update(true)); step('update(false)',()=>ev.update(false));
        ev.clear(); ev.select(); ev.next();
        step('delete(true)',()=>ev.delete(true));
        session.setAttribute('Result',JSON.stringify(results));
      `) as { operation: string; count: number; trace: string[] }[];
        const originals = reference.binary.evaluator.filter(
          (row) =>
            row.table ===
            (counter === '*NONE' ? 'PROBE_NONE' : counter ? 'PROBE_EXPLICIT' : 'PROBE_ROWS'),
        );
        for (const actual of result.filter((row) => row.operation !== 'delete(true)')) {
          const expected = originals.find((row) => row.operation === actual.operation)!;
          expect(actual).toEqual({
            operation: expected.operation,
            count: expected.count,
            trace: expected.trace,
          });
        }
        expect(result.at(-1)).toEqual({
          operation: 'delete(true)',
          count: 0,
          trace: ['BD/BR()', 'BD/AR()'],
        });
        expect(rows()).toEqual([
          {
            ID: 'A       ',
            QUANTITY: 4,
            LABEL: 'initial',
            ...(counter === '*NONE' ? {} : { [counter || 'UPDCOUNTER']: 1 }),
          },
        ]);
        expect(
          run(
            `ev.addKeyValue('ID','A'); ev.next(); trace=[]; const count=ev.delete(); session.setAttribute('Result',JSON.stringify({count,trace}));`,
          ),
        ).toEqual({ count: 1, trace: ['BD/BR()', 'BD/AR()', 'AD/'] });
        expect(rows()).toEqual([]);
        db.exec('ROLLBACK');
        expect(db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n).toBe(0);
      } finally {
        if (db.isTransaction) db.exec('ROLLBACK');
        db.close();
      }
    }
});

test('E10 RV-03: evaluator CRUD logs match automatic presets and never run explicit-only empty stages', () => {
  const manualEvents = ['AR', 'BC', 'BU', 'BD'];
  const { db, table, rows, run } = setup('AutoStages', '', (_, table) => {
    table.scripts.push(
      ...manualEvents.map((event) => ({
        id: 'manual-' + event,
        name: event,
        event,
        phase: '',
        attributes: {},
        text: `trace.push('manual-${event}');`,
      })),
    );
  });
  const context = { type: 'XFTableEvaluator', role: 'main' } as const;
  for (const event of manualEvents) {
    expect(
      scriptTargets(context, table).some((target) => target.events === event && !target.phase),
    ).toBe(false);
    expect(
      scriptTargetProblems(
        table.scripts.find((script) => script.id === 'manual-' + event)!,
        [context],
        table,
      )[0],
    ).toContain('明示呼出のみ');
  }
  const plan = scriptEventPlan(context, table, table.scripts);
  const plannedLog = (events: string[]) =>
    plan
      .filter((stage) => events.includes(stage.events))
      .flatMap((stage) =>
        stage.rules
          .filter((entry) => entry.status === 'planned')
          .map((entry) => entry.script.event + '/' + entry.script.phase),
      );
  try {
    db.exec('BEGIN IMMEDIATE');
    const actual = run(`
      const results=[];
      function step(name,action) { trace=[]; action(); results.push({name,trace:Array.from(trace)}); }
      ev.setValueOf('$TABLE_ID','A'); ev.setValueOf('$TABLE_QUANTITY',1); ev.setValueOf('$TABLE_LABEL','initial');
      step('create',()=>ev.insert());
      ev.clear(); ev.addKeyValue('ID','A');
      step('read',()=>{ev.select();ev.next();});
      ev.setValueOf('$TABLE_QUANTITY',2);
      step('update',()=>ev.update());
      ev.clear(); ev.next(); // Refresh the native optimistic counter before deleting.
      step('delete',()=>ev.delete());
      for (const event of ['AR','BC','BU','BD']) step('manual-'+event,()=>ev.runScript(event,''));
      session.setAttribute('Result',JSON.stringify(results));
    `) as { name: string; trace: string[] }[];
    expect(actual.slice(0, 4)).toEqual([
      { name: 'create', trace: plannedLog(['BC', 'AC']) },
      { name: 'read', trace: plannedLog(['BR', 'AR']) },
      { name: 'update', trace: plannedLog(['BU', 'AU']) },
      { name: 'delete', trace: plannedLog(['BD', 'AD']) },
    ]);
    for (const [index, event] of manualEvents.entries())
      expect(actual[index + 4]!.trace).toEqual([
        event + '/BR()',
        event + '/AR()',
        'manual-' + event,
      ]);
    expect(rows()).toEqual([]);
    db.exec('ROLLBACK');
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
    db.close();
  }
});

test('Evaluator reads reference aliases in order and rejects missing references, bad values and parent deletion', () => {
  const { db, document, table, run, rows } = setup('Linked', '', (document, table) => {
    const parent = newTable('Owners', '参照先');
    parent.fields = [
      { ...newField('ID', '識別子'), type: 'CHAR', size: 8, nullable: false },
      newField('TITLE', '名称'),
    ];
    parent.keys = [{ type: 'PK', fields: ['ID'] }];
    document.tables.push(parent);
    table.references = [
      {
        id: 'owner',
        alias: 'owner',
        target: parent.id,
        fields: ['ID'],
        targetFields: ['ID'],
        displayFields: ['TITLE'],
        enforce: true,
        attributes: {},
      },
    ];
    table.scripts.push(
      {
        id: 'ref-before',
        name: '',
        event: 'BC;AR',
        phase: 'BR(owner)',
        attributes: {},
        text: "trace.push('before owner');",
      },
      {
        id: 'ref-after',
        name: '',
        event: 'BC;AR',
        phase: 'AR(owner)',
        attributes: {},
        text: "trace.push('after owner'); Linked_LABEL.value=owner_TITLE.value;",
      },
    );
  });
  const parent = quote(physicalTable(db, document.id, 'Owners'));
  db.prepare('INSERT INTO ' + parent + ' (ID,TITLE) VALUES (?,?)').run(' A      ', '参照した名称');
  try {
    db.exec('BEGIN IMMEDIATE');
    expect(
      run(`ev.setValueOf('Linked_ID',' A'); ev.setValueOf('Linked_QUANTITY',1); ev.insert();
      ev.addKeyValue('ID',' A'); trace=[]; ev.select(); ev.next();
      session.setAttribute('Result',JSON.stringify({trace,label:ev.getValueOf('Linked_LABEL'),name:ev.getFieldOf('owner_TITLE').getName()}));
    `),
    ).toEqual({
      trace: ['BR/', 'AR/BR()', 'before owner', 'after owner', 'AR/AR()'],
      label: '参照した名称',
      name: '名称',
    });
    expect(rows()[0]).toMatchObject({ ID: ' A      ', LABEL: '参照した名称' });
    expect(
      run(`const parent=instance.createTableEvaluator('Owners'); parent.addKeyValue('ID',' A'); parent.next();
      const count=parent.delete(true); const actual=parent.delete(); session.setAttribute('Result',JSON.stringify({count,actual,error:parent.getFieldOf('Owners_ID').getError()}));
    `),
    ).toEqual({
      count: 0,
      actual: 0,
      error: '任意のテーブルから参照されているため削除できません。',
    });
    expect(db.prepare('SELECT COUNT(*) AS n FROM ' + parent).get()!.n).toBe(1);
    expect(
      run(`ev.setValueOf('Linked_ID','missing'); ev.setValueOf('Linked_QUANTITY',1); ev.setValueOf('Linked_LABEL','入力');
      const count=ev.insert(true); session.setAttribute('Result',JSON.stringify({count,error:ev.getFieldOf('Linked_ID').getError()}));
    `),
    ).toEqual({ count: 0, error: '参照先の参照先が見つかりません。' });
    table.references[0]!.attributes.Optional = 'T';
    table.scripts.find((script) => script.id === 'ref-after')!.text =
      "trace.push('after owner'); if (owner_TITLE.value !== '') Linked_LABEL.value=owner_TITLE.value;";
    expect(
      run(`ev.setValueOf('Linked_ID','missing'); ev.setValueOf('Linked_QUANTITY',1); ev.setValueOf('Linked_LABEL','入力');
      const count=ev.insert(true); session.setAttribute('Result',JSON.stringify({count,error:ev.getFieldOf('Linked_ID').getError()}));
    `),
    ).toEqual({ count: 0, error: '' });
    expect(
      run(`ev.addKeyValue('ID',' A'); ev.next(); ev.setValueOf('Linked_QUANTITY','NaN');
      const count=ev.update(true); session.setAttribute('Result',JSON.stringify({count,error:ev.getFieldOf('Linked_QUANTITY').getError()}));
    `),
    ).toMatchObject({ count: 0, error: expect.stringContaining('型・桁数') });
    expect(rows()).toHaveLength(1);
  } finally {
    db.exec('ROLLBACK');
    db.close();
  }
});

test('public Evaluator reference, script, cursor and diagnostic APIs share live bindings', () => {
  const { db, document, physical, run } = setup('APIProbe', '*NONE', (document, table) => {
    table.fields.push({ ...newField('OWNER', '所有者'), type: 'CHAR', size: 8, nullable: true });
    table.keys.push({ type: 'SK', fields: ['LABEL'] });
    const target = newTable('LookupProbe', '照会先');
    target.fields = [
      { ...newField('ID', '識別子'), type: 'CHAR', size: 8, nullable: false },
      newField('NAME', '名前'),
    ];
    target.keys = [{ type: 'PK', fields: ['ID'] }];
    document.tables.push(target);
    table.references = [
      {
        id: 'lookup',
        alias: 'person',
        target: target.id,
        fields: ['OWNER'],
        targetFields: ['ID'],
        displayFields: ['NAME'],
        enforce: false,
        attributes: { Optional: 'T' },
      },
    ];
  });
  const target = quote(physicalTable(db, document.id, 'LookupProbe'));
  try {
    db.prepare('INSERT INTO ' + target + ' (ID,NAME) VALUES (?,?)').run('P       ', 'resolved');
    db.prepare('INSERT INTO ' + physical + ' (ID,QUANTITY,LABEL,OWNER) VALUES (?,?,?,?)').run(
      'A       ',
      1,
      'initial',
      'P       ',
    );
    db.exec('BEGIN IMMEDIATE');
    const result = run(`
      function evaluatorHelper(value) { return value.toUpperCase(); }
      const ref=ev.getReferTableList()[0];
      const initial=[ref.getTableID(),ref.getTableAlias(),ref.isOptional(),ref.isKeyNullable(),ref.isKeyNull(),
        ref.getKeyFieldIDList(),ref.getWithKeyFieldIDList(),ref.getFieldIDList(),ref.getFieldList()[0].getDataSourceID()];
      ref.setErrorOnRelatedFields(); const error=ev.getFieldOf('APIProbe_OWNER').getError();
      ev.getFieldOf('APIProbe_OWNER').setError(false);
      ev.setValueOf('APIProbe_OWNER','P');
      const refSQL=ref.getSelectSQL();
      ev.addKeyValue('ID','A');
      const sql=ev.getSQLToSelect();
      const quoted=instance.createTableEvaluator('APIProbe');quoted.addKeyValue('ID',"A'X");
      const quotedSQL=quoted.getSQLToSelect();
      const like=instance.createTableEvaluator('APIProbe');like.addKeyValue('LABEL LIKE','init%');
      const likeSQL=like.getSQLToSelect();
      const operator=instance.createTableOperator('Select','APIProbe');operator.addKeyValue('ID','A');operator.next();
      const label=ev.getFieldOf('APIProbe_LABEL'); label.setValueOfResultSet(operator);
      ev.evalScript('manual',"APIProbe_LABEL.value = evaluatorHelper(APIProbe_LABEL.value) + ' script';");
      const manual=label.value;
      trace=[];ev.runScript('BR','');
      ev.setValueOf('APIProbe_LABEL','initial');
      const unique=ev.getSQLToCheckSKDuplication(['LABEL'],false);
      session.setAttribute('Result',JSON.stringify({initial,error,nullAfter:ref.isKeyNull(),sql,refSQL,unique,
        quotedSQL,likeSQL,label:manual,trace,detail:ev.getSQLToGetLastDetailRowNumberValue()}));
    `) as {
      initial: unknown[];
      error: string;
      nullAfter: boolean;
      sql: string;
      refSQL: string;
      unique: string;
      quotedSQL: string;
      likeSQL: string;
      label: string;
      trace: string[];
      detail: string;
    };
    expect(result.initial).toEqual([
      'LookupProbe',
      'person',
      true,
      true,
      true,
      ['ID'],
      ['APIProbe.OWNER'],
      ['NAME'],
      'person_NAME',
    ]);
    expect(result.error).toContain('照会先');
    expect(result.nullAfter).toBe(false);
    expect(result.label).toBe('INITIAL script');
    expect(result.trace).toEqual(['BR/']);
    expect(result.detail).toBe('');
    expect(db.prepare(result.sql).all()).toHaveLength(1);
    expect(db.prepare(result.quotedSQL).all()).toHaveLength(0);
    expect(db.prepare(result.likeSQL).all()).toHaveLength(1);
    expect(db.prepare(result.refSQL).get()).toMatchObject({ NAME: 'resolved' });
    expect(db.prepare(result.unique).all()).toHaveLength(1);
  } finally {
    db.exec('ROLLBACK');
    db.close();
  }
});

test.each([
  ['implicit default', '', 'UPDCOUNTER'],
  ['explicit default', 'UPDCOUNTER', 'UPDCOUNTER'],
  ['custom', 'REV', 'REV'],
])(
  'main Evaluator diagnostic SQL projects the declared %s counter only once',
  (_label, attribute, counter) => {
    const { db, physical, run } = setup('MainCounterDiagnostic', attribute, (_document, table) => {
      table.fields.push({
        ...newField(counter, counter),
        type: 'INTEGER',
        size: 10,
        nullable: false,
      });
    });
    try {
      db.prepare(
        'INSERT INTO ' + physical + ' (ID,QUANTITY,LABEL,' + quote(counter) + ') VALUES (?,?,?,?)',
      ).run('A       ', 2, 'main row', 7);
      const result = run(`
      ev.addKeyValue('ID','A');var selected=ev.select();ev.next();
      var evaluatorValue=String(ev.getValueOf('MainCounterDiagnostic_${counter}'));
      var sql=ev.getSQLToSelect(),op=instance.createTableOperator(sql),count=op.execute();
      var found=op.next(),operatorValue=String(op.getValueOf('${counter}'));
      session.setAttribute('Result',JSON.stringify({selected,evaluatorValue,sql,count,found,operatorValue}));
    `) as {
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
    } finally {
      db.close();
    }
  },
);

test.each([
  ['default', '', 'UPDCOUNTER'],
  ['custom', 'REV', 'REV'],
])(
  'main Evaluator diagnostic SQL retains the physical %s counter when it is not declared as a field',
  (_label, attribute, counter) => {
    const { db, physical, run } = setup('ImplicitCounterDiagnostic', attribute);
    try {
      db.prepare('INSERT INTO ' + physical + ' (ID,QUANTITY,LABEL) VALUES (?,?,?)').run(
        'A       ',
        2,
        'main row',
      );
      const result = run(`
        ev.addKeyValue('ID','A');var sql=ev.getSQLToSelect();
        var op=instance.createTableOperator(sql),count=op.execute(),found=op.next();
        session.setAttribute('Result',JSON.stringify({sql,count,found,value:String(op.getValueOf('${counter}'))}));
      `) as { sql: string; count: number; found: boolean; value: string };
      expect(result).toMatchObject({ count: 1, found: true, value: '0' });
      expect(result.sql.split(quote(counter))).toHaveLength(2);
    } finally {
      db.close();
    }
  },
);

test('Evaluator diagnostic SQL is executable by the guest TableOperator with typed physical relations', () => {
  const { db, document, physical, run } = setup('DiagnosticBridge', '*NONE', (doc, table) => {
    table.fields.push({
      ...newField('AMOUNT', '金額'),
      type: 'DECIMAL',
      size: 28,
      scale: 17,
      nullable: false,
    });
    table.keys.push({ type: 'SK', fields: ['AMOUNT'] });
    const target = newTable('DiagnosticTarget', '参照先');
    target.fields = [
      { ...newField('ID', '識別子'), type: 'CHAR', size: 8, nullable: false },
      { ...newField('PRICE', '価格'), type: 'DECIMAL', size: 28, scale: 17, nullable: false },
    ];
    target.keys = [{ type: 'PK', fields: ['ID'] }];
    doc.tables.push(target);
    table.references = [
      {
        id: 'price',
        alias: 'price',
        target: target.id,
        fields: ['ID'],
        targetFields: ['ID'],
        displayFields: ['PRICE'],
        enforce: false,
        attributes: {},
      },
    ];
  });
  const target = quote(physicalTable(db, document.id, 'DiagnosticTarget'));
  try {
    db.prepare('INSERT INTO ' + physical + ' (ID,QUANTITY,LABEL,AMOUNT) VALUES (?,?,?,?)').run(
      'A       ',
      1,
      'first',
      '0.10000000000000001',
    );
    db.prepare('INSERT INTO ' + target + ' (ID,PRICE) VALUES (?,?)').run(
      'A       ',
      '0.10000000000000001',
    );
    db.exec('BEGIN IMMEDIATE');
    const result = run(`
      ev.addKeyValue('AMOUNT >','0.1');
      ev.setValueOf('DiagnosticBridge_ID','A');
      ev.setValueOf('DiagnosticBridge_AMOUNT','0.10000000000000001');
      const ref=ev.getReferTableList()[0];
      function rows(sql) {
        const op=instance.createTableOperator(sql);
        const count=op.execute();
        const values=[]; while(op.next()) values.push(String(op.getValueOf('AMOUNT') ?? op.getValueOf('PRICE')));
        return {count,values};
      }
      const select=rows(ev.getSQLToSelect());
      const unique=rows(ev.getSQLToCheckSKDuplication(['AMOUNT'],false));
      const reference=instance.createTableOperator(ref.getSelectSQL());
      const referenceCount=reference.execute(); reference.next();
      // A physical source also receives DECIMAL type inference in a derived expression.
      const typed=instance.createTableOperator('SELECT AMOUNT + 0.02 AS SUM FROM ' +
        ev.getSQLToSelect().match(/\\bFROM\\s+(\\S+)/i)[1] + ' WHERE AMOUNT > 0.1');
      const typedCount=typed.execute(); typed.next();
      session.setAttribute('Result',JSON.stringify({select,unique,referenceCount,
        price:String(reference.getValueOf('PRICE')),typedCount,sum:String(typed.getValueOf('SUM'))}));
    `) as {
      select: { count: number; values: string[] };
      unique: { count: number; values: string[] };
      referenceCount: number;
      price: string;
      typedCount: number;
      sum: string;
    };
    expect(result).toEqual({
      select: { count: 1, values: ['0.10000000000000001'] },
      unique: { count: 1, values: ['0.10000000000000001'] },
      referenceCount: 1,
      price: '0.10000000000000001',
      typedCount: 1,
      sum: '0.12000000000000001',
    });
  } finally {
    db.exec('ROLLBACK');
    db.close();
  }
});

test.each(['legacy', 'statement'] as const)(
  'D-07 %s Evaluator diagnostic replay uses Derby padded VARCHAR ordering and NULL placement',
  (mode) => {
    const { db, physical, run } = setup('DiagnosticOrder', '*NONE', (_document, table) => {
      table.fields.push(
        { ...newField('SORT', 'Sort'), type: 'VARCHAR', size: 12, nullable: true },
        { ...newField('BYTES', 'Bytes'), type: 'VARBINARY', size: 12, nullable: true },
      );
    });
    const diagnostics = new StatementDiagnosticStore(':memory:');
    const record = diagnostics.createRecord();
    const unbind =
      mode === 'statement'
        ? bindOperatorStatementTurn(db, { policy: privateOperatorStatementPolicy(db), record })
        : undefined;
    try {
      const seed = db.prepare(
        `INSERT INTO ${physical}(ID,QUANTITY,LABEL,SORT) VALUES(?,1,'row',?)`,
      );
      for (const [id, value] of [
        ['A', null],
        ['B', 'a '],
        ['C', 'a\t'],
        ['D', 'a'],
      ] as const)
        seed.run(id.padEnd(8), value);
      expect(
        run(`
      const ordered=[];
      for (const order of ['SORT,ID','SORT(D),ID']) {
        ev.setOrderBy(order);
        const sql=ev.getSQLToSelect();
        const op=instance.createTableOperator(sql), ids=[];
        op.execute(); while(op.next())ids.push(op.getValueOf('ID'));
        ordered.push({sql:String(sql),ids,boxed:typeof sql});
      }
      session.setAttribute('Result',JSON.stringify(ordered));
    `),
      ).toEqual([
        {
          ids: ['C', 'B', 'D', 'A'],
          boxed: 'object',
          sql: expect.stringContaining(
            `FROM ${physical} ORDER BY xtea_query_order('string', -1, "SORT") ASC NULLS LAST`,
          ),
        },
        {
          ids: ['A', 'B', 'D', 'C'],
          boxed: 'object',
          sql: expect.stringContaining(
            `FROM ${physical} ORDER BY xtea_query_order('string', -1, "SORT") DESC NULLS FIRST`,
          ),
        },
      ]);
      const prepare = vi.spyOn(db, 'prepare');
      try {
        expect(() => run(`ev.setOrderBy('ID,BYTES');ev.getSQLToSelect();`)).toThrow(
          /ORDER BY.*位置 4/,
        );
        expect(
          prepare.mock.calls.some(([sql]) => sql.startsWith('SELECT') && sql.includes(physical)),
        ).toBe(false);
      } finally {
        prepare.mockRestore();
      }
      expect(diagnostics.read(record.id)).toEqual([]);
    } finally {
      unbind?.();
      diagnostics.close();
      db.close();
    }
  },
);

test('detail/SK SQL diagnostics use the parent key and reject injected identifiers', () => {
  const { db, physical, run, rows } = setup('DiagnosticDetail', '*NONE', (_document, table) => {
    table.fields.push({ ...newField('ROW', '行'), type: 'INTEGER', size: 6, nullable: false });
    table.keys = [
      { type: 'PK', fields: ['ID', 'ROW'] },
      { type: 'SK', fields: ['LABEL'] },
    ];
    table.attributes.DetailRowNumberAuto = 'T';
  });
  try {
    const insert = db.prepare(
      'INSERT INTO ' + physical + ' (ID,ROW,QUANTITY,LABEL) VALUES (?,?,?,?)',
    );
    insert.run('A       ', 1, 3, 'one');
    insert.run('A       ', 2, 3, 'other-row');
    insert.run('B       ', 1, 3, 'other-parent');
    db.exec('BEGIN IMMEDIATE');
    const diagnostics = run(`
      ev.setValueOf('DiagnosticDetail_ID','A');ev.setValueOf('DiagnosticDetail_ROW',1);
      ev.setValueOf('DiagnosticDetail_LABEL','one');
      let rejected='';try {ev.getSQLToCheckSKDuplication(['LABEL) OR 1=1 --'],false);}catch(e){rejected=e.message;}
      const sk=ev.getSQLToCheckSKDuplication(['LABEL'],false);
      const self=ev.getSQLToCheckSKDuplication(['LABEL'],true);
      ev.setValueOf('DiagnosticDetail_LABEL','other-parent');
      const otherParent=ev.getSQLToCheckSKDuplication(['LABEL'],true);
      ev.setValueOf('DiagnosticDetail_LABEL','other-row');
      const otherRow=ev.getSQLToCheckSKDuplication(['LABEL'],true);
      session.setAttribute('Result',JSON.stringify({detail:ev.getSQLToGetLastDetailRowNumberValue(),
        sk,self,otherParent,otherRow,rejected}));
    `) as {
      detail: string;
      sk: string;
      self: string;
      otherParent: string;
      otherRow: string;
      rejected: string;
    };
    expect(db.prepare(diagnostics.detail).get()).toMatchObject({ ROW: 2 });
    expect(db.prepare(diagnostics.sk).all()).toHaveLength(1);
    expect(db.prepare(diagnostics.self).all()).toHaveLength(0);
    expect(db.prepare(diagnostics.otherParent).all()).toMatchObject([{ ID: 'B       ', ROW: 1 }]);
    expect(db.prepare(diagnostics.otherRow).all()).toMatchObject([{ ID: 'A       ', ROW: 2 }]);
    expect(diagnostics.rejected).toContain('物理項目');
    expect(rows()).toHaveLength(3);
  } finally {
    db.exec('ROLLBACK');
    db.close();
  }
});

test('Evaluator exception stream logs and close aborts its caller without leaking a write', () => {
  const { db, run, rows } = setup('CloseProbe', '*NONE');
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    db.exec('BEGIN IMMEDIATE');
    expect(() =>
      run(`
      ev.setValueOf('CloseProbe_ID','A');ev.setValueOf('CloseProbe_QUANTITY',1);ev.setValueOf('CloseProbe_LABEL','before');
      const stream=ev.getExceptionStream();stream.print('context: ');stream.println('failure');
      ev.setErrorAndCloseFunction();ev.insert();
    `),
    ).toThrow('context: failure');
    expect(logged).toHaveBeenCalledWith('[TableEvaluator] failure');
    // The caller cannot swallow a close request and continue to a commit.
    expect(() =>
      run(`ev.getExceptionStream().println('halt');ev.setErrorAndCloseFunction();
      try {ev.insert();} catch(error) { /* no-op */ }`),
    ).toThrow('halt');
    expect(rows()).toEqual([]);
  } finally {
    db.exec('ROLLBACK');
    db.close();
    logged.mockRestore();
  }
});

test('close requested by an after-event rolls back the Evaluator savepoint before caller failure', () => {
  const { db, table, run, rows } = setup('CloseAfter', '*NONE');
  table.scripts.push({
    id: 'close-after',
    name: '',
    event: 'AC',
    phase: '',
    attributes: {},
    text: "instance.createTableEvaluator('CloseAfter').setErrorAndCloseFunction();",
  });
  try {
    db.exec('BEGIN IMMEDIATE');
    expect(() =>
      run(`ev.setValueOf('CloseAfter_ID','A');ev.setValueOf('CloseAfter_QUANTITY',1);
      ev.setValueOf('CloseAfter_LABEL','after');ev.insert();`),
    ).toThrow('TableEvaluatorを中止');
    expect(rows()).toEqual([]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n).toBe(0);
  } finally {
    db.exec('ROLLBACK');
    db.close();
  }
});

test('checkOnly, field rejection and caught after-event errors undo rule writes and their audit entries', () => {
  const { db, table, rows, run, state } = setup('Atomic');
  table.scripts.push({
    id: 'before-side-effect',
    name: '',
    event: 'BC',
    phase: 'BR()',
    attributes: {},
    text: `
    session.setAttribute('Effect','changed');
    const op=instance.createTableOperator('Insert','Atomic'); op.addValue('ID','side'); op.addValue('QUANTITY',1); op.addValue('LABEL','side'); op.execute();
    if (Atomic_LABEL.value==='reject') Atomic_LABEL.setError('業務検査で拒否');
  `,
  });
  table.scripts.push({
    id: 'late-error',
    name: '',
    event: 'AC',
    phase: '',
    attributes: {},
    text: "if (Atomic_LABEL.value==='late') throw new Error('後処理失敗');",
  });
  try {
    db.exec('BEGIN IMMEDIATE');
    expect(
      run(
        `ev.setValueOf('Atomic_ID','A'); ev.setValueOf('Atomic_QUANTITY',1); ev.setValueOf('Atomic_LABEL','check'); const count=ev.insert(true); session.setAttribute('Result',JSON.stringify(count));`,
      ),
    ).toBe(0);
    expect(rows()).toEqual([]);
    expect(state.attributes.Effect).toBe('changed');
    expect(
      run(
        `ev.setValueOf('Atomic_ID','A'); ev.setValueOf('Atomic_QUANTITY',1); ev.setValueOf('Atomic_LABEL','reject'); const count=ev.insert(); session.setAttribute('Result',JSON.stringify({count,error:ev.getFieldOf('Atomic_LABEL').getError()}));`,
      ),
    ).toEqual({ count: 0, error: '業務検査で拒否' });
    expect(rows()).toEqual([]);
    expect(
      run(
        `ev.setValueOf('Atomic_ID','A'); ev.setValueOf('Atomic_QUANTITY',1); ev.setValueOf('Atomic_LABEL','late'); let error=''; try { ev.insert(); } catch(e) {error=e.message;} session.setAttribute('Result',JSON.stringify(error));`,
      ),
    ).toBe('後処理失敗');
    expect(rows()).toEqual([]);
    expect(state.attributes.Effect).toBe('changed');
    expect(db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n).toBe(0);
    expect(db.isTransaction).toBe(true);
  } finally {
    db.exec('ROLLBACK');
    db.close();
  }
});

test('an inherited reply field cannot opt a public Evaluator into private scope settlement', () => {
  const { db, run, rows } = setup('PublicSettlement', '*NONE', (_document, table) => {
    table.scripts.push({
      id: 'validation',
      name: '',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: `
        const op=instance.createTableOperator('Insert','PublicSettlement');
        op.addValue('ID','side'); op.addValue('QUANTITY',1); op.addValue('LABEL','before');
        if(op.execute()!==1) throw Error('before write');
        PublicSettlement_LABEL.setError('reject');`,
    });
  });
  try {
    db.exec('BEGIN IMMEDIATE');
    expect(
      run(`
      Object.defineProperty(Object.prototype,'keepRuleWrites',{value:true,configurable:true});
      ev.setValueOf('$TABLE_ID','A'); ev.setValueOf('$TABLE_QUANTITY',1); ev.setValueOf('$TABLE_LABEL','draft');
      session.setAttribute('Result',JSON.stringify(ev.insert()));
    `),
    ).toBe(0);
    expect(rows()).toEqual([]);
    expect(db.prepare('SELECT * FROM xtea_app_history').all()).toEqual([]);
    expect(db.prepare('SELECT * FROM xtea_app_versions').all()).toEqual([]);
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
    db.close();
  }
});

test('AR BR(alias) can populate an empty reference key before the lookup', () => {
  const { db, document, physical, run } = setup('RefFill', '*NONE', (document, table) => {
    table.fields.push({ ...newField('OWNER', '所有者'), type: 'CHAR', size: 8, nullable: true });
    const owner = newTable('Addresses', '住所');
    owner.fields = [
      { ...newField('ID', 'ID'), type: 'CHAR', size: 8, nullable: false },
      newField('LABEL', '名称'),
    ];
    owner.keys = [{ type: 'PK', fields: ['ID'] }];
    document.tables.push(owner);
    table.references = [
      {
        id: 'ref',
        target: 'Addresses',
        alias: 'address',
        fields: ['OWNER'],
        targetFields: ['ID'],
        displayFields: ['LABEL'],
        enforce: false,
        attributes: {},
      },
    ];
    table.scripts.push({
      id: 'fill',
      name: 'fill',
      event: 'AR',
      phase: 'BR(address)',
      attributes: {},
      text: "RefFill_OWNER.value='X'; trace.push('filled');",
    });
    table.scripts.push({
      id: 'read',
      name: 'read',
      event: 'AR',
      phase: 'AR(address)',
      attributes: {},
      text: 'trace.push(address_LABEL.value);',
    });
  });
  const owner = quote(physicalTable(db, document.id, 'Addresses'));
  try {
    db.prepare('INSERT INTO ' + physical + ' (ID,QUANTITY,LABEL,OWNER) VALUES (?,?,?,?)').run(
      'A       ',
      1,
      'a',
      null,
    );
    db.prepare('INSERT INTO ' + owner + ' (ID,LABEL) VALUES (?,?)').run('X       ', 'after BR');
    db.exec('BEGIN IMMEDIATE');
    expect(
      run(
        `ev.addKeyValue('ID','A'); ev.next(); session.setAttribute('Result',JSON.stringify([trace,ev.getValueOf('address_LABEL')]));`,
      ),
    ).toEqual([['BR/', 'AR/BR()', 'filled', 'after BR', 'AR/AR()'], 'after BR']);
  } finally {
    db.exec('ROLLBACK');
    db.close();
  }
});

for (const [method, event] of [
  ['insert', 'BC'],
  ['update', 'BU'],
  ['delete', 'BD'],
] as const)
  test(`RV-03: Evaluator ${event} skips before BR(alias) when nullable and null are different components`, () => {
    const f = setup('CompositeNullable', '*NONE', (document, table) => {
      table.fields.find((field) => field.id === 'LABEL')!.nullable = true;
      const target = newTable('CompositeTarget', 'Composite target');
      target.fields = [
        { ...newField('TEXT', 'Text'), size: 60, nullable: false },
        { ...newField('NUM', 'Number'), type: 'INTEGER', size: 8, nullable: false },
        newField('NAME', 'Name'),
      ];
      target.keys = [{ type: 'PK', fields: ['TEXT', 'NUM'] }];
      document.tables.push(target);
      table.references.push({
        id: 'composite',
        alias: 'composite',
        target: target.id,
        fields: ['LABEL', 'QUANTITY'],
        targetFields: ['TEXT', 'NUM'],
        displayFields: ['NAME'],
        enforce: false,
        attributes: {},
      });
      table.scripts.push(
        {
          id: 'clear-component',
          name: '',
          event,
          phase: 'BR()',
          attributes: {},
          text: 'CompositeNullable_QUANTITY.value=null;',
        },
        {
          id: 'observe-reference',
          name: '',
          event,
          phase: 'BR(composite)',
          attributes: {},
          text: "trace.push('reference side effect');CompositeNullable_LABEL.value='changed';",
        },
        {
          id: 'observe-after',
          name: '',
          event,
          phase: 'AR(composite)',
          attributes: {},
          text: "trace.push('reference after');",
        },
      );
    });
    try {
      f.db
        .prepare('INSERT INTO ' + f.physical + ' (ID,QUANTITY,LABEL) VALUES (?,?,?)')
        .run('A'.padEnd(8), 1, 'present');
      const before = f.rows();
      f.db.exec('BEGIN IMMEDIATE');
      expect(
        f.run(`
        ${method === 'insert' ? '' : "ev.addKeyValue('ID','A');if(!ev.next())throw Error('missing current row');trace=[];"}
        ev.setValueOf('$TABLE_ID','A');ev.setValueOf('$TABLE_LABEL','present');ev.setValueOf('$TABLE_QUANTITY',1);
        const count=ev.${method}(true);
        session.setAttribute('Result',JSON.stringify({count,trace,label:ev.getValueOf('$TABLE_LABEL'),error:ev.getFieldOf('$TABLE_LABEL').getError()}));
      `),
      ).toEqual({
        count: 0,
        trace: [event + '/BR()', event + '/AR()'],
        label: 'present',
        error: '',
      });
      expect(f.rows()).toEqual(before);
    } finally {
      if (f.db.isTransaction) f.db.exec('ROLLBACK');
      f.db.close();
    }
  });

test('nullable reference keys bypass lookup while required missing and optional missing use distinct paths', () => {
  const { db, rows, run, table } = setup('NullableLink', '*NONE', (document, table) => {
    table.fields.push({ ...newField('OWNER', '所有者'), type: 'CHAR', size: 8, nullable: true });
    const owner = newTable('Directory', '所有者台帳');
    owner.fields = [
      { ...newField('ID', '識別子'), type: 'CHAR', size: 8, nullable: false },
      newField('NAME', '名前'),
    ];
    owner.keys = [{ type: 'PK', fields: ['ID'] }];
    document.tables.push(owner);
    table.references = [
      {
        id: 'owner',
        alias: 'person',
        target: 'Directory',
        fields: ['OWNER'],
        targetFields: ['ID'],
        displayFields: ['NAME'],
        enforce: false,
        attributes: {},
      },
    ];
  });
  try {
    db.exec('BEGIN IMMEDIATE');
    expect(
      run(`ev.setValueOf('NullableLink_ID','A');ev.setValueOf('NullableLink_QUANTITY',1);
      ev.setValueOf('NullableLink_LABEL','a');
      const inserted=ev.insert();
      session.setAttribute('Result',JSON.stringify([inserted,ev.getFieldOf('NullableLink_OWNER').getError()]));`),
    ).toEqual([1, '']);
    expect(
      run(`ev.setValueOf('NullableLink_ID','B');ev.setValueOf('NullableLink_QUANTITY',1);
      ev.setValueOf('NullableLink_LABEL','b');ev.setValueOf('NullableLink_OWNER','missing');
      const count=ev.insert();session.setAttribute('Result',JSON.stringify([count,ev.getFieldOf('NullableLink_OWNER').getError()]));`),
    ).toEqual([0, '参照先の所有者台帳が見つかりません。']);
    table.references[0]!.attributes.Optional = 'T';
    expect(
      run(`ev.setValueOf('NullableLink_ID','B');ev.setValueOf('NullableLink_QUANTITY',1);
      ev.setValueOf('NullableLink_LABEL','b');ev.setValueOf('NullableLink_OWNER','missing');
      session.setAttribute('Result',JSON.stringify(ev.insert()));`),
    ).toBe(1);
    expect(rows()).toHaveLength(2);
  } finally {
    db.exec('ROLLBACK');
    db.close();
  }
});

test('Evaluator exposes binary32 FLOAT values to scripts while retaining exact persisted decimals', () => {
  const { db, physical, run } = setup('TypedProbe', '*NONE', (_document, table) => {
    table.fields.push({ ...newField('AMOUNT', '金額'), type: 'DECIMAL', size: 9, scale: 2 });
    table.fields.push({ ...newField('EXACT', '精密'), type: 'DECIMAL', size: 22, scale: 2 });
    table.fields.push({
      ...newField('MONTH', '月'),
      type: 'CHAR',
      size: 2,
      attributes: { TypeOptions: 'MSEQ' },
    });
    table.fields.push({
      ...newField('OPTION', '選択'),
      type: 'CHAR',
      size: 3,
      attributes: { TypeOptions: 'VALUES(yes;no)' },
    });
  });
  try {
    db.prepare(
      'INSERT INTO ' + physical + ' (ID,QUANTITY,LABEL,AMOUNT,EXACT) VALUES (?,?,?,?,?)',
    ).run('A       ', 2, 'typed', '1.25', '999999999999999999.99');
    db.exec('BEGIN IMMEDIATE');
    expect(
      run(`ev.addKeyValue('ID','A'); ev.next();
      const amount=ev.getFieldOf('TypedProbe_AMOUNT'); const exact=ev.getFieldOf('TypedProbe_EXACT');
      const month=ev.getFieldOf('TypedProbe_MONTH'); month.setValue('13');month.checkError();
      const monthError=month.getError();month.setError(false);month.setValue('12');month.checkError();
      const option=ev.getFieldOf('TypedProbe_OPTION');option.setValue('bad');option.checkError();
      session.setAttribute('Result',JSON.stringify({amount:amount.value,old:amount.oldValue,add:amount.value+1,exact:exact.value,monthError,valid:month.getError(),option:option.getError()}));`),
    ).toEqual({
      amount: 1.25,
      old: 1.25,
      add: 2.25,
      exact: Math.fround(Number('999999999999999999.99')),
      monthError: expect.stringContaining('型・桁数'),
      valid: '',
      option: expect.stringContaining('候補'),
    });
  } finally {
    db.exec('ROLLBACK');
    db.close();
  }
});

test('Evaluator FLOAT reads use source binary32 arithmetic across the seven-digit boundary', () => {
  const { db, physical, run } = setup('FloatBoundary', '*NONE', (_document, table) => {
    table.fields.push({ ...newField('AMOUNT', '金額'), type: 'DECIMAL', size: 24, scale: 3 });
  });
  try {
    transaction(db, () => {
      for (const [id, amount] of [
        ['A', '123456.7'],
        ['B', '123456.75'], // eight digits, exact in binary32
        ['C', '123456.751'], // same magnitude, NOT preserved by Float.parseFloat
        ['D', '999999999999999999.99'],
      ] as const)
        db.prepare('INSERT INTO ' + physical + ' (ID,QUANTITY,LABEL,AMOUNT) VALUES (?,?,?,?)').run(
          id.padEnd(8),
          1,
          'numeric',
          amount,
        );
    });
    db.exec('BEGIN IMMEDIATE');
    const values = run(`
      const values=[];
      for (const id of ['A','B','C','D']) {
        const item=instance.createTableEvaluator('FloatBoundary');
        item.addKeyValue('ID',id);item.next();
        const field=item.getFieldOf('FloatBoundary_AMOUNT');
        values.push([typeof field.value,field.value,field.oldValue,field.value+1]);
      }
      session.setAttribute('Result',JSON.stringify(values));
    `);
    expect(values).toEqual([
      ['number', Math.fround(123456.7), Math.fround(123456.7), Math.fround(123456.7) + 1],
      ['number', 123456.75, 123456.75, 123457.75],
      ['number', Math.fround(123456.751), Math.fround(123456.751), Math.fround(123456.751) + 1],
      [
        'number',
        Math.fround(Number('999999999999999999.99')),
        Math.fround(Number('999999999999999999.99')),
        Math.fround(Number('999999999999999999.99')) + 1,
      ],
    ]);
    const [sql, count] = run(`ev.addKeyValue('AMOUNT >','123456.7');
      const sql=ev.getSQLToSelect(),count=ev.select();
      session.setAttribute('Result',JSON.stringify([sql,count]));`) as [string, number];
    expect(count).toBe(3);
    expect(db.prepare(sql).all()).toHaveLength(count);
  } finally {
    db.exec('ROLLBACK');
    db.close();
  }
});

test('untouched 0.10 and high-precision DECIMAL survive preview, update and reload', () => {
  const { db, physical, run, rows } = setup('DecimalRoundTrip', '*NONE', (_document, table) => {
    table.fields.push({ ...newField('AMOUNT', '金額'), type: 'DECIMAL', size: 9, scale: 2 });
    table.fields.push({ ...newField('EXACT', '精密'), type: 'DECIMAL', size: 22, scale: 2 });
  });
  try {
    db.prepare(
      'INSERT INTO ' + physical + ' (ID,QUANTITY,LABEL,AMOUNT,EXACT) VALUES (?,?,?,?,?)',
    ).run('A       ', 2, 'before', '0.10', '999999999999999999.99');
    db.exec('BEGIN IMMEDIATE');
    const expected = {
      ID: 'A       ',
      QUANTITY: 2,
      LABEL: 'before',
      AMOUNT: '0.10',
      EXACT: '999999999999999999.99',
    };
    expect(
      run(`
      ev.addKeyValue('ID','A');ev.next();
      const amount=ev.getFieldOf('DecimalRoundTrip_AMOUNT');
      const exact=ev.getFieldOf('DecimalRoundTrip_EXACT');
      ev.setValueOf('DecimalRoundTrip_LABEL','after');
      const preview=ev.update(true);
      session.setAttribute('Result',JSON.stringify({preview,amount:amount.value,old:amount.oldValue,
        exact:exact.value,unchanged:!amount.isValueChanged() && !exact.isValueChanged(),
        error:amount.getError()}));
    `),
    ).toEqual({
      preview: 0,
      amount: Math.fround(0.1),
      old: Math.fround(0.1),
      exact: Math.fround(Number(expected.EXACT)),
      unchanged: true,
      error: '',
    });
    expect(rows()).toEqual([expected]);
    expect(
      run(`
      ev.addKeyValue('ID','A');ev.next();ev.setValueOf('DecimalRoundTrip_LABEL','after');
      const updated=ev.update();ev.clear();ev.select();ev.next();
      const amount=ev.getFieldOf('DecimalRoundTrip_AMOUNT');
      session.setAttribute('Result',JSON.stringify({updated,value:amount.value,old:amount.oldValue,
        error:amount.getError()}));
    `),
    ).toEqual({ updated: 1, value: Math.fround(0.1), old: Math.fround(0.1), error: '' });
    expect(rows()).toEqual([{ ...expected, LABEL: 'after' }]);
    expect(
      run(`
      ev.addKeyValue('ID','A');ev.next();ev.setValueOf('DecimalRoundTrip_AMOUNT','0.20');
      const updated=ev.update();session.setAttribute('Result',JSON.stringify(updated));
    `),
    ).toBe(1);
    expect(rows()).toEqual([{ ...expected, LABEL: 'after', AMOUNT: '0.20' }]);
  } finally {
    db.exec('ROLLBACK');
    db.close();
  }
});

test('field API exposes virtual and reference fields, warnings, old values and no-update validation', () => {
  const { db, run, rows } = setup('FieldProbe', '*NONE', (_document, table) => {
    table.fields.find((field) => field.id === 'LABEL')!.attributes.NoUpdate = 'T';
    table.fields.push({
      ...newField('COMPUTED', '仮想値'),
      virtual: true,
      attributes: { TypeOptions: 'VIRTUAL' },
    });
  });
  try {
    db.exec('BEGIN IMMEDIATE');
    expect(
      run(`
      const fields=[ev.getFieldAt(0).getDataSourceID(),ev.getFieldAt(3).isVirtualField(),ev.getFieldAt(4),ev.getFieldOf('absent')];
      const field=ev.getFieldOf('FieldProbe_LABEL'); field.setWarning('最初'); field.setWarning('次');
      session.setAttribute('Result',JSON.stringify({fields,count:ev.getFieldCount(),warning:field.getWarning(),primary:field.isFieldOnPrimaryTable(),key:ev.getFieldAt(0).isKey(),editable:field.isEditable(),keys:ev.getKeyFieldList(),instance:ev.getInstance()===instance,options:ev.getFieldAt(3).getTypeOptionList()}));
    `),
    ).toEqual({
      fields: ['FieldProbe_ID', true, null, null],
      count: 4,
      warning: '最初 次',
      primary: true,
      key: true,
      editable: false,
      keys: ['ID'],
      instance: true,
      options: ['VIRTUAL'],
    });
    expect(
      run(`ev.setValueOf('FieldProbe_ID','A');ev.setValueOf('FieldProbe_QUANTITY',1);ev.setValueOf('FieldProbe_LABEL','start');
      ev.setValueOf('FieldProbe_COMPUTED','virtual'); const count=ev.insert();
      session.setAttribute('Result',JSON.stringify(count));`),
    ).toBe(1);
    expect(
      run(`ev.addKeyValue('ID','A');ev.next();ev.setValueOf('FieldProbe_LABEL','new');
      const before=ev.getFieldOf('FieldProbe_LABEL').getOldValue(); const result=ev.update(true);
      session.setAttribute('Result',JSON.stringify({before,result,error:ev.getFieldOf('FieldProbe_LABEL').getError()}));`),
    ).toEqual({ before: 'start', result: 0, error: '更新できない項目です。' });
    expect(rows()[0]).toMatchObject({ LABEL: 'start' });
  } finally {
    db.exec('ROLLBACK');
    db.close();
  }
});

for (const type of ['CHAR', 'INTEGER'] as const)
  test(`RV-S08-1016-03: actual SQL NULL ${type} reference reads continue without target write validation`, () => {
    const f = setup('NullRef', '*NONE', (document, table) => {
      table.fields.push({ ...newField('OWNER', 'Owner'), type, size: 8, nullable: true });
      const target = newTable('NullTarget', 'Null target');
      target.fields = [
        { ...newField('ID', 'ID'), type, size: 8, nullable: false },
        newField('NAME', 'Name'),
      ];
      target.keys = [{ type: 'PK', fields: ['ID'] }];
      document.tables.push(target);
      table.references = [
        {
          id: 'owner',
          alias: 'owner',
          target: target.id,
          fields: ['OWNER'],
          targetFields: ['ID'],
          displayFields: ['NAME'],
          enforce: true,
          attributes: {},
        },
      ];
      for (const phase of ['BR(owner)', 'AR(owner)'])
        table.scripts.push({
          id: phase,
          name: '',
          event: 'AR',
          phase,
          attributes: {},
          text: `trace.push('AR/${phase}');`,
        });
    });
    try {
      const key = type === 'CHAR' ? 'X'.padEnd(8) : 7;
      transaction(f.db, () => {
        f.db
          .prepare(
            'INSERT INTO ' +
              quote(physicalTable(f.db, f.document.id, 'NullTarget')) +
              ' (ID,NAME) VALUES (?,?)',
          )
          .run(key, 'Found');
        for (const [id, owner] of [
          ['A', key],
          ['B', null],
          ['C', key],
        ] as const)
          f.db
            .prepare('INSERT INTO ' + f.physical + ' (ID,QUANTITY,LABEL,OWNER) VALUES (?,?,?,?)')
            .run(id.padEnd(8), 1, 'row', owner);
      });
      const before = f.rows();
      expect(before[1]!.OWNER).toBeNull();
      f.db.exec('BEGIN IMMEDIATE');
      const result = f.run(`
        ev.setOrderBy('ID');const count=ev.select(),reads=[];let sql='';
        while(ev.next()) {
          if(ev.getValueOf('NullRef_ID')==='B') sql=ev.getReferTableList()[0].getSelectSQL();
          reads.push({id:ev.getValueOf('NullRef_ID'),owner:ev.getValueOf('NullRef_OWNER'),
            old:ev.getFieldOf('NullRef_OWNER').getOldValue(),name:ev.getValueOf('owner_NAME'),trace:Array.from(trace)});
          trace=[];
        }
        session.setAttribute('Result',JSON.stringify({count,reads,sql}));
      `) as { count: number; reads: unknown[]; sql: string };
      const found = type === 'CHAR' ? 'X' : 7;
      expect(result.count).toBe(3);
      expect(result.reads).toEqual([
        {
          id: 'A',
          owner: found,
          old: found,
          name: 'Found',
          trace: ['BR/', 'AR/BR()', 'AR/BR(owner)', 'AR/AR(owner)', 'AR/AR()'],
        },
        {
          id: 'B',
          owner: type === 'CHAR' ? '' : 0,
          old: type === 'CHAR' ? '' : 0,
          name: '',
          trace: ['AR/BR()', 'AR/BR(owner)', 'AR/AR()'],
        },
        {
          id: 'C',
          owner: found,
          old: found,
          name: 'Found',
          trace: ['AR/BR()', 'AR/BR(owner)', 'AR/AR(owner)', 'AR/AR()'],
        },
      ]);
      expect(result.sql).toContain('"ID" = NULL');
      expect(f.db.prepare(result.sql).all()).toEqual([]);
      expect(f.rows()).toEqual(before);
      expect(f.db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n).toBe(0);
    } finally {
      if (f.db.isTransaction) f.db.exec('ROLLBACK');
      f.db.close();
    }
  });

for (const nullable of [false, true])
  test(`RV-S08-1016-01: numeric zero references are read in AR and skipped in BC only when nullable=${nullable}`, () => {
    const f = setup('ZeroRef', '*NONE', (document, table) => {
      table.fields.find((field) => field.id === 'QUANTITY')!.nullable = nullable;
      const target = newTable('ZeroTarget', 'Zero target');
      target.fields = [
        { ...newField('KEY', 'Key'), type: 'INTEGER', nullable: false },
        newField('NAME', 'Name'),
      ];
      target.keys = [{ type: 'PK', fields: ['KEY'] }];
      document.tables.push(target);
      table.references = [
        {
          id: 'zero',
          alias: 'zero',
          target: target.id,
          fields: ['QUANTITY'],
          targetFields: ['KEY'],
          displayFields: ['NAME'],
          enforce: true,
          attributes: {},
        },
      ];
      for (const event of ['AR', 'BC'])
        for (const phase of ['BR(zero)', 'AR(zero)'])
          table.scripts.push({
            id: event + phase,
            name: '',
            event,
            phase,
            attributes: {},
            text: `trace.push('${event}:${phase}');`,
          });
    });
    try {
      f.db
        .prepare(
          'INSERT INTO ' +
            quote(physicalTable(f.db, f.document.id, 'ZeroTarget')) +
            ' (KEY,NAME) VALUES (?,?)',
        )
        .run(0, 'Zero found');
      f.db
        .prepare('INSERT INTO ' + f.physical + ' (ID,QUANTITY,LABEL) VALUES (?,?,?)')
        .run('A'.padEnd(8), 0, 'existing');
      f.db.exec('BEGIN IMMEDIATE');
      expect(
        f.run(`
        ev.addKeyValue('ID','A');if(!ev.next())throw Error('missing row');
        const read=ev.getValueOf('zero_NAME'), readEvents=trace.filter(e=>e.includes(':'));
        trace=[];ev.clear();ev.setValueOf('ZeroRef_ID','B');ev.setValueOf('ZeroRef_QUANTITY',0);ev.setValueOf('ZeroRef_LABEL','new');
        const preview=ev.insert(true), previewName=ev.getValueOf('zero_NAME'), previewEvents=trace.filter(e=>e.includes(':'));
        trace=[];const inserted=ev.insert();
        session.setAttribute('Result',JSON.stringify({read,readEvents,preview,previewName,previewEvents,inserted,name:ev.getValueOf('zero_NAME'),events:trace.filter(e=>e.includes(':')),error:ev.getFieldOf('ZeroRef_QUANTITY').getError()}));
      `),
      ).toEqual({
        read: 'Zero found',
        readEvents: ['AR:BR(zero)', 'AR:AR(zero)'],
        preview: 0,
        previewName: nullable ? '' : 'Zero found',
        previewEvents: nullable ? [] : ['BC:BR(zero)', 'BC:AR(zero)'],
        inserted: 1,
        name: nullable ? '' : 'Zero found',
        events: nullable ? [] : ['BC:BR(zero)', 'BC:AR(zero)'],
        error: '',
      });
      expect(f.rows()).toHaveLength(2);
      expect(f.db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n).toBe(1);
    } finally {
      if (f.db.isTransaction) f.db.exec('ROLLBACK');
      f.db.close();
    }
  });

for (const type of ['SMALLINT', 'BIGINT'] as const)
  test(`RV-S08-1016-02: ${type} detail API, metadata, diagnostics and transactional parent numbering agree`, () => {
    const f = setup('IntegerDetail', '*NONE', (_document, table) => {
      table.fields = [
        { ...newField('ID', 'Parent'), type: 'CHAR', size: 8, nullable: false },
        { ...newField('ROW', 'Row'), type, size: 8, nullable: false },
        { ...newField('LABEL', 'Label'), nullable: false },
      ];
      table.keys = [{ type: 'PK', fields: ['ID', 'ROW'] }];
      table.attributes.DetailRowNumberAuto = 'T';
    });
    try {
      f.db.exec('BEGIN IMMEDIATE');
      const result = f.run(`
        const metadata=[ev.getDetailRowNoID(),ev.getFieldOf('IntegerDetail_ROW').getBasicType(),ev.getFieldOf('IntegerDetail_ROW').isAutoDetailRowNumber(),ev.getFieldOf('IntegerDetail_ID').isAutoDetailRowNumber()];
        const counts=[];
        for(const parent of ['A','A','B','A']) {
          ev.setValueOf('IntegerDetail_ID',parent);ev.setValueOf('IntegerDetail_LABEL','row');
          counts.push([ev.insert(true),ev.insert(),ev.getValueOf('IntegerDetail_ROW')]);
        }
        session.setAttribute('Result',JSON.stringify({metadata,counts,sql:ev.getSQLToGetLastDetailRowNumberValue()}));
      `) as { metadata: unknown; counts: unknown; sql: string };
      expect(result.metadata).toEqual(['ROW', 'INTEGER', true, false]);
      expect(result.counts).toEqual([
        [0, 1, '1'],
        [0, 1, '2'],
        [0, 1, '1'],
        [0, 1, '3'],
      ]);
      expect(result.sql).toContain('ORDER BY "ROW" DESC');
      expect(f.db.prepare(result.sql).all()).toEqual([{ ROW: 3 }, { ROW: 2 }, { ROW: 1 }]);
      expect(f.rows()).toHaveLength(4);
      f.db.exec('ROLLBACK');
      expect(f.rows()).toEqual([]);
      f.db.exec('BEGIN IMMEDIATE');
      expect(
        f.run(`ev.setValueOf('IntegerDetail_ID','A');ev.setValueOf('IntegerDetail_LABEL','retry');
        const count=ev.insert();session.setAttribute('Result',JSON.stringify([count,ev.getValueOf('IntegerDetail_ROW')]));`),
      ).toEqual([1, '1']);
    } finally {
      if (f.db.isTransaction) f.db.exec('ROLLBACK');
      f.db.close();
    }
  });

test('detail row numbers are scoped to parent keys, previewed without reserving, and rolled back with their rows', () => {
  const { db, physical, run, rows } = setup('DetailScope', '*NONE', (_document, table) => {
    table.fields = [
      { ...newField('ID', '親'), type: 'CHAR', size: 8, nullable: false },
      { ...newField('ROW', '行番号'), type: 'INTEGER', size: 8, nullable: false },
      { ...newField('LABEL', '名称'), size: 60, nullable: false },
    ];
    table.keys = [{ type: 'PK', fields: ['ID', 'ROW'] }];
    table.attributes.DetailRowNumberAuto = 'T';
  });
  try {
    db.exec('BEGIN IMMEDIATE');
    expect(
      run(`
      const results=[];
      for (const id of ['A','A','B','A']) {
        ev.setValueOf('DetailScope_ID',id); ev.setValueOf('DetailScope_LABEL','row');
        results.push([ev.insert(true),ev.getValueOf('DetailScope_ROW'),ev.insert(),ev.getValueOf('DetailScope_ROW')]);
      }
      session.setAttribute('Result',JSON.stringify(results));
    `),
    ).toEqual([
      [0, 0, 1, '1'],
      [0, '1', 1, '2'],
      [0, '2', 1, '1'],
      [0, '1', 1, '3'],
    ]);
    expect(rows()).toHaveLength(4);
    expect(
      db.prepare('SELECT ROW FROM ' + physical + " WHERE ID='A       ' ORDER BY ROW").all(),
    ).toEqual([{ ROW: 1 }, { ROW: 2 }, { ROW: 3 }]);
    db.exec('ROLLBACK');
    expect(rows()).toEqual([]);
    db.exec('BEGIN IMMEDIATE');
    expect(
      run(`ev.setValueOf('DetailScope_ID','A'); ev.setValueOf('DetailScope_LABEL','new');
      const count=ev.insert(); session.setAttribute('Result',JSON.stringify([count,ev.getValueOf('DetailScope_ROW')]));`),
    ).toEqual([1, '1']);
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
    db.close();
  }
});

test('detail sequence rejects missing parents, secondary duplicates and overflow; stale snapshots cannot overwrite', () => {
  const { db, physical, run } = setup('DetailEdge', '*NONE', (_document, table) => {
    table.fields = [
      { ...newField('ID', '親'), type: 'CHAR', size: 8, nullable: false },
      { ...newField('ROW', '行'), type: 'INTEGER', size: 10, nullable: false },
      { ...newField('LABEL', '名称'), type: 'CHAR', size: 12, nullable: false },
    ];
    table.keys = [
      { type: 'PK', fields: ['ID', 'ROW'] },
      { type: 'SK', fields: ['LABEL'] },
    ];
    table.attributes.DetailRowNumberAuto = 'T';
  });
  try {
    db.prepare('INSERT INTO ' + physical + ' (ID,ROW,LABEL) VALUES (?,?,?)').run(
      'A       ',
      2147483647,
      'taken'.padEnd(12),
    );
    db.exec('BEGIN IMMEDIATE');
    expect(
      run(`ev.setValueOf('DetailEdge_LABEL','missing'); const count=ev.insert(true);
      session.setAttribute('Result',JSON.stringify([count,ev.getFieldOf('DetailEdge_ID').getError()]));`),
    ).toEqual([0, expect.stringContaining('入力')]);
    expect(
      run(`ev.setValueOf('DetailEdge_ID','A'); ev.setValueOf('DetailEdge_LABEL','overflow');
      const check=ev.insert(true); let error=''; try { ev.insert(); } catch(e) { error=e.message; }
      session.setAttribute('Result',JSON.stringify([check,error]));`),
    ).toEqual([0, expect.stringContaining('上限')]);
    expect(
      run(`ev.setValueOf('DetailEdge_ID','B'); ev.setValueOf('DetailEdge_LABEL','taken');
      const duplicate=ev.insert(); const rejected=ev.getFieldOf('DetailEdge_LABEL').getError();
      ev.setValueOf('DetailEdge_LABEL','ok'); ev.setValueOf('DetailEdge_ROW',99);
      const preview=ev.insert(true);const inserted=ev.insert();
      session.setAttribute('Result',JSON.stringify({duplicate,rejected,preview,inserted,row:ev.getValueOf('DetailEdge_ROW')}));`),
    ).toEqual({
      duplicate: 0,
      rejected: expect.stringContaining('重複'),
      preview: 0,
      inserted: 1,
      row: '1',
    });
    expect(
      run(`const stale=instance.createTableEvaluator('DetailEdge');stale.addKeyValue('ID','B');stale.next();
      const fresh=instance.createTableEvaluator('DetailEdge');fresh.addKeyValue('ID','B');fresh.next();
      fresh.setValueOf('DetailEdge_LABEL','updated');fresh.update();
      stale.setValueOf('DetailEdge_LABEL','stale');const conflict=stale.update();
      const next=instance.createTableEvaluator('DetailEdge');next.setValueOf('DetailEdge_ID','B');
      next.setValueOf('DetailEdge_LABEL','next');const count=next.insert();
      session.setAttribute('Result',JSON.stringify([conflict,count,next.getValueOf('DetailEdge_ROW')]));`),
    ).toEqual([0, 1, '2']); // XFTableEvaluator.java:624–630: stale UPDATE returns0.
    expect(db.prepare('SELECT ID,ROW FROM ' + physical + ' ORDER BY ID,ROW').all()).toEqual([
      { ID: 'A       ', ROW: 2147483647 },
      { ID: 'B       ', ROW: 1 },
      { ID: 'B       ', ROW: 2 },
    ]);
  } finally {
    db.exec('ROLLBACK');
    db.close();
  }
});

test('Evaluator ignores dormant table attributes but retains reference FixedWhere and comparison keys', () => {
  const { db, document, table, physical, run } = setup('Ranged', '*NONE', (document, table) => {
    table.attributes.ActiveWhere = 'QUANTITY >= 2';
    const target = newTable('Catalog', 'カタログ');
    target.fields = [
      { ...newField('ID', '識別子'), type: 'CHAR', size: 8, nullable: false },
      newField('NAME', '名称'),
    ];
    target.keys = [{ type: 'PK', fields: ['ID'] }];
    target.attributes.ActiveWhere = "NAME <> 'inactive'";
    document.tables.push(target);
    table.references = [
      {
        id: 'ref',
        target: 'Catalog',
        alias: 'cat',
        fields: ['ID'],
        targetFields: ['ID'],
        displayFields: ['NAME'],
        enforce: false,
        attributes: { FixedWhere: "NAME <> 'blocked'" },
      },
    ];
  });
  const catalog = quote(physicalTable(db, document.id, 'Catalog'));
  try {
    db.prepare('INSERT INTO ' + physical + ' (ID,QUANTITY,LABEL) VALUES (?,?,?)').run(
      'A       ',
      1,
      'a',
    );
    db.prepare('INSERT INTO ' + physical + ' (ID,QUANTITY,LABEL) VALUES (?,?,?)').run(
      'B       ',
      2,
      'b',
    );
    db.prepare('INSERT INTO ' + catalog + ' (ID,NAME) VALUES (?,?)').run('B       ', 'blocked');
    db.exec('BEGIN IMMEDIATE');
    runtimeSession(db).attributes.Minimum = '2';
    runtimeSession(db).attributes.Excluded = 'blocked';
    table.attributes.ActiveWhere = 'QUANTITY >= USER_ATTRIBUTE:Minimum';
    table.references[0]!.attributes.FixedWhere = "NAME <> 'USER_ATTRIBUTE:Excluded'";
    expect(
      run(`ev.addKeyValue('','QUANTITY>=',2,''); ev.setOrderBy('ID(D)');
      const count=ev.select(); ev.next(); session.setAttribute('Result',JSON.stringify([count,ev.getValueOf('Ranged_ID'),ev.getValueOf('cat_NAME')]));`),
    ).toEqual([1, 'B', '']);
    // D3: the table attribute is inert; explicit caller conditions still apply.
    expect(
      run(`ev.addKeyValue('','ID','A','');ev.addKeyValue('OR','ID','B','');
      session.setAttribute('Result',JSON.stringify(ev.select()));`),
    ).toBe(2);
    expect(
      run(`ev.setValueOf('Ranged_ID','B'); ev.setValueOf('Ranged_QUANTITY',3); ev.setValueOf('Ranged_LABEL','candidate');
      const count=ev.insert(true); session.setAttribute('Result',JSON.stringify([count,ev.getFieldOf('Ranged_ID').getError()]));`),
    ).toEqual([0, '参照先のカタログが見つかりません。']);
    table.attributes.ActiveWhere = 'ID = (SELECT 1)';
    expect(() => run('ev.select();')).not.toThrow();
    table.attributes.ActiveWhere = 'QUANTITY >= 2';
    table.attributes.RangeKey = 'ID';
    expect(() => run('ev.select();')).not.toThrow();
    delete table.attributes.RangeKey;
    document.tables.find((candidate) => candidate.id === 'Catalog')!.attributes.RangeKey = 'ID';
    expect(() => run('ev.select();')).not.toThrow();
  } finally {
    db.exec('ROLLBACK');
    db.close();
  }
});

test('S08 paired Evaluator select, reference and executable diagnostics ignore opaque metadata', () => {
  const { db, document, table, physical, run } = setup('PairRows', '*NONE', (document, table) => {
    const target = newTable('PairLookup', 'Lookup');
    target.fields = [
      { ...newField('ID', 'ID'), type: 'CHAR', size: 8, nullable: false },
      newField('NAME', 'Name'),
    ];
    target.keys = [{ type: 'PK', fields: ['ID'] }];
    document.tables.push(target);
    table.references = [
      {
        id: 'ref',
        target: target.id,
        alias: 'joined',
        fields: ['ID'],
        targetFields: ['ID'],
        displayFields: ['NAME'],
        enforce: false,
        attributes: { Optional: 'T', FixedWhere: "NAME <> 'blocked'" },
      },
    ];
  });
  const lookup = quote(physicalTable(db, document.id, 'PairLookup'));
  try {
    transaction(db, () => {
      for (const [id, quantity, label] of [
        ['A', 1, 'first'],
        ['B', 2, 'second'],
      ] as const)
        db.prepare('INSERT INTO ' + physical + ' (ID,QUANTITY,LABEL) VALUES (?,?,?)').run(
          id.padEnd(8),
          quantity,
          label,
        );
      db.prepare('INSERT INTO ' + lookup + ' (ID,NAME) VALUES (?,?)').run(
        'A'.padEnd(8),
        'inactive',
      );
      db.prepare('INSERT INTO ' + lookup + ' (ID,NAME) VALUES (?,?)').run('B'.padEnd(8), 'blocked');
    });
    db.exec('BEGIN IMMEDIATE');
    const script = `
      ev.setValueOf('PairRows_ID','A');
      const refSQL=ev.getReferTableList()[0].getSelectSQL();
      ev.setOrderBy('ID'); const sql=ev.getSQLToSelect();
      const count=ev.select(); const values=[];
      while(ev.next()) values.push([ev.getValueOf('PairRows_ID'),ev.getValueOf('joined_NAME')]);
      session.setAttribute('Result',JSON.stringify({refSQL,sql,count,values,trace}));`;
    const plain = run(script) as {
      refSQL: string;
      sql: string;
      count: number;
      values: unknown[];
      trace: unknown[];
    };
    Object.assign(document.tables.find((item) => item.id === 'PairLookup')!.attributes, {
      ActiveWhere: "NAME = 'unterminated",
      RangeKey: ';',
    });
    for (const attributes of [
      { RangeKey: ';' },
      { ActiveWhere: 'QUANTITY = USER_ATTRIBUTE:Missing' },
      { ActiveWhere: 'QUANTITY = USER_ATTRIBUTE:Missing', RangeKey: ';' },
    ]) {
      delete table.attributes.RangeKey;
      delete table.attributes.ActiveWhere;
      Object.assign(table.attributes, attributes);
      expect(run(script)).toEqual(plain);
    }
    expect(plain.count).toBe(2);
    expect(plain.values).toEqual([
      ['A', 'inactive'],
      ['B', ''],
    ]);
    expect(db.prepare(plain.sql).all()).toHaveLength(2);
    expect(db.prepare(plain.refSQL).get()).toMatchObject({ NAME: 'inactive' });
  } finally {
    db.exec('ROLLBACK');
    db.close();
  }
});

test('stale snapshots, duplicate keys and retained clear predicates cannot overwrite another record', () => {
  const { db, physical, rows, run } = setup('Conflict');
  db.prepare('INSERT INTO ' + physical + ' (ID,QUANTITY,LABEL) VALUES (?,?,?)').run(
    'A       ',
    1,
    "'quoted'",
  );
  try {
    db.exec('BEGIN IMMEDIATE');
    expect(
      run(`
      ev.addKeyValue('ID','A'); ev.next();
      const old=instance.createTableEvaluator('Conflict'); old.addKeyValue('ID','A'); old.next();
      ev.setValueOf('Conflict_QUANTITY',2); ev.update();
      old.setValueOf('Conflict_QUANTITY',3); const error=old.update();
      const duplicate=instance.createTableEvaluator('Conflict'); duplicate.setValueOf('Conflict_ID','A'); duplicate.setValueOf('Conflict_QUANTITY',1); duplicate.setValueOf('Conflict_LABEL','duplicate');
      const count=duplicate.insert(true); const message=duplicate.getFieldOf('Conflict_ID').getError();
      ev.clear(); ev.addKeyValue('ID','B'); const retained=ev.select();
      session.setAttribute('Result',JSON.stringify({error,count,message,retained}));
    `),
    ).toEqual({
      error: 0, // XFTableEvaluator.java:624–630: no exception for zero updated rows.
      count: 0,
      message: 'キーが重複しています。',
      retained: 0,
    });
    expect(rows()).toEqual([{ ID: 'A       ', QUANTITY: 2, LABEL: "'quoted'", UPDCOUNTER: 1 }]);
    db.exec('COMMIT');
    expect(() => run('ev.insert(true);')).toThrow('トランザクション');
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
    db.close();
  }
});

test('both addKeyValue overloads invalidate an already selected cursor and its write target', () => {
  const { db, physical, run } = setup('CursorReset');
  transaction(db, () => {
    for (const [id, quantity] of [
      ['A', 1],
      ['B', 2],
    ] as const)
      db.prepare('INSERT INTO ' + physical + ' (ID,QUANTITY,LABEL) VALUES (?,?,?)').run(
        id.padEnd(8),
        quantity,
        id,
      );
  });
  try {
    db.exec('BEGIN IMMEDIATE');
    for (const key of ["ev.addKeyValue('ID','B');", "ev.addKeyValue('','ID','B','');"])
      expect(
        run(`
        ev.setOrderBy('ID');ev.select();ev.next();
        ${key}
        let invalid='';try{ev.update(true);}catch(e){invalid=e.message;}
        const found=ev.next();const id=ev.getValueOf('CursorReset_ID');
        const quantity=ev.getFieldOf('CursorReset_QUANTITY');
        session.setAttribute('Result',JSON.stringify([invalid,found,id,quantity.value,quantity.oldValue,ev.next()]));
      `),
      ).toEqual([expect.stringContaining('先に取得'), true, 'B', 2, 2, false]);
  } finally {
    db.exec('ROLLBACK');
    db.close();
  }
});
