import { expect, test, vi } from 'vitest';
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
import {
  recordControlsFixture,
  addRecordControlPromptOwner,
} from '../../../tests/fixtures/r14-record-controls';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { recordControlReviewFixture } from '../../../tests/fixtures/r14-control-review';
import {
  recordImagesFixture,
  addImageReportPrompt,
} from '../../../tests/fixtures/r14-record-images';
import { assetImageFixture } from '../../../tests/fixtures/project-assets';
import {
  recordReportControlsFixture,
  recordReportControlSeeds,
} from '../../../tests/fixtures/r14-record-report';
import { systemVariantsFixture } from '../../../tests/fixtures/system-variants';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { RecordInvocation } from './application-runtime';
import { bindSession, newRuntimeSession } from './application-session';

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
  const start = (parameters = {}, implicitAdd = false) =>
    store.startExecution(
      id,
      model.form.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: implicitAdd ? parameters : { ID: 'A', INSTANCE_MODE: 'EDIT', ...parameters },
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

test('IMAGE scalar identity/oldValue, protections and drafts survive tabs, prompt cancel, retry and reload without binary transfer', async () => {
  for (const prefix of ['ImageControls', 'RenamedImageControls']) {
    const f = recordImagesFixture(prefix);
    const seed = newFunction(prefix + '_Seed', f.table, 'XF200');
    f.document.functions.push(seed);
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-image-')));
    const id = store.create({ name: prefix }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    store.putAsset(id, 0, {
      path: 'images/first.png',
      name: 'first.png',
      kind: 'image',
      mime: 'image/png',
      metadata: {},
      base64: assetImageFixture.toString('base64'),
    });
    store.writeApplicationRecord(id, seed.id, 'create', {
      definitionRevision: 1,
      values: {
        ID: 'A',
        TITLE: 'before',
        PHOTO: 'first.png',
        FIXEDPHOTO: 'first.png',
        RULEPHOTO: 'first.png',
        DISABLEDPHOTO: 'first.png',
        HIDDENPHOTO: 'first.png',
      },
    });
    const s = f.table.id + '.';
    const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
      store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
        'owner',
      );
    let state = await store.startExecution(
      id,
      f.form.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { ID: 'A', INSTANCE_MODE: 'EDIT' },
      },
      'owner',
    );
    expect(
      store.resolveProjectAsset(
        id,
        String(record(state).values[s + 'PHOTO']),
        f.document.attributes.ImageFileFolder,
      ),
    ).toMatchObject({ status: 'resolved', path: 'images/first.png' });
    for (const name of ['FIXEDPHOTO', 'RULEPHOTO', 'DISABLEDPHOTO', 'HIDDENPHOTO']) {
      expect(() =>
        reply(state, {
          action: 'check',
          values: { [s + 'PHOTO']: 'must not apply.png', [s + name]: 'forged.png' },
        }),
      ).toThrow('変更できない');
      expect(record(store.executionState(id, state.id, 'owner')).values[s + 'PHOTO']).toBe(
        'first.png',
      );
    }
    state = await reply(state, {
      action: 'recordTab',
      source: 'extra',
      values: { [s + 'PHOTO']: 'missing.png', [s + 'TITLE']: 'draft' },
    });
    state = await reply(state, { action: 'prompt', source: s + 'SEARCH' });
    state = await reply(state, { cancel: true });
    expect(record(state)).toMatchObject({
      tab: 'extra',
      values: { [s + 'PHOTO']: 'missing.png', [s + 'TITLE']: 'draft' },
    });
    state = await reply(state, { action: 'save', values: { [s + 'TITLE']: 'reject' } });
    expect(record(state).controls[s + 'TITLE']!.error).toContain('登録できません');
    state = store.executionState(id, state.id, 'owner');
    expect(record(state).values[s + 'PHOTO']).toBe('missing.png');
    state = await reply(state, {
      action: 'check',
      values: { [s + 'TITLE']: 'accepted', [s + 'PHOTO']: null },
    });
    expect(record(state).values[s + 'PHOTO']).toBeNull();
    state = await reply(state, { action: 'check', values: { [s + 'PHOTO']: '' } });
    expect(record(state).values[s + 'PHOTO']).toBe('');
    state = await reply(state, {
      action: 'recordTab',
      source: 'controls',
      values: { [s + 'PHOTO']: 'first.png' },
    });
    state = await reply(state, { action: 'save' });
    expect(state.status, state.error).toBe('completed');
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      const saved = db
        .prepare('SELECT PHOTO FROM ' + quote(physicalTable(db, f.document.id, f.table.id)))
        .get()!;
      expect(String(saved.PHOTO).trimEnd()).toBe('first.png');
    } finally {
      db.close();
    }
    expect(store.projectAsset(id, 'images/first.png').base64).toBe(
      assetImageFixture.toString('base64'),
    );
  }
});

test('XF290 common prompt return preserves IMAGE identity/oldValue and selected tab/draft across retained input wait and reload', async () => {
  const f = recordImagesFixture('ReportImageControls');
  const report = addImageReportPrompt(f);
  const seed = newFunction('SeedImages', f.table, 'XF200');
  f.document.functions.push(seed);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-report-image-')));
  const id = store.create({ name: 'Report image controls' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(id, seed.id, 'create', {
    definitionRevision: 1,
    values: { ID: 'A', TITLE: 'before', PHOTO: 'first.png', SEARCH: 'one' },
  });
  store.writeApplicationRecord(id, report.seed.id, 'create', {
    definitionRevision: 1,
    values: { KEY: 'one' },
  });
  const s = f.table.id + '.';
  const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  let state = await store.startExecution(
    id,
    f.form.id,
    {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: { ID: 'A', INSTANCE_MODE: 'EDIT' },
    },
    'owner',
  );
  state = await reply(state, {
    action: 'recordTab',
    source: 'extra',
    values: { [s + 'PHOTO']: 'draft.png', [s + 'NOTE']: 'retained note' },
  });
  state = await reply(state, { action: 'prompt', source: s + 'SEARCH' });
  expect(state.pending!.dialog.kind).toBe('option');
  state = store.executionState(id, state.id, 'owner');
  state = await reply(state, { choice: 0 });
  expect(record(state)).toMatchObject({
    tab: 'extra',
    values: { [s + 'PHOTO']: 'second.png', [s + 'NOTE']: 'retained note' },
  });
  state = await reply(state, { action: 'save', values: { [s + 'TITLE']: 'reject' } });
  expect(record(state).values[s + 'PHOTO']).toBe('second.png');
  state = store.executionState(id, state.id, 'owner');
  state = await reply(state, { action: 'check', values: { [s + 'TITLE']: 'accepted' } });
  expect(record(state).values[s + 'PHOTO']).toBe('second.png');
  state = await reply(state, { action: 'save' });
  expect(state.status, state.error).toBe('completed');
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  try {
    const saved = db
      .prepare('SELECT PHOTO FROM ' + quote(physicalTable(db, f.document.id, f.table.id)))
      .get()!;
    expect(String(saved.PHOTO).trimEnd()).toBe('second.png');
  } finally {
    db.close();
  }
});

function reviewSetup(
  prefix: string,
  configure?: (f: ReturnType<typeof recordControlReviewFixture>) => void,
  codes = ['A', 'B'],
) {
  const f = recordControlReviewFixture(prefix);
  configure?.(f);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-r14-review-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  for (const [code, label, order] of [
    [codes[0], '受付', '1'],
    [codes[1], '完了', '2'],
  ])
    store.writeApplicationRecord(id, f.codeEdit.id, 'create', {
      definitionRevision: 1,
      values: { IDUSERKUBUN: 'STATUS', KBUSERKUBUN: code!, TXUSERKUBUN: label!, SQLIST: order! },
    });
  store.writeApplicationRecord(id, f.seed.id, 'create', {
    definitionRevision: 1,
    values: f.seedValues,
  });
  const start = (parameters: Record<string, string> = { ID: 'A', INSTANCE_MODE: 'EDIT' }) =>
    store.startExecution(
      id,
      f.form.id,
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
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  const rows = () =>
    db
      .prepare(
        'SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.table.id)) + ' ORDER BY ID',
      )
      .all();
  return { ...f, store, id, start, reply, db, rows, s: f.table.id + '.' };
}

test('RV-04 NoUpdate prompt/list exceptions are editable while ordinary fields, keys and rule locks stay protected', async () => {
  const f = reviewSetup('NoUpdatePrompt');
  try {
    let state = await f.start();
    for (const id of ['CALL', 'LIST'])
      expect(record(state).controls[f.s + id]).toMatchObject({ editable: true, selectable: true });
    for (const id of ['ID', 'PLAIN', 'RULELOCK'])
      expect(record(state).controls[f.s + id]!.editable).toBe(false);
    expect(record(state).controls[f.s + 'DISABLED']!.enabled).toBe(false);
    expect(() =>
      f.reply(state, {
        action: 'check',
        values: { [f.s + 'CALL']: 'must not apply', [f.s + 'PLAIN']: 'forged' },
      }),
    ).toThrow('変更できない');
    expect(record(f.store.executionState(f.id, state.id, 'owner')).values[f.s + 'CALL']).toBe(
      'before',
    );
    state = await f.reply(state, {
      action: 'recordTab',
      source: 'helper',
      values: { [f.s + 'CALL']: 'typed', [f.s + 'LIST']: 'two' },
    });
    state = await f.reply(state, { action: 'prompt', source: f.s + 'CALL' });
    expect(state.pending!.dialog.kind).toBe('input');
    state = await f.reply(state, { values: { '0': 'trusted' } });
    expect(record(state).tab).toBe('helper');
    expect(record(state).values[f.s + 'CALL']).toBe('trusted');
    state = await f.reply(state, { action: 'save' });
    expect(state.status, state.error).toBe('completed');
    expect(f.rows()[0]).toMatchObject({
      CALL: 'trusted'.padEnd(40),
      LIST: 'two'.padEnd(40),
      PLAIN: 'protected'.padEnd(40),
    });
  } finally {
    f.db.close();
  }
});

test('RV-05 virtual inputs retain identity/oldValue and feed BC/BU without becoming physical columns', async () => {
  const f = reviewSetup('VirtualInput');
  try {
    let state = await f.start();
    expect(record(state).controls[f.s + 'VINPUT']!.editable).toBe(true);
    expect(record(state).controls[f.s + 'VLOCK']!.editable).toBe(false);
    state = await f.reply(state, {
      action: 'recordTab',
      source: 'helper',
      values: { [f.s + 'VINPUT']: 'draft helper' },
    });
    state = await f.reply(state, { action: 'prompt', source: f.s + 'CALL' });
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
    state = await f.reply(state, { cancel: true });
    expect(record(state).values[f.s + 'VINPUT']).toBe('draft helper');
    expect(() =>
      f.reply(state, { action: 'check', values: { [f.s + 'VLOCK']: 'forged' } }),
    ).toThrow('変更できない');
    state = await f.reply(state, { action: 'check' });
    expect(record(state).values[f.s + 'CALC']).toBe('calc:draft helper');
    state = await f.reply(state, { action: 'save', values: { [f.s + 'VINPUT']: 'reject' } });
    expect(record(state).message).toContain('入力補助を修正');
    expect(record(f.store.executionState(f.id, state.id, 'owner')).values[f.s + 'VINPUT']).toBe(
      'reject',
    );
    state = await f.reply(state, {
      action: 'save',
      values: { [f.s + 'VINPUT']: 'accepted helper' },
    });
    expect(state.status, state.error).toBe('completed');
    expect(f.rows()[0]).toMatchObject({ CALC: 'calc:accepted helper'.padEnd(40) });
    expect(
      f.db
        .prepare('PRAGMA table_info(' + quote(physicalTable(f.db, f.document.id, f.table.id)) + ')')
        .all()
        .map((column) => column.name),
    ).not.toContain('VINPUT');
    expect(f.rows()[0]).not.toHaveProperty('VLOCK');
    state = await f.start();
    expect(record(state).values[f.s + 'VINPUT']).toBe('initial helper');
    await f.store.cancelExecution(f.id, state.id, 'owner');
    state = await f.start({});
    expect(record(state).mode).toBe('ADD');
    state = await f.reply(state, {
      action: 'save',
      values: { [f.s + 'ID']: 'C', [f.s + 'VINPUT']: 'added helper' },
    });
    expect(state.status, state.error).toBe('completed');
    expect(f.rows()[1]).toMatchObject({ CALC: 'calc:added helper'.padEnd(40) });
  } finally {
    f.db.close();
  }
});

for (const mode of ['EDIT', 'ADD', 'COPY'] as const)
  for (const action of ['check', 'save'] as const)
    for (const invalid of [null, '', 'ABCDE'])
      test(`RV-07 ${mode} ${action} rejects virtual required/CHAR-size input ${JSON.stringify(invalid)} without business changes`, async () => {
        const f = reviewSetup('VirtualConstraints', (model) => {
          model.table.scripts = []; // No rule may mask missing screen validation.
          const helper = model.table.fields.find((field) => field.id === 'VINPUT')!;
          helper.nullable = false;
          helper.size = 4;
        });
        const snapshot = () => ({
          rows: f.rows(),
          versions: f.db.prepare('SELECT * FROM xtea_app_versions ORDER BY record_key').all(),
          audit: f.db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all(),
        });
        try {
          const before = snapshot();
          let state = await f.start(
            mode === 'ADD' ? {} : mode === 'COPY' ? { ID: 'A' } : undefined,
          );
          if (mode === 'COPY') state = await f.reply(state, { action: 'copy' });
          expect(record(state).mode).toBe(mode);
          expect(record(state).controls[f.s + 'VINPUT']!.editable).toBe(true);
          const input = {
            [f.s + 'VINPUT']: invalid,
            [f.s + 'CALC']: 'physical draft',
            ...(mode !== 'EDIT' ? { [f.s + 'ID']: 'B' } : {}),
          };
          state = await f.reply(state, { action: 'recordTab', source: 'controls', values: input });
          state = await f.reply(state, { action });
          expect(record(state).messageKind).toBe('error');
          expect(record(state).message).toContain('入力補助');
          expect(record(state).tab).toBe(action === 'save' ? 'helper' : 'controls');
          expect(record(state).values[f.s + 'VINPUT']).toBe(invalid);
          expect(snapshot()).toEqual(before);
          state = f.store.executionState(f.id, state.id, 'owner');
          expect(record(state).values[f.s + 'CALC']).toBe('physical draft');
          state = await f.reply(state, { action: 'check', values: { [f.s + 'VINPUT']: 'ABCD' } });
          expect(record(state).messageKind).toBe('success');
          expect(record(state).values[f.s + 'VINPUT']).toBe('ABCD'); // No SQL padding/normalization of the virtual draft.
          expect(snapshot()).toEqual(before);
          state = f.store.executionState(f.id, state.id, 'owner');
          state = await f.reply(state, { action: 'save' });
          expect(state.status, state.error).toBe('completed');
          const after = snapshot();
          expect(
            after.rows.find((row) => String(row.ID).trimEnd() === (mode === 'EDIT' ? 'A' : 'B')),
          ).toMatchObject({
            CALC: 'physical draft'.padEnd(40),
          });
          expect(after.audit).toHaveLength(before.audit.length + 1);
          expect(after.versions).not.toEqual(before.versions);
          expect(
            f.db
              .prepare(
                'PRAGMA table_info(' + quote(physicalTable(f.db, f.document.id, f.table.id)) + ')',
              )
              .all()
              .map((column) => column.name),
          ).not.toContain('VINPUT');
          expect(after.rows.every((row) => !Object.hasOwn(row, 'VINPUT'))).toBe(true);
          state = await f.start({ ID: mode === 'EDIT' ? 'A' : 'B', INSTANCE_MODE: 'EDIT' });
          expect(record(state).values[f.s + 'VINPUT']).toBeNull();
          expect(record(state).values[f.s + 'CALC']).toBe('physical draft');
          await f.store.cancelExecution(f.id, state.id, 'owner');
        } finally {
          f.db.close();
        }
      });

test('RV-07 validates final virtual rule values while ignoring hidden and rule-protected helpers and preserving short drafts', async () => {
  const f = reviewSetup('VirtualFinal', (model) => {
    model.table.scripts = [];
    for (const id of ['VINPUT', 'VLOCK']) {
      const field = model.table.fields.find((field) => field.id === id)!;
      field.nullable = false;
      field.size = 4;
    }
    model.form.fields.find((field) => field.source.endsWith('.VLOCK'))!.visible = false;
    model.table.scripts.push({
      id: 'validate-final',
      name: '',
      event: 'BU',
      phase: 'BR()',
      attributes: {},
      text: `if(${model.table.id}_CALC.value==='bad rule') ${model.table.id}_VINPUT.value='ABCDE';
      if(${model.table.id}_CALC.value==='protected') ${model.table.id}_VINPUT.setEditable(false);`,
    });
  });
  try {
    let state = await f.start();
    state = await f.reply(state, {
      action: 'check',
      values: { [f.s + 'VINPUT']: 'AB', [f.s + 'CALC']: 'bad rule' },
    });
    expect(record(state).messageKind).toBe('error');
    expect(record(state).values[f.s + 'VINPUT']).toBe('ABCDE');
    state = await f.reply(state, {
      action: 'check',
      values: { [f.s + 'VINPUT']: 'AB', [f.s + 'CALC']: 'corrected' },
    });
    expect(record(state).messageKind).toBe('success');
    expect(record(state).values[f.s + 'VINPUT']).toBe('AB');
    expect(record(state).values[f.s + 'VLOCK']).toBeNull();
    state = await f.reply(state, {
      action: 'check',
      values: { [f.s + 'VINPUT']: null, [f.s + 'CALC']: 'protected' },
    });
    expect(record(state).messageKind).toBe('success');
    expect(record(state).controls[f.s + 'VINPUT']!.editable).toBe(false);
    expect(() =>
      f.reply(state, { action: 'save', values: { [f.s + 'VINPUT']: 'forged' } }),
    ).toThrow('変更できない');
    state = await f.reply(state, { action: 'save' });
    expect(state.status, state.error).toBe('completed');
    expect(f.rows()[0]).toMatchObject({ CALC: 'protected'.padEnd(40) });
  } finally {
    f.db.close();
  }
});

test('RV-07 virtual screen checks retain BOOLEAN empty false and native scalar types without SQL storage adapters', async () => {
  const f = reviewSetup('VirtualScalars', (model) => {
    model.table.scripts = [];
    for (const field of [
      {
        ...newField('VNATIVE', '仮想数値'),
        type: 'FLOAT',
        size: 10,
        attributes: { TypeOptions: 'VIRTUAL' },
      },
      {
        ...newField('VBOOL', '仮想真偽'),
        type: 'CHAR',
        size: 1,
        attributes: { TypeOptions: 'VIRTUAL,BOOLEAN(Y)' },
      },
    ]) {
      model.table.fields.push({ ...field, virtual: true, nullable: false });
      model.form.fields.push({
        source: model.table.id + '.' + field.id,
        visible: true,
        caption: '',
        options: '',
        tab: 'helper',
      });
    }
  });
  try {
    let state = await f.start();
    state = await f.reply(state, {
      action: 'check',
      values: { [f.s + 'VNATIVE']: '1.5', [f.s + 'VBOOL']: '' },
    });
    expect(record(state).messageKind).toBe('success');
    expect(record(state).values).toMatchObject({ [f.s + 'VNATIVE']: '1.5', [f.s + 'VBOOL']: '' });
    state = await f.reply(state, { action: 'save', values: { [f.s + 'VBOOL']: null } });
    expect(record(state).messageKind).toBe('error');
    expect(record(state).message).toContain('仮想真偽');
    state = await f.reply(state, { action: 'save', values: { [f.s + 'VBOOL']: '' } });
    expect(state.status, state.error).toBe('completed');
    for (const id of ['VNATIVE', 'VBOOL']) expect(f.rows()[0]).not.toHaveProperty(id);
  } finally {
    f.db.close();
  }
});

test('XF200 list precedence suppresses a prompt child even when options declare both', async () => {
  const f = setup('ListPrecedence', (model) => {
    const list = model.form.fields.find((item) => item.options.includes('PROMPT_LIST'))!;
    list.options += `,PROMPT_CALL(${model.catalogList.id})`;
  });
  try {
    const state = await f.start();
    const lists = record(state).recordLists!;
    const source = Object.keys(lists)[0]!;
    expect(lists[source]).toBeDefined();
    await expect(async () => f.reply(state, { action: 'prompt', source })).rejects.toThrow(
      /プロンプト/,
    );
    expect(record(f.store.executionState(f.id, state.id, 'owner')).recordLists?.[source]).toEqual(
      lists[source],
    );
  } finally {
    await f.store.closeExecutions();
  }
});

test('XF200 KUBUN reads exact BIGINT codes and applies a retained prompt reply', async () => {
  const codes = ['9007199254740992', '9007199254740993'];
  const f = reviewSetup(
    'ExactCode',
    (model) => {
      const table = model.document.tables.find(
        ({ id }) => id === model.document.attributes.UserVariantsTable,
      )!;
      Object.assign(
        table.fields.find(({ id }) => id === 'KBUSERKUBUN')!,
        { type: 'BIGINT', size: 19 },
      );
      Object.assign(model.seedValues, { KCODE: codes[0], OTHER_CODE: codes[0] });
      model.child.scripts[0]!.text = model.child.scripts[0]!.text.replace(
        'selected.setValue(',
        'selected.setSize(20); selected.setValue(',
      );
    },
    codes,
  );
  try {
    let state = await f.start();
    expect(record(state).choices[f.s + 'KCODE']?.items).toEqual([
      { value: codes[0], label: '受付' },
      { value: codes[1], label: '完了' },
    ]);
    state = await f.reply(state, { action: 'prompt', source: f.s + 'KCODE' });
    state = await f.reply(state, { values: { '0': codes[1]! } });
    expect(record(state).values[f.s + 'KCODE']).toBe(codes[1]);
  } finally {
    f.db.close();
    await f.store.closeExecutions();
  }
});

test('RV-06 KUBUN prompt rejects direct edits atomically but allows trusted GET to a selectable code-text destination', async () => {
  const f = reviewSetup('KubunPrompt', (model) => {
    model.form.fields.find((field) =>
      field.source.endsWith('.CALL'),
    )!.options = `PROMPT_CALL(${model.child.id}),PROMPT_CALL_TO_GET(VALUE;VALUE),PROMPT_CALL_TO_GET_TO(${model.table.id}.CALL;${model.table.id}.OTHER_CODE)`;
  });
  try {
    let state = await f.start();
    expect(record(state).controls[f.s + 'OTHER_CODE']).toMatchObject({
      editable: false,
      selectable: true,
    });
    expect(record(state).controls[f.s + 'KCODE']).toMatchObject({
      editable: false,
      selectable: true,
    });
    expect(() =>
      f.reply(state, {
        action: 'recordTab',
        source: 'helper',
        values: { [f.s + 'CALL']: 'must not apply', [f.s + 'KCODE']: 'B' },
      }),
    ).toThrow('変更できない');
    expect(record(f.store.executionState(f.id, state.id, 'owner')).values[f.s + 'CALL']).toBe(
      'before',
    );
    state = await f.reply(state, {
      action: 'prompt',
      source: f.s + 'KCODE',
      values: { [f.s + 'KCODE']: 'A' },
    });
    state = await f.reply(state, { values: { '0': 'B' } });
    expect(record(state).values[f.s + 'KCODE']).toBe('B');
    expect(
      record(state).choices[f.s + 'KCODE']!.items.find((item) => item.value === 'B')!.label,
    ).toBe('完了');
    // The target, not just the invoking field, may be a KUBUN code-text prompt.
    state = await f.reply(state, { action: 'prompt', source: f.s + 'CALL' });
    state = await f.reply(state, { values: { '0': 'B' } });
    state = await f.reply(state, { action: 'save' });
    expect(state.status, state.error).toBe('completed');
    expect(f.rows()[0]).toMatchObject({ KCODE: 'B'.padEnd(40), OTHER_CODE: 'B'.padEnd(40) });
  } finally {
    f.db.close();
  }
});

for (const target of ['ID', 'PLAIN', 'RULELOCK', 'DISABLED', 'KCODE'])
  test(`RV-06 trusted GET still rejects protected ${target} without partial application`, async () => {
    const f = reviewSetup('Guard' + target, (model) => {
      const call = model.form.fields.find((field) => field.source.endsWith('.CALL'))!;
      call.options = `PROMPT_CALL(${model.child.id}),PROMPT_CALL_TO_GET(VALUE;VALUE),PROMPT_CALL_TO_GET_TO(${model.table.id}.CALL;${model.table.id}.${target})`;
      if (target === 'KCODE')
        model.table.scripts[1]!.text += `${model.table.id}_KCODE.setEditable(false);`;
    });
    try {
      let state = await f.start();
      state = await f.reply(state, { action: 'prompt', source: f.s + 'CALL' });
      state = await f.reply(state, { values: { '0': 'B' } });
      expect(record(state).message).toContain('変更できない');
      expect(record(state).values[f.s + 'CALL']).toBe('before');
      expect(record(state).values[f.s + target]).toBe(
        f.seedValues[target as keyof typeof f.seedValues],
      );
      await f.store.cancelExecution(f.id, state.id, 'owner');
    } finally {
      f.db.close();
    }
  });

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

test('XF200 reference candidates and their blank row preserve a hidden dependency on a disabled tab', async () => {
  const f = setup(
    'DisabledListDependency',
    (model) => {
      model.form.fields.find((item) => item.source.endsWith('.CODE'))!.tab = 'extra';
      model.table.scripts = [];
    },
    { CODE: '2' },
  );
  try {
    let state = await f.start({ DISABLED_TAB_LIST: '2' });
    const code = f.table.id + '.CODE';
    expect(record(state).controls[code]).toMatchObject({
      editable: false,
      enabled: false,
      visible: false,
    });
    expect(
      record(state).recordLists!['Pick.LABEL']!.map(({ label, key }) => [label, key[code]]),
    ).toEqual([
      ['', '2'],
      ['same', '2'],
    ]);
    expect(() =>
      f.reply(state, {
        action: 'recordList',
        source: 'Pick.LABEL',
        choice: 2,
        values: { [f.table.id + '.TITLE']: 'forged' },
      }),
    ).toThrow('候補');
    state = await f.reply(state, { action: 'recordList', source: 'Pick.LABEL', choice: 0 });
    expect(record(state).values).toMatchObject({ [code]: '2', [f.table.id + '.TITLE']: 'before' });
    await f.store.cancelExecution(f.id, state.id, 'owner');
    state = await f.start();
    expect(record(state).recordLists!['Pick.LABEL']!.map(({ key }) => key[code])).toEqual([
      null,
      '1',
      '2',
    ]);
    await f.store.cancelExecution(f.id, state.id, 'owner');
  } finally {
    await f.store.closeExecutions();
  }
});

function hiddenFunctionKeyListSetup(prefix: string) {
  return setup(
    prefix,
    (f) => {
      f.table.scripts = [];
      f.table.fields.push({ ...newField('ALT', 'Hidden function key'), nullable: false });
      f.form.attributes.KeyFields = 'ALT';
      f.form.fields.push({
        source: f.table.id + '.ALT',
        caption: '',
        visible: false,
        options: 'HIDDEN',
      });
      f.table.references[0]!.fields = ['ALT'];
      f.table.references[0]!.targetFields = ['CODE'];
      f.catalog.keys = [{ type: 'PK', fields: ['CODE'] }];
    },
    { ALT: '1' },
  );
}

test('RV-R14-11 candidates constrain a hidden function key distinct from the physical primary key', async () => {
  const f = hiddenFunctionKeyListSetup('HiddenFunctionKeyCandidates');
  const state = await f.start({ ALT: '1' });
  const dialog = record(state);
  expect(dialog.controls[f.table.id + '.ALT']!.editable).toBe(false);
  expect(dialog.recordLists!['Pick.LABEL']!.map((item) => item.key[f.table.id + '.ALT'])).toEqual([
    '1',
    '1',
  ]);
  expect(dialog.recordLists!['Pick.LABEL']!.map((item) => item.label)).toEqual(['', 'same']);
  await f.store.cancelExecution(f.id, state.id, 'owner');
});

test('RV-R14-11 forged selection of another hidden function key rejects before changing any draft', async () => {
  const f = hiddenFunctionKeyListSetup('HiddenFunctionKeyForged');
  let state = await f.start({ ALT: '1' });
  state = await f.reply(state, {
    action: 'recordTab',
    source: 'controls',
    values: { [f.table.id + '.TITLE']: 'accepted draft' },
  });
  const before = record(state);
  // Before the fix, index 2 exposed ALT=2 despite KeyFields=ALT and changed the hidden key.
  expect(() =>
    f.reply(state, {
      action: 'recordList',
      source: 'Pick.LABEL',
      choice: 2,
      values: { [f.table.id + '.TITLE']: 'must not apply' },
    }),
  ).toThrow('候補');
  expect(record(f.store.executionState(f.id, state.id, 'owner'))).toEqual(before);
  state = await f.reply(state, { action: 'recordList', source: 'Pick.LABEL', choice: 1 });
  expect(record(state).values[f.table.id + '.ALT']).toBe('1');
  state = await f.reply(state, { action: 'check' });
  expect(record(state).messageKind).toBe('success');
  state = await f.reply(state, { action: 'save' });
  expect(state.status, state.error).toBe('completed');
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  try {
    const row = db
      .prepare('SELECT ID, ALT, TITLE FROM ' + quote(physicalTable(db, f.document.id, f.table.id)))
      .get()!;
    expect(
      Object.fromEntries(Object.entries(row).map(([key, value]) => [key, String(value).trimEnd()])),
    ).toEqual({ ID: 'A', ALT: '1', TITLE: 'accepted draft' });
  } finally {
    db.close();
  }
});

test('RV-R14-11 chooseList independently rejects a forged offered function-key change without partial exchange', async () => {
  const f = hiddenFunctionKeyListSetup('HiddenFunctionKeyGuard');
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  bindSession(db, newRuntimeSession(db, f.document, 1), f.document);
  const frame = new RecordInvocation(db, f.form.id, { ALT: '1', INSTANCE_MODE: 'EDIT' });
  try {
    await frame.rules.enableAsync(async () => null);
    await frame.open();
    frame.accept({ [f.table.id + '.TITLE']: 'retained draft' });
    const before = frame.dialog();
    const candidate = { label: 'forged display', key: { [f.table.id + '.ALT']: '2' } };
    // Fault-inject an offered candidate to exercise the acceptance guard independently
    // of the SQL restriction. A candidate-generator regression must not bypass key protection.
    const offered = { ...before, recordLists: { 'Pick.LABEL': [candidate] } };
    const spy = vi.spyOn(frame, 'dialog').mockReturnValue(offered);
    try {
      frame.validateList('Pick.LABEL', 0);
      expect(() => frame.chooseList('Pick.LABEL', 0)).toThrow('変更できないリスト依存項目');
    } finally {
      spy.mockRestore();
    }
    expect(frame.dialog()).toEqual(before);
  } finally {
    frame.close();
    db.close();
  }
});

test('reference reconciliation refuses to overwrite a locked linked field', async () => {
  const f = setup(
    'LockedReferenceReconciliation',
    (model) => {
      model.table.scripts = [];
      const code = model.form.fields.find((item) => item.source === model.table.id + '.CODE')!;
      code.visible = true;
      code.options = 'NO_EDIT';
    },
    { CODE: '1' },
  );
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  bindSession(db, newRuntimeSession(db, f.document, 1), f.document);
  const frame = new RecordInvocation(db, f.form.id, { ID: 'A', INSTANCE_MODE: 'EDIT' });
  try {
    await frame.rules.enableAsync(async () => null);
    await frame.open();
    const source = f.table.id + '.GROUP';
    const linked = f.table.id + '.CODE';
    expect(frame.dialog().controls[linked]?.editable).toBe(false);
    expect(() =>
      frame.applySelection('reference', source, { GROUP: 'B', CODE: '3', LABEL: 'other' }),
    ).toThrow('変更できない項目です: ' + linked);
    expect(frame.dialog().values[linked]).toBe('1');
  } finally {
    frame.close();
    db.close();
  }
});

test('reference reconciliation allows a hidden exchange destination', async () => {
  const f = setup(
    'HiddenReferenceReconciliation',
    (model) => {
      model.table.scripts = [];
      const code = model.form.fields.find((item) => item.source === model.table.id + '.CODE')!;
      code.visible = false;
    },
    { CODE: '1' },
  );
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  bindSession(db, newRuntimeSession(db, f.document, 1), f.document);
  const frame = new RecordInvocation(db, f.form.id, { ID: 'A', INSTANCE_MODE: 'EDIT' });
  try {
    await frame.rules.enableAsync(async () => null);
    await frame.open();
    const source = f.table.id + '.GROUP';
    const linked = f.table.id + '.CODE';
    expect(frame.dialog().controls[linked]?.visible).toBe(false);
    frame.applySelection('reference', source, { GROUP: 'B', CODE: '3', LABEL: 'other' });
    expect(frame.dialog().values[linked]).toBe('3');
  } finally {
    frame.close();
    db.close();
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

test('R13 shared detail numbering stays protected through XF200 COPY/ADD tabs, retry, check and reload', async () => {
  const f = setup('DetailNumber', (model) => {
    model.table.attributes.DetailRowNumberAuto = 'T';
    model.table.keys = [{ type: 'PK', fields: ['ID', 'TIME'] }];
    model.table.fields.find((field) => field.id === 'TIME')!.attributes.TypeOptions = '';
  });
  const s = f.table.id + '.';
  let state = await f.start({ ID: 'A', TIME: '1' }, true);
  expect(record(state).values[s + 'TIME']).toBe('1');
  state = await f.reply(state, { action: 'copy' });
  expect(record(state).mode).toBe('COPY');
  expect(record(state).values[s + 'TIME']).toBeNull();
  expect(record(state).controls[s + 'TIME']!.editable).toBe(false);
  expect(record(state).controls[s + 'TIME']!.warning).toBe('');
  expect(() =>
    f.reply(state, {
      action: 'recordTab',
      source: 'calendar',
      values: { [s + 'TITLE']: 'forged draft', [s + 'TIME']: '999' },
    }),
  ).toThrow('変更できない');
  expect(record(f.store.executionState(f.id, state.id, 'owner')).values[s + 'TITLE']).toBe(
    'before',
  );
  state = await f.reply(state, {
    action: 'recordTab',
    source: 'calendar',
    values: { [s + 'YM']: '202613' },
  });
  state = await f.reply(state, {
    action: 'recordTab',
    source: 'extra',
    values: { [s + 'NOTE']: 'copy draft' },
  });
  state = await f.reply(state, { action: 'save' });
  expect(record(state).tab).toBe('calendar');
  expect(record(state).message).toContain('YYYYMM');
  state = await f.reply(state, { action: 'check', values: { [s + 'YM']: '202612' } });
  expect(record(state).messageKind).toBe('success');
  expect(record(state).values[s + 'TIME']).toBeNull();
  expect(record(f.store.executionState(f.id, state.id, 'owner')).values[s + 'NOTE']).toBe(
    'copy draft',
  );
  state = await f.reply(state, { action: 'save' });
  expect(state.result).toMatchObject({ RETURN_CODE: '10', ID: 'A', TIME: 2 });
  state = await f.start({ ID: 'A' }, true);
  expect(record(state).mode).toBe('ADD');
  state = await f.reply(state, {
    action: 'recordTab',
    source: 'extra',
    values: { [s + 'TITLE']: 'cancelled' },
  });
  state = await f.reply(state, { cancel: true });
  expect(state.result).toMatchObject({ RETURN_CODE: '11' });
  state = await f.start({ ID: 'A' }, true);
  state = await f.reply(state, {
    action: 'save',
    values: { [s + 'TITLE']: 'added', [s + 'YM']: '202701' },
  });
  expect(state.result).toMatchObject({ RETURN_CODE: '10', TIME: 3 });
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  try {
    const rows = db
      .prepare(
        'SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.table.id)) + ' ORDER BY TIME',
      )
      .all();
    expect(rows.map((row) => row.TIME)).toEqual([1, 2, 3]);
    expect(rows[0]).toMatchObject({ TITLE: 'before', YM: null });
    expect(rows[1]).toMatchObject({ TITLE: 'before', YM: '202612', NOTE: 'copy draft' });
    expect(rows[2]).toMatchObject({ TITLE: 'added', YM: '202701' });
  } finally {
    db.close();
  }
});

for (const type of ['XF110', 'XF310'] as const)
  test(`XF200 tabs and rule controls retain values/oldValue through ${type} default cancel, 99, 00 GET and validation retry`, async () => {
    const f = setup(
      'Record' + type,
      (model) => {
        addRecordControlPromptOwner(model, type);
      },
      {
        CODE: '1',
        PHONE: 'keep',
        NOTE: 'null must not clear',
        UNKNOWN: 'hidden retained',
        SEARCH: 'default',
      },
    );
    const s = f.table.id + '.';
    let state = await f.start();
    state = await f.reply(state, {
      action: 'recordTab',
      source: 'extra',
      values: { [s + 'TITLE']: 'draft', [s + 'YM']: '202612' },
    });
    state = await f.reply(state, { action: 'check' });
    expect(record(state).messageKind).toBe('success');
    const trace = record(state).values[s + 'TRACE'];
    const prompt = async (outcome: string) => {
      state = await f.reply(state, {
        action: 'prompt',
        source: s + 'SEARCH',
        values: { [s + 'SEARCH']: outcome },
      });
      expect(state.pending!.dialog.kind, state.error).toBe(
        type === 'XF110' ? 'batch' : 'aggregate',
      );
      expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
      state = await f.reply(state, { cancel: true });
      expect(record(state).tab).toBe('extra');
      expect(record(state).values).toMatchObject({
        [s + 'TITLE']: 'draft',
        [s + 'YM']: '202612',
        [s + 'TRACE']: trace,
      });
      expect(record(state).controls[s + 'LOCKED']!.editable).toBe(false);
      expect(record(state).controls[s + 'LINK']!.enabled).toBe(false);
      expect(record(state).controls[s + 'UNKNOWN']!.visible).toBe(false);
      expect(record(state).values[s + 'UNKNOWN']).toBe('hidden retained');
      expect(record(state).controls[s + 'LOCKED']!.warning).toBe('保持された警告');
      for (const id of ['LINK', 'UNKNOWN'])
        expect(() => f.reply(state, { action: 'check', values: { [s + id]: 'forged' } })).toThrow(
          '変更できない',
        );
      expect(record(state).controls[s + 'STATE']).toMatchObject({ color: 'blue' });
      expect(record(state).choices[s + 'STATE']!.items.map((item) => item.value)).toEqual([
        'new',
        'done',
      ]);
    };
    await prompt('default'); // Both retained owners start with native cancellation code 21.
    expect(record(state).values[s + 'SEARCH']).toBe('default');
    await prompt('99');
    expect(record(state).values[s + 'SEARCH']).toBe('99');
    await prompt('10'); // XF200 GET is 00-only, unlike filter prompts.
    expect(record(state).values[s + 'SEARCH']).toBe('10');
    await prompt('00');
    expect(record(state).values).toMatchObject({
      [s + 'SEARCH']: 'returned ' + type,
      [s + 'PHONE']: '',
      [s + 'NOTE']: 'null must not clear',
      [s + 'CODE']: '1',
    });
    expect(() => f.reply(state, { action: 'check', values: { [s + 'CODE']: 'forged' } })).toThrow(
      '変更できない',
    );
    state = await f.reply(state, { action: 'save', values: { [s + 'TITLE']: 'reject' } });
    expect(record(state).message).toContain('登録できません');
    expect(record(f.store.executionState(f.id, state.id, 'owner')).values[s + 'SEARCH']).toBe(
      'returned ' + type,
    );
    state = await f.reply(state, { action: 'save', values: { [s + 'TITLE']: 'accepted' } });
    expect(state.status, state.error).toBe('completed'); // AU checks original oldValue and retained field identity.
    expect(state.result).toMatchObject({ RETURN_CODE: '20' });
    const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
    try {
      expect(
        db.prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.table.id))).get(),
      ).toMatchObject({
        TITLE: 'accepted',
        SEARCH: ('returned ' + type).padEnd(30),
        PHONE: ''.padEnd(30),
        NOTE: 'null must not clear',
        YM: '202612',
      });
      expect(
        db
          .prepare(
            'SELECT * FROM ' +
              quote(physicalTable(db, f.document.id, f.log.id)) +
              " WHERE ID = 'READ'",
          )
          .all(),
      ).toHaveLength(1);
    } finally {
      db.close();
    }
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
  state = await f.start({ ID: null }, true);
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
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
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

test('PROMPT_CALL exchanges a retained child variant value without modifying the parent draft until success', async () => {
  const variant = systemVariantsFixture('PromptVariant');
  const f = setup('ScriptPrompt', (model) => {
    model.document.tables.push(variant.table);
    model.document.attributes.VariantsTable = variant.table.id;
    const child = newFunction('ReplyFunction', model.catalog, 'XF000');
    child.scripts = [
      {
        id: 'reply',
        name: 'reply',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `const reply = session.getOptionDialog(); reply.addOption('Cancel'); reply.addOption('Apply');
          const choice = reply.request('Read variant');
          instance.returnMap.put('ANSWER',session.getSystemVariantString('RECORD_DEFAULT'));
          instance.returnMap.put('RETURN_CODE', choice === 1 ? '00' : '01');`,
      },
    ];
    model.document.functions.push(child);
    model.form.fields.find((item) => item.source.endsWith('.SEARCH'))!.options =
      'PROMPT_CALL(ReplyFunction),PROMPT_CALL_TO_GET(ANSWER),PROMPT_CALL_TO_GET_TO(' +
      model.table.id +
      '.SEARCH)';
  });
  f.store.maintenanceCommand(f.id, {
    document: f.document.id,
    table: variant.table.id,
    definitionRevision: 1,
    operation: 'create',
    values: {
      IDVARIANT: 'RECORD_DEFAULT',
      TXNAME: 'Prompt',
      TXTYPE: 'STRING',
      TXVALUE: '  child answer  ',
    },
  });
  let state = await f.start();
  state = await f.reply(state, { action: 'recordTab', source: 'extra' });
  const search = f.table.id + '.SEARCH';
  const before = record(state).values[search];
  for (const choice of [0, 1]) {
    state = await f.reply(state, {
      action: 'prompt',
      source: search,
      values: { [f.table.id + '.NOTE']: 'pending' },
    });
    expect(state.pending?.dialog.kind).toBe('option');
    state = await f.reply(state, { choice });
    expect(record(state).values[search]).toBe(choice === 0 ? before : 'child answer');
  }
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

for (const legacy of [false, true])
  for (const caller of [false, true])
    test(`R14 XF390 ${legacy ? 'legacy import' : 'modern Web'} ${caller ? 'caller and child' : 'prompt child'}: ordered 00/cancel01/99 exchange, protected targets and retained controls/oldValue`, async () => {
      const f = recordReportControlsFixture('ReportControls' + legacy + caller, legacy, caller);
      const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-r14-report-')));
      const id = store.create({ name: 'R14 reports' }).id;
      store.saveApplication(id, 0, f.definition);
      expect(store.application(id).definition.documents).toEqual(f.definition.documents);
      store.applyApplication(id, 1, f.document.id);
      for (const [fn, values] of recordReportControlSeeds(f))
        store.writeApplicationRecord(id, fn, 'create', { definitionRevision: 1, values });
      const s = f.table.id + '.';
      const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
        store.replyExecution(
          id,
          state.id,
          { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
          'owner',
        );
      let state = await store.startExecution(
        id,
        f.startId,
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        'owner',
      );
      state = await reply(state, {
        action: 'recordTab',
        source: f.extraTab,
        values: {
          [s + 'TITLE']: 'draft',
          [s + 'YM']: '202612',
          [s + 'NOTE']: 'draft survives null\nsecond line',
        },
      });
      state = await reply(state, { action: 'check' });
      const trace = record(state).values[s + 'TRACE'];
      const retained = () => {
        const d = record(store.executionState(id, state.id, 'owner'));
        expect(d.tab).toBe(f.extraTab);
        expect(d.values).toMatchObject({
          [s + 'TITLE']: 'draft',
          [s + 'YM']: '202612',
          [s + 'NOTE']: 'draft survives null\nsecond line',
          [s + 'TRACE']: trace,
          [s + 'UNKNOWN']: 'hidden retained',
        });
        expect(d.controls[s + 'LOCKED']).toMatchObject({
          editable: false,
          warning: '保持された警告',
        });
        expect(d.controls[s + 'LINK']!.enabled).toBe(false);
        expect(d.controls[s + 'UNKNOWN']!.visible).toBe(false);
        expect(d.controls[s + 'STATE']!.color).toBe('blue');
        expect(d.choices[s + 'STATE']!.items.map((item) => item.value)).toEqual(['new', 'done']);
      };
      for (const outcome of ['cancel01', '99', '10', 'key', 'locked', 'disabled', '00', 'nested']) {
        state = await reply(state, {
          action: 'prompt',
          source: s + 'SEARCH',
          values: { [s + 'SEARCH']: outcome },
        });
        expect(state.pending!.dialog.kind, state.error).toBe('input');
        expect(store.executionState(id, state.id, 'owner')).toEqual(state);
        state = await reply(state, { cancel: outcome === 'cancel01' });
        if (outcome === 'nested') {
          expect(record(state).functionId).toBe(f.child.id);
          state = await reply(state, {
            action: 'recordTab',
            source: f.childTab,
            values: { [f.childTable.id + '.TEXT']: 'child draft' },
          });
          state = store.executionState(id, state.id, 'owner');
          expect(record(state).values[f.childTable.id + '.TEXT']).toBe('child draft');
          state = await reply(state, { cancel: true });
        }
        retained();
        const success = ['00', 'nested'].includes(outcome);
        expect(record(state).values[s + 'SEARCH']).toBe(success ? 'returned XF390' : outcome);
        expect(record(state).values[s + 'CODE']).toBe(success ? '2' : '1');
        expect(record(state).values[s + 'PHONE']).toBe(success ? '' : '0312345678');
        if (['key', 'locked', 'disabled'].includes(outcome))
          expect(record(state).messageKind).toBe('error');
        for (const field of ['ID', 'CODE', 'LOCKED', 'LINK', 'UNKNOWN']) {
          expect(() =>
            reply(state, {
              action: 'check',
              values: { [s + 'SEARCH']: 'must not apply', [s + field]: 'forged' },
            }),
          ).toThrow('変更できない');
          expect(record(store.executionState(id, state.id, 'owner')).values[s + 'SEARCH']).toBe(
            success ? 'returned XF390' : outcome,
          );
        }
      }
      state = await reply(state, { action: 'save', values: { [s + 'TITLE']: 'reject' } });
      expect(record(state).message).toContain('登録できません');
      state = store.executionState(id, state.id, 'owner');
      expect(record(state).values[s + 'SEARCH']).toBe('returned XF390');
      state = await reply(state, { action: 'check', values: { [s + 'TITLE']: 'accepted' } });
      expect(record(state).messageKind).toBe('success');
      state = store.executionState(id, state.id, 'owner');
      state = await reply(state, { action: 'save' });
      expect(state.status, state.error).toBe('completed');
      expect(state.result).toMatchObject({
        SAVED_TITLE: 'accepted',
        SAVED_SEARCH: 'returned XF390',
        SAVED_PHONE: '',
        SAVED_NOTE: 'draft survives null\nsecond line',
        SAVED_YM: '202612',
        SAVED_CODE: '2',
      });
      const db = openDatabase(join(store.root, id, 'data.sqlite3'));
      try {
        expect(
          db.prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.table.id))).get(),
        ).toMatchObject({
          TITLE: 'accepted',
          SEARCH: 'returned XF390'.padEnd(30),
          CODE: '2'.padEnd(4),
          PHONE: ''.padEnd(30),
          NOTE: 'draft survives null\nsecond line',
          YM: '202612',
        });
        expect(
          db
            .prepare(
              'SELECT ID FROM ' +
                quote(physicalTable(db, f.document.id, f.log.id)) +
                " WHERE ID='READ'",
            )
            .all(),
        ).toHaveLength(1);
        expect(
          String(
            db
              .prepare(
                'SELECT TEXT FROM ' + quote(physicalTable(db, f.document.id, f.childTable.id)),
              )
              .get()!.TEXT,
          ).trimEnd(),
        ).toBe('child before');
      } finally {
        db.close();
      }
    });
