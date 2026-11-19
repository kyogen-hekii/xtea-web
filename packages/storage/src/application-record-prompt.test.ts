import { test, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newField,
  newFunction,
  newTable,
  type ExecutionState,
  type ExecutionReply,
  type RecordDialog,
} from '@xtea/model';
import { promptFixture } from '../../../tests/fixtures/prompt';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { RecordInvocation } from './application-runtime';
import { bindSession, newRuntimeSession } from './application-session';

function setup(
  prefix: string,
  keys = false,
  nullTitle = false,
  ruleNull = false,
  multiple = false,
  route?: 'MENU' | 'ancestor' | 'self',
) {
  const definition = promptFixture(prefix),
    document = definition.documents[0]!;
  const table = document.tables[1]!,
    project = document.tables[0]!;
  if (nullTitle) project.fields.find((field) => field.id === 'TITLE')!.nullable = true;
  if (multiple) {
    const lookup = document.functions.find((fn) => fn.id === prefix + '_SELECT')!;
    lookup.buttons = [
      { caption: '選択行を返す', action: 'RETURN_ROWS' },
      { caption: '空値を返す', action: 'NULL' },
    ];
    lookup.attributes.ParmType = 'KEYS';
    const form = document.functions.find((fn) => fn.id === prefix + '_TASK_EDIT')!;
    form.fields.find((field) => field.source === table.id + '.OWNER')!.options =
      `PROMPT_CALL(${lookup.id}),PROMPT_CALL_TO_PUT(${table.id}.YEAR),PROMPT_CALL_TO_PUT_TO(${project.id}.TENANT),PROMPT_CALL_TO_GET(${project.id}.TITLE),PROMPT_CALL_TO_GET_TO(${table.id}.LABEL)`;
  }
  table.fields.push({ ...newField('TRACE', '検査回数'), virtual: true });
  const form = document.functions.find((fn) => fn.id === prefix + '_TASK_EDIT')!;
  const source = table.id + '.';
  const audit = newTable(prefix + '_Audit', '候補読取の記録');
  audit.fields = [
    { ...newField('ID', '番号'), type: 'INTEGER', nullable: false },
    newField('LABEL', '候補'),
  ];
  audit.keys = [{ type: 'PK', fields: ['ID'] }];
  document.tables.push(audit);
  project.scripts.push({
    id: 'read-side-effect',
    name: 'read-side-effect',
    event: 'AR',
    phase: 'BR()',
    attributes: {},
    text: `
    var count=instance.createTableOperator('Count','${audit.id}').execute();
    var log=instance.createTableOperator('Insert','${audit.id}');log.addValue('ID',count+1);log.addValue('LABEL',${project.id}_TITLE.value);log.execute();
  `,
  });
  form.fields.push({ source: source + 'TRACE', caption: '検査回数', visible: true, options: '' });
  form.fields.find((f) => f.source === source + 'LABEL')!.options = multiple
    ? ''
    : form.fields.find((f) => f.source === source + 'OWNER')!.options;
  if (!keys)
    form.fields.find((f) => f.source === 'project.TITLE')!.options = form.fields.find(
      (f) => f.source === source + 'OWNER',
    )!.options;
  if (keys) {
    document.functions.find((fn) => fn.id === prefix + '_SELECT')!.attributes.ParmType = 'KEYS';
    form.fields.find((f) => f.source === source + 'OWNER')!.options =
      `PROMPT_CALL(${prefix}_SELECT),PROMPT_CALL_TO_PUT(${source}YEAR),PROMPT_CALL_TO_PUT_TO(${project.id}.TENANT),PROMPT_CALL_TO_GET(${project.id}.TENANT;CODE),PROMPT_CALL_TO_GET_TO(${source}YEAR;${source}OWNER)`;
    form.fields.find((f) => f.source === source + 'LABEL')!.options = '';
  }
  table.scripts.push({
    id: 'lifetime',
    name: 'lifetime',
    event: 'BC;BU',
    phase: 'BR()',
    attributes: {},
    text: `
   var same=instance.getVariant('same'); if(same && same!==${table.id}_LABEL) throw new Error('field replaced');
   instance.setVariant('same',${table.id}_LABEL);
   var count=(instance.getVariant('count')||0)+1;instance.setVariant('count',count);${table.id}_TRACE.value=String(count);
 `,
  });
  if (ruleNull)
    document.functions
      .find((fn) => fn.id === prefix + '_SELECT')!
      .scripts.push({
        id: 'explicit-null',
        name: 'explicit-null',
        event: 'AR',
        phase: 'BR()',
        attributes: {},
        text: `${project.id}_TITLE.value=null;`,
      });
  const root = newFunction(prefix + '_START', project, 'XF000');
  root.scripts = [
    {
      id: 'call',
      name: 'call',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
   instance.setVariant('parent',{alive:true});
   var op=instance.createTableOperator('Insert','${project.id}');op.addValue('TENANT','2026');op.addValue('CODE','C');op.addValue('TITLE','C計画');op.execute();
   instance.parmMap.put('YEAR','2026');instance.callFunction('${form.id}');
   if(!instance.getVariant('parent').alive) throw new Error('parent lost');
   if(instance.returnMap.get('RETURN_CODE')==='11') instance.rollback();
 `,
    },
  ];
  document.functions.push(root);
  if (route) {
    const lookup = document.functions.find((fn) => fn.id === prefix + '_SELECT')!;
    const child = newFunction(prefix + '_DETAIL', project, 'XF000');
    child.scripts = [
      {
        id: 'route',
        name: 'route',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `instance.returnMap.put('RETURN_TO',${JSON.stringify(route === 'ancestor' ? root.id : route === 'self' ? form.id : 'MENU')});`,
      },
    ];
    lookup.attributes.DetailFunction = child.id;
    document.functions.push(child);
  }
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-record-prompt-'))),
    id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  for (const code of ['A', 'B'])
    store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: {
        TENANT: '2026',
        CODE: code,
        TITLE: nullTitle && code === 'B' ? null : code + '計画',
      },
    });
  const start = (fn = root.id, parameters: Record<string, unknown> = {}) =>
    store.startExecution(
      id,
      fn,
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
  const query = (state: ExecutionState, search = '') =>
    store.queryExecution(id, state.id, state.pending!.stepId, { search }, 'owner');
  const raw = (tableId: string) => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return db.prepare('SELECT * FROM ' + quote(physicalTable(db, document.id, tableId))).all();
    } finally {
      db.close();
    }
  };
  return { store, id, table, project, form, audit, source, start, reply, query, raw };
}
function record(state: ExecutionState) {
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending!.dialog.kind).toBe('record');
  return state.pending!.dialog as RecordDialog;
}

test('record PROMPT_CALL closes RETURN_ROWS to the caller without exchanging code-10 columns; NULL preserves the draft', async () => {
  const f = setup('PromptRows', false, false, false, true);
  const source = f.source;
  let state = await f.start();
  state = await f.reply(state, {
    action: 'prompt',
    source: source + 'OWNER',
    values: { [source + 'SEQ']: '1', [source + 'LABEL']: 'draft' },
  });
  const page = f.query(state);
  const selections = [page.records[1]!, page.records[0]!].map(({ key, revision }) => ({
    key,
    revision,
  }));
  const old = state;
  expect(() =>
    f.reply(old, { action: 'returnRows', selections: [...selections, selections[0]!] }),
  ).toThrow();
  state = await f.reply(state, { action: 'returnRows', selections });
  expect(record(state).values[source + 'LABEL']).toBe('draft');
  expect(record(state).values[source + 'SEQ']).toBe('1');
  expect(f.raw(f.project.id)).toHaveLength(3); // child close committed the parent's preceding insert
  state = await f.reply(state, { action: 'prompt', source: source + 'OWNER' });
  state = await f.reply(state, { action: 'returnNull' });
  // KEYS NULL changes only key entries; the mapped TITLE is not in the NULL map.
  expect(record(state).values[source + 'LABEL']).toBe('draft');
  expect(record(state).values[source + 'SEQ']).toBe('1');
});

test.each(['self', 'ancestor', 'MENU'] as const)(
  'a nested detail prompt routes RETURN_TO %s through the record caller',
  async (route) => {
    const f = setup('RoutePrompt' + route, false, false, false, false, route);
    let state = await f.start();
    state = await f.reply(state, {
      action: 'prompt',
      source: f.source + 'OWNER',
      values: { [f.source + 'SEQ']: '1', [f.source + 'LABEL']: 'draft' },
    });
    const page = f.query(state);
    state = await f.reply(state, {
      selection: { key: page.records[0]!.key, revision: page.records[0]!.revision },
    });
    if (route === 'self') {
      expect(record(state).values[f.source + 'LABEL']).toBe('A計画');
      state = await f.reply(state, { cancel: true });
    } else {
      expect(state.status, state.error).toBe('completed');
      expect(state.result?.RETURN_TO).toBe(route === 'MENU' ? 'MENU' : undefined);
    }
    expect(f.raw(f.project.id)).toHaveLength(3);
  },
);

test('XF200 prompt route closes with its own map and mode code, not the child destination', async () => {
  const f = setup('ParentRoute', false, false, false, false, 'ancestor');
  f.store.writeApplicationRecord(f.id, f.form.id, 'create', {
    definitionRevision: 1,
    values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'retained' },
  });
  let state = await f.start(f.form.id, {
    YEAR: '2026',
    OWNER: 'A',
    SEQ: '1',
    INSTANCE_MODE: 'EDIT',
    RETURN_TO: 'incoming',
  });
  state = await f.reply(state, { action: 'prompt', source: f.source + 'LABEL' });
  const row = f.query(state).records[0]!;
  state = await f.reply(state, { selection: { key: row.key, revision: row.revision } });
  expect(state.status, state.error).toBe('completed');
  expect(state.result).toMatchObject({ RETURN_TO: 'incoming', RETURN_CODE: '21' });
  expect(state.result?.RETURN_TO).not.toBe('ParentRoute_START');
  expect(f.raw(f.table.id)[0]!.LABEL).toBe('retained');
});

test('XF200 closeFunction preserves DISPLAY 00 and non-00 codes, upgrades only 00 for EDIT/ADD', async () => {
  const f = setup('PromptCloseCodes');
  f.store.writeApplicationRecord(f.id, f.form.id, 'create', {
    definitionRevision: 1,
    values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'existing' },
  });
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  try {
    const document = promptFixture('PromptCloseCodes').documents[0]!;
    bindSession(db, newRuntimeSession(db, document, 1), document);
    for (const [parameters, initial] of [
      [{ YEAR: '2026', OWNER: 'A', SEQ: '1' }, '00'],
      [{ YEAR: '2026', OWNER: 'A', SEQ: '1', INSTANCE_MODE: 'EDIT' }, '21'],
      [{ YEAR: '2026' }, '11'],
    ] as const) {
      const frame = new RecordInvocation(db, f.form.id, { ...parameters, RETURN_TO: 'incoming' });
      try {
        await frame.rules.enableAsync(async () => null);
        await frame.open();
        expect(frame.rules.returnMap().RETURN_CODE).toBe(initial);
        expect(frame.promptReturnTo('other-function')).toBe(true);
        expect(frame.closed()).toMatchObject({ RETURN_CODE: initial, RETURN_TO: 'incoming' });
        frame.rules.mergeReturnMap({ RETURN_CODE: '10' });
        expect(frame.closed().RETURN_CODE).toBe('10');
        frame.rules.mergeReturnMap({ RETURN_CODE: '00' });
        expect(frame.closed().RETURN_CODE).toBe(initial);
        expect(frame.promptReturnTo(f.form.id)).toBe(false);
        expect(frame.closed().RETURN_TO).toBeUndefined();
        expect(frame.promptReturnTo('MENU')).toBe(true);
        expect(frame.closed().RETURN_TO).toBe('MENU');
        frame.rules.run(
          [
            {
              id: 'sql-before-close',
              name: '',
              event: 'execute',
              phase: '',
              attributes: {},
              text: `
            const ev=instance.createTableEvaluator('${f.table.id}'), map=instance.returnMap;
            ev.addKeyValue('COST >','0.1');
            const sql=ev.getSQLToSelect();
            instance.setVariant('CLOSE_SQL',sql);
            map.put('KEEP_SQL',sql);
            map.put('REPLACED_SQL',String(sql));
            map.put('DELETED_SQL',sql); map.remove('DELETED_SQL');
          `,
            },
          ],
          'replay setup',
        );
        expect((await frame.afterCall({ RETURN_TO: 'MENU', RETURN_CODE: '01' })).close).toBe(true);
        frame.rules.run(
          [
            {
              id: 'sql-after-close',
              name: '',
              event: 'execute',
              phase: '',
              attributes: {},
              text: `
            const sql=instance.getVariant('CLOSE_SQL'), map=instance.returnMap;
            if(map.get('KEEP_SQL')!==sql || map.get('REPLACED_SQL')!==String(sql) || map.containsKey('DELETED_SQL'))
              throw Error('Routed close replaced an unowned slot');
            instance.createTableOperator(map.get('KEEP_SQL')).execute();
          `,
            },
          ],
          'replay check',
        );
      } finally {
        frame.close();
      }
    }
  } finally {
    db.close();
  }
});

test('a record prompt shares the parent transaction, keeps draft and VM through close/reload, and accepts only offered rows', async () => {
  for (const prefix of ['Link', 'Other']) {
    const f = setup(prefix),
      s = f.source;
    let state = await f.start();
    expect(record(state).values[s + 'TRACE']).toBe('1');
    expect(f.raw(f.project.id)).toHaveLength(2);
    state = await f.reply(state, {
      action: 'prompt',
      source: s + 'OWNER',
      values: { [s + 'SEQ']: '1', [s + 'LABEL']: 'unsaved', [s + 'COST']: '999999999999999999.99' },
    });
    expect(state.pending!.dialog.kind).toBe('selection');
    const candidates = f.query(state);
    expect(candidates.total).toBe(3);
    expect(() =>
      f.store.queryExecution(f.id, state.id, state.pending!.stepId, {}, 'stranger'),
    ).toThrow('見つかりません');
    expect(() =>
      f.reply(state, {
        selection: { key: { TENANT: '2026', CODE: 'forged' }, revision: 'forged' },
      }),
    ).toThrow('候補を再検索');
    const cancelled = await f.reply(state, { cancel: true });
    expect(record(cancelled).values).toMatchObject({
      [s + 'LABEL']: 'unsaved',
      [s + 'TRACE']: '1',
      [s + 'COST']: '999999999999999999.99',
    });
    expect(record(cancelled).controls['project.TITLE']).toMatchObject({
      editable: false,
      selectable: true,
    });
    state = await f.reply(cancelled, { action: 'prompt', source: 'project.TITLE' });
    expect(f.store.activeApplication(f.id, 'owner').execution).toEqual(state);
    const previous = f.query(state, 'A計画').records[0]!;
    const current = f.query(state, 'C計画').records[0]!;
    expect(() =>
      f.reply(state, { selection: { key: previous.key, revision: previous.revision } }),
    ).toThrow('候補を再検索');
    state = await f.reply(state, {
      selection: { key: current.key, revision: current.revision },
      values: { [s + 'LABEL']: 'forged browser return' },
    });
    expect(record(state).values).toMatchObject({
      [s + 'OWNER']: 'C',
      [s + 'LABEL']: 'C計画',
      'project.TITLE': 'C計画',
      [s + 'TRACE']: '1',
    });
    state = await f.reply(state, { action: 'check' });
    expect(record(state).values[s + 'TRACE']).toBe('2');
    expect(f.raw(f.table.id)).toHaveLength(0);
    state = await f.reply(state, { action: 'save' });
    expect(state.status, state.error).toBe('completed');
    expect(state.commits).toBe(3);
    expect(f.raw(f.project.id)).toHaveLength(3);
    expect(f.raw(f.audit.id).map((row) => row.LABEL)).toEqual([
      'A計画',
      'B計画',
      'C計画',
      'A計画',
      'C計画',
    ]);
    expect(f.raw(f.table.id)[0]!.COST).toBe('999999999999999999.99');
  }
});

test('KEYS echoes parameters; physical NULL columns clear mapped text and selection commits survive parent cancellation', async () => {
  const original = JSON.parse(
    readFileSync(
      new URL('../../../docs/inventory/driver-record-reference.json', import.meta.url),
      'utf8',
    ),
  );
  // Payload sanity only: this fixture's KEYS/physical-NULL inputs differ from
  // the injected reply-map probe. Actual same-input field/oldValue comparison
  // is application-o09-prompt-call.test.ts; do not count this block as parity.
  expect(original.binary.xf200Prompts).toEqual(original.pinned.xf200Prompts);
  expect(
    original.binary.xf200Prompts.map((item: { case: string; value: string; oldValue: string }) => [
      item.case,
      item.value,
      item.oldValue,
    ]),
  ).toEqual([
    ['selected', 'selected value', 'unsaved value'],
    ['cancel', 'unsaved value', 'unsaved value'],
    ['null', 'unsaved value', 'unsaved value'],
    ['return-to', 'selected value', 'unsaved value'],
  ]);
  const f = setup('KeyReply', true),
    s = f.source;
  let state = await f.start();
  state = await f.reply(state, {
    action: 'prompt',
    source: s + 'OWNER',
    values: { [s + 'LABEL']: 'unsaved value' },
  });
  const row = f.query(state, 'B計画').records[0]!;
  state = await f.reply(state, { selection: { key: row.key, revision: row.revision } });
  expect(record(state).values).toMatchObject({
    [s + 'YEAR']: '2026',
    [s + 'OWNER']: 'B',
    [s + 'LABEL']: 'unsaved value',
  });
  await f.reply(state, { cancel: true });
  expect(f.raw(f.audit.id).map((row) => row.LABEL)).toEqual(['B計画']);
  expect(f.raw(f.project.id)).toHaveLength(3);
  const nullable = setup('NullReply', false, true);
  state = await nullable.start();
  state = await nullable.reply(state, {
    action: 'prompt',
    source: nullable.source + 'OWNER',
    values: { [nullable.source + 'LABEL']: 'unsaved value' },
  });
  const candidate = nullable.query(state).records.find((row) => row.key.CODE === 'B')!;
  state = await nullable.reply(state, {
    selection: { key: candidate.key, revision: candidate.revision },
  });
  // A physical VARCHAR NULL becomes an empty XF100 column; injected map null above skips assignment.
  expect(record(state).values[nullable.source + 'LABEL']).toBe('');
  await nullable.reply(state, { cancel: true });
  expect(nullable.raw(nullable.audit.id).map((row) => row.LABEL)).toEqual(['A計画', '', 'C計画']);
});

test('reference selection is server-owned, cancellation discards parent writes and protected prompt keys never partially apply', async () => {
  const f = setup('Protection'),
    s = f.source;
  let state = await f.start();
  state = await f.reply(state, {
    action: 'reference',
    source: s + 'OWNER',
    values: { [s + 'LABEL']: 'retained' },
  });
  const row = f.query(state, 'B計画').records[0]!;
  state = await f.reply(state, { selection: { key: row.key, revision: row.revision } });
  expect(record(state).values).toMatchObject({
    [s + 'OWNER']: 'B',
    'project.TITLE': 'B計画',
    [s + 'LABEL']: 'retained',
    [s + 'TRACE']: '1',
  });
  state = await f.reply(state, { cancel: true });
  expect(state.status, state.error).toBe('completed');
  expect(state.result!.RETURN_CODE).toBe('11');
  expect(f.raw(f.project.id)).toHaveLength(2);
  expect(f.raw(f.table.id)).toHaveLength(0);
  f.store.writeApplicationRecord(f.id, f.form.id, 'create', {
    definitionRevision: 1,
    values: { YEAR: '2026', OWNER: 'A', SEQ: '2', LABEL: 'original' },
  });
  state = await f.start(f.form.id, { YEAR: '2026', OWNER: 'A', SEQ: '2', INSTANCE_MODE: 'EDIT' });
  expect(() => f.reply(state, { action: 'prompt', source: s + 'OWNER' })).toThrow(
    '候補を選択できません',
  );
  state = await f.reply(state, {
    action: 'prompt',
    source: s + 'LABEL',
    values: { [s + 'LABEL']: 'pending' },
  });
  const wrong = f.query(state, 'B計画').records[0]!;
  state = await f.reply(state, { selection: { key: wrong.key, revision: wrong.revision } });
  expect(record(state).message).toContain('変更できないキー項目');
  expect(record(state).values).toMatchObject({
    [s + 'OWNER']: 'A',
    [s + 'LABEL']: 'pending',
    'project.TITLE': 'A計画',
    [s + 'TRACE']: '1',
  });
  await f.reply(state, { cancel: true });
  expect(f.raw(f.table.id)[0]!.LABEL).toBe('original');
});

test('an explicit rule NULL in the child return map skips assignment to the retained parent field', async () => {
  const f = setup('RuleNullReply', false, true, true);
  let state = await f.start();
  state = await f.reply(state, {
    action: 'prompt',
    source: f.source + 'OWNER',
    values: { [f.source + 'LABEL']: 'unsaved value' },
  });
  const row = f.query(state).records.find((row) => row.key.CODE === 'B')!;
  state = await f.reply(state, { selection: { key: row.key, revision: row.revision } });
  expect(record(state).values).toMatchObject({
    [f.source + 'OWNER']: 'B',
    [f.source + 'LABEL']: 'unsaved value',
    [f.source + 'TRACE']: '1',
  });
  expect(state.commits).toBe(1);
  await f.reply(state, { cancel: true });
  expect(f.raw(f.project.id)).toHaveLength(3);
  expect(f.raw(f.table.id)).toHaveLength(0);
});
