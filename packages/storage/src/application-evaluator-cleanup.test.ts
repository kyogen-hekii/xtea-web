import { expect, test, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executionFixture } from '../../../tests/fixtures/execution';
import { numberingFixture } from '../../../tests/fixtures/numbering';
import { getNextNumber } from './application-numbering';
import { ProjectStore } from './index';
import { openDatabase, endTransaction } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { bindSession, newRuntimeSession } from './application-session';
import { TableEvaluators } from './application-table-evaluator';
import { RuleExecution, RuleVMError } from './application-rule-execution';

function fixture() {
  const m = executionFixture('HostCleanup');
  const numbers = numberingFixture('HostCleanup').numbers;
  m.document.tables.push(numbers);
  m.document.attributes.NumberingTable = numbers.id;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-evaluator-cleanup-')));
  const id = store.create({ name: 'Host cleanup' }).id;
  store.saveApplication(id, 0, m.definition);
  store.applyApplication(id, 1, m.document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  const control = quote(physicalTable(db, m.document.id, numbers.id));
  db.prepare(
    'INSERT INTO ' +
      control +
      ' (IDNUMBER,NRCURRENT,NRNUMDIGIT,TXPREFIX,FGWITHCD) VALUES (?,?,?,?,?)',
  ).run('PLAIN'.padEnd(16), 0, 3, 'N', 'F');
  const session = newRuntimeSession(db, m.document, 1);
  bindSession(db, session, m.document);
  const snapshot = () => ({
    rows: db.prepare('SELECT * FROM ' + quote(physicalTable(db, m.document.id, m.table.id))).all(),
    history: db.prepare('SELECT * FROM xtea_app_history').all(),
    versions: db.prepare('SELECT * FROM xtea_app_versions').all(),
  });
  const registry = () => {
    const ev = new TableEvaluators(db, m.document, m.root.id);
    ev.request({ action: 'create', args: [m.table.id] });
    return ev;
  };
  const begin = (ev: TableEvaluators, checkOnly = false) =>
    ev.request({ id: 0, action: 'begin', args: [checkOnly] });
  const insert = (ev: TableEvaluators, ID: string) =>
    ev.request({
      id: 0,
      action: 'persist',
      args: [{ kind: 'insert', values: { ID, COUNT: '10' } }],
    });
  return { ...m, db, session, snapshot, registry, begin, insert, control };
}

test('RV-S08-02: quota does not reject guest abort; caught quota still retires the VM after host unwind', () => {
  const f = fixture();
  const requests = vi.spyOn(TableEvaluators.prototype, 'request');
  const rules = new RuleExecution(f.db, f.document, f.root.id);
  f.table.scripts = [
    {
      id: 'quota',
      name: 'quota',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: `
    var op=instance.createTableOperator('Insert','${f.table.id}');op.addValue('ID',2);op.addValue('COUNT',2);op.execute();
    session.setAttribute('discard','yes');
    for(var i=0;i<1001;i++) session.getToday();`,
    },
  ];
  try {
    f.db.exec('BEGIN IMMEDIATE');
    expect(() =>
      rules.run(
        [
          {
            id: 'caller',
            name: 'caller',
            event: 'execute',
            phase: '',
            attributes: {},
            text: `
      var ev=instance.createTableEvaluator('${f.table.id}');
      ev.setValueOf('${f.table.id}_ID',1);ev.setValueOf('${f.table.id}_COUNT',1);
      try {ev.insert();} catch(error) { /* guest cannot turn exhaustion into success */ }`,
          },
        ],
        'execute',
      ),
    ).toThrow(RuleVMError);
    const aborts = requests.mock.calls
      .map(([request]) => request)
      .filter((request) => request.action === 'abort');
    expect(aborts).toHaveLength(1);
    expect(aborts[0]!.args[0]).toMatch(/^evaluator_/);
    expect(TableEvaluators.inOperation(f.db)).toBe(false);
    expect(f.snapshot()).toEqual({ rows: [], history: [], versions: [] });
    expect(f.session.attributes.discard).toBe('yes'); // Session memory is not SQL work.
    expect(() => rules.run([], 'retry')).toThrow('API呼出回数');
    expect(() => rules.close()).not.toThrow();
    // Same connection, a new VM; no stale ownership suppresses the new write.
    const fresh = new RuleExecution(f.db, f.document, f.root.id);
    try {
      fresh.run(
        [
          {
            id: 'fresh',
            name: '',
            event: 'execute',
            phase: '',
            attributes: {},
            text: `
        var op=instance.createTableOperator('Insert','${f.table.id}');op.addValue('ID',3);op.addValue('COUNT',3);op.execute();`,
          },
        ],
        'execute',
      );
      expect(f.snapshot().rows).toMatchObject([{ ID: 3, COUNT: 3 }]);
      expect(f.snapshot().history).toHaveLength(1);
      expect(f.snapshot().versions).toHaveLength(1);
    } finally {
      fresh.close();
    }
  } finally {
    requests.mockRestore();
    rules.close();
    if (f.db.isTransaction) f.db.exec('ROLLBACK');
    f.db.close();
  }
});

test('RV-S08-02: host cleanup unwinds nested registries without guest execution or loss of an outer owner', () => {
  const f = fixture();
  const parent = f.registry();
  const child = f.registry();
  try {
    f.db.exec('BEGIN IMMEDIATE');
    f.session.attributes.owner = 'retained';
    const parentToken = f.begin(parent);
    f.insert(parent, '1');
    f.begin(child, true);
    f.insert(child, '2');
    f.session.attributes.owner = 'discard';
    child.abortPending();
    expect(child.hasPendingOperations).toBe(false);
    expect(TableEvaluators.inOperation(f.db)).toBe(true);
    expect(f.snapshot().rows).toMatchObject([{ ID: 1, COUNT: 10 }]);
    expect(f.snapshot().history).toHaveLength(1);
    expect(f.snapshot().versions).toHaveLength(1);
    expect(f.session.attributes.owner).toBe('discard'); // Child memory effect survives its savepoint.
    parent.request({ id: 0, action: 'abort', args: [parentToken] });
    expect(TableEvaluators.inOperation(f.db)).toBe(false);
    expect(f.snapshot()).toEqual({ rows: [], history: [], versions: [] });
  } finally {
    child.close();
    parent.close();
    if (f.db.isTransaction) f.db.exec('ROLLBACK');
    f.db.close();
  }
});

for (const separateVMs of [false, true])
  test(`RV-S08-02: vanished SQL savepoints report errors but drain ownership and preview resources (child VM=${separateVMs})`, () => {
    const f = fixture();
    const parent = f.registry();
    const child = separateVMs ? f.registry() : parent;
    try {
      f.db.exec('BEGIN IMMEDIATE; SAVEPOINT ancestor');
      f.begin(parent, true);
      f.insert(parent, '1');
      f.begin(child, true);
      f.insert(child, '2');
      f.db.exec('ROLLBACK TO ancestor');
      expect(() => child.close()).toThrow('no such savepoint');
      expect(child.hasPendingOperations).toBe(false);
      if (separateVMs) {
        expect(TableEvaluators.inOperation(f.db)).toBe(true);
        expect(() => parent.close()).toThrow('no such savepoint');
      }
      expect(parent.hasPendingOperations).toBe(false);
      expect(TableEvaluators.inOperation(f.db)).toBe(false);
      expect(f.snapshot()).toEqual({ rows: [], history: [], versions: [] });
      // Failed cleanup is observable, but no stale preview/atomic owner survives it.
      const next = f.registry();
      const token = f.begin(next);
      f.insert(next, '3');
      next.request({ id: 0, action: 'finish', args: [token] });
      expect(TableEvaluators.inOperation(f.db)).toBe(false);
      expect(f.snapshot().rows).toMatchObject([{ ID: 3, COUNT: 10 }]);
      next.close();
      expect(getNextNumber(f.db, f.document, 'PLAIN')).toBe('N000');
      endTransaction(f.db, false);
      // A leaked preview would make this reservation disappear with rollback.
      expect(f.db.prepare('SELECT NRCURRENT FROM ' + f.control).get()!.NRCURRENT).toBe(1);
      expect(f.snapshot().rows).toEqual([]);
    } finally {
      child.close();
      parent.close();
      if (f.db.isTransaction) f.db.exec('ROLLBACK');
      f.db.close();
    }
  });
