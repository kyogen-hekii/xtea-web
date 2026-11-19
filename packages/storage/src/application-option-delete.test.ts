import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AggregateDialog, ExecutionReply, ExecutionState } from '@xtea/model';
import {
  optionDeleteFixture,
  optionDeleteTitles,
  type OptionDeleteMode,
} from '../../../tests/fixtures/option-delete';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as quote } from './application-store';

const cases: { mode: OptionDeleteMode; outcome: string; stop?: string }[] = [
  ...(['direct', 'child', 'atomicCheck', 'atomicWrite', 'rollback'] as const).map((mode) => ({
    mode,
    outcome: 'finish',
  })),
  { mode: 'checkpoint', outcome: 'cancel', stop: 'Header AD' },
  ...(['child', 'atomicCheck', 'atomicWrite'] as const).flatMap((mode) =>
    optionDeleteTitles.flatMap((stop) =>
      (['cancel', 'failure', 'decline'] as const).map((outcome) => ({ mode, outcome, stop })),
    ),
  ),
];
for (const alternate of [false, true])
  for (const { mode, outcome, stop } of cases)
    test(`OptionDialog DELETE ${alternate ? 'date schedule' : 'composite invoices'} ${mode} ${outcome} ${stop ?? ''}: common restore/reply/transaction owner`, async () => {
      const f = optionDeleteFixture(alternate, mode);
      const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-option-delete-')));
      const id = store.create({ name: f.document.name }).id;
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.document.id);
      for (const [fn, values] of [
        ['HeaderEdit', { ...f.key, TITLE: 'original' }],
        ['LineEdit', { ...f.rowLinks(f.key), TEXT: 'original line' }],
      ] as const)
        store.writeApplicationRecord(id, fn, 'create', { definitionRevision: 1, values });
      const snapshot = () => {
        const db = new DatabaseSync(join(store.root, id, 'data.sqlite3'), { readOnly: true });
        try {
          return {
            tables: f.document.tables.map((table) =>
              db
                .prepare(
                  'SELECT * FROM ' +
                    quote(physicalTable(db, f.document.id, table.id)) +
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
      let s = await store.startExecution(
        id,
        f.startFunction.id,
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: { ...f.key, FAIL: outcome === 'failure' ? stop : '' },
        },
        'owner',
      );
      const runId = s.id;
      const reply = (state: ExecutionState, patch: Partial<ExecutionReply>) =>
        store.replyExecution(
          id,
          runId,
          {
            stepId: state.pending!.stepId,
            cancel: false,
            values: {},
            ...patch,
          },
          'owner',
        );
      expect(s.pending?.dialog.kind, s.error).toBe('aggregate');
      const snap = (s.pending!.dialog as AggregateDialog).snapshot;
      s = await reply(s, {
        action: 'delete',
        aggregate: {
          definitionRevision: 1,
          revision: snap.revision,
          offerRevision: snap.offerRevision,
          key: snap.header.key,
          header: {},
          rows: snap.rows.map((r) => ({
            operation: 'delete',
            key: r.key,
            revision: r.revision,
            values: {},
          })),
        },
      });
      expect(s.pending?.dialog.title).toBe('見出し削除の確認');
      s = await reply(s, { choice: 0 });
      for (const title of optionDeleteTitles) {
        expect(s.pending?.dialog, s.error).toMatchObject({
          kind: 'option',
          title,
          options: ['Continue', 'Continue'],
          width: 480,
        });
        if (mode === 'checkpoint' && title === 'Header AD') {
          const committed = snapshot();
          expect(committed.tables).toMatchObject([
            [],
            [],
            [{ ID: 11 }, { ID: 12 }, { ID: 20 }, { ID: 21 }, { ID: 90 }],
          ]);
          expect(committed.history.length - baseline.history.length).toBe(7);
          expect(committed.versions.length - baseline.versions.length).toBe(5);
          expect(s.commits).toBe(1);
          baseline = committed;
        }
        expect(snapshot()).toEqual(baseline);
        expect(store.executionState(id, runId, 'owner')).toEqual(s);
        expect(store.activeApplication(id, 'owner').execution).toEqual(s);
        for (const patch of [
          { choice: -1 },
          { choice: 0.5 },
          { choice: 2 },
          { cancel: true, choice: 1 },
          { choice: 1, values: { invented: 'x' } },
          { choice: 1, action: 'save' as const },
          { choice: 1, stepId: randomUUID() },
        ]) {
          expect(() => reply(s, patch)).toThrow();
          expect(store.executionState(id, runId, 'owner')).toEqual(s);
          expect(snapshot()).toEqual(baseline);
        }
        expect(() =>
          store.replyExecution(
            id,
            runId,
            { stepId: s.pending!.stepId, cancel: false, values: {}, choice: 1 },
            'intruder',
          ),
        ).toThrow();
        if (title === stop && outcome === 'cancel') {
          const pending = s;
          await store.cancelExecution(id, runId, 'owner');
          expect(snapshot()).toEqual(baseline);
          expect(() => reply(pending, { choice: 1 })).toThrow();
          expect(store.activeApplication(id, 'owner').session.attributes).toEqual(
            mode === 'checkpoint'
              ? { OptionDelete: 'pending', OptionDeleteLater: 'discard' }
              : ['Header BD after write', 'Header AD'].includes(title)
                ? { OptionDelete: 'pending' }
                : {},
          );
          return;
        }
        const pending = s;
        const answer = title === stop && outcome === 'decline' ? { cancel: true } : { choice: 1 };
        s = await reply(pending, answer);
        expect(await reply(pending, answer)).toEqual(s);
        expect(() => reply(pending, { choice: 0 })).toThrow('異なる内容');
        if (title === stop) break;
      }
      if (outcome !== 'finish' || mode === 'rollback') {
        expect(s.status, s.error).toBe('completed');
        expect(s.pending).toBeUndefined();
        expect(s.result?.RETURN_CODE).toBe('99');
        expect(s.logs.join('\n')).toContain(
          mode === 'rollback'
            ? 'explicit option rollback'
            : outcome === 'decline'
              ? 'option declined: ' + stop
              : 'option failure: ' + stop,
        );
        const after = snapshot();
        if (mode === 'atomicWrite') {
          expect(after.tables.slice(0, 2)).toEqual(baseline.tables.slice(0, 2));
          expect(after.tables[2]).toMatchObject([{ ID: 90, TEXT: 'atomic' }]);
          expect(after.history.slice(0, -1)).toEqual(baseline.history);
          expect(after.history.at(-1)?.operation).toBe('operator-insert');
          expect(after.versions.slice(0, -1)).toEqual(baseline.versions);
          expect(after.versions.at(-1)).toMatchObject({
            table_id: f.effects.id,
            record_key: '["90"]',
          });
        } else expect(after).toEqual(baseline);
        expect(s.commits).toBe(mode === 'atomicCheck' || mode === 'atomicWrite' ? 1 : 0);
        expect(store.activeApplication(id, 'owner').session.attributes).toEqual(
          mode === 'rollback' || ['Header BD after write', 'Header AD'].includes(stop ?? '')
            ? { OptionDelete: 'pending' }
            : {},
        );
      } else {
        expect(s.status, s.error).toBe('completed');
        expect(s.result).toMatchObject({
          DETAIL_BD: 1,
          DETAIL_AD: 1,
          HEADER_BD: 1,
          HEADER_AFTER: 1,
          HEADER_AD: 1,
        });
        const after = snapshot();
        if (mode === 'atomicCheck') {
          expect(s.commits).toBe(1); // explicit parent checkpoint after CHECK; no child effects
          expect(after).toEqual(baseline);
          expect(store.activeApplication(id, 'owner').session.attributes).toEqual({
            OptionDelete: 'pending',
          });
        } else {
          expect(s.commits).toBe(1);
          expect(after.tables.slice(0, 2)).toEqual([[], []]);
          expect(after.tables[2]).toHaveLength(mode === 'direct' ? 4 : 5);
          expect(after.history.length - baseline.history.length).toBe(mode === 'direct' ? 6 : 7);
          expect(after.versions.length - baseline.versions.length).toBe(mode === 'direct' ? 4 : 5);
          expect(store.activeApplication(id, 'owner').session.attributes).toEqual({
            OptionDelete: 'pending',
          });
        }
      }
    });
