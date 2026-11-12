import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { isAbsolute, join } from 'node:path';

export type ReaderProcessOptions = {
  timeoutMs?: number;
  stopTimeoutMs?: number;
  drainTimeoutMs?: number;
  fallbackTimeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  onSpawn?: (pid: number) => void;
};
export type ReaderStopMechanism = {
  preflight: () => Promise<void>;
  stop: (pid: number) => Promise<void>;
};
export type ReaderProcessResult = {
  status: number | null;
  error?: Error;
  stdout: string;
  stderr: string;
  pid?: number;
  treeStopped: boolean;
  directChildReaped: boolean;
  unconfirmedTreePid?: number;
};
const message = (value: unknown) => (value instanceof Error ? value.message : String(value));
function bounded<T>(work: Promise<T>, milliseconds: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error(label)), milliseconds);
    // Attach both handlers even after the deadline: late failure is not unhandled.
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** Fixed executable, no shell/PATH resolution. Both start errors and silence settle
 * without relying on close (which inherited pipes or a failed kill can withhold). */
async function stopCommand(command: string, args: string[], timeoutMs: number) {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let settled = false,
      output = '';
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        try {
          child.kill('SIGKILL');
        } catch {
          /* Failure is already explicit. */
        }
        child.stdout.destroy();
        child.stderr.destroy();
        child.unref();
        reject(error);
      } else resolve();
    };
    const timer = setTimeout(
      () => finish(Error('Reader stop command timed out; command PID ' + child.pid)),
      timeoutMs,
    );
    const collect = (chunk: Buffer) => {
      if (output.length < 65536) output += chunk.toString().slice(0, 65536 - output.length);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('error', (error) =>
      finish(Error('Reader stop command could not start: ' + error.message)),
    );
    child.on('close', (code) =>
      finish(
        code === 0 ? undefined : Error('Reader stop command failed (' + code + '): ' + output),
      ),
    );
  });
}

/** Shared command implementation also admits fixed fixture executables in unit tests. */
export function commandReaderStopMechanism(
  command: string,
  checkArgs: string[],
  stopArgs: (pid: number) => string[],
  timeoutMs = 10000,
): ReaderStopMechanism {
  return {
    async preflight() {
      if (!isAbsolute(command)) throw Error('Reader stop executable must be absolute');
      accessSync(command, constants.X_OK);
      await stopCommand(command, checkArgs, timeoutMs);
    },
    stop: (pid) => stopCommand(command, stopArgs(pid), timeoutMs),
  };
}
export function systemReaderStopMechanism(
  platform: NodeJS.Platform,
  systemRoot: string | undefined,
): ReaderStopMechanism {
  if (platform === 'win32') {
    if (!systemRoot || !isAbsolute(systemRoot))
      throw Error('Cannot qualify Windows process-tree terminator');
    return commandReaderStopMechanism(
      join(systemRoot, 'System32', 'taskkill.exe'),
      ['/?'],
      (pid) => ['/PID', String(pid), '/T', '/F'],
    );
  }
  return {
    async preflight() {
      process.kill(process.pid, 0);
    },
    async stop(pid) {
      // Detached group contains vp, Vitest and its fork workers.
      try {
        process.kill(-pid, 'SIGKILL');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    },
  };
}

/** Host dependency injection, not a CLI/environment bypass. Every mechanism must
 * qualify before spawn. Unknown tree cleanup ALWAYS means failed evidence. */
export function createComparisonReaderProcessRunner(qualify: () => ReaderStopMechanism) {
  return async function runReader(
    root: string,
    args: string[],
    signal: AbortSignal,
    options: ReaderProcessOptions = {},
  ): Promise<ReaderProcessResult> {
    const timeoutMs = options.timeoutMs ?? 600000,
      stopTimeoutMs = options.stopTimeoutMs ?? 10000,
      drainTimeoutMs = options.drainTimeoutMs ?? 5000,
      fallbackTimeoutMs = options.fallbackTimeoutMs ?? 1000;
    for (const value of [timeoutMs, stopTimeoutMs, drainTimeoutMs, fallbackTimeoutMs])
      if (!Number.isFinite(value) || value <= 0) throw Error('Invalid reader timeout');
    if (signal.aborted) throw Error('Comparison reader cancelled before start');
    let mechanism: ReaderStopMechanism;
    try {
      mechanism = qualify();
      await bounded(
        Promise.resolve().then(() => mechanism.preflight()),
        stopTimeoutMs,
        'Reader stop preflight timed out',
      );
    } catch (error) {
      throw Error('Refusing reader start: ' + message(error), { cause: error });
    }
    if (signal.aborted) throw Error('Comparison reader cancelled before start');
    return new Promise<ReaderProcessResult>((resolveResult) => {
      const child = spawn(process.execPath, args, {
        cwd: root,
        windowsHide: true,
        detached: process.platform !== 'win32',
        env: options.env ?? process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let error: Error | undefined,
        stopping = false,
        settled = false,
        closed = false,
        status: number | null = null,
        treeStopped = false,
        bytes = 0;
      const stdout: Buffer[] = [],
        stderr: Buffer[] = [];
      let closedResolve!: () => void;
      const reaped = new Promise<void>((resolve) => {
        closedResolve = resolve;
      });
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        // Failed cleanup must not keep the publisher/CLI alive through handles.
        // This is NOT certification that an unconfirmed tree has been killed.
        child.stdout.destroy();
        child.stderr.destroy();
        if (!closed) child.unref();
        resolveResult({
          status,
          error,
          stdout: Buffer.concat(stdout).toString('utf8'),
          stderr: Buffer.concat(stderr).toString('utf8'),
          pid: child.pid,
          treeStopped,
          directChildReaped: closed,
          unconfirmedTreePid: stopping && !treeStopped ? child.pid : undefined,
        });
      };
      const stop = async (reason: Error) => {
        if (stopping || settled) return;
        stopping = true;
        error ??= reason;
        try {
          if (child.pid)
            await bounded(
              Promise.resolve().then(() => mechanism.stop(child.pid!)),
              stopTimeoutMs,
              'Reader tree-stop deadline exceeded',
            );
          await bounded(
            reaped,
            drainTimeoutMs,
            'Reader remained alive or pipes did not drain after tree stop',
          );
          treeStopped = true;
        } catch (cause) {
          // Last-resort direct kill is best effort ONLY; never a successful tree stop.
          try {
            child.kill('SIGKILL');
          } catch {
            /* PID/tree uncertainty is retained below. */
          }
          try {
            await bounded(reaped, fallbackTimeoutMs, 'Direct child could not be reaped');
          } catch {
            /* Settle failure even if OS refuses all termination. */
          }
          error = new AggregateError(
            [error, cause],
            reason.message +
              '; reader tree cleanup unconfirmed (PID ' +
              child.pid +
              ', direct child reaped=' +
              closed +
              '): ' +
              message(cause),
          );
        } finally {
          finish();
        }
      };
      const abort = () => {
        void stop(Error('Comparison reader cancelled'));
      };
      const timer = setTimeout(() => {
        void stop(Error('Comparison reader timeout'));
      }, timeoutMs);
      child.once('spawn', () => {
        try {
          if (child.pid) options.onSpawn?.(child.pid);
        } catch (cause) {
          void stop(Error('Reader observer failed: ' + message(cause)));
        }
        if (signal.aborted) abort();
      });
      signal.addEventListener('abort', abort, { once: true });
      child.on('error', (value) => {
        error ??= value;
        void stop(value);
      });
      const collect = (target: Buffer[], chunk: Buffer) => {
        if (bytes + chunk.length > 2 ** 24) {
          void stop(Error('Comparison reader output limit'));
          return;
        }
        bytes += chunk.length;
        target.push(chunk);
      };
      child.stdout.on('data', (chunk: Buffer) => collect(stdout, chunk));
      child.stderr.on('data', (chunk: Buffer) => collect(stderr, chunk));
      child.on('close', (code) => {
        status = code;
        closed = true;
        closedResolve();
        if (!stopping) finish();
      });
    });
  };
}
export const runComparisonReaderProcess = createComparisonReaderProcessRunner(() =>
  systemReaderStopMechanism(process.platform, process.env.SystemRoot),
);
