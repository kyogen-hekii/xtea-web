/** Source-defined SQL temporal text, independent of the host timezone/locale.
 * Derby 10.12 SQLDate:761–800,905–924; SQLTime:497–518,859–870;
 * SQLTimestamp:568–600. End-of-day is a value, not the next day's midnight. */
export type SqlTemporalFamily = 'DATE' | 'TIME' | 'TIMESTAMP';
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
export function isSqlDate(value: string): boolean {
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
export function isSqlTemporalValue(type: SqlTemporalFamily, value: string): boolean {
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
export function sqlOrdinalDate(value: string): string {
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
export function sqlTimestampDate(value: string, typed: boolean): string {
  const date = parseSqlTemporal('DATE', value);
  if (typed || date < '1582-10-05' || date > '1582-10-14') return date;
  return '1582-10-' + String(Number(date.slice(8)) + 10);
}

/** SQLTimestamp(date,time): SQLTime operands copy encodedTime directly;
 * character operands cross SQLChar.getTime -> SQLTime.getTime(Calendar) and
 * therefore explicitly normalize end-of-day. SQLTimestamp:432–441;
 * SQLChar:557–566; SQLTime:795–812. This is NOT the TIME value carrier policy. */
export function sqlTimestampTime(value: string, typed: boolean): string {
  const time = parseSqlTemporal('TIME', value);
  return !typed && time === '24:00:00' ? '00:00:00' : time;
}

/** Sort/equality key for validated, lossless TIMESTAMP carriers. SQLTimestamp
 * compares encoded date, time and nanoseconds (SQLTimestamp.java:337–350), not
 * fractional spelling. Never change the stored carrier or normalize hour 24 to
 * the following date. Locale parsing/calendar coercion belongs to the existing
 * temporal adapters, not this key. Closure-free for bounded SQL-child reuse. */
export function sqlTimestampComparisonKey(value: string): string {
  const parts =
    /^(\d{4}-\d{2}-\d{2} (?:(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d|24:00:00))(?:\.(\d{1,9}))?$/.exec(
      value,
    );
  if (!parts) throw new Error('TIMESTAMPの保存形式を確認してください。');
  return parts[1]! + '.' + (parts[2] ?? '').padEnd(9, '0');
}

/** DateTimeParser:58–130,175–223. Java 8 Character.isDigit(char) is
 * BMP-only. These Nd starts come from its pinned UnicodeData (6.2), not the
 * host Unicode tables; supplementary/newer digits must not become accepted. */
function sqlTemporalDigits(text: string): string {
  const starts = [
    0x0030, 0x0660, 0x06f0, 0x07c0, 0x0966, 0x09e6, 0x0a66, 0x0ae6, 0x0b66, 0x0be6, 0x0c66, 0x0ce6,
    0x0d66, 0x0e50, 0x0ed0, 0x0f20, 0x1040, 0x1090, 0x17e0, 0x1810, 0x1946, 0x19d0, 0x1a80, 0x1a90,
    0x1b50, 0x1bb0, 0x1c40, 0x1c50, 0xa620, 0xa8d0, 0xa900, 0xa9d0, 0xaa50, 0xabf0, 0xff10,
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
      if (hour > 12) throw new Error('時刻の範囲が不正です: ' + text);
      if (ampm === 'AM' && hour === 12) hour = minute === 0 ? 24 : 0;
      if (ampm === 'PM' && hour < 12) hour += 12;
    }
  }
  p.end();
  const date = String(year).padStart(4, '0') + '-' + pad(month) + '-' + pad(day);
  const time = pad(hour) + ':' + pad(minute) + ':' + pad(second);
  if ((type !== 'TIME' || next === '-') && !isSqlDate(date))
    throw new Error('日時定数の範囲が不正です: ' + text);
  if (!isSqlTemporalValue('TIME', time)) throw new Error('時刻の範囲が不正です: ' + text);
  return type === 'DATE' ? date : type === 'TIME' ? time : date + ' ' + time + fraction;
}
/** Localized fallback requires D15's explicit database profile, never Date/Intl.
 * Same-type typed copies retain their lossless carrier. */
export function parseSqlTemporal(
  type: SqlTemporalFamily,
  input: string,
  source?: SqlTemporalFamily,
  jdbcEscape = false,
): string {
  const text = sqlTemporalDigits(input);
  let result: string;
  try {
    result = parseSqlStandardTemporal(
      source === 'DATE' && type === 'TIMESTAMP' ? 'DATE' : type,
      text,
      jdbcEscape,
    );
  } catch (error) {
    if (error instanceof Error && error.message.includes('範囲')) throw error;
    throw new Error(
      'D15 DB日時context: locale固有の日時には明示的なDB territory/formatの決定が必要です: ' +
        input,
    );
  }
  if (source === 'DATE' && type === 'TIMESTAMP')
    return sqlTimestampDate(result, false) + ' 00:00:00';
  if (type === 'DATE' && source === 'TIMESTAMP') return sqlTimestampDate(result, false);
  return type === 'TIME' && source === 'TIMESTAMP' && result === '24:00:00' ? '00:00:00' : result;
}

/** Context-free constructor spellings, distinct from DATE/TIMESTAMP literals.
 * SQLDate.computeDateFunction accepts YYYYDDD; SQLTimestamp accepts 14 digits. */
export function parseSqlTemporalConstructor(
  type: SqlTemporalFamily,
  value: string,
  source?: SqlTemporalFamily,
): string {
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
  return parseSqlTemporal(type, value, source);
}

/** Same reviewed helpers for isolated SQLite readers, not another calendar implementation. */
export function sqlTemporalFunctionSource(): string {
  return Object.entries({
    pad,
    leap,
    daysInMonth,
    isSqlDate,
    isSqlTemporalValue,
    sqlTemporalDigits,
    sqlTemporalParser,
    parseSqlStandardTemporal,
    sqlOrdinalDate,
    sqlTimestampDate,
    sqlTimestampTime,
    sqlTimestampComparisonKey,
    parseSqlTemporal,
    parseSqlTemporalConstructor,
    sqlExtractTemporal,
  })
    .map(([name, fn]) => 'const ' + name + ' = ' + fn.toString() + ';')
    .join('\n');
}

export type SqlTemporalField = 'YEAR' | 'MONTH' | 'DAY' | 'HOUR' | 'MINUTE' | 'SECOND';
/** ExtractOperatorNode:84–170, SQLTimestamp:684–785. Read encoded fields,
 * not JDBC Calendar/string presentation. Character operands implicitly cast
 * to DATE/TIME; TIMESTAMP SECOND alone exposes DOUBLE including nanos.
 * Shared with runtime SQL consumers; NULL typing is validated by the caller. */
export function sqlExtractTemporal(
  field: SqlTemporalField,
  value: string | null,
  source?: SqlTemporalFamily,
): number | null {
  const date = ['YEAR', 'MONTH', 'DAY'].includes(field);
  const type = source ?? (date ? 'DATE' : 'TIME');
  if ((date && type === 'TIME') || (!date && type === 'DATE'))
    throw new Error('EXTRACT: 引数の日時型が不正です。');
  if (value === null) return null;
  const text = parseSqlTemporal(type, value);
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
