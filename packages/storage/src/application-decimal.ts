import type { DatabaseSync } from 'node:sqlite';
import { javaDoubleString } from '@xtea/model';
import { SqliteResourceRefusal } from './errors';

type DecimalParts = { coefficient: bigint; scale: number };
export type DerbyNumericType = {
  family: 'integer' | 'bigint' | 'decimal' | 'real' | 'double';
  precision: number;
  scale: number;
  bits?: number;
};
export type DerbyNumber = DerbyNumericType & { text: string; numericKind: 'exact' | 'approximate' };
type RangeRow = [string | null, string | null, string | null, boolean];
/** Closed serialization boundary: runtime dependencies are explicit parameters. */
function createDecimalFunctions(dependencies: {
  javaDoubleString: typeof javaDoubleString;
  SqliteResourceRefusal: typeof SqliteResourceRefusal;
}) {
  const { javaDoubleString, SqliteResourceRefusal } = dependencies;

  // Exact base-10 arithmetic for definition-backed DECIMAL/NUMERIC SQL expressions.
  // SQLite's NUMERIC affinity and SUM/AVG operators pass through IEEE-754; never
  // use Number for business values. Bounds are explicit resource errors, not rounding.

  const MAX_DIGITS = 2048;
  const MAX_SCALE = 256;

  function parseExactDecimal(value: unknown): DecimalParts {
    const text = String(value).trim();
    const match = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text);
    if (text.length > MAX_DIGITS + 32)
      throw new SqliteResourceRefusal(
        'TableOperator SQL: DECIMALの数値形式/桁数が不正です: ' + text.slice(0, 80),
      );
    if (!match)
      throw new Error('TableOperator SQL: DECIMALの数値形式/桁数が不正です: ' + text.slice(0, 80));
    const exponent = match[4] ? Number(match[4]) : 0;
    if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > MAX_DIGITS)
      throw new SqliteResourceRefusal('TableOperator SQL: DECIMALの指数が大きすぎます。');
    const digits = match[2]! + (match[3] ?? '');
    if (digits.length > MAX_DIGITS)
      throw new SqliteResourceRefusal('TableOperator SQL: DECIMALの桁数上限を超えました。');
    let scale = (match[3]?.length ?? 0) - exponent;
    if (scale > MAX_SCALE || scale < -MAX_DIGITS)
      throw new SqliteResourceRefusal('TableOperator SQL: DECIMALの小数桁上限を超えました。');
    let coefficient = BigInt((match[1] === '-' ? '-' : '') + digits);
    if (scale < 0) {
      coefficient *= 10n ** BigInt(-scale);
      scale = 0;
    }
    if (coefficient.toString().length > MAX_DIGITS)
      throw new SqliteResourceRefusal('TableOperator SQL: DECIMALの桁数上限を超えました。');
    return { coefficient, scale };
  }

  function formatExactDecimal(value: DecimalParts): string {
    let { coefficient, scale } = value;
    if (scale > MAX_SCALE || coefficient.toString().length > MAX_DIGITS)
      throw new SqliteResourceRefusal(
        'TableOperator SQL: DECIMALの計算結果が桁数上限を超えました。',
      );
    if (coefficient === 0n) return '0';
    while (scale > 0 && coefficient % 10n === 0n) {
      coefficient /= 10n;
      scale--;
    }
    const negative = coefficient < 0n;
    const digits = (negative ? -coefficient : coefficient).toString().padStart(scale + 1, '0');
    return (
      (negative ? '-' : '') +
      (scale ? digits.slice(0, -scale) + '.' + digits.slice(-scale) : digits)
    );
  }

  function exactDecimalOperation(
    operator: string,
    left: unknown,
    right: unknown,
  ): string | number | null {
    if (left === null || right === null) return null;
    const a = parseExactDecimal(left);
    const b = parseExactDecimal(right);
    const scale = Math.max(a.scale, b.scale);
    const x = a.coefficient * 10n ** BigInt(scale - a.scale);
    const y = b.coefficient * 10n ** BigInt(scale - b.scale);
    if (operator === 'cmp') return x < y ? -1 : x > y ? 1 : 0;
    if (operator === '+') return formatExactDecimal({ coefficient: x + y, scale });
    if (operator === '-') return formatExactDecimal({ coefficient: x - y, scale });
    if (operator === '%') {
      if (y === 0n) return null;
      return formatExactDecimal({ coefficient: x % y, scale });
    }
    if (operator === '*')
      return formatExactDecimal({
        coefficient: a.coefficient * b.coefficient,
        scale: a.scale + b.scale,
      });
    if (operator === '/') {
      if (y === 0n) return null;
      let numerator = a.coefficient * 10n ** BigInt(b.scale);
      let denominator = b.coefficient * 10n ** BigInt(a.scale);
      const negative = numerator < 0n !== denominator < 0n;
      if (numerator < 0n) numerator = -numerator;
      if (denominator < 0n) denominator = -denominator;
      const gcd = (u: bigint, v: bigint): bigint => {
        while (v) [u, v] = [v, u % v];
        return u;
      };
      const common = gcd(numerator, denominator);
      numerator /= common;
      denominator /= common;
      let twos = 0;
      let fives = 0;
      while (denominator % 2n === 0n) {
        denominator /= 2n;
        twos++;
      }
      while (denominator % 5n === 0n) {
        denominator /= 5n;
        fives++;
      }
      if (denominator !== 1n)
        throw new Error(
          'TableOperator SQL: 循環小数の除算は精度を指定できないため実行できません。',
        );
      const places = Math.max(twos, fives);
      if (places > MAX_SCALE)
        throw new SqliteResourceRefusal('TableOperator SQL: DECIMALの小数桁上限を超えました。');
      const coefficient = numerator * 2n ** BigInt(places - twos) * 5n ** BigInt(places - fives);
      return formatExactDecimal({
        coefficient: negative ? -coefficient : coefficient,
        scale: places,
      });
    }
    throw new Error('TableOperator SQL: 未対応のDECIMAL演算です: ' + operator);
  }

  /** Explicit bounded-scale truncation, never IEEE arithmetic. SQL CAST and
   * Derby's bound DECIMAL division use ROUND_DOWN (toward zero); this is separate
   * from exactDecimalOperation's deliberately lossless division contract. */
  function divideExactDecimalAtScale(left: unknown, right: unknown, scale: number): string {
    if (Number.isInteger(scale) && scale > MAX_SCALE)
      throw new SqliteResourceRefusal('DECIMAL: 除算の小数桁が範囲外です。');
    if (!Number.isInteger(scale) || scale < 0)
      throw new Error('DECIMAL: 除算の小数桁が範囲外です。');
    const a = parseExactDecimal(left),
      b = parseExactDecimal(right);
    if (b.coefficient === 0n) throw new Error('DECIMAL: ゼロ除算です。');
    const coefficient =
      (a.coefficient * 10n ** BigInt(b.scale + scale)) / (b.coefficient * 10n ** BigInt(a.scale));
    const negative = coefficient < 0n;
    const digits = (negative ? -coefficient : coefficient).toString().padStart(scale + 1, '0');
    return (
      (negative ? '-' : '') +
      (scale ? digits.slice(0, -scale) + '.' + digits.slice(-scale) : digits)
    );
  }

  /** BinaryOperatorNode's DECIMAL result boundary (SQLDecimal.setWidth).
   * Shared by arithmetic and explicit native casts; unary values are not narrowed. */
  function normalizeDerbyDecimal(text: string, type: DerbyNumericType): string {
    // BinaryArithmeticOperatorNode synthesizes character -> DECIMAL descriptors
    // wider than the public 31-digit type (scale includes declared CHAR width).
    // Such operands are internal, immediately consumed by a bound arithmetic
    // operator. Keep their exact value compact instead of allocating thousands
    // of immaterial zeroes; public CAST/result descriptors keep their full scale.
    const scale =
      type.precision > 31 && type.scale > 31
        ? Math.min(type.scale, parseExactDecimal(text).scale)
        : type.scale;
    const result = divideExactDecimalAtScale(text, '1', scale);
    if (
      result.replace(/^-/, '').split('.')[0]!.replace(/^0+/, '').length >
      type.precision - type.scale
    )
      throw new Error('DEFAULT: DECIMAL CASTの範囲外です。');
    return result;
  }
  /** Single numeric executor for DEFAULT, native callbacks and typed predicates.
   * Retains O02 binary DECIMAL setWidth and NumberDataType DOUBLE normalization. */
  function evaluateDerbyNumeric(
    operator: string,
    descriptor: DerbyNumericType,
    args: DerbyNumber[],
    failure: (message: string) => Error = (message) => new Error(message),
    formatDouble: (value: number) => string = javaDoubleString,
  ): DerbyNumber {
    const family = descriptor.family;
    const left = args[0]!.text,
      right = args[1]?.text;
    let text: string;
    if (family === 'double' || family === 'real') {
      const a = Number(left),
        b = Number(right);
      if (operator === '/' && b === 0) throw failure('数値式のゼロ除算です。');
      let value =
        operator === 'SQRT'
          ? Math.sqrt(a)
          : operator === 'POSITIVE'
            ? a
            : operator === 'ABS'
              ? Math.abs(a)
              : operator === 'NEGATE'
                ? -a
                : operator === '+'
                  ? a + b
                  : operator === '-'
                    ? a - b
                    : operator === '*'
                      ? a * b
                      : a / b;
      // SQLDouble checks multiply/divide underflow, not exact +/- cancellation.
      if (value === 0 && a !== 0 && (operator === '/' || (operator === '*' && b !== 0)))
        throw failure('数値式のDOUBLE計算結果が範囲外です。');
      if (!Number.isFinite(value)) throw failure('数値式のDOUBLE計算結果が範囲外です。');
      if (family === 'real') {
        const narrowed = Math.fround(value);
        if (!Number.isFinite(narrowed) || (narrowed === 0 && value !== 0))
          throw failure('数値式のREAL計算結果が範囲外です。');
        value = narrowed;
      }
      // This is the lossless numeric carrier, not SQLReal.getString() output.
      text = formatDouble(value === 0 ? 0 : value);
    } else {
      const a = parseExactDecimal(left);
      const scale =
        operator === '*'
          ? a.scale + parseExactDecimal(right!).scale
          : right === undefined
            ? a.scale
            : Math.max(a.scale, parseExactDecimal(right).scale);
      if (operator === 'ABS' || operator === 'NEGATE' || operator === 'POSITIVE') {
        const coefficient =
          operator === 'POSITIVE'
            ? a.coefficient
            : operator === 'ABS'
              ? a.coefficient < 0n
                ? -a.coefficient
                : a.coefficient
              : -a.coefficient;
        text = formatExactDecimal({ coefficient, scale: a.scale });
      } else if (operator === 'MOD') {
        if (
          args.some(
            (arg) => arg.family === 'decimal' || arg.family === 'double' || arg.family === 'real',
          )
        )
          throw failure('DEFAULT: MODには整数の引数が必要です。');
        if (BigInt(right!) === 0n) throw failure('数値式のゼロ除算です。');
        text = String(BigInt(left) % BigInt(right!));
      } else if (operator === '/' && family === 'decimal') {
        text = divideExactDecimalAtScale(left, right!, descriptor.scale);
      } else if (operator === '/') {
        if (BigInt(right!) === 0n) throw failure('数値式のゼロ除算です。');
        text = String(BigInt(left) / BigInt(right!));
      } else {
        const result = exactDecimalOperation(operator, left, right!);
        if (result === null) throw failure('数値式のゼロ除算です。');
        text = String(result);
      }
      if (family === 'decimal') {
        const [whole, fraction = ''] = text.split('.');
        if (operator !== '/') text = whole + (scale ? '.' + fraction.padEnd(scale, '0') : '');
        if (['+', '-', '*', '/'].includes(operator)) {
          try {
            text = normalizeDerbyDecimal(text, descriptor);
          } catch (error) {
            if (error instanceof SqliteResourceRefusal) throw error;
            throw failure(error instanceof Error ? error.message : String(error));
          }
        }
      } else {
        const value = BigInt(text),
          bits = BigInt(descriptor.bits ?? (family === 'integer' ? 32 : 64));
        if (value < -(2n ** (bits - 1n)) || value >= 2n ** (bits - 1n))
          throw failure('数値式の' + family + '計算結果が範囲外です。');
      }
    }
    return {
      text,
      numericKind: family === 'double' || family === 'real' ? 'approximate' : 'exact',
      ...descriptor,
    };
  }

  function exactDecimalIs(left: unknown, right: unknown): number {
    if (left === null || right === null) return left === null && right === null ? 1 : 0;
    return exactDecimalOperation('cmp', left, right) === 0 ? 1 : 0;
  }

  function exactDecimalScalarExtreme(kind: string, left: unknown, right: unknown): string | null {
    if (left === null || right === null) return null;
    const comparison = exactDecimalOperation('cmp', left, right);
    return exactDecimalCanonical(
      (kind === 'min' ? Number(comparison) <= 0 : Number(comparison) >= 0) ? left : right,
    );
  }

  function exactDecimalCanonical(value: unknown, scale: unknown = -1): string | null {
    if (value === null) return null;
    const normalized = formatExactDecimal(parseExactDecimal(value));
    const digits = Number(scale);
    if (digits === -1) return normalized;
    if (Number.isInteger(digits) && digits > MAX_SCALE)
      throw new SqliteResourceRefusal('TableOperator SQL: DECIMALの宣言小数桁数が不正です。');
    if (!Number.isInteger(digits) || digits < 0)
      throw new Error('TableOperator SQL: DECIMALの宣言小数桁数が不正です。');
    const [whole, fraction = ''] = normalized.split('.');
    if (fraction.length > digits)
      throw new Error('TableOperator SQL: DECIMALの宣言小数桁数を超えました。');
    return whole + (digits ? '.' + fraction.padEnd(digits, '0') : '');
  }

  function exactDecimalRound(value: unknown, places: unknown = 0): string | null {
    if (value === null || places === null) return null;
    const digits = Number(places);
    if (Number.isInteger(digits) && Math.abs(digits) > MAX_SCALE)
      throw new SqliteResourceRefusal('TableOperator SQL: ROUNDの桁数が不正です。');
    if (!Number.isInteger(digits)) throw new Error('TableOperator SQL: ROUNDの桁数が不正です。');
    const input = parseExactDecimal(value);
    const remove = input.scale - digits;
    if (remove <= 0) return formatExactDecimal(input);
    const divisor = 10n ** BigInt(remove);
    const absolute = input.coefficient < 0n ? -input.coefficient : input.coefficient;
    const rounded = (absolute + divisor / 2n) / divisor;
    const coefficient = input.coefficient < 0n ? -rounded : rounded;
    return formatExactDecimal(
      digits >= 0
        ? { coefficient, scale: digits }
        : { coefficient: coefficient * 10n ** BigInt(-digits), scale: 0 },
    );
  }

  function exactDecimalKey(value: unknown): string | null {
    if (value === null) return null;
    const { coefficient, scale } = parseExactDecimal(value);
    // Every key uses the same scale: equality and ordering across differently
    // declared fields (or expression results) must agree.
    if (coefficient === 0n) return '1';
    const formatted = formatExactDecimal({ coefficient, scale });
    const [whole, fraction = ''] = formatted.replace(/^-/, '').split('.');
    const magnitude = whole!.replace(/^0+/, '') || '0';
    const key =
      String(magnitude.length).padStart(7, '0') + magnitude + fraction.padEnd(MAX_SCALE, '0');
    return coefficient < 0n
      ? '0' + key.replace(/\d/g, (digit) => String(9 - Number(digit)))
      : '2' + key;
  }

  // value, order, separator, integer storage

  /** Evaluate a numeric RANGE against the entire partition, not SQLite's text sort key.
   * The key gives exact ordering; the per-row decimal bounds give exact distance. */
  function exactRangeEvaluate(
    serialized: unknown,
    anchor: unknown,
    start: unknown,
    end: unknown,
    aggregate: unknown,
    direction: unknown,
    numericValue: unknown,
    exclusion: unknown,
    ordinal: unknown,
    nullPlacement: unknown,
  ): string | number | null {
    const rows = JSON.parse(String(serialized)) as RangeRow[];
    const ascending = direction === 'ASC';
    const nullsFirst = nullPlacement === 'FIRST';
    const current = anchor === null ? null : String(anchor);
    const compareOrder = (candidate: string | null, bound: string | null): number => {
      if (candidate === null || bound === null) {
        if (candidate === bound) return 0;
        return candidate === null ? (nullsFirst ? -1 : 1) : nullsFirst ? 1 : -1;
      }
      const comparison = Number(exactDecimalOperation('cmp', candidate, bound));
      return ascending ? comparison : -comparison;
    };
    const boundary = (source: unknown): string | null => {
      const text = String(source);
      if (text.startsWith('UNBOUNDED ')) return null;
      if (text === 'CURRENT ROW') return current;
      const match = /^(.*?) (PRECEDING|FOLLOWING)$/.exec(text);
      if (!match) throw new Error('TableOperator SQL: RANGE境界が不正です。');
      if (current === null) return null; // Finite distance from NULL stops at its peer group.
      const add = (match[2] === 'FOLLOWING') === ascending;
      return String(exactDecimalOperation(add ? '+' : '-', current, match[1]));
    };
    const lower = String(start).startsWith('UNBOUNDED ') ? undefined : boundary(start);
    const upper = String(end).startsWith('UNBOUNDED ') ? undefined : boundary(end);
    const selected: RangeRow[] = [];
    for (const [position, row] of rows.entries()) {
      const [value, order] = row;
      // Compare in window order, including SQLite's NULLS FIRST/LAST rank.
      // A finite boundary at a NULL anchor is that NULL peer group; an
      // UNBOUNDED side still includes every preceding/following rank.
      if (lower !== undefined && compareOrder(order, lower) < 0) continue;
      if (upper !== undefined && compareOrder(order, upper) > 0) continue;
      const peer =
        order === current ||
        (order !== null && current !== null && exactDecimalOperation('cmp', order, current) === 0);
      if (exclusion === 'GROUP' && peer) continue;
      if (exclusion === 'CURRENT ROW' && position + 1 === Number(ordinal)) continue;
      if (exclusion === 'TIES' && peer && position + 1 !== Number(ordinal)) continue;
      if (value !== null) selected.push(row);
    }
    const values = selected.map(([value]) => value!);
    const name = String(aggregate);
    if (name === 'COUNT') return values.length;
    if (name === 'GROUP_CONCAT')
      return selected.length
        ? selected.map(([value, , separator], i) => (i ? (separator ?? '') : '') + value).join('')
        : null;
    if (name === 'SUM' || name === 'AVG' || name === 'TOTAL') {
      if (!values.length) return name === 'TOTAL' ? '0' : null;
      let sum = '0';
      for (const value of values) sum = String(exactDecimalOperation('+', sum, value));
      return name === 'AVG' ? String(exactDecimalOperation('/', sum, String(values.length))) : sum;
    }
    if (name === 'MIN' || name === 'MAX') {
      if (!values.length) return null;
      let best = selected[0]!;
      for (const candidate of selected.slice(1)) {
        const [value, , , isInteger] = candidate;
        const [previous, , , previousIsInteger] = best;
        const cmp =
          numericValue || (isInteger && previousIsInteger)
            ? Number(exactDecimalOperation('cmp', value, previous))
            : isInteger !== previousIsInteger
              ? isInteger
                ? -1
                : 1 // SQLite sorts INTEGER before TEXT.
              : Buffer.compare(Buffer.from(value!), Buffer.from(previous!));
        if (name === 'MIN' ? cmp < 0 : cmp > 0) best = candidate;
      }
      return numericValue ? exactDecimalCanonical(best[0]) : best[0];
    }
    throw new Error('TableOperator SQL: 未対応のRANGE集約です: ' + name);
  }

  function registerExactRangeFunctions(db: DatabaseSync): void {
    // Runtime sqlite accepts mutable aggregate state; @types/node still limits it
    // to SQL scalar values. Keep the partition in memory rather than serializing
    // the growing array on every step.
    const options = {
      start: (): RangeRow[] => [],
      useBigIntArguments: true,
      step: (state: RangeRow[], value: unknown, order: unknown, separator: unknown) => {
        if (state.length >= 100_000)
          throw new SqliteResourceRefusal('TableOperator SQL: RANGEの行数上限を超えました。');
        state.push([
          value === null ? null : String(value),
          order === null ? null : String(order),
          separator === null ? null : String(separator),
          typeof value === 'bigint' || typeof value === 'number',
        ]);
        return state;
      },
      inverse: (state: RangeRow[]) => {
        state.shift();
        return state;
      },
      result: (state: RangeRow[]) => {
        const result = JSON.stringify(state);
        if (result.length > 8_000_000)
          throw new SqliteResourceRefusal('TableOperator SQL: RANGEの転送上限を超えました。');
        return result;
      },
    };
    db.aggregate(
      'xtea_range_collect',
      options as unknown as Parameters<DatabaseSync['aggregate']>[1],
    );
    db.function('xtea_range_eval', { useBigIntArguments: true }, exactRangeEvaluate);
  }

  /** Private typed ABI shared with the bounded SQL child; metadata never becomes SQL. */
  function registerDerbyNumericFunctions(
    db: DatabaseSync,
    failure: (message: string) => Error = (message) => new Error(message),
    formatDouble: (value: number) => string = javaDoubleString,
  ): void {
    for (const family of ['integer', 'decimal', 'double']) {
      db.function(
        'xtea_derby_' + family,
        { deterministic: true, useBigIntArguments: true },
        (metadata, left, right) => {
          try {
            const binding = JSON.parse(String(metadata)) as {
              operator: string;
              descriptor: DerbyNumericType;
              operands: DerbyNumericType[];
            };
            const valid = (type: DerbyNumericType) =>
              type &&
              ['integer', 'bigint', 'decimal', 'double'].includes(type.family) &&
              Number.isInteger(type.precision) &&
              type.precision >= 0 &&
              type.precision <= 31 &&
              Number.isInteger(type.scale) &&
              type.scale >= 0 &&
              type.scale <= 31 &&
              (type.bits === undefined || [16, 32, 64].includes(type.bits));
            if (
              !valid(binding.descriptor) ||
              !Array.isArray(binding.operands) ||
              !binding.operands.every(valid) ||
              !['+', '-', '*', '/', 'ABS', 'NEGATE', 'POSITIVE', 'SQRT', 'MOD'].includes(
                binding.operator,
              )
            )
              throw new Error('型付き数値式のdescriptorを確認してください。');
            const unary = ['ABS', 'NEGATE', 'POSITIVE', 'SQRT'].includes(binding.operator);
            if (
              binding.operands.length !== (unary ? 1 : 2) ||
              (family === 'integer'
                ? !['integer', 'bigint'].includes(binding.descriptor.family)
                : family !== binding.descriptor.family)
            )
              throw new Error('型付き数値式の引数・結果の型が不一致です。');
            if (
              binding.operator === 'MOD' &&
              binding.operands.some((type) => type.family === 'decimal' || type.family === 'double')
            )
              throw new Error('MODの引数の型は整数だけです。');
            const values = unary ? [left] : [left, right];
            if (values.some((value) => value === null)) return null;
            const args: DerbyNumber[] = values.map((value, index) => {
              const text = String(value);
              parseExactDecimal(text); // resource/format bound, also for public attempts to call the private ABI
              return {
                ...binding.operands[index]!,
                text,
                numericKind: binding.operands[index]!.family === 'double' ? 'approximate' : 'exact',
              };
            });
            const result = evaluateDerbyNumeric(
              binding.operator,
              binding.descriptor,
              args,
              failure,
              formatDouble,
            );
            return result.family === 'double'
              ? Number(result.text)
              : result.family === 'decimal'
                ? result.text
                : BigInt(result.text);
          } catch (error) {
            if (error instanceof SqliteResourceRefusal) throw error;
            throw failure(error instanceof Error ? error.message : String(error));
          }
        },
      );
    }
    db.function(
      'xtea_derby_double_key',
      { deterministic: true, useBigIntArguments: true },
      (value) => {
        if (value === null) return null;
        const result = Number(value);
        if (!Number.isFinite(result)) throw failure('DOUBLE比較値が範囲外です。');
        return result;
      },
    );
    db.function(
      'xtea_derby_length',
      { deterministic: true, useBigIntArguments: true },
      (value, fixed) => {
        if (
          fixed !== null &&
          (!Number.isInteger(Number(fixed)) || Number(fixed) < 0 || Number(fixed) > 2147483647)
        )
          throw failure('LENGTHの宣言幅が範囲外です。');
        return value === null
          ? null
          : fixed !== null
            ? Number(fixed)
            : value instanceof Uint8Array
              ? value.byteLength
              : String(value).length;
      },
    );
  }

  function registerExactDecimalFunctions(db: DatabaseSync): void {
    for (const [name, operator] of [
      ['xtea_decimal_add', '+'],
      ['xtea_decimal_sub', '-'],
      ['xtea_decimal_mul', '*'],
      ['xtea_decimal_div', '/'],
      ['xtea_decimal_mod', '%'],
      ['xtea_decimal_cmp', 'cmp'],
    ] as const)
      db.function(name, { deterministic: true, useBigIntArguments: true }, (left, right) =>
        exactDecimalOperation(operator, left, right),
      );
    db.function(
      'xtea_decimal_is',
      { deterministic: true, useBigIntArguments: true },
      exactDecimalIs,
    );
    db.function(
      'xtea_decimal_key',
      { deterministic: true, useBigIntArguments: true },
      exactDecimalKey,
    );
    db.function(
      'xtea_decimal_canonical',
      { deterministic: true, useBigIntArguments: true, varargs: true },
      exactDecimalCanonical,
    );
    for (const kind of ['min', 'max'])
      db.function(
        'xtea_decimal_scalar_' + kind,
        { deterministic: true, useBigIntArguments: true },
        (left, right) => exactDecimalScalarExtreme(kind, left, right),
      );
    db.function(
      'xtea_decimal_round',
      { deterministic: true, useBigIntArguments: true, varargs: true },
      exactDecimalRound,
    );
    db.function('xtea_decimal_neg', { deterministic: true, useBigIntArguments: true }, (value) =>
      value === null ? null : exactDecimalOperation('-', '0', value),
    );
    db.function('xtea_decimal_abs', { deterministic: true, useBigIntArguments: true }, (value) =>
      value === null
        ? null
        : parseExactDecimal(value).coefficient < 0n
          ? exactDecimalOperation('-', '0', value)
          : formatExactDecimal(parseExactDecimal(value)),
    );
    for (const name of ['sum', 'avg', 'total'])
      db.aggregate('xtea_decimal_' + name, {
        start: () => JSON.stringify(['0', 0]),
        useBigIntArguments: true,
        step: (state, value) => {
          if (value === null) return state;
          const [sum, count] = JSON.parse(String(state)) as [string, number];
          return JSON.stringify([exactDecimalOperation('+', sum, value), count + 1]);
        },
        inverse: (state, value) => {
          if (value === null) return state;
          const [sum, count] = JSON.parse(String(state)) as [string, number];
          return JSON.stringify([exactDecimalOperation('-', sum, value), count - 1]);
        },
        result: (state) => {
          const [sum, count] = JSON.parse(String(state)) as [string, number];
          if (name === 'total' && !count) return '0';
          if (!count) return null;
          return name === 'avg' ? exactDecimalOperation('/', sum, String(count)) : sum;
        },
      });
    for (const name of ['min', 'max'])
      db.aggregate('xtea_decimal_' + name, {
        start: () => '[]',
        useBigIntArguments: true,
        step: (state, value) => {
          if (value === null) return state;
          const values = JSON.parse(String(state)) as string[];
          values.push(formatExactDecimal(parseExactDecimal(value)));
          return JSON.stringify(values);
        },
        inverse: (state, value) => {
          if (value === null) return state;
          const values = JSON.parse(String(state)) as string[];
          const removed = exactDecimalCanonical(value);
          const index = values.findIndex((item) => item === removed);
          if (index < 0) throw new Error('TableOperator SQL: DECIMAL窓関数の状態が不正です。');
          values.splice(index, 1);
          return JSON.stringify(values);
        },
        result: (state) => {
          const values = JSON.parse(String(state)) as string[];
          if (!values.length) return null;
          return values.reduce((best, value) => {
            const cmp = exactDecimalOperation('cmp', value, best)!;
            return (name === 'min' && cmp === -1) || (name === 'max' && cmp === 1) ? value : best;
          });
        },
      });
  }

  return {
    parseExactDecimal,
    formatExactDecimal,
    exactDecimalOperation,
    divideExactDecimalAtScale,
    normalizeDerbyDecimal,
    evaluateDerbyNumeric,
    exactDecimalIs,
    exactDecimalScalarExtreme,
    exactDecimalCanonical,
    exactDecimalRound,
    exactDecimalKey,
    exactRangeEvaluate,
    registerExactRangeFunctions,
    registerDerbyNumericFunctions,
    registerExactDecimalFunctions,
  };
}
export const {
  parseExactDecimal,
  formatExactDecimal,
  exactDecimalOperation,
  divideExactDecimalAtScale,
  normalizeDerbyDecimal,
  evaluateDerbyNumeric,
  exactDecimalIs,
  exactDecimalScalarExtreme,
  exactDecimalCanonical,
  exactDecimalRound,
  exactDecimalKey,
  exactRangeEvaluate,
  registerExactRangeFunctions,
  registerDerbyNumericFunctions,
  registerExactDecimalFunctions,
} = createDecimalFunctions({ javaDoubleString, SqliteResourceRefusal });

export function decimalFunctionSource(): string {
  return (
    'const {parseExactDecimal,formatExactDecimal,exactDecimalOperation,divideExactDecimalAtScale,normalizeDerbyDecimal,evaluateDerbyNumeric,exactDecimalIs,exactDecimalScalarExtreme,exactDecimalCanonical,exactDecimalRound,exactDecimalKey,exactRangeEvaluate,registerExactRangeFunctions,registerDerbyNumericFunctions,registerExactDecimalFunctions}=(' +
    createDecimalFunctions.toString() +
    ')({javaDoubleString:javaDoubleString,SqliteResourceRefusal:SqliteResourceRefusal});'
  );
}
