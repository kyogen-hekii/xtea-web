import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import type { ExecutionReply, ExecutionState, ScriptParameters } from '@xtea/model';
import { o09R30Outcomes, type R30Outcome } from '../../../tests/fixtures/o09-r30-outcomes';
import { ProjectStore } from './index';
import { ScriptExecution } from './application-execution';
import { newRuntimeSession } from './application-session';
import { activeApplication, physicalTable, quoteIdentifier as q } from './application-store';
import { openDatabase } from './sqlite';

const pending = new Set<() => Promise<void>>();
afterEach(async () => {
  for (const dispose of pending) {
    pending.delete(dispose);
    await dispose();
  }
});

const exactLong = { $xteaLong: '9007199254740993' };
const callerResult = (code: string) => ({
  RETURN_CODE: code,
  MODE: 'EDIT',
  ZERO: 0,
  EMPTY: '',
  NULL_VALUE: null,
  EXACT_LONG: exactLong,
  HELD_VALUE: 3,
  SESSION_EDIT: 'visible',
  CALLER_RESUMED: true,
});
const baselineRecords = [
  { ID: 'A', LABEL: 'before', UPDCOUNTER: 0 },
  { ID: 'B', LABEL: 'unrelated', UPDCOUNTER: 0 },
];
const baselineEvents = [{ ID: 5, LABEL: 'unrelated event', UPDCOUNTER: 0 }];
const checkpoint = { ID: 10, LABEL: 'caller checkpoint', UPDCOUNTER: 0 };
const callerPending = { ID: 20, LABEL: 'caller pending', UPDCOUNTER: 0 };
const childRead = { ID: 30, LABEL: 'child read', UPDCOUNTER: 0 };
const childUpdate = { ID: 40, LABEL: 'child update', UPDCOUNTER: 0 };
const callerResumed = { ID: 50, LABEL: 'caller resumed', UPDCOUNTER: 0 };

function setup(imported: boolean, outcome: R30Outcome, extras: ScriptParameters = {}) {
  const f = o09R30Outcomes(imported);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-o09-r30-')));
  let execution: ScriptExecution | undefined;
  let db: ReturnType<typeof openDatabase> | undefined;
  let finished = 0;
  let started = false;
  const frameEvents: string[] = [];
  pending.add(async () => {
    try {
      if (execution && started) await execution.cancel('R30 test cleanup');
      else db?.close();
      await store.closeExecutions();
    } finally {
      rmSync(store.root, { recursive: true, force: true });
    }
  });
  const id = store.create({ name: 'R30 dedicated outcome audit' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  for (const { ID, LABEL } of baselineRecords)
    store.writeApplicationRecord(id, f.form.id, 'create', {
      definitionRevision: 1,
      values: { ID, LABEL },
    });
  const path = join(store.root, id, 'data.sqlite3');
  db = openDatabase(path);
  const live = activeApplication(db);
  expect(live.revision).toBe(1);
  expect(live.document.functions.map((fn) => fn.id).sort()).toEqual(
    [f.root.id, f.echo.id, f.fail.id, f.form.id].sort(),
  );
  const records = q(physicalTable(db, live.document.id, f.records.id));
  const events = q(physicalTable(db, live.document.id, f.events.id));
  db.prepare(`INSERT INTO ${events} (ID,LABEL,UPDCOUNTER) VALUES (5,'unrelated event',0)`).run();
  const snapshot = (connection?: ReturnType<typeof openDatabase>) => {
    const reader = connection ?? openDatabase(path);
    try {
      return {
        records: reader.prepare(`SELECT * FROM ${records} ORDER BY ID`).all(),
        events: reader.prepare(`SELECT * FROM ${events} ORDER BY ID`).all(),
        history: reader.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: reader
          .prepare('SELECT * FROM xtea_app_versions ORDER BY table_id, record_key')
          .all(),
      };
    } finally {
      if (!connection) reader.close();
    }
  };
  const baseline = snapshot();
  expect(baseline.records).toEqual(baselineRecords);
  expect(baseline.events).toEqual(baselineEvents);
  const session = newRuntimeSession(db, live.document, live.revision);
  execution = new ScriptExecution(
    db,
    live.document,
    session,
    f.root.id,
    {
      ID: 'A',
      INSTANCE_MODE: 'EDIT',
      REMOVED: 'remove me',
      EXACT_LONG: exactLong,
      AUDIT_CASE: outcome,
      ...extras,
    },
    () => {},
    () => {
      finished++;
    },
    undefined,
    undefined,
    undefined,
    false,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      enter: ({ functionId, depth }) => frameEvents.push(`enter:${depth}:${functionId}`),
      leave: ({ functionId, depth }) => frameEvents.push(`leave:${depth}:${functionId}`),
    },
  );
  const run = execution;
  const connection = db;
  const input = (state: ExecutionState, reply: Partial<ExecutionReply>): ExecutionReply => ({
    stepId: state.pending!.stepId,
    cancel: false,
    values: {},
    ...reply,
  });
  const assertReaped = async (done: ExecutionState, childId = f.form.id) => {
    expect(done.pending).toBeUndefined();
    expect(run.authorizationFrames()).toEqual([]);
    expect(frameEvents.filter((event) => event.endsWith(':' + childId))).toEqual([
      `enter:1:${childId}`,
      `leave:1:${childId}`,
    ]);
    expect(frameEvents.at(-1)).toBe(`leave:0:${f.root.id}`);
    expect(finished).toBe(1);
    expect(() => connection.prepare('SELECT 1')).toThrow('not open');
    expect(await run.nextState()).toEqual(done);
    const nextWriter = openDatabase(path);
    try {
      nextWriter.exec('BEGIN IMMEDIATE; ROLLBACK');
    } finally {
      nextWriter.close();
    }
  };
  const start = () => {
    started = true;
    return run.start();
  };
  return {
    ...f,
    store,
    id,
    input,
    snapshot,
    inside: () => snapshot(connection),
    baseline,
    start,
    run,
    assertReaped,
  };
}

function record(state: ExecutionState) {
  expect(state.status, state.error).toBe('waiting');
  const dialog = state.pending?.dialog;
  if (dialog?.kind !== 'record') throw Error('R30 actual child record offer missing');
  return dialog;
}

type Fixture = ReturnType<typeof setup>;
type Snapshot = ReturnType<Fixture['snapshot']>;

/** Audit rows after the baseline in insertion (rowid) order: owner, operation and key, independent of ID order. */
function trail(f: Fixture, s: Snapshot) {
  return s.history.slice(f.baseline.history.length).map((row) => {
    const h = row as unknown as { function_id: string; operation: string; after_json: string };
    const after = JSON.parse(h.after_json) as { rows?: { ID: string }[]; key?: { ID: string } };
    return `${h.function_id}:${h.operation}:${after.rows?.[0]?.ID ?? after.key?.ID}`;
  });
}

function versionTokens(s: Snapshot) {
  return Object.fromEntries(
    s.versions.map((row) => {
      const v = row as unknown as { table_id: string; record_key: string; token: string };
      return [`${v.table_id}:${v.record_key}`, v.token];
    }),
  );
}

const inserted = (owner: string, id: number) => `${owner}:operator-insert:${id}`;
const eventVersion = (f: Fixture, id: number) => `${f.events.id}:["${id}"]`;

function expectHeld(f: ReturnType<typeof setup>, state: ExecutionState, label = 'before') {
  const offer = record(state);
  expect(offer.mode).toBe('EDIT');
  expect(offer.message).toBe('Open the audit record');
  expect(offer.values[`${f.records.id}.LABEL`]).toBe(label);
  expect(f.run.authorizationFrames().map(({ functionId }) => functionId)).toEqual([
    f.root.id,
    f.form.id,
  ]);
}

test.each([false, true])('O09 R30 normal authored/imported %s', async (imported) => {
  const f = setup(imported, 'normal');
  const [root, child] = [f.root.id, f.form.id];
  const waiting = await f.start();
  expectHeld(f, waiting);
  expect(f.inside().events).toEqual([...baselineEvents, checkpoint, callerPending, childRead]);
  // RV-O09-1111A-16: the caller's pending write precedes the child's read in execution order.
  expect(trail(f, f.inside())).toEqual([
    inserted(root, 10),
    inserted(root, 20),
    inserted(child, 30),
  ]);
  expect(f.snapshot().events).toEqual([...baselineEvents, checkpoint]);
  const reply = f.input(waiting, {
    action: 'save',
    values: { [`${f.records.id}.LABEL`]: 'accepted' },
  });
  const done = await f.run.reply(reply);
  expect(done.status, done.error).toBe('completed');
  expect(done.result).toEqual(callerResult('20'));
  expect(await f.run.reply(reply)).toEqual(done);
  const after = f.snapshot();
  expect(after.records).toEqual([
    { ID: 'A', LABEL: 'accepted', UPDCOUNTER: 1 },
    baselineRecords[1],
  ]);
  expect(after.events).toEqual([
    ...baselineEvents,
    checkpoint,
    callerPending,
    childRead,
    childUpdate,
    callerResumed,
  ]);
  expect(after.history.slice(0, f.baseline.history.length)).toEqual(f.baseline.history);
  expect(trail(f, after)).toEqual([
    inserted(root, 10),
    inserted(root, 20),
    inserted(child, 30),
    `${child}:update:A`,
    inserted(child, 40),
    inserted(root, 50),
  ]);
  const base = versionTokens(f.baseline);
  const tokens = versionTokens(after);
  expect(tokens).toEqual({
    ...base,
    [`${f.records.id}:["A"]`]: expect.any(String),
    ...Object.fromEntries(
      [10, 20, 30, 40, 50].map((id) => [eventVersion(f, id), expect.any(String)]),
    ),
  });
  expect(tokens[`${f.records.id}:["A"]`]).not.toBe(base[`${f.records.id}:["A"]`]);
  expect(done.commits).toBe(3);
  await f.assertReaped(done);
});

test.each([false, true])('O09 R30 failure authored/imported %s', async (imported) => {
  for (const FAULT of ['map-key', 'throw']) {
    const f = setup(imported, 'failure', { FAULT });
    const waiting = await f.start();
    expect(waiting.pending?.dialog).toMatchObject({ kind: 'option', options: ['Continue'] });
    expect(f.run.authorizationFrames().map(({ functionId }) => functionId)).toEqual([
      f.root.id,
      f.fail.id,
    ]);
    expect(f.inside().events).toEqual([
      ...baselineEvents,
      checkpoint,
      callerPending,
      { ID: 30, LABEL: 'invalid child pending', UPDCOUNTER: 0 },
    ]);
    const committed = f.snapshot();
    expect(committed.events).toEqual([...baselineEvents, checkpoint]);
    const done = await f.run.reply(f.input(waiting, { choice: 0 }));
    // XF000.java:349-357,471-497,579-627 and the W03 nested-*-script-error captures: an ordinary child exception ends that child with Map99 across callFunction, the caller continues, and its own later throw stamps the same Map99; a malformed return Map stays terminal.
    if (FAULT === 'map-key') {
      expect(done.status, done.error).toBe('failed');
      expect(done.result).toBeUndefined();
      expect([done.error, ...done.logs].join('\n')).toContain(
        'Map key cannot be serialized: runtime arguments/returns require string keys',
      );
    } else {
      expect(done.status, done.error).toBe('completed');
      expect(done.result).toMatchObject({ RETURN_CODE: '99' });
      expect(done.logs.join('\n')).toContain('R30 exception after child write');
      expect(done.logs.join('\n')).toContain('Child failure crossed the call boundary');
    }
    expect(done.commits).toBe(1);
    const after = f.snapshot();
    expect(after.records).toEqual(baselineRecords);
    expect(after.events).toEqual([...baselineEvents, checkpoint]);
    expect(after).toEqual(committed);
    expect(after.history.slice(0, f.baseline.history.length)).toEqual(f.baseline.history);
    expect(after.history).toHaveLength(f.baseline.history.length + 1);
    expect(trail(f, after)).toEqual([inserted(f.root.id, 10)]);
    expect(versionTokens(after)).toEqual({
      ...versionTokens(f.baseline),
      [eventVersion(f, 10)]: expect.any(String),
    });
    await f.assertReaped(done, f.fail.id);
  }
});

test.each([false, true])('O09 R30 cancel authored/imported %s', async (imported) => {
  const f = setup(imported, 'cancel');
  const [root, child] = [f.root.id, f.form.id];
  const waiting = await f.start();
  expectHeld(f, waiting);
  const inside = f.inside();
  expect(inside.events).toEqual([...baselineEvents, checkpoint, callerPending, childRead]);
  expect(trail(f, inside)).toEqual([inserted(root, 10), inserted(root, 20), inserted(child, 30)]);
  const reply = f.input(waiting, { cancel: true });
  const done = await f.run.reply(reply);
  expect(done.status, done.error).toBe('completed');
  expect(done.result).toEqual(callerResult('21'));
  expect(await f.run.reply(reply)).toEqual(done);
  const after = f.snapshot();
  expect(after.records).toEqual(baselineRecords);
  expect(after.events).toEqual([
    ...baselineEvents,
    checkpoint,
    callerPending,
    childRead,
    callerResumed,
  ]);
  // FIX-1118c/48: closing the nested read does not roll back its SQL. The
  // resumed caller commits the existing audit/versions, without replaying the read.
  expect(after.history.slice(0, f.baseline.history.length)).toEqual(f.baseline.history);
  expect(after.history.slice(0, inside.history.length)).toEqual(inside.history);
  expect(trail(f, after)).toEqual([
    inserted(root, 10),
    inserted(root, 20),
    inserted(child, 30),
    inserted(root, 50),
  ]);
  expect(versionTokens(inside)).toEqual({
    ...versionTokens(f.baseline),
    ...Object.fromEntries([10, 20, 30].map((id) => [eventVersion(f, id), expect.any(String)])),
  });
  expect(versionTokens(after)).toEqual({
    ...versionTokens(inside),
    [eventVersion(f, 50)]: expect.any(String),
  });
  expect(done.commits).toBe(2);
  await f.assertReaped(done);
});

test.each([false, true])('O09 R30 conflict authored/imported %s', async (imported) => {
  const f = setup(imported, 'conflict');
  const key = { ID: 'A' };
  const old = f.store.applicationRecord(f.id, f.form.id, key);
  const writer = new ProjectStore(f.store.root);
  // The actual ScriptExecution owns BEGIN IMMEDIATE while waiting. Commit the
  // competing writer between the first reader's token and its stale request.
  try {
    const competingRead = writer.applicationRecord(f.id, f.form.id, key);
    expect(competingRead.revision).toBe(old.revision);
    writer.writeApplicationRecord(f.id, f.form.id, 'update', {
      definitionRevision: 1,
      key,
      revision: competingRead.revision,
      values: { LABEL: 'winner' },
    });
  } finally {
    await writer.closeExecutions();
  }
  const winner = f.snapshot();
  expect(winner.records).toEqual([{ ID: 'A', LABEL: 'winner', UPDCOUNTER: 1 }, baselineRecords[1]]);
  expect(winner.events).toEqual(baselineEvents);
  expect(winner.history).toHaveLength(f.baseline.history.length + 1);
  expect(() =>
    f.store.writeApplicationRecord(f.id, f.form.id, 'update', {
      definitionRevision: 1,
      key,
      revision: old.revision,
      values: { LABEL: 'stale writer' },
    }),
  ).toThrow(
    expect.objectContaining({
      status: 409,
      message: expect.stringContaining('別の画面でデータが変更'),
    }),
  );
  expect(f.snapshot()).toEqual(winner);
  const waiting = await f.start();
  expectHeld(f, waiting, 'winner');
  const field = `${f.records.id}.LABEL`;
  const check = f.input(waiting, { action: 'check', values: { [field]: 'retained draft' } });
  const checked = await f.run.reply(check);
  expect(record(checked).values[field]).toBe('retained draft');
  expect(checked.pending?.stepId).not.toBe(waiting.pending?.stepId);
  const stale = f.input(waiting, { action: 'save', values: { [field]: 'stale reply' } });
  expect(() => f.run.reply(stale)).toThrow('同じ入力ID');
  expect(f.run.snapshot()).toEqual(checked);
  expect(await f.run.reply(check)).toEqual(checked);
  const done = await f.run.reply(f.input(checked, { cancel: true }));
  expect(done.status, done.error).toBe('completed');
  expect(done.result).toEqual(callerResult('21'));
  expect(done.commits).toBe(0);
  expect(f.snapshot()).toEqual(winner);
  await f.assertReaped(done);
});
