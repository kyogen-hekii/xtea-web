// Explicit offline regeneration only. Not invoked by build, gate or unit tests.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, copyFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
const home = process.argv[2];
if (!home) throw Error('Usage: node tools/generate-host-charsets.mjs <Temurin-8u504-b01-home>');
const work = resolve('.scratch/charset-regeneration');
mkdirSync(work, { recursive: true });
const exe = (name) =>
  join(resolve(home), 'bin', name + (process.platform === 'win32' ? '.exe' : ''));
function run(program, args) {
  const child = spawnSync(program, args, {
    encoding: 'utf8',
    timeout: 60000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
    shell: false,
  });
  if (child.error || child.status !== 0) throw Error(child.error?.message ?? child.stderr);
  process.stdout.write(child.stdout);
}
run(exe('javac'), [
  '-encoding',
  'UTF-8',
  '-d',
  work,
  resolve('tests/fixtures/HostCharsetOracle.java'),
]);
const facts = join(work, 'facts.json'),
  reference = join(work, 'reference.json');
run(exe('java'), ['-cp', work, 'HostCharsetOracle', facts, reference]);
for (const path of [facts, reference]) {
  const value = JSON.parse(readFileSync(path, 'utf8'));
  if (value.javaVersion !== '1.8.0_504-b01' || value.vendor !== 'Temurin')
    throw Error('Unreviewed Java oracle; do not replace pinned byte facts.');
}
writeFileSync(
  'packages/storage/src/host-java-charsets.ts',
  '// Generated Java encoder observations; see tests/fixtures/host-java-charsets-reference.md.\nexport default ' +
    JSON.stringify(JSON.parse(readFileSync(facts, 'utf8'))) +
    ' as const;\n',
);
copyFileSync(reference, 'tests/fixtures/host-java-charsets-reference.json');
