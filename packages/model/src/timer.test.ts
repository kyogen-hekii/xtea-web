import { describe, expect, test } from 'vitest';
import {
  nextTimerTarget,
  parseTimerOption,
  type TimerSchedule,
  type TimerTargetOptions,
} from './timer';

function schedule(text: string): TimerSchedule {
  const parsed = parseTimerOption(text);
  if (parsed.kind !== 'schedule') throw new Error('Expected schedule');
  return parsed.schedule;
}
function target(text: string, now: string, options: Partial<TimerTargetOptions> = {}) {
  const value = nextTimerTarget(schedule(text), {
    timeZone: 'UTC',
    now: Date.parse(now),
    repeat: true,
    alreadyRun: false,
    runOnOffDays: true,
    calendar: { configured: false, offDates: [] },
    ...options,
  });
  return value === undefined ? undefined : new Date(value).toISOString();
}

describe('R02 timer option validation', () => {
  test('C1.2/C1.4: no console, console, now and single time preserve their distinct modes', () => {
    expect(parseTimerOption('')).toEqual({ kind: 'none' });
    expect(parseTimerOption('CONSOLE')).toEqual({ kind: 'console' });
    expect(parseTimerOption('NOW')).toEqual({ kind: 'now' });
    expect(schedule('00:00').times).toEqual([0]);
    expect(schedule('23:59').times).toEqual([86_340_000]);
    expect(schedule('8:05').times).toEqual([29_100_000]);
    expect(schedule('+8:05').times).toEqual([29_100_000]);
    for (const bad of ['24:00', '10:60', '10:', ':10', 'xx:10', '10:2x'])
      expect(() => parseTimerOption(bad), bad).toThrow('TimerOption');
  });
  test('C1.5: LIST permits ascending duplicates, but rejects empty, descending and out of range', () => {
    expect(schedule('LIST(00:00, 08:00, 08:00, 23:59)').times).toEqual([
      0, 28_800_000, 28_800_000, 86_340_000,
    ]);
    for (const bad of ['LIST()', 'LIST(,,)', 'LIST(12:00,09:00)', 'LIST(24:00)', 'LIST(08:60)'])
      expect(() => parseTimerOption(bad), bad).toThrow('TimerOption');
  });
  test('C1.6: interval follows Java float milliseconds and source string range ordering', () => {
    expect(schedule('REPEAT(08:00,10:00,0.001)').repeat).toEqual({
      from: 28_800_000,
      through: 36_000_000,
      interval: 1,
    });
    expect(schedule('REPEAT(08:00,10:00,1.25)').repeat?.interval).toBe(1250);
    expect(schedule('REPEAT(08:00,10:00,3e2f)').repeat?.interval).toBe(300_000);
    for (const bad of [
      'REPEAT(08:00,08:00,1)',
      'REPEAT(10:00,08:00,1)',
      'REPEAT(10:00,9:00,1)',
      'REPEAT(08:00,8:00,1)',
      'REPEAT(8:00,10:00,60)',
      'REPEAT(08:00,10:00,0)',
      'REPEAT(08:00,10:00,0.0001)',
      'REPEAT(08:00,10:00,86400)',
      'REPEAT(08:00,10:00,NaN)',
    ])
      expect(() => parseTimerOption(bad), bad).toThrow('TimerOption');
  });
  test('RV-R02-A-01: exact Java binary32 rounding and hexadecimal Float.parseFloat lexemes', () => {
    expect(schedule('REPEAT(00:00,23:59,65536.003906250000001)').repeat?.interval).toBe(65_536_008);
    expect(schedule('REPEAT(00:00,23:59,65536.00390625)').repeat?.interval).toBe(65_536_000);
    expect(schedule('REPEAT(00:00,23:59,65536.003906249999999)').repeat?.interval).toBe(65_536_000);
    expect(schedule('REPEAT(00:00,23:59,0x1p-3)').repeat?.interval).toBe(125);
    expect(schedule('REPEAT(00:00,23:59,+0X.8P+1F)').repeat?.interval).toBe(1_000);
    expect(schedule('REPEAT(00:00,23:59,\t0x1p-3\t)').repeat?.interval).toBe(125);
    for (const bad of ['0x1', '0x1p', '0x1p-150', '0x1p1024', 'NaN', 'Infinity'])
      expect(() => parseTimerOption(`REPEAT(00:00,23:59,${bad})`), bad).toThrow('TimerOption');
  });
  test('C1.7: malformed or unfamiliar values fail closed without mutating input', () => {
    for (const bad of [
      'LIST(08:00',
      'FUTURE_TIMER',
      'REPEAT(08:00,10:00)',
      'LIST(08:00) junk',
      'LIST(08:00) LIST(09:00)',
      'REPEAT(08:00,09:00,3) REPEAT(10:00,11:00,3)',
    ])
      expect(() => parseTimerOption(bad), bad).toThrow('TimerOption');
    expect(schedule('LIST(08:00,12:00) REPEAT(09:00,18:00,300)')).toEqual({
      times: [28_800_000, 43_200_000],
      repeat: { from: 32_400_000, through: 64_800_000, interval: 300_000 },
    });
    expect(schedule('REPEAT(09:00,18:00,300); LIST(08:00,12:00)').times).toEqual([
      28_800_000, 43_200_000,
    ]);
  });
});

describe('R02 deterministic clock arithmetic', () => {
  test('C2.5/C2.6: today, tomorrow and exact equality', () => {
    expect(target('09:00', '2028-02-28T08:00:00Z')).toBe('2028-02-28T09:00:00.000Z');
    expect(target('09:00', '2028-02-28T10:00:00Z')).toBe('2028-02-29T09:00:00.000Z');
    expect(target('12:00', '2028-02-28T12:00:00Z')).toBe('2028-02-29T12:00:00.000Z');
    // Source picks the equal first candidate, then advances that candidate a day.
    expect(target('LIST(12:00,16:00)', '2028-02-28T12:00:00Z')).toBe('2028-02-29T12:00:00.000Z');
  });
  test('C2.7–C2.9: LIST, inclusive REPEAT, fractional seconds and combined earliest target', () => {
    expect(target('LIST(08:00,12:00,18:00)', '2028-02-28T08:01:00Z')).toBe(
      '2028-02-28T12:00:00.000Z',
    );
    expect(target('LIST(08:00,12:00,18:00)', '2028-02-28T18:01:00Z')).toBe(
      '2028-02-29T08:00:00.000Z',
    );
    const repeat = 'REPEAT(09:00,09:10,300)';
    expect(target(repeat, '2028-02-28T08:59:59Z')).toBe('2028-02-28T09:00:00.000Z');
    expect(target(repeat, '2028-02-28T09:00:01Z')).toBe('2028-02-28T09:05:00.000Z');
    expect(target(repeat, '2028-02-28T09:05:01Z')).toBe('2028-02-28T09:10:00.000Z');
    expect(target('REPEAT(09:00,09:01,0.25)', '2028-02-28T09:00:00.100Z')).toBe(
      '2028-02-28T09:00:00.250Z',
    );
    expect(target('LIST(08:00,09:05,12:00) REPEAT(09:00,09:10,300)', '2028-02-28T09:00:01Z')).toBe(
      '2028-02-28T09:05:00.000Z',
    );
    // Tiny intervals must use bounded arithmetic, not an 80-million-step scan.
    expect(target('REPEAT(00:00,23:59,0.003)', '2028-02-28T22:00:00.001Z')).toBe(
      '2028-02-28T22:00:00.003Z',
    );
    expect(
      target(repeat, '2028-02-28T08:00:00Z', { repeat: false, alreadyRun: true }),
    ).toBeUndefined();
  });
  test('C2.15/C2.16: standard calendar date-only snapshot, explicit off-day bypass and missing calendar', () => {
    const rows = ['00;2028-02-29 00:00:00.000', '01;2028-03-01'];
    const snapshot = { configured: true, offDates: [...rows] };
    const options = { calendar: snapshot, runOnOffDays: false };
    expect(target('09:00', '2028-02-28T10:00:00Z', options)).toBe('2028-03-01T09:00:00.000Z');
    rows.push('00;2028-03-01');
    expect(target('09:00', '2028-02-28T10:00:00Z', options)).toBe('2028-03-01T09:00:00.000Z');
    expect(
      target('09:00', '2028-02-28T10:00:00Z', {
        calendar: { configured: true, offDates: rows },
        runOnOffDays: false,
      }),
    ).toBe('2028-03-02T09:00:00.000Z');
    expect(
      target('09:00', '2028-02-28T10:00:00Z', { calendar: snapshot, runOnOffDays: true }),
    ).toBe('2028-02-29T09:00:00.000Z');
    expect(() => target('09:00', '2028-02-28T10:00:00Z', { runOnOffDays: false })).toThrow(
      'CalendarTable',
    );
  });
  test('RV-R02-A-02: repeat compares candidates against the normalized gap end and stops at first overflow', () => {
    const timeZone = 'America/New_York';
    expect(target('REPEAT(01:00,02:30,8400)', '2028-03-12T06:55:00Z', { timeZone })).toBe(
      '2028-03-12T07:20:00.000Z',
    );
    expect(target('REPEAT(01:00,02:30,9000)', '2028-03-12T06:55:00Z', { timeZone })).toBe(
      '2028-03-12T07:30:00.000Z',
    );
    expect(target('REPEAT(01:00,02:30,9600)', '2028-03-12T06:55:00Z', { timeZone })).toBe(
      '2028-03-13T05:00:00.000Z',
    );
    // The first overshooting 02:30 normalizes after 03:15; do not revive 03:00.
    expect(target('REPEAT(01:00,03:15,1800)', '2028-03-12T07:05:00Z', { timeZone })).toBe(
      '2028-03-13T05:00:00.000Z',
    );
    // An end immediately before the gap must also stop at the first normal overflow.
    expect(target('REPEAT(01:00,01:59,3570)', '2028-03-12T06:59:15Z', { timeZone })).toBe(
      '2028-03-13T05:00:00.000Z',
    );
  });
  test('RV-R02-A-02: bounded search agrees with source-order enumeration around the New York gap', () => {
    const base = Date.parse('2028-03-12T05:00:00Z'); // 00:00 EST
    const nextMidnight = Date.parse('2028-03-13T04:00:00Z');
    const hour = 3_600_000;
    const instant = (wall: number) => base + wall - (wall >= 3 * hour ? hour : 0);
    const toNextDay = (wall: number) =>
      nextMidnight + (wall >= 2 * hour && wall < 3 * hour ? wall + hour : wall);
    for (const from of [60, 90])
      for (const through of [120, 150, 179, 180, 195, 210, 239])
        for (const seconds of [600, 1800, 3000, 4200, 6000, 8400, 9000, 9600])
          for (const nowText of [
            '2028-03-12T06:55:00Z',
            '2028-03-12T07:05:00Z',
            '2028-03-12T07:15:00Z',
            '2028-03-12T07:31:00Z',
          ]) {
            const start = from * 60_000;
            const end = through * 60_000;
            const interval = seconds * 1000;
            const now = Date.parse(nowText);
            let selected = start;
            if (instant(start) < now) {
              for (let candidate = start + interval; ; candidate += interval) {
                if (instant(candidate) > instant(end)) break;
                if (instant(candidate) >= now) {
                  selected = candidate;
                  break;
                }
              }
            }
            const expected = instant(selected) <= now ? toNextDay(selected) : instant(selected);
            const clock = (minutes: number) =>
              `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
            const expression = `REPEAT(${clock(from)},${clock(through)},${seconds})`;
            expect(
              target(expression, nowText, { timeZone: 'America/New_York' }),
              expression + ' ' + nowText,
            ).toBe(new Date(expected).toISOString());
          }
  });
  test('RV-R02-A-03: day and holiday rolls preserve the already normalized gap candidate', () => {
    const timeZone = 'America/New_York';
    expect(target('02:30', '2028-03-12T07:45:00Z', { timeZone })).toBe('2028-03-13T07:30:00.000Z');
    expect(target('02:30', '2028-03-12T07:30:00Z', { timeZone })).toBe('2028-03-13T07:30:00.000Z');
    const calendar = { configured: true, offDates: ['00;2028-03-12', '00;2028-03-13'] };
    expect(
      target('02:30', '2028-03-12T06:00:00Z', { timeZone, calendar, runOnOffDays: false }),
    ).toBe('2028-03-14T07:30:00.000Z');
    expect(
      target('02:30', '2028-03-12T07:45:00Z', { timeZone, calendar, runOnOffDays: false }),
    ).toBe('2028-03-14T07:30:00.000Z');
  });
  test('C2.17: the server zone determines UTC output; DST gaps advance and overlaps choose earlier instant', () => {
    expect(target('09:00', '2028-07-01T07:00:00Z', { timeZone: 'UTC' })).toBe(
      '2028-07-01T09:00:00.000Z',
    );
    const timeZone = 'America/New_York';
    expect(target('09:00', '2028-07-01T07:00:00Z', { timeZone })).toBe('2028-07-01T13:00:00.000Z');
    expect(target('02:30', '2028-03-12T06:00:00Z', { timeZone })).toBe('2028-03-12T07:30:00.000Z');
    expect(target('01:30', '2028-11-05T04:00:00Z', { timeZone })).toBe('2028-11-05T05:30:00.000Z');
    // The native repeat loop stops at the first candidate beyond through;
    // after the gap, later wall labels must not revive that stopped loop.
    const acrossGap = 'REPEAT(01:00,03:15,1800)';
    expect(target(acrossGap, '2028-03-12T06:45:00Z', { timeZone })).toBe(
      '2028-03-12T07:00:00.000Z',
    );
    expect(target(acrossGap, '2028-03-12T07:05:00Z', { timeZone })).toBe(
      '2028-03-13T05:00:00.000Z',
    );
    expect(target('REPEAT(01:00,02:30,1800)', '2028-03-12T07:10:00Z', { timeZone })).toBe(
      '2028-03-12T07:30:00.000Z',
    );
    expect(target('REPEAT(00:00,03:00,1800)', '2028-11-05T06:10:00Z', { timeZone })).toBe(
      '2028-11-05T07:00:00.000Z',
    );
    // A half-hour gap exercises non-hour offset changes and the through fence.
    const halfHourZone = 'Australia/Lord_Howe';
    expect(target('02:10', '2028-09-30T15:00:00Z', { timeZone: halfHourZone })).toBe(
      '2028-09-30T15:40:00.000Z',
    );
    expect(
      target('REPEAT(01:00,02:45,600)', '2028-09-30T15:42:00Z', { timeZone: halfHourZone }),
    ).toBe('2028-10-01T14:00:00.000Z');
    // The gap candidate may still be future even though its wall label is earlier than now.
    expect(target('LIST(02:30,03:45)', '2028-03-12T07:15:00Z', { timeZone })).toBe(
      '2028-03-12T07:30:00.000Z',
    );
    expect(() => target('09:00', '2028-07-01T07:00:00Z', { timeZone: 'Bad/Zone' })).toThrow(
      'タイムゾーン',
    );
  });
});
