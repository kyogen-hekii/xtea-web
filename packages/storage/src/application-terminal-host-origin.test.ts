import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { bindSession, newRuntimeSession } from './application-session';
import { RuleExecution, RuleScriptError, RuleVMError } from './application-rule-execution';
import {
  StorageError,
  TimerPreviewBoundaryError,
  terminalHostError,
  isTerminalHostError,
} from './errors';
import { validateReturnMap } from './application-argument-contracts';
import { reportTransactionFixture } from '../../../tests/fixtures/report-transactions';
import { reportRule } from '../../../tests/fixtures/report-pdf';

type Handling = 'escape' | 'swallow' | 'replace' | 'same' | 'retry';
function body(handling: Handling) {
  if (handling === 'escape') return 'instance.commit();';
  return `try{instance.commit();}catch(e){
    ${handling === 'replace' ? "throw Error('replacement guest error');" : handling === 'same' ? "throw Error('shared error text');" : ''}
  }
  ${handling === 'retry' ? 'try{instance.commit();}catch(e){}' : ''}
  instance.returnMap.put('RECOVERED',true);`;
}
function setup(text: string) {
  const f = reportTransactionFixture('HostOrigin');
  f.table.scripts = [reportRule('host-origin', 'AR', 'AR()', text)];
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'rtf-host-origin-')));
  const id = store.create({ name: 'Host origin' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  bindSession(db, newRuntimeSession(db, f.document, 1), f.document);
  const rules = new RuleExecution(db, f.document, f.report.id, {});
  const evaluate = () =>
    rules.evaluate(
      f.table,
      f.report,
      { TENANT: '2026', KEY: 'one', TITLE: 'before' },
      'AR',
      'AR()',
    );
  const evaluateAsync = () =>
    rules.evaluateAsync(
      f.table,
      f.report,
      { TENANT: '2026', KEY: 'one', TITLE: 'before' },
      'AR',
      'AR()',
    );
  return { db, rules, evaluate, evaluateAsync };
}

for (const mode of ['sync', 'async'] as const)
  for (const origin of ['authorization', 'vm', 'invalidMap'] as const)
    for (const handling of ['escape', 'swallow', 'replace', 'same', 'retry'] as const)
      test(`RV07 ${mode}/${origin}/${handling}: actual terminal host object survives catch/rethrow and cannot be retried`, async () => {
        const h = setup(body(handling));
        let failure: Error;
        if (origin === 'authorization')
          failure = terminalHostError(
            Object.assign(new StorageError('shared error text', 401, 'permission'), {
              cause: new Error('authorization cause'),
            }),
          );
        else if (origin === 'vm')
          failure = new RuleVMError('shared error text', { cause: new Error('VM corrupt') });
        else {
          try {
            validateReturnMap({ RETURN_CODE: null });
            throw Error('missing terminal refusal');
          } catch (error) {
            failure = error as Error;
          }
        }
        let calls = 0;
        const control = () => {
          calls++;
          throw failure;
        };
        try {
          if (mode === 'sync') {
            h.rules.enableSyncControl(control, () => {});
            let caught: unknown;
            try {
              h.evaluate();
            } catch (error) {
              caught = error;
            }
            expect(caught).toBe(failure!);
          } else {
            await h.rules.enableAsync(async () => control());
            await expect(h.evaluateAsync()).rejects.toBe(failure!);
          }
          expect(calls).toBe(1);
          expect(isTerminalHostError(failure!)).toBe(true);
          // Recovery/finalization cannot re-enter the failed VM or replace origin.
          let caught: unknown;
          try {
            h.rules.returnMap();
          } catch (error) {
            caught = error;
          }
          expect(caught).toBe(failure!);
          if (origin === 'authorization') {
            expect(failure!).toBeInstanceOf(StorageError);
            expect((failure! as StorageError).status).toBe(401);
            expect((failure! as StorageError).field).toBe('permission');
            expect(failure!.cause).toBeInstanceOf(Error);
          }
          if (origin === 'vm') expect(failure!.cause).toBeInstanceOf(Error);
        } finally {
          h.rules.close();
          h.db.close();
        }
      });

for (const mode of ['sync', 'async'] as const)
  for (const handling of ['escape', 'swallow', 'replace', 'same', 'retry'] as const)
    test(`RV07 ${mode}/${handling}: unmarked same-text host validation is not a terminal authorization error`, async () => {
      const h = setup(body(handling));
      const ordinary = new Error('shared error text');
      ordinary.name = 'TerminalHostError'; // Neither guest-visible name nor text grants origin.
      let calls = 0;
      const control = () => {
        calls++;
        throw ordinary;
      };
      try {
        if (mode === 'sync') h.rules.enableSyncControl(control, () => {});
        else await h.rules.enableAsync(async () => control());
        if (handling === 'swallow' || handling === 'retry') {
          if (mode === 'sync') h.evaluate();
          else await h.evaluateAsync();
          expect(h.rules.returnMap()).toMatchObject({ RETURN_CODE: '00', RECOVERED: true });
          expect(calls).toBe(handling === 'retry' ? 2 : 1);
        } else {
          let caught: unknown;
          try {
            if (mode === 'sync') h.evaluate();
            else await h.evaluateAsync();
          } catch (error) {
            caught = error;
          }
          expect(caught).toBeInstanceOf(RuleScriptError);
          expect(isTerminalHostError(caught)).toBe(false);
        }
        expect(isTerminalHostError(ordinary)).toBe(false);
      } finally {
        h.rules.close();
        h.db.close();
      }
    });

for (const handling of ['escape', 'swallow'] as const)
  test(`RV07 async timer preview ${handling}: an actionable refusal remains corrective, not terminal`, async () => {
    const h = setup(body(handling));
    try {
      await h.rules.enableAsync(async () => {
        throw new TimerPreviewBoundaryError();
      });
      if (handling === 'swallow') {
        await h.evaluateAsync();
        expect(h.rules.returnMap()).toMatchObject({ RECOVERED: true });
      } else {
        let caught: unknown;
        try {
          await h.evaluateAsync();
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(StorageError);
        expect(caught).not.toBeInstanceOf(RuleScriptError);
        expect((caught as Error).message).toContain(new TimerPreviewBoundaryError().message);
        expect(isTerminalHostError(caught)).toBe(false);
      }
    } finally {
      h.rules.close();
      h.db.close();
    }
  });
