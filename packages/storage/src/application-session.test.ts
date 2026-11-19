import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { newDocument, newField, newFunction, newTable } from '@xtea/model';
import { sessionFixture } from '../../../tests/fixtures/session';
import { ProjectStore } from './index';
import { bindSession, newRuntimeSession, sessionApi } from './application-session';
import { openDatabase } from './sqlite';
import { evaluateLoginScript } from './application-rules';
import { randomUUID } from 'node:crypto';
import { executionFixture } from '../../../tests/fixtures/execution';
import { physicalTable, quoteIdentifier } from './application-store';

function setup(prefix = 'AGENDA') {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-session-')));
  const id = store.create({ name: prefix }).id;
  const definition = sessionFixture(prefix);
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, prefix);
  return { store, id, definition };
}

const dateApis = [
  ['getOffsetDate', "'2028-01-01',1,2", "'2028-01-01',366001,0"],
  ['getDaysBetweenDates', "'2028-01-01','2028-01-02',2", "'2000-01-01','3028-01-01',0"],
  ['getOffsetDateTime', "'2028-01-01',0,1,2", "'2028-01-01',0,366000*1440+1,0"],
] as const;

test.each([
  ['long key', "session.setAttribute('x'.repeat(201),'value')", 'セッション属性の件数・長さ'],
  ['long value', "session.setAttribute('key','x'.repeat(16385))", 'セッション属性の件数・長さ'],
  [
    'too many keys',
    "for(var i=0;i<1001;i++)session.setAttribute('key'+i,'v')",
    'セッション属性の件数・長さ',
  ],
  ['null value', "session.setAttribute('key',null)", 'セッション属性には文字列'],
  ['minute budget', 'session.getOffsetTime(0,366000*1440+1)', '日付計算の整数・範囲'],
  ['month budget', "session.getOffsetYearMonth('202801',120001)", '日付計算の整数・範囲'],
  ...dateApis.flatMap(([api, badMode, tooLarge]) => [
    [`${api} magnitude`, `session.${api}(${tooLarge})`, '日付計算の整数・範囲'],
    [`${api} mode`, `session.${api}(${badMode})`, '日付計算の整数・範囲', 'ordinary'],
  ]),
])(
  'XF000 Session %s distinguishes catchable input from terminal refusals',
  async (_kind, call, diagnostic, disposition) => {
    const f = executionFixture('SessionLimits');
    f.child.scripts[0]!.text = '';
    f.root.scripts[0]!.text = `
    function insert(key) {var op=instance.createTableOperator('Insert','${f.table.id}');op.setValueOf('ID',key);op.setValueOf('COUNT',key*10);op.execute();}
    insert(1); instance.commit();
    var d=session.getOptionDialog();d.addOption('Continue');d.request('Prefix');
    insert(2);try {${call}} catch(error) {instance.returnMap.put('CAUGHT',String(error.message));}
    instance.commit();`;
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-session-limits-')));
    const id = store.create({ name: 'Session limits' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const snapshot = () => {
      const db = openDatabase(join(store.root, id, 'data.sqlite3'));
      try {
        return {
          rows: db
            .prepare(
              'SELECT ID,COUNT FROM ' +
                quoteIdentifier(physicalTable(db, f.document.id, f.table.id)) +
                ' ORDER BY ID',
            )
            .all(),
          history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
          versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
        };
      } finally {
        db.close();
      }
    };
    let state = await store.startExecution(
      id,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(state.pending?.dialog.title).toBe('Prefix');
    const prefix = snapshot();
    expect(prefix.rows).toEqual([{ ID: 1, COUNT: 10 }]);
    expect(prefix.history.map((row) => row.operation)).toEqual(['operator-insert']);
    expect(prefix.versions.map((row) => row.record_key)).toEqual(['["1"]']);
    state = await store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, choice: 0, values: {} },
      'owner',
    );
    expect(state.pending).toBeUndefined();
    if (disposition === 'ordinary') {
      expect(state.status, state.error).toBe('completed');
      expect(state.result?.CAUGHT).toContain(diagnostic);
      expect(state.commits).toBe(2);
      const after = snapshot();
      expect(after.rows).toEqual([...prefix.rows, { ID: 2, COUNT: 20 }]);
      expect(after.history.slice(0, -1)).toEqual(prefix.history);
      expect(after.history.at(-1)?.operation).toBe('operator-insert');
      expect(after.versions.slice(0, -1)).toEqual(prefix.versions);
      expect(after.versions.at(-1)?.record_key).toBe('["2"]');
    } else {
      expect(state.status).toBe('failed');
      expect(state.error).toContain(diagnostic);
      expect(state.result).toBeUndefined();
      expect(state.commits).toBe(1);
      expect(snapshot()).toEqual(prefix);
    }
  },
);

test('login runs once per client, project and active revision; drafts do not restart sessions', () => {
  const { store, id, definition } = setup();
  store.writeApplicationRecord(
    id,
    'AGENDA_EDIT',
    'create',
    { definitionRevision: 1, values: { ID: '1', DAY: '2028-03-01', NOTE: '' } },
    'a',
  );
  const first = store.activeApplication(id, 'a').session;
  expect(first.attributes).toMatchObject({
    Starts: '1',
    Reads: '0',
    Cutoff: '2028-02-29',
    Identity: first.id,
  });
  const page = store.applicationList(id, 'AGENDA_LIST', {}, 'a');
  expect(page.total).toBe(1);
  expect(page.filterDefaults).toEqual({ '0': '2028-02-29' });
  expect(store.activeApplication(id, 'a').session.attributes.Reads).toBe('1');
  expect(store.activeApplication(id, 'a').session.id).toBe(first.id);
  const second = store.activeApplication(id, 'b').session;
  expect(second.id).not.toBe(first.id);
  expect(second.attributes.Reads).toBe('0');
  const other = store.create({ name: '別の予定帳' }).id;
  store.saveApplication(other, 0, definition);
  store.applyApplication(other, 1, 'AGENDA');
  expect(store.activeApplication(other, 'a').session.id).not.toBe(first.id);
  definition.documents[0]!.name = '改訂';
  store.saveApplication(id, 1, definition);
  expect(store.activeApplication(id, 'a').session.id).toBe(first.id);
  store.applyApplication(id, 2, 'AGENDA');
  expect(store.activeApplication(id, 'a').session).toMatchObject({
    attributes: { Reads: '0', Starts: '1' },
  });
  expect(store.activeApplication(id, 'a').session.id).not.toBe(first.id);
  store.endApplicationSession(id, 'b');
  expect(store.activeApplication(id, 'b').session.id).not.toBe(second.id);
});

test('tax lookup selects effective dates and categories from renamed tables and matches Java float truncation', () => {
  for (const categorized of [false, true]) {
    const { store, id, definition } = setup(categorized ? 'DUTY' : 'TAX');
    const doc = definition.documents[0]!;
    const rates = newTable(categorized ? 'alternate_rates' : 'date_rates', '税率設定');
    rates.fields = [
      { ...newField('DTSTART', '適用開始日'), type: 'DATE', size: 10, nullable: false },
      { ...newField('VLTAXRATE', '率'), type: 'NUMERIC', size: 8, scale: 5, nullable: false },
      ...(categorized
        ? [{ ...newField('KBKAZEI', '区分'), type: 'CHAR' as const, size: 2, nullable: false }]
        : []),
    ];
    rates.keys = [{ type: 'PK', fields: [...(categorized ? ['KBKAZEI'] : []), 'DTSTART'] }];
    doc.tables.push(rates);
    doc.functions.push(newFunction('rate_edit', rates, 'XF200'));
    doc.attributes.TaxTable = rates.id;
    store.saveApplication(id, 1, definition);
    store.applyApplication(id, 2, doc.id);
    const write = (DTSTART: string, VLTAXRATE: string, KBKAZEI = 'A') =>
      store.writeApplicationRecord(id, 'rate_edit', 'create', {
        definitionRevision: 2,
        values: { DTSTART, VLTAXRATE, ...(categorized ? { KBKAZEI } : {}) },
      });
    write('2000-01-01', '0.03000');
    write('2010-01-01', '0.08000');
    write('2020-01-01', '1.00000');
    write('2030-01-01', '3.00000');
    if (categorized) write('2010-01-01', '0.04000', 'B');
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      const state = newRuntimeSession(db, doc, 2);
      bindSession(db, state, doc);
      const api = sessionApi(db, doc);
      const tax = (date: string | null, amount: number) =>
        api.getTaxAmount!(date, amount, ...(categorized ? ['A'] : []));
      expect(tax('1999-12-31', 100)).toBe(0);
      expect(tax('2009-12-31', 100)).toBe(3);
      expect(tax('2010-01-01', 100)).toBe(8); // Float multiplication must round before truncation: not 7.
      expect(tax('2010-01-01', 999)).toBe(79);
      expect(tax('2010-01-01', -999)).toBe(-79);
      expect(tax('2010-01-01', -1)).toBe(0);
      expect(tax('2020-01-01', 16777217)).toBe(16777216); // Java int -> float conversion, intentional compatibility.
      expect(tax('2030-01-01', 1000000000)).toBe(2147483647);
      expect(tax('2030-01-01', -1000000000)).toBe(-2147483648);
      expect(tax('', 100)).toBe(0);
      expect(tax(null, 100)).toBe(0);
      expect(tax('2027-02-29', 100)).toBe(100); // Numeric date comparison, not calendar admission.
      expect(() => tax('2010-01-01', 1.5)).toThrow('32ビットの整数');
      expect(() => tax('2010-01-01', 2147483648)).toThrow('32ビットの整数');
      if (categorized) {
        expect(api.getTaxAmount!('2010-01-01', 100, 'B')).toBe(4);
        expect(api.getTaxAmount!('2010-01-01', 100, "' OR 1=1 --")).toBe(0);
        expect(() => api.getTaxAmount!('2010-01-01', 100)).toThrow('課税区分');
      } else expect(api.getTaxAmount!('2010-01-01', 100, 'A')).toBe(0);
      evaluateLoginScript(db, {
        ...doc,
        scripts: [
          {
            id: 'tax',
            name: '',
            event: 'LoginScript',
            phase: '',
            attributes: {},
            text: `session.setAttribute('ComputedTax', session.getTaxAmount('2010-01-01', -999${categorized ? ", 'A'" : ''}));`,
          },
        ],
      });
      expect(state.attributes.ComputedTax).toBe('-79');
    } finally {
      db.close();
    }
  }
});

test('failed reads and late write failures discard attribute changes along with business changes', () => {
  const { store, id } = setup();
  const write = (ID: string, NOTE: string) =>
    store.writeApplicationRecord(id, 'AGENDA_EDIT', 'create', {
      definitionRevision: 1,
      values: { ID, NOTE, DAY: '2028-03-01' },
    });
  write('1', '成功');
  const before = store.activeApplication(id).session;
  expect(() => write('2', '保存失敗')).toThrow('保存を取り消し');
  expect(store.activeApplication(id).session).toEqual(before);
  expect(store.applicationList(id, 'AGENDA_LIST', {}).total).toBe(1);
  write('3', '読取失敗');
  const reads = store.activeApplication(id).session.attributes.Reads;
  expect(() => store.applicationList(id, 'AGENDA_LIST', {})).toThrow('読取を取り消し');
  expect(store.activeApplication(id).session.attributes.Reads).toBe(reads);
});

test('failed startup is retried without partially published attributes when numbering configuration is missing', () => {
  const { store, id, definition } = setup();
  definition.documents[0]!.scripts[0]!.text = `
    if (session.getAttribute('Partial')) throw new Error('部分状態が漏れた');
    session.setAttribute('Partial', 'yes'); session.getNextNumber('any');
  `;
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, 'AGENDA');
  for (let i = 0; i < 2; i++)
    expect(() => store.activeApplication(id)).toThrow('NumberingTableの定義を確認してください。');
  definition.documents[0]!.scripts[0]!.text = `session.setAttribute('__proto__', '安全な文字列'); session.setAttribute('Prior', session.getAttribute('constructor') === null ? 'none' : 'bad');`;
  store.saveApplication(id, 2, definition);
  store.applyApplication(id, 3, 'AGENDA');
  const attributes = store.activeApplication(id).session.attributes;
  expect(attributes.__proto__).toBe('安全な文字列');
  expect(attributes.Prior).toBe('none');
  expect(attributes.Partial).toBeUndefined();
});

test('session filter defaults cannot be bypassed when locked and missing user attributes are explicit', () => {
  const { store, id, definition } = setup();
  const filter = definition.documents[0]!.functions[0]!.filters[0]!;
  filter.options += ',NON_EDITABLE';
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, 'AGENDA');
  expect(() => store.applicationList(id, 'AGENDA_LIST', { filters: '{"0":""}' })).toThrow(
    '変更不可',
  );
  expect(store.applicationList(id, 'AGENDA_LIST', {}).filterDefaults?.['0']).toBe('2028-02-29');
  filter.options = 'VALUE(USER_ATTRIBUTE:EmployeeNo)';
  store.saveApplication(id, 2, definition);
  store.applyApplication(id, 3, 'AGENDA');
  expect(() => store.applicationList(id, 'AGENDA_LIST', {})).toThrow('利用者の選択・認証');
  expect(store.applicationList(id, 'AGENDA_LIST', { filters: '{"0":"2028-03-01"}' }).total).toBe(0);
});

test('date arithmetic handles leap days, negative offsets, local time and explicit holiday calendars', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const document = newDocument('runtime', 'dates', '日付API');
    const state = newRuntimeSession(db, document, 1);
    state.offDates = ['00;2028-02-29', 'work;2028-03-01'];
    state.calendarConfigured = true;
    bindSession(db, state, document);
    const api = sessionApi(db, document, () => new Date(2028, 1, 29, 23, 58, 59, 7));
    const call = (name: string, ...args: unknown[]) => api[name]!(...args);
    expect(call('getToday')).toBe('2028-02-29');
    expect(call('getTimeStamp')).toBe('2028-02-29 23:58:59.7');
    expect(call('getOffsetDate', '2028-02-28', 1, 0)).toBe('2028-02-29');
    expect(call('getOffsetDate', '2028-02-28', 1, 1)).toBe('2028-03-01');
    expect(call('getOffsetDate', '2028-03-01', -1, 1)).toBe('2028-02-28');
    expect(call('getOffsetDate', '2028-02-29', 1, 1, 'work')).toBe('2028-03-02');
    expect(call('getOffsetDate', '2026-09-18', 1, 1)).toBe('2026-09-19'); // No implicit weekend exclusions.
    expect(call('getDaysBetweenDates', '2028-03-01', '2028-02-28', 1)).toBe(-1);
    expect(call('getOffsetYearMonth', '202801', -1)).toBe('202712');
    expect(call('getLastDateOfTheYearMonth', '2028-02-01')).toBe('2028-02-29');
    expect(call('getLastDateOfTheYearMonth', '202702')).toBe('2027-02-28');
    expect(call('getMonthsBetweenYearMonths', '202801', '202712')).toBe(-1);
    expect(call('getMonthsBetweenYearMonths', 'invalid', '202712')).toBe(0);
    expect(call('isValidDate', '20270229')).toBe(false);
    expect(call('isValidDateFormat', '2028/02/29', '/')).toBe(true);
    expect(call('formatTime', 935)).toBe('09:35');
    expect(call('formatTime', 5)).toBe('00:05');
    expect(call('isValidTime', '23:59:59.123', 'HH:MM:SS')).toBe(true);
    expect(call('isValidTime', '24:00', 'HH:MM')).toBe(false);
    expect(call('getMinutesBetweenTimes', '23:30', '00:30')).toBe(-1380);
    expect(call('getMinutesBetweenTimes', '25:30', '00:30')).toBeNull();
    expect(() => call('getOffsetDate', '2028-01-01', 1e15, 1)).toThrow('範囲');
  } finally {
    db.close();
  }
});

test('fiscal settings and calendar table IDs come from each application, with cached holidays and live variants', () => {
  for (const prefix of ['OFFICE', 'Renamed']) {
    const { store, id, definition } = setup(prefix);
    const doc = definition.documents[0]!;
    const variants = newTable(prefix + '_settings', '設定');
    variants.fields = ['IDVARIANT', 'TXTYPE', 'TXVALUE'].map((id) => ({
      ...newField(id, id),
      type: 'CHAR' as const,
      size: 30,
      nullable: false,
    }));
    variants.keys = [{ type: 'PK', fields: ['IDVARIANT'] }];
    const calendar = newTable(prefix + '_holidays', '休日');
    calendar.fields = [
      { ...newField('KBCALENDAR', 'カレンダー'), type: 'CHAR', size: 2, nullable: false },
      { ...newField('DTOFF', '休日'), type: 'DATE', size: 10, nullable: false },
    ];
    calendar.keys = [{ type: 'PK', fields: ['KBCALENDAR', 'DTOFF'] }];
    doc.tables.push(variants, calendar);
    doc.functions.push(
      newFunction('settings', variants, 'XF200'),
      newFunction('holidays', calendar, 'XF200'),
    );
    doc.attributes.VariantsTable = variants.id;
    doc.attributes.CalendarTable = calendar.id;
    store.saveApplication(id, 1, definition);
    store.applyApplication(id, 2, doc.id);
    const write = (IDVARIANT: string, TXVALUE: string) =>
      store.writeApplicationRecord(id, 'settings', 'create', {
        definitionRevision: 2,
        values: { IDVARIANT, TXVALUE, TXTYPE: 'NUMBER' },
      })!;
    write('FIRST_MONTH', '4');
    const closing = write('LAST_DAY', '25');
    write('ALLOWED_FISCAL_MONTH', '202801');
    store.writeApplicationRecord(id, 'holidays', 'create', {
      definitionRevision: 2,
      values: { KBCALENDAR: '00', DTOFF: '2028-02-29' },
    });
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      bindSession(db, newRuntimeSession(db, doc, 2), doc);
      const api = sessionApi(db, doc);
      const call = (name: string, ...args: unknown[]) => api[name]!(...args);
      expect(call('getFYearOfDate', '2028-03-25')).toBe(2027);
      expect(call('getMSeqOfDate', '2028-03-25')).toBe(12);
      expect(call('getFYearOfDate', '2028-03-26 10:20:00')).toBe(2028);
      expect(call('getMSeqOfDate', '2028-03-26')).toBe(1);
      expect(call('getYearMonthOfFYearMSeq', '202801')).toBe('202804');
      expect(call('getYearMonthOfFYearMSeq', '202812')).toBe('202903');
      expect(call('getErrorOfAccountDate', '2028-03-25')).toContain('締め済み');
      expect(call('getErrorOfAccountDate', '2028-03-26')).toBe('');
      expect(call('isOffDate', '2028-02-29')).toBe(true);
      store.writeApplicationRecord(id, 'settings', 'update', {
        definitionRevision: 2,
        key: closing.key,
        revision: closing.revision,
        values: { TXVALUE: '31' },
      });
      expect(call('getFYearOfDate', '2028-03-26')).toBe(2027);
      store.writeApplicationRecord(id, 'holidays', 'create', {
        definitionRevision: 2,
        values: { KBCALENDAR: '00', DTOFF: '2028-03-01' },
      });
      expect(call('isOffDate', '2028-03-01')).toBe(false);
      expect(() => call('getSystemVariantInteger', "x' OR 1=1 --")).not.toThrow();
      expect(call('getSystemVariantInteger', "x' OR 1=1 --")).toBe(0);
    } finally {
      db.close();
    }
  }
});
