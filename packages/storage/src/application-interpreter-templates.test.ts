import { expect, test, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { QuickJSHandle } from 'quickjs-emscripten';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import {
  type ApplicationDefinition,
  type ModelFunction,
  newField,
  type RecordValues,
} from '@xtea/model';
import {
  capacityDefinition,
  capacityRow,
  type CapacityListRules,
} from '../../../tools/capacity-workload';
import { ProjectStore } from './index';
import { openDatabase, transaction } from './sqlite';
import { bindSession, newRuntimeSession } from './application-session';
import { physicalTable, quoteIdentifier } from './application-store';
import { RuleExecution } from './application-rule-execution';
import { applicationList, applicationListAsync } from './application-runtime';
import { SCRIPT_STEP_BUDGET_MS } from './script-budget';

/** Execute the exact literal expression and full binding fallback, as before
 * templates. No product debug switch or relaxed observer assertion. */
function interpreted(rules: RuleExecution) {
  vi.spyOn(rules, 'bindListTemplate').mockReturnValue(false);
  vi.spyOn(rules, 'trustedExpression').mockImplementation((parts, ...inputs) => {
    const text = parts.reduce(
      (result, part, i) => result + part + (i < inputs.length ? JSON.stringify(inputs[i]) : ''),
      '',
    );
    const serialize = Reflect.get(rules, 'serialize') as (text: string) => QuickJSHandle;
    return serialize.call(rules, text);
  });
}
function setup(
  mode: CapacityListRules,
  type: ModelFunction['type'] = 'XF100',
  imported = false,
  fail: boolean | 'loop' = false,
) {
  let definition: ApplicationDefinition = capacityDefinition(true, mode);
  const document = definition.documents[0]!;
  const table = document.tables[0]!;
  document.scripts[0]!.text += `
    var stringifyCalls=0,parseCalls=0,colorGets=0,serialCalls=0,brs=0,ars=0,trace=[];
    var savedStringify=JSON.stringify,savedParse=JSON.parse;
    JSON.stringify=function(...args){stringifyCalls++;return savedStringify(...args);};
    JSON.parse=function(...args){parseCalls++;return savedParse(...args);};`;
  document.attributes.ScriptFunctions = document.scripts[0]!.text;
  table.scripts.unshift({
    id: 'before',
    name: 'Before row',
    event: 'BR',
    phase: '',
    attributes: {},
    text: `
    brs++;trace.push('BR'+brs);
    if(ITEMS_ID.value!==0 || ITEMS_TITLE.value!=='')throw Error('fetched row leaked into BR');
    if(ITEMS_TITLE.definition.marked)throw Error('row definitions were shared');
    ITEMS_TITLE.definition.marked=true;
    if(brs>1 && (held!==instance.getVariant('held') || held.value!==${JSON.stringify(capacityRow(0).TITLE + '#1')}))throw Error('held previous row changed');
    let color='black';Object.defineProperty(ITEMS_TITLE,'color',{configurable:true,get(){colorGets++;return color;},set(value){color=value;}});
    const native=ITEMS_TITLE.toJSON;ITEMS_TITLE.toJSON=function(){serialCalls++;return native.call(this);};`,
  });
  const row = table.scripts[1]!;
  row.text = `
    ars++;trace.push('AR'+ITEMS_ID.value+':'+colorGets+':'+serialCalls);
    if(ars!==brs || Number(ITEMS_ID.value)!==ars || ITEMS_TITLE.getColor()!=='black')throw Error('read/order/state changed');
    ${fail === 'loop' ? 'if(ars===3){for(;;){}}' : fail ? "if(ars===3)throw Error('middle-row veto');" : ''}
    ${row.text}
    ITEMS_TITLE.value=ITEMS_TITLE.value+'#'+ars;
    ITEMS_TITLE.setEnabled(ars%2===0);
    if(ars===1){globalThis.held=ITEMS_TITLE;instance.setVariant('held',held);}`;
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: 'Interpreter import',
      files: [
        {
          name: 'rules.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
        },
      ],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    );
  }
  const applied = definition.documents[0]!,
    appliedTable = applied.tables[0]!;
  const fn = applied.functions.find((fn) => fn.type === type)!;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-templates-')));
  const id = store.create({ name: 'Interpreter equivalence' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, applied.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  bindSession(db, newRuntimeSession(db, applied, 1), applied);
  const physical = quoteIdentifier(physicalTable(db, applied.id, appliedTable.id));
  transaction(db, () => {
    const insert = db.prepare(`INSERT INTO ${physical} (ID,TITLE,AMOUNT) VALUES (?,?,?)`);
    for (let i = 0; i < 7; i++) {
      const row = capacityRow(i);
      insert.run(BigInt(row.ID), row.TITLE, row.AMOUNT);
    }
  });
  const snapshot = () => ({
    rows: db.prepare(`SELECT * FROM ${physical} ORDER BY ID`).all(),
    history: db.prepare('SELECT * FROM xtea_app_history').all(),
    versions: db.prepare('SELECT * FROM xtea_app_versions').all(),
  });
  const rules = () => new RuleExecution(db, applied, fn.id);
  return { db, table: appliedTable, fn, rules, snapshot };
}
function observations(rules: RuleExecution) {
  rules.run(
    [
      {
        id: 'observe',
        name: '',
        event: '',
        phase: '',
        attributes: {},
        text: `
    instance.returnMap.put('OBS',{brs,ars,trace,colorGets,serialCalls,stringifyCalls,parseCalls,held:held.value,marked:held.definition.marked});`,
      },
    ],
    'observe',
  );
  return rules.returnMap().OBS;
}
for (const mode of ['scripted', 'filtered'] as const)
  for (const type of ['XF100', 'XF110'] as const)
    for (const imported of [false, true])
      test(`${mode}/${type}/${imported ? 'imported' : 'authored'} preserves every activation, serializer observer, field/definition identity and late snapshot`, () => {
        const f = setup(mode, type, imported),
          fast = f.rules(),
          old = f.rules();
        interpreted(old);
        const binding = vi.spyOn(fast, 'bindListTemplate');
        try {
          const before = f.snapshot();
          const actual = applicationList(f.db, f.fn.id, {}, fast, true);
          const expected = applicationList(f.db, f.fn.id, {}, old, true);
          expect(actual).toEqual(expected);
          expect(actual.records).toHaveLength(7);
          expect(binding.mock.results.some((result) => result.value === true)).toBe(true);
          for (const [i, row] of actual.records.entries()) {
            expect(fast.states(row.values, true)).toEqual(
              old.states(expected.records[i]!.values, true),
            );
            expect(fast.columnReplyValues(row.values)).toEqual(
              old.columnReplyValues(expected.records[i]!.values),
            );
          }
          expect(observations(fast)).toEqual(observations(old));
          expect((fast.returnMap().OBS as { parseCalls: number }).parseCalls).toBe(0);
          expect(f.snapshot()).toEqual(before);
          expect(
            (Reflect.get(fast, 'listBindingTemplates') as Map<unknown, unknown>).size,
          ).toBeLessThanOrEqual(2);
        } finally {
          fast.close();
          old.close();
          f.db.close();
        }
      });
for (const mode of ['scripted', 'filtered'] as const)
  for (const imported of [false, true])
    test(`${mode}/${imported ? 'imported' : 'authored'} middle-row rule error has the same message/effects and never reads or offers the tail`, () => {
      const f = setup(mode, 'XF100', imported, true),
        fast = f.rules(),
        old = f.rules();
      interpreted(old);
      try {
        const before = f.snapshot();
        const errors = [fast, old].map((rules) => {
          try {
            transaction(f.db, () => applicationList(f.db, f.fn.id, {}, rules, true));
            throw Error('expected veto');
          } catch (error) {
            return (error as Error).message;
          }
        });
        expect(errors[0]).toBe(errors[1]);
        expect(errors[0]).toContain('middle-row veto');
        expect(observations(fast)).toEqual(observations(old));
        expect(fast.returnMap().OBS).toMatchObject({ brs: 3, ars: 3 });
        expect(f.snapshot()).toEqual(before);
      } finally {
        fast.close();
        old.close();
        f.db.close();
      }
    });

test('async scalar interpreter uses the same templates without changing observers or late states', async () => {
  const f = setup('filtered'),
    fast = f.rules(),
    old = f.rules();
  interpreted(old);
  try {
    await fast.enableAsync(async () => {
      throw Error('unexpected dialog');
    });
    await old.enableAsync(async () => {
      throw Error('unexpected dialog');
    });
    expect(await applicationListAsync(f.db, f.fn.id, {}, fast, true)).toEqual(
      await applicationListAsync(f.db, f.fn.id, {}, old, true),
    );
    expect(observations(fast)).toEqual(observations(old));
  } finally {
    fast.close();
    old.close();
    f.db.close();
  }
});

for (const imported of [false, true])
  test(`${imported ? 'imported' : 'authored'}: each BR/AR step has its own budget and cached host turns never renew it`, () => {
    const f = setup('filtered', 'XF100', imported),
      fast = f.rules(),
      old = f.rules();
    interpreted(old);
    let now = Date.now(),
      checks = 0;
    const start = now;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      for (const rules of [fast, old]) {
        const run = rules.run;
        vi.spyOn(rules, 'run').mockImplementation((scripts, label) => {
          // Deterministic rule boundaries, not a performance sleep/measurement.
          now += 2 * SCRIPT_STEP_BUDGET_MS;
          run.call(rules, scripts, label);
          expect(Reflect.get(rules, 'deadline')).toBe(now + SCRIPT_STEP_BUDGET_MS);
        });
      }
      const expression = fast.trustedExpression;
      vi.spyOn(fast, 'trustedExpression').mockImplementation((parts, ...inputs) => {
        const deadline = Reflect.get(fast, 'deadline');
        const result = expression.call(fast, parts, ...inputs);
        expect(Reflect.get(fast, 'deadline')).toBe(deadline);
        checks++;
        return result;
      });
      const binding = fast.bindListTemplate;
      vi.spyOn(fast, 'bindListTemplate').mockImplementation((...args) => {
        const deadline = Reflect.get(fast, 'deadline');
        const result = binding.apply(fast, args);
        expect(Reflect.get(fast, 'deadline')).toBe(deadline);
        return result;
      });
      expect(applicationList(f.db, f.fn.id, {}, fast, true)).toEqual(
        applicationList(f.db, f.fn.id, {}, old, true),
      );
      expect(observations(fast)).toEqual(observations(old));
      expect(now - start).toBeGreaterThan(7 * SCRIPT_STEP_BUDGET_MS);
      expect(checks).toBeGreaterThan(0);
    } finally {
      clock.mockRestore();
      fast.close();
      old.close();
      f.db.close();
    }
  });

for (const imported of [false, true])
  test(`${imported ? 'imported' : 'authored'}: an unbounded middle-row AR is interrupted on both paths and cannot offer a partial list`, () => {
    const f = setup('scripted', 'XF100', imported, 'loop'),
      fast = f.rules(),
      old = f.rules();
    interpreted(old);
    try {
      const before = f.snapshot();
      for (const rules of [fast, old]) {
        expect(() => applicationList(f.db, f.fn.id, {}, rules, true)).toThrow(/上限|interrupt/);
        expect(Reflect.get(rules, 'vmFailure')).toBeTruthy();
      }
      expect(f.snapshot()).toEqual(before);
    } finally {
      fast.close();
      old.close();
      f.db.close();
    }
  });

test('cached state getter turns remain interruptible and all native function handles retire on close', () => {
  const f = setup('scripted'),
    rules = f.rules();
  try {
    const scope: RecordValues = {};
    rules.initialize(f.table, { ID: '1', TITLE: 'one', AMOUNT: '1' }, scope);
    rules.run(
      [
        {
          id: 'getter',
          name: '',
          event: '',
          phase: '',
          attributes: {},
          text: 'ITEMS_TITLE.toJSON=()=>{for(;;){}};',
        },
      ],
      'getter',
    );
    expect(() => rules.states(scope)).toThrow(/上限|interrupt/);
    rules.close();
    expect((Reflect.get(rules, 'trustedExpressions') as Map<unknown, unknown>).size).toBe(0);
    expect((Reflect.get(rules, 'listBindingTemplates') as Map<unknown, unknown>).size).toBe(0);
    expect(Reflect.get(rules, 'trustedParser')).toBeUndefined();
  } finally {
    rules.close();
    f.db.close();
  }
});

test('native and editing bind owners decline templates; trusted expression inputs fail closed for object literal semantics', () => {
  const f = setup('scripted'),
    rules = f.rules();
  try {
    const scope = {};
    expect(
      rules.bindListTemplate(
        f.table,
        scope,
        {
          'ITEMS.DATA': {
            definition: { ...newField('DATA', 'Bytes'), type: 'BYTEA' },
            value: null,
            previous: null,
          },
        },
        {},
        true,
      ),
    ).toBe(false);
    rules.setBatchEditing(true);
    expect(rules.bindListTemplate(f.table, scope, {}, {}, true)).toBe(false);
    rules.run([], 'trusted host entry');
    const object = JSON.parse('{"__proto__":null,"a":"x"}');
    const value = rules.trustedExpression`JSON.stringify(Object.getPrototypeOf(${object}))`;
    const vm = Reflect.get(rules, 'vm');
    try {
      expect(vm.getString(value)).toBe('null');
      expect((Reflect.get(rules, 'trustedExpressions') as Map<unknown, unknown>).size).toBe(0);
    } finally {
      value.dispose();
    }
  } finally {
    rules.close();
    f.db.close();
  }
});
