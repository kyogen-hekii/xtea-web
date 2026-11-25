import type { DatabaseSync } from 'node:sqlite';
import { sqlPredicateComparable, sqlTimestampComparisonKey } from '@xtea/model';
import {
  legalUnsupported,
  positiveD16,
  sourceIllegal,
  undecided,
  type StatementRefusalProof,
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
const strings = new Set(['CHAR', 'VARCHAR', 'LONGVARCHAR', 'CLOB']);
const derbyByteType = (type: string | undefined) =>
  type !== undefined && ['BINARY', 'VARBINARY', 'LONGVARBINARY', 'BLOB'].includes(type);
export const derbyHexType = (value: unknown, prefix: unknown) =>
  prefix == null && typeof value === 'string' && /^(?:[0-9a-f]{2})*$/i.test(value)
    ? 'BINARY'
    : undefined;
export const derbyStringType = (type: string | undefined) =>
  type !== undefined && strings.has(type);
const known = (type: string): boolean =>
  numeric.has(type) ||
  temporal.has(type) ||
  strings.has(type) ||
  derbyByteType(type) ||
  type === 'BOOLEAN';
const relationalComparison = new Set(['=', '!=', '<>', '<', '>', '<=', '>=']);
const compared = new Set([
  ...relationalComparison,
  'IN',
  'NOT IN',
  'BETWEEN',
  'NOT BETWEEN',
  'JOIN USING',
  'ORDER BY',
  'GROUP BY',
  'SELECT DISTINCT',
  'COUNT DISTINCT',
  'SUM DISTINCT',
  'AVG DISTINCT',
  'MIN DISTINCT',
  'MAX DISTINCT',
]);

export function derbyComputedByteRefusal(
  form: string,
  left: string | undefined,
  right: string | undefined,
): StatementRefusalProof {
  // CastNode:438–446 calls the source compiler for CAST. Neither the bit
  // compiler nor the BLOB compiler permits conversion to INTEGER.
  if (form === 'cast' && derbyByteType(left) && (right === 'INT' || right === 'INTEGER'))
    return sourceIllegal('binary-cast-type');
  // ConcatenationOperatorNode:318–378 permits two bit operands, including BLOB.
  if (form === '||' && derbyByteType(left) && derbyByteType(right))
    return positiveD16('computed-binary');
  return undecided('computed-binary-binding');
}

export function derbyDecimalCastRefusal(target: string, operand: string | undefined) {
  if (numeric.has(target)) return legalUnsupported('decimal-numeric-cast');
  if (
    (operand === 'DECIMAL' || operand === 'NUMERIC') &&
    (temporal.has(target) || target === 'BOOLEAN')
  )
    return sourceIllegal('decimal-cast-type');
  return undecided('decimal-cast-binding');
}

export function derbyLikeRefusal(left: string | undefined, right: string | undefined) {
  // LikeEscapeOperatorNode binds both operands as strings, not as orderable
  // values. CLOB and LONG VARCHAR can participate, on either side.
  if (derbyByteType(left) || derbyByteType(right)) return sourceIllegal('byte-predicate-type');
  if ([left, right].some((type) => type && known(type) && !strings.has(type)))
    return sourceIllegal('like-operand-type');
  if (left && right && strings.has(left) && strings.has(right))
    return legalUnsupported('long-character-like');
  return undecided('like-operand-binding');
}

export const derbyDeduplicatingSetOp = (operation: string) =>
  /^(?:UNION(?: DISTINCT)?|(?:EXCEPT|INTERSECT)(?: ALL| DISTINCT)?)$/.test(operation);

export function derbySetComparisonRefusal(operation: string, family: string | undefined) {
  if (derbyDeduplicatingSetOp(operation) && family) {
    if (!sqlPredicateComparable(family)) return sourceIllegal('noncomparable-type');
    if (derbyByteType(family)) return positiveD16('plain-byte-policy');
  }
  return undecided('compound-column-binding');
}

export function derbyNonComparableRefusal(operation: string, family: string | undefined) {
  // The Web carrier may also come from a rewritten expression or an ordinal
  // in GROUP BY. Only a Derby descriptor proves the TypeId.orderable check.
  return family && !sqlPredicateComparable(family) && compared.has(operation)
    ? sourceIllegal('noncomparable-type')
    : undecided('noncomparable-binding');
}

export function derbyByteComparisonRefusal(
  operation: string,
  family: string | undefined,
  peer?: string,
) {
  if (!family || !derbyByteType(family)) return undecided('plain-byte-binding');
  if (['SUM DISTINCT', 'AVG DISTINCT'].includes(operation))
    return sourceIllegal('numeric-aggregate-type');
  if (!sqlPredicateComparable(family)) return derbyNonComparableRefusal(operation, family);
  if (relationalComparison.has(operation)) {
    // BinaryComparisonOperatorNode/DataTypeDescriptor compare both DVDs.
    if (peer && derbyByteType(peer))
      return sqlPredicateComparable(peer)
        ? positiveD16('plain-byte-policy')
        : sourceIllegal('noncomparable-type');
    return peer && known(peer)
      ? sourceIllegal('mixed-byte-comparison')
      : undecided('mixed-byte-binding');
  }
  if (
    ['ORDER BY', 'GROUP BY', 'SELECT DISTINCT', 'MIN DISTINCT', 'MAX DISTINCT'].includes(operation)
  )
    return positiveD16('plain-byte-policy');
  return undecided('plain-byte-binding');
}

/** ResultColumnList.unionCompatible checks storage in either direction, not
 * comparison or SQLite affinity. Undefined means we lack a Derby descriptor
 * or have not proved the pair; in particular a bare NULL is not a typed NULL. */
export function derbyCompoundPair(left: string | undefined, right: string | undefined) {
  if (!left || !right || !known(left) || !known(right)) return undefined;
  if (left === right || (numeric.has(left) && numeric.has(right))) return true;
  if (left === 'BOOLEAN' || right === 'BOOLEAN' || numeric.has(left) || numeric.has(right))
    return false;
  if (derbyByteType(left) || derbyByteType(right))
    return derbyByteType(left) && derbyByteType(right) && left !== 'BLOB' && right !== 'BLOB';
  if (strings.has(left) && strings.has(right)) return true;
  if (temporal.has(left) && temporal.has(right)) return false;
  if (['CHAR', 'VARCHAR'].includes(left) || ['CHAR', 'VARCHAR'].includes(right)) return true;
  return undefined;
}

export type PredicateCardinalityReason = 'scalar-cardinality' | 'distinct-scalar-cardinality';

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
    cardinalityFailure: (reason: PredicateCardinalityReason, message: string) => Error = (
      _reason,
      message,
    ) => failure(message),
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
      throw cardinalityFailure(
        'scalar-cardinality',
        'TableOperator SQL: スカラー副問合せが複数行を返しました。',
      );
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
        throw cardinalityFailure(
          'distinct-scalar-cardinality',
          '固定検索条件: DISTINCTスカラー副問合せが複数の異なる値を返しました。',
        );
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
