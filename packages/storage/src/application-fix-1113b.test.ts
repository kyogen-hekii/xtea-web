import { afterEach, expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { newDocument } from '@xtea/model';
import { o09ApiFieldModel } from '../../../tests/fixtures/o09-api-core';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { bindSession, newRuntimeSession, restoreRuntimeSession } from './application-session';
import { RuleExecution } from './application-rule-execution';
import { terminalHostError } from './errors';

const stores: ProjectStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) {
    await store.closeExecutions();
    rmSync(store.root, { recursive: true, force: true });
  }
});
function harness(imported: boolean, type: 'XF100' | 'XF200') {
  const model = o09ApiFieldModel(imported, type);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'fix-1113b-')));
  stores.push(store);
  const project = store.create({ name: 'Shared API guards' }).id;
  store.saveApplication(project, 0, model.definition);
  store.applyApplication(project, 1, model.document.id);
  const db = openDatabase(join(store.root, project, 'data.sqlite3'));
  bindSession(db, newRuntimeSession(db, model.document, 1), model.document);
  const rules = new RuleExecution(db, model.document, model.fn.id);
  const run = (text: string) =>
    rules.run(
      [{ id: 'guard', name: 'guard', event: '', phase: '', attributes: {}, text }],
      'guard',
    );
  return {
    ...model,
    db,
    rules,
    run,
    close() {
      try {
        rules.close();
      } finally {
        db.close();
      }
    },
  };
}

for (const type of ['XF100', 'XF200'] as const)
  test.each([false, true])(
    `FIX-1113b ${type} void controls continue but empty-message exceptions remain failures imported=%s`,
    (imported) => {
      const f = harness(imported, type);
      try {
        f.rules.enableSyncControl(
          () => undefined,
          () => {},
        );
        f.run("instance.cancelWithMessage('');instance.returnMap.put('AFTER_VOID',true);");
        expect(f.rules.returnMap().AFTER_VOID).toBe(true);
        f.rules.enableSyncControl(
          () => {
            throw new Error('');
          },
          () => {},
        );
        let failure: unknown;
        try {
          f.run("instance.cancelWithMessage('');instance.returnMap.put('AFTER_ERROR',true);");
        } catch (error) {
          failure = error;
        }
        expect(failure).toBeInstanceOf(Error);
        expect(String(failure)).not.toMatch(/undefined|dispose/);
        expect(f.rules.returnMap().AFTER_ERROR).toBeUndefined();
      } finally {
        f.close();
      }
    },
  );

for (const type of ['XF100', 'XF200'] as const)
  test.each([false, true])(
    `FIX-1113b ${type} void bridge never downgrades a trusted terminal denial imported=%s`,
    (imported) => {
      const f = harness(imported, type);
      const denied = terminalHostError(new Error('trusted control denial'));
      try {
        f.rules.enableSyncControl(
          () => {
            throw denied;
          },
          () => {},
        );
        expect(() =>
          f.run(
            "try{instance.cancelWithMessage('');}catch(e){}instance.returnMap.put('AFTER',true);",
          ),
        ).toThrow('trusted control denial');
        expect(() => f.run("instance.returnMap.put('RETRY',true);")).toThrow(
          'trusted control denial',
        );
      } finally {
        f.close();
      }
    },
  );

test.each([false, true])(
  'FIX-1113b XF200 candidate getter is null without deleting real UI choices or changing current value imported=%s',
  (imported) => {
    const f = harness(imported, 'XF200');
    const source = f.table.id + '_LABEL';
    const scope = { [f.table.id + '.LABEL']: 'before' };
    try {
      f.rules.initialize(f.table, { KEY: 'A', LABEL: 'before' }, scope);
      f.run(`${source}.setValue('after');${source}.setOldValue('before');${source}.setValueList(['after','other']);
      instance.returnMap.put('PUBLIC',JSON.stringify({value:${source}.getValue(),old:${source}.getOldValue(),list:${source}.getValueList(),changed:${source}.isValueChanged()}));`);
      expect(JSON.parse(String(f.rules.returnMap().PUBLIC))).toEqual({
        value: 'after',
        old: '',
        list: null,
        changed: true,
      });
      expect(f.rules.states(scope)[source]).toMatchObject({
        value: 'after',
        oldValue: null, // Internal DTO sentinel; public native getter above is ''.
        valueList: ['after', 'other'],
      });
      f.run(
        `var refused=false;try{${source}.setValueList(null);}catch(e){refused=true;}instance.returnMap.put('REFUSED',refused);`,
      );
      expect(f.rules.returnMap().REFUSED).toBe(true);
      expect(f.rules.states(scope)[source]).toMatchObject({
        value: 'after',
        oldValue: null,
        valueList: ['after', 'other'],
      });
    } finally {
      f.close();
    }
  },
);

test('FIX-1113b rollback restores host metadata but never rewinds the live Session attribute map', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const document = newDocument('runtime', 'MemoryAttributes', 'Memory attributes');
    const state = newRuntimeSession(db, document, 1);
    state.attributes.BC = '1';
    const baseline = structuredClone(state);
    const live = state.attributes;
    db.exec("CREATE TABLE pending(v TEXT);BEGIN;INSERT INTO pending VALUES('tail')");
    state.attributes.BC = '2';
    state.attributes.AC = '1';
    state.revision = 99;
    db.exec('ROLLBACK');
    restoreRuntimeSession(state, baseline);
    expect(state.attributes).toBe(live);
    expect(state.attributes).toEqual({ BC: '2', AC: '1' });
    expect(state.revision).toBe(1);
    expect(db.prepare('SELECT * FROM pending').all()).toEqual([]);
  } finally {
    db.close();
  }
});
