import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  newDocument,
  newFunction,
  type ModelDocument,
  type AggregateDialog,
  type AggregateWrite,
} from '@xtea/model';
import {
  applicationFromLegacy,
  importLegacyFiles,
  exportRuntimeFunctionsXml,
} from '@xtea/legacy-import';
import reference from '../../../docs/inventory/driver-mixed-write-endings-1118-reference.json';
import { provenanceErrors } from '../../../tools/o09-comparison';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as q } from './application-store';
type Case = (typeof reference.binary.mixedWriteEndings)[number];
const clean = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(clean)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.entries(v)
            .filter(
              ([k]) => !['sourceTree', 'sourceId', 'sourceFileId', 'sourceNodeId'].includes(k),
            )
            .map(([k, x]) => [k, clean(x)]),
        )
      : v;
function parse(xml: string) {
  const { bundle, sources } = importLegacyFiles({
    name: 'Mixed writes',
    files: [{ name: 'mixed.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
}
function model(imported: boolean, item: Case) {
  let document = Object.assign(
    newDocument('runtime', 'MixedWrites', 'Mixed writes'),
    clean(parse(item.definitionXml)),
  ) as ModelDocument;
  const root = newFunction('MW_ROOT', document.tables[0]!, 'XF000');
  root.table = '';
  root.fields = [];
  root.columns = [];
  root.filters = [];
  root.scripts = [
    {
      id: 'execute',
      name: 'execute',
      event: 'execute',
      phase: '',
      attributes: {},
      text: item.rootScript,
    },
  ];
  document.functions.push(root);
  document.menus = [{ id: 'MAIN', name: 'Main', functions: document.functions.map((f) => f.id) }];
  if (imported) document = parse(exportRuntimeFunctionsXml(document));
  return {
    document,
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
  };
}
const roles = {
  RE_HEAD: 'header',
  RE_LOOK: 'lookup',
  RE_ROWS: 'rows',
  RE_NOTES: 'notes',
  MW_PENDING: 'pending',
  MW_AUDIT: 'audit',
} as const;
test('W03 XF310 actual generated write and automatic phase endings qualify', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  const semantic = (cases: typeof reference.binary.mixedWriteEndings) =>
    cases.map(({ exceptionTrace, notificationStacks, ...v }) => {
      expect(typeof exceptionTrace).toBe('string');
      expect(Array.isArray(notificationStacks)).toBe(true);
      return v;
    });
  expect(semantic(reference.binary.mixedWriteEndings)).toEqual(
    semantic(reference.pinned.mixedWriteEndings),
  );
  const expected = [
    'normal-update',
    'normal-insert',
    'header-BU',
    'detail-BU',
    'detail-AU',
    'header-AU',
    'detail-BC',
    'detail-AC',
  ].flatMap((phase) =>
    (phase.startsWith('normal') ? ['normal'] : ['script-error', 'cancel', 'return99']).flatMap(
      (action) => ['pending', 'prefix'].map((state) => phase + '-' + action + '-' + state),
    ),
  );
  const actual = reference.binary.mixedWriteEndings.map((c) => c.case);
  expect(new Set(actual).size).toBe(40);
  expect([...actual].sort()).toEqual([...expected].sort());
  for (const c of reference.binary.mixedWriteEndings) {
    expect(c.callerReturn.CALLER_AFTER).toBe('yes');
    if (!c.phase.startsWith('normal')) expect(c.childReturn.WRITE_BEFORE).toBe('yes');
    if (c.action === 'script-error') expect(c.notifications).toBeGreaterThan(0);
  }
});
async function observe(imported: boolean, item: Case) {
  const f = model(imported, item),
    path = mkdtempSync(join(tmpdir(), 'o09-mixed-write-')),
    store = new ProjectStore(path),
    id = store.create({ name: 'Mixed write endings' }).id;
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const db = new DatabaseSync(join(path, id, 'data.sqlite3'));
    try {
      for (const table of f.document.tables) {
        const key = roles[table.id as keyof typeof roles];
        for (const row of item.before[key]) {
          const fields = Object.keys(row);
          db.prepare(
            `INSERT INTO ${q(physicalTable(db, f.document.id, table.id))}(${fields.map(q).join(',')}) VALUES(${fields.map(() => '?').join(',')})`,
          ).run(...Object.values(row));
        }
      }
    } finally {
      db.close();
    }
    const snapshot = () => {
      const db = new DatabaseSync(join(path, id, 'data.sqlite3'));
      try {
        return Object.fromEntries(
          f.document.tables.map((table) => {
            const fields = table.fields.filter((f) => !f.virtual).map((f) => f.id);
            return [
              roles[table.id as keyof typeof roles],
              db
                .prepare(
                  `SELECT ${fields.map(q).join(',')} FROM ${q(physicalTable(db, f.document.id, table.id))} ORDER BY ${table.keys[0]!.fields.map(q).join(',')}`,
                )
                .all(),
            ];
          }),
        );
      } finally {
        db.close();
      }
    };
    expect(snapshot()).toEqual(item.before);
    let state = await store.startExecution(
      id,
      'MW_ROOT',
      { requestId: randomUUID(), definitionRevision: 1, parameters: item.parameters },
      'owner',
    );
    expect(state.pending!.dialog.kind, JSON.stringify(state)).toBe('aggregate');
    const dialog = state.pending!.dialog as AggregateDialog;
    expect(dialog.snapshot.rows).toHaveLength(1);
    expect(dialog.snapshot.header.values['RE_HEAD.TRACE']).toBe(item.stages[0]!.state.trace);
    const request: AggregateWrite = {
      definitionRevision: 1,
      key: dialog.snapshot.header.key,
      revision: dialog.snapshot.revision,
      header: { LABEL: 'edited-header' },
      rows: dialog.snapshot.rows.map((row) => ({
        operation: 'update',
        key: row.key,
        revision: row.revision,
        values: { LABEL: 'edited' },
      })),
    };
    if (item.insert) {
      const rowId = randomUUID(),
        values = { SEQ: '3', LOOK_ID: 'known', LABEL: 'new' };
      request.rows.push({ operation: 'create', rowId, values });
      state = await store.replyExecution(
        id,
        state.id,
        {
          stepId: state.pending!.stepId,
          cancel: false,
          values: {},
          action: 'aggregateRow',
          aggregate: request,
          row: { rowId, version: 1, values, header: request.header },
        },
        'owner',
      );
    }
    if (
      state.status === 'waiting' &&
      !(item.phase === 'detail-BC' && item.action === 'script-error')
    )
      state = await store.replyExecution(
        id,
        state.id,
        {
          stepId: state.pending!.stepId,
          cancel: false,
          values: {},
          action: 'save',
          aggregate: request,
        },
        'owner',
      );
    const observed = structuredClone(state),
      beforeCleanup = snapshot();
    if (state.status === 'waiting') await store.cancelExecution(id, state.id, 'owner');
    const after = snapshot();
    if (item.action === 'script-error') {
      expect(observed.status).toBe('waiting');
      expect(observed.pending!.dialog.kind).toBe('aggregate');
      expect(JSON.stringify(observed.pending)).toContain('actual mixed write ' + item.phase);
      expect(after).toEqual(item.durable);
    } else {
      expect(observed.status, JSON.stringify(observed)).toBe('completed');
      if (cancelCode(item)) {
        const { RETURN_CODE, ...actual } = observed.result!;
        const { RETURN_CODE: nativeCode, ...expected } = item.callerReturn;
        expect(actual).toEqual(expected);
        expect(RETURN_CODE).toBe('21');
        expect(nativeCode).toBe('20');
      } else expect(observed.result).toEqual(item.callerReturn);
      if (bcData(item)) {
        const { audit, ...actual } = after;
        const { audit: nativeAudit, ...expected } = item.durable;
        expect(actual).toEqual(expected);
        expect(Array.isArray(audit)).toBe(true);
        expect(nativeAudit).toEqual([{ ID: 2 }]);
      } else expect(after).toEqual(item.durable);
    }
    return { state: observed, beforeCleanup, after };
  } finally {
    await store.closeExecutions();
    rmSync(path, { recursive: true, force: true });
  }
}
function cancelCode(item: Case) {
  return item.action === 'cancel' && item.phase !== 'detail-BC';
}
function bcData(item: Case) {
  return item.action === 'return99' && item.phase === 'detail-BC';
}
const observations = new Map<string, ReturnType<typeof observe>>();
function observed(imported: boolean, item: Case) {
  const key = imported + item.case;
  if (!observations.has(key)) observations.set(key, observe(imported, item));
  return observations.get(key)!;
}
for (const item of reference.binary.mixedWriteEndings) {
  test.each([false, true])(
    `W03 generated mixed write common controls ${item.case} imported=%s`,
    async (imported) => {
      await observed(imported, item);
    },
  );
  if (item.action === 'script-error')
    test.fails.each([false, true])(
      `O09-1113B-51 original write error closes and caller resumes ${item.case} imported=%s`,
      async (imported) => {
        const result = await observed(imported, item);
        expect(result.state.status).toBe('completed');
        expect(result.state.result).toEqual(item.callerReturn);
      },
    );
  if (bcData(item))
    test.fails.each([false, true])(
      `O09-1113B-52 original new-row BC SQL survives preparation ${item.case} imported=%s`,
      async (imported) => {
        expect((await observed(imported, item)).after.audit).toEqual(item.durable.audit);
      },
    );
  if (cancelCode(item))
    test.fails.each([false, true])(
      `O09-1113B-53 original cancelled write reports20 ${item.case} imported=%s`,
      async (imported) => {
        expect((await observed(imported, item)).state.result!.RETURN_CODE).toBe(
          item.callerReturn.RETURN_CODE,
        );
      },
    );
}
