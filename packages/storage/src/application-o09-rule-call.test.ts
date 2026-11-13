import { expect, test } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';
import { o09RuleCall, ruleCallReference as reference } from '../../../tests/fixtures/o09-rule-call';
import manifest from '../../../docs/inventory/o09-comparisons.json';

test('W14 every retained original XF200 script-call capture is actually consumed', () => {
  const files = [
    'docs/inventory/driver-button-reference.json',
    'docs/inventory/driver-checklist-reference.json',
    'docs/inventory/driver-column-value-reference.json',
    'docs/inventory/driver-header-execution-reference.json',
    'docs/inventory/driver-header-reference.json',
    'docs/inventory/driver-multi-row-reference.json',
    'docs/inventory/driver-record-reference.json',
    'docs/inventory/driver-return-routing-reference.json',
    'docs/inventory/driver-selection-exit-reference.json',
  ];
  expect(
    manifest.captures
      .filter((cap) => cap.roots.some((root) => root.endsWith('/xf200RuleCalls')))
      .map((cap) => cap.file),
  ).toEqual(files);
  for (const file of files) {
    const value = JSON.parse(readFileSync(file, 'utf8'));
    expect(value.binary.xf200RuleCalls).toEqual(reference.binary.xf200RuleCalls);
    expect(value.pinned.xf200RuleCalls).toEqual(reference.binary.xf200RuleCalls);
  }
});
async function observe(imported: boolean, scenario: string) {
  const f = o09RuleCall(imported, scenario),
    store = new ProjectStore(mkdtempSync(join(tmpdir(), 'o09-retained-call-'))),
    id = store.create({ name: 'Retained call' }).id;
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    let db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      db.prepare(
        `INSERT INTO ${q(physicalTable(db, f.document.id, f.table))} ("ID","LABEL") VALUES ('A','before')`,
      ).run();
    } finally {
      db.close();
    }
    const held = await store.startExecution(
      id,
      f.root,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    const record = held.pending?.dialog;
    let trace: Record<string, unknown> | null = null;
    if (record?.kind === 'record') {
      const text = record.values[f.source + 'TRACE'];
      if (text) trace = JSON.parse(String(text));
    }
    const done =
      held.status === 'waiting'
        ? await store.replyExecution(
            id,
            held.id,
            { stepId: held.pending!.stepId, cancel: true, values: {} },
            'owner',
          )
        : held;
    db = openDatabase(join(store.root, id, 'data.sqlite3'));
    let rows: Record<string, unknown>[];
    try {
      rows = db
        .prepare(`SELECT "ID" FROM ${q(physicalTable(db, f.document.id, f.log))} ORDER BY "ID"`)
        .all() as Record<string, unknown>[];
    } finally {
      db.close();
    }
    return { held, done, trace, rows, native: f.native };
  } finally {
    await store.closeExecutions();
  }
}
const observations = new Map<string, ReturnType<typeof observe>>();
function observed(imported: boolean, scenario: string) {
  const key = imported + scenario;
  if (!observations.has(key)) observations.set(key, observe(imported, scenario));
  return observations.get(key)!;
}
for (const item of reference.binary.xf200RuleCalls) {
  test.each([false, true])(
    `W14 retained call setup and shared data control ${item.case} imported=%s`,
    async (imported) => {
      const value = await observed(imported, item.case);
      expect(value.held.status, value.held.error).toBe('waiting');
      expect(value.done.status, value.done.error).toBe('completed');
      expect(value.trace).not.toBeNull();
      expect(value.trace!.call).toEqual(item.call);
      expect(value.rows).toEqual(item.afterParentRollback);
    },
  );
  test.each([false, true])(
    `W14 retained XF200 full call result ${item.case} imported=%s`,
    async (imported) => {
      const value = await observed(imported, item.case);
      const { scope: _scope, case: _case, afterParentRollback: _rows, ...native } = item;
      expect(value.trace).toEqual(native);
      expect(value.rows).toEqual(item.afterParentRollback);
    },
  );
}
