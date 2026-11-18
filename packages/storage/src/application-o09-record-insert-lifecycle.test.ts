import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { newDocument, newFunction, type ModelDocument, type RecordDialog } from '@xtea/model';
import {
  applicationFromLegacy,
  importLegacyFiles,
  exportRuntimeFunctionsXml,
} from '@xtea/legacy-import';
import reference from '../../../docs/inventory/driver-record-insert-lifecycle-1118-reference.json';
import { provenanceErrors } from '../../../tools/o09-comparison';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as q } from './application-store';
type Case = (typeof reference.binary.recordInsertLifecycle)[number];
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
    name: 'Record lifecycle',
    files: [{ name: 'record.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
}
function model(imported: boolean, item: Case) {
  let document = Object.assign(
    newDocument('runtime', 'RecordLifecycle', 'Record lifecycle'),
    clean(parse(item.definitionXml)),
  ) as ModelDocument;
  const root = newFunction('RP_ROOT', document.tables[0]!, 'XF000');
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
const roles = { RP_ROWS: 'rows', RP_PENDING: 'pending', RP_AUDIT: 'audit' } as const;
test('W14 actual record COPY continuation and real successor lifecycle qualify', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  expect(reference.binary.recordInsertLifecycle).toEqual(reference.pinned.recordInsertLifecycle);
  const expected = ['add', 'copy'].flatMap((mode) =>
    [
      'single',
      'continue-exit',
      'continue-twice',
      'after-normal',
      'after-code99',
      'after-throw',
      'after-commit-throw',
    ].flatMap((flow) => ['pending', 'prefix'].map((p) => mode + '-' + flow + '-' + p)),
  );
  const actual = reference.binary.recordInsertLifecycle.map((c) => c.case);
  expect(new Set(actual).size).toBe(28);
  expect([...actual].sort()).toEqual([...expected].sort());
  for (const c of reference.binary.recordInsertLifecycle) {
    expect(c.callerReturn.RETURN_CODE).toBe('10');
    expect(c.callerReturn.CALLER_AFTER).toBe('yes');
    expect(c.durable.pending).toEqual([{ ID: 7 }]);
    expect(c.durable.rows[0]).toEqual(c.before.rows[0]);
    expect(c.calls).toHaveLength(c.flow.startsWith('after-') ? 2 : 1);
    expect(c.callerReturn.CALLER_AUDIT_COUNT).toBe(
      ['after-normal', 'after-commit-throw'].includes(c.flow) ? 1 : 0,
    );
    if (['after-normal', 'after-code99'].includes(c.flow)) expect(c.notifications).toBe(0);
    if (c.flow.startsWith('after-')) {
      expect(c.calls[1]!.parameters).toEqual({ ID: '2' });
      expect(c.successorReturn!.RETURN_CODE).toBe(c.flow === 'after-normal' ? '00' : '99');
      expect(c.stages.find((s) => s.stage === 'first-insert')!.choice).toBeNull();
    }
  }
});
async function observe(imported: boolean, item: Case) {
  const f = model(imported, item),
    path = mkdtempSync(join(tmpdir(), 'o09-record-lifecycle-')),
    store = new ProjectStore(path),
    id = store.create({ name: 'Record insert lifecycle' }).id;
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const db = new DatabaseSync(join(path, id, 'data.sqlite3'));
    try {
      for (const table of f.document.tables)
        for (const row of item.before[roles[table.id as keyof typeof roles]]) {
          const fields = Object.keys(row);
          db.prepare(
            `INSERT INTO ${q(physicalTable(db, f.document.id, table.id))}(${fields.map(q).join(',')}) VALUES(${fields.map(() => '?').join(',')})`,
          ).run(...Object.values(row));
        }
    } finally {
      db.close();
    }
    const snapshot = () => {
      const db = new DatabaseSync(join(path, id, 'data.sqlite3'));
      try {
        return Object.fromEntries(
          f.document.tables.map((table) => [
            roles[table.id as keyof typeof roles],
            db
              .prepare(`SELECT * FROM ${q(physicalTable(db, f.document.id, table.id))} ORDER BY ID`)
              .all(),
          ]),
        );
      } finally {
        db.close();
      }
    };
    expect(snapshot()).toEqual(item.before);
    let state = await store.startExecution(
      id,
      'RP_ROOT',
      { requestId: randomUUID(), definitionRevision: 1, parameters: item.parameters },
      'owner',
    );
    expect(state.pending!.dialog.kind).toBe('record');
    if (item.mode === 'copy') {
      expect((state.pending!.dialog as RecordDialog).values['RP_ROWS.LABEL']).toBe('source');
      state = await store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: false, action: 'copy', values: {} },
        'owner',
      );
      expect((state.pending!.dialog as RecordDialog).mode).toBe('COPY');
    }
    state = await store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        action: 'save',
        values: { 'RP_ROWS.ID': '2', 'RP_ROWS.LABEL': 'first' },
      },
      'owner',
    );
    const first = structuredClone(state),
      firstData = snapshot();
    if (state.status === 'waiting' && state.pending!.dialog.kind === 'option') {
      expect(item.flow.startsWith('continue-') || item.flow.startsWith('after-')).toBe(true);
      expect(state.pending!.dialog.title).toBe(
        item.flow.startsWith('after-') ? '登録後の処理' : '続けて登録',
      );
      state = await store.replyExecution(
        id,
        state.id,
        {
          stepId: state.pending!.stepId,
          cancel: false,
          choice: item.flow === 'continue-twice' ? 1 : 0,
          values: {},
        },
        'owner',
      );
      if (item.flow === 'continue-twice') {
        expect(state.pending!.dialog.kind).toBe('record');
        expect((state.pending!.dialog as unknown as RecordDialog).values['RP_ROWS.LABEL']).toBe(
          'first',
        );
        state = await store.replyExecution(
          id,
          state.id,
          {
            stepId: state.pending!.stepId,
            cancel: false,
            action: 'save',
            values: { 'RP_ROWS.ID': '3', 'RP_ROWS.LABEL': 'second' },
          },
          'owner',
        );
        expect(state.pending!.dialog.kind).toBe('option');
        state = await store.replyExecution(
          id,
          state.id,
          { stepId: state.pending!.stepId, cancel: false, choice: 0, values: {} },
          'owner',
        );
      }
    }
    const after = snapshot();
    expect(state.status, JSON.stringify(state)).toBe('completed');
    // ID remains finding28, and the no-commit/code99 successor pending effect remains finding48.
    // Neither protected difference is coerced into the matching map/data projection.
    const common = ({ ID: _id, CALLER_AUDIT_COUNT: _audit, ...value }: Record<string, unknown>) =>
      value;
    expect(common(state.result!)).toEqual(common(item.callerReturn));
    expect(after).toEqual(item.durable);
    expect(firstData.rows).toEqual(item.stages.find((s) => s.stage === 'first-insert')!.data!.rows);
    expect(firstData.pending).toEqual([{ ID: 7 }]);
    expect(typeof state.result!.ID).toBe('string');
    expect(Number(state.result!.ID)).toBe(item.callerReturn.ID);
    if (item.flow !== 'after-normal')
      expect(state.result!.CALLER_AUDIT_COUNT).toBe(item.callerReturn.CALLER_AUDIT_COUNT);
    if (item.flow === 'continue-twice') expect(first.pending!.dialog.kind).toBe('option');
    return { state, first, firstData, after };
  } finally {
    await store.closeExecutions();
    rmSync(path, { recursive: true, force: true });
  }
}
const observations = new Map<string, ReturnType<typeof observe>>();
function observation(imported: boolean, item: Case) {
  const key = item.case + imported;
  if (!observations.has(key)) observations.set(key, observe(imported, item));
  return observations.get(key)!;
}
for (const item of reference.binary.recordInsertLifecycle) {
  test.each([false, true])(
    `W14 actual record insert lifecycle shared map trace data and input controls ${item.case} imported=%s`,
    async (imported) => {
      await observation(imported, item);
    },
  );
  test.fails.each([false, true])(
    `O09-1113B-28 desired native numeric inserted key in complete return map ${item.case} imported=%s`,
    async (imported) => {
      const actual = await observation(imported, item);
      expect(actual.state.result!.ID).toEqual(item.callerReturn.ID);
    },
  );
  if (item.flow === 'after-normal')
    test.fails.each([false, true])(
      `O09-1113B-48 desired native successor pending SQL visible to continuing caller ${item.case} imported=%s`,
      async (imported) => {
        const actual = await observation(imported, item);
        expect(actual.state.result!.CALLER_AUDIT_COUNT).toEqual(
          item.callerReturn.CALLER_AUDIT_COUNT,
        );
      },
    );
  if (['after-normal', 'after-code99'].includes(item.flow)) {
    test.fails.each([false, true])(
      `O09-1113B-54 desired native no extra notice after nonthrowing successor ${item.case} imported=%s`,
      async (imported) => {
        const actual = await observation(imported, item);
        expect(actual.first.status).toBe('completed');
      },
    );
  }
}
