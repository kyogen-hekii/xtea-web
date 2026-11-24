import type { DatabaseSync } from 'node:sqlite';
import { sqlPredicateComparable, sqlTypeBinary, sqlTimestampComparisonKey } from '@xtea/model';
import {
  legalUnsupported,
  positiveD16,
  sourceIllegal,
  undecided,
} from './application-operator-input';

// Local Derby 10.12 bind/grammar proofs, not a validator for the rest of the
// statement. Keep these distinct from the old Web plan-safety decisions.
const numeric = new Set([
  'SMALLINT',
  'INTEGER',
  'INT',
  'BIGINT',
  'DECIMAL',
  'NUMERIC',
  'REAL',
  'FLOAT',
  'DOUBLE',
  'DOUBLE PRECISION',
]);
const temporal = new Set(['DATE', 'TIME', 'TIMESTAMP']);

export function derbyDecimalCastRefusal(target: string) {
  if (numeric.has(target)) return legalUnsupported('decimal-numeric-cast');
  if (temporal.has(target) || target === 'BOOLEAN') return sourceIllegal('decimal-cast-type');
  return undecided('decimal-cast-binding');
}

export function derbyByteComparisonRefusal(operation: string, family: string | undefined) {
  if (['LIKE', 'NOT LIKE', 'GLOB', 'NOT GLOB', 'IS', 'IS NOT'].includes(operation))
    return sourceIllegal('byte-predicate-type');
  if (['SUM DISTINCT', 'AVG DISTINCT'].includes(operation))
    return sourceIllegal('numeric-aggregate-type');
  // Actual BLOB/long-bit descriptors are not comparable, even though the
  // existing Web policy uses VARBINARY's message for every byte carrier.
  if (family && !sqlPredicateComparable(family)) return sourceIllegal('noncomparable-type');
  return positiveD16('plain-byte-policy');
}

export function derbyCharacterCompoundRefusal(other: string | undefined) {
  if (other && (numeric.has(other) || sqlTypeBinary(other) || other === 'BOOLEAN'))
    return sourceIllegal('compound-column-types');
  // Derby can coerce characters in some cross-family cases (e.g. DATE),
  // and a compiler kind of 'other' is not a resolved Derby descriptor.
  return undecided('compound-column-types');
}

/** Closed serialization boundary: runtime dependencies are explicit parameters. */
function createPredicateFunctions(dependencies: {
  sqlTimestampComparisonKey: typeof sqlTimestampComparisonKey;
}) {
  const { sqlTimestampComparisonKey } = dependencies;

  /** Predicate cardinality/equality registration in main and bounded SQL children.
   * Ordering and LIKE use sql-native-functions.ts, shared with DEFAULT execution.
   * Closure-free except for the timestamp key embedded from the same model helper. */
  function registerDerbyPredicateFunctions(
    db: DatabaseSync,
    failure: (message: string) => Error = (message) => new Error(message),
    timestampKey: (value: string) => string = sqlTimestampComparisonKey,
  ) {
    db.function('xtea_timestamp_key', { deterministic: true }, (value) => {
      if (value === null) return null;
      try {
        return timestampKey(String(value));
      } catch (error) {
        throw failure(error instanceof Error ? error.message : String(error));
      }
    });
    // Equality alone can canonicalize trailing U+0020. Never use this as a sort key.
    db.function('xtea_fixed_char_key', { deterministic: true }, (value) =>
      value === null ? null : String(value).replace(/ +$/, ''),
    );
    db.function('xtea_fixed_scalar_error', () => {
      throw failure('固定検索条件: スカラー副問合せが複数行を返しました。');
    });
    db.function('xtea_operator_scalar_error', () => {
      throw failure('TableOperator SQL: スカラー副問合せが複数行を返しました。');
    });
    // OnceResultSet.UNIQUE_CARDINALITY_CHECK: keep the first typed value, accept
    // repeated equal values (including NULL), fail on any different second key.
    const encode = (value: unknown) =>
      value === null
        ? ['null', null]
        : typeof value === 'bigint'
          ? ['bigint', String(value)]
          : value instanceof Uint8Array
            ? ['bytes', Array.from(value)]
            : [typeof value, value];
    db.aggregate<string | null>('xtea_fixed_unique', {
      start: null,
      useBigIntArguments: true,
      step: (state, value, key) => {
        const encodedKey = JSON.stringify(encode(key));
        if (state === null) return JSON.stringify({ key: encodedKey, value: encode(value) });
        const current = JSON.parse(state);
        if (current.key !== encodedKey) current.conflict = true;
        return JSON.stringify(current);
      },
    });
    // Node 24 aggregate callback exceptions may return undefined instead of
    // propagating. Raise cardinality errors in an ordinary scalar callback.
    db.function('xtea_fixed_unique_value', (state) => {
      if (state === null) return null;
      const current = JSON.parse(String(state));
      if (current.conflict)
        throw failure('固定検索条件: DISTINCTスカラー副問合せが複数の異なる値を返しました。');
      const [kind, value] = current.value as [string, string | number | number[] | null];
      return kind === 'null'
        ? null
        : kind === 'bigint'
          ? BigInt(String(value))
          : kind === 'bytes'
            ? new Uint8Array(value as number[])
            : kind === 'number'
              ? Number(value)
              : String(value);
    });
  }

  return { registerDerbyPredicateFunctions };
}
export const { registerDerbyPredicateFunctions } = createPredicateFunctions({
  sqlTimestampComparisonKey,
});

export function predicateFunctionSource(): string {
  return (
    'const {registerDerbyPredicateFunctions}=(' +
    createPredicateFunctions.toString() +
    ')({sqlTimestampComparisonKey:sqlTimestampComparisonKey});'
  );
}
