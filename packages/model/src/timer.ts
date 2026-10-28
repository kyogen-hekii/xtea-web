import { parseFiniteFloat32 } from './float32';

/** XF000's two persisted timer attributes remain raw definition strings. This
 * parser is shared by editing and the eventual runtime; it does not start work. */
export type TimerSchedule = {
  times: number[]; // milliseconds after local midnight, in source order
  repeat?: { from: number; through: number; interval: number };
};
export type TimerOption =
  | { kind: 'none' | 'console' | 'now' }
  | { kind: 'schedule'; schedule: TimerSchedule };

const dayMilliseconds = 86_400_000;
const invalid = () => new Error('TimerOption: 時刻・LIST・REPEATの形式を確認してください。');

function clock(value: string): number {
  // Integer.parseInt accepts leading zeroes and a sign, but not whitespace.
  const match = /^([+-]?\d+):([+-]?\d+)$/.exec(value);
  if (!match) throw invalid();
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) throw invalid();
  return (hour * 60 + minute) * 60_000;
}

/** Parse without normalizing or replacing the persisted value. Unknown/malformed
 * imported values remain editable/exportable and must never start a timer. */
export function parseTimerOption(value: string): TimerOption {
  if (value === '') return { kind: 'none' };
  if (value === 'CONSOLE') return { kind: 'console' };
  if (value === 'NOW') return { kind: 'now' };
  if (!value.includes('LIST(') && !value.includes('REPEAT('))
    return { kind: 'schedule', schedule: { times: [clock(value)] } };

  const schedule: TimerSchedule = { times: [] };
  let hasList = false;
  let hasRepeat = false;
  let end = 0;
  const expressions = /(LIST|REPEAT)\(([^()]*)\)/g;
  for (const match of value.matchAll(expressions)) {
    if (!/^[\s,;]*$/.test(value.slice(end, match.index))) throw invalid();
    end = match.index + match[0].length;
    const values = match[2]!.replaceAll(' ', '').split(',').filter(Boolean);
    if (match[1] === 'LIST') {
      if (hasList || !values.length) throw invalid();
      hasList = true;
      for (const item of values) {
        const time = clock(item);
        if (schedule.times.length && time < schedule.times[schedule.times.length - 1]!)
          throw invalid();
        schedule.times.push(time);
      }
    } else {
      if (hasRepeat || values.length !== 3) throw invalid();
      hasRepeat = true;
      const [from, through, seconds] = values as [string, string, string];
      const fromTime = clock(from);
      const throughTime = clock(through);
      // XF000 compares the original endpoint strings, not their parsed numbers.
      if (from >= through || fromTime >= throughTime) throw invalid();
      // Java Float.parseFloat accepts decimal and hexadecimal lexemes and trims
      // ASCII control/space characters. Round the exact input once to binary32.
      let begin = 0;
      let end = seconds.length;
      while (begin < end && seconds.charCodeAt(begin) <= 0x20) begin++;
      while (end > begin && seconds.charCodeAt(end - 1) <= 0x20) end--;
      const parsed = parseFiniteFloat32(seconds.slice(begin, end));
      // Java does Float.parseFloat(sec) * 1000f and then casts to int.
      const interval = Math.trunc(Math.fround(parsed * 1000));
      if (!Number.isFinite(interval) || interval <= 0 || interval >= dayMilliseconds)
        throw invalid();
      schedule.repeat = { from: fromTime, through: throughTime, interval };
    }
  }
  if (!/^[\s,;]*$/.test(value.slice(end)) || (!hasList && !hasRepeat)) throw invalid();
  return { kind: 'schedule', schedule };
}

/** Diagnostic form for existing definition/editing pipelines. */
export function timerOptionProblem(value: string): string | undefined {
  try {
    parseTimerOption(value);
    return undefined;
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'TimerOption: 時刻を確認してください。';
    return message + ' 入力値: ' + value;
  }
}

type Civil = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  millisecond: number;
};
function utc(year: number, month: number, day: number, time = 0): number {
  // Date.UTC treats years 0..99 as 1900..1999; preserve the actual civil year.
  const result = new Date(0);
  result.setUTCFullYear(year, month - 1, day);
  result.setUTCHours(0, 0, 0, 0);
  return result.getTime() + time;
}
function formatter(timeZone: string): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat('en-US-u-ca-gregory-nu-latn', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      fractionalSecondDigits: 3,
      hourCycle: 'h23',
    });
  } catch {
    throw new Error('サーバーのタイムゾーンを確認してください: ' + timeZone);
  }
}
function civilAt(format: Intl.DateTimeFormat, instant: number): Civil {
  const parts = Object.fromEntries(format.formatToParts(instant).map((p) => [p.type, p.value]));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
    millisecond: Number(parts.fractionalSecond),
  };
}
function wallAt(format: Intl.DateTimeFormat, instant: number): number {
  const value = civilAt(format, instant);
  return utc(
    value.year,
    value.month,
    value.day,
    ((value.hour * 60 + value.minute) * 60 + value.second) * 1000 + value.millisecond,
  );
}
function offsetsAround(format: Intl.DateTimeFormat, civilDay: number): number[] {
  const offsets = new Set<number>();
  // Sample around the civil day, not at a fixed host offset; this also works in
  // a browser whose zone differs from the server-provided zone.
  for (let hour = -48; hour <= 72; hour += 6) {
    const instant = civilDay + hour * 3_600_000;
    offsets.add(wallAt(format, instant) - instant);
  }
  return [...offsets];
}
/** Forward offset transitions can make a gap's normalized candidate later than
 * REPEAT's through instant. Native stops at that first overflow, before it can
 * inspect later wall labels. Locate gaps without scanning every interval. */
function gapsAround(format: Intl.DateTimeFormat, day: number) {
  const result: { start: number; end: number; before: number }[] = [];
  let previous = day - 48 * 3_600_000;
  let before = wallAt(format, previous) - previous;
  for (let hour = -42; hour <= 72; hour += 6) {
    const current = day + hour * 3_600_000;
    const after = wallAt(format, current) - current;
    if (after > before) {
      let low = previous;
      let high = current;
      while (high - low > 1) {
        const middle = Math.floor((low + high) / 2);
        if (wallAt(format, middle) - middle === before) low = middle;
        else high = middle;
      }
      result.push({ start: high + before - day, end: high + after - day, before });
    }
    previous = current;
    before = after;
  }
  return result;
}
function instantForWall(format: Intl.DateTimeFormat, wall: number, offsets: number[]): number {
  let exact = Infinity;
  let after = Infinity;
  let afterWall = Infinity;
  for (const offset of offsets) {
    const instant = wall - offset;
    const actual = wallAt(format, instant);
    if (actual === wall) exact = Math.min(exact, instant); // overlap: earlier instant
    else if (actual > wall && (actual < afterWall || (actual === afterWall && instant < after))) {
      // Gap: use the first normalized civil time after the requested one.
      after = instant;
      afterWall = actual;
    }
  }
  if (Number.isFinite(exact)) return exact;
  if (Number.isFinite(after)) return after;
  throw new Error('タイマー時刻をサーバーのタイムゾーンに変換できません。');
}
function lowerBound(values: readonly number[], target: number): number {
  let left = 0;
  let right = values.length;
  while (left < right) {
    const middle = Math.floor((left + right) / 2);
    if (values[middle]! < target) left = middle + 1;
    else right = middle;
  }
  return left;
}

export type TimerTargetOptions = {
  /** Time zone supplied by the server, not a browser/project preference. */
  timeZone: string;
  now: number;
  repeat: boolean;
  alreadyRun: boolean;
  runOnOffDays: boolean;
  /** Cached RuntimeSession values `KBCALENDAR;DTOFF`, captured at session start. */
  calendar: { configured: boolean; offDates: readonly string[] };
};

/** Calculate a single future firing. No handles, state mutation, DB access or
 * timers are created here. Equal-to-now follows native's next-day branch. */
export function nextTimerTarget(
  schedule: TimerSchedule,
  options: TimerTargetOptions,
): number | undefined {
  if (!options.repeat && options.alreadyRun) return undefined;
  if (!Number.isFinite(options.now)) throw new Error('タイマーの現在時刻が不正です。');
  if (!schedule.times.length && !schedule.repeat) throw invalid();
  if (!options.runOnOffDays && !options.calendar.configured)
    throw new Error('CalendarTable: 休日カレンダーが設定されていません。');
  const format = formatter(options.timeZone);
  const current = civilAt(format, options.now);
  if (current.year < 1 || current.year > 9999)
    throw new Error('タイマーの日付範囲を超えています。');
  const day = utc(current.year, current.month, current.day);
  const offsets = offsetsAround(format, day);
  const projected = offsets.map((offset) => options.now + offset - day);
  const at = (time: number) => instantForWall(format, day + time, offsets);

  // Search around each possible offset. This remains bounded for a 1ms REPEAT
  // and includes times in a DST gap that normalize after the current wall time.
  const indexes = new Set<number>([0]);
  for (const time of projected) {
    const index = lowerBound(schedule.times, time);
    for (const delta of [-1, 0, 1]) indexes.add(index + delta);
  }
  let listIndex = Infinity;
  let listInstant = Infinity;
  for (const index of indexes) {
    if (index < 0 || index >= schedule.times.length || index >= listIndex) continue;
    const instant = at(schedule.times[index]!);
    if (instant >= options.now) {
      listIndex = index;
      listInstant = instant;
    }
  }
  let repeatIndex = Infinity;
  let repeatInstant = Infinity;
  const repeat = schedule.repeat;
  if (repeat) {
    const throughInstant = at(repeat.through);
    // Bound candidates by the normalized end instant, not the raw wall label:
    // an end in a DST gap can normalize past later valid wall times.
    const latestWall = Math.max(...offsets.map((offset) => throughInstant + offset - day));
    let last = Math.max(0, Math.floor((latestWall - repeat.from) / repeat.interval));
    // Calendar.compareTo leaves the source candidate unnormalized. Candidates
    // rise within each wall-time segment, but jump backward at a gap's end.
    // Locate the first overflow in source order, before a later label can revive it.
    const cuts = [1, last + 1];
    if (offsets.length > 1)
      for (const gap of gapsAround(format, day)) {
        const cut = Math.ceil((gap.end - repeat.from) / repeat.interval);
        if (cut > 1 && cut <= last) cuts.push(cut);
      }
    cuts.sort((a, b) => a - b);
    for (let i = 0; i < cuts.length - 1; i++) {
      let lo = cuts[i]!;
      let hi = cuts[i + 1]! - 1;
      if (lo > hi || at(repeat.from + hi * repeat.interval) <= throughInstant) continue;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (at(repeat.from + mid * repeat.interval) > throughInstant) hi = mid;
        else lo = mid + 1;
      }
      last = lo - 1;
      break;
    }
    const candidates = new Set<number>([0, last]);
    for (const time of projected) {
      const index = Math.ceil((time - repeat.from) / repeat.interval);
      for (const delta of [-1, 0, 1]) candidates.add(index + delta);
    }
    for (const index of candidates) {
      if (index < 0 || index > last || index >= repeatIndex) continue;
      const instant = at(repeat.from + index * repeat.interval);
      if (instant >= options.now) {
        repeatIndex = index;
        repeatInstant = instant;
      }
    }
  }

  let target: number;
  if (Number.isFinite(listIndex) && listInstant < repeatInstant) target = listInstant;
  else if (repeat && Number.isFinite(repeatIndex)) target = repeatInstant;
  else if (Number.isFinite(listIndex)) target = listInstant;
  else target = at(Math.min(schedule.times[0] ?? Infinity, repeat?.from ?? Infinity));

  // Calendar.add(DAY_OF_MONTH) operates on the already normalized target. In
  // particular 02:30 in a gap becomes 03:30 before a next-day/holiday roll.
  let wall = wallAt(format, target);
  let targetDay = Math.floor(wall / dayMilliseconds) * dayMilliseconds;
  let timeOfDay = wall - targetDay;
  const validateDay = (value: number) => {
    const year = new Date(value).getUTCFullYear();
    if (year < 1 || year > 9999) throw new Error('タイマーの日付範囲を超えています。');
  };
  const advance = () => {
    const nextDay = targetDay + dayMilliseconds;
    validateDay(nextDay);
    target = instantForWall(format, nextDay + timeOfDay, offsetsAround(format, nextDay));
    wall = wallAt(format, target);
    targetDay = Math.floor(wall / dayMilliseconds) * dayMilliseconds;
    timeOfDay = wall - targetDay;
  };
  if (target <= options.now) advance();
  if (!options.runOnOffDays) {
    // Q2: compare the date part for the standard calendar, not native's full
    // timestamp. This reads only the supplied session snapshot.
    const offDates = new Set(
      options.calendar.offDates
        .filter((entry) => entry.startsWith('00;'))
        .map((entry) => entry.slice(3).split(/[ T]/, 1)[0]),
    );
    while (offDates.has(new Date(targetDay).toISOString().slice(0, 10))) advance();
  }
  validateDay(targetDay);
  return target;
}
