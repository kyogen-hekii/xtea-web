import { afterEach, expect, test, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { executeQuerySchema } from '@xtea/model';
import { capacityDefinition } from '../../../tools/capacity-workload';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import {
  ListReadSnapshot,
  LIST_SNAPSHOT_MAX_KEYS,
  LIST_SNAPSHOT_MAX_BYTES,
  LIST_SNAPSHOT_PROCESS_MAX_BYTES,
  listSnapshotRetention,
} from './application-list-read-snapshot';

const snapshots: ListReadSnapshot[] = [];
const databases: DatabaseSync[] = [];
function snapshot() {
  const s = new ListReadSnapshot();
  snapshots.push(s);
  return s;
}
function database() {
  const db = new DatabaseSync(':memory:');
  databases.push(db);
  return db;
}
function capture(s: ListReadSnapshot, db: DatabaseSync, fields = ['ID']) {
  s.capture(db, '"Keys"', '', [], fields.map(quote).join(','), fields);
}
afterEach(() => {
  for (const s of snapshots.splice(0)) s.clear();
  for (const db of databases.splice(0)) db.close();
  expect(listSnapshotRetention()).toEqual({ bytes: 0, keys: 0 });
});

test('RV-06 100,000-row D6 and inclusive 200,000-key boundary fit; key 200,001 refuses without partial state', () => {
  const db = database(),
    s = snapshot();
  db.exec(
    `CREATE TABLE Keys(ID INTEGER PRIMARY KEY); WITH RECURSIVE n(v) AS (VALUES(1) UNION ALL SELECT v+1 FROM n WHERE v<100000) INSERT INTO Keys SELECT v FROM n`,
  );
  capture(s, db);
  expect(s.state!.keys).toHaveLength(100000);
  expect(listSnapshotRetention()).toEqual({ bytes: 13_600_000, keys: 100000 });
  db.exec(
    `WITH RECURSIVE n(v) AS (VALUES(100001) UNION ALL SELECT v+1 FROM n WHERE v<${LIST_SNAPSHOT_MAX_KEYS}) INSERT INTO Keys SELECT v FROM n`,
  );
  capture(s, db);
  expect(s.state!.keys).toHaveLength(LIST_SNAPSHOT_MAX_KEYS);
  expect(s.state!.keys.at(-1)).toEqual([BigInt(LIST_SNAPSHOT_MAX_KEYS)]);
  db.exec(`INSERT INTO Keys VALUES (${LIST_SNAPSHOT_MAX_KEYS + 1})`);
  expect(() => capture(s, db)).toThrow(/保持上限/);
  expect(s.state).toBeUndefined();
  expect(listSnapshotRetention()).toEqual({ bytes: 0, keys: 0 });
});

function composite(db: DatabaseSync, bytes: number) {
  db.exec('CREATE TABLE Keys(A TEXT NOT NULL,B BLOB NOT NULL,PRIMARY KEY(A,B))');
  // UTF-8 日本😀 is 10 bytes. Charge = 96 + 2*32 + 2*10 + BLOB bytes.
  db.prepare('INSERT INTO Keys VALUES (?,zeroblob(?))').run('日本😀', bytes - 180);
}
test('RV-06 exact 32 MiB composite TEXT/BLOB charge is inclusive; clear releases values and accounting', () => {
  const db = database(),
    s = snapshot();
  composite(db, LIST_SNAPSHOT_MAX_BYTES);
  capture(s, db, ['A', 'B']);
  expect(listSnapshotRetention().bytes).toBe(LIST_SNAPSHOT_MAX_BYTES);
  expect(s.state!.keys[0]![0]).toBe('日本😀');
  expect((s.state!.keys[0]![1] as Uint8Array).byteLength).toBe(LIST_SNAPSHOT_MAX_BYTES - 180);
  s.clear();
  s.clear();
  expect(s.state).toBeUndefined();
  expect(listSnapshotRetention().bytes).toBe(0);
});
test('RV-06 one byte over the composite budget refuses before oversized key values are copied to Node', () => {
  const db = database(),
    s = snapshot();
  composite(db, LIST_SNAPSHOT_MAX_BYTES + 1);
  const prepare = vi.spyOn(db, 'prepare');
  expect(() => capture(s, db, ['A', 'B'])).toThrow(/保持上限/);
  const sql = prepare.mock.calls.at(-1)![0];
  prepare.mockRestore();
  // Execute precisely the guarded projection, not a weaker separate size query.
  const projected = db.prepare(sql).get()!;
  expect(projected.A).toBeNull();
  expect(projected.B).toBeNull();
  expect(s.state).toBeUndefined();
  expect(listSnapshotRetention().bytes).toBe(0);
});
test('RV-06 text byte accounting includes embedded NUL and astral data in composite keys', () => {
  const db = database(),
    s = snapshot();
  db.exec('CREATE TABLE Keys(A TEXT,B TEXT,PRIMARY KEY(A,B))');
  const a = '\0日本😀',
    b = ' padded ';
  db.prepare('INSERT INTO Keys VALUES (?,?)').run(a, b);
  capture(s, db, ['A', 'B']);
  expect(listSnapshotRetention().bytes).toBe(
    160 + 2 * Buffer.byteLength(a) + 2 * Buffer.byteLength(b),
  );
  expect(s.state!.keys[0]).toEqual([a, b]);
});
test('RV-06 cumulative bytes reject many individually admissible composite keys atomically', () => {
  const db = database(),
    s = snapshot();
  db.exec('CREATE TABLE Keys(ID INTEGER,A BLOB,PRIMARY KEY(ID,A))');
  db.exec(
    `INSERT INTO Keys VALUES(1,zeroblob(${LIST_SNAPSHOT_MAX_BYTES / 2})),(2,zeroblob(${LIST_SNAPSHOT_MAX_BYTES / 2}))`,
  );
  expect(() => capture(s, db, ['ID', 'A'])).toThrow(/保持上限/);
  expect(s.state).toBeUndefined();
  expect(listSnapshotRetention()).toEqual({ bytes: 0, keys: 0 });
});
test('RV-06 process ceiling bounds multiple owners; a refused owner reserves nothing and release admits a retry', () => {
  const db = database();
  composite(db, LIST_SNAPSHOT_MAX_BYTES);
  const owners = Array.from(
    { length: LIST_SNAPSHOT_PROCESS_MAX_BYTES / LIST_SNAPSHOT_MAX_BYTES },
    snapshot,
  );
  for (const s of owners) capture(s, db, ['A', 'B']);
  expect(listSnapshotRetention().bytes).toBe(LIST_SNAPSHOT_PROCESS_MAX_BYTES);
  const extra = snapshot();
  expect(() => capture(extra, db, ['A', 'B'])).toThrow(/他の一覧を閉じ/);
  expect(extra.state).toBeUndefined();
  expect(listSnapshotRetention().bytes).toBe(LIST_SNAPSHOT_PROCESS_MAX_BYTES);
  owners[0]!.clear();
  capture(extra, db, ['A', 'B']);
  expect(listSnapshotRetention().bytes).toBe(LIST_SNAPSHOT_PROCESS_MAX_BYTES);
});

function setup(rows = 123, queryWrite = false) {
  const definition = capacityDefinition(true, 'scripted'),
    doc = definition.documents[0]!,
    table = doc.tables[0]!,
    fn = doc.functions.find((f) => f.type === 'XF100')!;
  fn.attributes.InitialListing = 'T';
  table.scripts[0]!.text +=
    "\nsession.setAttribute('budgetVisits',String(Number(session.getAttribute('budgetVisits')||0)+1));";
  if (queryWrite)
    table.scripts.unshift({
      id: 'query',
      name: 'query',
      event: 'BR',
      phase: '',
      attributes: { ReadScope: 'QUERY' },
      text: "var log=instance.createTableOperator('INSERT','LINES');log.addValue('OWNER',1);log.addValue('SEQ',1);log.addValue('LABEL','query');log.execute();",
    });
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-snapshot-budget-'))),
    id = store.create({ name: 'Snapshot budget' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3')),
    physical = quote(physicalTable(db, doc.id, table.id));
  try {
    db.exec(
      `WITH RECURSIVE n(v) AS (VALUES(1) UNION ALL SELECT v+1 FROM n WHERE v<${rows}) INSERT INTO ${physical}(ID,TITLE,AMOUNT) SELECT v,'row '||v,'1.00' FROM n`,
    );
  } finally {
    db.close();
  }
  return { store, id, fn, doc };
}
async function startNative(f: ReturnType<typeof setup>) {
  let s = await f.store.startExecution(
    f.id,
    f.fn.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  if (s.pending?.dialog.kind === 'selection' && !s.pending.dialog.page)
    s = await f.store.replyExecution(
      f.id,
      s.id,
      {
        stepId: s.pending.stepId,
        cancel: false,
        values: {},
        action: 'selectionQuery',
        query: executeQuerySchema.parse({}),
      },
      'owner',
    );
  return s;
}
for (const owner of ['http', 'native'])
  test(`RV-06 ${owner} budget rejection rolls back QUERY writes, runs no row AR, publishes no partial page and releases retention`, async () => {
    const f = setup(LIST_SNAPSHOT_MAX_KEYS + 1, true);
    try {
      if (owner === 'http')
        expect(() => f.store.applicationList(f.id, f.fn.id, { refresh: 'over' }, 'owner')).toThrow(
          /保持上限/,
        );
      else {
        const s = await startNative(f);
        expect(s.status).toBe('failed');
        expect(s.error).toMatch(/保持上限/);
        expect(s.pending).toBeUndefined();
      }
      expect(listSnapshotRetention()).toEqual({ bytes: 0, keys: 0 });
      expect(
        f.store.activeApplication(f.id, 'owner').session.attributes.budgetVisits,
      ).toBeUndefined();
      const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
      try {
        expect(
          Number(
            db
              .prepare('SELECT COUNT(*) n FROM ' + quote(physicalTable(db, f.doc.id, 'LINES')))
              .get()!.n,
          ),
        ).toBe(0);
        db.exec('DELETE FROM ' + quote(physicalTable(db, f.doc.id, 'ITEMS')) + ' WHERE ID>123');
      } finally {
        db.close();
      }
      // A fresh identity/search works after refusal; no invisible truncation owner survives.
      expect(
        f.store.applicationList(f.id, f.fn.id, { refresh: 'recovered' }, 'owner').loadedCount,
      ).toBe(50);
    } finally {
      await f.store.closeExecutions();
    }
  });
for (const owner of ['http', 'native'])
  test(`RV-06 ${owner} new search replaces rather than accumulates snapshot retention; normal close releases`, async () => {
    const f = setup();
    try {
      if (owner === 'http') {
        f.store.applicationList(f.id, f.fn.id, { refresh: 'one' }, 'owner');
        const before = listSnapshotRetention();
        f.store.applicationList(f.id, f.fn.id, { refresh: 'two' }, 'owner');
        expect(listSnapshotRetention()).toEqual(before);
        f.store.endApplicationSession(f.id, 'owner');
      } else {
        let s = await startNative(f);
        const before = listSnapshotRetention();
        expect(before.keys).toBe(123);
        s = await f.store.replyExecution(
          f.id,
          s.id,
          {
            stepId: s.pending!.stepId,
            cancel: false,
            values: {},
            action: 'selectionQuery',
            query: executeQuerySchema.parse({ offset: 0, refresh: randomUUID() }),
          },
          'owner',
        );
        expect(listSnapshotRetention()).toEqual(before);
        s = await f.store.replyExecution(
          f.id,
          s.id,
          { stepId: s.pending!.stepId, cancel: true, values: {} },
          'owner',
        );
        expect(s.status, s.error).toBe('completed');
      }
      expect(listSnapshotRetention()).toEqual({ bytes: 0, keys: 0 });
    } finally {
      await f.store.closeExecutions();
    }
  });
test('RV-06 HTTP expiry and store shutdown explicitly release snapshots', async () => {
  const f = setup();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    f.store.applicationList(f.id, f.fn.id, { refresh: 'old' }, 'owner');
    expect(listSnapshotRetention().keys).toBe(123);
    vi.advanceTimersByTime(300001);
    expect(listSnapshotRetention()).toEqual({ bytes: 0, keys: 0 });
    expect(() => f.store.applicationList(f.id, f.fn.id, { refresh: 'old' }, 'owner')).toThrow(
      /保持期間/,
    );
    f.store.applicationList(f.id, f.fn.id, { refresh: 'new' }, 'owner');
    expect(listSnapshotRetention().keys).toBe(123);
    await f.store.closeExecutions();
    expect(listSnapshotRetention()).toEqual({ bytes: 0, keys: 0 });
  } finally {
    await f.store.closeExecutions();
    vi.useRealTimers();
  }
});
