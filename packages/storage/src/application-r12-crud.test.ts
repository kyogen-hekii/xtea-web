import { test, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newFunction,
  type ExecutionState,
  type RecordDialog,
  type ScriptParameters,
} from '@xtea/model';
import { r12CrudFixture, r12TypedValues } from '../../../tests/fixtures/r12-record-crud';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

function setup(prefix = 'Crud', allTypes = false, label = 'initial') {
  const f = r12CrudFixture(prefix, allTypes);
  const scripts = f.table.scripts;
  f.table.scripts = [];
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-r12-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(id, f.seed.id, 'create', {
    definitionRevision: 1,
    values: { A: 'R', B: 'S', NAME: 'found' },
  });
  for (const [key, title] of [
    ['A', label],
    ['B', 'other'],
  ])
    store.writeApplicationRecord(id, f.form.id, 'create', {
      definitionRevision: 1,
      values: {
        ID: key!,
        LABEL: title!,
        REF_A: 'R',
        REF_B: 'S',
        EXACT: '999999999999999999.99',
        PROTECTED: 'server',
        ...(allTypes ? r12TypedValues : {}),
      },
    });
  f.table.scripts = scripts;
  store.saveApplication(id, 1, f.definition);
  store.applyApplication(id, 2, f.document.id);
  const inspect = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      const rows = db.prepare(
        'SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.table.id)) + ' ORDER BY ID',
      );
      rows.setReadBigInts(true);
      return {
        rows: rows.all(),
        log: db.prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.log.id))).all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY record_key').all(),
      };
    } finally {
      db.close();
    }
  };
  const start = (parameters: ScriptParameters = {}, functionId = f.form.id) =>
    store.startExecution(
      id,
      functionId,
      { requestId: randomUUID(), definitionRevision: 2, parameters },
      'owner',
    );
  const reply = (
    state: ExecutionState,
    action: 'save' | 'check' | 'edit' | 'delete',
    values: ScriptParameters = {},
  ) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, action, values },
      'owner',
    );
  const choice = (state: ExecutionState, yes: boolean) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, choice: yes ? 0 : 1, values: {} },
      'owner',
    );
  return { ...f, store, id, inspect, start, reply, choice, source: f.table.id + '.' };
}
function record(state: ExecutionState) {
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending!.dialog.kind).toBe('record');
  return state.pending!.dialog as RecordDialog;
}

test.each(['existing', 'absent', 'unset'] as const)(
  'RV-01 explicit ADD without initial keys runs BR and read (%s), unlike implicit creation',
  async (key) => {
    const f = setup('ExplicitAdd' + key),
      before = f.inspect();
    f.table.scripts.push({
      id: 'supply-read-key',
      name: '',
      event: 'BR',
      phase: '',
      attributes: {},
      text: `
        instance.returnMap.put('BR_COUNT',(instance.getVariant('brCount')||0)+1);
        instance.setVariant('brCount',instance.returnMap.get('BR_COUNT'));
        ${key === 'unset' ? '' : `${f.table.id}_ID.value='${key === 'existing' ? 'A' : 'absent'}';`}
      `,
    });
    f.store.saveApplication(f.id, 2, f.definition);
    f.store.applyApplication(f.id, 3, f.document.id);
    const start = (parameters: ScriptParameters) =>
      f.store.startExecution(
        f.id,
        f.form.id,
        { requestId: randomUUID(), definitionRevision: 3, parameters },
        'owner',
      );
    let state = await start({ INSTANCE_MODE: 'ADD' });
    if (key === 'existing') {
      const dialog = record(state);
      expect(dialog.mode).toBe('ADD');
      expect(dialog.values[f.source + 'ID']).toBe('A');
      expect(dialog.values[f.source + 'LABEL']).toBe('initial');
      expect(dialog.values[f.source + 'TRACE']).toBe(
        'BR|AR/BR()|AR/BR(lookup)|AR/AR(lookup)|AR/AR()|BC/BR()|BC/BR(lookup)|BC/AR(lookup)|BC/AR()',
      );
      state = await f.store.replyExecution(
        f.id,
        state.id,
        { stepId: state.pending!.stepId, cancel: true, values: {} },
        'owner',
      );
      expect(state.result?.RETURN_CODE).toBe('11');
    } else {
      expect(state.status, state.error).toBe('completed');
      expect(state.result?.RETURN_CODE).toBe('01');
    }
    expect(state.result?.BR_COUNT).toBe(1);
    expect(state.commits).toBe(0);
    expect(f.inspect()).toEqual(before);
    // No INSTANCE_MODE and no key is genuinely new input; it must not replay this BR probe.
    state = await start({});
    expect(record(state).mode).toBe('ADD');
    expect(record(state).values[f.source + 'ID']).toBeNull();
    expect(record(state).values[f.source + 'LABEL']).toBeNull();
    expect(record(state).values[f.source + 'TRACE']).toBe('BC/BR()|BC/BR(lookup)|BC/AR()');
    state = await f.store.replyExecution(
      f.id,
      state.id,
      { stepId: state.pending!.stepId, cancel: true, values: {} },
      'owner',
    );
    expect(state.result?.BR_COUNT).toBeUndefined();
    expect(state.result?.RETURN_CODE).toBe('11');
    expect(f.inspect()).toEqual(before);
  },
);

test.each([false, true])(
  'RV-02 EDIT sets 21 before BU regardless of DISPLAY child code; later child replacement=%s',
  async (laterChild) => {
    const f = setup('EditCode' + laterChild),
      before = f.inspect();
    for (const [name, code] of [
      ['DisplayChild', '10'],
      ['EditChild', '30'],
    ]) {
      const child = newFunction(name!, f.table, 'XF000');
      child.scripts = [
        {
          id: 'return-code',
          name: '',
          event: 'execute',
          phase: '',
          attributes: {},
          text: `instance.returnMap.put('RETURN_CODE','${code}');instance.returnMap.put('CHILD_PHASE','${name}');`,
        },
      ];
      f.document.functions.push(child);
    }
    f.table.scripts.push(
      {
        id: 'display-child-code',
        name: '',
        event: 'AR',
        phase: 'AR()',
        attributes: {},
        text: `
        instance.callFunction('DisplayChild');
        ${f.table.id}_TRACE.value+='|DISPLAY_CODE='+instance.returnMap.get('RETURN_CODE');
      `,
      },
      {
        id: 'edit-code-before-child',
        name: '',
        event: 'BU',
        phase: 'BR()',
        attributes: {},
        text: `
        var initial=instance.returnMap.get('RETURN_CODE');
        if(initial!=='21') throw Error('EDIT did not initialize 21 before BU: '+initial);
        var events=instance.getVariant('events');events.push('BU_INITIAL='+initial);
        ${laterChild ? "instance.callFunction('EditChild');" : ''}
        events.push('BU_AFTER='+instance.returnMap.get('RETURN_CODE'));
      `,
      },
    );
    f.store.saveApplication(f.id, 2, f.definition);
    f.store.applyApplication(f.id, 3, f.document.id);
    let state = await f.store.startExecution(
      f.id,
      f.form.id,
      { requestId: randomUUID(), definitionRevision: 3, parameters: { ID: 'A' } },
      'owner',
    );
    expect(record(state).mode).toBe('DISPLAY');
    expect(record(state).values[f.source + 'TRACE']).toContain('DISPLAY_CODE=10');
    state = await f.reply(state, 'edit');
    expect(record(state).mode).toBe('EDIT');
    expect(record(state).values[f.source + 'TRACE']).toContain(
      'BU_INITIAL=21|BU_AFTER=' + (laterChild ? '30' : '21'),
    );
    state = await f.store.replyExecution(
      f.id,
      state.id,
      { stepId: state.pending!.stepId, cancel: true, values: {} },
      'owner',
    );
    expect(state.status, state.error).toBe('completed');
    expect(state.result).toMatchObject({
      RETURN_CODE: laterChild ? '30' : '21',
      CHILD_PHASE: laterChild ? 'EditChild' : 'DisplayChild',
    });
    expect(state.commits).toBe(0);
    expect(f.inspect()).toEqual(before);
  },
);

test('R12 query/edit transitions, keyed ADD read, reference order and retained identity/oldValue', async () => {
  for (const prefix of ['CrudOrder', 'RenamedOrder']) {
    const f = setup(prefix);
    f.table.scripts.push({
      id: 'identity',
      name: '',
      event: 'AR,BU',
      phase: 'AR()',
      attributes: {},
      text: `
      var original=instance.getVariant('original');
      if (!original) instance.setVariant('original',${f.table.id}_LABEL);
      else if (original!==${f.table.id}_LABEL || original.oldValue!=='initial') throw Error('field lifetime');
    `,
    });
    f.store.saveApplication(f.id, 2, f.definition);
    f.store.applyApplication(f.id, 3, f.document.id);
    let state = await f.store.startExecution(
      f.id,
      f.form.id,
      {
        requestId: randomUUID(),
        definitionRevision: 3,
        parameters: { ID: 'A', INITIAL_MESSAGE: 'reserved', RETURN_TO: 'MENU' },
      },
      'owner',
    );
    expect(record(state).mode).toBe('DISPLAY');
    expect(record(state).message).toBe('reserved');
    expect(record(state).values[f.source + 'TRACE']).toBe(
      'BR|AR/BR()|AR/BR(lookup)|AR/AR(lookup)|AR/AR()',
    );
    state = await f.reply(state, 'edit');
    expect(record(state).values[f.source + 'TRACE']).toContain(
      'BU/BR()|BU/BR(lookup)|BU/AR(lookup)|BU/AR()',
    );
    expect(record(state).controls[f.source + 'PROTECTED']!.editable).toBe(false);
    expect(() =>
      f.reply(state, 'save', {
        [f.source + 'LABEL']: 'edited',
        [f.source + 'PROTECTED']: 'forged',
      }),
    ).toThrow('変更できない');
    expect(record(f.store.executionState(f.id, state.id, 'owner')).values[f.source + 'LABEL']).toBe(
      'initial',
    );
    state = await f.reply(state, 'save', { [f.source + 'LABEL']: 'edited' });
    expect(state.result).toMatchObject({ RETURN_CODE: '20', RETURN_TO: 'MENU', ID: 'A' });
    expect(f.inspect().rows[0]!.LABEL).toBe('edited');
    // Missing records terminate normally with source-defined 01, not a failed run.
    const missing = await f.store.startExecution(
      f.id,
      f.form.id,
      { requestId: randomUUID(), definitionRevision: 3, parameters: { ID: 'absent' } },
      'owner',
    );
    expect(missing.status, missing.error).toBe('completed');
    expect(missing.result?.RETURN_CODE).toBe('01');
  }
  const f = setup('KeyedAdd');
  const state = await f.start({ ID: 'A', INSTANCE_MODE: 'ADD' });
  expect(record(state).mode).toBe('ADD');
  expect(record(state).values[f.source + 'LABEL']).toBe('initial');
  expect(record(state).values[f.source + 'TRACE']).toContain('AR/AR()|BC/BR()');
  const duplicate = await f.reply(state, 'save');
  expect(record(duplicate).message).toContain('重複');
  await f.store.cancelExecution(f.id, state.id, 'owner');
});

test('R12 query clears read-field errors, while DISPLAY-to-EDIT keeps BU errors for correction', async () => {
  const f = setup('TransitionErrors'),
    before = f.inspect();
  f.table.scripts.push(
    {
      id: 'read-field-error',
      name: '',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `${f.table.id}_LABEL.setError('read-field diagnostic');`,
    },
    {
      id: 'edit-field-error',
      name: '',
      event: 'BU',
      phase: 'AR()',
      attributes: {},
      text: `if (${f.table.id}_LABEL.value==='initial') ${f.table.id}_LABEL.setError('edit correction required');`,
    },
  );
  f.store.saveApplication(f.id, 2, f.definition);
  f.store.applyApplication(f.id, 3, f.document.id);
  let state = await f.store.startExecution(
    f.id,
    f.form.id,
    { requestId: randomUUID(), definitionRevision: 3, parameters: { ID: 'A' } },
    'owner',
  );
  expect(record(state).controls[f.source + 'LABEL']!.error).toBe('');
  state = await f.reply(state, 'edit');
  expect(record(state).mode).toBe('EDIT');
  expect(record(state).message).toBe('edit correction required');
  expect(record(state).controls[f.source + 'LABEL']!.error).toBe('edit correction required');
  expect(f.inspect()).toEqual(before);
  state = await f.reply(state, 'save', { [f.source + 'LABEL']: 'corrected' });
  expect(state.result?.RETURN_CODE).toBe('20');
});

test('R12 function KeyFields selects uniquely, protects lookup keys and preserves closure/missing-key codes', async () => {
  const f = setup('FunctionKeys'),
    before = f.inspect();
  f.form.attributes.KeyFields = 'LABEL';
  f.store.saveApplication(f.id, 2, f.definition);
  f.store.applyApplication(f.id, 3, f.document.id);
  const start = (parameters: ScriptParameters) =>
    f.store.startExecution(
      f.id,
      f.form.id,
      { requestId: randomUUID(), definitionRevision: 3, parameters },
      'owner',
    );
  let state = await start({ LABEL: 'initial' });
  expect(record(state).values[f.source + 'ID']).toBe('A');
  const closed = await f.store.replyExecution(
    f.id,
    state.id,
    { stepId: state.pending!.stepId, cancel: true, values: {} },
    'owner',
  );
  expect(closed.result?.RETURN_CODE).toBe('00');
  for (const mode of ['EDIT', 'INQ']) {
    const missing = await start({ INSTANCE_MODE: mode });
    expect(missing.status, missing.error).toBe('completed');
    expect(missing.result?.RETURN_CODE).toBe('21');
  }
  state = await start({ LABEL: 'initial', INSTANCE_MODE: 'EDIT' });
  expect(record(state).controls[f.source + 'LABEL']!.editable).toBe(false);
  expect(() => f.reply(state, 'save', { [f.source + 'LABEL']: 'forged' })).toThrow('変更できない');
  state = await f.reply(state, 'save', { [f.source + 'EXACT']: '1.50' });
  expect(state.result).toMatchObject({ LABEL: 'initial', RETURN_CODE: '20' });
  // UPDATE preserves the input Map; it does not add a physical key the caller
  // never supplied (XF200:264–265,1695; INSERT alone exports widget keys).
  expect(state.result).not.toHaveProperty('ID');
  expect(f.inspect().rows[0]!.EXACT).toBe('1.50');
  expect(f.inspect().history).toHaveLength(before.history.length + 2);
});

test('R12 failed mandatory, size, type, scale, duplicates and references retain correctable input without audits', async () => {
  const f = setup('Validate', true),
    before = f.inspect();
  let state = await f.start();
  const values: Record<string, string | null> = {
    ID: 'C',
    LABEL: 'created',
    REF_A: 'R',
    REF_B: 'S',
    EXACT: '999999999999999999.99',
    PROTECTED: 'new',
    ...r12TypedValues,
  };
  const wire = (values: Record<string, string | null>) =>
    Object.fromEntries(Object.entries(values).map(([k, v]) => [f.source + k, v]));
  const invalid: [string, string | null][] = [
    ['LABEL', ''],
    ['LABEL', 'too long value'],
    ['ID', 'A'],
    ['LABEL', 'initial'],
    ['REF_A', 'absent'],
    ['SMALL', '32768'],
    ['INT', '2147483648'],
    ['BIG', '9223372036854775808'],
    ['BIG', '12345678901234567890'],
    ['EXACT', '1.234'],
    ['NUM', '99999999999999999.9999'],
    ['DAY', '2023-02-29'],
    ['TIME', '25:00:00'],
    ['STAMP', '2024-02-29 24:00:01'],
    ['BOOL', '0'],
    ['FIXED_BIN', 'AA=='],
    ['BIN', 'bad base64'],
    ['LONG_BIN', 'AAECAwQFBgcICQ=='],
  ];
  for (const [key, value] of invalid) {
    state = await f.reply(state, 'save', wire({ ...values, [key]: value }));
    expect(record(state).message).not.toBe('');
    expect(record(state).values[f.source + key]).toBe(value);
    expect(f.inspect()).toEqual(before);
  }
  // A partially null nullable composite key skips the reference lookup; PROMPT_LIST stays untouched.
  state = await f.reply(state, 'check', wire({ ...values, REF_A: null, REF_B: 'absent' }));
  expect(record(state).message).toContain('まだ保存していません');
  expect(f.inspect()).toEqual(before);
  state = await f.reply(state, 'save', wire(values));
  expect(state.status, state.error).toBe('completed');
  expect(state.result?.RETURN_CODE).toBe('10');
  const saved = f.inspect();
  expect(saved.rows[2]).toMatchObject({
    BIG: 9223372036854775807n,
    EXACT: values.EXACT,
    NUM: values.NUM,
    DAY: values.DAY,
    TIME: values.TIME,
    STAMP: values.STAMP,
    BOOL: 'false',
  });
  expect(Buffer.from(saved.rows[2]!.BIN as Uint8Array).toString('base64')).toBe(values.BIN);
  expect(saved.history.length).toBe(before.history.length + 2); // Record and after-event operator writes.
  expect(saved.log).toHaveLength(1);
});

test('R12 missing references expose errors before terminal rules; nullable reads preserve PROMPT_LIST', async () => {
  const f = setup('RefOrder');
  f.table.scripts.push({
    id: 'see-reference-error',
    name: '',
    event: 'BU',
    phase: 'AR()',
    attributes: {},
    text: `
    if (${f.table.id}_REF_A.value==='absent' && !${f.table.id}_REF_A.isError()) throw Error('reference error not visible');
  `,
  });
  f.store.saveApplication(f.id, 2, f.definition);
  f.store.applyApplication(f.id, 3, f.document.id);
  let state = await f.store.startExecution(
    f.id,
    f.form.id,
    {
      requestId: randomUUID(),
      definitionRevision: 3,
      parameters: { ID: 'A', INSTANCE_MODE: 'EDIT' },
    },
    'owner',
  );
  expect(record(state).values['lookup.NAME']).toBe('found');
  state = await f.reply(state, 'save', { [f.source + 'REF_A']: 'absent' });
  expect(record(state).message).toContain('参照先');
  expect(record(state).values['lookup.NAME']).toBe('found');
  state = await f.reply(state, 'check', { [f.source + 'REF_A']: null });
  expect(record(state).message).toContain('まだ保存していません');
  expect(record(state).values['lookup.NAME']).toBe('found');
  await f.store.cancelExecution(f.id, state.id, 'owner');
});

for (const operation of ['create', 'update', 'delete'] as const) {
  for (const behavior of ['afterThrow', 'afterError', 'afterClose'] as const) {
    test(`R12 ${operation} ${behavior} rolls back data, revisions, audits and after-event effects`, async () => {
      const f = setup(
        'Effects' + operation + behavior,
        false,
        operation === 'delete' ? behavior : 'initial',
      );
      const before = f.inspect();
      let state = await f.start(
        operation === 'create'
          ? {}
          : { ID: 'A', ...(operation === 'update' ? { INSTANCE_MODE: 'EDIT' } : {}) },
      );
      record(state);
      if (operation === 'delete') {
        state = await f.reply(state, 'delete');
        expect(state.pending?.dialog.kind).toBe('option');
        state = await f.choice(state, true);
      } else
        state = await f.reply(state, 'save', {
          [f.source + 'LABEL']: behavior,
          ...(operation === 'create' ? { [f.source + 'ID']: 'C' } : {}),
        });
      if (behavior === 'afterThrow') {
        expect(state.status).toBe('completed');
        expect(state.result?.RETURN_CODE).toBe('99');
        expect(state.logs.length).toBeGreaterThan(0);
      } else if (behavior === 'afterClose') {
        expect(state.status, state.error).toBe('completed');
        expect(state.result?.RETURN_CODE).toBe(
          operation === 'create' ? '11' : operation === 'update' ? '21' : '01',
        );
      } else {
        expect(record(state).message).toContain('after write field error');
        await f.store.cancelExecution(f.id, state.id, 'owner');
      }
      expect(state.commits).toBe(0);
      expect(f.inspect()).toEqual(before);
    });
  }
}

test('R12 delete with a missing required reference stops before confirmation and preserves storage', async () => {
  const f = setup('DeleteReference');
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  db.exec('DELETE FROM ' + quote(physicalTable(db, f.document.id, f.target.id)));
  db.close();
  const before = f.inspect();
  let state = await f.start({ ID: 'A' });
  expect(record(state).mode).toBe('DISPLAY');
  state = await f.reply(state, 'delete');
  expect(record(state).message).toContain('参照先');
  expect(f.inspect()).toEqual(before);
  await f.store.cancelExecution(f.id, state.id, 'owner');
});

test('R12 delete validates BD before confirmation; no/reload/replay/owner and confirmed delete are safe', async () => {
  const f = setup('DeleteConfirm'),
    before = f.inspect();
  let state = await f.start({ ID: 'A' });
  state = await f.reply(state, 'delete');
  expect(state.pending!.dialog.kind).toBe('option');
  expect(f.inspect()).toEqual(before);
  expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
  expect(() =>
    f.store.replyExecution(
      f.id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, choice: 0, values: {} },
      'other',
    ),
  ).toThrow('見つかりません');
  state = await f.choice(state, false);
  expect(record(state).message).toContain('取り消しました');
  expect(record(state).values[f.source + 'TRACE']).toContain(
    'BD/BR()|BD/BR(lookup)|BD/AR(lookup)|BD/AR()',
  );
  expect(f.inspect()).toEqual(before);
  state = await f.reply(state, 'delete');
  const input = { stepId: state.pending!.stepId, cancel: false, choice: 0, values: {} };
  state = await f.store.replyExecution(f.id, state.id, input, 'owner');
  expect(state.result?.RETURN_CODE).toBe('30');
  expect(state.commits).toBe(1);
  expect(await f.store.replyExecution(f.id, state.id, input, 'owner')).toEqual(state);
  expect(f.inspect().rows).toHaveLength(1);
  expect(f.inspect().history).toHaveLength(before.history.length + 2);
  expect(f.inspect().log[0]!.ID).toBe('AD');
});

for (const operation of ['update', 'delete'] as const) {
  test(`R12 stale ${operation} cannot overwrite child-committed data or its audit`, async () => {
    const f = setup('Concurrent' + operation),
      before = f.inspect();
    const child = newFunction('Mutator', f.table, 'XF000');
    child.scripts = [
      {
        id: 'mutate',
        name: '',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `
      var op=instance.createTableOperator('Update','${f.table.id}');
      op.addKeyValue('ID','A'); op.addValue('LABEL','child saved'); op.execute(); instance.commit();
    `,
      },
    ];
    f.document.functions.push(child);
    f.table.scripts.push({
      id: 'child-call',
      name: '',
      event: operation === 'update' ? 'BU' : 'BD',
      phase: 'AR()',
      attributes: {},
      text: `
      if (${f.table.id}_LABEL.value==='parent saved' || '${operation}'==='delete') instance.callFunction('Mutator');
    `,
    });
    f.store.saveApplication(f.id, 2, f.definition);
    f.store.applyApplication(f.id, 3, f.document.id);
    let state = await f.store.startExecution(
      f.id,
      f.form.id,
      {
        requestId: randomUUID(),
        definitionRevision: 3,
        parameters: { ID: 'A', ...(operation === 'update' ? { INSTANCE_MODE: 'EDIT' } : {}) },
      },
      'owner',
    );
    state = await f.reply(
      state,
      operation === 'update' ? 'save' : 'delete',
      operation === 'update' ? { [f.source + 'LABEL']: 'parent saved' } : {},
    );
    if (operation === 'delete') state = await f.choice(state, true);
    expect(state.status).toBe('completed');
    expect(state.result?.RETURN_CODE).toBe('99');
    expect(state.logs.join('\n')).toContain('子の処理でレコード');
    expect(state.commits).toBe(1);
    const after = f.inspect();
    expect(after.rows[0]!.LABEL).toBe('child saved');
    expect(after.rows).toHaveLength(2);
    expect(after.history).toHaveLength(before.history.length + 1);
    expect(after.log).toEqual([]);
  });
}

test('R12 after-write validation permits correction; check-only rolls back before-event operator effects', async () => {
  const f = setup('CorrectAfter'),
    before = f.inspect();
  f.table.scripts.push({
    id: 'preview-effect',
    name: '',
    event: 'BU',
    phase: 'AR()',
    attributes: {},
    text: `
    if (${f.table.id}_LABEL.value==='preview') {
      var op=instance.createTableOperator('Insert','${f.log.id}');op.addValue('ID','PREVIEW');op.execute();
    }
  `,
  });
  f.store.saveApplication(f.id, 2, f.definition);
  f.store.applyApplication(f.id, 3, f.document.id);
  let state = await f.store.startExecution(
    f.id,
    f.form.id,
    {
      requestId: randomUUID(),
      definitionRevision: 3,
      parameters: { ID: 'A', INSTANCE_MODE: 'EDIT' },
    },
    'owner',
  );
  state = await f.reply(state, 'check', { [f.source + 'LABEL']: 'preview' });
  expect(record(state).message).toContain('まだ保存していません');
  expect(f.inspect()).toEqual(before);
  state = await f.reply(state, 'save', { [f.source + 'LABEL']: 'afterError' });
  expect(record(state).message).toContain('after write field error');
  expect(record(state).values[f.source + 'LABEL']).toBe('afterError');
  expect(f.inspect()).toEqual(before);
  state = await f.reply(state, 'save', { [f.source + 'LABEL']: 'corrected' });
  expect(state.result?.RETURN_CODE).toBe('20');
  expect(f.inspect().rows[0]!.LABEL).toBe('corrected');
  expect(f.inspect().history).toHaveLength(before.history.length + 2);
  expect(f.inspect().log).toHaveLength(1);
});

test('R12 before-write closure is a normal parent-child cancellation with no write or commit', async () => {
  const f = setup('BeforeClose'),
    before = f.inspect();
  let state = await f.start({}, f.root.id);
  state = await f.reply(state, 'save', { [f.source + 'LABEL']: 'beforeClose' });
  expect(state.status, state.error).toBe('completed');
  expect(state.result).toMatchObject({ RETURN_CODE: '21' });
  // XF200.cancelWithMessage displays the diagnostic without adding a return key.
  expect(state.result?.RETURN_MESSAGE).toBeUndefined();
  expect(state.logs).toContain('before write closure');
  expect(state.commits).toBe(0);
  expect(f.inspect()).toEqual(before);
});
