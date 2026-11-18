import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { ExecutionReply, ExecutionState } from '@xtea/model';
import reference from '../../../docs/inventory/driver-twenty-tab-rows-1118-reference.json';
import { ownerEventsModel } from '../../../tests/fixtures/o09-header-owner-events';
import { provenanceErrors } from '../../../tools/o09-comparison';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as q } from './application-store';

type Case = (typeof reference.binary.twentyTabRows)[number];
function header(state: ExecutionState) {
  expect(state.status, state.error).toBe('waiting');
  const dialog = state.pending?.dialog;
  if (dialog?.kind !== 'header') throw Error('Actual header offer missing');
  return dialog;
}
function visitOrder(item: Case) {
  return Array.from({ length: 20 }, (_, i) => (item.case === 'forward' ? i : 19 - i));
}
test('W14 actual twenty-tab checkbox and RETURN_ROWS inputs qualify', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  expect(reference.binary.twentyTabRows).toEqual(reference.pinned.twentyTabRows);
  expect(reference.binary.twentyTabRows.map((item) => item.case)).toEqual([
    'forward',
    'reverse-revisit',
  ]);
  for (const item of reference.binary.twentyTabRows) {
    expect(item.visits.map((v) => v.tab)).toEqual(visitOrder(item));
    expect(item.retained).toBe(true);
    for (const visit of item.visits) {
      expect(visit.selected).toBe(true);
      expect(visit.label).toBe(`second ${visit.tab}`);
    }
    expect(item.durable).toEqual(item.before);
  }
});
async function observe(imported: boolean, item: Case) {
  const f = ownerEventsModel(imported, item),
    path = mkdtempSync(join(tmpdir(), 'o09-twenty-tabs-')),
    store = new ProjectStore(path),
    id = store.create({ name: 'Twenty-tab selection' }).id;
  const open = () => new DatabaseSync(join(path, id, 'data.sqlite3'));
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const db = open();
    const physical = Object.fromEntries(
      f.document.tables.map((t) => [t.id, q(physicalTable(db, f.document.id, t.id))]),
    );
    try {
      for (const [table, rows] of Object.entries(item.before))
        for (const row of rows) {
          const fields = Object.keys(row);
          db.prepare(
            `INSERT INTO ${physical[table]}(${fields.map(q).join(',')}) VALUES(${fields.map(() => '?').join(',')})`,
          ).run(...Object.values(row));
        }
    } finally {
      db.close();
    }
    const snapshot = () => {
      const observer = open();
      try {
        return Object.fromEntries(
          Object.entries(physical).map(([id, name]) => [
            id,
            observer
              .prepare(
                `SELECT * FROM ${name} ORDER BY ${id.startsWith('RE_T') ? 'OWNER,SEQ' : 'ID'}`,
              )
              .all(),
          ]),
        );
      } finally {
        observer.close();
      }
    };
    expect(snapshot()).toEqual(item.before);
    let state = await store.startExecution(
      id,
      f.functionId,
      { requestId: randomUUID(), definitionRevision: 1, parameters: { ID: 'head' } },
      'owner',
    );
    const reply = async (input: Partial<ExecutionReply>) => {
      state = await store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
        'owner',
      );
    };
    const details = f.document.functions[0]!.details;
    expect(details).toHaveLength(20);
    const detailIds = Array.from({ length: 20 }, (_, i) => {
      const matches = details.filter((d) => d.table === `RE_T${i}`);
      expect(matches).toHaveLength(1);
      return matches[0]!.id;
    });
    expect(header(state).tabs.map((tab) => tab.id)).toEqual(detailIds);
    const observed = [];
    for (const i of visitOrder(item)) {
      await reply({ action: 'headerTab', source: detailIds[i] });
      const d = header(state);
      expect(d.tabs.map((t) => t.enabled)).toEqual(Array(20).fill(true));
      expect(d.page!.records).toHaveLength(2);
      const row = d.page!.records[1]!,
        selection = { key: row.key, revision: row.revision };
      expect(d.checkedKeys).toEqual([]);
      await reply({ action: 'headerCheck', selection });
      expect(header(state).checkedKeys).toEqual([JSON.stringify(row.key)]);
      await reply({ action: 'headerRows', selections: [selection] });
      const offered = header(state);
      observed.push({
        tab: i,
        selected: offered.checkedKeys!.length === 1,
        label: row.values[`RE_T${i}.LABEL`],
        trace: offered.header.values['RE_HEAD.TRACE'],
      });
    }
    await reply({ action: 'headerTab', source: detailIds[item.revisitTab] });
    expect(header(state).checkedKeys).toHaveLength(1);
    expect(header(state).header.values['RE_HEAD.TRACE']).toBe(observed.at(-1)!.trace);
    const exit = header(state).buttons.find((button) => button.action === 'EXIT');
    expect(exit?.enabled).toBe(true);
    await reply({ action: 'headerButton', source: exit!.id });
    expect(state.status, state.error).toBe('completed');
    expect(snapshot()).toEqual(item.durable);
    return { visits: observed, returnMap: state.result };
  } finally {
    await store.closeExecutions();
    rmSync(path, { recursive: true, force: true });
  }
}
for (const item of reference.binary.twentyTabRows)
  test.each([false, true])(
    `W14 actual twenty-tab returned rows and retained checks ${item.case} imported=%s`,
    async (imported) => {
      const actual = await observe(imported, item);
      for (let i = 0; i < item.visits.length; i++)
        expect(actual.visits[i], `visit ${i}`).toEqual(item.visits[i]);
      expect(actual.returnMap).toEqual(item.returnMap);
    },
  );
