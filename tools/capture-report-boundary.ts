import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// D17 manual research only. Adapted from task/o09-1111a's verify-driver-reference.ts
// output procedure: same real binary/source compilation, strict source decoding,
// full-path JDK, headless subprocesses and immutable input/provenance checks.
const [labArg, sourceArg, outputArg, javaArg, ...extra] = process.argv.slice(2);
if (!labArg || !sourceArg || !outputArg || !javaArg || !isAbsolute(javaArg) || extra.length)
  throw Error(
    'Usage: tsx tools/capture-report-boundary.ts <lab> <Driver source root> <output.json> <absolute approved JDK home>',
  );
const lab = resolve(labArg),
  source = resolve(sourceArg),
  output = resolve(outputArg),
  javaHome = resolve(javaArg);
const repository = fileURLToPath(new URL('../', import.meta.url));
const probePath = 'tools/reference-probe/ReportBoundaryProbe.java';
const reusedProbePath =
  'tests/fixtures/reference-probe/e3f4818b0816abd60aa2d25e7b206944a20e725e5a1a17f6a09e26d93affd925.java';
const producerPath = 'tools/capture-report-boundary.ts';
const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const probe = join(repository, probePath),
  reusedProbe = join(repository, reusedProbePath);
const work = mkdtempSync(join(tmpdir(), 'xtea-boundary-reference-'));
const jars = readdirSync(join(lab, 'driver'))
  .filter((name) => name.endsWith('.jar'))
  .sort();
const sourceDirectory = join(source, 'src', 'xeadDriver');
const sourceNames = readdirSync(sourceDirectory)
  .filter((name) => name.endsWith('.java'))
  .sort();
const jarHashes = Object.fromEntries(jars.map((name) => [name, hash(join(lab, 'driver', name))]));
const sourceHashes = Object.fromEntries(
  sourceNames.map((name) => [name, hash(join(sourceDirectory, name))]),
);
const javaRelease = readFileSync(join(javaHome, 'release'), 'utf8');
if (
  !javaRelease.includes('IMPLEMENTOR="Eclipse Adoptium"') ||
  !javaRelease.includes('FULL_VERSION="1.8.0_512-b09"')
)
  throw Error('This capture is authorized only with coordinator-installed Temurin 8u512-b09.');
const runtimeHashes = Object.fromEntries(
  ['release', 'bin/java.exe', 'bin/javac.exe'].map((name) => [name, hash(join(javaHome, name))]),
);
const probeSha256 = hash(probe);
const inputHashes = Object.fromEntries(
  [probePath, reusedProbePath, producerPath].map((name) => [name, hash(join(repository, name))]),
);
const revisionResult = spawnSync('git', ['rev-parse', 'HEAD'], {
  cwd: repository,
  encoding: 'utf8',
});
if (revisionResult.status !== 0) throw Error('Missing producer revision');
const revision = revisionResult.stdout.trim();
for (const [name, digest] of Object.entries(inputHashes)) {
  const committed = spawnSync('git', ['show', revision + ':' + name], {
    cwd: repository,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (
    committed.status !== 0 ||
    createHash('sha256').update(committed.stdout).digest('hex') !== digest
  )
    throw Error('Commit exact capture inputs before execution: ' + name);
}
const subprocesses: {
  tool: string;
  executable: string;
  args: string[];
  stdout: string;
  warnings: string;
}[] = [];
function run(tool: string, args: string[]) {
  const executable = join(javaHome, 'bin', tool + '.exe');
  const result = spawnSync(executable, args, {
    cwd: work,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60000,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(tool + ': ' + result.stderr + result.stdout);
  writeFileSync(
    join(work, tool + '-' + subprocesses.length + '.log'),
    result.stdout + result.stderr,
  );
  subprocesses.push({
    tool,
    executable,
    args,
    stdout: result.stdout,
    warnings: result.stderr.trim(),
  });
}
const binaryClasses = join(work, 'binary-classes'),
  sourceClasses = join(work, 'source-classes');
mkdirSync(binaryClasses);
mkdirSync(sourceClasses);
const dependencyPath = join(lab, 'driver', '*');
// javac requires the public class's filename; bytes remain the immutable O09 snapshot.
const copiedProbe = join(work, 'DriverProbe.java');
writeFileSync(copiedProbe, readFileSync(reusedProbe));
run('javac', [
  '-J-Dfile.encoding=UTF-8',
  '-encoding',
  'UTF-8',
  '-cp',
  dependencyPath,
  '-d',
  binaryClasses,
  copiedProbe,
  probe,
]);
function capture(classes: string[], side: string) {
  const result = join(work, side + '.json');
  run('java', [
    '-Djava.awt.headless=true',
    '-Dfile.encoding=UTF-8',
    '-cp',
    [...classes, dependencyPath].join(delimiter),
    'xeadDriver.ReportBoundaryProbe',
    result,
    '--output-boundaries',
  ]);
  return JSON.parse(readFileSync(result, 'utf8')) as {
    version: string;
    imageInput: unknown;
    pdfOutputs: unknown[];
  };
}
const binary = capture([binaryClasses], 'binary');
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
const pinned = capture([sourceClasses, binaryClasses], 'pinned');
for (const [name, digest] of Object.entries(jarHashes))
  if (hash(join(lab, 'driver', name)) !== digest) throw Error('Original JAR changed: ' + name);
for (const [name, digest] of Object.entries(sourceHashes))
  if (hash(join(sourceDirectory, name)) !== digest) throw Error('Original source changed: ' + name);
for (const [name, digest] of Object.entries(inputHashes))
  if (hash(join(repository, name)) !== digest) throw Error('Capture input changed: ' + name);
for (const [name, digest] of Object.entries(runtimeHashes))
  if (hash(join(javaHome, name)) !== digest) throw Error('Runtime changed: ' + name);
writeFileSync(
  output,
  JSON.stringify(
    {
      format: 'xtea-driver-output-boundary-reference',
      version: 1,
      capturedAt: new Date().toISOString(),
      environment: {
        platform: process.platform,
        architecture: process.arch,
        runtime: 'Temurin 8u512-b09',
        java: javaRelease,
        runtimeHashes,
        subprocesses,
        profile: '--output-boundaries',
      },
      probeSha256,
      o09Provenance: {
        versions: { binary: binary.version, pinned: pinned.version },
        probe: { path: probePath, revision, sha256: probeSha256 },
        producer: { path: producerPath, revision, sha256: inputHashes[producerPath] },
        inputs: Object.entries(inputHashes).map(([path, sha256]) => ({ path, sha256 })),
        reusedProcedure: 'task/o09-1111a:docs/inventory/o09-output-capture-procedure.md',
        reusedProbe: { path: reusedProbePath, sha256: inputHashes[reusedProbePath] },
        injected: {
          children:
            'No child execution. Actual private XF290 PDF generator and original phrase/keyword/image/iText paths only.',
          database: 'No database opened; no original application or business data read or changed.',
          display:
            'Frozen O09 OutputSession/OutputReport/helpers bypass constructors/login, inject Helvetica/Cp1252 and isolated temp allocation; browseFile throws. Synthetic 4x4 red PNG; no external display-value, field, event, execute-close or transaction claims.',
        },
        exactCommand: JSON.stringify([
          process.execPath,
          ...process.execArgv,
          ...process.argv.slice(1),
        ]),
        commandFormat: 'argv-json',
      },
      jarHashes,
      sourceHashes,
      encodings,
      originalFilesUnchanged: true,
      binary,
      pinned,
      limitations: [
        'Method/renderer capture, not GUI/transaction equivalence',
        'Raw paths/PDF creation fields and bytes are not normalized; compare declared readback projections only',
      ],
    },
    null,
    2,
  ) + '\n',
);
console.log(
  JSON.stringify({ output, work, binaryVersion: binary.version, pinnedVersion: pinned.version }),
);
