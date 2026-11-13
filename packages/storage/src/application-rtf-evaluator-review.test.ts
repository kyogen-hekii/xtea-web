import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { newField } from '@xtea/model';
import { numberingFixture } from '../../../tests/fixtures/numbering';
import { ProjectStore } from './index';
import { openDatabase, endTransaction } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { bindSession, newRuntimeSession } from './application-session';
import { evaluateLoginScript } from './application-rules';

function setup(kind: 'PK' | 'SK' | 'non-key' | 'blank' | 'ordinary' = 'SK', numbered = true) {
  const f = numberingFixture('ReviewSequence');
  const table = f.document.tables[1]!;
  if (kind === 'PK') {
    table.fields[0] = { ...table.fields[0]!, type: 'VARCHAR', size: 4, attributes: {} };
    table.fields.push({
      ...newField('SERIAL', 'Generated'),
      type: 'CHAR',
      size: 30,
      attributes: numbered ? { TypeOptions: 'AUTO_NUMBER(PLAIN)' } : {},
    });
  } else if (kind === 'ordinary') table.fields[0]!.attributes = {};
  if (['PK', 'SK', 'non-key'].includes(kind)) table.fields[1]!.size = 4;
  if (kind === 'non-key') table.keys = table.keys.filter((key) => key.type === 'PK');
  table.scripts = [
    { id: 'bc', name: 'bc', event: 'BC', phase: 'AR()', attributes: {}, text: "trace.push('BC');" },
    { id: 'bu', name: 'bu', event: 'BU', phase: 'AR()', attributes: {}, text: "trace.push('BU');" },
    {
      id: 'ac',
      name: 'ac',
      event: 'AC',
      phase: '',
      attributes: {},
      text: `trace.push('AC:'+${table.id}_ID.getValue());`,
    },
    { id: 'au', name: 'au', event: 'AU', phase: '', attributes: {}, text: "trace.push('AU');" },
  ];
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-rtf-evaluator-review-')));
  const id = store.create({ name: 'Evaluator persistence boundary' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  const rowsTable = quote(physicalTable(db, f.document.id, table.id));
  const numbersTable = quote(physicalTable(db, f.document.id, f.numbers.id));
  db.prepare(
    `INSERT INTO ${numbersTable} (IDNUMBER,NRCURRENT,NRNUMDIGIT,TXPREFIX,FGWITHCD) VALUES (?,?,?,?,?)`,
  ).run('PLAIN'.padEnd(16), 9, 1, 'P', 'F');
  const state = newRuntimeSession(db, f.document, 1);
  bindSession(db, state, f.document);
  const rows = () => db.prepare('SELECT * FROM ' + rowsTable + ' ORDER BY ID').all();
  const controls = () => db.prepare('SELECT * FROM ' + numbersTable + ' ORDER BY IDNUMBER').all();
  const run = (text: string) => {
    evaluateLoginScript(db, {
      ...f.document,
      scripts: [
        {
          id: 'run',
          name: '',
          event: 'LoginScript',
          phase: '',
          attributes: {},
          text: `var trace=[];var ev=instance.createTableEvaluator('${table.id}');${text.replaceAll('$TABLE', table.id)}`,
        },
      ],
    });
    return JSON.parse(state.attributes.Result!);
  };
  const close = () => {
    if (db.isTransaction) endTransaction(db, false);
    db.close();
  };
  return { ...f, table, db, rowsTable, numbersTable, rows, controls, run, close };
}

for (const kind of ['PK', 'SK', 'non-key'] as const)
  test(`RV-RTF-1111A-01/02 ${kind} VARCHAR overflow keeps SQL -1, generated value and consumed number`, () => {
    const f = setup(kind);
    try {
      const before = f.controls();
      f.db.exec('BEGIN IMMEDIATE');
      const result = f.run(`
        ev.setValueOf('$TABLE_LABEL','${kind === 'PK' ? 'ok' : 'xxxxx'}');
        ${kind === 'PK' ? "ev.setValueOf('$TABLE_ID','xxxxx');" : ''}
        var check=ev.insert(true);var beforeNumber=ev.getValueOf('$TABLE_${kind === 'PK' ? 'SERIAL' : 'ID'}');
        var count=ev.insert();session.setAttribute('Result',JSON.stringify({check:check,count:count,
          number:ev.getValueOf('$TABLE_${kind === 'PK' ? 'SERIAL' : 'ID'}'),beforeNumber:beforeNumber,
          errors:[ev.getFieldOf('$TABLE_ID').getError(),ev.getFieldOf('$TABLE_LABEL').getError()],trace:trace}));`);
      // XFTableEvaluator.java:547–562,690–765,919–975: lookup first, then
      // assign the number, then SQL. Failed SQL is -1, not a field validation0.
      expect(result).toEqual({
        check: 0,
        count: -1,
        beforeNumber: '',
        number: 'P9',
        errors: ['', ''],
        trace: ['BC', 'BC'],
      });
      expect(f.rows()).toEqual([]);
      expect(f.controls()).toEqual([{ ...before[0]!, NRCURRENT: 1, UPDCOUNTER: 1 }]);
      expect(f.db.prepare('SELECT table_id FROM xtea_app_versions').all()).toEqual([
        { table_id: f.numbers.id },
      ]);
      expect(f.db.prepare('SELECT * FROM xtea_app_history').all()).toHaveLength(1);
      endTransaction(f.db, false);
      expect(f.controls()[0]).toMatchObject({ NRCURRENT: 1, UPDCOUNTER: 1 });
      expect(f.rows()).toEqual([]);
    } finally {
      f.close();
    }
  });

test('RV-RTF-1111A-01 non-numbered PK overflow performs its lookup then returns SQL -1', () => {
  const f = setup('PK', false);
  try {
    const controls = f.controls();
    f.db.exec('BEGIN IMMEDIATE');
    const result = f.run(`ev.setValueOf('$TABLE_ID','xxxxx');ev.setValueOf('$TABLE_LABEL','ok');
      var check=ev.insert(true),count=ev.insert();session.setAttribute('Result',JSON.stringify({check:check,count:count,error:ev.getFieldOf('$TABLE_ID').getError(),trace:trace}));`);
    expect(result).toEqual({ check: 0, count: -1, error: '', trace: ['BC', 'BC'] });
    expect(f.rows()).toEqual([]);
    expect(f.controls()).toEqual(controls);
    expect(f.db.prepare('SELECT * FROM xtea_app_history').all()).toEqual([]);
  } finally {
    f.close();
  }
});

test('RV-RTF-1111A-01 non-numbered PK duplicates retain field validation0', () => {
  const f = setup('PK', false);
  try {
    f.db.prepare('INSERT INTO ' + f.rowsTable + ' (ID,LABEL) VALUES (?,?)').run('used', 'old');
    const before = f.rows(),
      controls = f.controls();
    f.db.exec('BEGIN IMMEDIATE');
    const result = f.run(`ev.setValueOf('$TABLE_ID','used');ev.setValueOf('$TABLE_LABEL','new');
      var count=ev.insert();session.setAttribute('Result',JSON.stringify({count:count,error:ev.getFieldOf('$TABLE_ID').getError(),trace:trace}));`);
    expect(result).toEqual({ count: 0, error: expect.stringContaining('重複'), trace: ['BC'] });
    expect(f.rows()).toEqual(before);
    expect(f.controls()).toEqual(controls);
    expect(f.db.prepare('SELECT * FROM xtea_app_history').all()).toEqual([]);
  } finally {
    f.close();
  }
});

test('RV-RTF-1111A-01 SK update overflow runs BU without AU, returns -1 and leaves rows/counter unchanged', () => {
  const f = setup();
  try {
    f.db
      .prepare('INSERT INTO ' + f.rowsTable + ' (ID,LABEL) VALUES (?,?)')
      .run('A'.padEnd(30), 'old');
    const before = f.rows(),
      controls = f.controls();
    f.db.exec('BEGIN IMMEDIATE');
    const result = f.run(`ev.addKeyValue('ID','A');ev.next();trace=[];
      ev.setValueOf('$TABLE_LABEL','xxxxx');var check=ev.update(true),count=ev.update();
      session.setAttribute('Result',JSON.stringify({check:check,count:count,error:ev.getFieldOf('$TABLE_LABEL').getError(),trace:trace}));`);
    expect(result).toEqual({ check: 0, count: -1, error: '', trace: ['BU', 'BU'] });
    expect(f.rows()).toEqual(before);
    expect(f.controls()).toEqual(controls);
    expect(f.db.prepare('SELECT * FROM xtea_app_history').all()).toEqual([]);
  } finally {
    f.close();
  }
});

test('RV-RTF-1111A-01 actual SK duplicates still reject before numbering or SQL', () => {
  const f = setup();
  try {
    f.db
      .prepare('INSERT INTO ' + f.rowsTable + ' (ID,LABEL) VALUES (?,?)')
      .run('A'.padEnd(30), 'used');
    const before = f.rows(),
      controls = f.controls();
    f.db.exec('BEGIN IMMEDIATE');
    const result = f.run(`ev.setValueOf('$TABLE_LABEL','used');var count=ev.insert();
      session.setAttribute('Result',JSON.stringify({count:count,error:ev.getFieldOf('$TABLE_LABEL').getError(),number:ev.getValueOf('$TABLE_ID'),trace:trace}));`);
    expect(result).toEqual({
      count: 0,
      error: expect.stringContaining('重複'),
      number: '',
      trace: ['BC'],
    });
    expect(f.rows()).toEqual(before);
    expect(f.controls()).toEqual(controls);
    expect(f.db.prepare('SELECT * FROM xtea_app_history').all()).toEqual([]);
  } finally {
    f.close();
  }
});

for (const cause of ['missing', 'negative-check'] as const)
  test(`RV-RTF-1111A-03 ${cause} AUTO_NUMBER inserts a blank CHAR NOT NULL primary key and runs AC`, () => {
    const f = setup('blank');
    try {
      if (cause === 'missing') f.db.exec('DELETE FROM ' + f.numbersTable);
      else f.db.exec('UPDATE ' + f.numbersTable + " SET NRCURRENT=-7,FGWITHCD='T'");
      const controls = f.controls();
      f.db.exec('BEGIN IMMEDIATE');
      const result =
        f.run(`ev.setValueOf('$TABLE_LABEL','ok');var check=ev.insert(true),count=ev.insert();
        session.setAttribute('Result',JSON.stringify({check:check,count:count,number:ev.getValueOf('$TABLE_ID'),
        error:ev.getFieldOf('$TABLE_ID').getError(),trace:trace}));`);
      // XFTableEvaluator.java:548–562,845–877 and XFUtility.java:926–935:
      // no second user-input validation; SQL pads the generated empty CHAR.
      expect(result).toEqual({
        check: 0,
        count: 1,
        number: '',
        error: '',
        trace: ['BC', 'BC', 'AC:'],
      });
      expect(f.rows()).toEqual([{ ID: ' '.repeat(30), LABEL: 'ok', UPDCOUNTER: 0 }]);
      expect(f.controls()).toEqual(controls);
      expect(f.db.prepare('SELECT table_id FROM xtea_app_versions').all()).toEqual([
        { table_id: f.table.id },
      ]);
      expect(f.db.prepare('SELECT * FROM xtea_app_history').all()).toHaveLength(1);
      endTransaction(f.db, true);
      expect(f.rows()).toHaveLength(1);
      expect(f.controls()).toEqual(controls);
    } finally {
      f.close();
    }
  });

test('RV-RTF-1111A-03 ordinary missing user keys remain validation0, not blank INSERTs', () => {
  const f = setup('ordinary');
  try {
    const controls = f.controls();
    f.db.exec('BEGIN IMMEDIATE');
    const result = f.run(`ev.setValueOf('$TABLE_LABEL','ok');var count=ev.insert();
      session.setAttribute('Result',JSON.stringify({count:count,error:ev.getFieldOf('$TABLE_ID').getError(),trace:trace}));`);
    expect(result).toEqual({ count: 0, error: expect.stringContaining('入力'), trace: ['BC'] });
    expect(f.rows()).toEqual([]);
    expect(f.controls()).toEqual(controls);
  } finally {
    f.close();
  }
});
