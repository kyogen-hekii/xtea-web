import { expect, test, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { newFunction, type AggregateDialog } from '@xtea/model';
import { promptFixture } from '../../../tests/fixtures/prompt';
import { ProjectStore } from './index';
import { AggregateFrame } from './application-runtime';

for (const nested of [false, true])
  test(`${nested ? 'nested' : 'ordinary'} aggregate field prompt uses the common owner, retains draft/old values and protects linked keys`, async () => {
    const prefix = nested ? 'NestedPromptGlue' : 'PromptGlue';
    const definition = promptFixture(prefix);
    const document = definition.documents[0]!;
    const header = document.tables[0]!;
    const detail = document.tables[1]!;
    const fn = document.functions.find((fn) => fn.type === 'XF310')!;
    fn.details[0]!.scripts.push({
      id: 'old',
      name: '',
      event: 'AU',
      phase: '',
      attributes: {},
      text: `if(${detail.id}_LABEL.getOldValue()!=='before')throw Error('prompt changed old value');`,
    });
    const root = newFunction(prefix + '_ROOT', header, 'XF000');
    root.table = '';
    root.scripts = [
      {
        id: 'call',
        name: '',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `instance.callFunction('${fn.id}');`,
      },
    ];
    document.functions.push(root);
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-aggregate-prompt-')));
    const id = store.create({ name: 'Aggregate prompt' }).id;
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, document.id);
    for (const code of ['A', 'B'])
      store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
        definitionRevision: 1,
        values: { TENANT: '2026', CODE: code, TITLE: code + ' title' },
      });
    store.writeApplicationRecord(id, prefix + '_TASK_EDIT', 'create', {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before', COST: '1.25' },
    });
    let state = await store.startExecution(
      id,
      nested ? root.id : fn.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: { TENANT: '2026', CODE: 'A' } },
      'owner',
    );
    const reply = async (input: object) =>
      (state = await store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
        'owner',
      ));
    const dialog = (): AggregateDialog => {
      const dialog = state.pending!.dialog;
      if (dialog.kind !== 'aggregate') throw Error(JSON.stringify(state));
      return dialog;
    };
    const snapshot = dialog().snapshot;
    const source = detail.id + '.LABEL';
    const aggregate = {
      key: snapshot.header.key,
      revision: snapshot.revision,
      definitionRevision: 1,
      offerRevision: snapshot.offerRevision,
      header: { TITLE: 'unsaved header' },
      rows: snapshot.rows.map((row) => ({
        operation: 'update' as const,
        key: row.key,
        revision: row.revision,
        values: { LABEL: 'unsaved detail' },
      })),
    };
    await reply({ action: 'prompt', source, aggregatePromptRow: 0, aggregate });
    expect(state.pending!.dialog.kind).toBe('selection');
    expect(store.executionState(id, state.id, 'owner')).toEqual(state);
    await reply({ action: 'selectionQuery', query: { offset: 0, refresh: randomUUID() } });
    const selection = state.pending!.dialog;
    if (selection.kind !== 'selection') throw Error('selection expected');
    const wrong = selection.page!.records.find((row) => row.key.CODE === 'B')!;
    await reply({ selection: { key: wrong.key, revision: wrong.revision } });
    expect(dialog().input!.header.TITLE).toBe('unsaved header');
    expect(dialog().input!.rows[0]!.values.LABEL).toBe('unsaved detail');
    expect(dialog().snapshot.rows[0]!.fieldStates![source]!.error).toContain(
      '変更できないキー項目',
    );
    await reply({ action: 'prompt', source, aggregatePromptRow: 0, aggregate: dialog().input });
    await reply({ action: 'selectionQuery', query: { offset: 0, refresh: randomUUID() } });
    const correct = state.pending!.dialog;
    if (correct.kind !== 'selection') throw Error('selection expected');
    const chosen = correct.page!.records.find((row) => row.key.CODE === 'A')!;
    await reply({ selection: { key: chosen.key, revision: chosen.revision } });
    expect(dialog().input!.rows[0]!.values.LABEL).toBe('A title');
    expect(dialog().snapshot.rows[0]!.values['project.TITLE']).toBe('A title');
    await reply({ action: 'save', aggregate: dialog().input });
    expect(state.status, state.error).toBe('completed');
    expect(state.result!.RETURN_CODE).toBe('20');
    expect(
      store.applicationRecord(
        id,
        prefix + '_TASK_EDIT',
        { YEAR: '2026', OWNER: 'A', SEQ: '1' },
        'owner',
      ).values[detail.id + '.LABEL'],
    ).toBe('A title');
    expect(
      store.applicationRecord(id, prefix + '_PROJECT_EDIT', { TENANT: '2026', CODE: 'A' }, 'owner')
        .values[header.id + '.TITLE'],
    ).toBe('unsaved header');
  });

test('unexpected retained row-prompt failures propagate instead of becoming field errors', async () => {
  const prefix = 'PromptFailurePropagation';
  const definition = promptFixture(prefix);
  const document = definition.documents[0]!;
  const detail = document.tables[1]!;
  const fn = document.functions.find((fn) => fn.type === 'XF310')!;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-aggregate-prompt-error-')));
  store.enableSessionWorkspaceRoots();
  const id = store.create({ name: 'Unexpected prompt failure' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  for (const code of ['A', 'B'])
    store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: code, TITLE: code + ' title' },
    });
  store.writeApplicationRecord(id, prefix + '_TASK_EDIT', 'create', {
    definitionRevision: 1,
    values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before', COST: '1.25' },
  });
  let state = await store.startExecution(
    id,
    fn.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: { TENANT: '2026', CODE: 'A' } },
    'owner',
  );
  const reply = async (input: object) =>
    (state = await store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    ));
  const source = detail.id + '.LABEL';
  const dialog = state.pending!.dialog;
  if (dialog.kind !== 'aggregate') throw Error('aggregate expected');
  const aggregate = {
    key: dialog.snapshot.header.key,
    revision: dialog.snapshot.revision,
    definitionRevision: 1,
    offerRevision: dialog.snapshot.offerRevision,
    header: { TITLE: 'unsaved header' },
    rows: dialog.snapshot.rows.map((row) => ({
      operation: 'update' as const,
      key: row.key,
      revision: row.revision,
      values: { LABEL: 'unsaved detail' },
    })),
  };
  await reply({ action: 'prompt', source, aggregatePromptRow: 0, aggregate });
  await reply({ action: 'selectionQuery', query: { offset: 0, refresh: randomUUID() } });
  const selection = state.pending!.dialog;
  if (selection.kind !== 'selection') throw Error('selection expected');
  const chosen = selection.page!.records.find((row) => row.key.CODE === 'A')!;
  const failure = new TypeError('injected retained prompt preview failure');
  const preview = vi.spyOn(AggregateFrame.prototype, 'previewAsync').mockRejectedValueOnce(failure);
  try {
    state = await reply({ selection: { key: chosen.key, revision: chosen.revision } });
  } finally {
    preview.mockRestore();
  }
  expect(state.status, JSON.stringify(state)).toBe('failed');
  expect(state.error).toContain(failure.message);
});
