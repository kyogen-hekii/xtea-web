import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newField } from '@xtea/model';
import reference from '../../../docs/inventory/driver-session-scalars-1113a-reference.json';
import { o09SessionScalar } from '../../../tests/fixtures/o09-session-scalars';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';
import { bindSession, newRuntimeSession, sessionApi } from './application-session';
import { RuleExecution } from './application-rule-execution';
import { ScriptExecution } from './application-execution';

const resources: { store: ProjectStore; db: ReturnType<typeof openDatabase> }[] = [];
afterEach(async () => {
  for (const { store, db } of resources.splice(0)) {
    if (db.isOpen) db.close();
    await store.closeExecutions();
    rmSync(store.root, { recursive: true, force: true });
  }
});
function setup(
  imported: boolean,
  credential = false,
  generated = false,
  storedText?: 'CHAR' | 'VARCHAR',
) {
  const model = o09SessionScalar(
    imported,
    reference.binary.scalarApiCases.find((c) => c.case === 'annual-buy')!,
  );
  const rate = model.document.tables.find(
    (t) => t.id === model.document.attributes.ExchangeRateAnnualTable,
  )!;
  if (storedText) {
    // Reader compatibility only: explicitly text-backed native/control inputs,
    // not relaxed NUMERIC/DATE write admission.
    for (const table of model.document.tables)
      for (const field of table.fields)
        if (['DTSTART', 'VLTAXRATE', 'VLRATEM', 'VLRATEB', 'VLRATES', 'DTOFF'].includes(field.id)) {
          field.type = storedText;
          field.size = 64;
          field.scale = 0;
        }
    model.document.attributes.CalendarTable = model.document.tables.find((t) =>
      t.fields.some((f) => f.id === 'DTOFF'),
    )!.id;
  }
  if (credential) {
    rate.fields.push(
      { ...newField('DTMSEQ', 'Period'), type: 'INTEGER' },
      { ...newField('TXPASSWORD', 'Credential'), size: 64 },
    );
    model.document.attributes.UserTable = rate.id;
    model.document.attributes.ExchangeRateMonthlyTable = rate.id;
  }
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'fix-review2-'))),
    id = store.create({ name: 'Shared reader regressions' }).id;
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  resources.push({ store, db });
  const table = (logical: string) => q(physicalTable(db, model.document.id, logical));
  for (const entry of model.seeds)
    for (const row of entry.rows) {
      const keys = Object.keys(row);
      db.prepare(
        'INSERT INTO ' +
          table(entry.table) +
          '(' +
          keys.map(q).join(',') +
          ') VALUES(' +
          keys.map(() => '?').join(',') +
          ')',
      ).run(...keys.map((k) => row[k]!));
    }
  if (credential) {
    db.prepare('UPDATE ' + table(rate.id) + ' SET DTMSEQ=1,TXPASSWORD=?').run('private-credential');
    if (generated) {
      db.exec(
        'ALTER TABLE ' +
          table(rate.id) +
          ' DROP COLUMN VLRATES;ALTER TABLE ' +
          table(rate.id) +
          ' ADD COLUMN VLRATES TEXT GENERATED ALWAYS AS (length(TXPASSWORD)) VIRTUAL',
      );
    }
  }
  const session = newRuntimeSession(db, model.document, 1);
  if (credential) session.principalRole = 'runtime';
  bindSession(db, session, model.document);
  const sync = (text: string) => {
    const rules = new RuleExecution(db, model.document, model.root.id);
    try {
      rules.run(
        [{ id: 'checks', name: 'checks', event: '', phase: '', attributes: {}, text }],
        'checks',
      );
      return structuredClone(rules.returnMap());
    } finally {
      rules.close();
    }
  };
  const run = async (text: string) => {
    model.root.scripts[0]!.text = text;
    const execution = new ScriptExecution(
      db,
      model.document,
      session,
      model.root.id,
      {},
      () => {},
      () => {},
    );
    const state = await execution.start();
    expect(execution.disposalFailure).toBeUndefined();
    return state;
  };
  const asyncRun = async (text: string) => {
    const state = await run(text);
    expect(state.status, state.error).toBe('completed');
    return state.result!;
  };
  return {
    ...model,
    store,
    id,
    db,
    rate,
    table,
    sync,
    run,
    asyncRun,
    api: sessionApi(db, model.document),
    reload: () => {
      Object.assign(session, newRuntimeSession(db, model.document, 1));
      bindSession(db, session, model.document);
      return sessionApi(db, model.document);
    },
  };
}
for (const entry of ['direct', 'instance', 'session'] as const)
  for (const kind of ['denial', 'caught', 'same text'] as const)
    test(`RV28 ordinary-script protected Evaluator read ${entry}/${kind} preserves exception identity`, async () => {
      const h = setup(false, true);
      const body = `
        var evaluator=instance.createTableEvaluator('${h.rate.id}');
        try {evaluator.evalScript('protected',${JSON.stringify(`${h.rate.id}_TXPASSWORD.value;`)});}
        catch(error) {
          if (!/TXPASSWORD.*prohibited/.test(error.message)) throw error;
          ${kind === 'denial' ? 'throw error;' : kind === 'same text' ? 'throw Error(error.message);' : "instance.returnMap.put('CAUGHT',true);"}
        }
      `;
      const child = {
        ...h.root,
        id: h.root.id + '_Protected',
        scripts: [{ ...h.root.scripts[0]!, text: body }],
      };
      if (entry !== 'direct') h.document.functions.push(child);
      const state = await h.run(
        entry === 'direct'
          ? body
          : `
        try {
          ${entry === 'instance' ? `instance.callFunction('${child.id}');var r=instance.returnMap;` : `var r=session.executeFunction('${child.id}',null);`}
          instance.returnMap.put('CHILD_CODE',r.get('RETURN_CODE'));
          instance.returnMap.put('CAUGHT',r.get('CAUGHT'));
        } catch(error) {try {instance.commit();} catch (_) {}}
      `,
      );
      if (kind === 'denial') {
        expect(state).toMatchObject({
          status: 'failed',
          commits: 0,
          error: expect.stringMatching(/TXPASSWORD.*prohibited/),
        });
        expect(state.result).toBeUndefined();
      } else {
        expect(state.status, state.error).toBe('completed');
        if (kind === 'caught') expect(state.result?.CAUGHT).toBe(true);
        else
          expect(entry === 'direct' ? state.result?.RETURN_CODE : state.result?.CHILD_CODE).toBe(
            '99',
          );
      }
    });

const projections: [string | undefined, string][] = [
  ['+2028-02-29', '2028/02/29'],
  ['+2028/+02/+1', '2028/02/01'],
  ['2028-+02-+1', '2028/02/01'],
  ['２０２８-０２-２９', '2028/02/29'],
  ['+２０２８/０２/２９', '2028/02/29'],
  ['2028/02/00', '2028/01/31'],
  ['2028/00/01', '2027/12/01'],
  ['2027-02-29', '2027/03/01'],
  ['20280229', '2028/02/29'],
  ['9999-13-01', '10000/01/01'],
  ['2147483648-01-01', ''],
  ['2147483648/01/01', ''],
  ['2028-2147483648-01', ''],
  ['2028/2147483648/01', ''],
  ['2028-02/29', ''],
  ['2028/02-29', ''],
  ['2028/02/29 -03:00', ''],
  ['2028-02-xx', ''],
  ['2028-0x2-29', ''],
  [' 2028-02-29', ''],
  ['2028-02', ''],
  ['2028-02-00', ''],
  ['0000-01-01', ''],
  [undefined, ''],
];
const literal = (input: unknown) => (input === undefined ? 'undefined' : JSON.stringify(input));
const dateScript = `var dates=[${projections.map(([input]) => literal(input)).join(',')}];instance.returnMap.put('DATES',dates.map(value=>session.formatDate(value,'jp10')));var refused=[];for(var value of [null,'2028-02-2','2028/02/2']){var threw=false;try{session.formatDate(value,'jp10');}catch(e){threw=true;}refused.push(threw);}instance.returnMap.put('REFUSED',refused);`;
for (const imported of [false, true]) {
  for (const storedText of ['CHAR', 'VARCHAR'] as const)
    for (const whitespace of ['padding', 'ascii', 'unicode'] as const)
      for (const adapter of ['direct', 'sync', 'async'] as const)
        test(`RV-FIX-1113b-1111A-07 DB String.trim ${storedText}/${whitespace} ${adapter} imported=${imported}`, async () => {
          const h = setup(imported, false, false, storedText),
            edge =
              whitespace === 'padding'
                ? '  '
                : whitespace === 'ascii'
                  ? '\u0000\t\n\v\f\r\u001f '
                  : '\u00a0';
          const tax = h.document.tables.find((t) => t.id === h.document.attributes.TaxTable)!;
          h.db
            .prepare('UPDATE ' + h.table(tax.id) + ' SET DTSTART=?,VLTAXRATE=? WHERE ENTRY=1')
            .run(edge + '2028-04-01' + edge, edge + '0.08' + edge);
          h.db
            .prepare('UPDATE ' + h.table(tax.id) + ' SET DTSTART=? WHERE ENTRY=2')
            .run(edge + '2147483648' + edge);
          for (const attr of ['ExchangeRateAnnualTable', 'ExchangeRateMonthlyTable']) {
            const annual = attr === 'ExchangeRateAnnualTable',
              t = h.document.tables.find((t) => t.id === h.document.attributes[attr])!;
            h.db
              .prepare('UPDATE ' + h.table(t.id) + ' SET VLRATEM=?,VLRATEB=?,VLRATES=?')
              .run(
                edge + (annual ? '1.125' : '0') + edge,
                edge + (annual ? '1.5' : '1.75') + edge,
                edge + (annual ? '2.25' : '3.125') + edge,
              );
          }
          const variants = h.document.tables.find(
            (t) => t.id === h.document.attributes.VariantsTable,
          )!;
          h.db
            .prepare(
              'UPDATE ' +
                h.table(variants.id) +
                " SET TXTYPE=?,TXVALUE=? WHERE IDVARIANT='FIRST_MONTH'",
            )
            .run(edge + 'NUMBER' + edge, edge + '4' + edge);
          h.db
            .prepare(
              'UPDATE ' + h.table(variants.id) + " SET TXVALUE=? WHERE IDVARIANT='SYSTEM_CURRENCY'",
            )
            .run(edge + 'JPY' + edge);
          const codes = h.document.tables.find(
            (t) => t.id === h.document.attributes.UserVariantsTable,
          )!;
          h.db
            .prepare('UPDATE ' + h.table(codes.id) + ' SET TXUSERKUBUN=?')
            .run(edge + 'Alpha' + edge);
          h.db
            .prepare(
              'INSERT INTO ' +
                h.table(h.document.attributes.CalendarTable!) +
                '(KBCALENDAR,DTOFF) VALUES(?,?)',
            )
            .run(edge + '00' + edge, edge + '2028-04-02' + edge);
          const api = h.reload(),
            normal = whitespace !== 'unicode';
          const expected = [
            normal ? 8 : 0,
            0,
            normal ? 1.5 : 0,
            normal ? 1.75 : 0,
            normal ? 4 : 'ERROR',
            normal ? 4 : 'ERROR',
            normal ? 'JPY' : edge + 'JPY' + edge,
            normal ? 1 : 0,
            normal,
            false,
            false,
            normal ? '2028-04-03' : '2028-04-02',
            normal ? 'Alpha' : edge + 'Alpha' + edge,
          ];
          const inputs = [' 2028-04-01', '2028-04-01 ', '\t2028-04-01\n', '2147483648'];
          if (adapter === 'direct') {
            const caught = (call: () => unknown) => {
              try {
                return call();
              } catch {
                return 'ERROR';
              }
            };
            expect([
              api.getTaxAmount!('2028-04-01', 100, 'A'),
              api.getTaxAmount!('2028-04-01', 100),
              api.getAnnualExchangeRate!('EUR', 2028, 'TTB'),
              api.getMonthlyExchangeRate!('EUR', 2028, 1, 'TTB'),
              caught(() => api.getSystemVariantInteger!('FIRST_MONTH')),
              caught(() => api.getSystemVariantFloat!('FIRST_MONTH')),
              api.getSystemVariantString!('SYSTEM_CURRENCY'),
              api.getAnnualExchangeRate!('JPY', 2028, 'TTB'),
              api.isOffDate!('2028-04-02', '00'),
              api.isOffDate!('2028-04-02 ', '00'),
              api.isOffDate!('2028-04-02', ' 00 '),
              api.getOffsetDate!('2028-04-01', 1, 1, '00'),
              api.getUserVariantDescription!('STATUS', 'A'),
            ]).toEqual(expected);
            for (const input of inputs)
              expect(() => api.getTaxAmount!(input, 100, 'A')).toThrow('日付');
          } else {
            const script = `function caught(call){try{return call();}catch(e){return 'ERROR';}}instance.returnMap.put('VALUES',[session.getTaxAmount('2028-04-01',100,'A'),session.getTaxAmount('2028-04-01',100),session.getAnnualExchangeRate('EUR',2028,'TTB'),session.getMonthlyExchangeRate('EUR',2028,1,'TTB'),caught(()=>session.getSystemVariantInteger('FIRST_MONTH')),caught(()=>session.getSystemVariantFloat('FIRST_MONTH')),session.getSystemVariantString('SYSTEM_CURRENCY'),session.getAnnualExchangeRate('JPY',2028,'TTB'),session.isOffDate('2028-04-02','00'),session.isOffDate('2028-04-02 ','00'),session.isOffDate('2028-04-02',' 00 '),session.getOffsetDate('2028-04-01',1,1,'00'),session.getUserVariantDescription('STATUS','A')]);instance.returnMap.put('REJECTED',${JSON.stringify(inputs)}.map(input=>{try{session.getTaxAmount(input,100,'A');return false;}catch(e){return true;}}));`;
            expect(adapter === 'sync' ? h.sync(script) : await h.asyncRun(script)).toMatchObject({
              VALUES: expected,
              REJECTED: [true, true, true, true],
            });
          }
        });

  for (const generated of [false, true])
    for (const adapter of ['direct', 'sync', 'async'] as const)
      test(`RV-FIX-1113b-1111A-05 credential-safe rates generatedUnused=${generated} ${adapter} imported=${imported}`, async () => {
        const h = setup(imported, true, generated);
        const password = 'SELECT TXPASSWORD FROM ' + h.table(h.rate.id);
        expect(() => h.db.prepare(password).all()).toThrow(/prohibited/);
        if (adapter === 'direct') {
          expect(h.api.getAnnualExchangeRate!('EUR', 2028, 'TTB')).toBe(1.5);
          expect(h.api.getMonthlyExchangeRate!('EUR', 2028, 1, 'TTB')).toBe(1.5);
          expect(h.api.getAnnualExchangeRate!('EUR', 2028, 'other')).toBe(1.125);
          if (generated)
            expect(() => h.api.getAnnualExchangeRate!('EUR', 2028, 'TTS')).toThrow(/prohibited/);
          else expect(h.api.getAnnualExchangeRate!('EUR', 2028, 'TTS')).toBe(2.25);
          expect(() => h.db.prepare(password).all()).toThrow(/prohibited/);
        } else {
          const script = `instance.returnMap.put('RATES',[session.getAnnualExchangeRate('EUR',2028,'TTB'),session.getMonthlyExchangeRate('EUR',2028,1,'TTB'),session.getAnnualExchangeRate('EUR',2028,'other')]);var denied=false;try{var query=instance.createTableOperator('SELECT TXPASSWORD FROM ${h.rate.id}');query.next();}catch(e){denied=/prohibited/.test(String(e));}instance.returnMap.put('SECRET_DENIED',denied);${generated ? "var selectedDenied=false;try{session.getMonthlyExchangeRate('EUR',2028,1,'TTS');}catch(e){selectedDenied=/prohibited/.test(String(e));}instance.returnMap.put('SELECTED_DENIED',selectedDenied);" : ''}`;
          const result = adapter === 'sync' ? h.sync(script) : await h.asyncRun(script);
          expect(result).toMatchObject({
            RATES: [1.5, 1.5, 1.125],
            SECRET_DENIED: true,
            ...(generated ? { SELECTED_DENIED: true } : {}),
          });
          expect(JSON.stringify(result)).not.toContain('private-credential');
        }
      });
  for (const adapter of ['direct', 'sync', 'async'] as const)
    test(`RV-FIX-1113b-1111A-06 signed/int-range native date parse ${adapter} imported=${imported}`, async () => {
      const h = setup(imported);
      if (adapter === 'direct') {
        for (const [input, expected] of projections)
          expect(h.api.formatDate!(input, 'jp10'), String(input)).toBe(expected);
        for (const input of [null, '2028-02-2', '2028/02/2'])
          expect(() => h.api.formatDate!(input, 'jp10')).toThrow('日付');
      } else
        expect(
          adapter === 'sync' ? h.sync(dateScript) : await h.asyncRun(dateScript),
        ).toMatchObject({
          DATES: projections.map(([, value]) => value),
          REFUSED: [true, true, true],
        });
    });
  for (const adapter of ['direct', 'sync', 'async'] as const)
    test(`RV-FIX-1113b-1111A-06 audit tax int parsing ${adapter} imported=${imported}`, async () => {
      const h = setup(imported),
        tax = h.document.tables.find((t) => t.id === h.document.attributes.TaxTable)!;
      // SQL-ordered first row is a numeric spelling beyond Java int range.
      // Native catches its parse error, rather than skipping to a later valid row.
      h.db.exec('UPDATE ' + h.table(tax.id) + " SET DTSTART='2147483648' WHERE ENTRY=2");
      if (adapter === 'direct') {
        expect(h.api.getTaxAmount!('+2028-04-01', 100, 'A')).toBe(8);
        expect(h.api.getTaxAmount!('2028-04-01', 100)).toBe(0);
        expect(() => h.api.getTaxAmount!('2147483648', 100, 'A')).toThrow('日付');
      } else {
        const script = `instance.returnMap.put('TAX',[session.getTaxAmount('+2028-04-01',100,'A'),session.getTaxAmount('2028-04-01',100)]);var overflow=false;try{session.getTaxAmount('2147483648',100,'A');}catch(e){overflow=true;}instance.returnMap.put('OVERFLOW',overflow);`;
        expect(adapter === 'sync' ? h.sync(script) : await h.asyncRun(script)).toMatchObject({
          TAX: [8, 0],
          OVERFLOW: true,
        });
      }
    });
}
