import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AggregateDialog, BatchDialog, ExecutionReply, ExecutionState } from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import {
  recordSuccessorFixture,
  recordSuccessorXml,
} from '../../../tests/fixtures/record-successor';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

function setup(
  type: 'XF110' | 'XF310',
  imported = false,
  configure?: (f: ReturnType<typeof recordSuccessorFixture>) => void,
) {
  const f = recordSuccessorFixture((imported ? 'Imported' : 'Created') + type, type);
  configure?.(f);
  if (imported) {
    const input = importLegacyFiles({
      name: 'Successor',
      files: [
        {
          name: 'successor.xeaf',
          base64: Buffer.from(recordSuccessorXml(f)).toString('base64'),
        },
      ],
    });
    f.definition = applicationFromLegacy(
      input.bundle,
      Object.fromEntries(input.sources.map((s) => [s.document.id, s.tree])),
    );
    f.document = f.definition.documents[0]!;
  }
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-successor-')));
  const id = store.create({ name: type }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  const insert = async () => {
    const state = await store.startExecution(
      id,
      f.form.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(state.pending?.dialog.kind).toBe('record');
    return reply(state, {
      action: 'save',
      values: {
        [f.table.id + '.TENANT']: '2026',
        [f.table.id + '.CODE']: 'NEW',
        [f.table.id + '.TITLE']: 'inserted header',
      },
    });
  };
  const snapshot = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      const rows = (table: string) =>
        db.prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, table))).all();
      return {
        header: rows(f.table.id),
        detail: rows(f.detail.id),
        log: rows(f.log.id),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      db.close();
    }
  };
  const success = (state: ExecutionState) => {
    expect(state.status, state.error).toBe('completed');
    expect(state.result).toMatchObject({ RETURN_CODE: '10', TENANT: '2026', CODE: 'NEW' });
    expect(state.result).not.toHaveProperty('CHILD_ONLY');
    expect(state.logs).not.toEqual(
      expect.arrayContaining([expect.stringContaining('登録後の処理で問題')]),
    );
  };
  return { ...f, store, id, reply, insert, snapshot, success };
}

for (const type of ['XF110', 'XF310'] as const)
  for (const imported of [false, true])
    for (const save of [false, true])
      test(`${imported ? 'imported' : 'web-created'} ${type} successor exchanges inserted keys, ${save ? 'commits edits' : 'cancels'}, ignores child map and suppresses ContinueAdd`, async () => {
        const f = setup(type, imported);
        let state = await f.insert();
        expect(state.commits).toBe(1);
        expect(state.pending?.dialog.kind, state.pending?.dialog.message).toBe(
          type === 'XF110' ? 'batch' : 'aggregate',
        );
        const inserted = f.snapshot();
        expect(inserted.header).toHaveLength(1);
        expect(inserted.header[0]!.TITLE).toBe('inserted header');
        expect(inserted.detail).toHaveLength(1);
        expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
        if (type === 'XF310') {
          const dialog = state.pending!.dialog as AggregateDialog;
          expect(dialog.functionId).toBe(f.child.id);
          expect(dialog.snapshot.header.key).toEqual({ TENANT: '2026', CODE: 'NEW' });
          expect(dialog.snapshot.rows[0]!.values[f.detail.id + '.LABEL']).toBe('inserted detail');
          if (save) {
            const request = {
              key: dialog.snapshot.header.key,
              revision: dialog.snapshot.revision,
              definitionRevision: dialog.snapshot.definitionRevision,
              header: { TITLE: 'child update' },
              rows: dialog.snapshot.rows.map((row) => ({
                operation: 'update' as const,
                key: row.key,
                revision: row.revision,
                values: { LABEL: 'child detail' },
              })),
            };
            state = await f.reply(state, { action: 'check', aggregate: request });
            expect(f.snapshot()).toEqual(inserted);
            const checked = state;
            state = await f.reply(state, { action: 'save', aggregate: request });
            expect(await f.reply(checked, { action: 'save', aggregate: request })).toEqual(state);
          } else state = await f.reply(state, { cancel: true });
        } else {
          const dialog = state.pending!.dialog as BatchDialog;
          expect(dialog.functionId).toBe(f.child.id);
          const row = dialog.page!.records.find((row) => row.key.CODE === 'NEW')!;
          expect(row.key).toEqual({ TENANT: '2026', CODE: 'NEW' });
          if (save) {
            state = await f.reply(state, {
              action: 'batchButton',
              source: dialog.buttons.find((b) => b.action === 'NEXT')!.id,
              selections: [{ key: row.key, revision: row.revision }],
            });
            const editing = state.pending!.dialog as BatchDialog;
            state = await f.reply(state, {
              action: 'batchCheck',
              edits: editing.rows.map((row) => ({
                key: row.key,
                revision: row.revision,
                values: { [f.table.id + '.TITLE']: 'child update' },
              })),
            });
            expect(f.snapshot()).toEqual(inserted);
            const checked = state;
            const input = {
              action: 'batchButton' as const,
              source: (state.pending!.dialog as BatchDialog).buttons.find(
                (b) => b.action === 'UPDATE',
              )!.id,
            };
            state = await f.reply(state, input);
            expect(await f.reply(checked, input)).toEqual(state);
          } else state = await f.reply(state, { cancel: true });
        }
        f.success(state);
        expect(state.commits).toBe(save ? 2 : 1);
        if (save) {
          const saved = f.snapshot();
          expect(saved.header[0]!.TITLE).toBe('child update');
          expect(saved.detail[0]!.LABEL).toBe(
            type === 'XF310' ? 'child detail' : 'inserted detail',
          );
          expect(saved.history.length).toBeGreaterThan(inserted.history.length);
          expect(saved.versions).not.toEqual(inserted.versions);
        } else expect(f.snapshot()).toEqual(inserted);
      });

for (const type of ['XF110', 'XF310'] as const)
  test(`${type} successor read exception rolls back only child writes, reports failure and returns parent 10`, async () => {
    const f = setup(type, false, (f) => {
      f.child.scripts.push(
        f.script(
          'failure',
          'AR',
          'AR()',
          `var op=instance.createTableOperator('Insert','${f.log.id}');op.addValue('ID','PENDING');op.execute();throw Error('successor read failed');`,
        ),
      );
    });
    let state = await f.insert();
    expect(state.pending?.dialog.title).toBe('登録後の処理');
    expect(state.pending?.dialog.message).toContain('登録は完了');
    expect(state.pending?.dialog.message).toContain('successor read failed');
    const saved = f.snapshot();
    expect(saved.header[0]!.TITLE).toBe('inserted header');
    expect(saved.detail[0]!.LABEL).toBe('inserted detail');
    expect(saved.log).toEqual([]);
    expect(state.commits).toBe(1);
    state = await f.reply(state, { choice: 0 });
    expect(state.status, state.error).toBe('completed');
    expect(state.result).toMatchObject({ RETURN_CODE: '10', TENANT: '2026', CODE: 'NEW' });
    expect(f.snapshot()).toEqual(saved);
  });

test('XF110 successor explicit child commit then 99 preserves child and parent commits but discards pending work', async () => {
  const f = setup('XF110', false, (f) => {
    f.child.scripts.push(
      f.script(
        'failure-after-commit',
        'AR',
        'AR()',
        `var op=instance.createTableOperator('Insert','${f.log.id}');op.addValue('ID','CHILD');op.execute();instance.commit();
        op=instance.createTableOperator('Insert','${f.log.id}');op.addValue('ID','PENDING');op.execute();throw Error('after child commit');`,
      ),
    );
  });
  let state = await f.insert();
  expect(state.pending?.dialog.title).toBe('登録後の処理');
  expect(state.pending?.dialog.message).toContain('after child commit');
  expect(state.commits).toBe(2);
  expect(f.snapshot().log.map((row) => row.ID)).toEqual(['CHILD']);
  state = await f.reply(state, { choice: 0 });
  expect(state.result).toMatchObject({ RETURN_CODE: '10', CODE: 'NEW' });
  expect(f.snapshot().header).toHaveLength(1);
  expect(f.snapshot().detail).toHaveLength(1);
});
