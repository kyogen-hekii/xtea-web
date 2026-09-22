import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getQuickJS } from 'quickjs-emscripten';
import {
  numberProvenanceFixedExpectations,
  validateNumberProvenanceNativeInventory,
} from './number-provenance-inventory';

// Research only: Java is the compatibility oracle, never an ordinary Web dependency.
const [labArg, sourceArg, outputArg] = process.argv.slice(2);
if (!labArg || !sourceArg || !outputArg)
  throw new Error(
    'Usage: tsx tools/verify-number-provenance.ts <XTeaLab> <pinned Driver root> <output.json>',
  );

const lab = resolve(labArg);
const sourceRoot = resolve(sourceArg);
const sourceDirectory = sourceRoot.endsWith(join('src', 'xeadDriver'))
  ? sourceRoot
  : join(sourceRoot, 'src', 'xeadDriver');
const output = resolve(outputArg);
const work = mkdtempSync(join(tmpdir(), 'xtea-number-provenance-'));
const classes = join(work, 'classes');
mkdirSync(classes);
mkdirSync(dirname(output), { recursive: true });
const hash = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
const harness = fileURLToPath(
  new URL('./reference-probe/NumberProvenanceProbe.java', import.meta.url),
);
const verifierSource = fileURLToPath(import.meta.url);
const inventoryChecker = fileURLToPath(
  new URL('./number-provenance-inventory.ts', import.meta.url),
);
const repositoryRoot = resolve(dirname(harness), '..', '..');
const webSourceNames = [
  'packages/model/src/execution.ts',
  'packages/storage/src/application-execution.ts',
  'packages/storage/src/application-rule-execution.ts',
  'packages/storage/src/application-runtime.ts',
  'packages/storage/src/application-script-environment.ts',
];
const webSources = Object.fromEntries(
  webSourceNames.map((name) => [name, hash(join(repositoryRoot, name))]),
);
const priorU17Evidence = 'docs/inventory/xf300-key-boxing-blocker.json';
const priorU17EvidenceHash = hash(join(repositoryRoot, priorU17Evidence));
const rawOutput = join(work, 'native-raw.json');
const dependencyPath = join(lab, 'driver', '*');
const toolPath = (name: string) =>
  join(lab, 'runtime', 'bin', name + (process.platform === 'win32' ? '.exe' : ''));

function run(tool: string, args: string[]) {
  const result = spawnSync(toolPath(tool), args, {
    cwd: work,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(tool + ' exited ' + result.status + ':\n' + result.stdout + result.stderr);
  return { stdout: result.stdout.trim(), stderr: result.stderr.trim() };
}

const sourceNames = ['Session.java', 'XF000.java', 'XF300.java', 'XFUtility.java'];
const helpNames = ['Function000.HTML', 'Function300.HTML', 'Instance.HTML'];
const sources = Object.fromEntries(
  sourceNames.map((name) => [name, hash(join(sourceDirectory, name))]),
);
const help = Object.fromEntries(
  helpNames.map((name) => [name, hash(join(lab, 'driver', 'help', name))]),
);
const jar = join(lab, 'driver', 'xteadrv.jar');
const jarHash = hash(jar);
const harnessHash = hash(harness);
const verifierHash = hash(verifierSource);
const inventoryCheckerHash = hash(inventoryChecker);

const compile = run('javac', [
  '-J-Dfile.encoding=UTF-8',
  '-encoding',
  'UTF-8',
  '-cp',
  dependencyPath,
  '-d',
  classes,
  harness,
]);
const oracle = run('java', [
  '-Djava.awt.headless=true',
  '-Dfile.encoding=UTF-8',
  '-Dderby.stream.error.file=' + join(work, 'derby.log'),
  '-cp',
  [classes, dependencyPath].join(delimiter),
  'NumberProvenanceProbe',
  rawOutput,
]);

const native = validateNumberProvenanceNativeInventory(JSON.parse(readFileSync(rawOutput, 'utf8')));

const QuickJS = await getQuickJS();
const vm = QuickJS.newContext();
let webQuickJS: Record<string, unknown>;
try {
  const evaluated = vm.evalCode(`JSON.stringify({
    sameValue: 0 === 0.0 && 0 === Number(0) && 0 === parseInt('0',10) && 0 === parseFloat('0') && 0 === (1-1),
    values: {
      integerLiteral: 0,
      decimalLiteral: 0.0,
      NumberZero: Number(0),
      parseIntZero: parseInt('0',10),
      parseFloatZero: parseFloat('0'),
      subtractionZero: 1-1,
      negativeZero: -0
    },
    types: [typeof 0, typeof 0.0, typeof Number(0), typeof parseInt('0',10), typeof parseFloat('0'), typeof (1-1)],
    strings: [String(0), String(0.0), String(Number(0)), String(parseInt('0',10)), String(parseFloat('0')), String(1-1)],
    negativeZeroObservable: Object.is(-0,-0) && !Object.is(-0,0),
    externalInteger: JSON.parse('{"value":0}'),
    externalDecimal: JSON.parse('{"value":0.0}'),
    externalRoundTrips: [JSON.stringify(JSON.parse('{"value":0}')),JSON.stringify(JSON.parse('{"value":0.0}'))],
    unsafeExternalNumber: JSON.parse('9007199254740993')
  })`);
  if (evaluated.error) {
    const error = vm.dump(evaluated.error);
    evaluated.error.dispose();
    throw new Error('QuickJS counterexample failed: ' + JSON.stringify(error));
  }
  try {
    webQuickJS = JSON.parse(vm.getString(evaluated.value));
  } finally {
    evaluated.value.dispose();
  }
} finally {
  vm.dispose();
}
const values = webQuickJS.values as Record<string, number>;
if (
  !webQuickJS.sameValue ||
  Object.values(values).some((value) => value !== 0) ||
  JSON.stringify(webQuickJS.externalRoundTrips) !==
    JSON.stringify(['{"value":0}', '{"value":0}']) ||
  webQuickJS.unsafeExternalNumber !== 9007199254740992
)
  throw new Error('QuickJS/JSON collapse counterexample changed unexpectedly');

for (const name of sourceNames)
  if (hash(join(sourceDirectory, name)) !== sources[name])
    throw new Error('Original source changed: ' + name);
for (const name of helpNames)
  if (hash(join(lab, 'driver', 'help', name)) !== help[name])
    throw new Error('Original help changed: ' + name);
for (const name of webSourceNames)
  if (hash(join(repositoryRoot, name)) !== webSources[name])
    throw new Error('Web source changed while probing: ' + name);
if (hash(join(repositoryRoot, priorU17Evidence)) !== priorU17EvidenceHash)
  throw new Error('Prior U17 evidence changed while probing');
if (hash(jar) !== jarHash) throw new Error('Original Driver JAR changed');
if (hash(harness) !== harnessHash) throw new Error('Probe changed while executing');
if (hash(verifierSource) !== verifierHash) throw new Error('Verifier changed while executing');
if (hash(inventoryChecker) !== inventoryCheckerHash)
  throw new Error('Inventory checker changed while executing');

const result = {
  format: 'xtea-number-provenance-reference',
  version: 1,
  status: 'implementation-blocked',
  environment: {
    platform: process.platform,
    architecture: process.arch,
    javaRelease: readFileSync(join(lab, 'runtime', 'release'), 'utf8').trim(),
    quickjsPackage: JSON.parse(
      readFileSync(resolve('node_modules/quickjs-emscripten/package.json'), 'utf8'),
    ).version,
  },
  hashes: {
    probe: harnessHash,
    verifier: verifierHash,
    inventoryChecker: inventoryCheckerHash,
    driverJar: jarHash,
    sources,
    help,
    webSources,
    priorU17Evidence: {
      path: priorU17Evidence,
      sha256: priorU17EvidenceHash,
    },
  },
  originalFilesUnchanged: true,
  verifier: {
    compileExit: 0,
    compileWarnings: compile.stderr,
    oracleExit: 0,
    oracleWarnings: oracle.stderr,
    inventoryCasesPinned: native.caseCount,
    assertions: numberProvenanceFixedExpectations.length,
    otherObservations: native.caseCount - numberProvenanceFixedExpectations.length,
  },
  native,
  webQuickJS,
  contract: {
    status: 'proposal-not-implemented',
    observedKinds: [
      'java.lang.Integer',
      'java.lang.Double',
      'java.lang.Long',
      'java.math.BigDecimal',
      'java.lang.String',
      'null',
    ],
    classSensitiveRule:
      'The source Java class is part of a parameter value at Java Map/function boundaries; equal numeric values do not reconstruct it.',
    hostBoundary:
      'DB/native values derive provenance from the JDBC value or documented field conversion. Exact Long text is retained until an ordinary JavaScript numeric operator converts it.',
    mapBoundary:
      'put/get/putAll preserve the stored class; replacement replaces it and clear removes it.',
    externalJsonBoundary:
      'An untagged JSON number has unknown Java provenance. Lexical 0 versus 0.0 is not guessed after JSON.parse.',
    scriptBoundary:
      'Nashorn boxing depends on expression and compiled context: a mixed function return and parameter arithmetic are Double even when the executed operands are integer, while a global branch and direct subtraction can be Integer.',
    requiredWebProperties: [
      'No metadata in user keys or ordinary nested values',
      'No change to typeof, arithmetic, strict equality, stringification, Map identity, numeric value, rounding or precision',
      'Metadata survives ScriptMap replacement/copy/call and source-typed DB/native row transitions',
      'Unknown external provenance is explicit at class-sensitive controls rather than inferred from numeric shape',
    ],
  },
  blocker: {
    currentBridge:
      'application-script-environment.ts serializes ScriptMap/control values with JSON.stringify; RuleExecution and ScriptExecution parse those JSON strings.',
    counterexample:
      "QuickJS and JSON expose identical number 0 for 0, 0.0, Number(0), parseInt('0'), parseFloat('0') and 1-1, while Nashorn boxes them into different classes in the measured contexts.",
    whySidecarAloneIsInsufficient:
      'A host sidecar can preserve known DB/native/input tags, but no ECMAScript operation can recover the Nashorn class of an already-collapsed primitive. Value-, zero-, text- and safe-integer tests would be forbidden reconstruction heuristics.',
    implementationOptionsRequiringSeparateAuthorization: [
      'A semantics-preserving whole-script shadow compiler covering variables, functions, control flow, arrays/objects, eval and all supported APIs, validated against Nashorn compilation contexts',
      'A Java-free engine/provider that exposes and preserves the required Nashorn-compatible numeric provenance without changing ECMAScript-visible behavior',
    ],
    rejectedPartialPatches: [
      'Tag numeric literal tokens only',
      'Treat integer-looking values or all zeroes as Integer',
      'Use JSON lexical spelling after parsing',
      'Wrap numbers in objects or reserve user-visible keys',
      'Approximate comparisons or stringify numbers',
    ],
  },
  evidenceLimits: [
    'The isolated probe executes Nashorn Object conversion, real Java HashMap operations and a temporary Derby DB. Its CallBoundary is a callFunction-equivalent forwarder, not the original Driver Session implementation.',
    'The NATIVE_* XF300-style row values restate the pinned source conversions; the original XF300 column conversion method is not executed by this probe.',
    'The prior U17 probe used real Nashorn, XF300 and Session methods with explicit injections and headless interruption; it was not an original GUI measurement. Its raw RETURN_CODE 00/exception outcomes remain evidence, while interrupted final 01/99 continuations and transaction effects remain unobserved/source-derived.',
    'JAR/source hashes prove that inspected inputs were unchanged. They do not prove that every original method ran or that binary 1.3.36 equals pinned source 1.3.34 for these 110 cases.',
    'Exactly 110 family/id observations are pinned. Only 39 have fixed Java class/value assertions; the other 71 are retained observations, not expanded semantic assertions.',
    'No original GUI or project was opened and no original file was written.',
    'Nashorn ECMA 5.1 behavior outside the enumerated cases is not promoted to a language-wide guarantee.',
    'The contract and architecture options are proposals, not an implementation or approval. R17 key input remains parked and U17 remains unresolved.',
  ],
};
writeFileSync(output, JSON.stringify(result, null, 2) + '\n');
console.log(
  JSON.stringify({
    output,
    nativeCases: native.caseCount,
    assertions: result.verifier.assertions,
    originalFilesUnchanged: result.originalFilesUnchanged,
    status: result.status,
  }),
);
