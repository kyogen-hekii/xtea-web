import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  getQuickJS,
  newAsyncContext,
  type QuickJSContext,
  type QuickJSHandle,
} from 'quickjs-emscripten';
import {
  numberProvenanceFixedExpectations,
  validateNumberProvenanceNativeInventory,
  type NumberProvenanceNativeCase,
} from './number-provenance-inventory';

// Research only. QuickJS's private WASM representation is NOT a supported provider API.
// This experiment asks whether exposing its current storage tag could replace a Nashorn
// provenance engine. It neither changes the runtime nor adds metadata to guest values.
type Observation = {
  family: string;
  id: string;
  candidateClass: string | null;
  value: number | string | null;
  negativeZero: boolean;
  scriptType: string;
  zeroSign: string;
  rawWords?: [number, number];
};

type MemoryContext = { module: { HEAPU8: Uint8Array } };

function words(vm: QuickJSContext, handle: QuickJSHandle): [number, number] {
  // 0.32.0 release WASM stores the JSValue in eight little-endian bytes. Check
  // signatures below before using this private detail; never copy it to production.
  const memory = (vm as unknown as MemoryContext).module.HEAPU8;
  const pointer = handle.value;
  if (!memory || !Number.isSafeInteger(pointer) || pointer < 0 || pointer + 8 > memory.byteLength)
    throw new Error('Unsupported QuickJS WASM JSValue representation');
  const view = new DataView(memory.buffer, memory.byteOffset, memory.byteLength);
  return [view.getUint32(pointer, true), view.getUint32(pointer + 4, true)];
}

function unwrap(vm: QuickJSContext, result: ReturnType<QuickJSContext['evalCode']>) {
  if (result.error) {
    const error = vm.dump(result.error);
    result.error.dispose();
    throw new Error('QuickJS probe: ' + JSON.stringify(error));
  }
  return result.value;
}

function checkRepresentation(vm: QuickJSContext) {
  const signatures = ['0', '-1', '0.5', '-0'].map((code) => {
    const handle = unwrap(vm, vm.evalCode(code));
    try {
      return words(vm, handle);
    } finally {
      handle.dispose();
    }
  });
  if (
    signatures[0]![0] !== 0 ||
    signatures[0]![1] !== 0 ||
    signatures[1]![0] !== 0xffffffff ||
    signatures[1]![1] !== 0 ||
    signatures[2]![1] === 0 ||
    signatures[3]![1] === 0
  )
    throw new Error('QuickJS JSValue layout changed; provider experiment is not interpretable');
}

function capture(vm: QuickJSContext, output: Observation[]) {
  const fn = vm.newFunction('__capture', (family, id, value, scriptType, zeroSign) => {
    const type = vm.typeof(value);
    let candidateClass: string | null = null;
    let result: number | string | null = null;
    let rawWords: [number, number] | undefined;
    let negativeZero = false;
    if (type === 'number') {
      rawWords = words(vm, value);
      // Hypothesis UNDER TEST, not a rule for application code: native integer
      // JSValue tag -> Integer, floating tag -> Double. No token/value inspection.
      candidateClass = rawWords[1] === 0 ? 'java.lang.Integer' : 'java.lang.Double';
      result = vm.getNumber(value);
      negativeZero = Object.is(result, -0);
    } else if (type === 'string') {
      candidateClass = 'java.lang.String';
      result = vm.getString(value);
    } else if (type === 'object' && vm.dump(value) === null) {
      candidateClass = 'null';
    }
    output.push({
      family: vm.getString(family),
      id: vm.getString(id),
      candidateClass,
      value: result,
      negativeZero,
      scriptType: vm.getString(scriptType),
      zeroSign: vm.getString(zeroSign),
      ...(rawWords ? { rawWords } : {}),
    });
    return vm.undefined;
  });
  vm.setProp(vm.global, '__capture', fn);
  fn.dispose();
}

/** Extract exactly the original oracle script, not reconstructed expressions. */
function oracleScript(javaSource: string) {
  const start = javaSource.indexOf(
    '    return String.join("\\n", Arrays.asList(',
    javaSource.indexOf('  private static String script()'),
  );
  const end = javaSource.indexOf('\n    ));', start);
  if (start < 0 || end < 0) throw new Error('Oracle script structure changed');
  const body = javaSource.slice(start, end).split(/\r?\n/).slice(1);
  return body
    .map((line) => {
      const literal = line.trim().replace(/,$/, '');
      if (!literal.startsWith('"') || !literal.endsWith('"'))
        throw new Error('Unexpected oracle script line');
      return JSON.parse(literal) as string;
    })
    .join('\n');
}

// An explicitly limited stand-in: the original oracle uses string keys, real Java
// HashMap and real JDBC; this JS Map implements only its string-key operations.
// Opaque Long/Decimal stand-ins model host objects and numeric coercion but do not
// claim to implement Java interop. DB-only observations are reported untested.
const harness = `
class TestHashMap {
  constructor(){this.data=new Map();}
  put(key,value){const old=this.get(key);this.data.set(key,value);return old;}
  get(key){return this.data.has(key)?this.data.get(key):null;}
  putAll(other){for(const [key,value] of other.data)this.put(key,value);}
  clear(){this.data.clear();}
}
const Java={type(name){if(name!=='java.util.HashMap')throw Error('unsupported host class');return TestHashMap;}};
const probe={capture:__capture};
const callBoundary={map:new TestHashMap(),getParmMap(){return this.map;},reset(){this.map.clear();},
  callFunction(id){__capture('map-call',id,this.map.get('VALUE'),'host-map-value','');}};
const hostText=new WeakMap();
class OpaqueHostNumber { constructor(text){hostText.set(this,text);} toString(){return hostText.get(this);} valueOf(){return Number(hostText.get(this));} }
const hostInteger=0, hostLong=new OpaqueHostNumber('0'),hostDouble=0,hostExactLong=new OpaqueHostNumber('9007199254740993');
const dbInteger=0,dbLongZero=new OpaqueHostNumber('0'),dbLongExact=new OpaqueHostNumber('9007199254740993'),dbDouble=0,dbDecimal=new OpaqueHostNumber('0.0');
`;

function comparison(observation: Observation, reference: NumberProvenanceNativeCase) {
  const classMatch =
    observation.candidateClass === null ? null : observation.candidateClass === reference.javaClass;
  let valueMatch: boolean | null = null;
  if (typeof observation.value === 'number') {
    const expected = Number(reference.javaText);
    valueMatch = Number.isFinite(expected) && Object.is(observation.value, expected);
  } else if (observation.candidateClass === 'java.lang.String')
    valueMatch = observation.value === reference.javaText;
  else if (observation.candidateClass === 'null') valueMatch = reference.javaClass === 'null';
  return {
    classMatch,
    valueMatch,
    scriptTypeMatch: observation.scriptType === reference.scriptType,
    zeroSignMatch: observation.zeroSign === reference.zeroSign,
  };
}

export async function runProviderProbe() {
  const document = JSON.parse(
    readFileSync(resolve('docs/inventory/number-provenance-reference.json'), 'utf8'),
  ) as { native: unknown; hashes: { probe: string } };
  const native = validateNumberProvenanceNativeInventory(document.native);
  const javaSource = readFileSync(resolve('tools/reference-probe/NumberProvenanceProbe.java'));
  if (createHash('sha256').update(javaSource).digest('hex') !== document.hashes.probe)
    throw new Error('Oracle probe differs from the pinned native reference');
  const script = oracleScript(javaSource.toString('utf8'));
  const vm = (await getQuickJS()).newContext();
  const actual: Observation[] = [];
  try {
    checkRepresentation(vm);
    capture(vm, actual);
    unwrap(vm, vm.evalCode(harness + '\n' + script)).dispose();
  } finally {
    vm.dispose();
  }
  const byId = new Map(actual.map((item) => [item.family + '/' + item.id, item]));
  if (byId.size !== actual.length) throw new Error('Duplicate candidate observations');
  const expectedScript = native.cases.filter((item) => item.family !== 'db-host');
  const missing = expectedScript.filter((item) => !byId.has(item.family + '/' + item.id));
  const expectedIds = new Set(expectedScript.map((item) => item.family + '/' + item.id));
  const extra = actual.filter((item) => !expectedIds.has(item.family + '/' + item.id));
  if (missing.length || extra.length)
    throw new Error('Candidate script inventory differs from native script inventory');
  const fixed = new Set(numberProvenanceFixedExpectations.map(([family, id]) => family + '/' + id));
  const cases = native.cases.map((reference) => {
    const key = reference.family + '/' + reference.id;
    const candidate = byId.get(key);
    return {
      id: key,
      fixed: fixed.has(key),
      expectedClass: reference.javaClass,
      expectedText: reference.javaText,
      candidate: candidate ?? null,
      comparison: candidate ? comparison(candidate, reference) : null,
    };
  });
  const fixedPassing = cases.filter(
    (item) =>
      item.fixed &&
      item.comparison?.classMatch === true &&
      item.comparison.valueMatch === true &&
      item.comparison.scriptTypeMatch &&
      item.comparison.zeroSignMatch,
  ).length;
  return {
    format: 'xtea-quickjs-tag-candidate',
    version: 1,
    // No case with unknown/unavailable provenance counts as a pass.
    status: fixedPassing === fixed.size ? 'fixed-suite-passed' : 'rejected',
    fixedPassing,
    nativeInventory: native.caseCount,
    fixedAssertions: fixed.size,
    scriptCases: actual.length,
    cases,
  };
}

/** Separate Asyncify experiment, not a product VM, transaction or browser recovery test. */
export async function runAsyncProviderProbe() {
  const vm = await newAsyncContext();
  const actual: Observation[] = [];
  let release!: () => void;
  let reached!: () => void;
  const paused = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const resume = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    checkRepresentation(vm);
    capture(vm, actual);
    const wait = vm.newAsyncifiedFunction('__wait', async () => {
      reached();
      await resume;
      return vm.undefined;
    });
    vm.setProp(vm.global, '__wait', wait);
    wait.dispose();
    const pending = vm.evalCodeAsync(`
      function record(id,v){__capture('async',id,v,typeof v,v===0?(1/v===Infinity?'positive':'negative'):'');}
      const a=0,b=0.0, key={}; const m=new Map([[key,b]]); const copy=new Map(m);
      record('before-int',a);record('before-double',b);__wait();
      record('after-int',a);record('after-double',copy.get(key));
      function dynamic(text){return (0,eval)(text);}
      record('dynamic-int',dynamic('0'));record('dynamic-double',dynamic('0.0'));
      record('direct-eval-double',eval('0.0'));
      record('external-json-int',JSON.parse('0'));record('external-json-double',JSON.parse('0.0'));
      record('nested', (function(x){return (function(y){return y;})(x);})(copy.get(key)));
      const host=new (class {toString(){return '9007199254740993'} valueOf(){return 9007199254740992}})();
      record('exact-host-operation',host+0);
      const numericKeys=new Map([[0,'original']]);numericKeys.set(0.0,'replaced');
      globalThis.__invariants=JSON.stringify({types:[typeof a,typeof b,typeof host], arithmetic:a+b, equal:a===b,
        strings:[String(a),String(b)], keyIdentity:copy.get(key)===b && !copy.has({}) && numericKeys.size===1 && numericKeys.get(-0)==='replaced',
        negativeZero:Object.is(-0,-0)&&!Object.is(-0,0),
        json:[JSON.stringify(JSON.parse('0')),JSON.stringify(JSON.parse('0.0'))],
        exactHost:String(host),hostArithmetic:host+0});
    `);
    const first = await Promise.race([
      paused.then(() => ({ kind: 'paused' as const })),
      pending.then((result) => ({ kind: 'finished' as const, result })),
    ]);
    if (first.kind === 'finished') {
      const detail = first.result.error ? vm.dump(first.result.error) : 'unexpected completion';
      (first.result.error ?? first.result.value).dispose();
      throw new Error('QuickJS async probe did not pause: ' + JSON.stringify(detail));
    }
    const beforeResume = actual.length;
    release();
    const result = await pending;
    if (result.error) {
      const error = vm.dump(result.error);
      result.error.dispose();
      throw new Error('QuickJS async probe: ' + JSON.stringify(error));
    }
    result.value.dispose();
    const invariantHandle = vm.getProp(vm.global, '__invariants');
    try {
      return {
        beforeResume,
        observations: actual,
        invariants: JSON.parse(vm.getString(invariantHandle)) as unknown,
      };
    } finally {
      invariantHandle.dispose();
    }
  } finally {
    release?.();
    vm.dispose();
  }
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  const report = await runProviderProbe();
  const asyncReport = await runAsyncProviderProbe();
  console.log(JSON.stringify({ ...report, async: asyncReport }, null, 2));
  // This is an acceptance-oriented probe, not just a successful execution of it.
  // A report with any mismatch or untested fixed case must never exit successfully.
  if (report.status !== 'fixed-suite-passed') process.exitCode = 1;
}
