import { expect, test } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { newField, newFunction, newTable } from '@xtea/model';
import { sessionRatesFixture } from '../../../tests/fixtures/session-rates';
import { executionFixture } from '../../../tests/fixtures/execution';
import { ProjectStore } from './index';
import { copySQLiteSnapshotSync, openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { bindSession, newRuntimeSession, sessionApi } from './application-session';
import { userVariantChoices } from './application-field-options';
import { systemVariant } from './application-system-variants';
import { subDbPath } from './subdb';

function controlKeySnapshots(pathPadding = '') {
  mkdirSync(resolve('.scratch'), { recursive: true });
  for (const type of ['VARCHAR', 'CHAR'] as const) {
    const root = mkdtempSync(join(resolve('.scratch'), 's12-i04-controls-' + pathPadding));
    try {
      const model = sessionRatesFixture('MergedControls' + type);
      for (const [table, field] of [
        [model.variants, 'IDVARIANT'],
        [model.annual, 'KBCURRENCY'],
        [model.monthly, 'KBCURRENCY'],
        [model.tax, 'KBKAZEI'],
        [model.codes, 'IDUSERKUBUN'],
        [model.codes, 'KBUSERKUBUN'],
      ] as const)
        table.fields.find((item) => item.id === field)!.type = type;
      model.document.editorSystem!.subDBs = [{ id: 'READ', attributes: { ID: 'READ' } }];
      const store = new ProjectStore(join(root, 'projects'));
      const id = store.create({ name: 'Merged control routing' }).id;
      store.saveApplication(id, 0, model.definition);
      store.applyApplication(id, 1, model.document.id);
      const create = (table: string, values: Record<string, string>) =>
        store.writeApplicationRecord(id, table + '_edit', 'create', {
          definitionRevision: 1,
          values,
        });
      create(model.variants.id, {
        ENTRY: '1',
        IDVARIANT: 'LOOKUP',
        TXTYPE: 'STRING',
        TXVALUE: 'main',
      });
      create(model.annual.id, {
        ENTRY: '1',
        KBCURRENCY: 'EUR',
        DTNEND: '2028',
        VLRATEM: '1',
        VLRATEB: '1.5',
        VLRATES: '2',
      });
      create(model.monthly.id, {
        ENTRY: '1',
        KBCURRENCY: 'EUR',
        DTNEND: '2028',
        DTMSEQ: '1',
        VLRATEM: '1',
        VLRATEB: '1.75',
        VLRATES: '2',
      });
      create(model.tax.id, { ENTRY: '1', DTSTART: '2028-04-01', KBKAZEI: 'A', VLTAXRATE: '0.08' });
      create(model.codes.id, {
        ENTRY: '1',
        IDUSERKUBUN: 'STATUS',
        KBUSERKUBUN: 'A',
        TXUSERKUBUN: 'main label',
        SQLIST: '1',
      });
      const path = join(store.root, id, 'data.sqlite3');
      const tables = [model.variants, model.annual, model.monthly, model.tax, model.codes];
      const main = openDatabase(path);
      const physical = new Map(
        tables.map((table) => [table.id, physicalTable(main, model.document.id, table.id)]),
      );
      const mainBefore = tables.map((table) =>
        main.prepare('SELECT * FROM ' + quote(physical.get(table.id)!)).all(),
      );
      main.close();
      const source = join(root, 'source.sqlite');
      copySQLiteSnapshotSync(path, source);
      const remote = new DatabaseSync(source);
      const paddedKey = (key: string) => (type === 'CHAR' ? key.padEnd(32) : key + ' ');
      try {
        remote
          .prepare(
            'UPDATE ' + quote(physical.get(model.variants.id)!) + ' SET IDVARIANT=?,TXVALUE=?',
          )
          .run(paddedKey('LOOKUP'), 'snapshot'.padEnd(32));
        remote
          .prepare(
            'UPDATE ' + quote(physical.get(model.annual.id)!) + ' SET KBCURRENCY=?,VLRATEB=?',
          )
          .run(paddedKey('EUR'), '2.50000000');
        remote
          .prepare(
            'UPDATE ' + quote(physical.get(model.monthly.id)!) + ' SET KBCURRENCY=?,VLRATEB=?',
          )
          .run(paddedKey('EUR'), '3.50000000');
        remote
          .prepare('UPDATE ' + quote(physical.get(model.tax.id)!) + ' SET KBKAZEI=?,VLTAXRATE=?')
          .run(paddedKey('A'), '0.10000000');
        remote
          .prepare(
            'UPDATE ' +
              quote(physical.get(model.codes.id)!) +
              ' SET IDUSERKUBUN=?,KBUSERKUBUN=?,TXUSERKUBUN=?',
          )
          .run(paddedKey('STATUS'), paddedKey('A'), 'snapshot label'.padEnd(32));
      } finally {
        remote.close();
      }
      for (const table of tables)
        table.attributes = { DB: 'READ', ModuleID: physical.get(table.id)! };
      store.saveApplication(id, 1, model.definition);
      const binding = store.bindSubDb(id, 'READ', source, model.document.id);
      const snapshot = join(store.root, id, subDbPath(binding));
      const remoteBefore = readFileSync(snapshot);
      expect(
        store.applyApplication(id, 2, model.document.id, { confirmDestructive: true })
          .activeRevision,
      ).toBe(2);
      const live = openDatabase(path);
      try {
        bindSession(live, newRuntimeSession(live, model.document, 2), model.document);
        const api = sessionApi(live, model.document);
        expect(api.getSystemVariantString!('LOOKUP '), type).toBe('snapshot');
        expect(api.getSystemVariantString!('LOOKUP'), type).toBe(type === 'CHAR' ? 'snapshot' : '');
        expect(api.getAnnualExchangeRate!('EUR ', 2028, 'TTB'), type).toBe(2.5);
        expect(api.getMonthlyExchangeRate!('EUR ', 2028, 1, 'TTB'), type).toBe(3.5);
        if (type === 'CHAR') {
          expect(api.getAnnualExchangeRate!('EUR', 2028, 'TTB')).toBe(2.5);
          expect(api.getMonthlyExchangeRate!('EUR', 2028, 1, 'TTB')).toBe(3.5);
        } else {
          expect(() => api.getAnnualExchangeRate!('EUR', 2028, 'TTB')).toThrow('見つかりません');
          expect(() => api.getMonthlyExchangeRate!('EUR', 2028, 1, 'TTB')).toThrow(
            '見つかりません',
          );
        }
        expect(api.getTaxAmount!('2028-04-01', 100, 'A '), type).toBe(10);
        expect(api.getTaxAmount!('2028-04-01', 100, 'A'), type).toBe(type === 'CHAR' ? 10 : 0);
        expect(api.getUserVariantDescription!('STATUS ', 'A '), type).toBe('snapshot label');
        expect(api.getUserVariantDescription!('STATUS', 'A'), type).toBe(
          type === 'CHAR' ? 'snapshot label' : '',
        );
        expect(userVariantChoices(live, model.document, 'STATUS '), type).toEqual([
          { value: 'A', label: 'snapshot label' },
        ]);
        expect(userVariantChoices(live, model.document, 'STATUS'), type).toEqual(
          type === 'CHAR' ? [{ value: 'A', label: 'snapshot label' }] : [],
        );
        const history = live.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all();
        const versions = live.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all();
        live.exec('BEGIN IMMEDIATE');
        expect(() => api.setSystemVariant!('LOOKUP ', 'forbidden')).toThrow(/READ/);
        expect(live.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all()).toEqual(
          history,
        );
        expect(live.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all()).toEqual(
          versions,
        );
        live.exec('ROLLBACK');
        expect(
          tables.map((table) =>
            live.prepare('SELECT * FROM ' + quote(physical.get(table.id)!)).all(),
          ),
        ).toEqual(mainBefore);
        expect(readFileSync(snapshot)).toEqual(remoteBefore);
      } finally {
        if (live.isTransaction) live.exec('ROLLBACK');
        live.close();
      }
      store.unbindSubDb(id, 'READ', model.document.id);
      const missing = openDatabase(path);
      try {
        expect(() => userVariantChoices(missing, model.document, 'STATUS')).toThrow(/READ/);
        expect(() => systemVariant(missing, model.document, 'LOOKUP')).toThrow(/READ/);
      } finally {
        missing.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
}

test('merged routing applies exact VARCHAR and padded CHAR control keys to actual read-only snapshots', () => {
  controlKeySnapshots();
});

test('control snapshot routing also provisions independent journals under deeper Windows paths', () => {
  // The integration checkout exposed this with only eight extra characters.
  // Keep the initializer's own rollback-journal path beyond MAX_PATH even in
  // shorter checkouts, while the main DB still fits. Unix paths work unchanged.
  const suffix =
    join('s12-i04-controls-XXXXXX', 'projects', '0'.repeat(36), 'data.sqlite3') +
    '.numbers.initializing-' +
    '0'.repeat(36) +
    '-journal';
  const length = join(resolve('.scratch'), suffix).length;
  controlKeySnapshots('p'.repeat(Math.max(8, 262 - length)));
});

test('real-applied read-only control tables supply calendar, tax/rates and variants; remote writes fail before effects', () => {
  const model = sessionRatesFixture('RemoteControls');
  const calendar = newTable(model.document.id + '_calendar', 'Calendar');
  calendar.fields = [
    { ...newField('KBCALENDAR', 'Calendar'), type: 'CHAR', size: 2, nullable: false },
    { ...newField('DTOFF', 'Date'), type: 'DATE', size: 10, nullable: false },
  ];
  calendar.keys = [{ type: 'PK', fields: ['KBCALENDAR', 'DTOFF'] }];
  model.document.tables.push(calendar);
  model.document.functions.push(newFunction(calendar.id + '_edit', calendar, 'XF200'));
  model.document.attributes.CalendarTable = calendar.id;
  model.document.editorSystem!.subDBs = [{ id: 'CONTROLS', attributes: { ID: 'CONTROLS' } }];
  const root = mkdtempSync(join(tmpdir(), 'i04-control-'));
  const store = new ProjectStore(join(root, 'projects'));
  const id = store.create({ name: 'Remote control reads' }).id;
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  const create = (table: string, values: Record<string, string>) =>
    store.writeApplicationRecord(id, table + '_edit', 'create', { definitionRevision: 1, values });
  create(model.variants.id, {
    ENTRY: '1',
    IDVARIANT: 'SYSTEM_CURRENCY',
    TXTYPE: 'STRING',
    TXVALUE: 'JPY',
  });
  create(model.annual.id, {
    ENTRY: '1',
    KBCURRENCY: 'EUR',
    DTNEND: '2028',
    VLRATEM: '1.0',
    VLRATEB: '1.5',
    VLRATES: '2.0',
  });
  create(model.monthly.id, {
    ENTRY: '1',
    KBCURRENCY: 'EUR',
    DTNEND: '2028',
    DTMSEQ: '1',
    VLRATEM: '1.0',
    VLRATEB: '1.75',
    VLRATES: '2.0',
  });
  create(model.tax.id, { ENTRY: '1', DTSTART: '2028-04-01', KBKAZEI: 'A', VLTAXRATE: '0.08' });
  create(model.codes.id, {
    ENTRY: '1',
    IDUSERKUBUN: 'STATUS',
    KBUSERKUBUN: 'A',
    TXUSERKUBUN: 'Local label',
    SQLIST: '1',
  });
  create(calendar.id, { KBCALENDAR: '00', DTOFF: '2028-01-01' });
  const mainPath = join(store.root, id, 'data.sqlite3');
  const db = new DatabaseSync(mainPath);
  const tables = [model.variants, model.annual, model.monthly, model.tax, model.codes, calendar];
  const physical = new Map(
    tables.map((table) => [table.id, physicalTable(db, model.document.id, table.id)]),
  );
  const mainBefore = tables.map((table) =>
    db.prepare('SELECT * FROM ' + quote(physical.get(table.id)!)).all(),
  );
  db.close();
  const source = join(root, 'control-source.sqlite');
  copySQLiteSnapshotSync(mainPath, source);
  const sourceDb = new DatabaseSync(source);
  sourceDb
    .prepare('UPDATE ' + quote(physical.get(model.variants.id)!) + ' SET TXVALUE=?')
    .run('USD'.padEnd(32));
  sourceDb
    .prepare('UPDATE ' + quote(physical.get(model.annual.id)!) + ' SET VLRATEB=?')
    .run('2.50000000');
  sourceDb
    .prepare('UPDATE ' + quote(physical.get(model.monthly.id)!) + ' SET VLRATEB=?')
    .run('3.50000000');
  sourceDb
    .prepare('UPDATE ' + quote(physical.get(model.tax.id)!) + ' SET VLTAXRATE=?')
    .run('0.10000000');
  sourceDb
    .prepare('UPDATE ' + quote(physical.get(model.codes.id)!) + ' SET TXUSERKUBUN=?')
    .run('Snapshot label'.padEnd(32));
  sourceDb
    .prepare('UPDATE ' + quote(physical.get(calendar.id)!) + ' SET DTOFF=?')
    .run('2028-01-02');
  sourceDb.close();
  for (const table of tables)
    table.attributes = { DB: 'CONTROLS', ModuleID: physical.get(table.id)! };
  store.saveApplication(id, 1, model.definition);
  const binding = store.bindSubDb(id, 'CONTROLS', source, model.document.id);
  const snapshot = join(store.root, id, subDbPath(binding));
  const before = readFileSync(snapshot);
  expect(
    store.applyApplication(id, 2, model.document.id, { confirmDestructive: true }).activeRevision,
  ).toBe(2);
  const live = openDatabase(mainPath);
  try {
    const session = newRuntimeSession(live, model.document, 2);
    bindSession(live, session, model.document);
    const api = sessionApi(live, model.document);
    expect(api.getSystemVariantString!('SYSTEM_CURRENCY')).toBe('USD');
    expect(api.getAnnualExchangeRate!('EUR', 2028, 'TTB')).toBe(2.5);
    expect(api.getMonthlyExchangeRate!('EUR', 2028, 1, 'TTB')).toBe(3.5);
    expect(api.getTaxAmount!('2028-04-01', 100, 'A')).toBe(10);
    expect(api.getUserVariantDescription!('STATUS', 'A')).toBe('Snapshot label');
    expect(userVariantChoices(live, model.document, 'STATUS')).toEqual([
      { value: 'A', label: 'Snapshot label' },
    ]);
    expect(api.isOffDate!('2028-01-02', '00')).toBe(true);
    expect(api.isOffDate!('2028-01-01', '00')).toBe(false);
    const history = live.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all();
    const versions = live.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all();
    live.exec('BEGIN IMMEDIATE');
    expect(() => api.setSystemVariant!('SYSTEM_CURRENCY', 'unsafe')).toThrow(/CONTROLS.*settings/);
    expect(live.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all()).toEqual(history);
    expect(live.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all()).toEqual(versions);
    live.exec('ROLLBACK');
    expect(() =>
      store.writeApplicationRecord(id, model.codes.id + '_edit', 'create', {
        definitionRevision: 2,
        values: {
          ENTRY: '2',
          IDUSERKUBUN: 'STATUS',
          KBUSERKUBUN: 'B',
          TXUSERKUBUN: 'bad',
          SQLIST: '2',
        },
      }),
    ).toThrow(/CONTROLS/);
    expect(
      tables.map((table) => live.prepare('SELECT * FROM ' + quote(physical.get(table.id)!)).all()),
    ).toEqual(mainBefore);
    expect(readFileSync(snapshot)).toEqual(before);
  } finally {
    if (live.isTransaction) live.exec('ROLLBACK');
    live.close();
  }
  store.unbindSubDb(id, 'CONTROLS', model.document.id);
  const missing = openDatabase(mainPath);
  try {
    expect(() => newRuntimeSession(missing, model.document, 2)).toThrow(/CONTROLS/);
    expect(() => systemVariant(missing, model.document, 'SYSTEM_CURRENCY')).toThrow(/CONTROLS/);
    expect(() => userVariantChoices(missing, model.document, 'STATUS')).toThrow(/CONTROLS/);
  } finally {
    missing.close();
  }
});

test.each(['SessionTable', 'SessionDetailTable'])(
  'source-prohibited implicit %s snapshot assignment fails before runtime work',
  (attribute) => {
    const f = executionFixture('ImplicitLogs');
    f.document.editorSystem!.subDBs = [{ id: 'LOGS', attributes: { ID: 'LOGS' } }];
    f.document.attributes[attribute] = f.table.id;
    f.table.attributes = { DB: 'LOGS', ModuleID: 'rows' };
    const root = mkdtempSync(join(tmpdir(), 'i04-implicit-log-'));
    try {
      const store = new ProjectStore(join(root, 'projects'));
      const id = store.create({ name: 'Implicit log write refusal' }).id;
      store.saveApplication(id, 0, f.definition);
      const path = join(root, 'source.sqlite');
      const source = new DatabaseSync(path);
      source.exec('CREATE TABLE rows(ID INTEGER PRIMARY KEY,COUNT INTEGER NOT NULL,NOTE TEXT)');
      source.close();
      const binding = store.bindSubDb(id, 'LOGS', path, f.document.id);
      store.applyApplication(id, 1, f.document.id);
      const snapshot = join(store.root, id, subDbPath(binding));
      const before = readFileSync(snapshot);
      expect(() => store.activeApplication(id)).toThrow(new RegExp(attribute + '.*LOGS'));
      expect(readFileSync(snapshot)).toEqual(before);
      const db = openDatabase(join(store.root, id, 'data.sqlite3'));
      try {
        expect(db.prepare('SELECT * FROM xtea_app_history').all()).toEqual([]);
        expect(db.prepare('SELECT * FROM xtea_app_versions').all()).toEqual([]);
      } finally {
        db.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
