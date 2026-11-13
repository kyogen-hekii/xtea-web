import { afterEach, expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ExecutionReply, RecordDialog } from '@xtea/model';
import reference from '../../../docs/inventory/driver-record-1111a-reference.json';
import { o09NativeRecord, type NativeRecord } from '../../../tests/fixtures/o09-native-record';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';
const stores: ProjectStore[] = [];
afterEach(async () => {
  for (const s of stores.splice(0)) {
    await s.closeExecutions();
    rmSync(s.root, { recursive: true, force: true });
  }
});
async function exercise(imported: boolean, original: NativeRecord) {
  const f = o09NativeRecord(imported, original),
    s = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-o09-record-')));
  stores.push(s);
  const id = s.create({ name: 'Actual record fields' }).id;
  s.saveApplication(id, 0, f.definition);
  s.applyApplication(id, 1, f.document.id);
  const seeded = await s.startExecution(
    id,
    f.seed.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  expect(seeded.status, seeded.error).toBe('completed');
  const snapshot = () => {
    const db = openDatabase(join(s.root, id, 'data.sqlite3'));
    try {
      return db
        .prepare(
          'SELECT * FROM ' + q(physicalTable(db, f.document.id, f.table.id)) + ' ORDER BY ID',
        )
        .all();
    } finally {
      db.close();
    }
  };
  let state = await s.startExecution(
    id,
    f.form.id,
    {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: { ...original.parameters, INSTANCE_MODE: 'EDIT' },
    },
    'owner',
  );
  const dialog = () => {
    expect(state.status, state.error).toBe('waiting');
    expect(state.pending?.dialog.kind).toBe('record');
    return state.pending!.dialog as RecordDialog;
  };
  const reply = async (input: Partial<ExecutionReply>) => {
    state = await s.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
    return state;
  };
  const fields = () =>
    Object.fromEntries(Object.keys(original.fields).map((key) => [key, dialog().values[key]]));
  const initial = fields(),
    before = snapshot();
  let final = initial;
  if (original.case === 'check') {
    await reply({ action: 'check', values: { 'RECORD_ROWS.LABEL': 'saved' } });
    final = fields();
    expect(snapshot()).toEqual(before);
    await reply({ cancel: true });
  } else if (original.case === 'reread') {
    const executionId = state.id;
    await reply({ action: 'recordButton', source: 'definition-1' });
    expect(state.id).toBe(executionId);
    // Old capture explicitly performs fetch plus entry-BU. True CALL alone is
    // separately captured/tested with no second entry-BU; an explicit public
    // CHECK supplies this old synthetic wrapper's additional validation phase.
    await reply({ action: 'check' });
    expect(state.id).toBe(executionId);
    final = fields();
    await reply({ cancel: true });
  } else if (original.case === 'update') {
    final = { ...initial, 'RECORD_ROWS.LABEL': 'saved' };
    await reply({ values: { 'RECORD_ROWS.LABEL': 'saved' } });
    expect(state.status, state.error).toBe('completed');
  } else await reply({ cancel: true });
  const rows = snapshot();
  mkdirSync('.scratch/o09-native/web-record', { recursive: true });
  writeFileSync(
    '.scratch/o09-native/web-record/' +
      original.case +
      '-' +
      (imported ? 'imported' : 'authored') +
      '.json',
    JSON.stringify(
      {
        initial,
        fields: final,
        rows,
        status: state.status,
        result: state.result,
        error: state.error,
      },
      null,
      2,
    ),
  );
  return { state, initial, fields: final, rows };
}
for (const original of reference.binary.recordLoops)
  test.each([false, true])(
    `O09 native record ${original.case} authored/imported %s`,
    async (imported) => {
      const observed = await exercise(imported, original);
      for (const side of ['binary', 'pinned'] as const) {
        const native = reference[side].recordLoops.find((c) => c.case === original.case)!;
        // Finding14 is read-only reference UI encoding, not script-value equality.
        // Compare primary values and actual script-visible REFERENCE without NULL coercion.
        for (const key of Object.keys(native.fields).filter((key) =>
          key.startsWith('RECORD_ROWS.'),
        )) {
          expect(observed.initial[key]).toBe(
            native.initialFields[key as keyof typeof native.initialFields],
          );
          expect(observed.fields[key]).toBe(native.fields[key as keyof typeof native.fields]);
        }
        expect(observed.rows).toEqual(native.durable);
        expect(observed.state.result?.TRACE).toBe(native.returnMap.TRACE);
        expect(observed.state.result?.REFERENCE).toBe(native.returnMap.REFERENCE);
        if (original.case === 'update')
          expect(observed.state.result?.RETURN_CODE).toBe(native.returnMap.RETURN_CODE);
      }
    },
  );
test.each([false, true])(
  'O09-1111A-14 optional reference internal encoding is outside comparison authored/imported %s',
  async (imported) => {
    const native = reference.binary.recordLoops.find((c) => c.case === 'read-miss')!,
      observed = await exercise(imported, native);
    // Native component strings and Web draft JSON are internal representations,
    // not a cross-platform contract. Do not compare or normalize those fields.
    // Public script values and business data remain ordinary assertions.
    expect(observed.state.result?.REFERENCE).toBe(native.returnMap.REFERENCE);
    expect(observed.rows).toEqual(native.durable);
  },
);
test('W11 old reread wrapper retains its explicit fetch-plus-entry-BU boundary, not CALL-only events', () => {
  for (const side of ['binary', 'pinned'] as const) {
    const native = reference[side].recordLoops.find((c) => c.case === 'reread')!;
    expect(native.initialFields['RECORD_ROWS.LABEL']).toBe('initial');
    expect(native.fields['RECORD_ROWS.LABEL']).toBe('reloaded');
    expect(native.returnMap.TRACE).toBe(reference[side].recordLoops[0]!.returnMap.TRACE.repeat(2));
  }
});
