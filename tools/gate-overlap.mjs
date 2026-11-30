import { availableParallelism, freemem, totalmem } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const GiB = 1024 ** 3;
const supervisor = fileURLToPath(new URL('./gate-overlap.ps1', import.meta.url));
export const OVERLAP = Object.freeze({
  unitWorkers: 3,
  browserWorkers: 3,
  unitBytes: 8 * GiB,
  browserBytes: 10 * GiB,
  minLogicalCpus: 12,
  minRam: 24 * GiB,
  minAvailable: 12 * GiB,
  reserve: 4 * GiB,
});

export function overlapConfiguration(
  argv,
  { platform = process.platform, env = process.env } = {},
) {
  if (!argv.includes('--overlap')) return false;
  if (!argv.includes('--full') || argv.includes('--focused'))
    throw Error('--overlap requires --full and is not available for focused verification');
  if (platform !== 'win32') throw Error('--overlap is experimental and supported only on Windows');
  if (env.XTEA_E2E_DATA_DIR !== undefined)
    throw Error('--overlap requires fresh, separate browser data roots (unset XTEA_E2E_DATA_DIR)');
  if (env.XTEA_TEST_WORKERS !== undefined && env.XTEA_TEST_WORKERS !== String(OVERLAP.unitWorkers))
    throw Error('--overlap requires XTEA_TEST_WORKERS unset or set to 3');
  return true;
}

export function overlapAdmission({ cpus, ram, free }) {
  if (cpus < OVERLAP.minLogicalCpus || ram < OVERLAP.minRam)
    throw Error('--overlap requires at least 12 available logical CPUs and 24 GiB RAM');
  if (free < OVERLAP.minAvailable)
    throw Error('--overlap requires at least 12 GiB available RAM at admission');
}

// Windows CRT argument quoting. Pass the full line by stdin, not through a second shell/argv.
function quoteWindows(s) {
  return '"' + s.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, '$&$&') + '"';
}
export function windowsJob(command, args, bytes, { systemRoot = process.env.SystemRoot } = {}) {
  if (!systemRoot || !/^[a-z]:[\\/]/i.test(systemRoot)) throw Error('Missing Windows SystemRoot');
  return {
    command: join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'RemoteSigned',
      '-File',
      supervisor,
    ],
    input: `${bytes}\n${Buffer.from([command, ...args].map(quoteWindows).join(' '), 'utf8').toString('base64')}\n`,
  };
}

const message = (error) => String(error?.message ?? error);
function failure(name, error) {
  return { name, ok: false, complete: false, error: message(error) };
}

/** Inside one heavy slot. Cancel on first failure, wait for both trees to drain,
 * keep two results in canonical order, and never commit a partially passed pair. */
export async function executeOverlap({ unit, e2e, signal, inspect = false, log = () => {} }) {
  const controller = new AbortController();
  const abort = (error) => controller.abort(error);
  const interrupted = () => abort(signal.reason);
  if (signal?.aborted) interrupted();
  signal?.addEventListener('abort', interrupted, { once: true });
  let watchdog;
  let budgetError;
  let minimumFree;
  let started;
  const completedUnit = Promise.withResolvers();
  const waitForUnit = async () => {
    await completedUnit.promise;
    controller.signal.throwIfAborted();
  };
  try {
    if (inspect) {
      const admission = { cpus: availableParallelism(), ram: totalmem(), free: freemem() };
      overlapAdmission(admission);
      minimumFree = admission.free;
      started = performance.now();
      log(`OVERLAP budget ${JSON.stringify({ ...OVERLAP, admission })}`);
      watchdog = setInterval(() => {
        const free = freemem();
        minimumFree = Math.min(minimumFree, free);
        if (free >= OVERLAP.reserve || budgetError) return;
        budgetError = Error(`Overlap host memory fell below 4 GiB available (${free} bytes)`);
        abort(budgetError);
      }, 1000);
    }
    const stages = await Promise.all(
      Object.entries({ unit, e2e }).map(async ([name, run]) => {
        let result;
        try {
          controller.signal.throwIfAborted();
          result = await run(controller.signal, name === 'e2e' ? waitForUnit : undefined);
          if (!result.ok || result.complete !== true || result.reused || result.noTests) {
            result = { ...result, ok: false, complete: false };
            abort(Error(`${name} failed or returned incomplete overlap evidence`));
          } else if (controller.signal.aborted)
            result = { ...result, ...failure(name, controller.signal.reason) };
        } catch (error) {
          result = failure(name, error);
          abort(Error(`${name} failed: ${message(error)}`));
        } finally {
          if (name === 'unit') completedUnit.resolve();
        }
        return result;
      }),
    );
    if (budgetError || signal?.aborted)
      return stages.map((stage) => ({
        ...stage,
        ...failure(stage.name, budgetError ?? signal.reason),
      }));
    return stages;
  } catch (error) {
    return ['unit', 'e2e'].map((name) => failure(name, error));
  } finally {
    clearInterval(watchdog);
    signal?.removeEventListener('abort', interrupted);
    if (started !== undefined)
      log(
        `OVERLAP result ${JSON.stringify({ wallSeconds: (performance.now() - started) / 1000, minimumFreeBytes: minimumFree })}`,
      );
  }
}
