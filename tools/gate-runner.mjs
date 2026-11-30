import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, realpathSync } from 'node:fs';
import { basename, delimiter, dirname, resolve } from 'node:path';

// Deliberately do not spread/enumerate the caller's environment (which may contain secrets).
// Unknown variables cannot affect unit execution. These are the supported execution settings.
export const UNIT_SETTINGS = ['TZ', 'LANG', 'LC_ALL', 'XTEA_TEST_WORKERS', 'XTEA_SCRIPT_BUDGET_MS'];
const OS_SETTINGS = [
  'PATH',
  'SystemRoot',
  'ComSpec',
  'PATHEXT',
  'TEMP',
  'TMP',
  'TMPDIR',
  'HOME',
  'USERPROFILE',
  'LOCALAPPDATA',
  'APPDATA',
  'NUMBER_OF_PROCESSORS',
  'WINDIR',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'ProgramW6432',
];
export function childEnvironment(source = process.env, extra = {}) {
  const env = {};
  for (const key of [...OS_SETTINGS, ...UNIT_SETTINGS])
    if (source[key] !== undefined) env[key] = source[key];
  env.PATH = dirname(process.execPath) + delimiter + (env.PATH ?? '');
  // npm recognizes cmd.exe by a backslash path; forward-slash ComSpec is treated as a POSIX shell.
  if (process.platform === 'win32' && env.ComSpec) env.ComSpec = resolve(env.ComSpec);
  return { ...env, CI: '1', FORCE_COLOR: '0', ...extra };
}

// This opt-in is passed only to browser invocations, never units or other verification children.
export function browserDataEnvironment(source = process.env) {
  return source.XTEA_E2E_DATA_DIR === undefined
    ? {}
    : { XTEA_E2E_DATA_DIR: source.XTEA_E2E_DATA_DIR };
}

export function resolveNpmCli(execPath = process.execPath, npmExecPath = process.env.npm_execpath) {
  const candidates = [
    ...(npmExecPath && basename(npmExecPath) === 'npm-cli.js' ? [npmExecPath] : []),
    resolve(dirname(execPath), 'node_modules/npm/bin/npm-cli.js'),
    resolve(dirname(execPath), '../lib/node_modules/npm/bin/npm-cli.js'),
    resolve(dirname(execPath), '../share/nodejs/npm/bin/npm-cli.js'),
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new Error('Cannot locate npm CLI; invoke the gate with npm run gate.');
  return realpathSync.native(found);
}

// Auxiliary services retain their existing configuration/authentication context. This context is
// neither enumerated nor fingerprinted; only verification children use the constrained environment.
export function captureServiceCommand(command, args, { cwd, timeoutMs = 180_000 } = {}) {
  return new Promise((done) => {
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stdout += chunk));
    child.on('error', (error) => (stdout += String(error)));
    child.on('close', (code) => {
      clearTimeout(timer);
      done({ code, stdout });
    });
  });
}

export function summarize(name, text) {
  // eslint-disable-next-line no-control-regex -- strip terminal color sequences from test counts
  const plain = text.replace(/\x1b\[[0-9;]*m/g, '');
  if (name === 'unit') return plain.match(/Tests\s+([^\n]+)/)?.[1]?.trim() ?? '';
  if (name === 'e2e')
    return [...plain.matchAll(/(\d+) (passed|failed|flaky|skipped)/g)].map((m) => m[0]).join(', ');
  return '';
}

// No shell: callers launch JS tooling through process.execPath. Start errors are verdicts too.
export async function runCommand({
  name,
  command,
  args = [],
  cwd,
  env,
  log,
  logPath,
  job,
  signal,
}) {
  if (signal && !job) throw Error('Cancellation requires an owned process tree');
  signal?.throwIfAborted();
  const started = Date.now();
  const file = createWriteStream(logPath, { flags: 'wx' });
  let stdout = '';
  let tail = '';
  let startError;
  log?.write(`\n===== ${name}: ${[command, ...args].join(' ')}\n`);
  const collect = (chunk) => {
    file.write(chunk);
    log?.write(chunk);
    tail = (tail + chunk.toString()).slice(-30_000);
  };
  const code = await new Promise((done) => {
    try {
      const child = spawn(job?.command ?? command, job?.args ?? args, {
        cwd,
        env,
        stdio: [job ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        ...(job ? { windowsHide: true } : {}),
      });
      const cancel = () => child.stdin.end();
      if (job) {
        child.stdin.on('error', (error) => {
          startError ??= error.message;
          collect(String(error));
        });
        child.stdin.write(job.input);
        signal?.addEventListener('abort', cancel, { once: true });
      }
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
        collect(chunk);
      });
      child.stderr.on('data', collect);
      child.on('error', (error) => {
        startError = error.message;
        collect(String(error));
      });
      child.on('close', (exit) => {
        signal?.removeEventListener('abort', cancel);
        done(exit);
      });
    } catch (error) {
      startError = error.message;
      collect(String(error));
      done(null);
    }
  });
  await new Promise((done) => file.end(done));
  const summary = summarize(name, tail);
  const result = {
    name,
    command: [command, ...args].join(' '),
    exit: code,
    ok: code === 0 && !startError && !signal?.aborted,
    seconds: Math.round((Date.now() - started) / 1000),
    summary,
    log: logPath,
    ...(signal?.aborted ? { error: String(signal.reason?.message ?? signal.reason) } : {}),
    ...(startError ? { error: startError } : {}),
  };
  if (name === 'unit') {
    const counts = {};
    for (const match of summary.matchAll(/(\d+) (passed|failed|skipped|todo)/g))
      counts[match[2]] = Number(match[1]);
    const noTests = /No test files found/.test(tail);
    result.counts = noTests ? { passed: 0 } : counts;
    result.complete = result.ok && (Object.keys(counts).length > 0 || noTests);
    result.noTests = noTests;
    if (noTests) result.summary = '0 affected tests (no tests selected)';
  }
  Object.defineProperty(result, 'stdout', { value: stdout });
  return result;
}

// The production plan is also exercised with real offline subprocesses, not mocked verdicts.
// A docs diff runs units only when a unit test reads one of the changed documents.
export function gateStages(tier, tasks, { docsUnits = false } = {}) {
  const names =
    tier === 'docs'
      ? ['runtime', 'check', ...(docsUnits ? ['unit'] : [])]
      : tier === 'focused'
        ? ['runtime', 'tooling', 'check', 'build', 'preflight', 'e2e', 'unit']
        : ['runtime', 'tooling', 'check', 'build', 'preflight', 'unit', 'e2e'];
  return names.map((name) => ({ name, run: tasks[name] }));
}

// Shared by the real gate and offline subprocess regressions. Every planned stage is accounted for.
export async function executeStages(stages, { overlap } = {}) {
  const results = [];
  let failure;
  for (let index = 0; index < stages.length; index++) {
    const stage = stages[index];
    if (
      overlap &&
      !failure &&
      index === stages.length - 2 &&
      stage.name === 'unit' &&
      stages[index + 1].name === 'e2e'
    ) {
      try {
        const pair = await overlap();
        if (
          !Array.isArray(pair) ||
          pair.length !== 2 ||
          !pair.every(
            (step, i) => step?.name === stages[index + i].name && typeof step.ok === 'boolean',
          )
        )
          throw Error('Overlap must account for both unit and e2e stages');
        results.push(...pair);
      } catch (error) {
        results.push(
          ...stages.slice(index).map(({ name }) => ({ name, ok: false, error: error.message })),
        );
      }
      break;
    }
    if (failure) {
      results.push({ name: stage.name, ok: false, skipped: `${failure} failed` });
      continue;
    }
    let result;
    try {
      result = await stage.run();
    } catch (error) {
      result = { name: stage.name, ok: false, error: error.message };
    }
    results.push(result);
    if (!result.ok) failure = stage.name;
  }
  return results;
}

export const PREFLIGHT_SPECS = ['tests/e2e/workspace.spec.ts', 'tests/e2e/header-detail.spec.ts'];
export function validatePreflight(result) {
  if (!result.ok) return result;
  try {
    const report = JSON.parse(result.stdout);
    const tests = [];
    const walk = (suite) => {
      for (const spec of suite.specs ?? []) tests.push(...spec.tests);
      for (const child of suite.suites ?? []) walk(child);
    };
    for (const suite of report.suites ?? []) walk(suite);
    if (
      report.errors?.length ||
      tests.length !== 2 ||
      report.stats?.expected !== 2 ||
      report.stats?.unexpected !== 0 ||
      report.stats?.flaky !== 0 ||
      report.stats?.skipped !== 0 ||
      tests.some(
        (test) =>
          test.expectedStatus !== 'passed' ||
          test.status !== 'expected' ||
          test.results?.length !== 1 ||
          test.results[0].status !== 'passed',
      )
    )
      throw new Error('preflight must execute exactly two passing tests, without skips or retries');
    return { ...result, summary: '2 passed (no retries/skips)', counts: { passed: 2 } };
  } catch (error) {
    return { ...result, ok: false, error: `Invalid browser preflight: ${error.message}` };
  }
}
