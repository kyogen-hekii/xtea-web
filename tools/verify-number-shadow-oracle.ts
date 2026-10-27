import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { shadowNativeFixed, validateShadowNative } from './number-shadow-native-inventory';

// Native oracle is a research tool, not a Java dependency of the Web runtime/tests.
const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const relativeInputs = [
  'tools/reference-probe/NumberShadowOracle.java',
  'tools/reference-probe/number-shadow-cases.es5',
  'tools/reference-probe/number-shadow-variant.es5',
  'tools/reference-probe/number-shadow-extended.es5',
  'tools/reference-probe/number-shadow-later.es5',
];
const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

export function runShadowOracle(jdkPath: string) {
  const jdk = resolve(jdkPath);
  const jar = join(jdk, 'jre/lib/ext/nashorn.jar');
  const release = join(jdk, 'release');
  const expectedJar = '6cd59867860324c890ce0c3af4ed352be9987597068fdd87b9408c03a3c23d03';
  if (
    hash(jar) !== expectedJar ||
    !readFileSync(release, 'utf8').includes('FULL_VERSION="1.8.0_504-b01"')
  )
    throw new Error('Expected checksum-verified Temurin 8u504-b01 Nashorn');
  const inputs = Object.fromEntries(
    relativeInputs.map((path) => [path, hash(join(repository, path))]),
  );
  const jarHash = hash(jar),
    releaseHash = hash(release);
  const work = mkdtempSync(join(tmpdir(), 'xtea-shadow-oracle-'));
  try {
    const tool = (name: string) =>
      join(jdk, 'bin', name + (process.platform === 'win32' ? '.exe' : ''));
    const run = (name: string, args: string[]) => {
      const result = spawnSync(tool(name), args, {
        cwd: work,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 60000,
        maxBuffer: 4 * 1024 * 1024,
      });
      if (result.error) throw result.error;
      if (result.status !== 0)
        throw new Error(name + ' exited ' + result.status + ':\n' + result.stdout + result.stderr);
      return result;
    };
    run('javac', ['-encoding', 'UTF-8', '-d', work, join(repository, relativeInputs[0]!)]);
    const raw = join(work, 'native.json');
    run('java', [
      '-Dfile.encoding=UTF-8',
      '-cp',
      work,
      'NumberShadowOracle',
      raw,
      ...relativeInputs.slice(1).map((path) => join(repository, path)),
    ]);
    const native = validateShadowNative(JSON.parse(readFileSync(raw, 'utf8')));
    const isolatedPath = join(work, 'isolated.json');
    run('java', [
      '-Dfile.encoding=UTF-8',
      '-cp',
      work,
      'NumberShadowOracle',
      isolatedPath,
      join(repository, relativeInputs[3]!),
    ]);
    const isolated = JSON.parse(readFileSync(isolatedPath, 'utf8')) as {
      caseCount: number;
      cases: unknown[];
    };
    if (isolated.caseCount !== 28 || !isDeepStrictEqual(isolated.cases, native.cases.slice(47, 75)))
      throw new Error('Fresh-engine extended observations differ');
    for (const path of relativeInputs)
      if (hash(join(repository, path)) !== inputs[path])
        throw new Error('Oracle input changed during run: ' + path);
    if (hash(jar) !== jarHash || hash(release) !== releaseHash)
      throw new Error('JDK changed during run');
    return {
      format: 'xtea-number-shadow-reference',
      version: 1,
      nashornJarSha256: jarHash,
      jdkReleaseSha256: releaseHash,
      sourceCommit: 'adoptium/jdk8u@1358e1b273e2',
      inputSha256: inputs,
      nativeObservations: native.caseCount,
      independentFixedAssertions: shadowNativeFixed.length,
      isolatedExtendedCasesMatched: isolated.caseCount,
      native,
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const invoked = process.argv[1] ? resolve(process.argv[1]) : '';
if (invoked === fileURLToPath(import.meta.url)) {
  const [jdk, output] = process.argv.slice(2);
  if (!jdk || !output)
    throw new Error('Usage: tsx tools/verify-number-shadow-oracle.ts <jdk8-dir> <output.json>');
  const result = runShadowOracle(jdk);
  writeFileSync(resolve(output), JSON.stringify(result, null, 2) + '\n');
  console.log(
    JSON.stringify({
      observations: result.nativeObservations,
      fixedAssertions: result.independentFixedAssertions,
      output: resolve(output),
    }),
  );
}
