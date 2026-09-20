import { expect, test } from 'vitest';
import { readFileSync, mkdtempSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordButtons, type ExecutionState, type ExecutionReply } from '@xtea/model';
import { buttonsFixture } from '../../../tests/fixtures/buttons';
import { ProjectStore } from './index';

const original = JSON.parse(
  readFileSync(
    new URL('../../../docs/inventory/driver-button-reference.json', import.meta.url),
    'utf8',
  ),
);
test.each(['DISPLAY', 'EDIT', 'ADD', 'COPY', 'INQ'])(
  'number restrictions and visible actions match original post-setup states: %s',
  (mode) => {
    expect(original.binary.xf200Buttons).toEqual(original.pinned.xf200Buttons);
    const { form } = buttonsFixture();
    for (const row of original.binary.xf200Buttons.filter(
      (row: { mode: string }) => row.mode === (mode === 'COPY' ? 'DISPLAY' : mode),
    )) {
      const buttons = recordButtons(
        form,
        mode === 'INQ' ? 'DISPLAY' : (mode as 'DISPLAY' | 'EDIT' | 'ADD' | 'COPY'),
        { DISABLED_BUTTON_LIST: row.disabled, ...(mode === 'INQ' ? { INSTANCE_MODE: 'INQ' } : {}) },
      );
      const expected = (mode === 'COPY' ? row.afterCopy : row.afterFetch).filter(
        (button: { visible: boolean; action: string }) =>
          button.visible && button.action !== 'OUTPUT',
      );
      expect(
        buttons
          .filter((button) => button.number)
          .map((button) => ({ number: button.number, enabled: button.enabled })),
      ).toEqual(
        expected.map((button: { number: string; enabled: boolean }) => ({
          number: button.number,
          enabled: button.enabled,
        })),
      );
      // The original first fetch uses empty number slots; Web deliberately applies restrictions immediately.
      expect(row.initial.every((button: { enabled: boolean }) => button.enabled)).toBe(true);
    }
  },
);

function setup(prefix: string, fromRule = false, legacy: boolean | 'edited' = false) {
  const model = buttonsFixture(prefix);
  if (fromRule)
    model.form.scripts.push({
      id: 'restrict',
      name: 'restrict',
      event: 'AR',
      phase: 'BR()',
      attributes: {},
      text: "instance.parmMap.put('DISABLED_BUTTON_LIST','3');",
    });
  if (legacy) {
    model.document.sourceTree = JSON.stringify({
      name: 'System',
      children: [
        {
          name: 'Function',
          attributes: { ID: model.form.id },
          children: model.form.buttons.map((button) => ({
            name: 'Button',
            attributes: {
              Caption: button.caption,
              Action: button.action,
              Number: button.number,
              Position: String(button.position),
            },
          })),
        },
      ],
    });
    model.form.buttons = model.form.buttons.map(({ caption, action }) => ({ caption, action }));
    if (legacy === 'edited') model.form.buttons[0]!.caption = 'changed after import';
  }
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-buttons-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  store.writeApplicationRecord(id, model.form.id, 'create', {
    definitionRevision: 1,
    values: { ID: '1', COUNT: '2', NOTE: 'unchanged' },
  });
  const start = (parameters: Record<string, unknown>) =>
    store.startExecution(
      id,
      model.form.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: { ID: 1, ...parameters } },
      'owner',
    );
  const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  const snapshot = () =>
    store.applicationList(
      id,
      model.document.functions.find((fn) => fn.type === 'XF100')!.id,
      {},
      'owner',
    ).records;
  return { ...model, store, id, start, reply, snapshot };
}
function dialog(state: ExecutionState) {
  expect(state.status, state.error).toBe('waiting');
  if (state.pending?.dialog.kind !== 'record') throw new Error('Expected record');
  return state.pending.dialog;
}
test.each(['Disabled', 'Unrelated'])(
  'the server rejects disabled edit/delete/save and keeps check/cancel and later invocations usable: %s',
  async (prefix) => {
    const f = setup(prefix),
      before = f.snapshot();
    let state = await f.start({ DISABLED_BUTTON_LIST: '2,8' });
    expect(dialog(state).actions).toEqual(['copy']);
    for (const action of ['edit', 'delete'] as const)
      expect(() =>
        f.reply(state, { action, values: { [f.table.id + '.NOTE']: 'forged' } }),
      ).toThrow('実行できない操作');
    state = await f.reply(state, { action: 'copy' });
    expect(dialog(state).mode).toBe('COPY');
    expect(dialog(state).actions).toEqual(['check']);
    expect(() => f.reply(state, { action: 'save', values: { [f.table.id + '.ID']: '2' } })).toThrow(
      '実行できない操作',
    );
    state = await f.reply(state, { action: 'check', values: { [f.table.id + '.ID']: '2' } });
    expect(dialog(state).actions).toEqual(['check']);
    expect(state.commits).toBe(0);
    const input = { cancel: true };
    const done = await f.reply(state, input);
    expect(done.status, done.error).toBe('completed');
    expect(await f.reply(state, input)).toEqual(done);
    expect(f.snapshot()).toEqual(before);
    state = await f.start({ INSTANCE_MODE: 'EDIT', DISABLED_BUTTON_LIST: '2' });
    expect(dialog(state).actions).toEqual(['check']);
    await f.reply(state, { cancel: true });
    state = await f.start({ INSTANCE_MODE: 'EDIT' });
    expect(dialog(state).actions).toContain('save');
    state = await f.reply(state, { action: 'save', values: { [f.table.id + '.NOTE']: 'changed' } });
    expect(state.status, state.error).toBe('completed');
    expect(state.commits).toBe(1);
    expect(f.snapshot()[0]!.values[f.table.id + '.NOTE']).toBe('changed');
  },
);
test('read rules can supply the disabled list; number and slot differ, whitespace is preserved, and INQ hides writes', async () => {
  const f = setup('Rules', true);
  let state = await f.start({ DISABLED_BUTTON_LIST: '2' });
  expect(dialog(state).actions).toEqual(['delete', 'edit']);
  expect(() => f.reply(state, { action: 'copy' })).toThrow('実行できない操作');
  await f.reply(state, { cancel: true });
  state = await f.start({ INSTANCE_MODE: 'INQ' });
  expect(dialog(state).actions).toEqual([]);
  await f.reply(state, { cancel: true });
  const fn = buttonsFixture().form;
  expect(
    recordButtons(fn, 'DISPLAY', { DISABLED_BUTTON_LIST: '2, 3' }).find(
      (button) => button.action === 'copy',
    )!.enabled,
  ).toBe(true);
  expect(
    recordButtons(fn, 'DISPLAY', { DISABLED_BUTTON_LIST: 4 }).find(
      (button) => button.action === 'edit',
    )!.enabled,
  ).toBe(true);
});
test('colliding positions use the final visible definition and unsupported actions are visible but unavailable', () => {
  const { form } = buttonsFixture();
  form.buttons.push(
    { caption: '別の変更', action: 'EDIT', number: '12', position: 4 },
    { caption: '出力', action: 'OUTPUT', number: '5', position: 2 },
  );
  const buttons = recordButtons(form, 'DISPLAY', { DISABLED_BUTTON_LIST: '2' });
  expect(buttons.find((button) => button.action === 'edit')).toMatchObject({
    caption: '別の変更',
    number: '12',
    enabled: true,
  });
  expect(buttons.find((button) => button.caption === '出力')).toMatchObject({
    enabled: false,
    reason: expect.stringContaining('未対応'),
  });
});

test('existing projections use retained source metadata without mutating the saved definition', async () => {
  const f = setup('OldProjection', false, true),
    before = f.store.application(f.id);
  const state = await f.start({ DISABLED_BUTTON_LIST: '2,8' });
  expect(dialog(state).actions).toEqual(['copy']);
  expect(dialog(state).buttons.find((button) => button.number === '2')).toMatchObject({
    enabled: false,
  });
  await f.reply(state, { cancel: true });
  expect(f.store.application(f.id)).toEqual(before);
});

test('an edited legacy button with missing metadata cannot silently bypass restrictions', async () => {
  const f = setup('EditedProjection', false, 'edited'),
    before = f.snapshot();
  const state = await f.start({ DISABLED_BUTTON_LIST: '2' });
  expect(state.status).toBe('failed');
  expect(state.error).toContain('ボタン番号を復元できません');
  expect(f.snapshot()).toEqual(before);
});
