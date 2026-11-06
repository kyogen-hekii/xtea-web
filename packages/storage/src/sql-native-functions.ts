import type { DatabaseSync } from 'node:sqlite';
import { sqlNativeExp } from './sql-native-exp';
export { sqlNativeExp } from './sql-native-exp';
import { sqlNativeLog } from './sql-native-log';
export { sqlNativeLog } from './sql-native-log';
import {
  javaDoubleString,
  javaNumericInput,
  sqlExtractTemporal,
  parseSqlTemporal,
  sqlOrdinalDate,
  type SqlTemporalFamily,
  type SqlTemporalField,
  sqlTimestampDate,
  sqlTimestampTime,
} from '@xtea/model';
import {
  divideExactDecimalAtScale,
  exactDecimalOperation,
  parseExactDecimal,
} from './application-decimal';

/** Stateless Derby value adapters, also reusable by SQL predicate consumers.
 * No source SQL, routine body, project or connection identity is evaluated. */
export type SqlNativeNumberType = {
  family: 'integer' | 'bigint' | 'decimal' | 'double';
  precision: number;
  scale: number;
  bits?: number;
};
/** NumberDataType.normalizeDOUBLE: SQL values never retain negative zero.
 * Keep this separate from the general Java/ADR formatting adapter. */
const sqlDoubleText = (value: number): string => javaDoubleString(value === 0 ? 0 : value);
export function sqlNativeNumber(
  operator: string,
  type: SqlNativeNumberType,
  args: (string | null)[],
): string | null {
  if (operator === 'MOD' && ['decimal', 'double'].includes(type.family))
    throw new Error('DEFAULT: MODの引数の型は整数だけです。');
  if (args.includes(null)) return null;
  const [left, right] = args as string[];
  if (type.family === 'double') {
    const a = Number(left),
      b = Number(right);
    if (operator === '/' && b === 0) throw new Error('DEFAULT: 数値式のゼロ除算です。');
    const result =
      operator === 'SQRT'
        ? Math.sqrt(a)
        : operator === 'ABS'
          ? Math.abs(a)
          : operator === 'NEGATE'
            ? -a
            : operator === 'POSITIVE'
              ? a
              : operator === '+'
                ? a + b
                : operator === '-'
                  ? a - b
                  : operator === '*'
                    ? a * b
                    : a / b;
    // SQLDouble:726–731,772–789 checks underflow for multiply/divide,
    // not legitimate cancellation in plus/minus.
    if (result === 0 && a !== 0 && (operator === '/' || (operator === '*' && b !== 0)))
      throw new Error('DEFAULT: DOUBLE計算結果が範囲外です。');
    if (!Number.isFinite(result)) throw new Error('DEFAULT: DOUBLE計算結果が範囲外です。');
    return sqlDoubleText(result);
  }
  const a = parseExactDecimal(left!);
  const scale =
    operator === '*'
      ? a.scale + parseExactDecimal(right!).scale
      : right === undefined
        ? a.scale
        : Math.max(a.scale, parseExactDecimal(right).scale);
  let text: string;
  if (['ABS', 'NEGATE', 'POSITIVE'].includes(operator)) {
    text =
      operator === 'ABS'
        ? left!.replace(/^-/, '')
        : operator === 'NEGATE'
          ? left!.startsWith('-')
            ? left!.slice(1)
            : '-' + left
          : left!;
    if (parseExactDecimal(text).coefficient === 0n) text = text.replace(/^-/, '');
  } else if (operator === 'MOD' || (operator === '/' && type.family !== 'decimal')) {
    if (BigInt(right!) === 0n) throw new Error('DEFAULT: 数値式のゼロ除算です。');
    text = String(
      operator === 'MOD' ? BigInt(left!) % BigInt(right!) : BigInt(left!) / BigInt(right!),
    );
  } else if (operator === '/') text = divideExactDecimalAtScale(left!, right!, type.scale);
  else {
    const result = exactDecimalOperation(operator as '+' | '-' | '*', left!, right!);
    if (result === null) throw new Error('DEFAULT: 数値式のゼロ除算です。');
    text = String(result);
  }
  if (type.family === 'decimal' && operator !== '/') {
    const [whole, fraction = ''] = text.split('.');
    text = whole + (scale ? '.' + fraction.padEnd(scale, '0') : '');
  } else if (type.family !== 'decimal') {
    const value = BigInt(text),
      bits = BigInt(type.bits ?? (type.family === 'integer' ? 32 : 64));
    if (value < -(2n ** (bits - 1n)) || value >= 2n ** (bits - 1n))
      throw new Error('DEFAULT: 整数計算結果が範囲外です。');
  }
  // BinaryOperatorNode:625–636 normalizes every variable-length numeric
  // result, after the SQLDecimal operation and before any parent consumes it.
  // Unary operators do not have this BinaryOperatorNode boundary.
  return type.family === 'decimal' && ['+', '-', '*', '/'].includes(operator)
    ? sqlNativeNumberCast(text, type)
    : text;
}
export function sqlNativeNumberCast(
  text: string | null,
  type: SqlNativeNumberType,
  character = false,
): string | null {
  if (text === null) return null;
  // Java String.trim removes U+0000..U+0020, not Unicode whitespace.
  let start = 0,
    end = text.length;
  while (start < end && text.charCodeAt(start) <= 32) start++;
  while (end > start && text.charCodeAt(end - 1) <= 32) end--;
  text = text.slice(start, end);
  if (type.family === 'double') {
    const value = javaNumericInput.parseDouble(text);
    if (!Number.isFinite(value)) throw new Error('DEFAULT: DOUBLE CASTの範囲外です。');
    return sqlDoubleText(value);
  }
  if (character && type.family !== 'decimal' && !/^[+-]?\d+$/.test(text))
    throw new Error('DEFAULT: INTEGERへの文字変換が不正です。');
  text = text
    .replace(/^([+-]?)\./, (_match, sign: string) => sign + '0.')
    .replace(/\.(?=[eE]|$)/, '.0');
  const result = divideExactDecimalAtScale(text, '1', type.scale);
  if (type.family === 'decimal') {
    if (
      result.replace(/^-/, '').split('.')[0]!.replace(/^0+/, '').length >
      type.precision - type.scale
    )
      throw new Error('DEFAULT: DECIMAL CASTの範囲外です。');
  } else {
    const n = BigInt(result),
      bits = BigInt(type.bits ?? (type.family === 'bigint' ? 64 : 32));
    if (n < -(2n ** (bits - 1n)) || n >= 2n ** (bits - 1n))
      throw new Error('DEFAULT: 整数CASTの範囲外です。');
  }
  return result;
}
export function sqlNativeTemporal(
  target: SqlTemporalFamily,
  source: string,
  approximate: boolean,
  value: string | null,
): string | null {
  if (value === null) return null;
  if (source === 'cast-string') {
    if (target === 'DATE') return sqlTimestampDate(value, false);
    if (target === 'TIME') return sqlTimestampTime(value, false);
    throw new Error(
      'DEFAULT: 非定数文字のTIMESTAMP CASTにはJDBC Calendar/profile adapterが必要です。',
    );
  }
  if (source === 'number' && target === 'DATE') {
    const days = approximate ? BigInt(Math.trunc(Number(value))) : BigInt(value.split('.')[0]!);
    if (days < 1n || days > 3652059n) throw new Error('DEFAULT: DATE(number)の日数が範囲外です。');
    const date = new Date(Date.UTC(1970, 0, 1) + (Number(days) - 1) * 86400000);
    if (date.getUTCFullYear() > 9999) throw new Error('DEFAULT: DATE(number)の年が範囲外です。');
    return date.toISOString().slice(0, 10);
  }
  if (target === 'DATE' && source === 'string' && /^\d{7}$/.test(value))
    return sqlOrdinalDate(value);
  if (target === 'TIMESTAMP' && source !== 'cast-string' && /^\d{14}$/.test(value))
    value =
      value.slice(0, 4) +
      '-' +
      value.slice(4, 6) +
      '-' +
      value.slice(6, 8) +
      ' ' +
      value.slice(8, 10) +
      ':' +
      value.slice(10, 12) +
      ':' +
      value.slice(12);
  return parseSqlTemporal(
    target,
    value,
    ['DATE', 'TIME', 'TIMESTAMP'].includes(source) ? (source as SqlTemporalFamily) : undefined,
  );
}
/** SQL strings use UTF-16 BLOB intermediates so SUBSTR can split/rejoin a
 * surrogate pair without SQLite's UTF-8 boundary replacing either half. */
export const sqlNativeTextBytes = (text: string): Uint8Array => Buffer.from(text, 'utf16le');
export const sqlNativeText = (value: unknown): string | null =>
  value === null
    ? null
    : value instanceof Uint8Array
      ? Buffer.from(value).toString('utf16le')
      : String(value);
export function sqlNativeInt(value: string | null, approximate = false): number | null {
  if (value === null) return null;
  const raw = approximate ? Number(value) : Number(BigInt(value.split('.')[0]!));
  if (
    !Number.isFinite(raw) ||
    raw < (approximate ? -2147483649 : -2147483648) ||
    raw > (approximate ? 2147483648 : 2147483647)
  )
    throw new Error('DEFAULT: scalar関数のINTEGER引数が範囲外です。');
  // SQLDouble.getInt uses inclusive +/-1 thresholds, then Java's saturating cast.
  return approximate ? Math.max(-2147483648, Math.min(2147483647, Math.trunc(raw))) : raw;
}
export function sqlNativeSubstring(
  source: string | null,
  start: string | null,
  length: string | null,
  maximum: number,
  flags = 0,
): string | null {
  if (source === null || start === null || length === null) return null;
  const from = sqlNativeInt(start, !!(flags & 1))!;
  const size = length === '' ? maximum - from + 1 : sqlNativeInt(length, !!(flags & 2))!;
  if (from < 1 || from > maximum || size < 0 || size > maximum - from + 1)
    throw new Error('DEFAULT: SUBSTRの位置/長さが宣言幅の範囲外です。');
  return source.slice(from - 1, from - 1 + size);
}
export function sqlNativeLocate(
  needle: string | null,
  source: string | null,
  start: string | null,
  approximate = false,
): number | null {
  const from = sqlNativeInt(start, approximate) ?? 1;
  if (needle === null || source === null) return null;
  if (from < 1) throw new Error('DEFAULT: 文字の開始位置は1以上です。');
  return needle === '' ? from : source.indexOf(needle, from - 1) + 1;
}
export function sqlNativeTrim(
  source: string | null,
  character: string | null,
  mode: string,
): string | null {
  if (character === null) return null;
  if (character.length !== 1) throw new Error('DEFAULT: TRIM文字はUTF-16で1文字です。');
  if (source === null) return null;
  if (mode !== 'TRAILING') while (source.startsWith(character)) source = source.slice(1);
  if (mode !== 'LEADING') while (source.endsWith(character)) source = source.slice(0, -1);
  return source;
}
/** SQLChar:2312–2350 and Like:94–318, UCS_BASIC profile. Literal escape
 * width is also checked by the binder; this runtime boundary checks ESCAPE
 * before NULL receivers. Pattern errors are lazy: never pre-tokenize/validate
 * a suffix which Derby would prune by length or an earlier mismatch.
 * No SQL padding/collation comparison: LIKE consumes exact UTF-16 units. */
export function sqlNativeLike(
  source: string | null,
  pattern: string | null,
  escape?: string | null,
): boolean | null {
  if (escape === null) throw new Error('DEFAULT: LIKE ESCAPEはNULLにできません。');
  if (escape !== undefined && escape.length !== 1)
    throw new Error('DEFAULT: LIKE ESCAPEはUTF-16で1文字です。');
  if (source === null || pattern === null) return null;
  const value = source,
    pat = pattern;
  let work = 0;
  const step = () => {
    if (++work > 1000000) throw new Error('DEFAULT: LIKEの照合量が安全上限を超えています。');
  };
  const memo = new Map<string, boolean>();
  const minimum = (at: number) => {
    let length = 0;
    while (at < pat.length) {
      step();
      if (escape !== undefined && pat[at] === escape) {
        length++;
        at += 2;
      } else if (pat[at++] !== '%') length++;
    }
    return length;
  };
  const match = (start: number, patternStart: number, depth = 0): boolean => {
    step();
    if (depth > 256) throw new Error('DEFAULT: LIKEの照合深度が安全上限を超えています。');
    const key = start + ':' + patternStart;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    let at = start,
      p = patternStart;
    while (true) {
      step();
      if (at === value.length) {
        // Original checkLengths intentionally sees raw '%' even when '%' is
        // the ESCAPE character. This observable edge is not SQL-regex logic.
        for (let i = p; i < pat.length; i++) {
          step();
          if (pat[i] !== '%') {
            memo.set(key, false);
            return false;
          }
        }
        memo.set(key, true);
        return true;
      }
      if (p === pat.length) {
        memo.set(key, false);
        return false;
      }
      let character = pat[p]!;
      if (escape !== undefined && character === escape) {
        character = pat[++p]!;
        if (p === pat.length || ![escape, '_', '%'].includes(character))
          throw new Error('DEFAULT: LIKEのESCAPEシーケンスが不正です。');
        if (value[at] !== character) {
          memo.set(key, false);
          return false;
        }
        at++;
        p++;
      } else if (character === '_') {
        at++;
        p++;
      } else if (character !== '%') {
        if (value[at] !== character) {
          memo.set(key, false);
          return false;
        }
        at++;
        p++;
      } else {
        // Like:186–194: an all-'%' suffix matches without recursion. A run
        // of wildcard '%' is one wildcard; ESCAPE '%' took the branch above.
        while (pat[p + 1] === '%') {
          step();
          p++;
        }
        if (p + 1 === pat.length) {
          memo.set(key, true);
          return true;
        }
        const min = minimum(p + 1);
        for (let offset = at; value.length - offset >= min; offset++) {
          if (match(offset, p + 1, depth + 1)) {
            memo.set(key, true);
            return true;
          }
        }
        memo.set(key, false);
        return false;
      }
    }
  };
  return match(0, 0);
}
export type SqlNativeSysfun =
  | 'PI'
  | 'SIGN'
  | 'CEIL'
  | 'CEILING'
  | 'FLOOR'
  | 'DEGREES'
  | 'RADIANS'
  | 'RAND'
  | 'EXP'
  | 'LN'
  | 'LOG';
/** DataDictionaryImpl:231–255,7747–7795; SystemProcedures:1858–1880.
 * toRadians/toDegrees retain StrictMath's division/multiplication order.
 * Other fdlibm functions are deliberately NOT replaced by V8 Math guesses. */
export function sqlNativeSysfun(name: SqlNativeSysfun, args: (string | null)[]): string | null {
  if (
    ![
      'PI',
      'SIGN',
      'CEIL',
      'CEILING',
      'FLOOR',
      'DEGREES',
      'RADIANS',
      'RAND',
      'EXP',
      'LN',
      'LOG',
    ].includes(name)
  )
    throw new Error('DEFAULT: SYSFUN native adapterが未実装です。');
  if (args.length !== (name === 'PI' ? 0 : 1))
    throw new Error('DEFAULT: SYSFUNの引数数が不正です。');
  if (args.includes(null)) return null; // RETURNS NULL ON NULL INPUT
  if (name === 'RAND') {
    const input = args[0]!;
    if (!/^[+-]?\d+$/.test(input) || BigInt(input) < -2147483648n || BigInt(input) > 2147483647n)
      throw new Error('DEFAULT: RANDのINTEGER引数が範囲外です。');
    // java.util.Random's specified 48-bit LCG and two-step nextDouble;
    // SystemProcedures creates a fresh generator for each seed/call.
    const mask = (1n << 48n) - 1n,
      multiplier = 0x5deece66dn;
    let seed = (BigInt(input) ^ multiplier) & mask;
    seed = (seed * multiplier + 11n) & mask;
    const high = seed >> 22n;
    seed = (seed * multiplier + 11n) & mask;
    return sqlDoubleText(Number((high << 27n) + (seed >> 21n)) / 9007199254740992);
  }
  const value = Number(args[0]);
  if (name !== 'PI' && !Number.isFinite(value))
    throw new Error('DEFAULT: SYSFUNのDOUBLE引数が範囲外です。');
  if (name === 'SIGN') return String(value < 0 ? -1 : value > 0 ? 1 : 0);
  const result =
    name === 'PI'
      ? Math.PI
      : name === 'CEIL' || name === 'CEILING'
        ? Math.ceil(value)
        : name === 'FLOOR'
          ? Math.floor(value)
          : name === 'DEGREES'
            ? (value * 180) / Math.PI
            : name === 'RADIANS'
              ? (value / 180) * Math.PI
              : name === 'EXP'
                ? sqlNativeExp(value)
                : sqlNativeLog(value);
  if (!Number.isFinite(result)) throw new Error('DEFAULT: SYSFUNのDOUBLE結果が範囲外です。');
  return sqlDoubleText(result);
}
/** SQLBoolean.setValue(String):519–556, distinct from JDBC getBoolean. */
export function sqlNativeBoolean(value: string | null): boolean | null {
  if (value === null) return null;
  let start = 0,
    end = value.length;
  while (start < end && value.charCodeAt(start) <= 32) start++;
  while (end > start && value.charCodeAt(end - 1) <= 32) end--;
  const text = value.slice(start, end).toUpperCase();
  if (text === 'TRUE') return true;
  if (text === 'FALSE') return false;
  if (text === 'UNKNOWN') return null;
  throw new Error('DEFAULT: BOOLEAN CASTの形式が不正です。');
}
/** UCS_BASIC SQLChar.compare: compare unsigned UTF-16 units, virtually
 * padding the shorter value with U+0020. No trimming, code-point iteration,
 * locale or host collation; shared by DEFAULT and runtime predicate callers. */
export function sqlNativeCompareText(a: string | null, b: string | null): number | null {
  if (a === null || b === null) return null;
  for (let i = 0, width = Math.max(a.length, b.length); i < width; i++) {
    const left = i < a.length ? a.charCodeAt(i) : 32;
    const right = i < b.length ? b.charCodeAt(i) : 32;
    if (left !== right) return left < right ? -1 : 1;
  }
  return 0;
}
export function sqlNativeCompare(kind: string, a: string | null, b: string | null): number | null {
  if (a === null || b === null) return null;
  if (['decimal', 'integer', 'bigint'].includes(kind))
    return Number(exactDecimalOperation('cmp', a, b));
  if (kind === 'double') return Number(a) < Number(b) ? -1 : Number(a) > Number(b) ? 1 : 0;
  if (kind === 'string') return sqlNativeCompareText(a, b);
  const comparable = (value: string) =>
    kind === 'TIMESTAMP'
      ? value.slice(0, 19) + '.' + (value.split('.')[1] ?? '').padEnd(9, '0')
      : value;
  const x = comparable(a),
    y = comparable(b);
  return x < y ? -1 : x > y ? 1 : 0;
}
/** InListOperatorNode initializes its right-side DVD array before the left
 * expression. Callers pass eager list values, then the left value. */
export function sqlNativeIn(
  kind: string,
  values: (string | null)[],
  left: string | null,
): boolean | null {
  if (left === null) return null;
  let unknown = false;
  for (const value of values) {
    const comparison = sqlNativeCompare(kind, left, value);
    if (comparison === 0) return true;
    if (comparison === null) unknown = true;
  }
  return unknown ? null : false;
}
const bound = new WeakSet<DatabaseSync>();
/** Called for each fresh/reopened platform connection; callbacks capture no DB,
 * session, project, clock or mutable value. SQLite evaluates arguments eagerly. */
export function bindSqlNativeFunctions(db: DatabaseSync): void {
  if (bound.has(db)) return;
  const text = sqlNativeText;
  const bytes = (value: string | null) => (value === null ? null : sqlNativeTextBytes(value));
  const descriptor = (value: unknown): SqlNativeNumberType => {
    const type = JSON.parse(String(value)) as SqlNativeNumberType;
    if (
      !['integer', 'bigint', 'decimal', 'double'].includes(type.family) ||
      !Number.isInteger(type.precision) ||
      !Number.isInteger(type.scale) ||
      type.precision < 0 ||
      type.precision > 100000 ||
      type.scale < 0 ||
      type.scale > 100000 ||
      (type.bits !== undefined && ![16, 32, 64].includes(type.bits))
    )
      throw new Error('DEFAULT: native数値descriptorが不正です。');
    return type;
  };
  db.function('xtea_sql_number', { deterministic: true }, (op, type, left, right) => {
    if (!['+', '-', '*', '/', 'MOD', 'ABS', 'SQRT', 'NEGATE', 'POSITIVE'].includes(String(op)))
      throw new Error('DEFAULT: native演算子が不正です。');
    return sqlNativeNumber(
      String(op),
      descriptor(type),
      right === null && ['ABS', 'SQRT', 'NEGATE', 'POSITIVE'].includes(String(op))
        ? [text(left)]
        : [text(left), text(right)],
    );
  });
  db.function('xtea_sql_number_cast', { deterministic: true }, (type, character, value) =>
    sqlNativeNumberCast(text(value), descriptor(type), character === 1),
  );
  db.function('xtea_sql_extract', { deterministic: true }, (field, source, value) => {
    if (
      !['YEAR', 'MONTH', 'DAY', 'HOUR', 'MINUTE', 'SECOND'].includes(String(field)) ||
      !['string', 'DATE', 'TIME', 'TIMESTAMP'].includes(String(source))
    )
      throw new Error('DEFAULT: EXTRACT型が不正です。');
    const result = sqlExtractTemporal(
      String(field) as SqlTemporalField,
      text(value),
      source === 'string' ? undefined : (source as SqlTemporalFamily),
    );
    return result === null
      ? null
      : source === 'TIMESTAMP' && field === 'SECOND'
        ? sqlDoubleText(result)
        : String(result);
  });
  db.function(
    'xtea_sql_temporal',
    { deterministic: true },
    (target, source, approximate, value) => {
      if (!['DATE', 'TIME', 'TIMESTAMP'].includes(String(target)))
        throw new Error('DEFAULT: 日時型が不正です。');
      return sqlNativeTemporal(
        target as SqlTemporalFamily,
        String(source),
        approximate === 1,
        text(value),
      );
    },
  );
  db.function('xtea_sql_timestamp_part', { deterministic: true }, (target, source, value) =>
    value === null
      ? null
      : target === 'DATE'
        ? sqlTimestampDate(text(value)!, source === 'DATE')
        : sqlTimestampTime(text(value)!, source === 'TIME'),
  );
  db.function(
    'xtea_sql_coalesce',
    { deterministic: true, varargs: true },
    (...args) => args.find((value) => value !== null) ?? null,
  );
  db.function('xtea_sql_integer_get', { deterministic: true }, (value, approximate) => {
    const result = sqlNativeInt(text(value), approximate === 1);
    return result === null ? null : String(result);
  });
  db.function('xtea_sql_boolean', { deterministic: true }, (value) => {
    const result = sqlNativeBoolean(text(value));
    return result === null ? null : Number(result);
  });
  db.function('xtea_sql_like', { deterministic: true }, (value, pattern, hasEscape, escape) => {
    const result = sqlNativeLike(
      text(value),
      text(pattern),
      hasEscape === 1 ? text(escape) : undefined,
    );
    return result === null ? null : Number(result);
  });
  db.function('xtea_sql_sysfun', { deterministic: true, varargs: true }, (name, ...args) => {
    return sqlNativeSysfun(String(name) as SqlNativeSysfun, args.map(text));
  });
  db.function('xtea_sql_compare', { deterministic: true }, (kind, left, right) => {
    return sqlNativeCompare(String(kind), text(left), text(right));
  });
  db.function('xtea_sql_in', { deterministic: true, varargs: true }, (kind, ...args) => {
    const left = text(args.pop());
    const result = sqlNativeIn(String(kind), args.map(text), left);
    return result === null ? null : Number(result);
  });
  db.function('xtea_sql_concat', { deterministic: true }, (left, right) =>
    left === null || right === null ? null : bytes(text(left)! + text(right)!),
  );
  db.function('xtea_sql_character', { deterministic: true }, (target, size, error, value) => {
    const source = text(value),
      width = Number(size);
    if (source === null) return null;
    if (
      !['CHAR', 'VARCHAR', 'CLOB'].includes(String(target)) ||
      !Number.isInteger(width) ||
      width < 1 ||
      width > (target === 'CLOB' ? 2147483647 : target === 'CHAR' ? 254 : 32672)
    )
      throw new Error('DEFAULT: CHAR/VARCHAR長が不正です。');
    if (error === 1 && /[^ ]/.test(source.slice(width)))
      throw new Error('DEFAULT: 固定長値の文字CASTで切捨てが起きます。');
    return bytes(target === 'CHAR' ? source.slice(0, width).padEnd(width) : source.slice(0, width));
  });
  db.function('xtea_sql_length', { deterministic: true }, (fixed, value) =>
    value === null ? null : String(Number(fixed) < 0 ? text(value)!.length : Number(fixed)),
  );
  db.function(
    'xtea_sql_substring',
    { deterministic: true },
    (value, start, length, maximum, flags) =>
      bytes(
        sqlNativeSubstring(text(value), text(start), text(length), Number(maximum), Number(flags)),
      ),
  );
  db.function('xtea_sql_locate', { deterministic: true }, (needle, value, start, approximate) => {
    const result = sqlNativeLocate(text(needle), text(value), text(start), approximate === 1);
    return result === null ? null : String(result);
  });
  db.function('xtea_sql_trim', { deterministic: true }, (value, character, mode) =>
    bytes(sqlNativeTrim(text(value), text(character), String(mode))),
  );
  bound.add(db);
}
