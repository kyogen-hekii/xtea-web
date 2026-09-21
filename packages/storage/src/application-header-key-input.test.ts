import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  executeQuerySchema,
  type ExecutionReply,
  type ExecutionState,
  type HeaderDialog,
  type ModelField,
  type ScriptDialogField,
} from '@xtea/model';
import { headerKeyInputFixture, keyRule } from '../../../tests/fixtures/header-key-input';
import {
  acceptKeyValues,
  headerKeyFields,
  isNullKeyValue,
  keyDialogFields,
  KEY_CANCELLED,
  KEY_INPUT_GUIDE,
  KEY_NOT_FOUND,
  KEY_NULL_REJECTED,
  KEY_RECORD_UNPROCESSABLE,
} from './application-header-key-input';
import { ProjectStore } from './index';

type InputDialog = {
  kind: 'input';
  title: string;
  message: string;
  options: string[];
  fields: ScriptDialogField[];
};

function setup(
  change?: (model: ReturnType<typeof headerKeyInputFixture>) => void,
  prefix = 'KeyTest',
) {
  const model = headerKeyInputFixture(prefix);
  change?.(model);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-key-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  for (const values of [
    { TENANT: '2026', CODE: 'A', TITLE: 'first' },
    { TENANT: '2027', CODE: 'B', TITLE: 'second' },
  ])
    store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values,
    });
  const start = (parameters: Record<string, unknown> = {}, functionId = model.header.id) =>
    store.startExecution(
      id,
      functionId,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  const reply = (
    state: ExecutionState,
    input: Omit<Partial<ExecutionReply>, 'query'> & { query?: Record<string, unknown> },
  ) =>
    store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        ...input,
        query: input.query ? executeQuerySchema.parse(input.query) : undefined,
      },
      'owner',
    );
  return { ...model, store, id, start, reply };
}

function keyDialog(state: ExecutionState): InputDialog {
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending?.dialog.kind).toBe('input');
  return state.pending!.dialog as unknown as InputDialog;
}

function panelDialog(state: ExecutionState): HeaderDialog {
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending?.dialog.kind, JSON.stringify(state.pending?.dialog)).toBe('header');
  return state.pending!.dialog as HeaderDialog;
}

test('missing and empty-text composite keys wait for input, cancel closes with code 01', async () => {
  const f = setup();
  const state = await f.start({ [f.table.id + '.CODE']: '' });
  const dialog = keyDialog(state);
  expect(dialog.message).toBe(KEY_INPUT_GUIDE);
  expect(dialog.title).toBe(f.header.name);
  expect(dialog.fields.map((field) => [field.key, field.type, field.value])).toEqual([
    ['TENANT', 'NUMERIC', 0],
    ['CODE', 'ALPHA', ''],
  ]);
  // Original cancel: RETURN_CODE 01 and the shared commit, without any search.
  const done = await f.reply(state, { cancel: true });
  expect(done.status).toBe('completed');
  expect(done.result?.RETURN_CODE).toBe('01');
  expect(
    f.store.applicationList(f.id, 'KeyTest_LIST', {}, 'owner').records.map((row) => row.key),
  ).toEqual([
    { TENANT: '2026', CODE: 'A' },
    { TENANT: '2027', CODE: 'B' },
  ]);
});

test('an explicit null key argument cancels the frame like the original NPE path', async () => {
  const f = setup((m) => {
    m.root.scripts[0]!.text =
      `var op=instance.createTableOperator('UPDATE','${m.table.id}');` +
      `op.addValue('TITLE','parent pending');op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.execute();` +
      m.root.scripts[0]!.text;
  });
  const state = await f.start({ TENANT: null }, f.root.id);
  // cancelWithException: the shared transaction is rolled back and the frame ends 99-like.
  expect(state.status).toBe('failed');
  expect(state.error).toContain(KEY_CANCELLED);
  const records = f.store.applicationList(f.id, 'KeyTest_LIST', {}, 'owner').records;
  expect(records.find((row) => row.key.CODE === 'A')?.values[f.table.id + '.TITLE']).toBe('first');
});

test('a script integer literal zero requires input and a string zero is supplied', async () => {
  const f = setup((m) => {
    m.root.scripts[0]!.text =
      `instance.parmMap.put('TENANT',0);instance.parmMap.put('CODE','A');` +
      m.root.scripts[0]!.text;
  });
  // Nashorn boxes the reachable original `HashMap.put(..., 0)` call as Integer 0.
  // The Web script bridge therefore maps the same integer-valued literal to required input.
  let state = await f.start({}, f.root.id);
  expect(keyDialog(state).message).toBe(KEY_INPUT_GUIDE);
  await f.reply(state, { cancel: true });

  state = await f.start({ TENANT: '0', CODE: 'A' });
  expect(state.status).toBe('completed');
  expect(state.result?.RETURN_CODE).toBe('01');
  expect(state.logs).toContain(KEY_RECORD_UNPROCESSABLE);
});

test('a qualified zero wins over a supplied plain key and requires input', async () => {
  const f = setup();
  const state = await f.start({ TENANT: 2026, [f.table.id + '.TENANT']: 0, CODE: 'A' });
  expect(keyDialog(state).message).toBe(KEY_INPUT_GUIDE);
  const done = await f.reply(state, { cancel: true });
  expect(done.result?.RETURN_CODE).toBe('01');
});

test('a missing row re-opens the dialog for correction with the previous attempt kept', async () => {
  const f = setup();
  let state = await f.start();
  expect(keyDialog(state).fields.map((field) => field.value)).toEqual([0, '']);
  state = await f.reply(state, { values: { TENANT: 2026, CODE: 'Z' } });
  const retry = keyDialog(state);
  expect(retry.message).toBe(KEY_NOT_FOUND);
  expect(retry.fields.map((field) => field.value)).toEqual([2026, 'Z']);
  state = await f.reply(state, { values: { TENANT: 2026, CODE: 'A' } });
  expect(panelDialog(state).header.key).toEqual({ TENANT: '2026', CODE: 'A' });
  const done = await f.reply(state, { cancel: true });
  expect(done.result?.RETURN_CODE).toBe('00');
});

test('an empty text key is rejected while a cleared numeric key searches as string zero', async () => {
  const f = setup((m) => {
    m.header.scripts.push(
      keyRule(
        `if(instance.returnMap.get('FIRST_TENANT')==null) instance.returnMap.put('FIRST_TENANT',typeof instance.parmMap.get('TENANT')+':'+instance.parmMap.get('TENANT'));`,
        'BR',
      ),
    );
  });
  let state = await f.start();
  // The numeric field reads back "0" and passes OK; the empty text key rejects the attempt.
  state = await f.reply(state, { values: { TENANT: 0, CODE: '' } });
  expect(keyDialog(state).message).toBe(KEY_NULL_REJECTED);
  expect(keyDialog(state).fields.map((field) => field.value)).toEqual([0, '']);
  // Clearing the numeric browser/API value is valid only for this native key dialog. Its internal
  // value reaches parmMap and the read rule as the exact string "0", then the typed edit is kept.
  state = await f.reply(state, { values: { TENANT: '', CODE: 'A' } });
  expect(keyDialog(state).message).toBe(KEY_NOT_FOUND);
  expect(keyDialog(state).fields.map((field) => field.value)).toEqual(['', 'A']);
  state = await f.reply(state, { values: { TENANT: 2026 } });
  expect(panelDialog(state).header.key).toEqual({ TENANT: '2026', CODE: 'A' });
  const done = await f.reply(state, { cancel: true });
  expect(done.result?.FIRST_TENANT).toBe('string:0');
});

test('type and digit violations reuse the input dialog reply contract', async () => {
  const f = setup();
  const state = await f.start();
  expect(() => f.reply(state, { values: { TENANT: 'abc', CODE: 'A' } })).toThrow(
    '年度の値・型・桁数を確認してください。',
  );
  expect(() => f.reply(state, { values: { TENANT: 12345, CODE: 'A' } })).toThrow(
    '年度の値・型・桁数を確認してください。',
  );
  expect(() => f.reply(state, { values: { TENANT: 2026, CODE: '0123456789' } })).toThrow(
    'コードの値・型・桁数を確認してください。',
  );
  await f.reply(state, { cancel: true });
});

test('ordinary ScriptDialog numeric fields still reject empty text', async () => {
  const f = setup((m) => {
    m.root.scripts[0]!.text = `
      var dialog=session.getInputDialog();
      var field=dialog.addField('通常数値','NUMERIC');field.setSize(4);field.setDecimal(0);
      dialog.request('通常入力');
    `;
  });
  const state = await f.start({}, f.root.id);
  expect(keyDialog(state).fields.map((field) => [field.caption, field.type])).toEqual([
    ['通常数値', 'NUMERIC'],
  ]);
  expect(() => f.reply(state, { values: { '0': '' } })).toThrow(
    '通常数値の値・型・桁数を確認してください。',
  );
  await f.reply(state, { cancel: true });
});

test('entered keys replace caller keys and flow into parmMap, returnMap and the BR script', async () => {
  const f = setup((m) => {
    m.header.scripts.push(
      keyRule(`
    instance.returnMap.put('BR_RUNS', Number(instance.returnMap.get('BR_RUNS') || 0) + 1);
    instance.returnMap.put('BR_CODE', instance.parmMap.get('CODE'));
    instance.returnMap.put('PARENT_PARAM', instance.parmMap.get('PARENT_PARAM') == null ? 'gone' : 'alive');
  `),
    );
  });
  // The caller supplies TENANT=2026 and an extra argument; the dialog answers 2027/B.
  const state = await f.start({ TENANT: 2026, PARENT_PARAM: 'kept' });
  // The original dialog fields start empty even when some keys came from the caller.
  expect(keyDialog(state).fields.map((field) => field.value)).toEqual([0, '']);
  const entered = await f.reply(state, { values: { TENANT: 2027, CODE: 'B' } });
  const panel = panelDialog(entered);
  expect(panel.header.values[f.table.id + '.TITLE']).toBe('second');
  expect(panel.header.key).toEqual({ TENANT: '2027', CODE: 'B' });
  const done = await f.reply(entered, { cancel: true });
  expect(done.result).toMatchObject({
    RETURN_CODE: '00',
    BR_RUNS: 1,
    BR_CODE: 'B',
    TENANT: '2027',
    CODE: 'B',
    // The dialog replaces parmMap with the entered keys; non-key arguments do not survive.
    PARENT_PARAM: 'gone',
  });
});

test('full caller keys with no record close 01 and commit the shared transaction', async () => {
  const f = setup((m) => {
    m.root.scripts[0]!.text =
      `var op=instance.createTableOperator('UPDATE','${m.table.id}');` +
      `op.addValue('TITLE','full miss committed');op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.execute();` +
      `instance.parmMap.put('TENANT',2026);instance.parmMap.put('CODE','MISS');` +
      m.root.scripts[0]!.text;
  });
  const state = await f.start({}, f.root.id);
  expect(state.status).toBe('completed');
  expect(state.result?.RETURN_CODE).toBe('01');
  expect(state.logs).toContain(KEY_RECORD_UNPROCESSABLE);
  expect(state.pending).toBeUndefined();
  const records = f.store.applicationList(f.id, 'KeyTest_LIST', {}, 'owner').records;
  expect(records.find((row) => row.key.CODE === 'A')?.values[f.table.id + '.TITLE']).toBe(
    'full miss committed',
  );
});

test('a repeated key reply resolves once and never runs the read twice', async () => {
  const f = setup((m) => {
    m.header.scripts.push(
      keyRule(
        `instance.returnMap.put('BR_RUNS', Number(instance.returnMap.get('BR_RUNS') || 0) + 1);`,
      ),
    );
  });
  const state = await f.start();
  const stepId = state.pending!.stepId;
  const values = { TENANT: 2026, CODE: 'A' };
  expect(() =>
    f.store.replyExecution(f.id, state.id, { stepId, cancel: false, values }, 'outsider'),
  ).toThrow('見つかりません');
  expect(() => f.reply(state, { stepId: randomUUID(), values })).toThrow('終了しています');
  const opened = await f.reply(state, { values });
  expect(panelDialog(opened).header.key).toEqual({ TENANT: '2026', CODE: 'A' });
  // The exact same reply is idempotent and returns the already reached state.
  const again = await f.reply(state, { stepId, cancel: false, values });
  expect(again.pending?.dialog.kind).toBe('header');
  expect(() => f.reply(state, { stepId, cancel: true })).toThrow('異なる内容');
  const done = await f.reply(opened, { cancel: true });
  expect(done.result?.BR_RUNS).toBe(1);
});

test('a parent write commits when the key input is cancelled, like the original close', async () => {
  const f = setup((m) => {
    m.root.scripts[0]!.text = `
    var op=instance.createTableOperator('UPDATE','${m.table.id}');
    op.addValue('TITLE','parent pending'); op.addKeyValue('TENANT',2026); op.addKeyValue('CODE','A'); op.execute();
    var result = instance.callFunction('${m.header.id}');
    instance.returnMap.putAll(result);
  `;
  });
  const state = await f.start({}, f.root.id);
  expect(keyDialog(state).message).toBe(KEY_INPUT_GUIDE);
  const done = await f.reply(state, { cancel: true });
  // 01 is not 99: the shared commit keeps the parent's pending write (original closeFunction).
  expect(done.status).toBe('completed');
  expect(done.result?.RETURN_CODE).toBe('01');
  const records = f.store.applicationList(f.id, 'KeyTest_LIST', {}, 'owner').records;
  expect(records.find((row) => row.key.CODE === 'A')?.values[f.table.id + '.TITLE']).toBe(
    'parent pending',
  );
});

test('key dialog fields follow the key order and the Java equals null-value semantics', () => {
  const f = setup();
  const fields = headerKeyFields(f.header, f.table);
  expect(fields.map((field) => field.id)).toEqual(['TENANT', 'CODE']);
  expect(keyDialogFields(fields, { TENANT: 2020, CODE: 'X' }).map((field) => field.value)).toEqual([
    2020,
    'X',
  ]);
  expect(keyDialogFields(fields).map((field) => field.value)).toEqual([0, '']);
  // value.equals(getNullValue()): boxed Integer 0 is required, while text "0" is supplied.
  // Java Double 0.0 differs too, but JavaScript/JSON has no distinct runtime value for it here.
  expect(isNullKeyValue(fields[0]!, 0)).toBe(true);
  expect(isNullKeyValue(fields[0]!, '0')).toBe(false);
  expect(isNullKeyValue(fields[0]!, '0.0')).toBe(false);
  expect(isNullKeyValue(fields[0]!, 0.5)).toBe(false);
  expect(isNullKeyValue(fields[1]!, '')).toBe(true);
  expect(isNullKeyValue(fields[1]!, 'A')).toBe(false);
  expect(isNullKeyValue(fields[1]!, 0)).toBe(false);
  expect(isNullKeyValue(fields[0]!, 2026)).toBe(false);
  expect(isNullKeyValue(fields[0]!, null)).toBe(false);
});

test('incoming and entered BIGINT keys stay exact through the invocation', async () => {
  const big = '9007199254740993';
  const f = setup((m) => {
    const tenant = m.table.fields.find((field) => field.id === 'TENANT')!;
    tenant.type = 'BIGINT';
    tenant.size = 18;
    m.header.scripts.push(
      keyRule(
        `if(!instance.returnMap.containsKey('FIRST_BIG')) instance.returnMap.put('FIRST_BIG',instance.parmMap.get('TENANT'));`,
        'BR',
      ),
    );
  });
  let state = await f.start();
  state = await f.reply(state, { values: { TENANT: big, CODE: 'A' } });
  expect(keyDialog(state).message).toBe(KEY_NOT_FOUND);
  expect(keyDialog(state).fields.map((field) => field.value)).toEqual([big, 'A']);
  state = await f.reply(state, { values: { TENANT: '2026' } });
  const done = await f.reply(state, { cancel: true });
  expect(done.result?.FIRST_BIG).toBe(big);

  // Caller strings are never narrowed through Number before the full-key miss either.
  state = await f.start({ TENANT: big, CODE: 'A' });
  expect(state.status).toBe('completed');
  expect(state.result?.TENANT).toBe(big);
  expect(state.logs).toContain(KEY_RECORD_UNPROCESSABLE);
});

test('accepted key conversion preserves large integer text', () => {
  const big = {
    id: 'ID',
    name: 'ID',
    type: 'BIGINT',
    size: 18,
    scale: 0,
    nullable: false,
    virtual: false,
    description: '',
    attributes: {},
  } as ModelField;
  expect(acceptKeyValues([big], { ID: '9007199254740993' })).toEqual({ ID: '9007199254740993' });
  expect(acceptKeyValues([big], { ID: 1000 })).toEqual({ ID: '1000' });
  expect(acceptKeyValues([big], {})).toEqual({ ID: '0' });
  expect(acceptKeyValues([big], { ID: null })).toEqual({ ID: '0' });
});
