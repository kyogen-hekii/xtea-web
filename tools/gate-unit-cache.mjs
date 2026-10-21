// Local, content-addressed executed-unit evidence, never a second-hand gate verdict.
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { childEnvironment } from './gate-runner.mjs';
import {
  assertBrowserInputBoundary,
  browserSpecInput,
  browserSupportInput,
} from './gate-browser-inputs.mjs';

export const CACHE_SCHEMA = 3;
const hash = (data) => createHash('sha256').update(data).digest('hex');
const jsonHash = (data) => hash(JSON.stringify(data));
const git = (root, ...args) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 });
const files = (root, ...args) =>
  git(root, ...args)
    .split('\0')
    .filter(Boolean)
    .sort();
// Browser-only helpers MUST live in tests/e2e/support/** (see gate-browser-inputs.mjs contract).
// Shared tests/fixtures/**, inventory JSON, tooling, other docs and config remain fully hashed.
export const excludedUnitInput = (path) =>
  browserSpecInput(path) ||
  browserSupportInput(path) ||
  /^docs\/(tasks|review)\/.*\.md$/.test(path);
const forbidden = (path) =>
  path
    .split(/[\\/]/)
    .some(
      (part) =>
        /^\.env(?:\.|$)/i.test(part) ||
        /^(?:\.ssh|\.aws|\.gnupg|\.netrc|auth\.json|id_rsa|credentials|secrets?)(?:\.|$)/i.test(
          part,
        ) ||
        /\.(?:pem|key|p12|pfx)$/i.test(part),
    );

const within = (parent, path) => {
  const rel = relative(parent, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`);
};

// Hash installed contents, not just package versions or mtimes. This includes native/WASM binaries,
// transitive dependencies and .package-lock.json. Worktree dependency junctions are supported;
// workspace links MUST resolve into this checkout. Ignore only tool-generated caches and .bin
// (unit execution invokes the hashed vp entry directly, not a PATH shim).
function dependencyIdentity(root) {
  const digest = createHash('sha256');
  let count = 0;
  const workspaceTargets = new Map();
  const modules = join(root, 'node_modules');
  const main = git(root, 'worktree', 'list', '--porcelain')
    .split('\n')[0]
    .replace(/^worktree /, '')
    .trim();
  const dependencyRoots = [modules, join(main, 'node_modules')]
    .filter(existsSync)
    .map((path) => realpathSync.native(path));
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  for (const pattern of pkg.workspaces ?? []) {
    if (!/^[\w-]+\/\*$/.test(pattern)) throw new Error('unsupported workspace pattern');
    const base = pattern.slice(0, -2);
    for (const entry of readdirSync(join(root, base))) {
      const dir = join(root, base, entry);
      if (!existsSync(join(dir, 'package.json'))) continue;
      const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      workspaceTargets.set(manifest.name, realpathSync(dir));
    }
  }
  const walk = (path, name, ancestors = new Set()) => {
    if (forbidden(name)) throw new Error('unsupported secret-shaped dependency input');
    const target = realpathSync.native(path);
    if (forbidden(target) || !dependencyRoots.some((parent) => within(parent, target)))
      throw new Error('unsupported dependency link target');
    const stat = statSync(path);
    if (stat.isDirectory()) {
      if (ancestors.has(target)) throw new Error('cyclic dependency link');
      const next = new Set(ancestors).add(target);
      for (const entry of readdirSync(path).sort())
        walk(join(path, entry), `${name}/${entry}`, next);
    } else if (stat.isFile()) {
      digest.update(JSON.stringify([name, stat.mode & 0o111, hash(readFileSync(path))]));
      count++;
    } else throw new Error('unsupported installed dependency input');
  };
  for (const entry of readdirSync(modules).sort()) {
    if (['.bin', '.vite', '.vite-temp', '.cache'].includes(entry)) continue;
    if (entry === '@xtea') {
      for (const name of readdirSync(join(modules, entry)).sort()) {
        const full = `@xtea/${name}`;
        if (realpathSync(join(modules, full)) !== workspaceTargets.get(full))
          throw new Error('workspace dependency does not resolve into this worktree');
        digest.update(JSON.stringify([full, workspaceTargets.get(full)]));
      }
      for (const name of workspaceTargets.keys())
        if (name.startsWith('@xtea/') && !existsSync(join(modules, name)))
          throw new Error('missing workspace dependency');
    } else walk(join(modules, entry), entry);
  }
  return { digest: digest.digest('hex'), files: count };
}

export function unitFingerprint({ root, base, runtime = {}, env = process.env }) {
  try {
    // Presence only: do not open or hash the externally supplied sample (or put its path in evidence).
    if (env.XTEA_NATIVE_SAMPLE !== undefined)
      return { eligible: false, reason: 'external native sample' };
    if (git(root, 'status', '--porcelain', '--untracked-files=no').trim())
      return { eligible: false, reason: 'dirty tracked inputs' };
    const unknown = files(root, 'ls-files', '-z', '--others', '--exclude-standard').filter(
      (path) => !excludedUnitInput(path) || browserSupportInput(path),
    );
    // Ignored files inside actual input trees can still be imported/read. Do not inspect their contents.
    const ignored = files(
      root,
      'ls-files',
      '-z',
      '--others',
      '--ignored',
      '--exclude-standard',
      '--',
      'apps',
      'packages',
      'tools',
      'tests',
      'docs',
      'examples',
      '.agents',
      '.codex',
      '.pi',
    );
    if (unknown.length || ignored.length)
      return { eligible: false, reason: 'untracked or ignored unit/unknown inputs' };
    const tracked = files(root, 'ls-files', '-z', '--stage');
    const trackedRoots = new Set(files(root, 'ls-files', '-z').map((path) => path.split('/')[0]));
    const generatedRoots = new Set([
      '.git',
      'node_modules',
      '.scratch',
      '.orchestration',
      'dist',
      '.data',
      '.vite',
      '.vite-plus',
      'test-results',
      'playwright-report',
    ]);
    // In particular, detect ignored root .env/mise/config files without opening them.
    if (
      readdirSync(root).some(
        (name) => !trackedRoots.has(name) && !generatedRoots.has(name) && !name.endsWith('.log'),
      )
    )
      return { eligible: false, reason: 'unknown root inputs' };
    const digest = createHash('sha256');
    const validated = [];
    const checkout = realpathSync.native(root);
    // Validate ALL tracked metadata before opening anything, including omitted browser support.
    // An excluded symlink/gitlink/secret-shaped path is not permission to traverse or read it.
    for (const entry of tracked) {
      const match = /^(\d+) [a-f\d]+ (\d)\t(.+)$/.exec(entry);
      if (!match || match[2] !== '0') throw new Error('unsupported Git input');
      const [, mode, , path] = match;
      if (forbidden(path)) throw new Error('unsupported secret-shaped tracked input');
      if (mode !== '100644' && mode !== '100755') throw new Error('unsupported source mode');
      const full = join(root, path);
      if (!lstatSync(full).isFile() || lstatSync(full).isSymbolicLink())
        throw new Error('unsupported source link');
      const target = realpathSync.native(full);
      if (forbidden(target) || !within(checkout, target))
        throw new Error('unsupported source target');
      validated.push({ path, mode, full });
    }
    const contents = new Map();
    for (const { path, mode, full } of validated) {
      if (excludedUnitInput(path)) continue;
      const bytes = readFileSync(full);
      contents.set(path, bytes);
      digest.update(JSON.stringify([path, mode, hash(bytes)]));
    }
    assertBrowserInputBoundary(contents);
    const dependencies = dependencyIdentity(root);
    // This environment is constructed solely from named non-secret execution settings. Never hash
    // arbitrary process.env, npm config, credentials, .env files, or external sample contents.
    const environment = childEnvironment(env);
    const effectiveRuntime = {
      node: process.version,
      sqlite: process.versions.sqlite,
      platform: process.platform,
      arch: process.arch,
      execPath: realpathSync.native(process.execPath),
      executable: hash(readFileSync(process.execPath)),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      locale: Intl.DateTimeFormat().resolvedOptions().locale,
      ...runtime,
    };
    const inputs = {
      schema: CACHE_SCHEMA,
      source: digest.digest('hex'),
      dependencies,
      runtime: effectiveRuntime,
      environment,
    };
    const affected = files(root, 'diff', '--name-only', '-z', base, 'HEAD').filter(
      (path) => !excludedUnitInput(path),
    );
    const coverage = {
      kind: 'changed',
      baseTree: git(root, 'rev-parse', `${base}^{tree}`).trim(),
      affected,
    };
    return { eligible: true, fingerprint: jsonHash(inputs), inputs, coverage };
  } catch {
    // Unknown/missing/unsupported inputs are always a cache miss. Do not log potentially sensitive paths.
    return { eligible: false, reason: 'unsupported or unavailable unit inputs' };
  }
}

const covered = (source, requested) =>
  source?.kind === 'full' ||
  (source?.kind === 'changed' && JSON.stringify(source) === JSON.stringify(requested));
const validResult = (result) =>
  result?.name === 'unit' &&
  result.ok === true &&
  result.exit === 0 &&
  result.complete === true &&
  result.reused !== true &&
  typeof result.command === 'string' &&
  typeof result.summary === 'string' &&
  result.counts &&
  (result.noTests === true ||
    Object.values(result.counts).some((n) => Number.isInteger(n) && n > 0)) &&
  !result.counts.failed;
export function findUnitEvidence(root, request, dir, tier = 'quick') {
  if (tier === 'full' || !request.eligible) return null;
  if (!existsSync(dir)) return null;
  for (const name of readdirSync(dir).sort()) {
    const match = /^([a-f\d]{64})-([a-f\d-]{36})-([a-f\d]{64})\.json$/.exec(name);
    if (!match || match[1] !== request.fingerprint) continue;
    try {
      const path = join(dir, name);
      if (!lstatSync(path).isFile() || lstatSync(path).isSymbolicLink()) continue;
      const raw = readFileSync(path);
      if (hash(raw) !== match[3]) continue;
      const evidence = JSON.parse(raw);
      const logPath = join(dir, `${match[1]}-${match[2]}.log`);
      if (
        evidence.schema !== CACHE_SCHEMA ||
        evidence.executed !== true ||
        !/^[a-f\d]{40}$/.test(evidence.sha) ||
        !Number.isFinite(Date.parse(evidence.finishedAt)) ||
        evidence.fingerprint !== request.fingerprint ||
        jsonHash(evidence.inputs) !== request.fingerprint ||
        !covered(evidence.coverage, request.coverage) ||
        !validResult(evidence.result) ||
        !lstatSync(logPath).isFile() ||
        lstatSync(logPath).isSymbolicLink() ||
        hash(readFileSync(logPath)) !== evidence.logHash
      )
        continue;
      return {
        ...evidence.result,
        seconds: 0,
        reused: true,
        provenance: {
          sha: evidence.sha,
          coverage: evidence.coverage,
          command: evidence.result.command,
          fingerprint: evidence.fingerprint,
          evidence: realpathSync.native(path),
          evidenceHash: match[3],
          originalResult: evidence.result,
          finishedAt: evidence.finishedAt,
        },
      };
    } catch {
      /* Missing/corrupt/stale/failed evidence is never a pass. */
    }
  }
  return null;
}

export function saveUnitEvidence({ root, sha, request, coverage, result, dir }) {
  if (!request.eligible || !validResult(result)) return null;
  mkdirSync(dir, { recursive: true });
  const id = `${request.fingerprint}-${randomUUID()}`;
  const logPath = join(dir, `${id}.log`);
  copyFileSync(resolve(root, result.log), logPath, 1); // COPYFILE_EXCL: immutable, even on same-SHA repeats
  const evidence = {
    schema: CACHE_SCHEMA,
    executed: true,
    sha,
    fingerprint: request.fingerprint,
    inputs: request.inputs,
    coverage,
    finishedAt: new Date().toISOString(),
    result: { ...result, log: realpathSync.native(logPath) },
    logHash: hash(readFileSync(logPath)),
  };
  const raw = JSON.stringify(evidence, null, 2) + '\n';
  const path = join(dir, `${id}-${hash(raw)}.json`);
  writeFileSync(path, raw, { flag: 'wx' });
  return realpathSync.native(path);
}
