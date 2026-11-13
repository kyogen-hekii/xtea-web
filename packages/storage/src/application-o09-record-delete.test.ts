import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { RecordDialog } from '@xtea/model';
import reference from '../../../docs/inventory/driver-record-delete-1113b-reference.json';
import { provenanceErrors } from '../../../tools/o09-comparison';
import { o09RecordDelete, type RecordDeleteCase } from '../../../tests/fixtures/o09-record-delete';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';

test('W02 DELETE native methods, held scripts, actual confirmation and original AD error handler qualified', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  for (const side of ['binary', 'pinned'] as const)
    for (const item of reference[side].recordDeleteEvents) {
      expect(item.sameLabelField).toBe(true);
      expect(item.choice.reply).toBe(0);
      expect(item.choice.options).toBe('[はい, いいえ]');
      expect(item.choice.stack).toContain('XF200.doButtonActionDelete');
      expect(item.returnMap.TRACE).toBe(
        'BD/BR()|BD/BR(LOOK)|' + (item.hit ? 'BD/AR(LOOK)|' : '') + 'BD/AR()|AD|',
      );
      expect(item.returnMap.CURRENT_VALUE).toBe('draft');
      expect(item.returnMap.OLD_VALUE).toBe('before');
      expect(item.returnMap.RETURN_CODE).toBe(item.failure ? '99' : '30');
      expect(item.callerReturnMap).toEqual({
        ...item.returnMap,
        CALLER_AFTER: 'yes',
        ID_TYPE: 'number',
        ID_MATCH: true,
      });
      expect(item.callerCalls).toEqual([{ function: 'DELETE_RECORD', parameters: { ID: 1 } }]);
      if (item.failure) {
        expect(
          item.notificationStacks.some((s) => s?.includes('XF200.cancelWithScriptException')),
        ).toBe(true);
        expect(item.durable.rows).toHaveLength(1);
        expect(item.durable.audit).toEqual([]);
      } else expect(item.durable.rows).toEqual([]);
    }
  const semantic = (side: typeof reference.binary) =>
    side.recordDeleteEvents.map(
      ({ case: kind, returnMap, beforeFields, afterFields, inside, durable }) => ({
        kind,
        returnMap,
        beforeFields,
        afterFields,
        inside,
        durable,
      }),
    );
  expect(semantic(reference.binary)).toEqual(semantic(reference.pinned));
});
const logical = (rows: Record<string, unknown>[]) =>
  rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([key, value]) => [
        key,
        ['ID', 'LOOK_ID', 'UPDCOUNTER'].includes(key) && value !== null ? String(value) : value,
      ]),
    ),
  );
async function observe(imported: boolean, item: RecordDeleteCase) {
  const f = o09RecordDelete(imported, item),
    store = new ProjectStore(mkdtempSync(join(tmpdir(), 'o09-delete-'))),
    id = store.create({ name: 'DELETE AD' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const snapshot = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      const rows = (table: string) =>
        logical(
          db
            .prepare(`SELECT * FROM ${q(physicalTable(db, f.document.id, table))} ORDER BY ID`)
            .all() as Record<string, unknown>[],
        );
      return {
        rows: rows('DELETE_ROWS'),
        audit: rows('DELETE_AUDIT'),
        pending: rows('DELETE_PENDING'),
      };
    } finally {
      db.close();
    }
  };
  try {
    const seed = await store.startExecution(
      id,
      f.seed.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(seed.status, seed.error).toBe('completed');
    let state = await store.startExecution(
      id,
      f.caller.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(state.status, state.error).toBe('waiting');
    expect(state.pending?.dialog.kind).toBe('record');
    const executionId = state.id,
      initial = state.pending!.dialog as RecordDialog;
    for (const field of item.beforeFields.filter((f) => f.source.startsWith('DELETE_ROWS.')))
      expect(String(initial.values[field.source])).toBe(String(field.value));
    if (item.hit) expect(initial.values['LOOK.LABEL']).toBe('reference');
    state = await store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        action: 'delete',
        values: {}, // DISPLAY values are script-owned; captured BD sets draft.
      },
      'owner',
    );
    expect(state.id).toBe(executionId);
    expect(state.status, state.error).toBe('waiting');
    expect(state.pending?.dialog.kind).toBe('option');
    const options = state.pending!.dialog;
    if (options.kind !== 'option') throw Error('Delete confirmation absent');
    expect(options.options).toHaveLength(2);
    state = await store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, choice: 0, values: {} },
      'owner',
    );
    expect(state.id).toBe(executionId);
    return { state, after: snapshot(), initial };
  } finally {
    await store.closeExecutions();
  }
}
const observations = new Map<string, ReturnType<typeof observe>>();
function observed(imported: boolean, item: RecordDeleteCase) {
  const key = imported + item.case;
  if (!observations.has(key)) observations.set(key, observe(imported, item));
  return observations.get(key)!;
}
for (const item of reference.binary.recordDeleteEvents) {
  test.each([false, true])(`W02 actual DELETE ${item.case} imported=%s`, async (imported) => {
    const result = await observed(imported, item);
    expect(result.after).toEqual(
      Object.fromEntries(Object.entries(item.durable).map(([key, rows]) => [key, logical(rows)])),
    );
    if (item.failure) {
      expect(result.state.status).toBe('failed');
      expect(result.state.error).toContain('delete AD failure');
      expect(result.state.pending).toBeUndefined();
      expect(result.state.result?.CALLER_AFTER).toBeUndefined();
    } else {
      expect(result.state.status, result.state.error).toBe('completed');
      // Do not hide the caller-visible returned-key type mismatch behind a
      // partial-map match. Ordinary controls plus the desired-native 28 alarm.
      const rest = (value: Record<string, unknown>) =>
        Object.fromEntries(
          Object.entries(value).filter(([key]) => !['ID', 'ID_TYPE', 'ID_MATCH'].includes(key)),
        );
      expect(rest(result.state.result!)).toEqual(rest(item.callerReturnMap));
      expect([
        result.state.result!.ID,
        result.state.result!.ID_TYPE,
        result.state.result!.ID_MATCH,
      ]).toEqual(['1', 'string', false]);
      expect(result.after.audit).toEqual(logical(item.durable.audit));
    }
  });
  if (item.failure)
    test.fails.each([false, true])(
      `O09-1113B-27 DELETE AD caller map ${item.case} imported=%s`,
      async (imported) => {
        const result = await observed(imported, item);
        expect(result.state.status).toBe('completed');
        expect(result.state.result).toEqual(item.callerReturnMap);
      },
    );
  if (!item.failure)
    test.fails.each([false, true])(
      `O09-1113B-28 DELETE returned key caller consumers ${item.case} imported=%s`,
      async (imported) => {
        const result = await observed(imported, item);
        expect(result.state.result).toEqual(item.callerReturnMap);
      },
    );
}
