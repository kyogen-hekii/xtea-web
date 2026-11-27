import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newFunction,
  xf100SelectionMode,
  xf100ReturnTo,
  type ApplicationDefinition,
  type ExecutionState,
  type ExecutionReply,
} from '@xtea/model';
import { promptFixture } from '../../../tests/fixtures/prompt';
import { ProjectStore } from './index';

function setup(
  configure: (definition: ApplicationDefinition) => void = () => {},
  workspaceRoots = false,
) {
  const definition = promptFixture('Review');
  const doc = definition.documents[0]!;
  const list = doc.functions[0]!;
  const lookup = doc.functions.find((fn) => fn.id === 'Review_SELECT')!;
  list.scripts = [
    {
      id: 'retain',
      name: 'retain',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `var n=(instance.getVariant('reads')||0)+1;
      if(n===1) {
        instance.executeScript('var retainedGlobal=17');
        Review_PROJECT_TITLE.marker=17;
        instance.setVariant('field',Review_PROJECT_TITLE);
      }
      if(retainedGlobal!==17 || instance.getVariant('field').marker!==17)
        throw Error('parent VM or field recreated');
      instance.setVariant('reads',n); Review_PROJECT_TITLE.value=String(n);`,
    },
  ];
  const wrapper = newFunction('Review_START', doc.tables[0]!, 'XF000');
  wrapper.table = '';
  wrapper.scripts = [
    {
      id: 'call',
      name: 'call',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.callFunction('${list.id}',instance.parmMap);`,
    },
  ];
  doc.functions.push(wrapper);
  configure(definition);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-filter-review-')));
  if (workspaceRoots) store.enableSessionWorkspaceRoots();
  const id = store.create({ name: 'XF100 review regressions' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  for (const code of ['A', 'B', 'C'])
    store.writeApplicationRecord(id, 'Review_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: code, TITLE: code + ' title' },
    });
  const start = (functionId = list.id, parameters: Record<string, string> = {}) =>
    store.startExecution(
      id,
      functionId,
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
  const query = (state: ExecutionState, filters = '{}') =>
    store.queryExecution(id, state.id, state.pending!.stepId, { filters }, 'owner');
  const prompt = (state: ExecutionState) =>
    reply(state, {
      action: 'selectionPrompt',
      source: list.filters[1]!.source,
      values: { '0': '2026', '1': 'unsent draft' },
    });
  return { store, id, doc, list, lookup, wrapper, start, reply, query, prompt };
}

// Pinned XF100.java:4693–4734 (filter caller),1425–1465 (RETURN_ROWS).
test.each(['root', 'nested'] as const)(
  'XF100 %s filter sends self, exchanges code10 immediately and relists in the same parent VM',
  async (entry) => {
    const f = setup((definition) => {
      const doc = definition.documents[0]!;
      // This filter accepts returned list text; short CHAR filters remain validated.
      doc.tables[0]!.fields.find((field) => field.id === 'CODE')!.size = 64;
      doc.functions
        .find((fn) => fn.id === 'Review_SELECT')!
        .buttons.push({
          action: 'RETURN_ROWS',
          caption: 'Return rows',
        });
    });
    let state = await f.start(entry === 'root' ? f.list.id : f.wrapper.id);
    const offered = f.query(state, '{"0":"2026","1":""}');
    expect(offered.records.map((row) => row.replyValues?.['Review_PROJECT.TITLE'])).toEqual([
      '1',
      '2',
      '3',
    ]);
    state = await f.prompt(state);
    if (state.pending?.dialog.kind !== 'selection') throw Error(state.error);
    expect(state.pending.dialog.functionId).toBe(f.lookup.id);
    // Dialog parameters expose only query filters, not invocation routing controls.
    expect(state.pending.dialog.parameters).toEqual({ 'Review_PROJECT.TENANT': '2026' });
    expect(state.pending.dialog.rowMode).toBe('multiple');
    const choices = f.query(state);
    const selections = choices.records
      .slice(0, 2)
      .map((row) => ({ key: row.key, revision: row.revision }));
    const childState = state;
    state = await f.reply(state, { action: 'returnRows', selections });
    if (state.pending?.dialog.kind !== 'selection') throw Error(state.error);
    expect(state.pending.dialog.functionId).toBe(f.list.id); // No extra child close.
    expect(state.pending.dialog.filterDraft).toBeUndefined();
    expect(JSON.parse(state.pending.dialog.lastQuery!.filters!)).toEqual({
      '0': '2026',
      '1': 'A<ListSeparator>B',
    });
    expect(state.pending.dialog.page).toBeUndefined();
    expect(state.commits).toBe(1);
    expect(await f.reply(childState, { action: 'returnRows', selections })).toEqual(state);
    expect(() =>
      f.reply(childState, { action: 'returnRows', selections: selections.slice(0, 1) }),
    ).toThrow('異なる');
    expect(f.query(state, state.pending.dialog.lastQuery!.filters!).records).toHaveLength(0);
    const reread = f.query(state, '{"0":"2026","1":""}');
    expect(reread.records.map((row) => row.replyValues?.['Review_PROJECT.TITLE'])).toEqual([
      '4',
      '5',
      '6',
    ]);
    const done = await f.reply(state, { cancel: true });
    expect(done.status, done.error).toBe('completed');
    expect(done.result?.RETURN_CODE).toBe('00'); // Child code10 never replaces the filter caller's code.
  },
);

test('retained XF100 filter prompt replaces the page and clears checked rows on immediate relist', async () => {
  const f = setup((definition) => {
    const doc = definition.documents[0]!;
    doc.tables[0]!.fields.find((field) => field.id === 'CODE')!.size = 64;
    delete doc.functions[0]!.attributes.DetailFunction;
    doc.functions[0]!.buttons.push({ action: 'RETURN_ROWS', caption: 'Return rows' });
    doc.functions
      .find((fn) => fn.id === 'Review_SELECT')!
      .buttons.push({
        action: 'RETURN_ROWS',
        caption: 'Return rows',
      });
  }, true);
  const filters = '{"0":"2026","1":""}';
  let state = await f.start(f.list.id);
  state = await f.reply(state, {
    action: 'selectionQuery',
    query: { search: '', offset: 0, direction: 'asc', filters },
  });
  if (state.pending?.dialog.kind !== 'selection') throw new Error(state.error);
  const offered = state.pending.dialog.page!;
  const checked = [{ key: offered.records[0]!.key, revision: offered.records[0]!.revision }];
  state = await f.reply(state, {
    action: 'selectionQuery',
    query: { search: '', offset: 0, direction: 'asc', filters, refresh: 'checked-before-prompt' },
    selections: checked,
  });
  if (state.pending?.dialog.kind !== 'selection') throw new Error(state.error);
  expect(state.pending.dialog.selected).toEqual(checked);
  state = await f.prompt(state);
  state = await f.reply(state, {
    action: 'selectionQuery',
    query: { search: '', offset: 0, direction: 'asc', filters: '{}' },
  });
  if (state.pending?.dialog.kind !== 'selection') throw new Error(state.error);
  const choices = state.pending.dialog.page!;
  const selections = choices.records.slice(0, 2).map((row) => ({
    key: row.key,
    revision: row.revision,
  }));
  state = await f.reply(state, { action: 'returnRows', selections });
  if (state.pending?.dialog.kind !== 'selection') throw new Error(state.error);
  expect(JSON.parse(state.pending.dialog.lastQuery!.filters!)).toEqual({
    '0': '2026',
    '1': 'A<ListSeparator>B',
  });
  // S12e-flip.md, row 562: the workspace prompt relists with the exchanged
  // filters in the same reply. An empty result is a page, not an unlisted state.
  expect(state.pending.dialog.page).toMatchObject({ offset: 0, records: [], total: 0 });
  expect(state.pending.dialog.selected).toEqual([]);
  expect(() => f.reply(state, { action: 'returnRows', selections: checked })).toThrow(
    '候補を再検索して行を選び直してください。',
  );
  expect(await f.store.awaitExecutionState(f.id, state.id, 'owner')).toEqual(state);
  await f.store.cancelExecution(f.id, state.id, 'owner');
});

// returnTo mutates the *parent* map; a non-self ancestor closes without copying its target.
test.each(['00', '99'])(
  'XF100 filter code%s honors self/MENU/ancestor/child-self/empty before GET exchange',
  async (code) => {
    for (const route of ['Review_LIST', 'MENU', 'ANCESTOR', 'Review_SELECT', '']) {
      const f = setup((definition) => {
        const doc = definition.documents[0]!;
        const lookup = doc.functions.find((fn) => fn.id === 'Review_SELECT')!;
        const child = newFunction('Review_DETAIL', doc.tables[0]!, 'XF000');
        child.table = '';
        child.scripts = [
          {
            id: 'return',
            name: 'return',
            event: 'execute',
            phase: '',
            attributes: {},
            text: `if(instance.parmMap.get('RETURN_TO')!=='Review_LIST') throw Error('missing caller self');
            instance.returnMap.put('RETURN_CODE',${JSON.stringify(code)});
            instance.returnMap.put('RETURN_TO',${JSON.stringify(route)});
            instance.returnMap.put('CHILD_ONLY','not adopted');
            instance.returnMap.put('Review_PROJECT.CODE',${route === 'MENU' || route === 'ANCESTOR' ? "{invalid:'conversion after close'}" : "'B'"});`,
          },
        ];
        lookup.attributes.DetailFunction = child.id;
        doc.functions.push(child);
      });
      let state = await f.start(f.list.id, { RETURN_TO: 'PARENT_ROUTE', CONTEXT: 'keep' });
      const offered = f.query(state, '{"0":"2026","1":""}');
      state = await f.prompt(state);
      const row = f.query(state).records[0]!;
      state = await f.reply(state, { selection: { key: row.key, revision: row.revision } });
      if (route === 'Review_SELECT' || route === '') {
        if (state.pending?.dialog.kind !== 'selection') throw Error(state.error);
        expect(state.pending.dialog.functionId).toBe(f.lookup.id);
        expect(state.pending.dialog.page).toBeDefined();
        state = await f.reply(state, { cancel: true });
      }
      if (route === 'MENU' || route === 'ANCESTOR') {
        expect(state.status, state.error).toBe('completed');
        expect(state.result).toEqual({
          RETURN_CODE: '00',
          RETURN_TO: route === 'MENU' ? 'MENU' : 'PARENT_ROUTE',
          CONTEXT: 'keep',
        });
        expect(state.commits).toBe(code === '99' ? 1 : 2);
      } else {
        if (state.pending?.dialog.kind !== 'selection') throw Error(state.error);
        expect(state.pending.dialog.functionId).toBe(f.list.id);
        if (code === '99') {
          expect(state.pending.dialog.filterDraft).toEqual({ '0': '2026', '1': 'unsent draft' });
          expect(state.pending.dialog.lastQuery).toEqual({ filters: '{"0":"2026","1":""}' });
          expect(state.pending.dialog.page).toBe(offered);
        } else {
          expect(JSON.parse(state.pending.dialog.lastQuery!.filters!)['1']).toBe('B');
          expect(state.pending.dialog.page).toBeUndefined();
        }
        state = await f.reply(state, { cancel: true });
        expect(state.status, state.error).toBe('completed');
        expect(state.result).toEqual({
          RETURN_CODE: '00',
          CONTEXT: 'keep',
          ...(route === 'Review_LIST' ? {} : { RETURN_TO: 'PARENT_ROUTE' }),
        });
      }
    }
  },
);

test('XF100 returnTo preserves caller maps and DetailFunction/NONE take precedence over RETURN_ROWS', () => {
  expect(xf100ReturnTo('PARENT', { RETURN_CODE: '00', RETURN_TO: 'INCOMING' }, 'ANCESTOR')).toEqual(
    { returnMap: { RETURN_CODE: '00', RETURN_TO: 'INCOMING' }, close: true },
  );
  const fn = newFunction('Modes', promptFixture().documents[0]!.tables[0]!, 'XF100');
  expect(xf100SelectionMode(fn)).toBe('single');
  fn.buttons.push({ action: 'RETURN_ROWS', caption: 'rows' });
  expect(xf100SelectionMode(fn)).toBe('multiple');
  fn.attributes.DetailFunction = 'Child';
  expect(xf100SelectionMode(fn)).toBe('detail');
  fn.attributes.DetailFunction = 'NONE';
  expect(xf100SelectionMode(fn)).toBe('none');
});

// XF100.java:565–575,2084–2175: no checkboxes when DetailFunction is nonempty.
test.each(['root', 'prompt'] as const)(
  'XF100 %s with DetailFunction plus RETURN_ROWS accepts a single offered row and invokes detail',
  async (entry) => {
    const f = setup((definition) => {
      const lookup = definition.documents[0]!.functions.find((fn) => fn.id === 'Review_SELECT')!;
      lookup.attributes.DetailFunction = 'Review_PROJECT_EDIT';
      lookup.buttons.push({ action: 'RETURN_ROWS', caption: 'Return rows' });
    });
    let state = await f.start(
      entry === 'root' ? f.lookup.id : f.list.id,
      entry === 'root' ? { RETURN_TO: f.lookup.id, 'Review_PROJECT.TENANT': '2026' } : {},
    );
    if (entry === 'prompt') state = await f.prompt(state);
    if (state.pending?.dialog.kind !== 'selection') throw Error(state.error);
    expect(state.pending.dialog.rowMode).toBe('detail');
    expect(state.pending.dialog.multiple).toBe(false);
    const row = f.query(state).records[0]!;
    const selection = { key: row.key, revision: row.revision };
    expect(() => f.reply(state, { action: 'returnRows', selections: [selection] })).toThrow(
      '複数行返信',
    );
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
    state = await f.reply(state, { selection });
    expect(state.pending?.dialog.kind).toBe('record');
    if (state.pending?.dialog.kind !== 'record') throw Error(state.error);
    expect(state.pending.dialog.functionId).toBe('Review_PROJECT_EDIT');
    expect(state.pending.dialog.values['Review_PROJECT.CODE']).toBe('A');
    state = await f.reply(state, { cancel: true });
    if (state.pending?.dialog.kind !== 'selection') throw Error(state.error);
    expect(state.pending.dialog.functionId).toBe(entry === 'root' ? f.lookup.id : f.list.id);
    await f.store.cancelExecution(f.id, state.id, 'owner');
  },
);

test('DetailFunction NONE plus RETURN_ROWS rejects row and multiple replies, including auto-process', async () => {
  const f = setup((definition) => {
    const lookup = definition.documents[0]!.functions.find((fn) => fn.id === 'Review_SELECT')!;
    lookup.attributes.DetailFunction = 'NONE';
    lookup.attributes.ProcessRowIfOnlyOne = 'T';
    lookup.buttons.push({ action: 'RETURN_ROWS', caption: 'Return rows' });
  });
  const state = await f.start(f.lookup.id, { 'Review_PROJECT.TENANT': '2026' });
  expect(state.status, state.error).toBe('waiting');
  const row = f.query(state, '{"1":"A title"}').records[0]!;
  expect(f.store.executionState(f.id, state.id, 'owner').pending?.stepId).toBe(
    state.pending!.stepId,
  );
  const selection = { key: row.key, revision: row.revision };
  expect(() => f.reply(state, { selection })).toThrow('行選択が無効');
  expect(() => f.reply(state, { action: 'returnRows', selections: [selection] })).toThrow(
    '複数行返信',
  );
  await f.store.cancelExecution(f.id, state.id, 'owner');
});
