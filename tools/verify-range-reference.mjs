// Research-only verifier. No Java or original artifact is needed by the Web app or its tests.
// Usage: node tools/verify-range-reference.mjs <installer.zip> <jdk8-home> <sources-root>
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [installerArg, jdkArg, sourceArg] = process.argv.slice(2);
if (!installerArg || !jdkArg || !sourceArg || process.argv.length !== 5)
  throw new Error(
    'Usage: node tools/verify-range-reference.mjs <installer.zip> <jdk8-home> <sources-root>',
  );
const installer = resolve(installerArg),
  jdk = resolve(jdkArg),
  sources = resolve(sourceArg);
const sourceDir = join(sources, 'XeadDriver', 'src', 'xeadDriver');
const editorSource = join(sources, 'XeadEditor', 'Editor.java');
const harness = fileURLToPath(new URL('./reference-probe/RangeKeyProbe.java', import.meta.url));
const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const protectedFiles = [
  installer,
  editorSource,
  ...readdirSync(sourceDir)
    .filter((name) => name.endsWith('.java'))
    .sort()
    .map((name) => join(sourceDir, name)),
];
const before = Object.fromEntries(protectedFiles.map((path) => [path, sha(path)]));
const pins = [
  [installer, '514e55bb98b1ed06862ce52994e1370a11091c989ee7544488f9b7d9f45aeb66'],
  [
    join(sourceDir, 'XFUtility.java'),
    '4ace0c3b3e3a4e6ff8ad25c7d12fd8833c85dbd0da772c320b9686e2d03767b1',
  ],
  [
    join(sourceDir, 'XF110.java'),
    'd98a8338b7e38389cccececabf1b5be58a09d746362857dd99287ff983450059',
  ],
  [
    join(sourceDir, 'ReferChecker.java'),
    'a361ccc48bdfda10a4a6a38077ae3f05457c4463158faa02a2521be3962c8892',
  ],
  [
    join(sourceDir, 'XFTableEvaluator.java'),
    '8ffabe5f2e2b03454cdf345b55043debe919f207ae992c248e70ff57c055f0e2',
  ],
  [editorSource, 'ac8301ce9092f20c4186ec8578b3769a86fb035e9b595fb7ca66c291053909a4'],
];
for (const [path, expected] of pins)
  assert.equal(before[path], expected, `wrong original: ${path}`);
const work = mkdtempSync(join(tmpdir(), 'xtea-u04-'));
const exe = (name) => join(jdk, 'bin', name + (process.platform === 'win32' ? '.exe' : ''));
function run(tool, args) {
  const result = spawnSync(tool, args, {
    cwd: work,
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`${tool} failed (${result.status}): ${result.stderr}\n${result.stdout}`);
  return result.stdout + result.stderr;
}
function classes(dir, token) {
  const found = [];
  function walk(path) {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) walk(child);
      else if (entry.name.endsWith('.class') && readFileSync(child).includes(Buffer.from(token)))
        found.push(relative(dir, child).replaceAll('\\', '/'));
    }
  }
  walk(dir);
  return found.sort();
}
try {
  const archiveFiles = join(work, 'files');
  run('7z', ['x', '-y', `-o${archiveFiles}`, installer, '-ir!*.jar']);
  const helpDir = join(work, 'help');
  run('7z', [
    'e',
    '-y',
    `-o${helpDir}`,
    installer,
    'XTeaDriverInstaller230127/Files/help/Table.HTML',
  ]);
  const help = join(helpDir, 'Table.HTML');
  assert.equal(sha(help), 'fa8ae51661695c93d100a051a5c20b6e437792d7994a801a3559fe3d4a71e84c');
  const jars = join(archiveFiles, 'XTeaDriverInstaller230127', 'Files');
  const driver = join(jars, 'xteadrv.jar'),
    editor = join(jars, 'xteaedt.jar');
  assert.equal(sha(driver), '3b4c39c49dc4aa1c816570e80fb27e4c50bf99652f51e20a7cdc06f398d83754');
  assert.equal(sha(editor), '6cd8976a67c6ff4a44a712ba4a3fcb4ffd899f20a0f533c9dea282e599d24c1e');
  const jarHashes = Object.fromEntries(
    readdirSync(jars)
      .filter((name) => name.endsWith('.jar'))
      .sort()
      .map((name) => [name, sha(join(jars, name))]),
  );
  const driverClasses = join(work, 'driver-classes'),
    editorClasses = join(work, 'editor-classes');
  run('7z', ['x', '-y', `-o${driverClasses}`, driver]);
  run('7z', ['x', '-y', `-o${editorClasses}`, editor]);
  for (const token of ['RangeKey', 'ActiveWhere', 'calculateExpireValue'])
    assert.deepEqual(
      classes(driverClasses, token),
      ['xeadDriver/XFUtility.class'],
      `Driver class inventory: ${token}`,
    );
  for (const token of ['RangeKey', 'ActiveWhere'])
    assert.deepEqual(
      classes(editorClasses, token),
      ['xeadEditor/DialogCreateTable.class', 'xeadEditor/Editor$MainTreeNode.class'],
      `Editor class inventory: ${token}`,
    );
  const utilityCode = run(exe('javap'), ['-c', '-p', '-classpath', driver, 'xeadDriver.XFUtility']);
  assert.match(utilityCode, /static java\.lang\.Object calculateExpireValue\(/);
  assert.doesNotMatch(utilityCode, /invoke\w+[^\r\n]*\/\/ Method calculateExpireValue:/);
  for (const className of ['xeadEditor.DialogCreateTable', 'xeadEditor.Editor$MainTreeNode']) {
    const lines = run(exe('javap'), ['-c', '-p', '-classpath', editor, className]).split(/\r?\n/);
    for (const token of ['RangeKey', 'ActiveWhere']) {
      const index = lines.findIndex((line) => line.endsWith(`// String ${token}`));
      assert(index >= 0, `${className}: missing ${token}`);
      assert.match(lines[index + 1], /\/\/ String\s*$/); // empty value
      assert.match(lines[index + 2], /\/\/ InterfaceMethod org\/w3c\/dom\/Element\.setAttribute:/);
    }
  }
  const output = join(work, 'probe-classes');
  mkdirSync(output);
  const cp = join(jars, '*');
  run(exe('javac'), [
    '-J-Dfile.encoding=UTF-8',
    '-encoding',
    'UTF-8',
    '-cp',
    cp,
    '-d',
    output,
    harness,
  ]);
  const raw = run(exe('java'), [
    '-Djava.awt.headless=true',
    '-Dfile.encoding=UTF-8',
    `-Dderby.stream.error.file=${join(work, 'derby.log')}`,
    '-cp',
    [output, cp].join(delimiter),
    'xeadDriver.RangeKeyProbe',
  ]);
  const observations = {};
  for (const line of raw.split(/\r?\n/))
    if (line.startsWith('U04|')) {
      const split = line.indexOf('|', 4),
        key = line.slice(4, split);
      assert(split > 4 && !(key in observations), 'duplicate or malformed probe result');
      observations[key] = line.slice(split + 1);
    }
  const primary =
    "3 [10:Y:0, 20:N:0, 30:Y:0] [SQL:select ENTITY,STARTNO,ENDVAL,STATUS,TITLE from RANGES where ENTITY = 'A' order by STARTNO]";
  const refs = {
    EXACT:
      "1 true inactive:98:0 [SQL:select ID,ENTITY,ATNO from SOURCES where ID = 'EXACT', EVENT:primary, EVENT:before, SQL:select TITLE,ENDVAL,ENTITY,STARTNO from RANGES where ENTITY='A' and STARTNO=20, EVENT:after, EVENT:done]",
    BETWEEN:
      "1 true :0:0 [SQL:select ID,ENTITY,ATNO from SOURCES where ID = 'BETWEEN', EVENT:primary, EVENT:before, SQL:select TITLE,ENDVAL,ENTITY,STARTNO from RANGES where ENTITY='A' and STARTNO=15, EVENT:done]",
    FIRST:
      "1 true first:99:0 [SQL:select ID,ENTITY,ATNO from SOURCES where ID = 'FIRST', EVENT:primary, EVENT:before, SQL:select TITLE,ENDVAL,ENTITY,STARTNO from RANGES where ENTITY='A' and STARTNO=10, EVENT:after, EVENT:done]",
  };
  const partial =
    "first [SQL:select ID,ENTITY,ATNO from SOURCES where ID = 'FIRST', EVENT:primary, EVENT:before, SQL:select TITLE,ENDVAL,ENTITY from RANGES where ENTITY='A', EVENT:after, EVENT:done]";
  const expected = {
    'helper-active-10': '30',
    'helper-active-20': '30',
    'helper-active-30': 'null',
    'helper-unfiltered-10': '20',
    'helper-physical-second': '30',
    'helper-null-ENTITY': 'NullPointerException',
    'helper-null-STARTNO': 'NullPointerException',
    'plain-primary': primary,
    ...Object.fromEntries(Object.entries(refs).map(([id, value]) => [`plain-ref-${id}`, value])),
    'annotated-primary': primary,
    ...Object.fromEntries(
      Object.entries(refs).map(([id, value]) => [`annotated-ref-${id}`, value]),
    ),
    'partial-STARTNO': partial,
    'partial-STARTNO(D)': partial,
    version: '1.3.36',
  };
  assert.deepEqual(observations, expected, 'original binary observations changed');
  for (const [name, hash] of Object.entries(jarHashes))
    assert.equal(sha(join(jars, name)), hash, `extracted JAR changed: ${name}`);
  console.log(
    JSON.stringify(
      {
        format: 'xtea-u04-original-probe',
        work,
        installerSha256: before[installer],
        driverSha256: sha(driver),
        editorSha256: sha(editor),
        helpSha256: sha(help),
        harnessSha256: sha(harness),
        java: run(exe('java'), ['-version']).trim(),
        observations,
        scope:
          'injected Session/instance, fresh Derby; no original GUI, user data, or application execution',
      },
      null,
      2,
    ),
  );
} finally {
  for (const path of protectedFiles)
    assert.equal(sha(path), before[path], `original changed: ${path}`);
}
