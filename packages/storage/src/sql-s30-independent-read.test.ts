import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SqlCompatibilityContext } from '@xtea/model';
import { initialListingFixture } from '../../../tests/fixtures/initial-listing';
import { numberingFixture } from '../../../tests/fixtures/numbering';
import { systemVariantsFixture } from '../../../tests/fixtures/system-variants';
import { ProjectStore } from './index';
import { openDatabase, endTransaction } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { bindSession, newRuntimeSession, sessionApi } from './application-session';
import { compileFixedWhere } from './application-fixed-where';
import { executeTableOperator } from './application-table-operator';
import {
  listReadRows,
  listSnapshotRetention,
  ListReadSnapshot,
  LIST_SNAPSHOT_MAX_BYTES,
} from './application-list-read-snapshot';
import { runBoundedOperatorRead } from './application-operator-isolate';
import { __sqliteHelperTest as helper } from './sqlite-helper';
const context: SqlCompatibilityContext = {
  version: 1,
  connectionUser: 'Owner',
  currentSchema: 'Business',
  currentRole: null,
  sqlAuthorization: true,
  territory: null,
  formatProfile: null,
};
type Api = 'number' | 'variant' | 'both';
function fixture(api: Api, fail: boolean | 'cancel' = false) {
  helper.reset();
  const model = initialListingFixture('IndependentRead', 3),
    numbering = numberingFixture('IndependentNumbers'),
    variants = systemVariantsFixture('IndependentVariants');
  model.document.tables.push(numbering.numbers, variants.table);
  model.document.attributes.NumberingTable = numbering.numbers.id;
  model.document.attributes.VariantsTable = variants.table.id;
  model.selection.filters = [];
  model.selection.attributes.InitialReadCount = '1';
  model.selection.attributes.FixedWhere = "USER='Owner'";
  model.selection.scripts = [
    {
      id: 'independent',
      name: 'independent',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text:
        (api !== 'variant' ? "session.getNextNumber('PLAIN');" : '') +
        (api !== 'number' ? "session.setSystemVariant('READ','after');" : '') +
        (fail === 'cancel'
          ? "instance.cancelWithMessage('early independent stop');"
          : fail
            ? "throw Error('independent AR failed');"
            : ''),
    },
  ];
  const root = mkdtempSync(join(tmpdir(), 'xtea-rv14-')),
    store = new ProjectStore(root),
    id = store.create({ name: 'Independent read' }).id;
  store.saveSqlCompatibilityContext(id, 0, context);
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  const path = join(root, id, 'data.sqlite3'),
    db = openDatabase(path),
    physical = quote(physicalTable(db, model.document.id, model.table.id)),
    numbers = quote(physicalTable(db, model.document.id, numbering.numbers.id)),
    settings = quote(physicalTable(db, model.document.id, variants.table.id));
  db.exec(
    `INSERT INTO ${physical}(ID,LABEL,AMOUNT) VALUES(1,'first','1.00'),(2,'second','2.00'),(3,'third','3.00')`,
  );
  db.prepare(
    `INSERT INTO ${numbers}(IDNUMBER,NRCURRENT,NRNUMDIGIT,TXPREFIX,FGWITHCD) VALUES (?,9,4,'N','F')`,
  ).run('PLAIN'.padEnd(16));
  db.prepare(`INSERT INTO ${settings}(IDVARIANT,TXNAME,TXTYPE,TXVALUE) VALUES (?,?,?,?)`).run(
    'READ'.padEnd(40),
    'read'.padEnd(40),
    'STRING'.padEnd(40),
    'old'.padEnd(200),
  );
  bindSession(db, newRuntimeSession(db, model.document, 1), model.document);
  const session = sessionApi(db, model.document);
  const state = () => {
    const observer = openDatabase(path);
    try {
      return {
        number: Number(observer.prepare(`SELECT NRCURRENT FROM ${numbers}`).get()!.NRCURRENT),
        variant: String(observer.prepare(`SELECT TXVALUE FROM ${settings}`).get()!.TXVALUE).trim(),
        rows: observer.prepare(`SELECT ID,LABEL FROM ${physical} ORDER BY ID`).all(),
      };
    } finally {
      observer.close();
    }
  };
  const before = state();
  const update = () =>
    executeTableOperator(db, model.document, {
      operation: 'Update',
      table: model.table.id,
      keys: [],
      values: { LABEL: 'forbidden' },
      order: '',
      fields: '',
      distinct: false,
    });
  return {
    ...model,
    root,
    store,
    id,
    db,
    physical,
    numbers,
    settings,
    session,
    state,
    before,
    update,
    close() {
      db.close();
      helper.reset();
      rmSync(root, { recursive: true, force: true });
      expect(listSnapshotRetention()).toEqual({ bytes: 0, keys: 0 });
    },
  };
}
test.each(['blob', 'text', 'remaining-process'] as const)(
  'RV15 pinned standalone list %s refuses before AR and releases its read/budget owners',
  (kind) => {
    const f = fixture('both'),
      owners: ListReadSnapshot[] = [];
    try {
      if (kind === 'remaining-process') {
        f.db.exec(
          `CREATE TABLE Retained(A BLOB);INSERT INTO Retained VALUES(zeroblob(${LIST_SNAPSHOT_MAX_BYTES - 128}))`,
        );
        for (let i = 0; i < 3; i++) {
          const owner = new ListReadSnapshot();
          owners.push(owner);
          owner.capture(f.db, 'Retained', '', [], 'rowid', ['A']);
        }
        f.db.exec(`UPDATE Retained SET A=zeroblob(${LIST_SNAPSHOT_MAX_BYTES - 1024 - 128})`);
        const owner = new ListReadSnapshot();
        owners.push(owner);
        owner.capture(f.db, 'Retained', '', [], 'rowid', ['A']);
      }
      const retained = listSnapshotRetention();
      f.db.exec(
        `ALTER TABLE ${f.physical} ADD COLUMN PAYLOAD ${kind === 'text' ? 'TEXT' : 'BLOB'}`,
      );
      const expression =
        kind === 'text'
          ? 'CAST(zeroblob(67108864) AS TEXT)'
          : kind === 'blob'
            ? 'zeroblob(67108864)'
            : 'zeroblob(2048)';
      f.db.exec(`UPDATE ${f.physical} SET PAYLOAD=${expression} WHERE ID=1`);
      expect(() => f.store.applicationList(f.id, f.selection.id, {})).toThrow(/読取行.*保持上限/);
      expect(f.state()).toEqual(f.before);
      expect(listSnapshotRetention()).toEqual(retained);
      expect(f.db.isTransaction).toBe(false);
      f.session.setSystemVariant!('READ', 'after refusal');
      expect(f.state().variant).toBe('after refusal');
      expect(f.state().number).toBe(9);
    } finally {
      for (const owner of owners) owner.clear();
      f.close();
    }
  },
);

test('RV14 a later SQL row failure materializes no partial result and invokes no independent API', () => {
  const f = fixture('both');
  try {
    const q = compileFixedWhere(f.db, f.table, "USER='Owner'", 'r', undefined, f.document);
    f.db.function('broken_read', () => {
      throw Error('row read failed');
    });
    const statement = f.db.prepare(
      `SELECT ID,CASE WHEN ID=2 THEN broken_read() ELSE 0 END AS CHECKED FROM ${f.physical} r WHERE ${q.sql} ORDER BY ID`,
    );
    let callbacks = 0;
    expect(() => {
      for (const row of listReadRows(f.db, statement, q.params)) {
        expect(row.ID).not.toBeNull();
        callbacks++;
        f.session.getNextNumber!('PLAIN');
      }
    }).toThrow('row read failed');
    expect(callbacks).toBe(0);
    expect(f.state()).toEqual(f.before);
    expect(listSnapshotRetention()).toEqual({ bytes: 0, keys: 0 });
    expect(f.db.isTransaction).toBe(false);
  } finally {
    f.close();
  }
});
test('RV14 borrowed business transaction keeps its owner while independent reservations survive owner rollback', () => {
  const f = fixture('both');
  try {
    const q = compileFixedWhere(f.db, f.table, "USER='Owner'", 'r', undefined, f.document),
      statement = f.db.prepare(`SELECT ID FROM ${f.physical} r WHERE ${q.sql} ORDER BY ID`);
    f.db.exec('BEGIN IMMEDIATE');
    for (const row of listReadRows(f.db, statement, q.params)) {
      expect(Number(row.ID)).toBe(1);
      expect(f.db.isTransaction).toBe(true);
      expect(listSnapshotRetention()).toEqual({ bytes: 0, keys: 0 });
      f.session.getNextNumber!('PLAIN');
      f.session.setSystemVariant!('READ', 'owner pending');
      break;
    }
    expect(f.db.isTransaction).toBe(true);
    endTransaction(f.db, false);
    const state = f.state();
    expect(state.number).toBe(10);
    expect(state.variant).toBe('owner pending');
    expect(state.rows).toEqual(f.before.rows);
  } finally {
    f.close();
  }
});
for (const api of ['number', 'variant', 'both'] as const)
  for (const failure of [false, true, 'cancel'] as const)
    test(`RV14 standalone pinned XF100 AR ${api} failure=${failure} keeps independent effects`, () => {
      const f = fixture(api, failure);
      try {
        const run = () => f.store.applicationList(f.id, f.selection.id, {});
        if (failure === 'cancel') expect(run).toThrow('early independent stop');
        else if (failure) expect(run).toThrow('independent AR failed');
        else expect(run().records).toHaveLength(1);
        const state = f.state();
        expect(state.number).toBe(api === 'variant' ? 9 : 10);
        expect(state.variant).toBe(api === 'number' ? 'old' : 'after');
        expect(state.rows).toEqual(f.before.rows);
        expect(f.db.isTransaction).toBe(false);
        expect(f.update).toThrow('トランザクション');
        expect(listSnapshotRetention()).toEqual({ bytes: 0, keys: 0 });
        expect(f.store.application(f.id).activeRevision).toBe(1);
      } finally {
        f.close();
      }
    });
for (const route of ['main', 'persistent', 'one-shot'] as const)
  for (const api of ['number', 'variant', 'both'] as const)
    for (const exit of ['normal', 'exception', 'return'] as const)
      test(`RV14 ${route} ${api} ${exit}: detached rows permit only independent APIs`, () => {
        const f = fixture(api);
        try {
          const q = compileFixedWhere(f.db, f.table, "USER='Owner'", 'r', undefined, f.document),
            sql = `SELECT r.ID,r.LABEL,(SELECT TXVALUE FROM ${f.settings}) AS CONTROL FROM ${f.physical} r WHERE ${q.sql} ORDER BY r.ID LIMIT 2`;
          function* rows() {
            if (route === 'main') {
              const statement = f.db.prepare(sql);
              statement.setReadBigInts(true);
              yield* listReadRows(f.db, statement, q.params);
              return;
            }
            const counts = helper.counts();
            if (route === 'one-shot') helper.fallbackOnce();
            const result = runBoundedOperatorRead(f.db, sql, q.params);
            expect(helper.counts().fallbacks).toBe(
              counts.fallbacks + (route === 'one-shot' ? 1 : 0),
            );
            yield* result;
          }
          let consumed = 0;
          const consume = () => {
            for (const row of rows()) {
              consumed++;
              expect(String(row.CONTROL).trim()).toBe('old');
              expect(f.db.isTransaction).toBe(false);
              if (route === 'main') expect(listSnapshotRetention().keys).toBe(2);
              if (api !== 'variant')
                expect(f.session.getNextNumber!('PLAIN')).toBe(
                  'N' + String(8 + consumed).padStart(4, '0'),
                );
              if (api !== 'number') {
                f.session.setSystemVariant!('READ', 'v' + consumed);
                expect(String(f.session.getSystemVariantString!('READ')).trim()).toBe(
                  'v' + consumed,
                );
              }
              expect(f.db.isTransaction).toBe(false);
              expect(f.update).toThrow('トランザクション');
              if (exit === 'exception') throw Error('consumer AR failed');
              if (exit === 'return') break;
            }
          };
          if (exit === 'exception') expect(consume).toThrow('consumer AR failed');
          else consume();
          const expected = exit === 'normal' ? 2 : 1;
          expect(consumed).toBe(expected);
          expect(listSnapshotRetention()).toEqual({ bytes: 0, keys: 0 });
          const state = f.state();
          expect(state.number).toBe(9 + (api === 'variant' ? 0 : expected));
          expect(state.variant).toBe(api === 'number' ? 'old' : 'v' + expected);
          expect(state.rows).toEqual(f.before.rows);
          expect(f.db.isTransaction).toBe(false);
        } finally {
          f.close();
        }
      });
