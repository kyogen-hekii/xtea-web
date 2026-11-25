import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { executionReplySchema, newField } from '@xtea/model';
import { ProjectStore } from '@xtea/storage';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { batchFixture } from '../../../tests/fixtures/batch-list';
import { checkListFixture } from '../../../tests/fixtures/check-list';
import { executionFixture } from '../../../tests/fixtures/execution';
import {
  runtimeExecutionPagePresentation,
  runtimeExecutionPresentation,
} from './runtime-execution-presentation';

function scratch() {
  mkdirSync(resolve('.scratch'), { recursive: true });
  return mkdtempSync(join(resolve('.scratch'), 's12-projection-real-'));
}
const wire = (value: unknown) => JSON.parse(JSON.stringify(value));

test('real XF300 header and XF310 aggregate snapshots retain their complete wire shapes', async () => {
  const root = scratch();
  const store = new ProjectStore(root);
  const definition = headerDetailFixture('Projection');
  const document = definition.documents[0]!;
  const id = store.create({ name: 'Projection' }).id;
  try {
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, document.id);
    store.writeApplicationRecord(id, 'Projection_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: 'A', TITLE: 'before' },
    });
    store.writeApplicationRecord(id, 'Projection_TASK_EDIT', 'create', {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'row' },
    });
    for (const [fn, kind] of [
      ['Projection_INQUIRY', 'header'],
      ['Projection_BATCH', 'aggregate'],
    ] as const) {
      const state = await store.startExecution(
        id,
        fn,
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: { TENANT: '2026', CODE: 'A' },
        },
        'owner',
      );
      expect(state.status, state.error).toBe('waiting');
      expect(state.pending!.dialog.kind).toBe(kind);
      expect(wire(runtimeExecutionPresentation(state, document))).toEqual(wire(state));
      await store.cancelExecution(id, state.id, 'owner');
    }
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test.each(['checklist', 'workspaceFile', 'timerConsole'] as const)(
  'real %s waits preserve their complete projected wire shapes',
  async (kind) => {
    const root = scratch();
    const store = new ProjectStore(root);
    const f =
      kind === 'checklist'
        ? checkListFixture('ProjectedChecklist')
        : executionFixture('ProjectedWait');
    if (kind === 'workspaceFile')
      f.root.scripts[0]!.text = "session.showDialogToChooseFile('txt');";
    if (kind === 'timerConsole') {
      f.root.attributes.TimerOption = 'CONSOLE';
      f.root.attributes.TimerMessage = 'Notice';
      f.root.scripts[0]!.text = "instance.returnMap.put('RAN','yes');";
    }
    const id = store.create({ name: 'Projected wait' }).id;
    try {
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.document.id);
      const state = await store.startExecution(
        id,
        f.root.id,
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: {},
        },
        'owner',
      );
      expect(state.status, state.error).toBe('waiting');
      expect(state.pending!.dialog.kind).toBe(kind);
      expect(wire(runtimeExecutionPresentation(state, f.document))).toEqual(wire(state));
      await store.cancelExecution(id, state.id, 'owner');
    } finally {
      await store.closeExecutions();
      rmSync(root, { recursive: true, force: true });
    }
  },
  30000,
);

test.each(['alternate', 'primary'] as const)(
  'real XF100 %s __proto__ key survives the projected offer, JSON reply and script caller',
  async (kind) => {
    const path = scratch();
    const store = new ProjectStore(path);
    const f = executionFixture('SelectionKey');
    const list = f.document.functions.find((fn) => fn.type === 'XF100')!;
    const editor = f.document.functions.find((fn) => fn.type === 'XF200')!;
    f.table.fields.push({ ...newField('__proto__', 'Returned key'), nullable: false });
    editor.fields.push({
      source: `${f.table.id}.__proto__`,
      caption: 'Returned key',
      options: '',
      visible: true,
    });
    if (kind === 'primary') f.table.keys[0]!.fields = ['__proto__'];
    list.attributes.KeyFields = '__proto__';
    f.root.scripts[0]!.text = `
      instance.callFunction('${list.id}');
      if (!instance.returnMap.containsKey('__proto__') || instance.returnMap.get('__proto__') !== 'row value')
        throw Error('XF100 did not return the literal key');
    `;
    const id = store.create({ name: 'Selection key' }).id;
    try {
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.document.id);
      store.writeApplicationRecord(id, editor.id, 'create', {
        definitionRevision: 1,
        values: { ID: '1', COUNT: '2', ['__proto__']: 'row value' },
      });
      const state = await store.startExecution(
        id,
        f.root.id,
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: {},
        },
        'owner',
      );
      expect(state.pending?.dialog.kind, state.error).toBe('selection');
      const step = state.pending!.stepId;
      const page = store.queryExecution(id, state.id, step, {}, 'owner');
      const offered = wire(
        runtimeExecutionPagePresentation(page, f.document, f.table.id, [], true),
      );
      const resumed = wire(
        runtimeExecutionPresentation(store.executionState(id, state.id, 'owner'), f.document),
      );
      expect(resumed.pending.dialog.page).toEqual(offered);
      const row = offered.records[0];
      expect(Object.hasOwn(row.selectionKeys, '__proto__')).toBe(true);
      expect(Object.hasOwn(row.key, '__proto__')).toBe(kind === 'primary');
      const reply = executionReplySchema.parse(
        wire({ stepId: step, selection: { key: row.key, revision: row.revision } }),
      );
      if (kind === 'primary') {
        const mismatched = {
          ...reply,
          selection: { ...reply.selection!, key: { ['__proto__']: 'not offered' } },
        };
        expect(() => store.replyExecution(id, state.id, mismatched, 'owner')).toThrow('選び直し');
        expect(
          executionReplySchema.safeParse({
            ...reply,
            selection: { ...reply.selection, key: { ['__proto__']: 42 } },
          }).success,
        ).toBe(false);
      }
      const done = await store.replyExecution(id, state.id, reply, 'owner');
      expect(done.status, done.error).toBe('completed');
      expect(wire(runtimeExecutionPresentation(done, f.document)).result).toEqual({
        RETURN_CODE: '00',
        ['__proto__']: 'row value',
      });
    } finally {
      await store.closeExecutions();
      rmSync(path, { recursive: true, force: true });
    }
  },
);

test.each([
  { name: 'untouched default', index: undefined, code: 'A' },
  { name: 'distinct candidate with the same wire value', index: 1, code: 'A ' },
])(
  'RV-u4-13: retained XF200 reply distinguishes $name',
  async ({ index, code }) => {
    const path = scratch();
    const store = new ProjectStore(path);
    const f = executionFixture('RecordChoices');
    const editor = f.document.functions.find((fn) => fn.type === 'XF200')!;
    const source = f.table.id + '.CODE';
    f.table.fields.push({
      ...newField('CODE', 'Code'),
      type: 'CHAR',
      size: 8,
      nullable: false,
      attributes: { TypeOptions: 'VALUES(A;A ;B)' },
    });
    editor.fields.push({ source, caption: 'Code', options: '', visible: true });
    editor.attributes.KeyFields = 'ID;CODE';
    // Leave only the ID to be entered by the user (the fixture has a COUNT field).
    f.table.fields.find(({ id }) => id === 'COUNT')!.nullable = true;
    const id = store.create({ name: 'Record choices' }).id;
    try {
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.document.id);
      const state = await store.startExecution(
        id,
        editor.id,
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: {},
        },
        'owner',
      );
      expect(state.pending?.dialog.kind, state.error).toBe('record');
      const projected = wire(runtimeExecutionPresentation(state, f.document));
      const { stepId, dialog } = projected.pending;
      expect(dialog.choiceItems[source]).toBe(0);
      expect(dialog.values[source]).toBe('A');
      expect(dialog.choices[source].items.map(({ value }: { value: string }) => value)).toEqual([
        'A',
        'A',
        'B',
      ]);
      const values = { ...dialog.values, [f.table.id + '.ID']: '1' };
      const submit = (request: object) =>
        store.replyExecution(id, state.id, executionReplySchema.parse(wire(request)), 'owner');
      // Even with a valid index, the reply must match the retained offer's wire value.
      expect(() => submit({ stepId, values, recordChoiceItems: { [source]: 2 } })).toThrow(
        '提示したリスト候補',
      );
      if (index !== undefined) {
        const checked = await submit({
          stepId,
          action: 'check',
          values,
          recordChoiceItems: { [source]: index },
        });
        const resumed = wire(
          runtimeExecutionPresentation(store.executionState(id, state.id, 'owner'), f.document),
        );
        expect(resumed.pending.stepId).toBe(checked.pending?.stepId);
        expect(resumed.pending.dialog.values[source]).toBe('A');
        expect(resumed.pending.dialog.choiceItems[source]).toBe(index);
        // The next full echo is again passive: the consumed index is not resent.
        const done = await submit({
          stepId: resumed.pending.stepId,
          action: 'save',
          values: resumed.pending.dialog.values,
        });
        expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
        expect(done.result).toMatchObject({ RETURN_CODE: '10', CODE: code });
      } else {
        const done = await submit({ stepId, action: 'save', values });
        expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
        expect(done.result).toMatchObject({ RETURN_CODE: '10', CODE: code });
      }
    } finally {
      await store.closeExecutions();
      rmSync(path, { recursive: true, force: true });
    }
  },
  30000,
);

test('real XF110 batch listing and edit snapshots retain their complete wire shapes', async () => {
  const root = scratch();
  const store = new ProjectStore(root);
  const f = batchFixture('ProjectionBatch');
  const id = store.create({ name: 'Projection batch' }).id;
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const seeded = await store.startExecution(
      id,
      f.seed.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      },
      'owner',
    );
    expect(seeded.status, seeded.error).toBe('completed');
    let state = await store.startExecution(
      id,
      f.batch.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      },
      'owner',
    );
    expect(state.status, state.error).toBe('waiting');
    expect(state.pending!.dialog.kind).toBe('batch');
    expect(wire(runtimeExecutionPresentation(state, f.document))).toEqual(wire(state));
    state = await store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        action: 'batchQuery',
        query: { search: '', offset: 0, direction: 'asc', refresh: randomUUID(), filters: '{}' },
      },
      'owner',
    );
    const dialog = state.pending!.dialog;
    if (dialog.kind !== 'batch') throw new Error('fixture');
    expect(wire(runtimeExecutionPresentation(state, f.document))).toEqual(wire(state));
    const row = dialog.page!.records[0]!;
    state = await store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        action: 'batchButton',
        source: dialog.buttons.find((button) => button.action === 'NEXT')!.id,
        selections: [{ key: row.key, revision: row.revision }],
      },
      'owner',
    );
    expect(state.pending!.dialog.kind).toBe('batch');
    if (state.pending!.dialog.kind !== 'batch') throw new Error('fixture');
    expect(state.pending!.dialog.stage).toBe('edit');
    expect(wire(runtimeExecutionPresentation(state, f.document))).toEqual(wire(state));
    await store.cancelExecution(id, state.id, 'owner');
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
