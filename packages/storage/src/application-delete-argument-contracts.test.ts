import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateApplication, type AggregateDialog, type ExecutionState } from '@xtea/model';
import {
  deleteArgumentsFixture,
  deleteArgumentParameters,
} from '../../../tests/fixtures/delete-arguments';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

async function setup(
  invocation: 'instance' | 'session' = 'instance',
  outcome = 'zero',
  returnTo?: string,
) {
  const f = deleteArgumentsFixture(invocation, outcome, returnTo);
  expect(validateApplication(f.definition)).toEqual([]);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'r30-delete-maps-')));
  const id = store.create({ name: 'Delete maps' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  for (const key of [f.key, f.otherKey])
    store.writeApplicationRecord(id, 'HeaderEdit', 'create', {
      definitionRevision: 1,
      values: { ...key, TITLE: 'parent', FLOAT_CODE: '99' },
    });
  const raw = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        rows: f.document.tables.map((table) =>
          db.prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, table.id))).all(),
        ),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
        attributes: store.activeApplication(id, 'owner').session.attributes,
      };
    } finally {
      db.close();
    }
  };
  const reply = (state: ExecutionState, payload: object) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, values: {}, cancel: false, ...payload },
      'owner',
    );
  const state = await store.startExecution(
    id,
    f.root.id,
    {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: { ...f.key, ...structuredClone(deleteArgumentParameters) },
    },
    'owner',
  );
  expect(state.status, state.error).toBe('waiting');
  const snapshot = (state.pending!.dialog as AggregateDialog).snapshot;
  const request = {
    action: 'delete',
    aggregate: {
      key: snapshot.header.key,
      revision: snapshot.revision,
      definitionRevision: 1,
      header: {},
      rows: [],
    },
  };
  return { ...f, store, id, reply, state, raw, request };
}

test.each([
  'proxyStorage',
  'extraProxyStorage',
  'transferIterator',
  'transferHasInstance',
  'transferDateSetter',
] as const)(
  'RV-05 confirmed DELETE finalization: %s does not dispatch guest hooks',
  async (mode) => {
    const f = await setup('instance', mode);
    const before = f.raw();
    try {
      let state = await f.reply(f.state, f.request);
      state = await f.reply(state, { choice: 0 });
      for (const title of ['BD Map wait', 'Child Map wait', 'AD Map wait']) {
        expect(state.pending?.dialog.title).toBe(title);
        state = await f.reply(state, { choice: 0 });
      }
      expect(state.logs).not.toContain('trap ran');
      expect(state.logs.join('\n')).not.toContain('iterator ran');
      expect(state.logs).not.toContain('hasInstance ran');
      expect(state.logs.join('\n')).not.toContain('array setter ran');
      if (
        mode === 'transferIterator' ||
        mode === 'transferHasInstance' ||
        mode === 'transferDateSetter'
      ) {
        expect(state.status, state.error).toBe('completed');
        expect(state.result).toMatchObject({
          RETURN_CODE: '30',
          PARENT_OK: true,
          AD_NULL: null,
          AD_EMPTY: '',
        });
        if (mode === 'transferDateSetter')
          expect(state.result?.DATE_TEST).toEqual({
            when: '1970-01-01T00:00:00.042Z',
            invalid: null,
          });
        expect(state.commits).toBe(1);
        const after = f.raw();
        expect(after.rows[0]).toEqual([before.rows[0]![1]]);
        expect(after.rows.slice(1)).toEqual(before.rows.slice(1));
        expect(after.history.slice(0, -1)).toEqual(before.history);
        expect(after.history.at(-1)).toMatchObject({
          operation: 'delete',
          function_id: f.aggregate.id,
        });
        expect(after.versions).toHaveLength(before.versions.length);
        expect(after.attributes).toEqual(before.attributes);
      } else {
        expect(state.status, state.error).toBe('failed');
        expect(state.error).toContain('Proxy');
        expect(state.commits).toBe(0);
        expect(f.raw()).toEqual(before);
      }
    } finally {
      await f.store.closeExecutions();
    }
  },
);

for (const invocation of ['instance', 'session'] as const)
  for (const outcome of ['zero', 'string99', 'numeric99', 'long99', 'float99'])
    test(`XF310 DELETE ${invocation} preserves adopted ${outcome} Map across BD/AD/child waits, recovery and replay`, async () => {
      const f = await setup(invocation, outcome);
      const before = f.raw();
      let state = await f.reply(f.state, f.request);
      state = await f.reply(state, { choice: 1 });
      expect(state.status).toBe('waiting');
      expect(f.raw()).toEqual(before);
      state = await f.reply(state, f.request);
      state = await f.reply(state, { choice: 0 });
      for (const title of ['BD Map wait', 'Child Map wait', 'AD Map wait']) {
        expect(state.pending!.dialog.title).toBe(title);
        expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
        expect(f.raw()).toEqual(before);
        const waiting = state;
        state = await f.reply(waiting, { choice: 0 });
        expect(await f.reply(waiting, { choice: 0 })).toEqual(state);
      }
      expect(state.status, state.error).toBe('completed');
      const code =
        outcome === 'zero'
          ? '30'
          : outcome === 'string99'
            ? '99'
            : outcome === 'long99'
              ? { $xteaLong: '99' }
              : '30';
      const result = invocation === 'instance' ? state.result! : state.result!.CHILD_RESULT;
      expect(result).toEqual({
        OBJECT: { value: 3 },
        ZERO: 0,
        EMPTY: '',
        NULL_VALUE: null,
        RETURN_CODE: code,
        RETURN_MESSAGE: '',
        AD_EMPTY: '',
        AD_NULL: null,
        ...(invocation === 'instance' ? { PARENT_OK: true } : {}),
      });
      expect(state.result!.PARENT_OK).toBe(true);
      if (invocation === 'session')
        expect(state.result).toMatchObject({
          RETURN_CODE: '00',
          REMOVE_RETURN: 0,
          REMOVE_ME: '',
          OBJECT: { value: 3 },
        });
      expect(state.commits).toBe(1); // Native DELETE commits even a retained99.
      const after = f.raw();
      expect(after.rows[0]).toHaveLength(1);
      expect(after.rows[0]![0]).toEqual(before.rows[0]![1]);
      expect(after.rows.slice(1)).toEqual(before.rows.slice(1));
      expect(after.history.slice(0, -1)).toEqual(before.history);
      expect(after.history.at(-1)).toMatchObject({
        operation: 'delete',
        function_id: f.aggregate.id,
      });
      expect(after.versions).toHaveLength(before.versions.length);
      expect(after.attributes).toEqual(before.attributes);
    });

for (const invocation of ['instance', 'session'] as const)
  for (const returnTo of ['DeleteMapRoot', 'MENU', 'OtherAncestor'])
    test(`DELETE ${invocation} routes ${returnTo} without merging into parent Maps`, async () => {
      const f = await setup(invocation, 'zero', returnTo);
      let state = await f.reply(f.state, f.request);
      state = await f.reply(state, { choice: 0 });
      for (let wait = 0; wait < 3; wait++) state = await f.reply(state, { choice: 0 });
      expect(state.status, state.error).toBe('completed');
      const child = invocation === 'instance' ? state.result! : state.result!.CHILD_RESULT;
      expect(child).toMatchObject({ RETURN_CODE: '30', RETURN_MESSAGE: '', OBJECT: { value: 3 } });
      if (invocation === 'instance' && returnTo === f.root.id)
        expect(child).not.toHaveProperty('RETURN_TO');
      else expect(child).toHaveProperty('RETURN_TO', returnTo);
      if (invocation === 'session') expect(state.result).not.toHaveProperty('RETURN_TO');
      expect(state.result!.PARENT_OK).toBe(true);
      expect(state.commits).toBe(1);
      expect(f.raw().rows[0]).toHaveLength(1);
    });

for (const invocation of ['instance', 'session'] as const)
  for (const outcome of [
    'invalidMap99',
    'lateMissing',
    'lateNull',
    'snapshotMissing',
    'snapshotNull',
    'snapshotInvalidMap99',
  ])
    test(`RV-08/09 DELETE ${invocation}/${outcome} diagnoses the final live Map before checkpoint`, async () => {
      const f = await setup(invocation, outcome);
      const before = f.raw();
      let state = await f.reply(f.state, f.request);
      state = await f.reply(state, { choice: 0 });
      for (let wait = 0; wait < 3; wait++) {
        const waiting = state;
        state = await f.reply(state, { choice: 0 });
        expect(await f.reply(waiting, { choice: 0 })).toEqual(state);
      }
      expect(state.status, JSON.stringify(state)).toBe('failed');
      expect(state.error).toMatch(
        outcome === 'invalidMap99' ? /returnMap must be a Map/ : /Call wire: property value/,
      );
      expect(state.commits).toBe(0);
      expect(f.raw()).toEqual({
        ...before,
        attributes: {
          ...before.attributes,
          DELETE_PENDING: outcome === 'invalidMap99' ? 'discard' : 'pending',
        },
      });
    });

for (const invocation of ['instance', 'session'] as const)
  for (const outcome of ['lateKeys', 'late99', 'snapshotKeys'])
    test(`D16(a) DELETE ${invocation}/${outcome} refuses an accessor instead of publishing its mutated graph`, async () => {
      const f = await setup(invocation, outcome);
      const before = f.raw();
      let state = await f.reply(f.state, f.request);
      state = await f.reply(state, { choice: 0 });
      for (let wait = 0; wait < 3; wait++) state = await f.reply(state, { choice: 0 });
      expect(state.status, state.error).toBe('failed');
      expect(state.error).toContain('Call wire: property value');
      expect(state.commits).toBe(0);
      expect(f.raw()).toEqual({
        ...before,
        attributes: { ...before.attributes, DELETE_PENDING: 'pending' },
      });
    });

for (const invocation of ['instance', 'session'] as const)
  for (const outcome of [
    'lateFloat99',
    'snapshotFloat99',
    'snapshotCodeAccessor',
    'snapshotReplacementFloat99',
    'snapshot99',
    'lateLong99',
    'snapshotLong99',
    'snapshotEpoch',
    'snapshotValueOnly',
  ])
    test(`D16(a) DELETE ${invocation}/${outcome} refuses an accessor before publishing and committing`, async () => {
      const f = await setup(invocation, outcome);
      const before = f.raw();
      let state = await f.reply(f.state, f.request);
      state = await f.reply(state, { choice: 0 });
      for (let wait = 0; wait < 3; wait++) {
        const waiting = state;
        state = await f.reply(waiting, { choice: 0 });
        expect(await f.reply(waiting, { choice: 0 })).toEqual(state);
      }
      expect(state.status, state.error).toBe('failed');
      expect(state.error).toContain('Call wire: property value');
      expect(state.commits).toBe(0);
      expect(f.raw()).toEqual({
        ...before,
        attributes: { ...before.attributes, DELETE_PENDING: 'pending' },
      });
    });

for (const outcome of ['missing', 'null', 'object', 'invalidMap', 'cancel', 'error'])
  test(`XF310 DELETE ${outcome} preserves the native close or Map refusal`, async () => {
    const f = await setup('instance', outcome);
    const before = f.raw();
    let state = await f.reply(f.state, f.request);
    state = await f.reply(state, { choice: 0 });
    for (const title of ['BD Map wait', 'Child Map wait', 'AD Map wait']) {
      expect(state.pending!.dialog.title).toBe(title);
      state = await f.reply(state, { choice: 0 });
    }
    if (outcome === 'cancel') {
      expect(state.status, state.error).toBe('completed');
      expect(state.result!.RETURN_CODE).toBe('30');
      expect(state.result!.RETURN_MESSAGE).toBe('');
      expect(state.logs).toContain('delete cancelled');
      expect(state.pending).toBeUndefined();
      expect(state.commits).toBe(1);
      const after = f.raw();
      expect(after.rows).toEqual([[before.rows[0]![1]], ...before.rows.slice(1)]);
      expect(after.history.slice(0, -1)).toEqual(before.history);
      expect(after.history.at(-1)).toMatchObject({
        operation: 'delete',
        function_id: f.aggregate.id,
        after_json: null,
      });
      expect(
        after.versions.filter(
          (version) => !before.versions.some((prior) => prior.token === version.token),
        ),
      ).toMatchObject([
        { table_id: f.header.id, record_key: JSON.stringify(Object.values(f.key)) },
      ]);
      expect(after.versions).toHaveLength(before.versions.length);
      expect(after.attributes).toEqual(before.attributes);
      return;
    } else if (outcome === 'error') {
      expect(state.status, state.error).toBe('completed');
      expect(state.pending).toBeUndefined();
      expect(state.logs.join('\n')).toContain('delete script error');
      expect(state.result!.RETURN_CODE).toBe('99');
    } else {
      expect(state.status, JSON.stringify(state)).toBe('failed');
      expect(state.error).toMatch(
        outcome === 'invalidMap' ? /returnMap must be a Map/ : /RETURN_CODE/,
      );
    }
    expect(state.commits).toBe(0);
    expect(f.raw()).toEqual(before);
  });
