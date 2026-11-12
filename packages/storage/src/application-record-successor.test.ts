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
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';

function setup(
  type: 'XF110' | 'XF310' | 'XF290' | 'XF390',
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
    expect(state.result).not.toHaveProperty('FILE_NAME');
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
        expect(state.commits).toBe(save ? (type === 'XF110' ? 3 : 2) : 1); // insert + XF110 CHECK + save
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

for (const imported of [false, true])
  for (const checkpoint of [false, true])
    test(`${imported ? 'imported' : 'web-created'} XF390 successor stopped during detail wait preserves only real checkpoints`, async () => {
      const f = setup('XF390', imported, (f) => {
        f.detail.scripts.push(
          f.script(
            'stop-report',
            'AR',
            'AR()',
            `var op=instance.createTableOperator('Insert','${f.log.id}');op.addValue('ID','CHILD');op.execute();
            ${checkpoint ? 'instance.commit();' : ''}
            op=instance.createTableOperator('Insert','${f.log.id}');op.addValue('ID','PENDING');op.execute();
            var dialog=session.getOptionDialog();dialog.addOption('Resume');dialog.request('Stop report');`,
          ),
        );
      });
      const waiting = await f.insert();
      expect(waiting.pending?.dialog.title).toBe('Stop report');
      expect(waiting.commits).toBe(checkpoint ? 2 : 1);
      const durable = f.snapshot();
      expect(durable.header).toMatchObject([{ TITLE: 'inserted header' }]);
      expect(durable.detail).toMatchObject([{ LABEL: 'inserted detail' }]);
      expect(durable.log.map((row) => row.ID)).toEqual(checkpoint ? ['CHILD'] : []);
      const stopped = await f.store.cancelExecution(f.id, waiting.id, 'owner');
      expect(stopped.status).toBe('cancelled');
      expect(stopped.outputs ?? []).toEqual([]);
      expect(f.snapshot()).toEqual(durable);
      expect(() => f.reply(waiting, { choice: 0 })).toThrow();
    });

for (const type of ['XF290', 'XF390'] as const)
  for (const imported of [false, true])
    for (const outcome of [
      'success',
      'cancel',
      'headerCancel',
      '99',
      'error',
      'commitError',
      'renderError',
    ] as const)
      test(`${imported ? 'imported' : 'web-created'} ${type} successor ${outcome}: inserted composite keys, report checkpoint/output and durable parent 10`, async () => {
        const f = setup(type, imported, (f) => {
          // XF390 must reach the actual inserted detail, after header-key exchange.
          // XF290 has no detail reader and exercises its real header table rules.
          (type === 'XF390' && outcome !== 'headerCancel' ? f.detail : f.table).scripts.push(
            f.script(
              'report-outcome',
              'AR',
              'AR()',
              `${type === 'XF390' && outcome !== 'headerCancel' ? `if(String(${f.detail.id}_YEAR.value)!=='2026' || String(${f.detail.id}_OWNER.value).trim()!=='NEW' || String(${f.detail.id}_LABEL.value)!=='inserted detail') throw Error('inserted detail missing');` : ''}
            var dialog=session.getOptionDialog();dialog.addOption('Resume report');dialog.request('Report checkpoint');
            var op=instance.createTableOperator('Insert','${f.log.id}');op.addValue('ID','REPORT');op.execute();
            ${outcome === 'commitError' ? "instance.commit();op=instance.createTableOperator('Insert','" + f.log.id + "');op.addValue('ID','PENDING');op.execute();" : ''}
            ${outcome === '99' ? "instance.returnMap.put('RETURN_CODE','99');" : ''}
            ${outcome === 'cancel' || outcome === 'headerCancel' ? "instance.cancelWithMessage('report cancelled');" : ''}
            ${outcome === 'error' || outcome === 'commitError' ? "throw Error('report successor failed');" : ''}`,
            ),
          );
          if (outcome === 'renderError') f.child.phrases![0]!.attributes.FontID = 'missing-font';
        });
        const waiting = await f.insert();
        expect(waiting.pending?.dialog.title, JSON.stringify(waiting)).toBe('Report checkpoint');
        expect(waiting.commits).toBe(1);
        const inserted = f.snapshot();
        expect(inserted.header).toMatchObject([
          { TENANT: 2026, CODE: 'NEW     ', TITLE: 'inserted header' },
        ]);
        expect(inserted.detail).toMatchObject([
          { YEAR: 2026, OWNER: 'NEW     ', LABEL: 'inserted detail' },
        ]);
        expect(inserted.log).toEqual([]);
        expect(f.store.executionState(f.id, waiting.id, 'owner')).toEqual(waiting);
        let state = await f.reply(waiting, { choice: 0 });
        const replayed = state;
        expect(await f.reply(waiting, { choice: 0 })).toEqual(replayed);
        expect(() => f.reply(waiting, { cancel: true })).toThrow();
        const failed = ['99', 'error', 'commitError', 'renderError'].includes(outcome);
        if (failed) {
          expect(state.pending?.dialog.title, JSON.stringify(state)).toBe('登録後の処理');
          expect(state.pending?.dialog.message).toContain('登録は完了');
          expect(state.pending?.dialog.message).toContain(
            outcome === '99'
              ? '正常に終了しませんでした'
              : outcome === 'renderError'
                ? 'フォント'
                : 'report successor failed',
          );
          state = await f.reply(state, { choice: 0 });
          expect(state.result).toMatchObject({ RETURN_CODE: '10', TENANT: '2026', CODE: 'NEW' });
          expect(state.result).not.toHaveProperty('CHILD_ONLY');
          expect(state.result).not.toHaveProperty('FILE_NAME');
        } else f.success(state);
        expect(state.status, state.error).toBe('completed');
        const childCommitted = ['success', 'cancel', 'headerCancel', 'commitError'].includes(
          outcome,
        );
        expect(state.commits).toBe(childCommitted ? 2 : 1);
        const saved = f.snapshot();
        expect(saved.header).toEqual(inserted.header);
        expect(saved.detail).toEqual(inserted.detail);
        expect(saved.log.map((row) => row.ID)).toEqual(childCommitted ? ['REPORT'] : []);
        if (!childCommitted) expect(saved).toEqual(inserted);
        else {
          expect(saved.history.length).toBe(inserted.history.length + 1);
          expect(saved.versions.length).toBe(inserted.versions.length + 1);
        }
        // XF390:179–185 suppresses PDF only for header cancel. Detail cancel
        // returns01 but completes the PDF, which XF200 delivers independently.
        const hasPdf = outcome === 'success' || (type === 'XF390' && outcome === 'cancel');
        expect(state.outputs ?? []).toHaveLength(hasPdf ? 1 : 0);
        if (hasPdf) {
          const output = f.store.executionOutput(f.id, state.id, state.outputs![0]!.id, 'owner');
          expect(output.name).toMatch(/^report-[\da-f-]+\.pdf$/);
          expect(output.mime).toBe('application/pdf');
          expect(Buffer.from(output.bytes).subarray(0, 5).toString()).toBe('%PDF-');
          const pdf = await inspectPdf(output.bytes);
          expect(pdf.text).toContain('2,026 / NEW / inserted header');
          if (type === 'XF390') expect(pdf.text).toContain('inserted detail');
          expect(f.store.executionOutput(f.id, state.id, output.id, 'owner').bytes).toEqual(
            output.bytes,
          );
          expect(() => f.store.executionOutput(f.id, state.id, output.id, 'intruder')).toThrow();
        }
        expect(f.snapshot()).toEqual(saved);
      });
