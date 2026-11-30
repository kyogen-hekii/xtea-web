#!/usr/bin/env node
// Integration gate. The tier follows the diff against --base (default main):
//   docs  - only docs/** or *.md changed: check, plus the unit tests that read a changed document.
//   quick - default: check, build, browser preflight, affected units (or exact-input reuse), related E2E.
//   full  - --full: every unit test and every E2E spec. Required on the integration tip before main.
// Affected units = Vitest's import-graph selection from the changed files and from the modules whose
// path literals name a changed file or its directory (gate-file-readers.mjs).
// Quick E2E = changed specs + specs importing changed fixtures + --spec args, plus the specs an LLM
// selector judges affected by the product diff (XTEA_GATE_SELECTOR_MODELS, first model that answers).
// Infrastructure changes, an "all" answer, or no selector answer run every spec.
// Writes .scratch/gate/<sha>.json (verdict) and .log; exit 0 only when every step passes on a clean tree.
import {
  createBrowserPlan,
  exactSpecArguments,
  executeBrowserPhases,
  validateBrowserPhase,
} from './gate-browser-phases.mjs';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  createWriteStream,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { createSlots } from './gate-slots.mjs';
import { executeOverlap, OVERLAP, overlapConfiguration, windowsJob } from './gate-overlap.mjs';
import { join, relative, resolve } from 'node:path';
import { assertGateRuntime } from './gate-runtime.mjs';

import {
  browserDataEnvironment,
  childEnvironment,
  captureServiceCommand,
  executeStages,
  gateStages,
  PREFLIGHT_SPECS,
  runCommand,
  resolveNpmCli,
  validatePreflight,
} from './gate-runner.mjs';
import { findUnitEvidence, saveUnitEvidence, unitFingerprint } from './gate-unit-cache.mjs';
import { fileReaders as findFileReaders, unitArguments } from './gate-file-readers.mjs';
import {
  broadE2EReason,
  exactSpecFilter,
  focusedPlan,
  focusedSelection,
  gateOutputName,
  gateScope,
  validateFocusedBrowser,
} from './gate-focused.mjs';
const runtime = {
  node: process.version,
  sqlite: process.versions.sqlite,
  execPath: process.execPath,
};

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const values = (name) =>
  argv.flatMap((a, i) => (a === `--${name}` && argv[i + 1] ? [argv[i + 1]] : []));
const git = (...a) =>
  execFileSync('git', a, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }).trim();
// The checkout being gated is the one the command runs in, so --dry-run also works on old commits.
const root = realpathSync.native(
  execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim(),
);

const sha = git('rev-parse', 'HEAD');
const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
const dirty = git('status', '--porcelain', '--untracked-files=no') !== '';
const baseRef = values('base')[0] ?? 'main';
const base = git('merge-base', baseRef, 'HEAD');
const changed = git('diff', '--name-only', base, 'HEAD').split('\n').filter(Boolean);
const isDocs = (f) => f.startsWith('docs/') || f.endsWith('.md');

const SPEC_DIR = 'tests/e2e';
const specs = readdirSync(resolve(root, SPEC_DIR))
  .filter((f) => f.endsWith('.spec.ts'))
  .map((f) => `${SPEC_DIR}/${f}`);
const focus = focusedPlan(argv, specs);
const tier = flag('full')
  ? 'full'
  : focus.enabled
    ? 'focused'
    : changed.every(isDocs)
      ? 'docs'
      : 'quick';
let overlap = false;
let overlapError;
try {
  overlap = overlapConfiguration(argv);
} catch (error) {
  overlapError = error;
}
const fileReaders =
  tier === 'full'
    ? []
    : findFileReaders({
        tracked: git('ls-files', '-z').split('\0').filter(Boolean),
        changed,
        read: (path) => {
          try {
            return readFileSync(resolve(root, path), 'utf8');
          } catch {
            return ''; // A missing tracked file makes the tree dirty; the verdict already fails.
          }
        },
      });
const SELECTORS = (
  process.env.XTEA_GATE_SELECTOR_MODELS ?? 'openai-codex/gpt-6-luna,openrouter/typesafe/jev-router'
)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const outDir = resolve(root, '.scratch/gate');
mkdirSync(outDir, { recursive: true });
const out = resolve(outDir, gateOutputName(sha, focus.enabled));
const runOut = `${out}.${randomUUID()}`;
const vpCli = resolve(root, 'node_modules/vite-plus/bin/vp');
const playwrightCli = resolve(root, 'node_modules/@playwright/test/cli.js');

// All heavy stages share one machine-wide slot, including the overlap pair.
const mainRoot = resolve(
  git('worktree', 'list', '--porcelain')
    .split('\n')[0]
    .replace(/^worktree /, ''),
);
// Outside task/integration checkouts: task cleanup must not remove the executed source evidence.
const unitEvidenceDir = resolve(mainRoot, '../../worktrees/xtea-web/.orchestration/gate-unit');
const { withSlot } = createSlots({
  dir: join(mainRoot, '.scratch', 'gate-slots'),
  slots: 1,
  reclaimStale: false,
  owner: { root },
});
let activeOverlap;
let interrupted = false;
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    if (!activeOverlap) process.exit(130);
    interrupted = true;
    activeOverlap.abort(Error(`Overlap interrupted by ${signal}`));
  });

function capture(cmd, args, timeoutMs) {
  return captureServiceCommand(cmd, args, { cwd: root, timeoutMs });
}

function parseJson(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

function catalog() {
  return specs
    .map((spec) => {
      const text = readFileSync(resolve(root, spec), 'utf8');
      const titles = [...text.matchAll(/^\s*test(?:\.\w+)?\(\s*(['"`])(.+?)\1/gm)].map((m) => m[2]);
      return [spec, ...titles.map((t) => '  - ' + t)].join('\n');
    })
    .join('\n');
}

async function askSelector() {
  const diff = git(
    'diff',
    '--unified=2',
    base,
    'HEAD',
    '--',
    'apps',
    'packages',
    ':(exclude)*.test.ts',
    ':(exclude)*.test.tsx',
  );
  const prompt = [
    'Choose which Playwright E2E spec files must run to catch regressions from a code change in a web app',
    '(React UI in apps/web, Hono server in apps/server, shared packages in packages/*).',
    'Include every spec whose screens, API routes, or storage/runtime paths could be affected, directly or',
    'through shared modules. When unsure, include the spec. Only if the change affects code that every screen',
    'depends on, answer {"all": true, "reason": "<the shared module and why every screen uses it>"}.',
    'Answer with JSON only: {"all": false, "specs": ["tests/e2e/x.spec.ts"], "reason": "<one sentence>"}',
    '',
    '## Spec catalog (file and test titles)',
    catalog(),
    '',
    '## Changed files',
    changed.join('\n'),
    '',
    '## Product diff',
    diff.length > 60_000 ? diff.slice(0, 60_000) + '\n[truncated]' : diff,
  ].join('\n');
  writeFileSync(out + '.select-prompt.txt', prompt);
  const failures = [];
  for (const model of SELECTORS) {
    const started = Date.now();
    const res = await capture(
      'pi',
      [
        '-p',
        '--no-session',
        '--no-tools',
        '--no-extensions',
        '--no-skills',
        '--no-prompt-templates',
        '--no-themes',
        '--no-context-files',
        // The default coding-assistant prompt makes some routed models emit tool calls.
        '--system-prompt',
        'You select E2E tests. You have no tools. Reply with one JSON object only.',
        '--model',
        model,
        '@' + out + '.select-prompt.txt',
        'Follow the attached instructions.',
      ],
      180_000,
    );
    const json = parseJson(res.stdout);
    const seconds = Math.round((Date.now() - started) / 1000);
    // A bare {"all": true} is a non-answer (seen from the router); try the next model instead.
    const valid = json && (json.all === true ? Boolean(json.reason) : Array.isArray(json.specs));
    if (res.code === 0 && valid) {
      const answered = json.specs ?? [];
      return {
        model,
        seconds,
        all: json.all === true,
        specs: answered.filter((s) => specs.includes(s)),
        unknown: answered.filter((s) => !specs.includes(s)),
        reason: String(json.reason ?? ''),
        failures,
      };
    }
    failures.push({ model, seconds, exit: res.code, output: res.stdout.slice(-300) });
  }
  return { error: 'no selector answered', failures };
}

async function selectE2E() {
  if (tier === 'focused') return focusedSelection(focus);
  const broadReason = broadE2EReason(tier, changed);
  if (broadReason) return { all: true, reason: broadReason };
  const picked = {};
  const add = (spec, why) => {
    if (specs.includes(spec)) picked[spec] ??= why;
  };
  for (const f of changed) if (f.startsWith(SPEC_DIR + '/')) add(f, 'changed spec');
  const fixtures = changed
    .filter((f) => f.startsWith('tests/fixtures/'))
    .map((f) => f.replace(/^tests\//, '../').replace(/\.tsx?$/, ''));
  for (const spec of specs) {
    const text = readFileSync(resolve(root, spec), 'utf8');
    if (fixtures.some((fx) => text.includes(`'${fx}'`))) add(spec, 'imports changed fixture');
  }
  for (const s of values('spec')) add(s.replaceAll('\\', '/'), '--spec');
  const productChanged = changed.some(
    (f) => /^(apps|packages)\//.test(f) && !/\.test\.tsx?$/.test(f),
  );
  if (!productChanged || flag('no-llm')) return { all: false, picked, selector: null };
  const selector = await askSelector();
  if (selector.error || selector.all)
    return {
      all: true,
      reason: selector.error ?? 'selector: ' + selector.reason,
      picked,
      selector,
    };
  for (const s of selector.specs) add(s, 'selector');
  return { all: false, picked, selector };
}

const freePort = () =>
  new Promise((ok, fail) => {
    const s = createServer();
    s.once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

async function run(name, args, extra = {}, validate = (result) => result, signal) {
  const budget = name === 'unit' ? OVERLAP.unitBytes : OVERLAP.browserBytes;
  const result = validate(
    await runCommand({
      name,
      command: process.execPath,
      args,
      cwd: root,
      env: childEnvironment(process.env, extra),
      log,
      logPath: `${runOut}.${name}.log`,
      ...(signal ? { signal, job: windowsJob(process.execPath, args, budget) } : {}),
    }),
  );
  result.log = relative(root, result.log).replaceAll('\\', '/');
  console.log(`${result.ok ? 'PASS' : 'FAIL'} ${name} (${result.seconds}s) ${result.summary}`);
  return result;
}

async function unitStep(signal) {
  const request = signal
    ? { eligible: false, reason: 'experimental overlap does not publish reusable unit evidence' }
    : unitFingerprint({ root, base });
  if (tier !== 'full') {
    const hit = findUnitEvidence(root, request, unitEvidenceDir, tier);
    if (hit) {
      console.log(`REUSE unit from ${hit.provenance.sha.slice(0, 12)}: ${hit.summary}`);
      return hit;
    }
  }
  const selection = unitArguments({ full: tier === 'full', changed, readers: fileReaders });
  const result = await run(
    'unit',
    [vpCli, 'test', ...selection],
    {
      ...(process.env.XTEA_NATIVE_SAMPLE === undefined
        ? {}
        : { XTEA_NATIVE_SAMPLE: process.env.XTEA_NATIVE_SAMPLE }),
      ...(signal ? { XTEA_TEST_WORKERS: String(OVERLAP.unitWorkers) } : {}),
    },
    undefined,
    signal,
  );
  result.reused = false;
  result.cache = {
    eligible: request.eligible,
    reason: request.reason,
    fingerprint: request.fingerprint,
  };
  // Recheck after execution: concurrent input/dependency/tree changes cannot mint reusable evidence.
  const after = request.eligible ? unitFingerprint({ root, base }) : request;
  if (
    after.eligible &&
    after.fingerprint === request.fingerprint &&
    JSON.stringify(after.coverage) === JSON.stringify(request.coverage)
  ) {
    result.evidence = saveUnitEvidence({
      root,
      sha,
      request,
      coverage: tier === 'full' ? { kind: 'full' } : request.coverage,
      result,
      dir: unitEvidenceDir,
    });
  } else if (request.eligible) result.cache.reason = 'inputs changed during unit execution';
  return result;
}

async function browserStep(chosen, signal, waitForUnit) {
  const started = Date.now();
  let plan;
  const inventory = await run(
    'e2e-inventory',
    [
      playwrightCli,
      'test',
      ...(chosen.length ? exactSpecArguments(chosen) : []),
      '--list',
      '--forbid-only',
      '--reporter=json',
    ],
    browserDataEnvironment(),
    (result) => {
      if (!result.ok) return result;
      try {
        plan = createBrowserPlan(
          JSON.parse(result.stdout),
          { root },
          signal ? OVERLAP.browserWorkers : undefined,
        );
        return { ...result, summary: String(plan.expected.length) + ' selected cases' };
      } catch (error) {
        return { ...result, ok: false, error: 'Invalid browser inventory: ' + error.message };
      }
    },
    signal,
  );
  if (!inventory.ok)
    return {
      name: 'e2e',
      ok: false,
      complete: false,
      inventory,
      phases: [],
      seconds: Math.round((Date.now() - started) / 1000),
    };

  const planPath = runOut + '.e2e-plan.json';
  writeFileSync(planPath, JSON.stringify(plan, null, 2) + '\n');
  const phases = await executeBrowserPhases(plan, async (phase) => {
    if (phase.name === 'exclusive' && waitForUnit) await waitForUnit();
    signal?.throwIfAborted();
    const name = 'e2e-' + phase.name;
    const reportPath = runOut + '.' + name + '.json';
    const result = await run(
      name,
      [
        playwrightCli,
        'test',
        ...exactSpecArguments(phase.specs),
        '--workers=' + phase.workers,
        '--max-failures=1',
        '--retries=0',
        '--forbid-only',
        '--reporter=list,json',
        '--output',
        runOut + '.' + name + '-artifacts',
      ],
      { ...(await browserEnv()), PLAYWRIGHT_JSON_OUTPUT_FILE: reportPath },
      (commandResult) => {
        let report;
        try {
          report = JSON.parse(readFileSync(reportPath, 'utf8'));
        } catch (error) {
          return {
            ...commandResult,
            ok: false,
            complete: false,
            error: 'Missing/invalid browser report: ' + error.message,
          };
        }
        return validateBrowserPhase(commandResult, report, phase, { root });
      },
      signal,
    );
    return {
      ...result,
      phase: phase.name,
      workers: phase.workers,
      specs: phase.specs,
      report: relative(root, reportPath).replaceAll('\\', '/'),
    };
  });
  const passed = phases.reduce((count, phase) => count + (phase.counts?.passed ?? 0), 0);
  const ok =
    phases.length === plan.phases.length &&
    phases.every((phase) => phase.ok && phase.complete) &&
    passed === plan.expected.length;
  const result = {
    name: 'e2e',
    ok,
    complete: ok,
    reused: false,
    seconds: Math.round((Date.now() - started) / 1000),
    summary: String(passed) + ' passed across sequential parallel/exclusive phases',
    counts: { passed },
    expected: plan.expected.length,
    inventory,
    plan: relative(root, planPath).replaceAll('\\', '/'),
    phases,
    log: relative(root, runOut + '.log').replaceAll('\\', '/'),
  };
  console.log((ok ? 'PASS' : 'FAIL') + ' e2e (' + result.seconds + 's) ' + result.summary);
  return result;
}

console.log(`gate ${tier} ${sha.slice(0, 12)} vs ${baseRef} (${changed.length} changed files)`);
console.log(`runtime ${runtime.node}, SQLite ${runtime.sqlite}, ${runtime.execPath}`);
if (tier !== 'full') console.log(`unit file readers: ${fileReaders.join(', ') || 'none'}`);
if (flag('dry-run')) {
  // Show the tier and E2E selection without running anything or writing a verdict.
  if (focus.error || overlapError) {
    console.error(focus.error ?? overlapError.message);
    process.exit(1);
  }
  console.log(JSON.stringify(tier === 'docs' ? null : await selectE2E(), null, 2));
  process.exit(0);
}
const log = createWriteStream(runOut + '.log', { flags: 'wx' });
let e2e = null;
const browserEnv = async () => ({
  ...browserDataEnvironment(),
  XTEA_E2E_PORT: String(await freePort()),
  XTEA_BROWSER_CHANNEL: process.env.XTEA_BROWSER_CHANNEL ?? 'msedge',
});
const tasks = {
  runtime: async () => {
    assertGateRuntime();
    if (focus.error) throw new Error(focus.error);
    if (overlapError) throw overlapError;
    return { name: 'runtime', ok: true, ...runtime };
  },
  tooling: () =>
    run('tooling', [
      '--test',
      ...readdirSync(resolve(root, 'tools'))
        .filter((file) => /^gate.*\.test\.mjs$/.test(file))
        .map((file) => `tools/${file}`),
    ]),
  check: () => run('check', [resolveNpmCli(), 'run', 'check']),
  build: () => run('build', [resolveNpmCli(), 'run', 'build']),
  preflight: () =>
    withSlot('preflight', async () =>
      run(
        'preflight',
        [
          playwrightCli,
          'test',
          ...PREFLIGHT_SPECS,
          '--grep',
          '@gate-preflight',
          '--max-failures=1',
          '--retries=0',
          '--forbid-only',
          '--reporter=json',
          '--output',
          `${runOut}.preflight-artifacts`,
        ],
        await browserEnv(),
        validatePreflight,
      ),
    ),
  unit: () => withSlot('unit', unitStep),
  e2e: async () => {
    e2e = await selectE2E();
    const chosen = e2e.all ? [] : Object.keys(e2e.picked);
    if (!e2e.all && chosen.length === 0)
      return { name: 'e2e', ok: true, skipped: 'no related spec' };
    if (tier !== 'focused') return withSlot('e2e', () => browserStep(chosen));
    return withSlot('e2e', async () =>
      run(
        'e2e',
        [
          playwrightCli,
          'test',
          ...(tier === 'focused' ? chosen.map(exactSpecFilter) : chosen),
          ...(tier === 'focused' && focus.grep ? ['--grep', focus.grep] : []),
          '--max-failures=1',
          '--retries=0',
          '--forbid-only',
          ...(tier === 'focused' ? ['--reporter=json'] : []),
          '--output',
          `${runOut}.e2e-artifacts`,
        ],
        await browserEnv(),
        tier === 'focused'
          ? (result) => validateFocusedBrowser(result, { root, specs: chosen })
          : (result) => result,
      ),
    );
  },
};
const stages = gateStages(tier, tasks, { docsUnits: fileReaders.length > 0 });
async function overlapSteps() {
  const controller = new AbortController();
  activeOverlap = controller;
  try {
    const group = await withSlot(
      'unit+e2e',
      async () => ({
        steps: await executeOverlap({
          unit: unitStep,
          e2e: async (signal, waitForUnit) => {
            e2e = await selectE2E(); // --full: unchanged all-browser selection.
            return browserStep([], signal, waitForUnit);
          },
          signal: controller.signal,
          inspect: true,
          log: (line) => {
            console.log(line);
            log.write(line + '\n');
          },
        }),
      }),
      { signal: controller.signal },
    );
    return group.steps.map((step) => ({ ...step, slotWaitSeconds: group.slotWaitSeconds }));
  } finally {
    activeOverlap = undefined;
  }
}
const steps = await executeStages(stages, { overlap: overlap ? overlapSteps : undefined });
await new Promise((done) => log.end(done));
copyFileSync(runOut + '.log', out + '.log');

const finalDirty =
  dirty ||
  git('status', '--porcelain', '--untracked-files=no') !== '' ||
  git('rev-parse', 'HEAD') !== sha;
const ok = !interrupted && !finalDirty && steps.every((s) => s.ok);
const verdict = {
  ok,
  tier,
  scope: gateScope(tier, ok),
  sha,
  branch,
  base: { ref: baseRef, sha: base },
  dirty: finalDirty,
  runtime,
  changed,
  ...(tier === 'full' ? {} : { fileReaders }),
  e2e,
  finishedAt: new Date().toISOString(),
  steps,
  log: relative(root, runOut + '.log').replaceAll('\\', '/'),
};
writeFileSync(out + '.json', JSON.stringify(verdict, null, 2) + '\n');
console.log(
  `${ok ? 'GATE PASS' : 'GATE FAIL'} ${tier} ${sha.slice(0, 12)}${finalDirty ? ' (dirty tree: not valid evidence)' : ''} -> ${relative(root, out + '.json')}`,
);
process.exit(interrupted ? 130 : ok ? 0 : 1);
