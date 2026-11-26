import { afterEach, expect, test, vi } from 'vitest';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID, createHash } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  watch,
  mkdirSync,
  symlinkSync,
} from 'node:fs';
import { join, resolve, relative } from 'node:path';
import { runComparisonReaderProcess } from '../../../tools/o09-comparison';
import { tmpdir } from 'node:os';
import { publishComparison } from '../../../tools/o09-producer-lifecycle';
import { o09ProducerDefinition } from '../../../tests/fixtures/o09-producer';
import reference from '../../../docs/inventory/driver-core-1111a-reference.json';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';
const entries: { store: ProjectStore; path: string }[] = [];
afterEach(async () => {
  for (const entry of entries.splice(0)) {
    await entry.store.closeExecutions();
    rmSync(entry.path, { recursive: true, force: true });
  }
});
function setup(imported: boolean, mode: 'normal' | 'failure' | 'cancel', directory?: string) {
  const model = o09ProducerDefinition(imported, mode),
    path = directory ?? mkdtempSync(join(tmpdir(), 'xtea-o09-producer-')),
    store = new ProjectStore(join(path, 'projects'));
  entries.push({ store, path });
  const id = store.create({ name: 'Producer lifecycle' }).id;
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  const input = join(path, 'definition.json');
  writeFileSync(input, JSON.stringify(model.definition));
  const output = join(path, '.scratch', 'result.json');
  const inputs = () => ({
    definition: createHash('sha256').update(readFileSync(input)).digest('hex'),
  });
  const rows = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return db
        .prepare(
          'SELECT ID FROM ' + q(physicalTable(db, model.document.id, model.table)) + ' ORDER BY ID',
        )
        .all();
    } finally {
      db.close();
    }
  };
  const start = () =>
    store.startExecution(
      id,
      model.root,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
  const read = () =>
    JSON.parse(readFileSync(output, 'utf8')) as {
      status: string;
      passed: boolean;
      runId: string;
      observation?: { rows: unknown };
      changedInputs?: string[];
    };
  return { ...model, path, store, id, input, output, inputs, rows, start, read };
}
test.each([false, true])('O09 producer normal authored/imported %s', async (imported) => {
  const f = setup(imported, 'normal'),
    expected = reference.binary.xf000Transactions.find(
      (c) => c.case === 'commit',
    )!.afterCallerRollback;
  const report = await publishComparison(f.path, f.output, f.inputs, async () => {
    expect(f.read()).toMatchObject({ status: 'running', passed: false });
    const state = await f.start();
    expect(state.status, state.error).toBe('completed');
    const rows = f.rows();
    expect(rows).toEqual(expected);
    return { passed: true, observation: { rows } };
  });
  expect(report).toMatchObject({
    status: 'completed',
    passed: true,
    scope: { integrationEligible: false },
    observation: { rows: expected },
  });
  expect(f.read().observation?.rows).toEqual(expected);
  expect(existsSync(f.output + '.lock')).toBe(false);
});
test.each([false, true])('O09 producer failure authored/imported %s', async (imported) => {
  const f = setup(imported, 'failure');
  mkdirSync(join(f.path, '.scratch'), { recursive: true });
  writeFileSync(f.output, JSON.stringify({ passed: true, status: 'completed', runId: 'old' }));
  const report = await publishComparison(f.path, f.output, f.inputs, async () => {
    const state = await f.start();
    expect(state.status).toBe('failed');
    throw Error(state.error);
  });
  expect(report).toMatchObject({ status: 'failed', passed: false });
  expect(f.read()).toMatchObject({ status: 'failed', passed: false });
  expect(f.read().runId).not.toBe('old');
  expect(f.rows()).toEqual(
    reference.binary.xf000Transactions.find((c) => c.case === 'exception')!.afterCallerRollback,
  );
  expect(existsSync(f.output + '.lock')).toBe(false);
});
test.each([false, true])('O09 producer cancel authored/imported %s', async (imported) => {
  const f = setup(imported, 'cancel'),
    controller = new AbortController();
  let owner = '';
  const report = await publishComparison(
    f.path,
    f.output,
    f.inputs,
    async () => {
      const state = await f.start();
      expect(state.status).toBe('waiting');
      owner = state.id;
      controller.abort();
      await f.store.cancelExecution(f.id, state.id, 'owner');
      return { passed: true, observation: { rows: f.rows() } };
    },
    controller.signal,
  );
  expect(report).toMatchObject({ status: 'cancelled', passed: false });
  expect(f.read().passed).toBe(false);
  expect(f.rows()).toEqual([]);
  expect(f.store.executionState(f.id, owner, 'owner').status).not.toBe('waiting');
  expect(existsSync(f.output + '.lock')).toBe(false);
});
test.each([false, true])('O09 producer conflict authored/imported %s', async (imported) => {
  const f = setup(imported, 'normal');
  const report = await publishComparison(f.path, f.output, f.inputs, async () => {
    const state = await f.start();
    expect(state.status).toBe('completed');
    const next = structuredClone(f.definition);
    next.documents[0]!.name += ' changed';
    f.store.saveApplication(f.id, 1, next);
    writeFileSync(f.input, JSON.stringify(next));
    return { passed: true, observation: { rows: f.rows() } };
  });
  expect(report).toMatchObject({ status: 'stale', passed: false, changedInputs: ['definition'] });
  expect(f.read().passed).toBe(false);
  expect(f.rows()).toEqual(
    reference.binary.xf000Transactions.find((c) => c.case === 'commit')!.afterCallerRollback,
  );
  expect(f.store.application(f.id).revision).toBe(2);
});
test('O09 producer refuses external and symlinked destinations before running definition work', async () => {
  const f = setup(false, 'normal');
  let ran = false;
  const work = async () => {
    ran = true;
    return { passed: true };
  };
  await expect(
    publishComparison(f.path, join(f.path, 'outside.json'), f.inputs, work),
  ).rejects.toThrow('below .scratch');
  const outside = join(f.path, 'outside'),
    link = join(f.path, '.scratch', 'linked');
  mkdirSync(outside);
  mkdirSync(join(f.path, '.scratch'));
  symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
  await expect(
    publishComparison(f.path, join(link, 'result.json'), f.inputs, work),
  ).rejects.toThrow('symlink');
  expect(ran).toBe(false);
  expect(existsSync(join(outside, 'result.json'))).toBe(false);
});

test('O09 producer fixed reader process returns actual definition observations', async () => {
  const f = setup(false, 'normal'),
    controller = new AbortController(),
    ready = join(f.path, 'ready.json');
  const run = await runComparisonReaderProcess(
    resolve('.'),
    ['--import', 'tsx', resolve('tests/fixtures/o09-producer-worker.ts'), 'normal', f.path, ready],
    controller.signal,
  );
  expect(run.status, run.stderr).toBe(0);
  expect(JSON.parse(run.stdout)).toMatchObject({
    state: 'completed',
    rows: reference.binary.xf000Transactions.find((c) => c.case === 'commit')!.afterCallerRollback,
  });
});
test('O09 producer abort drains a real definition-waiting child before releasing SQLite locks', async () => {
  const f = setup(false, 'normal'),
    controller = new AbortController(),
    ready = join(f.path, 'ready.json');
  let readyResolve!: () => void, readyReject!: (error: Error) => void;
  const seen = new Promise<void>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  const watcher = watch(f.path, (_event, name) => {
    if (String(name) === 'ready.json' && existsSync(ready)) readyResolve();
  });
  watcher.on('error', readyReject);
  const work = runComparisonReaderProcess(
    resolve('.'),
    ['--import', 'tsx', resolve('tests/fixtures/o09-producer-worker.ts'), 'cancel', f.path, ready],
    controller.signal,
  );
  try {
    await Promise.race([
      seen,
      work.then((run) => {
        if (!existsSync(ready)) throw Error('Reader exited before readiness: ' + run.stderr);
      }),
    ]);
    const observed = JSON.parse(readFileSync(ready, 'utf8')) as {
      state: string;
      file: string;
      physical: string;
    };
    expect(observed.state).toBe('waiting');
    controller.abort();
    const run = await work;
    expect(run.error?.message).toContain('cancelled');
    const db = openDatabase(observed.file);
    try {
      db.exec('BEGIN IMMEDIATE');
      expect(db.prepare('SELECT ID FROM ' + q(observed.physical)).all()).toEqual([]);
      db.exec('ROLLBACK');
    } finally {
      db.close();
    }
  } finally {
    watcher.close();
    controller.abort();
    await work;
  }
}, 15000);

function processAlive(pid: number) {
  try {
    if (process.platform === 'linux') {
      // An exited descendant can remain in /proc until its new parent reaps it.
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const state = stat[stat.lastIndexOf(')') + 2];
      return state !== 'Z' && state !== 'X';
    }
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ESRCH' || (process.platform === 'linux' && code === 'ENOENT')) return false;
    throw error;
  }
}
for (const mode of ['cancel', 'timeout'] as const)
  test(`O09 real vp Vitest fork tree ${mode} drains active definition and descendant writers`, async () => {
    // vp's argv normalizer does not accept Windows extended-length prefixes.
    // Own a short unique scratch lab; keep CLI report arguments relative.
    const f = setup(false, 'normal', mkdtempSync(resolve('.scratch', 'o09-tree-'))),
      controller = new AbortController();
    let finished: Awaited<ReturnType<typeof runComparisonReaderProcess>> | undefined,
      runnerPid = 0;
    const readerDeadline = 20000;
    const startupLimit = 90000; // same bound the cancel variant already uses
    let expireReader: (() => void) | undefined;
    const realSetTimeout = globalThis.setTimeout;
    // Virtualize only the reader's test deadline, not stop/preflight/drain I/O
    // deadlines. Fire it after the atomic two-writer readiness handshake so
    // cold nested Vitest bootstrap is not what this timeout case measures.
    const deadline =
      mode === 'timeout'
        ? vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, ms, ...args) => {
            if (ms !== readerDeadline) return realSetTimeout(callback, ms, ...args);
            expect(expireReader, 'one reader deadline').toBeUndefined();
            const handle = realSetTimeout(callback, ms, ...args);
            clearTimeout(handle);
            expireReader = () => callback(...args);
            return handle;
          })
        : undefined;
    const readyFile = join(f.path, 'ready.json');
    const ready = async () => {
      // The fixture renames an already complete file after both writers start.
      // Poll the handshake itself rather than relying on a file-watch event.
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(startupLimit)]);
      try {
        while (!existsSync(readyFile)) await delay(25, undefined, { signal });
      } catch (error) {
        throw Error('Active-writer readiness handshake did not arrive', { cause: error });
      }
    };
    const work = publishComparison(
      f.path,
      f.output,
      f.inputs,
      async (signal) => {
        finished = await runComparisonReaderProcess(
          resolve('.'),
          [
            resolve('node_modules/vite-plus/bin/vp'),
            'test',
            'run',
            '--config',
            resolve('tests/fixtures/o09-producer-tree.config.ts'),
            'tests/fixtures/o09-producer-tree.case.ts',
            '--pool=forks',
            '--maxWorkers=1',
            '--reporter=json',
            '--outputFile=' + relative(resolve('.'), join(f.path, 'inner.json')),
          ],
          signal,
          {
            timeoutMs: mode === 'timeout' ? readerDeadline : startupLimit,
            env: { ...process.env, XTEA_O09_READER_LAB: f.path },
            onSpawn: (pid) => {
              runnerPid = pid;
              deadline?.mockRestore();
            },
          },
        );
        if (finished.error) throw finished.error;
        return { passed: finished.status === 0 };
      },
      controller.signal,
    );
    try {
      await Promise.race([
        ready(),
        work.then(() => {
          if (!existsSync(readyFile))
            throw Error(
              'Known runner exited before active-worker readiness: ' +
                finished?.stderr +
                ' ' +
                JSON.stringify(f.read()),
            );
        }),
      ]);
      const observed = JSON.parse(readFileSync(readyFile, 'utf8')) as {
        workerPid: number;
        vitestPid: number;
        descendant: { pid: number; file: string };
        file: string;
        physical: string;
      };
      const pids = [runnerPid, observed.vitestPid, observed.workerPid, observed.descendant.pid];
      expect(new Set(pids).size).toBeGreaterThanOrEqual(3);
      for (const pid of pids) expect(processAlive(pid), 'active PID ' + pid).toBe(true);
      expect(f.read()).toMatchObject({ status: 'running', passed: false });
      expect(existsSync(f.output + '.lock')).toBe(true);
      if (mode === 'cancel') controller.abort();
      else {
        expect(expireReader, 'reader armed its configured deadline').toBeTypeOf('function');
        expireReader!();
      }
      const report = await work;
      expect(report).toMatchObject({
        status: mode === 'cancel' ? 'cancelled' : 'failed',
        passed: false,
      });
      expect(finished?.error?.message).toContain(mode === 'cancel' ? 'cancelled' : 'timeout');
      expect(finished).toMatchObject({ treeStopped: true, directChildReaped: true });
      for (const pid of pids)
        expect(processAlive(pid), 'surviving known runner PID ' + pid).toBe(false);
      for (const [file, table] of [
        [observed.file, observed.physical],
        [observed.descendant.file, 'Pending'],
      ]) {
        const db = openDatabase(file!);
        try {
          db.exec('BEGIN IMMEDIATE');
          expect(db.prepare('SELECT ID FROM ' + q(table!)).all()).toEqual([]);
          db.exec('ROLLBACK');
        } finally {
          db.close();
        }
      }
      expect(f.read().passed).toBe(false);
      expect(existsSync(f.output + '.lock')).toBe(false);
      mkdirSync('.scratch/o09-native', { recursive: true });
      writeFileSync(
        `.scratch/o09-native/rv3-real-tree-${mode}.json`,
        JSON.stringify(
          {
            kind: 'actual-vp-vitest-forks-cleanup-observation-not-gate',
            platform: process.platform,
            mode,
            pids,
            ready: observed,
            runner: finished,
            publication: report,
            allKnownPidsDead: pids.every((pid) => !processAlive(pid)),
            writerLocksReleased: true,
            uncommittedRowsAfterStop: [],
          },
          null,
          2,
        ),
      );
    } finally {
      deadline?.mockRestore();
      controller.abort();
      await work;
    }
  }, 120000);

test('O09 producer output ownership refuses a second publisher without replacing a live false sentinel', async () => {
  const f = setup(false, 'normal');
  let release!: () => void;
  const pending = publishComparison(f.path, f.output, f.inputs, async () => {
    await new Promise<void>((r) => (release = r));
    return { passed: false };
  });
  await expect(
    publishComparison(f.path, f.output, f.inputs, async () => ({ passed: true })),
  ).rejects.toThrow();
  expect(f.read()).toMatchObject({ status: 'running', passed: false });
  release();
  await pending;
  expect(f.read()).toMatchObject({ status: 'completed', passed: false });
});
