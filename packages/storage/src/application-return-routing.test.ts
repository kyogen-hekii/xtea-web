import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  newFunction,
  newField,
  type ExecutionState,
  type ExecutionReply,
  type ApplicationDefinition,
} from '@xtea/model';
import { executionFixture } from '../../../tests/fixtures/execution';
import { returnRoutingFixture } from '../../../tests/fixtures/return-routing';
import { ProjectStore } from './index';

const original = JSON.parse(
  readFileSync(
    new URL('../../../docs/inventory/driver-return-routing-reference.json', import.meta.url),
    'utf8',
  ),
);
function setup(definition: ApplicationDefinition, rootId: string) {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-return-routing-')));
  const id = store.create({ name: 'Return routing' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, definition.documents[0]!.id);
  const start = (parameters = {}) =>
    store.startExecution(
      id,
      rootId,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  return { store, id, start, reply };
}

test.each(
  original.binary.returnRouting as {
    type: string;
    target: string;
    middle: Record<string, unknown>;
    root: Record<string, unknown>;
  }[],
)(
  'original $type callFunction target $target preserves continuation and typed return maps',
  async (expected) => {
    expect(original.binary.returnRouting).toEqual(original.pinned.returnRouting);
    const f = executionFixture('DifferentRoutes');
    f.root.id = 'ROOT';
    f.child.id = 'LEAF';
    f.child.scripts[0]!.text = `instance.returnMap.clear();instance.returnMap.put('RETURN_CODE','10');instance.returnMap.put('VALUE','selected');instance.returnMap.put('RETURN_TO',${JSON.stringify(expected.target)});`;
    const middle = newFunction('MIDDLE', f.table, expected.type);
    middle.scripts = [
      {
        id: 'call',
        name: 'call',
        event: expected.type === 'XF000' ? 'execute' : 'BC',
        phase: expected.type === 'XF000' ? '' : 'BR()',
        attributes: {},
        text: `
      instance.callFunction('LEAF');instance.returnMap.put('AFTER_MIDDLE','ran');
      ${expected.type === 'XF200' ? `DifferentRoutes_Rows_NOTE.value=JSON.stringify(instance.returnMap);` : ''}
    `,
      },
    ];
    f.root.scripts[0]!.text = `instance.callFunction('MIDDLE');instance.returnMap.put('AFTER_ROOT','ran');`;
    f.document.functions = [f.root, middle, f.child];
    const s = setup(f.definition, f.root.id);
    let state = await s.start();
    if (expected.type === 'XF200') {
      expect(state.pending?.dialog.kind).toBe('record');
      if (state.pending?.dialog.kind !== 'record') throw new Error(state.error);
      expect(JSON.parse(state.pending.dialog.values[f.table.id + '.NOTE']!)).toEqual(
        expected.middle,
      );
      state = await s.reply(state, {
        action: 'save',
        values: { [f.table.id + '.ID']: '1', [f.table.id + '.COUNT']: '1' },
      });
      // Save adds its own key, while original callFunction probe compares only returned maps.
      expect(state.result).toMatchObject(expected.root);
    } else expect(state.result).toEqual(expected.root);
    expect(state.status, state.error).toBe('completed');
  },
);

test.each(['root', 'menu'] as const)(
  'three-level list return to %s resumes each caller and commits parent work once',
  async (target) => {
    const f = returnRoutingFixture('Nested' + target, target);
    const s = setup(f.definition, f.root.id);
    const state = await s.start();
    expect(state.pending?.dialog.kind).toBe('selection');
    const page = s.store.queryExecution(s.id, state.id, state.pending!.stepId, {}, 'owner');
    const input = {
      action: 'returnRows' as const,
      selections: [{ key: page.records[1]!.key, revision: page.records[1]!.revision }],
    };
    const done = await s.reply(state, input);
    expect(done.status, done.error).toBe('completed');
    expect(done.commits).toBe(1);
    expect(done.result).toMatchObject({
      MIDDLE_RESUMED: 'middle',
      ROOT_RESUMED: true,
      [f.table.id + '.ID']: '2',
    });
    if (target === 'menu') expect(done.result?.RETURN_TO).toBe('MENU');
    else expect(done.result).not.toHaveProperty('RETURN_TO');
    expect(await s.reply(state, input)).toEqual(done);
    expect(s.store.applicationList(s.id, f.selection.id, {}, 'owner').total).toBe(3);
  },
);

test.each(
  ['KEYS', 'COLUMNS'].flatMap((parmType) =>
    [false, true].map((multiple) => ({ parmType, multiple })),
  ),
)(
  'NULL action uses original typed $parmType sentinels (multiple=$multiple) and commits without a queried row',
  async ({ parmType, multiple }) => {
    const f = returnRoutingFixture('NullReply');
    f.selection.attributes.ParmType = parmType;
    if (!multiple)
      f.selection.buttons = f.selection.buttons.filter((button) => button.action !== 'RETURN_ROWS');
    f.table.fields.push(newField('DATE', '日付'), newField('TIME', '時間'));
    f.table.fields.find((field) => field.id === 'DATE')!.type = 'DATE';
    f.table.fields.find((field) => field.id === 'TIME')!.type = 'TIME';
    f.selection.columns.push(
      ...['DATE', 'TIME'].map((field) => ({
        source: f.table.id + '.' + field,
        caption: field,
        options: '',
        visible: true,
      })),
    );
    const s = setup(f.definition, f.root.id);
    const state = await s.start();
    const input = {
      action: 'returnNull' as const,
      values: { RETURN_CODE: '99', [f.table.id + '.ID']: 'forged' },
    };
    const done = await s.reply(state, input);
    expect(done.status, done.error).toBe('completed');
    const expected = original.binary.xf100NullReturns.find(
      (item: { parmType: string; initialCode: string }) =>
        item.parmType === parmType && item.initialCode === '00',
    );
    expect(original.binary.xf100NullReturns).toEqual(original.pinned.xf100NullReturns);
    for (const [key, value] of Object.entries(expected.returnMap))
      expect(done.result?.[key.replace('ROWS.', f.table.id + '.')], key).toEqual(value);
    expect(done.commits).toBe(1);
    expect(await s.reply(state, input)).toEqual(done);
    expect(s.store.applicationList(s.id, f.selection.id, {}, 'owner').total).toBe(3);
  },
);

test('a self-returning NULL prompt clears the parent RETURN_TO while retaining input and the child commit after cancellation', async () => {
  const f = executionFixture('NullPrompt');
  const form = f.document.functions.find((fn) => fn.type === 'XF200')!;
  const list = f.document.functions.find((fn) => fn.type === 'XF100')!;
  list.buttons = [{ action: 'NULL', caption: '指定を解除' }];
  list.attributes.ParmType = 'KEYS';
  form.fields.find((field) =>
    field.source.endsWith('.COUNT'),
  )!.options = `PROMPT_CALL(${list.id}),PROMPT_CALL_TO_GET(ID),PROMPT_CALL_TO_GET_TO(${f.table.id}.COUNT)`;
  f.root.scripts[0]!.text = `
    var insert=instance.createTableOperator('Insert','${f.table.id}');
    insert.setValueOf('ID',1);insert.setValueOf('COUNT',7);insert.execute();
    instance.parmMap.put('RETURN_TO','MENU');instance.callFunction('${form.id}');
    instance.rollback();
  `;
  const s = setup(f.definition, f.root.id);
  let state = await s.start();
  state = await s.reply(state, {
    action: 'prompt',
    source: f.table.id + '.COUNT',
    values: {
      [f.table.id + '.ID']: '2',
      [f.table.id + '.COUNT']: '3',
      [f.table.id + '.NOTE']: 'draft',
    },
  });
  expect(state.pending?.dialog.kind).toBe('selection');
  state = await s.reply(state, { action: 'returnNull' });
  expect(state.pending?.dialog.kind).toBe('record');
  if (state.pending?.dialog.kind !== 'record') throw new Error(state.error);
  expect(state.pending.dialog.values).toMatchObject({
    [f.table.id + '.COUNT']: '0',
    [f.table.id + '.NOTE']: 'draft',
  });
  expect(state.commits).toBe(1);
  state = await s.reply(state, { cancel: true });
  expect(state.status, state.error).toBe('completed');
  // XF200.returnTo(self) removes even an incoming MENU destination from its own map.
  expect(state.result).toMatchObject({ RETURN_CODE: '11' });
  expect(state.result?.RETURN_TO).toBeUndefined();
  const rows = s.store.applicationList(s.id, list.id, {}, 'owner');
  expect(rows.total).toBe(1);
  expect(rows.records[0]!.key).toEqual({ ID: '1' });
});

test('NULL after RETURN_ROWS keeps code 10 and replaces only ParmType keys', async () => {
  const f = returnRoutingFixture('RepeatedNull');
  f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
    "instance.parmMap.put('RETURN_TO','MENU');",
    '',
  );
  const s = setup(f.definition, f.root.id);
  let state = await s.start();
  const page = s.store.queryExecution(s.id, state.id, state.pending!.stepId, {}, 'owner');
  state = await s.reply(state, {
    action: 'returnRows',
    selections: [{ key: page.records[0]!.key, revision: page.records[0]!.revision }],
  });
  expect(state.status).toBe('waiting');
  state = await s.reply(state, { action: 'returnNull' });
  expect(state.status, state.error).toBe('completed');
  expect(state.result).toMatchObject({
    RETURN_CODE: '10',
    ID: 0,
    [f.table.id + '.ID']: '1',
    [f.table.id + '.LABEL']: 'row1',
  });
});

test('a forged NULL action is rejected and cancellation still rolls back parent work', async () => {
  const f = returnRoutingFixture('NoNull');
  f.selection.buttons = f.selection.buttons.filter((button) => button.action !== 'NULL');
  const s = setup(f.definition, f.root.id);
  const state = await s.start();
  expect(() => s.reply(state, { action: 'returnNull' })).toThrow('空値を返信できません');
  expect(s.store.executionState(s.id, state.id, 'owner')).toEqual(state);
  const done = await s.store.cancelExecution(s.id, state.id, 'owner');
  expect(done.status).toBe('cancelled');
  expect(s.store.applicationList(s.id, f.selection.id, {}, 'owner').total).toBe(0);
});

test.each([false, true])(
  'XF100 echoes DISABLED_BUTTON_LIST without treating it as an XF200 button restriction (multiple=%s)',
  async (multiple) => {
    const f = returnRoutingFixture('Restricted');
    if (!multiple)
      f.selection.buttons = f.selection.buttons.filter((button) => button.action !== 'RETURN_ROWS');
    const s = setup(f.definition, f.root.id);
    const state = await s.start({ DISABLED_BUTTON_LIST: '0' });
    expect(state.status, state.error).toBe('waiting');
    const done = await s.reply(state, { action: 'returnNull' });
    expect(done.status, done.error).toBe('completed');
    expect(done.result).toMatchObject({ DISABLED_BUTTON_LIST: '0', ID: 0 });
    expect(done.commits).toBe(1);
    expect(s.store.applicationList(s.id, f.selection.id, {}, 'owner').total).toBe(3);
  },
);
