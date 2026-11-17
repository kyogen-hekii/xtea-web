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

// Distinct IDs and surrogate primary keys allow duplicate source control values.
function fixture() {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-rates-review-')));
  const id = store.create({ name: '境界値' }).id;
  const model = sessionRatesFixture('AnotherApp');
  model.codes.fields.find((field) => field.id === 'TXUSERKUBUN')!.nullable = true;
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  const table = (name: 'variants' | 'tax' | 'codes' | 'annual' | 'monthly') =>
    quote(physicalTable(db, model.document.id, model[name].id));
  db.exec(`INSERT INTO ${table('variants')} (ENTRY,IDVARIANT,TXTYPE,TXVALUE) VALUES
    (1,'SYSTEM_CURRENCY','STRING','JPY'),(2,'FIRST_MONTH','NUMBER','4'),(3,'LAST_DAY','NUMBER','25')`);
  db.exec(`INSERT INTO ${table('tax')} (ENTRY,DTSTART,KBKAZEI,VLTAXRATE) VALUES
    (1,'2028-04-01','A','0.08'),(2,'2028-04-01','B','0.04')`);
  db.exec(`INSERT INTO ${table('annual')} (ENTRY,KBCURRENCY,DTNEND,VLRATEM,VLRATEB,VLRATES) VALUES
    (1,'EUR',2028,'1.125','1.5','2.25')`);
  db.exec(`INSERT INTO ${table('monthly')} (ENTRY,KBCURRENCY,DTNEND,DTMSEQ,VLRATEM,VLRATEB,VLRATES) VALUES
    (1,'EUR',2028,1,'0','1.75','3.125')`);
  db.exec(`INSERT INTO ${table('codes')} (ENTRY,IDUSERKUBUN,KBUSERKUBUN,TXUSERKUBUN,SQLIST) VALUES
    (1,'STATUS','A',' Description ',1)`);
  bindSession(db, newRuntimeSession(db, model.document, 1), model.document);
  const call = (method: string, ...args: unknown[]) =>
    sessionApi(db, model.document)[method]!(...args);
  const guest = (expression: string) => {
    model.document.scripts = [
      {
        id: 'probe',
        name: '',
        event: 'LoginScript',
        phase: '',
        attributes: {},
        text: `session.setAttribute('Probe', ${expression});`,
      },
    ];
    evaluateLoginScript(db, model.document);
    return call('getAttribute', 'Probe');
  };
  const both = (method: string, args: unknown[], expected: number | string) => {
    expect(call(method, ...args)).toBe(expected);
    expect(guest(`session.${method}(${args.map((arg) => JSON.stringify(arg)).join(',')})`)).toBe(
      String(expected),
    );
  };
  const bothFail = (method: string, args: unknown[], message: string) => {
    expect(() => call(method, ...args)).toThrow(message);
    expect(() =>
      guest(`session.${method}(${args.map((arg) => JSON.stringify(arg)).join(',')})`),
    ).toThrow(message);
  };
  return { db, model, table, call, guest, both, bothFail };
}

test('tax control parse failures return zero without changing shared date inputs (direct + guest)', () => {
  const { db, table, both } = fixture();
  try {
    for (const [start, expected] of [
      ['20280401', 8],
      ['2028-04-01', 8],
    ] as const) {
      db.prepare(`UPDATE ${table('tax')} SET DTSTART=? WHERE ENTRY=1`).run(start);
      both('getTaxAmount', ['2028/04/01', 100, 'A'], expected);
    }
    for (const malformed of ['2028X04X01', '2028/04/01', '2028-04-01junk']) {
      db.prepare(`UPDATE ${table('tax')} SET DTSTART=? WHERE ENTRY=1`).run(malformed);
      both('getTaxAmount', ['2028-04-01', 100, 'A'], 0);
    }
    db.prepare(`UPDATE ${table('tax')} SET DTSTART=? WHERE ENTRY=1`).run('2028-02-30');
    both('getTaxAmount', ['2028-04-01', 100, 'A'], 8);
  } finally {
    db.close();
  }
});

test('both tax overloads preserve Java float/int rounding and saturation; absent/duplicate/error cases run in QuickJS too', () => {
  const { db, model, table, both, bothFail } = fixture();
  try {
    const configuredTax = model.document.attributes.TaxTable!;
    model.document.attributes.TaxTable = '';
    both('getTaxAmount', ['2028-04-01', 100, 'A'], 0);
    model.document.attributes.TaxTable = configuredTax;
    for (const [date, amount, category, expected] of [
      ['2028-04-01', 999, 'A', 79],
      ['20280401', -999, 'A', -79],
      ['2028/04/01', 0, 'A', 0],
      ['2028-03-31', 999, 'A', 0],
      ['', 999, 'A', 0],
      [null, 999, 'A', 0],
      ['2028-04-01', 100, 'B', 4],
      ['2028-04-01', 100, 'C', 0],
    ] as const)
      both('getTaxAmount', [date, amount, category], expected);
    bothFail('getTaxAmount', ['2028-04-01', 999], '課税区分');
    db.exec(`DELETE FROM ${table('tax')} WHERE ENTRY=2`);
    both('getTaxAmount', ['2028-04-01', 999], 79);
    both('getTaxAmount', ['', 100], 0);
    both('getTaxAmount', [null, 100], 0);
    both('getTaxAmount', ['2028-03-31', 100], 0);
    db.exec(`UPDATE ${table('tax')} SET VLTAXRATE='1'`);
    both('getTaxAmount', ['2028-04-01', 16777217], 16777216);
    both('getTaxAmount', ['2028-04-01', -16777217], -16777216);
    db.exec(`UPDATE ${table('tax')} SET VLTAXRATE='3'`);
    both('getTaxAmount', ['2028-04-01', 1000000000], 2147483647);
    both('getTaxAmount', ['2028-04-01', -1000000000], -2147483648);
    bothFail('getTaxAmount', ['2028-04-01', 2147483648], '32ビット');
    both('getTaxAmount', ['2028-02-30', 100], 0);
    db.exec(`UPDATE ${table('tax')} SET VLTAXRATE='broken'`);
    both('getTaxAmount', ['2028-04-01', 100], 0);
    db.exec(`UPDATE ${table('tax')} SET VLTAXRATE='0.08'`);
    db.exec(
      `INSERT INTO ${table('tax')} (ENTRY,DTSTART,KBKAZEI,VLTAXRATE) VALUES (3,'2028-04-01','A','0.1')`,
    );
    bothFail('getTaxAmount', ['2028-04-01', 100, 'A'], '複数');
    db.exec(`DELETE FROM ${table('tax')} WHERE ENTRY=3`);
  } finally {
    db.close();
  }
});

test('annual/monthly middle, buy, sell, fiscal date, local currency and both fallbacks work in guest and direct APIs', () => {
  const { db, table, both, bothFail } = fixture();
  try {
    for (const [method, args, expected] of [
      ['getAnnualExchangeRate', ['JPY', 2028, 'TTB'], 1],
      ['getAnnualExchangeRate', ['EUR', 2028, 'TTB'], 1.5],
      ['getAnnualExchangeRate', ['EUR', 2028, 'TTS'], 2.25],
      ['getAnnualExchangeRate', ['EUR', 2028, 'other'], 1.125],
      ['getMonthlyExchangeRate', ['EUR', 2028, 1, 'TTB'], 1.75],
      ['getMonthlyExchangeRate', ['EUR', '2028-03-26', 'TTS'], 3.125],
      ['getMonthlyExchangeRate', ['EUR', 2028, 1, 'other'], 1.125],
      ['getMonthlyExchangeRate', ['EUR', 2028, 2, 'TTB'], 1.5],
      ['getMonthlyExchangeRate', ['JPY', '2028-03-26', 'TTB'], 1],
    ] as [string, unknown[], number][])
      both(method, args, expected);
    db.exec(`UPDATE ${table('monthly')} SET VLRATEM='0.123456789'`);
    both('getMonthlyExchangeRate', ['EUR', 2028, 1, 'other'], Math.fround(0.123456789));
    both('getAnnualExchangeRate', ['USD', 2028, 'TTB'], 0);
    both('getMonthlyExchangeRate', ['USD', 2028, 1, 'TTB'], 0);
    bothFail('getMonthlyExchangeRate', ['EUR', 'bad', 'TTB'], '日付');
  } finally {
    db.close();
  }
});

test('malformed, nonfinite, duplicate and missing rate tables fail identically through guest and host', () => {
  const { db, model, table, both, bothFail } = fixture();
  try {
    const annual = model.document.attributes.ExchangeRateAnnualTable;
    model.document.attributes.ExchangeRateAnnualTable = '';
    both('getAnnualExchangeRate', ['EUR', 2028, 'TTB'], 0);
    model.document.attributes.ExchangeRateAnnualTable = annual!;
    const monthly = model.document.attributes.ExchangeRateMonthlyTable;
    model.document.attributes.ExchangeRateMonthlyTable = '';
    both('getMonthlyExchangeRate', ['EUR', 2028, 1, 'TTB'], 0);
    model.document.attributes.ExchangeRateMonthlyTable = monthly!;
    db.prepare(`UPDATE ${table('annual')} SET VLRATEB=?`).run('bogus');
    db.prepare(`UPDATE ${table('monthly')} SET VLRATEB=?`).run('bogus');
    both('getAnnualExchangeRate', ['EUR', 2028, 'TTB'], 1.125);
    both('getMonthlyExchangeRate', ['EUR', 2028, 1, 'TTB'], 0);
    for (const invalid of ['1e39', '-1e39']) {
      db.prepare(`UPDATE ${table('annual')} SET VLRATEB=?`).run(invalid);
      bothFail('getAnnualExchangeRate', ['EUR', 2028, 'TTB'], '数値');
      db.prepare(`UPDATE ${table('monthly')} SET VLRATEB=?`).run(invalid);
      bothFail('getMonthlyExchangeRate', ['EUR', 2028, 1, 'TTB'], '数値');
    }
    db.exec(`UPDATE ${table('annual')} SET VLRATEB='1.5'`);
    db.exec(`UPDATE ${table('monthly')} SET VLRATEB='0'`);
    both('getMonthlyExchangeRate', ['EUR', 2028, 1, 'TTB'], 1.5);
    db.exec(
      `INSERT INTO ${table('annual')} (ENTRY,KBCURRENCY,DTNEND,VLRATEM,VLRATEB,VLRATES) VALUES (2,'EUR',2028,'1','1','1')`,
    );
    bothFail('getAnnualExchangeRate', ['EUR', 2028, 'TTB'], '重複');
    db.exec(`DELETE FROM ${table('annual')} WHERE ENTRY=2`);
    db.exec(
      `INSERT INTO ${table('monthly')} (ENTRY,KBCURRENCY,DTNEND,DTMSEQ,VLRATEM,VLRATEB,VLRATES) VALUES (2,'EUR',2028,1,'1','1','1')`,
    );
    bothFail('getMonthlyExchangeRate', ['EUR', 2028, 1, 'TTB'], '重複');
    db.exec(`DELETE FROM ${table('monthly')} WHERE ENTRY=2`);
    both('getMonthlyExchangeRate', ['EUR', 2028, 13, 'TTB'], 1.5);
  } finally {
    db.close();
  }
});

test('classification empty/null inputs and descriptions, duplicates and configuration diagnostics have guest parity', () => {
  const { db, model, table, both, bothFail } = fixture();
  try {
    for (const [id, value, description] of [
      ['STATUS', 'A', 'Description'],
      ['STATUS', 'missing', ''],
      ['', 'A', ''],
      [null, 'A', ''],
      ['STATUS', '', ''],
      ['STATUS', null, ''],
    ] as const)
      both('getUserVariantDescription', [id, value], description);
    db.exec(`UPDATE ${table('codes')} SET TXUSERKUBUN=NULL`);
    bothFail('getUserVariantDescription', ['STATUS', 'A'], 'NULL');
    db.exec(`UPDATE ${table('codes')} SET TXUSERKUBUN='Description'`);
    db.exec(
      `INSERT INTO ${table('codes')} (ENTRY,IDUSERKUBUN,KBUSERKUBUN,TXUSERKUBUN,SQLIST) VALUES (2,'STATUS','A','duplicate',2)`,
    );
    bothFail('getUserVariantDescription', ['STATUS', 'A'], '重複');
    db.exec(`DELETE FROM ${table('codes')} WHERE ENTRY=2`);
    const original = model.document.attributes.UserVariantsTable;
    model.document.attributes.UserVariantsTable = '';
    bothFail('getUserVariantDescription', ['STATUS', 'A'], 'UserVariantsTable');
    model.document.attributes.UserVariantsTable = model.tax.id;
    both('getUserVariantDescription', ['STATUS', 'A'], '');
    model.document.attributes.UserVariantsTable = original!;
    both('getUserVariantDescription', ['STATUS', 'A'], 'Description');
  } finally {
    db.close();
  }
});
