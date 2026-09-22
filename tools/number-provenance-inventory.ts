import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type NumberProvenanceNativeCase = {
  family: string;
  id: string;
  javaClass: string;
  javaText: string;
  scriptType: string;
  zeroSign: string;
  transition: string;
  doubleBits?: string;
};

export type NumberProvenanceNativeOutput = {
  format: 'xtea-number-provenance-native-raw';
  version: 1;
  java: Record<string, string>;
  nashorn: Record<string, string>;
  caseCount: number;
  cases: NumberProvenanceNativeCase[];
};

// Pinned independently from the Java run being validated: this is the complete 94c5fe1 baseline.
export const expectedNumberProvenanceCaseIds = [
  'db-host/I',
  'db-host/L0',
  'db-host/LX',
  'db-host/D',
  'db-host/N',
  'db-host/NI',
  'db-host/NL',
  'db-host/ND',
  'db-host/NATIVE_INTEGER_LONG',
  'db-host/NATIVE_DOUBLE',
  'db-host/NATIVE_DECIMAL_DOUBLE',
  'db-host/NATIVE_NULL_INTEGER',
  'db-host/NATIVE_NULL_DOUBLE',
  'literal/null',
  'literal/integer-zero',
  'literal/decimal-zero',
  'literal/negative-zero',
  'literal/integer-one',
  'literal/decimal-one',
  'literal/negative-one',
  'boundary/int32-max',
  'boundary/int32-overflow',
  'boundary/unary-int32-min',
  'boundary/below-int32-min',
  'boundary/unsafe-literal-9007199254740993',
  'literal/fraction',
  'conversion/Number-zero',
  'conversion/Number-string-zero',
  'conversion/parseInt-zero',
  'conversion/parseFloat-zero',
  'conversion/Math-floor-zero',
  'conversion/Math-round-zero',
  'operator/subtract-zero',
  'operator/add-zero',
  'operator/multiply-zero',
  'operator/divide-one',
  'operator/remainder-zero',
  'operator/unary-plus-zero',
  'operator/unary-minus-zero',
  'operator/bitwise-zero',
  'operator/decimal-add-zero',
  'operator/decimal-subtract-zero',
  'variable/global-integer',
  'variable/global-double',
  'branch/global-mixed-true',
  'branch/global-mixed-false',
  'function/return-integer',
  'function/return-double',
  'function/identity-integer-first',
  'function/identity-double-second',
  'function/identity-double-third',
  'function/identity-integer-fourth',
  'function/mixed-return-true',
  'function/mixed-return-false',
  'function/mixed-local-true',
  'function/mixed-local-false',
  'function/parameter-subtract-int',
  'function/parameter-subtract-double',
  'function/parameter-plus-int',
  'function/parameter-plus-double',
  'storage/object-integer',
  'storage/object-double',
  'storage/mixed-array-integer-slot',
  'storage/mixed-array-double-slot',
  'map/get-integer',
  'map/get-double',
  'map/putAll-integer',
  'map/putAll-double',
  'map/replacement-double',
  'map/clear-missing',
  'map-put-get/literal-integer',
  'map-put-get/literal-double',
  'map-put-get/variable-double',
  'map-put-get/function-integer',
  'map-put-get/function-mixed-return',
  'map-put-get/subtraction',
  'map-put-get/map-get-integer',
  'map-put-get/map-get-double',
  'map-call/literal-integer',
  'map-call/literal-double',
  'map-call/negative-zero',
  'map-call/variable-double',
  'map-call/function-integer',
  'map-call/function-mixed-return',
  'map-call/subtraction',
  'map-call/putAll-double',
  'map-call/null',
  'map-call/string-zero',
  'map-call/exact-host-Long',
  'map-call/exact-db-Long',
  'host/Integer-identity',
  'host/Long-identity',
  'host/Double-identity',
  'host/Long-exact-identity',
  'host-operation/Long-zero-plus-zero',
  'host-operation/Long-zero-minus-zero',
  'host-operation/Long-exact-plus-zero',
  'host-map/Long-exact-map-get',
  'db-script/INTEGER-identity',
  'db-script/BIGINT-zero-identity',
  'db-script/BIGINT-exact-identity',
  'db-script/DOUBLE-zero-identity',
  'db-script/DECIMAL-zero-identity',
  'db-script/BIGINT-exact-plus-zero',
  'mutation/pre-increment',
  'mutation/post-increment-result',
  'mutation/post-increment-value',
  'mutation/double-pre-increment',
  'mutation/double-post-increment-result',
  'mutation/double-post-increment-value',
] as const;

export const numberProvenanceFixedExpectations = [
  ['literal', 'integer-zero', 'java.lang.Integer', '0'],
  ['literal', 'decimal-zero', 'java.lang.Double', '0.0'],
  ['literal', 'negative-zero', 'java.lang.Double', '-0.0'],
  ['boundary', 'int32-max', 'java.lang.Integer', '2147483647'],
  ['boundary', 'int32-overflow', 'java.lang.Double', '2.147483648E9'],
  ['boundary', 'unsafe-literal-9007199254740993', 'java.lang.Double', '9.007199254740992E15'],
  ['conversion', 'Number-zero', 'java.lang.Double', '0.0'],
  ['conversion', 'parseInt-zero', 'java.lang.Double', '0.0'],
  ['conversion', 'parseFloat-zero', 'java.lang.Double', '0.0'],
  ['operator', 'subtract-zero', 'java.lang.Integer', '0'],
  ['variable', 'global-double', 'java.lang.Double', '0.0'],
  ['branch', 'global-mixed-true', 'java.lang.Integer', '0'],
  ['function', 'mixed-return-true', 'java.lang.Double', '0.0'],
  ['function', 'parameter-subtract-int', 'java.lang.Double', '0.0'],
  ['storage', 'mixed-array-integer-slot', 'java.lang.Double', '0.0'],
  ['map', 'putAll-integer', 'java.lang.Integer', '0'],
  ['map', 'putAll-double', 'java.lang.Double', '0.0'],
  ['map', 'replacement-double', 'java.lang.Double', '0.0'],
  ['map', 'clear-missing', 'null', 'null'],
  ['map-call', 'literal-integer', 'java.lang.Integer', '0'],
  ['map-call', 'literal-double', 'java.lang.Double', '0.0'],
  ['map-call', 'negative-zero', 'java.lang.Double', '-0.0'],
  ['map-call', 'function-mixed-return', 'java.lang.Double', '0.0'],
  ['map-call', 'subtraction', 'java.lang.Integer', '0'],
  ['map-call', 'putAll-double', 'java.lang.Double', '0.0'],
  ['map-call', 'null', 'null', 'null'],
  ['map-call', 'string-zero', 'java.lang.String', '0'],
  ['map-call', 'exact-host-Long', 'java.lang.Long', '9007199254740993'],
  ['map-call', 'exact-db-Long', 'java.lang.Long', '9007199254740993'],
  ['host', 'Long-exact-identity', 'java.lang.Long', '9007199254740993'],
  ['host-operation', 'Long-exact-plus-zero', 'java.lang.Double', '9.007199254740992E15'],
  ['db-host', 'I', 'java.lang.Integer', '0'],
  ['db-host', 'LX', 'java.lang.Long', '9007199254740993'],
  ['db-host', 'D', 'java.lang.Double', '0.0'],
  ['db-host', 'N', 'java.math.BigDecimal', '0.0'],
  ['db-host', 'NATIVE_INTEGER_LONG', 'java.lang.Long', '0'],
  ['db-host', 'NATIVE_NULL_INTEGER', 'java.lang.String', '0'],
  ['db-host', 'NATIVE_NULL_DOUBLE', 'java.lang.String', '0.0'],
  ['db-script', 'BIGINT-exact-identity', 'java.lang.Long', '9007199254740993'],
] as const;

const nativeCaseFields = new Set([
  'family',
  'id',
  'javaClass',
  'javaText',
  'scriptType',
  'zeroSign',
  'transition',
  'doubleBits',
]);
const requiredNativeCaseFields = [
  'family',
  'id',
  'javaClass',
  'javaText',
  'scriptType',
  'zeroSign',
  'transition',
] as const;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringRecord(value: unknown, path: string): asserts value is Record<string, string> {
  if (!record(value) || Object.values(value).some((item) => typeof item !== 'string'))
    throw new Error(path + ' must be an object containing only string values');
}

function nativeCase(value: unknown, index: number): asserts value is NumberProvenanceNativeCase {
  const path = `native.cases[${index}]`;
  if (!record(value)) throw new Error(path + ' must be an object');
  const unexpectedFields = Object.keys(value).filter((field) => !nativeCaseFields.has(field));
  if (unexpectedFields.length)
    throw new Error(path + ' has unexpected fields: ' + unexpectedFields.join(', '));
  for (const field of requiredNativeCaseFields)
    if (typeof value[field] !== 'string') throw new Error(path + '.' + field + ' must be a string');
  if (!value.family || !value.id || !value.javaClass || !value.javaText || !value.scriptType)
    throw new Error(path + ' has an empty required identity/value field');
  if (!value.transition) throw new Error(path + '.transition must not be empty');
  if (
    value.doubleBits !== undefined &&
    (typeof value.doubleBits !== 'string' || !/^[0-9a-f]{16}$/.test(value.doubleBits))
  )
    throw new Error(path + '.doubleBits must be 16 lower-case hexadecimal digits');
}

export function validateNumberProvenanceNativeInventory(
  input: unknown,
): NumberProvenanceNativeOutput {
  if (!record(input)) throw new Error('native output must be an object');
  if (input.format !== 'xtea-number-provenance-native-raw' || input.version !== 1)
    throw new Error('Unexpected native probe format or version');
  stringRecord(input.java, 'native.java');
  stringRecord(input.nashorn, 'native.nashorn');
  if (!Number.isInteger(input.caseCount) || (input.caseCount as number) < 0)
    throw new Error('native.caseCount must be a non-negative integer');
  if (!Array.isArray(input.cases)) throw new Error('native.cases must be an array');
  input.cases.forEach(nativeCase);
  const cases = input.cases as NumberProvenanceNativeCase[];
  if (input.caseCount !== cases.length)
    throw new Error(
      `native.caseCount ${String(input.caseCount)} does not match cases.length ${cases.length}`,
    );

  const ids = cases.map((item) => item.family + '/' + item.id);
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) duplicates.add(id);
    seen.add(id);
  }
  if (duplicates.size)
    throw new Error('Duplicate native case IDs: ' + [...duplicates].sort().join(', '));

  const expected = new Set<string>(expectedNumberProvenanceCaseIds);
  const missing = expectedNumberProvenanceCaseIds.filter((id) => !seen.has(id));
  const unexpected = [...seen].filter((id) => !expected.has(id)).sort();
  if (
    input.caseCount !== expectedNumberProvenanceCaseIds.length ||
    missing.length ||
    unexpected.length
  )
    throw new Error(
      [
        `Expected exactly ${expectedNumberProvenanceCaseIds.length} pinned native cases; got ${String(input.caseCount)}`,
        missing.length ? 'missing: ' + missing.join(', ') : '',
        unexpected.length ? 'unexpected: ' + unexpected.join(', ') : '',
      ]
        .filter(Boolean)
        .join('; '),
    );

  const caseById = new Map(ids.map((id, index) => [id, cases[index]!]));
  for (const [family, id, javaClass, javaText] of numberProvenanceFixedExpectations) {
    const item = caseById.get(family + '/' + id)!;
    if (item.javaClass !== javaClass || item.javaText !== javaText)
      throw new Error(
        family +
          '/' +
          id +
          ': expected ' +
          javaClass +
          ' ' +
          javaText +
          ', got ' +
          item.javaClass +
          ' ' +
          item.javaText,
      );
  }

  return input as NumberProvenanceNativeOutput;
}

function inventoryFromDocument(input: unknown): unknown {
  return record(input) && 'native' in input ? input.native : input;
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  const candidatePath = process.argv[2];
  if (!candidatePath)
    throw new Error('Usage: tsx tools/number-provenance-inventory.ts <native-or-reference.json>');
  const native = validateNumberProvenanceNativeInventory(
    inventoryFromDocument(JSON.parse(readFileSync(resolve(candidatePath), 'utf8'))),
  );
  console.log(
    JSON.stringify({
      nativeCases: native.caseCount,
      fixedAssertions: numberProvenanceFixedExpectations.length,
      inventory: 'exact-94c5fe1-baseline',
    }),
  );
}
