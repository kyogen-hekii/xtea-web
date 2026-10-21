import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectStore } from './index';
import { headerExecutionFixture } from '../../../tests/fixtures/header-execution';
import {
  newFunction,
  type HeaderDialog,
  type AggregateDialog,
  type AggregateWrite,
} from '@xtea/model';
import { rowAdditionFixture } from '../../../tests/fixtures/detail-row-add';
import { batchFixture } from '../../../tests/fixtures/batch-list';
import { aggregateNumberingDeleteFixture } from '../../../tests/fixtures/aggregate-numbering-delete';
import { headerDetailReportFixture } from '../../../tests/fixtures/header-detail-report';
import { reportRule } from '../../../tests/fixtures/report-pdf';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

test('XF390 CALL slots enforce disabled/overwritten controls without consuming the caller or producing output', async () => {
  const f = headerDetailReportFixture('KeyboardReportGuard', false, 1);
  f.edit.buttons = [
    { caption: 'Old report', action: `CALL(${f.report.id})`, number: '3', position: 4 },
    { caption: 'Report', action: `CALL(${f.report.id})`, number: '6', position: 4 },
    { caption: 'Restricted report', action: `CALL(${f.report.id})`, number: '8', position: 1 },
  ];
  f.report.scripts = [
    reportRule(
      'wait',
      'AR',
      'AR()',
      `var d=session.getOptionDialog();d.addOption('Continue');if(d.request('Report wait')===-1)instance.cancelWithMessage('');`,
    ),
  ];
  f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
    `instance.callFunction('${f.report.id}')`,
    'instance.commit()',
  );
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-report-keys-')));
  const id = store.create({ name: 'Report keyboard guards' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  await store.startExecution(
    id,
    f.root.id,
    {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: {},
    },
    'owner',
  );
  let state = await store.startExecution(
    id,
    f.edit.id,
    {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: { KEY: 'one', INSTANCE_MODE: 'EDIT', DISABLED_BUTTON_LIST: '8' },
    },
    'owner',
  );
  expect(state.pending?.dialog.kind, state.error).toBe('record');
  const denied = (sources: string[]) => {
    const before = store.executionState(id, state.id, 'owner');
    for (const source of sources) {
      expect(() =>
        store.replyExecution(
          id,
          state.id,
          {
            stepId: state.pending!.stepId,
            cancel: false,
            action: 'call',
            source,
            values: {},
          },
          'owner',
        ),
      ).toThrow();
      expect(store.executionState(id, state.id, 'owner')).toEqual(before);
    }
    expect(before.outputs ?? []).toHaveLength(0);
  };
  denied(['definition-0', 'definition-2', 'definition-99']);
  state = await store.replyExecution(
    id,
    state.id,
    {
      stepId: state.pending!.stepId,
      cancel: false,
      action: 'check',
      values: { [f.table.id + '.TITLE']: 'allowed' },
    },
    'owner',
  );
  const callerStep = state.pending!.stepId;
  state = await store.replyExecution(
    id,
    state.id,
    {
      stepId: callerStep,
      cancel: false,
      action: 'call',
      source: 'definition-1',
      values: {},
    },
    'owner',
  );
  expect(state.pending?.dialog.title, state.error).toBe('Report wait');
  // Parent button sources cannot be forged through the active report dialog.
  denied(['definition-1']);
  const waitStep = state.pending!.stepId;
  state = await store.replyExecution(
    id,
    state.id,
    {
      stepId: waitStep,
      cancel: true,
      values: {},
    },
    'owner',
  );
  expect(state.pending?.dialog.kind, state.error).toBe('record');
  expect(state.outputs ?? []).toHaveLength(0);
  for (const stepId of [callerStep, waitStep])
    expect(() =>
      store.replyExecution(
        id,
        state.id,
        {
          stepId,
          cancel: false,
          action: 'call',
          source: 'definition-2',
          values: {},
        },
        'owner',
      ),
    ).toThrow();
  await store.replyExecution(
    id,
    state.id,
    {
      stepId: state.pending!.stepId,
      cancel: true,
      values: {},
    },
    'owner',
  );
});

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

test.each(['ordinary', 'retained'])(
  'R22 %s: DELETE rejects disabled/overwritten/wrong slots and numbering entry before consuming a step',
  async (mode) => {
    const f = aggregateNumberingDeleteFixture(mode === 'retained');
    f.aggregate.buttons = [
      { caption: 'save', action: 'UPDATE', number: '7', position: 0 },
      { caption: 'add', action: 'ADD_ROW', number: '4', position: 1 },
      { caption: 'disabled delete', action: 'DELETE', number: '2', position: 2 },
      { caption: 'overwritten delete', action: 'DELETE', number: '6', position: 5 },
      { caption: 'exit', action: 'EXIT', number: '10', position: 5 },
      { caption: 'enabled delete', action: 'DELETE', number: '9', position: 4 },
    ];
    f.aggregate.scripts = [
      {
        id: 'controls',
        name: '',
        event: 'BU',
        phase: 'AS()',
        attributes: {},
        text: `if(${f.header.id}_TITLE.value==='blocked') instance.parmMap.put('DISABLED_BUTTON_LIST','2,4,9');`,
      },
    ];
    const root = newFunction('KeyDeleteRoot', f.header, 'XF000');
    root.table = '';
    root.scripts = [
      {
        id: 'call',
        name: '',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `instance.callFunction('${f.aggregate.id}');`,
      },
    ];
    f.document.functions.push(root);
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-key-delete-')));
    const id = store.create({ name: 'DELETE control slots' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    store.writeApplicationRecord(id, 'HeaderEdit', 'create', {
      definitionRevision: 1,
      values: { ...f.key, TITLE: 'before' },
    });
    const start = (disabled = '') =>
      store.startExecution(
        id,
        mode === 'ordinary' ? f.aggregate.id : root.id,
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: { ...f.key, DISABLED_BUTTON_LIST: disabled },
        },
        'owner',
      );
    let state = await start('2,4');
    let dialog = state.pending!.dialog as AggregateDialog;
    expect(dialog.operations!.delete).toBe(true); // An enabled *other* slot is insufficient for source 2.
    const draft = () => ({
      definitionRevision: 1,
      key: f.key,
      revision: dialog.snapshot.revision,
      offerRevision: dialog.snapshot.offerRevision,
      header: { ...f.key, TITLE: 'before' },
      rows: [],
    });
    for (const source of ['2', '3', '4', '0', 'missing']) {
      expect(() =>
        store.replyExecution(
          id,
          state.id,
          {
            stepId: state.pending!.stepId,
            cancel: false,
            action: 'delete',
            source,
            aggregate: draft(),
            values: {},
          },
          'owner',
        ),
      ).toThrow('DELETE');
      expect(store.executionState(id, state.id, 'owner').pending!.stepId).toBe(
        state.pending!.stepId,
      );
    }
    expect(() =>
      store.replyExecution(
        id,
        state.id,
        {
          stepId: state.pending!.stepId,
          cancel: false,
          action: 'aggregateRowPrepare',
          values: {},
          aggregate: draft(),
          row: {
            rowId: randomUUID(),
            version: 1,
            values: { ...f.rowLinks(f.key), TEXT: '' },
            header: draft().header,
            offerRevision: dialog.snapshot.offerRevision,
          },
        },
        'owner',
      ),
    ).toThrow('ADD_ROW');
    expect(store.executionState(id, state.id, 'owner').pending!.stepId).toBe(state.pending!.stepId);
    // Restrictions reconciled on CHECK also reject the old unnumbered API before confirmation.
    state = await store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        action: 'check',
        values: {},
        aggregate: { ...draft(), header: { ...f.key, TITLE: 'blocked' } },
      },
      'owner',
    );
    dialog = state.pending!.dialog as AggregateDialog;
    expect(dialog.operations!.delete).toBe(false);
    for (const source of [undefined, '5']) {
      expect(() =>
        store.replyExecution(
          id,
          state.id,
          {
            stepId: state.pending!.stepId,
            cancel: false,
            action: 'delete',
            source,
            aggregate: dialog.input!,
            values: {},
          },
          'owner',
        ),
      ).toThrow('DELETE');
      expect(store.executionState(id, state.id, 'owner').pending!.stepId).toBe(
        state.pending!.stepId,
      );
    }
    await store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: true, values: {} },
      'owner',
    );
    // Fresh invocation does not inherit disabled state; explicit and legacy operation APIs agree.
    for (const source of ['2', undefined]) {
      state = await start();
      dialog = state.pending!.dialog as AggregateDialog;
      expect(dialog.buttons!.find((button) => button.id === '2')!.enabled).toBe(true);
      state = await store.replyExecution(
        id,
        state.id,
        {
          stepId: state.pending!.stepId,
          cancel: false,
          action: 'delete',
          source,
          aggregate: draft(),
          values: {},
        },
        'owner',
      );
      expect(state.pending!.dialog.kind).toBe('option');
      state = await store.replyExecution(
        id,
        state.id,
        {
          stepId: state.pending!.stepId,
          cancel: false,
          choice: 1,
          values: {},
        },
        'owner',
      );
      expect((state.pending!.dialog as AggregateDialog).message).toContain('取り消し');
      await store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: true, values: {} },
        'owner',
      );
    }
  },
);

test.each(['ordinary', 'retained'])(
  'RV-R31-04 %s: REMOVE_ROW final slots guard shared replies, BD/AS veto and persistence',
  async (mode) => {
    const f = aggregateNumberingDeleteFixture(mode === 'retained');
    f.aggregate.buttons = [
      { caption: 'save', action: 'UPDATE', number: '7', position: 0 },
      { caption: 'disabled remove', action: 'REMOVE_ROW', number: '3', position: 2 },
      { caption: 'old remove', action: 'REMOVE_ROW', number: '5', position: 3 },
      { caption: 'final remove', action: 'REMOVE_ROW', number: '6', position: 3 },
      { caption: 'delete', action: 'DELETE', number: '9', position: 4 },
    ];
    f.aggregate.scripts = [
      {
        id: 'controls',
        name: '',
        event: 'BU',
        phase: 'AS()',
        attributes: {},
        text: `if(${f.header.id}_TITLE.value==='blocked') instance.parmMap.put('DISABLED_BUTTON_LIST','3,6');`,
      },
      {
        id: 'summary',
        name: '',
        event: 'BD',
        phase: 'AS()',
        attributes: {},
        text: `if(${f.line.id}_${f.number}.value===2 && ${f.header.id}_TITLE.value==='summary') ${f.header.id}_TITLE.setError('selected summary veto');`,
      },
    ];
    f.aggregate.details[0]!.scripts = [
      {
        id: 'protect',
        name: '',
        event: 'BD',
        phase: 'BR()',
        attributes: {},
        text: `if(${f.line.id}_TEXT.value==='protected') ${f.line.id}_TEXT.setError('detail removal veto');`,
      },
    ];
    const root = newFunction('KeyRemoveRoot', f.header, 'XF000');
    root.table = '';
    root.scripts = [
      {
        id: 'call',
        name: '',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `instance.callFunction('${f.aggregate.id}');`,
      },
    ];
    f.document.functions.push(root);
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-key-remove-')));
    const id = store.create({ name: 'REMOVE_ROW shared persistence' }).id;
    const apply = () => {
      const revision = store.application(id).revision;
      store.saveApplication(id, revision, f.definition);
      store.applyApplication(id, revision + 1, f.document.id);
    };
    apply();
    for (const key of [f.key, f.otherKey]) {
      store.writeApplicationRecord(id, 'HeaderEdit', 'create', {
        definitionRevision: 1,
        values: { ...key, TITLE: 'before' },
      });
      for (const text of ['first', 'protected'])
        store.writeApplicationRecord(id, 'LineEdit', 'create', {
          definitionRevision: 1,
          values: { ...f.rowLinks(key), TEXT: text },
        });
    }
    const raw = () => {
      const db = openDatabase(join(store.root, id, 'data.sqlite3'));
      try {
        return {
          rows: f.document.tables.map((table) =>
            db.prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, table.id))).all(),
          ),
          history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
          versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
        };
      } finally {
        db.close();
      }
    };
    const before = raw();
    const start = (disabled: string) =>
      store.startExecution(
        id,
        mode === 'ordinary' ? f.aggregate.id : root.id,
        {
          requestId: randomUUID(),
          definitionRevision: store.application(id).activeRevision!,
          parameters: { ...f.key, DISABLED_BUTTON_LIST: disabled },
        },
        'owner',
      );
    const reply = (state: Awaited<ReturnType<typeof start>>, payload: object) =>
      store.replyExecution(
        id,
        state.id,
        {
          stepId: state.pending!.stepId,
          cancel: false,
          values: {},
          ...payload,
        },
        'owner',
      );
    const draft = (state: Awaited<ReturnType<typeof start>>): AggregateWrite => {
      const dialog = state.pending!.dialog as AggregateDialog;
      return {
        definitionRevision: dialog.snapshot.definitionRevision,
        key: f.key,
        revision: dialog.snapshot.revision,
        offerRevision: dialog.snapshot.offerRevision,
        header: { ...f.key, TITLE: 'before' },
        rows: dialog.snapshot.rows.map((row, index) => ({
          operation: index === 1 ? ('delete' as const) : ('update' as const),
          key: row.key,
          revision: row.revision,
          values: { TEXT: index === 1 ? 'protected' : 'first' },
        })),
      };
    };
    const assertDisabled = async (disabled: string) => {
      const state = await start(disabled);
      expect((state.pending!.dialog as AggregateDialog).operations!.remove).toBe(false);
      for (const action of ['check', 'save', 'delete']) {
        expect(() => reply(state, { action, aggregate: draft(state) })).toThrow('REMOVE_ROW');
        expect(store.executionState(id, state.id, 'owner').pending!.stepId).toBe(
          state.pending!.stepId,
        );
        expect(raw()).toEqual(before);
      }
      await reply(state, { cancel: true });
    };
    await assertDisabled('3,6');
    f.aggregate.buttons.push({
      caption: 'overwrite final',
      action: 'EXIT',
      number: '10',
      position: 3,
    });
    apply();
    await assertDisabled('3');
    f.aggregate.buttons.pop();
    apply();
    let state = await start('3');
    expect(
      (state.pending!.dialog as AggregateDialog).buttons!.find((button) => button.id === '3'),
    ).toMatchObject({ action: 'REMOVE_ROW', enabled: true });
    const dynamic = draft(state);
    dynamic.rows[1]!.operation = 'update';
    dynamic.header.TITLE = 'blocked';
    state = await reply(state, { action: 'check', aggregate: dynamic });
    expect((state.pending!.dialog as AggregateDialog).operations!.remove).toBe(false);
    const forged = {
      ...(state.pending!.dialog as AggregateDialog).input!,
      rows: draft(state).rows,
    };
    expect(() => reply(state, { action: 'save', aggregate: forged })).toThrow('REMOVE_ROW');
    expect(store.executionState(id, state.id, 'owner').pending!.stepId).toBe(state.pending!.stepId);
    expect(raw()).toEqual(before);
    await reply(state, { cancel: true });
    state = await start('3');
    let input = draft(state);
    state = await reply(state, { action: 'check', aggregate: input });
    expect((state.pending!.dialog as AggregateDialog).message).toContain('detail removal veto');
    expect(raw()).toEqual(before);
    input = {
      ...(state.pending!.dialog as AggregateDialog).input!,
      header: { ...f.key, TITLE: 'summary' },
      rows: input.rows.map((row, index) => ({
        ...row,
        values: { TEXT: index === 1 ? 'allowed' : 'first' },
      })),
    };
    state = await reply(state, { action: 'check', aggregate: input });
    expect((state.pending!.dialog as AggregateDialog).message).toContain('selected summary veto');
    expect(raw()).toEqual(before);
    input.header.TITLE = 'allowed';
    state = await reply(state, { action: 'check', aggregate: input });
    expect((state.pending!.dialog as AggregateDialog).message).toContain('まだ保存');
    expect(raw()).toEqual(before);
    state = await reply(state, {
      action: 'save',
      aggregate: (state.pending!.dialog as AggregateDialog).input!,
    });
    expect(state.status, state.error).toBe('completed');
    expect(state.result?.RETURN_CODE).toBe('20');
    const saved = raw();
    const links = f.rowLinks(f.key);
    const belongs = (row: Record<string, unknown>) =>
      Object.entries(links).every(([key, value]) => row[key] === value);
    expect(saved.rows[1]!.filter(belongs)).toHaveLength(1);
    expect(saved.rows[1]!.filter(belongs)[0]![f.number]).toBe(1);
    expect(saved.rows[1]!.filter((row) => !belongs(row))).toEqual(
      before.rows[1]!.filter((row) => !belongs(row)),
    );
    expect(saved.history.filter((row) => row.operation === 'delete')).toHaveLength(1);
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
