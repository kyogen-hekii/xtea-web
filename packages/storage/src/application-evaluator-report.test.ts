import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecutionState } from '@xtea/model';
import { evaluatorReportFixture } from '../../../tests/fixtures/evaluator-report';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

function harness(prefix: string, change?: (f: ReturnType<typeof evaluatorReportFixture>) => void) {
  const f = evaluatorReportFixture(prefix);
  change?.(f);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-evaluator-report-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const start = (caller: 'direct' | 'common', mode: string, wait = true) =>
    store.startExecution(
      id,
      caller === 'direct' ? f.report.id : f.root.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { KEY: 'one', MODE: mode, WAIT: wait },
      },
      'owner',
    );
  const reply = (s: ExecutionState) =>
    store.replyExecution(
      id,
      s.id,
      {
        stepId: s.pending!.stepId,
        cancel: false,
        values: {},
        choice: 0,
      },
      'owner',
    );
  const snapshot = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        tables: f.document.tables.map((t) =>
          db
            .prepare(
              'SELECT * FROM ' + quote(physicalTable(db, f.document.id, t.id)) + ' ORDER BY rowid',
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
  const seed = () => {
    store.writeApplicationRecord(id, prefix + '_PartyEdit', 'create', {
      definitionRevision: 1,
      values: { CODE: 'P', LABEL: 'Reference party' },
    });
    store.writeApplicationRecord(id, f.edit.id, 'create', {
      definitionRevision: 1,
      values: { KEY: 'one', TITLE: 'Original', LOOKUP: 'P' },
    });
  };
  const pdf = (s: ExecutionState) => store.executionOutput(id, s.id, s.outputs![0]!.id, 'owner');
  return { ...f, store, id, start, reply, snapshot, seed, pdf };
}

for (const caller of ['direct', 'common'] as const)
  for (const mode of ['save', 'crud', 'preview', 'lateFailure'] as const)
    test(`XF290 ${caller}: Evaluator ${mode}, references, bindings and child suspension share the real report owner`, async () => {
      const f = harness('Report_' + caller + '_' + mode);
      if (caller === 'direct') f.seed();
      const before = f.snapshot();
      const waiting = await f.start(caller, mode);
      expect(waiting.status, waiting.error).toBe('waiting');
      expect(waiting.pending?.dialog.title).toBe('Report evaluator wait');
      expect(f.snapshot()).toEqual(before); // No rows/audit/revisions leak while suspended.
      expect(f.store.executionState(f.id, waiting.id, 'owner')).toEqual(waiting);
      expect(waiting.outputs).toBeUndefined();
      const done = await f.reply(waiting);
      expect(done.status, done.error).toBe('completed');
      expect(await f.reply(waiting)).toEqual(done); // No rule replay or second PDF/write.
      expect(done.commits).toBe(1); // Native XF290 normal close, not child XF000 close.
      expect(done.result?.COUNT).toBe(mode === 'preview' ? 0 : mode === 'lateFailure' ? -1 : 1);
      expect(done.outputs).toHaveLength(1);
      expect((await inspectPdf(f.pdf(done).bytes)).text).toContain('Evaluator ' + mode);
      const after = f.snapshot();
      const saved = mode === 'save' || mode === 'crud';
      expect(after.tables[2]!.map((row) => row.CODE).sort()).toEqual(
        saved ? ['CHILD', 'INNER', 'OUTER'] : [],
      );
      if (saved)
        expect(after.tables[2]).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ CODE: 'OUTER', QTY: 10, REF: 'P' }),
            expect.objectContaining({ CODE: 'INNER', QTY: 20, REF: 'P' }),
            expect.objectContaining({ CODE: 'CHILD', QTY: 30, REF: 'P' }),
          ]),
        );
      const parentWrites = caller === 'common' ? 3 : 0;
      const evaluatorWrites = saved ? (mode === 'crud' ? 6 : 3) : 0;
      expect(after.history.length - before.history.length).toBe(parentWrites + evaluatorWrites);
      const workHistory = after.history.filter(
        (row) => JSON.parse(String(row.after_json)).table === f.work.id,
      );
      expect(workHistory.map((row) => row.operation).sort()).toEqual(
        mode === 'crud'
          ? [
              'operator-insert',
              'operator-insert',
              'operator-insert',
              'operator-insert',
              'operator-delete',
              'operator-update',
            ].sort()
          : saved
            ? ['operator-insert', 'operator-insert', 'operator-insert']
            : [],
      );
      expect(workHistory.filter((row) => row.function_id === f.child.id)).toHaveLength(
        saved ? 1 : 0,
      );
      expect(workHistory.filter((row) => row.function_id === f.report.id)).toHaveLength(
        saved ? (mode === 'crud' ? 5 : 2) : 0,
      );
      expect(
        after.versions
          .filter((row) => row.table_id === f.work.id)
          .map((row) => row.record_key)
          .sort(),
      ).toEqual(
        saved
          ? [
              '["CHILD"]',
              '["INNER"]',
              '["OUTER"]',
              ...(mode === 'crud' ? ['["PROBE"]'] : []),
            ].sort()
          : [],
      );
      for (const key of ['ReportEvaluatorChild', 'ReportEvaluatorAttempt'])
        expect(f.store.activeApplication(f.id, 'owner').session.attributes[key]).toBe('pending');
      if (caller === 'direct' && !saved) expect(after).toEqual(before);
      // Render-only field mutation and reference lookups must not update the report record.
      expect(after.tables[0]![0]!.TITLE).toBe(
        caller === 'direct' ? 'Original' : 'Uncommitted record',
      );
      if (caller === 'common')
        expect(after.tables[1]!.map((row) => row.CODE).sort()).toEqual(['P', 'PARENT']);
    });

for (const caller of ['direct', 'common'] as const)
  for (const mode of ['cancel', 'uncaught', 'quota', 'interrupt'] as const)
    test(`XF290 ${caller}: ${mode} unwinds Evaluators, report/parent effects and allows a fresh invocation`, async () => {
      const f = harness('Report_cleanup_' + caller + '_' + mode);
      if (caller === 'direct') f.seed();
      const before = f.snapshot();
      let failed = await f.start(caller, mode);
      if (mode === 'cancel' || mode === 'uncaught') {
        expect(failed.status, failed.error).toBe('waiting');
        expect(f.snapshot()).toEqual(before);
        failed =
          mode === 'cancel'
            ? await f.store.cancelExecution(f.id, failed.id, 'owner')
            : await f.reply(failed);
      }
      const normal99 = caller === 'common' && mode === 'uncaught';
      expect(failed.status, failed.error).toBe(
        mode === 'cancel' ? 'cancelled' : normal99 ? 'completed' : 'failed',
      );
      if (normal99) {
        expect(failed.result?.RETURN_CODE).toBe('99');
        expect(failed.logs.join('\n')).toContain('parent cannot see report evaluator writes');
      } else if (mode !== 'cancel')
        expect(failed.error).toContain(
          mode === 'quota'
            ? 'API呼出回数'
            : mode === 'interrupt'
              ? 'interrupt'
              : caller === 'common'
                ? 'parent cannot see report evaluator writes'
                : 'report evaluator late failure',
        );
      if (mode === 'uncaught')
        expect(failed.logs.join('\n')).toContain('report evaluator late failure');
      expect(failed.error ?? '').not.toMatch(/no such savepoint|復帰順序/);
      expect(failed.commits).toBe(0);
      expect(failed.outputs).toEqual(normal99 ? [] : undefined);
      expect(f.snapshot()).toEqual(before);
      for (const key of ['ReportEvaluatorChild', 'ReportEvaluatorAttempt'])
        expect(f.store.activeApplication(f.id, 'owner').session.attributes[key]).toBe(
          key === 'ReportEvaluatorChild' && ['quota', 'interrupt'].includes(mode)
            ? undefined
            : 'pending',
        );
      const fresh = await f.start(caller, 'save', false);
      expect(fresh.status, fresh.error).toBe('completed');
      expect(fresh.commits).toBe(1);
      expect(fresh.outputs).toHaveLength(1);
      expect(f.snapshot().tables[2]).toHaveLength(3);
      expect(f.snapshot().history.length - before.history.length).toBe(caller === 'common' ? 6 : 3);
    });

for (const [event, phase] of [
  ['BR', ''],
  ['AR', 'BR()'],
  ['AR', 'BR(party)'],
  ['AR', 'AR(party)'],
  ['AR', 'AR()'],
] as const)
  test(`XF290 ${event}/${phase}: every native report read phase exposes the shared Evaluator`, async () => {
    const f = harness('Report_phase_' + phase.replaceAll(/[^a-z]/gi, '') + event, (f) => {
      const rule = f.table.scripts.find((s) => s.id === 'evaluator')!;
      rule.event = event;
      rule.phase = phase;
    });
    f.seed();
    const before = f.snapshot();
    const done = await f.start('direct', 'save', false);
    expect(done.status, done.error).toBe('completed');
    expect(done.result?.COUNT).toBe(1);
    expect(f.snapshot().tables[2]).toHaveLength(3);
    expect(f.snapshot().history.length - before.history.length).toBe(3);
    expect((await inspectPdf(f.pdf(done).bytes)).text).toContain(
      event === 'BR' ? 'Original' : 'Evaluator save',
    );
  });

for (const checkpoint of ['rollback', 'commitThenException'] as const)
  test(`XF290 explicit ${checkpoint} after Evaluator completion uses the report's shared transaction`, async () => {
    const f = harness('Report_checkpoint_' + checkpoint, (f) => {
      f.table.scripts.find((s) => s.id === 'evaluator')!.text +=
        checkpoint === 'rollback'
          ? 'instance.rollback();'
          : "instance.commit();throw Error('after report evaluator checkpoint');";
    });
    f.seed();
    const before = f.snapshot();
    const done = await f.start('direct', 'save', false);
    if (checkpoint === 'rollback') {
      expect(done.status, done.error).toBe('completed');
      expect(done.outputs).toHaveLength(1);
      expect(f.snapshot()).toEqual(before);
      expect(f.store.activeApplication(f.id, 'owner').session.attributes.ReportEvaluatorChild).toBe(
        'pending',
      );
    } else {
      expect(done.status, done.error).toBe('failed');
      expect(done.error).toContain('after report evaluator checkpoint');
      expect(done.commits).toBe(1);
      expect(done.outputs).toBeUndefined();
      const after = f.snapshot();
      expect(after.tables[2]).toHaveLength(3);
      expect(after.history.length - before.history.length).toBe(3);
      expect(after.versions.length - before.versions.length).toBe(3);
      expect(f.store.activeApplication(f.id, 'owner').session.attributes.ReportEvaluatorChild).toBe(
        'pending',
      );
    }
  });

test('XF290 cannot swallow Evaluator setErrorAndCloseFunction and publish or commit failed work', async () => {
  const f = harness('Report_fatal_close', (f) => {
    f.work.scripts[1]!.text += `
      if(${f.work.id}_CODE.value==='OUTER') {
        var close=instance.createTableEvaluator('${f.work.id}');
        close.getExceptionStream().println('report evaluator closed');close.setErrorAndCloseFunction();
      }`;
    f.table.scripts.find((s) => s.id === 'evaluator')!.text = f.table.scripts
      .find((s) => s.id === 'evaluator')!
      .text.replace("if(mode!=='lateFailure') throw error;", '')
      .replace("if(error.message!=='report evaluator late failure') throw error;", '')
      .replace("mode==='preview'?0:mode==='lateFailure'?-1:1", '-1');
  });
  f.seed();
  const before = f.snapshot();
  const done = await f.start('direct', 'save', false);
  expect(done.status).toBe('failed');
  expect(done.error).toContain('report evaluator closed');
  expect(done.outputs).toBeUndefined();
  expect(done.commits).toBe(0);
  expect(f.snapshot()).toEqual(before);
  expect(f.store.activeApplication(f.id, 'owner').session.attributes.ReportEvaluatorChild).toBe(
    'pending',
  );
});
