import { test, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  aggregateAdditionSchema,
  validateApplication,
  newField,
  type AggregateAdditionDraft,
  type AggregateDialog,
  type RecordValues,
} from '@xtea/model';
import { rowAdditionFixture } from '../../../tests/fixtures/detail-row-add';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

function setup(
  alternate = false,
  mutate?: (fixture: ReturnType<typeof rowAdditionFixture>) => void,
) {
  const model = rowAdditionFixture(alternate ? 'DISPATCH' : 'ORDER', alternate);
  mutate?.(model);
  expect(validateApplication(model.definition)).toEqual([]);
  const root = mkdtempSync(join(tmpdir(), 'row-add-'));
  const store = new ProjectStore(root);
  const id = store.create({ name: model.document.name }).id;
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  store.writeApplicationRecord(
    id,
    model.header.id + '_CRUD',
    'create',
    { definitionRevision: 1, values: { ...model.key, TITLE: '元の見出し' } },
    'owner',
  );
  store.writeApplicationRecord(
    id,
    model.dictionary.id + '_CRUD',
    'create',
    { definitionRevision: 1, values: { STATE: 'Y', DESCRIPTION: '使用可能' } },
    'owner',
  );
  for (const row of model.candidates)
    store.writeApplicationRecord(
      id,
      model.source.id + '_CRUD',
      'create',
      { definitionRevision: 1, values: row },
      'owner',
    );
  const snapshot = store.applicationAggregate(id, model.edit.id, model.key, 'owner');
  const base = { key: model.key, revision: snapshot.revision };
  const draft: AggregateAdditionDraft = {
    header: { ...model.key, TITLE: '保持した見出し' },
    rows: [],
  };
  const add = (input: object, client = 'owner') =>
    store.aggregateAddition(
      id,
      model.edit.id,
      aggregateAdditionSchema.parse({ ...base, ...input }),
      client,
    );
  return { model, store, root, id, snapshot, base, draft, add };
}

for (const alternate of [false, true])
  test(`candidate source ${alternate ? 'DATE/CHAR single parent' : 'CHAR/INTEGER composite parent'} maps multiple typed rows/null and atomically saves`, async () => {
    const { model, store, id, snapshot, draft, add } = setup(alternate);
    const list = await add({ action: 'list', draft });
    expect(list.candidates).toHaveLength(3);
    expect(list.candidates![0]!.values['category.DESCRIPTION']).toBe('使用可能');
    const selected = list.candidates!.slice(0, 2).map(({ key, revision }) => ({ key, revision }));
    const state = await add({ action: 'select', offerId: list.offerId, selections: selected });
    expect(state.added).toHaveLength(2);
    expect(state.added![1]!.values.LABEL).toBe(null);
    expect(state.added![0]!.values.COST).toBe('12.50');
    expect(store.applicationList(id, model.detail.id + '_CRUD', {}, 'owner').total).toBe(0);
    const restored = store.applicationAggregate(id, model.edit.id, model.key, 'owner', true);
    expect(restored.rowAddition?.draft).toEqual(state.draft);
    expect(restored.rowAddition?.added).toHaveLength(2);
    await expect(
      add({ action: 'select', offerId: list.offerId, selections: selected }),
    ).rejects.toThrow('読み直');
    store.writeApplicationAggregate(
      id,
      model.edit.id,
      { ...state.draft!, key: model.key, revision: snapshot.revision, definitionRevision: 1 },
      'owner',
    );
    const records = store.applicationList(id, model.detail.id + '_CRUD', {}, 'owner').records;
    expect(records).toHaveLength(2);
    expect(records.map((r) => r.values[model.detail.id + '.LABEL'])).toContain(null);
    expect(
      store.applicationRecord(id, model.header.id + '_CRUD', model.key, 'owner').values[
        model.header.id + '.TITLE'
      ],
    ).toBe('保持した見出し');
  });

test('conditions, reference mapping, duplicates, forged/stale/replaced offers and another owner cannot add a prefix', async () => {
  const { model, store, id, draft, add } = setup();
  const list = await add({
    action: 'list',
    draft,
    query: { filters: JSON.stringify({ 0: '候補0' }) },
  });
  expect(list.candidates).toHaveLength(1);
  const row = list.candidates![0]!;
  const selection = { key: row.key, revision: row.revision };
  await expect(
    add({ action: 'select', offerId: list.offerId, selections: [selection, selection] }),
  ).rejects.toThrow('重複');
  await expect(
    add({
      action: 'select',
      offerId: list.offerId,
      selections: [{ key: { ...row.key, CODE: 'forged' }, revision: row.revision }],
    }),
  ).rejects.toThrow('再検索');
  await expect(
    add({ action: 'select', offerId: list.offerId, selections: [selection] }, 'intruder'),
  ).rejects.toThrow('読み直');
  const saved = store.applicationRecord(id, model.source.id + '_CRUD', row.key, 'owner');
  store.writeApplicationRecord(
    id,
    model.source.id + '_CRUD',
    'update',
    { definitionRevision: 1, key: row.key, revision: saved.revision, values: { STATE: 'N' } },
    'owner',
  );
  await expect(
    add({ action: 'select', offerId: list.offerId, selections: [selection] }),
  ).rejects.toThrow('再検索');
  const next = await add({ action: 'list', draft });
  expect(next.candidates).toHaveLength(2);
  await expect(add({ action: 'cancel', offerId: list.offerId })).rejects.toThrow('終了');
  await add({ action: 'cancel', offerId: next.offerId });
  expect(
    store.applicationAggregate(id, model.edit.id, model.key, 'owner', true).rowAddition?.draft
      ?.rows,
  ).toEqual([]);
});

test('candidate paging offers only the current window after parent and search filtering', async () => {
  const { store, id, model, draft, add } = setup(false, ({ candidates }) => {
    for (let i = 0; i < 200; i++)
      candidates.push({
        ...candidates[0],
        CODE: `Q${String(i).padStart(3, '0')}`,
        NAME: `候補${i + 10}`,
      });
  });
  try {
    const first = await add({ action: 'list', draft });
    expect(first.page).toMatchObject({ offset: 0, limit: 200, total: 203, hasMore: true });
    const next = await add({
      action: 'list',
      draft,
      offerId: first.offerId,
      query: { offset: 200, search: 'not applied during paging' },
    });
    expect(next.candidateSearch).toBe('');
    await expect(
      add({ action: 'list', offerId: first.offerId, draft, query: { offset: 0 } }),
    ).rejects.toThrow(/読み直/);
    expect(next.page).toMatchObject({ offset: 200, limit: 200, total: 203, hasMore: false });
    expect(next.candidates).toHaveLength(3);
    expect(
      store.applicationAggregate(id, model.edit.id, model.key, 'owner', true).rowAddition?.offerId,
    ).toBe(next.offerId);
    await expect(
      add({
        action: 'select',
        offerId: next.offerId,
        selections: first.candidates!.slice(0, 1).map(({ key, revision }) => ({ key, revision })),
      }),
    ).rejects.toThrow(/再検索/);
    const added = await add({
      action: 'select',
      offerId: next.offerId,
      selections: next.candidates!.map(({ key, revision }) => ({ key, revision })),
    });
    expect(added.added).toHaveLength(3);
  } finally {
    await store.closeExecutions();
  }
}, 90_000); // 200 individual durable candidate seeds on Windows.

test('candidate controls and the active offer guard staging independently of HTTP or a browser', async () => {
  const { model, store, id, draft, add } = setup(false, ({ edit }) => {
    edit.buttons.push({
      action: 'ADD_SELECTED',
      caption: 'Overwritten launcher',
      number: '3',
      position: 4,
    });
    edit.buttons.push({
      action: 'ADD_SELECTED',
      caption: 'Current launcher',
      number: '4',
      position: 4,
    });
    edit.addRowList!.buttons = [
      { action: 'ADD_SELECTED', caption: 'Overwritten', position: 0, number: '7' },
      { action: 'EXIT', caption: 'Exit', position: 0, number: '8' },
      { action: 'ADD_SELECTED', caption: 'Select', position: 1, number: '9' },
    ];
  });
  await expect(add({ action: 'list', button: 1, draft })).rejects.toThrow('ADD_SELECTED');
  const offer = await add({ action: 'list', button: 2, draft });
  const { key, revision } = offer.candidates![0]!;
  const select = { action: 'select', offerId: offer.offerId, selections: [{ key, revision }] };
  for (const button of ['0', '1', 'select'])
    await expect(add({ ...select, button })).rejects.toThrow('ADD_SELECTED');
  expect(store.applicationList(id, model.detail.id + '_CRUD', {}, 'owner').total).toBe(0);
  const selected = await add({ ...select, button: '2' });
  expect(selected.draft?.header.TITLE).toBe(draft.header.TITLE);
  const called = await add({ action: 'call', button: 0, draft: selected.draft });
  const state = await add({ action: 'finish', executionId: called.child?.id });
  expect(state.draft?.rows).toHaveLength(3);
});

test('a retained candidate filter waits for its child and only exchanges GET on 00', async () => {
  const { model, store, id, draft } = setup(false, ({ child, edit, source }) => {
    edit.addRowList!.filters[0]!.options = `SCAN,PROMPT_CALL(${child.id}),PROMPT_CALL_TO_PUT(${source.id}.NAME),PROMPT_CALL_TO_PUT_TO(QUERY),PROMPT_CALL_TO_GET(VALUE),PROMPT_CALL_TO_GET_TO(${source.id}.NAME)`;
    child.scripts[0]!.text = `
      const value=instance.parmMap.get('QUERY');
      const dialog=session.getOptionDialog(); dialog.addOption('cancel code'); dialog.addOption('accept');
      const reply=dialog.request('Candidate: '+value);
      instance.returnMap.put('VALUE','候補2');
      instance.returnMap.put('RETURN_CODE',reply===1?'00':'01');`;
  });
  let state = await store.startExecution(
    id,
    model.edit.id,
    {
      requestId: crypto.randomUUID(),
      definitionRevision: 1,
      parameters: model.key,
    },
    'owner',
  );
  const dialog = () => state.pending!.dialog as AggregateDialog;
  const reply = (input: object) =>
    store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        values: {},
        cancel: false,
        ...input,
      },
      'owner',
    );
  const request = (operation: object) =>
    reply({
      action: 'aggregateAddition',
      aggregateAddition: {
        key: model.key,
        revision: dialog().snapshot.revision,
        ...operation,
      },
    });
  state = await request({
    action: 'list',
    draft,
    query: { search: '', offset: 0, direction: 'asc' },
  });
  const offer = dialog().snapshot.rowAddition!;
  const prompt = (input = draft) =>
    request({
      action: 'prompt',
      draft: input,
      source: model.source.id + '.NAME',
      filter: { offerId: offer.offerId, values: { 0: '候補0' } },
    });
  state = await prompt({ ...draft, header: { ...draft.header, TITLE: 'forged' } });
  expect(dialog()).toMatchObject({
    message: expect.stringContaining('候補を閉じて'),
    input: draft,
  });
  expect(dialog().snapshot.rowAddition?.draft).toEqual(draft);
  const forged = { ...draft, header: { ...draft.header, TITLE: 'replacement' } };
  state = await request({ action: 'call', button: 0, draft: forged });
  expect(dialog()).toMatchObject({ message: expect.stringContaining('候補を終了'), input: draft });
  state = await request({
    action: 'list',
    draft: forged,
    query: { search: '', offset: 0, direction: 'asc', filters: '{broken' },
  });
  expect(dialog().input).toMatchObject(draft);
  expect(dialog().snapshot.rowAddition?.offerId).toBe(offer.offerId);
  state = await prompt();
  expect(state.pending?.dialog.kind).toBe('option');
  state = store.executionState(id, state.id, 'owner');
  state = await reply({ cancel: true });
  expect(dialog().snapshot.rowAddition).toMatchObject({ offerId: offer.offerId, draft });
  for (const choice of [0, 1]) {
    state = await prompt();
    expect(state.pending?.dialog).toMatchObject({ kind: 'option', title: 'Candidate: 候補0' });
    const step = state.pending!.stepId;
    const input = { choice };
    state = await reply(input);
    expect(dialog().snapshot.rowAddition).toMatchObject({
      offerId: offer.offerId,
      filterDraft: { 0: choice === 0 ? '候補0' : '候補2' },
      draft,
    });
    expect(
      await store.replyExecution(
        id,
        state.id,
        { stepId: step, values: {}, cancel: false, ...input },
        'owner',
      ),
    ).toEqual(state);
  }
  state = await request({
    action: 'list',
    draft,
    offerId: offer.offerId,
    query: { search: 'not accepted', offset: 0, direction: 'asc' },
  });
  expect(dialog().snapshot.rowAddition).toMatchObject({
    candidateSearch: '',
    filterDraft: { 0: '候補2' },
  });
  state = await request({
    action: 'list',
    draft,
    query: { search: '', offset: 0, direction: 'asc', filters: '{"0":"候補2"}' },
  });
  expect(dialog().snapshot.rowAddition?.candidates).toHaveLength(1);
  await store.cancelExecution(id, state.id, 'owner');
  expect(store.applicationList(id, model.detail.id + '_CRUD', {}, 'owner').total).toBe(0);
});

test('mapped hidden fields take the existing BC/constraints path; duplicates and final failure preserve atomic header/detail save', async () => {
  const { model, store, id, snapshot, draft, add } = setup(false, ({ detail }) => {
    detail.scripts.push({
      id: 'defaults',
      name: '',
      event: 'BC',
      phase: 'BR()',
      text: `${detail.id}_COST.value='4.25'; ${detail.id}_COST.setEditable(false);`,
      attributes: {},
    });
  });
  const list = await add({ action: 'list', draft });
  const row = list.candidates![0]!;
  const state = await add({
    action: 'select',
    offerId: list.offerId,
    selections: [{ key: row.key, revision: row.revision }],
  });
  expect(state.added![0]!.values.COST).toBe('4.25');
  expect(state.added![0]!.offer.fieldStates![model.detail.id + '.COST']!.editable).toBe(false);
  const again = await add({ action: 'list', draft: state.draft });
  await expect(
    add({
      action: 'select',
      offerId: again.offerId,
      selections: [{ key: row.key, revision: row.revision }],
    }),
  ).rejects.toThrow('重複');
  const tampered = structuredClone(state.draft!);
  tampered.rows[0]!.values.COST = '9.00';
  expect(() =>
    store.writeApplicationAggregate(
      id,
      model.edit.id,
      { ...tampered, key: model.key, revision: snapshot.revision, definitionRevision: 1 },
      'owner',
    ),
  ).toThrow('変更できない');
  expect(store.applicationList(id, model.detail.id + '_CRUD', {}, 'owner').total).toBe(0);
  expect(
    store.applicationRecord(id, model.header.id + '_CRUD', model.key, 'owner').values[
      model.header.id + '.TITLE'
    ],
  ).toBe('元の見出し');
  store.writeApplicationAggregate(
    id,
    model.edit.id,
    { ...state.draft!, key: model.key, revision: snapshot.revision, definitionRevision: 1 },
    'owner',
  );
  expect(store.applicationList(id, model.detail.id + '_CRUD', {}, 'owner').total).toBe(1);
});

test('reference destination seeds reach BC without pretending to persist a referenced-table field', async () => {
  const { model, draft, add } = setup(false, ({ detail, dictionary, edit }) => {
    detail.fields.push({ ...newField('LOOKUP', '参照キー'), type: 'CHAR', size: 1 });
    detail.references.push({
      id: 'tag',
      alias: 'tag',
      target: dictionary.id,
      fields: ['LOOKUP'],
      targetFields: ['STATE'],
      displayFields: ['DESCRIPTION'],
      enforce: false,
      attributes: { Optional: 'T' },
    });
    edit.addRowList!.mapping = edit
      .addRowList!.mapping.filter((pair) => !pair.to.endsWith('.LABEL'))
      .concat([{ from: 'category.DESCRIPTION', to: 'tag.DESCRIPTION' }]);
    detail.scripts.push({
      id: 'reference-seed',
      name: '',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: `${detail.id}_LABEL.value=tag_DESCRIPTION.value;`,
    });
  });
  const list = await add({ action: 'list', draft });
  const state = await add({
    action: 'select',
    offerId: list.offerId,
    selections: list.candidates!.slice(0, 1).map(({ key, revision }) => ({ key, revision })),
  });
  expect(state.added![0]!.values.LABEL).toBe('使用可能');
  expect(state.added![0]!.offer.values['tag.DESCRIPTION']).toBe('使用可能');
  expect(Object.keys(state.added![0]!.values)).not.toContain('tag.DESCRIPTION');
  expect(state.added![0]!.offer.values[model.detail.id + '.LOOKUP']).toBeNull();
});

test('invalid mapped types reject the entire selection without losing the header draft', async () => {
  const { model, store, id, draft, add } = setup(false, ({ edit, source, detail }) => {
    edit.addRowList!.mapping.find((pair) => pair.to.endsWith('.EDITION'))!.from =
      source.id + '.NAME';
    expect(detail.fields.find((field) => field.id === 'EDITION')!.type).toBe('INTEGER');
  });
  const list = await add({ action: 'list', draft });
  await expect(
    add({
      action: 'select',
      offerId: list.offerId,
      selections: list.candidates!.slice(0, 2).map(({ key, revision }) => ({ key, revision })),
    }),
  ).rejects.toThrow();
  expect(
    store.applicationAggregate(id, model.edit.id, model.key, 'owner', true).rowAddition?.draft,
  ).toEqual(draft);
});

test('RV-R21-01 edited/header previews, discarded drafts and failed saves leave business/version/history unchanged', async () => {
  const { model, store, root, id, base, draft, add } = setup(false, ({ detail, dictionary }) => {
    detail.scripts.push({
      id: 'isolated',
      name: '',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: `const op=instance.createTableOperator('Insert','${dictionary.id}'); op.setValueOf('STATE','Z'); op.setValueOf('DESCRIPTION','speculative'); op.execute(); if(${detail.id}_LABEL.value==='reject') throw Error('save rejected');`,
    });
  });
  const db = openDatabase(join(root, id, 'data.sqlite3'));
  const baseline = () => ({
    history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
    versions: db
      .prepare('SELECT * FROM xtea_app_versions ORDER BY document,table_id,record_key')
      .all(),
    rows: model.document.tables.map((table) =>
      db
        .prepare('SELECT * FROM ' + quoteIdentifier(physicalTable(db, model.document.id, table.id)))
        .all(),
    ),
  });
  const before = baseline();
  const list = await add({ action: 'list', draft });
  const state = await add({
    action: 'select',
    offerId: list.offerId,
    selections: list.candidates!.slice(0, 1).map(({ key, revision }) => ({ key, revision })),
  });
  const row = state.added![0]!;
  for (const version of [1, 2])
    store.previewAggregateRow(
      id,
      model.edit.id,
      {
        ...base,
        rowId: row.rowId,
        version,
        values: { ...row.values, LABEL: 'edited' },
        header: { ...draft.header, TITLE: 'header ' + version },
      },
      'owner',
    );
  expect(baseline()).toEqual(before);
  expect(() =>
    store.previewAggregateRow(
      id,
      model.edit.id,
      { ...base, rowId: row.rowId, version: 3, values: { ...row.values, LABEL: 'reject' } },
      'owner',
    ),
  ).toThrow('save rejected');
  expect(baseline()).toEqual(before);
  const restored = store.applicationAggregate(
    id,
    model.edit.id,
    model.key,
    'owner',
    true,
  ).rowAddition!;
  const invalid = structuredClone(restored.draft!);
  invalid.rows[0]!.values.LABEL = 'reject';
  expect(() =>
    store.writeApplicationAggregate(
      id,
      model.edit.id,
      { ...base, definitionRevision: 1, ...invalid },
      'owner',
    ),
  ).toThrow('save rejected');
  expect(baseline()).toEqual(before);
  store.applicationAggregate(id, model.edit.id, model.key, 'owner'); // discard rather than save
  expect(baseline()).toEqual(before);
  db.close();
});

for (const external of [false, true])
  test(`RV-R21-03 ${external ? 'external' : 'candidate'} BC shares multi-row header changes/constraints and current PUT_FROM`, async () => {
    const { model, store, id, draft, add } = setup(false, ({ header, detail, edit, child }) => {
      detail.scripts.push({
        id: 'shared-header',
        name: '',
        event: 'BC',
        phase: 'BR()',
        attributes: {},
        text: `${header.id}_TITLE.value='計算後'; ${header.id}_TITLE.setEditable(false);`,
      });
      edit.buttons[0]!.action = edit.buttons[0]!.action.replace(
        `PUT_FROM(${header.id}.ACCOUNT) PUT_TO(OWNER)`,
        `PUT_FROM(${header.id}.ACCOUNT;${header.id}.TITLE) PUT_TO(OWNER;TEXT)`,
      );
      child.scripts[0]!.text = `instance.returnMap.put('RETURN_CODE','01'); instance.returnMap.put('SEEN',instance.parmMap.get('TEXT'));`;
      if (external)
        child.scripts[0]!.text = `instance.returnMap.put('RETURN_CODE','00');instance.returnMap.put('ITEM','X;Y');instance.returnMap.put('VERSION','1;2');instance.returnMap.put('LABEL','external');`;
    });
    let state;
    if (external) {
      const call = await add({ action: 'call', button: 0, draft });
      state = await add({ action: 'finish', executionId: call.child!.id });
    } else {
      const list = await add({ action: 'list', draft });
      state = await add({
        action: 'select',
        offerId: list.offerId,
        selections: list.candidates!.slice(0, 2).map(({ key, revision }) => ({ key, revision })),
      });
    }
    expect(state.draft!.header.TITLE).toBe('計算後');
    expect(state.headerOffer!.fieldStates![model.header.id + '.TITLE']!.editable).toBe(false);
    const held = store.applicationAggregate(id, model.edit.id, model.key, 'owner', true);
    expect(held.header.values[model.header.id + '.TITLE']).toBe('計算後');
    if (!external) {
      const call = await add({ action: 'call', button: 0, draft: state.draft });
      expect(call.child!.result!.SEEN).toBe('計算後');
      await add({ action: 'finish', executionId: call.child!.id });
    }
  });

test('RV-R21-03/INT-RV01 rejected later mapped row retains acknowledged header computation but adds no prefix', async () => {
  const { model, store, id, draft, add } = setup(false, ({ header, detail }) => {
    detail.scripts.push({
      id: 'midway',
      name: '',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: `${header.id}_TITLE.value='不採用'; ${header.id}_TITLE.setEditable(false); if(${detail.id}_SKU.value==='P1') throw Error('later row');`,
    });
  });
  const list = await add({ action: 'list', draft });
  await expect(
    add({
      action: 'select',
      offerId: list.offerId,
      selections: list.candidates!.slice(0, 2).map(({ key, revision }) => ({ key, revision })),
    }),
  ).rejects.toThrow('later row');
  const restored = store.applicationAggregate(id, model.edit.id, model.key, 'owner', true);
  // Script execution cannot be half-rewound while opaque global/closure state
  // survives. Rejection is atomic for additions/SQL, not a fictional VM rewind.
  expect(restored.header.values[model.header.id + '.TITLE']).toBe('不採用');
  expect(restored.header.fieldStates![model.header.id + '.TITLE']!.editable).toBe(false);
  expect(restored.rowAddition!.draft).toEqual(draft);
  expect(restored.rowAddition!.added).toBeUndefined();
});

test('INT-RV01 rejected candidate group retains opaque closure and invalid calculation together through retry/CHECK/save', async () => {
  const { model, store, root, id, draft, add } = setup(false, ({ header, detail }) => {
    header.scripts.push({
      id: 'private-state',
      name: '',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `var identity=${header.id}_TITLE;var privateOnce=(function(){let used=0;return {get:()=>used,put:()=>used++};})();`,
    });
    header.scripts.push({
      id: 'retained-identity',
      name: '',
      event: 'BU',
      phase: 'BR()',
      attributes: {},
      text: `if(typeof identity!=='undefined' && (identity!==${header.id}_TITLE || identity.oldValue!=='元の見出し' || privateOnce.get()!==1))throw Error('candidate state incoherent');`,
    });
    detail.scripts.push({
      id: 'invalid-then-reject',
      name: '',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: `if(!privateOnce.get()){identity.value='';identity.setEnabled(false);privateOnce.put();}if(${detail.id}_SKU.value==='P1')throw Error('later row');`,
    });
  });
  const db = openDatabase(join(root, id, 'data.sqlite3'));
  const table = (name: string) => quoteIdentifier(physicalTable(db, model.document.id, name));
  const raw = () => ({
    header: db.prepare('SELECT * FROM ' + table(model.header.id)).all(),
    detail: db.prepare('SELECT * FROM ' + table(model.detail.id)).all(),
    versions: db
      .prepare('SELECT * FROM xtea_app_versions ORDER BY document,table_id,record_key')
      .all(),
    history: db.prepare('SELECT * FROM xtea_app_history ORDER BY 1').all(),
  });
  try {
    const original = raw();
    const list = await add({ action: 'list', draft });
    await expect(
      add({
        action: 'select',
        offerId: list.offerId,
        selections: list.candidates!.slice(0, 2).map(({ key, revision }) => ({ key, revision })),
      }),
    ).rejects.toThrow('later row');
    const failed = store.applicationAggregate(id, model.edit.id, model.key, 'owner', true);
    expect(failed.header.values[model.header.id + '.TITLE']).toBe('');
    expect(failed.rowAddition!.added).toBeUndefined();
    expect(raw()).toEqual(original);
    // Retry the valid row in the same VM, with the acknowledged current offer.
    const corrected = { ...draft, header: { ...model.key, TITLE: '' } };
    const next = await add({ action: 'list', draft: corrected });
    const accepted = await add({
      action: 'select',
      offerId: next.offerId,
      selections: next.candidates!.slice(0, 1).map(({ key, revision }) => ({ key, revision })),
    });
    expect(accepted.added).toHaveLength(1);
    for (const check of [true, true, false]) {
      const current = store.applicationAggregate(id, model.edit.id, model.key, 'owner', true);
      expect(current.header.values[model.header.id + '.TITLE']).toBe('');
      const input = {
        ...accepted.draft!,
        key: model.key,
        revision: current.revision,
        offerRevision: current.offerRevision,
        definitionRevision: 1,
      };
      expect(() =>
        check
          ? store.writeApplicationAggregate(id, model.edit.id, input, 'owner', true)
          : store.writeApplicationAggregate(id, model.edit.id, input, 'owner'),
      ).toThrow('入力');
      expect(raw()).toEqual(original);
    }
  } finally {
    db.close();
  }
});

for (const cancel of [false, true])
  test(`RV-R21-04 explicit child commit retains session/DB through ${cancel ? 'cancel' : 'exception'} and parent discard`, async () => {
    const { model, store, id, draft, add } = setup(false, ({ child, dictionary }) => {
      child.scripts[0]!.text = `session.setAttribute('Durable','yes'); const op=instance.createTableOperator('Insert','${dictionary.id}');op.setValueOf('STATE','Z');op.setValueOf('DESCRIPTION','committed');op.execute();instance.commit();session.setAttribute('Transient','no'); ${cancel ? "const dialog=session.getOptionDialog();dialog.addOption('continue');dialog.request('committed wait');" : "throw Error('after commit');"}`;
    });
    const call = await add({ action: 'call', button: 0, draft });
    if (cancel) await store.cancelExecution(id, call.child!.id, 'owner');
    else {
      expect(call.child!.status, call.child!.error).toBe('completed');
      expect(call.child!.logs.join('\n')).toContain('after commit');
      expect(call.child!.result).toEqual({
        OWNER: 'A',
        RETURN_TO: model.edit.id,
        RETURN_CODE: '99',
      });
      expect(call.child!.commits).toBe(1);
    }
    await add({ action: 'finish', executionId: call.child!.id });
    expect(store.activeApplication(id, 'owner').session.attributes.Durable).toBe('yes');
    expect(store.activeApplication(id, 'owner').session.attributes.Transient).toBeUndefined();
    store.applicationAggregate(id, model.edit.id, model.key, 'owner');
    expect(store.activeApplication(id, 'owner').session.attributes.Durable).toBe('yes');
    expect(store.applicationList(id, model.dictionary.id + '_CRUD', {}, 'owner').total).toBe(2);
    expect(store.applicationList(id, model.detail.id + '_CRUD', {}, 'owner').total).toBe(0);
  });

test('source XF000 normal 99 is a returned Map, not a child exception, and Session.executeFunction permits caller handling', async () => {
  const { model, store, id, draft, add } = setup(false, ({ child, document, dictionary }) => {
    const normal = structuredClone(child);
    normal.id = child.id + '_NORMAL';
    normal.scripts[0]!.text = `instance.returnMap.put('RETURN_CODE','99');instance.returnMap.put('RETURN_MESSAGE','normal return');`;
    document.functions.push(normal);
    child.scripts[0]!.text = `const result=session.executeFunction('${normal.id}',null); if(result.get('RETURN_CODE')!=='99') throw Error('lost normal map'); const op=instance.createTableOperator('Insert','${dictionary.id}');op.setValueOf('STATE','Z');op.setValueOf('DESCRIPTION','handled');op.execute();instance.commit();instance.returnMap.put('RETURN_CODE','01');`;
  });
  const call = await add({ action: 'call', button: 0, draft });
  expect(call.child!.status, call.child!.error).toBe('completed');
  expect(call.child!.result!.RETURN_CODE).toBe('01');
  await add({ action: 'finish', executionId: call.child!.id });
  expect(store.applicationList(id, model.dictionary.id + '_CRUD', {}, 'owner').total).toBe(2);
});

for (const exception of [false, true])
  test(`source XF000 ${exception ? 'caught child exception' : 'normal99'} returns99 without poisoning a later explicit commit`, async () => {
    const { model, store, id, draft, add } = setup(false, ({ child, document, dictionary }) => {
      const nested = structuredClone(child);
      nested.id = child.id + '_NESTED';
      nested.scripts[0]!.text = exception
        ? `throw Error('child exception');`
        : `instance.returnMap.put('RETURN_CODE','99');`;
      document.functions.push(nested);
      child.scripts[0]!.text = `try { instance.callFunction('${nested.id}'); } catch(e) {} const op=instance.createTableOperator('Insert','${dictionary.id}');op.setValueOf('STATE','Z');op.setValueOf('DESCRIPTION','explicit after call');op.execute();instance.commit();`;
    });
    const call = await add({ action: 'call', button: 0, draft });
    // XF000:349–357,471–497,538–544,579–627: callFunction marks eventual99,
    // but the caught child exception returned a Map and explicit commit still runs.
    expect(call.child!.status, call.child!.error).toBe('completed');
    expect(call.child!.result!.RETURN_CODE).toBe('99');
    if (exception) expect(call.child!.logs.join('\n')).toContain('child exception');
    await add({ action: 'finish', executionId: call.child!.id });
    const saved = store.applicationList(id, model.dictionary.id + '_CRUD', {}, 'owner');
    expect(saved.total).toBe(2);
    expect(saved.records.find((row) => row.key.STATE === 'Z')?.values).toMatchObject({
      [model.dictionary.id + '.DESCRIPTION']: 'explicit after call',
    });
  });

test('candidate BC scripts cannot eagerly persist side effects; final shared save commits them atomically', async () => {
  const { model, store, id, snapshot, draft, add } = setup(false, ({ detail, dictionary }) => {
    detail.scripts.push({
      id: 'side-effect',
      name: '',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: `const op=instance.createTableOperator('Insert','${dictionary.id}'); op.setValueOf('STATE','Z'); op.setValueOf('DESCRIPTION','staged'); op.execute();`,
    });
  });
  const list = await add({ action: 'list', draft });
  const state = await add({
    action: 'select',
    offerId: list.offerId,
    selections: list.candidates!.slice(0, 1).map(({ key, revision }) => ({ key, revision })),
  });
  const row = state.added![0]!;
  store.previewAggregateRow(
    id,
    model.edit.id,
    {
      key: model.key,
      revision: snapshot.revision,
      rowId: row.rowId,
      version: 1,
      values: { ...row.values, LABEL: '編集して保存' },
      header: draft.header,
    },
    'owner',
  );
  expect(store.applicationList(id, model.dictionary.id + '_CRUD', {}, 'owner').total).toBe(1);
  const accepted = store.applicationAggregate(
    id,
    model.edit.id,
    model.key,
    'owner',
    true,
  ).rowAddition!;
  store.writeApplicationAggregate(
    id,
    model.edit.id,
    { ...accepted.draft!, key: model.key, revision: snapshot.revision, definitionRevision: 1 },
    'owner',
  );
  expect(store.applicationList(id, model.dictionary.id + '_CRUD', {}, 'owner').total).toBe(2);
});

for (const alternate of [false, true])
  test(`CALL_TO_ADD ${alternate} accepts server-owned00/10 vector/scalar reply without eager detail write`, async () => {
    const { model, store, id, draft, add } = setup(alternate);
    const called = await add({ action: 'call', button: 0, draft });
    expect(called.child?.status, called.child?.error).toBe('completed');
    const state = await add({ action: 'finish', executionId: called.child!.id });
    expect(state.added).toHaveLength(2);
    expect(state.added!.every((r) => r.values.LABEL === '外部候補')).toBe(true);
    expect(store.applicationList(id, model.detail.id + '_CRUD', {}, 'owner').total).toBe(0);
    await expect(add({ action: 'finish', executionId: called.child!.id })).rejects.toThrow('終了');
  });

test('BC preview uses edited header context and restores its accepted values, not a stale disabled baseline', async () => {
  const { model, store, id, snapshot, base, draft, add } = setup(false, ({ header, detail }) => {
    detail.scripts = [
      {
        id: 'header-context',
        name: '',
        event: 'BC',
        phase: 'BR()',
        attributes: {},
        text: `${detail.id}_COST.value=${header.id}_TITLE.value==='保持した見出し'?'4.25':'9.25'; ${detail.id}_COST.setEditable(false);`,
      },
    ];
  });
  const list = await add({ action: 'list', draft });
  const state = await add({
    action: 'select',
    offerId: list.offerId,
    selections: list.candidates!.slice(0, 1).map(({ key, revision }) => ({ key, revision })),
  });
  const row = state.added![0]!;
  expect(row.values.COST).toBe('4.25');
  const input = {
    ...base,
    rowId: row.rowId,
    version: 1,
    values: { ...row.values, LABEL: '明細の編集' },
    header: { ...draft.header, TITLE: '変更した見出し' },
  };
  const preview = store.previewAggregateRow(id, model.edit.id, input, 'owner');
  expect(preview.values[model.detail.id + '.COST']).toBe('9.25');
  store.previewAggregateRow(id, model.edit.id, { ...input, header: draft.header }, 'owner');
  const restored = store.applicationAggregate(
    id,
    model.edit.id,
    model.key,
    'owner',
    true,
  ).rowAddition!;
  expect(restored.draft!.header.TITLE).toBe('変更した見出し');
  expect(restored.draft!.rows[0]!.values.COST).toBe('9.25');
  expect(restored.draft!.rows[0]!.values.LABEL).toBe('明細の編集');
  expect(store.applicationList(id, model.detail.id + '_CRUD', {}, 'owner').total).toBe(0);
  store.writeApplicationAggregate(
    id,
    model.edit.id,
    { ...base, definitionRevision: snapshot.definitionRevision, ...restored.draft! },
    'owner',
  );
  expect(
    store.applicationList(id, model.detail.id + '_CRUD', {}, 'owner').records[0]!.values[
      model.detail.id + '.COST'
    ],
  ).toBe('9.25');
});

test('completed child replies stay bound to their original draft until consumed', async () => {
  const { model, store, id, snapshot, base, draft, add } = setup();
  const started = await add({ action: 'call', button: 0, draft });
  expect(started.child!.status).toBe('completed');
  await expect(
    add({ action: 'list', draft: { ...draft, header: { ...draft.header, TITLE: 'すり替え' } } }),
  ).rejects.toThrow('未受取');
  expect(() =>
    store.writeApplicationAggregate(
      id,
      model.edit.id,
      { ...base, definitionRevision: snapshot.definitionRevision, ...draft },
      'owner',
    ),
  ).toThrow('返信');
  expect(
    store.applicationAggregate(id, model.edit.id, model.key, 'owner', true).rowAddition!.draft,
  ).toEqual(draft);
  expect((await add({ action: 'finish', executionId: started.child!.id })).added).toHaveLength(2);
});

test('nested child waits restore header/staged rows and retained BC state; step forgery and replay cannot duplicate additions', async () => {
  const { model, store, id, snapshot, draft, add } = setup(
    false,
    ({ child, header, detail, document }) => {
      child.scripts[0]!.text = `if(instance.parmMap.get('OWNER')!=='A') throw Error('header parameters');
      const dialog=session.getOptionDialog(); dialog.addOption('追加する');
      if(dialog.request('外部追加の確認')===0) { instance.returnMap.put('ITEM','X;Y'); instance.returnMap.put('VERSION','1;2'); instance.returnMap.put('LABEL','子から追加'); instance.returnMap.put('RETURN_CODE','00'); } else instance.returnMap.put('RETURN_CODE','01');`;
      // Use a genuine nested common invocation rather than a client-supplied result map.
      const nested = structuredClone(child);
      nested.scripts[0]!.text += `session.setAttribute('ChildHeld','kept');`;
      nested.id = child.id + '_NESTED';
      nested.name = '内側';
      document.functions.push(nested);
      child.scripts[0]!.text = `instance.callFunction('${nested.id}');`;
      header.scripts.push({
        id: 'held',
        name: '',
        event: 'AR',
        phase: 'BR()',
        text: `instance.setVariant('held',17);`,
        attributes: {},
      });
      detail.scripts.push({
        id: 'parent-state',
        name: '',
        event: 'BC',
        phase: 'BR()',
        text: `if(instance.getVariant('held')!==17) throw Error('retained parent VM lost');`,
        attributes: {},
      });
    },
  );
  const list = await add({ action: 'list', draft });
  const selected = await add({
    action: 'select',
    offerId: list.offerId,
    selections: list.candidates!.slice(0, 1).map(({ key, revision }) => ({ key, revision })),
  });
  const called = await add({ action: 'call', button: 0, draft: selected.draft });
  expect(called.child?.status, called.child?.error).toBe('waiting');
  const held = store.applicationAggregate(id, model.edit.id, model.key, 'owner', true);
  expect(held.rowAddition?.draft).toEqual(selected.draft);
  expect(held.rowAddition?.child?.id).toBe(called.child?.id);
  await expect(add({ action: 'finish', executionId: called.child!.id })).rejects.toThrow(
    '入力待ち',
  );
  expect(() => store.executionState(id, called.child!.id, 'intruder')).toThrow('見つかりません');
  expect(() =>
    store.replyExecution(
      id,
      called.child!.id,
      { stepId: crypto.randomUUID(), cancel: false, choice: 0, values: {} },
      'owner',
    ),
  ).toThrow('終了');
  const reply = { stepId: called.child!.pending!.stepId, cancel: false, choice: 0, values: {} };
  const done = await store.replyExecution(id, called.child!.id, reply, 'owner');
  expect(done.status, done.error).toBe('completed');
  expect(await store.replyExecution(id, called.child!.id, reply, 'owner')).toEqual(done);
  const state = await add({ action: 'finish', executionId: done.id });
  expect(state.draft?.rows).toHaveLength(3);
  expect(store.activeApplication(id, 'owner').session.attributes.ChildHeld).toBeUndefined();
  store.writeApplicationAggregate(
    id,
    model.edit.id,
    { ...state.draft!, key: model.key, revision: snapshot.revision, definitionRevision: 1 },
    'owner',
  );
  expect(store.applicationList(id, model.detail.id + '_CRUD', {}, 'owner').total).toBe(3);
  expect(store.activeApplication(id, 'owner').session.attributes.ChildHeld).toBe('kept');
});

for (const scenario of [
  'cancel',
  'failure',
  'missing',
  'malformed',
  'wrong-owner',
  'null-put',
] as const)
  test(`child ${scenario} preserves staged draft`, async () => {
    const { model, store, id, draft, add } = setup(false, ({ child, edit, header }) => {
      if (scenario === 'null-put') {
        header.fields.find((field) => field.id === 'TITLE')!.nullable = true;
        edit.buttons[0]!.action = edit.buttons[0]!.action.replace(
          header.id + '.ACCOUNT',
          header.id + '.TITLE',
        );
      }
      if (scenario === 'cancel')
        child.scripts[0]!.text = `const dialog=session.getOptionDialog(); dialog.addOption('進む'); if(dialog.request('取り消し確認')<0) instance.returnMap.put('RETURN_CODE','01');`;
      if (scenario === 'failure') child.scripts[0]!.text = `throw Error('子の失敗');`;
      if (scenario === 'missing')
        child.scripts[0]!.text = `instance.returnMap.put('RETURN_CODE','00');`;
      if (scenario === 'malformed')
        child.scripts[0]!.text = `instance.returnMap.put('RETURN_CODE','00'); instance.returnMap.put('ITEM','X;Y'); instance.returnMap.put('VERSION','1;2;3'); instance.returnMap.put('LABEL','a');`;
      if (scenario === 'wrong-owner')
        child.scripts[0]!.text += `instance.returnMap.put('RETURN_TO','MENU');`;
    });
    if (scenario === 'null-put') {
      const forged: RecordValues = { ...draft.header, TITLE: null };
      await expect(
        add({ action: 'call', button: 0, draft: { ...draft, header: forged } }),
      ).rejects.toThrow('送信項目が空');
      return;
    }
    const called = await add({ action: 'call', button: 0, draft });
    if (scenario === 'cancel') await store.cancelExecution(id, called.child!.id, 'owner');
    const finish = add({ action: 'finish', executionId: called.child!.id });
    if (['missing', 'malformed', 'wrong-owner'].includes(scenario))
      await expect(finish).rejects.toThrow('行追加');
    else expect((await finish).draft).toEqual(draft);
    expect(
      store.applicationAggregate(id, model.edit.id, model.key, 'owner', true).rowAddition?.draft,
    ).toEqual(draft);
    expect(store.applicationList(id, model.detail.id + '_CRUD', {}, 'owner').total).toBe(0);
  });
