import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import reference from '../../../docs/inventory/driver-core-1111a-reference.json';
import { o09NativeCore } from '../../../tests/fixtures/o09-native-core';
import { ProjectStore } from './index';
import { openDatabase, endTransaction } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { bindSession, newRuntimeSession } from './application-session';
import { evaluateLoginScript } from './application-rules';

function setup(route: 'Web' | 'imported', counter = '', references = false) {
  const model = o09NativeCore(route === 'imported', counter, references);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-native-core-')));
  const id = store.create({ name: 'Disposable native comparison' }).id;
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  const physical = (table: string) => quote(physicalTable(db, model.document.id, table));
  const rows = (table = model.table.id) =>
    db.prepare('SELECT * FROM ' + physical(table) + ' ORDER BY ID').all();
  if (references)
    db.exec('INSERT INTO ' + physical(model.lookup) + " VALUES ('A       ','reference')");
  const state = newRuntimeSession(db, model.document, 1);
  bindSession(db, state, model.document);
  const run = (text: string) => {
    evaluateLoginScript(db, {
      ...model.document,
      scripts: [
        {
          id: 'probe',
          name: '',
          event: 'LoginScript',
          phase: '',
          attributes: {},
          text: `var trace=[]; var ev=instance.createTableEvaluator('${model.table.id}'); ${text.replaceAll('$TABLE', model.table.id)}`,
        },
      ],
    });
    return JSON.parse(state.attributes.Projection ?? 'null');
  };
  const close = () => {
    if (db.isTransaction) endTransaction(db, false);
    db.close();
  };
  return { ...model, store, id, db, physical, rows, run, close };
}

async function transactionCase(
  route: 'Web' | 'imported',
  original: (typeof reference.binary.xf000Transactions)[number],
) {
  const f = setup(route);
  f.db.close(); // Execution owns its connection, not this test helper.
  f.document.functions.find((fn) => fn.id === f.child)!.scripts[0]!.text =
    original.script.replaceAll('PROBE_PENDING', f.pending);
  f.document.functions.find((fn) => fn.id === f.root)!.scripts[0]!.text =
    `instance.callFunction('${f.child}');
    var op=instance.createTableOperator('Select','${f.pending}');op.setOrderBy('ID');var inside=[];while(op.next())inside.push({ID:Number(op.getValueOf('ID'))});
    instance.returnMap.put('Inside',JSON.stringify(inside));instance.rollback();`;
  f.store.saveApplication(f.id, 1, f.definition);
  f.store.applyApplication(f.id, 2, f.document.id);
  const done = await f.store.startExecution(
    f.id,
    f.root,
    { requestId: randomUUID(), definitionRevision: 2, parameters: {} },
    'owner',
  );
  if (done.status === 'waiting') await f.store.cancelExecution(f.id, done.id, 'owner');
  const observer = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  try {
    const rows = observer
      .prepare(
        'SELECT * FROM ' +
          quote(physicalTable(observer, f.document.id, f.pending)) +
          ' ORDER BY ID',
      )
      .all();
    return { done, rows };
  } finally {
    observer.close();
  }
}

function evaluatorOutcome(route: 'Web' | 'imported', name: 'failure' | 'conflict') {
  const original = reference.binary.evaluatorOutcomes.find((item) => item.case === name)!;
  const f = setup(route);
  try {
    f.db.exec('INSERT INTO ' + f.physical(f.table.id) + " VALUES ('A       ',3,'initial',0)");
    expect(f.rows()).toEqual(original.before);
    f.db.exec('BEGIN IMMEDIATE');
    const actual = f.run(`ev.addKeyValue('ID','A');ev.next();
      ${name === 'conflict' ? `var writer=instance.createTableEvaluator('$TABLE');writer.addKeyValue('ID','A');writer.next();writer.setValueOf('$TABLE_LABEL','other writer');writer.update();` : ''}
      ev.setValueOf('$TABLE_LABEL',${JSON.stringify(name === 'failure' ? 'x'.repeat(61) : 'saved')});
      trace=[];var count=null,error='';try{count=ev.update(false);}catch(e){error=e.message;}
      session.setAttribute('Projection',JSON.stringify({count:count,error:error,trace:Array.from(trace),fieldError:ev.getFieldOf('$TABLE_LABEL').getError()}));`);
    const inside = f.rows();
    endTransaction(f.db, name === 'conflict');
    return { original, actual, inside, after: f.rows() };
  } finally {
    f.close();
  }
}

for (const route of ['Web', 'imported'] as const) {
  test(`O09 native core ${route} compares Evaluator reference rows and ordered events`, () => {
    const f = setup(route, '', true);
    try {
      f.db.exec('BEGIN IMMEDIATE');
      const actual = f.run(`
        ev.setValueOf('$TABLE_ID','A');ev.setValueOf('$TABLE_QUANTITY',3);ev.setValueOf('$TABLE_LABEL','initial');
        var results=[];
        function step(operation,action) {
          trace=[];var count=action();
          var reader=instance.createTableOperator('Select','$TABLE');reader.setOrderBy('ID');var rows=[];
          while(reader.next())rows.push({ID:(String(reader.getValueOf('ID'))+'        ').slice(0,8),QUANTITY:Number(reader.getValueOf('QUANTITY')),LABEL:String(reader.getValueOf('LABEL')),UPDCOUNTER:Number(reader.getValueOf('UPDCOUNTER'))});
          results.push({operation:operation,count:count,trace:Array.from(trace),referenceValue:ev.getValueOf('LOOK_LABEL'),rows:rows});
        }
        step('insert(true)',function(){return ev.insert(true);});
        step('insert(false)',function(){return ev.insert(false);});
        ev.clear();ev.addKeyValue('ID','A');
        step('select/next',function(){var n=ev.select();ev.next();return n;});
        ev.setValueOf('$TABLE_LABEL','saved');
        step('update(true)',function(){return ev.update(true);});
        step('update(false)',function(){return ev.update(false);});
        session.setAttribute('Projection',JSON.stringify(results));
      `);
      expect(actual).toEqual(reference.binary.evaluatorReferences.slice(0, 5));
      expect(f.rows()).toEqual(reference.binary.evaluatorReferences[4]!.rows);
      endTransaction(f.db, false);
      expect(f.rows()).toEqual([]);
    } finally {
      f.close();
    }
  });

  test(`O09 native core ${route} records the deliberate native delete CHECK inversion`, () => {
    const f = setup(route, '', true);
    try {
      f.db.exec('BEGIN IMMEDIATE');
      f.db.exec('INSERT INTO ' + f.physical(f.table.id) + " VALUES ('A       ',3,'saved',1)");
      for (const [check, index] of [
        [true, 5],
        [false, 6],
      ] as const) {
        const original = reference.binary.evaluatorReferences[index]!;
        const actual = f.run(
          `ev.addKeyValue('ID','A');ev.next();trace=[];var count=ev.delete(${check});session.setAttribute('Projection',JSON.stringify({count:count,trace:Array.from(trace),referenceValue:ev.getValueOf('LOOK_LABEL')}));`,
        );
        // Explicitly compare the opposite flag: this is a declared difference, not a native match.
        expect(actual).toEqual({
          count: original.count,
          trace: original.trace,
          referenceValue: original.referenceValue,
        });
        expect(f.rows()).toEqual(original.rows);
      }
    } finally {
      f.close();
    }
  });

  test(`O09 native core ${route} compares Evaluator normal and explicit rollback outcomes`, () => {
    for (const name of ['normal', 'cancel']) {
      const original = reference.binary.evaluatorOutcomes.find((item) => item.case === name)!;
      const f = setup(route);
      try {
        f.db.exec('INSERT INTO ' + f.physical(f.table.id) + " VALUES ('A       ',3,'initial',0)");
        expect(f.rows()).toEqual(original.before);
        f.db.exec('BEGIN IMMEDIATE');
        const actual = f.run(
          `ev.addKeyValue('ID','A');ev.next();ev.setValueOf('$TABLE_LABEL','saved');trace=[];var count=ev.update(false);session.setAttribute('Projection',JSON.stringify({count:count,trace:Array.from(trace),fieldError:ev.getFieldOf('$TABLE_LABEL').getError()}));`,
        );
        expect(actual).toEqual({
          count: original.count,
          trace: original.trace,
          fieldError: original.fieldError,
        });
        expect(f.rows()).toEqual(original.inside);
        if (name === 'normal') endTransaction(f.db, true);
        else endTransaction(f.db, false);
        expect(f.rows()).toEqual(original.afterCallerRollback);
      } finally {
        f.close();
      }
    }
  });

  test(`O09 native core ${route} compares VARCHAR and stale-counter traces and retained rows`, () => {
    for (const name of ['failure', 'conflict'] as const) {
      const { original, actual, inside, after } = evaluatorOutcome(route, name);
      expect(actual.trace).toEqual(original.trace);
      expect(inside).toEqual(original.inside);
      expect(after).toEqual(original.afterCallerRollback);
    }
  });
  test.fails(`O09-1111A-01a ${route} VARCHAR failure returns the captured native count and field error`, () => {
    const { original, actual } = evaluatorOutcome(route, 'failure');
    expect(actual).toEqual({
      count: original.count,
      error: '',
      trace: original.trace,
      fieldError: original.fieldError,
    });
  });
  test.fails(`O09-1111A-01b ${route} stale counter returns the captured native count without throwing`, () => {
    const { original, actual } = evaluatorOutcome(route, 'conflict');
    expect(actual).toEqual({
      count: original.count,
      error: '',
      trace: original.trace,
      fieldError: original.fieldError,
    });
  });

  test(`O09 native core ${route} compares XF000 caller-visible close and explicit transaction effects`, async () => {
    for (const original of reference.binary.xf000Transactions.filter((item) =>
      ['unconfirmed', 'commit', 'rollback', 'return99'].includes(item.case),
    )) {
      const { done, rows } = await transactionCase(route, original);
      expect(done.status, original.case + ': ' + done.error).toBe('completed');
      expect(done.result?.RETURN_CODE, original.case).toBe(original.returnMap.RETURN_CODE);
      expect(JSON.parse(String(done.result?.Inside)), original.case).toEqual(
        original.insideAfterClose,
      );
      expect(rows, original.case).toEqual(original.afterCallerRollback);
    }
  });

  for (const original of reference.binary.xf000Transactions.filter((item) =>
    ['cancel', 'exception', 'commit-then-exception'].includes(item.case),
  ))
    test.fails(`O09-1111A-02 ${route} XF000 ${original.case} returns the native map and resumes its caller`, async () => {
      const { done, rows } = await transactionCase(route, original);
      expect(done.status, done.error).toBe('completed');
      expect(done.result?.RETURN_CODE).toBe(original.returnMap.RETURN_CODE);
      expect(JSON.parse(String(done.result?.Inside))).toEqual(original.insideAfterClose);
      expect(rows).toEqual(original.afterCallerRollback);
    });
}

test('RV-O09-1111A-01 recaptured operation logs preserve both INSERT values and exact raw publications', () => {
  for (const side of ['binary', 'pinned'] as const) {
    const committed = reference[side].xf000Transactions.find((entry) => entry.case === 'commit')!;
    const operations = committed.closed[0]!.operations;
    expect(operations).toContain('VALUES (1)');
    expect(operations).toContain('VALUES (2)');
    expect(operations).toContain('(<clock>)');
    expect(operations).not.toContain('VALUES (<clock>)');
  }
  const publications = reference.environment.subprocesses
    .filter((entry) => entry.tool === 'java')
    .map((entry) =>
      entry.stdout
        .split('\n')
        .filter((line) => line.startsWith('O09_RAW_FUNCTION_LOG '))
        .map(
          (line) =>
            JSON.parse(line.slice('O09_RAW_FUNCTION_LOG '.length)) as {
              returnCode: string;
              operations: string;
            },
        ),
    );
  expect(publications).toHaveLength(2);
  for (const logs of publications) {
    const committed = logs.find(
      (entry) => entry.returnCode === '00' && entry.operations.includes('VALUES (2)'),
    )!;
    expect(committed.operations).toContain('VALUES (1)');
    expect(committed.operations).toContain('VALUES (2)');
    expect(committed.operations).toMatch(/  \(\d{2}:\d{2}:\d{2}\.\d{3}\)\n/);
    expect(committed.operations).not.toContain('<clock>');
  }
});

// Keep native binary-vs-pinned attribution separate from actual Web assertions above.
test('O09 native core capture pins both original versions and the authorized research runtime', () => {
  expect(reference.o09Provenance.versions).toEqual({ binary: '1.3.36', pinned: '1.3.34' });
  expect(reference.environment.runtime).toBe('Temurin 8u512-b09');
  expect(reference.originalFilesUnchanged).toBe(true);
  expect(reference.comparedBehaviorEqual).toBe(true);
  expect(reference.differences).toEqual([]);
  expect(
    JSON.parse(readFileSync('docs/inventory/driver-core-1111a-reference.json', 'utf8')).binary,
  ).toEqual(reference.binary);
});
