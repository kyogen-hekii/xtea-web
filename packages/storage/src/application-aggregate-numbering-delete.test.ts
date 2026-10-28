import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newTable,
  newField,
  newFunction,
  type AggregateDialog,
  type AggregateWrite,
  type ExecutionState,
  type ModelScript,
} from '@xtea/model';
import { aggregateNumberingDeleteFixture } from '../../../tests/fixtures/aggregate-numbering-delete';
import { numberingFixture } from '../../../tests/fixtures/numbering';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { AggregateFrame, stageAggregateAddition } from './application-runtime';
import { bindSession, newRuntimeSession } from './application-session';
const script = (id: string, event: string, phase: string, text: string): ModelScript => ({
  id,
  name: id,
  event,
  phase,
  text,
  attributes: {},
});
function setup(schedule = false, count = 2) {
  const f = aggregateNumberingDeleteFixture(schedule);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'r22-')));
  const id = store.create({ name: f.document.id }).id;
  const apply = () => {
    const revision = store.application(id).revision;
    store.saveApplication(id, revision, f.definition);
    store.applyApplication(id, revision + 1, f.document.id);
    return revision + 1;
  };
  apply();
  for (const key of [f.key, f.otherKey]) {
    store.writeApplicationRecord(id, 'HeaderEdit', 'create', {
      definitionRevision: 1,
      values: { ...key, TITLE: 'original' },
    });
    for (let i = 0; i < count; i++)
      store.writeApplicationRecord(id, 'LineEdit', 'create', {
        definitionRevision: 1,
        values: { ...f.rowLinks(key), TEXT: 'row ' + (i + 1) },
      });
  }
  const start = (key = f.key, parameters = {}, functionId = 'Aggregate') =>
    store.startExecution(
      id,
      functionId,
      {
        requestId: randomUUID(),
        definitionRevision: store.application(id).activeRevision!,
        parameters: { ...key, ...parameters },
      },
      'owner',
    );
  const reply = (state: ExecutionState, payload: object) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, values: {}, cancel: false, ...payload },
      'owner',
    );
  const raw = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        header: db
          .prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.header.id)))
          .all(),
        rows: db
          .prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.line.id)))
          .all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      db.close();
    }
  };
  return { ...f, store, id, apply, start, reply, raw };
}
function dialog(state: ExecutionState) {
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending!.dialog.kind, state.error).toBe('aggregate');
  return state.pending!.dialog as AggregateDialog;
}
function input(state: ExecutionState): AggregateWrite {
  const snapshot = dialog(state).snapshot;
  return {
    key: snapshot.header.key,
    revision: snapshot.revision,
    definitionRevision: snapshot.definitionRevision,
    offerRevision: snapshot.offerRevision,
    header: {},
    rows: snapshot.rows.map((row) => ({
      operation: 'update',
      key: row.key,
      revision: row.revision,
      values: {},
    })),
  };
}

test('aggregate sub-DB header or changed detail refuses save and delete before events or audit', async () => {
  for (const target of ['header', 'detail'] as const) {
    const f = setup(false, 1);
    const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
    const session = newRuntimeSession(db, f.document, 1);
    bindSession(db, session, f.document);
    const frame = new AggregateFrame(db, f.aggregate.id, f.key);
    try {
      const snapshot = frame.snapshot;
      const input: AggregateWrite = {
        key: snapshot.header.key,
        revision: snapshot.revision,
        definitionRevision: snapshot.definitionRevision,
        offerRevision: snapshot.offerRevision,
        header: {},
        rows: snapshot.rows.map((row) => ({
          operation: 'update',
          key: row.key,
          revision: row.revision,
          values: {},
        })),
      };
      const before = f.raw();
      const table = target === 'header' ? f.header : f.line;
      table.scripts.push(
        script('must-not-run', 'BU', 'BR()', "session.setAttribute('R2_LEAK','yes');"),
      );
      table.attributes.DB = 'AggregateDB';
      const error = new RegExp('AggregateDB.*' + table.id);
      expect(() => frame.write(input)).toThrow(error);
      expect(f.raw()).toEqual(before);
      expect(session.attributes.R2_LEAK).toBeUndefined();
      const deletion = {
        ...input,
        rows: input.rows.map((row) => ({ ...row, operation: 'delete' as const })),
      };
      db.exec('BEGIN IMMEDIATE');
      await expect(frame.deleteAsync(deletion, () => {})).rejects.toThrow(error);
      db.exec('ROLLBACK');
      expect(f.raw()).toEqual(before);
      expect(session.attributes.R2_LEAK).toBeUndefined();
      delete table.attributes.DB;
    } finally {
      if (db.isTransaction) db.exec('ROLLBACK');
      frame.close();
    }
  }
});

test('aggregate write and delete preflight unbound incoming graphs before header BU or detail/header BD', async () => {
  const f = setup(false, 1);
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  const session = newRuntimeSession(db, f.document, 1);
  bindSession(db, session, f.document);
  const frame = new AggregateFrame(db, f.aggregate.id, f.key);
  try {
    const snapshot = frame.snapshot;
    const input: AggregateWrite = {
      key: snapshot.header.key,
      revision: snapshot.revision,
      definitionRevision: snapshot.definitionRevision,
      offerRevision: snapshot.offerRevision,
      header: {},
      rows: snapshot.rows.map((row) => ({
        operation: 'delete',
        key: row.key,
        revision: row.revision,
        values: {},
      })),
    };
    const before = f.raw();
    f.header.scripts.push(script('forbid-bu', 'BU', 'BR()', "throw Error('HEADER BU RAN');"));
    f.header.scripts.push(script('forbid-bd', 'BD', 'BR()', "throw Error('HEADER BD RAN');"));
    f.line.scripts.push(script('forbid-bd', 'BD', 'BR()', "throw Error('DETAIL BD RAN');"));
    const incoming = newTable('IncomingGuard', 'Incoming');
    incoming.attributes.DB = 'MISSING';
    incoming.references = [
      {
        id: 'incoming',
        target: f.line.id,
        alias: 'line',
        fields: [],
        targetFields: [],
        displayFields: [],
        enforce: true,
        attributes: {},
      },
    ];
    f.document.tables.push(incoming);
    f.document.editorSystem!.subDBs.push({ id: 'MISSING', attributes: { ID: 'MISSING' } });
    expect(() => frame.write(input)).toThrow(/MISSING/);
    expect(f.raw()).toEqual(before);
    incoming.references[0]!.target = f.header.id;
    db.exec('BEGIN IMMEDIATE');
    await expect(frame.deleteAsync(input, () => {})).rejects.toThrow(/MISSING/);
    db.exec('ROLLBACK');
    expect(f.raw()).toEqual(before);
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
    frame.close();
  }
});

test('native numbers are visible before BC, parent/composite scoped, hidden, retained across CHECK/retry and never reallocated at persistence', async () => {
  for (const schedule of [false, true]) {
    const f = setup(schedule);
    const n = f.line.id + '_' + f.number;
    f.aggregate.details[0]!.scripts.push(
      script(
        'number',
        'BC',
        'BR()',
        `if(${n}.value!==3) throw Error('number missing before BC: '+${n}.value); ${f.line.id}_TEXT.value='number '+${n}.value;`,
      ),
    );
    f.aggregate.details[0]!.scripts.push(
      script(
        'late',
        'AC',
        '',
        `if(!instance.getVariant('retry')) { instance.setVariant('retry',true); ${f.line.id}_TEXT.setError('late create veto'); }`,
      ),
    );
    f.apply();
    let state = await f.start();
    const before = f.raw();
    const request = input(state);
    const rowId = randomUUID();
    request.rows.push({ operation: 'create', values: { TEXT: 'new' }, rowId });
    state = await f.reply(state, {
      action: 'aggregateRow',
      aggregate: request,
      row: { rowId, version: 1, values: { TEXT: 'new' } },
    });
    expect(dialog(state).previews[rowId]!.values[f.line.id + '.' + f.number]).toBe('3');
    request.rows.at(-1)!.values = { TEXT: 'number 3', [f.number]: '3' };
    request.offerRevision = dialog(state).snapshot.offerRevision;
    state = await f.reply(state, { action: 'check', aggregate: request });
    expect(dialog(state).message).toContain('まだ保存');
    expect(f.raw()).toEqual(before);
    state = await f.reply(state, { action: 'save', aggregate: request });
    expect(dialog(state).message).toContain('late create veto');
    expect(f.raw()).toEqual(before);
    state = await f.reply(state, { action: 'save', aggregate: request });
    expect(state.status, state.error).toBe('completed');
    expect(state.result!.RETURN_CODE).toBe('20');
    const persisted = f.store.applicationRecord(f.id, 'LineEdit', {
      ...f.rowLinks(f.key),
      [f.number]: '3',
    });
    expect(persisted.values[f.line.id + '.TEXT']).toBe('number 3');
    const other = await f.start(f.otherKey);
    const otherInput = input(other);
    otherInput.rows.push({ operation: 'create', values: { TEXT: 'different parent' } });
    const checked = await f.reply(other, { action: 'check', aggregate: otherInput });
    expect(dialog(checked).message).toContain('まだ保存');
    await f.reply(checked, { cancel: true });
  }
});

test('native draft keys roll back while independent AUTO_NUMBER remains consumed after a late create failure', async () => {
  const f = setup();
  const numbers = numberingFixture('Ledger').numbers;
  f.document.tables.push(numbers);
  f.document.attributes.NumberingTable = numbers.id;
  f.document.functions.push(newFunction('Control', numbers, 'XF200'));
  f.line.fields.push({
    ...newField('SERIAL', 'Serial'),
    attributes: { TypeOptions: 'AUTO_NUMBER(PLAIN)' },
  });
  f.aggregate.details[0]!.scripts.push(
    script(
      'late',
      'AC',
      '',
      "if(!instance.getVariant('once')) { instance.setVariant('once',true); Entries_TEXT.setError('rollback create'); }",
    ),
  );
  const revision = f.apply();
  f.store.writeApplicationRecord(f.id, 'Control', 'create', {
    definitionRevision: revision,
    values: { IDNUMBER: 'PLAIN', NRCURRENT: '1', NRNUMDIGIT: '3', TXPREFIX: 'N', FGWITHCD: 'F' },
  });
  const control = () =>
    f.store.applicationRecord(f.id, 'Control', { IDNUMBER: 'PLAIN' }).values[
      'Ledger_Control.NRCURRENT'
    ];
  let state = await f.start();
  const request = input(state);
  request.rows.push({ operation: 'create', values: { TEXT: 'new' } });
  const before = f.raw();
  state = await f.reply(state, { action: 'check', aggregate: request });
  expect(dialog(state).message).toContain('まだ保存');
  expect(f.raw()).toEqual(before);
  expect(control()).toBe('1');
  state = await f.reply(state, { action: 'save', aggregate: request });
  expect(dialog(state).message).toContain('rollback create');
  expect(f.raw().rows).toEqual(before.rows);
  const history = f.raw().history;
  expect(history.filter((row) => row.operation !== 'number-reservation')).toEqual(before.history);
  expect(history.filter((row) => row.operation === 'number-reservation')).toHaveLength(1);
  expect(control()).toBe('2');
  state = await f.reply(state, { action: 'save', aggregate: request });
  expect(state.status, state.error).toBe('completed');
  expect(
    f.store.applicationRecord(f.id, 'LineEdit', { ...f.rowLinks(f.key), POS: '3' }).values[
      'Entries.SERIAL'
    ],
  ).toBe('N002');
  expect(control()).toBe('3');
});

test('active-grid numbering excludes removed maxima and discarded previews', async () => {
  const f = setup();
  let state = await f.start();
  const request = input(state);
  request.rows[1]!.operation = 'delete';
  const rowId = randomUUID();
  request.rows.push({ operation: 'create', values: { TEXT: 'replacement' }, rowId });
  state = await f.reply(state, {
    action: 'aggregateRow',
    aggregate: request,
    row: { rowId, version: 1, values: { TEXT: 'replacement' } },
  });
  expect(dialog(state).previews[rowId]!.values['Entries.POS']).toBe('2');
  const nextId = randomUUID();
  // Discard the unsaved row; its retained VM is not part of the active grid.
  request.rows.pop();
  request.rows.push({ operation: 'create', values: { TEXT: 'second replacement' }, rowId: nextId });
  state = await f.reply(state, {
    action: 'aggregateRow',
    aggregate: request,
    row: { rowId: nextId, version: 1, values: { TEXT: 'second replacement' } },
  });
  expect(dialog(state).previews[nextId]!.values['Entries.POS']).toBe('2');
  request.rows.at(-1)!.values = { TEXT: 'second replacement', POS: '2' };
  state = await f.reply(state, { action: 'save', aggregate: request });
  expect(state.status, state.error).toBe('completed');
  expect(
    f.store.applicationRecord(f.id, 'LineEdit', { ...f.rowLinks(f.key), POS: '2' }).values[
      'Entries.TEXT'
    ],
  ).toBe('second replacement');
});

test('DELETE confirms/cancels before rules; removed detail BD/header AS then detail AD precede wildcard header BD/AD, async wait/replay and parent return 30', async () => {
  for (const schedule of [false, true]) {
    const f = setup(schedule);
    const row = f.line.id + '_' + f.number;
    const log = (value: string) =>
      `instance.setVariant('log',(instance.getVariant('log')||'')+${value}+'|');`;
    f.aggregate.details[0]!.scripts.push(
      script('bd', 'BD', 'BR()', log(`'dBD'+${row}.value`)),
      script('ad', 'AD', '', log(`'dAD'+${row}.value`)),
    );
    f.aggregate.scripts.push(script('selected', 'BD', 'AS()', log(`'hAS'+${row}.value`)));
    f.aggregate.scripts.push(
      script(
        'wild',
        'BD',
        'BR(unknown)',
        `${log("'hBD'")} var option=session.getOptionDialog(); option.addOption('Continue'); if(option.request('Header rule wait')!==0) ${f.header.id}_TITLE.setError('declined');`,
      ),
    );
    f.aggregate.scripts.push(
      script(
        'ad',
        'AD',
        'anything',
        `${log("'hAD'")} instance.returnMap.put('LOG',instance.getVariant('log'));`,
      ),
    );
    const root = newFunction('Root', f.header, 'XF000');
    root.scripts = [
      script(
        'call',
        'execute',
        '',
        `var result=session.executeFunction('Aggregate',instance.parmMap); instance.returnMap.put('CHILD_CODE',result.get('RETURN_CODE')); instance.returnMap.put('LOG',result.get('LOG'));`,
      ),
    ];
    f.document.functions.push(root);
    f.apply();
    let state = await f.start(f.key, {}, 'Root');
    const before = f.raw();
    const request = input(state);
    request.rows.forEach((row) => (row.operation = 'delete'));
    state = await f.reply(state, { action: 'delete', aggregate: request });
    expect(state.pending!.dialog.title).toBe('見出し削除の確認');
    state = await f.reply(state, { choice: 1 });
    expect(dialog(state).message).toContain('取り消し');
    expect(f.raw()).toEqual(before);
    state = await f.reply(state, { action: 'delete', aggregate: request });
    state = await f.reply(state, { choice: 0 });
    expect(state.pending!.dialog.kind, JSON.stringify(state.pending!.dialog)).toBe('option');
    expect(state.pending!.dialog.title).toBe('Header rule wait');
    expect(() => f.store.executionState(f.id, state.id, 'other')).toThrow('見つかりません');
    const waiting = state;
    state = await f.reply(state, { choice: 0 });
    expect(state.status, state.error).toBe('completed');
    expect(state.result!.CHILD_CODE).toBe('30');
    expect(state.result!.LOG).toBe('dBD1|hAS1|dBD2|hAS2|dAD1|dAD2|hAS2|hBD|hAD|');
    expect(await f.reply(waiting, { choice: 0 })).toEqual(state);
    expect(f.raw().header).toHaveLength(1);
    expect(f.raw().rows).toHaveLength(2);
    expect(f.raw().history.length - before.history.length).toBe(3);
  }
});

test('DELETE has no implicit cascade, enforces numbered restrictions and rolls back rows/audit/revisions on late header BD/AD veto', async () => {
  for (const failure of ['remaining-reference', 'BD', 'AD', 'detail-BD', 'detail-AD'] as const) {
    const f = setup();
    if (failure === 'BD' || failure === 'AD')
      f.aggregate.scripts.push(
        script(
          'veto',
          failure,
          failure === 'BD' ? 'BR(any)' : '',
          `Documents_TITLE.setError('late header veto');`,
        ),
      );
    if (failure === 'detail-BD')
      f.aggregate.details[0]!.scripts.push(
        script('veto', 'BD', 'BR()', `Entries_TEXT.setError('early veto');`),
        script('clear', 'BD', 'AR()', `Entries_TEXT.setError('');`),
      );
    if (failure === 'detail-AD')
      f.aggregate.details[0]!.scripts.push(
        script(
          'late-detail',
          'AD',
          '',
          "if(String(Entries_POS.value)==='2') Entries_TEXT.setError('late detail veto');",
        ),
      );
    f.apply();
    let state = await f.start();
    const before = f.raw();
    const request = input(state);
    if (failure !== 'remaining-reference')
      request.rows.forEach((row) => (row.operation = 'delete'));
    state = await f.reply(state, { action: 'delete', aggregate: request });
    state = await f.reply(state, { choice: 0 });
    expect(dialog(state).message).toContain(
      failure === 'remaining-reference'
        ? '参照され'
        : failure === 'detail-BD'
          ? 'early veto'
          : failure === 'detail-AD'
            ? 'late detail veto'
            : 'late header veto',
    );
    expect(f.raw()).toEqual(before);
    await f.reply(state, { cancel: true });
  }
  const f = setup();
  const state = await f.start(f.key, { DISABLED_BUTTON_LIST: '3' });
  expect(dialog(state).operations!.delete).toBe(false);
  await expect(
    Promise.resolve().then(() => f.reply(state, { action: 'delete', aggregate: input(state) })),
  ).rejects.toThrow('DELETE');
  await f.reply(state, { cancel: true });
});

test('parked DELETE rejects phantom additions and same-value delete/recreate revisions without destructive effects', async () => {
  for (const phantom of [true, false]) {
    const f = setup();
    let state = await f.start();
    const request = input(state);
    request.rows.forEach((row) => (row.operation = 'delete'));
    if (phantom)
      f.store.writeApplicationRecord(f.id, 'LineEdit', 'create', {
        definitionRevision: 1,
        values: { ...f.rowLinks(f.key), TEXT: 'phantom' },
      });
    else {
      const old = f.store.applicationRecord(f.id, 'LineEdit', request.rows[0]!.key!);
      f.store.writeApplicationRecord(f.id, 'LineEdit', 'delete', {
        definitionRevision: 1,
        key: old.key,
        revision: old.revision,
        values: {},
      });
      f.store.writeApplicationRecord(f.id, 'LineEdit', 'create', {
        definitionRevision: 1,
        values: { ...f.rowLinks(f.key), TEXT: 'row 1' },
      });
    }
    const before = f.raw();
    state = await f.reply(state, { action: 'delete', aggregate: request });
    state = await f.reply(state, { choice: 0 });
    expect(dialog(state).message).toContain('別の画面');
    expect(f.raw()).toEqual(before);
    await f.reply(state, { cancel: true });
  }
});

test('mapped groups assign consecutive native keys before BC without reserving or writing', () => {
  const f = setup(false, 0);
  f.aggregate.details[0]!.scripts.push(
    script('number', 'BC', 'BR()', "Entries_TEXT.value='mapped '+Entries_POS.value;"),
  );
  f.apply();
  const before = f.raw();
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  bindSession(db, newRuntimeSession(db, f.document, 2), f.document);
  const frame = new AggregateFrame(db, 'Aggregate', f.key);
  try {
    const added = frame.preview(() =>
      stageAggregateAddition(frame, { header: {}, rows: [] }, [
        { TEXT: 'first' },
        { TEXT: 'second' },
      ]),
    );
    expect(added.map((row) => [row.values.POS, row.values.TEXT])).toEqual([
      ['1', 'mapped 1'],
      ['2', 'mapped 2'],
    ]);
    expect(f.raw()).toEqual(before);
  } finally {
    frame.close();
  }
});

test('DELETE uses shared child checkpoints: cancellation/late veto discard only uncommitted effects', async () => {
  for (const saveChild of [true, false]) {
    const f = setup();
    const childTable = newTable('Notes', 'Notes');
    childTable.fields = [{ ...newField('ID', 'ID'), nullable: false }, newField('TEXT', 'TEXT')];
    childTable.keys = [{ type: 'PK', fields: ['ID'] }];
    f.document.tables.push(childTable);
    f.document.functions.push(newFunction('Child', childTable, 'XF200'));
    f.aggregate.scripts.push(
      script(
        'child',
        'BD',
        '',
        "instance.callFunction('Child'); Documents_TITLE.setError('after child veto');",
      ),
    );
    f.apply();
    let state = await f.start();
    const before = f.raw();
    const request = input(state);
    request.rows.forEach((row) => (row.operation = 'delete'));
    state = await f.reply(state, { action: 'delete', aggregate: request });
    state = await f.reply(state, { choice: 0 });
    expect(state.pending!.dialog.kind).toBe('record');
    state = await f.reply(
      state,
      saveChild
        ? { action: 'save', values: { 'Notes.ID': 'saved', 'Notes.TEXT': 'checkpoint' } }
        : { cancel: true },
    );
    expect(dialog(state).message).toContain('after child veto');
    const after = f.raw();
    if (saveChild) {
      expect(after.rows).toHaveLength(2); // detail deletions were committed by the shared child save.
      expect(after.header).toEqual(before.header);
      expect(after.history.length - before.history.length).toBe(3);
      const notes = f.store.applicationRecord(f.id, 'Child', { ID: 'saved' });
      expect(notes.values['Notes.TEXT']).toBe('checkpoint');
    } else expect(after).toEqual(before);
    await f.reply(state, { cancel: true });
    expect(f.raw()).toEqual(after);
  }
});

test('RV01 edited removed-row values reach BD for retained CHECK/save/DELETE and compatibility CHECK/save', async () => {
  for (const action of ['check', 'save', 'delete', 'sync-check', 'sync-save'] as const) {
    const f = setup(false, 1);
    f.aggregate.details[0]!.scripts.push(
      script(
        'protect',
        'BD',
        'BR()',
        "if(Entries_TEXT.value==='protected') Entries_TEXT.setError('edited row protected');",
      ),
      script(
        'after',
        'AD',
        '',
        "if(Entries_TEXT.value!=='allowed' || Entries_TEXT.oldValue!=='row 1') throw Error('removed row edit/oldValue lost');",
      ),
    );
    f.apply();
    const before = f.raw();
    if (action.startsWith('sync')) {
      const snapshot = f.store.applicationAggregate(f.id, 'Aggregate', f.key);
      const request: AggregateWrite = {
        key: snapshot.header.key,
        revision: snapshot.revision,
        definitionRevision: snapshot.definitionRevision,
        offerRevision: snapshot.offerRevision,
        header: {},
        rows: snapshot.rows.map((row) => ({
          operation: 'delete',
          values: { TEXT: 'protected' },
          key: row.key,
          revision: row.revision,
        })),
      };
      const run = () =>
        action === 'sync-check'
          ? f.store.writeApplicationAggregate(f.id, 'Aggregate', request, undefined, true)
          : f.store.writeApplicationAggregate(f.id, 'Aggregate', request);
      expect(run).toThrow('edited row protected');
      expect(f.raw()).toEqual(before);
      request.rows[0]!.values.TEXT = 'allowed';
      expect(run).not.toThrow();
      if (action === 'sync-check') expect(f.raw()).toEqual(before);
    } else {
      let state = await f.start();
      const request = input(state);
      request.rows[0]!.operation = 'delete';
      request.rows[0]!.values.TEXT = 'protected';
      state = await f.reply(state, { action, aggregate: request });
      if (action === 'delete') state = await f.reply(state, { choice: 0 });
      expect(dialog(state).message).toContain('edited row protected');
      expect(dialog(state).input!.rows[0]!.values.TEXT).toBe('protected');
      expect(f.raw()).toEqual(before);
      request.offerRevision = dialog(state).snapshot.offerRevision;
      request.rows[0]!.values.TEXT = 'allowed';
      state = await f.reply(state, { action, aggregate: request });
      if (action === 'delete') state = await f.reply(state, { choice: 0 });
      if (action === 'check') {
        expect(dialog(state).message).toContain('まだ保存');
        expect(f.raw()).toEqual(before);
        await f.reply(state, { cancel: true });
      } else expect(state.status, state.error).toBe('completed');
    }
  }
});

test('RV01 DELETE retains static/dynamic/protected-key offer guards before applying removed-row edits', async () => {
  for (const protection of ['static', 'dynamic', 'key'] as const) {
    const f = setup(false, 1);
    if (protection === 'static')
      f.aggregate.details[0]!.columns.find((column) => column.source === 'Entries.TEXT')!.options =
        'NON_EDITABLE';
    if (protection === 'dynamic')
      f.aggregate.details[0]!.scripts.push(
        script('disable', 'AR', 'AR()', 'Entries_TEXT.setEnabled(false);'),
      );
    f.aggregate.details[0]!.scripts.push(
      script('probe', 'BD', 'BR()', "instance.returnMap.put('BD_RAN',true);"),
    );
    f.apply();
    let state = await f.start();
    const request = input(state);
    request.rows[0]!.operation = 'delete';
    request.rows[0]!.values = protection === 'key' ? { POS: '99' } : { TEXT: 'forged' };
    const before = f.raw();
    state = await f.reply(state, { action: 'delete', aggregate: request });
    state = await f.reply(state, { choice: 0 });
    expect(dialog(state).message).toContain('変更できない');
    expect(f.raw()).toEqual(before);
    state = await f.reply(state, { cancel: true });
    expect(state.result?.BD_RAN).toBeUndefined();
  }
});

test('RV02 header BD/AS cannot clear an accumulated detail veto; AS runs but no AD or persistence follows', async () => {
  for (const clearing of ['cross-phase', 'same-phase', 'empty-string-noop'] as const) {
    const f = setup(false, 1);
    f.aggregate.details[0]!.scripts.push(
      script('early', 'BD', 'BR()', "Entries_TEXT.setError('latched detail veto');"),
    );
    if (clearing === 'same-phase')
      f.aggregate.details[0]!.scripts.push(
        script('same-group', 'BD', 'BR()', 'Entries_TEXT.setError(false);'),
      );
    f.aggregate.details[0]!.scripts.push(
      script('AD-probe', 'AD', '', "instance.returnMap.put('AD_RAN',true);"),
    );
    f.aggregate.scripts.push(
      script(
        'clear',
        'BD',
        'AS()',
        `Entries_TEXT.setError(${clearing === 'empty-string-noop' ? "''" : 'false'}); instance.returnMap.put('AS_RAN',true);`,
      ),
    );
    f.apply();
    const before = f.raw();
    let state = await f.start();
    const request = input(state);
    request.rows[0]!.operation = 'delete';
    state = await f.reply(state, { action: 'delete', aggregate: request });
    state = await f.reply(state, { choice: 0 });
    if (clearing === 'same-phase') {
      expect(state.status, JSON.stringify(state)).toBe('completed');
      expect(state.result).toMatchObject({ RETURN_CODE: '30', AS_RAN: true, AD_RAN: true });
    } else {
      expect(dialog(state).message).toContain('latched detail veto');
      expect(f.raw()).toEqual(before);
      state = await f.reply(state, { cancel: true });
      expect(state.result).toMatchObject({ AS_RAN: true });
      expect(state.result?.AD_RAN).toBeUndefined();
    }
  }
});

test('RV03 nonempty detail/empty delete queue retains active read, CHECK and preview bindings, aliases and old values', async () => {
  for (const phase of ['read', 'check', 'preview'] as const) {
    const f = setup();
    f.line.fields.push({ ...newField('SORT', 'Sort'), type: 'INTEGER', virtual: true });
    f.aggregate.details[0]!.attributes.OrderBy = 'Entries.SORT';
    const remember =
      "instance.setVariant('numberField',Entries_POS);instance.setVariant('aliasField',parent_TITLE);instance.setVariant('numberValue',String(Entries_POS.value));instance.setVariant('numberOld',String(Entries_POS.oldValue));instance.setVariant('aliasValue',String(parent_TITLE.value));";
    f.aggregate.details[0]!.scripts.push(
      script('sort', 'AR', 'AR()', 'Entries_SORT.value=-Entries_POS.value;'),
    );
    f.aggregate.scripts.push(script('remember-read', 'AR', 'AS()', remember));
    f.aggregate.details[0]!.scripts.push(
      script('remember-action', 'BU,BC', 'AS()', remember),
      script('remember-preview', 'BC', 'AR()', remember),
    );
    f.aggregate.scripts.push(
      script(
        'check-binding',
        'BD',
        'BR(native-wildcard)',
        "if(instance.getVariant('numberField')!==Entries_POS || instance.getVariant('aliasField')!==parent_TITLE || instance.getVariant('numberValue')!==String(Entries_POS.value) || instance.getVariant('numberOld')!==String(Entries_POS.oldValue) || instance.getVariant('aliasValue')!==String(parent_TITLE.value)) throw Error('active detail binding lost');instance.returnMap.put('BD_NUMBER',String(Entries_POS.value));",
      ),
    );
    f.apply();
    let state = await f.start();
    let request = input(state);
    expect(request.rows.map((row) => row.key!.POS)).toEqual(['2', '1']);
    if (phase === 'check') {
      state = await f.reply(state, { action: 'check', aggregate: request });
      expect(dialog(state).message).toContain('まだ保存');
    } else if (phase === 'preview') {
      const rowId = randomUUID();
      request.rows.push({ operation: 'create', rowId, values: { TEXT: 'draft' } });
      state = await f.reply(state, {
        action: 'aggregateRow',
        aggregate: request,
        row: { rowId, version: 1, values: { TEXT: 'draft' } },
      });
    }
    request = dialog(state).input ?? request;
    const before = f.raw();
    state = await f.reply(state, { action: 'delete', aggregate: request });
    state = await f.reply(state, { choice: 0 });
    expect(dialog(state).message).toContain('参照され');
    expect(f.raw()).toEqual(before);
    state = await f.reply(state, { cancel: true });
    expect(state.result?.BD_NUMBER).toBe(phase === 'read' ? '2' : phase === 'check' ? '1' : '3');
  }
});

test('RV03 reload to a genuinely empty collection discards the previous active detail context', async () => {
  const f = setup(false, 1);
  f.aggregate.scripts.push(
    script(
      'empty-after-reload',
      'BD',
      '',
      "if(String(Entries_POS.value)!=='0' || String(parent_TITLE.value)!=='') throw Error('previous read tail leaked');",
    ),
  );
  f.apply();
  let state = await f.start();
  const row = dialog(state).snapshot.rows[0]!;
  f.store.writeApplicationRecord(f.id, 'LineEdit', 'delete', {
    definitionRevision: 2,
    key: row.key,
    revision: row.revision,
    values: {},
  });
  state = await f.reply(state, { action: 'aggregateReload' });
  expect(dialog(state).snapshot.rows).toHaveLength(0);
  state = await f.reply(state, { action: 'delete', aggregate: input(state) });
  state = await f.reply(state, { choice: 0 });
  expect(state.status, JSON.stringify(state)).toBe('completed');
  expect(state.result?.RETURN_CODE).toBe('30');
});

test('RV04 mapped groups advance their native draft counter independently of explicit returned keys', () => {
  const f = setup();
  f.aggregate.details[0]!.scripts.push(
    script('number', 'BC', 'BR()', "Entries_TEXT.value='mapped '+Entries_POS.value;"),
  );
  f.apply();
  const before = f.raw();
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  bindSession(db, newRuntimeSession(db, f.document, 2), f.document);
  const frame = new AggregateFrame(db, 'Aggregate', f.key);
  try {
    const rows: AggregateWrite['rows'] = frame.snapshot.rows.map((row) => ({
      operation: 'update',
      values: {},
      key: row.key,
      revision: row.revision,
    }));
    const added = frame.preview(() =>
      stageAggregateAddition(frame, { header: {}, rows }, [
        { POS: '10', TEXT: 'explicit' },
        { TEXT: 'default' },
      ]),
    );
    expect(added.map((row) => [row.values.POS, row.values.TEXT])).toEqual([
      ['10', 'mapped 10'],
      ['4', 'mapped 4'],
    ]);
    expect(f.raw()).toEqual(before);
  } finally {
    frame.close();
  }
});

test('RV04 CALL_TO_ADD trusted explicit native key overrides the draft default before BC, CHECK and persistence without reservations', async () => {
  const f = setup();
  const numbers = numberingFixture('Mapped').numbers;
  f.document.tables.push(numbers);
  f.document.attributes.NumberingTable = numbers.id;
  f.document.functions.push(newFunction('Control', numbers, 'XF200'));
  f.line.fields.find((field) => field.id === 'POS')!.attributes.TypeOptions = 'AUTO_NUMBER(PLAIN)';
  const child = newFunction('ReturnNumber', f.header, 'XF000');
  child.scripts = [
    script(
      'return',
      'execute',
      '',
      "instance.returnMap.put('NATIVE','10');instance.returnMap.put('LABEL','from child');instance.returnMap.put('RETURN_CODE','10');",
    ),
  ];
  f.document.functions.push(child);
  const button = f.aggregate.buttons.length;
  f.aggregate.buttons.push({
    caption: 'Return native number',
    action: 'CALL_TO_ADD(ReturnNumber) GET_FROM(NATIVE;LABEL) GET_TO(Entries.POS;Entries.TEXT)',
    position: 3,
  });
  f.aggregate.details[0]!.scripts.push(
    script(
      'see-key',
      'BC',
      'BR()',
      "if(String(Entries_POS.value)!=='10') throw Error('trusted mapped key overwritten');Entries_TEXT.value='BC '+Entries_POS.value;",
    ),
  );
  const revision = f.apply();
  f.store.writeApplicationRecord(f.id, 'Control', 'create', {
    definitionRevision: revision,
    values: { IDNUMBER: 'PLAIN', NRCURRENT: '1', NRNUMDIGIT: '0', TXPREFIX: 'M', FGWITHCD: 'F' },
  });
  const journalPath = join(f.store.root, f.id, 'data.sqlite3.numbers');
  const journalBefore = readFileSync(journalPath);
  const before = f.raw();
  let state = await f.start();
  state = await f.reply(state, {
    action: 'aggregateAddition',
    aggregateAddition: {
      key: f.key,
      revision: dialog(state).snapshot.revision,
      action: 'call',
      button,
      draft: { header: {}, rows: input(state).rows },
    },
  });
  expect(dialog(state).message).toBe('');
  const added = dialog(state).snapshot.rowAddition!.added!;
  expect(added).toHaveLength(1);
  expect(added[0]!.values).toMatchObject({ POS: '10', TEXT: 'BC 10' });
  expect(f.raw()).toEqual(before);
  expect(readFileSync(journalPath)).toEqual(journalBefore);
  const request = dialog(state).input!;
  state = await f.reply(state, { action: 'check', aggregate: request });
  expect(dialog(state).message).toContain('まだ保存');
  expect(f.raw()).toEqual(before);
  expect(readFileSync(journalPath)).toEqual(journalBefore);
  state = await f.reply(state, { action: 'save', aggregate: dialog(state).input });
  expect(state.status, state.error).toBe('completed');
  expect(
    f.store.applicationRecord(f.id, 'LineEdit', { ...f.rowLinks(f.key), POS: '10' }).values[
      'Entries.TEXT'
    ],
  ).toBe('BC 10');
  expect(readFileSync(journalPath)).toEqual(journalBefore);
  expect(
    f.store.applicationRecord(f.id, 'Control', { IDNUMBER: 'PLAIN' }).values[
      'Mapped_Control.NRCURRENT'
    ],
  ).toBe('1');
});

test('empty header DELETE supplies initialized detail/alias bindings and wildcard script without row events', async () => {
  const f = setup(false, 0);
  f.aggregate.details[0]!.scripts.push(
    script('unexpected', 'BD,AD', '', "throw Error('empty row event');"),
  );
  f.aggregate.scripts.push(
    script(
      'empty',
      'BD',
      'AS()',
      "if(String(Entries_POS.value)!=='0' || String(parent_TITLE.value)!=='') throw Error('empty bindings: '+Entries_POS.value+'/'+parent_TITLE.value);",
    ),
  );
  f.apply();
  let state = await f.start();
  state = await f.reply(state, { action: 'delete', aggregate: input(state) });
  state = await f.reply(state, { choice: 0 });
  expect(state.status, JSON.stringify(state)).toBe('completed');
  expect(state.result!.RETURN_CODE).toBe('30');
});
