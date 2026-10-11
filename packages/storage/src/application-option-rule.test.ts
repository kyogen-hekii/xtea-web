import { test, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordRuleCallFixture } from '../../../tests/fixtures/record-rule-call';
import { executionFixture } from '../../../tests/fixtures/execution';
import { headerExecutionFixture, headerRule } from '../../../tests/fixtures/header-execution';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

// Non-XF000 rule owners use the same __xteaControl/dialog/reply continuation.
test('XF200 options retain field and dialog identity through repeated requests, restore and parent cancellation', async () => {
  const m = recordRuleCallFixture('OptionRecord');
  m.form.scripts = [
    m.script(
      'BU',
      'BR()',
      `
    if(!instance.getVariant('done')) {
      var field=${m.table.id}_LABEL;
      var write=instance.createTableOperator('Insert','${m.log.id}');write.addValue('ID','ONCE');write.execute();
      var d=session.getOptionDialog();d.addOption('Duplicate');d.addOption('Duplicate');d.setWidth(450);
      var first=d.request('Record options');var second=d.request('Record options again');
      if(field!==${m.table.id}_LABEL || field.oldValue!=='Original' || d.getRowCount()!==2) throw Error('lost owner');
      instance.setVariant('done',true);${m.table.id}_TRACE.value=String(first)+'/'+String(second);
    }
  `,
    ),
  ];
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-option-rule-')));
  const id = store.create({ name: 'Option record' }).id;
  store.saveApplication(id, 0, m.definition);
  store.applyApplication(id, 1, m.document.id);
  const path = join(store.root, id, 'data.sqlite3');
  let db = openDatabase(path);
  db.prepare(
    'INSERT INTO ' +
      quote(physicalTable(db, m.document.id, m.table.id)) +
      ' (ID,LABEL,AMOUNT) VALUES (?,?,?)',
  ).run('A', 'Original', '1.00');
  db.close();
  let state = await store.startExecution(
    id,
    m.form.id,
    {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: { ID: 'A', INSTANCE_MODE: 'EDIT' },
    },
    'owner',
  );
  expect(state.pending?.dialog).toMatchObject({ kind: 'option', width: 450 });
  expect(store.executionState(id, state.id, 'owner')).toEqual(state);
  state = await store.replyExecution(
    id,
    state.id,
    { stepId: state.pending!.stepId, cancel: false, choice: 1, values: {} },
    'owner',
  );
  expect(state.pending?.dialog.title).toBe('Record options again');
  expect(store.executionState(id, state.id, 'owner')).toEqual(state);
  state = await store.replyExecution(
    id,
    state.id,
    { stepId: state.pending!.stepId, cancel: true, values: {} },
    'owner',
  );
  expect(state.pending?.dialog.kind).toBe('record');
  if (state.pending?.dialog.kind !== 'record') throw Error(state.error);
  expect(state.pending.dialog.values[m.table.id + '.TRACE']).toBe('1/-1');
  state = await store.replyExecution(
    id,
    state.id,
    { stepId: state.pending.stepId, cancel: true, values: {} },
    'owner',
  );
  expect(state.status, state.error).toBe('completed');
  expect(state.commits).toBe(0);
  db = openDatabase(path);
  expect(
    db.prepare('SELECT * FROM ' + quote(physicalTable(db, m.document.id, m.log.id))).all(),
  ).toEqual([]);
  db.close();
});

test('XF100 async read-rule options restore the suspended list, retained globals and offered rows', async () => {
  const m = executionFixture('OptionList');
  const list = m.document.functions.find((fn) => fn.type === 'XF100')!;
  m.root.scripts[0]!.text = `
    var write=instance.createTableOperator('Insert','${m.table.id}');write.addValue('ID',1);write.addValue('COUNT',0);write.execute();
    instance.callFunction('${list.id}');instance.rollback();
  `;
  list.scripts = [
    {
      id: 'choose',
      name: '',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `
    var retained=${m.table.id}_COUNT;
    var d=session.getOptionDialog();d.addOption('One');d.addOption('Two');
    var selected=d.request('List rule options');
    if(retained!==${m.table.id}_COUNT) throw Error('field identity lost');
    ${m.table.id}_NOTE.value=String(selected);
  `,
    },
  ];
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-option-list-')));
  const id = store.create({ name: 'Option list' }).id;
  store.saveApplication(id, 0, m.definition);
  store.applyApplication(id, 1, m.document.id);
  let state = await store.startExecution(
    id,
    m.root.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  expect(state.pending?.dialog.kind).toBe('selection');
  state = await store.replyExecution(
    id,
    state.id,
    {
      stepId: state.pending!.stepId,
      cancel: false,
      action: 'selectionQuery',
      query: { search: '', offset: 0, direction: 'asc' },
      values: {},
    },
    'owner',
  );
  expect(state.pending?.dialog.kind).toBe('option');
  expect(store.executionState(id, state.id, 'owner')).toEqual(state);
  state = await store.replyExecution(
    id,
    state.id,
    { stepId: state.pending!.stepId, cancel: false, choice: 1, values: {} },
    'owner',
  );
  expect(state.pending?.dialog.kind).toBe('selection');
  if (state.pending?.dialog.kind !== 'selection') throw Error(state.error);
  expect(state.pending.dialog.page?.records[0]?.values[m.table.id + '.NOTE']).toBe('1');
  state = await store.replyExecution(
    id,
    state.id,
    { stepId: state.pending.stepId, cancel: true, values: {} },
    'owner',
  );
  expect(state.status, state.error).toBe('completed');
});

test('XF300 header read rules use the common option continuation and retain header field objects', async () => {
  const m = headerExecutionFixture('OptionHeader');
  m.header.scripts = [
    headerRule(`
    var held=${m.table.id}_TITLE;
    var d=session.getOptionDialog();d.addOption('Confirm');d.setWidth(460);
    var selected=d.request('Header options');
    if(held!==${m.table.id}_TITLE || held.value!=='Before') throw Error('header field lost');
    ${m.table.id}_TITLE.value='Selected '+String(selected);
  `),
  ];
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-option-header-')));
  const id = store.create({ name: 'Option header' }).id;
  store.saveApplication(id, 0, m.definition);
  store.applyApplication(id, 1, m.document.id);
  store.writeApplicationRecord(id, m.edit.id, 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'Before' },
  });
  let state = await store.startExecution(
    id,
    m.header.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: { TENANT: 2026, CODE: 'A' } },
    'owner',
  );
  expect(state.pending?.dialog).toMatchObject({ kind: 'option', width: 460 });
  expect(store.executionState(id, state.id, 'owner')).toEqual(state);
  state = await store.replyExecution(
    id,
    state.id,
    { stepId: state.pending!.stepId, cancel: false, choice: 0, values: {} },
    'owner',
  );
  expect(state.pending?.dialog.kind).toBe('header');
  if (state.pending?.dialog.kind !== 'header') throw Error(state.error);
  expect(state.pending.dialog.header.values[m.table.id + '.TITLE']).toBe('Selected 0');
  state = await store.replyExecution(
    id,
    state.id,
    { stepId: state.pending.stepId, cancel: true, values: {} },
    'owner',
  );
  expect(state.status, state.error).toBe('completed');
});

test('atomic TableEvaluator mutation suspends a dialog and rolls back a caught post-wait failure', async () => {
  const m = executionFixture('AtomicOptions');
  m.table.scripts = [
    {
      id: 'atomic',
      name: '',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: `
    var held=AtomicOptions_Rows_ID;
    var write=instance.createTableOperator('Insert','AtomicOptions_Rows');
    write.addValue('ID',2);write.addValue('COUNT',1);write.execute();
    var d=session.getOptionDialog();d.addOption('Confirm');d.request('Atomic wait');
    if(held!==AtomicOptions_Rows_ID || held.value!==1) throw Error('field identity lost');
    throw Error('atomic post-wait failure');
  `,
    },
  ];
  m.root.scripts[0]!.text = `
    var ev=instance.createTableEvaluator('${m.table.id}');
    ev.setValueOf('${m.table.id}_ID',1);ev.setValueOf('${m.table.id}_COUNT',0);
    try { ev.insert(); } catch(e) { instance.returnMap.put('ERROR',e.message); }
  `;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-option-atomic-')));
  const id = store.create({ name: 'Atomic options' }).id;
  store.saveApplication(id, 0, m.definition);
  store.applyApplication(id, 1, m.document.id);
  const state = await store.startExecution(
    id,
    m.root.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending?.dialog.title).toBe('Atomic wait');
  expect(store.executionState(id, state.id, 'owner')).toEqual(state);
  const snapshot = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        rows: db
          .prepare('SELECT * FROM ' + quote(physicalTable(db, m.document.id, m.table.id)))
          .all(),
        history: db.prepare('SELECT * FROM xtea_app_history').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions').all(),
      };
    } finally {
      db.close();
    }
  };
  expect(snapshot()).toEqual({ rows: [], history: [], versions: [] });
  const done = await store.replyExecution(
    id,
    state.id,
    {
      stepId: state.pending!.stepId,
      cancel: false,
      choice: 0,
      values: {},
    },
    'owner',
  );
  expect(done.status, done.error).toBe('completed');
  expect(done.pending).toBeUndefined();
  expect(done.result?.ERROR).toBe('atomic post-wait failure');
  expect(snapshot()).toEqual({ rows: [], history: [], versions: [] });
});
