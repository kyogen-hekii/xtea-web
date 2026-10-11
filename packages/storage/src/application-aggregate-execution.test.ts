import { test, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newFunction,
  newField,
  newDetail,
  type AggregateDialog,
  type AggregateWrite,
  type ExecutionState,
} from '@xtea/model';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

function setup(prefix = 'Atomic') {
  const definition = headerDetailFixture(prefix);
  const document = definition.documents[0]!;
  const fn = document.functions.find((fn) => fn.type === 'XF310')!;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-aggregate-run-')));
  const id = store.create({ name: prefix }).id;
  const apply = () => {
    const revision = store.application(id).revision;
    store.saveApplication(id, revision, definition);
    store.applyApplication(id, revision + 1, prefix);
    return revision + 1;
  };
  const revision = apply();
  store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
    definitionRevision: revision,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'before' },
  });
  for (const seq of ['1', '2'])
    store.writeApplicationRecord(id, prefix + '_TASK_EDIT', 'create', {
      definitionRevision: revision,
      values: { YEAR: '2026', OWNER: 'A', SEQ: seq, LABEL: 'before ' + seq },
    });
  const raw = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        header: db
          .prepare('SELECT * FROM ' + quote(physicalTable(db, prefix, document.tables[0]!.id)))
          .all(),
        rows: db
          .prepare(
            'SELECT * FROM ' +
              quote(physicalTable(db, prefix, document.tables[1]!.id)) +
              ' ORDER BY SEQ',
          )
          .all(),
        notes: db
          .prepare(
            'SELECT * FROM ' +
              quote(physicalTable(db, prefix, document.tables[2]!.id)) +
              ' ORDER BY DAY',
          )
          .all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      db.close();
    }
  };
  const start = (functionId = fn.id, rev = store.application(id).activeRevision!) =>
    store.startExecution(
      id,
      functionId,
      {
        requestId: randomUUID(),
        definitionRevision: rev,
        parameters: { TENANT: '2026', CODE: 'A' },
      },
      'owner',
    );
  const send = (
    state: ExecutionState,
    aggregate: AggregateWrite,
    action: 'save' | 'check' = 'save',
  ) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, action, aggregate, values: {} },
      'owner',
    );
  return { store, id, prefix, definition, document, fn, apply, raw, start, send };
}
function dialog(state: ExecutionState): AggregateDialog {
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending!.dialog.kind).toBe('aggregate');
  return state.pending!.dialog as AggregateDialog;
}
function input(state: ExecutionState): AggregateWrite {
  const snapshot = dialog(state).snapshot;
  return {
    key: snapshot.header.key,
    revision: snapshot.revision,
    definitionRevision: snapshot.definitionRevision,
    header: {},
    rows: snapshot.rows.map((row) => ({
      operation: 'update',
      key: row.key,
      revision: row.revision,
      values: {},
    })),
  };
}

test('ordinary XF310 and common child retain CHECK, interactive rule waits, old values and reply replay with mixed changes', async () => {
  for (const prefix of ['Atomic', 'Unrelated']) {
    const f = setup(prefix);
    f.fn.scripts.push({
      id: 'wait',
      name: '',
      event: 'BU',
      phase: 'AR()',
      attributes: {},
      text: `
      if(${prefix}_PROJECT_TITLE.oldValue!=='before') throw Error('old header changed');
      if(${prefix}_PROJECT_TITLE.value==='after' && !instance.getVariant('confirmed')) {
        var option=session.getOptionDialog(); option.addOption('Continue');
        if(option.request('Rule confirmation')!==0) ${prefix}_PROJECT_TITLE.setError('confirmation declined');
        else instance.setVariant('confirmed',true);
      }`,
    });
    const root = newFunction(prefix + '_ROOT', f.document.tables[0]!, 'XF000');
    root.scripts = [
      {
        id: 'call',
        name: '',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `instance.callFunction('${f.fn.id}');`,
      },
    ];
    f.document.functions.push(root);
    const rev = f.apply();
    const before = f.raw();
    const state = await f.start(prefix === 'Atomic' ? f.fn.id : root.id, rev);
    const request = input(state);
    request.header = { TITLE: 'after' };
    request.rows[0]!.values = { LABEL: 'changed' };
    request.rows[1]!.operation = 'delete';
    request.rows.push({ operation: 'create', values: { SEQ: '3', LABEL: 'new' } });
    const waiting = await f.send(state, request, 'check');
    expect(waiting.pending!.dialog.kind, waiting.pending!.dialog.message).toBe('option');
    const checked = await f.store.replyExecution(
      f.id,
      waiting.id,
      { stepId: waiting.pending!.stepId, cancel: false, choice: 0, values: {} },
      'owner',
    );
    expect(dialog(checked).message).toContain('まだ保存していません');
    expect(dialog(checked).input).toEqual(request);
    expect(f.raw()).toEqual(before);
    expect(() => f.store.executionState(f.id, state.id, 'stranger')).toThrow('見つかりません');
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(checked);
    const saved = await f.send(checked, request);
    expect(saved.status, saved.error).toBe('completed');
    expect(saved.result!.RETURN_CODE).toBe('20');
    const after = f.raw();
    expect(after.header[0]!.TITLE).toBe('after');
    expect(after.rows.map((row) => [String(row.SEQ), row.LABEL])).toEqual([
      ['1', 'changed'],
      ['3', 'new'],
    ]);
    expect(after.history.length - before.history.length).toBe(4);
    expect(await f.send(checked, request)).toEqual(saved);
    expect(f.raw()).toEqual(after);
  }
});

test('a child save checkpoints before later-row failure; uncommitted aggregate writes roll back and correction retries the held VM', async () => {
  const f = setup('Children');
  const child = newFunction('ChildEdit', f.document.tables[2]!, 'XF200');
  f.document.functions.push(child);
  f.fn.scripts.push({
    id: 'child',
    name: '',
    event: 'BU',
    phase: 'AR()',
    attributes: {},
    text: `if(Children_PROJECT_TITLE.value==='with child') { instance.callFunction('ChildEdit'); }`,
  });
  f.fn.details[0]!.scripts.push({
    id: 'later',
    name: '',
    event: 'AU',
    phase: '',
    attributes: {},
    text: `if(String(Children_TASK_SEQ.value)==='2' && Children_TASK_LABEL.value==='reject') throw Error('later row failure');`,
  });
  f.apply();
  const before = f.raw();
  const state = await f.start();
  const request = input(state);
  request.header = { TITLE: 'with child' };
  request.rows[1]!.values = { LABEL: 'reject' };
  const waiting = await f.send(state, request);
  expect(waiting.status, waiting.error || JSON.stringify(waiting.result)).toBe('waiting');
  expect(waiting.pending!.dialog.kind, waiting.pending!.dialog.message || waiting.error).toBe(
    'record',
  );
  const rejected = await f.store.replyExecution(
    f.id,
    waiting.id,
    {
      stepId: waiting.pending!.stepId,
      cancel: false,
      action: 'save',
      values: {
        'Children_NOTE.DAY': '2026-10-01',
        'Children_NOTE.REF': 'A',
        'Children_NOTE.TEXT': 'child checkpoint',
      },
    },
    'owner',
  );
  expect(dialog(rejected).message).toContain('later row failure');
  const checkpoint = f.raw();
  expect(checkpoint.header).toEqual(before.header);
  expect(checkpoint.rows).toEqual(before.rows);
  expect(checkpoint.notes).toMatchObject([{ TEXT: 'child checkpoint' }]);
  expect(checkpoint.history.length).toBe(before.history.length + 1);
  expect(checkpoint.versions.length).toBe(before.versions.length + 1);
  const corrected = structuredClone(request);
  corrected.header = { TITLE: 'corrected' };
  corrected.rows[1]!.values = { LABEL: 'corrected' };
  const checked = await f.send(rejected, corrected, 'check');
  expect(f.raw()).toEqual(checkpoint);
  const saved = await f.send(checked, corrected);
  expect(saved.status, saved.error).toBe('completed');
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  expect(
    db
      .prepare(
        'SELECT COUNT(*) AS n FROM ' + quote(physicalTable(db, f.prefix, f.document.tables[2]!.id)),
      )
      .get()!.n,
  ).toBe(1);
  db.close();
});

test('parked ordinary aggregate detects collection races and reload/cancel restores the current baseline', async () => {
  const f = setup('Race');
  const first = await f.start();
  const request = input(first);
  request.header = { TITLE: 'unsaved' };
  f.store.writeApplicationRecord(
    f.id,
    'Race_TASK_EDIT',
    'create',
    {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: '3', LABEL: 'other editor' },
    },
    'other',
  );
  const conflict = await f.send(first, request);
  expect(dialog(conflict).message).toContain('別の画面');
  expect(dialog(conflict).input!.header.TITLE).toBe('unsaved');
  const reloaded = await f.store.replyExecution(
    f.id,
    conflict.id,
    { stepId: conflict.pending!.stepId, cancel: false, action: 'aggregateReload', values: {} },
    'owner',
  );
  expect(dialog(reloaded).snapshot.rows).toHaveLength(3);
  expect(dialog(reloaded).input).toBeUndefined();
  const before = f.raw();
  const cancelled = await f.store.replyExecution(
    f.id,
    reloaded.id,
    { stepId: reloaded.pending!.stepId, cancel: true, values: {} },
    'owner',
  );
  expect(cancelled.status, cancelled.error).toBe('completed');
  expect(cancelled.result!.RETURN_CODE).toBe('21');
  expect(f.raw()).toEqual(before);
});

test('source validation checks every current row before header AS and defers detail AS until the clean boundary', async () => {
  const f = setup('Order');
  f.fn.scripts.push(
    {
      id: 'header-first',
      name: '',
      event: 'BU',
      phase: 'BR()',
      attributes: {},
      text: `instance.setVariant('order','H;');`,
    },
    {
      id: 'header-summary',
      name: '',
      event: 'BU',
      phase: 'AS()',
      attributes: {},
      text: `Order_PROJECT_TITLE.setWarning(instance.getVariant('order'));`,
    },
  );
  f.fn.details[0]!.scripts.push(
    {
      id: 'row-check',
      name: '',
      event: 'BU',
      phase: 'BR()',
      attributes: {},
      text: `instance.setVariant('order',instance.getVariant('order')+'R'+Order_TASK_SEQ.value+';'); if(Order_TASK_LABEL.value==='bad') Order_TASK_LABEL.setError('row error');`,
    },
    {
      id: 'row-summary',
      name: '',
      event: 'BU',
      phase: 'AS()',
      attributes: {},
      text: `Order_TASK_COST.setWarning('detail AS ran');`,
    },
  );
  f.apply();
  const state = await f.start();
  const request = input(state);
  request.rows[0]!.values = { LABEL: 'bad' };
  const rejected = await f.send(state, request, 'check');
  expect(dialog(rejected).message).toContain('row error');
  expect(dialog(rejected).snapshot.header.fieldStates!['Order_PROJECT.TITLE']!.warning).toBe(
    'H;R1;R2;',
  );
  expect(
    dialog(rejected).snapshot.rows.every(
      (row) => row.fieldStates!['Order_TASK.COST']!.warning === '',
    ),
  ).toBe(true);
  request.rows[0]!.values = { LABEL: 'good' };
  const checked = await f.send(rejected, request, 'check');
  expect(
    dialog(checked).snapshot.rows.every(
      (row) => row.fieldStates!['Order_TASK.COST']!.warning === 'detail AS ran',
    ),
  ).toBe(true);
  await f.store.cancelExecution(f.id, checked.id, 'owner');
});

test('post-summary composite unique checks reject collisions and permit replacement of a removed detail; sync CHECK leaves rows/audit/revisions unchanged', () => {
  const f = setup('Unique');
  f.document.tables[1]!.keys.push({ type: 'SK', fields: ['YEAR', 'OWNER', 'LABEL'] });
  f.fn.details[0]!.scripts.push({
    id: 'collision',
    name: '',
    event: 'BC',
    phase: 'AS()',
    attributes: {},
    text: `if(Unique_TASK_LABEL.value==='collision one' || Unique_TASK_LABEL.value==='collision two') Unique_TASK_LABEL.value='collision';`,
  });
  const rev = f.apply();
  const snapshot = f.store.applicationAggregate(f.id, f.fn.id, { TENANT: '2026', CODE: 'A' });
  const request: AggregateWrite = {
    definitionRevision: rev,
    key: snapshot.header.key,
    revision: snapshot.revision,
    header: {},
    rows: snapshot.rows.map((row) => ({
      operation: 'update',
      key: row.key,
      revision: row.revision,
      values: {},
    })),
  };
  request.rows.push(
    { operation: 'create', values: { SEQ: '3', LABEL: 'collision one' } },
    { operation: 'create', values: { SEQ: '4', LABEL: 'collision two' } },
  );
  const before = f.raw();
  expect(() => f.store.writeApplicationAggregate(f.id, f.fn.id, request, undefined, true)).toThrow(
    '重複',
  );
  expect(f.raw()).toEqual(before);
  request.rows.splice(2);
  request.rows[1]!.operation = 'delete';
  request.rows.push({ operation: 'create', values: { SEQ: '3', LABEL: 'before 2' } });
  expect(f.store.writeApplicationAggregate(f.id, f.fn.id, request, undefined, true)).toEqual({
    checked: true,
  });
  expect(f.raw()).toEqual(before);
  expect(f.store.writeApplicationAggregate(f.id, f.fn.id, request).updated).toBe(true);
  expect(f.raw().rows.map((row) => String(row.SEQ))).toEqual(['1', '3']);
});

test('evaluated reference predicate membership is guarded without replaying read rules', () => {
  const f = setup('Predicate');
  const tasks = f.document.tables[1]!;
  tasks.fields.push({ ...newField('LOOKUP', '分類日'), type: 'DATE', size: 10 });
  tasks.references.push({
    id: 'lookup',
    alias: 'lookup',
    target: f.document.tables[2]!.id,
    fields: ['LOOKUP'],
    targetFields: ['DAY'],
    displayFields: ['TEXT'],
    enforce: false,
    attributes: {},
  });
  const field = { source: tasks.id + '.LOOKUP', caption: '', options: '', visible: true };
  f.document.functions.find((fn) => fn.id === 'Predicate_TASK_EDIT')!.fields.push(field);
  f.fn.details[0]!.columns.push(field, {
    source: 'lookup.TEXT',
    caption: '',
    options: '',
    visible: true,
  });
  f.fn.details[0]!.filters = [
    { source: 'lookup.TEXT', caption: '', options: 'EQ,VALUE(visible)', visible: true },
  ];
  const rev = f.apply();
  for (const seq of ['1', '2']) {
    const day = '2026-10-0' + seq;
    f.store.writeApplicationRecord(f.id, 'Predicate_NOTE_EDIT', 'create', {
      definitionRevision: rev,
      values: { DAY: day, REF: 'A', TEXT: seq === '1' ? 'visible' : 'hidden' },
    });
    const row = f.store.applicationRecord(f.id, 'Predicate_TASK_EDIT', {
      YEAR: '2026',
      OWNER: 'A',
      SEQ: seq,
    });
    f.store.writeApplicationRecord(f.id, 'Predicate_TASK_EDIT', 'update', {
      definitionRevision: rev,
      key: row.key,
      revision: row.revision,
      values: { LOOKUP: day },
    });
  }
  const offered = f.store.applicationAggregate(f.id, f.fn.id, { TENANT: '2026', CODE: 'A' });
  expect(offered.rows.map((row) => row.key.SEQ)).toEqual(['1']);
  const note = f.store.applicationRecord(f.id, 'Predicate_NOTE_EDIT', { DAY: '2026-10-02' });
  f.store.writeApplicationRecord(f.id, 'Predicate_NOTE_EDIT', 'update', {
    definitionRevision: rev,
    key: note.key,
    revision: note.revision,
    values: { TEXT: 'visible' },
  });
  const request: AggregateWrite = {
    definitionRevision: rev,
    key: offered.header.key,
    revision: offered.revision,
    header: {},
    rows: offered.rows.map((row) => ({
      operation: 'update',
      key: row.key,
      revision: row.revision,
      values: {},
    })),
  };
  expect(() => f.store.writeApplicationAggregate(f.id, f.fn.id, request)).toThrow('別の画面');
  const fresh = f.store.applicationAggregate(f.id, f.fn.id, offered.header.key);
  expect(fresh.rows).toHaveLength(2);
});

test('shared CHECK rolls back rule business/session effects and a successful save publishes them exactly once', async () => {
  const f = setup('Effects');
  f.fn.scripts.push({
    id: 'effect',
    name: '',
    event: 'BU',
    phase: 'AR()',
    attributes: {},
    text: `
    if(Effects_PROJECT_TITLE.value==='saved') { session.setAttribute('AggregateSaved','yes');
    var op=instance.createTableOperator('Insert','Effects_NOTE'); op.addValue('DAY','2026-10-01'); op.addValue('REF','A'); op.addValue('TEXT','side effect'); op.execute(); }`,
  });
  f.apply();
  const state = await f.start();
  const request = input(state);
  request.header = { TITLE: 'saved' };
  const before = f.raw();
  const checked = await f.send(state, request, 'check');
  expect(dialog(checked).message).toContain('まだ保存していません');
  expect(f.raw()).toEqual(before);
  expect(
    f.store.activeApplication(f.id, 'owner').session.attributes.AggregateSaved,
  ).toBeUndefined();
  const saved = await f.send(checked, request);
  expect(saved.status, saved.error).toBe('completed');
  expect(f.store.activeApplication(f.id, 'owner').session.attributes.AggregateSaved).toBe('yes');
  expect(
    f.store.applicationRecord(f.id, 'Effects_NOTE_EDIT', { DAY: '2026-10-01' }).values[
      'Effects_NOTE.TEXT'
    ],
  ).toBe('side effect');
});

test('the same aggregate engine edits a heterogeneous date-key detail and enforces length/type/link/PK constraints', async () => {
  const f = setup('DateSchema');
  const notes = f.document.tables[2]!;
  f.fn.details = [
    {
      ...newDetail('notes', f.document.tables[0]!, notes),
      headerFields: ['CODE'],
      keyFields: ['REF', 'DAY'],
    },
  ];
  const rev = f.apply();
  f.store.writeApplicationRecord(f.id, 'DateSchema_NOTE_EDIT', 'create', {
    definitionRevision: rev,
    values: { DAY: '2026-10-01', REF: 'A', TEXT: 'before' },
  });
  const state = await f.start();
  const request = input(state);
  request.rows[0]!.values = { TEXT: 'after' };
  request.rows.push({ operation: 'create', values: { DAY: 'not-a-date', TEXT: 'new' } });
  const invalidType = await f.send(state, request, 'check');
  expect(dialog(invalidType).message).toMatch(/型|形式/);
  request.rows[1]!.values = { DAY: '2026-10-02', TEXT: 'x'.repeat(501) };
  const invalidLength = await f.send(invalidType, request, 'check');
  expect(dialog(invalidLength).message).toMatch(/桁|長|文字/);
  request.rows[1]!.values = { DAY: '2026-10-02', REF: 'B', TEXT: 'new' };
  const invalidLink = await f.send(invalidLength, request, 'check');
  expect(dialog(invalidLink).message).toMatch(/見出し|対応/);
  request.rows[1]!.values = { DAY: '2026-10-02', TEXT: 'new' };
  request.rows[0]!.values = { DAY: '2026-10-03' };
  const invalidKey = await f.send(invalidLink, request, 'check');
  expect(dialog(invalidKey).message).toMatch(/変更できない|主キー/);
  request.rows[0]!.values = { TEXT: 'after' };
  const saved = await f.send(invalidKey, request);
  expect(saved.status, saved.error).toBe('completed');
  expect(
    f.store.applicationRecord(f.id, 'DateSchema_NOTE_EDIT', { DAY: '2026-10-01' }).values[
      'DateSchema_NOTE.TEXT'
    ],
  ).toBe('after');
  expect(
    f.store.applicationRecord(f.id, 'DateSchema_NOTE_EDIT', { DAY: '2026-10-02' }).values[
      'DateSchema_NOTE.REF'
    ],
  ).toBe('A');
});

test('the compatibility row-preview adapter never commits BC business/session effects before the atomic save', () => {
  const f = setup('PreviewEffects');
  f.fn.details[0]!.scripts.push({
    id: 'preview-effect',
    name: '',
    event: 'BC',
    phase: 'AR()',
    attributes: {},
    text: `session.setAttribute('PreviewEffect','saved'); var op=instance.createTableOperator('Insert','PreviewEffects_NOTE'); op.addValue('DAY','2026-10-03'); op.addValue('REF','A'); op.addValue('TEXT','BC effect'); op.execute();`,
  });
  const rev = f.apply();
  const snapshot = f.store.applicationAggregate(
    f.id,
    f.fn.id,
    { TENANT: '2026', CODE: 'A' },
    'owner',
  );
  const before = f.raw();
  const rowId = randomUUID();
  f.store.previewAggregateRow(
    f.id,
    f.fn.id,
    {
      key: snapshot.header.key,
      revision: snapshot.revision,
      rowId,
      version: 1,
      values: { SEQ: '3', LABEL: 'new' },
    },
    'owner',
  );
  expect(f.raw()).toEqual(before);
  expect(f.store.activeApplication(f.id, 'owner').session.attributes.PreviewEffect).toBeUndefined();
  const request: AggregateWrite = {
    key: snapshot.header.key,
    revision: snapshot.revision,
    definitionRevision: rev,
    header: {},
    rows: [
      ...snapshot.rows.map((row) => ({
        operation: 'update' as const,
        key: row.key,
        revision: row.revision,
        values: {},
      })),
      { operation: 'create', rowId, values: { SEQ: '3', LABEL: 'new' } },
    ],
  };
  expect(f.store.writeApplicationAggregate(f.id, f.fn.id, request, 'owner', true)).toEqual({
    checked: true,
  });
  expect(f.raw()).toEqual(before);
  expect(f.store.writeApplicationAggregate(f.id, f.fn.id, request, 'owner').updated).toBe(true);
  expect(f.raw().notes).toHaveLength(1);
  expect(f.store.activeApplication(f.id, 'owner').session.attributes.PreviewEffect).toBe('saved');
});

test('a parked aggregate cannot overwrite concurrent session attributes; cancel preserves them and reload rebases before saving', async () => {
  for (const action of ['cancel', 'reload']) {
    const f = setup('SessionRace');
    f.document.tables[2]!.scripts.push({
      id: 'external',
      name: '',
      event: 'AC',
      phase: '',
      attributes: {},
      text: `session.setAttribute('External','yes');`,
    });
    f.fn.scripts.push({
      id: 'own',
      name: '',
      event: 'BU',
      phase: 'AR()',
      attributes: {},
      text: `if(SessionRace_PROJECT_TITLE.value==='saved') session.setAttribute('AggregateSaved','yes');`,
    });
    const rev = f.apply();
    const first = await f.start();
    f.store.writeApplicationRecord(
      f.id,
      'SessionRace_NOTE_EDIT',
      'create',
      { definitionRevision: rev, values: { DAY: '2026-10-01', REF: 'A', TEXT: 'concurrent' } },
      'owner',
    );
    const request = input(first);
    request.header = { TITLE: 'saved' };
    const conflict = await f.send(first, request);
    expect(dialog(conflict).message).toContain('セッション');
    expect(f.raw().header[0]!.TITLE).toBe('before');
    if (action === 'cancel') {
      await f.store.cancelExecution(f.id, conflict.id, 'owner');
      expect(f.store.activeApplication(f.id, 'owner').session.attributes).toMatchObject({
        External: 'yes',
      });
      expect(
        f.store.activeApplication(f.id, 'owner').session.attributes.AggregateSaved,
      ).toBeUndefined();
    } else {
      const reloaded = await f.store.replyExecution(
        f.id,
        conflict.id,
        { stepId: conflict.pending!.stepId, cancel: false, action: 'aggregateReload', values: {} },
        'owner',
      );
      const corrected = input(reloaded);
      corrected.header = { TITLE: 'saved' };
      const saved = await f.send(reloaded, corrected);
      expect(saved.status, saved.error).toBe('completed');
      expect(f.store.activeApplication(f.id, 'owner').session.attributes).toMatchObject({
        External: 'yes',
        AggregateSaved: 'yes',
      });
    }
  }
});
