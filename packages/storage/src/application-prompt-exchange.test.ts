import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newFunction, type ExecutionReply, type ExecutionState } from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { promptFixture } from '../../../tests/fixtures/prompt';
import { ProjectStore } from './index';

function invalidCandidateSetup(
  prefix: string,
  childWrites = false,
  childCommits = false,
  initialReadCount?: string,
) {
  const definition = promptFixture(prefix),
    doc = definition.documents[0]!,
    list = doc.functions[0]!,
    filter = list.filters[1]!;
  if (initialReadCount !== undefined) list.attributes.InitialReadCount = initialReadCount;
  if (childWrites) delete list.attributes.DetailFunction;
  if (childWrites)
    list.scripts.push({
      id: 'pending-parent-write',
      name: 'pending parent write',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `if(!instance.getVariant('parentWrite')){var op=instance.createTableOperator('Insert','${doc.tables[0]!.id}');op.addValue('TENANT','2026');op.addValue('CODE','PARENT');op.addValue('TITLE','parent write');op.execute();instance.setVariant('parentWrite',true);}`,
    });
  const target = newFunction(prefix + '_SCRIPT', doc.tables[0]!, 'XF000');
  target.table = '';
  const writer = newFunction(prefix + '_WRITE', doc.tables[0]!, 'XF000');
  writer.table = '';
  writer.scripts = [
    {
      id: 'write',
      name: 'write',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `var op=instance.createTableOperator('Insert','${doc.tables[0]!.id}');op.addValue('TENANT','2026');op.addValue('CODE','CHILD');op.addValue('TITLE','child write');op.execute();${childCommits ? 'instance.commit();' : ''}instance.returnMap.put('WRITE_RAN',true);instance.returnMap.put('RETURN_CODE','00');`,
    },
  ];
  target.scripts = [
    {
      id: 'invalid-candidate',
      name: 'invalid candidate',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `${childWrites ? `instance.callFunction('${writer.id}');if(instance.returnMap.get('WRITE_RAN')!==true)throw Error('child write did not run');` : ''}instance.returnMap.put('CODE',{candidate:'invalid'});`,
    },
  ];
  doc.functions.push(target, writer);
  filter.options = `PROMPT_CALL(${target.id}),PROMPT_CALL_TO_GET(CODE),PROMPT_CALL_TO_GET_TO(${filter.source})`;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-bad-candidate-prompt-')));
  const id = store.create({ name: prefix }).id;
  store.enableSessionWorkspaceRoots();
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'A' },
  });
  const start = () =>
    store.startExecution(
      id,
      list.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
  const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  return { doc, filter, id, list, reply, start, store };
}

// Caller filters no longer restrict PROMPT_CALL to XF100; all targets use invoke().
test.each(['XF000', 'XF200', 'XF300'] as const)(
  'XF100 filter exchanges a retained %s child',
  async (type) => {
    const definition = promptFixture('Any'),
      doc = definition.documents[0]!;
    const list = doc.functions[0]!;
    let target = doc.functions.find((fn) => fn.type === type && fn.id !== list.id);
    if (type === 'XF000') {
      target = newFunction('Any_SCRIPT', doc.tables[0]!, 'XF000');
      target.table = '';
      target.scripts = [
        {
          id: 'echo',
          name: 'echo',
          event: 'execute',
          phase: '',
          attributes: {},
          text: "instance.returnMap.put('CODE','B');",
        },
      ];
      doc.functions.push(target);
    }
    list.filters[1]!.options = `PROMPT_CALL(${target!.id}),PROMPT_CALL_TO_PUT(Any_PROJECT.TENANT;Any_PROJECT.CODE),PROMPT_CALL_TO_PUT_TO(TENANT;CODE),PROMPT_CALL_TO_GET(CODE),PROMPT_CALL_TO_GET_TO(Any_PROJECT.CODE)`;
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-any-prompt-'))),
      id = store.create({ name: type }).id;
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, doc.id);
    store.writeApplicationRecord(id, 'Any_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: 'A', TITLE: 'A' },
    });
    const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
      store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
        'owner',
      );
    let state = await store.startExecution(
      id,
      list.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    state = await reply(state, {
      action: 'selectionPrompt',
      source: list.filters[1]!.source,
      values: type === 'XF000' ? {} : { '0': '2026', '1': 'A' },
    });
    if (type !== 'XF000') {
      expect(state.pending?.dialog.kind).toBe(type === 'XF200' ? 'record' : 'header');
      expect(store.executionState(id, state.id, 'owner').pending?.stepId).toBe(
        state.pending!.stepId,
      );
      state = await reply(state, { cancel: true });
    }
    expect(state.pending?.dialog.kind, state.error).toBe('selection');
    if (state.pending?.dialog.kind !== 'selection') throw Error(state.error);
    expect(state.pending.dialog.functionId).toBe(list.id);
    expect(JSON.parse(state.pending.dialog.lastQuery!.filters!)['1']).toBe(
      type === 'XF000' ? 'B' : 'A',
    );
    await store.cancelExecution(id, state.id, 'owner');
  },
);

test('workspace XF100 filter prompt keeps its pending list when child returns a nonscalar candidate', async () => {
  const f = invalidCandidateSetup('BadCandidate');
  try {
    let state = await f.start();
    expect(state.pending?.dialog.kind, state.error).toBe('selection');
    state = await f.reply(state, {
      action: 'selectionPrompt',
      source: f.filter.source,
      values: { '0': '2026', '1': 'A' },
    });
    expect(state.status, state.error).toBe('waiting');
    expect(state.pending?.dialog.kind).toBe('selection');
    if (state.pending?.dialog.kind !== 'selection') throw new Error(state.error);
    expect(state.pending.dialog.functionId).toBe(f.list.id);
    expect(state.pending.dialog.message).toContain('候補の呼出を終了しました');
    await f.store.cancelExecution(f.id, state.id, 'owner');
  } finally {
    await f.store.closeExecutions();
  }
});

test('workspace XF100 invalid prompt result preserves unsent filters across list remount', async () => {
  const f = invalidCandidateSetup('BadCandidateDraft');
  try {
    let state = await f.start();
    const filters = JSON.stringify({ '0': '2026', '1': 'searched' });
    state = await f.reply(state, {
      action: 'selectionQuery',
      query: { search: '', offset: 0, direction: 'asc', filters },
    });
    expect(state.pending?.dialog.kind).toBe('selection');
    if (state.pending?.dialog.kind !== 'selection') throw new Error(state.error);
    expect(state.pending.dialog.lastQuery?.filters).toBe(filters);
    state = await f.reply(state, {
      action: 'selectionPrompt',
      source: f.filter.source,
      values: { '0': '2026', '1': 'unsent draft' },
    });
    expect(state.pending?.dialog.kind).toBe('selection');
    if (state.pending?.dialog.kind !== 'selection') throw new Error(state.error);
    expect(state.pending.dialog.filterDraft).toEqual({ '0': '2026', '1': 'unsent draft' });
    expect(state.pending.dialog.lastQuery?.filters).toBe(filters);
    const searchedFilters = JSON.stringify({ '0': '2026', '1': 'A' });
    state = await f.reply(state, {
      action: 'selectionQuery',
      query: { search: '', offset: 0, direction: 'asc', filters: searchedFilters },
    });
    expect(state.pending?.dialog.kind).toBe('selection');
    if (state.pending?.dialog.kind !== 'selection') throw new Error(state.error);
    expect(state.pending.dialog.page?.records).toHaveLength(1);
    expect(state.pending.dialog.lastQuery?.filters).toBe(searchedFilters);
    expect(state.pending.dialog.filterDraft).toBeUndefined();
    await f.reply(state, { cancel: true });
  } finally {
    await f.store.closeExecutions();
  }
});

test('workspace XF100 record-save relist preserves rejected prompt filters until explicit search', async () => {
  const f = invalidCandidateSetup('BadCandidateRecordRelist', false, false, '1');
  try {
    f.store.writeApplicationRecord(f.id, 'BadCandidateRecordRelist_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: 'B', TITLE: 'second row' },
    });
    let state = await f.start();
    expect(state.pending?.dialog.kind, state.error).toBe('selection');
    if (state.pending?.dialog.kind !== 'selection') throw new Error(state.error);
    const lastSubmittedFilters = JSON.stringify({ '0': '2026' });
    state = await f.reply(state, {
      action: 'selectionQuery',
      query: {
        search: '',
        offset: 0,
        direction: 'asc',
        filters: lastSubmittedFilters,
      },
    });
    expect(state.pending?.dialog.kind).toBe('selection');
    if (state.pending?.dialog.kind !== 'selection') throw new Error(state.error);
    const first = state.pending.dialog.page?.records[0];
    if (!first) throw new Error('The record-save detail requires an offered row.');
    expect(state.pending.dialog.page?.hasMore).toBe(true);
    expect(state.pending.dialog.page?.readCount).toBe(1);
    expect(state.pending.dialog.continuationUsesSubmittedFilters).toBe(true);

    state = await f.reply(state, {
      action: 'selectionPrompt',
      source: f.filter.source,
      values: { '0': '2026', '1': 'unsent draft' },
    });
    expect(state.pending?.dialog.kind).toBe('selection');
    if (state.pending?.dialog.kind !== 'selection') throw new Error(state.error);
    expect(state.pending.dialog.filterDraft).toEqual({ '0': '2026', '1': 'unsent draft' });

    state = await f.reply(state, {
      selection: { key: first.key, revision: first.revision },
    });
    expect(state.pending?.dialog.kind).toBe('header');
    if (state.pending?.dialog.kind !== 'header') throw new Error(state.error);
    const edit = state.pending.dialog.buttons.find((button) => button.action === 'HEADER');
    if (!edit) throw new Error('The XF300 header edit button was not offered.');
    state = await f.reply(state, { action: 'headerButton', source: edit.id });
    expect(state.pending?.dialog.kind).toBe('record');
    if (state.pending?.dialog.kind === 'record')
      expect(state.pending.dialog.actions).toContain('edit');
    state = await f.reply(state, { action: 'edit' });
    expect(state.pending?.dialog.kind).toBe('record');
    if (state.pending?.dialog.kind !== 'record') throw new Error(state.error);
    expect(state.pending.dialog.actions).toContain('save');
    const project = f.doc.tables[0]!;
    state = await f.reply(state, {
      action: 'save',
      values: { [`${project.id}.TITLE`]: 'saved after prompt' },
    });
    expect(state.pending?.dialog.kind).toBe('header');
    state = await f.reply(state, { cancel: true });
    expect(state.pending?.dialog.kind).toBe('selection');
    if (state.pending?.dialog.kind !== 'selection') throw new Error(state.error);
    expect(state.pending.dialog.page?.records[0]?.values[project.id + '.TITLE']).toBe(
      'saved after prompt',
    );
    expect(state.pending.dialog.page?.hasMore).toBe(true);
    expect(state.pending.dialog.page?.readCount).toBe(1);
    expect(state.pending.dialog.lastQuery?.filters).toBe(lastSubmittedFilters);
    expect(state.pending.dialog.filterDraft).toEqual({ '0': '2026', '1': 'unsent draft' });

    const lastQuery = state.pending.dialog.lastQuery;
    if (!lastQuery) throw new Error('The submitted query was not retained for continuation.');
    const pageReadCount = state.pending.dialog.page?.readCount;
    if (pageReadCount === undefined)
      throw new Error('The partial page has no continuation offset.');
    const continuationQuery = (filters: string) => ({
      search: lastQuery.search ?? '',
      offset: pageReadCount,
      direction: lastQuery.direction ?? 'asc',
      filters,
      ...(lastQuery.sort !== undefined && { sort: lastQuery.sort }),
      ...(lastQuery.reverseOrder !== undefined && {
        reverseOrder: lastQuery.reverseOrder === true || lastQuery.reverseOrder === 'true',
      }),
      ...(lastQuery.parameters !== undefined && { parameters: lastQuery.parameters }),
      ...(lastQuery.readAll !== undefined && {
        readAll: lastQuery.readAll === true || lastQuery.readAll === 'true',
      }),
      ...(lastQuery.refresh !== undefined && { refresh: lastQuery.refresh }),
      ...(lastQuery.remember !== undefined && {
        remember: lastQuery.remember === true || lastQuery.remember === 'true',
      }),
      more: true,
    });
    state = await f.reply(state, {
      action: 'selectionQuery',
      query: continuationQuery(JSON.stringify({ '0': '2026', '1': 'unsent draft' })),
    });
    expect(state.pending?.dialog.kind).toBe('selection');
    if (state.pending?.dialog.kind !== 'selection') throw new Error(state.error);
    expect(state.pending.dialog.page?.records[0]?.key.CODE).toBe('A');
    expect(state.pending.dialog.page?.hasMore).toBe(true);
    expect(state.pending.dialog.lastQuery?.filters).toBe(lastSubmittedFilters);
    expect(state.pending.dialog.filterDraft).toEqual({ '0': '2026', '1': 'unsent draft' });

    state = await f.reply(state, {
      action: 'selectionQuery',
      query: continuationQuery(lastSubmittedFilters),
    });
    expect(state.pending?.dialog.kind).toBe('selection');
    if (state.pending?.dialog.kind !== 'selection') throw new Error(state.error);
    expect(state.pending.dialog.page?.records.map((record) => record.key.CODE)).toContain('B');
    expect(state.pending.dialog.page?.hasMore).toBe(false);
    expect(state.pending.dialog.filterDraft).toEqual({ '0': '2026', '1': 'unsent draft' });

    const submittedFilters = JSON.stringify({ '0': '2026', '1': 'A' });
    state = await f.reply(state, {
      action: 'selectionQuery',
      query: { search: '', offset: 0, direction: 'asc', filters: submittedFilters },
    });
    expect(state.pending?.dialog.kind).toBe('selection');
    if (state.pending?.dialog.kind !== 'selection') throw new Error(state.error);
    expect(state.pending.dialog.page?.records).toHaveLength(1);
    expect(state.pending.dialog.lastQuery?.filters).toBe(submittedFilters);
    expect(state.pending.dialog.filterDraft).toBeUndefined();
    await f.reply(state, { cancel: true });
  } finally {
    await f.store.closeExecutions();
  }
});

test('workspace XF100 invalid prompt result rolls back child SQL before normal list close', async () => {
  const f = invalidCandidateSetup('BadCandidateWrite', true);
  try {
    let state = await f.start();
    state = await f.reply(state, {
      action: 'selectionQuery',
      query: {
        search: '',
        offset: 0,
        direction: 'asc',
        filters: JSON.stringify({ '0': '2026', '1': 'A' }),
      },
    });
    state = await f.reply(state, {
      action: 'selectionPrompt',
      source: f.filter.source,
      values: { '0': '2026', '1': 'A' },
    });
    expect(state.pending?.dialog.kind).toBe('selection');
    if (state.pending?.dialog.kind !== 'selection') throw new Error(state.error);
    expect(state.pending.dialog.message).toContain('候補の呼出を終了しました');
    state = await f.reply(state, {
      action: 'selectionQuery',
      query: {
        search: '',
        offset: 0,
        direction: 'asc',
        filters: JSON.stringify({ '0': '2026', '1': 'CHILD' }),
      },
    });
    expect(state.pending?.dialog.kind).toBe('selection');
    if (state.pending?.dialog.kind !== 'selection') throw new Error(state.error);
    expect(state.pending.dialog.page?.records).toHaveLength(0);
    state = await f.reply(state, {
      action: 'selectionQuery',
      query: {
        search: '',
        offset: 0,
        direction: 'asc',
        filters: JSON.stringify({ '0': '2026', '1': 'PARENT' }),
      },
    });
    expect(state.pending?.dialog.kind).toBe('selection');
    if (state.pending?.dialog.kind !== 'selection') throw new Error(state.error);
    expect(state.pending.dialog.page?.records).toHaveLength(1);
    state = await f.reply(state, {
      action: 'selectionQuery',
      query: {
        search: '',
        offset: 0,
        direction: 'asc',
        filters: JSON.stringify({ '0': '2026', '1': 'A' }),
      },
    });
    expect(state.pending?.dialog.kind).toBe('selection');
    if (state.pending?.dialog.kind !== 'selection') throw new Error(state.error);
    const offered = state.pending.dialog.page?.records[0];
    if (!offered) throw new Error('The normal close requires an offered row.');
    state = await f.reply(state, {
      selection: { key: offered.key, revision: offered.revision },
    });
    expect(state.status, state.error).toBe('completed');
  } finally {
    await f.store.closeExecutions();
  }
});

test('workspace prompt rejection preserves data committed by its child before conversion', async () => {
  const f = invalidCandidateSetup('BadCandidateCommittedWrite', true, true);
  try {
    let state = await f.start();
    state = await f.reply(state, {
      action: 'selectionQuery',
      query: {
        search: '',
        offset: 0,
        direction: 'asc',
        filters: JSON.stringify({ '0': '2026', '1': 'A' }),
      },
    });
    state = await f.reply(state, {
      action: 'selectionPrompt',
      source: f.filter.source,
      values: { '0': '2026', '1': 'A' },
    });
    expect(state.pending?.dialog.kind).toBe('selection');
    if (state.pending?.dialog.kind !== 'selection') throw new Error(state.error);
    expect(state.pending.dialog.message).toContain('候補の呼出を終了しました');
    expect(state.commits).toBeGreaterThan(0);
    state = await f.reply(state, {
      action: 'selectionQuery',
      query: {
        search: '',
        offset: 0,
        direction: 'asc',
        filters: JSON.stringify({ '0': '2026', '1': 'CHILD' }),
      },
    });
    expect(state.pending?.dialog.kind).toBe('selection');
    if (state.pending?.dialog.kind !== 'selection') throw new Error(state.error);
    expect(state.pending.dialog.page?.records).toHaveLength(1);
    const offered = state.pending.dialog.page!.records[0]!;
    state = await f.reply(state, {
      selection: { key: offered.key, revision: offered.revision },
    });
    expect(state.status, state.error).toBe('completed');
  } finally {
    await f.store.closeExecutions();
  }
});

test.each(['XF000', 'XF200', 'XF300'] as const)(
  'XF300 filter exchanges a retained %s child without changing tabs or relisting',
  async (type) => {
    const definition = promptFixture('HeaderAny'),
      doc = definition.documents[0]!;
    const parent = doc.functions.find((fn) => fn.id === 'HeaderAny_INQUIRY')!;
    const target =
      type === 'XF000'
        ? newFunction('HeaderAny_CHILD', doc.tables[0]!, type)
        : structuredClone(doc.functions.find((fn) => fn.type === type)!);
    target.id = 'HeaderAny_CHILD';
    if (type === 'XF000') {
      target.table = '';
      target.scripts = [
        {
          id: 'echo',
          name: 'echo',
          event: 'execute',
          phase: '',
          attributes: {},
          text: "instance.returnMap.put('CODE','B');",
        },
      ];
    }
    doc.functions.push(target);
    parent.details[0]!.filters[1]!.options =
      'PROMPT_CALL(HeaderAny_CHILD),PROMPT_CALL_TO_PUT(HeaderAny_TASK.YEAR;HeaderAny_TASK.LABEL),PROMPT_CALL_TO_PUT_TO(TENANT;CODE),PROMPT_CALL_TO_GET(CODE),PROMPT_CALL_TO_GET_TO(HeaderAny_TASK.LABEL)';
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-header-any-prompt-'))),
      id = store.create({ name: type }).id;
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, doc.id);
    store.writeApplicationRecord(id, 'HeaderAny_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: 'A', TITLE: 'A' },
    });
    const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
      store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
        'owner',
      );
    let state = await store.startExecution(
      id,
      parent.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: { TENANT: '2026', CODE: 'A' } },
      'owner',
    );
    if (state.pending?.dialog.kind !== 'header') throw Error(state.error);
    const tab = state.pending.dialog.tab,
      page = state.pending.dialog.page;
    state = await reply(state, {
      action: 'headerPrompt',
      source: 'HeaderAny_TASK.LABEL',
      values: { '0': '2026', '1': 'A' },
    });
    if (type !== 'XF000') state = await reply(state, { cancel: true });
    if (state.pending?.dialog.kind !== 'header') throw Error(state.error);
    expect(state.pending.dialog.functionId).toBe(parent.id);
    expect(state.pending.dialog.tab).toBe(tab);
    expect(state.pending.dialog.page).toBe(page);
    expect(JSON.parse(state.pending.dialog.query.filters!)['1']).toBe(type === 'XF000' ? 'B' : 'A');
    await store.cancelExecution(id, state.id, 'owner');
  },
);

test('native ordered prompt metadata survives import/edit/persistence and shares record to script error/normal/cancel exchange', async () => {
  const options =
    'PROMPT_CALL(Picker),PROMPT_CALL_TO_PUT(Row.ID;Row.TEXT),PROMPT_CALL_TO_PUT_TO(ID;TEXT),PROMPT_CALL_TO_GET(VALUE;NULL_VALUE),PROMPT_CALL_TO_GET_TO(Row.TEXT;Row.OTHER)';
  const xml = `<System Name="Imported"><Table ID="Row" Name="Row"><Field ID="ID" Name="ID" Type="CHAR" Size="8" Nullable="F"/><Field ID="TEXT" Name="Text" Type="CHAR" Size="80"/><Field ID="OTHER" Name="Other" Type="CHAR" Size="80"/><Key Type="PK" Fields="ID"/></Table><Function ID="Form" Name="Form" Type="XF200" PrimaryTable="Row"><Field Order="1" DataSource="Row.ID"/><Field Order="2" DataSource="Row.TEXT" FieldOptions="${options}" Future="retained"/><Field Order="3" DataSource="Row.OTHER"/></Function><Function ID="Picker" Name="Picker" Type="XF000"/></System>`;
  const imported = importLegacyFiles({
    name: 'Imported',
    files: [{ name: 'prompt.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const definition = applicationFromLegacy(
    imported.bundle,
    Object.fromEntries(imported.sources.map((source) => [source.document.id, source.tree])),
  );
  const doc = definition.documents[0]!,
    form = doc.functions.find((fn) => fn.id === 'Form')!,
    picker = doc.functions.find((fn) => fn.id === 'Picker')!;
  form.fields[1]!.caption = 'Edited caption';
  picker.scripts = [
    {
      id: 'return',
      name: 'return',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    if(instance.parmMap.get('TEXT')==='explode')throw Error('record prompt explosion');
    session.getInputDialog().request('Wait in picker');
    instance.returnMap.put('VALUE','');instance.returnMap.put('NULL_VALUE',null);
  `,
    },
  ];
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-imported-prompt-'))),
    id = store.create({ name: 'Imported exchange' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  const saved = store.application(id).definition.documents[0]!;
  expect(saved.sourceTree).toBe(doc.sourceTree);
  expect(saved.functions.find((fn) => fn.id === form.id)!.fields[1]).toMatchObject({
    options,
    attributes: { Future: 'retained' },
    caption: 'Edited caption',
  });
  const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  let state = await store.startExecution(
    id,
    form.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  state = await reply(state, {
    action: 'prompt',
    source: 'Row.TEXT',
    values: { 'Row.ID': 'x', 'Row.TEXT': 'explode', 'Row.OTHER': 'keep' },
  });
  expect(state.pending?.dialog.kind, state.error).toBe('record');
  if (state.pending?.dialog.kind !== 'record') throw Error(state.error);
  // XF000:579–597 shows a separate native exception popup, then returns99;
  // XF200:3797–3833 skips GET while retaining the form; the child popup remains visible.
  // Web carries the popup as an error alert outside guest RETURN_MESSAGE.
  expect(state.pending.dialog.message).toContain('record prompt explosion');
  expect(state.pending.dialog.messageSeverity).toBe('error');
  expect(state.logs.join('\n')).toContain('record prompt explosion');
  expect(state.pending.dialog.values).toMatchObject({ 'Row.TEXT': 'explode', 'Row.OTHER': 'keep' });
  state = await reply(state, {
    action: 'prompt',
    source: 'Row.TEXT',
    values: { 'Row.TEXT': 'draft' },
  });
  expect(state.pending?.dialog.kind).toBe('input');
  expect(state.pending?.dialog.message).not.toContain('record prompt explosion');
  expect(state.pending?.dialog.messageSeverity).toBeUndefined();
  state = store.executionState(id, state.id, 'owner');
  state = await reply(state, { cancel: true });
  if (state.pending?.dialog.kind !== 'record') throw Error(state.error);
  // The script defines a normal 00 result even when its own InputDialog is cancelled.
  expect(state.pending.dialog.values).toMatchObject({ 'Row.TEXT': '', 'Row.OTHER': 'keep' });
  state = await reply(state, { action: 'save' });
  expect(state.status, state.error).toBe('completed');
  expect(store.applicationList(id, form.id, {}).records[0]!.values['Row.TEXT']).toBe('');
});
