import { expect, test, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { newFunction } from '@xtea/model';
import { executionFixture } from '../../../tests/fixtures/execution';
import { ProjectStore } from './index';
import { ScriptExecution } from './application-execution';
import { RuleExecution } from './application-rule-execution';
import { beginCheckpointProhibition } from './application-transaction-preview';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';
import { SCRIPT_STEP_BUDGET_MS } from './script-budget';
import * as hostAccess from './host-access';

function fixture(type: 'XF000' | 'XF200', text: string, childFails = false) {
  const f = executionFixture('ControlBudget');
  f.child.scripts[0]!.text = childFails
    ? "throw Error('child refused');"
    : "instance.returnMap.put('VALUE','ok');";
  const root = type === 'XF200' ? newFunction(f.root.id, f.table, type) : f.root;
  f.document.functions[0] = root;
  root.scripts = [
    {
      id: 'budget',
      name: 'budget',
      event: type === 'XF000' ? 'execute' : 'AR',
      phase: type === 'XF000' ? '' : 'AR()',
      attributes: {},
      text,
    },
  ];
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-control-budget-')));
  const id = store.create({ name: 'Control budget' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const dbPath = join(store.root, id, 'data.sqlite3');
  const snapshot = () => {
    const db = openDatabase(dbPath);
    try {
      return {
        rows: db
          .prepare('SELECT * FROM ' + quoteIdentifier(physicalTable(db, f.document.id, f.table.id)))
          .all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      db.close();
    }
  };
  if (type === 'XF200')
    store.writeApplicationRecord(id, root.id, 'create', {
      definitionRevision: 1,
      values: { ID: '1', COUNT: '2', NOTE: 'unchanged' },
    });
  return { ...f, root, store, id, snapshot };
}

// Bounded loops fail with an explicit sentinel on the vulnerable implementation,
// rather than hanging the test runner. Clock advances at real API boundaries;
// guest spin guarantees the runtime checks its interrupt between calls.
for (const type of ['XF000', 'XF200'] as const)
  for (const refusal of [
    'quota',
    'prevalidation',
    'argument',
    'sessionArgument',
    'success',
    'sessionSuccess',
    ...(type === 'XF200' ? (['childSuccess', 'childFailure'] as const) : []),
  ] as const)
    test(`${type}: repeated ${refusal} controls cannot renew the guest deadline`, async () => {
      const operation =
        refusal === 'quota'
          ? "instance.setStatusMessage('forbidden')"
          : refusal === 'prevalidation'
            ? 'instance.commit()'
            : refusal === 'success'
              ? "session.getToday();instance.setStatusMessage('tick')"
              : refusal === 'sessionArgument' || refusal === 'sessionSuccess'
                ? "session.executeProgram('adapter')"
                : refusal === 'childSuccess' || refusal === 'childFailure'
                  ? "instance.callFunction('ControlBudget_Child')"
                  : "__control(JSON.stringify({action:'dialog',args:[{kind:'invalid'}]}))";
      const expected =
        refusal === 'quota'
          ? 'API呼出回数'
          : refusal === 'prevalidation'
            ? '共有取引を確定できません'
            : refusal === 'sessionArgument'
              ? 'invalid host argument'
              : refusal === 'childFailure'
                ? 'child refused'
                : '不正なダイアログ';
      const f = fixture(
        type,
        `
        instance.setStatusMessage('ready');
        for(var i=0;i<64;i++) {
          try { ${operation}; ${refusal === 'childFailure' ? "if(instance.returnMap.get('RETURN_CODE')!=='99') throw Error('missing native99');" : ['success', 'sessionSuccess', 'childSuccess'].includes(refusal) ? '' : "throw Error('refused effect ran');"} }
          catch(error) { if(String(error.message).indexOf('${expected}')<0) throw error; }
          for(var spin=0;spin<10000;spin++) {}
        }
        throw Error('refusal loop escaped its deadline');
      `,
        refusal === 'childFailure',
      );
      const before = f.snapshot();
      let now = Date.now(),
        active = false,
        turns = 0;
      let endCheckpoints: (() => void) | undefined;
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
      let hostTurns = 0;
      const host =
        refusal === 'sessionArgument' || refusal === 'sessionSuccess'
          ? vi.spyOn(hostAccess, 'hostOperation').mockImplementation(() => {
              hostTurns++;
              now += 2 * SCRIPT_STEP_BUDGET_MS;
              if (refusal === 'sessionArgument') throw Error('invalid host argument');
              return 'host completed';
            })
          : undefined;
      const scriptPrototype = ScriptExecution.prototype as unknown as {
        guard: () => void;
        control: (
          input: { action: string; args: unknown[] },
          ...args: unknown[]
        ) => Promise<unknown>;
      };
      const rulePrototype = RuleExecution.prototype as unknown as { countApi: () => void };
      const advance = (owner: object) => {
        if (active) {
          turns++;
          now += Math.ceil(SCRIPT_STEP_BUDGET_MS / 8);
          if (refusal === 'quota' && type === 'XF200') Reflect.set(owner, 'operations', 1000);
        }
      };
      const originalGuard = scriptPrototype.guard,
        originalCount = rulePrototype.countApi;
      const counter =
        type === 'XF000'
          ? vi.spyOn(scriptPrototype, 'guard').mockImplementation(function (this: ScriptExecution) {
              advance(this);
              return originalGuard.call(this);
            })
          : vi.spyOn(rulePrototype, 'countApi').mockImplementation(function (this: RuleExecution) {
              advance(this);
              return originalCount.call(this);
            });
      const originalControl = scriptPrototype.control;
      const control = vi.spyOn(scriptPrototype, 'control').mockImplementation(async function (
        this: ScriptExecution,
        input,
        ...args
      ) {
        const result = await originalControl.call(this, input, ...args);
        if (input.action === 'status' && input.args[0] === 'ready') {
          if (refusal === 'prevalidation')
            endCheckpoints = beginCheckpointProhibition(Reflect.get(this, 'db') as DatabaseSync);
          // XF000's successful ready response has one final guard still to run.
          if (refusal === 'quota' && type === 'XF000') Reflect.set(this, 'operations', 9999);
          active = true;
        }
        return result;
      });
      try {
        const state = await f.store.startExecution(
          f.id,
          f.root.id,
          {
            requestId: randomUUID(),
            definitionRevision: 1,
            parameters: type === 'XF200' ? { ID: '1' } : {},
          },
          'owner',
        );
        expect(state.status, state.error).toBe('failed');
        if (refusal === 'argument') {
          // A Web dialog schema refusal is sticky on the first rejected turn;
          // it does not need to exhaust the deadline to stop the loop.
          expect(state.error).toBe('未対応または不正なダイアログ定義です。');
        } else expect(state.error).toMatch(/interrupted|実行時間|API呼出回数/);
        expect(state.error).not.toContain('refusal loop escaped');
        expect(turns).toBeLessThan(64);
        if (refusal === 'sessionArgument') expect(hostTurns).toBe(1);
        if (refusal === 'sessionSuccess') expect(hostTurns).toBeGreaterThan(1);
        if (refusal === 'success') {
          expect(state.logs.length).toBeGreaterThan(1);
          expect(state.logs.every((line) => line === 'ready' || line === 'tick')).toBe(true);
        } else if (refusal === 'childFailure') {
          // XF000.java:349–357,579–627: native child exceptions return99;
          // diagnostics are logs, not thrown controls or invented Map values.
          expect(state.logs[0]).toBe('ready');
          expect(state.logs.slice(1).every((line) => line.includes('child refused'))).toBe(true);
        } else expect(state.logs).toEqual(['ready']);
        expect(state.commits).toBe(0);
        expect(state.pending).toBeUndefined();
        expect(f.snapshot()).toEqual(before);
      } finally {
        endCheckpoints?.();
        control.mockRestore();
        host?.mockRestore();
        counter.mockRestore();
        clock.mockRestore();
        await f.store.closeExecutions();
      }
    });
