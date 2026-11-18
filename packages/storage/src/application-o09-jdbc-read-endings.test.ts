import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import reference from '../../../docs/inventory/driver-jdbc-read-endings-1118-reference.json';
import {
  automaticOwnerModel,
  automaticDataKeys,
} from '../../../tests/fixtures/o09-automatic-owner-endings';
import { provenanceErrors } from '../../../tools/o09-comparison';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as q } from './application-store';

type Case = (typeof reference.binary.jdbcReadEndings)[number];
test('W03 generated JDBC read failures and intact cases qualify in both originals', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  const expected = ['XF100', 'XF110', 'XF200', 'XF300', 'XF310'].flatMap((owner) =>
    [
      'control',
      'primary',
      'reference',
      ...(['XF300', 'XF310'].includes(owner) ? ['detail'] : []),
    ].flatMap((role) => ['pending', 'prefix'].map((p) => `${owner}-${role}-${p}`)),
  );
  const semantic = (items: Case[]) =>
    items.map(({ notificationStacks, exceptionTrace, rootException, ...c }) => {
      expect(rootException).toBe('');
      expect(exceptionTrace).toBe('');
      expect(notificationStacks).toHaveLength(c.notifications);
      expect(c.callerReturn.CALLER_AFTER).toBe('yes');
      expect(c.sqlState).toBe(c.missing ? '42X05' : '');
      if (c.missing)
        expect(c.closed[0]!.operations).toContain(`Table/View '${c.missing}' does not exist`);
      expect(c.callerReturn.BEFORE_REFERENCE).toBe(c.role === 'primary' ? undefined : 'yes');
      return c;
    });
  expect(reference.binary.jdbcReadEndings.map((c) => c.case)).toEqual(expected);
  expect(semantic(reference.binary.jdbcReadEndings)).toEqual(
    semantic(reference.pinned.jdbcReadEndings),
  );
});

async function observe(imported: boolean, item: Case) {
  const f = automaticOwnerModel(imported, item),
    path = mkdtempSync(join(tmpdir(), 'o09-jdbc-read-')),
    store = new ProjectStore(path),
    id = store.create({ name: 'JDBC error endings' }).id;
  const open = () => new DatabaseSync(join(path, id, 'data.sqlite3'));
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const db = open();
    const tables = f.document.tables.map((table) => ({
      id: table.id,
      physical: physicalTable(db, f.document.id, table.id),
      key: automaticDataKeys[table.id as keyof typeof automaticDataKeys],
    }));
    const renamed = tables.find((table) => table.id === item.missing);
    const retained = 'O09_JDBC_RETAINED';
    try {
      for (const { key, physical } of tables)
        for (const row of item.before[key]) {
          const entries = Object.entries(row);
          db.prepare(
            `INSERT INTO ${q(physical)} (${entries.map(([field]) => q(field)).join(',')}) VALUES (${entries.map(() => '?').join(',')})`,
          ).run(...entries.map(([, value]) => value as string | number | null));
        }
      if (renamed) {
        db.exec(`ALTER TABLE ${q(renamed.physical)} RENAME TO ${q(retained)}`);
        expect(() => db.prepare(`SELECT * FROM ${q(renamed.physical)}`).all()).toThrow(
          'no such table',
        );
      }
    } finally {
      db.close();
    }
    const snapshot = () => {
      const db = open();
      try {
        return Object.fromEntries(
          tables.map((table) => [
            table.key,
            db
              .prepare(
                `SELECT * FROM ${q(table === renamed ? retained : table.physical)} ORDER BY 1`,
              )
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
    let queryError: string | undefined;
    if (state.status === 'waiting' && state.pending!.dialog.kind === 'selection') {
      try {
        store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
      } catch (error) {
        queryError = String(error);
      }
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
    return { state, before, after, queryError, missingPhysical: renamed?.physical };
  } finally {
    await store.closeExecutions();
    rmSync(path, { recursive: true, force: true });
  }
}
const observations = new Map<string, ReturnType<typeof observe>>();
function observed(imported: boolean, item: Case) {
  const key = `${item.case}/${imported}`;
  if (!observations.has(key)) observations.set(key, observe(imported, item));
  return observations.get(key)!;
}
for (const item of reference.binary.jdbcReadEndings) {
  const dropsHealthyAudit = item.role === 'control' && ['XF200', 'XF310'].includes(item.owner);
  test.each([false, true])(
    `W03 generated JDBC read common controls ${item.case} imported=%s`,
    async (imported) => {
      const { state, before, after, queryError, missingPhysical } = await observed(imported, item);
      expect(before.pending).toEqual([]);
      expect(before.audit).toEqual([]);
      expect(after).toEqual({
        ...before,
        pending: item.missing ? (item.checkpoint ? [{ ID: 1 }] : []) : item.durable.pending,
        audit: item.missing ? [] : item.durable.audit,
      });
      if (!item.missing) {
        expect(state.status, state.error).toBe('completed');
        const native = item.callerReturn;
        const inside = JSON.parse(native.CALLER_INSIDE);
        expect(state.result).toEqual(
          dropsHealthyAudit
            ? { ...native, CALLER_INSIDE: JSON.stringify({ ...inside, audit: [] }) }
            : native,
        );
        return;
      }
      expect(missingPhysical).toBeTruthy();
      const message = `no such table: ${missingPhysical}`;
      if (item.owner === 'XF100') {
        expect(queryError).toBe(`Error: ${message}`);
        expect(state.status, state.error).toBe('completed');
        expect(state.result).toEqual({
          ...item.parameters,
          RETURN_CODE: '99',
          RETURN_MESSAGE: message,
          CALLER_INSIDE: JSON.stringify({ pending: item.checkpoint ? [1] : [], audit: [] }),
          CALLER_AFTER: 'yes',
        });
      } else {
        expect(state.status).toBe('failed');
        // Native export reimports the function caption as the execute-script name.
        expect(state.error).toMatch(/^AE_ROOT \/ [^:]+: /);
        expect(state.error?.slice((state.error.indexOf(': ') ?? -2) + 2)).toBe(message);
        expect(state.result).toBeUndefined();
      }
    },
  );
  if (item.missing)
    test.fails.each([false, true])(
      `O09-1113B-55 generated SQL missing relation follows native outcome ${item.case} imported=%s`,
      async (imported) => {
        const { state, after } = await observed(imported, item);
        expect({
          status: state.status,
          map: state.result,
          pending: after.pending,
          audit: after.audit,
        }).toEqual({
          status: 'completed',
          map: item.callerReturn,
          pending: item.durable.pending,
          audit: item.durable.audit,
        });
      },
    );
  if (dropsHealthyAudit)
    test.fails.each([false, true])(
      `O09-1113B-48 intact JDBC read leaves caller-visible audit ${item.case} imported=%s`,
      async (imported) => {
        const { state } = await observed(imported, item);
        expect(JSON.parse(String(state.result!.CALLER_INSIDE)).audit).toEqual(
          JSON.parse(item.callerReturn.CALLER_INSIDE).audit,
        );
      },
    );
}
