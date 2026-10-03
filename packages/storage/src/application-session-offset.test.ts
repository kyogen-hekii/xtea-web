import { expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { newDocument } from '@xtea/model';
import { bindSession, newRuntimeSession, sessionApi } from './application-session';
import { evaluateLoginScript } from './application-rules';

test('offset date-time accepts both clock representations, rolls over calendar days and keeps default holiday selection', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const doc = newDocument('runtime', 'offset-test', '日時');
    const state = newRuntimeSession(db, doc, 1);
    state.offDates = ['00;2028-02-29', 'work;2028-03-01'];
    state.calendarConfigured = true;
    bindSession(db, state, doc);
    const api = sessionApi(db, doc);
    const call = (...args: unknown[]) => api.getOffsetDateTime!(...args);
    expect(call('2028-02-28', '23:59', 2)).toBe('2028-02-29 00:01');
    expect(call('2028-02-28', 2359, 2)).toBe('2028-02-29 00:01');
    expect(call('2028-02-29', '0005', -6)).toBe('2028-02-28 23:59');
    expect(call('2027-12-31', 0, 1440)).toBe('2028-01-01 00:00');
    expect(call('2028/02/29', '09:30', 0)).toBe('2028-02-29 09:30');
    expect(call('2028-02-28', '23:59', 2, 1)).toBe('2028-03-01 00:01');
    // Source Session.java:1657 ignores kbCalendar even when supplied; the standard holiday still applies.
    expect(call('2028-02-28', '23:59', 2, 1, 'work')).toBe('2028-03-01 00:01');
    expect(api.getOffsetDate!('2028-02-29', 1, 1, 'work')).toBe('2028-03-02');
    expect(api.isOffDate!('2028-03-01', 'work')).toBe(true);
    expect(call('2028-02-28', 0, '2', '1')).toBe('2028-02-28 00:02');
    // Existing APIs retain their previous coercion and calendar behavior.
    expect(api.getOffsetDate!('2028-02-28', null, 0)).toBe('2028-02-28');
    expect(api.getOffsetDate!('2028-02-28', 1, 1)).toBe('2028-03-01');
    for (const time of ['24:00', '23:60', '1:20', '12345', '', -1, 2400, null])
      expect(() => call('2028-02-28', time, 1)).toThrow('時刻形式');
    for (const date of ['2027-02-29', '2028-02-28 garbage', '', null])
      expect(() => call(date, '00:00', 1)).toThrow();
    for (const offset of [
      NaN,
      Infinity,
      -Infinity,
      1.5,
      366001 * 1440,
      null,
      undefined,
      '',
      '  ',
      true,
      '1e2',
      {},
    ])
      expect(() => call('2028-02-28', 0, offset)).toThrow('範囲');
    for (const mode of [
      NaN,
      Infinity,
      -Infinity,
      1.5,
      2,
      -1,
      null,
      undefined,
      '',
      '  ',
      false,
      '1e0',
      {},
    ])
      expect(() => call('2028-02-28', 0, 0, mode)).toThrow();
    expect(() => call('9999-12-31', 2359, 1)).toThrow('範囲');
    evaluateLoginScript(db, {
      ...doc,
      scripts: [
        {
          id: 'guest',
          name: '',
          event: 'LoginScript',
          phase: '',
          attributes: {},
          text: `session.setAttribute('Offset', session.getOffsetDateTime('2028-02-29', 5, -6));`,
        },
      ],
    });
    expect(state.attributes.Offset).toBe('2028-02-28 23:59');
    // The guest bridge serializes NaN/Infinity/undefined as JSON null; none may become zero.
    for (const [position, expression] of [
      ['minutes', 'Infinity'],
      ['minutes', 'NaN'],
      ['minutes', 'undefined'],
      ['minutes', 'null'],
      ['minutes', 'false'],
      ['minutes', `''`],
      ['countType', 'Infinity'],
      ['countType', 'undefined'],
      ['countType', 'null'],
      ['countType', `''`],
      ['countType', 'true'],
    ]) {
      const args =
        position === 'minutes'
          ? `'2028-02-28', 0, ${expression}`
          : `'2028-02-28', 0, 0, ${expression}`;
      expect(() =>
        evaluateLoginScript(db, {
          ...doc,
          scripts: [
            {
              id: 'invalid',
              name: '',
              event: 'LoginScript',
              phase: '',
              attributes: {},
              text: `session.setAttribute('ShouldNotPersist', session.getOffsetDateTime(${args}));`,
            },
          ],
        }),
      ).toThrow();
      expect(state.attributes.ShouldNotPersist).toBeUndefined();
      expect(state.attributes.Offset).toBe('2028-02-28 23:59');
    }
    evaluateLoginScript(db, {
      ...doc,
      scripts: [
        {
          id: 'old',
          name: '',
          event: 'LoginScript',
          phase: '',
          attributes: {},
          text: `session.setAttribute('PriorDate', session.getOffsetDate('2028-02-28', 1, 1));`,
        },
      ],
    });
    expect(state.attributes.PriorDate).toBe('2028-03-01');
  } finally {
    db.close();
  }
});
