import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { ExecutionReply } from '@xtea/model';
import reference from '../../../docs/inventory/driver-single-selection-actions-1118-reference.json';
import { automaticOwnerModel } from '../../../tests/fixtures/o09-automatic-owner-endings';
import { provenanceErrors } from '../../../tools/o09-comparison';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as q } from './application-store';

type Case = (typeof reference.binary.singleSelectionActions)[number];
const hasChild = (item: Case) => ['row-child', 'add', 'call', 'link'].includes(item.action);
test('W14 actual single selection and child action product qualifies in both originals', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  const cases = ['KEYS', 'COLUMNS'].flatMap((kind) =>
    ['row', 'row-none', 'exit', 'close', 'cancel', 'row-child', 'add', 'call', 'link'].flatMap(
      (action, index) =>
        (index < 5 ? ['commit'] : ['commit', 'menu', 'error']).flatMap((outcome) =>
          ['pending', 'prefix'].map((prefix) => `${kind}-${action}-${outcome}-${prefix}`),
        ),
    ),
  );
  expect(reference.binary.singleSelectionActions.map((c) => c.case)).toEqual(cases);
  expect(reference.binary.singleSelectionActions).toEqual(reference.pinned.singleSelectionActions);
  for (const item of reference.binary.singleSelectionActions) {
    expect(item.calls).toHaveLength(hasChild(item) ? 2 : 1);
    expect(item.callerReturn.CALLER_AFTER).toBe('yes');
    expect(item.stages[0]!.LIST_TRACE).toBe('before|');
    expect(item.audit).toHaveLength(hasChild(item) && item.outcome !== 'error' ? 1 : 0);
  }
});
async function observe(imported: boolean, item: Case) {
  const f = automaticOwnerModel(imported, item, 'SA_ROOT'),
    path = mkdtempSync(join(tmpdir(), 'o09-single-action-')),
    store = new ProjectStore(path),
    id = store.create({ name: 'Single actions' }).id;
  const open = () => new DatabaseSync(join(path, id, 'data.sqlite3'));
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const db = open();
    const tables = Object.fromEntries(
      ['SA_ROWS', 'SA_PENDING', 'SA_AUDIT'].map((table) => [
        table,
        q(physicalTable(db, f.document.id, table)),
      ]),
    );
    try {
      db.prepare(`INSERT INTO ${tables.SA_ROWS} (ID,LABEL) VALUES (?,?)`).run('A', 'before');
    } finally {
      db.close();
    }
    const snapshot = () => {
      const source = open();
      try {
        return {
          rows: source.prepare(`SELECT * FROM ${tables.SA_ROWS}`).all(),
          pending: source.prepare(`SELECT * FROM ${tables.SA_PENDING}`).all(),
          audit: source.prepare(`SELECT * FROM ${tables.SA_AUDIT}`).all(),
        };
      } finally {
        source.close();
      }
    };
    let state = await store.startExecution(
      id,
      'SA_ROOT',
      { requestId: randomUUID(), definitionRevision: 1, parameters: item.parameters },
      'owner',
    );
    expect(state.status, state.error).toBe('waiting');
    expect(state.pending!.dialog.kind).toBe('selection');
    const before = snapshot();
    const page = store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
    expect(page.records).toHaveLength(1);
    const { key, revision } = page.records[0]!;
    expect(page.records[0]!.replyValues?.['SA_ROWS.LABEL']).toBe('before');
    const reply = async (input: Partial<ExecutionReply>) => {
      state = await store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
        'owner',
      );
    };
    if (['row', 'row-child', 'link'].includes(item.action))
      await reply({
        selection: { key, revision },
        ...(item.action === 'link' ? { action: 'selectionLink', source: 'SA_ROWS.LABEL' } : {}),
      });
    else if (item.action === 'close') await reply({ cancel: true });
    else if (['exit', 'add', 'call'].includes(item.action))
      await reply({ action: 'selectionButton', source: '0' });
    // No native row is admitted in row-none; a Web no-row selection is not sent.
    const retained = state.status === 'waiting';
    // A direct close must not fall through to the retained offer's EXIT button.
    if (item.action === 'close') expect(state.status, state.error).toBe('completed');
    if (retained) {
      expect(state.pending!.dialog.kind).toBe('selection');
      if (['row-child', 'add', 'call'].includes(item.action) && item.outcome === 'commit') {
        const relisted = store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
        expect(relisted.records).toHaveLength(1);
        expect(relisted.records[0]!.replyValues?.['SA_ROWS.LABEL']).toBe('after');
      }
      await reply({ action: 'selectionButton', source: '1' });
    }
    return { state, before, retained, after: snapshot() };
  } finally {
    await store.closeExecutions();
    rmSync(path, { recursive: true, force: true });
  }
}
for (const item of reference.binary.singleSelectionActions)
  test.each([false, true])(
    `W14 single action common controls ${item.case} imported=%s`,
    async (imported) => {
      const { state, before, retained, after } = await observe(imported, item);
      expect(before).toEqual({
        rows: [{ ID: 'A', LABEL: 'before' }],
        pending: item.checkpoint ? [{ ID: 7 }] : [],
        audit: [],
      });
      expect(retained).toBe(
        !['row', 'exit', 'close'].includes(item.action) && item.outcome !== 'menu',
      );
      expect(
        { status: state.status, error: state.error, map: state.result, after },
        JSON.stringify({ state, after }),
      ).toEqual({
        status: 'completed',
        error: undefined,
        map: item.callerReturn,
        after: { rows: item.rows, pending: item.pending, audit: item.audit },
      });
    },
  );
