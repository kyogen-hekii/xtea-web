import { expect, test } from 'vitest';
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
} from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { bindSession, newRuntimeSession } from './application-session';
import { evaluateLoginScript } from './application-rules';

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
      const count=parent.delete(true); session.setAttribute('Result',JSON.stringify({count,error:parent.getFieldOf('Owners_ID').getError()}));
    `),
    ).toEqual({ count: 0, error: '任意のテーブルから参照されているため削除できません。' });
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
    expect(state.attributes.Effect).toBeUndefined();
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
    expect(state.attributes.Effect).toBeUndefined();
    expect(db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n).toBe(0);
    expect(db.isTransaction).toBe(true);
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
      old.setValueOf('Conflict_QUANTITY',3); let error=''; try { old.update(); } catch(e) { error=e.message; }
      const duplicate=instance.createTableEvaluator('Conflict'); duplicate.setValueOf('Conflict_ID','A'); duplicate.setValueOf('Conflict_QUANTITY',1); duplicate.setValueOf('Conflict_LABEL','duplicate');
      const count=duplicate.insert(true); const message=duplicate.getFieldOf('Conflict_ID').getError();
      ev.clear(); ev.addKeyValue('ID','B'); const retained=ev.select();
      session.setAttribute('Result',JSON.stringify({error,count,message,retained}));
    `),
    ).toEqual({
      error: '取得後にデータが変更されています。再取得してください。',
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
