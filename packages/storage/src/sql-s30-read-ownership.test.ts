import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SqlCompatibilityContext } from '@xtea/model';
import { initialListingFixture } from '../../../tests/fixtures/initial-listing';
import { ProjectStore } from './index';
import {
  openDatabase,
  endTransaction,
  onTransactionRollback,
  bindTransactionGuard,
} from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { compileFixedWhere } from './application-fixed-where';
import { executeTableOperator } from './application-table-operator';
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
function fixture(mode: 'update' | 'read' | 'throw' = 'update') {
  helper.reset();
  const model = initialListingFixture('ReadOwnership', 2);
  model.selection.filters = [];
  model.selection.attributes.InitialReadCount = '1';
  model.selection.attributes.FixedWhere = "USER='Owner'";
  model.table.attributes.UpdateCounter = '*NONE';
  model.selection.scripts = [
    {
      id: 'read',
      name: 'read',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text:
        mode === 'update'
          ? `var op=instance.createTableOperator('Update','${model.table.id}');op.addKeyValue('ID',1);op.setValueOf('LABEL','forbidden');op.execute();`
          : mode === 'throw'
            ? "throw Error('AR failed');"
            : "session.setAttribute('ReadSeen','yes');",
    },
  ];
  const root = mkdtempSync(join(tmpdir(), 'xtea-read-owner-')),
    store = new ProjectStore(root),
    id = store.create({ name: 'Read ownership' }).id;
  store.saveSqlCompatibilityContext(id, 0, context);
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  const path = join(root, id, 'data.sqlite3'),
    db = openDatabase(path),
    physical = quote(physicalTable(db, model.document.id, model.table.id));
  db.exec(`INSERT INTO ${physical}(ID,LABEL,AMOUNT) VALUES(1,'before','1.00'),(2,'second','2.00')`);
  const rows = () => db.prepare(`SELECT ID,LABEL FROM ${physical} ORDER BY ID`).all();
  const before = rows();
  const update = () =>
    executeTableOperator(db, model.document, {
      operation: 'Update',
      table: model.table.id,
      keys: [{ field: 'ID', value: 1, prefix: '', postfix: '' }],
      values: { LABEL: 'changed' },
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
    rows,
    before,
    update,
    close() {
      db.close();
      helper.reset();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
test.each(['update', 'read', 'throw'] as const)(
  'RV11 standalone pinned XF100 InitialReadCount=1 AR %s never obtains a business transaction',
  (mode) => {
    const f = fixture(mode);
    try {
      const request = () => f.store.applicationList(f.id, f.selection.id, {});
      if (mode === 'update')
        expect(request).toThrow('TableOperatorの更新には実行中のトランザクションが必要');
      else if (mode === 'throw') expect(request).toThrow('AR failed');
      else expect(request().records).toHaveLength(1);
      expect(f.rows()).toEqual(f.before);
      expect(f.db.isTransaction).toBe(false);
      expect(f.store.application(f.id).activeRevision).toBe(1);
      // The refusal/error/early page exit leaves a reusable connection and no
      // callback that can later affect an unrelated writer transaction.
      f.db.exec('BEGIN IMMEDIATE');
      f.update();
      endTransaction(f.db, false);
      expect(f.rows()).toEqual(f.before);
    } finally {
      f.close();
    }
  },
);
for (const route of ['main', 'persistent', 'one-shot'] as const)
  for (const business of [false, true])
    for (const exit of ['normal', 'exception', 'return'] as const)
      test(`RV11 ${route} business=${business} ${exit}: row consumers cannot borrow read ownership as write permission`, () => {
        const f = fixture('read');
        try {
          const compiled = compileFixedWhere(
              f.db,
              f.table,
              "USER='Owner'",
              'r',
              undefined,
              f.document,
            ),
            sql = `SELECT r.ID FROM ${f.physical} r WHERE ${compiled.sql} ORDER BY r.ID`;
          let authorizations = 0,
            restores = 0,
            effect = 'before';
          bindTransactionGuard(f.db, () => {
            authorizations++;
          });
          if (business) {
            f.db.exec('BEGIN IMMEDIATE');
            effect = 'pending';
            onTransactionRollback(f.db, () => {
              restores++;
              effect = 'before';
            });
          }
          function* rows() {
            if (route === 'main') {
              yield* f.db.prepare(sql).iterate(...compiled.params);
              return;
            }
            const count = helper.counts();
            if (route === 'one-shot') helper.fallbackOnce();
            const result = runBoundedOperatorRead(f.db, sql, compiled.params);
            expect(helper.counts().fallbacks).toBe(
              count.fallbacks + (route === 'one-shot' ? 1 : 0),
            );
            yield* result;
          }
          let consumed = 0;
          const consume = () => {
            for (const row of rows()) {
              expect(Number(row.ID)).toBeGreaterThan(0);
              consumed++;
              expect(f.db.isTransaction).toBe(business);
              if (business) {
                f.update();
                expect(f.rows()[0]!.LABEL).toBe('changed');
              } else {
                expect(f.update).toThrow('TableOperatorの更新には実行中のトランザクションが必要');
                onTransactionRollback(f.db, () => {
                  restores++;
                });
              }
              if (exit === 'exception') throw Error('AR failed');
              if (exit === 'return') break;
            }
          };
          if (exit === 'exception') expect(consume).toThrow('AR failed');
          else consume();
          expect(consumed).toBe(exit === 'normal' ? 2 : 1);
          expect(authorizations).toBe(0);
          expect(f.db.isTransaction).toBe(business);
          if (business) {
            const observer = openDatabase(join(f.root, f.id, 'data.sqlite3'));
            try {
              expect(
                observer.prepare(`SELECT LABEL FROM ${f.physical} WHERE ID=1`).get()!.LABEL,
              ).toBe('before');
            } finally {
              observer.close();
            }
            endTransaction(f.db, exit === 'normal');
            if (exit === 'normal') {
              expect(authorizations).toBeGreaterThan(0);
              expect(restores).toBe(0);
              expect(effect).toBe('pending');
              expect(f.rows()[0]!.LABEL).toBe('changed');
            } else {
              expect(restores).toBe(1);
              expect(effect).toBe('before');
              expect(f.rows()).toEqual(f.before);
            }
          } else {
            expect(f.rows()).toEqual(f.before);
            f.db.exec('BEGIN IMMEDIATE');
            endTransaction(f.db, false);
            expect(restores).toBe(0);
          }
          expect(f.db.isTransaction).toBe(false);
        } finally {
          f.close();
        }
      });
