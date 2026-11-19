import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import type { AggregateDialog, AggregateWrite } from '@xtea/model';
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

async function observe(imported: boolean, item: Case, repair = false) {
  const f = automaticOwnerModel(imported, item),
    path = mkdtempSync(join(tmpdir(), 'o09-jdbc-read-')),
    store = new ProjectStore(path),
    id = store.create({ name: 'JDBC error endings' }).id;
  const open = () => new DatabaseSync(join(path, id, 'data.sqlite3'));
  try {
    if (repair) {
      // A clean top-level offer parks its writer connection, allowing the
      // observer to restore the disposable relation before the same run reloads.
      f.document.functions
        .find((fn) => fn.id === f.target)!
        .buttons.push({ action: 'UPDATE', caption: 'Save', number: '1', position: 0 });
      for (const t of f.document.tables)
        for (const rule of t.scripts)
          rule.text = rule.text.replace(
            'instance.createTableOperator("INSERT INTO AE_AUDIT (ID) VALUES(2)").execute();',
            '',
          );
    }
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
    let stillMissing = true;
    const snapshot = () => {
      const db = open();
      try {
        return Object.fromEntries(
          tables.map((table) => [
            table.key,
            db
              .prepare(
                `SELECT * FROM ${q(stillMissing && table === renamed ? retained : table.physical)} ORDER BY 1`,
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
      repair ? f.target : 'AE_ROOT',
      { requestId: randomUUID(), definitionRevision: 1, parameters: item.parameters },
      'owner',
    );
    if (repair) {
      const dialog = () => state.pending!.dialog as AggregateDialog;
      const aggregate = (): AggregateWrite => ({
        key: dialog().snapshot.header.key,
        revision: dialog().snapshot.revision,
        definitionRevision: 1,
        header: { LABEL: 'after repair' },
        rows: dialog().snapshot.rows.map((row) => ({
          operation: 'update',
          key: row.key,
          revision: row.revision,
          values: {},
        })),
      });
      const reply = (action: 'save' | 'aggregateReload') =>
        store.replyExecution(
          id,
          state.id,
          {
            stepId: state.pending!.stepId,
            cancel: false,
            values: {},
            action,
            ...(action === 'save' ? { aggregate: aggregate() } : {}),
          },
          'owner',
        );
      expect(dialog().kind).toBe('aggregate');
      expect(dialog().snapshot.rows).toEqual([]);
      expect(state.logs).toContain(`no such table: ${renamed!.physical}`);
      expect(() => reply('save')).toThrow('UPDATE ボタンは無効');
      expect(snapshot()).toEqual(before);
      const writer = open();
      try {
        writer.exec(`ALTER TABLE ${q(retained)} RENAME TO ${q(renamed!.physical)}`);
      } finally {
        writer.close();
      }
      stillMissing = false;
      state = await reply('aggregateReload');
      expect(dialog().snapshot.rows).toHaveLength(1);
      expect(dialog().operations!.save).toBe(true);
      expect(state.logs).toContain(`no such table: ${renamed!.physical}`);
      state = await reply('save');
      expect(state.status, state.error).toBe('completed');
      expect(state.result?.RETURN_CODE).toBe('20');
      expect(snapshot().header).toEqual(
        item.before.header.map((row) => ({ ...row, LABEL: 'after repair' })),
      );
    }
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
test.each([false, true])(
  'FIX-1118d RV-04 degraded XF310 refuses writes until successful reread imported=%s',
  async (imported) => {
    const item = reference.binary.jdbcReadEndings.find(
      (row) => row.case === 'XF310-detail-pending',
    )!;
    await observe(imported, item, true);
  },
);
const observations = new Map<string, ReturnType<typeof observe>>();
function observed(imported: boolean, item: Case) {
  const key = `${item.case}/${imported}`;
  if (!observations.has(key)) observations.set(key, observe(imported, item));
  return observations.get(key)!;
}
for (const item of reference.binary.jdbcReadEndings) {
  const retainsHealthyAudit = item.role === 'control' && ['XF200', 'XF310'].includes(item.owner);
  test.each([false, true])(
    `W03 generated JDBC read common controls ${item.case} imported=%s`,
    async (imported) => {
      const { state, before, after, queryError, missingPhysical } = await observed(imported, item);
      expect(before.pending).toEqual([]);
      expect(before.audit).toEqual([]);
      // Captures also include unused empty relations not declared by every owner.
      expect(after).toEqual(
        Object.fromEntries(
          Object.keys(before).map((key) => [key, item.durable[key as keyof typeof item.durable]]),
        ),
      );
      if (!item.missing) {
        expect(state.status, state.error).toBe('completed');
        expect(state.result).toEqual(item.callerReturn);
        return;
      }
      expect(missingPhysical).toBeTruthy();
      expect(queryError).toBeUndefined();
      expect(state.logs).toContain(`no such table: ${missingPhysical}`);
    },
  );
  if (item.missing)
    test.each([false, true])(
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
  if (retainsHealthyAudit)
    test.each([false, true])(
      `O09-1113B-48 intact JDBC read leaves caller-visible audit ${item.case} imported=%s`,
      async (imported) => {
        const { state } = await observed(imported, item);
        expect(JSON.parse(String(state.result!.CALLER_INSIDE)).audit).toEqual(
          JSON.parse(item.callerReturn.CALLER_INSIDE).audit,
        );
      },
    );
}
