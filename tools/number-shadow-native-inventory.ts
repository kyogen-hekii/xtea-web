// Independently pinned family/ID and key assertions for the research oracle.
// This inventory validates evidence; production never branches on these names.
export const shadowNativeIds = [
  'literal-integer',
  'literal-double',
  'direct-integer',
  'direct-double',
  'direct-subtract',
  'negative-zero',
  'conversion-number',
  'global-before',
  'global-after',
  'global-branch-integer',
  'global-branch-double',
  'function-integer',
  'function-double',
  'identity-integer',
  'identity-double',
  'mixed-return-true',
  'mixed-return-false',
  'mixed-local-true',
  'mixed-local-false',
  'parameter-subtract',
  'object-integer',
  'object-double',
  'array-first',
  'array-second',
  'typeof-number',
  'arithmetic-value',
  'strict-comparison',
  'numeric-stringification',
  'object-identity',
  'variant-whole',
  'variant-fraction',
  'variant-negative',
  'variant-different',
  'variant-null',
  'variant-plus-double',
  'variant-return-true',
  'variant-return-false',
  'variant-local-true',
  'variant-local-false',
  'variant-subtract',
  'variant-identity-int',
  'variant-identity-double',
  'variant-array-integer',
  'variant-array-fraction',
  'variant-object-integer',
  'variant-object-double',
  'variant-subtract-literals',
  'shared-initial',
  'direct-eval-integer',
  'direct-eval-double',
  'indirect-eval-integer',
  'indirect-eval-double',
  'host-eval-double',
  'host-eval-function',
  'host-eval-retained',
  'array-before-widen',
  'array-after-widen',
  'array-new-double',
  'array-after-fraction',
  'array-fraction',
  'scalar-signed-reciprocal',
  'array-signed-zero',
  'array-signed-reciprocal',
  'java-numeric-keys-size',
  'java-numeric-keys-integer',
  'java-numeric-keys-double',
  'map-copy-integer',
  'map-copy-double',
  'map-copy-null',
  'map-copy-long',
  'long-plus-zero',
  'host-double',
  'json-parse-integer',
  'json-parse-double',
  'catch-retained',
  'later-script-variable',
  'later-script-function',
  'later-script-map-double',
  'later-script-map-long',
] as const;

export const shadowNativeFixed = [
  ['literal-integer', 'java.lang.Integer', '0', ''],
  ['literal-double', 'java.lang.Double', '0.0', '0000000000000000'],
  ['negative-zero', 'java.lang.Double', '-0.0', '8000000000000000'],
  ['mixed-return-true', 'java.lang.Double', '0.0', '0000000000000000'],
  ['mixed-local-true', 'java.lang.Double', '0.0', '0000000000000000'],
  ['parameter-subtract', 'java.lang.Double', '0.0', '0000000000000000'],
  ['array-first', 'java.lang.Double', '0.0', '0000000000000000'],
  ['variant-subtract', 'java.lang.Double', '13.0', '402a000000000000'],
  ['direct-eval-integer', 'java.lang.Integer', '0', ''],
  ['direct-eval-double', 'java.lang.Double', '0.0', '0000000000000000'],
  ['indirect-eval-double', 'java.lang.Double', '0.0', '0000000000000000'],
  ['host-eval-retained', 'java.lang.Double', '0.0', '0000000000000000'],
  ['array-after-widen', 'java.lang.Integer', '0', ''],
  ['array-new-double', 'java.lang.Integer', '0', ''],
  ['array-after-fraction', 'java.lang.Double', '0.0', '0000000000000000'],
  ['array-fraction', 'java.lang.Double', '0.5', '3fe0000000000000'],
  ['scalar-signed-reciprocal', 'java.lang.Double', '-Infinity', 'fff0000000000000'],
  ['array-signed-zero', 'java.lang.Integer', '0', ''],
  ['array-signed-reciprocal', 'java.lang.Double', 'Infinity', '7ff0000000000000'],
  ['java-numeric-keys-size', 'java.lang.Integer', '2', ''],
  ['java-numeric-keys-integer', 'java.lang.String', 'integer', ''],
  ['java-numeric-keys-double', 'java.lang.String', 'double', ''],
  ['map-copy-null', 'null', 'null', ''],
  ['map-copy-long', 'java.lang.Long', '9007199254740993', ''],
  ['long-plus-zero', 'java.lang.Double', '9.007199254740992E15', '4340000000000000'],
  ['json-parse-integer', 'java.lang.Integer', '0', ''],
  ['json-parse-double', 'java.lang.Integer', '0', ''],
  ['later-script-map-long', 'java.lang.Long', '9007199254740993', ''],
] as const;

export type ShadowNativeCase = {
  id: string;
  javaClass: string;
  javaText: string;
  scriptType: string;
  doubleBits: string;
};
export type ShadowNative = {
  format: 'xtea-number-shadow-oracle';
  version: 1;
  java: string;
  caseCount: number;
  cases: ShadowNativeCase[];
};

export function validateShadowNative(value: unknown): ShadowNative {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('native output must be an object');
  const raw = value as Record<string, unknown>;
  if (raw.format !== 'xtea-number-shadow-oracle' || raw.version !== 1 || raw.java !== '1.8.0_504')
    throw new Error('unexpected native format or Java version');
  if (
    !Array.isArray(raw.cases) ||
    raw.caseCount !== shadowNativeIds.length ||
    raw.cases.length !== shadowNativeIds.length
  )
    throw new Error('expected exactly 79 native cases');
  for (const [index, item] of raw.cases.entries()) {
    if (!item || typeof item !== 'object' || Array.isArray(item))
      throw new Error('invalid case ' + index);
    const c = item as Record<string, unknown>;
    if (
      Object.keys(c).sort().join(',') !== 'doubleBits,id,javaClass,javaText,scriptType' ||
      Object.values(c).some((v) => typeof v !== 'string')
    )
      throw new Error('invalid case fields ' + index);
    if (c.id !== shadowNativeIds[index])
      throw new Error('native case ID/order mismatch at ' + index);
    const scriptTypes: Record<string, string> = {
      'java.lang.Integer': 'number',
      'java.lang.Double': 'number',
      'java.lang.Long': 'object',
      'java.lang.String': 'string',
      'java.lang.Boolean': 'boolean',
      null: 'object',
    };
    if (
      !Object.hasOwn(scriptTypes, String(c.javaClass)) ||
      scriptTypes[String(c.javaClass)] !== c.scriptType
    )
      throw new Error('invalid native class/script type at ' + index);
    if (
      c.javaClass === 'java.lang.Double'
        ? !/^[0-9a-f]{16}$/.test(String(c.doubleBits))
        : c.doubleBits !== ''
    )
      throw new Error('invalid Double bits at ' + index);
  }
  const cases = raw.cases as ShadowNativeCase[];
  for (const [id, javaClass, javaText, doubleBits] of shadowNativeFixed) {
    const item = cases.find((c) => c.id === id)!;
    if (
      item.javaClass !== javaClass ||
      item.javaText !== javaText ||
      item.doubleBits !== doubleBits
    )
      throw new Error('native fixed assertion failed: ' + id);
  }
  return value as ShadowNative;
}
