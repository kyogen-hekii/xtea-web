import { expect, test } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ExecutionReply, ExecutionState } from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';
import { o09PromptCall } from '../../../tests/fixtures/o09-prompt-call';
import reference from '../../../docs/inventory/driver-prompt-call-1113a-reference.json';
import { provenanceErrors } from '../../../tools/o09-comparison';
import manifest from '../../../docs/inventory/o09-comparisons.json';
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
  'docs/inventory/driver-prompt-call-1113a-reference.json',
];
test('W14b every retained original prompt component capture is actually consumed', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  expect(
    manifest.captures
      .filter((cap) => cap.roots.some((root) => root.endsWith('/xf200Prompts')))
      .map((cap) => cap.file),
  ).toEqual(files);
  for (const file of files) {
    const value = JSON.parse(readFileSync(file, 'utf8'));
    expect(value.binary.xf200Prompts).toEqual(reference.binary.xf200Prompts);
    expect(value.pinned.xf200Prompts).toEqual(reference.pinned.xf200Prompts);
  }
  expect(reference.binary.xf200Prompts).toEqual(reference.pinned.xf200Prompts);
});
async function observe(imported: boolean, scenario: string) {
  const f = o09PromptCall(imported, scenario),
    store = new ProjectStore(mkdtempSync(join(tmpdir(), 'o09-prompt-call-'))),
    id = store.create({ name: 'Prompt inputs' }).id;
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const path = join(store.root, id, 'data.sqlite3');
    let db = openDatabase(path);
    try {
      db.prepare(
        `INSERT INTO ${q(physicalTable(db, f.document.id, 'PROBE_ROWS'))} ("ID","LABEL") VALUES ('source key','unsaved value')`,
      ).run();
    } finally {
      db.close();
    }
    const rows = () => {
      const db = openDatabase(path);
      try {
        return db
          .prepare(`SELECT "ID","LABEL" FROM ${q(physicalTable(db, f.document.id, 'PROBE_ROWS'))}`)
          .all();
      } finally {
        db.close();
      }
    };
    const reply = (s: ExecutionState, input: Partial<ExecutionReply>) =>
      store.replyExecution(
        id,
        s.id,
        { stepId: s.pending!.stepId, cancel: false, values: {}, ...input },
        'owner',
      );
    let state = await store.startExecution(
      id,
      f.root,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { ID: 'source key', INSTANCE_MODE: 'EDIT' },
      },
      'owner',
    );
    expect(state.pending?.dialog.kind, state.error).toBe('record');
    const execution = state.id,
      before = rows();
    state = await reply(state, {
      action: 'prompt',
      source: 'PROBE_ROWS.LABEL',
      values: { 'PROBE_ROWS.LABEL': 'unsaved value' },
    });
    expect(state.pending?.dialog.kind, state.error).toBe('option');
    const call = JSON.parse(state.pending!.dialog.title);
    state = await reply(state, { choice: 0 });
    expect(state.pending?.dialog.kind, state.error).toBe('record');
    const offered = state.pending!.dialog;
    if (offered.kind !== 'record') throw Error('Parent not retained');
    const value = offered.values['PROBE_ROWS.LABEL'];
    state = await reply(state, { action: 'check', values: { 'PROBE_ROWS.MEASURE': 'yes' } });
    expect(state.pending?.dialog.kind, state.error).toBe('option');
    const getters = JSON.parse(state.pending!.dialog.title);
    state = await reply(state, { choice: 0 });
    expect(state.pending?.dialog.kind, state.error).toBe('record');
    const checked = state.pending!.dialog;
    if (checked.kind !== 'record') throw Error('CHECK did not retain parent');
    expect(checked.values['PROBE_ROWS.LABEL']).toBe(value);
    expect(state.id).toBe(execution);
    expect(rows()).toEqual(before);
    const done = await reply(state, { cancel: true });
    expect(done.status, done.error).toBe('completed');
    expect(rows()).toEqual(before);
    return {
      call,
      value,
      oldValue: getters.oldValue,
      getters,
      before,
      after: rows(),
      execution,
      done,
    };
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
for (const item of reference.binary.xf200Prompts) {
  test.each([false, true])(
    `W14b real prompt child and retained getter control ${item.case} imported=%s`,
    async (imported) => {
      const result = await observed(imported, item.case);
      expect(result.call).toEqual(item.call);
      expect(result.getters.sameField).toBe(true);
      expect(result.getters.value).toBe(result.value);
      expect(result.before).toEqual([{ ID: 'source key', LABEL: 'unsaved value' }]);
      expect(result.after).toEqual(result.before);
    },
  );
  test.each([false, true])(
    `W14b native prompt value and oldValue ${item.case} imported=%s`,
    async (imported) => {
      const result = await observed(imported, item.case);
      expect({ call: result.call, value: result.value, oldValue: result.oldValue }).toEqual({
        call: item.call,
        value: item.value,
        oldValue: item.oldValue,
      });
    },
  );
}
