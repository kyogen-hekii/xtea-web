import { java8SqlCaseData } from './java8-sql-case-data';
import { java8SqlCase, java8SqlCaseFunctionSource } from './java8-sql-case';

export const SQL_LOCALE_PROFILES = ['java8-en-US-long-utc-v1', 'java8-ja-JP-long-utc-v1'] as const;
export type SqlLocaleProfile = (typeof SQL_LOCALE_PROFILES)[number];
type Family = 'DATE' | 'TIME' | 'TIMESTAMP';
/** Explicit fixed-UTC GregorianCalendar profiles. Derby asks for LONG formats.
 * No default-century window (yyyy, not yy), host Date/Intl/locale, mutable
 * formatter/calendar or named-zone transition database is consulted. Named
 * transition-zone text is outside this fixed-zone profile and refuses visibly.
 * Algorithms are project-authored from source contracts, not copied Java code. */
export function createSqlLocaleAdapter(
  zeroes: readonly number[],
  asciiFolds: string,
  casing: (value: string, upper: boolean) => string,
) {
  const months = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ];
  const fold = new Map(
    asciiFolds
      .split(';')
      .filter(Boolean)
      .map((pair) => pair.split(':').map((n) => parseInt(n, 16)) as [number, number]),
  );
  const dayMs = 86400000n,
    epoch = 2440588n,
    cutover = 2299161n;
  const floor = (a: bigint, b: bigint) => {
    const q = a / b;
    return a % b < 0n ? q - 1n : q;
  };
  const i32 = (n: bigint) => BigInt.asIntN(32, n);
  const pad = (n: number, width = 2) => String(n).padStart(width, '0');
  function territory(profile: string | null | undefined): 'en_US' | 'ja_JP' {
    if (profile === 'java8-en-US-long-utc-v1') return 'en_US';
    if (profile === 'java8-ja-JP-long-utc-v1') return 'ja_JP';
    throw new Error('D15: DB territory/format/calendar profileが未設定または未対応です。');
  }
  const matches = (input: string, at: number, token: string) => {
    if (at + token.length > input.length) return false;
    for (let i = 0; i < token.length; i++) {
      const a = input.charCodeAt(at + i),
        b = token.charCodeAt(i);
      if ((fold.get(a) ?? a) !== (fold.get(b) ?? b)) return false;
    }
    return true;
  };
  const digit = (char: string) => {
    const cp = char.charCodeAt(0),
      zero = zeroes.find((zero) => cp >= zero && cp < zero + 10);
    return zero === undefined ? -1 : cp - zero;
  };
  function number(input: string, start: number, locale: string): [bigint, number] | null {
    let at = start;
    while (input[at] === ' ' || input[at] === '\t') at++;
    const nan = locale === 'ja_JP' ? '\ufffd' : 'NaN';
    if (input.startsWith(nan, at)) return [0n, at + nan.length];
    const negative = input[at] === '-';
    if (negative) at++;
    if (input[at] === '\u221e') return [negative ? -2147483648n : 2147483647n, at + 1];
    let digits = '';
    while (at < input.length && digit(input[at]!) >= 0) digits += String(digit(input[at++]!));
    if (!digits) return null;
    digits = digits.replace(/^0+/, '');
    let exponent = 0n;
    // DecimalFormat:2298–2330 parses E even in a non-scientific pattern.
    // An invalid/over-wide exponent is not consumed; decimalAt uses int wrap.
    if (input[at] === 'E') {
      let pos = at + 1;
      const minus = input[pos] === '-';
      if (minus) pos++;
      let exp = '';
      while (pos < input.length && digit(input[pos]!) >= 0) exp += String(digit(input[pos++]!));
      if (exp) {
        const raw = BigInt((minus ? '-' : '') + exp);
        if (raw >= -9223372036854775808n && raw <= 9223372036854775807n) {
          exponent = i32(raw);
          at = pos;
        }
      }
    }
    if (!digits) return [0n, at];
    const decimalAt = i32(BigInt(digits.length) + exponent),
      meaningful = digits.replace(/0+$/, '');
    if (decimalAt >= BigInt(meaningful.length) && decimalAt <= 19n) {
      const value = BigInt(
        (negative ? '-' : '') + meaningful + '0'.repeat(Number(decimalAt) - meaningful.length),
      );
      if (value >= -9223372036854775808n && value <= 9223372036854775807n) return [i32(value), at];
    }
    // Non-integral/over-wide parses return Double, whose intValue saturates.
    const value = Number(
      (negative ? '-' : '') + meaningful + 'e' + (Number(decimalAt) - meaningful.length),
    );
    return [BigInt(Math.max(-2147483648, Math.min(2147483647, Math.trunc(value)))), at];
  }
  function dateFields(input: string, locale: string): [bigint, bigint, bigint, number] | null {
    let year: [bigint, number] | null, month: [bigint, number] | null, day: [bigint, number] | null;
    if (locale === 'ja_JP') {
      year = number(input, 0, locale);
      if (!year || input[year[1]] !== '/') return null;
      month = number(input, year[1] + 1, locale);
      if (!month || input[month[1]] !== '/') return null;
      day = number(input, month[1] + 1, locale);
      if (!day) return null;
      return [year[0], month[0], day[0], day[1]];
    }
    // SimpleDateFormat MMMM accepts full and short names, full names first.
    let m = months.findIndex((month) => matches(input, 0, month));
    let at = m >= 0 ? months[m]!.length : 0;
    if (m < 0) {
      m = months.findIndex((month) => matches(input, 0, month.slice(0, 3)));
      at = 3;
    }
    if (m < 0 || input[at++] !== ' ') return null;
    day = number(input, at, locale);
    if (!day || input[day[1]] !== ',' || input[day[1] + 1] !== ' ') return null;
    year = number(input, day[1] + 2, locale);
    if (!year) return null;
    return [year[0], BigInt(m + 1), day[0], year[1]];
  }
  function zone(input: string, start: number, locale: string): [bigint, number] | null {
    let at = start;
    while (input[at] === ' ' || input[at] === '\t') at++;
    const utcName = locale === 'en_US' ? 'Coordinated Universal Time' : '協定世界時';
    const gmtName = locale === 'en_US' ? 'Greenwich Mean Time' : 'グリニッジ標準時';
    if (matches(input, at, 'UTC')) return [0n, at + 3];
    if (matches(input, at, utcName)) return [0n, at + utcName.length];
    let colon = false;
    if (matches(input, at, gmtName) || (matches(input, at, 'GMT') && at !== start))
      throw new Error(
        'SQL互換profile: formatterのzoneをGMTへ変更するnamed-zone形式は固定UTC profileの範囲外です（ADR 0008）。先頭空白なしのGMT/数値offsetを指定してください。',
      );
    if (matches(input, at, 'GMT')) {
      // The custom GMT branch sets explicit offset fields, not the formatter's
      // TimeZone object. Do not emulate cached-formatter zone mutation.
      at += 3;
      if (input[at] !== '+' && input[at] !== '-') return [0n, at];
      colon = true;
    }
    if (input[at] !== '+' && input[at] !== '-') {
      throw new Error(
        'SQL互換profile: named transition-zone文字列は固定UTC profileの範囲外です。UTC/GMTまたは数値offsetを指定してください。',
      );
    }
    const sign = input[at++] === '-' ? -1n : 1n;
    // SDF zone offsets use ASCII digits, unlike ordinary numeric fields.
    const first = at;
    if (!/[0-9]/.test(input[at] ?? '')) return null;
    at++;
    if (/[0-9]/.test(input[at] ?? '')) at++;
    if (!colon && at - first !== 2) return null;
    const hour = Number(input.slice(first, at));
    if (colon && input[at++] !== ':') return null;
    if (!/^[0-9]{2}$/.test(input.slice(at, at + 2))) return null;
    const minute = Number(input.slice(at, at + 2));
    at += 2;
    if (hour > 23 || minute > 59) return null;
    return [sign * BigInt(hour * 60 + minute) * 60000n, at];
  }
  function timeFields(
    input: string,
    start: number,
    locale: string,
  ): [bigint, bigint, bigint, bigint, number] | null {
    const hour = number(input, start, locale);
    if (!hour || input[hour[1]] !== ':') return null;
    const minute = number(input, hour[1] + 1, locale);
    if (!minute || input[minute[1]] !== ':') return null;
    const second = number(input, minute[1] + 1, locale);
    if (!second || input[second[1]] !== ' ') return null;
    let at = second[1] + 1,
      h = hour[0];
    if (locale === 'en_US') {
      const pm = matches(input, at, 'PM');
      if (!pm && !matches(input, at, 'AM')) return null;
      h = (h === 12n ? 0n : h) + (pm ? 12n : 0n);
      at += 2;
      if (input[at++] !== ' ') return null;
    }
    const parsed = zone(input, at, locale);
    if (!parsed) return null;
    return [h, minute[0], second[0], parsed[0], parsed[1]];
  }
  function jdn(y: bigint, month: bigint, d: bigint, gregorian: boolean): bigint {
    const a = floor(14n - month, 12n),
      year = y + 4800n - a,
      m = month + 12n * a - 3n;
    return (
      d +
      floor(153n * m + 2n, 5n) +
      365n * year +
      floor(year, 4n) +
      (gregorian ? -floor(year, 100n) + floor(year, 400n) - 32045n : -32083n)
    );
  }
  function civil(day: bigint): [number, number, number] {
    const gregorian = day >= cutover;
    let c = day + (gregorian ? 32044n : 32082n),
      b = 0n;
    if (gregorian) {
      b = floor(4n * c + 3n, 146097n);
      c -= floor(146097n * b, 4n);
    }
    const d = floor(4n * c + 3n, 1461n),
      e = c - floor(1461n * d, 4n),
      m = floor(5n * e + 2n, 153n);
    return [
      Number(100n * b + d - 4800n + floor(m, 10n)),
      Number(m + 3n - 12n * floor(m, 10n)),
      Number(e - floor(153n * m + 2n, 5n) + 1n),
    ];
  }
  function normalize(y: bigint, month: bigint, day: bigint, h = 0n, m = 0n, s = 0n, offset = 0n) {
    // Calendar.MONTH is zero-based and set with Java int subtraction.
    const rawYear = y,
      zeroMonth = i32(month - 1n);
    y = i32(y + floor(zeroMonth, 12n));
    month = zeroMonth - floor(zeroMonth, 12n) * 12n + 1n;
    const time = h * 3600000n + m * 60000n + s * 1000n,
      carry = floor(time, dayMs);
    const g = jdn(y, month, day, true) + carry,
      j = jdn(y, month, day, false) + carry;
    if (g >= cutover && j < cutover)
      throw new Error(
        'SQL互換profile: Calendar内部の重複cutover解決に依存する入力は拒否します（ADR 0008）。',
      );
    const date = rawYear < 1582n ? j : g >= cutover ? g : j;
    const millis = BigInt.asIntN(64, (date - epoch) * dayMs + time - carry * dayMs - offset);
    const days = floor(millis, dayMs),
      clock = Number(millis - days * dayMs) / 1000;
    const [year, mo, d] = civil(days + epoch);
    // SQLDate extracts Calendar.YEAR without ERA; this is not proleptic ISO.
    return {
      year: year <= 0 ? 1 - year : year,
      month: mo,
      day: d,
      hour: Math.floor(clock / 3600),
      minute: Math.floor(clock / 60) % 60,
      second: clock % 60,
    };
  }
  function dateText(value: ReturnType<typeof normalize>): string {
    const { year, month, day } = value;
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const maximum = month === 2 ? (leap ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31;
    if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1 || day > maximum)
      throw new Error('SQL互換profile: 日付の年/月/日がDerbyの範囲外です。');
    return pad(year, 4) + '-' + pad(month) + '-' + pad(day);
  }
  const timeText = (value: ReturnType<typeof normalize>) =>
    pad(value.hour) + ':' + pad(value.minute) + ':' + pad(value.second);
  function parse(type: Family, input: string, profile: string): string {
    const locale = territory(profile),
      date = dateFields(input, locale);
    if (type === 'DATE' && date) return dateText(normalize(date[0], date[1], date[2]));
    if (type === 'TIME') {
      const time = timeFields(input, 0, locale);
      if (time) return timeText(normalize(1970n, 1n, 1n, time[0], time[1], time[2], time[3]));
    }
    if (date && input[date[3]] === ' ') {
      const time = timeFields(input, date[3] + 1, locale);
      if (time) {
        const value = normalize(date[0], date[1], date[2], time[0], time[1], time[2], time[3]);
        const day = dateText(value);
        return type === 'DATE'
          ? day
          : type === 'TIME'
            ? timeText(value)
            : day + ' ' + timeText(value);
      }
    }
    throw new Error('SQL互換profile: LONG日時の構文が不正です: ' + input);
  }
  function format(type: Family, input: string, profile: string): string {
    const locale = territory(profile);
    const match =
      type === 'TIME'
        ? /^(\d{2}):(\d{2}):(\d{2})$/.exec(input)
        : /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?)?$/.exec(input);
    if (!match || (type === 'DATE' && match[4]) || (type === 'TIMESTAMP' && !match[4]))
      throw new Error('SQL互換profile: formatには日時carrierが必要です。');
    const h = Number(match[type === 'TIME' ? 1 : 4] ?? 0),
      mi = Number(match[type === 'TIME' ? 2 : 5] ?? 0),
      sec = Number(match[type === 'TIME' ? 3 : 6] ?? 0);
    if (h > 24 || mi > 59 || sec > 59 || (h === 24 && (mi !== 0 || sec !== 0)))
      throw new Error('SQL互換profile: formatの時刻carrierが範囲外です。');
    if (type !== 'TIME')
      dateText({
        year: Number(match[1]),
        month: Number(match[2]),
        day: Number(match[3]),
        hour: h,
        minute: mi,
        second: sec,
      });
    const value =
      type === 'TIME'
        ? normalize(1970n, 1n, 1n, BigInt(match[1]!), BigInt(match[2]!), BigInt(match[3]!))
        : normalize(
            BigInt(match[1]!),
            BigInt(match[2]!),
            BigInt(match[3]!),
            BigInt(match[4] ?? 0),
            BigInt(match[5] ?? 0),
            BigInt(match[6] ?? 0),
          );
    dateText(value);
    const date =
      locale === 'ja_JP'
        ? pad(value.year, 4) + '/' + pad(value.month) + '/' + pad(value.day)
        : months[value.month - 1] + ' ' + value.day + ', ' + pad(value.year, 4);
    const time =
      locale === 'ja_JP'
        ? value.hour + ':' + pad(value.minute) + ':' + pad(value.second) + ' UTC'
        : (value.hour % 12 || 12) +
          ':' +
          pad(value.minute) +
          ':' +
          pad(value.second) +
          (value.hour < 12 ? ' AM UTC' : ' PM UTC');
    return type === 'DATE' ? date : type === 'TIME' ? time : date + ' ' + time;
  }
  return {
    territory,
    parse,
    format,
    case: (value: string | null, upper: boolean, profile?: string | null) => {
      // SQLChar checks receiver NULL before asking the database for its locale.
      if (value === null) return null;
      territory(profile);
      return casing(value, upper);
    },
  };
}
const sqlLocaleAdapter = createSqlLocaleAdapter(
  java8SqlCaseData.decimalZeroes,
  java8SqlCaseData.asciiFold,
  java8SqlCase,
);
export const sqlLocaleProfileTerritory = (profile: SqlLocaleProfile): 'en_US' | 'ja_JP' =>
  sqlLocaleAdapter.territory(profile);
export const parseSqlLocaleTemporal = (
  type: Family,
  value: string,
  profile: SqlLocaleProfile,
): string => sqlLocaleAdapter.parse(type, value, profile);
export const formatSqlLocaleTemporal = (
  type: Family,
  value: string,
  profile: SqlLocaleProfile,
): string => sqlLocaleAdapter.format(type, value, profile);
export const sqlLocaleCase = (
  value: string | null,
  upper: boolean,
  profile?: SqlLocaleProfile | null,
): string | null => sqlLocaleAdapter.case(value, upper, profile);
export function sqlLocaleFunctionSource(): string {
  return (
    java8SqlCaseFunctionSource() +
    '\nconst sqlLocaleAdapter = (' +
    createSqlLocaleAdapter.toString() +
    ')(java8SqlCaseData.decimalZeroes,java8SqlCaseData.asciiFold,java8SqlCase);\n' +
    'const sqlLocaleProfileTerritory=(profile)=>sqlLocaleAdapter.territory(profile);\nconst parseSqlLocaleTemporal = (type,value,profile)=>sqlLocaleAdapter.parse(type,value,profile);\nconst formatSqlLocaleTemporal=(type,value,profile)=>sqlLocaleAdapter.format(type,value,profile);\nconst sqlLocaleCase=(value,upper,profile)=>sqlLocaleAdapter.case(value,upper,profile);'
  );
}
