import { test, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { newField, newFunction } from '@xtea/model';
import { numberingFixture } from '../../../tests/fixtures/numbering';
import { ProjectStore } from './index';
import { openDatabase, endTransaction } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { getNextNumber, setNextNumber } from './application-numbering';
import { bindSession, newRuntimeSession } from './application-session';
import { evaluateLoginScript } from './application-rules';

function setup(
  prefix = 'Sequence',
  configure?: (model: ReturnType<typeof numberingFixture>) => void,
) {
  const root = mkdtempSync(join(tmpdir(), 'xtea-numbers-'));
  const store = new ProjectStore(root);
  const id = store.create({ name: '採番検証' }).id;
  const model = numberingFixture(prefix);
  configure?.(model);
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  const path = join(root, id, 'data.sqlite3');
  const db = openDatabase(path);
  const physical = quote(physicalTable(db, model.document.id, model.numbers.id));
  db.prepare(
    'INSERT INTO ' +
      physical +
      ' (IDNUMBER,NRCURRENT,NRNUMDIGIT,TXPREFIX,FGWITHCD) VALUES (?,?,?,?,?)',
  ).run('PLAIN'.padEnd(16), 9, 1, 'P', 'F');
  db.prepare(
    'INSERT INTO ' +
      physical +
      ' (IDNUMBER,NRCURRENT,NRNUMDIGIT,TXPREFIX,FGWITHCD) VALUES (?,?,?,?,?)',
  ).run('CHECK'.padEnd(16), 0, 3, 'C', 'T');
  const rows = () =>
    db
      .prepare('SELECT * FROM ' + physical + ' ORDER BY IDNUMBER')
      .all()
      .map((row) => ({ ...row, IDNUMBER: String(row.IDNUMBER).trimEnd() }));
  return { ...model, store, id, path, db, physical, rows };
}

test('numbering matches original wrap, check characters, rollback and setNextNumber in renamed control tables', () => {
  const reference = JSON.parse(
    readFileSync(
      new URL('../../../docs/inventory/driver-db-reference.json', import.meta.url),
      'utf8',
    ),
  ).binary.numbering;
  for (const prefix of ['Sequence', 'Different']) {
    const { db, document, rows } = setup(prefix);
    try {
      db.exec('CREATE TABLE pending (id INTEGER PRIMARY KEY)');
      db.exec('BEGIN IMMEDIATE');
      db.exec('INSERT INTO pending VALUES (1)');
      expect(getNextNumber(db, document, 'PLAIN')).toBe(reference[0].value);
      expect(getNextNumber(db, document, 'PLAIN')).toBe(reference[1].value);
      expect(getNextNumber(db, document, 'CHECK')).toBe(reference[2].value);
      endTransaction(db, false);
      expect(rows()).toEqual(reference[3].controlRows);
      expect(db.prepare('SELECT * FROM pending').all()).toEqual(reference[3].businessRows);
      db.exec('BEGIN IMMEDIATE');
      setNextNumber(db, document, 'PLAIN', 27);
      endTransaction(db, false);
      expect(getNextNumber(db, document, 'PLAIN')).toBe(reference[4].value);
      expect(rows().filter((row) => row.IDNUMBER === 'PLAIN')).toEqual(reference[4].controlRows);
      expect(db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n).toBe(5);
    } finally {
      db.close();
    }
  }
});

test('uncommitted control edits and invalid requests cannot create an unrecoverable reservation', () => {
  const { db, document, physical, rows } = setup();
  try {
    const before = rows();
    db.exec('BEGIN IMMEDIATE');
    db.exec('UPDATE ' + physical + ' SET NRCURRENT=77');
    expect(() => getNextNumber(db, document, 'PLAIN')).toThrow('先に確定');
    endTransaction(db, false);
    expect(rows()).toEqual(before);
    expect(() => setNextNumber(db, document, 'PLAIN', 2.5)).toThrow('32ビット');
    expect(() => getNextNumber(db, document, "' OR 1=1 --")).toThrow('制御行');
    expect(rows()).toEqual(before);
    expect(getNextNumber(db, document, 'PLAIN')).toBe('P9');
  } finally {
    db.close();
  }
});

test('zero width, signed values, 32-bit overflow and counter overflow follow the captured original behavior', () => {
  const { db, document, physical, rows } = setup();
  const edges = JSON.parse(
    readFileSync(
      new URL('../../../docs/inventory/driver-db-reference.json', import.meta.url),
      'utf8',
    ),
  ).binary.numberEdges as {
    id: string;
    before: {
      IDNUMBER: string;
      NRCURRENT: number;
      NRNUMDIGIT: number;
      TXPREFIX: string;
      FGWITHCD: string;
      UPDCOUNTER: number;
    }[];
    values: string[];
    after: unknown[];
  }[];
  try {
    for (const edge of edges) {
      const row = edge.before[0]!;
      db.prepare(
        'INSERT INTO ' +
          physical +
          ' (IDNUMBER,NRCURRENT,NRNUMDIGIT,TXPREFIX,FGWITHCD,UPDCOUNTER) VALUES (?,?,?,?,?,?)',
      ).run(
        row.IDNUMBER.padEnd(16),
        row.NRCURRENT,
        row.NRNUMDIGIT,
        row.TXPREFIX,
        row.FGWITHCD,
        row.UPDCOUNTER,
      );
      if (edge.id === 'NEGATIVECD') {
        expect(() => getNextNumber(db, document, edge.id)).toThrow('負数');
        expect(() => getNextNumber(db, document, edge.id)).toThrow('負数');
      } else
        expect([
          getNextNumber(db, document, edge.id),
          getNextNumber(db, document, edge.id),
        ]).toEqual(edge.values);
      expect(rows().filter((row) => row.IDNUMBER === edge.id)).toEqual(edge.after);
    }
  } finally {
    db.close();
  }
});

test('AUTO_NUMBER matches original check/create events, all row values and the independently committed counter after rollback', () => {
  const reference = JSON.parse(
    readFileSync(
      new URL('../../../docs/inventory/driver-db-reference.json', import.meta.url),
      'utf8',
    ),
  ).binary.autoNumber;
  const {
    db,
    document,
    physical: control,
    rows: controls,
  } = setup('AutoReference', ({ rows }) => {
    rows.fields = [
      { ...rows.fields[0]!, size: 8 },
      { ...newField('QUANTITY', '数量'), type: 'INTEGER', size: 8, nullable: false },
      { ...rows.fields[1]!, size: 60 },
    ];
    rows.scripts = [
      ['BC', 'BR()'],
      ['BC', 'AR()'],
      ['AC', ''],
    ].map(([event, phase]) => ({
      id: event! + phase,
      name: '',
      event: event!,
      phase: phase!,
      attributes: {},
      text: `trace.push('${event}/${phase}');`,
    }));
  });
  const table = document.tables[1]!;
  const physical = quote(physicalTable(db, document.id, table.id));
  const before = reference.before[0];
  db.prepare('UPDATE ' + control + ' SET NRCURRENT=?,UPDCOUNTER=? WHERE IDNUMBER=?').run(
    before.NRCURRENT,
    before.UPDCOUNTER,
    'PLAIN'.padEnd(16),
  );
  const state = newRuntimeSession(db, document, 1);
  bindSession(db, state, document);
  const run = (check: boolean) => {
    evaluateLoginScript(db, {
      ...document,
      scripts: [
        {
          id: 'run',
          name: '',
          event: 'LoginScript',
          phase: '',
          attributes: {},
          text: `var trace=[]; var ev=instance.createTableEvaluator('${table.id}'); ev.setValueOf('${table.id}_QUANTITY',3); ev.setValueOf('${table.id}_LABEL','auto'); var count=ev.insert(${check}); session.setAttribute('Result',JSON.stringify({count,trace${check ? '' : ",value:ev.getValueOf('" + table.id + "_ID')"}}));`,
        },
      ],
    });
    return {
      ...JSON.parse(state.attributes.Result!),
      rows: db.prepare('SELECT * FROM ' + physical).all(),
      controlRows: controls().filter((row) => row.IDNUMBER === 'PLAIN'),
    };
  };
  try {
    db.exec('BEGIN IMMEDIATE');
    expect(run(true)).toEqual(reference.check);
    expect(run(false)).toEqual(reference.create);
    endTransaction(db, false);
    expect({
      rows: db.prepare('SELECT * FROM ' + physical).all(),
      controlRows: controls().filter((row) => row.IDNUMBER === 'PLAIN'),
    }).toEqual(reference.rollback);
  } finally {
    if (db.isTransaction) endTransaction(db, false);
    db.close();
  }
});

test('AUTO_NUMBER validates before reserving; checkOnly previews explicit numbering and failed creates keep consumed numbers', () => {
  const { db, path, store, id, document, rows: controls, numbers } = setup('Auto');
  const table = document.tables[1]!;
  const physical = quote(physicalTable(db, document.id, table.id));
  const state = newRuntimeSession(db, document, 1);
  bindSession(db, state, document);
  table.scripts = [
    {
      id: 'preview',
      name: '',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: `if (${table.id}_LABEL.value==='preview') preview=session.getNextNumber('CHECK');`,
    },
    {
      id: 'late',
      name: '',
      event: 'AC',
      phase: '',
      attributes: {},
      text: `if (${table.id}_LABEL.value==='late') throw new Error('後処理失敗');`,
    },
  ];
  const run = (text: string) => {
    evaluateLoginScript(db, {
      ...document,
      scripts: [
        {
          id: 'run',
          name: '',
          event: 'LoginScript',
          phase: '',
          attributes: {},
          text: `var preview=''; var ev=instance.createTableEvaluator('${table.id}'); ${text.replaceAll('$TABLE', table.id)}`,
        },
      ],
    });
    return JSON.parse(state.attributes.Result ?? 'null');
  };
  try {
    db.exec('BEGIN IMMEDIATE');
    const before = controls();
    expect(
      run(
        `ev.setValueOf('$TABLE_LABEL','preview'); const count=ev.insert(true); session.setAttribute('Result',JSON.stringify({count,preview,id:ev.getValueOf('$TABLE_ID')}));`,
      ),
    ).toEqual({ count: 0, preview: 'C00010', id: '' });
    expect(controls()).toEqual(before);
    expect(db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n).toBe(0);
    expect(
      run(
        `ev.setValueOf('$TABLE_LABEL','a'.repeat(101)); const count=ev.insert(); session.setAttribute('Result',JSON.stringify({count,error:ev.getFieldOf('$TABLE_LABEL').getError()}));`,
      ),
    ).toMatchObject({ count: 0, error: expect.any(String) });
    expect(controls()).toEqual(before);
    expect(
      run(
        `ev.setValueOf('$TABLE_LABEL','actual'); const count=ev.insert(); session.setAttribute('Result',JSON.stringify({count,id:ev.getValueOf('$TABLE_ID')}));`,
      ),
    ).toEqual({ count: 1, id: 'P9' });
    expect(db.prepare('SELECT LABEL FROM ' + physical).get()!.LABEL).toBe('actual');
    endTransaction(db, false);
    expect(db.prepare('SELECT * FROM ' + physical).all()).toEqual([]);
    expect(controls().find((row) => row.IDNUMBER === 'PLAIN')).toMatchObject({ NRCURRENT: 1 });
    db.exec('BEGIN IMMEDIATE');
    expect(
      run(
        `ev.setValueOf('$TABLE_LABEL','late'); let error=''; try { ev.insert(); } catch(e) {error=e.message;} session.setAttribute('Result',JSON.stringify(error));`,
      ),
    ).toBe('後処理失敗');
    expect(db.prepare('SELECT * FROM ' + physical).all()).toEqual([]);
    endTransaction(db, false);
    expect(controls().find((row) => row.IDNUMBER === 'PLAIN')).toMatchObject({ NRCURRENT: 2 });
  } finally {
    if (db.isTransaction) endTransaction(db, false);
    db.close();
  }
  const saved = store.writeApplicationRecord(id, 'Auto_Edit', 'create', {
    definitionRevision: 1,
    values: { LABEL: '画面から保存' },
  })!;
  expect(saved.key).toEqual({ ID: 'P2' });
  expect(() =>
    store.writeApplicationRecord(id, 'Auto_Edit', 'create', {
      definitionRevision: 1,
      values: { LABEL: '画面から保存' },
    }),
  ).toThrow('重複');
  const reopened = openDatabase(path);
  expect(
    reopened
      .prepare(
        'SELECT NRCURRENT FROM ' +
          quote(physicalTable(reopened, document.id, numbers.id)) +
          ' WHERE IDNUMBER=?',
      )
      .get('PLAIN'.padEnd(16))!.NRCURRENT,
  ).toBe(3);
  reopened.close();
});

function worker(path: string, definition: string, mode: string) {
  return new Promise<{ code: number | null; numbers: string[] }>((resolve, reject) => {
    const process = spawn(
      globalThis.process.execPath,
      ['--import', 'tsx', 'tests/fixtures/numbering-worker.ts', path, definition, mode],
      { windowsHide: true },
    );
    let stdout = '',
      stderr = '';
    process.stdout.on('data', (data) => {
      stdout += data;
    });
    process.stderr.on('data', (data) => {
      stderr += data;
    });
    process.on('error', reject);
    process.on('close', (code) => {
      try {
        if (code !== 0 && code !== 17) throw new Error(stderr);
        resolve({ code, numbers: JSON.parse(stdout) });
      } catch (error) {
        reject(error);
      }
    });
  });
}

test('process exit after reservation recovers exactly once and multiple processes never receive duplicate numbers', async () => {
  const { db, path, document, definition, physical } = setup();
  db.exec('UPDATE ' + physical + ' SET NRCURRENT=1, NRNUMDIGIT=6');
  db.close();
  const definitionPath = path + '.json';
  writeFileSync(definitionPath, JSON.stringify(definition));
  const crashed = await worker(path, definitionPath, 'crash');
  expect(crashed).toEqual({ code: 17, numbers: ['P000001'] });
  let reopened = openDatabase(path);
  expect(getNextNumber(reopened, document, 'PLAIN')).toBe('P000002');
  reopened.close();
  const results = await Promise.all(
    Array.from({ length: 3 }, () => worker(path, definitionPath, 'allocate')),
  );
  const numbers = results.flatMap((result) => result.numbers).sort();
  expect(numbers).toEqual(
    Array.from({ length: 24 }, (_, index) => 'P' + String(index + 3).padStart(6, '0')),
  );
  reopened = openDatabase(path);
  expect(reopened.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n).toBe(26);
  reopened.close();
}, 30000);

test('a failure reflecting a durable reservation cannot cause reuse after recovery', () => {
  const { db, path, document, physical } = setup();
  db.exec(
    'CREATE TRIGGER reject_number BEFORE UPDATE ON ' +
      physical +
      " BEGIN SELECT RAISE(ABORT,'simulated reflection failure'); END",
  );
  expect(() => getNextNumber(db, document, 'PLAIN')).toThrow('simulated reflection failure');
  db.close();
  expect(() => openDatabase(path)).toThrow('simulated reflection failure');
  const repair = new DatabaseSync(path);
  repair.exec('DROP TRIGGER reject_number');
  repair.close();
  const recovered = openDatabase(path);
  try {
    expect(getNextNumber(recovered, document, 'PLAIN')).toBe('P1');
    expect(recovered.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n).toBe(2);
  } finally {
    recovered.close();
  }
});

test('XF000 numbering survives normal completion without commit, cancellation and failure after explicit commit', async () => {
  const { db, store, id, document, definition, launch, rows: controls } = setup('ActorNumbers');
  const table = document.tables[1]!;
  const physical = quote(physicalTable(db, document.id, table.id));
  const start = (revision: number) =>
    store.startExecution(id, launch.id, {
      requestId: randomUUID(),
      definitionRevision: revision,
      parameters: {},
    });
  try {
    const first = await start(1);
    expect(first.status, first.error).toBe('completed');
    expect(first.result?.Number).toBe('P9');
    expect(controls().find((row) => row.IDNUMBER === 'PLAIN')).toMatchObject({ NRCURRENT: 1 });
    launch.scripts[0]!.text = `session.setNextNumber('PLAIN',40); const ev=instance.createTableEvaluator('${table.id}'); ev.setValueOf('${table.id}_LABEL','取消'); ev.insert(); instance.cancelWithMessage('取消');`;
    store.saveApplication(id, 1, definition);
    store.applyApplication(id, 2, document.id);
    const cancelled = await start(2);
    expect(cancelled.status).toBe('failed');
    expect(cancelled.error).toContain('取消');
    expect(db.prepare('SELECT * FROM ' + physical).all()).toEqual([]);
    expect(controls().find((row) => row.IDNUMBER === 'PLAIN')).toMatchObject({ NRCURRENT: 41 });
    launch.scripts[0]!.text = `session.setNextNumber('PLAIN',70); const ev=instance.createTableEvaluator('${table.id}'); ev.setValueOf('${table.id}_LABEL','確定'); ev.insert(); instance.commit(); const later=instance.createTableEvaluator('${table.id}'); later.setValueOf('${table.id}_LABEL','後続'); later.insert(); throw new Error('後続失敗');`;
    store.saveApplication(id, 2, definition);
    store.applyApplication(id, 3, document.id);
    const partial = await start(3);
    expect(partial.status).toBe('failed');
    expect(partial.commits).toBe(1);
    expect(db.prepare('SELECT ID,LABEL FROM ' + physical).all()).toEqual([
      { ID: 'P70'.padEnd(30), LABEL: '確定' },
    ]);
    expect(controls().find((row) => row.IDNUMBER === 'PLAIN')).toMatchObject({ NRCURRENT: 72 });
  } finally {
    db.close();
  }
});

test('numbering during a child search is durable and normal list close commits without an explicit caller commit', async () => {
  const {
    db,
    store,
    id,
    launch,
    rows: controls,
  } = setup('SearchNumbers', (model) => {
    const search = newFunction('Search', model.rows, 'XF100');
    model.document.functions.push(search);
    model.launch.scripts[0]!.text = "instance.callFunction('Search');";
    model.rows.scripts = [
      {
        id: 'read-number',
        name: '',
        event: 'AR',
        phase: 'AR()',
        attributes: {},
        text: "session.getNextNumber('PLAIN');",
      },
    ];
  });
  const table = quote(physicalTable(db, 'SearchNumbers', 'SearchNumbers_Rows'));
  db.prepare('INSERT INTO ' + table + ' (ID,LABEL) VALUES (?,?)').run('seed'.padEnd(30), '検索行');
  try {
    const first = await store.startExecution(id, launch.id, {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: {},
    });
    expect(first.status, first.error).toBe('waiting');
    const stepId = first.pending!.stepId;
    expect(store.queryExecution(id, first.id, stepId, {}).total).toBe(1);
    const done = await store.replyExecution(id, first.id, { stepId, cancel: true, values: {} });
    expect(done.status, done.error).toBe('completed');
    expect(done.commits).toBe(1);
    expect(controls().find((row) => row.IDNUMBER === 'PLAIN')).toMatchObject({ NRCURRENT: 1 });
    expect(db.prepare('SELECT ID,LABEL FROM ' + table).all()).toEqual([
      { ID: 'seed'.padEnd(30), LABEL: '検索行' },
    ]);
  } finally {
    db.close();
  }
});

test('an unrecoverable reflection failure ends the execution visibly and retains its durable reservation', async () => {
  const { db, store, id, launch, physical, document } = setup('Failure');
  db.exec(
    'CREATE TRIGGER stop_mirror BEFORE UPDATE ON ' +
      physical +
      " BEGIN SELECT RAISE(ABORT,'復旧停止の試験'); END",
  );
  try {
    const result = await store.startExecution(id, launch.id, {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: {},
    });
    expect(result.status).toBe('failed');
    expect(result.error).toContain('復旧停止の試験');
  } finally {
    db.exec('DROP TRIGGER stop_mirror');
  }
  try {
    expect(getNextNumber(db, document, 'PLAIN')).toBe('P1');
  } finally {
    db.close();
  }
});
