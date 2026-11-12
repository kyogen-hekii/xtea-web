import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { BatchDialog, ExecutionReply, ModelTable } from '@xtea/model';
import reference from '../../../docs/inventory/driver-batch-1111a-reference.json';
import { o09NativeBatch, type NativeBatch } from '../../../tests/fixtures/o09-native-batch';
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
// Declared logical numerics, not SQLite TEXT affinity versus JDBC JSON numbers.
// Never coerce exact decimal strings through Number, or normalize NULL into zero.
function logical(table: ModelTable, rows: Record<string, unknown>[]) {
  return rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([key, value]) => {
        const field = table.fields.find((f) => f.id === key);
        if (
          value === null ||
          !/^(INTEGER|BIGINT|SMALLINT|DECIMAL|NUMERIC|DOUBLE|FLOAT|REAL)$/.test(field?.type ?? '')
        )
          return [key, value];
        const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(String(value));
        if (!match) throw Error('Unqualified numeric lexeme');
        let text = BigInt(match[2]!).toString();
        const fraction = (match[3] ?? '').replace(/0+$/, '');
        if (fraction) text += '.' + fraction;
        return [key, (match[1] === '-' && text !== '0' ? '-' : '') + text];
      }),
    ),
  );
}
async function exercise(imported: boolean, original: NativeBatch) {
  const f = o09NativeBatch(imported, original),
    s = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-o09-batch-')));
  stores.push(s);
  const id = s.create({ name: 'Native batch comparison' }).id;
  s.saveApplication(id, 0, f.definition);
  s.applyApplication(id, 1, f.document.id);
  const snapshot = () => {
    const db = openDatabase(join(s.root, id, 'data.sqlite3'));
    try {
      const rows = (table: string, order: string) =>
        db
          .prepare(
            'SELECT * FROM ' + q(physicalTable(db, f.document.id, table)) + ' ORDER BY ' + order,
          )
          .all();
      return {
        details: logical(f.detail, rows(f.detail.id, 'ID')),
        headers: logical(f.header, rows(f.header.id, 'TAG')),
        audit: logical(f.audit, rows(f.audit.id, 'TAG')),
        pending: logical(
          f.document.tables.find((t) => t.id === 'BATCH_PENDING')!,
          rows('BATCH_PENDING', 'ID'),
        ),
      };
    } finally {
      db.close();
    }
  };
  const seeded = await s.startExecution(
    id,
    f.seed.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  expect(seeded.status, seeded.error).toBe('completed');
  expect(snapshot().details).toEqual(logical(f.detail, original.beforeDetails));
  let state = await s.startExecution(
    id,
    original.case === 'check-parent-single' ? f.caller.id : f.batch.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  const dialog = () => {
    expect(state.status, state.error).toBe('waiting');
    expect(state.pending?.dialog.kind).toBe('batch');
    return state.pending!.dialog as BatchDialog;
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
  await reply({ action: 'batchQuery', query: { search: '', offset: 0, direction: 'asc' } });
  const before = snapshot();
  if (!original.selectedCount) {
    await reply({ cancel: true });
    return { f, s, id, state, before, after: snapshot(), trace: undefined };
  }
  const selected = dialog()
    .page!.records.slice(0, original.selectedCount)
    .map(({ key, revision }) => ({ key, revision }));
  await reply({
    action: 'batchButton',
    source: dialog().buttons.find((b) => b.action === 'NEXT')!.id,
    selections: selected,
  });
  expect(dialog().stage).toBe('edit');
  if (original.case.startsWith('check-')) {
    await reply({ action: 'batchCheck' });
    expect(dialog().message).toContain('全行');
    expect(snapshot()).toEqual({
      ...before,
      pending: logical(
        f.document.tables.find((t) => t.id === 'BATCH_PENDING')!,
        original.durableCallerPending,
      ),
    });
    await reply({ cancel: true });
  } else
    await reply({
      action: 'batchButton',
      source: dialog().buttons.find((b) => b.action === 'UPDATE')!.id,
    });
  const after = snapshot();
  mkdirSync('.scratch/o09-native/web-batch', { recursive: true });
  writeFileSync(
    '.scratch/o09-native/web-batch/' +
      original.case +
      '-' +
      (imported ? 'imported' : 'authored') +
      '.json',
    JSON.stringify(
      {
        status: state.status,
        result: state.result,
        error: state.error,
        after,
        definition: f.definition,
      },
      null,
      2,
    ),
  );
  return { f, s, id, state, before, after, trace: state.result?.TRACE };
}
for (const original of reference.binary.batchWrites.filter(
  (c) =>
    (c.case.startsWith('check-') || c.case.startsWith('update-')) &&
    c.case !== 'check-parent-single',
))
  test.each([false, true])(
    `O09 native batch ${original.case} authored/imported %s`,
    async (imported) => {
      const observed = await exercise(imported, original);
      for (const side of ['binary', 'pinned'] as const) {
        const native = reference[side].batchWrites.find((c) => c.case === original.case)!;
        expect(observed.after).toEqual({
          details: logical(observed.f.detail, native.durableDetails),
          headers: logical(observed.f.header, native.durableHeaders),
          audit: logical(observed.f.audit, native.durableAudit),
          pending: logical(
            observed.f.document.tables.find((t) => t.id === 'BATCH_PENDING')!,
            native.durableCallerPending,
          ),
        });
        if (original.selectedCount) expect(observed.trace).toBe(native.trace);
      }
      if (original.case.startsWith('update-') && original.selectedCount) {
        expect(observed.state.status, observed.state.error).toBe('completed');
        expect(observed.state.result?.RETURN_CODE).toBe('20');
      }
    },
  );
test.fails.each([false, true])(
  'O09-1111A-02 batch caller continues after original child99 authored/imported %s',
  async (imported) => {
    const native = reference.binary.batchWrites.find((c) => c.case === 'child99')!,
      observed = await exercise(imported, native);
    expect(observed.after).toEqual({
      details: logical(observed.f.detail, native.durableDetails),
      headers: logical(observed.f.header, native.durableHeaders),
      audit: logical(observed.f.audit, native.durableAudit),
      pending: logical(
        observed.f.document.tables.find((t) => t.id === 'BATCH_PENDING')!,
        native.durableCallerPending,
      ),
    });
    expect(observed.state.status).toBe('completed');
    expect(observed.state.result?.RETURN_CODE).toBe('20');
  },
);
test.each([false, true])(
  'O09 batch child99 reaches actual AU AC before caller divergence authored/imported %s',
  async (imported) => {
    const native = reference.binary.batchWrites.find((c) => c.case === 'child99')!,
      observed = await exercise(imported, native);
    expect(observed.trace).toBe(native.trace);
  },
);
test.each([false, true])(
  'O09 CHECK caller completes cleanly after explicit rollback authored/imported %s',
  async (imported) => {
    const native = reference.binary.batchWrites.find((c) => c.case === 'check-parent-single')!,
      observed = await exercise(imported, native);
    expect(observed.state.status, observed.state.error).toBe('completed');
    expect(observed.state.error).toBeUndefined();
    expect(observed.after.details).toEqual(logical(observed.f.detail, native.durableDetails));
    expect(observed.after.headers).toEqual([]);
  },
);
test.each([false, true])(
  'O09-1111A-13 CHECK preserves native caller prefix after rollback authored/imported %s',
  async (imported) => {
    const native = reference.binary.batchWrites.find((c) => c.case === 'check-parent-single')!,
      observed = await exercise(imported, native);
    expect(observed.after.pending).toEqual(
      logical(
        observed.f.document.tables.find((t) => t.id === 'BATCH_PENDING')!,
        native.durableCallerPending,
      ),
    );
  },
);
test('O09 native batch child returns and modal dispatcher refusal remain distinct captured boundaries', () => {
  for (const side of ['binary', 'pinned'] as const) {
    const native = reference[side].batchWrites.find((c) => c.case === 'child99')!;
    expect(native.successors.map((c) => c.returned?.RETURN_CODE)).toEqual(['99', '00']);
    expect(native.audit).toEqual([{ TAG: 'B' }]);
    const failure = reference[side].batchWrites.find((c) => c.case === 'dispatch-error')!;
    expect(failure.exceptions).toEqual(['java.awt.HeadlessException']);
    expect(failure.headers).toEqual([]);
    expect(failure.audit).toEqual([]);
    expect(failure.reply).toBe('ERROR');
  }
});
