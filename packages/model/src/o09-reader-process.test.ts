import { afterEach, expect, test, vi } from 'vitest';
import { ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, watch } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import {
  commandReaderStopMechanism,
  createComparisonReaderProcessRunner,
  systemReaderStopMechanism,
  type ReaderStopMechanism,
  type ReaderProcessResult,
} from '../../../tools/o09-reader-process';
import { publishComparison } from '../../../tools/o09-producer-lifecycle';

const directories: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'o09-stop-failure-'));
  directories.push(root);
  mkdirSync(join(root, '.scratch'));
  const output = join(root, '.scratch', 'report.json');
  return {
    root,
    output,
    read: () => JSON.parse(readFileSync(output, 'utf8')),
    inputs: () => ({ fixture: 'fixed-reader-lifecycle' }),
  };
}
const commandSource =
  "if(process.argv[1]==='check')process.exit(0);if(process.argv[1]==='fail')process.exit(23);if(process.argv[1]==='hang')setInterval(()=>{},1000);";
function command(mode: 'fail' | 'noop' | 'hang') {
  return commandReaderStopMechanism(
    process.execPath,
    ['-e', commandSource, 'check'],
    () => ['-e', commandSource, mode],
    500,
  );
}
async function bounded<T>(work: Promise<T>, milliseconds = 7000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(Error('Regression did not settle within its bound')),
          milliseconds,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}
function terminal(f: ReturnType<typeof fixture>, status = 'failed') {
  expect(f.read()).toMatchObject({ status, passed: false });
  expect(existsSync(f.output + '.lock')).toBe(false);
}
for (const missing of ['SystemRoot', 'executable', 'failed-preflight', 'silent-preflight'] as const)
  test(`O09 reader missing stop mechanism ${missing} refuses spawn and releases publication`, async () => {
    const f = fixture();
    let spawned = false;
    const run = createComparisonReaderProcessRunner(() =>
      missing === 'SystemRoot'
        ? systemReaderStopMechanism('win32', undefined)
        : missing === 'executable'
          ? commandReaderStopMechanism(join(f.root, 'absent.exe'), [], () => [])
          : {
              preflight: () =>
                commandReaderStopMechanism(
                  process.execPath,
                  [
                    '-e',
                    missing === 'failed-preflight'
                      ? 'process.exit(17)'
                      : 'setInterval(()=>{},1000)',
                  ],
                  () => [],
                  500,
                ).preflight(),
              stop: async () => {},
            },
    );
    const report = await bounded(
      publishComparison(f.root, f.output, f.inputs, async (signal) => {
        await run(resolve('.'), ['-e', 'setInterval(()=>{},1000)'], signal, {
          stopTimeoutMs: 1000,
          onSpawn: () => {
            spawned = true;
          },
        });
        return { passed: true };
      }),
    );
    expect(report).toMatchObject({
      status: 'failed',
      passed: false,
      error: expect.stringContaining('Refusing reader start'),
    });
    expect(spawned).toBe(false);
    terminal(f);
    // Ownership is released, not a stale running sentinel/lock left for the next producer.
    await publishComparison(f.root, f.output, f.inputs, async () => ({ passed: false }));
    terminal(f, 'completed');
  });

for (const mode of ['fail', 'cannot-start', 'hang', 'noop', 'silent-survivor'] as const)
  for (const trigger of ['cancel', 'timeout'] as const)
    test(`O09 reader ${mode} stop ${trigger} has bounded explicit failure and releases publication`, async () => {
      const f = fixture(),
        controller = new AbortController(),
        ready = join(f.root, 'ready.json');
      let pid = 0,
        finished: ReaderProcessResult | undefined;
      const ownedChildren: ChildProcess[] = [];
      let readyResolve!: () => void;
      const readySeen = new Promise<void>((resolveReady) => {
        readyResolve = resolveReady;
      });
      const watcher = watch(f.root, (_event, name) => {
        if (String(name) === 'ready.json' && existsSync(ready)) readyResolve();
      });
      // The silent-survivor case models an OS refusing even the last-resort direct kill.
      // Other cases use real Node processes and a real failing/silent fixed stop command.
      const originalKill = ChildProcess.prototype.kill;
      if (mode === 'silent-survivor')
        vi.spyOn(ChildProcess.prototype, 'kill').mockImplementation(function (
          this: ChildProcess,
          ...args: Parameters<ChildProcess['kill']>
        ) {
          if (this.pid === pid) {
            ownedChildren.push(this);
            return false;
          }
          return originalKill.apply(this, args);
        });
      const mechanism = (): ReaderStopMechanism =>
        mode === 'cannot-start'
          ? {
              preflight: () => command('noop').preflight(),
              stop: (target) =>
                commandReaderStopMechanism(join(f.root, 'vanished.exe'), [], () => [
                  String(target),
                ]).stop(target),
            }
          : command(mode === 'silent-survivor' ? 'noop' : mode);
      const run = createComparisonReaderProcessRunner(mechanism);
      const work = publishComparison(
        f.root,
        f.output,
        f.inputs,
        async (signal) => {
          finished = await run(
            resolve('.'),
            [
              '-e',
              "require('node:fs').writeFileSync(process.argv[1],'ready');setInterval(()=>{},1000)",
              ready,
            ],
            signal,
            {
              timeoutMs: trigger === 'timeout' ? 1500 : 5000,
              stopTimeoutMs: 1000,
              drainTimeoutMs: 150,
              fallbackTimeoutMs: 150,
              onSpawn: (value) => {
                pid = value;
              },
            },
          );
          if (finished.error) throw finished.error;
          return { passed: finished.status === 0 };
        },
        controller.signal,
      );
      try {
        await bounded(
          Promise.race([
            readySeen,
            work.then(() => {
              throw Error('Reader stopped before readiness: ' + JSON.stringify(f.read()));
            }),
          ]),
        );
        expect(alive(pid)).toBe(true);
        expect(f.read()).toMatchObject({ status: 'running', passed: false });
        if (trigger === 'cancel') controller.abort();
        const report = await bounded(work);
        expect(report).toMatchObject({
          status: trigger === 'cancel' ? 'cancelled' : 'failed',
          passed: false,
          error: expect.stringContaining('cleanup unconfirmed'),
        });
        expect(finished).toMatchObject({
          treeStopped: false,
          unconfirmedTreePid: pid,
          directChildReaped: mode !== 'silent-survivor',
        });
        expect(finished?.error?.message).toContain(
          mode === 'fail'
            ? 'failed (23)'
            : mode === 'cannot-start'
              ? 'could not start'
              : mode === 'hang'
                ? 'timed out'
                : 'remained alive',
        );
        expect(alive(pid)).toBe(mode === 'silent-survivor');
        terminal(f, trigger === 'cancel' ? 'cancelled' : 'failed');
        await publishComparison(f.root, f.output, f.inputs, async () => ({ passed: false }));
        terminal(f, 'completed');
      } finally {
        watcher.close();
        controller.abort();
        vi.restoreAllMocks();
        // Explicit unconfirmed-survivor failure is not permission to leak a test process.
        if (ownedChildren.length && alive(pid)) {
          const child = ownedChildren[0]!;
          const reaped = new Promise<void>((resolveClose) =>
            child.once('close', () => resolveClose()),
          );
          originalKill.call(child, 'SIGKILL');
          await bounded(reaped);
        } else if (pid && alive(pid)) {
          process.kill(pid, 'SIGKILL');
        }
        await bounded(work);
      }
    }, 15000);

test('O09 reader cancellation during unresponsive preflight is bounded before spawn', async () => {
  const f = fixture(),
    controller = new AbortController();
  let spawned = false;
  const run = createComparisonReaderProcessRunner(() => ({
    preflight: () => {
      controller.abort();
      return new Promise(() => {});
    },
    stop: async () => {},
  }));
  const report = await bounded(
    publishComparison(
      f.root,
      f.output,
      f.inputs,
      async (signal) => {
        await run(resolve('.'), ['-e', 'setInterval(()=>{},1000)'], signal, {
          stopTimeoutMs: 150,
          onSpawn: () => {
            spawned = true;
          },
        });
        return { passed: true };
      },
      controller.signal,
    ),
  );
  expect(report).toMatchObject({
    status: 'cancelled',
    passed: false,
    error: expect.stringContaining('preflight timed out'),
  });
  expect(spawned).toBe(false);
  terminal(f, 'cancelled');
});

test('O09 reader output-limit stop failure is bounded and cannot publish success', async () => {
  const f = fixture();
  let result: ReaderProcessResult | undefined,
    pid = 0;
  const run = createComparisonReaderProcessRunner(() => command('fail'));
  const report = await bounded(
    publishComparison(f.root, f.output, f.inputs, async (signal) => {
      result = await run(
        resolve('.'),
        ['-e', 'process.stdout.write(Buffer.alloc(2**24+1,65));setInterval(()=>{},1000)'],
        signal,
        {
          timeoutMs: 5000,
          stopTimeoutMs: 1000,
          drainTimeoutMs: 150,
          fallbackTimeoutMs: 1000,
          onSpawn: (value) => {
            pid = value;
          },
        },
      );
      if (result.error) throw result.error;
      return { passed: true };
    }),
  );
  expect(report).toMatchObject({
    status: 'failed',
    passed: false,
    error: expect.stringContaining('output limit'),
  });
  expect(result).toMatchObject({
    treeStopped: false,
    directChildReaped: true,
    unconfirmedTreePid: pid,
  });
  expect(Buffer.byteLength(result!.stdout)).toBeLessThanOrEqual(2 ** 24);
  expect(alive(pid)).toBe(false);
  terminal(f);
});

test('O09 reader unresponsive host stop promise is bounded independently of child close', async () => {
  const f = fixture(),
    controller = new AbortController();
  let pid = 0,
    result: ReaderProcessResult | undefined;
  const run = createComparisonReaderProcessRunner(() => ({
    preflight: async () => {},
    stop: () => new Promise(() => {}),
  }));
  const report = await bounded(
    publishComparison(
      f.root,
      f.output,
      f.inputs,
      async (signal) => {
        result = await run(resolve('.'), ['-e', 'setInterval(()=>{},1000)'], signal, {
          stopTimeoutMs: 150,
          drainTimeoutMs: 150,
          fallbackTimeoutMs: 1000,
          onSpawn: (value) => {
            pid = value;
            controller.abort();
          },
        });
        if (result.error) throw result.error;
        return { passed: true };
      },
      controller.signal,
    ),
  );
  expect(report).toMatchObject({
    status: 'cancelled',
    passed: false,
    error: expect.stringContaining('tree-stop deadline exceeded'),
  });
  expect(result).toMatchObject({
    treeStopped: false,
    directChildReaped: true,
    unconfirmedTreePid: pid,
  });
  expect(alive(pid)).toBe(false);
  terminal(f, 'cancelled');
});
