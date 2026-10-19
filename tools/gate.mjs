#!/usr/bin/env node
// Integration gate. The tier follows the diff against --base (default main):
//   docs  - only docs/** or *.md changed: check.
//   quick - default: check, unit tests affected by the diff, build, E2E specs related to the diff.
//   full  - --full: every unit test and every E2E spec. Required on the integration tip before main.
// Quick E2E = changed specs + specs importing changed fixtures + --spec args, plus the specs an LLM
// selector judges affected by the product diff (XTEA_GATE_SELECTOR_MODELS, first model that answers).
// Infrastructure changes, an "all" answer, or no selector answer run every spec.
// Writes .scratch/gate/<sha>.json (verdict) and .log; exit 0 only when every step passes on a clean tree.
import { execFileSync, spawn } from 'node:child_process';
import { createWriteStream, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { createSlots } from './gate-slots.mjs';
import { join, relative, resolve } from 'node:path';
import { assertGateRuntime } from './gate-runtime.mjs';

try {
  assertGateRuntime();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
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
const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();

const sha = git('rev-parse', 'HEAD');
const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
const dirty = git('status', '--porcelain', '--untracked-files=no') !== '';
const baseRef = values('base')[0] ?? 'main';
const base = git('merge-base', baseRef, 'HEAD');
const changed = git('diff', '--name-only', base, 'HEAD').split('\n').filter(Boolean);
const isDocs = (f) => f.startsWith('docs/') || f.endsWith('.md');
const tier = flag('full') ? 'full' : changed.every(isDocs) ? 'docs' : 'quick';

const SPEC_DIR = 'tests/e2e';
const specs = readdirSync(resolve(root, SPEC_DIR))
  .filter((f) => f.endsWith('.spec.ts'))
  .map((f) => `${SPEC_DIR}/${f}`);
// Every screen depends on these, so a change runs all specs without asking the selector.
const INFRA = [
  /^package(-lock)?\.json$/,
  /^(vite|playwright)\.config\.ts$/,
  /^tsconfig\.json$/,
  /^apps\/web\/(index\.html|src\/main\.tsx)$/,
  /^apps\/server\/src\/(index|start)\.ts$/,
];
const SELECTORS = (
  process.env.XTEA_GATE_SELECTOR_MODELS ?? 'openai-codex/gpt-6-luna,openrouter/typesafe/jev-router'
)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const outDir = resolve(root, '.scratch/gate');
mkdirSync(outDir, { recursive: true });
const out = resolve(outDir, sha.slice(0, 12));

// Unit and E2E steps take one of XTEA_GATE_SLOTS (default 2) machine-wide slots; see gate-slots.mjs.
const mainRoot = resolve(
  git('worktree', 'list', '--porcelain')
    .split('\n')[0]
    .replace(/^worktree /, ''),
);
const { withSlot } = createSlots({
  dir: join(mainRoot, '.scratch', 'gate-slots'),
  slots: Math.max(1, Number(process.env.XTEA_GATE_SLOTS) || 2),
  owner: { root },
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(130));

function capture(cmd, args, timeoutMs) {
  return new Promise((done) => {
    // pi -p waits for stdin EOF when stdin is a pipe, so give it none.
    const child = spawn(cmd, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stdout += c));
    child.on('error', (e) => (stdout += String(e)));
    child.on('close', (code) => {
      clearTimeout(timer);
      done({ code, stdout });
    });
  });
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
  if (tier === 'full') return { all: true, reason: 'full tier' };
  const infra = changed.filter((f) => INFRA.some((re) => re.test(f)));
  if (infra.length) return { all: true, reason: 'infrastructure changed: ' + infra.join(', ') };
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

function run(name, command, env = {}) {
  return new Promise((done) => {
    const started = Date.now();
    let tail = '';
    log.write(`\n===== ${name}: ${command}\n`);
    const child = spawn(command, { cwd: root, shell: true, env: { ...process.env, ...env } });
    const collect = (chunk) => {
      log.write(chunk);
      tail = (tail + chunk.toString()).slice(-20_000);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('close', (code) => {
      const seconds = Math.round((Date.now() - started) / 1000);
      const result = {
        name,
        command,
        exit: code,
        ok: code === 0,
        seconds,
        summary: summarize(name, tail),
      };
      console.log(
        `${result.ok ? 'PASS' : 'FAIL'} ${name} (${seconds}s)${result.summary ? ' ' + result.summary : ''}`,
      );
      Object.defineProperty(result, 'tail', { value: tail }); // for retry decisions, not the verdict
      done(result);
    });
  });
}

// Best-effort counts so the verdict JSON is readable without opening the log.
function summarize(name, text) {
  const plain = text.replace(/\x1b\[[0-9;]*m/g, '');
  if (name === 'unit') return plain.match(/Tests\s+([^\n]+)/)?.[1]?.trim() ?? '';
  if (name === 'e2e')
    return [...plain.matchAll(/(\d+) (passed|failed|flaky|skipped)/g)].map((m) => m[0]).join(', ');
  return '';
}

// Vitest gives each worker a fixed 60s to start; under load a jsdom worker can miss it while every test
// that ran passed. Rerun only those files once instead of failing the gate on infrastructure.
async function unitStep() {
  const first = await run(
    'unit',
    tier === 'full' ? 'npm test' : `npx vp test run --changed ${base} --passWithNoTests`,
  );
  const plain = first.tail.replace(/\x1b\[[0-9;]*m/g, '');
  const files = [
    ...plain.matchAll(/Failed to start \w+ worker for test files (.+?)\.\s*$/gm),
  ].flatMap((m) => m[1].split(', '));
  if (first.ok || !files.length || /\d+ failed/.test(first.summary)) return first;
  const retry = await run('unit-retry', `npx vp test run ${files.map((f) => `"${f}"`).join(' ')}`);
  return {
    ...first,
    ok: retry.ok,
    workerStartRetry: { files, ok: retry.ok, summary: retry.summary },
  };
}

console.log(`gate ${tier} ${sha.slice(0, 12)} vs ${baseRef} (${changed.length} changed files)`);
console.log(`runtime ${runtime.node}, SQLite ${runtime.sqlite}, ${runtime.execPath}`);
if (flag('dry-run')) {
  // Show the tier and E2E selection without running anything or writing a verdict.
  console.log(JSON.stringify(tier === 'docs' ? null : await selectE2E(), null, 2));
  process.exit(0);
}
const log = createWriteStream(out + '.log');
const steps = [];
let e2e = null;
steps.push(await run('check', 'npm run check'));
if (tier !== 'docs') {
  steps.push(await run('gate-runtime', 'node --test tools/gate-runtime.test.mjs'));
  steps.push(await withSlot('unit', unitStep));
  steps.push(await run('build', 'npm run build'));
  e2e = await selectE2E();
  const chosen = e2e.all ? [] : Object.keys(e2e.picked);
  if (!steps.at(-1).ok) {
    steps.push({ name: 'e2e', ok: false, skipped: 'build failed' });
  } else if (!e2e.all && chosen.length === 0) {
    console.log('SKIP e2e (no related spec)');
  } else {
    const env = {
      XTEA_E2E_PORT: String(await freePort()),
      XTEA_BROWSER_CHANNEL: process.env.XTEA_BROWSER_CHANNEL ?? 'msedge',
    };
    steps.push(
      await withSlot('e2e', () => run('e2e', ['npx playwright test', ...chosen].join(' '), env)),
    );
  }
}
log.end();

const ok = !dirty && steps.every((s) => s.ok);
const verdict = {
  ok,
  tier,
  sha,
  branch,
  base: { ref: baseRef, sha: base },
  dirty,
  runtime,
  changed,
  e2e,
  finishedAt: new Date().toISOString(),
  steps,
  log: relative(root, out + '.log').replaceAll('\\', '/'),
};
writeFileSync(out + '.json', JSON.stringify(verdict, null, 2) + '\n');
console.log(
  `${ok ? 'GATE PASS' : 'GATE FAIL'} ${tier} ${sha.slice(0, 12)}${dirty ? ' (dirty tree: not valid evidence)' : ''} -> ${relative(root, out + '.json')}`,
);
process.exit(ok ? 0 : 1);
