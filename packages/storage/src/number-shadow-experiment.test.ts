import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { getQuickJS } from 'quickjs-emscripten';
import {
  compileShadowSubset,
  runPlainSubset,
  runShadowSubset,
  UnsupportedShadowSyntax,
} from '../../../tools/number-shadow-experiment';
import {
  shadowNativeFixed,
  shadowNativeIds,
  validateShadowNative,
  type ShadowNativeCase,
} from '../../../tools/number-shadow-native-inventory';

const document = JSON.parse(
  readFileSync(resolve('docs/inventory/number-shadow-oracle.json'), 'utf8'),
) as {
  native: unknown;
  inputSha256: Record<string, string>;
  nativeObservations: number;
  independentFixedAssertions: number;
  isolatedExtendedCasesMatched: number;
};
const native = validateShadowNative(document.native);
const byId = (id: string): ShadowNativeCase => {
  const item = native.cases.find((value) => value.id === id);
  if (!item) throw new Error('missing reference: ' + id);
  return item;
};

/** Execute the original global script without the compiler's acceptance guard. */
async function runOriginalGlobal(source: string) {
  const vm = (await getQuickJS()).newContext();
  const observations: { id: string; type: string; value: unknown }[] = [];
  try {
    const capture = vm.newFunction('capture', (id, value) => {
      observations.push({ id: vm.getString(id), type: vm.typeof(value), value: vm.dump(value) });
      return vm.undefined;
    });
    vm.setProp(vm.global, 'capture', capture);
    capture.dispose();
    const result = vm.evalCode(source);
    if (result.error) {
      const error = vm.dump(result.error);
      result.error.dispose();
      return { observations, error };
    }
    result.value.dispose();
    return { observations, error: null };
  } finally {
    vm.dispose();
  }
}

const readOnlyGlobals = [
  { name: 'Infinity', type: 'number', value: Infinity },
  { name: 'NaN', type: 'number', value: NaN },
  { name: 'undefined', type: 'undefined', value: undefined },
] as const;

test('RV-01 surveys non-configurable read-only globals in the pristine QuickJS context', async () => {
  const vm = (await getQuickJS()).newContext();
  try {
    const result =
      vm.evalCode(`JSON.stringify(Object.getOwnPropertyNames(globalThis).filter(name => {
      const d=Object.getOwnPropertyDescriptor(globalThis,name);
      return !d.configurable && (Object.hasOwn(d,'value') ? !d.writable : !d.set);
    }).sort())`);
    if (result.error) {
      const error = vm.dump(result.error);
      result.error.dispose();
      throw new Error('QuickJS global descriptor survey failed: ' + JSON.stringify(error));
    }
    try {
      expect(JSON.parse(vm.getString(result.value))).toEqual(['Infinity', 'NaN', 'undefined']);
    } finally {
      result.value.dispose();
    }
  } finally {
    vm.dispose();
  }
});

test('the native reference retains exact input hashes, 79 IDs and 28 independent fixed assertions', () => {
  expect([
    document.nativeObservations,
    document.independentFixedAssertions,
    document.isolatedExtendedCasesMatched,
  ]).toEqual([79, 28, 28]);
  expect(shadowNativeIds).toHaveLength(79);
  expect(new Set(shadowNativeIds).size).toBe(79);
  expect(shadowNativeFixed).toHaveLength(28);
  for (const [path, expected] of Object.entries(document.inputSha256)) {
    expect(
      createHash('sha256')
        .update(readFileSync(resolve(path)))
        .digest('hex'),
    ).toBe(expected);
  }
  const duplicate = structuredClone(native);
  duplicate.cases[1] = { ...duplicate.cases[0]! };
  expect(() => validateShadowNative(duplicate)).toThrow(/ID\/order mismatch/);
  const truncated = structuredClone(native);
  truncated.cases.pop();
  expect(() => validateShadowNative(truncated)).toThrow(/exactly 79/);
  const wrongClass = structuredClone(native);
  wrongClass.cases.find((item) => item.id === 'array-signed-zero')!.javaClass = 'java.lang.Double';
  expect(() => validateShadowNative(wrongClass)).toThrow(/invalid Double bits|fixed assertion/);
  const wrongBits = structuredClone(native);
  wrongBits.cases.find((item) => item.id === 'negative-zero')!.doubleBits = '0000000000000000';
  expect(() => validateShadowNative(wrongBits)).toThrow(/fixed assertion failed: negative-zero/);
  const wrongType = structuredClone(native);
  wrongType.cases.find((item) => item.id === 'literal-integer')!.scriptType = 'object';
  expect(() => validateShadowNative(wrongType)).toThrow(/invalid native class\/script type/);
});

test.each(readOnlyGlobals)(
  'RV-01 rejects a top-level var declaration of read-only global $name before either consumer runs',
  async ({ name, type, value }) => {
    const source = `capture('before',1); var ${name}=0; capture('observed',${name});`;
    const original = await runOriginalGlobal(source);
    expect(original.error).toBeNull();
    expect(original.observations).toEqual([
      { id: 'before', type: 'number', value: 1 },
      { id: 'observed', type, value },
    ]);
    expect(() => compileShadowSubset(source)).toThrow(UnsupportedShadowSyntax);
    await expect(runPlainSubset(source)).rejects.toBeInstanceOf(UnsupportedShadowSyntax);
    await expect(runShadowSubset(source)).rejects.toBeInstanceOf(UnsupportedShadowSyntax);
  },
);

test.each(readOnlyGlobals)(
  'RV-01 rejects top-level function declaration of read-only global $name',
  async ({ name }) => {
    const source = `function ${name}(){return 0;} capture('observed',${name}());`;
    const original = await runOriginalGlobal(source);
    expect(original.error).toMatchObject({ name: 'TypeError' });
    expect(original.observations).toEqual([]);
    expect(() => compileShadowSubset(source)).toThrow(UnsupportedShadowSyntax);
    await expect(runPlainSubset(source)).rejects.toBeInstanceOf(UnsupportedShadowSyntax);
    await expect(runShadowSubset(source)).rejects.toBeInstanceOf(UnsupportedShadowSyntax);
  },
);

test.each(readOnlyGlobals)(
  'RV-01 preserves function-local shadowing of $name for variables and parameters',
  async ({ name }) => {
    for (const [source, javaClass] of [
      [
        `function local(){var ${name}=0.0;return ${name};} capture('local',local());`,
        'java.lang.Double',
      ],
      [`function local(${name}){return ${name};} capture('local',local(7));`, 'java.lang.Integer'],
    ] as const) {
      const plain = await runPlainSubset(source);
      const shadow = await runShadowSubset(source);
      expect(shadow[0]?.javaClass).toBe(javaClass);
      expect(shadow.map(({ javaClass: _javaClass, ...ordinary }) => ordinary)).toEqual(plain);
    }
  },
);

test.each(readOnlyGlobals)(
  'RV-01 rejects hoisted read-only global $name declarations inside a branch',
  async ({ name }) => {
    const source = `if(true){var ${name}=0;}else{} capture('observed',${name});`;
    expect(() => compileShadowSubset(source)).toThrow(UnsupportedShadowSyntax);
    await expect(runPlainSubset(source)).rejects.toBeInstanceOf(UnsupportedShadowSyntax);
    await expect(runShadowSubset(source)).rejects.toBeInstanceOf(UnsupportedShadowSyntax);
  },
);

test.each(['capture', 'Number', 'String', 'Object', 'globalThis'])(
  'existing wrapper-global guard still rejects var and function declarations of %s',
  async (name) => {
    for (const source of [`var ${name}=0;`, `function ${name}(){return 0;}`]) {
      expect(() => compileShadowSubset(source)).toThrow(UnsupportedShadowSyntax);
      await expect(runPlainSubset(source)).rejects.toBeInstanceOf(UnsupportedShadowSyntax);
      await expect(runShadowSubset(source)).rejects.toBeInstanceOf(UnsupportedShadowSyntax);
    }
  },
);

test.each([
  ['number-shadow-cases.es5', 29],
  ['number-shadow-variant.es5', 18],
] as const)(
  'the bounded shadow compiler matches the native %s and leaves ordinary QuickJS values unchanged',
  async (file, count) => {
    const source = readFileSync(resolve('tools/reference-probe', file), 'utf8');
    const compiled = await runShadowSubset(source);
    const plain = await runPlainSubset(source);
    expect(compiled).toHaveLength(count);
    expect(compiled.map(({ javaClass: _javaClass, ...ordinary }) => ordinary)).toEqual(plain);
    for (const actual of compiled) {
      const expected = byId(actual.id);
      expect(actual.javaClass, actual.id).toBe(expected.javaClass);
      expect(actual.scriptType, actual.id).toBe(expected.scriptType);
      if (typeof actual.value === 'number') {
        expect(Object.is(actual.value, Number(expected.javaText)), actual.id).toBe(true);
        expect(actual.negativeZero, actual.id).toBe(expected.doubleBits === '8000000000000000');
      } else expect(String(actual.value), actual.id).toBe(expected.javaText);
    }
  },
);

test.each([
  ['direct eval', "capture('before',0); eval('0');"],
  ['host call', "capture('before',0); instance.executeScript('0');"],
  ['object mutation', "var object={value:0}; object.value=0.0; capture('after',object.value);"],
  ['array mutation', "var array=[0]; array[0]=0.0; capture('after',array[0]);"],
  ['alias', "var array=[0]; var alias=array; capture('after',alias[0]);"],
  ['unchecked int arithmetic', "var number=1; capture('after',number+number);"],
  ['overflow', "capture('after',2147483647+1);"],
  ['global wrapper shadow', "var Object=0; capture('after',Object);"],
  ['metadata collision', "var __u17host=0; capture('after',__u17host);"],
  ['global dynamic arithmetic', "var n=0; if(true){n=0;}else{n='text';} capture('after',n+0.0);"],
  ['side-effect argument', "function identity(v){return v;} capture('after',identity(Number(0)));"],
  ['unsupported loop', "capture('before',0); while(true){}"],
  [
    'function declaration in branch',
    "if(true){function f(){return 0;}}else{} capture('after',f());",
  ],
] as const)('the research compiler rejects %s before execution', async (_label, source) => {
  expect(() => compileShadowSubset(source)).toThrow(UnsupportedShadowSyntax);
  await expect(runShadowSubset(source)).rejects.toBeInstanceOf(UnsupportedShadowSyntax);
});

test('the actual extended native script is rejected rather than partially executed by the subset compiler', async () => {
  const source = readFileSync(resolve('tools/reference-probe/number-shadow-extended.es5'), 'utf8');
  expect(() => compileShadowSubset(source)).toThrow(UnsupportedShadowSyntax);
  await expect(runShadowSubset(source)).rejects.toBeInstanceOf(UnsupportedShadowSyntax);
});

test('native signed-zero array behavior conflicts with unchanged ordinary QuickJS values', async () => {
  // Native executes the original script in two fresh engines; both record +0
  // after assigning -0 to an int array. Direct -0 still has -Infinity reciprocal.
  expect(byId('scalar-signed-reciprocal')).toMatchObject({
    javaText: '-Infinity',
    doubleBits: 'fff0000000000000',
  });
  expect(byId('array-signed-zero')).toMatchObject({
    javaClass: 'java.lang.Integer',
    javaText: '0',
  });
  expect(byId('array-signed-reciprocal')).toMatchObject({
    javaText: 'Infinity',
    doubleBits: '7ff0000000000000',
  });
  const vm = (await getQuickJS()).newContext();
  try {
    const value = vm.evalCode('var a=[1];a[1]=-0;1/a[1]');
    if (value.error) {
      value.error.dispose();
      throw new Error('QuickJS test failed');
    }
    try {
      expect(vm.getNumber(value.value)).toBe(-Infinity);
    } finally {
      value.value.dispose();
    }
  } finally {
    vm.dispose();
  }
});

test('the native Java HashMap separates boxed numeric keys but an ordinary ECMAScript Map does not', async () => {
  expect(byId('java-numeric-keys-size').javaText).toBe('2');
  expect(byId('java-numeric-keys-integer').javaText).toBe('integer');
  expect(byId('java-numeric-keys-double').javaText).toBe('double');
  const vm = (await getQuickJS()).newContext();
  try {
    const value = vm.evalCode("var m=new Map();m.set(0,'integer');m.set(0.0,'double');m.size");
    if (value.error) {
      value.error.dispose();
      throw new Error('QuickJS Map test failed');
    }
    try {
      expect(vm.getNumber(value.value)).toBe(1);
    } finally {
      value.value.dispose();
    }
  } finally {
    vm.dispose();
  }
});
