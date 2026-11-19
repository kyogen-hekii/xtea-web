import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newFunction,
  type AggregateDialog,
  type ExecutionReply,
  type ExecutionState,
  type ScriptParameters,
} from '@xtea/model';
import {
  configureAggregateCancellation,
  retainedOwnerLifetimeFixture,
  type AggregateCancellationPath,
} from '../../../tests/fixtures/retained-owner-lifetime';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

function setup(
  prefix: string,
  configure?: (f: ReturnType<typeof retainedOwnerLifetimeFixture>) => void,
) {
  const f = retainedOwnerLifetimeFixture(prefix, prefix.includes('Alternate'));
  configure?.(f);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-call-owners-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(
    id,
    f.header.id + '_CRUD',
    'create',
    {
      definitionRevision: 1,
      values: { ...f.key, TITLE: 'before' },
    },
    'owner',
  );
  const start = (fn = f.edit.id, parameters: ScriptParameters = f.key) =>
    store.startExecution(
      id,
      fn,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters,
      },
      'owner',
    );
  const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        ...input,
      },
      'owner',
    );
  const logs = () =>
    store
      .applicationList(id, f.logs.id, {}, 'owner')
      .records.map((r) => r.key.ID)
      .sort();
  return { f, store, id, start, reply, logs };
}

for (const owner of ['batch', 'edit'] as const)
  for (const saved of [false, true])
    test(`${owner}: ordinary read keeps VM/fields/oldValue through input, child, recovery and cancel (child saved=${saved})`, async () => {
      const { f, store, id, start, reply, logs } = setup('Read' + owner + saved);
      let state = await start(f[owner].id);
      expect(state.pending?.dialog.kind, state.error).toBe('input');
      const input = { stepId: state.pending!.stepId, cancel: false, values: { '0': 'answer' } };
      state = await store.replyExecution(id, state.id, input, 'owner');
      expect(state.pending?.dialog.kind, state.error).toBe('record');
      expect(await store.replyExecution(id, state.id, input, 'owner')).toEqual(state);
      expect(store.executionState(id, state.id, 'owner')).toEqual(state);
      expect(() => store.executionState(id, state.id, 'foreign')).toThrow('見つかりません');
      expect(() =>
        store.replyExecution(id, state.id, { ...input, values: { '0': 'different' } }, 'owner'),
      ).toThrow('異なる');
      const childStep = state.pending!.stepId;
      state = await reply(
        state,
        saved ? { action: 'save', values: { [f.log.id + '.ID']: 'child' } } : { cancel: true },
      );
      expect(state.pending?.dialog.kind, state.error).toBe(
        owner === 'batch' ? 'batch' : 'aggregate',
      );
      if (state.pending?.dialog.kind === 'batch') {
        expect(state.pending.dialog.page?.records[0]?.values[f.header.id + '.TITLE']).toBe(
          'before / resumed',
        );
      } else if (state.pending?.dialog.kind === 'aggregate') {
        expect(state.pending.dialog.snapshot.header.values[f.header.id + '.TITLE']).toBe(
          'before / resumed',
        );
      }
      expect(store.executionState(id, state.id, 'owner')).toEqual(state);
      expect(() =>
        store.replyExecution(
          id,
          state.id,
          { stepId: childStep, cancel: true, values: { forged: 'stale' } },
          'owner',
        ),
      ).toThrow('異なる');
      state = await reply(state, { cancel: true });
      // XF110 navigation does not implicitly commit read-script writes; the top-level
      // safeguard rejects an uncommitted close. XF310 owns a cancellation boundary.
      expect(state.status, state.error).toBe(owner === 'batch' && !saved ? 'failed' : 'completed');
      expect(logs()).toEqual(saved ? ['before', 'child'] : []);
    });

for (const owner of ['batch', 'edit'] as const)
  test(`${owner}: a read exception after a child checkpoint preserves completed writes and rolls back later effects`, async () => {
    const { f, start, reply, logs } = setup('ReadFailure' + owner, (f) => {
      f[owner].scripts[0]!.text += `
        var op=instance.createTableOperator('Insert','${f.log.id}'); op.addValue('ID','after'); op.execute();
        throw Error('owner read failure');
      `;
    });
    let state = await start(f[owner].id);
    state = await reply(state, { values: { '0': 'answer' } });
    state = await reply(state, { action: 'save', values: { [f.log.id + '.ID']: 'child' } });
    expect(state.status).toBe(owner === 'batch' ? 'completed' : 'failed');
    if (owner === 'batch') {
      expect(state.result?.RETURN_CODE).toBe('99');
      expect(state.result?.RETURN_MESSAGE).toBe('answer / retained');
      expect(state.errorDiagnostics?.join('\n')).toContain('owner read failure');
    } else expect(state.error).toContain('owner read failure');
    expect(logs()).toEqual(['before', 'child']);
  });

test('XF110 edit UPDATE suspends into a nested input/child on the same row VM and commits the completed set once', async () => {
  const { f, store, id, start, reply, logs } = setup('BatchUpdateLifetime', (f) => {
    f.batch.scripts = [
      f.script(
        'BU',
        'AR()',
        `
      if(${f.header.id}_TITLE.value==='edited draft') {
        var field=${f.header.id}_TITLE; var old=field.oldValue;
        var held={field:field}; instance.setVariant('held',held);
        instance.callFunction('${f.controller.id}');
        if(field!==${f.header.id}_TITLE || field.oldValue!==old || old!=='before') throw Error('edit row lost');
        if(held!==instance.getVariant('held')) throw Error('edit VM lost');
        instance.returnMap.put('EDIT_RESUMED','once');
      }
    `,
      ),
    ];
  });
  let state = await start(f.batch.id);
  if (state.pending?.dialog.kind !== 'batch') throw Error(state.error);
  const row = state.pending.dialog.page!.records[0]!;
  const next = state.pending.dialog.buttons.find((b) => b.action === 'NEXT')!;
  state = await reply(state, {
    action: 'batchButton',
    source: next.id,
    selections: [{ key: row.key, revision: row.revision }],
  });
  if (state.pending?.dialog.kind !== 'batch') throw Error(state.error);
  expect(state.pending.dialog.stage).toBe('edit');
  const update = state.pending.dialog.buttons.find((b) => b.action === 'UPDATE')!;
  state = await reply(state, {
    action: 'batchButton',
    source: update.id,
    edits: [
      {
        key: row.key,
        revision: row.revision,
        values: { [f.header.id + '.TITLE']: 'edited draft' },
      },
    ],
  });
  expect(state.pending?.dialog.kind, state.error).toBe('input');
  state = await reply(state, { values: { '0': 'answer' } });
  expect(state.pending?.dialog.kind, state.error).toBe('record');
  expect(store.executionState(id, state.id, 'owner')).toEqual(state);
  state = await reply(state, { cancel: true });
  expect(state.status, state.error).toBe('completed');
  expect(state.result).toMatchObject({ RETURN_CODE: '20', EDIT_RESUMED: 'once' });
  expect(state.commits).toBe(1);
  expect(logs()).toEqual(['before']);
  expect(
    store.applicationList(id, f.header.id + '_CRUD', {}, 'owner').records[0]!.values[
      f.header.id + '.TITLE'
    ],
  ).toBe('edited draft');
});

function aggregate(state: ExecutionState): AggregateDialog {
  expect(state.pending?.dialog.kind, state.error).toBe('aggregate');
  return state.pending!.dialog as AggregateDialog;
}
const routeCases = (['self', 'MENU', 'ancestor'] as const).flatMap((route) =>
  ['00', '10', '99', 'missing'].map((code) => ({ route, code })),
);

test.each(routeCases)(
  'CALL_TO_ADD $route/$code consumes routing, finishes suspendable BC before close, never copies child code',
  async ({ route, code }) => {
    const { f, start, reply, logs } = setup('Addition' + route + code, (f) => {
      f.edit.scripts = [];
      f.child.scripts[0]!.text = `
      var before=instance.createTableOperator('Insert','${f.log.id}'); before.addValue('ID','before'); before.execute(); instance.commit();
      var after=instance.createTableOperator('Insert','${f.log.id}'); after.addValue('ID','after'); after.execute();
      instance.returnMap.put('RETURN_TO','${route === 'self' ? f.edit.id : route}');
      instance.returnMap.put('RETURN_CODE','${code === 'missing' ? '00' : code}');
      ${code === 'missing' ? '' : "instance.returnMap.put('ITEM','X');"}
      instance.returnMap.put('VERSION','1'); instance.returnMap.put('LABEL','mapped');
    `;
      f.edit.details[0]!.scripts = [
        f.script(
          'BC',
          'AR()',
          `
      var field=${f.detail.id}_LABEL; var old=field.oldValue;
      var option=session.getOptionDialog(); option.addOption('finish BC'); option.request('BC after returnTo');
      if(field!==${f.detail.id}_LABEL || field.oldValue!==old) throw Error('mapped field replaced');
    `,
        ),
      ];
    });
    let state = await start();
    const dialog = aggregate(state);
    state = await reply(state, {
      action: 'aggregateAddition',
      aggregateAddition: {
        action: 'call',
        key: f.key,
        revision: dialog.snapshot.revision,
        button: 0,
        draft: { header: { TITLE: 'unsaved' }, rows: [] },
      },
    });
    if (['00', '10'].includes(code)) {
      expect(state.pending?.dialog.kind, state.error).toBe('option');
      expect(state.pending?.dialog.title).toBe('BC after returnTo');
      state = await reply(state, { choice: 0 });
    }
    if (route === 'self') {
      const restored = aggregate(state);
      expect(restored.input?.header.TITLE).toBe('unsaved');
      expect(restored.input?.rows).toHaveLength(['00', '10'].includes(code) ? 1 : 0);
      if (code === 'missing') expect(restored.message).toContain('返信項目');
      state = await reply(state, { cancel: true });
    }
    expect(state.status, state.error).toBe('completed');
    expect(state.result?.RETURN_CODE).toBe('21');
    expect(state.result?.RETURN_TO).toBe(route === 'MENU' ? 'MENU' : undefined);
    expect(logs()).toEqual(['before']);
  },
);

for (const scenario of ['cancel', '99', 'error', 'committed-error', 'rollback'])
  test(`CALL_TO_ADD ${scenario} restores accepted staged draft and preserves only checkpointed effects`, async () => {
    const { f, start, reply, logs } = setup('Failure' + scenario.replaceAll('-', ''), (f) => {
      f.edit.scripts = [];
      f.child.scripts[0]!.text = `
        var op=instance.createTableOperator('Insert','${f.log.id}'); op.addValue('ID','before'); op.execute();
        ${scenario === 'committed-error' ? 'instance.commit();' : ''}
        ${scenario.includes('error') ? "throw Error('addition child failure');" : ''}
        ${scenario === 'rollback' ? 'instance.rollback();' : ''}
        var option=session.getOptionDialog(); option.addOption('continue'); var answer=option.request('child end');
        instance.returnMap.put('RETURN_CODE',answer<0?'01':'99');
      `;
    });
    let state = await start();
    const first = aggregate(state);
    const request = {
      action: 'aggregateAddition' as const,
      aggregateAddition: {
        action: 'call' as const,
        key: f.key,
        revision: first.snapshot.revision,
        button: 0,
        draft: { header: { TITLE: 'held' }, rows: [] },
      },
    };
    state = await reply(state, request);
    if (!scenario.includes('error'))
      state = await reply(state, scenario === 'cancel' ? { cancel: true } : { choice: 0 });
    const restored = aggregate(state);
    expect(restored.input?.header.TITLE).toBe('held');
    expect(restored.input?.rows).toEqual([]);
    // XF000.java:349–357,579–627: error99 suppresses GET without inventing
    // RETURN_MESSAGE. Preserve its diagnostic separately from the restored draft.
    if (scenario.includes('error'))
      expect(state.logs.join(' ')).toContain('addition child failure');
    state = await reply(state, { cancel: true });
    expect(state.status, state.error).toBe('completed');
    expect(logs()).toEqual(scenario === 'committed-error' ? ['before'] : []);
  });

test('ancestor CALL_TO_ADD closes only the aggregate frame, resumes its retained XF000 caller once', async () => {
  const { f, start, reply } = setup('AncestorNested', (f) => {
    f.edit.scripts = [];
    const root = newFunction('Root', f.header, 'XF000');
    root.scripts = [
      f.script(
        'execute',
        '',
        `
      var held={marker:'root'}; instance.setVariant('held',held); instance.callFunction('${f.edit.id}');
      if(held!==instance.getVariant('held')) throw Error('root reconstructed');
      instance.returnMap.put('ROOT_RESUMED','once');
    `,
      ),
    ];
    f.document.functions.push(root);
    f.child.scripts[0]!.text =
      "instance.returnMap.put('RETURN_TO','Root'); instance.returnMap.put('RETURN_CODE','99');";
  });
  let state = await start('Root');
  const first = aggregate(state);
  state = await reply(state, {
    action: 'aggregateAddition',
    aggregateAddition: {
      action: 'call',
      key: f.key,
      revision: first.snapshot.revision,
      button: 0,
      draft: { header: { TITLE: 'unsaved' }, rows: [] },
    },
  });
  expect(state.status, state.error).toBe('completed');
  expect(state.result).toMatchObject({ RETURN_CODE: '21', ROOT_RESUMED: 'once' });
  expect(state.result?.RETURN_TO).toBeUndefined();
});

for (const nested of [false, true])
  for (const route of ['self', 'empty'])
    for (const invalidKey of [false, true])
      test(`RV-03: ${nested ? 'common child' : 'ordinary'} CALL_TO_ADD ${route} BC cancellation closes after suspension (invalid key=${invalidKey}) and retains only the child checkpoint`, async () => {
        const { f, store, id, start, reply } = setup(
          'BCCancel' + nested + route + invalidKey,
          (f) => {
            f.edit.scripts = [];
            const root = newFunction('Root', f.header, 'XF000');
            root.scripts = [
              f.script(
                'execute',
                '',
                `
          var held={marker:'root'}; instance.setVariant('held',held); instance.callFunction('${f.edit.id}');
          if(held!==instance.getVariant('held')) throw Error('root replaced');
          instance.returnMap.put('ROOT_RESUMED','once');
        `,
              ),
            ];
            f.document.functions.push(root);
            f.child.scripts[0]!.text = `
          session.setAttribute('Checkpoint','kept');
          instance.parmMap.clear(); instance.callFunction('${f.grandchild.id}');
          var after=instance.createTableEvaluator('${f.log.id}');
          after.setValueOf('${f.log.id}_ID','after'); after.setValueOf('${f.log.id}_TEXT','uncommitted');
          if(after.insert(false)!==1) throw Error('uncommitted insert missing');
          session.setAttribute('AfterCheckpoint','discard');
          instance.returnMap.put('RETURN_TO','${route === 'self' ? f.edit.id : ''}');
          instance.returnMap.put('RETURN_CODE','00'); instance.returnMap.put('ITEM','X');
          instance.returnMap.put('VERSION','1'); instance.returnMap.put('LABEL','mapped');
        `;
            f.edit.details[0]!.scripts = [
              f.script(
                'BC',
                'AR()',
                `
          var field=${f.detail.id}_LABEL; var old=field.oldValue;
          var input=session.getInputDialog(); input.request('BC before parent cancel');
          if(field!==${f.detail.id}_LABEL || field.oldValue!==old) throw Error('BC scope replaced');
          session.setAttribute('BCCancelEffect','discard');
          instance.cancelWithMessage('BC parent cancelled');
          ${invalidKey ? `${f.detail.id}_${f.code}.value='';` : ''}
        `,
              ),
            ];
          },
        );
        const raw = () => {
          const db = openDatabase(join(store.root, id, 'data.sqlite3'));
          try {
            return {
              header: db
                .prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.header.id)))
                .all(),
              detail: db
                .prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.detail.id)))
                .all(),
              log: db
                .prepare(
                  'SELECT * FROM ' +
                    quote(physicalTable(db, f.document.id, f.log.id)) +
                    ' ORDER BY ID',
                )
                .all(),
              history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
              versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
            };
          } finally {
            db.close();
          }
        };
        const before = raw();
        let state = await start(nested ? 'Root' : f.edit.id);
        const initial = aggregate(state);
        state = await reply(state, {
          action: 'aggregateAddition',
          aggregateAddition: {
            action: 'call',
            key: f.key,
            revision: initial.snapshot.revision,
            button: 0,
            draft: { header: { TITLE: 'unsaved' }, rows: [] },
          },
        });
        expect(state.pending?.dialog.kind, state.error).toBe('record');
        state = await reply(state, {
          action: 'save',
          values: { [f.log.id + '.ID']: 'durable', [f.log.id + '.TEXT']: 'saved child' },
        });
        expect(state.pending?.dialog.kind, state.error).toBe('input');
        expect(state.pending?.dialog.title).toBe('BC before parent cancel');
        expect(store.executionState(id, state.id, 'owner')).toEqual(state);
        const checkpoint = raw();
        expect(checkpoint.header).toEqual(before.header);
        expect(checkpoint.detail).toEqual(before.detail);
        expect(checkpoint.log).toMatchObject([{ ID: 'durable', TEXT: 'saved child' }]);
        expect(checkpoint.history).toHaveLength(before.history.length + 1);
        expect(checkpoint.versions).toHaveLength(before.versions.length + 1);
        const answer = { stepId: state.pending!.stepId, cancel: false, values: {} };
        const completed = await store.replyExecution(id, state.id, answer, 'owner');
        expect(completed.status, completed.error).toBe('completed');
        expect(completed.pending).toBeUndefined();
        expect(completed.result).toMatchObject({
          RETURN_CODE: '21',
          ...(nested ? { ROOT_RESUMED: 'once' } : {}),
        });
        expect(completed.result).not.toHaveProperty('RETURN_MESSAGE');
        expect(completed.logs).toContain('BC parent cancelled');
        expect(await store.replyExecution(id, state.id, answer, 'owner')).toEqual(completed);
        expect(raw()).toEqual(checkpoint);
        const attributes = store.activeApplication(id, 'owner').session.attributes;
        expect(attributes.Checkpoint).toBe('kept');
        expect(attributes.AfterCheckpoint).toBe('discard');
        expect(attributes.BCCancelEffect).toBe('discard');
      });

function cancellationSnapshot(
  store: ProjectStore,
  id: string,
  f: ReturnType<typeof retainedOwnerLifetimeFixture>,
) {
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  try {
    return {
      tables: [f.header, f.detail, f.log].map((table) =>
        db
          .prepare(
            'SELECT * FROM ' + quote(physicalTable(db, f.document.id, table.id)) + ' ORDER BY 1',
          )
          .all(),
      ),
      history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
      versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
    };
  } finally {
    db.close();
  }
}

const cancellationCases = (['row-input', 'row-call', 'reload', 'check', 'save'] as const).flatMap(
  (path) =>
    [false, true].flatMap((nested) =>
      (path.startsWith('row-') ? [false, true] : [false]).map((invalidKey) => ({
        path,
        nested,
        invalidKey,
      })),
    ),
);

test.each(cancellationCases)(
  'RV-04: $path (common child=$nested, invalid key=$invalidKey) closes the cancelled owner, preserving only the checkpoint',
  async ({ path, nested, invalidKey }) => {
    let rootId = '';
    const { f, store, id, start, reply } = setup(
      'CancelTurn' + path.replaceAll('-', '') + nested + invalidKey,
      (f) => {
        rootId = configureAggregateCancellation(f, path, invalidKey).id;
      },
    );
    const before = cancellationSnapshot(store, id, f);
    let state = await start(nested ? rootId : f.edit.id);
    expect(state.pending?.dialog.kind, state.error).toBe('record');
    state = await reply(state, {
      action: 'save',
      values: { [f.log.id + '.ID']: 'durable', [f.log.id + '.TEXT']: 'saved child' },
    });
    const offered = aggregate(state);
    const checkpoint = cancellationSnapshot(store, id, f);
    expect(checkpoint.tables[0]).toEqual(before.tables[0]);
    expect(checkpoint.tables[1]).toEqual([]);
    expect(checkpoint.tables[2]).toMatchObject([{ ID: 'durable', TEXT: 'saved child' }]);
    expect(checkpoint.history).toHaveLength(before.history.length + 1);
    expect(checkpoint.versions).toHaveLength(before.versions.length + 1);
    const input = {
      definitionRevision: offered.snapshot.definitionRevision,
      revision: offered.snapshot.revision,
      offerRevision: offered.snapshot.offerRevision,
      key: f.key,
      header: { TITLE: 'unsaved' },
      rows: [],
    };
    state = await reply(state, cancellationRequest(path, input, f));
    expect(state.pending?.dialog.kind, state.error).toBe('input');
    expect(state.pending?.dialog.title).toBe(
      path === 'row-call' ? 'cancel owner after child wait' : 'cancel owner after rule wait',
    );
    expect(store.executionState(id, state.id, 'owner')).toEqual(state);
    expect(() => store.executionState(id, state.id, 'foreign')).toThrow('見つかりません');
    const answer = { stepId: state.pending!.stepId, cancel: false, values: {} };
    const completed = await store.replyExecution(id, state.id, answer, 'owner');
    expect(completed.status, completed.error).toBe('completed');
    expect(completed.pending).toBeUndefined();
    expect(completed.result).toMatchObject({
      // Native SAVE cancellation reports 20; admission, CHECK and reload do not.
      RETURN_CODE: path === 'save' ? '20' : '21',
      ...(nested ? { ROOT_RESUMED: 'once' } : {}),
    });
    expect(completed.result).not.toHaveProperty('RETURN_MESSAGE');
    expect(completed.logs).toContain('aggregate parent cancelled');
    expect(completed.commits).toBe(1);
    if (invalidKey) expect(completed.logs.join('\n')).toContain('BC failure after cancellation');
    expect(await store.replyExecution(id, state.id, answer, 'owner')).toEqual(completed);
    expect(cancellationSnapshot(store, id, f)).toEqual(checkpoint);
    const attributes = store.activeApplication(id, 'owner').session.attributes;
    expect(attributes.Checkpoint).toBe('kept');
    expect(attributes.AfterCheckpoint).toBe('discard');
    expect(attributes.CancelEffect).toBe('discard');
  },
);

function cancellationRequest(
  path: AggregateCancellationPath,
  input: NonNullable<ExecutionReply['aggregate']>,
  f: ReturnType<typeof retainedOwnerLifetimeFixture>,
): Partial<ExecutionReply> {
  if (path === 'reload') return { action: 'aggregateReload', aggregate: input };
  if (path === 'check' || path === 'save') return { action: path, aggregate: input };
  return {
    action: 'aggregateRow',
    aggregate: input,
    row: {
      rowId: 'new-row',
      version: 1,
      values: { [f.code]: 'X', [f.version]: '1', LABEL: 'new detail' },
      header: input.header,
      offerRevision: input.offerRevision,
    },
  };
}

for (const nested of [false, true])
  test(`RV-04 adjacent: cancelled initial read cannot retry key input (common child=${nested})`, async () => {
    let rootId = '';
    const { f, store, id, start, reply } = setup('KeyRetryCancel' + nested, (f) => {
      rootId = configureAggregateCancellation(f, 'row-input').id;
      f.edit.details[0]!.scripts = [];
      const read = f.edit.scripts[0]!;
      read.event = 'BR';
      read.phase = '';
      read.text += `
        var input=session.getInputDialog(); input.request('cancel before missing header');
        instance.cancelWithMessage('initial read cancelled');
      `;
    });
    let state = await start(nested ? rootId : f.edit.id, {});
    expect(state.pending?.dialog.title, state.error).toBe(f.edit.name + '・見出しキー');
    state = await reply(state, { values: { ...f.key, ACCOUNT: 'missing' } });
    expect(state.pending?.dialog.kind, state.error).toBe('record');
    state = await reply(state, {
      action: 'save',
      values: { [f.log.id + '.ID']: 'durable', [f.log.id + '.TEXT']: 'saved child' },
    });
    expect(state.pending?.dialog.title, state.error).toBe('cancel before missing header');
    const checkpoint = cancellationSnapshot(store, id, f);
    const completed = await reply(state, {});
    expect(completed.status, completed.error).toBe('completed');
    expect(completed.pending).toBeUndefined();
    expect(completed.result).toMatchObject({
      RETURN_CODE: '21',
      ...(nested ? { ROOT_RESUMED: 'once' } : {}),
    });
    expect(completed.result).not.toHaveProperty('RETURN_MESSAGE');
    expect(completed.logs).toContain('initial read cancelled');
    expect(completed.commits).toBe(1);
    expect(cancellationSnapshot(store, id, f)).toEqual(checkpoint);
    expect(store.activeApplication(id, 'owner').session.attributes.AfterCheckpoint).toBe('discard');
  });

for (const nested of [false, true])
  test(`RV-04 adjacent: global stop during row BC unwinds previews and frames without losing the child checkpoint (common child=${nested})`, async () => {
    let rootId = '';
    const { f, store, id, start, reply } = setup('RowBCStop' + nested, (f) => {
      rootId = configureAggregateCancellation(f, 'row-call').id;
    });
    let state = await start(nested ? rootId : f.edit.id);
    state = await reply(state, {
      action: 'save',
      values: { [f.log.id + '.ID']: 'durable', [f.log.id + '.TEXT']: 'saved child' },
    });
    const offered = aggregate(state);
    const checkpoint = cancellationSnapshot(store, id, f);
    state = await reply(
      state,
      cancellationRequest(
        'row-call',
        {
          definitionRevision: offered.snapshot.definitionRevision,
          revision: offered.snapshot.revision,
          key: f.key,
          header: { TITLE: 'unsaved' },
          rows: [],
        },
        f,
      ),
    );
    expect(state.pending?.dialog.title, state.error).toBe('cancel owner after child wait');
    const completed = await store.cancelExecution(id, state.id, 'owner');
    expect(completed.status, completed.error).toBe('cancelled');
    expect(completed.pending).toBeUndefined();
    expect(completed.commits).toBe(1);
    expect(await store.cancelExecution(id, state.id, 'owner')).toEqual(completed);
    expect(cancellationSnapshot(store, id, f)).toEqual(checkpoint);
    const attributes = store.activeApplication(id, 'owner').session.attributes;
    expect(attributes.Checkpoint).toBe('kept');
    expect(attributes.AfterCheckpoint).toBe('discard');
  });
