import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';
import reference from '../../../docs/inventory/driver-sql-connections-1113a-reference.json';
import { provenanceErrors } from '../../../tools/o09-comparison';
import {
  nativeConnectionCase,
  sqlConnectionReference,
} from '../../../tests/fixtures/o09-sql-connections';
import type { ExecutionState } from '@xtea/model';
import { concurrencyRecoveryFixture } from '../../../tests/fixtures/concurrency-recovery';
import { rowAdditionFixture } from '../../../tests/fixtures/detail-row-add';
import { ProjectStore } from './index';
import { AggregateFrame } from './application-runtime';
import { ScriptExecution } from './application-execution';
import { ensureSubDb, subDbPath, unbindSubDb } from './subdb';
import { closeDatabase, openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';
import type { RuntimeSession } from './application-session';

const authKey = 'a'.repeat(64);
const owner = `xtea-auth:${authKey}:tab`;
function storeFixture() {
  const root = mkdtempSync(join(tmpdir(), 'xtea-i05-'));
  const store = new ProjectStore(root);
  return { root, store };
}
function controller(store: ProjectStore, prefix = 'ConnectionOwner') {
  const f = concurrencyRecoveryFixture(prefix);
  f.document.editorSystem!.subDBs = [{ id: 'SNAPSHOT', attributes: { ID: 'SNAPSHOT' } }];
  f.controller.scripts[0]!.text = `session.setAttribute('checkpoint','kept');${f.controller.scripts[0]!.text.replace("op.addValue('ID','pending');", "session.setAttribute('pending','discard');op.addValue('ID','pending');")}`;
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const start = (client = owner) =>
    store.startExecution(
      id,
      f.controller.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      client,
    );
  const observe = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'), true);
    try {
      return {
        rows: db
          .prepare('SELECT * FROM ' + quoteIdentifier(physicalTable(db, f.document.id, f.log.id)))
          .all(),
        audit: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      db.close();
    }
  };
  return { f, id, start, observe };
}
function aggregate(store: ProjectStore, prefix: string, client = owner) {
  const f = rowAdditionFixture(prefix);
  f.document.editorSystem!.subDBs = [{ id: 'SNAPSHOT', attributes: { ID: 'SNAPSHOT' } }];
  f.child.scripts[0]!.text = `var d=session.getOptionDialog();d.addOption('Done');d.request('Borrowed connection');`;
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(
    id,
    f.header.id + '_CRUD',
    'create',
    {
      definitionRevision: 1,
      values: { ...f.key, TITLE: 'original' },
    },
    client,
  );
  const snapshot = store.applicationAggregate(id, f.edit.id, f.key, client);
  const frames = Reflect.get(store, 'aggregateFrames') as Map<string, { frame: AggregateFrame }>;
  const frame = [...frames.values()].find((entry) => entry.frame.functionId === f.edit.id)!.frame;
  return { f, id, snapshot, frame };
}
function execution(store: ProjectStore, state: ExecutionState) {
  const entries = Reflect.get(store, 'executions') as Map<string, { execution: ScriptExecution }>;
  return entries.get(state.id)!.execution;
}
function executionDb(store: ProjectStore, state: ExecutionState) {
  return Reflect.get(execution(store, state), 'db') as DatabaseSync;
}
function bindSnapshot(store: ProjectStore, id: string, root: string, value = 1) {
  const source = join(root, `source-${value}.sqlite3`);
  const db = new DatabaseSync(source);
  db.exec(`CREATE TABLE item(id INTEGER PRIMARY KEY); INSERT INTO item VALUES (${value})`);
  db.close();
  const binding = store.bindSubDb(id, 'SNAPSHOT', source);
  return { binding, path: join(store.root, id, subDbPath(binding)) };
}

for (const retirement of ['cancel/end', 'revoke', 'timeout', 'shutdown'] as const)
  test(`I05 C1/C2: ${retirement} releases the shared main connection and snapshot, preserving only real checkpoints`, async () => {
    const { root, store } = storeFixture();
    const c = controller(store);
    expect(provenanceErrors('.', reference)).toEqual([]);
    bindSnapshot(store, c.id, root);
    if (retirement === 'timeout') vi.useFakeTimers();
    try {
      const state = await c.start();
      expect(state.status, state.error).toBe('waiting');
      const db = executionDb(store, state);
      const first = ensureSubDb(db, join(root, c.id), c.f.document.id, 'SNAPSHOT');
      const reused = ensureSubDb(db, join(root, c.id), c.f.document.id, 'SNAPSHOT');
      expect(reused.schema).toBe(first.schema);
      expect(reused.schema === first.schema).toBe(
        sqlConnectionReference.binary.connectionFacts.sameSubHandle,
      );
      expect(db.prepare('PRAGMA database_list').all()).toHaveLength(2);
      expect(db.prepare('SELECT * FROM ' + reused.table('item')).all()).toEqual([{ id: 1 }]);
      expect(() => db.exec('INSERT INTO ' + reused.table('item') + ' VALUES (2)')).toThrow(
        /readonly/,
      );
      const before = c.observe();
      expect(before.rows.map((row) => row.ID)).toEqual(['committed']);
      expect(before.rows.map((row) => String(row.ID))).toEqual(
        nativeConnectionCase('checkpoint-rollback').afterRollback!.map((row) => row.ID),
      );
      const sessions = Reflect.get(store, 'sessions') as Map<string, RuntimeSession>;
      const published = structuredClone(sessions.get(owner + ':' + c.id));
      expect(published?.attributes).toEqual({ checkpoint: 'kept' });
      expect(() => store.endApplicationSession(c.id, owner)).toThrow('実行中');
      if (retirement === 'cancel/end') {
        await store.cancelExecution(c.id, state.id, owner);
        store.endApplicationSession(c.id, owner);
      } else if (retirement === 'revoke') await store.revokeAuthenticatedSession(authKey);
      else if (retirement === 'timeout') await vi.advanceTimersByTimeAsync(300001);
      else await store.closeExecutions();
      expect(db.isOpen).toBe(false);
      expect(c.observe()).toEqual(before);
      const independent = openDatabase(join(root, c.id, 'data.sqlite3'));
      independent.exec('BEGIN IMMEDIATE; ROLLBACK');
      closeDatabase(independent);
      expect(published?.attributes.pending).toBeUndefined();
    } finally {
      vi.useRealTimers();
      await store.closeExecutions();
      rmSync(root, { recursive: true, force: true });
    }
  });

for (const code of ['SQLITE_BUSY', 'SQLITE_IOERR'] as const)
  test(`I05 C5: a runtime ${code} commit failure cannot publish a false checkpoint`, async () => {
    for (const implicitRollback of [false, true]) {
      const { root, store } = storeFixture();
      const c = controller(store);
      try {
        const state = await c.start('owner');
        const db = executionDb(store, state);
        const before = c.observe();
        const exec = db.exec.bind(db);
        let injected = false;
        const mock = vi.spyOn(db, 'exec').mockImplementation((sql) => {
          if (sql === 'COMMIT' && !injected) {
            injected = true;
            if (implicitRollback) exec('ROLLBACK');
            throw Object.assign(new Error(code), { code });
          }
          return exec(sql);
        });
        const failed = await Promise.resolve()
          .then(() =>
            store.replyExecution(
              c.id,
              state.id,
              {
                stepId: state.pending!.stepId,
                values: {},
                cancel: false,
              },
              'owner',
            ),
          )
          .finally(() => mock.mockRestore());
        expect(failed.status, failed.error).toBe(implicitRollback ? 'failed' : 'completed');
        if (!implicitRollback) expect(failed.result?.RETURN_CODE).toBe('99');
        expect(failed.commits).toBe(1);
        expect(failed.error ?? failed.logs.join('\n')).toContain(code);
        expect(db.isOpen).toBe(false);
        expect(c.observe()).toEqual(before);
        expect(store.activeApplication(c.id, 'owner').session.attributes).toEqual({
          checkpoint: 'kept',
          pending: 'discard',
        });
        // A fresh request is usable; the failed pending write is not replayed.
        store.writeApplicationRecord(
          c.id,
          c.f.form.id,
          'create',
          {
            definitionRevision: 1,
            values: { ID: 'fresh', LABEL: 'after failed commit' },
          },
          'owner',
        );
      } finally {
        await store.closeExecutions();
        rmSync(root, { recursive: true, force: true });
      }
    }
  });

test('I05 C5: a failed synchronous form commit cannot publish its Session effects', async () => {
  const { root, store } = storeFixture();
  const c = controller(store, 'RequestCommit');
  c.f.form.scripts.push(c.f.script('AC', '', "session.setAttribute('uncommitted','discard');"));
  store.saveApplication(c.id, 1, c.f.definition);
  store.applyApplication(c.id, 2, c.f.document.id);
  const before = store.activeApplication(c.id, owner).session;
  const observer = openDatabase(join(root, c.id, 'data.sqlite3'), true);
  const physical = quoteIdentifier(physicalTable(observer, c.f.document.id, c.f.table.id));
  observer.close();
  const connection: { writer?: DatabaseSync } = {};
  const prepare = DatabaseSync.prototype.prepare;
  const exec = DatabaseSync.prototype.exec;
  const track = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (
    this: DatabaseSync,
    sql,
  ) {
    if (sql.startsWith('INSERT INTO ' + physical)) connection.writer = this;
    return prepare.call(this, sql);
  });
  let injected = false;
  const fail = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (
    this: DatabaseSync,
    sql,
  ) {
    if (sql === 'COMMIT' && this === connection.writer && !injected) {
      injected = true;
      throw Error('request COMMIT I/O failure');
    }
    return exec.call(this, sql);
  });
  try {
    expect(() =>
      store.writeApplicationRecord(
        c.id,
        c.f.form.id,
        'create',
        {
          definitionRevision: 2,
          values: { ID: 'failed', LABEL: 'not saved' },
        },
        owner,
      ),
    ).toThrow('request COMMIT I/O failure');
    expect(injected).toBe(true);
    expect(connection.writer?.isOpen).toBe(false);
    fail.mockRestore();
    track.mockRestore();
    expect(store.activeApplication(c.id, owner).session).toEqual(before);
    const db = openDatabase(join(root, c.id, 'data.sqlite3'), true);
    try {
      expect(db.prepare('SELECT * FROM ' + physical).all()).toEqual([]);
    } finally {
      db.close();
    }
  } finally {
    fail.mockRestore();
    track.mockRestore();
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});

test('I05 C3: revocation barrier capacity failure still drains its last admitted owner', async () => {
  const { root, store } = storeFixture();
  const c = controller(store, 'RevocationCapacity');
  const state = await c.start();
  const db = executionDb(store, state);
  const revoked = Reflect.get(store, 'revokedAuthSessions') as Set<string>;
  for (let i = 0; i < 50000; i++) revoked.add('prior-' + i);
  try {
    await expect(store.revokeAuthenticatedSession(authKey)).rejects.toThrow(
      'Revoked session limit',
    );
    expect(db.isOpen).toBe(false);
    expect((Reflect.get(store, 'sessions') as Map<string, unknown>).has(owner + ':' + c.id)).toBe(
      false,
    );
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});

test('I05 C4: read-only control/authorization snapshots close even when ROLLBACK fails', async () => {
  const { root, store } = storeFixture();
  const c = controller(store, 'ReadOnlyCleanup');
  const operations = [
    () => store.subDbs(c.id),
    () => store.bindSubDb(c.id, 'SNAPSHOT', 'not-opened'),
    () => store.authorizationDefinition(c.id),
    () => store.authorizationPreparation(c.id, 'user', undefined),
    () => store.runtimeLoginAllowed(c.id, 'user'),
  ];
  try {
    for (const operation of operations) {
      const opened = new Set<DatabaseSync>();
      const original = DatabaseSync.prototype.exec;
      const mock = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (
        this: DatabaseSync,
        sql,
      ) {
        if (sql === 'BEGIN') opened.add(this);
        if (sql === 'ROLLBACK') throw Error('read cleanup failure');
        return original.call(this, sql);
      });
      try {
        try {
          operation();
        } catch (error) {
          expect(String(error)).toContain('read cleanup failure');
        }
        expect(opened.size).toBeGreaterThan(0);
        expect([...opened].every((db) => !db.isOpen)).toBe(true);
      } finally {
        mock.mockRestore();
      }
    }
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});

test('I05 C4: sub-DB unbind closes its writer when COMMIT and ROLLBACK both fail', async () => {
  const { root, store } = storeFixture();
  const c = controller(store, 'UnbindCleanup');
  bindSnapshot(store, c.id, root);
  const connection: { writer?: DatabaseSync } = {};
  const original = DatabaseSync.prototype.exec;
  const mock = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (
    this: DatabaseSync,
    sql,
  ) {
    if (sql === 'BEGIN IMMEDIATE') connection.writer = this;
    if (sql === 'COMMIT' || sql === 'ROLLBACK') throw Error('unbind I/O failure');
    return original.call(this, sql);
  });
  try {
    expect(() => unbindSubDb(join(root, c.id), 'SNAPSHOT', c.f.document.id, 1)).toThrow(
      'unbind I/O failure',
    );
    expect(connection.writer?.isOpen).toBe(false);
    mock.mockRestore();
    expect(store.subDbs(c.id)[0]!.status).toBe('bound');
  } finally {
    mock.mockRestore();
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});

test('I05 C4: malformed initial/definition JSON closes the connection opened before decoding', async () => {
  for (const file of ['initial.json', 'definition.json']) {
    const { root, store } = storeFixture();
    const c = controller(store);
    const path = join(root, c.id, file);
    const originalBytes = existsSync(path) ? readFileSync(path) : undefined;
    const opened: DatabaseSync[] = [];
    const original = DatabaseSync.prototype.exec;
    const spy = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (
      this: DatabaseSync,
      sql,
    ) {
      if (sql === 'PRAGMA foreign_keys = ON') opened.push(this);
      return original.call(this, sql);
    });
    try {
      writeFileSync(path, '{invalid');
      expect(() => store.application(c.id)).toThrow();
      expect(opened).toHaveLength(1);
      expect(opened.every((db) => !db.isOpen)).toBe(true);
    } finally {
      spy.mockRestore();
      if (originalBytes) writeFileSync(path, originalBytes);
      else rmSync(path, { force: true });
      await store.closeExecutions();
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('I05 C4: a failed retained-frame response removes its cached owner and expiry timer', async () => {
  const { root, store } = storeFixture();
  const a = aggregate(store, 'FailedFrameResponse');
  const opened = new Set<DatabaseSync>();
  const original = DatabaseSync.prototype.exec;
  const track = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (
    this: DatabaseSync,
    sql,
  ) {
    if (sql === 'PRAGMA foreign_keys = ON') opened.add(this);
    return original.call(this, sql);
  });
  const restore = vi.spyOn(AggregateFrame.prototype, 'restore').mockImplementation(() => {
    throw Error('frame serialization failure');
  });
  try {
    expect(() => store.applicationAggregate(a.id, a.f.edit.id, a.f.key, owner)).toThrow(
      'frame serialization failure',
    );
    expect(opened.size).toBeGreaterThan(0);
    expect([...opened].every((db) => !db.isOpen)).toBe(true);
    expect((Reflect.get(store, 'aggregateFrames') as Map<unknown, unknown>).size).toBe(0);
    expect((Reflect.get(store, 'aggregateExpiryTimers') as Map<unknown, unknown>).size).toBe(0);
  } finally {
    restore.mockRestore();
    track.mockRestore();
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});

for (const retirement of ['revoke', 'shutdown', 'session-end'] as const)
  test(`I05 C3/C4: ${retirement} disposes every aggregate even when the first VM cleanup throws`, async () => {
    const { root, store } = storeFixture();
    const a = aggregate(store, 'First');
    const b = aggregate(store, 'Second');
    const close = a.frame.rules.close.bind(a.frame.rules);
    vi.spyOn(a.frame.rules, 'close').mockImplementation(() => {
      close();
      throw Error('injected VM cleanup');
    });
    try {
      if (retirement === 'revoke')
        await expect(store.revokeAuthenticatedSession(authKey)).rejects.toThrow('disposal failed');
      else if (retirement === 'shutdown')
        await expect(store.closeExecutions()).rejects.toThrow('disposal failed');
      else {
        expect(() => store.endApplicationSession(a.id, owner)).toThrow('disposal failed');
        store.endApplicationSession(b.id, owner);
      }
      expect(a.frame.db.isOpen).toBe(false);
      expect(b.frame.db.isOpen).toBe(false);
      expect((Reflect.get(store, 'aggregateFrames') as Map<unknown, unknown>).size).toBe(0);
      a.frame.close(); // disposal is idempotent, including a failed VM close.
      if (retirement === 'revoke')
        expect(() => store.activeApplication(a.id, owner)).toThrow('終了');
      // RV-I05-1102A-03: removing the frame is not proof its disposal succeeded.
      await expect(store.closeExecutions()).rejects.toThrow('disposal failed');
    } finally {
      await store.closeExecutions().catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    }
  });

test('I05 C3/C4: execution cleanup failure still resolves cancellation and drains other live projects', async () => {
  const { root, store } = storeFixture();
  const a = controller(store, 'BrokenExecution');
  const b = controller(store, 'SiblingExecution');
  try {
    const first = await a.start();
    const second = await b.start();
    const broken = execution(store, first);
    const db = executionDb(store, first);
    const siblingDb = executionDb(store, second);
    const before = a.observe();
    Reflect.set(broken, 'selectionRules', {
      close: () => {
        throw Error('selection cleanup failure');
      },
    });
    await expect(store.closeExecutions()).rejects.toThrow('disposal failed');
    expect(broken.state.status).toBe('cancelled');
    expect(broken.state.error).toContain('selection cleanup failure');
    expect(execution(store, second).state.status).toBe('cancelled');
    expect(db.isOpen).toBe(false);
    expect(siblingDb.isOpen).toBe(false);
    expect(a.observe()).toEqual(before);
  } finally {
    // This host intentionally retains failed-drain evidence until restart.
    await store.closeExecutions().catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  }
});

test('I05 C8: idle aggregate expiry closes SQL/attachments without another request', async () => {
  const { root, store } = storeFixture();
  const a = aggregate(store, 'IdleExpiry');
  // Binding invalidates the pre-bind frame; open the actual attached owner next.
  bindSnapshot(store, a.id, root);
  const b = store.applicationAggregate(a.id, a.f.edit.id, a.f.key, owner);
  const frames = Reflect.get(store, 'aggregateFrames') as Map<string, { frame: AggregateFrame }>;
  const frame = [...frames.values()][0]!.frame;
  ensureSubDb(frame.db, join(root, a.id), a.f.document.id, 'SNAPSHOT');
  // Re-arm under the fake clock, retaining the same offer/VM/connection.
  vi.useFakeTimers();
  try {
    // Refresh opens a new frame and arms its timer on the controlled clock.
    store.applicationAggregate(a.id, a.f.edit.id, a.f.key, owner);
    const current = [...frames.values()][0]!.frame;
    ensureSubDb(current.db, join(root, a.id), a.f.document.id, 'SNAPSHOT');
    expect(frame.db.isOpen).toBe(false);
    await vi.advanceTimersByTimeAsync(600001);
    expect(current.db.isOpen).toBe(false);
    expect(frames.size).toBe(0);
    expect(() =>
      store.writeApplicationAggregate(
        a.id,
        a.f.edit.id,
        {
          key: a.f.key,
          revision: b.revision,
          definitionRevision: 1,
          header: a.f.key,
          rows: [],
        },
        owner,
      ),
    ).toThrow('読み直して');
  } finally {
    vi.useRealTimers();
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});

for (const retirement of ['expiry', 'revoke', 'shutdown'] as const)
  test(`I05 C2/C8: ${retirement} drains a borrowed row-addition child before closing its connection`, async () => {
    const { root, store } = storeFixture();
    vi.useFakeTimers();
    const a = aggregate(store, 'Borrowed');
    try {
      const addition = await store.aggregateAddition(
        a.id,
        a.f.edit.id,
        {
          action: 'call',
          key: a.f.key,
          revision: a.snapshot.revision,
          button: 0,
          draft: { header: { ...a.f.key, TITLE: 'pending' }, rows: [] },
        },
        owner,
      );
      expect(addition.child?.status, addition.child?.error).toBe('waiting');
      const run = execution(store, addition.child!);
      expect(executionDb(store, addition.child!)).toBe(a.frame.db);
      if (retirement === 'expiry') {
        // Suppress the shorter child deadline to isolate the outer owner's expiry.
        clearTimeout(Reflect.get(run, 'timer') as ReturnType<typeof setTimeout>);
        await vi.advanceTimersByTimeAsync(600001);
      } else if (retirement === 'revoke') await store.revokeAuthenticatedSession(authKey);
      else await store.closeExecutions();
      expect(run.state.status).toBe('cancelled');
      expect(a.frame.db.isOpen).toBe(false);
    } finally {
      vi.useRealTimers();
      await store.closeExecutions();
      rmSync(root, { recursive: true, force: true });
    }
  });

test('I05 C8/RV-04: background expiry failure retires only its owner and preserves shutdown proof', async () => {
  const { root, store } = storeFixture();
  vi.useFakeTimers();
  const a = aggregate(store, 'BrokenExpiry');
  const close = a.frame.rules.close.bind(a.frame.rules);
  vi.spyOn(a.frame.rules, 'close').mockImplementation(() => {
    close();
    throw Error('expiry cleanup');
  });
  try {
    await vi.advanceTimersByTimeAsync(600001);
    expect(a.frame.db.isOpen).toBe(false);
    expect(store.activeApplication(a.id, 'fresh').session.id).toBeTruthy();
    expect((Reflect.get(store, 'aggregateFrames') as Map<unknown, unknown>).size).toBe(0);
    // A fresh frame is a new owner, not a continuation of the failed one.
    expect(store.applicationAggregate(a.id, a.f.edit.id, a.f.key, owner).revision).toBeTruthy();
    await expect(store.closeExecutions()).rejects.toThrow('disposal failed');
  } finally {
    vi.useRealTimers();
    await store.closeExecutions().catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  }
});

test('RV-I05-1102A-04: request-time expiry sweep does not fail the unrelated frame that triggered it', async () => {
  vi.useFakeTimers();
  const { root, store } = storeFixture();
  const a = aggregate(store, 'SweptFailedOwner');
  const close = a.frame.rules.close.bind(a.frame.rules);
  vi.spyOn(a.frame.rules, 'close').mockImplementation(() => {
    close();
    throw Error('swept owner cleanup failure');
  });
  try {
    // Model an expiry callback delayed behind the incoming request.
    for (const timer of (
      Reflect.get(store, 'aggregateExpiryTimers') as Map<string, ReturnType<typeof setTimeout>>
    ).values())
      clearTimeout(timer);
    vi.setSystemTime(Date.now() + 600001);
    const b = aggregate(store, 'SweepingUnrelatedOwner', 'other-principal');
    expect(b.snapshot.revision).toBeTruthy();
    expect(b.frame.db.isOpen).toBe(true);
    expect(a.frame.db.isOpen).toBe(false);
    expect(Reflect.get(store, 'disposalFailures').count).toBe(1);
    await expect(store.closeExecutions()).rejects.toThrow('disposal failed');
    expect(b.frame.db.isOpen).toBe(false);
  } finally {
    vi.useRealTimers();
    await store.closeExecutions().catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  }
});

test('RV-I05-1102A-04: failed execution disposal does not quarantine other projects or principals', async () => {
  const { root, store } = storeFixture();
  const a = controller(store, 'FailedOwner');
  const b = controller(store, 'UnrelatedOwner');
  const otherKey = 'c'.repeat(64);
  const otherClient = `xtea-auth:${otherKey}:tab`;
  try {
    const first = await a.start();
    const broken = execution(store, first);
    Reflect.set(broken, 'selectionRules', {
      close: () => {
        throw Error('owner-local cleanup failure');
      },
    });
    await store.cancelExecution(a.id, first.id, owner);
    expect(broken.disposalFailure).toBeTruthy();
    expect(executionDb(store, first).isOpen).toBe(false);
    expect(() =>
      store.replyExecution(
        a.id,
        first.id,
        {
          stepId: first.pending!.stepId,
          values: {},
          cancel: false,
        },
        owner,
      ),
    ).toThrow('終了');

    for (const id of [a.id, b.id]) {
      expect(store.application(id).revision).toBe(1);
      expect(store.activeApplication(id, otherClient).session.id).toBeTruthy();
      expect(store.authorizationDefinition(id).revision).toBe(1);
      expect(store.authorizationPreparation(id, 'other-user', undefined).revision).toBe(1);
      expect(store.runtimeLoginAllowed(id, 'other-user')).toBe(true);
    }
    const sameProject = await store.startExecution(
      a.id,
      a.f.form.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        // Implicit ADD opens a fresh form; explicit ADD reads an existing row.
        parameters: {},
      },
      otherClient,
    );
    expect(sameProject.status, sameProject.error).toBe('waiting');
    await store.cancelExecution(a.id, sameProject.id, otherClient);
    const second = await b.start(otherClient);
    expect(second.status, second.error).toBe('waiting');
    const secondDb = executionDb(store, second);
    await expect(store.revokeAuthenticatedSession(otherKey)).resolves.toBeUndefined();
    expect(secondDb.isOpen).toBe(false);

    // Retained A is still a drained owner and reports its own failure once more.
    await expect(store.revokeAuthenticatedSession(authKey)).rejects.toThrow('disposal failed');
    // The second revoke drains nothing: historical failure is shutdown-only proof.
    await expect(store.revokeAuthenticatedSession(authKey)).resolves.toBeUndefined();
    expect(Reflect.get(store, 'disposalFailures').count).toBe(1);
    await expect(store.closeExecutions()).rejects.toThrow('disposal failed');
    await expect(store.closeExecutions()).rejects.toThrow('disposal failed');
  } finally {
    await store.closeExecutions().catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  }
});

test('RV-I05-1102A-04: revoke does not await or inherit another principal’s in-flight aggregate closure', async () => {
  vi.useFakeTimers();
  const { root, store } = storeFixture();
  const a = aggregate(store, 'AsyncFailedOwner');
  const otherKey = 'c'.repeat(64);
  try {
    const addition = await store.aggregateAddition(
      a.id,
      a.f.edit.id,
      {
        action: 'call',
        key: a.f.key,
        revision: a.snapshot.revision,
        button: 0,
        draft: { header: { ...a.f.key, TITLE: 'pending' }, rows: [] },
      },
      owner,
    );
    clearTimeout(
      Reflect.get(execution(store, addition.child!), 'timer') as ReturnType<typeof setTimeout>,
    );
    const close = a.frame.rules.close.bind(a.frame.rules);
    vi.spyOn(a.frame.rules, 'close').mockImplementation(() => {
      close();
      throw Error('unrelated async cleanup failure');
    });
    vi.advanceTimersByTime(100);
    const b = aggregate(store, 'AsyncUnrelatedOwner', `xtea-auth:${otherKey}:tab`);
    // Fire A's timer synchronously: its borrowed-child drain is still pending
    // when B takes its revocation snapshot. B's later timer has not fired.
    vi.advanceTimersByTime(599901);
    const pending = [
      ...(Reflect.get(store, 'aggregateClosures') as Map<Promise<void>, unknown>).keys(),
    ];
    expect(pending).toHaveLength(1);
    await expect(store.revokeAuthenticatedSession(otherKey)).resolves.toBeUndefined();
    expect(b.frame.db.isOpen).toBe(false);
    // B completes independently, before A has even finished disposing.
    expect(a.frame.db.isOpen).toBe(true);
    await expect(pending[0]).rejects.toThrow('unrelated async cleanup failure');
    expect(a.frame.db.isOpen).toBe(false);
    await expect(store.closeExecutions()).rejects.toThrow('disposal failed');
  } finally {
    vi.useRealTimers();
    await store.closeExecutions().catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  }
});

test('RV-I05-1102A-04: failed borrowed-child cleanup evicts the shared parent, not its project', async () => {
  const { root, store } = storeFixture();
  const a = aggregate(store, 'BorrowedFailedOwner');
  try {
    const addition = await store.aggregateAddition(
      a.id,
      a.f.edit.id,
      {
        action: 'call',
        key: a.f.key,
        revision: a.snapshot.revision,
        button: 0,
        draft: { header: { ...a.f.key, TITLE: 'pending' }, rows: [] },
      },
      owner,
    );
    Reflect.set(execution(store, addition.child!), 'selectionRules', {
      close: () => {
        throw Error('borrowed child cleanup failure');
      },
    });
    const result = await store.cancelExecution(a.id, addition.child!.id, owner);
    expect(result.error).toContain('borrowed child cleanup failure');
    expect(a.frame.db.isOpen).toBe(false);
    expect((Reflect.get(store, 'aggregateFrames') as Map<unknown, unknown>).size).toBe(0);
    await expect(
      store.aggregateAddition(
        a.id,
        a.f.edit.id,
        {
          action: 'finish',
          key: a.f.key,
          revision: a.snapshot.revision,
          executionId: addition.child!.id,
        },
        owner,
      ),
    ).rejects.toThrow('読み直して');
    expect(store.applicationAggregate(a.id, a.f.edit.id, a.f.key, owner).revision).toBeTruthy();
    await expect(store.closeExecutions()).rejects.toThrow('disposal failed');
  } finally {
    await store.closeExecutions().catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  }
});

test('RV-I05-1102A-04: many failed owners retain bounded diagnostics and sticky post-expiry shutdown proof', async () => {
  vi.useFakeTimers();
  const { root, store } = storeFixture();
  const a = aggregate(store, 'BoundedFailedOwners');
  const original = AggregateFrame.prototype.close;
  const fail = vi.spyOn(AggregateFrame.prototype, 'close').mockImplementation(function (
    this: AggregateFrame,
  ) {
    original.call(this);
    throw Error('diagnostic '.repeat(1024));
  });
  try {
    for (let i = 0; i < 128; i++) {
      if (i) store.applicationAggregate(a.id, a.f.edit.id, a.f.key, owner);
      expect(() => store.endApplicationSession(a.id, owner)).toThrow('disposal failed');
    }
    const failures = Reflect.get(store, 'disposalFailures') as {
      count: number;
      recent: { owner: string; message: string }[];
    };
    expect(failures.count).toBe(128);
    expect(failures.recent).toHaveLength(32);
    expect(failures.recent.every((sample) => sample.message.length <= 1024)).toBe(true);
    expect(new Set(failures.recent.map((sample) => sample.owner)).size).toBe(32);
    expect((Reflect.get(store, 'aggregateFrames') as Map<unknown, unknown>).size).toBe(0);
    await expect(store.revokeAuthenticatedSession(authKey)).resolves.toBeUndefined();
    await expect(store.closeExecutions()).rejects.toThrow('disposal failed');
    await vi.advanceTimersByTimeAsync(600002);
    await expect(store.closeExecutions()).rejects.toThrow('disposal failed');
    expect(failures.count).toBe(128);
    expect(failures.recent).toHaveLength(32);
  } finally {
    fail.mockRestore();
    vi.useRealTimers();
    await store.closeExecutions().catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test('I05 C9: a live runtime owner fences rebind/unbind before opening another writer', async () => {
  const { root, store } = storeFixture();
  const c = controller(store, 'BindingFence');
  const source = bindSnapshot(store, c.id, root);
  try {
    const state = await c.start();
    const db = executionDb(store, state);
    const target = ensureSubDb(db, join(root, c.id), c.f.document.id, 'SNAPSHOT');
    expect(() => store.bindSubDb(c.id, 'SNAPSHOT', source.path)).toThrow('実行中');
    expect(() => store.unbindSubDb(c.id, 'SNAPSHOT')).toThrow('実行中');
    expect(db.prepare('SELECT * FROM ' + target.table('item')).all()).toEqual([{ id: 1 }]);
    expect(store.executionState(c.id, state.id, owner)).toEqual(state);
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});

test('I05 C9: a separate control-plane store cannot silently reuse a stale attachment; refresh retires it', async () => {
  const { root, store } = storeFixture();
  const a = aggregate(store, 'SeparateControl');
  bindSnapshot(store, a.id, root);
  store.applicationAggregate(a.id, a.f.edit.id, a.f.key, owner);
  const frames = Reflect.get(store, 'aggregateFrames') as Map<string, { frame: AggregateFrame }>;
  const old = [...frames.values()][0]!.frame;
  ensureSubDb(old.db, join(root, a.id), a.f.document.id, 'SNAPSHOT');
  const control = new ProjectStore(root); // Same ownership boundary as tools/subdb.ts.
  try {
    bindSnapshot(control, a.id, root, 2);
    // Another process cannot synchronously dispose this process's handle. Its
    // immutable old snapshot stays safe, but I04 refuses mismatched reuse.
    expect(old.db.isOpen).toBe(true);
    expect(() => ensureSubDb(old.db, join(root, a.id), a.f.document.id, 'SNAPSHOT')).toThrow(
      '管理情報と一致しません',
    );
    store.applicationAggregate(a.id, a.f.edit.id, a.f.key, owner);
    expect(old.db.isOpen).toBe(false);
    const fresh = [...frames.values()][0]!.frame;
    const target = ensureSubDb(fresh.db, join(root, a.id), a.f.document.id, 'SNAPSHOT');
    expect(fresh.db.prepare('SELECT * FROM ' + target.table('item')).all()).toEqual([{ id: 2 }]);
  } finally {
    await store.closeExecutions();
    await control.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});

test('I05 C9: restore publishes a fresh project and closes every validation/snapshot handle', async () => {
  const { root, store } = storeFixture();
  const a = aggregate(store, 'RestoredConnections');
  bindSnapshot(store, a.id, root);
  store.applicationAggregate(a.id, a.f.edit.id, a.f.key, owner);
  const frames = Reflect.get(store, 'aggregateFrames') as Map<string, { frame: AggregateFrame }>;
  const existing = [...frames.values()][0]!.frame;
  ensureSubDb(existing.db, join(root, a.id), a.f.document.id, 'SNAPSHOT');
  const bundle = store.exportBackup(a.id);
  const observed = new Set<DatabaseSync>();
  const original = DatabaseSync.prototype.prepare;
  const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (
    this: DatabaseSync,
    sql,
  ) {
    observed.add(this);
    return original.call(this, sql);
  });
  try {
    const preview = store.previewBackup(Buffer.from(JSON.stringify(bundle)));
    const restored = store.confirmRestore(preview.id);
    expect(restored.id).not.toBe(a.id);
    expect(store.activeApplication(restored.id, 'restored-owner').session.id).toBeTruthy();
    expect(observed.size).toBeGreaterThan(3);
    expect([...observed].every((db) => !db.isOpen)).toBe(true);
    expect(existing.db.isOpen).toBe(true); // Original owner was not replaced.
    spy.mockRestore();
    const next = openDatabase(join(root, restored.id, 'data.sqlite3'));
    try {
      const target = ensureSubDb(next, join(root, restored.id), a.f.document.id, 'SNAPSHOT');
      expect(next.prepare('SELECT * FROM ' + target.table('item')).all()).toEqual([{ id: 1 }]);
    } finally {
      closeDatabase(next);
    }
  } finally {
    spy.mockRestore();
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});

test('I05 C9: rebind/unbind retire stale handles; fresh owners use only the new immutable snapshot', async () => {
  const { root, store } = storeFixture();
  const a = aggregate(store, 'Rebind');
  try {
    const first = bindSnapshot(store, a.id, root);
    expect(a.frame.db.isOpen).toBe(false);
    store.applicationAggregate(a.id, a.f.edit.id, a.f.key, owner);
    const frames = Reflect.get(store, 'aggregateFrames') as Map<string, { frame: AggregateFrame }>;
    const old = [...frames.values()][0]!.frame;
    const target = ensureSubDb(old.db, join(root, a.id), a.f.document.id, 'SNAPSHOT');
    expect(old.db.prepare('SELECT * FROM ' + target.table('item')).all()).toEqual([{ id: 1 }]);
    const second = bindSnapshot(store, a.id, root, 2);
    expect(old.db.isOpen).toBe(false);
    expect(first.binding.sha256).not.toBe(second.binding.sha256);
    // Retention is intentional, not an overwritten live file or leaked SQL handle.
    const firstBytes = readFileSync(first.path);
    const fresh = openDatabase(join(root, a.id, 'data.sqlite3'));
    try {
      const rebound = ensureSubDb(fresh, join(root, a.id), a.f.document.id, 'SNAPSHOT');
      expect(fresh.prepare('SELECT * FROM ' + rebound.table('item')).all()).toEqual([{ id: 2 }]);
    } finally {
      closeDatabase(fresh);
    }
    store.applicationAggregate(a.id, a.f.edit.id, a.f.key, owner);
    const unbound = [...frames.values()][0]!.frame;
    ensureSubDb(unbound.db, join(root, a.id), a.f.document.id, 'SNAPSHOT');
    expect(store.unbindSubDb(a.id, 'SNAPSHOT')).toBe(true);
    expect(unbound.db.isOpen).toBe(false);
    expect(readFileSync(first.path)).toEqual(firstBytes);
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});
