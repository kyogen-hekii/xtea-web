import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  newFunction,
  type AggregateDialog,
  type BatchDialog,
  type ExecutionReply,
  type ExecutionState,
} from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { retainedPromptFixture } from '../../../tests/fixtures/prompt-exchange';
import { ProjectStore } from './index';

async function setup(
  prefix: string,
  configure?: (f: ReturnType<typeof retainedPromptFixture>) => void,
) {
  const f = retainedPromptFixture(prefix);
  configure?.(f);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-retained-prompt-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.doc.id);
  for (const code of ['A', 'B'])
    store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: code, TITLE: code + ' title' },
    });
  store.writeApplicationRecord(id, prefix + '_TASK_EDIT', 'create', {
    definitionRevision: 1,
    values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before', COST: '1.25' },
  });
  const start = (functionId: string, parameters = {}) =>
    store.startExecution(
      id,
      functionId,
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
  return { ...f, store, id, start, reply };
}

function aggregate(state: ExecutionState): AggregateDialog {
  if (state.pending?.dialog.kind !== 'aggregate') throw Error(JSON.stringify(state));
  return state.pending.dialog;
}
function batch(state: ExecutionState): BatchDialog {
  if (state.pending?.dialog.kind !== 'batch') throw Error(JSON.stringify(state));
  return state.pending.dialog;
}
function draft(state: ExecutionState) {
  const snapshot = aggregate(state).snapshot;
  return {
    key: snapshot.header.key,
    revision: snapshot.revision,
    definitionRevision: 1,
    offerRevision: snapshot.offerRevision,
    header: { TITLE: 'header draft' },
    rows: snapshot.rows.map((row) => ({
      operation: 'update' as const,
      key: row.key,
      revision: row.revision,
      values: { LABEL: 'detail draft', COST: '7.12' },
    })),
  };
}

test('XF110 filter prompts retain offers/checks/drafts on cancel, exception, nested reload and non99 exchange', async () => {
  const f = await setup('FilterOwner');
  let state = await f.start(f.batch.id);
  const page = batch(state).page!;
  const selected = [{ key: page.records[0]!.key, revision: page.records[0]!.revision }];
  state = await f.reply(state, { action: 'batchSelect', selections: selected });
  const prompt = (value: string) =>
    f.reply(state, {
      action: 'batchPrompt',
      source: f.header.id + '.TITLE',
      values: { '1': value },
    });
  state = await prompt('explode');
  // XF000:579–597 presents a native popup and returns99; XF110:4334–4371
  // skips GET. Preserve the actual child exception as a separate host alert.
  expect(batch(state).message).toContain('recoverable retained prompt');
  expect(batch(state).messageSeverity).toBe('error');
  expect(state.logs.join('\n')).toContain('recoverable retained prompt');
  expect(batch(state).filters['1']).toBe('explode');
  expect(batch(state).selected).toEqual(selected);
  expect(batch(state).page).toEqual(page);
  state = await prompt('cancel draft');
  expect(state.pending!.dialog.kind).toBe('input');
  expect(state.pending!.dialog.message).not.toContain('recoverable retained prompt');
  expect(state.pending!.dialog.messageSeverity).toBeUndefined();
  expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
  state = await f.reply(state, { cancel: true });
  expect(batch(state).filters['1']).toBe('cancel draft');
  state = await prompt('code10');
  state = await f.reply(state, {
    action: 'inputPrompt',
    source: '0',
    values: { '0': 'nested draft' },
  });
  const stale = state.pending!.stepId;
  expect(state.pending!.dialog.kind, JSON.stringify(state)).toBe('selection');
  state = await f.reply(state, {
    action: 'selectionQuery',
    query: { search: '', direction: 'asc', offset: 0, refresh: randomUUID() },
  });
  const child = state.pending!.dialog;
  if (child.kind !== 'selection') throw Error('selection');
  const chosen = child.page!.records.find((row) => row.key.CODE === 'A')!;
  expect(() =>
    f.store.replyExecution(
      f.id,
      state.id,
      {
        stepId: stale,
        cancel: false,
        values: {},
        selection: { key: chosen.key, revision: chosen.revision },
      },
      'owner',
    ),
  ).toThrow();
  expect(() =>
    f.reply(state, {
      selection: { key: { TENANT: '2026', CODE: 'forged' }, revision: chosen.revision },
    }),
  ).toThrow();
  state = await f.reply(state, { selection: { key: chosen.key, revision: chosen.revision } });
  state = await f.reply(state, {});
  expect(batch(state).filters['1']).toBe('A title');
  expect(batch(state).filters['0']).toBeUndefined(); // Protected destination ignores trusted GET zero.
  expect(batch(state).selected).toEqual(selected);
  expect(batch(state).page).toEqual(page); // No implicit query/read-rule replay.
  expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
  state = await f.reply(state, { cancel: true });
  expect(state.status, state.error).toBe('completed');
});

test.each(['filter', 'header', 'detail'] as const)(
  'native %s owner mappings survive web edit/apply and execute retained prompt',
  async (caller) => {
    const mapping = (source: string) =>
      `PROMPT_CALL(Picker),PROMPT_CALL_TO_PUT(${source}),PROMPT_CALL_TO_PUT_TO(INPUT),PROMPT_CALL_TO_GET(VALUE),PROMPT_CALL_TO_GET_TO(${source})`;
    const xml = `<System Name="Owners"><Table ID="H"><Field ID="ID" Type="CHAR" Size="8" Nullable="F"/><Field ID="TEXT" Type="CHAR" Size="40"/><Key Type="PK" Fields="ID"/></Table><Table ID="D"><Field ID="OWNER" Type="CHAR" Size="8" Nullable="F"/><Field ID="N" Type="INTEGER" Size="8" Nullable="F"/><Field ID="TEXT" Type="CHAR" Size="40"/><Key Type="PK" Fields="OWNER;N"/></Table><Function ID="HEdit" Type="XF200" PrimaryTable="H"><Field DataSource="H.ID"/><Field DataSource="H.TEXT"/></Function><Function ID="DEdit" Type="XF200" PrimaryTable="D"><Field DataSource="D.OWNER"/><Field DataSource="D.N"/><Field DataSource="D.TEXT"/></Function><Function ID="Batch" Type="XF110" PrimaryTable="H"><Column DataSource="H.ID"/><Column DataSource="H.TEXT"/><Filter DataSource="H.TEXT" FieldOptions="${mapping('H.TEXT')}" Future="kept"/></Function><Function ID="Aggregate" Type="XF310" HeaderTable="H" DetailTable="D" DetailKeyFields="OWNER;N"><Field DataSource="H.ID"/><Field DataSource="H.TEXT" FieldOptions="${mapping('H.TEXT')}" Future="kept"/><Column DataSource="D.OWNER"/><Column DataSource="D.N"/><Column DataSource="D.TEXT" FieldOptions="${mapping('D.TEXT')}" Future="kept"/></Function><Function ID="Picker" Type="XF000"/></System>`;
    const imported = importLegacyFiles({
      name: 'Owners',
      files: [{ name: 'owners.xeaf', base64: Buffer.from(xml).toString('base64') }],
    });
    const definition = applicationFromLegacy(
      imported.bundle,
      Object.fromEntries(imported.sources.map((source) => [source.document.id, source.tree])),
    );
    const doc = definition.documents[0]!;
    const fn = doc.functions.find((fn) => fn.id === (caller === 'filter' ? 'Batch' : 'Aggregate'))!;
    const field =
      caller === 'filter'
        ? fn.filters[0]!
        : caller === 'header'
          ? fn.fields[1]!
          : fn.details[0]!.columns.find((field) => field.source === 'D.TEXT')!;
    field.caption = 'Web-edited prompt';
    doc.functions.find((fn) => fn.id === 'Picker')!.scripts = [
      {
        id: 'pick',
        name: '',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `var d=session.getInputDialog();var f=d.addField('Value','ALPHA',0,'value');f.setSize(40);f.setValue(instance.parmMap.get('INPUT'));d.request('Imported child');instance.returnMap.put('VALUE',f.getValue());`,
      },
    ];
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-import-owner-')));
    const id = store.create({ name: 'Native owners' }).id;
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, doc.id);
    expect(store.application(id).definition.documents[0]!.sourceTree).toBe(doc.sourceTree);
    expect(doc.sourceTree).toContain('Future');
    expect(field.options).toBe(mapping(caller === 'detail' ? 'D.TEXT' : 'H.TEXT'));
    for (const [functionId, values] of [
      ['HEdit', { ID: 'A', TEXT: 'before' }],
      ['DEdit', { OWNER: 'A', N: '1', TEXT: 'before' }],
    ] as const)
      store.writeApplicationRecord(id, functionId, 'create', { definitionRevision: 1, values });
    let state = await store.startExecution(
      id,
      fn.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: { ID: 'A' } },
      'owner',
    );
    const reply = (input: Partial<ExecutionReply>) =>
      store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
        'owner',
      );
    if (caller === 'filter')
      state = await reply({
        action: 'batchPrompt',
        source: field.source,
        values: { '0': 'draft' },
      });
    else {
      const snapshot = aggregate(state).snapshot;
      state = await reply({
        action: 'prompt',
        source: field.source,
        aggregatePromptRow: caller === 'detail' ? 0 : undefined,
        aggregate: {
          key: snapshot.header.key,
          revision: snapshot.revision,
          offerRevision: snapshot.offerRevision,
          definitionRevision: 1,
          header: { TEXT: 'draft' },
          rows: snapshot.rows.map((row) => ({
            operation: 'update',
            key: row.key,
            revision: row.revision,
            values: { TEXT: 'draft' },
          })),
        },
      });
    }
    expect(state.pending!.dialog.kind, JSON.stringify(state)).toBe('input');
    expect(state.pending!.dialog.fields[0]!.value).toBe('draft');
    state = await reply({ values: { '0': 'imported exchange' } });
    if (caller === 'filter') expect(batch(state).filters['0']).toBe('imported exchange');
    else
      expect(
        caller === 'header'
          ? aggregate(state).input!.header.TEXT
          : aggregate(state).input!.rows[0]!.values.TEXT,
      ).toBe('imported exchange');
    await store.cancelExecution(id, state.id, 'owner');
  },
);

test.each(['', 'self', 'MENU', 'Ancestor'])(
  'XF110 filter routes %s on the caller map before code99 GET suppression',
  async (route) => {
    const f = await setup('RouteOwner', (f) => {
      f.picker.scripts[0]!.text = `instance.returnMap.put('RETURN_CODE','99');instance.returnMap.put('VALUE','ignored');instance.returnMap.put('RETURN_TO',${JSON.stringify(route === 'self' ? f.batch.id : route)});`;
    });
    let state = await f.start(f.batch.id, { RETURN_TO: 'Kept' });
    state = await f.reply(state, {
      action: 'batchPrompt',
      source: f.header.id + '.TITLE',
      values: { '1': 'draft' },
    });
    if (route === '' || route === 'self') {
      expect(batch(state).filters['1']).toBe('draft');
      state = await f.reply(state, { cancel: true });
    }
    expect(state.status, state.error).toBe('completed');
    expect(state.result!.RETURN_CODE).toBe('21');
    if (route === 'self') expect(state.result).not.toHaveProperty('RETURN_TO');
    else expect(state.result!.RETURN_TO).toBe(route === 'MENU' ? 'MENU' : 'Kept');
  },
);

for (const rowPrompt of [false, true])
  test(`XF310 ${rowPrompt ? 'detail' : 'header'} prompt retains draft/field identity/oldValue and recovers cancel/error/protected GET`, async () => {
    const f = await setup(rowPrompt ? 'DetailOwner' : 'HeaderOwner', (f) => {
      const scripts = rowPrompt ? f.aggregate.details[0]!.scripts : f.aggregate.scripts;
      const source = rowPrompt ? f.detail.id + '_LABEL' : f.header.id + '_TITLE';
      scripts.push({
        id: 'identity',
        name: '',
        event: 'AR',
        phase: 'AR()',
        attributes: {},
        text: `${source}.marker=73;instance.setVariant('promptField',${source});`,
      });
      scripts.push({
        id: 'assert',
        name: '',
        event: 'AU',
        phase: '',
        attributes: {},
        text: `if(instance.getVariant('promptField')!==${source} || ${source}.marker!==73 || ${source}.getOldValue()!==${JSON.stringify(rowPrompt ? 'before' : 'A title')})throw Error('prompt replaced field/oldValue/variant');`,
      });
    });
    let state = await f.start(f.aggregate.id, { TENANT: '2026', CODE: 'A' });
    let input = draft(state);
    const source = rowPrompt ? f.detail.id + '.LABEL' : f.header.id + '.TITLE';
    const prompt = (value: string) => {
      if (rowPrompt) input.rows[0]!.values.LABEL = value;
      else input.header.TITLE = value;
      return f.reply(state, {
        action: 'prompt',
        source,
        aggregatePromptRow: rowPrompt ? 0 : undefined,
        aggregate: input,
      });
    };
    // Forged browser fields and stale offered aggregate identity are not accepted.
    state = await f.reply(state, {
      action: 'prompt',
      source,
      aggregatePromptRow: rowPrompt ? 0 : undefined,
      aggregate: { ...input, header: { TITLE: 'x', CODE: 'B' } },
    });
    expect(state.pending!.dialog.kind).toBe('aggregate');
    expect(aggregate(state).snapshot.header.key.CODE).toBe('A');
    input = draft(state);
    expect(() =>
      f.reply(state, { action: 'prompt', source, aggregate: { ...input, revision: 'stale' } }),
    ).toThrow();
    expect(() =>
      f.store.replyExecution(
        f.id,
        state.id,
        {
          stepId: state.pending!.stepId,
          cancel: false,
          values: {},
          action: 'prompt',
          source,
          aggregate: input,
        },
        'foreign',
      ),
    ).toThrow();
    state = await prompt('explode');
    expect(aggregate(state).snapshot[rowPrompt ? 'rows' : 'header']).toBeDefined();
    // XF000:579–597's popup survives separately from the returned99;
    // XF310:6541–6590,9967–9995 skips GET and preserves drafts/field identity.
    expect(aggregate(state).message).toContain('recoverable retained prompt');
    expect(aggregate(state).messageSeverity).toBe('error');
    expect(state.logs.join('\n')).toContain('recoverable retained prompt');
    expect(aggregate(state).input!.header.TITLE).toBe(rowPrompt ? 'header draft' : 'explode');
    expect(aggregate(state).input!.rows[0]!.values.LABEL).toBe(
      rowPrompt ? 'explode' : 'detail draft',
    );
    input = aggregate(state).input! as typeof input;
    state = await prompt('cancel draft');
    expect(state.pending!.dialog.kind).toBe('input');
    expect(state.pending!.dialog.message).not.toContain('recoverable retained prompt');
    expect(state.pending!.dialog.messageSeverity).toBeUndefined();
    if (rowPrompt) expect(state.pending!.dialog.message).toBe('Header header draft');
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
    state = await f.reply(state, { cancel: true });
    expect(
      rowPrompt
        ? aggregate(state).input!.rows[0]!.values.LABEL
        : aggregate(state).input!.header.TITLE,
    ).toBe('cancel draft');
    input = aggregate(state).input! as typeof input;
    state = await prompt('code10');
    state = await f.reply(state, { values: { '0': 'must not exchange' } });
    expect(
      rowPrompt
        ? aggregate(state).input!.rows[0]!.values.LABEL
        : aggregate(state).input!.header.TITLE,
    ).toBe('code10');
    input = aggregate(state).input! as typeof input;
    if (rowPrompt) {
      state = await prompt('protected');
      state = await f.reply(state, { values: { '0': 'must reject all' } });
      expect(JSON.stringify(aggregate(state))).toContain('変更できないキー項目');
      expect(aggregate(state).input!.rows[0]!.values.LABEL).toBe('protected');
      expect(aggregate(state).input!.rows[0]!.values.COST).toBe('7.12');
      input = aggregate(state).input! as typeof input;
    }
    state = await prompt('normal');
    state = await f.reply(state, {
      action: 'inputPrompt',
      source: '0',
      values: { '0': 'nested draft' },
    });
    expect(state.pending!.dialog.kind, JSON.stringify(state)).toBe('selection');
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
    state = await f.reply(state, { cancel: true });
    state = await f.reply(state, { values: { '0': '' } });
    expect(
      rowPrompt
        ? aggregate(state).input!.rows[0]!.values.LABEL
        : aggregate(state).input!.header.TITLE,
    ).toBe('');
    if (rowPrompt) expect(Number(aggregate(state).input!.rows[0]!.values.COST)).toBe(0);
    state = await f.reply(state, { action: 'save', aggregate: aggregate(state).input });
    expect(state.status, state.error).toBe('completed');
    expect(state.result!.RETURN_CODE).toBe('20');
  });

for (const caller of ['record', 'input', 'list', 'header', 'aggregate', 'batch'] as const)
  for (const targetType of ['XF110', 'XF310'] as const)
    test(`${caller} prompt invokes retained ${targetType} target and resumes without a second engine`, async () => {
      const f = await setup('Target' + caller + targetType, (f) => {
        const target = targetType === 'XF110' ? f.batch : f.aggregate;
        const options = `PROMPT_CALL(${target.id}),PROMPT_CALL_TO_PUT(${f.header.id}.TENANT;${f.header.id}.CODE),PROMPT_CALL_TO_PUT_TO(TENANT;CODE),PROMPT_CALL_TO_GET(TENANT),PROMPT_CALL_TO_GET_TO(${f.header.id}.TITLE)`;
        f.doc.functions
          .find((fn) => fn.id.endsWith('_PROJECT_EDIT'))!
          .fields.find((field) => field.source === f.header.id + '.TITLE')!.options = options;
        f.doc.functions[0]!.filters[1]!.options = options;
        f.aggregate.fields.find((field) => field.source === f.header.id + '.TITLE')!.options =
          options;
        f.batch.filters[1]!.options = `PROMPT_CALL(${target.id}),PROMPT_CALL_TO_PUT(${f.header.id}.TENANT;${f.header.id}.TITLE),PROMPT_CALL_TO_PUT_TO(TENANT;CODE)`;
        f.doc.functions.find((fn) => fn.type === 'XF300')!.details[0]!.filters[1]!.options =
          `PROMPT_CALL(${target.id}),PROMPT_CALL_TO_PUT(${f.detail.id}.YEAR;${f.detail.id}.LABEL),PROMPT_CALL_TO_PUT_TO(TENANT;CODE)`;
        const root = newFunction('InputRoot', f.header, 'XF000');
        root.table = '';
        root.scripts = [
          {
            id: 'root',
            name: '',
            event: 'execute',
            phase: '',
            attributes: {},
            text: `
          var input=session.getInputDialog();var field=input.addField('Prompt','ALPHA',0,'trigger');field.setValue('A');
          var year=input.addField('Year','ALPHA',-1,'year');year.setValue('2026');
          field.setPrompter('${target.id}','year;trigger','TENANT;CODE','','');input.request('Target input');
        `,
          },
        ];
        f.doc.functions.push(root);
      });
      const callerFn =
        caller === 'record'
          ? f.doc.functions.find((fn) => fn.id.endsWith('_PROJECT_EDIT'))!
          : caller === 'input'
            ? f.doc.functions.find((fn) => fn.id === 'InputRoot')!
            : caller === 'list'
              ? f.doc.functions[0]!
              : caller === 'header'
                ? f.doc.functions.find((fn) => fn.type === 'XF300')!
                : caller === 'aggregate'
                  ? f.aggregate
                  : f.batch;
      let state = await f.start(callerFn.id, { TENANT: '2026', CODE: 'A', INSTANCE_MODE: 'EDIT' });
      const parentKind = state.pending!.dialog.kind;
      const headerSource = f.header.id + '.TITLE';
      if (caller === 'record')
        state = await f.reply(state, { action: 'prompt', source: headerSource });
      else if (caller === 'input')
        state = await f.reply(state, { action: 'inputPrompt', source: '0' });
      else if (caller === 'list')
        state = await f.reply(state, {
          action: 'selectionPrompt',
          source: f.header.id + '.CODE',
          values: { '0': '2026', '1': 'A' },
        });
      else if (caller === 'header')
        state = await f.reply(state, {
          action: 'headerPrompt',
          source: f.detail.id + '.LABEL',
          values: { '0': '2026', '1': 'A' },
        });
      else if (caller === 'aggregate')
        state = await f.reply(state, {
          action: 'prompt',
          source: headerSource,
          aggregate: draft(state),
        });
      else
        state = await f.reply(state, {
          action: 'batchPrompt',
          source: headerSource,
          values: { '1': 'A' },
        });
      expect(state.pending!.dialog.kind, state.error).toBe(
        targetType === 'XF110' ? 'batch' : 'aggregate',
      );
      expect('functionId' in state.pending!.dialog && state.pending!.dialog.functionId).toBe(
        targetType === 'XF110' ? f.batch.id : f.aggregate.id,
      );
      expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
      state = await f.reply(state, { cancel: true });
      expect(state.pending!.dialog.kind, state.error).toBe(parentKind);
      if (caller === 'record')
        expect(
          state.pending!.dialog.kind === 'record' && state.pending!.dialog.values[headerSource],
        ).toBe('A title');
      await f.store.cancelExecution(f.id, state.id, 'owner');
    });
