#!/usr/bin/env node
// Mechanical integration gate: check -> unit -> build -> E2E on a free port.
// Writes .scratch/gate/<sha>.json (verdict) and .log (full output). Exit 0 only when every step passes
// on a clean tree. The JSON is the test evidence; nobody needs to restate it in prose.
import { execFileSync, spawn } from 'node:child_process';
import { createWriteStream, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { relative, resolve } from 'node:path';

const args = new Set(process.argv.slice(2));
const root = resolve(import.meta.dirname, '..');
const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim();

const sha = git('rev-parse', 'HEAD');
const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
const dirty = git('status', '--porcelain', '--untracked-files=no') !== '';

const freePort = () =>
  new Promise((ok, fail) => {
    const s = createServer();
    s.once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

const outDir = resolve(root, '.scratch/gate');
mkdirSync(outDir, { recursive: true });
const base = resolve(outDir, sha.slice(0, 12));
const log = createWriteStream(base + '.log');

function run(name, command, env = {}) {
  return new Promise((done) => {
    const started = Date.now();
    let tail = '';
    log.write(`\n===== ${name}: ${command}\n`);
    const child = spawn(command, { cwd: root, shell: true, env: { ...process.env, ...env } });
    const collect = (chunk) => {
      log.write(chunk);
      tail = (tail + chunk.toString()).slice(-4000);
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

const steps = [];
const want = (step) => !args.has(`--no-${step}`);
if (want('check')) steps.push(await run('check', 'npm run check'));
if (want('unit')) steps.push(await run('unit', 'npm test'));
if (want('build')) steps.push(await run('build', 'npm run build'));
if (want('e2e')) {
  if (steps.some((s) => s.name === 'build' && !s.ok)) {
    steps.push({ name: 'e2e', ok: false, skipped: 'build failed' });
    console.log('SKIP e2e (build failed)');
  } else {
    const port = String(await freePort());
    const e2e = await run('e2e', 'npx playwright test', {
      XTEA_E2E_PORT: port,
      XTEA_BROWSER_CHANNEL: process.env.XTEA_BROWSER_CHANNEL ?? 'msedge',
    });
    steps.push({ ...e2e, port });
  }
}
log.end();

const skipped = ['check', 'unit', 'build', 'e2e'].filter((s) => !want(s));
const ok = !dirty && skipped.length === 0 && steps.every((s) => s.ok);
const verdict = {
  ok,
  sha,
  branch,
  dirty,
  skipped,
  finishedAt: new Date().toISOString(),
  steps,
  log: relative(root, base + '.log').replaceAll('\\', '/'),
};
writeFileSync(base + '.json', JSON.stringify(verdict, null, 2) + '\n');
console.log(
  `${ok ? 'GATE PASS' : 'GATE FAIL'} ${sha.slice(0, 12)}${dirty ? ' (dirty tree: not valid evidence)' : ''} -> ${relative(root, base + '.json')}`,
);
process.exit(ok ? 0 : 1);
