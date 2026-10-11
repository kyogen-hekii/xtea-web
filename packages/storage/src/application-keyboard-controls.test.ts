import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectStore } from './index';
import { headerExecutionFixture } from '../../../tests/fixtures/header-execution';
import { newFunction, type HeaderDialog, type AggregateDialog } from '@xtea/model';
import { rowAdditionFixture } from '../../../tests/fixtures/detail-row-add';
import { batchFixture } from '../../../tests/fixtures/batch-list';

test('forged disabled buttons/tabs are rejected before changes; fresh invocation resets controls', async () => {
  const f = headerExecutionFixture('KeyboardStorage');
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-keyboard-')));
  const id = store.create({ name: 'Keyboard controls' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(id, f.edit.id, 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'before' },
  });
  const start = (parameters: Record<string, string> = {}) =>
    store.startExecution(
      id,
      f.header.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { TENANT: '2026', CODE: 'A', ...parameters },
      },
      'owner',
    );
  const first = await start({ DISABLED_TAB_LIST: '1', DISABLED_BUTTON_LIST: '2,3' });
  expect(first.status, first.error).toBe('waiting');
  const dialog = first.pending!.dialog as HeaderDialog;
  expect(dialog.tabs[1]!.enabled).toBe(false);
  for (const source of ['0', '1']) {
    expect(dialog.buttons.find((button) => button.id === source)?.enabled).toBe(false);
    expect(() =>
      store.replyExecution(
        id,
        first.id,
        {
          stepId: first.pending!.stepId,
          cancel: false,
          action: 'headerButton',
          source,
          values: {},
        },
        'owner',
      ),
    ).toThrow();
  }
  expect(() =>
    store.replyExecution(
      id,
      first.id,
      {
        stepId: first.pending!.stepId,
        cancel: false,
        action: 'headerTab',
        source: f.header.details[1]!.id,
        values: {},
      },
      'owner',
    ),
  ).toThrow();
  expect(store.executionState(id, first.id, 'owner').pending!.stepId).toBe(first.pending!.stepId);
  await store.replyExecution(
    id,
    first.id,
    { stepId: first.pending!.stepId, cancel: true, values: {} },
    'owner',
  );
  const second = await start();
  expect((second.pending!.dialog as HeaderDialog).tabs.every((tab) => tab.enabled)).toBe(true);
  expect((second.pending!.dialog as HeaderDialog).buttons.every((button) => button.enabled)).toBe(
    true,
  );
  await store.replyExecution(
    id,
    second.id,
    { stepId: second.pending!.stepId, cancel: true, values: {} },
    'owner',
  );
});

test.each(['ordinary', 'retained'])(
  'XF310 %s: disabled/overwritten CALL_TO_ADD rejects without consuming the step; fresh call resets',
  async (mode) => {
    const f = rowAdditionFixture('KeyAdd');
    f.edit.buttons[0]!.number = '4';
    f.edit.buttons[0]!.position = 2;
    f.edit.buttons.push(
      { caption: '旧呼出', action: f.edit.buttons[0]!.action, number: '6', position: 4 },
      { caption: '終了', action: 'EXIT', number: '10', position: 4 },
    );
    const parent = newFunction('KeyAdd_ROOT', f.header, 'XF000');
    parent.table = '';
    parent.scripts = [
      {
        id: 'call',
        name: '',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `instance.callFunction('${f.edit.id}');`,
      },
    ];
    f.document.functions.push(parent);
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-key-add-')));
    const id = store.create({ name: 'Key addition controls' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    store.writeApplicationRecord(id, f.header.id + '_CRUD', 'create', {
      definitionRevision: 1,
      values: { ...f.key, TITLE: 'before' },
    });
    const start = (disabled = '') =>
      store.startExecution(
        id,
        mode === 'ordinary' ? f.edit.id : parent.id,
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: { ...f.key, DISABLED_BUTTON_LIST: disabled },
        },
        'owner',
      );
    const first = await start('4');
    const dialog = first.pending!.dialog as AggregateDialog;
    expect(dialog.buttons?.find((button) => button.id === '0')?.enabled).toBe(false);
    expect(dialog.buttons?.some((button) => button.id === '1')).toBe(false);
    const draft = { header: { ...f.key, TITLE: 'before' }, rows: [] };
    for (const button of [0, 1]) {
      expect(() =>
        store.replyExecution(
          id,
          first.id,
          {
            stepId: first.pending!.stepId,
            cancel: false,
            action: 'aggregateAddition',
            values: {},
            aggregateAddition: {
              action: 'call',
              button,
              draft,
              key: f.key,
              revision: dialog.snapshot.revision,
            },
          },
          'owner',
        ),
      ).toThrow('有効な行追加ボタン');
      expect(store.executionState(id, first.id, 'owner').pending!.stepId).toBe(
        first.pending!.stepId,
      );
    }
    await store.replyExecution(
      id,
      first.id,
      { stepId: first.pending!.stepId, cancel: true, values: {} },
      'owner',
    );
    const second = await start();
    const enabled = second.pending!.dialog as AggregateDialog;
    expect(enabled.buttons?.find((button) => button.id === '0')?.enabled).toBe(true);
    const added = await store.replyExecution(
      id,
      second.id,
      {
        stepId: second.pending!.stepId,
        cancel: false,
        action: 'aggregateAddition',
        values: {},
        aggregateAddition: {
          action: 'call',
          button: 0,
          draft,
          key: f.key,
          revision: enabled.snapshot.revision,
        },
      },
      'owner',
    );
    expect((added.pending!.dialog as AggregateDialog).input?.rows).toHaveLength(2);
    const closed = await store.replyExecution(
      id,
      second.id,
      { stepId: added.pending!.stepId, cancel: true, source: 'MENU', values: {} },
      'owner',
    );
    expect(closed.result).toMatchObject({ RETURN_CODE: '21', RETURN_TO: 'MENU' });
  },
);

test('XF110 reverses the definition ordering for Ctrl+Shift+L and restores normal ordering', async () => {
  const f = batchFixture('KeyOrder');
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-key-order-')));
  const id = store.create({ name: 'Keyboard listing order' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  await store.startExecution(
    id,
    f.seed.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  let state = await store.startExecution(
    id,
    f.batch.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  for (const reverseOrder of [true, false]) {
    state = await store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        action: 'batchQuery',
        values: {},
        query: { search: '', offset: 0, direction: 'asc', reverseOrder, refresh: randomUUID() },
      },
      'owner',
    );
    const dialog = state.pending!.dialog;
    expect(dialog.kind).toBe('batch');
    if (dialog.kind === 'batch')
      expect(dialog.page!.records.map((row) => row.key.ID)).toEqual(
        reverseOrder ? ['1', '2', '3'] : ['3', '2', '1'],
      );
  }
  await store.replyExecution(
    id,
    state.id,
    { stepId: state.pending!.stepId, cancel: true, values: {} },
    'owner',
  );
});

test('XF310 reconciles dynamic call restrictions after CHECK; only authorized CALL rows bypass disabled ADD_ROW', async () => {
  const f = rowAdditionFixture('KeyDynamic');
  f.edit.buttons[0]!.number = '4';
  f.edit.buttons[0]!.position = 1;
  f.edit.buttons.push({ caption: '新規行', action: 'ADD_ROW', number: '3', position: 2 });
  f.edit.scripts = [
    {
      id: 'controls',
      name: '',
      event: 'BU',
      phase: 'AS()',
      attributes: {},
      text: `instance.parmMap.put('DISABLED_BUTTON_LIST', KeyDynamic_H_TITLE.value==='blocked' ? '3,4' : '3');`,
    },
  ];
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-key-dynamic-')));
  const id = store.create({ name: 'Dynamic controls' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(id, f.header.id + '_CRUD', 'create', {
    definitionRevision: 1,
    values: { ...f.key, TITLE: 'before' },
  });
  let state = await store.startExecution(
    id,
    f.edit.id,
    {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: { ...f.key, DISABLED_BUTTON_LIST: '3' },
    },
    'owner',
  );
  let dialog = state.pending!.dialog as AggregateDialog;
  state = await store.replyExecution(
    id,
    state.id,
    {
      stepId: state.pending!.stepId,
      cancel: false,
      action: 'aggregateAddition',
      values: {},
      aggregateAddition: {
        action: 'call',
        button: 0,
        key: f.key,
        revision: dialog.snapshot.revision,
        draft: { header: { ...f.key, TITLE: 'before' }, rows: [] },
      },
    },
    'owner',
  );
  dialog = state.pending!.dialog as AggregateDialog;
  expect(dialog.input!.rows).toHaveLength(2);
  const aggregate = { ...dialog.input!, header: { ...dialog.input!.header, TITLE: 'blocked' } };
  state = await store.replyExecution(
    id,
    state.id,
    { stepId: state.pending!.stepId, cancel: false, action: 'check', aggregate, values: {} },
    'owner',
  );
  dialog = state.pending!.dialog as AggregateDialog;
  expect(dialog.message).toContain('まだ保存していません');
  expect(dialog.buttons!.find((button) => button.id === '0')?.enabled).toBe(false);
  expect(() =>
    store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        action: 'aggregateAddition',
        values: {},
        aggregateAddition: {
          action: 'call',
          button: 0,
          key: f.key,
          revision: dialog.snapshot.revision,
          draft: { header: aggregate.header, rows: aggregate.rows },
        },
      },
      'owner',
    ),
  ).toThrow('有効な行追加ボタン');
  expect(() =>
    store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        action: 'check',
        values: {},
        aggregate: {
          ...dialog.input!,
          rows: [...dialog.input!.rows, { operation: 'create', rowId: randomUUID(), values: {} }],
        },
      },
      'owner',
    ),
  ).toThrow('ADD_ROW');
  await store.replyExecution(
    id,
    state.id,
    { stepId: state.pending!.stepId, cancel: true, values: {} },
    'owner',
  );
});

test('RV-R31-02: disabled/overwritten candidate slots reject before consuming the step; an enabled final slot opens', async () => {
  const f = rowAdditionFixture('KeyCandidateSlots');
  f.edit.buttons = [
    { caption: 'disabled', action: 'ADD_SELECTED', number: '2', position: 0 },
    { caption: 'old', action: 'ADD_SELECTED', number: '6', position: 4 },
    { caption: 'enabled', action: 'ADD_SELECTED', number: '5', position: 4 },
  ];
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-key-candidates-')));
  const id = store.create({ name: 'Candidate definition slots' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(id, f.header.id + '_CRUD', 'create', {
    definitionRevision: 1,
    values: { ...f.key, TITLE: 'before' },
  });
  for (const disabled of ['2,5', '2']) {
    let state = await store.startExecution(
      id,
      f.edit.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { ...f.key, DISABLED_BUTTON_LIST: disabled },
      },
      'owner',
    );
    const dialog = state.pending!.dialog as AggregateDialog;
    expect(dialog.buttons!.map((button) => button.id)).toEqual(['0', '2']);
    const list = (button?: number) =>
      store.replyExecution(
        id,
        state.id,
        {
          stepId: state.pending!.stepId,
          cancel: false,
          action: 'aggregateAddition',
          values: {},
          aggregateAddition: {
            action: 'list',
            button,
            key: f.key,
            revision: dialog.snapshot.revision,
            draft: { header: { ...f.key, TITLE: 'before' }, rows: [] },
            query: { search: '', offset: 0, direction: 'asc' },
          },
        },
        'owner',
      );
    for (const button of disabled === '2,5' ? [undefined, 0, 1, 2] : [0, 1]) {
      expect(() => list(button)).toThrow('ADD_SELECTED');
      expect(store.executionState(id, state.id, 'owner').pending!.stepId).toBe(
        state.pending!.stepId,
      );
      expect(
        (store.executionState(id, state.id, 'owner').pending!.dialog as AggregateDialog).snapshot
          .rowAddition?.offerId,
      ).toBeUndefined();
    }
    if (disabled === '2') {
      state = await list(2);
      expect((state.pending!.dialog as AggregateDialog).snapshot.rowAddition?.offerId).toBeTruthy();
    }
    await store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: true, values: {} },
      'owner',
    );
  }
});
