import { SqliteResourceRefusal, withSqliteResourceBoundary } from './errors';
import type { DatabaseSync } from 'node:sqlite';
import {
  bindSqlExecutionPreflight,
  assertSqlExecutionPreflight,
  sqlExecutionDependencySource,
} from './sql-execution-dependencies';
import * as nativeCalendar from './sql-native-calendar';
import {
  sqlNativeSin,
  sqlNativeCos,
  sqlNativeTan,
  sqlNativeCot,
  sqlNativeTrigFunctionSource,
} from './sql-native-trig';
import {
  sqlNativeSinh,
  sqlNativeCosh,
  sqlNativeTanh,
  sqlNativeHyperbolicFunctionSource,
} from './sql-native-hyperbolic';
import {
  sqlNativeAcos,
  sqlNativeAsin,
  sqlNativeAtan,
  sqlNativeAtan2,
  sqlNativeLog10,
  sqlNativeInverseFunctionSource,
} from './sql-native-inverse';
import { sqlNativeExp } from './sql-native-exp';
import { sqlNativeLog } from './sql-native-log';
import {
  javaDoubleString,
  sqlConnectionRegister,
  sqlLocaleCase,
  sqlLocaleProfileTerritory,
  formatSqlLocaleTemporal,
  type SqlLocaleProfile,
  type SqlCompatibilityContext,
  javaFloatString,
  javaFloatDecimalString,
  javaNumericInput,
  parseFiniteFloat32,
  float32FunctionSource,
  createJavaNumericInput,
  sqlTemporalFunctionSource,
  sqlExtractTemporal,
  parseSqlTemporalConstructor,
  parseSqlTemporal,
  sqlCastConstantText,
  type SqlTemporalFamily,
  type SqlTemporalField,
  sqlTimestampDate,
  sqlTimestampTime,
  sqlTypeFunctionSource,
  sqlTypeFamily,
  sqlTypeBinary,
  sqlPredicateComparable,
  sqlBinaryPlanRefusal,
} from '@xtea/model';
import {
  divideExactDecimalAtScale,
  exactDecimalOperation,
  evaluateDerbyNumeric,
  normalizeDerbyDecimal,
  type DerbyNumericType,
} from './application-decimal';
export {
  sqlNativeTimestampAdd,
  sqlNativeTimestampDiff,
  sqlNativeTimestampValue,
  sqlNativeTimestampCarrier,
  sqlNativeTimestampField,
  sqlNativeTemporalText,
  sqlNativeTimestampCast,
  sqlNativeTimestampIntervals,
  sqlNativeUtcCalendar,
  type SqlNativeTimestampInterval,
  type SqlNativeTimestampValue,
  type SqlNativeCalendarProfile,
} from './sql-native-calendar';
export { sqlNativeSin, sqlNativeCos, sqlNativeTan, sqlNativeCot } from './sql-native-trig';
export {
  sqlNativeSinh,
  sqlNativeCosh,
  sqlNativeTanh,
  sqlNativeExpm1,
} from './sql-native-hyperbolic';
export {
  sqlNativeAcos,
  sqlNativeAsin,
  sqlNativeAtan,
  sqlNativeAtan2,
  sqlNativeLog10,
} from './sql-native-inverse';
export { sqlNativeExp } from './sql-native-exp';
export { sqlNativeLog } from './sql-native-log';

export type SqlNativeNumberType = DerbyNumericType & {
  sourceFamily?: DerbyNumericType['family'];
  /** Local binder provenance, never a persisted definition or row descriptor. */
  foldedConstant?: boolean;
};
export type SqlDefaultDependency = (
  | { kind: 'register'; name: string }
  | { kind: 'case'; value?: string }
  | { kind: 'calendar'; value?: string }
  | { kind: 'context-input'; operation: string; value: string }
  | {
      kind: 'temporal';
      type: SqlTemporalFamily;
      source: 'parse' | 'string' | 'constant-cast' | 'literal' | 'constructor';
      value: string;
    }
) & { bindingContext?: string };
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
  | 'LOG'
  | 'LOG10'
  | 'ACOS'
  | 'ASIN'
  | 'ATAN'
  | 'ATAN2'
  | 'SINH'
  | 'COSH'
  | 'TANH'
  | 'SIN'
  | 'COS'
  | 'TAN'
  | 'COT'
  | 'RANDOM';
/** Closed serialization boundary: runtime dependencies are explicit parameters. */
function createSqlNativeCatalog(dependencies: {
  SqliteResourceRefusal: typeof SqliteResourceRefusal;
  withSqliteResourceBoundary: typeof withSqliteResourceBoundary;
  bindSqlExecutionPreflight: typeof bindSqlExecutionPreflight;
  assertSqlExecutionPreflight: typeof assertSqlExecutionPreflight;
  nativeCalendar: typeof nativeCalendar;
  sqlNativeSin: typeof sqlNativeSin;
  sqlNativeCos: typeof sqlNativeCos;
  sqlNativeTan: typeof sqlNativeTan;
  sqlNativeCot: typeof sqlNativeCot;
  sqlNativeSinh: typeof sqlNativeSinh;
  sqlNativeCosh: typeof sqlNativeCosh;
  sqlNativeTanh: typeof sqlNativeTanh;
  sqlNativeAcos: typeof sqlNativeAcos;
  sqlNativeAsin: typeof sqlNativeAsin;
  sqlNativeAtan: typeof sqlNativeAtan;
  sqlNativeAtan2: typeof sqlNativeAtan2;
  sqlNativeLog10: typeof sqlNativeLog10;
  sqlNativeExp: typeof sqlNativeExp;
  sqlNativeLog: typeof sqlNativeLog;
  javaDoubleString: typeof javaDoubleString;
  sqlConnectionRegister: typeof sqlConnectionRegister;
  sqlLocaleCase: typeof sqlLocaleCase;
  sqlLocaleProfileTerritory: typeof sqlLocaleProfileTerritory;
  formatSqlLocaleTemporal: typeof formatSqlLocaleTemporal;
  javaFloatString: typeof javaFloatString;
  javaFloatDecimalString: typeof javaFloatDecimalString;
  javaNumericInput: typeof javaNumericInput;
  parseFiniteFloat32: typeof parseFiniteFloat32;
  sqlExtractTemporal: typeof sqlExtractTemporal;
  parseSqlTemporalConstructor: typeof parseSqlTemporalConstructor;
  parseSqlTemporal: typeof parseSqlTemporal;
  sqlCastConstantText: typeof sqlCastConstantText;
  sqlTimestampDate: typeof sqlTimestampDate;
  sqlTimestampTime: typeof sqlTimestampTime;
  sqlTypeFamily: typeof sqlTypeFamily;
  sqlTypeBinary: typeof sqlTypeBinary;
  sqlPredicateComparable: typeof sqlPredicateComparable;
  sqlBinaryPlanRefusal: typeof sqlBinaryPlanRefusal;
  divideExactDecimalAtScale: typeof divideExactDecimalAtScale;
  exactDecimalOperation: typeof exactDecimalOperation;
  evaluateDerbyNumeric: typeof evaluateDerbyNumeric;
  normalizeDerbyDecimal: typeof normalizeDerbyDecimal;
}) {
  const {
    SqliteResourceRefusal,
    withSqliteResourceBoundary,
    bindSqlExecutionPreflight,
    assertSqlExecutionPreflight,
    nativeCalendar,
    sqlNativeSin,
    sqlNativeCos,
    sqlNativeTan,
    sqlNativeCot,
    sqlNativeSinh,
    sqlNativeCosh,
    sqlNativeTanh,
    sqlNativeAcos,
    sqlNativeAsin,
    sqlNativeAtan,
    sqlNativeAtan2,
    sqlNativeLog10,
    sqlNativeExp,
    sqlNativeLog,
    javaDoubleString,
    sqlConnectionRegister,
    sqlLocaleCase,
    sqlLocaleProfileTerritory,
    formatSqlLocaleTemporal,
    javaFloatString,
    javaFloatDecimalString,
    javaNumericInput,
    parseFiniteFloat32,
    sqlExtractTemporal,
    parseSqlTemporalConstructor,
    parseSqlTemporal,
    sqlCastConstantText,
    sqlTimestampDate,
    sqlTimestampTime,
    sqlTypeFamily,
    sqlTypeBinary,
    sqlPredicateComparable,
    sqlBinaryPlanRefusal,
    divideExactDecimalAtScale,
    exactDecimalOperation,
    evaluateDerbyNumeric,
    normalizeDerbyDecimal,
  } = dependencies;

  /** Shared Derby value adapters, also reusable by SQL predicate consumers.
   * No source SQL, routine body, project or connection identity is evaluated.
   * Pure except the explicitly nondeterministic process-local RANDOM stream. */

  /** NumberDataType.normalizeDOUBLE: SQL values never retain negative zero.
   * Keep this separate from the general Java/ADR formatting adapter. */
  const sqlDoubleText = (value: number): string => javaDoubleString(value === 0 ? 0 : value);
  function sqlNativeNumber(
    operator: string,
    type: SqlNativeNumberType,
    args: (string | null)[],
  ): string | null {
    if (operator === 'MOD' && ['decimal', 'real', 'double'].includes(type.family))
      throw new Error('DEFAULT: MODの引数の型は整数だけです。');
    if (args.includes(null)) return null;
    return evaluateDerbyNumeric(
      operator,
      type,
      (args as string[]).map((text) => ({
        ...type,
        text,
        numericKind: ['real', 'double'].includes(type.family) ? 'approximate' : 'exact',
      })),
      (message) => new Error(message),
      javaDoubleString,
    ).text;
  }
  const sqlNativeCastConstant = sqlCastConstantText;
  function sqlNativeNumberCast(
    text: string | null,
    type: SqlNativeNumberType,
    character = false,
  ): string | null {
    if (text === null) return null;
    if (character && type.foldedConstant)
      text = sqlCastConstantText(
        type.family === 'integer'
          ? type.bits === 16
            ? 'SMALLINT'
            : 'INTEGER'
          : type.family.toUpperCase(),
        text,
      )!;
    // Java String.trim removes U+0000..U+0020, not Unicode whitespace.
    let start = 0,
      end = text.length;
    while (start < end && text.charCodeAt(start) <= 32) start++;
    while (end > start && text.charCodeAt(end - 1) <= 32) end--;
    text = text.slice(start, end);
    if (character && text !== text.trim())
      throw new Error('DEFAULT: 数値文字変換にはJava trim以外の空白を使えません。');
    if (type.family === 'real') {
      // CastNode:544–557 folds CHAR via Float.valueOf; :724–728 folds
      // numeric constants via getDouble. Runtime SQLReal.setFrom:478–490
      // instead calls getFloat for exact DVDs, double-first for String/SQLDouble.
      const doubleFirst = type.foldedConstant
        ? !character
        : character || type.sourceFamily === 'double';
      const value = doubleFirst
        ? Math.fround(javaNumericInput.parseDouble(text))
        : parseFiniteFloat32(text);
      // A bind-folded Float.valueOf has already rounded to float: normalizeREAL
      // (float), unlike normalizeREAL(double), permits rounding to zero.
      if (
        !Number.isFinite(value) ||
        (value === 0 && Number(text) !== 0 && !(type.foldedConstant && character))
      )
        throw new Error('DEFAULT: REAL CASTの範囲外です。');
      return sqlDoubleText(value);
    }
    if (type.family === 'double') {
      const value = javaNumericInput.parseDouble(text);
      if (!Number.isFinite(value)) throw new Error('DEFAULT: DOUBLE CASTの範囲外です。');
      return sqlDoubleText(value);
    }
    if (
      !character &&
      ['real', 'double'].includes(type.sourceFamily ?? '') &&
      ['integer', 'bigint'].includes(type.family)
    ) {
      const value = Number(text),
        bits = type.bits ?? (type.family === 'bigint' ? 64 : 32);
      if (!Number.isFinite(value)) throw new Error('DEFAULT: 浮動数値の整数CASTが範囲外です。');
      if (bits === 32) return String(sqlNativeInt(text, true));
      const upper = bits === 16 ? 32768 : 9223372036854775808,
        lower = bits === 16 ? -32769 : -9223372036854775808;
      if (value > upper || value < lower)
        throw new Error('DEFAULT: 浮動数値の整数CASTが範囲外です。');
      if (bits === 16) return String(BigInt.asIntN(16, BigInt(Math.trunc(value))));
      return value >= 9223372036854775808
        ? '9223372036854775807'
        : value <= -9223372036854775808
          ? '-9223372036854775808'
          : String(BigInt(Math.trunc(value)));
    }
    if (character && type.family !== 'decimal' && !/^[+-]?\d+$/.test(text))
      throw new Error('DEFAULT: INTEGERへの文字変換が不正です。');
    text = text
      .replace(/^([+-]?)\./, (_match, sign: string) => sign + '0.')
      .replace(/\.(?=[eE]|$)/, '.0');
    if (type.family === 'decimal') {
      // SQLReal.typeToBigDecimal -> CHAR, SQLDecimal.getBigDecimal -> legacy
      // Float.getString, not a widened double or ADR 0006 display approximation.
      if (!character && type.sourceFamily === 'real') text = javaFloatDecimalString(Number(text));
      return normalizeDerbyDecimal(text, type);
    }
    const result = divideExactDecimalAtScale(text, '1', type.scale);
    const n = BigInt(result),
      bits = BigInt(type.bits ?? (type.family === 'bigint' ? 64 : 32));
    if (n < -(2n ** (bits - 1n)) || n >= 2n ** (bits - 1n))
      throw new Error('DEFAULT: 整数CASTの範囲外です。');
    return result;
  }
  function sqlNativeTemporal(
    target: SqlTemporalFamily,
    source: string,
    approximate: boolean,
    value: string | null,
    profile?: SqlLocaleProfile | null,
  ): string | null {
    if (value === null) return null;
    if (source === 'literal' || source === 'cast')
      return parseSqlTemporal(target, value, undefined, profile, source === 'literal');
    if (source === 'cast-string') {
      if (target === 'DATE') return sqlTimestampDate(value, false, profile);
      if (target === 'TIME') return sqlTimestampTime(value, false, profile);
      throw new Error(
        'DEFAULT: 非定数文字のTIMESTAMP CASTにはJDBC Calendar/profile adapterが必要です。',
      );
    }
    if (source === 'number' && target === 'DATE') {
      const days = approximate ? BigInt(Math.trunc(Number(value))) : BigInt(value.split('.')[0]!);
      if (days < 1n || days > 3652059n)
        throw new Error('DEFAULT: DATE(number)の日数が範囲外です。');
      const date = new Date(Date.UTC(1970, 0, 1) + (Number(days) - 1) * 86400000);
      if (date.getUTCFullYear() > 9999) throw new Error('DEFAULT: DATE(number)の年が範囲外です。');
      return date.toISOString().slice(0, 10);
    }
    return parseSqlTemporalConstructor(
      target,
      value,
      ['DATE', 'TIME', 'TIMESTAMP'].includes(source) ? (source as SqlTemporalFamily) : undefined,
      profile,
    );
  }
  /** CoalesceFunctionNode:303–312 applies setWidth(errorOnTrunc=true) after
   * argument evaluation and selection. ConditionalNode (also NULLIF's rewrite)
   * does not: its precedence-changing CASTs already normalize the chosen arm. */
  function sqlNativeSelectedString(
    operator: string,
    value: string | null,
    width: number,
    varying: boolean,
  ): string | null {
    if (!['COALESCE', 'CASE', 'NULLIF'].includes(operator))
      throw new Error('SQL string resultの演算子が不正です。');
    if (value === null) return null;
    if (!Number.isInteger(width) || width < 0 || width > 2147483647)
      throw new Error('SQL string resultの宣言幅が不正です。');
    if (operator !== 'COALESCE') return value;
    if (width > 0 && value.length > width) {
      if (/[^ ]/.test(value.slice(width)))
        throw new Error('SQL string resultの幅を超える非空白文字は切り捨てできません。');
      value = value.slice(0, width);
    }
    return varying ? value : value.padEnd(width);
  }

  /** Stable value signature, not a revision or object-key-order comparison. A
   * restored identical context remains usable; no host/session identity enters it. */
  function sqlBindingContext(context: SqlCompatibilityContext | null | undefined): string {
    return JSON.stringify(
      context
        ? [
            context.version,
            context.connectionUser,
            context.currentSchema ?? context.connectionUser,
            context.sqlAuthorization,
            context.currentRole,
            context.territory,
            context.formatProfile,
          ]
        : null,
    );
  }
  /** One collector for DEFAULT and predicate compilation. DEFAULT evaluates under
   * the then-current context; a retained predicate pins its compile assumptions.
   * Temporal provenance is captured BEFORE conversion to an ISO carrier. */
  function sqlDependencyCollector(context?: SqlCompatibilityContext | null, pin = false) {
    const found = new Map<string, SqlDefaultDependency>();
    const add = (dependency: SqlDefaultDependency) => {
      const entry = pin
        ? { ...dependency, bindingContext: sqlBindingContext(context) }
        : dependency;
      found.set(JSON.stringify(entry), entry);
    };
    const temporal = (
      type: SqlTemporalFamily,
      source: Extract<SqlDefaultDependency, { kind: 'temporal' }>['source'],
      value: string,
    ) => {
      const dependency: SqlDefaultDependency = { kind: 'temporal', type, source, value };
      try {
        validateSqlDefaultDependencies([dependency], null);
      } catch {
        add(dependency);
      }
    };
    return { add, temporal, values: () => [...found.values()] };
  }
  /** The same closed dependency language is checked at bind and every DEFAULT
   * evaluation. No SQL/AST supplied to this callback is executed. Legacy string
   * register lists remain readable for defaults published by the earlier ABI. */
  function validateSqlDefaultDependencies(
    input: unknown,
    context: SqlCompatibilityContext | null | undefined,
  ): void {
    if (!Array.isArray(input)) throw new Error('DEFAULT dependencyの形式が不正です。');
    if (input.length > 4096)
      throw new SqliteResourceRefusal('DEFAULT dependencyの形式が不正です。');
    for (const item of input) {
      if (typeof item === 'string') {
        sqlConnectionRegister(item, context);
        continue;
      }
      if (!item || typeof item !== 'object')
        throw new Error('DEFAULT dependencyの形式が不正です。');
      if (
        'bindingContext' in item &&
        (typeof item.bindingContext !== 'string' ||
          item.bindingContext !== sqlBindingContext(context))
      )
        throw new Error(
          'D15: SQL互換context/profileがコンパイル時から変更されています。元の文字列/変換種別を保持した定義を再コンパイルしてください。',
        );
      if (
        item.kind === 'context-input' &&
        typeof item.operation === 'string' &&
        typeof item.value === 'string'
      ) {
        // Unresolved row/parameter expressions are never executed here. Their
        // actual value/locale legality remains with the same live native adapter.
        continue;
      }
      if (item.kind === 'register' && typeof item.name === 'string')
        sqlConnectionRegister(item.name, context);
      else if (item.kind === 'case') {
        if (!context?.formatProfile)
          throw new Error(
            'E18: D15: UPPER/LOWER/UCASE/LCASEの共有adapterには明示的なDB territory/case-mapping profileが必要です。',
          );
        sqlLocaleProfileTerritory(context.formatProfile);
      } else if (item.kind === 'calendar') {
        if (!context?.formatProfile) throw new Error('D15: JDBC Calendar/profileが未設定です。');
        sqlLocaleProfileTerritory(context.formatProfile);
      } else if (
        item.kind === 'temporal' &&
        ['DATE', 'TIME', 'TIMESTAMP'].includes(item.type) &&
        ['parse', 'string', 'constant-cast', 'literal', 'constructor'].includes(item.source) &&
        typeof item.value === 'string'
      ) {
        sqlNativeTemporal(
          item.type,
          item.source === 'literal'
            ? 'literal'
            : item.source === 'constructor'
              ? 'constructor'
              : item.source === 'string'
                ? 'string'
                : 'cast',
          false,
          item.source === 'constant-cast'
            ? sqlCastConstantText(item.type, item.value)!
            : item.value,
          context?.formatProfile,
        );
      } else throw new Error('DEFAULT dependencyの形式が不正です。');
    }
  }

  /** Public JDBC call ABI: evaluate receiver, then other expression, then the
   * statement date. Promotion/getInt happen only inside the method, preserving
   * SQLTime's NULL receiver and SQLTimestamp's NULL-before-getInt behavior. */
  function sqlNativeCalendar(
    operator: string,
    interval: nativeCalendar.SqlNativeTimestampInterval,
    receiverType: SqlTemporalFamily,
    receiverValue: string | null,
    otherType: SqlTemporalFamily,
    otherValue: string | null,
    currentDate: string,
    profile: nativeCalendar.SqlNativeCalendarProfile,
  ): string | null {
    const receiver = nativeCalendar.sqlNativeTimestampValue(
      receiverType,
      receiverValue,
      currentDate,
      'receiver',
    );
    if (operator === 'TIMESTAMPDIFF') {
      if (receiver === null || receiver.encodedDate === 0 || otherValue === null) return null;
      const other = nativeCalendar.sqlNativeTimestampValue(
        otherType,
        otherValue,
        currentDate,
        'operand',
      );
      return nativeCalendar.sqlNativeTimestampDiff(interval, other, receiver, profile);
    }
    if (operator !== 'TIMESTAMPADD') throw new Error('JDBC calendar operatorが不正です。');
    const result = nativeCalendar.sqlNativeTimestampAdd(interval, otherValue, receiver, profile);
    try {
      return nativeCalendar.sqlNativeTimestampCarrier(result);
    } catch {
      throw new Error(
        'D16(a) 区分1（ADR 0008）: JDBC演算のmalformed intermediate DVDは標準TIMESTAMP carrierへ近似せず拒否します。内部nanos/timeは補正しません。',
      );
    }
  }

  /** SQLLongvarchar:140–160: super concatenates first, NULL skips the length
   * check; a verified SQLLongvarchar receiver has the 32700 UTF-16-unit limit.
   * Unknown legacy/inferred receiver lineage is an explicitly authorized
   * category-3 fallback, not a claim that Derby rejects that result. */
  function sqlNativeConcat(
    family: string,
    left: string | null,
    right: string | null,
  ): string | null {
    if (
      !['CHAR', 'VARCHAR', 'LONG VARCHAR', 'CLOB', 'legacy', 'unverified LONG VARCHAR'].includes(
        family,
      )
    )
      throw new Error('CONCAT: declared character familyが不正です。');
    if (left === null || right === null) return null;
    const value = left + right;
    if (family === 'LONG VARCHAR' && value.length > 32700)
      throw new Error('SQLLongvarchar:140–160: CONCATの32700文字制限を超えています。');
    // Old persisted two-argument SQL lacks its declared family. Never guess a
    // CLOB/unlimited result when LONG might have failed. Small results agree.
    if ((family === 'legacy' || family === 'unverified LONG VARCHAR') && value.length > 32700)
      throw new Error(
        'D16(a) 区分3（ADR 0008）: ' +
          family +
          ' CONCATの32700文字超にはreceiver DVD/folding系列の確証がないため近似せず拒否します。legacy定義は再適用してください。',
      );
    return value;
  }

  /** SQLBit/SQLVarbit.setWidth: byte widths, 0x20 pad, CAST truncation.
   * BitTypeCompiler permits binary sources only. Callers bind type/width first;
   * NULL is propagated and every non-NULL result owns its storage. */
  function sqlNativeBinaryCast(
    value: Uint8Array | null,
    target: string,
    width: number,
    errorOnTrunc = false,
  ): Uint8Array | null {
    if (
      !['CHAR FOR BIT DATA', 'VARCHAR FOR BIT DATA', 'LONG VARCHAR FOR BIT DATA', 'BLOB'].includes(
        target,
      ) ||
      !Number.isInteger(width) ||
      width < (errorOnTrunc && target !== 'CHAR FOR BIT DATA' ? 0 : 1) ||
      width >
        (target === 'CHAR FOR BIT DATA'
          ? 254
          : target === 'BLOB'
            ? 2147483647
            : target === 'LONG VARCHAR FOR BIT DATA'
              ? 32700
              : 32672)
    )
      throw new Error('DEFAULT: binary CASTの型/幅が不正です。');
    if (value === null) return null;
    if (
      errorOnTrunc &&
      (target === 'BLOB'
        ? value.length > width
        : value.subarray(width).some((byte) => byte !== 0x20))
    )
      throw new Error('DEFAULT: binary setWidthで非pad byteの切捨てが起きます。');
    const result = new Uint8Array(
      target === 'CHAR FOR BIT DATA' ? width : Math.min(width, value.length),
    );
    result.fill(0x20);
    result.set(value.subarray(0, result.length));
    return result;
  }
  function sqlNativeBinaryConcat(
    left: Uint8Array | null,
    right: Uint8Array | null,
  ): Uint8Array | null {
    if (left === null || right === null) return null;
    const result = new Uint8Array(left.length + right.length);
    result.set(left);
    result.set(right, left.length);
    return result;
  }
  function sqlNativeBinaryLength(value: Uint8Array | null): string | null {
    return value === null ? null : String(value.length);
  }
  /** SQL strings use UTF-16 BLOB intermediates so SUBSTR can split/rejoin a
   * surrogate pair without SQLite's UTF-8 boundary replacing either half. */
  const sqlNativeTextBytes = (text: string): Uint8Array => Buffer.from(text, 'utf16le');
  const sqlNativeText = (value: unknown): string | null =>
    value === null
      ? null
      : value instanceof Uint8Array
        ? Buffer.from(value).toString('utf16le')
        : String(value);
  function sqlNativeInt(value: string | null, approximate = false): number | null {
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
  function sqlNativeSubstring(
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
  function sqlNativeLocate(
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
  function sqlNativeTrim(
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
  function sqlNativeLike(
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
      if (++work > 1000000)
        throw new SqliteResourceRefusal('DEFAULT: LIKEの照合量が安全上限を超えています。');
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
      if (depth > 256)
        throw new SqliteResourceRefusal('DEFAULT: LIKEの照合深度が安全上限を超えています。');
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

  /** Java Random's specified 48-bit state transition and two-step nextDouble.
   * State is the scrambled internal seed, not a user-visible seed argument. */
  function sqlNativeRandomStep(state: bigint): { state: bigint; value: number } {
    const mask = (1n << 48n) - 1n,
      multiplier = 0x5deece66dn;
    const first = (state * multiplier + 11n) & mask;
    const next = (first * multiplier + 11n) & mask;
    return {
      state: next,
      value: Number(((first >> 22n) << 27n) + (next >> 21n)) / 9007199254740992,
    };
  }
  const sqlNativeRandomSeed = (seed: bigint): bigint => (seed ^ 0x5deece66dn) & ((1n << 48n) - 1n);
  // StrictMath.RandomNumberGeneratorHolder owns one lazy generator per process.
  // The Java constructor uses seedUniquifier() XOR System.nanoTime(). Its initial
  // monotonic time is not application data; Node's monotonic nanos supplies the
  // corresponding Web execution context. No connection/session/project retained.
  let randomState: bigint | undefined;
  function randomDouble(): number {
    randomState ??= sqlNativeRandomSeed(
      BigInt.asIntN(64, 8682522807148012n * 181783497276652981n) ^ process.hrtime.bigint(),
    );
    const result = sqlNativeRandomStep(randomState);
    randomState = result.state;
    return result.value;
  }
  /** DataDictionaryImpl:231–255,7747–7795; SystemProcedures:1858–1889.
   * Catalog ABI: PI() -> DOUBLE; RAND(INTEGER) -> DOUBLE;
   * SIGN(DOUBLE) -> INTEGER; ATAN2(DOUBLE y, DOUBLE x) -> DOUBLE;
   * RANDOM() -> DOUBLE; all other supported names take one DOUBLE and return DOUBLE.
   * Callers eagerly evaluate/coerce ALL parameters before invoking this body,
   * even if another argument is NULL. Literal CAST errors bind eagerly; body
   * errors stay lazy under CASE. Any SQL NULL skips the body (RETURNS NULL ON
   * NULL INPUT). Arity is checked first; finite DOUBLE inputs/results and RAND
   * INTEGER range are enforced. ASIN/ACOS domain and LOG10 nonpositive errors
   * surface through SQLDouble's nonfinite-result refusal, never SQL NULL.
   * SQLDouble ingress/egress normalizes negative zero. All methods except RAND
   * and RANDOM are deterministic; RAND constructs a fresh seeded Java generator
   * per call, RANDOM advances StrictMath's lazy process-wide generator.
   * toRadians/toDegrees retain StrictMath's division/multiplication order.
   * Unsupported fdlibm functions are NOT replaced by host Math guesses. */
  function sqlNativeSysfun(name: SqlNativeSysfun, args: (string | null)[]): string | null {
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
        'LOG10',
        'ACOS',
        'ASIN',
        'ATAN',
        'ATAN2',
        'SINH',
        'COSH',
        'TANH',
        'SIN',
        'COS',
        'TAN',
        'COT',
        'RANDOM',
      ].includes(name)
    )
      throw new Error('DEFAULT: SYSFUN native adapterが未実装です。');
    if (args.length !== (name === 'PI' || name === 'RANDOM' ? 0 : name === 'ATAN2' ? 2 : 1))
      throw new Error('DEFAULT: SYSFUNの引数数が不正です。');
    if (args.includes(null)) return null; // RETURNS NULL ON NULL INPUT
    if (name === 'RANDOM') return sqlDoubleText(randomDouble());
    if (name === 'RAND') {
      const input = args[0]!;
      if (!/^[+-]?\d+$/.test(input) || BigInt(input) < -2147483648n || BigInt(input) > 2147483647n)
        throw new Error('DEFAULT: RANDのINTEGER引数が範囲外です。');
      // java.util.Random's specified 48-bit LCG and two-step nextDouble;
      // SystemProcedures creates a fresh generator for each seed/call.
      return sqlDoubleText(sqlNativeRandomStep(sqlNativeRandomSeed(BigInt(input))).value);
    }
    // SQLDouble.setValue normalizes signed zero on argument ingress too.
    const numbers = args.map((arg) => (Number(arg) === 0 ? 0 : Number(arg)));
    const value = numbers[0]!;
    if (name !== 'PI' && numbers.some((arg) => !Number.isFinite(arg)))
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
                  : name === 'LOG10'
                    ? sqlNativeLog10(value)
                    : name === 'ACOS'
                      ? sqlNativeAcos(value)
                      : name === 'ASIN'
                        ? sqlNativeAsin(value)
                        : name === 'ATAN'
                          ? sqlNativeAtan(value)
                          : name === 'ATAN2'
                            ? sqlNativeAtan2(value, numbers[1]!)
                            : name === 'SINH'
                              ? sqlNativeSinh(value)
                              : name === 'COSH'
                                ? sqlNativeCosh(value)
                                : name === 'TANH'
                                  ? sqlNativeTanh(value)
                                  : name === 'SIN'
                                    ? sqlNativeSin(value)
                                    : name === 'COS'
                                      ? sqlNativeCos(value)
                                      : name === 'TAN'
                                        ? sqlNativeTan(value)
                                        : name === 'COT'
                                          ? sqlNativeCot(value)
                                          : sqlNativeLog(value);
    if (!Number.isFinite(result)) throw new Error('DEFAULT: SYSFUNのDOUBLE結果が範囲外です。');
    return sqlDoubleText(result);
  }
  /** SQLBoolean.setValue(String):519–556, distinct from JDBC getBoolean. */
  function sqlNativeBoolean(value: string | null): boolean | null {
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
  function sqlNativeCompareText(a: string | null, b: string | null): number | null {
    if (a === null || b === null) return null;
    for (let i = 0, width = Math.max(a.length, b.length); i < width; i++) {
      const left = i < a.length ? a.charCodeAt(i) : 32;
      const right = i < b.length ? b.charCodeAt(i) : 32;
      if (left !== right) return left < right ? -1 : 1;
    }
    return 0;
  }
  /** SQLBinary:1194–1228. Compare common unsigned bytes; a longer non-pad
   * suffix is greater, even if that byte is below 0x20. This is NOT virtual
   * blank padding as in SQLChar. NULL operands produce UNKNOWN. */
  function sqlNativeCompareBinary(a: Uint8Array | null, b: Uint8Array | null): number | null {
    if (a === null || b === null) return null;
    const width = Math.min(a.length, b.length);
    for (let i = 0; i < width; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
    const longer = a.length > b.length ? a : b;
    for (let i = width; i < longer.length; i++)
      if (longer[i] !== 0x20) return longer === a ? 1 : -1;
    return 0;
  }
  /** SQLBinary.hashCode/equality key only; NEVER an ordering key. */
  function sqlNativeBinaryEqualityKey(value: Uint8Array | null): Uint8Array | null {
    if (value === null) return null;
    let end = value.length;
    while (end && value[end - 1] === 0x20) end--;
    return new Uint8Array(value.subarray(0, end));
  }
  function sqlNativeCompare(kind: string, a: string | null, b: string | null): number | null {
    if (a === null || b === null) return null;
    if (['decimal', 'integer', 'bigint'].includes(kind))
      return Number(exactDecimalOperation('cmp', a, b));
    if (kind === 'double') return Number(a) < Number(b) ? -1 : Number(a) > Number(b) ? 1 : 0;
    if (kind === 'real') {
      const type = { family: 'real' as const, precision: 7, scale: 0 };
      const x = Number(sqlNativeNumberCast(a, type)),
        y = Number(sqlNativeNumberCast(b, type));
      return x < y ? -1 : x > y ? 1 : 0;
    }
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
  function sqlNativeIn(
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
  /** The same predicate ABI in main connections and both bounded SQL children.
   * Closure-free except for the pure text/comparison/LIKE helpers embedded there. */
  function bindSqlPredicateFunctions(db: DatabaseSync): void {
    const text = sqlNativeText;
    db.function('xtea_sql_like', { deterministic: true }, (value, pattern, hasEscape, escape) => {
      const result = sqlNativeLike(
        text(value),
        text(pattern),
        hasEscape === 1 ? text(escape) : undefined,
      );
      return result === null ? null : Number(result);
    });
    db.function(
      'xtea_sql_compare',
      { deterministic: true, useBigIntArguments: true },
      (kind, left, right) => sqlNativeCompare(String(kind), text(left), text(right)),
    );
  }
  /** Original Driver reachable connection state: Session:697–702 never changes
   * Derby READ_COMMITTED (TransactionControl's CS), and managed SQL/import/migration
   * refuses GENERATED AS IDENTITY. Thus no reachable insert can assign the native
   * identity register (LCC:2308–2321). Never substitute SQLite rowid/PRAGMA or
   * control-table numbering. Adding identity/isolation mutation requires extending
   * this owner and those declaration/mutation guards together. */
  function sqlNativeConnectionState(name: string): string | null {
    if (name === 'IDENTITY_VAL_LOCAL') return null;
    if (name === 'CURRENT ISOLATION') return 'CS';
    throw new Error('SQL接続state adapterに未定義のregisterです: ' + name);
  }
  const bound = new WeakSet<DatabaseSync>();
  /** A workspace facade delegates SQL to the already bound physical connection.
   * Registering native functions on it again would replace the carrier callback
   * while prepared statements are still preflighted on the backing connection. */
  function inheritSqlNativeFunctions(view: DatabaseSync, backing: DatabaseSync) {
    if (!bound.has(backing)) throw new Error('Missing workspace native SQL catalog.');
    bound.add(view);
  }
  /** Read within the caller's snapshot, including uncommitted project settings.
   * Isolated readers deserialize the same main snapshot and register this same
   * callback; no host/session identity or separate child adapter is consulted. */
  function sqlContextValue(db: DatabaseSync): SqlCompatibilityContext | null {
    const present = db
      .prepare("SELECT 1 FROM sqlite_schema WHERE name='xtea_sql_context_versions'")
      .get();
    const row = present
      ? db
          .prepare('SELECT context FROM xtea_sql_context_versions ORDER BY revision DESC LIMIT 1')
          .get()
      : undefined;
    const context = row
      ? (JSON.parse(String(row.context)) as SqlCompatibilityContext | null)
      : null;
    if (context && (context.formatProfile !== null || context.territory !== null)) {
      if (
        !context.formatProfile ||
        sqlLocaleProfileTerritory(context.formatProfile) !== context.territory
      )
        throw new Error('SQL互換contextのterritory/profileが不正です。');
    }
    return context;
  }
  function sqlRegisterValue(db: DatabaseSync, name: string): string | null {
    return sqlConnectionRegister(name, sqlContextValue(db));
  }
  /** Called for each fresh/reopened platform connection. Pure callbacks capture no
   * state; context-dependent callbacks read this DB's versioned SQL settings
   * within the statement snapshot. No session/clock/timer is retained.
   * SQLite evaluates arguments eagerly. */
  function bindSqlNativeFunctions(db: DatabaseSync, immutableReadSnapshot = false): void {
    if (bound.has(db)) return;
    bindSqlPredicateFunctions(db);
    const text = sqlNativeText;
    db.function('xtea_sql_connection', { deterministic: false }, (name) =>
      sqlNativeConnectionState(String(name)),
    );
    db.function('xtea_sql_register', { deterministic: false }, (name) =>
      sqlRegisterValue(db, String(name)),
    );
    // A metadata carrier, not a row-scanning validator. The connection boundary
    // validates its pins once before execution, even when SQLite skips all rows.
    db.function('xtea_sql_execution_context', { deterministic: false }, (metadata, value) => {
      assertSqlExecutionPreflight(db, metadata);
      return value;
    });
    db.function(
      'xtea_sql_default_context',
      { deterministic: false, useBigIntArguments: true },
      (names, value) => {
        validateSqlDefaultDependencies(JSON.parse(String(names)), sqlContextValue(db));
        return value;
      },
    );
    db.function(
      'xtea_sql_default_profile',
      { deterministic: false, useBigIntArguments: true },
      (value) => {
        validateSqlDefaultDependencies([{ kind: 'case' }], sqlContextValue(db));
        return value;
      },
    );
    db.function('xtea_sql_register_assignment', { deterministic: true }, (target, size, value) => {
      const source = text(value);
      if (source === null) return null;
      const width = Number(size);
      if (
        !['CHAR', 'VARCHAR', 'CLOB'].includes(String(target)) ||
        !Number.isInteger(width) ||
        width < 1 ||
        width > (target === 'CHAR' ? 254 : target === 'VARCHAR' ? 32672 : 2147483647)
      )
        throw new Error('SQL接続registerのDEFAULT代入型/長が不正です。');
      if (/[^ ]/.test(source.slice(width)))
        throw new Error('SQL接続registerのDEFAULTが列の文字数を超えます。');
      return target === 'CHAR' ? source.slice(0, width).padEnd(width) : source.slice(0, width);
    });
    db.function('xtea_sql_blob', { deterministic: true }, (hex) => {
      if (typeof hex !== 'string' || !/^(?:[0-9a-f]{2})*$/i.test(hex))
        throw new Error('SQL binary carrierの形式が不正です。');
      return Buffer.from(hex, 'hex');
    });
    db.function(
      'xtea_sql_input',
      { deterministic: true, useBigIntArguments: true },
      (target, value) => {
        if (value === null) return null;
        if (target === 'BOOLEAN') return text(value) === 'true' || text(value) === '1' ? 1 : 0;
        if (sqlTypeBinary(String(target)) && !(value instanceof Uint8Array))
          throw new Error('BINARY入力はraw-byte carrierを指定してください。');
        if (target === 'REAL') {
          const number = Number(value);
          if (!Number.isFinite(number) || number !== Math.fround(number))
            throw new Error('REAL列にはcanonical binary32値が必要です。');
          return sqlDoubleText(number);
        }
        return typeof value === 'bigint' ? String(value) : value;
      },
    );
    db.function(
      'xtea_sql_value',
      { deterministic: true, useBigIntArguments: true },
      (value, kind) => {
        if (value === null) return null;
        if (kind === 'boolean') return value === 0n || value === 0 ? 'false' : 'true';
        return kind === 'string' ? text(value) : value;
      },
    );
    db.function('xtea_sql_real_key', { deterministic: true, useBigIntArguments: true }, (value) =>
      value === null
        ? null
        : Number(sqlNativeNumberCast(text(value), { family: 'real', precision: 7, scale: 0 })),
    );
    const bytes = (value: string | null) => (value === null ? null : sqlNativeTextBytes(value));
    db.function('xtea_sql_cast_constant', { deterministic: true }, (target, value) =>
      bytes(sqlCastConstantText(String(target), text(value))),
    );
    db.function('xtea_sql_case', { deterministic: false }, (upper, value) => {
      if (upper !== 0 && upper !== 1) throw new Error('SQL case adapterのmodeは0/1です。');
      return value === null
        ? null
        : bytes(sqlLocaleCase(text(value), upper === 1, sqlContextValue(db)?.formatProfile));
    });
    // Explicit adapter ABI for profile previews/output, not an invented Derby
    // SQL function or a replacement for JDBC temporal->CHAR presentation.
    db.function('xtea_sql_locale_format', { deterministic: false }, (type, value) => {
      if (!['DATE', 'TIME', 'TIMESTAMP'].includes(String(type)))
        throw new Error('SQL locale formatの型が不正です。');
      if (value === null) return null;
      const profile = sqlContextValue(db)?.formatProfile;
      if (!profile) throw new Error('D15: DB territory/format/calendar profileが未設定です。');
      return formatSqlLocaleTemporal(type as SqlTemporalFamily, text(value)!, profile);
    });
    const descriptor = (value: unknown): SqlNativeNumberType => {
      const type = JSON.parse(String(value)) as SqlNativeNumberType;
      if ([type.precision, type.scale].some((n) => Number.isInteger(n) && n > 100000))
        throw new SqliteResourceRefusal('DEFAULT: native数値descriptorが不正です。');
      if (
        !['integer', 'bigint', 'decimal', 'real', 'double'].includes(type.family) ||
        !Number.isInteger(type.precision) ||
        !Number.isInteger(type.scale) ||
        type.precision < 0 ||
        type.scale < 0 ||
        (type.bits !== undefined && ![16, 32, 64].includes(type.bits))
      )
        throw new Error('DEFAULT: native数値descriptorが不正です。');
      return type;
    };
    // Internal typed-DVD ABI. Profiles and encoded objects are explicit JSON
    // metadata; binary business values never pass through these text readers.
    // No legacy default timezone/territory is inferred by registration.
    const calendarString = (value: unknown): string => {
      if (typeof value !== 'string')
        throw new Error('TIMESTAMP arithmetic: TEXT metadata required.');
      return value;
    };
    const timestampDVD = (value: unknown): nativeCalendar.SqlNativeTimestampValue | null =>
      value === null
        ? null
        : (JSON.parse(calendarString(value)) as nativeCalendar.SqlNativeTimestampValue | null);
    const calendarProfile = (value: unknown): nativeCalendar.SqlNativeCalendarProfile =>
      JSON.parse(calendarString(value)) as nativeCalendar.SqlNativeCalendarProfile;
    const dvdWire = (value: nativeCalendar.SqlNativeTimestampValue | null) =>
      value === null ? null : JSON.stringify(value);
    db.function(
      'xtea_sql_timestamp_dvd',
      { deterministic: true },
      (type, value, currentDate, role) => {
        if (
          !['DATE', 'TIME', 'TIMESTAMP'].includes(String(type)) ||
          !['operand', 'receiver'].includes(String(role))
        )
          throw new Error('TIMESTAMP arithmetic: invalid typed input metadata.');
        return dvdWire(
          nativeCalendar.sqlNativeTimestampValue(
            type as SqlTemporalFamily,
            value === null ? null : calendarString(value),
            calendarString(currentDate),
            role as 'operand' | 'receiver',
          ),
        );
      },
    );
    db.function(
      'xtea_sql_timestamp_add',
      { deterministic: true, useBigIntArguments: true },
      (interval, count, value, profile) =>
        dvdWire(
          nativeCalendar.sqlNativeTimestampAdd(
            String(interval) as nativeCalendar.SqlNativeTimestampInterval,
            count === null
              ? null
              : typeof count === 'string' || typeof count === 'number' || typeof count === 'bigint'
                ? String(count)
                : calendarString(count),
            timestampDVD(value),
            calendarProfile(profile),
          ),
        ),
    );
    db.function(
      'xtea_sql_timestamp_diff',
      { deterministic: true },
      (interval, left, right, profile) =>
        nativeCalendar.sqlNativeTimestampDiff(
          String(interval) as nativeCalendar.SqlNativeTimestampInterval,
          timestampDVD(left),
          timestampDVD(right),
          calendarProfile(profile),
        ),
    );
    db.function('xtea_sql_timestamp_carrier', { deterministic: true }, (value) =>
      nativeCalendar.sqlNativeTimestampCarrier(timestampDVD(value)),
    );
    db.function('xtea_sql_timestamp_field', { deterministic: true }, (field, value) => {
      if (!['YEAR', 'MONTH', 'DAY', 'HOUR', 'MINUTE', 'SECOND'].includes(String(field)))
        throw new Error('TIMESTAMP arithmetic: invalid field.');
      const result = nativeCalendar.sqlNativeTimestampField(
        field as SqlTemporalField,
        timestampDVD(value),
      );
      return result === null ? null : field === 'SECOND' ? sqlDoubleText(result) : String(result);
    });
    db.function('xtea_sql_temporal_text', { deterministic: true }, (type, value, folded, profile) =>
      nativeCalendar.sqlNativeTemporalText(
        String(type) as SqlTemporalFamily,
        text(value),
        Number(folded) === 1,
        profile === null ? undefined : calendarProfile(profile),
      ),
    );
    db.function('xtea_sql_timestamp_cast', { deterministic: true }, (value, profile) =>
      nativeCalendar.sqlNativeTimestampCast(text(value), calendarProfile(profile)),
    );
    db.function(
      'xtea_sql_calendar',
      { deterministic: true },
      (operator, interval, receiverType, receiver, otherType, other, date, profile) =>
        sqlNativeCalendar(
          String(operator),
          String(interval) as nativeCalendar.SqlNativeTimestampInterval,
          String(receiverType) as SqlTemporalFamily,
          text(receiver),
          String(otherType) as SqlTemporalFamily,
          text(other),
          String(date),
          calendarProfile(profile),
        ),
    );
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
    db.function(
      'xtea_sql_number_cast',
      { deterministic: true, useBigIntArguments: true },
      (type, character, value) =>
        sqlNativeNumberCast(text(value), descriptor(type), Number(character) === 1),
    );
    db.function('xtea_sql_extract', { deterministic: false }, (field, source, value) => {
      if (
        !['YEAR', 'MONTH', 'DAY', 'HOUR', 'MINUTE', 'SECOND'].includes(String(field)) ||
        !['string', 'DATE', 'TIME', 'TIMESTAMP'].includes(String(source))
      )
        throw new Error('DEFAULT: EXTRACT型が不正です。');
      if (value === null) return null;
      const result = sqlExtractTemporal(
        String(field) as SqlTemporalField,
        text(value),
        source === 'string' ? undefined : (source as SqlTemporalFamily),
        sqlContextValue(db)?.formatProfile,
      );
      return result === null
        ? null
        : source === 'TIMESTAMP' && field === 'SECOND'
          ? sqlDoubleText(result)
          : String(result);
    });
    db.function(
      'xtea_sql_temporal',
      { deterministic: false },
      (target, source, approximate, value) => {
        if (!['DATE', 'TIME', 'TIMESTAMP'].includes(String(target)))
          throw new Error('DEFAULT: 日時型が不正です。');
        if (value === null) return null;
        return sqlNativeTemporal(
          target as SqlTemporalFamily,
          String(source),
          approximate === 1,
          text(value),
          sqlContextValue(db)?.formatProfile,
        );
      },
    );
    db.function('xtea_sql_timestamp_part', { deterministic: false }, (target, source, value) =>
      value === null
        ? null
        : target === 'DATE'
          ? sqlTimestampDate(text(value)!, source === 'DATE', sqlContextValue(db)?.formatProfile)
          : sqlTimestampTime(text(value)!, source === 'TIME', sqlContextValue(db)?.formatProfile),
    );
    db.function(
      'xtea_sql_coalesce',
      { deterministic: true, varargs: true },
      (...args) => args.find((value) => value !== null) ?? null,
    );
    // CoalesceFunctionNode:262,277,288: construct the entire array, then
    // evaluate the receiver again. Its value is ignored, its errors are not.
    db.function('xtea_sql_coalesce_receiver', { deterministic: true, varargs: true }, (...args) => {
      args.pop(); // evaluated receiver, not an element of the original array
      return args.find((value) => value !== null) ?? null;
    });
    db.function('xtea_sql_integer_get', { deterministic: true }, (value, approximate) => {
      const result = sqlNativeInt(text(value), approximate === 1);
      return result === null ? null : String(result);
    });
    db.function('xtea_sql_boolean', { deterministic: true }, (value) => {
      const result = sqlNativeBoolean(text(value));
      return result === null ? null : Number(result);
    });
    db.function('xtea_sql_boolean_text', { deterministic: true }, (value) =>
      value === null ? null : value ? 'true' : 'false',
    );
    // RAND/RANDOM are catalog non-deterministic even with constant SQL args.
    db.function('xtea_sql_sysfun', { deterministic: false, varargs: true }, (name, ...args) => {
      return sqlNativeSysfun(String(name) as SqlNativeSysfun, args.map(text));
    });
    db.function('xtea_sql_in', { deterministic: true, varargs: true }, (kind, ...args) => {
      const left = text(args.pop());
      const result = sqlNativeIn(String(kind), args.map(text), left);
      return result === null ? null : Number(result);
    });
    const binary = (value: unknown): Uint8Array | null => {
      if (value === null) return null;
      if (!(value instanceof Uint8Array)) throw new Error('DEFAULT: binary値はbytesだけです。');
      return value;
    };
    // Keep raw left transport for the result; comparison alone coerces it.
    // A callback argument is evaluated once, unlike a duplicated CASE operand.
    db.function('xtea_sql_nullif', { deterministic: true }, (kind, left, right) => {
      const comparison =
        kind === 'binary'
          ? sqlNativeCompareBinary(binary(left), binary(right))
          : sqlNativeCompare(String(kind), text(left), text(right));
      return comparison === 0 ? null : left;
    });
    // Equality canonicalization only (IN/GROUP/SET/uniqueness), never ORDER.
    // SQLBinary compares the unmodified common prefix for ordering.
    db.function('xtea_sql_binary_key', { deterministic: true }, (raw) => {
      return sqlNativeBinaryEqualityKey(binary(raw));
    });
    db.function('xtea_sql_binary_compare', { deterministic: true }, (left, right) =>
      sqlNativeCompareBinary(binary(left), binary(right)),
    );
    db.function('xtea_sql_binary_normalize', { deterministic: true }, (target, width, value) =>
      sqlNativeBinaryCast(binary(value), String(target), Number(width), true),
    );
    db.function('xtea_sql_binary_cast', { deterministic: true }, (target, width, value) =>
      sqlNativeBinaryCast(binary(value), String(target), Number(width)),
    );
    db.function('xtea_sql_binary_concat', { deterministic: true }, (left, right) =>
      sqlNativeBinaryConcat(binary(left), binary(right)),
    );
    db.function('xtea_sql_binary_length', { deterministic: true }, (value) =>
      sqlNativeBinaryLength(binary(value)),
    );
    db.function('xtea_sql_concat', { deterministic: true, varargs: true }, (...args) => {
      if (args.length !== 2 && args.length !== 3) throw new Error('CONCATの内部引数数が不正です。');
      const family = args.length === 3 ? String(args.shift()) : 'legacy';
      return bytes(sqlNativeConcat(family, text(args[0]), text(args[1])));
    });
    db.function('xtea_sql_real_text', { deterministic: true }, (value) =>
      value === null ? null : javaFloatString(Number(text(value))),
    );
    db.function(
      'xtea_sql_selected_string',
      { deterministic: true },
      (operator, size, varying, value) => {
        if (varying !== 0 && varying !== 1) throw new Error('SQL string resultの型が不正です。');
        return bytes(
          sqlNativeSelectedString(String(operator), text(value), Number(size), varying === 1),
        );
      },
    );
    db.function('xtea_sql_character', { deterministic: true }, (target, size, error, value) => {
      const source = text(value),
        width = Number(size);
      if (source === null) return null;
      if (
        !['CHAR', 'VARCHAR', 'CLOB', 'LONG VARCHAR'].includes(String(target)) ||
        !Number.isInteger(width) ||
        width < 1 ||
        width >
          (target === 'CLOB'
            ? 2147483647
            : target === 'CHAR'
              ? 254
              : target === 'LONG VARCHAR'
                ? 32700
                : 32672)
      )
        throw new Error('DEFAULT: CHAR/VARCHAR長が不正です。');
      if (error === 1 && /[^ ]/.test(source.slice(width)))
        throw new Error('DEFAULT: 固定長値の文字CASTで切捨てが起きます。');
      return bytes(
        target === 'CHAR' ? source.slice(0, width).padEnd(width) : source.slice(0, width),
      );
    });
    db.function('xtea_sql_length', { deterministic: true }, (fixed, value) => {
      if (value === null) return null;
      if (Number(fixed) === -2) {
        if (!(value instanceof Uint8Array))
          throw new Error('LENGTH(binary)にはraw-byte carrierが必要です。');
        return sqlNativeBinaryLength(value);
      }
      return String(Number(fixed) < 0 ? text(value)!.length : Number(fixed));
    });
    db.function(
      'xtea_sql_substring',
      { deterministic: true },
      (value, start, length, maximum, flags) =>
        bytes(
          sqlNativeSubstring(
            text(value),
            text(start),
            text(length),
            Number(maximum),
            Number(flags),
          ),
        ),
    );
    db.function('xtea_sql_locate', { deterministic: true }, (needle, value, start, approximate) => {
      const result = sqlNativeLocate(text(needle), text(value), text(start), approximate === 1);
      return result === null ? null : String(result);
    });
    db.function('xtea_sql_trim', { deterministic: true }, (value, character, mode) =>
      bytes(sqlNativeTrim(text(value), text(character), String(mode))),
    );
    if (typeof db.prepare === 'function')
      bindSqlExecutionPreflight(
        db,
        (dependencies) => validateSqlDefaultDependencies(dependencies, sqlContextValue(db)),
        immutableReadSnapshot,
        withSqliteResourceBoundary,
      );
    bound.add(db);
  }

  /** Derive authorization names from actual catalog registration, not a second
   * allowlist which can silently omit newly implemented functions. */
  function sqlNativeFunctionNames(): string[] {
    const names: string[] = [];
    bindSqlNativeFunctions({
      function(name: string) {
        names.push(name);
      },
    } as unknown as DatabaseSync);
    return names;
  }

  /** Catalog-owned isolated-reader bridge. Add new catalog helpers here once;
   * predicate lowering and both child programs consume the same registration. */

  return {
    sqlNativeNumber,
    sqlNativeCastConstant,
    sqlNativeNumberCast,
    sqlNativeTemporal,
    sqlNativeSelectedString,
    sqlBindingContext,
    sqlDependencyCollector,
    validateSqlDefaultDependencies,
    sqlNativeCalendar,
    sqlNativeConcat,
    sqlNativeBinaryCast,
    sqlNativeBinaryConcat,
    sqlNativeBinaryLength,
    sqlNativeTextBytes,
    sqlNativeText,
    sqlNativeInt,
    sqlNativeSubstring,
    sqlNativeLocate,
    sqlNativeTrim,
    sqlNativeLike,
    sqlNativeRandomStep,
    sqlNativeRandomSeed,
    sqlNativeSysfun,
    sqlNativeBoolean,
    sqlNativeCompareText,
    sqlNativeCompareBinary,
    sqlNativeBinaryEqualityKey,
    sqlNativeCompare,
    sqlNativeIn,
    bindSqlPredicateFunctions,
    sqlNativeConnectionState,
    bindSqlNativeFunctions,
    inheritSqlNativeFunctions,
    sqlNativeFunctionNames,
  };
}
export const {
  sqlNativeNumber,
  sqlNativeCastConstant,
  sqlNativeNumberCast,
  sqlNativeTemporal,
  sqlNativeSelectedString,
  sqlBindingContext,
  sqlDependencyCollector,
  validateSqlDefaultDependencies,
  sqlNativeCalendar,
  sqlNativeConcat,
  sqlNativeBinaryCast,
  sqlNativeBinaryConcat,
  sqlNativeBinaryLength,
  sqlNativeTextBytes,
  sqlNativeText,
  sqlNativeInt,
  sqlNativeSubstring,
  sqlNativeLocate,
  sqlNativeTrim,
  sqlNativeLike,
  sqlNativeRandomStep,
  sqlNativeRandomSeed,
  sqlNativeSysfun,
  sqlNativeBoolean,
  sqlNativeCompareText,
  sqlNativeCompareBinary,
  sqlNativeBinaryEqualityKey,
  sqlNativeCompare,
  sqlNativeIn,
  bindSqlPredicateFunctions,
  sqlNativeConnectionState,
  bindSqlNativeFunctions,
  inheritSqlNativeFunctions,
  sqlNativeFunctionNames,
} = createSqlNativeCatalog({
  SqliteResourceRefusal,
  withSqliteResourceBoundary,
  bindSqlExecutionPreflight,
  assertSqlExecutionPreflight,
  nativeCalendar,
  sqlNativeSin,
  sqlNativeCos,
  sqlNativeTan,
  sqlNativeCot,
  sqlNativeSinh,
  sqlNativeCosh,
  sqlNativeTanh,
  sqlNativeAcos,
  sqlNativeAsin,
  sqlNativeAtan,
  sqlNativeAtan2,
  sqlNativeLog10,
  sqlNativeExp,
  sqlNativeLog,
  javaDoubleString,
  sqlConnectionRegister,
  sqlLocaleCase,
  sqlLocaleProfileTerritory,
  formatSqlLocaleTemporal,
  javaFloatString,
  javaFloatDecimalString,
  javaNumericInput,
  parseFiniteFloat32,
  sqlExtractTemporal,
  parseSqlTemporalConstructor,
  parseSqlTemporal,
  sqlCastConstantText,
  sqlTimestampDate,
  sqlTimestampTime,
  sqlTypeFamily,
  sqlTypeBinary,
  sqlPredicateComparable,
  sqlBinaryPlanRefusal,
  divideExactDecimalAtScale,
  exactDecimalOperation,
  evaluateDerbyNumeric,
  normalizeDerbyDecimal,
});

export function sqlNativeFunctionSource(): string {
  const prefix =
    [
      sqlExecutionDependencySource(),
      sqlTypeFunctionSource(),
      float32FunctionSource(),
      sqlTemporalFunctionSource(),
      'const sqlNativeExp=(' +
        sqlNativeExp.toString() +
        ');const sqlNativeLog=(' +
        sqlNativeLog.toString() +
        ');',
      'const javaNumericInput=(' + createJavaNumericInput.toString() + ')(javaDoubleString);',
      'const sqlConnectionRegister=(' + sqlConnectionRegister.toString() + ');',
      sqlNativeTrigFunctionSource(),
      sqlNativeInverseFunctionSource(),
      sqlNativeHyperbolicFunctionSource(),
      nativeCalendar.sqlNativeCalendarFunctionSource(),
    ].join('\n') + '\n';
  return (
    prefix +
    'const {sqlNativeNumber,sqlNativeCastConstant,sqlNativeNumberCast,sqlNativeTemporal,sqlNativeSelectedString,sqlBindingContext,sqlDependencyCollector,validateSqlDefaultDependencies,sqlNativeCalendar,sqlNativeConcat,sqlNativeBinaryCast,sqlNativeBinaryConcat,sqlNativeBinaryLength,sqlNativeTextBytes,sqlNativeText,sqlNativeInt,sqlNativeSubstring,sqlNativeLocate,sqlNativeTrim,sqlNativeLike,sqlNativeRandomStep,sqlNativeRandomSeed,sqlNativeSysfun,sqlNativeBoolean,sqlNativeCompareText,sqlNativeCompareBinary,sqlNativeBinaryEqualityKey,sqlNativeCompare,sqlNativeIn,bindSqlPredicateFunctions,sqlNativeConnectionState,bindSqlNativeFunctions,sqlNativeFunctionNames}=(' +
    createSqlNativeCatalog.toString() +
    ')({SqliteResourceRefusal:SqliteResourceRefusal,withSqliteResourceBoundary:withSqliteResourceBoundary,bindSqlExecutionPreflight:bindSqlExecutionPreflight,assertSqlExecutionPreflight:assertSqlExecutionPreflight,nativeCalendar:nativeCalendar,sqlNativeSin:sqlNativeSin,sqlNativeCos:sqlNativeCos,sqlNativeTan:sqlNativeTan,sqlNativeCot:sqlNativeCot,sqlNativeSinh:sqlNativeSinh,sqlNativeCosh:sqlNativeCosh,sqlNativeTanh:sqlNativeTanh,sqlNativeAcos:sqlNativeAcos,sqlNativeAsin:sqlNativeAsin,sqlNativeAtan:sqlNativeAtan,sqlNativeAtan2:sqlNativeAtan2,sqlNativeLog10:sqlNativeLog10,sqlNativeExp:sqlNativeExp,sqlNativeLog:sqlNativeLog,javaDoubleString:javaDoubleString,sqlConnectionRegister:sqlConnectionRegister,sqlLocaleCase:sqlLocaleCase,sqlLocaleProfileTerritory:sqlLocaleProfileTerritory,formatSqlLocaleTemporal:formatSqlLocaleTemporal,javaFloatString:javaFloatString,javaFloatDecimalString:javaFloatDecimalString,javaNumericInput:javaNumericInput,parseFiniteFloat32:parseFiniteFloat32,sqlExtractTemporal:sqlExtractTemporal,parseSqlTemporalConstructor:parseSqlTemporalConstructor,parseSqlTemporal:parseSqlTemporal,sqlCastConstantText:sqlCastConstantText,sqlTimestampDate:sqlTimestampDate,sqlTimestampTime:sqlTimestampTime,sqlTypeFamily:sqlTypeFamily,sqlTypeBinary:sqlTypeBinary,sqlPredicateComparable:sqlPredicateComparable,sqlBinaryPlanRefusal:sqlBinaryPlanRefusal,divideExactDecimalAtScale:divideExactDecimalAtScale,exactDecimalOperation:exactDecimalOperation,evaluateDerbyNumeric:evaluateDerbyNumeric,normalizeDerbyDecimal:normalizeDerbyDecimal});'
  );
}
