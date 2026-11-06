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

/** Explicit original ISO/USA/European formats only. Localized fallback in
 * SQLDate/SQLTime/SQLTimestamp uses the database territory's DateFormat, which
 * SQLite does not have. Never replace that context with the server's locale. */
export function parseSqlTemporal(
  type: SqlTemporalFamily,
  input: string,
  source?: SqlTemporalFamily,
): string {
  const text = input.replace(/ +$/, '');
  const fail = (value: string): never => {
    throw new Error(
      'D15 DB日時context: locale固有の日時には明示的なDB territory/formatの決定が必要です: ' +
        value,
    );
  };
  const date = (value: string): string => {
    let parts = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T-].*)?$/.exec(value)?.slice(1, 4);
    if (!parts) {
      const usa = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
      const eur = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(value);
      if (usa) parts = [usa[3]!, usa[1]!, usa[2]!];
      if (eur) parts = [eur[3]!, eur[2]!, eur[1]!];
    }
    if (!parts) return fail(value);
    if (/^\d{4}-\d{1,2}-\d{1,2}[ T-]/.test(value)) parseSqlTemporal('TIMESTAMP', value);
    const [y, m, d] = parts.map(Number) as [number, number, number];
    const result = String(y).padStart(4, '0') + '-' + pad(m) + '-' + pad(d);
    if (!isSqlDate(result)) throw new Error('日時定数の範囲が不正です: ' + value);
    return result;
  };
  const time = (value: string): string => {
    if (/^\d{4}-\d{1,2}-\d{1,2}[ T-]/.test(value)) {
      parseSqlTemporal('TIMESTAMP', value);
      value = value
        .replace(/^\d{4}-\d{1,2}-\d{1,2}[ T-]/, '')
        .replace(/^(\d{1,2}[:.]\d{1,2}[:.]\d{1,2})(?:\.\d{1,9})?$/, '$1');
    }
    const am = /^(\d{1,2})(?::(\d{2}))? (AM|PM)$/.exec(value);
    const regular = /^(\d{1,2})([:.])(\d{2})(?:\2(\d{2}))?$/.exec(value);
    let h: number, m: number, s: number;
    if (am) {
      h = Number(am[1]);
      m = Number(am[2] ?? 0);
      s = 0;
      if (h > 12) throw new Error('時刻の範囲が不正です: ' + value);
      if (am[3] === 'PM' && h < 12) h += 12;
      if (am[3] === 'AM' && h === 12) h = m === 0 ? 24 : 0;
    } else if (regular) {
      h = Number(regular[1]);
      m = Number(regular[3]);
      s = Number(regular[4] ?? 0);
    } else return fail(value);
    const result = pad(h) + ':' + pad(m) + ':' + pad(s);
    if (!isSqlTemporalValue('TIME', result)) throw new Error('時刻の範囲が不正です: ' + value);
    return result;
  };
  if (type === 'DATE') {
    const result = date(text);
    // SQLDate.setFrom(SQLTimestamp) also crosses getDate(Calendar); ordinary
    // DATE(string) parsing and same-type DATE copies do not.
    return source === 'TIMESTAMP' ? sqlTimestampDate(result, false) : result;
  }
  if (type === 'TIME') {
    const result = time(text);
    // SQLTime.setFrom(SQLTimestamp) crosses getTime(Calendar), unlike parsing
    // a character timestamp directly. The original explicitly loses hour 24
    // on this JDBC conversion; do not apply that conversion to TIME values.
    return source === 'TIMESTAMP' && result === '24:00:00' ? '00:00:00' : result;
  }
  if (source === 'DATE') return sqlTimestampDate(date(text), false) + ' 00:00:00';
  const stamp =
    /^(\d{4}-\d{1,2}-\d{1,2})[ T-](\d{1,2})[:.](\d{1,2})[:.](\d{1,2})(\.\d{1,9})?$/.exec(text);
  if (!stamp) {
    if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(text)) return date(text) + ' 00:00:00';
    return fail(text);
  }
  return (
    date(stamp[1]!) +
    ' ' +
    time(stamp[2] + ':' + pad(Number(stamp[3])) + ':' + pad(Number(stamp[4]))) +
    (stamp[5] ?? '')
  );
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
