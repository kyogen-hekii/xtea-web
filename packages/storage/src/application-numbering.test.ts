import { test, expect, vi } from 'vitest';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { newField, newFunction } from '@xtea/model';
import { numberingFixture } from '../../../tests/fixtures/numbering';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { ProjectStore } from './index';
import { openDatabase, endTransaction, backupDatabase, bindTransactionGuard } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { getNextNumber, setNextNumber } from './application-numbering';
import { writeApplicationRecord } from './application-runtime';
import { migrateLegacyNumbering } from './numbering-migration';
import { bindSession, newRuntimeSession, runtimeSession } from './application-session';
import { evaluateLoginScript } from './application-rules';
import {
  beginNumberingPreview,
  ensureNumberingJournal,
  recoverNumbering,
} from './numbering-journal';
import { persistentDataChange } from './connection-persistence';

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

test('RV-FIX-1106C-03 numbering updates recompute generated columns through rollback and restart', () => {
  const f = setup('GeneratedNumbers');
  try {
    f.db.exec(
      `ALTER TABLE ${f.physical} ADD COLUMN DERIVED TEXT AS (TXPREFIX || NRCURRENT || '!') VIRTUAL`,
    );
    f.db.exec('BEGIN IMMEDIATE');
    expect(getNextNumber(f.db, f.document, 'PLAIN')).toBe('P9');
    endTransaction(f.db, false);
    expect(f.rows().find((row) => row.IDNUMBER === 'PLAIN')).toMatchObject({
      NRCURRENT: 1,
      DERIVED: 'P1!',
      UPDCOUNTER: 1,
    });
    f.db.exec('BEGIN IMMEDIATE');
    expect(getNextNumber(f.db, f.document, 'PLAIN')).toBe('P1'); // one-digit counter wraps after 9
    f.db.exec('ROLLBACK');
    f.db.close();
    const reopened = openDatabase(f.path);
    try {
      expect(
        reopened
          .prepare(
            `SELECT NRCURRENT,DERIVED,UPDCOUNTER FROM ${f.physical} WHERE rtrim(IDNUMBER)='PLAIN'`,
          )
          .get(),
      ).toEqual({ NRCURRENT: 2, DERIVED: 'P2!', UPDCOUNTER: 2 });
      const history = reopened.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all();
      const versions = reopened.prepare('SELECT * FROM xtea_app_versions').all();
      expect(history).toHaveLength(2);
      expect(versions).toHaveLength(1);
      expect(versions[0]!.token).toBe(history[1]!.id);
      recoverNumbering(reopened);
      expect(reopened.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all()).toEqual(
        history,
      );
      expect(reopened.prepare('SELECT * FROM xtea_app_versions').all()).toEqual(versions);
    } finally {
      reopened.close();
    }
  } finally {
    if (f.db.isOpen) f.db.close();
  }
});

test('preview mirrors and pure rollback never claim an independent durable data change', () => {
  const f = setup('PreviewPersistence');
  try {
    const before = persistentDataChange(f.db);
    f.db.exec('BEGIN IMMEDIATE');
    const endPreview = beginNumberingPreview(f.db);
    try {
      setNextNumber(f.db, f.document, 'PLAIN', 42);
      expect(
        (f.rows().find((row) => row.IDNUMBER === 'PLAIN') as Record<string, unknown>).NRCURRENT,
      ).toBe(42);
      expect(persistentDataChange(f.db)).toBe(before);
    } finally {
      endPreview();
    }
    endTransaction(f.db, false);
    expect(persistentDataChange(f.db)).toBe(before);
    expect(
      (f.rows().find((row) => row.IDNUMBER === 'PLAIN') as Record<string, unknown>).NRCURRENT,
    ).toBe(9);
  } finally {
    f.db.close();
  }
});

test('reversible CHECK mirrors remain visible across nested previews without publishing either counter', () => {
  const f = setup('ReversiblePreview');
  try {
    const initial = f.rows();
    const logs = () => f.db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all();
    const versions = () => f.db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all();
    const before = [logs(), versions()];
    f.db.exec('BEGIN IMMEDIATE');
    const end = beginNumberingPreview(f.db, 'reversible');
    setNextNumber(f.db, f.document, 'PLAIN', 5);
    const middle = f.rows();
    expect(middle.find((row) => row.IDNUMBER === 'PLAIN')).toMatchObject({ NRCURRENT: 5 });
    f.db.exec('SAVEPOINT inner_preview');
    const nested = beginNumberingPreview(f.db);
    expect(getNextNumber(f.db, f.document, 'PLAIN')).toBe('P5');
    expect(f.rows().find((row) => row.IDNUMBER === 'PLAIN')).toMatchObject({ NRCURRENT: 6 });
    f.db.exec('ROLLBACK TO inner_preview; RELEASE inner_preview');
    nested();
    expect(f.rows()).toEqual(middle);
    end(true);
    endTransaction(f.db, true);
    expect(f.rows()).toEqual(initial);
    expect([logs(), versions()]).toEqual(before);
  } finally {
    f.db.close();
  }
});

test('reversible CHECK refuses control triggers and refuses to overwrite a changed live counter', () => {
  const f = setup('ReversibleGuard');
  try {
    const initial = f.rows();
    f.db.exec(
      `CREATE TABLE mirror_effect(value INTEGER); CREATE TRIGGER observe_counter AFTER UPDATE ON ${f.physical} BEGIN INSERT INTO mirror_effect VALUES (NEW.NRCURRENT); END`,
    );
    f.db.exec('BEGIN IMMEDIATE');
    const end = beginNumberingPreview(f.db, 'reversible');
    expect(() => getNextNumber(f.db, f.document, 'PLAIN')).toThrow('仮採番');
    end();
    endTransaction(f.db, false);
    expect(f.db.prepare('SELECT * FROM mirror_effect').all()).toEqual([]);
    expect(f.rows()).toEqual(initial);
    f.db.exec('DROP TRIGGER observe_counter; BEGIN IMMEDIATE');
    const endConflict = beginNumberingPreview(f.db, 'reversible');
    setNextNumber(f.db, f.document, 'PLAIN', 5);
    f.db.prepare(`UPDATE ${f.physical} SET NRCURRENT=3 WHERE IDNUMBER=?`).run('PLAIN'.padEnd(16));
    expect(() => endConflict(true)).toThrow('制御行が変更');
    endTransaction(f.db, false);
    expect(f.rows()).toEqual(initial);
  } finally {
    f.db.close();
  }
});

test('a committed reservation is reported even when its first main-DB mirror fails; recovery is durable too', () => {
  const f = setup('FailedMirrorPersistence');
  const prepare = f.db.prepare;
  let fail = true;
  const spy = vi.spyOn(f.db, 'prepare').mockImplementation((sql) => {
    if (fail && sql.startsWith('INSERT INTO xtea_app_versions')) {
      fail = false;
      throw Error('mirror probe');
    }
    return prepare.call(f.db, sql);
  });
  try {
    f.db.exec('BEGIN IMMEDIATE');
    expect(() => setNextNumber(f.db, f.document, 'PLAIN', 42)).toThrow('mirror probe');
    const journalCommit = persistentDataChange(f.db);
    expect(journalCommit).toBeDefined();
    endTransaction(f.db, false);
    expect(persistentDataChange(f.db)).toBeDefined();
    expect(persistentDataChange(f.db)).not.toBe(journalCommit);
    expect(
      (f.rows().find((row) => row.IDNUMBER === 'PLAIN') as Record<string, unknown>).NRCURRENT,
    ).toBe(42);
    const recovered = persistentDataChange(f.db);
    recoverNumbering(f.db);
    expect(persistentDataChange(f.db)).toBe(recovered);
  } finally {
    spy.mockRestore();
    f.db.close();
  }
});

test('a fresh connection reports independently committed recovery but not an empty recovery', () => {
  const f = setup('FreshRecoveryPersistence');
  let observer: DatabaseSync | undefined;
  try {
    f.db.exec('BEGIN IMMEDIATE');
    setNextNumber(f.db, f.document, 'PLAIN', 42);
    // Simulate process rollback before the normal helper can recover the journal.
    f.db.exec('ROLLBACK');
    observer = new DatabaseSync(f.path);
    expect(persistentDataChange(observer)).toBeUndefined();
    recoverNumbering(observer);
    const recovered = persistentDataChange(observer);
    expect(recovered).toBeDefined();
    expect(
      (f.rows().find((row) => row.IDNUMBER === 'PLAIN') as Record<string, unknown>).NRCURRENT,
    ).toBe(42);
    expect(observer.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n).toBe(1);
    recoverNumbering(observer);
    expect(persistentDataChange(observer)).toBe(recovered);
  } finally {
    observer?.close();
    f.db.close();
  }
});

test('independent numbering journal does not commit when its trusted connection guard is revoked', () => {
  for (const failureAt of [1, 2]) {
    const f = setup('GuardedNumbers');
    const journal = new DatabaseSync(f.path + '.numbers', { readOnly: true });
    try {
      const count = () => journal.prepare('SELECT COUNT(*) AS n FROM events').get()!.n;
      const before = count();
      const persistentBefore = persistentDataChange(f.db);
      let calls = 0;
      bindTransactionGuard(f.db, () => {
        if (++calls === failureAt) throw Error('revoked');
      });
      f.db.exec('BEGIN IMMEDIATE');
      expect(() => getNextNumber(f.db, f.document, 'PLAIN')).toThrow('revoked');
      expect(count()).toBe(before);
      expect(persistentDataChange(f.db)).toBe(persistentBefore);
      expect(
        (f.rows().find((row) => row.IDNUMBER === 'PLAIN') as Record<string, unknown>).NRCURRENT,
      ).toBe(9);
      endTransaction(f.db, false);
      bindTransactionGuard(f.db);
      expect(getNextNumber(f.db, f.document, 'PLAIN')).toBe('P9');
      expect(count()).toBe(Number(before) + 1);
    } finally {
      journal.close();
      if (f.db.isTransaction) endTransaction(f.db, false);
      f.db.close();
      rmSync(f.store.root, { recursive: true, force: true });
    }
  }
});

test('DB-tagged record and numbering targets fail before scripts, independent reservations, audit and data effects', () => {
  const f = setup('RemoteWrite');
  const { db, document, numbers, physical } = f;
  const table = document.tables[1]!;
  const edit = document.functions.find((fn) => fn.type === 'XF200')!;
  bindSession(db, newRuntimeSession(db, document, 1), document);
  table.scripts.push({
    id: 'side-effect',
    name: '',
    event: 'BC',
    phase: 'BR()',
    attributes: {},
    text: "session.getNextNumber('PLAIN');",
  });
  const count = () => {
    const journal = new DatabaseSync(f.path + '.numbers', { readOnly: true });
    try {
      return {
        numbers: db.prepare('SELECT * FROM ' + physical + ' ORDER BY IDNUMBER').all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY record_key').all(),
        business: db
          .prepare('SELECT * FROM ' + quote(physicalTable(db, document.id, table.id)))
          .all(),
        journal: journal.prepare('SELECT * FROM events ORDER BY sequence').all(),
      };
    } finally {
      journal.close();
    }
  };
  try {
    const baseline = count();
    const attempt = (operation: 'create' | 'update' | 'delete') =>
      writeApplicationRecord(db, edit.id, operation, {
        definitionRevision: 1,
        values: { LABEL: 'must not write' },
        key: { ID: 'P9' },
        revision: '0'.repeat(64),
      });
    table.attributes.DB = 'ReadOnly';
    for (const operation of ['create', 'update', 'delete'] as const)
      expect(() => attempt(operation)).toThrow(/ReadOnly.*RemoteWrite_Rows/);
    expect(count()).toEqual(baseline);
    delete table.attributes.DB;
    // A legacy binding can still carry DB even if the supplied active definition does not.
    const stored = { ...table, attributes: { ...table.attributes, DB: 'OldCopy' } };
    db.prepare('UPDATE xtea_table_bindings SET definition=? WHERE document=? AND table_id=?').run(
      JSON.stringify(stored),
      document.id,
      table.id,
    );
    expect(() => attempt('create')).toThrow(/OldCopy.*RemoteWrite_Rows/);
    // Inspect the saved physical name directly: the legacy-copy guard itself must remain active.
    expect(f.rows()).toEqual(
      baseline.numbers.map((row) => ({ ...row, IDNUMBER: String(row.IDNUMBER).trimEnd() })),
    );
    expect(db.prepare('SELECT * FROM xtea_app_history').all()).toEqual(baseline.history);
    db.prepare('UPDATE xtea_table_bindings SET definition=? WHERE document=? AND table_id=?').run(
      JSON.stringify(table),
      document.id,
      table.id,
    );
    numbers.attributes.DB = 'ReadOnly';
    expect(() => getNextNumber(db, document, 'PLAIN')).toThrow(
      /NumberingTable.*ReadOnly.*RemoteWrite_Control/,
    );
    expect(() => setNextNumber(db, document, 'PLAIN', 99)).toThrow(
      /NumberingTable.*ReadOnly.*RemoteWrite_Control/,
    );
    expect(count()).toEqual(baseline);
    delete numbers.attributes.DB;
    db.prepare('UPDATE xtea_table_bindings SET definition=? WHERE document=? AND table_id=?').run(
      JSON.stringify({ ...numbers, attributes: { ...numbers.attributes, DB: 'OldControl' } }),
      document.id,
      numbers.id,
    );
    expect(() => getNextNumber(db, document, 'PLAIN')).toThrow(/OldControl.*RemoteWrite_Control/);
    db.prepare('UPDATE xtea_table_bindings SET definition=? WHERE document=? AND table_id=?').run(
      JSON.stringify(numbers),
      document.id,
      numbers.id,
    );
    expect(count()).toEqual(baseline);
    // Ordinary main writes still reserve and persist normally.
    table.scripts = [];
    expect(attempt('create')!.values.ID).toBe('P9');
    expect(
      (f.rows().find((row) => row.IDNUMBER === 'PLAIN') as Record<string, unknown>).NRCURRENT,
    ).toBe(1);
  } finally {
    db.close();
  }
});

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
    // Session.java:1980–2011: an absent bound ID returns empty without writes.
    expect(getNextNumber(db, document, "' OR 1=1 --")).toBe('');
    expect(rows()).toEqual(before);
    expect(getNextNumber(db, document, 'PLAIN')).toBe('P9');
  } finally {
    db.close();
  }
});

test('guest APIs return empty for missing get rows and reject malformed definitions and controls before changes', () => {
  const { db, document, physical, rows } = setup('Malformed');
  bindSession(db, newRuntimeSession(db, document, 1), document);
  const call = (text: string) =>
    evaluateLoginScript(db, {
      ...document,
      scripts: [{ id: 'probe', name: '', event: 'LoginScript', phase: '', attributes: {}, text }],
    });
  try {
    const initial = rows();
    // Session.java:1980–2011 returns empty, not an exception, for absent get IDs.
    expect(
      call("session.setAttribute('missingNumber', session.getNextNumber('MISSING'))"),
    ).toBeUndefined();
    expect(runtimeSession(db).attributes.missingNumber).toBe('');
    expect(() => call("session.setNextNumber('MISSING', 3)")).toThrow('制御行');
    expect(() => call(`session.getNextNumber("' OR 1=1 --")`)).not.toThrow();
    expect(rows()).toEqual(initial);
    for (const [column, value] of [
      ['NRCURRENT', 2147483648],
      ['NRNUMDIGIT', -1],
      ['NRNUMDIGIT', 1001],
      ['UPDCOUNTER', -2147483649],
    ] as const) {
      db.prepare('UPDATE ' + physical + ' SET ' + column + '=? WHERE IDNUMBER=?').run(
        value,
        'PLAIN'.padEnd(16),
      );
      const invalid = rows();
      expect(() => call("session.getNextNumber('PLAIN')")).toThrow();
      expect(() => call("session.setNextNumber('PLAIN', 42)")).toThrow();
      if (column === 'NRNUMDIGIT' && value === 1001)
        expect(() => call("try {session.getNextNumber('PLAIN');} catch(e) {}")).toThrow(
          '採番の桁数は0〜1000で指定してください。',
        );
      expect(rows()).toEqual(invalid);
      db.prepare('UPDATE ' + physical + ' SET ' + column + '=? WHERE IDNUMBER=?').run(
        (initial.find((row) => row.IDNUMBER === 'PLAIN')! as Record<string, unknown>)[column] as
          | string
          | number,
        'PLAIN'.padEnd(16),
      );
    }
    document.attributes.NumberingTable = 'Unknown';
    expect(() => call("session.getNextNumber('PLAIN')")).toThrow('NumberingTable');
    document.attributes.NumberingTable = document.tables[0]!.id;
    document.tables[0]!.fields.find((field) => field.id === 'NRCURRENT')!.type = 'CHAR';
    expect(() => call("session.setNextNumber('PLAIN', 42)")).toThrow('採番制御表');
    expect(rows()).toEqual(initial);
    expect(db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n).toBe(0);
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
    for (const edge of edges.filter((edge) => edge.id !== 'NEGATIVECD')) {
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
      expect([getNextNumber(db, document, edge.id), getNextNumber(db, document, edge.id)]).toEqual(
        edge.values,
      );
      expect(rows().filter((row) => row.IDNUMBER === edge.id)).toEqual(edge.after);
    }
  } finally {
    db.close();
  }
});

test('empty numbering returns leave preview, Evaluator accessor and durable state untouched', () => {
  const f = setup('EmptyNumber');
  try {
    f.db.exec(
      'UPDATE ' + f.physical + " SET NRCURRENT=-7,FGWITHCD='T' WHERE rtrim(IDNUMBER)='PLAIN'",
    );
    const state = newRuntimeSession(f.db, f.document, 1);
    bindSession(f.db, state, f.document);
    const table = f.document.tables.find((table) => table.id !== f.numbers.id)!;
    const before = f.rows();
    const history = () => f.db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all();
    const versions = () => f.db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all();
    const durable = {
      history: history(),
      versions: versions(),
      revision: persistentDataChange(f.db),
    };
    // Session.java:1980–2011,2033–2059; XFTableEvaluator.java:1631–1640.
    evaluateLoginScript(f.db, {
      ...f.document,
      scripts: [
        {
          id: 'empty',
          name: '',
          event: 'LoginScript',
          phase: '',
          attributes: {},
          text: `var ev=instance.createTableEvaluator('${table.id}');
         session.setAttribute('empty',JSON.stringify([session.getNextNumber('ABSENT'),session.getNextNumber('PLAIN'),ev.getFieldOf('${table.id}_ID').getAutoNumber()]));`,
        },
      ],
    });
    expect(JSON.parse(state.attributes.empty!)).toEqual(['', '', '']);
    f.db.exec('BEGIN IMMEDIATE');
    const endPreview = beginNumberingPreview(f.db);
    try {
      expect(getNextNumber(f.db, f.document, 'ABSENT')).toBe('');
      expect(getNextNumber(f.db, f.document, 'PLAIN')).toBe('');
      expect(f.rows()).toEqual(before);
    } finally {
      endPreview();
      endTransaction(f.db, false);
    }
    expect(f.rows()).toEqual(before);
    expect({
      history: history(),
      versions: versions(),
      revision: persistentDataChange(f.db),
    }).toEqual(durable);
  } finally {
    if (f.db.isTransaction) endTransaction(f.db, false);
    f.db.close();
  }
});

test('O09-1111A-NEGATIVECD negative check-character numbering returns captured native values', () => {
  const { db, document, physical, rows } = setup('NativeNegativeCD');
  const edge = JSON.parse(
    readFileSync('docs/inventory/driver-core-1111a-reference.json', 'utf8'),
  ).binary.numberEdges.find((edge: { id: string }) => edge.id === 'NEGATIVECD');
  try {
    const row = edge.before[0];
    db.prepare(
      'INSERT INTO ' +
        physical +
        ' (IDNUMBER,NRCURRENT,NRNUMDIGIT,TXPREFIX,FGWITHCD,UPDCOUNTER) VALUES(?,?,?,?,?,?)',
    ).run(
      row.IDNUMBER.padEnd(16),
      row.NRCURRENT,
      row.NRNUMDIGIT,
      row.TXPREFIX,
      row.FGWITHCD,
      row.UPDCOUNTER,
    );
    expect([getNextNumber(db, document, edge.id), getNextNumber(db, document, edge.id)]).toEqual(
      edge.values,
    );
    expect(rows().filter((row) => row.IDNUMBER === edge.id)).toEqual(edge.after);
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

test.each([
  [' \tP \r', 'P'],
  [' \t\u00a0P\u00a0 \r', '\u00a0P\u00a0'],
])(
  'RV-M1A-1118-1111A-01 Java-trims control prefix %j for both Session and AUTO_NUMBER',
  (prefix, stem) => {
    const f = setup('TrimmedNumbers');
    try {
      f.db
        .prepare(
          `UPDATE ${f.physical} SET NRCURRENT=7,NRNUMDIGIT=3,TXPREFIX=? WHERE rtrim(IDNUMBER)='PLAIN'`,
        )
        .run(prefix);
      const initial = f.rows();
      const session = newRuntimeSession(f.db, f.document, 1);
      bindSession(f.db, session, f.document);
      f.db.exec('BEGIN IMMEDIATE');
      evaluateLoginScript(f.db, {
        ...f.document,
        scripts: [
          {
            id: 'run',
            name: '',
            event: 'LoginScript',
            phase: '',
            attributes: {},
            text: `session.setAttribute('direct',JSON.stringify(session.getNextNumber('PLAIN')));
          var ev=instance.createTableEvaluator('${f.document.tables[1]!.id}');
          ev.setValueOf('${f.document.tables[1]!.id}_LABEL','numbered');
          ev.insert(false);
          session.setAttribute('generated',JSON.stringify(ev.getValueOf('${f.document.tables[1]!.id}_ID')));`,
          },
        ],
      });
      endTransaction(f.db, true);
      expect(JSON.parse(session.attributes.direct!)).toBe(stem + '007');
      expect(JSON.parse(session.attributes.generated!)).toBe(stem + '008');
      const table = quote(physicalTable(f.db, f.document.id, f.document.tables[1]!.id));
      expect(f.db.prepare(`SELECT ID,LABEL,UPDCOUNTER FROM ${table}`).all()).toEqual([
        { ID: (stem + '008').padEnd(30), LABEL: 'numbered', UPDCOUNTER: 0 },
      ]);
      expect(f.rows()).toEqual(
        initial.map((row) =>
          row.IDNUMBER === 'PLAIN' ? { ...row, NRCURRENT: 9, UPDCOUNTER: 2 } : row,
        ),
      );
    } finally {
      if (f.db.isTransaction) endTransaction(f.db, false);
      f.db.close();
    }
  },
);

test.each([
  [' \tT \r', true],
  [' \t\u00a0T\u00a0 \r', false],
])('RV-M1A-1125-01 Java-trims the check flag %j before the T comparison', (flag, withCheck) => {
  const f = setup('TrimmedNumbers');
  try {
    f.db
      .prepare(
        `UPDATE ${f.physical} SET NRCURRENT=7,NRNUMDIGIT=3,TXPREFIX='P',FGWITHCD=? WHERE rtrim(IDNUMBER)='PLAIN'`,
      )
      .run(flag);
    const initial = f.rows();
    const session = newRuntimeSession(f.db, f.document, 1);
    bindSession(f.db, session, f.document);
    f.db.exec('BEGIN IMMEDIATE');
    evaluateLoginScript(f.db, {
      ...f.document,
      scripts: [
        {
          id: 'run',
          name: '',
          event: 'LoginScript',
          phase: '',
          attributes: {},
          text: `session.setAttribute('direct',JSON.stringify(session.getNextNumber('PLAIN')));
          var ev=instance.createTableEvaluator('${f.document.tables[1]!.id}');
          ev.setValueOf('${f.document.tables[1]!.id}_LABEL','numbered');
          ev.insert(false);
          session.setAttribute('generated',JSON.stringify(ev.getValueOf('${f.document.tables[1]!.id}_ID')));`,
        },
      ],
    });
    endTransaction(f.db, true);
    // Session.java:1993 passes FGWITHCD through getValueOf, whose Java trim
    // (XFTableOperator.java:1095, ≤ U+0020) keeps the NBSPs around T, so the
    // withCD.equals("T") comparison at :2044 fails and no check digit is added.
    expect(JSON.parse(session.attributes.direct!)).toBe(withCheck ? 'P0079' : 'P007');
    expect(JSON.parse(session.attributes.generated!)).toBe(withCheck ? 'P0082' : 'P008');
    const table = quote(physicalTable(f.db, f.document.id, f.document.tables[1]!.id));
    expect(f.db.prepare(`SELECT ID,LABEL,UPDCOUNTER FROM ${table}`).all()).toEqual([
      { ID: (withCheck ? 'P0082' : 'P008').padEnd(30), LABEL: 'numbered', UPDCOUNTER: 0 },
    ]);
    expect(f.rows()).toEqual(
      initial.map((row) =>
        row.IDNUMBER === 'PLAIN' ? { ...row, NRCURRENT: 9, UPDCOUNTER: 2 } : row,
      ),
    );
  } finally {
    if (f.db.isTransaction) endTransaction(f.db, false);
    f.db.close();
  }
});

test('Evaluator field getAutoNumber uses the shared control-table reservation API', () => {
  const { db, document } = setup('Getter');
  const table = document.tables[1]!;
  const state = newRuntimeSession(db, document, 1);
  bindSession(db, state, document);
  try {
    db.exec('BEGIN IMMEDIATE');
    evaluateLoginScript(db, {
      ...document,
      scripts: [
        {
          id: 'get',
          name: '',
          event: 'LoginScript',
          phase: '',
          attributes: {},
          text: `var field=instance.createTableEvaluator('${table.id}').getFieldOf('${table.id}_ID');
        session.setAttribute('Result',JSON.stringify([field.isAutoNumberField(),field.getAutoNumber()]));`,
        },
      ],
    });
    expect(JSON.parse(state.attributes.Result!)).toEqual([true, 'P9']);
    // One-digit reservation wraps 9 back to 1 (independent control-table policy).
    expect(
      db
        .prepare(
          'SELECT NRCURRENT FROM ' +
            quote(physicalTable(db, document.id, document.attributes.NumberingTable!)) +
            ' WHERE IDNUMBER=?',
        )
        .get('PLAIN'.padEnd(16))!.NRCURRENT,
    ).toBe(1);
  } finally {
    if (db.isTransaction) endTransaction(db, false);
    db.close();
  }
});

test('AUTO_NUMBER checks rules before reserving; CHECK previews and SQL/AC failures retain consumed numbers', () => {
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
        // Native Evaluator declarations/assignments remain local even after
        // checkOnly. Read the simulated reservation through its shared Instance,
        // rather than relying on the former write-through to caller globals.
        `ev.setValueOf('$TABLE_LABEL','preview'); const count=ev.insert(true);
         ev.evalScript('read preview', "instance.setVariant('NumberingPreview',preview);");
         session.setAttribute('Result',JSON.stringify({count,preview:instance.getVariant('NumberingPreview'),callerPreview:preview,id:ev.getValueOf('$TABLE_ID')}));`,
      ),
    ).toEqual({ count: 0, preview: 'C00010', callerPreview: '', id: '' });
    expect(controls()).toEqual(before);
    expect(db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n).toBe(0);
    expect(
      run(
        `ev.setValueOf('$TABLE_LABEL','a'.repeat(101)); const count=ev.insert(); session.setAttribute('Result',JSON.stringify({count,error:ev.getFieldOf('$TABLE_LABEL').getError(),id:ev.getValueOf('$TABLE_ID')}));`,
      ),
    ).toEqual({ count: -1, error: '', id: 'P9' });
    // XFTableEvaluator.java:547–562,690–765,919–975: SK lookup does not
    // validate VARCHAR storage length. The SQL fails AFTER number assignment.
    expect(controls().find((row) => row.IDNUMBER === 'PLAIN')).toMatchObject({
      NRCURRENT: 1,
      UPDCOUNTER: 1,
    });
    expect(
      run(
        `ev.setValueOf('$TABLE_LABEL','actual'); const count=ev.insert(); session.setAttribute('Result',JSON.stringify({count,id:ev.getValueOf('$TABLE_ID')}));`,
      ),
    ).toEqual({ count: 1, id: 'P1' });
    expect(db.prepare('SELECT LABEL FROM ' + physical).get()!.LABEL).toBe('actual');
    endTransaction(db, false);
    expect(db.prepare('SELECT * FROM ' + physical).all()).toEqual([]);
    expect(controls().find((row) => row.IDNUMBER === 'PLAIN')).toMatchObject({ NRCURRENT: 2 });
    db.exec('BEGIN IMMEDIATE');
    expect(
      run(
        `ev.setValueOf('$TABLE_LABEL','late'); let error=''; try { ev.insert(); } catch(e) {error=e.message;} session.setAttribute('Result',JSON.stringify(error));`,
      ),
    ).toBe('後処理失敗');
    expect(db.prepare('SELECT * FROM ' + physical).all()).toEqual([]);
    endTransaction(db, false);
    expect(controls().find((row) => row.IDNUMBER === 'PLAIN')).toMatchObject({ NRCURRENT: 3 });
  } finally {
    if (db.isTransaction) endTransaction(db, false);
    db.close();
  }
  const saved = store.writeApplicationRecord(id, 'Auto_Edit', 'create', {
    definitionRevision: 1,
    values: { LABEL: '画面から保存' },
  })!;
  expect(saved.key).toEqual({ ID: 'P3' });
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
  ).toBe(4);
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

function initializer(...args: string[]) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(
      globalThis.process.execPath,
      ['--import', 'tsx', 'tests/fixtures/numbering-init-worker.ts', ...args],
      { windowsHide: true },
    );
    let stderr = '';
    child.stderr.on('data', (data) => {
      stderr += data;
    });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(stderr))));
  });
}

test('recovery inspects identity, checkpoint and active definition in one snapshot without accepting an unassociated numbered DB', () => {
  const { db } = setup('RecoverySnapshot');
  // The committed pre-first-apply state: unused sidecar exists, but no association/active app.
  db.exec('DROP TABLE xtea_numbering_identity; UPDATE xtea_application SET active=NULL WHERE id=1');
  const prepare = db.prepare.bind(db);
  const reads: { sql: string; transaction: boolean }[] = [];
  const spy = vi.spyOn(db, 'prepare').mockImplementation((sql) => {
    reads.push({ sql, transaction: db.isTransaction });
    return prepare(sql);
  });
  try {
    recoverNumbering(db);
    expect(reads.some((read) => read.sql.includes('SELECT active, document'))).toBe(true);
    // Autocommit inspection could straddle another process's atomic first apply.
    expect(reads.every((read) => read.transaction)).toBe(true);
    expect(db.isTransaction).toBe(false);
    spy.mockRestore();
    db.exec('UPDATE xtea_application SET active=1 WHERE id=1');
    // This is now genuinely corrupt, not a mixed view of a concurrent apply; still reject it.
    expect(() => recoverNumbering(db)).toThrow('関連付け');
    expect(db.isTransaction).toBe(false);
  } finally {
    spy.mockRestore();
    db.close();
  }
});

test.each([
  { stage: 'before schema', readOnly: false },
  { stage: 'after schema', readOnly: false },
  { stage: 'before schema', readOnly: true },
  { stage: 'after schema', readOnly: true },
])(
  'recovery during first journal initialization: $stage, readOnly=$readOnly',
  ({ stage, readOnly }) => {
    const root = mkdtempSync(join(tmpdir(), 'xtea-journal-publication-'));
    const path = join(root, 'data.sqlite3');
    const db = new DatabaseSync(path);
    const observer = new DatabaseSync(path, { readOnly });
    const exec = DatabaseSync.prototype.exec;
    let observations = 0;
    const inspect = () => {
      observations++;
      // Force the two formerly exposed windows, without sleeps or probabilistic scheduling.
      expect(() => recoverNumbering(observer, readOnly)).not.toThrow();
      expect(observer.isTransaction).toBe(false);
      expect(existsSync(path + '.numbers')).toBe(false);
    };
    const spy = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (
      this: DatabaseSync,
      sql,
    ) {
      const initializing = sql.includes('CREATE TABLE') && sql.includes('identity');
      if (initializing && stage === 'before schema') inspect();
      exec.call(this, sql);
      if (initializing && stage === 'after schema') inspect();
    });
    try {
      const id = ensureNumberingJournal(db);
      expect(observations).toBe(1);
      expect(db.isTransaction).toBe(false);
      recoverNumbering(observer, readOnly);
      const log = new DatabaseSync(path + '.numbers', { readOnly: true });
      try {
        expect(log.prepare('SELECT * FROM identity').all()).toEqual([{ id, version: 1 }]);
        expect(log.prepare('SELECT * FROM events').all()).toEqual([]);
      } finally {
        log.close();
      }
      expect(readdirSync(root).sort()).toEqual(['data.sqlite3', 'data.sqlite3.numbers']);
    } finally {
      spy.mockRestore();
      observer.close();
      db.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test.each([
  'DROP TABLE identity',
  'DROP TABLE events',
  'DELETE FROM identity',
  "INSERT INTO identity VALUES ('extra',1)",
  'UPDATE identity SET version=2',
  'empty file',
])('existing journal corruption is rejected without repair: %s', (damage) => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-corrupt-journal-'));
  const path = join(root, 'data.sqlite3');
  const db = new DatabaseSync(path);
  try {
    ensureNumberingJournal(db);
    if (damage === 'empty file') writeFileSync(path + '.numbers', '');
    else {
      const log = new DatabaseSync(path + '.numbers');
      try {
        log.exec(damage);
      } finally {
        log.close();
      }
    }
    const before = readFileSync(path + '.numbers');
    expect(() => recoverNumbering(db)).toThrow('確定記録の形式');
    expect(db.isTransaction).toBe(false);
    expect(() => ensureNumberingJournal(db)).toThrow('確定記録の形式');
    expect(db.isTransaction).toBe(false);
    expect(readFileSync(path + '.numbers')).toEqual(before);
    expect(readdirSync(root).sort()).toEqual(['data.sqlite3', 'data.sqlite3.numbers']);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('failed initialization publishes nothing and removes only its private files', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-journal-failure-'));
  const path = join(root, 'data.sqlite3');
  const db = new DatabaseSync(path);
  const prepare = DatabaseSync.prototype.prepare;
  const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (
    this: DatabaseSync,
    sql,
  ) {
    if (sql === 'INSERT INTO identity VALUES (?,1)') throw new Error('initialization failure');
    return prepare.call(this, sql);
  });
  try {
    expect(() => ensureNumberingJournal(db)).toThrow('initialization failure');
    expect(db.isTransaction).toBe(false);
    expect(readdirSync(root)).toEqual(['data.sqlite3']);
    spy.mockRestore();
    const id = ensureNumberingJournal(db);
    const log = new DatabaseSync(path + '.numbers', { readOnly: true });
    try {
      expect(log.prepare('SELECT * FROM identity').all()).toEqual([{ id, version: 1 }]);
    } finally {
      log.close();
    }
  } finally {
    spy.mockRestore();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('atomic publication never replaces a journal that has claimed the final path', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-journal-claim-'));
  const path = join(root, 'data.sqlite3');
  const db = new DatabaseSync(path);
  const winner = new DatabaseSync(join(root, 'winner.sqlite3'));
  const winnerId = ensureNumberingJournal(winner);
  const source = winner.location()! + '.numbers';
  const before = readFileSync(source);
  const exec = DatabaseSync.prototype.exec;
  let claims = 0;
  const spy = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (
    this: DatabaseSync,
    sql,
  ) {
    exec.call(this, sql);
    if (sql === 'COMMIT' && this.location()?.startsWith(path + '.numbers.initializing-')) {
      copyFileSync(source, path + '.numbers');
      claims++;
    }
  });
  try {
    expect(ensureNumberingJournal(db)).toBe(winnerId);
    expect(claims).toBe(1);
    expect(readFileSync(path + '.numbers')).toEqual(before);
    expect(readdirSync(root).some((name) => name.includes('.initializing-'))).toBe(false);
  } finally {
    spy.mockRestore();
    winner.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('initial journal identity is single across processes, including simultaneous first apply', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-initializers-'));
  const store = new ProjectStore(root);
  const id = store.create({ name: 'parallel' }).id;
  const model = numberingFixture('Parallel');
  store.saveApplication(id, 0, model.definition);
  const path = join(root, id, 'data.sqlite3');
  await Promise.all(Array.from({ length: 8 }, () => initializer('journal', path)));
  let log = new DatabaseSync(path + '.numbers', { readOnly: true });
  expect(log.prepare('SELECT count(*) AS n FROM identity').get()!.n).toBe(1);
  log.close();
  await Promise.all(
    Array.from({ length: 3 }, () => initializer('apply', root, id, model.document.id)),
  );
  const db = openDatabase(path);
  log = new DatabaseSync(path + '.numbers', { readOnly: true });
  expect(db.prepare('SELECT journal FROM xtea_numbering_identity').get()!.journal).toBe(
    log.prepare('SELECT id FROM identity').get()!.id,
  );
  expect(log.prepare('SELECT count(*) AS n FROM identity').get()!.n).toBe(1);
  log.close();
  db.close();
  const fresh = store.create({ name: 'fresh-parallel' }).id;
  store.saveApplication(fresh, 0, model.definition);
  await Promise.all(
    Array.from({ length: 3 }, () => initializer('apply', root, fresh, model.document.id)),
  );
  const freshDb = openDatabase(join(root, fresh, 'data.sqlite3'));
  const freshLog = new DatabaseSync(join(root, fresh, 'data.sqlite3.numbers'), { readOnly: true });
  expect(freshLog.prepare('SELECT count(*) AS n FROM identity').get()!.n).toBe(1);
  expect(freshDb.prepare('SELECT journal FROM xtea_numbering_identity').get()!.journal).toBe(
    freshLog.prepare('SELECT id FROM identity').get()!.id,
  );
  freshLog.close();
  freshDb.close();
}, 30000);

test('trusted offline legacy migration preserves originals; absent or pending journals require explicit handling', async () => {
  const { db, path, document } = setup('LegacyJournal');
  const original = path + '.legacy';
  const target = path + '.migrated';
  db.exec('BEGIN IMMEDIATE');
  expect(getNextNumber(db, document, 'PLAIN')).toBe('P9');
  // The reservation is only in the independent journal, not yet in committed DB pages.
  copyFileSync(path, original);
  copyFileSync(path + '.numbers', original + '.numbers');
  endTransaction(db, false);
  db.close();
  const legacy = new DatabaseSync(original);
  legacy.exec('DROP TABLE xtea_numbering_identity');
  legacy.close();
  const before = readFileSync(original);
  expect(() => openDatabase(original)).toThrow('関連付け');
  await expect(
    migrateLegacyNumbering(original, target, { trustLegacyNumbering: false }),
  ).rejects.toThrow('信頼確認');
  expect(
    execFileSync(
      process.execPath,
      [
        '--import',
        'tsx',
        'tools/migrate-numbering.ts',
        original,
        target,
        '--trust-legacy-numbering',
      ],
      { encoding: 'utf8' },
    ),
  ).toContain('originals unchanged');
  expect(readFileSync(original)).toEqual(before);
  expect(existsSync(original + '.numbers')).toBe(true);
  const migrated = openDatabase(target);
  expect(getNextNumber(migrated, document, 'PLAIN')).toBe('P1');
  migrated.close();

  const lost = path + '.lost';
  copyFileSync(original, lost);
  expect(() => openDatabase(lost)).toThrow('確定記録ファイル');
  await expect(
    migrateLegacyNumbering(lost, lost + '.out', { trustLegacyNumbering: true }),
  ).rejects.toThrow('元の採番記録');
  await migrateLegacyNumbering(lost, lost + '.out', {
    trustLegacyNumbering: true,
    acceptLostJournal: true,
  });
  const accepted = openDatabase(lost + '.out');
  accepted.close();
  expect(readFileSync(lost)).toEqual(before);
  rmSync(original + '.numbers');
}, 30000);

test('legacy checkpoint migration verifies journal provenance and refuses substitutions', async () => {
  const { db, path, document } = setup('CheckpointLegacy');
  expect(getNextNumber(db, document, 'PLAIN')).toBe('P9');
  db.close();
  const legacy = path + '.old';
  copyFileSync(path, legacy);
  copyFileSync(path + '.numbers', legacy + '.numbers');
  const raw = new DatabaseSync(legacy);
  raw.exec('DROP TABLE xtea_numbering_identity');
  raw.close();
  // A committed checkpoint already anchors this journal, even in a pre-identity DB.
  const anchored = openDatabase(legacy);
  anchored.close();
  await migrateLegacyNumbering(legacy, legacy + '.new', { trustLegacyNumbering: true });
  const migrated = openDatabase(legacy + '.new');
  expect(getNextNumber(migrated, document, 'PLAIN')).toBe('P1');
  migrated.close();
  const other = setup('ForeignJournal');
  other.db.close();
  copyFileSync(other.path + '.numbers', legacy + '.numbers');
  await expect(
    migrateLegacyNumbering(legacy, legacy + '.wrong', { trustLegacyNumbering: true }),
  ).rejects.toThrow('識別子');
  expect(existsSync(legacy + '.wrong')).toBe(false);
}, 30000);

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

test('XF310 detail AUTO_NUMBER defers issuance until the aggregate writes, including rejection and rollback', () => {
  const {
    db,
    store,
    id,
    document,
    physical,
    rows: controls,
    definition,
  } = setup('AggregateNumbers', (model) => {
    const hd = headerDetailFixture(model.document.id).documents[0]!;
    const detail = hd.tables[1]!;
    detail.fields.find((field) => field.id === 'SEQ')!.type = 'CHAR';
    detail.fields.find((field) => field.id === 'SEQ')!.size = 8;
    detail.fields.find((field) => field.id === 'SEQ')!.attributes.TypeOptions =
      'AUTO_NUMBER(PLAIN)';
    model.document.tables.push(...hd.tables);
    model.document.functions.push(...hd.functions);
  });
  const prefix = document.id;
  const parentKey = { TENANT: '2026', CODE: 'A' };
  const control = () =>
    (controls().find((row) => row.IDNUMBER === 'PLAIN')! as Record<string, unknown>).NRCURRENT;
  try {
    store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { ...parentKey, TITLE: '一括採番' },
    });
    const snapshot = store.applicationAggregate(id, prefix + '_BATCH', parentKey);
    const request = (label: string) => ({
      definitionRevision: 1,
      key: parentKey,
      revision: snapshot.revision,
      header: {},
      rows: [{ operation: 'create' as const, values: { LABEL: label } }],
    });
    expect(() =>
      store.writeApplicationAggregate(id, prefix + '_BATCH', request('X'.repeat(101))),
    ).toThrow();
    expect(control()).toBe(9);
    expect(store.writeApplicationAggregate(id, prefix + '_BATCH', request('作成')).updated).toBe(
      true,
    );
    expect(store.applicationAggregate(id, prefix + '_BATCH', parentKey).rows[0]!.key.SEQ).toBe(
      'P9',
    );
    expect(control()).toBe(1);
    const detail = definition.documents[0]!.tables.find((table) => table.id === prefix + '_TASK')!;
    detail.scripts.push({
      id: 'late',
      name: '',
      event: 'AC',
      phase: '',
      attributes: {},
      text: `if (${prefix}_TASK_LABEL.value === '取消') throw new Error('後処理取消');`,
    });
    store.saveApplication(id, 1, definition);
    store.applyApplication(id, 2, prefix);
    const current = store.applicationAggregate(id, prefix + '_BATCH', parentKey);
    const failed = {
      definitionRevision: 2,
      key: parentKey,
      revision: current.revision,
      header: {},
      rows: [
        ...current.rows.map((row) => ({
          operation: 'update' as const,
          key: row.key,
          revision: row.revision,
          values: {},
        })),
        { operation: 'create' as const, values: { LABEL: '取消' } },
      ],
    };
    expect(() => store.writeApplicationAggregate(id, prefix + '_BATCH', failed)).toThrow(
      '後処理取消',
    );
    expect(control()).toBe(2);
    expect(
      store.applicationAggregate(id, prefix + '_BATCH', parentKey).rows.map((row) => row.key.SEQ),
    ).toEqual(['P9']);
    expect(
      db
        .prepare('SELECT COUNT(*) AS n FROM xtea_app_history WHERE operation=?')
        .get('number-reservation')!.n,
    ).toBe(2);
    expect(
      db.prepare('SELECT NRCURRENT FROM ' + physical + ' WHERE IDNUMBER=?').get('PLAIN'.padEnd(16))!
        .NRCURRENT,
    ).toBe(2);
  } finally {
    db.close();
  }
});

test('set and get interleave with rollback, audit tokens and exactly-once replay', () => {
  const { db, path, document, physical } = setup('Interleave');
  try {
    db.exec('BEGIN IMMEDIATE');
    expect(getNextNumber(db, document, 'PLAIN')).toBe('P9');
    setNextNumber(db, document, 'PLAIN', 99);
    expect(getNextNumber(db, document, 'PLAIN')).toBe('P99');
    endTransaction(db, false);
    expect(
      db
        .prepare('SELECT NRCURRENT,UPDCOUNTER FROM ' + physical + ' WHERE IDNUMBER=?')
        .get('PLAIN'.padEnd(16)),
    ).toMatchObject({ NRCURRENT: 100, UPDCOUNTER: 3 });
    const history = db
      .prepare(
        "SELECT id, after_json FROM xtea_app_history WHERE operation='number-reservation' ORDER BY rowid",
      )
      .all();
    expect(history).toHaveLength(3);
    expect(history.map((row) => JSON.parse(String(row.after_json)).values.NRCURRENT)).toEqual([
      '1',
      '99',
      '100',
    ]);
    expect(new Set(history.map((row) => row.id)).size).toBe(3);
    const token = () =>
      db
        .prepare(
          'SELECT token FROM xtea_app_versions WHERE document=? AND table_id=? AND record_key=?',
        )
        .get(document.id, document.tables[0]!.id, JSON.stringify(['PLAIN']))?.token;
    expect(token()).toBe(history[2]!.id);
    const checkpoint = db.prepare('SELECT sequence FROM xtea_numbering_checkpoint').get()!.sequence;
    expect(checkpoint).toBe(3);
    db.close();
    const reopened = openDatabase(path);
    expect(reopened.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n).toBe(3);
    expect(
      reopened
        .prepare(
          'SELECT token FROM xtea_app_versions WHERE document=? AND table_id=? AND record_key=?',
        )
        .get(document.id, document.tables[0]!.id, JSON.stringify(['PLAIN']))!.token,
    ).toBe(history[2]!.id);
    expect(reopened.prepare('SELECT sequence FROM xtea_numbering_checkpoint').get()!.sequence).toBe(
      checkpoint,
    );
    reopened.close();
  } finally {
    if (db.isOpen) db.close();
  }
});

test('RV01 Unicode CHAR numbering keys remain distinct through set/get, pending journal replay and restart without unrelated 409s', () => {
  const { db, path, document, numbers, store, id, physical } = setup('UnicodeNumbers', (model) => {
    model.document.functions.push(newFunction('ControlEdit', model.numbers, 'XF200'));
  });
  const codes = ['K', 'K\u3000', 'K\u00a0', 'K\u00a0\u3000'];
  const versionRows = (connection: DatabaseSync) =>
    connection.prepare('SELECT record_key,token FROM xtea_app_versions ORDER BY record_key').all();
  const state = (connection: DatabaseSync) => ({
    rows: connection.prepare('SELECT * FROM ' + physical + ' ORDER BY IDNUMBER').all(),
    versions: versionRows(connection),
    history: connection.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
  });
  let recovered: DatabaseSync | undefined;
  try {
    for (const [index, code] of codes.entries())
      store.writeApplicationRecord(id, 'ControlEdit', 'create', {
        definitionRevision: 1,
        values: {
          IDNUMBER: code,
          NRCURRENT: '5',
          NRNUMDIGIT: '3',
          TXPREFIX: 'N' + index,
          FGWITHCD: 'F',
        },
      });
    const held = codes.map((code) =>
      store.applicationRecord(id, 'ControlEdit', { IDNUMBER: code }),
    );
    const baseline = state(db);
    db.exec('BEGIN IMMEDIATE');
    for (const [index, code] of codes.entries()) {
      if (!index) continue; // The bare K offer stays open while every Unicode key changes.
      const before = new Map(versionRows(db).map((row) => [row.record_key, row.token]));
      expect(getNextNumber(db, document, code)).toBe('N' + index + '005');
      setNextNumber(db, document, code, 20 + index);
      expect(versionRows(db).map((row) => row.record_key)).toEqual(
        codes.map((key) => JSON.stringify([key])).sort(),
      );
      for (const row of versionRows(db))
        if (row.record_key === JSON.stringify([code]))
          expect(row.token).not.toBe(before.get(row.record_key));
        else expect(row.token).toBe(before.get(row.record_key));
    }
    // Leave all six durable reservations pending. Deliberately bypass endTransaction's
    // immediate recovery so openDatabase must replay them on the next connection.
    db.exec('ROLLBACK');
    expect(state(db)).toEqual(baseline);
    db.close();
    const log = new DatabaseSync(path + '.numbers', { readOnly: true });
    let events: { id: string; code: string }[];
    try {
      events = log
        .prepare('SELECT id,target FROM events ORDER BY sequence')
        .all()
        .map((row, index) => {
          const target = JSON.parse(String(row.target));
          const code = codes[1 + Math.floor(index / 2)]!;
          expect(target).toMatchObject({
            document: document.id,
            table: numbers.id,
            key: code.padEnd(16),
            recordKey: JSON.stringify([code]),
          });
          return { id: String(row.id), code };
        });
    } finally {
      log.close();
    }
    expect(events).toHaveLength(6);
    recovered = openDatabase(path);
    expect(
      recovered.prepare('SELECT sequence FROM xtea_numbering_checkpoint').get()!.sequence,
    ).toBe(6);
    const tokens = new Map(versionRows(recovered).map((row) => [row.record_key, row.token]));
    expect(tokens.get('["K"]')).toBe(
      baseline.versions.find((row) => row.record_key === '["K"]')!.token,
    );
    for (const [index, code] of codes.entries()) {
      const current = store.applicationRecord(id, 'ControlEdit', { IDNUMBER: code });
      expect(current.key.IDNUMBER).toBe(code);
      const row = recovered
        .prepare('SELECT NRCURRENT,UPDCOUNTER FROM ' + physical + ' WHERE IDNUMBER=?')
        .get(code.padEnd(16));
      expect(row).toMatchObject({ NRCURRENT: index ? 20 + index : 5, UPDCOUNTER: index ? 2 : 0 });
      if (index) {
        expect(tokens.get(JSON.stringify([code]))).toBe(
          events.findLast((event) => event.code === code)!.id,
        );
        expect(() =>
          store.writeApplicationRecord(id, 'ControlEdit', 'update', {
            definitionRevision: 1,
            key: held[index]!.key,
            revision: held[index]!.revision,
            values: { TXPREFIX: 'stale' },
          }),
        ).toThrowError(expect.objectContaining({ status: 409 }));
      } else expect(current.revision).toBe(held[0]!.revision);
    }
    // The offer predates BOTH live reservations and replay; neither may change K's token.
    expect(
      store.writeApplicationRecord(id, 'ControlEdit', 'update', {
        definitionRevision: 1,
        key: held[0]!.key,
        revision: held[0]!.revision,
        values: { TXPREFIX: 'form' },
      })!.key,
    ).toEqual({ IDNUMBER: 'K' });
    const replayed = state(recovered);
    recovered.close();
    recovered = openDatabase(path);
    expect(state(recovered)).toEqual(replayed); // No duplicate audit or version churn.
    expect(
      recovered.prepare('SELECT sequence FROM xtea_numbering_checkpoint').get()!.sequence,
    ).toBe(6);
    for (const [index, code] of codes.entries()) {
      if (!index) continue;
      expect(getNextNumber(recovered, document, code)).toBe('N' + index + '0' + (20 + index));
    }
  } finally {
    if (recovered?.isOpen) recovered.close();
    if (db.isOpen) {
      if (db.isTransaction) db.exec('ROLLBACK');
      db.close();
    }
  }
});

test('first pending reservation leaves no checkpoint but a DB-only restore still fails closed', () => {
  const { db, path, document } = setup('FirstPending');
  const restoredPath = path + '.unpaired';
  try {
    expect(existsSync(path + '.numbers')).toBe(true);
    db.exec('BEGIN IMMEDIATE');
    expect(getNextNumber(db, document, 'PLAIN')).toBe('P9');
    expect(db.prepare('SELECT sequence FROM xtea_numbering_checkpoint').get()!.sequence).toBe(1);
    // Copy only committed pages: the caller's open transaction has no durable checkpoint.
    copyFileSync(path, restoredPath);
    const committed = new DatabaseSync(restoredPath);
    expect(
      committed.prepare("SELECT 1 FROM sqlite_schema WHERE name='xtea_numbering_checkpoint'").get(),
    ).toBeUndefined();
    committed.close();
    expect(() => openDatabase(restoredPath)).toThrow('確定記録ファイル');
    const other = setup('WrongFirstJournal');
    try {
      copyFileSync(other.path + '.numbers', restoredPath + '.numbers');
      expect(() => openDatabase(restoredPath)).toThrow('識別子');
      copyFileSync(path + '.numbers', restoredPath + '.numbers');
      const recovered = openDatabase(restoredPath);
      expect(getNextNumber(recovered, document, 'PLAIN')).toBe('P1');
      recovered.close();
    } finally {
      other.db.close();
    }
    endTransaction(db, false);
  } finally {
    if (db.isTransaction) endTransaction(db, false);
    db.close();
  }
});

test('online transfer preserves the independent journal; incomplete and mismatched restores fail closed', async () => {
  const { db, path, document } = setup('Transfer');
  const backupPath = path + '.snapshot';
  try {
    db.exec('BEGIN IMMEDIATE');
    expect(getNextNumber(db, document, 'PLAIN')).toBe('P9');
    endTransaction(db, false);
    await backupDatabase(path, backupPath);
    expect(existsSync(backupPath + '.numbers')).toBe(true);
    const restoredPath = path + '.restored';
    copyFileSync(backupPath, restoredPath);
    expect(() => openDatabase(restoredPath)).toThrow('確定記録ファイル');
    copyFileSync(backupPath + '.numbers', restoredPath + '.numbers');
    const restored = openDatabase(restoredPath);
    expect(getNextNumber(restored, document, 'PLAIN')).toBe('P1');
    restored.close();
    const wrongPath = path + '.wrong';
    copyFileSync(backupPath, wrongPath);
    const other = setup('OtherJournal');
    try {
      getNextNumber(other.db, other.document, 'PLAIN');
      copyFileSync(other.path + '.numbers', wrongPath + '.numbers');
      expect(() => openDatabase(wrongPath)).toThrow('識別子');
    } finally {
      other.db.close();
    }
    await expect(backupDatabase(path, backupPath)).rejects.toThrow();
    expect(existsSync(backupPath + '.numbers')).toBe(true);
    const occupied = path + '.occupied';
    copyFileSync(backupPath + '.numbers', occupied + '.numbers');
    const original = readFileSync(occupied + '.numbers');
    await expect(backupDatabase(path, occupied)).rejects.toThrow();
    expect(existsSync(occupied)).toBe(false);
    expect(readFileSync(occupied + '.numbers')).toEqual(original);
  } finally {
    db.close();
  }
});

test('competing backup claims preserve the completed pair and reject a second writer', async () => {
  const { db, path, document } = setup('BackupRace');
  const destination = path + '.exclusive';
  try {
    getNextNumber(db, document, 'PLAIN');
    const outcomes = await Promise.allSettled([
      backupDatabase(path, destination),
      backupDatabase(path, destination),
    ]);
    expect(outcomes.map((item) => item.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(existsSync(destination + '.numbers')).toBe(true);
    const restored = openDatabase(destination);
    expect(getNextNumber(restored, document, 'PLAIN')).toBe('P1');
    restored.close();
  } finally {
    db.close();
  }
});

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
    expect(cancelled.status).toBe('completed');
    expect(cancelled.result?.RETURN_CODE).toBe('99');
    expect(cancelled.logs.join('\n')).toContain('取消');
    expect(db.prepare('SELECT * FROM ' + physical).all()).toEqual([]);
    expect(controls().find((row) => row.IDNUMBER === 'PLAIN')).toMatchObject({ NRCURRENT: 41 });
    launch.scripts[0]!.text = `session.setNextNumber('PLAIN',70); const ev=instance.createTableEvaluator('${table.id}'); ev.setValueOf('${table.id}_LABEL','確定'); ev.insert(); instance.commit(); const later=instance.createTableEvaluator('${table.id}'); later.setValueOf('${table.id}_LABEL','後続'); later.insert(); throw new Error('後続失敗');`;
    store.saveApplication(id, 2, definition);
    store.applyApplication(id, 3, document.id);
    const partial = await start(3);
    expect(partial.status).toBe('completed');
    expect(partial.result?.RETURN_CODE).toBe('99');
    expect(partial.logs.join('\n')).toContain('後続失敗');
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
