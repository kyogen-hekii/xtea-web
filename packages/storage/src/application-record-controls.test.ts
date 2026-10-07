import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  newFunction,
  newField,
  type ExecutionState,
  type RecordDialog,
  type ExecutionReply,
} from '@xtea/model';
import { recordControlsFixture } from '../../../tests/fixtures/r14-record-controls';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

function record(state: ExecutionState) {
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending!.dialog.kind).toBe('record');
  return state.pending!.dialog as RecordDialog;
}
function setup(
  prefix: string,
  configure?: (model: ReturnType<typeof recordControlsFixture>) => void,
  values: Record<string, string | null> = {},
) {
  const model = recordControlsFixture(prefix);
  configure?.(model);
  // Business data can predate a protected screen (e.g. import or another definition).
  const seed = newFunction(prefix + '_Seed', model.table, 'XF200');
  model.document.functions.push(seed);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-controls-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  for (const [group, code, label] of [
    ['A', '1', 'same'],
    ['A', '2', 'same'],
    ['B', '3', 'other'],
  ])
    store.writeApplicationRecord(id, model.catalogEdit.id, 'create', {
      definitionRevision: 1,
      values: { GROUP: group!, CODE: code!, LABEL: label! },
    });
  store.writeApplicationRecord(id, seed.id, 'create', {
    definitionRevision: 1,
    values: {
      ID: 'A',
      TITLE: 'before',
      EXACT: '999999999999999999.99',
      TIME: '930',
      GROUP: 'A',
      STATE: 'new',
      ...values,
    },
  });
  const start = (parameters = {}) =>
    store.startExecution(
      id,
      model.form.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { ID: 'A', INSTANCE_MODE: 'EDIT', ...parameters },
      },
      'owner',
    );
  const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  return { ...model, store, id, start, reply };
}

test('Web-created tabs, record lists and control states survive tabs, check/input waits, rejection and reload without replay', async () => {
  for (const prefix of ['Controls', 'Different']) {
    const f = setup(prefix),
      source = f.table.id + '.';
    let state = await f.start({ FOCUS_TAB: 1, DISABLED_TAB_LIST: '2' });
    expect(record(state).tab).toBe('calendar');
    expect(record(state).tabs![2]!.enabled).toBe(false);
    expect(record(state).controls[source + 'PHONE']!.editable).toBe(false);
    expect(record(state).values[source + 'TRACE']).toBe('read=1; checks=1');
    expect(() => f.reply(state, { action: 'recordTab', source: 'extra' })).toThrow('タブ');
    expect(() =>
      f.reply(state, {
        action: 'recordTab',
        source: 'controls',
        values: { [source + 'CODE']: 'forged' },
      }),
    ).toThrow('変更できない');
    state = await f.reply(state, {
      action: 'recordTab',
      source: 'controls',
      values: { [source + 'YM']: '202611', [source + 'ZERO']: '0007' },
    });
    expect(record(state).values[source + 'ZERO']).toBe('7'); // TypeOptions.NO_EDIT is not a lock.
    expect(record(state).values[source + 'TRACE']).toBe('read=1; checks=1');
    expect(record(state).recordLists!['Pick.LABEL']!.map((candidate) => candidate.label)).toEqual([
      '',
      'same',
      'same',
    ]);
    expect(() =>
      f.reply(state, { action: 'recordList', source: 'Pick.LABEL', choice: 999 }),
    ).toThrow('候補');
    state = await f.reply(state, { action: 'recordList', source: 'Pick.LABEL', choice: 2 });
    expect(record(state).values[source + 'CODE']).toBe('2');
    expect(record(state).values['Pick.LABEL']).toBe('same');
    expect(record(f.store.executionState(f.id, state.id, 'owner')).tab).toBe('controls');
    state = await f.reply(state, { action: 'recordTab', source: 'calendar' });
    state = await f.reply(state, { action: 'check', values: { [source + 'YM']: '202613' } });
    expect(record(state).message).toContain('YYYYMM');
    expect(record(state).values[source + 'YM']).toBe('202613');
    state = await f.reply(state, { action: 'recordTab', source: 'controls' });
    state = await f.reply(state, { action: 'save' });
    expect(record(state).tab).toBe('calendar');
    expect(record(state).message).toContain('YYYYMM');
    state = await f.reply(state, {
      action: 'check',
      values: {
        [source + 'YM']: '202612',
        [source + 'TIME']: '09:30',
        [source + 'RATE']: '-1,234%',
        [source + 'MS']: '12',
        [source + 'FY']: '9999',
      },
    });
    expect(record(state).messageKind).toBe('success');
    expect(record(state).values[source + 'EXACT']).toBe('999999999999999999.99');
    state = await f.reply(state, { action: 'save', values: { [source + 'TITLE']: 'accepted' } });
    expect(state.status, state.error).toBe('completed');
    const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
    try {
      const saved = db
        .prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.table.id)))
        .get()!;
      expect(saved).toMatchObject({
        YM: '202612',
        ZERO: 7,
        CODE: '2   ',
        TIME: 930,
        RATE: -1234,
        FY: '9999',
      });
    } finally {
      db.close();
    }
  }
});

test('protected native negative values survive check and unrelated updates without relaxing forged-edit protections', async () => {
  const f = setup(
    'Negative',
    (model) => {
      model.table.fields.find((field) => field.id === 'ZERO')!.attributes = {
        TypeOptions: '',
        NoUpdate: 'T',
      };
      model.table.fields.find((field) => field.id === 'EXACT')!.attributes.TypeOptions = '';
      model.form.fields.find((item) => item.source.endsWith('.EXACT'))!.options = 'NO_EDIT';
      model.table.fields.find((field) => field.id === 'TIME')!.attributes.TypeOptions = '';
      model.table.scripts.find(
        (script) => script.event === 'BU' && script.phase === 'BR()',
      )!.text += `${model.table.id}_TIME.setEditable(false);`;
    },
    { ZERO: '-7', EXACT: '-999999999999999999.99', TIME: '-930' },
  );
  const source = f.table.id + '.';
  let state = await f.start();
  for (const id of ['ZERO', 'EXACT', 'TIME'])
    expect(record(state).controls[source + id]!.editable).toBe(false);
  expect(() =>
    f.reply(state, {
      action: 'check',
      values: { [source + 'TITLE']: 'must not apply', [source + 'ZERO']: '-8' },
    }),
  ).toThrow('変更できない');
  expect(record(f.store.executionState(f.id, state.id, 'owner')).values[source + 'TITLE']).toBe(
    'before',
  );
  const unchanged = {
    [source + 'ZERO']: '-7',
    [source + 'EXACT']: '-999999999999999999.99',
    [source + 'TIME']: '-930',
  };
  state = await f.reply(state, {
    action: 'check',
    values: { ...unchanged, [source + 'TITLE']: 'accepted' },
  });
  expect(record(state).messageKind).toBe('success');
  expect(record(state).values).toMatchObject(unchanged);
  state = await f.reply(state, { action: 'save', values: unchanged });
  expect(state.status, state.error).toBe('completed');
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  try {
    expect(
      db.prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.table.id))).get(),
    ).toMatchObject({
      ZERO: -7,
      EXACT: '-999999999999999999.99',
      TIME: -930,
      TITLE: 'accepted',
    });
  } finally {
    db.close();
  }
});

test('minus input constraints apply atomically only to changed editable text controls', async () => {
  const f = setup('MinusInput', undefined, { ZERO: '-7' });
  const source = f.table.id + '.';
  let state = await f.start();
  expect(record(state).controls[source + 'ZERO']!.editable).toBe(true);
  // Retained negative values are legal; the native rule constrains new interactive input.
  state = await f.reply(state, { action: 'check', values: { [source + 'ZERO']: '-7' } });
  expect(record(state).messageKind).toBe('success');
  expect(() =>
    f.reply(state, {
      action: 'recordTab',
      source: 'calendar',
      values: { [source + 'TITLE']: 'must not apply', [source + 'ZERO']: '-8' },
    }),
  ).toThrow('ACCEPT_MINUS');
  expect(record(f.store.executionState(f.id, state.id, 'owner')).values[source + 'TITLE']).toBe(
    'before',
  );
  state = await f.reply(state, { action: 'check', values: { [source + 'RATE']: '-1,234%' } });
  expect(record(state).messageKind).toBe('success');
  expect(record(state).values[source + 'RATE']).toBe('-1234');
  await f.store.cancelExecution(f.id, state.id, 'owner');
});

test('textarea DIAL/ZIPNO values remain lossless through tabs, check, reload and save while text fields convert', async () => {
  for (const type of ['VARCHAR', 'LONG VARCHAR'])
    for (const option of ['DIAL', 'ZIPNO']) {
      const f = setup('Text' + type.replaceAll(' ', '') + option, (model) => {
        const note = model.table.fields.find((field) => field.id === 'NOTE')!;
        note.type = type;
        note.attributes.TypeOptions = option;
      });
      const source = f.table.id + '.';
      const raw = option === 'DIAL' ? '電話 (03) 1234-5678\n次の行' : '〒1234567\n届け先: 東京';
      let state = await f.start();
      state = await f.reply(state, {
        action: 'recordTab',
        source: 'extra',
        values: {
          [source + 'NOTE']: raw,
          [source + 'PHONE']: '(03) 1234-5678',
          [source + 'ZIP']: '1234567',
        },
      });
      expect(record(state).values).toMatchObject({
        [source + 'NOTE']: raw,
        [source + 'PHONE']: '031234-5678',
        [source + 'ZIP']: '123-4567',
      });
      state = await f.reply(state, { action: 'recordTab', source: 'calendar' });
      state = await f.reply(state, { action: 'check' });
      expect(record(state).messageKind).toBe('success');
      expect(record(f.store.executionState(f.id, state.id, 'owner')).values[source + 'NOTE']).toBe(
        raw,
      );
      state = await f.reply(state, { action: 'save' });
      expect(state.status, state.error).toBe('completed');
      const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
      try {
        const saved = db
          .prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.table.id)))
          .get()!;
        expect(saved.NOTE).toBe(raw);
        expect(String(saved.PHONE).trimEnd()).toBe('031234-5678');
        expect(saved.ZIP).toBe('123-4567');
      } finally {
        db.close();
      }
    }
});

test('dynamic panel visibility is retained across tabs/reload and protects hidden values before acceptance', async () => {
  const f = setup('Visibility', (model) => {
    model.table.scripts.find((script) => script.event === 'BU' && script.phase === 'BR()')!.text +=
      `
      if(${model.table.id}_TITLE.value==='hide') ${model.table.id}_UNKNOWN.setVisible(false);
      if(${model.table.id}_TITLE.value==='show') ${model.table.id}_UNKNOWN.setVisible(true);
    `;
  });
  const source = f.table.id + '.';
  let state = await f.start();
  state = await f.reply(state, {
    action: 'check',
    values: { [source + 'TITLE']: 'hide', [source + 'UNKNOWN']: 'retained' },
  });
  expect(record(state).controls[source + 'UNKNOWN']!.visible).toBe(false);
  expect(record(state).values[source + 'UNKNOWN']).toBe('retained');
  expect(() =>
    f.reply(state, { action: 'check', values: { [source + 'UNKNOWN']: 'forged' } }),
  ).toThrow('変更できない');
  state = await f.reply(state, { action: 'recordTab', source: 'extra' });
  expect(
    record(f.store.executionState(f.id, state.id, 'owner')).controls[source + 'UNKNOWN']!.visible,
  ).toBe(false);
  state = await f.reply(state, { action: 'check', values: { [source + 'TITLE']: 'show' } });
  expect(record(state).controls[source + 'UNKNOWN']!.visible).toBe(true);
  expect(record(state).values[source + 'UNKNOWN']).toBe('retained');
  await f.store.cancelExecution(f.id, state.id, 'owner');
});

test('automatic detail-row fields are protected and generation dependency is visible, not silently accepted', async () => {
  const f = setup('DetailNumber', (model) => {
    model.table.attributes.DetailRowNumberAuto = 'T';
    model.table.keys = [{ type: 'PK', fields: ['ID', 'TIME'] }];
  });
  const state = await f.start({ TIME: '930' });
  expect(record(state).controls[f.table.id + '.TIME']!.editable).toBe(false);
  expect(() =>
    f.reply(state, { action: 'check', values: { [f.table.id + '.TIME']: '931' } }),
  ).toThrow('変更できない');
  await f.store.cancelExecution(f.id, state.id, 'owner');
  const add = await f.start({ ID: null, INSTANCE_MODE: 'ADD' });
  expect(record(add).controls[f.table.id + '.TIME']!.warning).toContain('接続待ち');
  await f.store.cancelExecution(f.id, add.id, 'owner');
});

test('CAPTION resolves retained session attributes at field construction without altering the definition', async () => {
  const f = setup('Captions', (model) => {
    const field = model.form.fields.find((item) => item.source.endsWith('.SEARCH'))!;
    field.caption = 'SESSION_ATTRIBUTE:label';
    model.root.scripts[0]!.text =
      "session.setAttribute('label','Resolved label');" + model.root.scripts[0]!.text;
  });
  const state = await f.store.startExecution(
    f.id,
    f.root.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  expect(record(state).captions?.[f.table.id + '.SEARCH']).toBe('Resolved label');
  expect(f.form.fields.find((item) => item.source.endsWith('.SEARCH'))!.caption).toBe(
    'SESSION_ATTRIBUTE:label',
  );
  await f.store.cancelExecution(f.id, state.id, 'owner');
});

test('NoUpdate protects existing values without blocking ADD, while image filenames remain scalar inputs', async () => {
  const f = setup('Protected', (model) => {
    model.table.fields.find((field) => field.id === 'PHONE')!.attributes.NoUpdate = 'T';
    model.table.fields.find((field) => field.id === 'LINK')!.attributes.TypeOptions = 'IMAGE';
    model.table.fields.find((field) => field.id === 'NOTE')!.type = 'VARCHAR FOR BIT DATA';
  });
  let state = await f.start();
  expect(record(state).controls[f.table.id + '.PHONE']!.editable).toBe(false);
  expect(record(state).controls[f.table.id + '.LINK']!.editable).toBe(true); // Filename is still a scalar.
  expect(record(state).controls[f.table.id + '.NOTE']!.editable).toBe(true);
  state = await f.reply(state, { action: 'check', values: { [f.table.id + '.NOTE']: 'YWJj' } });
  expect(record(state).messageKind).toBe('success');
  expect(record(state).values[f.table.id + '.NOTE']).toBe('YWJj');
  expect(() =>
    f.reply(state, { action: 'check', values: { [f.table.id + '.PHONE']: 'changed' } }),
  ).toThrow('変更できない');
  await f.store.cancelExecution(f.id, state.id, 'owner');
  state = await f.start({ ID: null, INSTANCE_MODE: 'ADD' });
  expect(record(state).controls[f.table.id + '.PHONE']!.editable).toBe(true);
  await f.store.cancelExecution(f.id, state.id, 'owner');
});

test('FOR BIT DATA scalar controls reuse Base64 validation, preserve correctable failures and round-trip blobs', async () => {
  const fields = [
    { id: 'FIXED_BIN', type: 'CHAR FOR BIT DATA', size: 2, value: 'AP8=' },
    { id: 'BIN', type: 'VARCHAR FOR BIT DATA', size: 4, value: '/wEC' },
    { id: 'LONG_BIN', type: 'LONG VARCHAR FOR BIT DATA', size: 8, value: 'AAECAwQFBgc=' },
  ];
  const f = setup('Base64', (model) => {
    model.table.scripts = []; // This type-adapter probe reopens the row after saving.
    for (const field of fields) {
      model.table.fields.push({
        ...newField(field.id, field.id),
        type: field.type,
        size: field.size,
      });
      model.form.fields.push({
        source: model.table.id + '.' + field.id,
        caption: '',
        visible: true,
        options: '',
        tab: 'extra',
      });
    }
  });
  const source = f.table.id + '.';
  const values = Object.fromEntries(fields.map((field) => [source + field.id, field.value]));
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  try {
    const rows = () =>
      db.prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.table.id))).all();
    const before = rows();
    let state = await f.store.startExecution(
      f.id,
      f.form.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: { INSTANCE_MODE: 'ADD' } },
      'owner',
    );
    const createValues = { ...values, [source + 'ID']: 'C', [source + 'TITLE']: 'created' };
    for (const field of fields)
      expect(record(state).controls[source + field.id]!.editable).toBe(true);
    for (const [id, invalid] of [
      ['FIXED_BIN', 'AA=='], // Fixed length is measured in decoded bytes, not Base64 characters.
      ['BIN', 'bad base64'],
      ['LONG_BIN', 'AAECAwQFBgcICQ=='],
    ]) {
      state = await f.reply(state, {
        action: 'save',
        values: { ...createValues, [source + id!]: invalid! },
      });
      expect(record(state).messageKind).toBe('error');
      expect(record(state).message).toContain(id);
      expect(record(state).values[source + id!]).toBe(invalid);
      expect(rows()).toEqual(before);
    }
    state = await f.reply(state, { action: 'recordTab', source: 'controls', values: createValues });
    state = await f.reply(state, { action: 'check' });
    expect(record(state).messageKind).toBe('success');
    expect(record(f.store.executionState(f.id, state.id, 'owner')).values).toMatchObject(values);
    expect(rows()).toEqual(before);
    state = await f.reply(state, { action: 'save' });
    expect(state.status, state.error).toBe('completed');
    const saved = rows().find((row) => row.ID === 'C')!;
    for (const field of fields) {
      expect(saved[field.id]).toBeInstanceOf(Uint8Array);
      expect(Buffer.from(saved[field.id] as Uint8Array).toString('base64')).toBe(field.value);
    }
    state = await f.start({ ID: 'C' });
    expect(record(state).values).toMatchObject(values);
    // Nullable variable-length scalars distinguish SQL NULL from an empty byte sequence.
    state = await f.reply(state, {
      action: 'save',
      values: { [source + 'BIN']: null, [source + 'LONG_BIN']: '' },
    });
    expect(state.status, state.error).toBe('completed');
    const updated = rows().find((row) => row.ID === 'C')!;
    expect(updated.BIN).toBeNull();
    expect(updated.LONG_BIN).toHaveLength(0);
  } finally {
    db.close();
  }
});

test('PROMPT_CALL also invokes retained non-list functions and exchanges only their server-owned reply', async () => {
  const f = setup('ScriptPrompt', (model) => {
    const child = newFunction('ReplyFunction', model.catalog, 'XF000');
    child.scripts = [
      {
        id: 'reply',
        name: 'reply',
        event: 'execute',
        phase: '',
        attributes: {},
        text: "instance.returnMap.put('ANSWER','child answer');instance.returnMap.put('RETURN_CODE','00');",
      },
    ];
    model.document.functions.push(child);
    model.form.fields.find((item) => item.source.endsWith('.SEARCH'))!.options =
      'PROMPT_CALL(ReplyFunction),PROMPT_CALL_TO_GET(ANSWER),PROMPT_CALL_TO_GET_TO(' +
      model.table.id +
      '.SEARCH)';
  });
  let state = await f.start();
  state = await f.reply(state, { action: 'recordTab', source: 'extra' });
  state = await f.reply(state, {
    action: 'prompt',
    source: f.table.id + '.SEARCH',
    values: { [f.table.id + '.NOTE']: 'pending' },
  });
  expect(record(state).tab).toBe('extra');
  expect(record(state).values[f.table.id + '.SEARCH']).toBe('child answer');
  expect(record(state).values[f.table.id + '.NOTE']).toBe('pending');
  expect(record(state).values[f.table.id + '.TRACE']).toBe('read=1; checks=1');
  await f.store.cancelExecution(f.id, state.id, 'owner');
});

test('candidate dependency changes cannot silently select a different indexed record; hidden exchange keys stay browser protected', async () => {
  const f = setup('Dependencies'),
    source = f.table.id + '.';
  let state = await f.start();
  state = await f.reply(state, {
    action: 'recordList',
    source: 'Pick.LABEL',
    choice: 1,
    values: { [source + 'GROUP']: 'B' },
  });
  expect(record(state).message).toContain('依存項目');
  expect(record(state).values[source + 'CODE']).toBeNull();
  expect(record(state).recordLists!['Pick.LABEL']!.map((candidate) => candidate.label)).toEqual([
    '',
    'other',
  ]);
  state = await f.reply(state, { action: 'recordList', source: 'Pick.LABEL', choice: 1 });
  expect(record(state).values[source + 'CODE']).toBe('3');
  expect(() => f.reply(state, { action: 'check', values: { [source + 'CODE']: '1' } })).toThrow(
    '変更できない',
  );
  await f.store.cancelExecution(f.id, state.id, 'owner');
});

test('imported main/tab fields retain lexical order, hidden membership and original attributes across edit/save/apply', async () => {
  const xml = `<System Name="Imported"><Table ID="Row" Name="Row"><Field ID="ID" Name="ID" Type="CHAR" Size="10" Nullable="F"/><Field ID="A" Name="A" Type="CHAR" Size="6" TypeOptions="YMONTH"/><Field ID="B" Name="B" Type="CHAR" Size="20"/><Field ID="C" Name="C" Type="CHAR" Size="20"/><Key Type="PK" Fields="ID"/></Table><Function ID="Form" Name="Form" Type="XF200" PrimaryTable="Row"><Field Order="2" DataSource="Row.ID" Future="main"/><Tab Order="2" Caption="Later" Unknown="keep"><TabField Order="2" DataSource="Row.C" FieldOptions="HIDDEN" Future="hidden"/></Tab><Tab Order="10" Caption="First" Unknown="also"><TabField Order="2" DataSource="Row.B" FieldOptions="CAPTION(Visible),WIDTH(240)" Future="child"/><TabField Order="10" DataSource="Row.A"/></Tab></Function></System>`;
  const imported = importLegacyFiles({
    name: 'Imported',
    files: [{ name: 'record.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const definition = applicationFromLegacy(
    imported.bundle,
    Object.fromEntries(imported.sources.map((source) => [source.document.id, source.tree])),
  );
  const doc = definition.documents[0]!,
    fn = doc.functions[0]!;
  expect(fn.tabs!.map((tab) => tab.caption)).toEqual(['First', 'Later']);
  expect(fn.fields.map((field) => field.source)).toEqual(['Row.ID', 'Row.A', 'Row.B', 'Row.C']);
  expect(fn.fields[3]).toMatchObject({
    visible: false,
    attributes: { Future: 'hidden' },
    tab: fn.tabs![1]!.id,
  });
  fn.fields[1]!.tab = fn.tabs![1]!.id;
  fn.tabs![0]!.caption = 'Edited';
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-imported-controls-'))),
    id = store.create({ name: 'Imported' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  const state = await store.startExecution(
    id,
    fn.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: { FOCUS_TAB: 1 } },
    'owner',
  );
  expect(record(state).tab).toBe(fn.tabs![1]!.id);
  expect(record(state).tabs![0]!.caption).toBe('Edited');
  const saved = store.application(id).definition.documents[0]!.functions[0]!;
  expect(saved.fields[2]!.attributes).toMatchObject({
    Future: 'child',
    FieldOptions: 'CAPTION(Visible),WIDTH(240)',
  });
  expect(saved.tabs![0]!.attributes).toMatchObject({ Unknown: 'also' });
  await store.cancelExecution(id, state.id, 'owner');
});
