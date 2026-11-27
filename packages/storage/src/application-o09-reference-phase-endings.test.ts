import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import reference from '../../../docs/inventory/driver-reference-phase-endings-1118-reference.json';
import detail from '../../../docs/inventory/driver-detail-reference-endings-1118-reference.json';
import {
  automaticOwnerModel,
  automaticDataKeys,
} from '../../../tests/fixtures/o09-automatic-owner-endings';
import { o09PublicHost } from '../../../tests/fixtures/o09-public-host';
import { provenanceErrors } from '../../../tools/o09-comparison';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as q } from './application-store';

type Case = (
  | typeof reference.binary.referencePhaseEndings
  | typeof detail.binary.detailReferenceEndings
)[number];
function caseId(owner: string, phase: string, action: string, prefix: boolean) {
  return `${owner}-${phase.replace('(', '-').replace(')', '').replace(/-$/, '')}-${action}-${prefix ? 'prefix' : 'pending'}`;
}

test('W02 actual reference and entry AS phase product and both originals qualify', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  const expected = ['XF100', 'XF110', 'XF200', 'XF300', 'XF310'].flatMap((owner) =>
    ['BR(HR)', 'AR(HR)', 'AR()', ...(['XF300', 'XF310'].includes(owner) ? ['AS()'] : [])].flatMap(
      (phase) =>
        [
          'normal',
          'script-error',
          'cancel',
          'return99',
          ...(phase === 'AS()' ? [] : ['miss']),
        ].flatMap((action) => [false, true].map((prefix) => caseId(owner, phase, action, prefix))),
    ),
  );
  const semantic = (cases: Case[]) =>
    cases.map(({ exceptionTrace, rootException, notificationStacks, ...item }) => {
      expect(rootException).toBe('');
      expect(notificationStacks).toHaveLength(item.notifications);
      if (item.action === 'script-error') {
        expect(exceptionTrace).toContain('reference phase read failure');
        expect(item.childReturn.RETURN_CODE).toBe('99');
      } else expect(exceptionTrace).toBe('');
      expect(item.callerReturn.CALLER_AFTER).toBe('yes');
      expect(item.callerReturn.BODY_BEFORE).toBe(
        item.action === 'miss' && item.phase === 'AR(HR)' ? undefined : 'yes',
      );
      expect(item.callerReturn.REF_VALUE).toBe(
        item.phase === 'BR(HR)' || (item.action === 'miss' && item.phase === 'AR(HR)')
          ? undefined
          : item.action === 'miss'
            ? ''
            : 'reference',
      );
      return item;
    });
  expect(reference.binary.referencePhaseEndings.map((item) => item.case).sort()).toEqual(
    expected.sort(),
  );
  expect(semantic(reference.binary.referencePhaseEndings)).toEqual(
    semantic(reference.pinned.referencePhaseEndings),
  );
});

async function observe(imported: boolean, item: Case, lane: 'legacy' | 'public') {
  let host: ReturnType<typeof o09PublicHost> | undefined;
  const f = automaticOwnerModel(imported, item),
    path = mkdtempSync(join(tmpdir(), 'o09-reference-phase-')),
    store = new ProjectStore(path),
    id = store.create({ name: 'Reference phase endings' }).id;
  const open = () => new DatabaseSync(join(path, id, 'data.sqlite3'));
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const db = open();
    try {
      for (const table of f.document.tables) {
        const key = automaticDataKeys[table.id as keyof typeof automaticDataKeys];
        for (const row of item.before[key]) {
          const entries = Object.entries(row);
          db.prepare(
            `INSERT INTO ${q(physicalTable(db, f.document.id, table.id))} (${entries.map(([field]) => q(field)).join(',')}) VALUES (${entries.map(() => '?').join(',')})`,
          ).run(...entries.map(([, value]) => value as string | number | null));
        }
      }
    } finally {
      db.close();
    }
    const snapshot = () => {
      const db = open();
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
    if (lane === 'public') {
      host = o09PublicHost(store, id);
      const state = await host.start('AE_ROOT', item.parameters);
      return { state, before, after: snapshot(), queryError: undefined };
    }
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
    return { state, before, after, queryError };
  } finally {
    try {
      await store.closeExecutions();
    } finally {
      host?.closeRecovery();
      rmSync(path, { recursive: true, force: true });
    }
  }
}

function fatal(item: Case) {
  return item.action === 'script-error';
}
function callerAuditCases(item: Case) {
  return (
    item.action === 'return99' ||
    (['XF200', 'XF310'].includes(item.owner) &&
      !fatal(item) &&
      !(item.action === 'miss' && item.phase === 'AR(HR)'))
  );
}
function closesBeforeDetail(item: Case) {
  return item.owner === 'XF310' && item.action === 'cancel' && item.phase !== 'AS()';
}
const observed = new Map<string, ReturnType<typeof observe>>();
function result(imported: boolean, item: Case) {
  const id = JSON.stringify([item.case, imported, item.definitionXml]);
  if (!observed.has(id)) observed.set(id, observe(imported, item, 'legacy'));
  return observed.get(id)!;
}
test('W02 detail reference phase product qualifies in both originals', () => {
  expect(provenanceErrors('.', detail)).toEqual([]);
  expect(detail.originalFilesUnchanged).toBe(true);
  const expected = ['XF300', 'XF310'].flatMap((owner) =>
    ['BR()', 'BR(DR)', 'AR(DR)', 'AR()'].flatMap((phase) =>
      ['normal', 'script-error', 'cancel', 'return99', 'miss'].flatMap((action) =>
        [false, true].map((prefix) => caseId(owner, phase, action, prefix)),
      ),
    ),
  );
  const semantic = (items: typeof detail.binary.detailReferenceEndings) =>
    items.map(({ exceptionTrace, rootException, notificationStacks, ...item }) => {
      expect(rootException).toBe('');
      expect(notificationStacks).toHaveLength(item.notifications);
      expect(item.callerReturn.CALLER_AFTER).toBe('yes');
      expect(item.callerReturn.BODY_BEFORE).toBe(
        item.phase === 'AR(DR)' && item.action === 'miss' ? undefined : 'yes',
      );
      if (item.action === 'script-error')
        expect(exceptionTrace).toContain('reference phase read failure');
      else expect(exceptionTrace).toBe('');
      return item;
    });
  expect(detail.binary.detailReferenceEndings.map((item) => item.case)).toEqual(expected);
  expect(semantic(detail.binary.detailReferenceEndings)).toEqual(
    semantic(detail.pinned.detailReferenceEndings),
  );
});
for (const item of detail.binary.detailReferenceEndings) {
  const callerDetailAudit =
    item.action === 'return99' ||
    (item.owner === 'XF310' &&
      !fatal(item) &&
      !(item.action === 'miss' && item.phase === 'AR(DR)'));
  test.each([false, true])(
    `W02 detail reference phases common controls ${item.case} imported=%s`,
    async (imported) => {
      const { state, before, after } = await result(imported, item);
      const sourceData = (data: Case['before'] | Case['durable']) =>
        Object.fromEntries(Object.entries(data).filter(([key]) => key !== 'rows'));
      expect(before).toEqual(sourceData(item.before));
      expect(after).toEqual(sourceData(item.durable));
      expect(state.status, state.error).toBe('completed');
      // Legacy XF310 recovers the common rows/diagnostic, but the full Map
      // counterpart belongs to the configured-host reader below.
      if (!fatal(item) || item.owner !== 'XF310') expect(state.result).toEqual(item.callerReturn);
      if (fatal(item)) {
        expect(state.logs.join('\n')).toContain(`/${item.phase}]`);
        expect(state.logs.join('\n')).toContain('reference phase read failure');
      }
    },
  );
  const assertDetailCatch = async (imported: boolean) => {
    const { state } = await result(imported, item);
    expect(state.status).toBe('completed');
    expect(state.result).toEqual(item.callerReturn);
  };
  if (fatal(item) && item.owner === 'XF300')
    test.each([false, true])(
      `O09-1113B-27 XF300 detail reference catch returns to caller ${item.case} imported=%s`,
      assertDetailCatch,
    );
  if (fatal(item) && item.owner === 'XF310')
    test.each([false, true])(
      `O09-1113B-27 XF310 detail reference catch returns to caller ${item.case} imported=%s`,
      async (imported) => {
        const { state, before, after } = await observe(imported, item, 'public');
        const sourceData = (data: Case['before'] | Case['durable']) =>
          Object.fromEntries(Object.entries(data).filter(([key]) => key !== 'rows'));
        expect(before).toEqual(sourceData(item.before));
        expect(after).toEqual(sourceData(item.durable));
        expect(state.status, JSON.stringify(state)).toBe('completed');
        expect(state.pending).toBeUndefined();
        expect(state.error).toBeUndefined();
        expect(state.commits).toBe(item.case.endsWith('-prefix') ? 1 : 0);
        expect(state.errorDiagnostics).toEqual([
          expect.stringContaining('reference phase read failure'),
        ]);
        // Includes return99, full ordered TRACE, BODY_BEFORE and caller-inside pending/audit.
        expect(state.result).toEqual(item.callerReturn);
      },
    );
  if (callerDetailAudit)
    test.each([false, true])(
      `O09-1113B-48 detail reference leaves caller-visible audit ${item.case} imported=%s`,
      async (imported) => {
        const { state } = await result(imported, item);
        expect(JSON.parse(String(state.result!.CALLER_INSIDE)).audit).toEqual(
          JSON.parse(item.callerReturn.CALLER_INSIDE).audit,
        );
      },
    );
}
for (const item of reference.binary.referencePhaseEndings) {
  test.each([false, true])(
    `W02 reference phases actual common controls ${item.case} imported=%s`,
    async (imported) => {
      const { state, before, after, queryError } = await result(imported, item);
      expect(after).toEqual({
        ...before,
        pending: item.durable.pending,
        audit: item.durable.audit,
      });
      expect(before.pending).toEqual([]);
      expect(before.audit).toEqual([]);
      expect(state.status, state.error).toBe('completed');
      if (fatal(item)) {
        if (item.owner === 'XF100') expect(queryError).toContain('reference phase read failure');
        expect(state.logs.join('\n')).toContain('reference phase read failure');
        expect(state.logs.join('\n')).toContain(`/${item.phase}]`);
      }
      expect(state.result).toEqual(item.callerReturn);
    },
  );
  if (fatal(item) && item.owner !== 'XF100')
    test.each([false, true])(
      `O09-1113B-27 reference phase catch returns99 and caller continues ${item.case} imported=%s`,
      async (imported) => {
        const { state } = await result(imported, item);
        expect(state.status).toBe('completed');
        expect(state.result).toEqual(item.callerReturn);
      },
    );
  if (fatal(item) && item.owner === 'XF100')
    test.each([false, true])(
      `O09-1113B-49 fatal reference phase preserves live list map ${item.case} imported=%s`,
      async (imported) => {
        expect((await result(imported, item)).state.result).toEqual(item.callerReturn);
      },
    );
  if (callerAuditCases(item))
    test.each([false, true])(
      `O09-1113B-48 reference phase noncommitting close preserves pending effects ${item.case} imported=%s`,
      async (imported) => {
        const { state } = await result(imported, item);
        expect(JSON.parse(String(state.result!.CALLER_INSIDE)).audit).toEqual(
          JSON.parse(item.callerReturn.CALLER_INSIDE).audit,
        );
      },
    );
  if (closesBeforeDetail(item))
    test.each([false, true])(
      `O09-1113B-50 closing reference phase skips detail and AS ${item.case} imported=%s`,
      async (imported) => {
        expect((await result(imported, item)).state.result!.TRACE).toBe(item.callerReturn.TRACE);
      },
    );
}
