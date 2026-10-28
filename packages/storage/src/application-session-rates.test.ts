import { test, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sessionRatesFixture } from '../../../tests/fixtures/session-rates';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { bindSession, newRuntimeSession, sessionApi } from './application-session';
import { evaluateLoginScript } from './application-rules';
import { fieldChoices, userVariantChoices } from './application-field-options';

function setup(prefix: string) {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-rates-')));
  const id = store.create({ name: prefix }).id;
  const model = sessionRatesFixture(prefix);
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  const table = (
    name: keyof Pick<typeof model, 'variants' | 'annual' | 'monthly' | 'tax' | 'codes'>,
  ) => quote(physicalTable(db, model.document.id, model[name].id));
  const setting = db.prepare(
    `INSERT INTO ${table('variants')} (ENTRY,IDVARIANT,TXTYPE,TXVALUE) VALUES (?,?,?,?)`,
  );
  setting.run(1, 'SYSTEM_CURRENCY', 'STRING', 'JPY');
  setting.run(2, 'FIRST_MONTH', 'NUMBER', '4');
  setting.run(3, 'LAST_DAY', 'NUMBER', '25');
  const year = db.prepare(
    `INSERT INTO ${table('annual')} (ENTRY,KBCURRENCY,DTNEND,VLRATEM,VLRATEB,VLRATES) VALUES (?,?,?,?,?,?)`,
  );
  year.run(1, 'EUR', 2028, '1.125', '1.5', '2.25');
  const month = db.prepare(
    `INSERT INTO ${table('monthly')} (ENTRY,KBCURRENCY,DTNEND,DTMSEQ,VLRATEM,VLRATEB,VLRATES) VALUES (?,?,?,?,?,?,?)`,
  );
  month.run(1, 'EUR', 2028, 1, '0', '1.75', '3.125');
  const duty = db.prepare(
    `INSERT INTO ${table('tax')} (ENTRY,DTSTART,KBKAZEI,VLTAXRATE) VALUES (?,?,?,?)`,
  );
  duty.run(1, '2028-04-01', 'A', '0.08');
  duty.run(2, '2028-04-01', 'B', '0.04');
  db.prepare(
    `INSERT INTO ${table('codes')} (ENTRY,IDUSERKUBUN,KBUSERKUBUN,TXUSERKUBUN,SQLIST) VALUES (?,?,?,?,?)`,
  ).run(1, 'STATUS', 'A', '  Alpha  ', 1);
  bindSession(db, newRuntimeSession(db, model.document, 1), model.document);
  const api = sessionApi(db, model.document);
  const call = (name: string, ...args: unknown[]) => api[name]!(...args);
  return { db, model, table, call, year, month, store, id };
}

test('rate and tax category comparisons distinguish VARCHAR spaces and CHAR padding', () => {
  const { db, model, table, call } = setup('TypedControlKeys');
  try {
    const annual = model.annual.fields.find((field) => field.id === 'KBCURRENCY')!;
    const monthly = model.monthly.fields.find((field) => field.id === 'KBCURRENCY')!;
    const category = model.tax.fields.find((field) => field.id === 'KBKAZEI')!;
    annual.type = monthly.type = category.type = 'VARCHAR';
    db.exec(
      `UPDATE ${table('annual')} SET KBCURRENCY='EUR '; UPDATE ${table('monthly')} SET KBCURRENCY='EUR '; UPDATE ${table('tax')} SET KBKAZEI='A ' WHERE ENTRY=1`,
    );
    expect(() => call('getAnnualExchangeRate', 'EUR', 2028, 'TTB')).toThrow('見つかりません');
    expect(() => call('getMonthlyExchangeRate', 'EUR', 2028, 1, 'TTB')).toThrow('見つかりません');
    expect(call('getAnnualExchangeRate', 'EUR ', 2028, 'TTB')).toBe(1.5);
    expect(call('getMonthlyExchangeRate', 'EUR ', 2028, 1, 'TTB')).toBe(1.75);
    expect(call('getTaxAmount', '2028-04-01', 999, 'A')).toBe(0);
    expect(call('getTaxAmount', '2028-04-01', 999, 'A ')).toBe(79);
    annual.type = monthly.type = category.type = 'CHAR';
    expect(call('getAnnualExchangeRate', 'EUR', 2028, 'TTB')).toBe(1.5);
    expect(call('getMonthlyExchangeRate', 'EUR', 2028, 1, 'TTB')).toBe(1.75);
    expect(call('getTaxAmount', '2028-04-01', 999, 'A')).toBe(79);
    expect(() => call('getAnnualExchangeRate', 'EUR\t', 2028, 'TTB')).toThrow('見つかりません');
  } finally {
    db.close();
  }
});

test('annual and monthly overloads use configured tables, float rates, fiscal sequence and annual fallback', () => {
  for (const prefix of ['First', 'Second']) {
    const { db, call, month } = setup(prefix);
    try {
      expect(call('getAnnualExchangeRate', 'JPY', 2028, 'TTB')).toBe(1);
      expect(call('getMonthlyExchangeRate', 'JPY', '2028-03-26', 'TTS')).toBe(1);
      expect(call('getAnnualExchangeRate', 'EUR', 2028, 'other')).toBe(Math.fround(1.125));
      expect(call('getAnnualExchangeRate', 'EUR', 2028, 'TTB')).toBe(1.5);
      expect(call('getAnnualExchangeRate', 'EUR', 2028, 'TTS')).toBe(2.25);
      expect(call('getMonthlyExchangeRate', 'EUR', 2028, 1, 'TTB')).toBe(1.75);
      expect(call('getMonthlyExchangeRate', 'EUR', '2028/03/26', 'TTS')).toBe(3.125);
      expect(call('getMonthlyExchangeRate', 'EUR', '20280326', 'other')).toBe(1.125);
      expect(call('getMonthlyExchangeRate', 'EUR', 2028, 2, 'TTB')).toBe(1.5);
      expect(() => call('getMonthlyExchangeRate', 'EUR', '2028-03-25', 'TTB')).toThrow(
        '見つかりません',
      );
      expect(() => call('getAnnualExchangeRate', 'USD', 2028, 'TTB')).toThrow('見つかりません');
      expect(() => call('getMonthlyExchangeRate', 'EUR', 2028, 0, 'TTB')).toThrow('月度');
      expect(() => call('getMonthlyExchangeRate', 'USD', 2028, 3, 'TTB')).toThrow('見つかりません');
      expect(() => call('getAnnualExchangeRate', 'EUR', '2028', 'TTB')).toThrow('年度');
      expect(() => call('getMonthlyExchangeRate', 'EUR', 'bad', 'TTB')).toThrow('日付');
      expect(() => call('getAnnualExchangeRate', '', 2028, 'TTB')).toThrow('通貨');
      month.run(2, 'EUR', 2028, 2, '0.123456789', '0', '2');
      expect(call('getMonthlyExchangeRate', 'EUR', 2028, 2, 'middle')).toBe(
        Math.fround(0.123456789),
      );
    } finally {
      db.close();
    }
  }
});

test('misconfigured, malformed and duplicate rate tables never silently return invented rates', () => {
  const { db, model, table, call, month, year } = setup('Errors');
  try {
    const bad = {
      ...model.document,
      attributes: { ...model.document.attributes, ExchangeRateAnnualTable: '' },
    };
    expect(() => sessionApi(db, bad).getAnnualExchangeRate!('EUR', 2028, 'TTB')).toThrow(
      'ExchangeRateAnnualTable',
    );
    const wrong = {
      ...model.document,
      attributes: {
        ...model.document.attributes,
        ExchangeRateMonthlyTable: model.tax.id,
      },
    };
    expect(() => sessionApi(db, wrong).getMonthlyExchangeRate!('EUR', 2028, 1, 'TTB')).toThrow(
      'ExchangeRateMonthlyTable',
    );
    expect(() =>
      sessionApi(db, {
        ...model.document,
        attributes: {
          ...model.document.attributes,
          ExchangeRateMonthlyTable: '',
        },
      }).getMonthlyExchangeRate!('EUR', 2028, 1, 'TTB'),
    ).toThrow('ExchangeRateMonthlyTable');
    db.exec(`UPDATE ${table('monthly')} SET VLRATEB='oops'`);
    expect(() => call('getMonthlyExchangeRate', 'EUR', 2028, 1, 'TTB')).toThrow('数値');
    db.exec(`UPDATE ${table('monthly')} SET VLRATEB='0'`);
    expect(call('getMonthlyExchangeRate', 'EUR', 2028, 1, 'TTB')).toBe(1.5);
    db.exec(`UPDATE ${table('annual')} SET VLRATEB='invalid'`);
    expect(() => call('getMonthlyExchangeRate', 'EUR', 2028, 1, 'TTB')).toThrow('数値');
    db.exec(`UPDATE ${table('annual')} SET VLRATEB='1.5'`);
    year.run(2, 'EUR', 2029, '1', '1', '1');
    db.exec(`UPDATE ${table('annual')} SET DTNEND=2028 WHERE DTNEND=2029`);
    expect(() => call('getAnnualExchangeRate', 'EUR', 2028, 'TTB')).toThrow('重複');
    month.run(2, 'EUR', 2028, 2, '1', '1', '1');
    db.exec(`UPDATE ${table('monthly')} SET DTMSEQ=1 WHERE DTMSEQ=2`);
    expect(() => call('getMonthlyExchangeRate', 'EUR', 2028, 1, 'TTS')).toThrow('重複');
  } finally {
    db.close();
  }
});

test('tax dates and category, classification live values and guest bridge cover overloads and failures', () => {
  const { db, model, table, call } = setup('Guest');
  try {
    expect(call('getTaxAmount', '2028/04/01', 999, 'A')).toBe(79);
    expect(call('getTaxAmount', '20280401', -999, 'A')).toBe(-79);
    expect(call('getTaxAmount', '2028-04-01', 0, 'A')).toBe(0);
    expect(call('getTaxAmount', '2028-03-31', 100, 'A')).toBe(0);
    expect(call('getTaxAmount', null, 100)).toBe(0);
    expect(call('getTaxAmount', '', 100)).toBe(0);
    expect(() => call('getTaxAmount', '2028-04-01', 100)).toThrow('課税区分');
    expect(() => call('getTaxAmount', '2028-02-30', 100)).toThrow('存在しない');
    expect(() => call('getTaxAmount', '2028X04X01', 100)).toThrow('形式');
    expect(() => call('getTaxAmount', '2028-04-01', 2147483648, 'A')).toThrow('32ビット');
    expect(call('getTaxAmount', '2028-04-01', 100, 'B')).toBe(4);
    db.exec(
      `INSERT INTO ${table('tax')} (ENTRY,DTSTART,KBKAZEI,VLTAXRATE) VALUES (3,'2028-04-01','A','0.1')`,
    );
    expect(() => call('getTaxAmount', '2028-04-01', 100, 'A')).toThrow('複数');
    db.exec(`DELETE FROM ${table('tax')} WHERE ENTRY=3`);
    db.exec(`UPDATE ${table('tax')} SET VLTAXRATE='broken' WHERE ENTRY=1`);
    expect(() => call('getTaxAmount', '2028-04-01', 100, 'A')).toThrow('数値');
    db.exec(`UPDATE ${table('tax')} SET VLTAXRATE='-0.1' WHERE ENTRY=1`);
    expect(call('getTaxAmount', '2028-04-01', 1, 'A')).toBe(-1);
    expect(call('getTaxAmount', '2028-04-01', -1, 'A')).toBe(1);
    db.exec(`UPDATE ${table('tax')} SET VLTAXRATE='0.08' WHERE ENTRY=1`);
    db.exec(`UPDATE ${table('tax')} SET DTSTART='2028-99-01' WHERE ENTRY=2`);
    expect(() => call('getTaxAmount', '2028-04-01', 100)).toThrow('存在しない');
    db.exec(`UPDATE ${table('tax')} SET DTSTART='2028-04-01' WHERE ENTRY=2`);
    expect(call('getUserVariantDescription', 'STATUS', 'A')).toBe('Alpha');
    expect(call('getUserVariantDescription', 'STATUS', 'X')).toBe('');
    expect(call('getUserVariantDescription', null, 'A')).toBe('');
    expect(call('getUserVariantDescription', 'STATUS', null)).toBe('');
    expect(userVariantChoices(db, model.document, 'EMPTY')).toEqual([]);
    const field = {
      ...model.codes.fields[1]!,
      attributes: { TypeOptions: 'KUBUN(EMPTY)' },
    };
    expect(() => fieldChoices(db, model.document, field)).toThrow('登録');
    db.exec(`UPDATE ${table('codes')} SET TXUSERKUBUN=' New '`);
    expect(call('getUserVariantDescription', 'STATUS', 'A')).toBe('New');
    expect(() =>
      sessionApi(db, { ...model.document, attributes: {} }).getUserVariantDescription!(
        'STATUS',
        'A',
      ),
    ).toThrow('UserVariantsTable');
    expect(() => userVariantChoices(db, { ...model.document, attributes: {} }, 'EMPTY')).toThrow(
      'UserVariantsTable',
    );
    expect(() =>
      sessionApi(db, {
        ...model.document,
        attributes: {
          ...model.document.attributes,
          UserVariantsTable: model.tax.id,
        },
      }).getUserVariantDescription!('STATUS', 'A'),
    ).toThrow('UserVariantsTable');
    db.exec(`UPDATE ${table('codes')} SET TXUSERKUBUN='New'`);
    db.exec(
      `INSERT INTO ${table('codes')} (ENTRY,IDUSERKUBUN,KBUSERKUBUN,TXUSERKUBUN,SQLIST) VALUES (2,'STATUS','A','duplicate',2)`,
    );
    expect(() => call('getUserVariantDescription', 'STATUS', 'A')).toThrow('重複');
    db.exec(`DELETE FROM ${table('codes')} WHERE SQLIST=2`);
    model.document.scripts = [
      {
        id: 'rates',
        name: '',
        event: 'LoginScript',
        phase: '',
        attributes: {},
        text: `
      session.setAttribute('Annual', session.getAnnualExchangeRate('EUR', 2028, 'TTS'));
      session.setAttribute('Monthly', session.getMonthlyExchangeRate('EUR', '2028-03-26', 'TTB'));
      session.setAttribute('Fallback', session.getMonthlyExchangeRate('EUR', 2028, 1, 'other'));
      session.setAttribute('Tax', session.getTaxAmount('2028-04-01', -999, 'A'));
      session.setAttribute('Code', session.getUserVariantDescription('STATUS', 'A'));
    `,
      },
    ];
    evaluateLoginScript(db, model.document);
    expect(call('getAttribute', 'Annual')).toBe('2.25');
    expect(call('getAttribute', 'Monthly')).toBe('1.75');
    expect(call('getAttribute', 'Fallback')).toBe('1.125');
    expect(call('getAttribute', 'Tax')).toBe('-79');
    expect(call('getAttribute', 'Code')).toBe('New');
    model.document.scripts[0]!.text = `session.getMonthlyExchangeRate('EUR', 2028, 13, 'TTB');`;
    expect(() => evaluateLoginScript(db, model.document)).toThrow('月度');
  } finally {
    db.close();
  }
});
