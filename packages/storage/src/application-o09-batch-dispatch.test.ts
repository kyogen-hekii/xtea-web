import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { BatchDialog, ExecutionReply, ExecutionState } from '@xtea/model';
import reference from '../../../docs/inventory/driver-batch-dispatch-1113b-reference.json';
import historical from '../../../docs/inventory/driver-batch-1111a-reference.json';
import { provenanceErrors } from '../../../tools/o09-comparison';
import {
  o09BatchDispatch,
  dispatchLogical,
  type BatchDispatchCase,
} from '../../../tests/fixtures/o09-batch-dispatch';
import { ProjectStore } from './index';
import { ScriptExecution } from './application-execution';
import { newRuntimeSession } from './application-session';
import { StorageError } from './errors';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';

test('W06 actual original dispatch catch is separate from historical Headless and ordinary XF00099', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  for (const side of ['binary', 'pinned'] as const) {
    const old = historical[side].batchWrites[8]!;
    expect(old.case).toBe('dispatch-error');
    expect(old.exceptions).toEqual(['java.awt.HeadlessException']);
    expect(old.reply).toBe('ERROR');
    for (const item of reference[side].batchDispatchOutcomes) {
      expect(item.originalHandlers).toBe(true);
      expect(item.reply).toBe('UPDATE');
      expect(item.successors).toHaveLength(2);
      if (item.case === 'dispatch-error') {
        expect(item.successors[0]!.returned!.RETURN_CODE).toBe('00');
        expect(item.successors[1]!.returned).toBeUndefined();
        expect(item.notifications).toBe(1);
        expect(
          item.notificationStacks.some((s) => s?.includes('XF110_SubList.checkErrorsToUpdate')),
        ).toBe(true);
        expect(item.durableAudit).toEqual([]);
      }
      if (item.case === 'child99') {
        expect(item.successors.map((c) => c.returned?.RETURN_CODE)).toEqual(['99', '00']);
        expect(item.durableAudit).toEqual([{ TAG: 'B' }]);
        expect(
          item.notificationStacks.some((s) => s?.includes('XF000.cancelWithScriptException')),
        ).toBe(true);
      }
    }
  }
  const stable = (side: typeof reference.binary) =>
    side.batchDispatchOutcomes.map(
      ({
        case: kind,
        checkpoint,
        durableDetails,
        durableHeaders,
        durableAudit,
        durableCallerPending,
        reply,
        trace,
      }) => ({
        kind,
        checkpoint,
        durableDetails,
        durableHeaders,
        durableAudit,
        durableCallerPending,
        reply,
        trace,
      }),
    );
  expect(stable(reference.binary)).toEqual(stable(reference.pinned));
});
async function observe(imported: boolean, item: BatchDispatchCase) {
  const f = o09BatchDispatch(imported, item),
    store = new ProjectStore(mkdtempSync(join(tmpdir(), 'o09-dispatch-'))),
    id = store.create({ name: 'Dispatch boundary' }).id;
  let execution: ScriptExecution | undefined;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const path = join(store.root, id, 'data.sqlite3');
  function snapshot(connection?: ReturnType<typeof openDatabase>) {
    const db = connection ?? openDatabase(path);
    try {
      const rows = (table: string, order: string) =>
        db
          .prepare(
            `SELECT * FROM ${q(physicalTable(db, f.document.id, table))} ORDER BY ${q(order)}`,
          )
          .all() as Record<string, unknown>[];
      return {
        details: dispatchLogical(rows(f.detail.id, 'ID')),
        headers: dispatchLogical(rows(f.header.id, 'TAG')),
        audit: dispatchLogical(rows(f.audit.id, 'TAG')),
        pending: dispatchLogical(rows('BATCH_PENDING', 'ID')),
        versions: db
          .prepare('SELECT * FROM xtea_app_versions ORDER BY document,table_id,record_key')
          .all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all(),
      };
    } finally {
      if (!connection) db.close();
    }
  }
  try {
    const seed = await store.startExecution(
      id,
      f.seed.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'seed-owner',
    );
    expect(seed.status, seed.error).toBe('completed');
    const baseline = snapshot(),
      db = openDatabase(path),
      session = newRuntimeSession(db, f.document, 1),
      entered: string[] = [],
      left: string[] = [],
      published: unknown[] = [];
    let checkpoint = baseline,
      deny = false,
      beforeDenied: ReturnType<typeof snapshot> | undefined,
      deniedFrames: { functionId: string; depth: number }[] | undefined,
      closed = false;
    execution = new ScriptExecution(
      db,
      f.document,
      session,
      f.caller.id,
      {},
      (value, reason) => {
        published.push({ reason, attributes: structuredClone(value.attributes) });
        if (reason === 'commit' && item.checkpoint && checkpoint === baseline)
          checkpoint = snapshot();
      },
      () => {
        closed = true; // ScriptExecution already disposes its owned connection.
      },
      undefined,
      undefined,
      undefined,
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      (phase) => {
        if (item.case === 'dispatch-error' && phase === 'dispatch' && deny) {
          deniedFrames = execution!.authorizationFrames();
          beforeDenied = snapshot(db);
          throw new StorageError('W06 trusted second successor dispatch denied', 503);
        }
      },
      {
        enter: (frame) => {
          entered.push(frame.functionId);
        },
        leave: (frame) => {
          left.push(frame.functionId);
          if (frame.functionId === f.child.id) deny = true;
        },
      },
    );
    let state = await execution.start();
    const reply = async (input: Partial<ExecutionReply>) => {
      state = await execution!.reply({
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        ...input,
      });
      return state;
    };
    const dialog = () => {
      expect(state.status, state.error).toBe('waiting');
      if (state.pending?.dialog.kind !== 'batch') throw Error('Batch pipeline not entered');
      return state.pending.dialog as BatchDialog;
    };
    await reply({ action: 'batchQuery', query: { search: '', offset: 0, direction: 'asc' } });
    const selected = dialog().page!.records.map(({ key, revision }) => ({ key, revision }));
    expect(selected).toHaveLength(3);
    await reply({
      action: 'batchButton',
      source: dialog().buttons.find((b) => b.action === 'NEXT')!.id,
      selections: selected,
    });
    expect(dialog().stage).toBe('edit');
    await reply({
      action: 'batchButton',
      source: dialog().buttons.find((b) => b.action === 'UPDATE')!.id,
    });
    const after = snapshot();
    expect(closed).toBe(true);
    expect(() => db.prepare('SELECT 1')).toThrow('not open');
    return {
      state,
      after,
      baseline,
      checkpoint,
      beforeDenied,
      deniedFrames,
      entered,
      left,
      published,
      child: f.child.id,
      batch: f.batch.id,
      root: f.caller.id,
    };
  } finally {
    if (execution?.state.status === 'waiting') await execution.cancel('test cleanup');
    await store.closeExecutions();
  }
}
const observations = new Map<string, ReturnType<typeof observe>>();
function observed(imported: boolean, item: BatchDispatchCase) {
  const key = imported + item.case + item.checkpoint;
  if (!observations.has(key)) observations.set(key, observe(imported, item));
  return observations.get(key)!;
}
for (const item of reference.binary.batchDispatchOutcomes) {
  test.each([false, true])(
    `W06 actual batch ${item.case} checkpoint=${item.checkpoint} imported=%s`,
    async (imported) => {
      const result = await observed(imported, item);
      expect(result.after.details).toEqual(dispatchLogical(item.durableDetails));
      expect(result.after.headers).toEqual(dispatchLogical(item.durableHeaders));
      expect(result.after.audit).toEqual(dispatchLogical(item.durableAudit));
      expect(result.after.pending).toEqual(dispatchLogical(item.durableCallerPending));
      if (item.case === 'dispatch-error') {
        expect(result.state.status).toBe('failed');
        expect(result.state.pending).toBeUndefined();
        expect(result.state.error).toContain('W06 trusted second successor dispatch denied');
        expect(result.state.result?.CALLER_AFTER).toBeUndefined();
        expect(result.state.commits).toBe(item.checkpoint ? 1 : 0);
        expect(result.entered.filter((id) => id === result.child)).toHaveLength(1);
        expect(result.left.filter((id) => id === result.child)).toHaveLength(1);
        expect(result.deniedFrames!.at(-1)!.functionId).toBe(result.batch);
        expect(result.beforeDenied!.audit).toEqual([{ TAG: 'A' }]);
        expect(result.beforeDenied!.headers).toHaveLength(2);
        expect(result.beforeDenied!.history.length).toBeGreaterThan(
          result.checkpoint.history.length,
        );
        expect(result.beforeDenied!.pending).toEqual(
          item.checkpoint ? [{ ID: '1' }, { ID: '2' }] : [],
        );
        expect(result.beforeDenied!.details.every((row) => row.HEADER_TAG === row.TAG)).toBe(true);
        expect(result.after.versions).toEqual(result.checkpoint.versions);
        expect(result.after.history).toEqual(result.checkpoint.history);
        // Native post-notification SubList reply is UPDATE, whereas this is a true
        // terminal host denial. Data equality is NOT a native transport/return match.
        expect(item.reply).toBe('UPDATE');
      } else {
        expect(result.state.status, result.state.error).toBe('completed');
        expect(result.state.result).toMatchObject({ RETURN_CODE: '20', CALLER_AFTER: 'yes' });
        expect(result.entered.filter((id) => id === result.child)).toHaveLength(2);
        expect(result.after.history.length).toBeGreaterThanOrEqual(result.baseline.history.length);
      }
    },
  );
}
