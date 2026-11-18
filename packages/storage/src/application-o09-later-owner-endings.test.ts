import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import reference from '../../../docs/inventory/driver-later-owner-endings-1118-reference.json';
import {
  automaticOwnerModel,
  automaticDataKeys,
  type AutomaticOwnerCase,
} from '../../../tests/fixtures/o09-automatic-owner-endings';
import { provenanceErrors } from '../../../tools/o09-comparison';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as q } from './application-store';
test('W03 actual five primary AR owner read ending bodies qualify', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  const semantic = (cases: typeof reference.binary.laterOwnerEndings) =>
    cases.map(({ exceptionTrace, rootException, notificationStacks, ...v }) => {
      expect(typeof exceptionTrace).toBe('string');
      expect(rootException).toBe('');
      expect(Array.isArray(notificationStacks)).toBe(true);
      return v;
    });
  expect(semantic(reference.binary.laterOwnerEndings)).toEqual(
    semantic(reference.pinned.laterOwnerEndings),
  );
  const expected = ['XF100', 'XF110', 'XF200', 'XF300', 'XF310'].flatMap((type) =>
    ['normal', 'script-error', 'cancel', 'return99'].flatMap((action) =>
      ['pending', 'prefix'].map((p) => type + '-' + action + '-' + p),
    ),
  );
  const actual = reference.binary.laterOwnerEndings.map((c) => c.case);
  expect([...actual].sort()).toEqual([...expected].sort());
  expect(new Set(actual).size).toBe(40);
  for (const c of reference.binary.laterOwnerEndings) {
    expect(c.callerReturn.CALLER_AFTER).toBe('yes');
    expect(c.childReturn.BODY_BEFORE).toBe('yes');
    expect(c.durable.rows).toEqual(c.before.rows);
    expect(c.durable.header).toEqual(c.before.header);
    expect(c.definitionXml).toContain('EventP="AR" EventR="BR()"');
    if (c.action === 'script-error') {
      expect(c.notifications).toBeGreaterThan(0);
      expect(c.childReturn.RETURN_CODE).toBe('99');
      expect(c.exceptionTrace).toContain('ScriptException');
    }
  }
});
async function observe(imported: boolean, item: AutomaticOwnerCase) {
  const f = automaticOwnerModel(imported, item),
    path = mkdtempSync(join(tmpdir(), 'o09-later-owner-')),
    store = new ProjectStore(path),
    id = store.create({ name: 'Later primary AR owner endings' }).id;
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const db = new DatabaseSync(join(path, id, 'data.sqlite3'));
    try {
      for (const table of f.document.tables) {
        const key = automaticDataKeys[table.id as keyof typeof automaticDataKeys];
        if (!key) throw Error('Unmapped captured input');
        for (const row of item.before[key]) {
          const fields = Object.keys(row),
            source = row as Record<string, string | number | null>;
          db.prepare(
            `INSERT INTO ${q(physicalTable(db, f.document.id, table.id))}(${fields.map(q).join(',')}) VALUES(${fields.map(() => '?').join(',')})`,
          ).run(...fields.map((field) => source[field]!));
        }
      }
    } finally {
      db.close();
    }
    const snapshot = () => {
      const db = new DatabaseSync(join(path, id, 'data.sqlite3'));
      try {
        return Object.fromEntries(
          f.document.tables.map((table) => [
            automaticDataKeys[table.id as keyof typeof automaticDataKeys],
            db
              .prepare(`SELECT * FROM ${q(physicalTable(db, f.document.id, table.id))} ORDER BY 1`)
              .all(),
          ]),
        );
      } finally {
        db.close();
      }
    };
    const before = snapshot();
    let state = await store.startExecution(
      id,
      'AE_ROOT',
      { requestId: randomUUID(), definitionRevision: 1, parameters: item.parameters },
      'owner',
    );
    if (state.status === 'waiting' && state.pending!.dialog.kind === 'selection') {
      try {
        store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
      } catch {}
      state = await store.awaitExecutionState(id, state.id, 'owner');
    }
    if (state.status === 'waiting')
      state = await store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: true, values: {} },
        'owner',
      );
    const after = snapshot();
    for (const key of Object.keys(before).filter((k) => !['pending', 'audit'].includes(k)))
      expect(after[key]).toEqual(before[key]);
    expect(after.pending).toEqual(item.durable.pending);
    expect(after.audit).toEqual(item.durable.audit);
    if (item.action === 'script-error' && item.owner !== 'XF100') {
      expect(state.status).toBe('failed');
      expect(state.error).toContain('automatic owner AR failure');
      expect(state.result).toBeUndefined();
    } else {
      expect(state.status, JSON.stringify(state)).toBe('completed');
      if (lostPending(item)) {
        const { CALLER_INSIDE, ...actual } = state.result!;
        const { CALLER_INSIDE: nativeInside, ...expected } = item.callerReturn;
        if (item.owner === 'XF310' && item.action === 'cancel')
          actual.TRACE = String(actual.TRACE).replace(/H\/AR\/AS\(\)\|H\/BU\/AS\(\)\|$/, '');
        expect(actual).toEqual(expected);
        expect(JSON.parse(String(CALLER_INSIDE)).pending).toEqual(JSON.parse(nativeInside).pending);
      } else if (item.action === 'script-error') {
        const { BODY_BEFORE, RETURN_MESSAGE, ...actual } = state.result!;
        const { BODY_BEFORE: nativeBefore, ...expected } = item.callerReturn;
        expect(actual).toEqual(expected);
        expect(nativeBefore).toBe('yes');
        expect(BODY_BEFORE).toBeUndefined();
        expect(String(RETURN_MESSAGE)).toContain('automatic owner AR failure');
      } else expect(state.result).toEqual(item.callerReturn);
    }
    return { state, after };
  } finally {
    await store.closeExecutions();
    rmSync(path, { recursive: true, force: true });
  }
}
function lostPending(item: AutomaticOwnerCase) {
  return (
    item.action === 'return99' ||
    (['XF200', 'XF310'].includes(item.owner) && ['normal', 'cancel'].includes(item.action))
  );
}
const observations = new Map<string, ReturnType<typeof observe>>();
function observed(imported: boolean, item: AutomaticOwnerCase) {
  const key = imported + item.case;
  if (!observations.has(key)) observations.set(key, observe(imported, item));
  return observations.get(key)!;
}
for (const item of reference.binary.laterOwnerEndings) {
  test.each([false, true])(
    `W03 later primary AR owner common controls ${item.case} imported=%s`,
    async (imported) => {
      await observed(imported, item);
    },
  );
  if (item.action === 'script-error' && item.owner !== 'XF100')
    test.fails.each([false, true])(
      `O09-1113B-27 automatic AR catch returns99 and caller continues ${item.case} imported=%s`,
      async (imported) => {
        const result = await observed(imported, item);
        expect(result.state.status).toBe('completed');
        expect(result.state.result).toEqual(item.callerReturn);
      },
    );
  if (item.action === 'script-error' && item.owner === 'XF100')
    test.fails.each([false, true])(
      `O09-1113B-49 original fatal AR list preserves live return members ${item.case} imported=%s`,
      async (imported) => {
        expect((await observed(imported, item)).state.result).toEqual(item.callerReturn);
      },
    );
  if (lostPending(item))
    test.fails.each([false, true])(
      `O09-1113B-48 original noncommitting AR close retains pending read effects ${item.case} imported=%s`,
      async (imported) => {
        const result = await observed(imported, item);
        expect(JSON.parse(String(result.state.result!.CALLER_INSIDE)).audit).toEqual(
          JSON.parse(item.callerReturn.CALLER_INSIDE).audit,
        );
      },
    );
  if (item.owner === 'XF310' && item.action === 'cancel')
    test.fails.each([false, true])(
      `O09-1113B-50 original closing AR header skips detail AS ${item.case} imported=%s`,
      async (imported) => {
        expect((await observed(imported, item)).state.result!.TRACE).toBe(item.callerReturn.TRACE);
      },
    );
}
