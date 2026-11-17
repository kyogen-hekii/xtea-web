import {
  parseSqlLocaleTemporal,
  sqlLocaleCase,
  sqlLocaleProfileTerritory,
  sqlLocaleFunctionSource,
  type SqlLocaleProfile,
} from './sql-locale-profile';

export type SqlTemporalFamily = 'DATE' | 'TIME' | 'TIMESTAMP';
export type SqlTemporalField = 'YEAR' | 'MONTH' | 'DAY' | 'HOUR' | 'MINUTE' | 'SECOND';
/** Closed serialization boundary: runtime dependencies are explicit parameters. */
function createSqlTemporal(dependencies: {
  parseSqlLocaleTemporal: typeof parseSqlLocaleTemporal;
  sqlLocaleCase: typeof sqlLocaleCase;
  sqlLocaleProfileTerritory: typeof sqlLocaleProfileTerritory;
}) {
  const { parseSqlLocaleTemporal, sqlLocaleCase, sqlLocaleProfileTerritory } = dependencies;

  /** CastNode:489–566 and StringUtil.SQLToUpperCase: Java trim, then fixed
   * English Java8 casing, never database/host locale. Only folded CHAR casts
   * to these destinations use this path; other destinations keep their input. */
  function sqlCastConstantText(target: string, value: string | null): string | null {
    if (
      value === null ||
      ![
        'BIT',
        'BOOLEAN',
        'DATE',
        'TIME',
        'TIMESTAMP',
        'TINYINT',
        'SMALLINT',
        'INTEGER',
        'BIGINT',
        'REAL',
        'DOUBLE',
      ].includes(target)
    )
      return value;
    let start = 0,
      end = value.length;
    while (start < end && value.charCodeAt(start) <= 32) start++;
    while (end > start && value.charCodeAt(end - 1) <= 32) end--;
    return sqlLocaleCase(value.slice(start, end), true, 'java8-en-US-long-utc-v1');
  }
  /** Source-defined SQL temporal text, independent of the host timezone/locale.
   * Derby 10.12 SQLDate:761–800,905–924; SQLTime:497–518,859–870;
   * SQLTimestamp:568–600. End-of-day is a value, not the next day's midnight. */

  const pad = (n: number) => String(n).padStart(2, '0');
  const leap = (year: number) => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  function daysInMonth(year: number, month: number, julian = false): number {
    return month === 2
      ? (julian ? year % 4 === 0 : leap(year))
        ? 29
        : 28
      : [4, 6, 9, 11].includes(month)
        ? 30
        : 31;
  }
  function isSqlDate(value: string): boolean {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const [year, month, day] = value.split('-').map(Number) as [number, number, number];
    return (
      year >= 1 &&
      year <= 9999 &&
      month >= 1 &&
      month <= 12 &&
      day >= 1 &&
      day <= daysInMonth(year, month)
    );
  }
  function isSqlTemporalValue(type: SqlTemporalFamily, value: string): boolean {
    if (type === 'DATE') return isSqlDate(value);
    const time = type === 'TIMESTAMP' ? value.slice(11) : value;
    if (type === 'TIMESTAMP' && (value[10] !== ' ' || !isSqlDate(value.slice(0, 10)))) return false;
    // SQLTime has no fractional part; SQLTimestamp keeps nanos even at hour 24.
    return new RegExp(
      '^(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d|24:00:00)' +
        (type === 'TIMESTAMP' ? '(?:\\.\\d{1,9})?' : '') +
        '$',
    ).test(time);
  }
  /** GregorianCalendar's default 1582-10-15 cutover. SQLDate subsequently
   * validates the resulting Y/M/D with Gregorian leap rules (so Julian Feb 29
   * in 1500 is rejected, whereas ordinal 365 becomes December 30). */
  function sqlOrdinalDate(value: string): string {
    if (!/^\d{7}$/.test(value)) throw new Error('DATEの日序はYYYYDDDで指定してください。');
    const year = Number(value.slice(0, 4));
    let ordinal = Number(value.slice(4));
    if (year < 1 || ordinal < 1 || ordinal > 366) throw new Error('DATEの年内日序が範囲外です。');
    const julian = year < 1582;
    // Calendar.add(DAY_OF_YEAR) skips October 5–14 in the cutover year.
    if (year === 1582 && ordinal >= 278) ordinal += 10;
    let month = 1;
    while (month <= 12 && ordinal > daysInMonth(year, month, julian)) {
      ordinal -= daysInMonth(year, month++, julian);
    }
    const result = String(year).padStart(4, '0') + '-' + pad(month) + '-' + pad(ordinal);
    if (!isSqlDate(result)) throw new Error('DATEの年内日序が範囲外です。');
    return result;
  }
  /** SQLTimestamp(date,time): SQLDate operands copy encodedDate directly;
   * character operands cross SQLChar.getDate -> SQLDate.getDate(Calendar).
   * GregorianCalendar normalizes its 1582-10-05..14 gap forward ten days.
   * SQLTimestamp:419–430; SQLChar:511–535; SQLDate:124–146,702–708.
   * This is an explicit JDBC coercion, never a rewrite of stored DATE carriers. */
  function sqlTimestampDate(
    value: string,
    typed: boolean,
    profile?: SqlLocaleProfile | null,
  ): string {
    const date = parseSqlTemporal('DATE', value, undefined, profile);
    if (typed || date < '1582-10-05' || date > '1582-10-14') return date;
    return '1582-10-' + String(Number(date.slice(8)) + 10);
  }

  /** SQLTimestamp(date,time): SQLTime operands copy encodedTime directly;
   * character operands cross SQLChar.getTime -> SQLTime.getTime(Calendar) and
   * therefore explicitly normalize end-of-day. SQLTimestamp:432–441;
   * SQLChar:557–566; SQLTime:795–812. This is NOT the TIME value carrier policy. */
  function sqlTimestampTime(
    value: string,
    typed: boolean,
    profile?: SqlLocaleProfile | null,
  ): string {
    const time = parseSqlTemporal('TIME', value, undefined, profile);
    return !typed && time === '24:00:00' ? '00:00:00' : time;
  }

  /** Sort/equality key for validated, lossless TIMESTAMP carriers. SQLTimestamp
   * compares encoded date, time and nanoseconds (SQLTimestamp.java:337–350), not
   * fractional spelling. Never change the stored carrier or normalize hour 24 to
   * the following date. Locale parsing/calendar coercion belongs to the existing
   * temporal adapters, not this key. Closure-free for bounded SQL-child reuse. */
  function sqlTimestampComparisonKey(value: string): string {
    const parts =
      /^(\d{4}-\d{2}-\d{2} (?:(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d|24:00:00))(?:\.(\d{1,9}))?$/.exec(
        value,
      );
    if (!parts) throw new Error('TIMESTAMPの保存形式を確認してください。');
    return parts[1]! + '.' + (parts[2] ?? '').padEnd(9, '0');
  }

  /** DateTimeParser:58–130,175–223. Java 8 Character.isDigit(char) is
   * BMP-only. These Nd starts come from its pinned UnicodeData (6.2), not the
   * host Unicode tables; supplementary/newer digits must not become accepted.
   * Also shared by Session's Integer.parseInt boundary (same Character digit rule). */
  function sqlTemporalDigits(text: string): string {
    const starts = [
      0x0030, 0x0660, 0x06f0, 0x07c0, 0x0966, 0x09e6, 0x0a66, 0x0ae6, 0x0b66, 0x0be6, 0x0c66,
      0x0ce6, 0x0d66, 0x0e50, 0x0ed0, 0x0f20, 0x1040, 0x1090, 0x17e0, 0x1810, 0x1946, 0x19d0,
      0x1a80, 0x1a90, 0x1b50, 0x1bb0, 0x1c40, 0x1c50, 0xa620, 0xa8d0, 0xa900, 0xa9d0, 0xaa50,
      0xabf0, 0xff10,
    ];
    return text.replace(/./g, (char) => {
      const code = char.charCodeAt(0),
        start = starts.find((zero) => code >= zero && code < zero + 10);
      return start === undefined ? char : String(code - start);
    });
  }
  function sqlTemporalParser(text: string) {
    let at = 0,
      separator = '';
    const syntax = (): never => {
      throw new Error('standard datetime syntax');
    };
    const update = () => {
      separator = text[at] ?? '';
      if (separator === ' ' && /^ *$/.test(text.slice(at))) {
        at = text.length;
        separator = '';
      }
    };
    return {
      get separator() {
        return separator;
      },
      nextSeparator: () => /[^\p{L}\p{N}]/u.exec(text.slice(1))?.[0] ?? '',
      integer(max: number, truncated: boolean, separators: string[], fraction = false) {
        const start = at;
        while (/^[0-9]$/.test(text[at] ?? '')) at++;
        const count = at - start;
        if (count > max || (truncated ? count === 0 && !fraction : count !== max)) syntax();
        let value = Number(text.slice(start, at));
        update();
        if (!separators.includes(separator)) syntax();
        if (separator) at++;
        if (fraction) value *= 10 ** (max - count);
        return value;
      },
      choice() {
        const value = text.slice(at, at + 2);
        if (value !== 'AM' && value !== 'PM') syntax();
        at += 2;
        update();
        return value;
      },
      end() {
        if (!/^ *$/.test(text.slice(at))) syntax();
        separator = '';
      },
    };
  }
  /** The three original standard grammars, including their separator/end quirks.
   * SQLDate:420–471; SQLTime:429–518; SQLTimestamp:568–600. No locale fallback. */
  function parseSqlStandardTemporal(
    type: SqlTemporalFamily,
    text: string,
    jdbcEscape: boolean,
  ): string {
    const p = sqlTemporalParser(text),
      next = p.nextSeparator();
    // SQLDate's USA/EUR and SQLTime's clock range checks happen after the
    // syntax-fallback branch. Timestamp parsing (also embedded ISO carriers)
    // performs its checks inside the catchable parseDateOrTimestamp call.
    const range = (message: string): never => {
      throw Object.assign(new RangeError(message), {
        localeFallback: type === 'TIMESTAMP' || next === '-',
      });
    };
    let year = 0,
      month = 0,
      day = 0,
      hour = 0,
      minute = 0,
      second = 0,
      fraction = '';
    if (type === 'TIMESTAMP' || next === '-') {
      year = p.integer(4, false, ['-']);
      month = p.integer(2, true, ['-']);
      day = p.integer(2, true, type === 'DATE' ? ['-', ' ', ''] : ['-', ' ']);
      if (p.separator) {
        const expected = p.separator === ' ' ? ':' : '.';
        hour = p.integer(2, true, ['.', ':']);
        if (p.separator === expected) {
          minute = p.integer(2, false, ['.', ':']);
          if (p.separator === expected) {
            second = p.integer(2, false, ['.', ':', '']);
            if (p.separator === '.') {
              p.integer(9, true, [''], true);
              const digits = /\.(\d*) *$/.exec(text)?.[1] ?? '';
              fraction = digits ? '.' + digits : '';
            }
          }
        }
      }
    } else if (type === 'DATE') {
      if (jdbcEscape || !['/', '.'].includes(next)) throw new Error('standard date syntax');
      const first = p.integer(2, true, [next]),
        last = p.integer(2, true, [next]);
      year = p.integer(4, false, ['']);
      month = next === '/' ? first : last;
      day = next === '/' ? last : first;
    } else {
      hour = p.integer(2, true, ['.', ':', ' ']);
      let ampm = '';
      if (p.separator === '.') {
        if (jdbcEscape) throw new Error('standard time syntax');
        minute = p.integer(2, false, ['.', '']);
        if (p.separator === '.') second = p.integer(2, false, ['']);
      } else if (p.separator === ':') {
        minute = p.integer(2, false, [':', ' ', '']);
        if (p.separator === ':') second = p.integer(2, false, ['']);
        else if (p.separator === ' ') ampm = p.choice();
      } else ampm = p.choice();
      if (ampm) {
        if (jdbcEscape) throw new Error('standard time syntax');
        if (hour > 12) range('時刻の範囲が不正です: ' + text);
        if (ampm === 'AM' && hour === 12) hour = minute === 0 ? 24 : 0;
        if (ampm === 'PM' && hour < 12) hour += 12;
      }
    }
    p.end();
    const date = String(year).padStart(4, '0') + '-' + pad(month) + '-' + pad(day);
    const time = pad(hour) + ':' + pad(minute) + ':' + pad(second);
    if ((type !== 'TIME' || next === '-') && !isSqlDate(date))
      range('日時定数の範囲が不正です: ' + text);
    if (!isSqlTemporalValue('TIME', time)) range('時刻の範囲が不正です: ' + text);
    return type === 'DATE' ? date : type === 'TIME' ? time : date + ' ' + time + fraction;
  }
  /** Localized fallback requires D15's explicit database profile, never Date/Intl.
   * Same-type typed copies retain their lossless carrier. */
  function parseSqlTemporal(
    type: SqlTemporalFamily,
    input: string,
    source?: SqlTemporalFamily,
    profileOrEscape?: SqlLocaleProfile | null | boolean,
    jdbcEscape = false,
  ): string {
    const profile = typeof profileOrEscape === 'boolean' ? undefined : profileOrEscape;
    if (typeof profileOrEscape === 'boolean') jdbcEscape = profileOrEscape;
    if (profile !== undefined && profile !== null) sqlLocaleProfileTerritory(profile);
    let result: string;
    try {
      result = parseSqlStandardTemporal(
        source === 'DATE' && type === 'TIMESTAMP' ? 'DATE' : type,
        sqlTemporalDigits(input),
        jdbcEscape,
      );
    } catch (error) {
      if (
        error instanceof RangeError &&
        !(error as RangeError & { localeFallback: boolean }).localeFallback
      )
        throw error;
      if (profile) {
        try {
          return parseSqlLocaleTemporal(type, input, profile);
        } catch (localeError) {
          // SQLTimestamp preserves its original standard exception when its
          // separate localized retry fails; it does not turn range into syntax.
          if (error instanceof RangeError) throw error;
          throw localeError;
        }
      }
      if (error instanceof RangeError) throw error;
      throw new Error(
        'D15 DB日時context: locale固有の日時には明示的なDB territory/formatの決定が必要です: ' +
          input,
      );
    }
    if (source === 'DATE' && type === 'TIMESTAMP')
      return sqlTimestampDate(result, false, profile) + ' 00:00:00';
    if (type === 'DATE' && source === 'TIMESTAMP') return sqlTimestampDate(result, false, profile);
    return type === 'TIME' && source === 'TIMESTAMP' && result === '24:00:00' ? '00:00:00' : result;
  }

  /** Context-free constructor spellings, distinct from DATE/TIMESTAMP literals.
   * SQLDate.computeDateFunction accepts YYYYDDD; SQLTimestamp accepts 14 digits. */
  function parseSqlTemporalConstructor(
    type: SqlTemporalFamily,
    value: string,
    source?: SqlTemporalFamily,
    profile?: SqlLocaleProfile | null,
  ): string {
    if (profile !== undefined && profile !== null) sqlLocaleProfileTerritory(profile);
    if (!source && type === 'DATE' && /^\d{7}$/.test(value)) return sqlOrdinalDate(value);
    if (!source && type === 'TIMESTAMP' && /^\d{14}$/.test(value))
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
    return parseSqlTemporal(type, value, source, profile);
  }

  /** Same reviewed helpers for isolated SQLite readers, not another calendar implementation. */

  /** ExtractOperatorNode:84–170, SQLTimestamp:684–785. Typed operands read
   * encoded fields. Character operands cross an ordinary non-folded DATE/TIME
   * CAST (bindCastNodeOnly), including its JDBC Calendar gap/hour-24 boundary.
   * TIMESTAMP SECOND alone exposes DOUBLE including nanos.
   * Shared with runtime SQL consumers; NULL typing is validated by the caller. */
  function sqlExtractTemporal(
    field: SqlTemporalField,
    value: string | null,
    source?: SqlTemporalFamily,
    profile?: SqlLocaleProfile | null,
  ): number | null {
    const date = ['YEAR', 'MONTH', 'DAY'].includes(field);
    const type = source ?? (date ? 'DATE' : 'TIME');
    if ((date && type === 'TIME') || (!date && type === 'DATE'))
      throw new Error('EXTRACT: 引数の日時型が不正です。');
    if (value === null) return null;
    const text = source
      ? parseSqlTemporal(type, value, undefined, profile)
      : date
        ? sqlTimestampDate(value, false, profile)
        : sqlTimestampTime(value, false, profile);
    if (date)
      return Number(
        text.slice(
          field === 'YEAR' ? 0 : field === 'MONTH' ? 5 : 8,
          field === 'YEAR' ? 4 : field === 'MONTH' ? 7 : 10,
        ),
      );
    const time = type === 'TIMESTAMP' ? text.slice(11) : text;
    if (field === 'HOUR') return Number(time.slice(0, 2));
    if (field === 'MINUTE') return Number(time.slice(3, 5));
    return (
      Number(time.slice(6, 8)) +
      (type === 'TIMESTAMP' ? Number((time.split('.')[1] ?? '').padEnd(9, '0')) / 1e9 : 0)
    );
  }

  return {
    sqlCastConstantText,
    isSqlDate,
    isSqlTemporalValue,
    sqlOrdinalDate,
    sqlTimestampDate,
    sqlTimestampTime,
    sqlTimestampComparisonKey,
    parseSqlTemporal,
    parseSqlTemporalConstructor,
    sqlExtractTemporal,
    sqlTemporalDigits,
  };
}
export const {
  sqlCastConstantText,
  isSqlDate,
  isSqlTemporalValue,
  sqlOrdinalDate,
  sqlTimestampDate,
  sqlTimestampTime,
  sqlTimestampComparisonKey,
  parseSqlTemporal,
  parseSqlTemporalConstructor,
  sqlExtractTemporal,
  sqlTemporalDigits,
} = createSqlTemporal({ parseSqlLocaleTemporal, sqlLocaleCase, sqlLocaleProfileTerritory });

export function sqlTemporalFunctionSource(): string {
  const prefix = sqlLocaleFunctionSource() + '\n';
  return (
    prefix +
    'const {sqlCastConstantText,isSqlDate,isSqlTemporalValue,sqlOrdinalDate,sqlTimestampDate,sqlTimestampTime,sqlTimestampComparisonKey,parseSqlTemporal,parseSqlTemporalConstructor,sqlExtractTemporal}=(' +
    createSqlTemporal.toString() +
    ')({parseSqlLocaleTemporal:parseSqlLocaleTemporal,sqlLocaleCase:sqlLocaleCase,sqlLocaleProfileTerritory:sqlLocaleProfileTerritory});' +
    '\n'
  );
}
