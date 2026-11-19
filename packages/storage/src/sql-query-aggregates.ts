import type { DatabaseSync } from 'node:sqlite';
import { SqliteResourceRefusal } from './errors';
import {
  javaDoubleString,
  sqlTimestampComparisonKey,
  sqlTypeBinary,
  sqlPredicateComparable,
  sqlBinaryPlanRefusal,
} from '@xtea/model';
import { sqlNativeCompare, sqlNativeText, sqlNativeNumberCast } from './sql-native-functions';
import {
  exactDecimalOperation,
  divideExactDecimalAtScale,
  normalizeDerbyDecimal,
  evaluateDerbyNumeric,
  exactDecimalKey,
  type DerbyNumericType,
} from './application-decimal';

/** Closed serialization boundary: runtime dependencies are explicit parameters. */
function createQueryAggregates(dependencies: {
  SqliteResourceRefusal: typeof SqliteResourceRefusal;
  sqlNativeCompare: typeof sqlNativeCompare;
  sqlTypeBinary: typeof sqlTypeBinary;
  sqlPredicateComparable: typeof sqlPredicateComparable;
  sqlBinaryPlanRefusal: typeof sqlBinaryPlanRefusal;
  sqlNativeNumberCast: typeof sqlNativeNumberCast;
  sqlNativeText: typeof sqlNativeText;
  exactDecimalOperation: typeof exactDecimalOperation;
  divideExactDecimalAtScale: typeof divideExactDecimalAtScale;
  normalizeDerbyDecimal: typeof normalizeDerbyDecimal;
  evaluateDerbyNumeric: typeof evaluateDerbyNumeric;
  javaDoubleString: typeof javaDoubleString;
  exactDecimalKey: typeof exactDecimalKey;
  sqlTimestampComparisonKey: typeof sqlTimestampComparisonKey;
}) {
  const {
    SqliteResourceRefusal,
    sqlNativeCompare,
    sqlTypeBinary,
    sqlPredicateComparable,
    sqlBinaryPlanRefusal,
    sqlNativeNumberCast,
    sqlNativeText,
    exactDecimalOperation,
    divideExactDecimalAtScale,
    normalizeDerbyDecimal,
    evaluateDerbyNumeric,
    javaDoubleString,
    exactDecimalKey,
    sqlTimestampComparisonKey,
  } = dependencies;

  const queryAggregateConnections = new WeakSet<DatabaseSync>();
  const sqlQueryAggregateNames = [
    'xtea_query_count',
    'xtea_query_sum',
    'xtea_query_avg',
    'xtea_query_min',
    'xtea_query_max',
    'xtea_query_var_pop',
    'xtea_query_var_samp',
    'xtea_query_stddev_pop',
    'xtea_query_stddev_samp',
    'xtea_query_result',
    'xtea_query_order',
    'xtea_query_bound',
    'xtea_query_distinct_count',
  ];

  /** Derby query aggregates only; scalar functions remain owned by O02.
   * Sum/AvgAggregateDefinition and NumericTypeCompiler determine result widths.
   * SQLite's floating SUM/AVG and UTF-8 MIN/MAX are never used for user values. */
  function registerDerbyQueryAggregates(
    db: DatabaseSync,
    helpers = {
      compare: sqlNativeCompare,
      binary: sqlTypeBinary,
      comparable: sqlPredicateComparable,
      planRefusal: sqlBinaryPlanRefusal,
      cast: sqlNativeNumberCast,
      text: sqlNativeText,
      exact: exactDecimalOperation,
      divide: divideExactDecimalAtScale,
      normalize: normalizeDerbyDecimal,
      numeric: evaluateDerbyNumeric,
      double: javaDoubleString,
      key: exactDecimalKey,
      timestamp: sqlTimestampComparisonKey,
    },
  ): void {
    if (queryAggregateConnections.has(db)) return;
    queryAggregateConnections.add(db);
    const maxDistinct = 100000;
    const distinctRefusal = () => new SqliteResourceRefusal('DISTINCT集約の件数上限を超えました。');
    db.aggregate('xtea_query_distinct_count', {
      start: 0,
      step: (count: number, value: unknown) => {
        if (value === null) return count;
        if (count >= maxDistinct) throw distinctRefusal();
        return count + 1;
      },
    });
    db.function(
      'xtea_query_bound',
      { deterministic: true, useBigIntArguments: true },
      (offset, fetch, jdbc, which, hasFetch) => {
        const read = (value: unknown, label: string): bigint => {
          if (value === null) throw new Error(label + 'はNULLにできません。');
          if (value instanceof Uint8Array)
            throw new Error(label + 'のBINARY parameterはBIGINTに変換できません。');
          return BigInt(
            helpers.cast(
              String(value),
              {
                family: 'bigint',
                precision: 19,
                scale: 0,
                bits: 64,
                sourceFamily: typeof value === 'number' ? 'double' : undefined,
              },
              typeof value === 'string',
            )!,
          );
        };
        const start = read(offset, 'OFFSET');
        if (start < 0n) throw new Error('OFFSETは0以上です。');
        let count = Number(hasFetch) === 1 ? read(fetch, 'FETCH') : -1n;
        if (Number(hasFetch) === 1) {
          if (Number(jdbc) === 1 && count === 0n) count = 9223372036854775807n;
          if (count < 1n) throw new Error('FETCHは1以上です。');
        }
        return Number(which) === 1 ? count : start;
      },
    );
    db.function(
      'xtea_query_order',
      { deterministic: true, useBigIntArguments: true },
      (kind, width, value) => {
        const refusal = helpers.planRefusal(String(kind), 'ORDER BY');
        if (refusal) throw new Error(refusal);
        if (!helpers.comparable(String(kind)))
          throw new Error('ORDER BY: long/LOBは原本で比較できません。');
        if (value === null) return null;
        const text = helpers.text(value)!;
        if (kind === 'decimal') return helpers.key(text);
        if (kind === 'double' || kind === 'real') return Number(text);
        if (kind === 'TIMESTAMP') return helpers.timestamp(text);
        if (kind !== 'string') return text;
        const size = Number(width);
        if (size === -1) {
          // Variable-width key for SQLChar's infinite blank padding. Each
          // non-space unit starts a block: below-space sorts before the end
          // marker, above-space after it. Leading spaces in the block delay
          // a below-space unit (sort later), or an above-space unit (earlier).
          const bytes = Buffer.alloc(text.length * 4 + 1);
          let cursor = 0,
            spaces = 0;
          for (let at = 0; at < text.length; at++) {
            const unit = text.charCodeAt(at);
            if (unit === 32) {
              spaces++;
              continue;
            }
            const below = unit < 32;
            bytes[cursor++] = below ? 0 : 2;
            while (spaces > 0) {
              bytes[cursor++] = below ? 1 : 0;
              spaces--;
            }
            bytes[cursor++] = below ? 0 : 1;
            bytes.writeUInt16BE(unit, cursor);
            cursor += 2;
          }
          bytes[cursor++] = 1;
          return bytes.subarray(0, cursor);
        }
        if (!Number.isInteger(size) || size < 0 || size > 1000000 || text.length > size)
          throw new Error('ORDER BYの文字幅が範囲外です。');
        const bytes = Buffer.alloc(size * 2);
        for (let at = 0; at < size; at++)
          bytes.writeUInt16BE(at < text.length ? text.charCodeAt(at) : 32, at * 2);
        return bytes;
      },
    );
    type State = {
      count: number;
      value: string | null;
      seen: Set<string | number>;
      resourceRefusal?: Error;
      descriptor?: {
        kind: string;
        source?: DerbyNumericType;
        result?: DerbyNumericType;
        distinct: boolean;
      };
      error?: string;
      promoted?: boolean;
      realPromoted?: boolean;
      // Decimal strings preserve IEEE infinity/NaN across the JSON state ABI;
      // sample singleton returns NULL before consulting even overflowing sums.
      statSum?: string;
      statSquares?: string;
    };
    // Use the same equality as sqlNativeCompare. In-place aggregate state
    // avoids scanning and serializing every preceding DISTINCT value per row.
    const distinctKey = (kind: string, value: string) => {
      if (['decimal', 'integer', 'bigint'].includes(kind)) return helpers.key(value)!;
      if (kind === 'double') return Number(value);
      if (kind === 'real')
        return Number(helpers.cast(value, { family: 'real', precision: 7, scale: 0 }));
      if (kind === 'string') return value.replace(/ +$/, '');
      if (kind === 'TIMESTAMP')
        return value.slice(0, 19) + '.' + (value.split('.')[1] ?? '').padEnd(9, '0');
      return value;
    };
    const recordError = (state: State, error: unknown) => {
      if (error instanceof SqliteResourceRefusal) state.resourceRefusal = error;
      else state.error = error instanceof Error ? error.message : String(error);
    };
    const resultWire = ({ value, resourceRefusal, error }: State) => {
      if (resourceRefusal) throw resourceRefusal;
      return JSON.stringify({ value, error });
    };
    for (const name of [
      'COUNT',
      'SUM',
      'AVG',
      'MIN',
      'MAX',
      'VAR_POP',
      'VAR_SAMP',
      'STDDEV_POP',
      'STDDEV_SAMP',
    ]) {
      const statistical = name.startsWith('VAR_') || name.startsWith('STDDEV_');
      const options = {
        start: (): State => ({ count: 0, value: null, seen: new Set() }),
        useBigIntArguments: true,
        step: (state: State, descriptor: unknown, input: unknown) => {
          if (state.error !== undefined || state.resourceRefusal !== undefined) return state;
          try {
            const type = (state.descriptor ??= JSON.parse(String(descriptor)));
            if (!type) throw new Error('集約descriptorがありません。');
            const binary = helpers.binary(type.kind);
            const refusal =
              (type.distinct || name === 'MIN' || name === 'MAX') &&
              helpers.planRefusal(type.kind, name + (type.distinct ? ' DISTINCT' : ''));
            if (refusal) throw new Error(refusal);
            if (binary && name !== 'COUNT')
              throw new Error(name + '(BINARY): 数値集約の引数にbyte値は指定できません。');
            if (!helpers.comparable(type.kind) && (name !== 'COUNT' || type.distinct))
              throw new Error(name + '(LOB/long binary): 原本で比較できない型です。');
            if (binary && input !== null && !(input instanceof Uint8Array))
              throw new Error('BINARY集約にはraw-byte carrierが必要です。');
            // Only COUNT ALL consumes bytes. Count presence without decoding,
            // padding or carrying a representative value through aggregate state.
            const value = binary ? (input === null ? null : '') : helpers.text(input);
            if (value === null) return state;
            if (type.distinct) {
              const key = distinctKey(type.kind, value);
              if (state.seen.has(key)) return state;
              if (state.seen.size >= maxDistinct) throw distinctRefusal();
              state.seen.add(key);
            }
            state.count++;
            if (state.count > 2147483647) throw new Error('COUNTのINTEGER範囲外です。');
            if (name === 'COUNT') return state;
            if (statistical) {
              // AggregateNode:74–103 / VarPAggregator:76–81: implicit DOUBLE
              // argument, two ordinary binary64 sums, NOT a stable/Welford or
              // exact-decimal variance. Math.pow(x,2) is x*x (fdlibm e_pow.c).
              const item = Number(
                helpers.cast(value, {
                  family: 'double',
                  precision: 15,
                  scale: 0,
                  sourceFamily: type.source!.family,
                }),
              );
              state.statSum = String(Number(state.statSum ?? '0') + item);
              state.statSquares = String(Number(state.statSquares ?? '0') + item * item);
              return state;
            }
            if (state.value === null) state.value = value;
            else if (name === 'MIN' || name === 'MAX') {
              const comparison = helpers.compare(type.kind, state.value, value)!;
              if (name === 'MIN' ? comparison > 0 : comparison < 0) state.value = value;
            } else if (type.source!.family === 'real' && !state.realPromoted) {
              const source = type.source!;
              try {
                state.value = helpers.numeric(
                  '+',
                  source,
                  [
                    { ...source, text: state.value, numericKind: 'approximate' },
                    { ...source, text: value, numericKind: 'approximate' },
                  ],
                  (message) => new Error(message),
                  helpers.double,
                ).text;
              } catch (error) {
                if (
                  error instanceof SqliteResourceRefusal ||
                  name === 'SUM' ||
                  !(error instanceof Error) ||
                  !error.message.includes('範囲外')
                )
                  throw error;
                state.realPromoted = true;
                state.value = helpers.double(Number(state.value) + Number(value));
              }
            } else if (
              (type.source!.family === 'double' || state.realPromoted) &&
              !state.promoted
            ) {
              const sum = Number(state.value) + Number(value);
              if (!Number.isFinite(sum)) {
                if (name === 'SUM') throw new Error('SUMのDOUBLE範囲外です。');
                state.promoted = true;
                state.value = String(helpers.exact('+', state.value, value));
              } else state.value = helpers.double(sum === 0 ? 0 : sum);
            } else if (name === 'SUM' && type.source!.family !== 'decimal') {
              const source = type.source!;
              state.value = helpers.numeric(
                '+',
                source,
                [
                  { ...source, text: state.value, numericKind: 'exact' },
                  { ...source, text: value, numericKind: 'exact' },
                ],
                (message) => new Error(message),
                helpers.double,
              ).text;
            } else state.value = String(helpers.exact('+', state.value, value));
          } catch (error) {
            recordError(state, error);
          }
          return state;
        },
        result: (state: State) => {
          try {
            if (state.error !== undefined || state.resourceRefusal !== undefined)
              return resultWire(state);
            if (name === 'COUNT') state.value = String(state.count);
            else if (statistical) {
              // VarPAggregator:91–95; VarSAggregator:47–51; both StdDev
              // terminate methods:43–45. Preserve evaluation/rounding grouping.
              const sample = name.endsWith('_SAMP');
              if (state.count <= (sample ? 1 : 0)) state.value = null;
              else {
                const sum = Number(state.statSum),
                  squares = Number(state.statSquares);
                const mean = sum / state.count;
                const variance = sample
                  ? (squares - (sum * sum) / state.count) / (state.count - 1)
                  : squares / state.count - mean * mean;
                const result = name.startsWith('STDDEV_') ? Math.sqrt(variance) : variance;
                // SQLDouble.setValue/normalizeDOUBLE rejects NaN/infinity.
                if (!Number.isFinite(result))
                  throw new Error('標準統計集約のDOUBLE結果が範囲外です。');
                state.value = helpers.double(result === 0 ? 0 : result);
              }
            } else if (state.value !== null && name === 'AVG') {
              const type = state.descriptor!;
              state.value =
                (type.source!.family === 'double' || state.realPromoted) && !state.promoted
                  ? helpers.double(Number(state.value) / state.count)
                  : type.source!.family === 'real' && !state.realPromoted
                    ? helpers.numeric(
                        '/',
                        type.source!,
                        [
                          { ...type.source!, text: state.value, numericKind: 'approximate' },
                          {
                            family: 'bigint',
                            precision: 19,
                            scale: 0,
                            text: String(state.count),
                            numericKind: 'exact',
                          },
                        ],
                        (message) => new Error(message),
                        helpers.double,
                      ).text
                    : helpers.divide(state.value, String(state.count), type.result!.scale);
            }
            if (
              state.value !== null &&
              ['SUM', 'AVG'].includes(name) &&
              state.descriptor!.result!.family === 'decimal'
            )
              state.value = helpers.normalize(state.value, state.descriptor!.result!);
            if (
              state.value !== null &&
              ['SUM', 'AVG'].includes(name) &&
              state.descriptor!.result!.family === 'real'
            )
              state.value = helpers.cast(state.value, {
                ...state.descriptor!.result!,
                sourceFamily: state.realPromoted && !state.promoted ? 'double' : 'real',
              });
          } catch (error) {
            recordError(state, error);
          }
          return resultWire(state);
        },
      };
      db.aggregate(
        'xtea_query_' + name.toLowerCase(),
        options as unknown as Parameters<DatabaseSync['aggregate']>[1],
      );
    }
    // node:sqlite aggregate callback exceptions may be swallowed. A scalar
    // boundary raises the recorded error instead of silently returning NULL.
    db.function('xtea_query_result', { deterministic: true }, (wire) => {
      const state = JSON.parse(String(wire)) as State;
      if (state.error !== undefined) throw new Error(state.error);
      return state.value;
    });
  }

  return { sqlQueryAggregateNames, registerDerbyQueryAggregates };
}
export const { sqlQueryAggregateNames, registerDerbyQueryAggregates } = createQueryAggregates({
  SqliteResourceRefusal,
  sqlNativeCompare,
  sqlTypeBinary,
  sqlPredicateComparable,
  sqlBinaryPlanRefusal,
  sqlNativeNumberCast,
  sqlNativeText,
  exactDecimalOperation,
  divideExactDecimalAtScale,
  normalizeDerbyDecimal,
  evaluateDerbyNumeric,
  javaDoubleString,
  exactDecimalKey,
  sqlTimestampComparisonKey,
});

export function queryAggregateFunctionSource(): string {
  return (
    'const {sqlQueryAggregateNames,registerDerbyQueryAggregates}=(' +
    createQueryAggregates.toString() +
    ')({SqliteResourceRefusal:SqliteResourceRefusal,sqlNativeCompare:sqlNativeCompare,sqlTypeBinary:sqlTypeBinary,sqlPredicateComparable:sqlPredicateComparable,sqlBinaryPlanRefusal:sqlBinaryPlanRefusal,sqlNativeNumberCast:sqlNativeNumberCast,sqlNativeText:sqlNativeText,exactDecimalOperation:exactDecimalOperation,divideExactDecimalAtScale:divideExactDecimalAtScale,normalizeDerbyDecimal:normalizeDerbyDecimal,evaluateDerbyNumeric:evaluateDerbyNumeric,javaDoubleString:javaDoubleString,exactDecimalKey:exactDecimalKey,sqlTimestampComparisonKey:sqlTimestampComparisonKey});'
  );
}
