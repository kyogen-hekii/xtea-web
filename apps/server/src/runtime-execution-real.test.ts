import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { batchFixture } from '../../../tests/fixtures/batch-list';
import { checkListFixture } from '../../../tests/fixtures/check-list';
import { executionFixture } from '../../../tests/fixtures/execution';
import { runtimeExecutionPresentation } from './runtime-execution-presentation';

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
