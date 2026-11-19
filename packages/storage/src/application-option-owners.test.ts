import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AggregateDialog, BatchDialog, ExecutionReply, ExecutionState } from '@xtea/model';
import { optionOwnerFixture } from '../../../tests/fixtures/option-owners';
import { expectOnlyBatchDetailUpdate } from '../../../tests/fixtures/batch-update-metadata';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

for (const type of ['XF110', 'XF310'] as const)
  for (const atomic of [false, true])
    for (const outcome of [
      'save',
      'check',
      'decline',
      'failure',
      'cancel',
      'checkpointCancel',
      'checkpointRollback',
    ] as const) {
      if (atomic && outcome.startsWith('checkpoint')) continue;
      test(`OptionDialog ${type} ${atomic ? 'atomic Evaluator/common child' : 'ordinary'} ${outcome}: restore, validation and once-only replies`, async () => {
        const f = optionOwnerFixture(type, atomic);
        const checkpoint = outcome.startsWith('checkpoint');
        if (checkpoint) {
          const insert = (key: number) =>
            `var checkpointOp=instance.createTableOperator('Insert','${f.effects.id}');checkpointOp.addValue('ID',${key});checkpointOp.addValue('VALUE',9);checkpointOp.execute();`;
          f.root.scripts[0]!.text = insert(90) + f.root.scripts[0]!.text;
          f.owner.scripts[0]!.text = f.owner.scripts[0]!.text.replace(
            "if(d.request('After write')",
            `instance.commit();${insert(91)}if(d.request('After write')`,
          );
          if (outcome === 'checkpointRollback')
            f.owner.scripts[0]!.text = f.owner.scripts[0]!.text.replace(
              'if(held!==',
              "instance.rollback();throw Error('after shared rollback');if(held!==",
            );
        }
        const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-option-owners-')));
        const id = store.create({ name: f.prefix }).id;
        store.saveApplication(id, 0, f.definition);
        store.applyApplication(id, 1, f.document.id);
        const start = (fn: string, parameters = {}) =>
          store.startExecution(
            id,
            fn,
            {
              requestId: randomUUID(),
              definitionRevision: 1,
              parameters,
            },
            'owner',
          );
        const reply = (s: ExecutionState, patch: Partial<ExecutionReply>) =>
          store.replyExecution(
            id,
            s.id,
            {
              stepId: s.pending!.stepId,
              cancel: false,
              values: {},
              ...patch,
            },
            'owner',
          );
        if (type === 'XF110') expect((await start(f.batch.seed.id)).status).toBe('completed');
        else {
          store.writeApplicationRecord(id, f.prefix + '_PROJECT_EDIT', 'create', {
            definitionRevision: 1,
            values: { TENANT: '2026', CODE: 'A', TITLE: 'before' },
          });
          store.writeApplicationRecord(id, f.prefix + '_TASK_EDIT', 'create', {
            definitionRevision: 1,
            values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before' },
          });
        }
        const snapshot = () => {
          const db = openDatabase(join(store.root, id, 'data.sqlite3'));
          try {
            return {
              tables: f.document.tables.map((t) =>
                db
                  .prepare(
                    'SELECT * FROM ' +
                      quote(physicalTable(db, f.document.id, t.id)) +
                      ' ORDER BY rowid',
                  )
                  .all(),
              ),
              history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
              versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
            };
          } finally {
            db.close();
          }
        };
        let baseline = snapshot();
        let s = await start(atomic || checkpoint ? f.root.id : f.owner.id, {
          ...f.parameters,
          FAIL: outcome === 'failure',
        });
        let request: Partial<ExecutionReply>;
        if (type === 'XF110') {
          s = await reply(s, {
            action: 'batchQuery',
            query: { offset: 0, direction: 'asc', search: '' },
          });
          const d = s.pending!.dialog as BatchDialog;
          s = await reply(s, {
            action: 'batchButton',
            source: d.buttons.find((b) => b.action === 'NEXT')!.id,
            selections: d
              .page!.records.filter((r) => r.key.ID === '1')
              .map(({ key, revision }) => ({ key, revision })),
          });
          const edit = s.pending!.dialog as BatchDialog;
          request = {
            action: outcome === 'check' ? 'batchCheck' : 'batchButton',
            ...(outcome !== 'check'
              ? { source: edit.buttons.find((b) => b.action === 'UPDATE')!.id }
              : {}),
            edits: edit.rows.map((r) => ({
              key: r.key,
              revision: r.revision,
              values: { [f.batch.table.id + '.COUNT']: '12' },
            })),
          };
        } else {
          const snap = (s.pending!.dialog as AggregateDialog).snapshot;
          request = {
            action: outcome === 'check' ? 'check' : 'save',
            aggregate: {
              key: snap.header.key,
              revision: snap.revision,
              definitionRevision: 1,
              header: { TITLE: 'after' },
              rows: snap.rows.map((r) => ({
                operation: 'update',
                key: r.key,
                revision: r.revision,
                values: { LABEL: 'after' },
              })),
            },
          };
        }
        s = await reply(s, request);
        expect(s.status, s.error).toBe('waiting');
        expect(s.pending?.dialog).toMatchObject({
          kind: 'option',
          title: 'Before write',
          options: ['Continue', 'Continue'],
          width: 480,
        });
        const titles: string[] = [];
        while (s.pending?.dialog.kind === 'option') {
          const pending = s;
          titles.push(pending.pending!.dialog.title);
          expect(store.executionState(id, s.id, 'owner')).toEqual(s);
          expect(store.activeApplication(id, 'owner').execution).toEqual(s);
          expect(snapshot()).toEqual(baseline); // including waits after SQL and owner AU
          for (const patch of [
            { choice: 2 },
            { choice: 0.5 },
            { choice: 1, values: { forged: 'x' } },
            { choice: 1, action: 'save' as const },
            { cancel: true, choice: 1 },
          ]) {
            expect(() => reply(pending, patch)).toThrow();
            expect(store.executionState(id, s.id, 'owner')).toEqual(pending);
          }
          expect(() => store.executionState(id, s.id, 'intruder')).toThrow('見つかりません');
          expect(() => reply(pending, { stepId: randomUUID(), choice: 1 })).toThrow();
          if ((outcome === 'cancel' || outcome === 'checkpointCancel') && titles.length === 2) {
            await store.cancelExecution(id, s.id, 'owner');
            expect(snapshot()).toEqual(baseline);
            expect(store.activeApplication(id, 'owner').session.attributes.OptionOwnerEffect).toBe(
              'pending',
            );
            expect(() => reply(pending, { choice: 1 })).toThrow();
            return;
          }
          const answer =
            outcome === 'decline' && titles.length === 2 ? { cancel: true } : { choice: 1 };
          s = await reply(pending, answer);
          expect(await reply(pending, answer)).toEqual(s);
          expect(() => reply(pending, { choice: 0 })).toThrow('異なる内容');
          if (checkpoint && titles.length === 1) {
            const committed = snapshot();
            expect(committed.tables.at(-1)).toMatchObject([{ ID: 1 }, { ID: 90 }]);
            expect(committed.history.length - baseline.history.length).toBe(2);
            expect(committed.versions.length - baseline.versions.length).toBe(2);
            expect(s.commits).toBe(1);
            baseline = committed;
          }
        }
        const continuedBU =
          type === 'XF110' && (outcome === 'decline' || outcome === 'checkpointRollback');
        expect(titles, JSON.stringify(s)).toEqual(
          outcome === 'check' ||
            (!continuedBU && (outcome === 'decline' || checkpoint) && type === 'XF110')
            ? ['Before write', 'After write']
            : ['Before write', 'After write', 'After owner write'],
        );
        if (continuedBU) {
          expect(s.status, s.error).toBe('completed');
          expect(s.commits).toBe(checkpoint ? 2 : 1);
          expect(s.result?.RETURN_CODE).toBe('20');
          expect(s.errorDiagnostics).toEqual([
            atomic
              ? 'TableEvaluator AC: option declined'
              : 'ルールの実行を取り消しました: options [BU/AR()]: ' +
                (checkpoint ? 'after shared rollback' : 'option declined'),
          ]);
          expectOnlyBatchDetailUpdate(baseline, snapshot(), f.owner, 1, 'row1');
          expect(store.activeApplication(id, 'owner').session.attributes.OptionOwnerEffect).toBe(
            'pending',
          );
          return;
        }
        if (type === 'XF110' && outcome === 'failure') {
          expect(s.status, s.error).toBe('completed');
          expect(s.commits).toBe(0);
          expect(s.result?.RETURN_CODE).toBe('99');
          expect(s.result).not.toHaveProperty('RETURN_MESSAGE');
          expect(s.errorDiagnostics).toEqual([
            'ルールの実行を取り消しました: saved [AU/]: late owner failure',
          ]);
          expect(snapshot()).toEqual(baseline);
          expect(store.activeApplication(id, 'owner').session.attributes.OptionOwnerEffect).toBe(
            'pending',
          );
          return;
        }
        const saved = outcome === 'save';
        if (saved) {
          expect(s.status, s.error).toBe('completed');
          expect(s.commits).toBe(1);
          const after = snapshot();
          expect(after.tables.at(-1)).toHaveLength(atomic ? 2 : 1);
          expect(after.history.length - baseline.history.length).toBe(
            (type === 'XF110' ? 1 : 2) + (atomic ? 2 : 1),
          );
          expect(after.versions.length - baseline.versions.length).toBe(atomic ? 2 : 1);
          expect(store.activeApplication(id, 'owner').session.attributes.OptionOwnerEffect).toBe(
            'pending',
          );
          expect(snapshot()).toEqual(after);
        } else {
          expect(snapshot()).toEqual(baseline);
          expect(store.activeApplication(id, 'owner').session.attributes.OptionOwnerEffect).toBe(
            outcome === 'check' && type === 'XF310' ? undefined : 'pending',
          );
          if (outcome === 'check')
            expect(s.pending?.dialog.kind, JSON.stringify(s)).toBe(
              type === 'XF110' ? 'batch' : 'aggregate',
            );
          else {
            const diagnosis =
              outcome === 'failure'
                ? 'late owner failure'
                : checkpoint
                  ? 'after shared rollback'
                  : 'option declined';
            if (type === 'XF310') {
              expect(s).toMatchObject({
                status: 'completed',
                commits: checkpoint ? 1 : 0,
                result: { RETURN_CODE: outcome === 'failure' ? '99' : '20' },
              });
              expect(s.aggregateSaved).toBeUndefined();
              expect(s.pending).toBeUndefined();
              expect(s.logs.join('\n')).toContain(diagnosis);
            } else if (!atomic && !checkpoint) {
              expect(s.result?.RETURN_CODE).toBe('99');
              expect(s.result).not.toHaveProperty('RETURN_MESSAGE');
              expect(s.logs.join('\n')).toContain(diagnosis);
            } else
              expect(s.error ?? s.result?.RETURN_MESSAGE ?? s.pending?.dialog.message).toContain(
                diagnosis,
              );
          }
          if (s.status === 'waiting') await store.cancelExecution(id, s.id, 'owner');
          expect(snapshot()).toEqual(baseline);
        }
      });
    }
