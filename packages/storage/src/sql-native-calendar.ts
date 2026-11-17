import {
  isSqlDate,
  isSqlTemporalValue,
  parseSqlTemporal,
  sqlTimestampIntervals,
  type SqlTemporalFamily,
} from '@xtea/model';

export type SqlNativeTimestampInterval = (typeof sqlTimestampIntervals)[number];
export type SqlNativeTimestampValue = Readonly<{
  encodedDate: number;
  encodedTime: number;
  nanos: number;
}>;
export type SqlNativeCalendarProfile = Readonly<{
  kind: 'fixed-offset';
  offsetMilliseconds: number;
}>;
type Fields = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  millisecond: number;
};
/** Closed serialization boundary: runtime dependencies are explicit parameters. */
function createNativeCalendar(dependencies: {
  isSqlDate: typeof isSqlDate;
  isSqlTemporalValue: typeof isSqlTemporalValue;
  parseSqlTemporal: typeof parseSqlTemporal;
  sqlTimestampIntervals: typeof sqlTimestampIntervals;
}) {
  const { isSqlDate, isSqlTemporalValue, parseSqlTemporal, sqlTimestampIntervals } = dependencies;
  /** Shared SQLTimestamp/GregorianCalendar arithmetic core.
   * Derby 10.12.1.1 SQLTimestamp:987–1272; SQLDate:754–784;
   * OpenJDK8 GregorianCalendar:911–1060,3180–3192 (algorithm audit only).
   * Project-authored Julian/Gregorian day arithmetic; no copied Java source,
   * host Date/Intl arithmetic, inferred timezone, clock, DB or mutable state.
   *
   * An explicit fixed-offset execution profile is implemented here. Named-zone
   * transition/rule profiles need a separate faithful adapter, never a fallback
   * to UTC. DEFAULT/runtime transport wiring remains a separate consumer layer.
   */

  const sqlNativeTimestampIntervals = Object.freeze(sqlTimestampIntervals);

  /** Intermediate DVD, not JDBC presentation or a persisted business carrier.
   * nanos==1e9 is deliberately representable: the original negative exact-
   * billion branch can produce it, and later getters have distinct behavior. */

  const sqlNativeUtcCalendar: SqlNativeCalendarProfile = Object.freeze({
    kind: 'fixed-offset',
    offsetMilliseconds: 0,
  });
  const dayMs = 86400000n,
    billion = 1000000000n;
  const int32 = (n: number) => n | 0;
  const floorDiv = (a: bigint, b: bigint) => (a >= 0n ? a / b : -((-a + b - 1n) / b));
  const pad = (n: number, width = 2) => String(n).padStart(width, '0');

  function offset(profile: SqlNativeCalendarProfile): bigint {
    if (
      profile?.kind !== 'fixed-offset' ||
      !Number.isInteger(profile.offsetMilliseconds) ||
      Math.abs(profile.offsetMilliseconds) > 86400000
    )
      throw new Error(
        'TIMESTAMP arithmetic: explicit fixed-offset Calendar profile required; named-zone/rules adapter is not implemented.',
      );
    return BigInt(profile.offsetMilliseconds);
  }
  /** Astronomical year (0 == 1 BC). All products stay integral below 2^53,
   * even for the Calendar signed-int YEAR extremes; epoch millis use BigInt. */
  function julianDay(year: number, month: number, day: number, gregorian: boolean): number {
    const a = Math.floor((14 - month) / 12),
      y = year + 4800 - a,
      m = month + 12 * a - 3;
    return (
      day +
      Math.floor((153 * m + 2) / 5) +
      365 * y +
      Math.floor(y / 4) +
      (gregorian ? -Math.floor(y / 100) + Math.floor(y / 400) - 32045 : -32083)
    );
  }
  function gregorianFields(year: number, month: number, day: number): boolean {
    return year > 1582 || (year === 1582 && (month > 10 || (month === 10 && day >= 15)));
  }
  function monthLength(year: number, month: number): number {
    const leap = year % 4 === 0 && (year <= 1582 || year % 100 !== 0 || year % 400 === 0);
    return month === 2 ? (leap ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31;
  }
  function epoch(fields: Fields, profile: SqlNativeCalendarProfile): bigint {
    const jd = julianDay(
      fields.year,
      fields.month,
      fields.day,
      gregorianFields(fields.year, fields.month, fields.day),
    );
    const local =
      BigInt(jd - 2440588) * dayMs +
      BigInt(fields.hour * 3600 + fields.minute * 60 + fields.second) * 1000n +
      BigInt(fields.millisecond);
    return BigInt.asIntN(64, local - offset(profile));
  }
  function fieldsFromEpoch(value: bigint, profile: SqlNativeCalendarProfile): Fields {
    // Calendar splits days/time-of-day before adding zone offsets; do not wrap
    // the local adjustment again at LONG_MIN/MAX.
    const local = BigInt.asIntN(64, value) + offset(profile),
      days = floorDiv(local, dayMs),
      remainder = Number(local - days * dayMs),
      jd = Number(days) + 2440588,
      gregorian = jd >= 2299161;
    let lo = -400000000,
      hi = 400000000;
    while (lo < hi) {
      const mid = Math.floor((lo + hi + 1) / 2);
      if (julianDay(mid, 1, 1, gregorian) <= jd) lo = mid;
      else hi = mid - 1;
    }
    const year = lo;
    let month = 1;
    while (month < 12 && julianDay(year, month + 1, 1, gregorian) <= jd) month++;
    return {
      year,
      month,
      day: jd - julianDay(year, month, 1, gregorian) + 1,
      hour: Math.floor(remainder / 3600000),
      minute: Math.floor(remainder / 60000) % 60,
      second: Math.floor(remainder / 1000) % 60,
      millisecond: remainder % 1000,
    };
  }
  function inputFields(value: SqlNativeTimestampValue): Fields {
    const year = value.encodedDate >>> 16,
      month = (value.encodedDate >>> 8) & 255,
      day = value.encodedDate & 255;
    if (
      !Number.isInteger(value.encodedDate) ||
      int32(value.encodedDate) !== value.encodedDate ||
      !isSqlDate(pad(year, 4) + '-' + pad(month) + '-' + pad(day)) ||
      !Number.isInteger(value.encodedTime) ||
      int32(value.encodedTime) !== value.encodedTime ||
      !Number.isInteger(value.nanos) ||
      value.nanos < 0 ||
      value.nanos > 1000000000
    )
      throw new Error('TIMESTAMP arithmetic: invalid encoded timestamp DVD.');
    // SQLTime.toTimestamp does not check NULL; its encodedTime=-1 becomes
    // three unsigned 255 fields in SQLTimestamp.setCalendar. Retain that
    // original malformed intermediate rather than treating it as SQL NULL.
    return {
      year,
      month,
      day,
      hour: (value.encodedTime >>> 16) & 255,
      minute: (value.encodedTime >>> 8) & 255,
      second: value.encodedTime & 255,
      millisecond: 0,
    };
  }
  function encoded(fields: Fields, nanos: number): SqlNativeTimestampValue {
    // SQLDate.computeEncodedDate(Calendar) omits ERA, then validates the
    // resulting positive YEAR with Gregorian rules, even for Julian dates.
    const year = fields.year <= 0 ? 1 - fields.year : fields.year;
    const date = pad(year, 4) + '-' + pad(fields.month) + '-' + pad(fields.day);
    if (!isSqlDate(date))
      throw new Error(
        'TIMESTAMP arithmetic: result outside SQL TIMESTAMP range (SQLDate Calendar getters).',
      );
    return {
      encodedDate: (year << 16) + (fields.month << 8) + fields.day,
      encodedTime: (fields.hour << 16) + (fields.minute << 8) + fields.second,
      nanos,
    };
  }
  function calendarAdd(
    value: bigint,
    unit: Exclude<SqlNativeTimestampInterval, 'FRAC_SECOND' | 'WEEK' | 'QUARTER'>,
    amount: number,
    profile: SqlNativeCalendarProfile,
  ): bigint {
    value = BigInt.asIntN(64, value);
    if (amount === 0) return value;
    if (unit === 'YEAR' || unit === 'MONTH') {
      const fields = fieldsFromEpoch(value, profile);
      if (unit === 'YEAR') fields.year = int32(fields.year + amount);
      else {
        // Calendar.MONTH addition happens in int before its year quotient.
        const total = int32(fields.month - 1 + amount),
          years = Math.floor(total / 12);
        fields.year = int32(fields.year + years);
        fields.month = total - years * 12 + 1;
      }
      fields.day = Math.min(fields.day, monthLength(fields.year, fields.month));
      return epoch(fields, profile);
    }
    const scale =
      unit === 'SECOND' ? 1000n : unit === 'MINUTE' ? 60000n : unit === 'HOUR' ? 3600000n : dayMs;
    return BigInt.asIntN(64, value + BigInt(amount) * scale);
  }
  /** Promote typed SQL datetime input, never implicit character operands.
   * TIME requires the caller's statement-stable SQL current date. */
  function sqlNativeTimestampValue(
    type: SqlTemporalFamily,
    text: string | null,
    currentDate: string,
    role: 'operand' | 'receiver' = 'operand',
  ): SqlNativeTimestampValue | null {
    if (text === null && !(type === 'TIME' && role === 'receiver')) return null;
    const parsed = text === null ? null : parseSqlTemporal(type, text);
    const date = type === 'TIME' ? currentDate : type === 'DATE' ? parsed! : parsed!.slice(0, 10);
    if (!isSqlDate(date))
      throw new Error('TIMESTAMP arithmetic: TIME promotion requires SQL current date.');
    const [y, m, d] = date.split('-').map(Number) as [number, number, number];
    const time = type === 'DATE' ? '00:00:00' : type === 'TIME' ? parsed : parsed!.slice(11, 19);
    const parts = time?.split(':').map(Number) as [number, number, number] | undefined;
    return {
      encodedDate: (y << 16) + (m << 8) + d,
      encodedTime: parts ? (parts[0] << 16) + (parts[1] << 8) + parts[2] : -1,
      nanos: type === 'TIMESTAMP' ? Number((parsed!.split('.')[1] ?? '').padEnd(9, '0')) : 0,
    };
  }
  /** Existing lossless storage carrier, deliberately not JDBC getString().
   * Invalid source intermediate nanos stays a DVD; do not stringify/round it. */
  /** SQLTimestamp extractors read encoded fields/nanos, not a JDBC object.
   * In particular malformed TIME promotion and nanos==1e9 stay observable. */
  function sqlNativeTimestampField(
    field: 'YEAR' | 'MONTH' | 'DAY' | 'HOUR' | 'MINUTE' | 'SECOND',
    value: SqlNativeTimestampValue | null,
  ): number | null {
    if (value === null || value.encodedDate === 0) return null;
    const parts = inputFields(value);
    switch (field) {
      case 'YEAR':
        return parts.year;
      case 'MONTH':
        return parts.month;
      case 'DAY':
        return parts.day;
      case 'HOUR':
        return parts.hour;
      case 'MINUTE':
        return parts.minute;
      case 'SECOND':
        return parts.second + value.nanos / 1000000000;
      default:
        throw new Error('TIMESTAMP arithmetic: invalid field.');
    }
  }
  function sqlNativeTimestampCarrier(value: SqlNativeTimestampValue | null): string | null {
    if (value === null) return null;
    if (value.encodedDate === 0) return null;
    const fields = inputFields(value);
    const time = pad(fields.hour) + ':' + pad(fields.minute) + ':' + pad(fields.second);
    if (value.nanos >= 1000000000 || !isSqlTemporalValue('TIME', time))
      throw new Error(
        'TIMESTAMP arithmetic: intermediate nanos/time needs a DVD-aware storage/presentation adapter.',
      );
    const fraction = value.nanos === 0 ? '' : '.' + pad(value.nanos, 9).replace(/0+$/, '');
    return (
      pad(fields.year, 4) + '-' + pad(fields.month) + '-' + pad(fields.day) + ' ' + time + fraction
    );
  }
  /** Original ADD body: caller binds the integral SQL type and evaluates all
   * operands eagerly. Receiver/count NULL skips getInt/profile access. */
  function sqlNativeTimestampAdd(
    interval: SqlNativeTimestampInterval,
    count: string | null,
    value: SqlNativeTimestampValue | null,
    profile: SqlNativeCalendarProfile,
  ): SqlNativeTimestampValue | null {
    if (value === null || value.encodedDate === 0 || count === null) return null;
    inputFields(value);
    if (!/^[+-]?\d+$/.test(count)) throw new Error('TIMESTAMPADD: integral count DVD required.');
    const integer = BigInt(count);
    if (integer < -2147483648n || integer > 2147483647n)
      throw new Error('TIMESTAMPADD: count.getInt outside INTEGER range.');
    const amount = Number(integer),
      result = { ...value };
    let unit: Exclude<SqlNativeTimestampInterval, 'FRAC_SECOND' | 'WEEK' | 'QUARTER'>,
      delta = amount;
    if (interval === 'FRAC_SECOND') {
      // Both Java operands are int. Widen only AFTER signed-int addition.
      const nanos = int32(value.nanos + amount);
      if (nanos >= 0 && nanos < 1000000000) return { ...result, nanos };
      delta = Math.trunc(nanos / 1000000000);
      if (nanos >= 0) result.nanos = nanos % 1000000000;
      else {
        delta--;
        result.nanos = nanos - delta * 1000000000;
      }
      unit = 'SECOND';
    } else if (interval === 'WEEK') {
      unit = 'DAY';
      delta = int32(amount * 7);
    } else if (interval === 'QUARTER') {
      unit = 'MONTH';
      delta = int32(amount * 3);
    } else if (['SECOND', 'MINUTE', 'HOUR', 'DAY', 'MONTH', 'YEAR'].includes(interval))
      unit = interval as typeof unit;
    else throw new Error('TIMESTAMPADD: invalid interval.');
    const start = epoch(inputFields(value), profile);
    return encoded(
      fieldsFromEpoch(calendarAdd(start, unit, delta, profile), profile),
      result.nanos,
    );
  }
  /** Original DIFF body. Values already promoted by the caller; no current
   * date/locale guessed. Results are exact signed-long TEXT, never SQLite REAL. */
  function sqlNativeTimestampDiff(
    interval: SqlNativeTimestampInterval,
    left: SqlNativeTimestampValue | null,
    right: SqlNativeTimestampValue | null,
    profile: SqlNativeCalendarProfile,
  ): string | null {
    if (left === null || right === null || left.encodedDate === 0 || right.encodedDate === 0)
      return null;
    const end = epoch(inputFields(right), profile) / 1000n;
    let calendar = epoch(inputFields(left), profile);
    const start = calendar / 1000n;
    let seconds = end - start,
      nanos = right.nanos - left.nanos;
    if (nanos < 0 && seconds > 0n) {
      seconds--;
      nanos += 1000000000;
    } else if (nanos > 0 && seconds < 0n) {
      seconds++;
      nanos -= 1000000000;
    }
    if (interval === 'FRAC_SECOND')
      return String(BigInt.asIntN(64, seconds * billion + BigInt(nanos)));
    const scales = { SECOND: 1n, MINUTE: 60n, HOUR: 3600n, DAY: 86400n, WEEK: 604800n };
    if (Object.hasOwn(scales, interval))
      return String(seconds / scales[interval as keyof typeof scales]);
    if (!['MONTH', 'QUARTER', 'YEAR'].includes(interval))
      throw new Error('TIMESTAMPDIFF: invalid interval.');
    const yearSeconds = 31622400n;
    let difference =
      interval === 'YEAR'
        ? seconds / yearSeconds
        : (seconds < 0n ? -seconds : seconds) > yearSeconds
          ? 12n * (seconds / yearSeconds)
          : seconds / 2678400n;
    const direction = seconds >= 0n ? 1 : -1;
    if (difference >= 2147483647n || difference <= -2147483648n)
      throw new Error('TIMESTAMPDIFF: Calendar count outside INTEGER range.');
    const unit = interval === 'YEAR' ? 'YEAR' : 'MONTH';
    calendar = calendarAdd(calendar, unit, Number(difference) + direction, profile);
    // The conservative guess is followed by repeated additions to the last
    // clamped date, NOT by re-adding to the original anchor.
    for (;;) {
      const candidate = calendar / 1000n;
      if (direction > 0 ? candidate > end : candidate < end) break;
      calendar = calendarAdd(calendar, unit, direction, profile);
      difference += BigInt(direction);
    }
    return String(interval === 'QUARTER' ? difference / 3n : difference);
  }

  /** SQLDate/SQLTime.getString read encoded fields at runtime; bind-folded CHAR
   * instead uses JDBC toString. SQLTimestamp.getString always crosses Calendar
   * then Timestamp.toString (including the mandatory .0 and cutover/hour 24).
   * Explicit fixed-offset profile only; no host Date/Intl presentation. */
  function sqlNativeTemporalText(
    type: SqlTemporalFamily,
    text: string | null,
    folded: boolean,
    profile?: SqlNativeCalendarProfile,
  ): string | null {
    if (text === null) return null;
    if (type !== 'TIMESTAMP' && !folded) return parseSqlTemporal(type, text);
    if (!profile) throw new Error('D15: JDBC日時文字表示には明示的calendar profileが必要です。');
    const value = sqlNativeTimestampValue(type, text, '1970-01-01')!;
    const fields = fieldsFromEpoch(epoch(inputFields(value), profile), profile);
    const date = pad(fields.year, 4) + '-' + pad(fields.month, 2) + '-' + pad(fields.day, 2);
    const time = pad(fields.hour, 2) + ':' + pad(fields.minute, 2) + ':' + pad(fields.second, 2);
    if (type === 'DATE') return date;
    if (type === 'TIME') return time;
    return (
      date + ' ' + time + (value.nanos === 0 ? '.0' : '.' + pad(value.nanos, 9).replace(/0+$/, ''))
    );
  }
  /** CAST(nonconstant CHAR AS TIMESTAMP) crosses SQLChar.getTimestamp and then
   * Calendar normalization; constructor/literal parsing does not. */
  function sqlNativeTimestampCast(
    text: string | null,
    profile: SqlNativeCalendarProfile,
  ): string | null {
    if (text === null) return null;
    const value = sqlNativeTimestampValue(
      'TIMESTAMP',
      parseSqlTemporal('TIMESTAMP', text),
      '1970-01-01',
    )!;
    const fields = fieldsFromEpoch(epoch(inputFields(value), profile), profile);
    return sqlNativeTimestampCarrier(encoded(fields, value.nanos));
  }

  /** Serialize these same reviewed helpers in a private closure for both SQL
   * children. Metadata/profile transport is shared; no second calendar engine. */

  return {
    sqlNativeTimestampIntervals,
    sqlNativeUtcCalendar,
    sqlNativeTimestampValue,
    sqlNativeTimestampField,
    sqlNativeTimestampCarrier,
    sqlNativeTimestampAdd,
    sqlNativeTimestampDiff,
    sqlNativeTemporalText,
    sqlNativeTimestampCast,
  };
}
export const {
  sqlNativeTimestampIntervals,
  sqlNativeUtcCalendar,
  sqlNativeTimestampValue,
  sqlNativeTimestampField,
  sqlNativeTimestampCarrier,
  sqlNativeTimestampAdd,
  sqlNativeTimestampDiff,
  sqlNativeTemporalText,
  sqlNativeTimestampCast,
} = createNativeCalendar({
  isSqlDate,
  isSqlTemporalValue,
  parseSqlTemporal,
  sqlTimestampIntervals,
});

export function sqlNativeCalendarFunctionSource(): string {
  return (
    'const {sqlNativeTimestampIntervals,sqlNativeUtcCalendar,sqlNativeTimestampValue,sqlNativeTimestampField,sqlNativeTimestampCarrier,sqlNativeTimestampAdd,sqlNativeTimestampDiff,sqlNativeTemporalText,sqlNativeTimestampCast}=(' +
    createNativeCalendar.toString() +
    ')({isSqlDate:isSqlDate,isSqlTemporalValue:isSqlTemporalValue,parseSqlTemporal:parseSqlTemporal,sqlTimestampIntervals:' +
    JSON.stringify(sqlTimestampIntervals) +
    '});' +
    '\nconst nativeCalendar={sqlNativeTimestampValue,sqlNativeTimestampField,sqlNativeTimestampCarrier,sqlNativeTimestampAdd,sqlNativeTimestampDiff,sqlNativeTemporalText,sqlNativeTimestampCast};'
  );
}
