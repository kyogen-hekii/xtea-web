import { afterEach, expect, test } from 'vitest';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { RecordDialog } from '@xtea/model';
import reference from '../../../docs/inventory/driver-record-call-1113a-reference.json';
import { o09RecordCall, type RecordCallCase } from '../../../tests/fixtures/o09-record-call';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';
const stores: ProjectStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) {
    await store.closeExecutions();
    rmSync(store.root, { recursive: true, force: true });
  }
});
test('W11 native CALL fixture is the actual conditional same-owner route, not a new frame or injected reread', () => {
  expect(reference.binary.recordCalls).toEqual(reference.pinned.recordCalls);
  expect(reference.originalFilesUnchanged).toBe(true);
  expect(
    createHash('sha256').update(readFileSync(reference.o09Provenance.probe.snapshot)).digest('hex'),
  ).toBe(reference.probeSha256);
  for (const item of reference.binary.recordCalls) {
    expect(item.sameOwnerEngineBindingsAndFields).toBe(true);
    expect(item.calls).toHaveLength(1);
    expect(item.calls[0]!.parameters).not.toHaveProperty('INSTANCE_MODE');
    expect(item.returnMap.RETURN_CODE).toBe(item.childCode);
    expect(item.fields['RECORD_ROWS.STATE']).toBe(
      item.childCode === '00' ? '1|true|initial' : '2|true|reloaded',
    );
    const suffix = item.fields['RECORD_ROWS.TRACE'].slice(
      item.initialFields['RECORD_ROWS.TRACE'].length,
    );
    if (item.childCode === '00') expect(suffix).toBe('');
    else {
      expect(suffix).toContain('BR;AR/BR();');
      expect(suffix).not.toContain('BU/');
    }
  }
});
async function observe(imported: boolean, item: RecordCallCase) {
  const model = o09RecordCall(imported, item),
    store = new ProjectStore(mkdtempSync(join(tmpdir(), 'o09-record-call-')));
  stores.push(store);
  const id = store.create({ name: 'Retained CALL' }).id;
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  const seeded = await store.startExecution(
    id,
    model.seed.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  expect(seeded.status, seeded.error).toBe('completed');
  const snapshot = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return db
        .prepare(
          'SELECT * FROM ' +
            q(physicalTable(db, model.document.id, model.table.id)) +
            ' ORDER BY ID',
        )
        .all();
    } finally {
      db.close();
    }
  };
  let state = await store.startExecution(
    id,
    model.form.id,
    {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: { ...item.parameters, INSTANCE_MODE: 'EDIT' },
    },
    'owner',
  );
  const dialog = () => {
    expect(state.status, state.error).toBe('waiting');
    expect(state.pending!.dialog.kind).toBe('record');
    return state.pending!.dialog as RecordDialog;
  };
  const fields = () =>
    Object.fromEntries(Object.keys(item.fields).map((key) => [key, dialog().values[key]]));
  const initial = fields(),
    before = snapshot(),
    executionId = state.id;
  expect(initial).toEqual(item.initialFields);
  expect(before).toEqual(item.before);
  state = await store.replyExecution(
    id,
    state.id,
    {
      stepId: state.pending!.stepId,
      cancel: false,
      action: 'recordButton',
      source: 'definition-0',
      values: {},
    },
    'owner',
  );
  const final = fields(),
    after = snapshot();
  expect(state.id).toBe(executionId);
  const observed = {
    initial,
    fields: final,
    before,
    after,
    nativeFields: item.fields,
    nativeOldValues: item.oldValues,
    state,
  };
  const dir = '.scratch/o09-native/web-record-call';
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, item.case + '-' + (imported ? 'imported' : 'authored') + '.json'),
    JSON.stringify(observed, null, 2),
  );
  expect(after).toEqual(item.durable);
  const identity = String(final['RECORD_ROWS.STATE']).split('|');
  expect(identity.slice(0, 2)).toEqual(
    String(item.fields['RECORD_ROWS.STATE']).split('|').slice(0, 2),
  );
  expect(identity[2]).toBe(String(item.oldValues['RECORD_ROWS.LABEL']));
  await store.cancelExecution(id, state.id, 'owner');
  expect(snapshot()).toEqual(after);
  return observed;
}
for (const item of reference.binary.recordCalls)
  test.each([false, true])(
    `W11 retained CALL control ${item.case} imported=%s`,
    async (imported) => {
      const observed = await observe(imported, item);
      const nonTrace = (row: Record<string, unknown>) =>
        Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'RECORD_ROWS.TRACE'));
      expect(nonTrace(observed.fields)).toEqual(nonTrace(item.fields));
      if (item.childCode === '00') expect(observed.fields).toEqual(item.fields);
    },
  );
for (const item of reference.binary.recordCalls.filter((c) => c.childCode !== '00'))
  test.each([false, true])(
    `W11 retained CALL ${item.case} runs native read phases without a second entry-BU imported=%s`,
    async (imported) => {
      const observed = await observe(imported, item);
      expect(observed.fields['RECORD_ROWS.TRACE']).toBe(item.fields['RECORD_ROWS.TRACE']);
    },
  );
