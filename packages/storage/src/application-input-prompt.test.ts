import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  type ExecutionReply,
  type ExecutionState,
  promptParameters,
  promptCall,
  inputPromptCall,
  definitionDiagnostics,
} from '@xtea/model';
import { inputPromptFixture, numericPromptFixture } from '../../../tests/fixtures/prompt-exchange';
import { ProjectStore } from './index';

function setup(outcome = 'normal') {
  const definition = inputPromptFixture('Typed'),
    doc = definition.documents[0]!;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-input-prompt-')));
  const id = store.create({ name: 'Typed prompt' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  store.writeApplicationRecord(id, 'Typed_EDIT', 'create', {
    definitionRevision: 1,
    values: { ID: '1', TITLE: 'Selected' },
  });
  const start = () =>
    store.startExecution(
      id,
      'Typed_START',
      { requestId: randomUUID(), definitionRevision: 1, parameters: { OUTCOME: outcome } },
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
  const prompt = (state: ExecutionState) =>
    reply(state, { action: 'inputPrompt', source: '0', values: { '0': 'accepted parent draft' } });
  const restored = (state: ExecutionState) => store.executionState(id, state.id, 'owner');
  return { store, id, doc, definition, start, reply, prompt, restored };
}

function fields(state: ExecutionState) {
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending?.dialog.kind).toBe('input');
  return Object.fromEntries(
    state.pending!.dialog.fields.map((field) => [field.parmID, field.value]),
  );
}

test.each([true, false])(
  'NUMERIC trusted GET rounds before re-prompt and confirmed getValue (editable=%s)',
  async (editable) => {
    const definition = numericPromptFixture(editable),
      doc = definition.documents[0]!;
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-numeric-exchange-')));
    const id = store.create({ name: 'Numeric exchange' }).id;
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, doc.id);
    const reply = (state: ExecutionState, input: Partial<ExecutionReply> = {}) =>
      store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
        'owner',
      );
    let state = await store.startExecution(
      id,
      'Numeric_START',
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(fields(state).amount).toBe('8.88'); // guest .setValue uses the same adapter
    for (const sent of [8.88, 1.23]) {
      state = await reply(state, {
        action: 'inputPrompt',
        source: '0',
        values: { '1': String(sent) },
      });
      expect(state.pending?.dialog.title, state.error).toBe('Numeric child');
      expect(state.pending?.dialog.message).toBe('Received ' + Math.fround(sent));
      state = await reply(state);
      expect(fields(state).amount).toBe('1.23'); // before validation or guest final setters
      state = store.executionState(id, state.id, 'owner');
      expect(fields(state).amount).toBe('1.23');
      expect(state.pending!.dialog.fields[1]!.editable).toBe(editable);
      if (!editable) {
        expect(() =>
          reply(state, { action: 'inputPrompt', source: '0', values: { '1': '1.234' } }),
        ).toThrow('変更できない');
        expect(store.executionState(id, state.id, 'owner')).toEqual(state);
      }
    }
    state = await reply(state, { values: { '1': '1.23' } });
    expect(state.status, state.error).toBe('completed');
    expect(state.result?.VALUES).toEqual({ value: Math.fround(1.23), request: 0 });
  },
);

test.each(['normal', 'code10', 'MENU'])(
  'InputDialog nested %s exchange retains typed zero/empty/false/null and field identity across restore',
  async (outcome) => {
    const f = setup(outcome);
    let state = await f.start();
    expect(fields(state).code).toBe('draft');
    state = await f.prompt(state);
    expect(state.pending?.dialog.title).toBe('Child input');
    state = await f.reply(state, {
      action: 'inputPrompt',
      source: '0',
      values: { '0': 'nested draft' },
    });
    expect(state.pending?.dialog.kind).toBe('selection');
    state = f.restored(state);
    const page = f.store.queryExecution(f.id, state.id, state.pending!.stepId, {}, 'owner');
    expect(() =>
      f.reply(state, {
        values: { CODE: 'forged' },
        selection: { key: { ID: '2' }, revision: page.records[0]!.revision },
      }),
    ).toThrow();
    const row = page.records[0]!;
    state = await f.reply(state, {
      values: { 'Typed_CHOICE.TITLE': 'forged browser return' },
      selection: { key: row.key, revision: row.revision },
    });
    expect(fields(state).selected).toBe('Selected');
    state = await f.reply(f.restored(state), {});
    if (outcome !== 'MENU') {
      expect(fields(state)).toMatchObject({
        code: 'Selected',
        number: '0',
        empty: '',
        note: 'keep null',
        flag: false,
      });
      state = await f.reply(f.restored(state), {});
    }
    expect(state.status, state.error).toBe('completed');
    expect(state.result?.VALUES).toEqual({
      code: 'Selected',
      number: 0,
      empty: '',
      note: 'keep null',
      flag: false,
      request: outcome === 'MENU' ? -1 : 0,
    });
    expect(state.commits).toBe(1); // nested XF100 close, not a separate browser transaction
  },
);

test.each(['cancel', 'code99', 'exception', 'invalid'])(
  'InputDialog %s preserves accepted parent draft and can complete without a poisoned failure flag',
  async (outcome) => {
    const f = setup(outcome);
    let state = await f.start();
    state = await f.prompt(state);
    if (outcome === 'cancel') state = await f.reply(state, { cancel: true });
    if (outcome === 'invalid') state = await f.reply(state, { values: { '0': 'will not apply' } });
    expect(fields(state).code).toBe('accepted parent draft');
    // XF000.java:349–357,579–627 returns99: GET is suppressed, diagnostic logged.
    if (outcome === 'exception') expect(state.logs.join(' ')).toContain('child exploded');
    if (outcome === 'invalid') expect(state.pending!.dialog.message).toContain('受け取る項目');
    state = await f.reply(f.restored(state), {});
    expect(state.status, state.error).toBe('completed');
    expect(state.result?.VALUES).toMatchObject({
      code: 'accepted parent draft',
      number: 0,
      empty: '',
      flag: false,
    });
  },
);

test('InputDialog rejects forged sources, protected/unknown inputs, mismatched replay, stale steps and other owners before accepting state', async () => {
  const f = setup();
  let state = await f.start();
  const input = {
    stepId: state.pending!.stepId,
    cancel: false,
    action: 'inputPrompt' as const,
    source: '0',
    values: { '0': 'draft' },
  };
  expect(() => f.reply(state, { ...input, source: '4' })).toThrow('呼び出せません');
  expect(() => f.reply(state, { ...input, values: { '5': 'MENU' } })).toThrow('変更できない');
  expect(() => f.reply(state, { ...input, values: { MADE_UP: 'forged' } })).toThrow('ありません');
  expect(() => f.store.replyExecution(f.id, state.id, input, 'intruder')).toThrow();
  expect(f.restored(state)).toEqual(state);
  state = await f.reply(state, input);
  expect(await f.store.replyExecution(f.id, state.id, input, 'owner')).toEqual(state);
  expect(() =>
    f.store.replyExecution(f.id, state.id, { ...input, values: { '0': 'different' } }, 'owner'),
  ).toThrow('異なる');
  expect(() => f.reply(state, { stepId: randomUUID() })).toThrow('終了');
  await f.store.cancelExecution(f.id, state.id, 'owner');
});

test.each([false, true])(
  'InputDialog prompt errors roll back pending effects but preserve explicit child commits (%s)',
  async (commit) => {
    const f = setup('exception');
    const child = f.definition.documents[0]!.functions.find((fn) => fn.id === 'Typed_CHILD')!;
    child.scripts[0]!.text =
      `
    var op=instance.createTableOperator('Insert','Typed_CHOICE');
    op.addValue('ID',2);op.addValue('TITLE','before error');op.execute();
    ${commit ? `instance.commit();var later=instance.createTableOperator('Insert','Typed_CHOICE');later.addValue('ID',3);later.addValue('TITLE','uncommitted');later.execute();` : ''}
  ` + child.scripts[0]!.text;
    f.store.saveApplication(f.id, 1, f.definition);
    f.store.applyApplication(f.id, 2, f.doc.id);
    let state = await f.store.startExecution(
      f.id,
      'Typed_START',
      { requestId: randomUUID(), definitionRevision: 2, parameters: { OUTCOME: 'exception' } },
      'owner',
    );
    state = await f.prompt(state);
    expect(fields(state).code).toBe('accepted parent draft');
    // XF000.java:349–357,579–627: normal child99 retains the accepted draft.
    expect(state.logs.join(' ')).toContain('child exploded');
    state = await f.reply(state, { cancel: true });
    expect(state.status, state.error).toBe('completed');
    expect(state.commits).toBe(commit ? 1 : 0);
    expect(
      f.store.applicationList(f.id, 'Typed_EDIT', {}).records.map((row) => row.key.ID),
    ).toEqual(commit ? ['1', '2'] : ['1']);
  },
);

test('mapping validation retains raw metadata and diagnoses mismatched exchange lists for Web definitions', () => {
  const f = setup();
  const list = f.doc.functions.find((fn) => fn.type === 'XF100')!;
  list.filters = [
    {
      source: 'Typed_CHOICE.TITLE',
      visible: true,
      caption: '',
      options:
        'PROMPT_CALL(Typed_CHILD),PROMPT_CALL_TO_GET(A;B),PROMPT_CALL_TO_GET_TO(Typed_CHOICE.TITLE)',
    },
  ];
  expect(definitionDiagnostics(f.doc).some((item) => item.path.endsWith('.promptExchange'))).toBe(
    true,
  );
  expect(list.filters[0]!.options).toContain('GET(A;B)');
  const call = promptCall(
    'PROMPT_CALL(Typed_CHILD),PROMPT_CALL_TO_PUT(A;B;C;D),PROMPT_CALL_TO_PUT_TO(a;b;c;d)',
  )!;
  expect(promptParameters(call, (key) => ({ A: 0, B: '', C: null, D: false })[key as 'A'])).toEqual(
    { a: 0, b: '', d: false },
  );
});

test.each(['XF390'] as const)(
  'InputDialog %s target invokes the report owner and preserves input on malformed block definitions',
  async (type) => {
    const f = setup();
    const child = f.definition.documents[0]!.functions.find((fn) => fn.id === 'Typed_CHILD')!;
    child.type = type;
    // Keep the table binding valid; the missing report blocks must fail in the
    // actual owning runtime, not as an unavailable prompt target.
    child.table = f.doc.tables[0]!.id;
    f.store.saveApplication(f.id, 1, f.definition);
    f.store.applyApplication(f.id, 2, f.doc.id);
    const state = await f.store.startExecution(
      f.id,
      'Typed_START',
      { requestId: randomUUID(), definitionRevision: 2, parameters: {} },
      'owner',
    );
    const field = state.pending!.dialog.fields[0]!;
    expect(field.promptDiagnostic).toBeUndefined();
    const call = inputPromptCall(field, state.pending!.dialog.fields);
    expect(call.functionId).toBe(child.id);
    // XF390:147–153,188–201 returns a caught setup-error Map99.
    // XFInputDialogField:442–460 skips GET for99 without throwing or losing
    // the input. Its native report error popup is represented in this dialog.
    const returned = await f.prompt(state);
    expect(fields(returned).code).toBe('accepted parent draft');
    expect(returned.error).toBeUndefined();
    expect(returned.commits).toBe(0);
    expect(returned.logs.join('\n')).toContain('表ブロックは1〜10');
    expect(returned.pending!.dialog.message).toContain('表ブロックは1〜10');
    await f.store.cancelExecution(f.id, returned.id, 'owner');
  },
);
