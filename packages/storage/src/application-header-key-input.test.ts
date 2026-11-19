import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newField,
  newTable,
  type ExecutionReply,
  type ExecutionState,
  type ScriptParameters,
} from '@xtea/model';
import {
  headerAddMapCase,
  headerExecutionFixture,
  headerRule,
} from '../../../tests/fixtures/header-execution';
import { headerReadCountNativeXml } from '../../../tests/fixtures/header-read-count';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { ProjectStore } from './index';
import {
  acceptedHeaderKeys,
  headerKeyDialogFields,
  headerKeyFields,
  missingHeaderKey,
  suppliedHeaderKeys,
  validateHeaderKeyDialogValue,
} from './application-header-key-input';

// XFUtility:360–372,843–888; XF300:1269–1280. No coercive isNull/string-zero test.
const numericTypes = [
  'SMALLINT',
  'INTEGER',
  'BIGINT',
  'DECIMAL',
  'NUMERIC',
  'DOUBLE',
  'FLOAT',
  'DOUBLE PRECISION',
  'REAL',
];
const textTypes = [
  'CHAR',
  'VARCHAR',
  'LONG VARCHAR',
  'TEXT',
  'DATE',
  'TIME',
  'TIMESTAMP',
  'DATETIME',
  'TIMETZ',
  'TIMESTAMPTZ',
  'BOOLEAN',
  'CHAR FOR BIT DATA',
  'VARCHAR FOR BIT DATA',
  'LONG VARCHAR FOR BIT DATA',
];
const binaryTypes = ['BINARY', 'VARBINARY', 'BLOB', 'BYTEA', 'CLOB'];
for (const type of [...numericTypes, ...textTypes, ...binaryTypes]) {
  const number = numericTypes.includes(type);
  const text = textTypes.includes(type);
  test.each([
    ['absent', undefined, true],
    ['NULL (checked separately)', null, false],
    ['empty string', '', text],
    ['whitespace', '  ', false],
    ['string zero', '0', false],
    ['integer zero', 0, number],
    ['decimal zero', 0.0, number],
    ['negative zero', -0, number],
    ['nonzero', 4, false],
    ['exact Long zero', { $xteaLong: '0' }, false],
  ])('typed admission ' + type + ': %s', (_name, value, missing) => {
    const field = { ...newField('K', 'キー'), type };
    expect(missingHeaderKey(field, value)).toBe(missing);
    if (value === null)
      expect(() => suppliedHeaderKeys(newTable('T', 'T'), [field], { K: null })).toThrow('NULL');
  });
}

test('qualified presence wins over bare value, NULL cannot fall back, one missing composite part prompts', () => {
  const m = headerExecutionFixture();
  const fields = headerKeyFields(m.header, m.table);
  expect(
    suppliedHeaderKeys(m.table, fields, { TENANT: 7, CODE: 'A', [m.table.id + '.TENANT']: 0 }),
  ).toEqual({ key: { CODE: 'A' }, required: true });
  for (const id of ['TENANT', 'CODE']) {
    expect(() =>
      suppliedHeaderKeys(m.table, fields, { TENANT: 7, CODE: 'A', [m.table.id + '.' + id]: null }),
    ).toThrow('NULL');
    expect(() => suppliedHeaderKeys(m.table, fields, { TENANT: 7, CODE: 'A', [id]: null })).toThrow(
      'NULL',
    );
    const parameters: ScriptParameters = { TENANT: 7, CODE: 'A' };
    delete parameters[id];
    expect(suppliedHeaderKeys(m.table, fields, parameters).required).toBe(true);
  }
  for (const value of [{}, [], true, Infinity, NaN]) {
    if (value === true) continue; // Existing scalar Boolean admission is unchanged.
    expect(() => suppliedHeaderKeys(m.table, fields, { TENANT: value, CODE: 'A' })).toThrow();
  }
});

test('dialog uses header text rather than ScriptDialog Integer/Float narrowing and accepts exact zero/binary', () => {
  const fields = [
    { ...newField('I', 'I'), type: 'BIGINT', size: 19, scale: 0 },
    { ...newField('N', 'N'), type: 'DECIMAL', size: 25, scale: 6 },
    { ...newField('S', 'S'), type: 'VARCHAR', size: 20 },
    { ...newField('D', 'D'), type: 'DATE', size: 10 },
    { ...newField('B', 'B'), type: 'BLOB' },
  ];
  const controls = headerKeyDialogFields(fields);
  expect(controls.map((field) => field.value)).toEqual(['', '', '', '', '']);
  expect(validateHeaderKeyDialogValue(controls[0]!, '9223372036854775807')).toBe(
    '9223372036854775807',
  );
  expect(validateHeaderKeyDialogValue(controls[1]!, '9007199254740993.123456')).toBe(
    '9007199254740993.123456',
  );
  expect(validateHeaderKeyDialogValue(controls[0]!, '')).toBe('0');
  expect(validateHeaderKeyDialogValue(controls[1]!, '')).toBe('0.000000');
  for (const value of [null, {}, '  ', '1.001', '12345678901234567890'])
    expect(() => validateHeaderKeyDialogValue(controls[0]!, value)).toThrow();
  expect(() => validateHeaderKeyDialogValue(controls[3]!, '2026-02-30')).toThrow();
  expect(() =>
    validateHeaderKeyDialogValue(controls[0]!, '9223372036854775808', fields[0]),
  ).toThrow();
  const binary = { ...newField('BYTES', 'Bytes'), type: 'BINARY', size: 1 };
  const binaryControl = headerKeyDialogFields([binary])[0]!;
  expect(binaryControl.size).toBe(4);
  expect(validateHeaderKeyDialogValue(binaryControl, 'AA==', binary)).toBe('AA==');
  for (const value of ['not base64', 'AAE='])
    expect(() => validateHeaderKeyDialogValue(binaryControl, value, binary)).toThrow();
  const values = { I: '0', N: '0.000000', S: ' ', D: '2026-11-05', B: '' };
  expect(acceptedHeaderKeys(fields, values)).toEqual(values);
  for (const id of ['S', 'D'])
    expect(() => acceptedHeaderKeys(fields, { ...values, [id]: '' })).toThrow('正しい値');
});

function setup(
  change?: (m: ReturnType<typeof headerExecutionFixture>) => void,
  native = false,
  keyValues = ['0', '2026'],
) {
  const m = headerExecutionFixture('KeyEntry');
  m.header.scripts.push(
    headerRule(
      "instance.returnMap.put('BR_READS',(instance.returnMap.get('BR_READS')||0)+1);",
      'BR',
    ),
  );
  change?.(m);
  if (native) {
    const { bundle, sources } = importLegacyFiles({
      name: 'keys',
      files: [
        { name: 'keys.xeaf', base64: Buffer.from(headerReadCountNativeXml(m)).toString('base64') },
      ],
    });
    m.definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    );
    m.document = m.definition.documents[0]!;
    m.header = m.document.functions.find((fn) => fn.type === 'XF300')!;
  }
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-key-')));
  const id = store.create({ name: 'keys' }).id;
  store.saveApplication(id, 0, m.definition);
  store.applyApplication(id, 1, m.document.id);
  const write = (functionId: string, values: Record<string, string>) =>
    store.writeApplicationRecord(id, functionId, 'create', { definitionRevision: 1, values });
  for (const tenant of keyValues) {
    write(m.edit.id, { TENANT: tenant, CODE: 'A', TITLE: tenant + ' parent' });
    write('KeyEntry_TASK_EDIT', { YEAR: tenant, OWNER: 'A', SEQ: '1', LABEL: tenant + ' detail' });
  }
  const start = (parameters: ScriptParameters = {}, functionId = m.header.id) =>
    store.startExecution(
      id,
      functionId,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  const reply = (state: ExecutionState, input: Partial<ExecutionReply> = {}) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  return { ...m, store, id, start, reply };
}
function input(state: ExecutionState) {
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending?.dialog.kind).toBe('input');
  return state.pending!.dialog;
}
function header(state: ExecutionState) {
  expect(state.status, state.error).toBe('waiting');
  if (state.pending?.dialog.kind !== 'header') throw new Error('expected header');
  return state.pending.dialog;
}

for (const native of [false, true]) {
  test(`Web/imported=${native}: absent and composite numeric zero require input; valid string zero loads details`, async () => {
    const f = setup(undefined, native);
    for (const parameters of [
      {},
      { TENANT: 2026 },
      { TENANT: 0, CODE: 'A' },
      { TENANT: -0, CODE: 'A' },
      { TENANT: 2026, CODE: '' },
    ]) {
      let state = await f.start(parameters);
      expect(input(state).fields.map((field) => field.value)).toEqual(['', '']);
      expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
      state = await f.reply(state, { values: { TENANT: '0', CODE: 'A' } });
      expect(header(state).page!.records[0]!.values[f.rows.id + '.LABEL']).toBe('0 detail');
      expect(header(state).header.key).toEqual({ TENANT: '0', CODE: 'A' });
      state = await f.reply(state, { cancel: true });
      expect(state.result?.BR_READS).toBe(1);
    }
    for (const tenant of ['0', '', { $xteaLong: '0' }]) {
      let state = await f.start({ TENANT: tenant, CODE: 'A' });
      expect(header(state).header.key.TENANT).toBe('0');
      state = await f.reply(state, { cancel: true });
      expect(state.status).toBe('completed');
    }
  });
}

test.each([
  ['BIGINT', '9223372036854775807', 19, 0],
  ['DECIMAL', '9007199254740993.123456', 25, 6],
  ['VARCHAR', '0', 20, 0],
  ['DATE', '2026-11-05', 10, 0],
  ['BINARY', 'AP8=', 8, 0],
  ['VARBINARY', '', 8, 0],
  ['BLOB', 'AAE=', 32, 0],
  ['BYTEA', '', 32, 0],
] as const)(
  'key-input read %s retains exact %s key and matching detail',
  async (type, value, size, scale) => {
    const f = setup(
      (m) => {
        Object.assign(m.table.fields[0]!, { type, size, scale });
        Object.assign(m.rows.fields[0]!, { type, size, scale });
      },
      false,
      [value],
    );
    let state = await f.start();
    input(state);
    state = await f.reply(state, { values: { TENANT: value, CODE: 'A' } });
    expect(header(state).header.key.TENANT).toBe(value);
    expect(header(state).page!.records[0]!.values[f.rows.id + '.LABEL']).toBe(value + ' detail');
    state = await f.reply(state, { cancel: true });
    expect(state.status, state.error).toBe('completed');
    // The same supplied key must skip input on a later invocation, including empty binary.
    state = await f.start({ TENANT: value, CODE: 'A' });
    expect(header(state).header.key.TENANT).toBe(value);
    await f.reply(state, { cancel: true });
  },
);

test('blank text rejects without BR, blank numeric searches zero; miss retries, old reply replays without reread', async () => {
  const f = setup();
  let state = await f.start();
  state = await f.reply(state, { values: { TENANT: '', CODE: '' } });
  expect(input(state).message).toBe('正しい値を指定してください。');
  state = await f.reply(state, { values: { TENANT: '9', CODE: 'absent' } });
  expect(input(state).message).toContain('存在しません');
  expect(state.pending!.dialog.fields.map((field) => field.value)).toEqual(['9', 'absent']);
  const wait = state;
  const response = { values: { TENANT: '', CODE: 'A' } };
  state = await f.reply(wait, response);
  expect(header(state).page!.records[0]!.values[f.rows.id + '.LABEL']).toBe('0 detail');
  expect(await f.reply(wait, response)).toEqual(state);
  expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
  state = await f.reply(state, { cancel: true });
  expect(state.result?.BR_READS).toBe(2);
});

test('decimal zero input, supplied string zero and numeric empty string normalize only at the SQL boundary', async () => {
  const f = setup(
    (m) => {
      Object.assign(m.table.fields[0]!, { type: 'DECIMAL', size: 20, scale: 2 });
      Object.assign(m.rows.fields[0]!, { type: 'DECIMAL', size: 20, scale: 2 });
    },
    false,
    ['0.00'],
  );
  for (const value of [0, '0', '']) {
    let state = await f.start({ TENANT: value, CODE: 'A' });
    if (value === 0) {
      input(state);
      state = await f.reply(state, { values: { TENANT: '0', CODE: 'A' } });
    }
    expect(header(state).header.key.TENANT).toBe('0.00');
    expect(header(state).page!.records).toHaveLength(1);
    await f.reply(state, { cancel: true });
  }
});

test('function KeyFields overrides the PK and guest DB-derived numeric zero follows the same predicate', async () => {
  const alternate = setup(
    (m) => {
      m.header.headerKeys = ['CODE'];
    },
    false,
    ['0'],
  );
  let state = await alternate.start({ CODE: 'A' });
  expect(header(state).header.key).toEqual({ TENANT: '0', CODE: 'A' });
  await alternate.reply(state, { cancel: true });
  const f = setup((m) => {
    m.root.scripts[0]!.text = `var op=instance.createTableOperator('Select','${m.table.id}');op.addKeyValue('TENANT',0);op.addKeyValue('CODE','A');if(!op.next())throw Error('no zero row');instance.parmMap.put('TENANT',Number(op.getValueOf('TENANT')));instance.parmMap.put('CODE','A');instance.callFunction('${m.header.id}');`;
  });
  state = await f.start({}, f.root.id);
  input(state);
  state = await f.reply(state, { values: { TENANT: '0', CODE: 'A' } });
  expect(header(state).header.key.TENANT).toBe('0');
  await f.reply(state, { cancel: true });
});

test('cancel before read and supplied not-found close normally with 01; explicit NULL fails', async () => {
  const f = setup();
  let state = await f.start();
  input(state);
  state = await f.reply(state, { cancel: true });
  expect(state).toMatchObject({ status: 'completed', result: { RETURN_CODE: '01' } });
  expect(state.result?.BR_READS).toBeUndefined();
  state = await f.start({ TENANT: 9, CODE: 'missing' });
  expect(state).toMatchObject({ status: 'completed', result: { RETURN_CODE: '01', BR_READS: 1 } });
  for (const parameters of [
    { TENANT: null, CODE: 'A' },
    { TENANT: 2026, CODE: null },
    { TENANT: 2026, CODE: 'A', [f.table.id + '.TENANT']: null },
  ]) {
    state = await f.start(parameters);
    expect(state.status).toBe('failed');
    expect(state.error).toContain('NULL');
  }
});

test.each(['cancel', 'not-found', 'NULL'] as const)(
  'entry %s preserves the original shared transaction close/rollback contract',
  async (mode) => {
    const f = setup((m) => {
      const parameters =
        mode === 'NULL'
          ? "instance.parmMap.put('TENANT',null);"
          : mode === 'not-found'
            ? "instance.parmMap.put('TENANT',9);"
            : '';
      m.root.scripts[0]!.text = `var op=instance.createTableOperator('Update','${m.table.id}');op.addKeyValue('TENANT',0);op.addKeyValue('CODE','A');op.setValueOf('TITLE','pending key entry');op.execute();${parameters}instance.parmMap.put('CODE','A');instance.callFunction('${m.header.id}');`;
    });
    let state = await f.start({}, f.root.id);
    if (mode === 'cancel') {
      input(state);
      state = await f.reply(state, { cancel: true });
    }
    expect(state.status, state.error).toBe(mode === 'NULL' ? 'failed' : 'completed');
    const row = f.store
      .applicationList(f.id, 'KeyEntry_LIST', {}, 'owner')
      .records.find((row) => row.key.TENANT === '0')!;
    expect(row.values[f.table.id + '.TITLE']).toBe(
      mode === 'NULL' ? '0 parent' : 'pending key entry',
    );
  },
);

for (const expression of [
  '0',
  '0.0',
  'Number(0)',
  "parseInt('0')",
  "parseFloat('0')",
  '3-3',
  '[-0][0]',
]) {
  test(`guest ${expression} uses Web numeric-zero rule and preserves array -0`, async () => {
    const f = setup((m) => {
      m.root.scripts[0]!.text = `var a=[1];a[1]=-0;if(1/a[1]!==-Infinity)throw Error('D4 changed');instance.parmMap.put('TENANT',${expression});instance.parmMap.put('CODE','A');instance.callFunction('${m.header.id}');if(1/a[1]!==-Infinity)throw Error('D4 changed after wait');instance.returnMap.put('RESUMED',true);`;
    });
    let state = await f.start({}, f.root.id);
    input(state);
    state = await f.reply(state, { values: { TENANT: '0', CODE: 'A' } });
    header(state);
    state = await f.reply(state, { cancel: true });
    expect(state.result?.RESUMED).toBe(true);
  });
}

for (const mode of ['rebound', 'values', 'structure'] as const) {
  test(`RV-01 UI ADD ${mode}: retains parent arguments, aliases and native iterator history on child return`, async () => {
    let addId = '';
    const f = setup((m) => {
      addId = headerAddMapCase(m, mode).id;
    });
    if (mode === 'rebound')
      f.store.writeApplicationRecord(f.id, 'KeyEntry_NOTE_EDIT', 'create', {
        definitionRevision: 1,
        values: { DAY: '2026-11-05', REF: 'child', TEXT: 'added note' },
      });
    let state = await f.start({ TENANT: '0', CODE: 'A', KEEP: 'kept', HELD: { count: 1 } });
    const add = header(state).buttons.find((button) => button.action === 'ADD')!;
    state = await f.reply(state, { action: 'headerButton', source: add.id });
    if (mode === 'rebound') {
      expect(input(state).fields.map((field) => field.key)).toEqual(['DAY']);
      state = await f.reply(state, { values: { DAY: '2026-11-05' } });
      expect(header(state)).toMatchObject({
        functionId: addId,
        header: { key: { DAY: '2026-11-05' } },
      });
      state = await f.reply(state, { cancel: true });
    }
    expect(header(state).functionId).toBe(f.header.id);
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
    const next = header(state).buttons.find((button) => button.action.startsWith('CALL('))!;
    state = await f.reply(state, { action: 'headerButton', source: next.id });
    expect(header(state).header.key).toEqual({ TENANT: '0', CODE: 'A' });
    state = await f.reply(state, { cancel: true });
    expect(state.status, state.error).toBe('completed');
    expect(state.result).toMatchObject({ ADD_MAP_OK: true, HELD: { count: 2 } });
  });
}

for (const invocation of ['instance', 'session', 'session-separate'] as const) {
  test(`RV-01 ${invocation}: key-input rebinding never clears or writes keys back to the caller's retained Map`, async () => {
    const f = setup((m) => {
      m.table.fields.push({
        ...newField('REPLAY_AMOUNT', 'Replay amount'),
        type: 'DECIMAL',
        size: 12,
        scale: 2,
      });
      m.root.scripts[0]!.text = `
        var owner=instance.parmMap, p=${invocation === 'session-separate' ? 'new owner.constructor()' : 'owner'}, held={token:'retained'};
        const ev=instance.createTableEvaluator('${m.table.id}');ev.addKeyValue('REPLAY_AMOUNT >','0.1');
        const sql=ev.getSQLToSelect();
        p.put('SQL_UNCHANGED',sql);p.put('SQL_REPLACED',sql);p.put('SQL_REPLACED',String(sql));
        p.put('SQL_DELETED',sql);p.remove('SQL_DELETED');
        p.put('KEEP','caller');p.put('HELD',held);var originalIterator=p.keySet().iterator();
        ${invocation === 'instance' ? `instance.callFunction('${m.header.id}');` : `var returned=session.executeFunction('${m.header.id}',p);if(returned.get('RETURN_CODE')!=='00')throw Error('child return');`}
        if(owner!==instance.parmMap || ${invocation === 'session-separate' ? 'owner.size()!==0 ||' : ''} p.get('KEEP')!=='caller' || p.get('HELD')!==held || p.size()!==4 || p.containsKey('TENANT') || p.containsKey('CODE'))throw Error('caller Map overwritten');
        if(p.get('SQL_UNCHANGED')!==sql || p.get('SQL_REPLACED')!==String(sql) || p.containsKey('SQL_DELETED'))throw Error('caller diagnostic slots changed');
        if(instance.createTableOperator(p.get('SQL_UNCHANGED')).execute()!==0)throw Error('wrong diagnostic result');
        while(originalIterator.hasNext())originalIterator.next();
        instance.returnMap.put('PARENT_MAP_OK',true);
      `;
      m.header.scripts[0]!.text +=
        "if(instance.parmMap.containsKey('KEEP') || instance.parmMap.containsKey('HELD'))throw Error('dialog did not own a fresh key Map');";
    });
    let state = await f.start({}, f.root.id);
    input(state);
    state = await f.reply(state, { values: { TENANT: '9', CODE: 'A' } });
    expect(input(state).message).toContain('存在しません');
    state = await f.reply(state, { values: { TENANT: '0', CODE: 'A' } });
    expect(header(state).header.key.TENANT).toBe('0');
    state = await f.reply(state, { cancel: true });
    expect(state.status, state.error).toBe('completed');
    expect(state.result?.PARENT_MAP_OK).toBe(true);
  });
}

for (const [name, expression, expected] of [
  ['number', '2026', 2026],
  ['string', "'2026'", '2026'],
  ['Long', "instance.parmMap.get('NEXT_TYPED')", { $xteaLong: '2026' }],
] as const) {
  test(`RV-02 qualified ${name} key is copied to the live bare argument before BR and the next child`, async () => {
    const f = setup((m) => {
      const source = m.table.id + '.TENANT';
      m.header.scripts[0]!.text += `
        instance.returnMap.put('BR_BARE',instance.parmMap.get('TENANT'));
        instance.returnMap.put('BR_TYPE',typeof instance.parmMap.get('TENANT'));
        instance.returnMap.put('BR_SAME',instance.parmMap.get('TENANT')===instance.parmMap.get('${source}'));
        if(instance.getVariant('changed'))instance.parmMap.put('CHECK_BARE',true);
      `;
      m.header.scripts.push({
        ...headerRule(
          `if(!instance.getVariant('changed')){instance.setVariant('changed',true);instance.parmMap.put('${source}',${expression});}`,
          'AR',
          'AR()',
        ),
        id: 'qualified-key-change',
      });
      m.child.scripts[0]!.text = `if(instance.parmMap.get('CHECK_BARE') && (instance.parmMap.get('TENANT')!==instance.parmMap.get('${source}') || typeof instance.parmMap.get('TENANT')!=='${name === 'Long' ? 'object' : name}'))throw Error('next callee saw stale/untyped bare key');instance.returnMap.put('RETURN_CODE','20');`;
    });
    let state = await f.start({
      TENANT: '0',
      CODE: 'A',
      [f.table.id + '.TENANT']: '0',
      NEXT_TYPED: expected,
    });
    expect(header(state).header.key.TENANT).toBe('0');
    const call = header(state).buttons.find((button) => button.action.startsWith('CALL('))!;
    state = await f.reply(state, { action: 'headerButton', source: call.id });
    expect(header(state).header.key.TENANT).toBe('2026');
    expect(header(state).page!.records[0]!.values[f.rows.id + '.LABEL']).toBe('2026 detail');
    // A second callee observes the updated bare argument, not only a correct SQL key.
    state = await f.reply(state, { action: 'headerButton', source: call.id });
    header(state);
    state = await f.reply(state, { cancel: true });
    expect(state.result).toMatchObject({
      BR_BARE: expected,
      BR_TYPE: name === 'Long' ? 'object' : name,
      BR_SAME: true,
    });
  });
}

test('RV-03 key dialog retains its successfully entered controls when a later fetch requires input again', async () => {
  const f = setup((m) => {
    m.header.scripts[0]!.text += `if(instance.getVariant('changed')){
      if(instance.getVariant('keyMap')!==instance.parmMap)throw Error('key dialog Map identity changed');
      var invalidated=false;try{instance.getVariant('keyIterator').next();}catch(error){invalidated=String(error).includes('ConcurrentModification');}
      if(!invalidated)throw Error('requestKeyValues did not clear its own result Map');
    }`;
    m.header.scripts.push({
      ...headerRule(
        "if(!instance.getVariant('changed')){instance.setVariant('changed',true);instance.setVariant('keyMap',instance.parmMap);instance.setVariant('keyIterator',instance.parmMap.keySet().iterator());instance.parmMap.put('TENANT',0);}",
        'AR',
        'AR()',
      ),
      id: 'reshow-key',
    });
    m.child.scripts[0]!.text = "instance.returnMap.put('RETURN_CODE','20');";
  });
  let state = await f.start();
  expect(input(state).fields.map((field) => field.value)).toEqual(['', '']);
  state = await f.reply(state, { values: { TENANT: '0', CODE: 'A' } });
  const call = header(state).buttons.find((button) => button.action.startsWith('CALL('))!;
  state = await f.reply(state, { action: 'headerButton', source: call.id });
  expect(input(state).fields.map((field) => field.value)).toEqual(['0', 'A']);
  expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
  state = await f.reply(state); // Offered defaults are usable without typing again.
  expect(header(state).header.key.TENANT).toBe('0');
  await f.reply(state, { cancel: true });
});

test('nested XF300 child key input returns to its original parent frame and key', async () => {
  const f = setup((m) => {
    m.child.scripts[0]!.text = `instance.parmMap.put('TENANT',0);instance.parmMap.put('CODE','A');instance.callFunction('${m.header.id}');instance.returnMap.put('RETURN_CODE','20');`;
  });
  let state = await f.start({ TENANT: 2026, CODE: 'A' });
  const button = header(state).buttons.find((item) => item.action.startsWith('CALL('))!;
  state = await f.reply(state, { action: 'headerButton', source: button.id });
  input(state);
  state = await f.reply(state, { values: { TENANT: '0', CODE: 'A' } });
  expect(header(state).header.key.TENANT).toBe('0');
  state = await f.reply(state, { cancel: true });
  expect(header(state).header.key.TENANT).toBe('2026');
  await f.reply(state, { cancel: true });
});

test.each([0, '0', null, '9'] as const)(
  'child-triggered fetch re-admits the current rule-supplied key %s',
  async (nextKey) => {
    const f = setup((m) => {
      m.header.scripts.push({
        ...headerRule(
          `if(!instance.getVariant('changed')){instance.setVariant('changed',true);instance.parmMap.put('TENANT',${JSON.stringify(nextKey)});}`,
          'AR',
          'AR()',
        ),
        id: 'reread-key',
      });
      m.child.scripts[0]!.text = "instance.returnMap.put('RETURN_CODE','20');";
    });
    let state = await f.start({ TENANT: 2026, CODE: 'A' });
    const button = header(state).buttons.find((item) => item.action.startsWith('CALL('))!;
    state = await f.reply(state, { action: 'headerButton', source: button.id });
    if (nextKey === 0) {
      input(state);
      state = await f.reply(state, { values: { TENANT: '0', CODE: 'A' } });
    } else if (nextKey === null) {
      expect(state.status).toBe('failed');
      expect(state.error).toContain('NULL');
      return;
    } else if (nextKey === '9') {
      expect(state).toMatchObject({ status: 'completed', result: { RETURN_CODE: '01' } });
      return;
    }
    expect(header(state).header.key.TENANT).toBe('0');
    await f.reply(state, { cancel: true });
  },
);

test('guest string zero skips input and child return/requery does not reclassify the stored key', async () => {
  const f = setup((m) => {
    m.root.scripts[0]!.text = `instance.parmMap.put('TENANT','0');instance.parmMap.put('CODE','A');instance.callFunction('${m.header.id}');instance.returnMap.put('RESUMED',true);`;
    m.child.scripts[0]!.text = "instance.returnMap.put('RETURN_CODE','20');";
  });
  let state = await f.start({}, f.root.id);
  const before = header(state);
  const button = before.buttons.find((item) => item.action.startsWith('CALL('))!;
  state = await f.reply(state, { action: 'headerButton', source: button.id });
  expect(header(state).header.key.TENANT).toBe('0');
  state = await f.reply(state, { cancel: true });
  expect(state.result?.RESUMED).toBe(true);
});
