import { expect, test, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import type { ExecutionState } from '@xtea/model';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ProjectStore } from './index';
import { concurrencyRecoveryFixture } from '../../../tests/fixtures/concurrency-recovery';
import nativeOperations from '../../../docs/inventory/driver-operational-outcomes-1113b-reference.json';
import { reportFixture } from '../../../tests/fixtures/report-pdf';

function setup(prefix: string) {
  const f = concurrencyRecoveryFixture(prefix);
  const root = mkdtempSync(join(tmpdir(), 'xtea-concurrency-'));
  const store = new ProjectStore(root);
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const input = { requestId: randomUUID(), definitionRevision: 1, parameters: {} };
  return { f, root, store, id, input };
}

test('interrupted owner keeps commits, rolls back pending writes, rejects foreign/stale replies and restarts explicitly expired', async () => {
  const { f, root, store, id, input } = setup('CheckpointOwner');
  const state = await store.startExecution(id, f.controller.id, input, 'tab-one');
  expect(state.pending?.dialog.kind, state.error).toBe('input');
  expect(state.commits).toBe(1);
  expect(await store.startExecution(id, f.controller.id, input, 'tab-one')).toEqual(state);
  expect(() => store.executionState(id, state.id, 'tab-two')).toThrow('見つかりません');
  expect(() => store.activeApplication(id, 'tab-two')).toThrow('実行・入力待ち');
  expect(() => store.saveApplication(id, 1, f.definition)).toThrow('実行・入力待ち');
  expect(() => store.exportBackup(id)).toThrow('実行・入力待ち');
  expect(() =>
    store.replyExecution(
      id,
      state.id,
      { stepId: randomUUID(), values: {}, cancel: false },
      'tab-one',
    ),
  ).toThrow('終了');
  expect(store.executionState(id, state.id, 'tab-one')).toEqual(state);
  await store.closeExecutions();
  expect(store.executionState(id, state.id, 'tab-one').status).toBe('cancelled');
  const restarted = new ProjectStore(root);
  expect(() => restarted.executionState(id, state.id, 'tab-one')).toThrow('見つかりません');
  expect(restarted.activeApplication(id, 'tab-one').execution).toBeUndefined();
  expect(() => restarted.startExecution(id, f.controller.id, input, 'tab-one')).toThrow('期限切れ');
  expect(
    restarted.applicationList(id, f.child.id, {}, 'tab-one').records.map((r) => r.key.ID),
  ).toEqual(['committed']);
  expect(
    restarted.applicationList(id, f.child.id, {}, 'tab-one').records.map((r) => r.key.ID),
  ).toEqual(nativeOperations.binary.crashRecovery[0]!.recoveredRows.map((r) => r.ID));
  expect(() =>
    restarted.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, values: {}, cancel: false },
      'tab-one',
    ),
  ).toThrow('見つかりません');
});

test('abrupt process death preserves committed data and SQLite rolls back the interrupted owner on restart', async () => {
  const { f, root, id } = setup('CrashOwner');
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', 'tests/fixtures/concurrency-recovery-worker.ts', root, id, f.controller.id],
    { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] },
  );
  let stderr = '';
  child.stderr!.on('data', (data) => {
    stderr += String(data);
  });
  try {
    const state = await new Promise<ExecutionState>((resolve, reject) => {
      child.once('message', (state) => resolve(state as ExecutionState));
      child.once('error', reject);
      child.once('exit', (code) => reject(new Error(`worker exit ${code}: ${stderr}`)));
    });
    expect(state.status, state.error).toBe('waiting');
    const stopped = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    child.kill('SIGKILL');
    await stopped;
    const restarted = new ProjectStore(root);
    expect(() => restarted.executionState(id, state.id, 'crashed-tab')).toThrow('見つかりません');
    expect(
      restarted.applicationList(id, f.child.id, {}, 'crashed-tab').records.map((r) => r.key.ID),
    ).toEqual(['committed']);
    // Common committed-prefix durability only: Native child uses disk Derby/Session.commit;
    // Web request/session/journal/replay retirement and OS kill are different mechanisms.
    expect(
      restarted.applicationList(id, f.child.id, {}, 'crashed-tab').records.map((r) => r.key.ID),
    ).toEqual(nativeOperations.binary.crashRecovery[1]!.recoveredRows.map((r) => r.ID));
    restarted.writeApplicationRecord(
      id,
      f.form.id,
      'create',
      { definitionRevision: 1, values: { ID: 'after-crash', LABEL: 'usable' } },
      'new-tab',
    );
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
  }
});

test('two disconnected editors reject stale update/delete and stale definitions without losing the winning write', () => {
  const { f, store, id } = setup('OptimisticOwner');
  store.writeApplicationRecord(
    id,
    f.form.id,
    'create',
    { definitionRevision: 1, values: { ID: 'one', LABEL: 'initial' } },
    'one',
  );
  const first = store.applicationRecord(id, f.form.id, { ID: 'one' }, 'one');
  const other = store.applicationRecord(id, f.form.id, { ID: 'one' }, 'two');
  const write = {
    definitionRevision: 1,
    key: { ID: 'one' },
    revision: first.revision,
    values: { LABEL: 'winner' },
  };
  store.writeApplicationRecord(id, f.form.id, 'update', write, 'one');
  expect(() =>
    store.writeApplicationRecord(
      id,
      f.form.id,
      'update',
      { ...write, revision: other.revision, values: { LABEL: 'loser' } },
      'two',
    ),
  ).toThrow();
  expect(() =>
    store.writeApplicationRecord(
      id,
      f.form.id,
      'delete',
      { ...write, revision: other.revision },
      'two',
    ),
  ).toThrow();
  expect(
    store.applicationRecord(id, f.form.id, { ID: 'one' }, 'two').values[f.table.id + '.LABEL'],
  ).toBe('winner');
  store.saveApplication(id, 1, f.definition);
  store.applyApplication(id, 2, f.document.id);
  expect(() => store.writeApplicationRecord(id, f.form.id, 'update', write, 'two')).toThrow('変更');
  expect(() =>
    store.startExecution(
      id,
      f.controller.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'two',
    ),
  ).toThrow('変更');
  expect(
    store.applicationRecord(id, f.form.id, { ID: 'one' }, 'two').values[f.table.id + '.LABEL'],
  ).toBe('winner');
});

test('lifetime timeout releases the owner and terminal replay expires on every access path', async () => {
  const { f, store, id, input } = setup('TimedOwner');
  const state = await store.startExecution(id, f.controller.id, input, 'owner');
  // The real timer was installed above; fake only the remaining lifecycle test by advancing Date.
  const cancelled = await store.cancelExecution(id, state.id, 'owner');
  expect(cancelled.status).toBe('cancelled');
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 600002);
  try {
    expect(() => store.executionState(id, state.id, 'owner')).toThrow('有効時間');
    expect(() => store.cancelExecution(id, state.id, 'owner')).toThrow('見つかりません');
  } finally {
    clock.mockRestore();
  }
});

test('five-minute deadline actually cancels a waiting owner and releases the project', async () => {
  const { f, store, id, input } = setup('DeadlineOwner');
  vi.useFakeTimers();
  try {
    const state = await store.startExecution(id, f.controller.id, input, 'owner');
    await vi.advanceTimersByTimeAsync(300001);
    expect(store.executionState(id, state.id, 'owner').status).toBe('cancelled');
    expect(store.activeApplication(id, 'other').execution).toBeUndefined();
    expect(store.applicationList(id, f.child.id, {}, 'other').records.map((r) => r.key.ID)).toEqual(
      ['committed'],
    );
    await vi.advanceTimersByTimeAsync(600002);
    expect(() => store.executionState(id, state.id, 'owner')).toThrow('見つかりません');
    expect(() => store.startExecution(id, f.controller.id, input, 'owner')).toThrow('期限切れ');
  } finally {
    vi.useRealTimers();
    await store.closeExecutions();
  }
});

test('completed replay retains its immutable definition while new starts reject the prior revision', async () => {
  const { f, store, id } = setup('SnapshotOwner');
  f.controller.scripts[0]!.text = "instance.returnMap.put('MARKER','old');";
  store.saveApplication(id, 1, f.definition);
  store.applyApplication(id, 2, f.document.id);
  const input = { requestId: randomUUID(), definitionRevision: 2, parameters: {} };
  const old = await store.startExecution(id, f.controller.id, input, 'owner');
  f.controller.scripts[0]!.text = "throw new Error('new definition');";
  store.saveApplication(id, 2, f.definition);
  store.applyApplication(id, 3, f.document.id);
  expect(await store.startExecution(id, f.controller.id, input, 'owner')).toEqual(old);
  expect(old.result?.MARKER).toBe('old');
  expect(() =>
    store.startExecution(id, f.controller.id, { ...input, requestId: randomUUID() }, 'owner'),
  ).toThrow('変更');
});

test('asynchronous PDF adapter stalls can be cancelled without retaining transactions or publishing late output', async () => {
  const f = reportFixture('OutputCancellation');
  f.report.phrases![1]!.attributes.Value = `&Barcode(${f.table.id}.TITLE;128)`;
  let entered!: () => void;
  const entry = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let signal: AbortSignal | undefined;
  let lateRead!: () => string;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-output-cancel-')), undefined, {
    graphics: (input) => {
      signal = input.signal;
      lateRead = () => input.externalValue(f.table.id + '.TITLE');
      entered();
      return new Promise(() => {});
    },
  });
  const id = store.create({ name: 'Output cancellation' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const started = store.startExecution(
    id,
    f.root.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  await Promise.race([
    entry,
    started.then((state) => {
      throw new Error(JSON.stringify(state));
    }),
  ]);
  const live = store.activeApplication(id, 'owner').execution!;
  const cancelled = await store.cancelExecution(id, live.id, 'owner');
  expect(cancelled.status).toBe('cancelled');
  expect(await started).toEqual(cancelled);
  expect(cancelled.outputs).toBeUndefined();
  expect(signal?.aborted).toBe(true);
  expect(lateRead).toThrow('中止');
  expect(store.activeApplication(id, 'other').execution).toBeUndefined();
});
