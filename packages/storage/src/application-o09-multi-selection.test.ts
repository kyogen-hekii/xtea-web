import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { newDocument, newFunction, type ModelDocument } from '@xtea/model';
import {
  applicationFromLegacy,
  importLegacyFiles,
  exportRuntimeFunctionsXml,
} from '@xtea/legacy-import';
import reference from '../../../docs/inventory/driver-multi-selection-1118-reference.json';
import { provenanceErrors } from '../../../tools/o09-comparison';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as q } from './application-store';
type Case = (typeof reference.binary.multiSelection)[number];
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
    name: 'Multi selection',
    files: [{ name: 'multi.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
}
function model(imported: boolean, item: Case) {
  let document = Object.assign(
    newDocument('runtime', 'MultiSelection', 'Multi selection'),
    clean(parse(item.definitionXml)),
  ) as ModelDocument;
  const root = newFunction('MR_ROOT', document.tables[0]!, 'XF000');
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
test('W14 actual multi-row construction checkbox return and caller lifecycle qualify', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  expect(reference.binary.multiSelection).toEqual(reference.pinned.multiSelection);
  expect(reference.binary.multiSelection).toHaveLength(24);
  for (const c of reference.binary.multiSelection) {
    expect(c.before).toEqual(c.after);
    expect(c.durablePending).toEqual([{ ID: 7 }]);
    expect(c.durableAudit).toEqual([{ ID: 2 }]);
    expect(c.callerReturn.CALLER_AFTER).toBe('yes');
    if (c.action === 'none') {
      expect(c.stages).toHaveLength(1);
      expect(c.stages[0]!.state.returnEnabled).toBe(false);
    }
  }
});
async function observe(imported: boolean, item: Case) {
  const f = model(imported, item),
    path = mkdtempSync(join(tmpdir(), 'o09-multi-selection-')),
    store = new ProjectStore(path),
    id = store.create({ name: 'Multi selection' }).id;
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const db = new DatabaseSync(join(path, id, 'data.sqlite3'));
    try {
      for (const row of item.before) {
        const fields = Object.keys(row);
        db.prepare(
          `INSERT INTO ${q(physicalTable(db, f.document.id, 'MR_ROWS'))}(${fields.map(q).join(',')}) VALUES(${fields.map(() => '?').join(',')})`,
        ).run(...Object.values(row));
      }
    } finally {
      db.close();
    }
    const snapshot = () => {
      const db = new DatabaseSync(join(path, id, 'data.sqlite3'));
      try {
        const s = db.prepare(
          `SELECT * FROM ${q(physicalTable(db, f.document.id, 'MR_ROWS'))} ORDER BY ID`,
        );
        s.setReadBigInts(true);
        return {
          rows: s.all(),
          pending: db
            .prepare(
              `SELECT * FROM ${q(physicalTable(db, f.document.id, 'MR_PENDING'))} ORDER BY ID`,
            )
            .all(),
          audit: db
            .prepare(`SELECT * FROM ${q(physicalTable(db, f.document.id, 'MR_AUDIT'))} ORDER BY ID`)
            .all(),
        };
      } finally {
        db.close();
      }
    };
    const before = snapshot();
    let state = await store.startExecution(
      id,
      'MR_ROOT',
      { requestId: randomUUID(), definitionRevision: 1, parameters: item.parameters },
      'owner',
    );
    expect(state.status, JSON.stringify(state)).toBe('waiting');
    expect(state.pending!.dialog.kind).toBe('selection');
    const page = store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
    expect(page.records).toHaveLength(3);
    const select = (indexes: number[]) =>
      indexes.map((i) => ({ key: page.records[i]!.key, revision: page.records[i]!.revision }));
    if (item.action === 'none') {
      const previous = structuredClone(state);
      await expect(async () =>
        store.replyExecution(
          id,
          state.id,
          {
            stepId: state.pending!.stepId,
            cancel: false,
            action: 'returnRows',
            selections: [],
            values: {},
          },
          'owner',
        ),
      ).rejects.toThrow();
      expect(store.executionState(id, state.id, 'owner')).toEqual(previous);
    } else {
      state = await store.replyExecution(
        id,
        state.id,
        {
          stepId: state.pending!.stepId,
          cancel: false,
          action: 'returnRows',
          selections: select([2, 0]),
          values: {},
        },
        'owner',
      );
      if (['retained', 'repeat', 'self'].includes(item.action)) {
        expect(state.status).toBe('waiting');
        expect(state.commits).toBe(item.checkpoint ? 1 : 0);
        expect(state.pending!.dialog.kind).toBe('selection');
        if (state.pending!.dialog.kind === 'selection')
          expect(state.pending!.dialog.selected).toHaveLength(2);
      }
      if (item.action === 'repeat')
        state = await store.replyExecution(
          id,
          state.id,
          {
            stepId: state.pending!.stepId,
            cancel: false,
            action: 'returnRows',
            selections: select([1]),
            values: {},
          },
          'owner',
        );
    }
    if (state.status === 'waiting')
      state = await store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: true, values: {} },
        'owner',
      );
    const after = snapshot();

    expect(after.rows).toEqual(before.rows);
    expect(after.pending).toEqual(item.durablePending);
    expect(after.audit).toEqual(item.durableAudit);
    expect(state.status, JSON.stringify(state)).toBe('completed');
    expect(state.result).toEqual(item.callerReturn);
    return { state, after };
  } finally {
    await store.closeExecutions();
    rmSync(path, { recursive: true, force: true });
  }
}
for (const item of reference.binary.multiSelection)
  test.each([false, true])(
    `W14 actual multi-selection complete map and data ${item.case} imported=%s`,
    async (imported) => {
      await observe(imported, item);
    },
  );
