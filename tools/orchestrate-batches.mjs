#!/usr/bin/env node
// Run the xtea-orchestrator skill for several batches, each in a fresh pi session, so the coordinator's
// context and cost stay at one batch's size. Sessions are saved; open one later with `pi --session <id>`.
// Stops after --batches, or before the next batch when .orchestration/STOP exists, main is dirty, or the
// last batch exited non-zero, left its run plan unfinished, or integrated nothing.
// Usage, from main:
//   node tools/orchestrate-batches.mjs --batches 10            (skill defaults: four gpt-6-sol high workers)
//   node tools/orchestrate-batches.mjs --batches 2 -- workers=2  (override skill run settings)
//   (--model sets the coordinator, default openai-codex/gpt-6-astra:medium)
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, createWriteStream, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const argv = process.argv.slice(2);
const sep = argv.indexOf('--');
const own = sep < 0 ? argv : argv.slice(0, sep);
const skillArgs = sep < 0 ? [] : argv.slice(sep + 1);
const opt = (name, fallback) =>
  own.includes(`--${name}`) ? own[own.indexOf(`--${name}`) + 1] : fallback;
const batches = Number(opt('batches', '10'));
const model = opt('model', 'openai-codex/gpt-6-astra:medium');

const main = resolve(import.meta.dirname, '..');
const git = (...a) => execFileSync('git', a, { cwd: main, encoding: 'utf8' }).trim();
const orchestration = resolve(main, '../../worktrees/xtea-web/.orchestration');
const stopFile = join(orchestration, 'STOP');
const runPlan = join(orchestration, 'run-plan.json');
const logDir = join(orchestration, 'loop');
mkdirSync(logDir, { recursive: true });
const runId = new Date().toISOString().replace(/[:.]/g, '-');
const summaryPath = join(logDir, `${runId}.jsonl`);
const plan = () => (existsSync(runPlan) ? JSON.parse(readFileSync(runPlan, 'utf8')) : {});

// Keep Windows from idle-sleeping while batches run, without touching power settings (they revert on
// their own). A helper holds ES_CONTINUOUS|ES_SYSTEM_REQUIRED and exits when this process does.
// Closing the lid or pressing the power button still sleeps the machine.
function keepAwake() {
  if (process.platform !== 'win32') return;
  const script = [
    `Add-Type -Namespace XteaPower -Name Api -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);'`,
    // 2147483649 = ES_CONTINUOUS|ES_SYSTEM_REQUIRED; a 0x80000001 literal is a negative Int32 in PowerShell 5.1.
    '[XteaPower.Api]::SetThreadExecutionState([uint32]2147483649) | Out-Null',
    `while (Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue) { Start-Sleep 30 }`,
  ].join('; ');
  const helper = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64'),
    ],
    { stdio: 'ignore', windowsHide: true },
  );
  helper.unref(); // the helper must not keep this process alive after the last batch
  process.on('exit', () => helper.kill());
  return helper;
}

function stopReason() {
  if (existsSync(stopFile)) return `STOP file present (${stopFile})`;
  if (git('status', '--porcelain', '--untracked-files=no')) return 'main has uncommitted changes';
  if (plan().state === 'active') return 'run-plan.json is still active from an unfinished batch';
  return null;
}

function runBatch(n) {
  const message = [
    '/skill:xtea-orchestrator',
    'unattended=true',
    `batch=${n}/${batches}`,
    ...skillArgs,
  ].join(' ');
  const log = createWriteStream(join(logDir, `${runId}-batch${n}.log`));
  log.write(`$ pi --model ${model} -p "${message}"\n`);
  return new Promise((done) => {
    const child = spawn(
      'pi',
      ['--model', model, '--name', `xtea batch ${n}/${batches}`, '-p', message],
      {
        cwd: main,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (chunk) => {
        log.write(chunk);
        process.stdout.write(chunk);
      });
    process.once('SIGINT', () => child.kill());
    child.on('close', (code) => {
      log.end();
      done(code);
    });
  });
}

console.log(
  `xtea batches: up to ${batches}, coordinator ${model}, skill args: ${skillArgs.join(' ') || '(defaults)'}`,
);
console.log(`stop gracefully after the current batch: create ${stopFile}`);
const awake = keepAwake();
if (awake) console.log(`keeping the PC awake while batches run (helper PID ${awake.pid})`);
for (let n = 1; n <= batches; n++) {
  const blocked = stopReason();
  if (blocked) {
    console.log(`stopping before batch ${n}: ${blocked}`);
    break;
  }
  const before = git('rev-parse', 'HEAD');
  const started = new Date();
  console.log(`\n=== batch ${n}/${batches} started ${started.toLocaleString()}`);
  const exit = await runBatch(n);
  const after = git('rev-parse', 'HEAD');
  const finished = plan();
  const record = {
    batch: n,
    startedAt: started.toISOString(),
    minutes: Math.round((Date.now() - started) / 60000),
    exit,
    planState: finished.state ?? null,
    planBatch: finished.batch ?? finished.control_id ?? null,
    mainBefore: before.slice(0, 7),
    mainAfter: after.slice(0, 7),
    commits: Number(git('rev-list', '--count', `${before}..${after}`)),
  };
  appendFileSync(summaryPath, JSON.stringify(record) + '\n');
  console.log(`=== batch ${n} done: ${JSON.stringify(record)}`);
  if (exit !== 0) {
    console.log('stopping: the batch exited non-zero');
    break;
  }
  if (record.planState !== 'completed') {
    console.log('stopping: the batch did not mark its run plan completed');
    break;
  }
  if (before === after) {
    console.log('stopping: the batch integrated nothing (all parked?); needs a human decision');
    break;
  }
}
console.log(`summary: ${summaryPath}`);
