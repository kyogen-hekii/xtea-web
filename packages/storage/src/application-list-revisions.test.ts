import { expect, test, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capacityDefinition, capacityRow } from '../../../tools/capacity-workload';
import { ProjectStore } from './index';
import { openDatabase, transaction } from './sqlite';
import { bindSession, newRuntimeSession } from './application-session';
import { applicationList } from './application-runtime';
import { physicalTable, quoteIdentifier } from './application-store';

test('one revision statement per cursor retains exact per-row tokens, paging, counts and stale conflicts without history writes', () => {
  const definition = capacityDefinition();
  const document = definition.documents[0]!;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-list-revisions-')));
  const id = store.create({ name: 'List revision behavior' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  for (let i = 0; i < 55; i++)
    store.writeApplicationRecord(id, 'EDIT', 'create', {
      definitionRevision: 1,
      values: capacityRow(i),
    });
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  bindSession(db, newRuntimeSession(db, document, 1), document);
  const prepare = vi.spyOn(db, 'prepare');
  const tokenSelect =
    'SELECT token FROM xtea_app_versions WHERE document=? AND table_id=? AND record_key=?';
  const audit = () => db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all();
  try {
    const originalAudit = audit();
    for (const fn of ['LIST', 'BATCH', 'INQUIRY', 'AGGREGATE']) {
      prepare.mockClear();
      const page = applicationList(db, fn, {});
      expect(prepare.mock.calls.filter(([sql]) => sql === tokenSelect)).toHaveLength(1);
      expect(page.total).toBe(55);
      expect(page.records).toHaveLength(50);
      expect(page.records.map((row) => row.key.ID)).toEqual(
        Array.from({ length: 50 }, (_, i) => String(i + 1)),
      );
      for (const row of page.records)
        expect(row.revision).toBe(store.applicationRecord(id, 'EDIT', row.key).revision);
    }
    const tail = applicationList(db, 'LIST', { offset: 50 });
    expect(tail.records.map((row) => row.key.ID)).toEqual(['51', '52', '53', '54', '55']);
    expect(tail).toMatchObject({ total: 55, readCount: 5, hasMore: false });
    expect(audit()).toEqual(originalAudit);
    const old = applicationList(db, 'LIST', {}).records[0]!;
    const changed = store.writeApplicationRecord(id, 'EDIT', 'update', {
      definitionRevision: 1,
      key: old.key,
      revision: old.revision,
      values: { TITLE: 'Changed' },
    })!;
    prepare.mockClear();
    const refreshed = applicationList(db, 'LIST', {});
    expect(prepare.mock.calls.filter(([sql]) => sql === tokenSelect)).toHaveLength(1);
    expect(refreshed.records[0]!.revision).toBe(changed.revision);
    expect(refreshed.records[0]!.revision).not.toBe(old.revision);
    expect(() =>
      store.writeApplicationRecord(id, 'EDIT', 'update', {
        definitionRevision: 1,
        key: old.key,
        revision: old.revision,
        values: { TITLE: 'stale' },
      }),
    ).toThrow();
    expect(audit()).toHaveLength(originalAudit.length + 1);
  } finally {
    prepare.mockRestore();
    db.close();
  }
});

for (const fn of ['LIST', 'BATCH', 'EDIT'])
  test(`${fn}: an earlier row rule changes a later row while the same cursor reads its live token`, () => {
    const definition = capacityDefinition();
    const document = definition.documents[0]!;
    document.tables[0]!.scripts = [
      {
        id: 'earlier-write',
        name: 'earlier-write',
        event: 'AR',
        phase: 'AR()',
        attributes: {},
        text: `
    if(Number(ITEMS_ID.value)===1) {
      const update=instance.createTableOperator('Update','ITEMS');update.addKeyValue('ID',2);
      update.setValueOf('TITLE','changed inside the active cursor');
      if(update.execute()!==1)throw Error('later row missing');
    }`,
      },
    ];
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-cursor-live-token-')));
    const id = store.create({ name: 'Live cursor token' }).id;
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, document.id);
    for (let i = 0; i < 3; i++)
      store.writeApplicationRecord(id, 'EDIT', 'create', {
        definitionRevision: 1,
        values: capacityRow(i),
      });
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    bindSession(db, newRuntimeSession(db, document, 1), document);
    const physical = quoteIdentifier(physicalTable(db, document.id, 'ITEMS'));
    const token = () =>
      db
        .prepare(
          'SELECT token FROM xtea_app_versions WHERE document=? AND table_id=? AND record_key=?',
        )
        .get(document.id, 'ITEMS', '["2"]')!.token;
    try {
      const oldToken = token();
      const oldRevision = store.applicationRecord(id, 'EDIT', { ID: '2' }).revision;
      const beforeHistory = Number(
        db.prepare('SELECT count(*) AS n FROM xtea_app_history').get()!.n,
      );
      const page = transaction(db, () => applicationList(db, fn, {}));
      const later = page.records.find((row) => row.key.ID === '2')!;
      expect(page.records.map((row) => row.key.ID)).toEqual(['1', '2', '3']);
      expect(token()).not.toBe(oldToken);
      expect(db.prepare(`SELECT TITLE FROM ${physical} WHERE ID=2`).get()!.TITLE).toBe(
        'changed inside the active cursor',
      );
      expect(later.values['ITEMS.TITLE']).toBe('changed inside the active cursor');
      expect(later.revision).not.toBe(oldRevision);
      expect(later.revision).toBe(store.applicationRecord(id, 'EDIT', { ID: '2' }).revision);
      expect(Number(db.prepare('SELECT count(*) AS n FROM xtea_app_history').get()!.n)).toBe(
        beforeHistory + 1,
      );
    } finally {
      db.close();
    }
  });
