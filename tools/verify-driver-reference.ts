import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

// Research only: no dependency on Java in the Web application or its ordinary tests.
const [labArg, sourceArg, outputArg, ...options] = process.argv.slice(2);
if (options.length > 1 || options.some((option) => option !== '--outcomes'))
  throw new Error('Unknown reference probe option; only --outcomes is supported.');
const outcomeProfile = options.includes('--outcomes');
if (!labArg || !sourceArg || !outputArg)
  throw new Error(
    'Usage: tsx tools/verify-driver-reference.ts <XTeaLab> <Driver source root> <output.json> [--outcomes]',
  );
const lab = resolve(labArg),
  source = resolve(sourceArg),
  output = resolve(outputArg);
const work = mkdtempSync(join(tmpdir(), 'xtea-reference-'));
const hash = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
const jars = readdirSync(join(lab, 'driver'))
  .filter((name) => name.endsWith('.jar'))
  .sort();
const jarHashes = Object.fromEntries(jars.map((name) => [name, hash(join(lab, 'driver', name))]));
const sourceDirectory = join(source, 'src', 'xeadDriver');
const sourceNames = readdirSync(sourceDirectory)
  .filter((name) => name.endsWith('.java'))
  .sort();
const sourceHashes = Object.fromEntries(
  sourceNames.map((name) => [name, hash(join(sourceDirectory, name))]),
);
function run(tool: string, args: string[]) {
  const result = spawnSync(
    join(lab, 'runtime', 'bin', tool + (process.platform === 'win32' ? '.exe' : '')),
    args,
    {
      cwd: work,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 60000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(tool + ': ' + result.stderr + result.stdout);
  writeFileSync(join(work, tool + '-' + logs.length + '.log'), result.stdout + result.stderr);
  logs.push({ tool, warnings: result.stderr.trim() });
}
const logs: { tool: string; warnings: string }[] = [];
const harness = fileURLToPath(new URL('./reference-probe/DriverProbe.java', import.meta.url));
const probeHash = hash(harness);
const repository = resolve(dirname(harness), '..', '..');
const revisionResult = spawnSync('git', ['rev-parse', 'HEAD'], {
  cwd: repository,
  encoding: 'utf8',
});
const revision = revisionResult.status === 0 ? revisionResult.stdout.trim() : null;
const historicalProbe = revision
  ? spawnSync('git', ['show', revision + ':tools/reference-probe/DriverProbe.java'], {
      cwd: repository,
      maxBuffer: 4 * 1024 * 1024,
    })
  : null;
const probeRevision =
  historicalProbe?.status === 0 &&
  createHash('sha256').update(historicalProbe.stdout).digest('hex') === probeHash
    ? revision
    : null;
const binaryClasses = join(work, 'binary-classes'),
  sourceClasses = join(work, 'source-classes');
mkdirSync(binaryClasses);
mkdirSync(sourceClasses);
const dependencyPath = join(lab, 'driver', '*');
run('javac', [
  '-J-Dfile.encoding=UTF-8',
  '-encoding',
  'UTF-8',
  '-cp',
  dependencyPath,
  '-d',
  binaryClasses,
  harness,
]);
function probe(classes: string[], name: string) {
  const result = join(work, name + '.json');
  run('java', [
    '-Djava.awt.headless=true',
    '-Dfile.encoding=UTF-8',
    '-Dderby.stream.error.file=' + join(work, name + '-derby.log'),
    '-cp',
    [...classes, dependencyPath].join(delimiter),
    'xeadDriver.DriverProbe',
    result,
    ...(outcomeProfile ? ['--outcomes'] : []),
  ]);
  return JSON.parse(readFileSync(result, 'utf8')) as Record<string, unknown>;
}
const binary = probe([binaryClasses], 'binary');
// The pinned repository mixes UTF-8 and CP932 Java files. Decode each strictly and compile
// temporary UTF-8 copies. Keep the original bytes and their individual hashes unchanged.
const normalized = join(work, 'source');
mkdirSync(normalized);
const encodings: Record<string, string> = {};
for (const name of sourceNames) {
  const bytes = readFileSync(join(sourceDirectory, name));
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    encodings[name] = 'UTF-8';
  } catch {
    text = new TextDecoder('shift_jis', { fatal: true }).decode(bytes);
    encodings[name] = 'CP932';
  }
  writeFileSync(join(normalized, name), text);
}
run('javac', [
  '-J-Dfile.encoding=UTF-8',
  '-encoding',
  'UTF-8',
  '-cp',
  dependencyPath,
  '-d',
  sourceClasses,
  ...sourceNames.map((name) => join(normalized, name)),
]);
const pinned = probe([sourceClasses, binaryClasses], 'source');
const same = isDeepStrictEqual({ ...binary, version: null }, { ...pinned, version: null });
const differences: string[] = [];
function compare(left: unknown, right: unknown, path: string) {
  if (isDeepStrictEqual(left, right)) return;
  if (
    left &&
    right &&
    typeof left === 'object' &&
    typeof right === 'object' &&
    !Array.isArray(left) &&
    !Array.isArray(right)
  ) {
    for (const key of new Set([...Object.keys(left), ...Object.keys(right)]))
      compare(
        (left as Record<string, unknown>)[key],
        (right as Record<string, unknown>)[key],
        path ? path + '.' + key : key,
      );
  } else differences.push(path);
}
compare({ ...binary, version: null }, { ...pinned, version: null }, '');
for (const name of jars)
  if (hash(join(lab, 'driver', name)) !== jarHashes[name])
    throw new Error('Original JAR changed: ' + name);
for (const name of sourceNames)
  if (hash(join(sourceDirectory, name)) !== sourceHashes[name])
    throw new Error('Original source changed: ' + name);
if (hash(harness) !== probeHash) throw new Error('Probe source changed during capture.');
writeFileSync(
  output,
  JSON.stringify(
    {
      format: 'xtea-driver-reference-probe',
      version: 1,
      environment: {
        platform: process.platform,
        architecture: process.arch,
        java: readFileSync(join(lab, 'runtime', 'release'), 'utf8'),
      },
      probeSha256: probeHash,
      o09Provenance: {
        versions: { binary: binary.version, pinned: pinned.version },
        probe: {
          path: 'tools/reference-probe/DriverProbe.java',
          revision: probeRevision,
          sha256: probeHash,
        },
        injected: {
          children:
            'PromptSession.executeFunction supplies fixed child maps and selected DB effects; method-specific scope is retained in each result.',
          database:
            'Fresh temporary Derby; authored tables and rows; no original application DB opened.',
          display:
            'Swing constructors/login/native windows bypassed; real components with recording or no-op display adapters. Per-case scope describes further injection.',
        },
        exactCommand: JSON.stringify([
          process.execPath,
          ...process.execArgv,
          ...process.argv.slice(1),
        ]),
        commandFormat: 'argv-json',
        evidence: [
          'tools/reference-probe/DriverProbe.java:23',
          'tools/verify-driver-reference.ts:9',
        ],
      },
      jarHashes,
      sourceHashes,
      encodings,
      originalFilesUnchanged: true,
      comparedBehaviorEqual: same,
      differences,
      binary,
      pinned,
      limitations: [
        'Swing constructor and login bypassed',
        'No original application DB opened',
        'Authored evaluator, numbering and selected XF200 field components; full screen lifecycle, refer, output and concurrency are not compared',
      ],
    },
    null,
    2,
  ) + '\n',
);
console.log(
  JSON.stringify({
    output,
    work,
    binaryVersion: binary.version,
    sourceVersion: pinned.version,
    comparedBehaviorEqual: same,
  }),
);
