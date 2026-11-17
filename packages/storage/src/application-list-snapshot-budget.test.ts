import { afterEach, expect, test, vi } from 'vitest';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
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

function observedGuard(db: DatabaseSync) {
  const seen: Record<string, unknown>[] = [],
    prepare = db.prepare.bind(db);
  const spy = vi.spyOn(db, 'prepare').mockImplementation((sql) => {
    const statement = prepare(sql);
    if (sql.includes('AS MATERIALIZED')) {
      const iterate = statement.iterate.bind(statement);
      Object.defineProperty(statement, 'iterate', {
        configurable: true,
        value: function* (...params: SQLInputValue[]) {
          for (const row of iterate(...params)) {
            seen.push(row);
            yield row;
          }
        },
      });
    }
    return statement;
  });
  return { seen, restore: () => spy.mockRestore() };
}
test.each(['blob', 'text'] as const)(
  'RV15 a 64 MiB %s never crosses the SQLite-to-Node payload boundary',
  (kind) => {
    const db = database(),
      s = snapshot();
    db.exec(
      `CREATE TABLE Huge(PAYLOAD ${kind === 'blob' ? 'BLOB' : 'TEXT'});INSERT INTO Huge VALUES(${kind === 'blob' ? 'zeroblob(67108864)' : 'CAST(zeroblob(67108864) AS TEXT)'})`,
    );
    const source = db.prepare('SELECT PAYLOAD FROM Huge'),
      transport = observedGuard(db);
    try {
      expect(() => s.captureRows(db, source, [])).toThrow(/読取行.*保持上限/);
      expect(transport.seen).toHaveLength(1);
      expect(transport.seen[0]!.PAYLOAD).toBeNull();
      expect(s.state).toBeUndefined();
      expect(listSnapshotRetention()).toEqual({ bytes: 0, keys: 0 });
      db.exec('BEGIN;ROLLBACK');
    } finally {
      transport.restore();
    }
  },
);
test('RV15 each next row uses the remaining owner budget before copying its bytes', () => {
  const db = database(),
    s = snapshot();
  db.exec(
    `CREATE TABLE Huge(PAYLOAD BLOB);INSERT INTO Huge VALUES(zeroblob(${LIST_SNAPSHOT_MAX_BYTES - 1024 - 128})),(zeroblob(2048))`,
  );
  const source = db.prepare('SELECT PAYLOAD FROM Huge ORDER BY rowid'),
    transport = observedGuard(db);
  try {
    expect(() => s.captureRows(db, source, [])).toThrow(/保持上限/);
    expect(transport.seen).toHaveLength(2);
    expect((transport.seen[0]!.PAYLOAD as Uint8Array).byteLength).toBe(
      LIST_SNAPSHOT_MAX_BYTES - 1152,
    );
    expect(transport.seen[1]!.PAYLOAD).toBeNull();
    expect(s.state).toBeUndefined();
    expect(listSnapshotRetention()).toEqual({ bytes: 0, keys: 0 });
  } finally {
    transport.restore();
  }
});
test('RV15 a small remaining process budget nulls an otherwise admissible payload before Node', () => {
  const db = database();
  composite(db, LIST_SNAPSHOT_MAX_BYTES);
  const owners = Array.from({ length: 3 }, snapshot);
  for (const owner of owners) capture(owner, db, ['A', 'B']);
  const last = snapshot();
  db.exec(
    `CREATE TABLE Almost(ID BLOB);INSERT INTO Almost VALUES(zeroblob(${LIST_SNAPSHOT_MAX_BYTES - 1024 - 128}))`,
  );
  last.capture(db, 'Almost', '', [], 'rowid', ['ID']);
  expect(listSnapshotRetention().bytes).toBe(LIST_SNAPSHOT_PROCESS_MAX_BYTES - 1024);
  const rows = snapshot(),
    source = db.prepare('SELECT zeroblob(2048) AS PAYLOAD'),
    transport = observedGuard(db);
  try {
    expect(() => rows.captureRows(db, source, [])).toThrow(/他の一覧を閉じ/);
    expect(transport.seen).toHaveLength(1);
    expect(transport.seen[0]!.PAYLOAD).toBeNull();
    expect(rows.state).toBeUndefined();
    expect(listSnapshotRetention().bytes).toBe(LIST_SNAPSHOT_PROCESS_MAX_BYTES - 1024);
    db.exec('BEGIN;ROLLBACK');
  } finally {
    transport.restore();
  }
});
test('RV15 source expressions, source order/LIMIT and positional values are evaluated once with native types', () => {
  const db = database(),
    s = snapshot();
  db.exec('CREATE TABLE Ordered(ID INTEGER);INSERT INTO Ordered VALUES(1),(2),(3)');
  let calls = 0;
  db.function('sample_row', () => ++calls);
  const statement = db.prepare(
    'SELECT ID,sample_row() AS V FROM Ordered ORDER BY ID DESC LIMIT ? OFFSET ?',
  );
  expect(s.captureRows(db, statement, [2, 0])).toEqual(['ID', 'V']);
  expect(calls).toBe(3);
  expect(s.state!.keys.map((row) => row[0])).toEqual([3n, 2n]);
  expect(s.state!.keys.map((row) => row[1])).toEqual([3, 2]);
});

test('RV14 detached full rows preserve exact native values and share the key retention accounting', () => {
  const db = database(),
    s = snapshot();
  db.exec('CREATE TABLE Rows(ID INTEGER,B BLOB,S TEXT,N TEXT)');
  const id = 9007199254740993n,
    bytes = Uint8Array.from([0, 255, 128]),
    text = '\u0000日本😀';
  db.prepare('INSERT INTO Rows VALUES(?,?,?,NULL)').run(id, bytes, text);
  const statement = db.prepare('SELECT * FROM Rows');
  statement.setReadBigInts(true);
  expect(s.captureRows(db, statement, [])).toEqual(['ID', 'B', 'S', 'N']);
  expect(s.state!.keys).toEqual([[id, bytes, text, null]]);
  expect(listSnapshotRetention()).toEqual({
    keys: 1,
    bytes: 96 + 4 * 32 + 8 + bytes.byteLength + 2 * Buffer.byteLength(text) + 8,
  });
  s.clear();
  expect(listSnapshotRetention()).toEqual({ bytes: 0, keys: 0 });
  expect(() => s.captureRows(db, db.prepare('SELECT 1 AS ID,2 AS id'), [])).toThrow('列名が重複');
  expect(s.state).toBeUndefined();
});
test('RV14 full-row overflow refuses without a partial result or leaked retention', () => {
  const db = database(),
    s = snapshot();
  db.exec(
    `CREATE TABLE Rows(B BLOB);INSERT INTO Rows VALUES(zeroblob(${LIST_SNAPSHOT_MAX_BYTES / 2})),(zeroblob(${LIST_SNAPSHOT_MAX_BYTES / 2}))`,
  );
  expect(() => s.captureRows(db, db.prepare('SELECT * FROM Rows'), [])).toThrow(/読取行.*保持上限/);
  expect(s.state).toBeUndefined();
  expect(listSnapshotRetention()).toEqual({ bytes: 0, keys: 0 });
});
test('RV14 keys and detached rows consume one shared process ceiling, not independent pools', () => {
  const db = database();
  composite(db, LIST_SNAPSHOT_MAX_BYTES);
  const owners = Array.from(
    { length: LIST_SNAPSHOT_PROCESS_MAX_BYTES / LIST_SNAPSHOT_MAX_BYTES },
    snapshot,
  );
  for (const owner of owners) capture(owner, db, ['A', 'B']);
  const rows = snapshot();
  expect(() => rows.captureRows(db, db.prepare('SELECT 1 AS ID'), [])).toThrow(/他の一覧を閉じ/);
  expect(rows.state).toBeUndefined();
  expect(listSnapshotRetention().bytes).toBe(LIST_SNAPSHOT_PROCESS_MAX_BYTES);
  owners[0]!.clear();
  expect(rows.captureRows(db, db.prepare('SELECT 1 AS ID'), [])).toEqual(['ID']);
  expect(rows.state!.keys).toEqual([[1n]]);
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
