import { test, expect, vi } from 'vitest';
import * as isolatedReads from './application-operator-isolate';
import { mkdtempSync, rmSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import type { WorkspaceOperator, WorkspaceOperatorResult } from './sqlite-workspace-image';
import { newFunction, type ModelDocument } from '@xtea/model';
import { BorrowedXf000Execution } from './application-execution';
import { ApplicationTransactionCoordinator } from './application-transaction-coordinator';
import { createIndependentOperators } from './application-independent-operators';
import { SqliteSessionWorkspacePort } from './sqlite-session-workspace';
import type { WorkspaceIndependentReceipt } from './application-workspace-port';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newDocument, newField, newTable } from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase, transaction } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { bindSession, bindWorkspaceSession, newRuntimeSession } from './application-session';
import { evaluateLoginScript } from './application-rules';
import {
  compileOperatorRead,
  observeUnparsedDecimalReads,
  renderOperatorReadExpression,
} from './application-operator-sql';
import {
  bindOperatorStatementTurn,
  classifyTableOperatorConstruction,
  privateOperatorStatementPolicy,
} from './application-table-operator';
import { StatementDiagnosticStore } from './application-statement-diagnostics';

function fixture(prefix = 'LEDGER', configure?: (document: ModelDocument) => void) {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-operator-')));
  const id = store.create({ name: '読取API' }).id;
  const document = newDocument('runtime', prefix, '任意の台帳');
  const table = newTable(prefix + '_ROW', '記録');
  table.fields = [
    { ...newField('ID', '番号'), type: 'INTEGER', size: 8, nullable: false },
    { ...newField('CATEGORY', '区分'), type: 'CHAR', size: 5, nullable: false },
    { ...newField('AMOUNT', '金額'), type: 'DECIMAL', size: 20, scale: 2, nullable: false },
    { ...newField('A', '左辺'), type: 'DECIMAL', size: 20, scale: 2 },
    { ...newField('B', '右辺'), type: 'DECIMAL', size: 20, scale: 2 },
    { ...newField('DAY', '日付'), type: 'DATE', size: 10 },
    { ...newField('NOTE', '記録'), size: 100 },
    { ...newField('LIKE', '予約語と同名の項目'), size: 100 },
    { ...newField('VIRTUAL', '仮想'), virtual: true },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const companion = newTable(prefix + '_REF', '参照');
  companion.fields = [
    { ...newField('ID', '番号'), type: 'INTEGER', size: 8, nullable: false },
    { ...newField('TAG', 'タグ'), size: 20 },
    { ...newField('AMOUNT', '同名の文字項目'), type: 'CHAR', size: 20 },
  ];
  companion.keys = [{ type: 'PK', fields: ['ID'] }];
  document.tables = [table, companion];
  configure?.(document);
  store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(id, 1, document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  const physical = quote(physicalTable(db, document.id, table.id));
  const reference = quote(physicalTable(db, document.id, companion.id));
  const insert = db.prepare(
    'INSERT INTO ' + physical + ' (ID,CATEGORY,AMOUNT,DAY,NOTE) VALUES (?,?,?,?,?)',
  );
  transaction(db, () => {
    insert.run(1, 'A    ', '999999999999999999.12', '2028-02-29', 'Ab大阪');
    insert.run(2, 'A    ', '999999999999999999.13', null, 'ab大阪');
    insert.run(3, 'B    ', '-999999999999999999.13', null, 'a[*?]');
    insert.run(4, 'B    ', '-2.00', '2028-03-01', "O'Brien");
    insert.run(5, 'C    ', '0.00', null, null);
    db.prepare('INSERT INTO ' + reference + ' (ID,TAG) VALUES (?,?)').run(2, 'two');
    db.prepare('INSERT INTO ' + reference + ' (ID,TAG) VALUES (?,?)').run(4, 'four');
  });
  const state = newRuntimeSession(db, document, 1);
  bindSession(db, state, document);
  const run = (script: string) => {
    evaluateLoginScript(db, {
      ...document,
      scripts: [
        {
          id: 'query',
          name: '読取API検証',
          event: 'LoginScript',
          phase: '',
          attributes: {},
          text: `const op = session.createTableOperator('Select', '${table.id}'); ${script}`,
        },
      ],
    });
    return JSON.parse(state.attributes.Result ?? 'null') as unknown;
  };
  return { db, run, insert, document, table, companion, physical, reference, store, id, state };
}

test.each(['rollback', 'setter', 'native catch'] as const)(
  'W4 real XF000: independent named, SQL and verified replay survive %s',
  async (rewind) => {
    const f = fixture('W4', (document) => {
      const fn = newFunction('INDEPENDENT', document.tables[0]!, 'XF000');
      fn.table = '';
      fn.scripts = [
        {
          id: 'execute',
          name: 'execute',
          phase: '',
          event: 'execute',
          attributes: {},
          text: `
        const set=instance.createTableOperator('Update','W4_ROW');
        set.addKeyValue('ID',1); set.setValueOf('NOTE','pending A');
        if(set.execute()!==1) throw Error('manual A');
        const factory=instance.getSession().createTableOperator;
        const read=factory('Select','W4_ROW'); read.addKeyValue('ID',1);
        if(!read.next() || read.getValueOf('NOTE')!=='Ab大阪') throw Error('saw pending A');
        const sql=factory('SELECT NOTE FROM W4_ROW WHERE ID=1');
        if(!sql.next() || sql.getValueOf('NOTE')!=='Ab大阪') throw Error('SQL saw pending A');
        const write=factory('Update','W4_ROW'); write.addKeyValue('ID',2); write.setValueOf('NOTE','named S');
        if(write.execute()!==1) throw Error('named write');
        const carrier=write.getSqlText();
        const replay=factory(carrier);
        if(replay.getSqlText()!==carrier || replay.execute()!==1) throw Error('replay write');
        const n=factory('Count','W4_ROW'); n.addKeyValue('ID',2);
        const count=n.getSqlText();
        if(factory(count).execute()!==1 || factory(String(count))!==null || factory(new String(String(count)))!==null)
          throw Error('replay origin');
        if(factory("UPDATE W4_ROW SET NOTE='raw S' WHERE ID=3").execute()!==1) throw Error('raw write');
        if(factory("INSERT INTO W4_ROW (ID,CATEGORY,AMOUNT) VALUES(6,'X',1),(3,'Y',2)").execute()!==-1)
          throw Error('constraint result');
        instance.returnMap.put('INDEPENDENT','delivered');
        ${rewind === 'rollback' ? 'instance.rollback();' : rewind === 'setter' ? 'instance.setErrorAndCloseFunction();' : "instance.callFunction('MISSING');"}
      `,
        },
      ];
      document.functions.push(fn);
    });
    const port = new SqliteSessionWorkspacePort(join(f.store.root, f.id, 'data.sqlite3'), f.id);
    const session = {
      projectId: f.id,
      sessionId: f.state.id,
      definitionId: f.document.id,
      definitionRevision: 1,
    };
    const coordinator = new ApplicationTransactionCoordinator<
      DatabaseSync,
      WorkspaceOperator,
      WorkspaceOperatorResult
    >(port, session);
    port.register(session, false, (db) => bindWorkspaceSession(db, f.state, f.document));
    const receipts: WorkspaceIndependentReceipt[] = [];
    const audits = () => f.db.prepare('SELECT count(*) AS n FROM xtea_app_history').get()!.n;
    const data = (id: number) =>
      f.db.prepare(`SELECT NOTE FROM ${f.physical} WHERE ID=?`).get(id)?.NOTE;
    const version = (id: number) =>
      f.db
        .prepare('SELECT token FROM xtea_app_versions WHERE table_id=? AND record_key=?')
        .get(f.table.id, JSON.stringify([String(id)]))?.token;
    const initialAudit = Number(audits());
    const independentOperators = createIndependentOperators(port, coordinator, (receipt) => {
      receipts.push(receipt);
      // Separate SQLite client while the private owner still has pending A.
      expect(data(1)).toBe('Ab大阪');
      expect(version(1)).toBeUndefined();
      expect(data(receipts.length === 3 ? 3 : 2)).toBe(receipts.length === 3 ? 'raw S' : 'named S');
      expect(version(receipts.length === 3 ? 3 : 2)).toEqual(expect.any(String));
      expect(audits()).toBe(initialAudit + receipts.length);
    });
    try {
      const root = new BorrowedXf000Execution(
        {
          coordinator,
          document: f.document,
          authorize: () => {},
          classifyOperator: classifyTableOperatorConstruction,
          independentOperators,
        },
        'INDEPENDENT',
        {},
      );
      const outcome = await root.start();
      expect(
        outcome.kind,
        outcome.kind === 'failed' ? outcome.error.stack + '\n' + String(outcome.error.cause) : '',
      ).toBe('returned');
      if (outcome.kind !== 'returned') return;
      expect(
        outcome.result.returnMap,
        JSON.stringify({ logs: outcome.logs, diagnostics: outcome.diagnostics, receipts }),
      ).toMatchObject({
        INDEPENDENT: 'delivered',
        RETURN_CODE: rewind === 'rollback' ? '00' : '99',
      });
      expect(outcome.receipts).toEqual([]);
      expect(outcome.logs).toEqual([expect.stringContaining('primary-key')]);
      expect(receipts.map(({ changedRows, auditRows }) => [changedRows, auditRows])).toEqual([
        [1, 1],
        [1, 1],
        [1, 1],
      ]);
      expect(data(1)).toBe('Ab大阪');
      expect(data(6)).toBeUndefined();
      const retry = independentOperators(
        () => 'startup',
        () => {},
      );
      expect(
        retry.execute(
          receipts[0]!.statementId,
          {
            functionId: 'INDEPENDENT',
            input: {
              operation: 'update',
              table: f.table.id,
              order: '',
              fields: '',
              distinct: false,
              keys: [],
              values: { NOTE: 'must not execute' },
            },
          },
          () => {},
        ),
      ).toBe(1);
      expect(receipts).toHaveLength(3);
      expect(audits()).toBe(initialAudit + 3);
      expect(data(2)).toBe('named S');
    } finally {
      port.close();
      f.db.close();
      rmSync(f.store.root, { recursive: true, force: true });
    }
  },
  30000,
);

test.each(['isolate', 'inspection', 'persistence'] as const)(
  'W4 %s faults cannot be caught into commit',
  async (fault) => {
    const f = fixture('W4', (document) => {
      const root = newFunction('FAULT', document.tables[0]!, 'XF000');
      root.table = '';
      root.scripts = [
        {
          id: 'run',
          name: 'run',
          event: 'execute',
          phase: '',
          attributes: {},
          text: `
      const manual=instance.createTableOperator('Update','W4_ROW');
      manual.addKeyValue('ID',1); manual.setValueOf('NOTE','pending'); manual.execute();
      try {
        const op=session.createTableOperator('${fault === 'persistence' ? 'Update' : 'Count'}','W4_ROW');
        op.addKeyValue('ID',2);
        ${fault === 'persistence' ? "op.setValueOf('NOTE','never');" : ''}
        op.execute();
      } catch (e) {}
      instance.commit();
    `,
        },
      ];
      document.functions.push(root);
    });
    const path = join(f.store.root, f.id, 'data.sqlite3');
    const port = new SqliteSessionWorkspacePort(path, f.id);
    const session = {
      projectId: f.id,
      sessionId: f.state.id,
      definitionId: f.document.id,
      definitionRevision: 1,
    };
    port.register(session, false, (view) => bindWorkspaceSession(view, f.state, f.document));
    const coordinator = new ApplicationTransactionCoordinator<
      DatabaseSync,
      WorkspaceOperator,
      WorkspaceOperatorResult
    >(port, session);
    const publish = vi.fn();
    const inspect = port.inspectIndependent.bind(port);
    const failure = new Error('injected ' + fault + ' failure');
    const spy =
      fault === 'isolate'
        ? vi.spyOn(isolatedReads, 'runBoundedOperatorRead').mockImplementationOnce(() => {
            throw failure;
          })
        : fault === 'inspection'
          ? vi.spyOn(port, 'inspectIndependent').mockImplementationOnce((id, origin, auth) =>
              inspect(id, origin, auth, () => {
                throw failure;
              }),
            )
          : undefined;
    let checkpoints = 0;
    const snapshot = () => [
      f.db.prepare(`SELECT * FROM ${f.physical}`).all(),
      ...['xtea_app_history', 'xtea_app_versions', 'xtea_workspace_receipts'].map((table) =>
        f.db.prepare('SELECT * FROM ' + table).all(),
      ),
    ];
    const before = snapshot();
    try {
      const root = new BorrowedXf000Execution(
        {
          document: f.document,
          coordinator,
          classifyOperator: classifyTableOperatorConstruction,
          independentOperators: createIndependentOperators(port, coordinator, publish),
          authorize: (phase) => {
            if (phase === 'commit') {
              checkpoints++;
              if (fault === 'persistence') throw failure;
            }
          },
        },
        'FAULT',
        {},
      );
      const result = await root.start();
      expect(result.kind).toBe('failed');
      expect(checkpoints).toBe(fault === 'persistence' ? 1 : 0);
      expect(spy?.mock.calls.length ?? 1).toBe(1);
      expect(snapshot()).toEqual(before);
      expect(publish).not.toHaveBeenCalled();
    } finally {
      spy?.mockRestore();
      port.close();
      f.db.close();
      rmSync(f.store.root, { recursive: true, force: true });
    }
  },
);

test('FIX-1124c 1c read rejection retains relation and retries only the selected SQL', () => {
  const { db, run, table } = fixture('TypedRead');
  const path = String(db.prepare('PRAGMA database_list').get()!.file) + '.diagnostics';
  const store = new StatementDiagnosticStore(path);
  const record = store.createRecord();
  const unbind = bindOperatorStatementTurn(
    db,
    Object.freeze({ policy: privateOperatorStatementPolicy(db), record }),
  );
  try {
    expect(
      run(`
      const id='${table.id}';
      const bad='SELECT ID FROM '+id+' ORDER BY 99';
      const invalid=session.createTableOperator(bad);
      const rejected=invalid.execute(), next=invalid.next();
      const retained=instance.createTableOperator('Select',id); retained.setSqlText('SELECT ID FROM '+id+' ORDER BY ID');
      retained.execute(); retained.setSqlText(bad);
      const retainedCount=retained.execute(), oldNext=retained.next(), kept=retained.getValueOf('ID');
      const count=instance.createTableOperator('Count',id); count.setSqlText(bad);
      const e=instance.createTableEvaluator(id); e.setOrderBy('ABSENT_COLUMN');
      const ec=e.select(); e.setOrderBy('ID'); const en=e.next();
      session.setAttribute('Result',JSON.stringify([rejected,next, retainedCount,oldNext,kept,count.execute(),count.next(),ec,en]));
    `),
    ).toEqual([-1, false, -1, true, '1', -1, false, -1, false]);
    const history = store.read(record.id);
    expect(history.map(({ reason }) => reason)).toEqual([
      ...Array(4).fill('order-column-position'),
      ...Array(2).fill('order-column-not-found'),
      'order-column-position',
    ]);
    expect(new Set(history.map(({ id }) => id)).size).toBe(7);
    expect(store.read(record.id, history[2]!.attempt)).toEqual(history.slice(3));
    transaction(db, () => {
      expect(
        run(`
        const e=instance.createTableEvaluator('${table.id}'); e.addKeyValue('ID',5);
        const before=e.select();
        instance.createTableOperator("UPDATE ${table.id} SET NOTE='fresh' WHERE ID=5").execute();
        const found=e.next(), label=e.getFieldOf('${table.id}_NOTE').getValue(), exhausted=e.next();
        session.setAttribute('Result',JSON.stringify([before,found,label,exhausted]));
      `),
      ).toEqual([1, true, 'fresh', false]);
      expect(
        run(`
        const e=instance.createTableEvaluator('${table.id}'); e.addKeyValue('ID',6);
        const before=e.select(), empty=e.next();
        instance.createTableOperator("INSERT INTO ${table.id} (ID,CATEGORY,AMOUNT,NOTE) VALUES (6,'A',0,'inserted')").execute();
        const found=e.next(), label=e.getFieldOf('${table.id}_NOTE').getValue(), exhausted=e.next();
        session.setAttribute('Result',JSON.stringify([before,empty,found,label,exhausted]));
      `),
      ).toEqual([0, false, true, 'inserted', false]);
    });
  } finally {
    unbind();
    db.close();
    store.close();
  }
});

test('FIX-1124c 1c r1: a private Count distinguishes no result row from a zero aggregate', () => {
  const { db, run, table } = fixture('CountReplacement');
  const store = new StatementDiagnosticStore(':memory:');
  const record = store.createRecord();
  const id = table.id;
  const probe = (replay: boolean) =>
    run(`
    const count=session.createTableOperator('Count','${id}');
    count.setSqlText('SELECT ID FROM ${id} WHERE 1=0');
    const missing=count.execute();
    count.setSqlText('SELECT COUNT(*) FROM ${id} WHERE 1=0');
    const zero=count.execute();
    const values=[missing,zero,count.next()];
    ${
      replay
        ? `
      const source=instance.createTableOperator('Select','${id}');
      source.setSelectFields('ID'); source.addWhere('1=0');
      count.setSqlText(source.getSqlText()); values.push(count.execute());
    `
        : ''
    }
    session.setAttribute('Result',JSON.stringify(values));
  `);
  try {
    expect(probe(false)).toEqual([0, 0, false]); // Legacy oracle.
    const unbind = bindOperatorStatementTurn(
      db,
      Object.freeze({ policy: privateOperatorStatementPolicy(db), record }),
    );
    try {
      expect(probe(true)).toEqual([-1, 0, false, -1]);
      expect(store.read(record.id)).toEqual([]);
    } finally {
      unbind();
    }
  } finally {
    db.close();
    store.close();
  }
});

test('main-only operator reads remain authorized in a mixed document without reading an imported sub-DB copy', () => {
  const { db, run, document, table, companion, physical, reference } = fixture('Mixed');
  try {
    companion.attributes.DB = 'RemoteLookup';
    db.prepare('UPDATE xtea_table_bindings SET definition=? WHERE document=? AND table_id=?').run(
      JSON.stringify(companion),
      document.id,
      companion.id,
    );
    const main = db.prepare('SELECT * FROM ' + physical + ' ORDER BY ID').all();
    const other = db.prepare('SELECT * FROM ' + reference + ' ORDER BY ID').all();
    expect(
      run(
        `op.addKeyValue('ID',1);op.next();session.setAttribute('Result',JSON.stringify(op.getValueOf('NOTE')));`,
      ),
    ).toBe('Ab大阪');
    expect(
      run(
        `op.setSqlText('SELECT ID FROM ${table.id} WHERE ID=2');op.next();session.setAttribute('Result',JSON.stringify(op.getValueOf('ID')));`,
      ),
    ).toBe('2');
    expect(
      run(
        `const count=instance.createTableOperator('Count','${table.id}');session.setAttribute('Result',JSON.stringify(count.execute()));`,
      ),
    ).toBe(5);
    const fallback = observeUnparsedDecimalReads(db, document);
    fallback.onRead(physicalTable(db, document.id, table.id), 'AMOUNT');
    expect(fallback.assert).toThrow(/DECIMAL/);
    for (const sql of [
      `SELECT ID FROM ${companion.id}`,
      `SELECT a.ID FROM ${table.id} a JOIN ${companion.id} b ON a.ID=b.ID`,
      `SELECT ID FROM ${table.id} WHERE ID IN (SELECT ID FROM ${companion.id})`,
      `SELECT token FROM xtea_app_versions`,
      `ATTACH DATABASE ':memory:' AS evil`,
      `PRAGMA writable_schema=ON`,
    ])
      expect(() => run(`op.setSqlText(${JSON.stringify(sql)});op.execute();`)).toThrow();
    for (const op of ['Insert', 'Update', 'Delete']) {
      expect(() =>
        run(`instance.createTableOperator('${op}','${companion.id}').execute();`),
      ).toThrow(/RemoteLookup.*Mixed_REF/);
    }
    db.exec('BEGIN IMMEDIATE');
    db.prepare('INSERT INTO ' + physical + ' (ID,CATEGORY,AMOUNT,NOTE) VALUES (?,?,?,?)').run(
      6,
      'A',
      '1.00',
      'uncommitted main',
    );
    expect(
      run(
        `op.setSqlText('SELECT NOTE FROM ${table.id} WHERE ID=6');op.next();session.setAttribute('Result',JSON.stringify(op.getValueOf('NOTE')));`,
      ),
    ).toBe('uncommitted main');
    const write = `UPDATE ${companion.id} SET TAG='bad'`;
    expect(() => run(`instance.createTableOperator(${JSON.stringify(write)}).execute();`)).toThrow(
      /RemoteLookup.*Mixed_REF/,
    );
    db.exec('ROLLBACK');
    expect(db.prepare('SELECT * FROM ' + physical + ' ORDER BY ID').all()).toEqual(main);
    expect(db.prepare('SELECT * FROM ' + reference + ' ORDER BY ID').all()).toEqual(other);
    expect(db.prepare('SELECT COUNT(*) n FROM xtea_app_history').get()!.n).toBe(0);
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
    db.close();
  }
});

test('TableOperator projects columns, sorts by multiple fields, preserves decimal precision and resets cursors', () => {
  for (const prefix of ['LEDGER', 'Different']) {
    const { db, run } = fixture(prefix);
    try {
      expect(
        run(`
        const before = [op.getRowCount(), op.getValueOf('ID'), op.previous()];
        op.setSelectFields('ID,AMOUNT'); op.setOrderBy('CATEGORY asc, AMOUNT DESC');
        const count = op.execute(); const ids = []; const amounts = [];
        while (op.next()) { ids.push(op.getValueOf('ID')); amounts.push(String(op.getValueOf('AMOUNT'))); }
        op.next(); op.previous(); const last = op.getValueOf('ID');
        op.resetCursor(); const reset = op.getValueOf('ID'); op.next();
        session.setAttribute('Result', JSON.stringify({ before, count, ids, amounts, last, reset, first: op.getValueOf('ID') }));
      `),
      ).toEqual({
        before: [0, '', false],
        count: 5,
        ids: ['2', '1', '4', '3', '5'],
        amounts: [
          '999999999999999999.13',
          '999999999999999999.12',
          '-2.00',
          '-999999999999999999.13',
          '0.00',
        ],
        last: '5',
        reset: null,
        first: '2',
      });
      expect(
        run(
          `op.next(); session.setAttribute('Result', JSON.stringify(op.getValueOf('UPDCOUNTER')));`,
        ),
      ).toBe('0');
      expect(() => run(`op.setSelectFields('ID'); op.next(); op.getValueOf('AMOUNT');`)).toThrow(
        '取得結果に項目がありません',
      );
      expect(() => run(`op.setSelectFields('VIRTUAL'); op.execute();`)).toThrow(
        '物理項目がありません',
      );
    } finally {
      db.close();
    }
  }
});

test('raw CHAR padding/Unicode remain stored while native generated and explicit SQL getters use Java String.trim', () => {
  const { db, run, table, physical } = fixture('TrimContract');
  try {
    const raw = ' \t日本e\u0301\u{2000b}\r\n ';
    const unicodeSpaces = '\u00a0\u3000日本\u3000\u00a0';
    db.prepare('UPDATE ' + physical + ' SET CATEGORY=?, NOTE=? WHERE ID=1').run(' A   ', raw);
    db.prepare('UPDATE ' + physical + ' SET NOTE=? WHERE ID=2').run(unicodeSpaces);
    for (const explicit of [false, true]) {
      const select = explicit
        ? `op.setSqlText('SELECT CATEGORY,NOTE,DAY FROM ${table.id} ORDER BY ID');`
        : 'op.setOrderBy("ID");';
      expect(
        run(
          `${select} op.next(); const first=[op.getValueOf('CATEGORY'),op.getValueOf('NOTE')]; op.next(); session.setAttribute('Result',JSON.stringify([first,op.getValueOf('NOTE'),op.getValueOf('DAY')]));`,
        ),
      ).toEqual([['A', '日本e\u0301\u{2000b}'], unicodeSpaces, '']);
    }
    expect(db.prepare('SELECT CATEGORY,NOTE FROM ' + physical + ' WHERE ID=1').get()).toMatchObject(
      { CATEGORY: ' A   ', NOTE: raw },
    );
  } finally {
    db.close();
  }
});

test('TableOperator typed comparisons and explicit AND/OR grouping use bound values without losing large decimals', () => {
  const { db, run, table } = fixture();
  try {
    expect(
      run(`
      op.addKeyValue('(', 'AMOUNT >', '999999999999999999.12', 'OR');
      op.addKeyValue('', 'AMOUNT <', '-2.00', ')');
      op.addKeyValue('CATEGORY !=', 'C');
      op.setOrderBy('AMOUNT ASC'); const ids=[];
      while (op.next()) ids.push(op.getValueOf('ID'));
      session.setAttribute('Result', JSON.stringify(ids));
    `),
    ).toEqual(['3', '2']);
    expect(
      run(
        `op.addKeyValue('CATEGORY', "'A'"); session.setAttribute('Result', JSON.stringify(op.execute()));`,
      ),
    ).toBe(2);
    expect(
      run(
        `const count=session.createTableOperator('Count','${table.id}'); count.addKeyValue('AMOUNT >=','0'); session.setAttribute('Result',JSON.stringify(count.execute()));`,
      ),
    ).toBe(3);
    expect(
      run(
        `op.addKeyValue('NOTE', "O'Brien"); session.setAttribute('Result',JSON.stringify(op.execute()));`,
      ),
    ).toBe(1);
    expect(
      run(
        `op.addKeyValue('NOTE', "' OR 1=1 --"); session.setAttribute('Result',JSON.stringify(op.execute()));`,
      ),
    ).toBe(0);
    expect(() => run(`op.addKeyValue('OR 1=1 --','ID',1,''); op.execute();`)).toThrow(
      'AND・OR・括弧',
    );
    expect(() => run(`op.addKeyValue('(', 'ID',1,''); op.execute();`)).toThrow('完結');
    expect(() => run(`op.setOrderBy('ID; DROP TABLE any'); op.execute();`)).toThrow('物理項目');
    expect(() => run(`op.setSelectFields('COUNT(*)'); op.execute();`)).toThrow('物理項目');
    expect(
      run(`op.addWhere('ID=1'); session.setAttribute('Result',JSON.stringify(op.execute()));`),
    ).toBe(1);
    expect(
      run(
        `op.addKeyValue('LIKE',null); session.setAttribute('Result',JSON.stringify(op.execute()));`,
      ),
    ).toBe(5);
  } finally {
    db.close();
  }
});

test('TableOperator distinct, nullable dates and case-sensitive LIKE preserve their declared meaning', () => {
  const { db, run, insert } = fixture();
  try {
    expect(
      run(
        `op.setDistinctFields('CATEGORY'); op.setOrderBy('CATEGORY DESC'); const values=[]; while(op.next()) values.push(op.getValueOf('CATEGORY')); session.setAttribute('Result',JSON.stringify(values));`,
      ),
    ).toEqual(['C', 'B', 'A']);
    expect(
      run(
        `op.setDistinctFields('CATEGORY'); op.setSelectFields('ID'); session.setAttribute('Result',JSON.stringify(op.execute()));`,
      ),
    ).toBe(5);
    expect(() =>
      run(`op.setDistinctFields('CATEGORY'); op.setOrderBy('ID'); op.execute();`),
    ).toThrow('DISTINCT');
    expect(
      run(
        `op.addKeyValue('DAY',''); op.setOrderBy('ID'); op.next(); session.setAttribute('Result',JSON.stringify({count:op.getRowCount(),value:op.getValueOf('DAY')}));`,
      ),
    ).toEqual({ count: 3, value: '' });
    expect(
      run(
        `op.addKeyValue('DAY !=',''); session.setAttribute('Result',JSON.stringify(op.execute()));`,
      ),
    ).toBe(2);
    expect(
      run(
        `op.addKeyValue('NOTE LIKE','Ab%'); session.setAttribute('Result',JSON.stringify(op.execute()));`,
      ),
    ).toBe(1);
    expect(
      run(
        `op.addKeyValue('NOTE LIKE','_b大阪'); session.setAttribute('Result',JSON.stringify(op.execute()));`,
      ),
    ).toBe(2);
    expect(
      run(
        `op.addKeyValue('NOTE LIKE','a[*?]'); session.setAttribute('Result',JSON.stringify(op.execute()));`,
      ),
    ).toBe(1);
    insert.run(6, 'C    ', '-0.00', null, null);
    expect(
      run(
        `op.setDistinctFields('AMOUNT'); session.setAttribute('Result',JSON.stringify(op.execute()));`,
      ),
    ).toBe(5);
  } finally {
    db.close();
  }
});

test('TableOperator refuses result truncation and still supports full Count results', () => {
  const { db, run, insert, table } = fixture();
  try {
    transaction(db, () => {
      for (let id = 6; id <= 1001; id++) insert.run(id, 'A    ', '0.00', null, null);
    });
    expect(run(`session.setAttribute('Result',JSON.stringify(op.execute()));`)).toBe(1001);
    expect(
      run(
        `op.addKeyValue('ID <=',1000); session.setAttribute('Result',JSON.stringify(op.execute()));`,
      ),
    ).toBe(1000);
    expect(
      run(
        `const count=session.createTableOperator('Count','${table.id}'); session.setAttribute('Result',JSON.stringify(count.execute()));`,
      ),
    ).toBe(1001);
    expect(() =>
      run(
        `const update=session.createTableOperator('Update','${table.id}'); update.addValue('NOTE','変更'); update.execute();`,
      ),
    ).toThrow('トランザクション');
  } finally {
    db.close();
  }
});

test('SQL reads, WHERE expressions, cursor positioning and re-execution use application definitions', () => {
  for (const prefix of ['Alpha', 'Beta']) {
    const { db, run, table, insert, physical } = fixture(prefix);
    try {
      expect(
        run(`const q=session.createTableOperator("SELECT DISTINCT CATEGORY FROM ${table.id} WHERE (AMOUNT > 0 OR NOTE IS NULL) AND ID <= 5 ORDER BY CATEGORY DESC");
        const sql=q.getSqlText(); const n=q.execute(); q.setCursorAt(1); const middle=q.getValueOf('CATEGORY');
        const has=q.hasValueOf('${table.id}','CATEGORY'); const wrong=q.hasValueOf('x','CATEGORY');
        q.setCursorAt(99); const after=q.previous(); const last=q.getValueOf('CATEGORY');
        q.resetCursor(); const first=q.next() && q.getValueOf('CATEGORY');
        session.setAttribute('Result',JSON.stringify({sql,n,middle,has,wrong,after,last,first}));`),
      ).toEqual({
        sql: `SELECT DISTINCT CATEGORY FROM ${table.id} WHERE (AMOUNT > 0 OR NOTE IS NULL) AND ID <= 5 ORDER BY CATEGORY DESC`,
        n: 2,
        middle: 'A',
        has: true,
        wrong: false,
        after: false,
        last: null,
        first: 'C',
      });
      expect(
        run(`const named=instance.createTableOperator('Select','${table.id}');
          named.setSelectFields('ID'); named.addWhere('ID = 2');
          const replay=named.getSqlText(); named.addWhere('ID = 1');
          const q=instance.createTableOperator(replay);
          const count=instance.createTableOperator('Count','${table.id}'); count.addWhere('ID <= 2');
          const same=instance.createTableOperator('Select','${table.id}'); same.setSqlText(replay);
          session.setAttribute('Result',JSON.stringify([q.next(),q.getValueOf('ID'),instance.createTableOperator(count.getSqlText()).execute(),same.next(),same.getValueOf('ID')]));`),
      ).toEqual([true, '2', 2, true, '2']);
      expect(
        run(
          `op.setSqlText('SELECT COUNT(*) AS N FROM ${table.id} WHERE DAY IS NULL'); const n=op.execute(); op.next(); session.setAttribute('Result',JSON.stringify([n,op.getValueOf('N')]));`,
        ),
      ).toEqual([1, '3']);
      expect(
        run(
          `op.setSqlText(${JSON.stringify(`SELECT ID FROM ${table.id} WHERE NOTE = 'O''Brien'`)}); session.setAttribute('Result',JSON.stringify(op.execute()));`,
        ),
      ).toBe(1);
      expect(
        run(
          `op.addKeyValue('CATEGORY','A'); op.addWhere('ID >= 2'); session.setAttribute('Result',JSON.stringify(op.execute()));`,
        ),
      ).toBe(1);
      expect(
        run(
          `op.setSqlText('SELECT ID FROM ${table.id} WHERE ID=999'); op.addKeyValue('ID',1); session.setAttribute('Result',JSON.stringify([op.getSqlText(),op.execute()]));`,
        ),
      ).toEqual([`select * from ${table.id} where  ID = '1' `, 1]);
      expect(
        run(`op.setSqlText('SELECT ID FROM ${table.id} ORDER BY ID'); op.execute(); op.next(); const first=op.getValueOf('ID');
        op.execute(); op.next(); session.setAttribute('Result',JSON.stringify([first,op.getValueOf('ID')]));`),
      ).toEqual(['1', '1']);
      for (const sql of [
        `SELECT * FROM xtea_app_versions`,
        `SELECT ID FROM ${table.id}; DELETE FROM ${table.id}`,
        `SELECT ID FROM ${table.id} WHERE ID = ?`,
        `SELECT ID FROM ${table.id} WHERE NOTE = 'x' UNION SELECT token FROM xtea_app_versions`,
      ])
        expect(() => run(`op.setSqlText(${JSON.stringify(sql)}); op.execute();`)).toThrow();
      expect(
        run(
          `op.setSqlText('SELECT ID FROM ${table.id} WHERE ID = 1 OR 1=1'); session.setAttribute('Result',JSON.stringify(op.execute()));`,
        ),
      ).toBe(5);
      expect(() =>
        transaction(db, () => {
          insert.run(8, 'E    ', '1.00', null, null);
          expect(
            run(
              `op.addWhere('ID = 8'); session.setAttribute('Result',JSON.stringify(op.execute()));`,
            ),
          ).toBe(1);
          throw new Error('rollback');
        }),
      ).toThrow('rollback');
      expect(
        run(`op.addWhere('ID = 8'); session.setAttribute('Result',JSON.stringify(op.execute()));`),
      ).toBe(0);
      transaction(db, () => {
        insert.run(7, 'D    ', '1.00', null, null);
        expect(
          run(
            `op.addWhere('ID = 7'); session.setAttribute('Result',JSON.stringify(op.execute()));`,
          ),
        ).toBe(1);
      });
      expect(db.prepare('SELECT COUNT(*) AS n FROM ' + physical).get()!.n).toBe(6);
    } finally {
      db.close();
    }
  }
});

test('DECIMAL IS and IS NOT compare NULL pairs and numeric values without IEEE-754 coercion', () => {
  const { db, run, table, physical } = fixture('NULL_DECIMAL');
  try {
    const update = db.prepare(`UPDATE ${physical} SET A=?, B=? WHERE ID=?`);
    update.run(null, null, 1);
    update.run(null, '1.00', 2);
    update.run('999999999999999999.12', '999999999999999999.12', 3);
    update.run('999999999999999999.12', '999999999999999999.13', 4);
    update.run('-0.00', '0.00', 5);
    const ids = (where: string) =>
      run(`
      const q=session.createTableOperator('SELECT ID FROM ${table.id} WHERE ${where} ORDER BY ID');
      const rows=[]; while(q.next()) rows.push(q.getValueOf('ID'));
      session.setAttribute('Result',JSON.stringify(rows));
    `);
    expect(ids('A IS B')).toEqual(['1', '3', '5']);
    expect(ids('A IS NOT B')).toEqual(['2', '4']);
    expect(ids('A IS NULL')).toEqual(['1', '2']);
    expect(ids('A IS NOT NULL')).toEqual(['3', '4', '5']);
    expect(ids('A IS 0')).toEqual(['5']);
    expect(ids('A IS NOT 0')).toEqual(['1', '2', '3', '4']);
  } finally {
    db.close();
  }
});

test('empty ROW_NUMBER is admitted; unsupported window forms refuse atomically', () => {
  const { db, run, table, physical } = fixture('DerbyWindow');
  try {
    expect(
      run(`op.setSqlText('SELECT ROW_NUMBER() OVER () AS N FROM ${table.id} ORDER BY N');
      const rows=[]; while(op.next()) rows.push(op.getValueOf('N'));
      session.setAttribute('Result',JSON.stringify(rows));`),
    ).toEqual(['1', '2', '3', '4', '5']);
    const snapshot = () =>
      [physical, 'xtea_app_history', 'xtea_app_versions'].map((name) =>
        db.prepare('SELECT * FROM ' + name + ' ORDER BY rowid').all(),
      );
    const baseline = snapshot();
    for (const expression of [
      'SUM(AMOUNT) OVER (ORDER BY ID)',
      'SUM(ID) OVER ()',
      'ROW_NUMBER() OVER (ORDER BY AMOUNT)',
      'ROW_NUMBER() OVER W',
      'ROW_NUMBER() OVER (ROWS UNBOUNDED PRECEDING)',
      'LAG(ID) OVER (ORDER BY ID)',
    ]) {
      const sql = `SELECT ${expression} AS N FROM ${table.id}`;
      expect(() =>
        transaction(db, () =>
          run(`const update=instance.createTableOperator('Update','${table.id}');
        update.addKeyValue('ID',1);update.addValue('AMOUNT','5');update.execute();
        try { op.setSqlText(${JSON.stringify(sql)});op.execute(); } catch(e) {}
        try { instance.commit(); } catch(e) {}`),
        ),
      ).toThrow(`位置 ${sql.indexOf('OVER') + 1}）`);
      expect(snapshot()).toEqual(baseline);
    }
  } finally {
    db.close();
  }
});

// Explicit NULL ordering remains valid; the corresponding frames are not Derby grammar.
test.each([
  ['ASC', 'FIRST'],
  ['ASC', 'LAST'],
  ['DESC', 'FIRST'],
  ['DESC', 'LAST'],
])(
  'explicit %s NULLS %s agrees with SQLite for small exact RANGE windows',
  (direction, placement) => {
    const { db, run, table, physical, insert } = fixture('NULL_RANGE_MATRIX');
    try {
      const update = db.prepare(`UPDATE ${physical} SET A=? WHERE ID=?`);
      transaction(db, () => {
        insert.run(6, 'C    ', '1.00', null, null);
        insert.run(7, 'C    ', '1.00', null, null);
        for (const [id, value] of [
          [1, null],
          [2, '-0.5'],
          [3, '0.5'],
          [4, '0.5'],
          [5, null],
          [6, '1.0'],
          [7, null],
        ] as const)
          update.run(value, id);
      });
      // Native REAL gives the expected ordering for these small exact values.
      const frames = [
        'UNBOUNDED PRECEDING AND 0.5 FOLLOWING',
        '0.5 PRECEDING AND UNBOUNDED FOLLOWING',
        '0.5 PRECEDING AND 0.5 FOLLOWING',
        'CURRENT ROW AND 0.5 FOLLOWING',
        '0.5 PRECEDING AND CURRENT ROW',
        'UNBOUNDED PRECEDING AND CURRENT ROW',
        'CURRENT ROW AND UNBOUNDED FOLLOWING',
        'UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING',
        '1 PRECEDING AND 0.5 PRECEDING',
        '0.5 FOLLOWING AND 1 FOLLOWING',
      ];
      const exclusions = [
        '',
        ' EXCLUDE NO OTHERS',
        ' EXCLUDE CURRENT ROW',
        ' EXCLUDE GROUP',
        ' EXCLUDE TIES',
      ];
      const guestRows = (sql: string, column: string) =>
        run(`
      const q=session.createTableOperator(${JSON.stringify(sql)}); const rows=[];
      while(q.next()) rows.push(q.getValueOf(${JSON.stringify(column)}));
      session.setAttribute('Result',JSON.stringify(rows));
    `);
      const order = `${direction} NULLS ${placement}`;
      const nativeOrder = db
        .prepare(`SELECT ID FROM ${physical} ORDER BY CAST(A AS REAL) ${order},ID`)
        .all();
      expect(guestRows(`SELECT ID FROM ${table.id} ORDER BY A ${order},ID`, 'ID'), order).toEqual(
        nativeOrder.map((row) => String(row.ID)),
      );
      for (const frame of frames)
        for (const exclusion of exclusions) {
          const range = `RANGE BETWEEN ${frame}${exclusion}`;
          const sql = `SELECT ID,SUM(ID) OVER(ORDER BY A ${order} ${range}) AS N FROM ${table.id} ORDER BY ID`;
          const native = db
            .prepare(
              `SELECT ID,SUM(ID) OVER(ORDER BY CAST(A AS REAL) ${order} ${range}) AS N FROM ${physical} ORDER BY ID`,
            )
            .all();
          expect(guestRows(sql, 'N'), `${order} ${range}`).toEqual(
            native.map((row) => (row.N == null ? '' : String(row.N))),
          );
        }
    } finally {
      db.close();
    }
  },
);

test('COUNT(ID) is a SELECT cursor, including grouped rows; only constructor COUNT(*) is scalar', () => {
  const { db, run, table } = fixture('COUNT_RESULT');
  try {
    expect(
      run(`
      const q=session.createTableOperator('SELECT COUNT(ID) AS N FROM ${table.id}');
      const count=q.execute(); const first=q.next();
      session.setAttribute('Result',JSON.stringify([count,first,q.getValueOf('N'),q.next(),q.getRowCount()]));
    `),
    ).toEqual([1, true, '5', false, 1]);
    expect(
      run(`
      const q=session.createTableOperator('SELECT CATEGORY,COUNT(ID) AS N FROM ${table.id} GROUP BY CATEGORY ORDER BY CATEGORY');
      const count=q.execute(), rows=[];
      while(q.next()) rows.push([q.getValueOf('CATEGORY'),q.getValueOf('N')]);
      session.setAttribute('Result',JSON.stringify([count,rows]));
    `),
    ).toEqual([
      3,
      [
        ['A', '2'],
        ['B', '2'],
        ['C', '1'],
      ],
    ]);
    expect(
      run(`
      const q=session.createTableOperator('SELECT COUNT(ID) AS N FROM ${table.id} GROUP BY CATEGORY ORDER BY CATEGORY');
      const rows=[]; while(q.next()) rows.push(q.getValueOf('N'));
      session.setAttribute('Result',JSON.stringify(rows));
    `),
    ).toEqual(['2', '2', '1']);
    expect(
      run(`
      const q=session.createTableOperator('SELECT COUNT(*) FROM ${table.id}');
      session.setAttribute('Result',JSON.stringify([q.execute(),q.next(),q.getRowCount()]));
    `),
    ).toEqual([5, false, 0]);
    expect(
      run(`
      const q=session.createTableOperator('Count','${table.id}');
      q.setSqlText('SELECT COUNT(ID) FROM ${table.id}');
      session.setAttribute('Result',JSON.stringify([q.execute(),q.next()]));
    `),
    ).toEqual([5, false]);
  } finally {
    db.close();
  }
});

test('relational SQL adapter resolves joins, CTEs, subqueries, expressions, aggregate and SQL NULL/precedence', () => {
  for (const prefix of ['RelationalA', 'RelationalB']) {
    const { db, run, table, companion } = fixture(prefix);
    const t = table.id,
      r = companion.id;
    const sql = (query: string) =>
      run(
        `const q=session.createTableOperator(${JSON.stringify(query)}); const rows=[]; while(q.next()) rows.push([q.getValueOf('ID'),q.getValueOf('TAG')]); session.setAttribute('Result',JSON.stringify(rows));`,
      );
    try {
      expect(
        sql(
          `SELECT a.ID AS ID, coalesce(b.TAG,'?') AS TAG FROM ${t} a LEFT JOIN ${r} b ON a.ID=b.ID WHERE a.ID IN (1,2,4) ORDER BY a.ID DESC`,
        ),
      ).toEqual([
        ['4', 'four'],
        ['2', 'two'],
        ['1', '?'],
      ]);
      expect(
        sql(
          `SELECT x.ID AS ID, x.TAG AS TAG FROM (SELECT a.ID AS ID, b.TAG AS TAG FROM ${t} a JOIN ${r} b ON a.ID=b.ID WHERE a.ID BETWEEN 2 AND 4) x WHERE x.TAG IS NOT NULL ORDER BY x.ID`,
        ),
      ).toEqual([
        ['2', 'two'],
        ['4', 'four'],
      ]);
      expect(
        sql(
          `WITH x AS (SELECT a.ID AS ID, b.TAG AS TAG FROM ${t} a JOIN ${r} b ON a.ID=b.ID) SELECT ID,TAG FROM x WHERE NOT (ID < 3) ORDER BY ID`,
        ),
      ).toEqual([['4', 'four']]);
      expect(sql(`SELECT ${t}.ID AS ID, 'alias' AS TAG FROM ${t} ${t} WHERE ${t}.ID=1`)).toEqual([
        ['1', 'alias'],
      ]);
      expect(
        sql(`WITH x(ID,TAG) AS (SELECT ID,'cte' FROM ${t}) SELECT ID,TAG FROM x WHERE ID=1`),
      ).toEqual([['1', 'cte']]);
      expect(
        sql(
          `WITH ${t}(ID,TAG) AS (SELECT ID,'shadow' FROM ${r}) SELECT ID,TAG FROM ${t} WHERE ID=2`,
        ),
      ).toEqual([['2', 'shadow']]);
      expect(
        sql(
          `SELECT x.ID AS ID, 'nested' AS TAG FROM (WITH x(ID) AS (SELECT ID FROM ${r}) SELECT ID FROM x) x WHERE x.ID=2`,
        ),
      ).toEqual([['2', 'nested']]);
      expect(
        sql(
          `SELECT ${t}.ID AS ID, 'derived' AS TAG FROM (SELECT ID FROM ${r}) ${t} WHERE ${t}.ID=2`,
        ),
      ).toEqual([['2', 'derived']]);
      expect(
        sql(
          `WITH x(ID) AS (SELECT ID FROM ${t}) SELECT o.ID AS ID, 'scoped' AS TAG FROM x o WHERE o.ID NOT IN (SELECT ID FROM (WITH x(ID) AS (SELECT ID FROM ${r}) SELECT ID FROM x)) ORDER BY o.ID LIMIT 1`,
        ),
      ).toEqual([['1', 'scoped']]);
      expect(
        run(
          `op.setSqlText('SELECT CATEGORY,COUNT(*) AS N,SUM(ID) AS TOTAL FROM ${t} GROUP BY CATEGORY HAVING COUNT(*) > 1 ORDER BY CATEGORY'); const rows=[]; while(op.next()) rows.push([op.getValueOf('CATEGORY'),op.getValueOf('N'),op.getValueOf('TOTAL')]); session.setAttribute('Result',JSON.stringify(rows));`,
        ),
      ).toEqual([
        ['A', '2', '3'],
        ['B', '2', '7'],
      ]);
      expect(
        run(
          `op.setSqlText('SELECT ID FROM ${t} WHERE ID = 1 OR ID = 2 AND ID = 3'); session.setAttribute('Result',JSON.stringify(op.execute()));`,
        ),
      ).toBe(1);
      expect(
        run(
          `op.addKeyValue('ID >',2); op.addWhere('ID=1 OR ID=4'); session.setAttribute('Result',JSON.stringify(op.execute()));`,
        ),
      ).toBe(1);
      expect(
        run(
          `op.setSqlText('SELECT COUNT(*) AS N FROM ${t} WHERE ID IN (1,2)'); const n=op.execute(); op.next(); session.setAttribute('Result',JSON.stringify([n,op.getValueOf('N')]));`,
        ),
      ).toEqual([1, '2']);
      expect(
        run(
          `op.setSqlText('SELECT ID FROM ${t} WHERE AMOUNT > 999999999999999999.12'); session.setAttribute('Result',JSON.stringify(op.execute()));`,
        ),
      ).toBe(1);
      expect(
        run(
          `op.setSqlText('SELECT ID,AMOUNT FROM ${t} ORDER BY AMOUNT DESC'); const ids=[]; while(op.next()) ids.push(op.getValueOf('ID')); session.setAttribute('Result',JSON.stringify(ids));`,
        ),
      ).toEqual(['2', '1', '5', '4', '3']);
      expect(
        run(
          `op.setSqlText('SELECT ID FROM ${t} WHERE NOTE = NULL'); session.setAttribute('Result',JSON.stringify(op.execute()));`,
        ),
      ).toBe(0);
      expect(
        run(
          `op.setSqlText('SELECT ID FROM ${t} WHERE NOTE <> NULL'); session.setAttribute('Result',JSON.stringify(op.execute()));`,
        ),
      ).toBe(0);
      expect(
        run(
          `op.setSqlText('SELECT ID FROM ${t} WHERE NOTE IS NULL'); session.setAttribute('Result',JSON.stringify(op.execute()));`,
        ),
      ).toBe(1);
      expect(
        run(
          `op.setSqlText('SELECT ID FROM ${t} WHERE EXISTS (SELECT 1 FROM ${r} b WHERE b.ID = ${t}.ID)'); session.setAttribute('Result',JSON.stringify(op.execute()));`,
        ),
      ).toBe(2);
      expect(() =>
        run(`op.setSqlText('SELECT token FROM xtea_app_versions'); op.execute();`),
      ).toThrow();
      expect(() =>
        run(
          `op.setSqlText(${JSON.stringify(`SELECT load_extension('x') FROM ${t}`)}); op.execute();`,
        ),
      ).toThrow();
    } finally {
      db.close();
    }
  }
});

test('typed SQL decimal semantics are scope-aware and exact for comparisons, sorting, aggregates and expressions', () => {
  for (const prefix of ['MoneyAlpha', 'MoneyBeta']) {
    const { db, run, insert, table, companion, reference } = fixture(prefix);
    const t = table.id,
      r = companion.id;
    db.prepare('UPDATE ' + reference + ' SET AMOUNT=? WHERE ID=?').run('9', 2);
    db.prepare('UPDATE ' + reference + ' SET AMOUNT=? WHERE ID=?').run('12', 4);
    const query = (sql: string, columns: string[]) =>
      run(
        `op.setSqlText(${JSON.stringify(sql)}); const found=[]; while(op.next()) found.push(${JSON.stringify(columns)}.map(id=>{const value=op.getValueOf(id);return value!==null && typeof value==='object'?String(value):value;})); session.setAttribute('Result',JSON.stringify(found));`,
      );
    try {
      expect(query(`SELECT ID FROM ${t} WHERE AMOUNT > -2 ORDER BY ID`, ['ID'])).toEqual([
        ['1'],
        ['2'],
        ['5'],
      ]);
      expect(
        query(`SELECT ID FROM ${t} WHERE AMOUNT+(0.01+0.02)>999999999999999999.14 ORDER BY ID`, [
          'ID',
        ]),
      ).toEqual([['1'], ['2']]);
      expect(query(`SELECT ID FROM ${t} WHERE AMOUNT ORDER BY ID`, ['ID'])).toEqual([
        ['1'],
        ['2'],
        ['3'],
        ['4'],
      ]);
      expect(query(`SELECT ID FROM ${t} WHERE AMOUNT IS 0`, ['ID'])).toEqual([['5']]);
      expect(
        query(`SELECT ID FROM ${t} WHERE "AMOUNT" BETWEEN -2 AND 0 ORDER BY ID`, ['ID']),
      ).toEqual([['4'], ['5']]);
      expect(
        query(`SELECT ID FROM ${t} WHERE AMOUNT NOT BETWEEN -2 AND 0 ORDER BY ID`, ['ID']),
      ).toEqual([['1'], ['2'], ['3']]);
      expect(
        query(`SELECT ID FROM ${t} WHERE AMOUNT IN (-2, 999999999999999999.13) ORDER BY ID`, [
          'ID',
        ]),
      ).toEqual([['2'], ['4']]);
      expect(query(`SELECT AMOUNT FROM ${t} ORDER BY 1`, ['AMOUNT'])).toEqual([
        ['-999999999999999999.13'],
        ['-2.00'],
        ['0.00'],
        ['999999999999999999.12'],
        ['999999999999999999.13'],
      ]);
      expect(
        query(`SELECT AMOUNT+0.01 AS V FROM ${t} WHERE V>999999999999999999.13`, ['V']),
      ).toEqual([['999999999999999999.14']]);
      expect(
        query(`SELECT AMOUNT AS CATEGORY FROM ${t} WHERE CATEGORY LIKE 'B%' ORDER BY CATEGORY`, [
          'CATEGORY',
        ]),
      ).toEqual([['-999999999999999999.13'], ['-2.00']]);
      expect(query(`SELECT ID FROM ${t} ORDER BY CATEGORY, AMOUNT`, ['ID'])).toEqual([
        ['1'],
        ['2'],
        ['3'],
        ['4'],
        ['5'],
      ]);
      expect(query(`SELECT ID FROM ${r} WHERE AMOUNT < '9'`, ['ID'])).toEqual([['4']]);
      expect(
        query(`SELECT a.ID AS ID FROM ${t} a JOIN ${r} b ON a.ID=b.ID WHERE a.AMOUNT > b.AMOUNT`, [
          'ID',
        ]),
      ).toEqual([['2']]);
      expect(
        query(
          `SELECT a.ID AS ID FROM ${t} a JOIN ${r} b ON a.ID=b.ID WHERE a.AMOUNT > b.ID ORDER BY a.AMOUNT`,
          ['ID'],
        ),
      ).toEqual([['2']]);
      expect(
        query(`WITH x(V) AS (SELECT AMOUNT FROM ${t}) SELECT V FROM x ORDER BY V DESC LIMIT 1`, [
          'V',
        ]),
      ).toEqual([['999999999999999999.13']]);
      expect(
        query(
          `WITH x(V) AS (SELECT AMOUNT+0.01 FROM ${t}) SELECT V FROM x WHERE V>999999999999999999.13`,
          ['V'],
        ),
      ).toEqual([['999999999999999999.14']]);
      expect(
        query(`SELECT ID FROM ${t} WHERE AMOUNT IN (SELECT AMOUNT FROM ${t} WHERE ID=4)`, ['ID']),
      ).toEqual([['4']]);
      expect(
        query(
          `SELECT AMOUNT AS V FROM ${t} WHERE ID=5 UNION SELECT 0.00 AS V FROM ${t} WHERE ID=1`,
          ['V'],
        ),
      ).toEqual([['0']]);
      expect(
        query(
          `SELECT AMOUNT AS V FROM ${t} WHERE ID=5 UNION ALL SELECT 0.01+0.02 AS V FROM ${t} WHERE ID=1 ORDER BY V`,
          ['V'],
        ),
      ).toEqual([['0.00'], ['0.03']]);
      expect(
        query(
          `SELECT SUM(AMOUNT) OVER(ORDER BY ID ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS N FROM ${t} ORDER BY ID`,
          ['N'],
        ),
      ).toEqual([
        ['999999999999999999.12'],
        ['1999999999999999998.25'],
        ['999999999999999999.12'],
        ['999999999999999997.12'],
        ['999999999999999997.12'],
      ]);
      expect(
        query(
          `SELECT MIN(AMOUNT) OVER(ORDER BY ID ROWS BETWEEN 1 PRECEDING AND CURRENT ROW) AS N FROM ${t} WHERE ID<=3 ORDER BY ID`,
          ['N'],
        ),
      ).toEqual([['999999999999999999.12'], ['999999999999999999.12'], ['-999999999999999999.13']]);
      expect(query(`SELECT SUM(AMOUNT) AS N FROM ${t}`, ['N'])).toEqual([
        ['999999999999999997.12'],
      ]);
      expect(query(`SELECT AVG(AMOUNT) AS N FROM ${t} WHERE ID IN (1,2)`, ['N'])).toEqual([
        ['999999999999999999.125'],
      ]);
      expect(
        query(`SELECT CASE AMOUNT WHEN -2 THEN 'yes' ELSE 'no' END AS N FROM ${t} WHERE ID=4`, [
          'N',
        ]),
      ).toEqual([['yes']]);
      expect(
        query(`SELECT MAX(AMOUNT,-1) AS N, NULLIF(AMOUNT,0) AS X FROM ${t} WHERE ID=4`, ['N', 'X']),
      ).toEqual([['-1', '-2.00']]);
      expect(query(`SELECT MIN(AMOUNT) AS N,MAX(AMOUNT) AS X FROM ${t}`, ['N', 'X'])).toEqual([
        ['-999999999999999999.13', '999999999999999999.13'],
      ]);
      expect(
        query(`SELECT AMOUNT+0.01 AS N, AMOUNT*2 AS X, AMOUNT/4 AS Q FROM ${t} WHERE ID=1`, [
          'N',
          'X',
          'Q',
        ]),
      ).toEqual([['999999999999999999.13', '1999999999999999998.24', '249999999999999999.78']]);
      expect(() => query(`SELECT AMOUNT/3 AS N FROM ${t} WHERE ID=2`, ['N'])).toThrow('循環小数');
      expect(query(`SELECT CAST('2.5' AS DECIMAL(20,2)) AS N FROM ${t} WHERE ID=1`, ['N'])).toEqual(
        [['2.50']],
      );
      expect(() => query(`SELECT CAST('bad' AS DECIMAL(20,2)) AS N FROM ${t}`, ['N'])).toThrow(
        '数値形式',
      );
      expect(() => query(`SELECT CAST(AMOUNT AS REAL) AS N FROM ${t}`, ['N'])).toThrow(
        '精度を失います',
      );
      expect(() => query(`SELECT printf('%f',AMOUNT) AS N FROM ${t}`, ['N'])).toThrow(
        'DECIMAL関数の精度',
      );
      expect(() =>
        query(`WITH x AS (SELECT AMOUNT+1 FROM ${t}) SELECT SUM("AMOUNT+1") AS N FROM x`, ['N']),
      ).toThrow('AS別名');
      db.prepare('UPDATE ' + reference + ' SET AMOUNT=? WHERE ID=?').run('-2.00', 4);
      expect(
        query(`SELECT a.ID AS ID FROM ${t} a JOIN ${r} b USING(AMOUNT) WHERE a.ID=4`, ['ID']),
      ).toEqual([['4']]);
      expect(
        query(`SELECT AMOUNT AS N FROM ${t} a JOIN ${r} b USING(AMOUNT) WHERE a.ID=4`, ['N']),
      ).toEqual([['-2.00']]);
      insert.run(6, 'C    ', '-0.00', null, null);
      insert.run(7, 'C    ', '0.00', null, null);
      expect(
        query(`SELECT DISTINCT AMOUNT FROM ${t} WHERE ID>=5 ORDER BY AMOUNT`, ['AMOUNT']),
      ).toEqual([['0.00']]);
      expect(query(`SELECT DISTINCT * FROM ${t} WHERE ID=5`, ['AMOUNT'])).toEqual([['0.00']]);
      expect(
        query(`SELECT MIN(ID) AS N,COUNT(*) AS CNT FROM ${t} WHERE ID>=5 GROUP BY AMOUNT`, [
          'N',
          'CNT',
        ]),
      ).toEqual([['5', '3']]);
      expect(
        query(`SELECT COUNT(*) OVER(PARTITION BY AMOUNT) AS N FROM ${t} WHERE ID>=5 ORDER BY ID`, [
          'N',
        ]),
      ).toEqual([['3'], ['3'], ['3']]);
      expect(query(`SELECT SUM(DISTINCT AMOUNT) AS N FROM ${t}`, ['N'])).toEqual([
        ['999999999999999997.12'],
      ]);
      expect(
        run(
          `op.setSqlText('SELECT COUNT(DISTINCT AMOUNT) AS N FROM ${t} WHERE ID>=4'); const n=op.execute(); op.next(); session.setAttribute('Result',JSON.stringify([n,op.getValueOf('N')]));`,
        ),
      ).toEqual([1, '2']);
      expect(query(`SELECT AVG(DISTINCT AMOUNT) AS N FROM ${t} WHERE ID>=4`, ['N'])).toEqual([
        ['-1'],
      ]);
      insert.run(8, 'C    ', '1.0', null, null);
      insert.run(9, 'C    ', '1.00', null, null);
      expect(query(`SELECT SUM(DISTINCT AMOUNT) AS N FROM ${t} WHERE ID>=8`, ['N'])).toEqual([
        ['1'],
      ]);
    } finally {
      db.close();
    }
  }
});

test('translated TableOperator projections preserve original SQLite names for getValueOf', () => {
  const { db, run, table, document, physical } = fixture('PublicProjectionNames');
  try {
    const nativeNames = (sql: string) =>
      db
        .prepare(sql.replaceAll(table.id, physical))
        .columns()
        .map(({ name }) => name);
    const lookup = (sql: string, names: readonly string[]) =>
      run(`op.setSqlText(${JSON.stringify(sql)}); if(!op.next()) throw Error('no first row');
        session.setAttribute('Result',JSON.stringify(${JSON.stringify(names)}.map(name=>String(op.getValueOf(name)))));`);
    const cases = [
      [`SELECT +AMOUNT FROM ${table.id} WHERE ID=1`, ['+AMOUNT'], ['999999999999999999.12']],
      [
        `SELECT DISTINCT +AMOUNT FROM ${table.id} WHERE ID=1`,
        ['+AMOUNT'],
        ['999999999999999999.12'],
      ],
      [`SELECT count ( DISTINCT ID ) FROM ${table.id}`, ['count ( DISTINCT ID )'], ['5']],
      [
        `SELECT COUNT(DISTINCT AMOUNT), sum(distinct AMOUNT), AVG(AMOUNT) FROM ${table.id} WHERE ID<=2`,
        ['COUNT(DISTINCT AMOUNT)', 'sum(distinct AMOUNT)', 'AVG(AMOUNT)'],
        ['2', '1999999999999999998.25', '999999999999999999.125'],
      ],
      [
        `SELECT (t."AMOUNT" +  0.01), CAST(t.AMOUNT AS DECIMAL(20,2)), t.AMOUNT > 0 FROM ${table.id} t WHERE ID=1`,
        ['(t."AMOUNT" +  0.01)', 'CAST(t.AMOUNT AS DECIMAL(20,2))', 't.AMOUNT > 0'],
        ['999999999999999999.13', '999999999999999999.12', '1'],
      ],
      [
        `SELECT SUM(ID) OVER(ORDER BY CAST(ID AS DECIMAL) RANGE BETWEEN 1 PRECEDING AND CURRENT ROW) FROM ${table.id} ORDER BY ID`,
        ['SUM(ID) OVER(ORDER BY CAST(ID AS DECIMAL) RANGE BETWEEN 1 PRECEDING AND CURRENT ROW)'],
        ['1'],
      ],
      [
        `WITH x AS (SELECT COUNT(DISTINCT ID) FROM ${table.id}) SELECT * FROM x`,
        ['COUNT(DISTINCT ID)'],
        ['5'],
      ],
      [
        `SELECT * FROM (SELECT COUNT(DISTINCT ID) FROM ${table.id} UNION ALL SELECT 0) AS q`,
        ['COUNT(DISTINCT ID)'],
        ['5'],
      ],
      [
        `SELECT DISTINCT AMOUNT, COUNT(DISTINCT ID) AS total FROM ${table.id} GROUP BY AMOUNT ORDER BY total DESC, AMOUNT`,
        ['AMOUNT', 'total'],
        ['-999999999999999999.13', '1'],
      ],
    ] as const;
    for (const [sql, names, values] of cases) {
      const sqliteNames = nativeNames(sql);
      expect(sqliteNames, sql).toEqual(names);
      expect(nativeNames(compileOperatorRead(db, document, sql).sql), sql).toEqual(sqliteNames);
      expect(lookup(sql, sqliteNames), sql).toEqual(values);
    }
    // Existing TableOperator normalization emits token spaces. If no lowering
    // occurs, keep SQLite's names on that SQL, not the original token spelling.
    const integer = `SELECT ID+1 FROM ${table.id} WHERE ID=1`;
    const legacyNames = nativeNames(`SELECT ID + 1 FROM ${table.id} WHERE ID = 1`);
    expect(legacyNames).toEqual(['ID + 1']);
    const compiled = compileOperatorRead(db, document, integer).sql;
    expect(compiled).not.toContain(' AS ');
    expect(nativeNames(compiled), compiled).toEqual(legacyNames);
    expect(lookup(integer, legacyNames)).toEqual(['2']);
    const derived = `SELECT q."ID + 1", q.AMOUNT FROM (SELECT ID+1, AMOUNT FROM ${table.id} WHERE ID=1) AS q`;
    const derivedNames = nativeNames(derived.replace('ID+1', 'ID + 1'));
    expect(derivedNames).toEqual(['ID + 1', 'AMOUNT']);
    expect(nativeNames(compileOperatorRead(db, document, derived).sql)).toEqual(derivedNames);
    expect(lookup(derived, derivedNames)).toEqual(['2', '999999999999999999.12']);
  } finally {
    db.close();
  }
});

test('parser-only aggregate and query markers do not rename untranslated projections', () => {
  const { db, run, table, document, physical } = fixture('ParserProjectionNames');
  try {
    const namesOf = (sql: string) =>
      db
        .prepare(sql)
        .columns()
        .map(({ name }) => name);
    const assertProjections = (
      source: string,
      untranslated: string,
      values: string[],
      aliases = 0,
    ) => {
      const sql = `SELECT ${source} FROM ${table.id}`;
      const names = namesOf(`SELECT ${untranslated} FROM ${physical}`);
      const compiled = compileOperatorRead(db, document, sql).sql;
      expect(namesOf(compiled), sql).toEqual(names);
      expect((compiled.match(/ AS /g) ?? []).length, sql).toBe(aliases);
      expect(
        run(`op.setSqlText(${JSON.stringify(sql)}); if (!op.next()) throw Error('no first row');
        session.setAttribute('Result', JSON.stringify(${JSON.stringify(names)}.map(name => op.getValueOf(name))));`),
        sql,
      ).toEqual(values);
    };
    const functions = ['SUM', 'AVG', 'MIN', 'MAX', 'COUNT', 'TOTAL'];
    assertProjections(
      functions.map((fn) => `${fn}(ID)`).join(', '),
      functions.map((fn) => `${fn} ( ID )`).join(', '),
      ['15', '3', '1', '5', '5', '15'],
    );
    // COUNT(DISTINCT ...) really is lowered to the budgeted host aggregate;
    // the other DISTINCT markers only get restored to their SQLite built-ins.
    assertProjections(
      functions.map((fn) => `${fn}(DISTINCT 1)`).join(', '),
      functions
        .map((fn) => (fn === 'COUNT' ? 'COUNT(DISTINCT 1)' : `${fn} ( DISTINCT 1 )`))
        .join(', '),
      ['1', '1', '1', '1', '1', '1'],
      1,
    );
    assertProjections(
      'SUM(ID) OVER(PARTITION BY 1 ORDER BY ID ASC NULLS FIRST ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)',
      'SUM ( "ID" ) OVER ( PARTITION BY 1 ORDER BY "ID" ASC NULLS FIRST ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW )',
      ['1'],
    );
    const scalar = `(SELECT 1 FROM ${table.id} LIMIT 1)`;
    const sql = `SELECT ${scalar} FROM ${table.id}`;
    const compiled = compileOperatorRead(db, document, sql).sql;
    expect(namesOf(compiled)).toEqual([scalar]);
    expect(
      run(`op.setSqlText(${JSON.stringify(sql)}); op.next();
      session.setAttribute('Result',JSON.stringify(op.getValueOf(${JSON.stringify(scalar)})));`),
    ).toBe('1');
  } finally {
    db.close();
  }
});

test('legacy name decisions and scoped final rendering keep exact expression keys', () => {
  const { db, run, table, companion, document, physical, reference } = fixture('NameView');
  try {
    const cases = [
      ['min( note )', `FROM ${table.id}`, 'MIN ( NOTE )', false],
      ['MIN("NOTE")', `FROM ${table.id}`, 'MIN("NOTE")', true],
      [`MIN(${table.id}.NOTE)`, `FROM ${table.id}`, `MIN ( ${physical} . NOTE )`, false],
      ['MIN(d.NOTE)', `FROM ${table.id} d`, 'MIN ( D . NOTE )', true],
      ['DISTINCT MIN(NOTE)', `FROM ${table.id}`, 'MIN("NOTE")', true],
      ['MAX(DISTINCT NOTE)', `FROM ${table.id}`, 'MAX(DISTINCT NOTE)', true],
      ['MIN(DAY)', `FROM ${table.id}`, 'MIN ( DAY )', false],
      [
        `MAX(CASE WHEN EXISTS (SELECT 1 FROM ${companion.id}) THEN NOTE ELSE 'z' END)`,
        `FROM ${table.id}`,
        `MAX ( CASE WHEN EXISTS ( SELECT 1 FROM ${reference} ) THEN "NOTE" ELSE 'z' END )`,
        false,
      ],
    ] as const;
    for (const [projection, from, key, as] of cases) {
      const sql = `SELECT ${projection} ${from}`;
      const compiled = compileOperatorRead(db, document, sql).sql;
      expect(compiled.includes(' AS '), compiled).toBe(as);
      expect(
        db
          .prepare(compiled)
          .columns()
          .map((column) => column.name),
        sql,
      ).toEqual([key]);
      expect(
        run(`op.setSqlText(${JSON.stringify(sql)}); op.next();
        session.setAttribute('Result',JSON.stringify(typeof op.getValueOf(${JSON.stringify(key)})));`),
        sql,
      ).toBe('string');
    }
  } finally {
    db.close();
  }

  const remote = { root: '"attached"."p_R"', implicitQualifier: '"R"' };
  const resolve = (name: string) => {
    if (name === 'R') return remote;
    if (name === 'T') return { root: '"p_T"' };
    throw Error(`unexpected route: ${name}`);
  };
  const outer = [{ names: new Map([['T', '"p_T"']]), ctes: new Set<string>() }];
  expect(
    renderOperatorReadExpression(
      `CASE WHEN EXISTS (SELECT 1 FROM R WHERE R.ID = T.ID) THEN T.ID ELSE 'T.ID' END`,
      resolve,
      outer,
    ),
  ).toBe(
    `CASE WHEN EXISTS ( SELECT 1 FROM "attached"."p_R" AS "R" WHERE "R" . ID = "p_T" . ID ) THEN "p_T" . ID ELSE 'T.ID' END`,
  );
  expect(renderOperatorReadExpression(`EXISTS (SELECT T.ID FROM T AS T)`, resolve, outer)).toBe(
    `EXISTS ( SELECT T . ID FROM "p_T" AS T )`,
  );
  expect(
    renderOperatorReadExpression(
      `EXISTS (WITH T AS (SELECT 1 AS ID) SELECT T.ID FROM T)`,
      resolve,
      outer,
    ),
  ).toBe(`EXISTS ( WITH T AS ( SELECT 1 AS ID ) SELECT T . ID FROM T )`);
});

test('SQLite window frames retain exact decimal aggregation and numeric partition semantics', () => {
  const { db, run, table } = fixture('WindowGrammar');
  try {
    expect(
      run(
        `op.setSqlText('SELECT SUM(ID) OVER(ORDER BY ID ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS N FROM ${table.id}'); const rows=[]; while(op.next()) rows.push(op.getValueOf('N')); session.setAttribute('Result',JSON.stringify(rows));`,
      ),
    ).toEqual(['1', '3', '6', '10', '15']);
    expect(
      run(
        `op.setSqlText('SELECT SUM(AMOUNT) OVER(ORDER BY ID ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS N FROM ${table.id}'); const rows=[]; while(op.next()) rows.push(op.getValueOf('N')); session.setAttribute('Result',JSON.stringify(rows));`,
      ),
    ).toHaveLength(5);
  } finally {
    db.close();
  }
});

test('recursive SQL is terminated by an OS-isolated deadline and the live transaction remains usable', () => {
  const { db, run, table } = fixture('BoundedSql');
  try {
    expect(() =>
      run(
        `op.setSqlText('WITH RECURSIVE x(ID) AS (SELECT ID FROM ${table.id} UNION ALL SELECT ID FROM x) SELECT count(*) FROM x'); op.execute();`,
      ),
    ).toThrow('SQLite実行時間の上限');
    expect(
      run(
        `op.setSqlText('SELECT COUNT(*) AS N FROM ${table.id}'); const n=op.execute(); op.next(); session.setAttribute('Result',JSON.stringify([n,op.getValueOf('N')]));`,
      ),
    ).toEqual([1, '5']);
  } finally {
    db.close();
  }
});

test('explicit SQL replaces earlier keys/where; empty-result next retries, while found rows remain stable', () => {
  const { db, run, table } = fixture('CursorState');
  try {
    expect(
      run(
        `op.addKeyValue('ID',1); op.addWhere('ID=1'); op.setSqlText('SELECT ID FROM ${table.id} WHERE ID=2'); session.setAttribute('Result',JSON.stringify([op.getSqlText(),op.execute(),op.next(),op.getValueOf('ID')]));`,
      ),
    ).toEqual([`SELECT ID FROM ${table.id} WHERE ID=2`, 1, true, '2']);
    expect(
      transaction(db, () =>
        run(`const q=session.createTableOperator('Select','${table.id}'); q.addKeyValue('ID',77); const empty=q.next();
      const w=session.createTableOperator('Insert','${table.id}');w.setValueOf('ID',77);w.setValueOf('CATEGORY','D');w.setValueOf('AMOUNT','0.00');w.execute();
      session.setAttribute('Result',JSON.stringify([empty,q.next(),q.getValueOf('ID'),q.previous(),q.next(),q.getValueOf('ID')]));`),
      ),
    ).toEqual([false, true, '77', false, true, '77']);
  } finally {
    db.close();
  }
});

test('large Select results retain boundaries, ordering and full counts', () => {
  const { db, run, table, insert } = fixture('LargeRows');
  try {
    transaction(db, () => {
      for (let id = 6; id <= 1100; id++) insert.run(id, 'A    ', '0.00', null, null);
    });
    expect(
      run(`op.setSelectFields('ID'); op.setOrderBy('ID DESC'); const n=op.execute(); op.next(); const first=op.getValueOf('ID');
      op.setCursorAt(1099); const last=op.getValueOf('ID'); op.next(); const eof=op.next(); const back=op.previous();
      session.setAttribute('Result',JSON.stringify([n,first,last,eof,back,op.getValueOf('ID')]));`),
    ).toEqual([1100, '1100', '1', false, true, '1']);
    expect(
      run(
        `const c=session.createTableOperator('Count','${table.id}'); session.setAttribute('Result',JSON.stringify(c.execute()));`,
      ),
    ).toBe(1100);
  } finally {
    db.close();
  }
});

test('typed TableOperator writes participate in the caller transaction and preserve exact values and history', () => {
  for (const prefix of ['LEDGER', 'OtherRows']) {
    const { db, run, table, physical } = fixture(prefix);
    try {
      const update = `const w=session.createTableOperator('Update','${table.id}');
        w.addKeyValue('ID',1); w.setValueOf('AMOUNT','999999999999999999.99');
        w.setValueOf('NOTE',"O'Brien"); w.setValueOf('DAY','');
        session.setAttribute('Result',JSON.stringify(w.execute()));`;
      expect(transaction(db, () => run(update))).toBe(1);
      expect(db.prepare('SELECT AMOUNT,NOTE,DAY FROM ' + physical + ' WHERE ID=1').get()).toEqual({
        AMOUNT: '999999999999999999.99',
        NOTE: "O'Brien",
        DAY: null,
      });
      const token = db
        .prepare('SELECT token FROM xtea_app_versions WHERE record_key=?')
        .get('["1"]')!.token;
      transaction(db, () => run(update));
      expect(
        db.prepare('SELECT token FROM xtea_app_versions WHERE record_key=?').get('["1"]')!.token,
      ).not.toBe(token);
      expect(() => transaction(db, () => run(update + `throw new Error('途中で失敗');`))).toThrow(
        '途中で失敗',
      );
      expect(db.prepare('SELECT COUNT(*) n FROM xtea_app_history').get()!.n).toBe(2);
      expect(
        transaction(db, () =>
          run(`const w=session.createTableOperator('Insert','${table.id}');
        w.setValueOf('ID',6); w.setValueOf('CATEGORY','新'); w.setValueOf('AMOUNT','0.10');
        w.setValueOf('NOTE',"' OR 1=1 --"); session.setAttribute('Result',JSON.stringify(w.execute()));`),
        ),
      ).toBe(1);
      expect(
        db.prepare('SELECT CATEGORY,AMOUNT,NOTE FROM ' + physical + ' WHERE ID=6').get(),
      ).toEqual({
        CATEGORY: '新    ',
        AMOUNT: '0.10',
        NOTE: "' OR 1=1 --",
      });
      expect(
        transaction(db, () =>
          run(`const w=session.createTableOperator('Delete','${table.id}');
        w.addKeyValue('ID',6); session.setAttribute('Result',JSON.stringify(w.execute()));`),
        ),
      ).toBe(1);
      expect(
        transaction(db, () =>
          run(`const w=session.createTableOperator('Delete','${table.id}');
        w.addKeyValue('ID',6); session.setAttribute('Result',JSON.stringify(w.execute()));`),
        ),
      ).toBe(0);
      expect(db.prepare('SELECT COUNT(*) n FROM ' + physical).get()!.n).toBe(5);
    } finally {
      db.close();
    }
  }
});

test('write failures do not leave modified rows or version history even when scripts catch errors', () => {
  const { db, run, table, physical } = fixture();
  try {
    transaction(db, () =>
      run(`const w=session.createTableOperator('Update','${table.id}');
      w.addKeyValue('ID',1); w.setValueOf('ID',2);
      try { w.execute(); } catch (e) { session.setAttribute('Result',JSON.stringify('caught')); }`),
    );
    expect(db.prepare('SELECT COUNT(*) n FROM ' + physical).get()!.n).toBe(5);
    expect(db.prepare('SELECT COUNT(*) n FROM xtea_app_history').get()!.n).toBe(0);
    expect(db.prepare('SELECT COUNT(*) n FROM xtea_app_versions').get()!.n).toBe(0);
    expect(() =>
      transaction(db, () =>
        run(`const w=session.createTableOperator('Update','${table.id}');
      w.setValueOf('VIRTUAL','x'); w.execute();`),
      ),
    ).toThrow('物理項目');
    expect(() =>
      transaction(db, () =>
        run(`const w=session.createTableOperator('Update','${table.id}');
      w.setValueOf('AMOUNT','0; DROP TABLE xtea_app_versions'); w.execute();`),
      ),
    ).toThrow();
  } finally {
    db.close();
  }
});

test('DECIMAL cursor results keep exact string and binding text, with numeric coercion and JSON', () => {
  const { db, run, table, physical } = fixture('DecimalObject');
  try {
    expect(
      transaction(db, () =>
        run(`
      function read(q, key) { if(!q.next()) throw Error('no row'); var v=q.getValueOf(key);
        q.resetCursor(); if (!q.next() || q.getValueOf(key)!==v) throw Error('cursor lost value');
        return [typeof v,String(v),v+1,JSON.stringify(v)]; }
      op.addKeyValue('ID',5);
      var direct=read(op,'AMOUNT');
      var alias=read(instance.createTableOperator('SELECT AMOUNT AS V FROM ${table.id} WHERE ID=4'),'V');
      var calculated=read(instance.createTableOperator('WITH q(V) AS (SELECT AMOUNT+1 AS V FROM ${table.id} WHERE ID=5) SELECT V FROM q'),'V');
      var nullable=read(instance.createTableOperator('SELECT A AS V FROM ${table.id} WHERE ID=5'),'V');
      var select=instance.createTableOperator('SELECT AMOUNT FROM ${table.id} WHERE ID=1');select.next();
      var value=select.getValueOf('AMOUNT');
      var update=instance.createTableOperator('Update','${table.id}');update.addKeyValue('ID',5);update.setValueOf('A',value);update.execute();
      session.setAttribute('Result', JSON.stringify({direct,alias,calculated,nullable,exact:String(value)}));
    `),
      ),
    ).toEqual({
      direct: ['object', '0.00', 1, '0'],
      alias: ['object', '-2.00', -1, '-2'],
      calculated: ['object', '1', 2, '1'],
      nullable: ['string', '', '1', '""'],
      exact: '999999999999999999.12',
    });
    expect(db.prepare(`SELECT A FROM ${physical} WHERE ID=5`).get()?.A).toBe(
      '999999999999999999.12',
    );
  } finally {
    db.close();
  }
});
