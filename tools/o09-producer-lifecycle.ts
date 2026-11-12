import { randomUUID, createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

/** Offline comparison provenance, not the gate's cache/environment contract. */
export function comparisonInputs(root: string) {
  const inputs: Record<string, string> = {};
  const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
  const visit = (path: string) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (['node_modules', 'dist', '.scratch', '.git'].includes(entry.name)) continue;
      const file = join(path, entry.name);
      if (entry.isSymbolicLink()) throw Error('Unqualified comparison input symlink: ' + file);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile()) inputs[relative(root, file).replaceAll('\\', '/')] = hash(file);
    }
  };
  for (const directory of ['apps', 'packages', 'tests', 'tools', 'docs'])
    if (existsSync(join(root, directory))) visit(join(root, directory));
  for (const file of [
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'vite.config.ts',
    'AGENTS.md',
    '.gitattributes',
    '.gitignore',
  ])
    if (existsSync(join(root, file))) inputs[file] = hash(join(root, file));
  inputs['runtime:nodeExecutable'] = hash(process.execPath);
  inputs['runtime:identity'] = JSON.stringify({
    version: process.version,
    platform: process.platform,
    architecture: process.arch,
  });
  return Object.fromEntries(Object.entries(inputs).sort(([a], [b]) => a.localeCompare(b)));
}
function checkedDestination(root: string, output: string) {
  const scratch = resolve(root, '.scratch'),
    target = resolve(output);
  if (!target.startsWith(scratch + sep))
    throw Error('Comparison reports must be written below .scratch, never over source/captures.');
  mkdirSync(dirname(target), { recursive: true });
  const canonicalRoot = realpathSync.native(root),
    canonicalScratch = realpathSync.native(scratch),
    directory = realpathSync.native(dirname(target));
  if (
    !canonicalScratch.startsWith(canonicalRoot + sep) ||
    (directory !== canonicalScratch && !directory.startsWith(canonicalScratch + sep))
  )
    throw Error('Comparison output symlink escapes scratch.');
  return target;
}
function atomicJson(file: string, value: unknown) {
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n');
    renameSync(temporary, file);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}
export type ProducerResult = { passed: boolean; [key: string]: unknown };
/** The work callback owns/drains its resources before settling. A late result after abort,
 * failure or changed inputs can never replace the false sentinel with passing evidence. */
export async function publishComparison(
  root: string,
  output: string,
  inputs: () => Record<string, string>,
  work: (signal: AbortSignal) => Promise<ProducerResult>,
  signal: AbortSignal = new AbortController().signal,
) {
  const target = checkedDestination(root, output),
    lock = target + '.lock',
    startedAt = new Date().toISOString(),
    runId = randomUUID();
  const descriptor = openSync(lock, 'wx'); // Never steal another live/crashed producer's ownership.
  const scope = { integrationEligible: false, kind: 'offline-comparison-publication' };
  let baseline: Record<string, string> = {};
  try {
    writeFileSync(descriptor, JSON.stringify({ runId, pid: process.pid, startedAt }));
    atomicJson(target, {
      format: 'xtea-o09-comparison-report',
      runId,
      startedAt,
      status: 'running',
      passed: false,
      scope,
    });
    baseline = inputs();
    if (signal.aborted) throw Error('Comparison cancelled before reader start');
    const result = await work(signal),
      after = inputs();
    const changedInputs = [...new Set([...Object.keys(baseline), ...Object.keys(after)])].filter(
      (key) => baseline[key] !== after[key],
    );
    const status = signal.aborted
      ? 'cancelled'
      : isDeepStrictEqual(baseline, after)
        ? 'completed'
        : 'stale';
    const final = {
      ...result,
      format: 'xtea-o09-comparison-report',
      runId,
      startedAt,
      finishedAt: new Date().toISOString(),
      status,
      passed: status === 'completed' && result.passed === true,
      scope,
      inputHashes: baseline,
      changedInputs,
    };
    atomicJson(target, final);
    return final;
  } catch (error) {
    const final = {
      format: 'xtea-o09-comparison-report',
      runId,
      startedAt,
      finishedAt: new Date().toISOString(),
      status: signal.aborted ? 'cancelled' : 'failed',
      passed: false,
      scope,
      inputHashes: baseline,
      error: error instanceof Error ? error.message : String(error),
    };
    atomicJson(target, final);
    return final;
  } finally {
    closeSync(descriptor);
    unlinkSync(lock);
  }
}
