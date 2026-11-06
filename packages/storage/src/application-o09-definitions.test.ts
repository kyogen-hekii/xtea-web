import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { ExecutionReply, ExecutionState } from '@xtea/model';
import { o09RecordOutcomes } from '../../../tests/fixtures/o09-record-outcomes';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

const reference = JSON.parse(
  readFileSync('docs/inventory/driver-record-reference.json', 'utf8'),
) as {
  binary: {
    xf200Actions: {
      case: string;
      returnCode: string;
      afterCallerRollback: unknown;
      parentRowsAfterRollback: unknown;
    }[];
    xf200InsertActions: {
      case: string;
      returnMap: { RETURN_CODE: string };
      afterCallerRollback: unknown;
      parentRowsAfterRollback: unknown;
    }[];
  };
};

function setup(composite: boolean, insert: boolean) {
  const model = o09RecordOutcomes(composite ? 'O09_Compound' : 'O09_Single', composite, insert);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-o09-definitions-')));
  const id = store.create({ name: 'O09 dedicated outcomes' }).id;
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  if (!insert)
    store.writeApplicationRecord(id, model.form.id, 'create', {
      definitionRevision: 1,
      values: { ...model.key, LABEL: 'initial' },
    });
  const snapshot = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      const rows = db
        .prepare(
          'SELECT * FROM ' + quoteIdentifier(physicalTable(db, model.document.id, model.table.id)),
        )
        .all();
      const pending = db
        .prepare(
          'SELECT ID FROM ' +
            quoteIdentifier(physicalTable(db, model.document.id, model.pending.id)),
        )
        .all();
      return {
        rows,
        pending,
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      db.close();
    }
  };
  const start = (reject = false) =>
    store.startExecution(
      id,
      model.root.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { reject },
      },
      'owner',
    );
  const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        ...input,
      },
      'owner',
    );
  return { ...model, store, id, snapshot, start, reply };
}

for (const composite of [false, true])
  for (const insert of [false, true]) {
    test.each(['save', 'check', 'invalid'] as const)(
      `O09 dedicated ${composite ? 'compound' : 'single'} ${insert ? 'insert' : 'update'} compares captured %s code and caller-rollback DB projections`,
      async (scenario) => {
        const f = setup(composite, insert);
        const before = f.snapshot();
        let state = await f.start(scenario === 'invalid');
        expect(state.status, state.error).toBe('waiting');
        state = await f.reply(state, {
          action: scenario === 'check' ? 'check' : 'save',
          values: {
            [f.table.id + '.LABEL']: 'saved',
            ...(insert
              ? {
                  [f.table.id + '.ID']: 'INSERTED',
                  ...(composite ? { [f.table.id + '.PART']: '1' } : {}),
                }
              : {}),
          },
        });
        if (scenario !== 'save') {
          expect(state.status, state.error).toBe('waiting');
          if (scenario === 'invalid')
            expect(state.pending?.dialog.message).toContain('Injected validator rejection');
          // Native probe rolls back its caller after inspecting the still-open action.
          // Web closes that wait before the caller rollback; no claim about original GUI close.
          state = await f.reply(state, { cancel: true });
        }
        expect(state.status, state.error).toBe('completed');
        const expected = insert
          ? reference.binary.xf200InsertActions.find((item) => item.case === scenario)!
          : reference.binary.xf200Actions.find((item) => item.case === scenario)!;
        expect(state.result?.RETURN_CODE).toBe(
          'returnMap' in expected ? expected.returnMap.RETURN_CODE : expected.returnCode,
        );
        const after = f.snapshot();
        expect(
          after.rows.map((row) =>
            insert ? { ID: row.ID, LABEL: row.LABEL } : { LABEL: row.LABEL },
          ),
        ).toEqual(expected.afterCallerRollback);
        expect(after.pending).toEqual(expected.parentRowsAfterRollback);
        if (scenario !== 'save') expect(after).toEqual(before);
        expect(state.commits).toBe(scenario === 'save' ? 1 : 0);
      },
    );
    test(`O09 dedicated ${composite ? 'compound' : 'single'} ${insert ? 'insert' : 'update'} cancel is Web-only and preserves full business/audit/version state`, async () => {
      const f = setup(composite, insert),
        before = f.snapshot();
      const state = await f.start();
      const done = await f.reply(state, { cancel: true });
      expect(done.status, done.error).toBe('completed');
      expect(done.commits).toBe(0);
      expect(f.snapshot()).toEqual(before);
    });
  }

test('O09 dedicated Evaluator clear compares the captured retained-condition result with two existing keys', async () => {
  const expected = JSON.parse(readFileSync('docs/inventory/driver-db-reference.json', 'utf8'))
    .binary.clear;
  const f = setup(false, false);
  f.store.writeApplicationRecord(f.id, f.form.id, 'create', {
    definitionRevision: 1,
    values: { ID: 'B', LABEL: 'second' },
  });
  f.root.scripts[0]!.text = `var e=instance.createTableEvaluator('${f.table.id}');
    e.addKeyValue('ID','A');e.clear();e.addKeyValue('ID','B');
    instance.returnMap.put('selected',e.select());`;
  f.store.saveApplication(f.id, 1, f.definition);
  f.store.applyApplication(f.id, 2, f.document.id);
  const before = f.snapshot();
  const state = await f.store.startExecution(
    f.id,
    f.root.id,
    {
      requestId: randomUUID(),
      definitionRevision: 2,
      parameters: {},
    },
    'owner',
  );
  expect(state.status, state.error).toBe('completed');
  expect(state.result?.selected).toBe(expected.selected);
  expect(f.snapshot()).toEqual(before);
});

test.each([false, true])(
  'O09 dedicated compound=%s conflict is Web-only and preserves the other writer and all metadata',
  (composite) => {
    const f = setup(composite, false);
    const first = f.store.applicationRecord(f.id, f.form.id, f.key);
    f.store.writeApplicationRecord(f.id, f.form.id, 'update', {
      definitionRevision: 1,
      key: first.key,
      revision: first.revision,
      values: { ...f.key, LABEL: 'other writer' },
    });
    const afterOtherWriter = f.snapshot();
    expect(() =>
      f.store.writeApplicationRecord(f.id, f.form.id, 'update', {
        definitionRevision: 1,
        key: first.key,
        revision: first.revision,
        values: { ...f.key, LABEL: 'stale overwrite' },
      }),
    ).toThrow('別の画面');
    expect(f.snapshot()).toEqual(afterOtherWriter);
  },
);
