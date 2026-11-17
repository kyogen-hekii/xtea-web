import { expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { newDocument } from '@xtea/model';
import { bindSession, newRuntimeSession, sessionApi } from './application-session';
import { evaluateLoginScript } from './application-rules';

function withApi(
  run: (
    api: ReturnType<typeof sessionApi>,
    doc: ReturnType<typeof newDocument>,
    db: DatabaseSync,
  ) => void,
) {
  const db = new DatabaseSync(':memory:');
  try {
    const doc = newDocument('runtime', 'arbitrary_date_app', '日付');
    const state = newRuntimeSession(db, doc, 1);
    bindSession(db, state, doc);
    run(
      sessionApi(db, doc, () => new Date(2028, 1, 29, 15, 4, 2, 7)),
      doc,
      db,
    );
  } finally {
    db.close();
  }
}

test('every EditCodes date format, default format, leap day, weekday, and era boundaries', () =>
  withApi((api, doc, db) => {
    const cases: Record<string, string> = {
      en00: '02/29/28',
      en01: 'Tue,02/29/28',
      en10: 'Feb29,2028',
      en11: 'Tue,Feb29,2028',
      jp00: '28/02/29',
      jp01: '28/02/29(火)',
      jp10: '2028/02/29',
      jp11: '2028/02/29(火)',
      jp20: '2028年02月29日',
      jp21: '2028年02月29日(火)',
      jp30: 'R10/02/29',
      jp31: 'R10/02/29(火)',
      jp40: 'R10年02月29日',
      jp41: 'R10年02月29日(火)',
      jp50: '令和10年02月29日',
      jp51: '令和10年02月29日(火)',
    };
    for (const [format, expected] of Object.entries(cases))
      expect(api.formatDate!('2028-02-29', format), format).toBe(expected);
    doc.attributes.DateFormat = 'en11';
    expect(api.formatDate!('2028-02-29')).toBe(cases.en11);
    expect(api.formatDate!('')).toBe('');
    expect(api.formatDate!('2028-02-29', '')).toBe('2028-02-29');
    expect(api.getToday!()).toBe('2028-02-29');
    expect(api.getToday!('jp11')).toBe(cases.jp11);
    expect(api.getTodayTime!('jp11')).toBe('2028/02/29 15:04(火)');
    expect(api.getTodayTime!('')).toBe('2028-02-29 15:04:02.7');
    for (const code of ['jp01', 'jp11', 'jp21', 'jp31', 'jp41', 'jp51'])
      expect(String(api.getTodayTime!(code))).toMatch(/ 15:04\(火\)$/);
    expect(api.getTodayTime!('en11')).toBe('Tue,Feb29,2028 15:04');
    expect(api.formatDate!('2028-03-02', 'en11')).toBe('Thur,Mar02,2028');
    expect(api.formatDate!('2028-03-02', 'en01')).toBe('Thur,03/02/28');
    expect(api.getTimeStamp!()).toBe('2028-02-29 15:04:02.7');
    expect(api.getThisMonth!()).toBe('202802');
    expect(api.formatDate!('2019-04-30', 'jp50')).toBe('平成31年04月30日');
    expect(api.formatDate!('2019-05-01', 'jp50')).toBe('令和01年05月01日');
    for (const [date, expected] of [
      ['1989-01-07', '昭和64年01月07日'],
      ['1989-01-08', '平成01年01月08日'],
      ['1912-07-30', '大正01年07月30日'],
    ])
      expect(api.formatDate!(date, 'jp50')).toBe(expected);
    evaluateLoginScript(db, {
      ...doc,
      scripts: [
        {
          id: 'format',
          name: '',
          event: 'LoginScript',
          phase: '',
          attributes: {},
          text: `session.setAttribute('Format', session.formatDate('2028-02-29','jp51') + '|' + session.formatDate('2028-02-29'));`,
        },
      ],
    });
    expect(api.getAttribute!('Format')).toBe(cases.jp51 + '|' + cases.en11);
  }));

test('numeric clock overloads preserve source day carry and signed elapsed minutes', () =>
  withApi((api, doc, db) => {
    expect(api.getOffsetTime!(2330, 120)).toBe('1:01:30');
    expect(api.getOffsetTime!(0, -1)).toBe('-1:23:59');
    expect(api.getOffsetTime!(930, 0)).toBe('0:09:30');
    expect(api.getOffsetTime!(5, 60)).toBe('0:01:05');
    expect(api.getMinutesBetweenTimes!(930, 1030)).toBe(60);
    expect(api.getMinutesBetweenTimes!(2330, 30)).toBe(-1380);
    expect(api.getMinutesBetweenTimes!(5, 5)).toBe(0);
    expect(api.getMinutesBetweenTimes!('09:30', '10:30')).toBe(60);
    for (const time of [-1, 2360, 2400, 10000, 1.5, null, '930']) {
      expect(() => api.getOffsetTime!(time, 1)).toThrow();
      expect(api.getMinutesBetweenTimes!(time, 1030)).toBeNull();
    }
    for (const minutes of [null, '', true, 1.2, 366001 * 1440])
      expect(() => api.getOffsetTime!(930, minutes)).toThrow();
    evaluateLoginScript(db, {
      ...doc,
      scripts: [
        {
          id: 'time',
          name: '',
          event: 'LoginScript',
          phase: '',
          attributes: {},
          text: `session.setAttribute('Time', session.getOffsetTime(2330,120) + '|' + session.getOffsetTime(0,-1) + '|' + session.getMinutesBetweenTimes(930,1030) + '|' + session.formatDate('2028-03-02','en11') + '|' + session.getTodayTime('jp11'));`,
        },
      ],
    });
    expect(String(api.getAttribute!('Time'))).toMatch(
      /^1:01:30\|-1:23:59\|60\|Thur,Mar02,2028\|\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}\(.\)$/,
    );
  }));

test('consecutive holidays, signed and zero offsets, fiscal closing-day and year rollover', () =>
  withApi((api, doc, db) => {
    const state = newRuntimeSession(db, doc, 2);
    state.calendarConfigured = true;
    state.offDates = ['00;2028-02-29', '00;2028-03-01', 'alternate;2028-03-02'];
    bindSession(db, state, doc);
    const calendar = sessionApi(db, doc);
    expect(calendar.getOffsetDate!('2028-02-28', 1, 1)).toBe('2028-03-02');
    expect(calendar.getOffsetDate!('2028-03-02', -1, 1)).toBe('2028-02-28');
    expect(calendar.getOffsetDate!('2028-02-29', 0, 1)).toBe('2028-02-29');
    expect(calendar.getOffsetDate!('2028-03-01', 1, 1, 'alternate')).toBe('2028-03-03');
    expect(calendar.getDaysBetweenDates!('2028-02-28', '2028-03-02', 1)).toBe(1);
    expect(calendar.getOffsetDateTime!('2028-02-28', '23:59', 2, 1)).toBe('2028-03-02 00:01');
    expect(calendar.getOffsetYearMonth!('202812', 1)).toBe('202901');
    expect(calendar.getLastDateOfTheYearMonth!('202802')).toBe('2028-02-29');
    // Without fiscal settings the first month is January and the closing day is 31.
    expect(calendar.getFYearOfDate!('2028-12-31')).toBe(2028);
    expect(calendar.getMSeqOfDate!('2029-01-01')).toBe(1);
    expect(calendar.getYearMonthOfFYearMSeq!('202812')).toBe('202812');
    expect(calendar.getErrorOfAccountDate!('2028-03-01')).toBe('');
    expect(api.getOffsetDate!('2028-02-28', 1, 0)).toBe('2028-02-29');
  }));

test('civil-day arithmetic is timezone-independent while current clock uses the local timezone', () => {
  const original = process.env.TZ;
  const db = new DatabaseSync(':memory:');
  try {
    const doc = newDocument('runtime', 'timezones', '日付');
    bindSession(db, newRuntimeSession(db, doc, 1), doc);
    for (const [zone, today, clock] of [
      ['UTC', '2028-02-29', '00:30'],
      ['America/New_York', '2028-02-28', '19:30'],
      ['Asia/Tokyo', '2028-02-29', '09:30'],
    ]) {
      process.env.TZ = zone;
      const api = sessionApi(db, doc, () => new Date('2028-02-29T00:30:00Z'));
      expect(api.getToday!()).toBe(today);
      expect(String(api.getTimeStamp!()).slice(11, 16)).toBe(clock);
      expect(api.getOffsetDate!('2028-02-28', 1, 0)).toBe('2028-02-29');
      expect(api.formatDate!('2028-02-29', 'en11')).toBe('Tue,Feb29,2028');
    }
  } finally {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
    db.close();
  }
});

test('captured date normalization is projection-only; ADR0009 today fallbacks stay empty and missing calendar is empty', () =>
  withApi((api, doc, db) => {
    expect(() => api.formatDate!(null, 'jp10')).toThrow();
    for (const date of [undefined, '0000-01-01', '2028-02/29', '2028/02-29', 'unparsed'])
      expect(api.formatDate!(date, 'jp10')).toBe('');
    expect(api.formatDate!('2027-02-29', 'jp10')).toBe('2027/03/01');
    expect(api.formatDate!('2028-02-29 10:00', 'jp10')).toBe('2028/02/29');
    expect(api.formatDate!('20280229', 'jp10')).toBe('2028/02/29');
    expect(api.formatDate!('9999-13-01', 'jp10')).toBe('10000/01/01');
    for (const code of [null, undefined, 'en12', 'JP10', 'yyyy-MM-dd', 5])
      expect(api.formatDate!('2028-02-29', code)).toBe('');
    expect(api.formatDate!('1868-09-07', 'jp50')).toBe('明治01年09月07日');
    expect(api.getOffsetDate!('2028-02-28', 1, 0)).toBe('2028-02-29');
    expect(api.getOffsetDate!('2028-02-28', 1, 1)).toBe('2028-02-29');
    expect(api.getDaysBetweenDates!('2028-02-28', '2028-03-01', 1)).toBe(2);
    expect(api.isOffDate!('2028-02-29')).toBe(false);
    // An actual table with no rows is distinct from no configured table.
    const state = newRuntimeSession(db, doc, 2);
    state.calendarConfigured = true;
    bindSession(db, state, doc);
    const empty = sessionApi(db, doc);
    expect(empty.getOffsetDate!('2028-02-28', 2, 1)).toBe('2028-03-01');
    expect(empty.isOffDate!('2028-02-29')).toBe(false);
    evaluateLoginScript(db, {
      ...doc,
      scripts: [
        {
          id: 'normalized',
          name: '',
          event: 'LoginScript',
          phase: '',
          attributes: {},
          text: `session.setAttribute('Normalized', session.formatDate('2027-02-29','jp20'));`,
        },
      ],
    });
    expect(empty.getAttribute!('Normalized')).toBe('2027年03月01日');
  }));
