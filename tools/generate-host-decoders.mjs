// Explicit offline reference regeneration only; never run by build/gate/tests.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
const home = process.argv[2];
if (!home) throw Error('Usage: node tools/generate-host-decoders.mjs <Temurin-8u504-b01-home>');
const work = resolve('.scratch/decoder-regeneration');
mkdirSync(work, { recursive: true });
const exe = (name) =>
  join(resolve(home), 'bin', name + (process.platform === 'win32' ? '.exe' : ''));
function run(program, args) {
  const result = spawnSync(program, args, {
    encoding: 'utf8',
    timeout: 90000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
    shell: false,
  });
  if (result.error || result.status !== 0) throw Error(result.error?.message ?? result.stderr);
  process.stdout.write(result.stdout);
}
run(exe('javac'), [
  '-encoding',
  'UTF-8',
  '-d',
  work,
  resolve('tests/fixtures/HostDecoderOracle.java'),
]);
const facts = join(work, 'facts.json'),
  reference = join(work, 'reference.json');
run(exe('java'), ['-cp', work, 'HostDecoderOracle', facts, reference]);
for (const path of [facts, reference]) {
  const value = JSON.parse(readFileSync(path, 'utf8'));
  if (value.javaVersion !== '1.8.0_504-b01' || value.vendor !== 'Temurin')
    throw Error('Unreviewed Java oracle.');
}
writeFileSync(
  'packages/storage/src/host-java-decoders.ts',
  '// Generated Java decoder observations; see tests/fixtures/host-java-decoders-reference.md.\nexport default ' +
    JSON.stringify(JSON.parse(readFileSync(facts, 'utf8'))) +
    ' as const;\n',
);
copyFileSync(reference, 'tests/fixtures/host-java-decoders-reference.json');
