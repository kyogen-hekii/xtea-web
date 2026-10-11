import { expect, test, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  newFunction,
  type AggregateDialog,
  type BatchDialog,
  type ExecutionReply,
  type ExecutionState,
  type ModelScript,
} from '@xtea/model';
import { batchGroupingFixture } from '../../../tests/fixtures/batch-grouping';
import { retainedPromptFixture } from '../../../tests/fixtures/prompt-exchange';
import { ownerCollisionFixture } from '../../../tests/fixtures/owner-collision';
import { ProjectStore } from './index';
import { RuleExecution } from './application-rule-execution';
import { openDatabase } from './sqlite';
import { bindSession, newRuntimeSession } from './application-session';
import { applicationRecord } from './application-runtime';

const script = (text: string): ModelScript => ({
  id: 'prompt',
  name: '',
  event: 'execute',
  phase: '',
  attributes: {},
  text,
});
function batch(state: ExecutionState): BatchDialog {
  if (state.pending?.dialog.kind !== 'batch') throw Error(JSON.stringify(state));
  return state.pending.dialog;
}
function aggregate(state: ExecutionState): AggregateDialog {
  if (state.pending?.dialog.kind !== 'aggregate') throw Error(JSON.stringify(state));
  return state.pending.dialog;
}
function replies(store: ProjectStore, id: string) {
  return (state: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
}
async function batchSetup(child: (functionId: string) => string) {
  const f = batchGroupingFixture('ReviewBatch');
  f.batch.scripts = [];
  f.follow.scripts = [script(child(f.batch.id))];
  const mappings = (source: string) =>
    `PROMPT_CALL(${f.follow.id}),PROMPT_CALL_TO_PUT(${source}),PROMPT_CALL_TO_PUT_TO(INPUT),PROMPT_CALL_TO_GET(VALUE),PROMPT_CALL_TO_GET_TO(${source})`;
  f.batch.columns.find((field) => field.source === f.table.id + '.NOTE')!.options = mappings(
    f.table.id + '.NOTE',
  );
  f.batch.batchFields!.find((field) => field.source === f.header.id + '.COMMENT')!.options =
    mappings(f.header.id + '.COMMENT');
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-prompt-review-')));
  const id = store.create({ name: 'Review' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const start = (functionId: string, parameters = {}) =>
    store.startExecution(
      id,
      functionId,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  await start(f.seed.id);
  const reply = replies(store, id);
  let state = await start(f.batch.id, { RETURN_TO: 'Kept' });
  state = await reply(state, {
    action: 'batchQuery',
    query: { search: '', direction: 'asc', offset: 0 },
  });
  const row = batch(state).page!.records.find((row) => row.key.ID === '1')!;
  state = await reply(state, {
    action: 'batchButton',
    source: batch(state).buttons.find((button) => button.action === 'NEXT')!.id,
    selections: [{ key: row.key, revision: row.revision }],
  });
  const record = (key: typeof row.key) => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      bindSession(db, newRuntimeSession(db, f.document, 1), f.document);
      return applicationRecord(db, f.edit.id, key);
    } finally {
      db.close();
    }
  };
  return { ...f, store, id, reply, state, record };
}

for (const caller of ['batch-field', 'batch-cell'] as const)
  for (const route of ['', 'self', 'MENU', 'Ancestor'])
    test(`RV-R28-02 ${caller}: route ${JSON.stringify(route)} changes only source-defined caller RETURN_TO`, async () => {
      const f = await batchSetup(
        (id) =>
          `instance.returnMap.put('RETURN_CODE','99');instance.returnMap.put('VALUE','ignored');instance.returnMap.put('RETURN_TO',${JSON.stringify(route === 'self' ? id : route)});`,
      );
      let state = f.state;
      const row = batch(state).rows[0]!;
      state = await f.reply(state, {
        action: caller === 'batch-field' ? 'batchFieldPrompt' : 'batchCellPrompt',
        source: caller === 'batch-field' ? f.header.id + '.COMMENT' : f.table.id + '.NOTE',
        selection: caller === 'batch-cell' ? { key: row.key, revision: row.revision } : undefined,
        edits: [
          {
            key: row.key,
            revision: row.revision,
            values: { [f.table.id + '.NOTE']: 'parent draft' },
          },
        ],
        batchValues: { [f.header.id + '.COMMENT']: 'batch draft' },
      });
      if (route === '' || route === 'self') {
        expect(batch(state).stage).toBe('edit');
        expect(batch(state).rows[0]!.values[f.table.id + '.NOTE']).toBe('parent draft');
        expect(batch(state).batch!.values[f.header.id + '.COMMENT']).toBe('batch draft');
        expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
        state = await f.reply(state, { cancel: true });
      }
      expect(state.status, state.error).toBe('completed');
      expect(state.result!.RETURN_CODE).toBe('21');
      if (route === 'self') expect(state.result).not.toHaveProperty('RETURN_TO');
      else expect(state.result!.RETURN_TO).toBe(route === 'MENU' ? 'MENU' : 'Kept');
    });

for (const rowPrompt of [false, true])
  for (const route of ['', 'self', 'MENU', 'Ancestor'])
    test(`RV-R28-02 XF310 ${rowPrompt ? 'detail' : 'header'}: route ${JSON.stringify(route)} uses caller map`, async () => {
      const f = retainedPromptFixture('ReviewAggregate');
      f.picker.scripts = [
        script(
          `instance.returnMap.put('RETURN_CODE','99');instance.returnMap.put('VALUE','ignored');instance.returnMap.put('RETURN_TO',${JSON.stringify(route === 'self' ? f.aggregate.id : route)});`,
        ),
      ];
      const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-prompt-route-')));
      const id = store.create({ name: 'Routes' }).id;
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.doc.id);
      store.writeApplicationRecord(id, 'ReviewAggregate_PROJECT_EDIT', 'create', {
        definitionRevision: 1,
        values: { TENANT: '2026', CODE: 'A', TITLE: 'before header' },
      });
      store.writeApplicationRecord(id, 'ReviewAggregate_TASK_EDIT', 'create', {
        definitionRevision: 1,
        values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before row', COST: '1.25' },
      });
      let state = await store.startExecution(
        id,
        f.aggregate.id,
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: { TENANT: '2026', CODE: 'A', RETURN_TO: 'Kept' },
        },
        'owner',
      );
      const snapshot = aggregate(state).snapshot;
      const reply = replies(store, id);
      state = await reply(state, {
        action: 'prompt',
        source: rowPrompt ? f.detail.id + '.LABEL' : f.header.id + '.TITLE',
        aggregatePromptRow: rowPrompt ? 0 : undefined,
        aggregate: {
          key: snapshot.header.key,
          revision: snapshot.revision,
          definitionRevision: 1,
          offerRevision: snapshot.offerRevision,
          header: { TITLE: 'header draft' },
          rows: snapshot.rows.map((row) => ({
            operation: 'update',
            key: row.key,
            revision: row.revision,
            values: { LABEL: 'row draft' },
          })),
        },
      });
      if (route === '' || route === 'self') {
        expect(aggregate(state).input!.header.TITLE).toBe('header draft');
        expect(aggregate(state).input!.rows[0]!.values.LABEL).toBe('row draft');
        expect(store.executionState(id, state.id, 'owner')).toEqual(state);
        state = await reply(state, { cancel: true });
      }
      expect(state.status, state.error).toBe('completed');
      expect(state.result!.RETURN_CODE).toBe('21');
      if (route === 'self') expect(state.result).not.toHaveProperty('RETURN_TO');
      else expect(state.result!.RETURN_TO).toBe(route === 'MENU' ? 'MENU' : 'Kept');
    });

test.each(['00', '10', '20', '21', '99'])(
  'RV-R28-03 XF110 cell: GET code %s and subsequent UPDATE never save unsuccessful returns',
  async (code) => {
    const f = await batchSetup(
      (id) =>
        `instance.returnMap.put('RETURN_CODE',${JSON.stringify(code)});instance.returnMap.put('RETURN_TO','${id}');instance.returnMap.put('VALUE','child replacement');`,
    );
    let state = f.state;
    const row = batch(state).rows[0]!;
    const original = f.record(row.key);
    state = await f.reply(state, {
      action: 'batchCellPrompt',
      source: f.table.id + '.NOTE',
      selection: { key: row.key, revision: row.revision },
      edits: [
        {
          key: row.key,
          revision: row.revision,
          values: { [f.table.id + '.NOTE']: 'parent draft', [f.table.id + '.COUNT']: '9' },
        },
      ],
      batchValues: { [f.header.id + '.COMMENT']: 'batch draft' },
    });
    const expected = code === '00' ? 'child replacement' : 'parent draft';
    expect(batch(state).rows[0]!.values[f.table.id + '.NOTE']).toBe(expected);
    expect(batch(state).rows[0]!.values[f.table.id + '.COUNT']).toBe('9');
    expect(batch(state).batch!.values[f.header.id + '.COMMENT']).toBe('batch draft');
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
    expect(f.record(row.key)).toEqual(original);
    state = await f.reply(state, {
      action: 'batchButton',
      source: batch(state).buttons.find((button) => button.action === 'UPDATE')!.id,
      batchFollowUp: false,
    });
    expect(state.status, JSON.stringify(state)).toBe('completed');
    expect(state.result!.RETURN_CODE).toBe('20');
    const saved = f.store.applicationRecord(f.id, f.edit.id, row.key, 'owner');
    expect(saved.values[f.table.id + '.NOTE']).toBe(expected);
    expect(saved.values[f.table.id + '.COUNT']).toBe('9');
  },
);

for (const kind of ['references', 'header-primary', 'detail-primary', 'noncollision'] as const)
  test(`RV-R28-04 XF310 ${kind}: header overlays PUT only; independently owned row/current/old state survives`, async () => {
    const f = ownerCollisionFixture(
      kind === 'noncollision' ? 'references' : kind,
      'PromptCollision',
    );
    if (kind === 'noncollision') {
      f.header.references[0]!.alias = 'headerLookup';
      f.fn.fields.find((field) => field.source === 'lookup.NUMBER')!.source = 'headerLookup.NUMBER';
    }
    const headerNumber = kind === 'noncollision' ? 'headerLookup.NUMBER' : f.alias + '.NUMBER';
    const rowNumber = f.alias + '.NUMBER';
    const child = newFunction('CollisionPicker', f.header, 'XF000');
    child.table = '';
    child.scripts = [
      script(`
      var d=session.getInputDialog();d.setMessage(JSON.stringify({number:instance.parmMap.get('NUMBER'),header:instance.parmMap.get('HEADER'),row:instance.parmMap.get('ROW')}));d.request('Collision child');
      instance.returnMap.put('VALUE','selected');
    `),
    ];
    f.document.functions.push(child);
    f.fn.details[0]!.columns.find((field) => field.source === f.detail.id + '.LABEL')!.options =
      `PROMPT_CALL(${child.id}),PROMPT_CALL_TO_PUT(${rowNumber};${f.header.id}.TITLE;${f.detail.id}.LABEL),PROMPT_CALL_TO_PUT_TO(NUMBER;HEADER;ROW),PROMPT_CALL_TO_GET(VALUE),PROMPT_CALL_TO_GET_TO(${f.detail.id}.LABEL)`;
    f.fn.details[0]!.scripts.push({
      ...script(
        `if(${f.detail.id}_LABEL.getOldValue()!=='before row')throw Error('detail oldValue changed');if(${headerNumber.replace('.', '_')}.getOldValue()!==10)throw Error('header oldValue changed');`,
      ),
      event: 'AU',
    });
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-prompt-collision-')));
    const id = store.create({ name: kind }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    for (const [CODE, NUMBER] of [
      ['A', '10'],
      ['B', '20'],
    ])
      store.writeApplicationRecord(id, f.prefix + '_LOOKUP_EDIT', 'create', {
        definitionRevision: 1,
        values: { CODE: CODE!, NUMBER: NUMBER! },
      });
    store.writeApplicationRecord(id, f.prefix + '_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: {
        TENANT: '2026',
        CODE: 'A',
        TITLE: 'before header',
        REF: 'A',
        ...(kind === 'header-primary' ? { NUMBER: '10' } : {}),
      },
    });
    if (kind === 'header-primary')
      store.writeApplicationRecord(id, f.prefix + '_PROJECT_EDIT', 'create', {
        definitionRevision: 1,
        values: { TENANT: '2026', CODE: 'B', TITLE: 'other', NUMBER: '20' },
      });
    store.writeApplicationRecord(id, f.prefix + '_TASK_EDIT', 'create', {
      definitionRevision: 1,
      values: {
        YEAR: '2026',
        OWNER: 'A',
        SEQ: '1',
        LABEL: 'before row',
        REF: 'B',
        ...(kind === 'detail-primary' ? { NUMBER: '20' } : {}),
      },
    });
    let state = await store.startExecution(
      id,
      f.fn.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: { TENANT: '2026', CODE: 'A' } },
      'owner',
    );
    const snapshot = aggregate(state).snapshot;
    const reply = replies(store, id);
    const originalStates = RuleExecution.prototype.states;
    const rowStates: ReturnType<RuleExecution['states']>[] = [];
    const headerStates: ReturnType<RuleExecution['states']>[] = [];
    const statesSpy = vi.spyOn(RuleExecution.prototype, 'states').mockImplementation(function (
      this: RuleExecution,
      ...args
    ) {
      const states = originalStates.apply(this, args);
      if (states[f.detail.id + '_SEQ']) rowStates.push(structuredClone(states));
      else if (states[f.header.id + '_TITLE']) headerStates.push(structuredClone(states));
      return states;
    });
    try {
      state = await reply(state, {
        action: 'prompt',
        source: f.detail.id + '.LABEL',
        aggregatePromptRow: 0,
        aggregate: {
          key: snapshot.header.key,
          revision: snapshot.revision,
          definitionRevision: 1,
          offerRevision: snapshot.offerRevision,
          header: { TITLE: 'header draft' },
          rows: snapshot.rows.map((row) => ({
            operation: 'update',
            key: row.key,
            revision: row.revision,
            values: { LABEL: 'row draft' },
          })),
        },
      });
      expect(state.pending!.dialog.kind).toBe('input');
      const sent = JSON.parse(state.pending!.dialog.message!);
      expect(sent).toEqual({
        number: kind === 'noncollision' ? '20.00' : kind === 'header-primary' ? '10' : '10.00',
        header: 'header draft',
        row: 'row draft',
      });
      expect(store.executionState(id, state.id, 'owner')).toEqual(state);
      state = await reply(state, {});
      const offer = aggregate(state);
      expect(Number(offer.snapshot.header.values[headerNumber])).toBe(10);
      expect(Number(offer.snapshot.rows[0]!.values[rowNumber])).toBe(20);
      expect(offer.input!.rows[0]!.values.LABEL).toBe('selected');
      const detailState = rowStates.at(-1)![rowNumber.replace('.', '_')]!;
      const headerState = headerStates.at(-1)![headerNumber.replace('.', '_')]!;
      expect(Number(detailState.value)).toBe(20);
      expect(Number(detailState.oldValue)).toBe(20);
      expect(Number(headerState.value)).toBe(10);
      expect(Number(headerState.oldValue)).toBe(10);
      state = await reply(state, { action: 'save', aggregate: offer.input });
      expect(state.status, JSON.stringify(state)).toBe('completed');
      expect(state.result!.RETURN_CODE).toBe('20');
    } finally {
      statesSpy.mockRestore();
      if (state.status === 'waiting') await store.cancelExecution(id, state.id, 'owner');
    }
  });
