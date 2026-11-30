import { expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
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
import { workspaceRootFixture } from '../../../tests/fixtures/workspace-root';
import { headerReadCountNativeXml } from '../../../tests/fixtures/header-read-count';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { ProjectStore } from './index';
import { testApplicationWorkspacePort } from '../../../tests/fixtures/application-workspace-test-port';
import { BorrowedXf000Execution } from './application-execution';
import { HeaderInvocation } from './application-runtime';
import { ApplicationTransactionCoordinator } from './application-transaction-coordinator';
import { bindSession, newRuntimeSession } from './application-session';
import {
  classifyTableOperatorConstruction,
  executeTableOperator,
} from './application-table-operator';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { openDatabase } from './sqlite';
import {
  acceptedHeaderKeys,
  headerKeyDialogFields,
  headerKeyFields,
  missingHeaderKey,
  NullHeaderKey,
  suppliedHeaderKeys,
  validateHeaderKeyDialogValue,
} from './application-header-key-input';

test.each([
  [false, 'commit'],
  [true, 'commit'],
  [false, 'rewind'],
  [true, 'rewind'],
] as const)('W1a direct U2 handoff, imported=%s / %s', async (imported, mode) => {
  const f = workspaceRootFixture(imported);
  const dir = mkdtempSync(join(tmpdir(), 'xtea-real-header-'));
  const store = new ProjectStore(dir);
  store.enableSessionWorkspaceRoots();
  const id = store.create({ name: 'Real U2' }).id;
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    store.writeApplicationRecord(id, f.edit, 'create', {
      definitionRevision: 1,
      values: { ...f.key, TITLE: 'seed' },
    });
    const start = (functionId: string, parameters: ScriptParameters = {}, client = 'first') =>
      store.startExecution(
        id,
        functionId,
        { requestId: randomUUID(), definitionRevision: 1, parameters },
        client,
      );
    expect(await start(f.writer)).toMatchObject({ status: 'completed', commits: 0 });
    expect((await start(f.read)).result?.TITLE).toBe('A');
    using observer = new DatabaseSync(join(dir, id, 'data.sqlite3'), { readOnly: true });
    const table = quote(physicalTable(observer, f.document.id, f.header.table));
    const image = (db: DatabaseSync) => ({
      row: db.prepare(`SELECT TITLE FROM ${table}`).get(),
      audit: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
      versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY record_key').all(),
    });
    const seed = image(observer);
    const sessionId = store.activeApplication(id, 'first').session.id;
    const registration = store.sessionWorkspaces.lookup(sessionId)!;
    const wait = registration.port.wait.bind(registration.port);
    const images: ReturnType<typeof image>[] = [];
    vi.spyOn(registration.port, 'wait').mockImplementation((use, step) => {
      images.push(image(registration.view));
      return wait(use, step);
    });
    const waiting = await start(f.header.id, { TENANT: null, CODE: 'A' });
    expect(waiting).toMatchObject({
      status: 'waiting',
      pending: { dialog: { kind: 'unloaded-after-catch' } },
    });
    const [b] = images;
    expect(b?.row).toEqual({ TITLE: 'B' });
    expect(b?.audit).toHaveLength(seed.audit.length + 1);
    expect(b?.audit.at(-1)?.before_json).toContain('seed');
    expect(b?.audit.at(-1)?.after_json).toContain('B');
    expect(b?.versions).not.toEqual(seed.versions);
    expect(image(observer)).toEqual(seed);
    expect(() => start(f.read)).toThrow('入力待ち');
    expect(await start(f.read, {}, 'second')).toMatchObject({
      status: 'completed',
      result: { TITLE: 'seed' },
    });
    const pending = waiting.pending!;
    expect(() =>
      store.replyExecution(
        id,
        waiting.id,
        { stepId: pending.stepId, cancel: true, values: {} },
        'second',
      ),
    ).toThrow();
    expect(() =>
      store.replyExecution(
        id,
        waiting.id,
        { stepId: randomUUID(), cancel: true, values: {} },
        'first',
      ),
    ).toThrow();
    expect(() => store.applyApplication(id, 1, f.document.id)).toThrow('入力待ち');
    const dialog = pending.dialog;
    if (dialog.kind !== 'unloaded-after-catch') throw new Error('Missing U2 dialog');
    expect(dialog).not.toHaveProperty('header');
    expect(dialog).not.toHaveProperty('page');
    const source = dialog.buttons.find(({ action }) => action === 'EXIT')!.id;
    const reply: ExecutionReply = {
      stepId: pending.stepId,
      action: 'headerButton',
      source,
      cancel: false,
      values: {},
    };
    const done = await store.replyExecution(id, waiting.id, reply, 'first');
    expect(done).toMatchObject({
      status: 'completed',
      commits: 0,
      result: { RETURN_CODE: '99', REWIND_SEEN: true },
    });
    const inspect = () => {
      const loan = registration.coordinator.borrow('test observation');
      if (loan.kind !== 'owned') throw new Error('Expected idle workspace');
      try {
        return registration.coordinator.manual(loan.owner, image);
      } finally {
        registration.coordinator.retire(loan.owner);
      }
    };
    expect(inspect()).toEqual(b);
    expect(await store.replyExecution(id, waiting.id, reply, 'first')).toEqual(done);
    expect(inspect()).toEqual(b);
    expect(image(observer)).toEqual(seed);
    expect((await start(f.read)).result?.TITLE).toBe('B');
    expect(
      store.applicationRecord(id, f.edit, f.key, 'second').values[f.header.table + '.TITLE'],
    ).toBe('seed');
    expect(await start(f.read, { MODE: mode })).toMatchObject({
      status: 'completed',
      commits: mode === 'rewind' ? 0 : 1,
      result: { TITLE: mode === 'rewind' ? 'seed' : 'B' },
    });
    expect(image(observer)).toEqual(mode === 'rewind' ? seed : b);
    expect(
      store.applicationRecord(id, f.edit, f.key, 'second').values[f.header.table + '.TITLE'],
    ).toBe(mode === 'rewind' ? 'seed' : 'B');
  } finally {
    await store.closeExecutions();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('W1a invalid key, search and read-more replies leave the same offered step and epoch intact', async () => {
  const f = workspaceRootFixture(false, ({ header }) => {
    const detail = header.details[0]!;
    detail.attributes.InitialReadCount = '1';
    detail.attributes.InitialListing = 'T';
    detail.filters = [
      { source: detail.table + '.SEQ', caption: 'Sequence', options: 'EQ', visible: true },
    ];
  });
  const dir = mkdtempSync(join(tmpdir(), 'xtea-header-admit-'));
  const store = new ProjectStore(dir);
  store.enableSessionWorkspaceRoots();
  try {
    const id = store.create({ name: 'Header admission' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    store.writeApplicationRecord(id, f.edit, 'create', {
      definitionRevision: 1,
      values: { ...f.key, TITLE: 'seed' },
    });
    store.writeApplicationRecord(id, 'WorkspaceRoot_TASK_EDIT', 'create', {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'detail' },
    });
    const start = (functionId: string, parameters: ScriptParameters = {}) =>
      store.startExecution(
        id,
        functionId,
        { requestId: randomUUID(), definitionRevision: 1, parameters },
        'first',
      );
    expect(await start(f.writer)).toMatchObject({ status: 'completed' });
    const registration = store.sessionWorkspaces.lookup(
      store.activeApplication(id, 'first').session.id,
    )!;
    const resume = vi.spyOn(registration.port, 'resume');
    const rewind = vi.spyOn(registration.port, 'rewind');
    const physical = (() => {
      using db = new DatabaseSync(join(dir, id, 'data.sqlite3'), { readOnly: true });
      return quote(physicalTable(db, f.document.id, f.header.table));
    })();
    const inspect = () => {
      const admitted = registration.port.borrow({
        ownerId: 'test-only observation',
        session: registration.coordinator.session,
      });
      if (admitted.kind !== 'borrowed') throw new Error('Missing observer use-right');
      try {
        const db = admitted.borrow.view;
        return [
          db.prepare(`SELECT * FROM ${physical}`).all(),
          db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
          db.prepare('SELECT * FROM xtea_app_versions ORDER BY record_key').all(),
        ];
      } finally {
        registration.port.returnBorrow(admitted.borrow);
      }
    };
    const pending = await start(f.header.id, { CODE: 'A' });
    expect(pending).toMatchObject({ status: 'waiting', pending: { dialog: { kind: 'input' } } });
    const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
      store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
        'first',
      );
    const keyImage = inspect();
    expect(() => reply(pending, { values: { TENANT: 'NaN', CODE: 'A' } })).toThrow();
    expect(inspect()).toEqual(keyImage);
    expect(await store.awaitExecutionState(id, pending.id, 'first')).toEqual(pending);
    expect(resume).not.toHaveBeenCalled();
    const read = await reply(pending, { values: { TENANT: '2026', CODE: 'A' } });
    const dialog = read.pending?.dialog;
    if (dialog?.kind !== 'headerRead') throw new Error(read.error ?? 'Expected continuation offer');
    const readImage = inspect();
    expect(() => reply(read, { choice: 0, values: { nextRow: dialog.nextRow + 1 } })).toThrow(
      '位置',
    );
    expect(inspect()).toEqual(readImage);
    expect(await store.awaitExecutionState(id, pending.id, 'first')).toEqual(read);
    expect(resume).toHaveBeenCalledTimes(1);
    const header = await reply(read, { choice: 2 });
    expect(header.pending?.dialog.kind).toBe('header');
    const headerImage = inspect();
    expect(() =>
      reply(header, {
        action: 'headerQuery',
        query: { filters: '{invalid', search: '', offset: 0, direction: 'asc' },
      }),
    ).toThrow('検索条件');
    expect(() =>
      reply(header, {
        action: 'headerQuery',
        query: { filters: '{"0":"invalid number"}', search: '', offset: 0, direction: 'asc' },
      }),
    ).toThrow();
    expect(inspect()).toEqual(headerImage);
    expect(await store.awaitExecutionState(id, pending.id, 'first')).toEqual(header);
    expect(resume).toHaveBeenCalledTimes(2);
    // A valid query can resume this same step. Cancelling the additional-read
    // step and retiring the run leaves the pre-existing manual epoch intact.
    const queried = await reply(header, {
      action: 'headerQuery',
      query: { filters: '{}', refresh: randomUUID(), search: '', offset: 0, direction: 'asc' },
    });
    expect(queried.status).toBe('waiting');
    expect(await store.cancelExecution(id, pending.id, 'first')).toMatchObject({
      status: 'cancelled',
    });
    expect(rewind).not.toHaveBeenCalled();
    expect((await start(f.read)).result?.TITLE).toBe('B');
    const stale = await start(f.header.id, { CODE: 'A' });
    const intervening = registration.port.borrow({
      ownerId: 'test epoch advance',
      session: registration.coordinator.session,
    });
    if (intervening.kind !== 'borrowed') throw new Error('Expected a use-right for epoch test');
    const advanced = registration.port.rewind(intervening.borrow);
    if (advanced.kind !== 'borrowed') throw new Error('Expected a new epoch');
    registration.port.returnBorrow(advanced.borrow);
    const newImage = inspect();
    expect(() => reply(stale, { values: { TENANT: '2026', CODE: 'A' } })).toThrow('終了');
    expect(inspect()).toEqual(newImage);
    expect(await store.awaitExecutionState(id, stale.id, 'first')).toEqual(stale);
  } finally {
    await store.closeExecutions();
    rmSync(dir, { recursive: true, force: true });
  }
});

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
    ).toThrow(NullHeaderKey);
    expect(() => suppliedHeaderKeys(m.table, fields, { TENANT: 7, CODE: 'A', [id]: null })).toThrow(
      NullHeaderKey,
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

for (const mode of [
  'direct',
  'instance',
  'session',
  'detail',
  'later-throw',
  'tree',
  'tree-initial',
  'update',
  'update-menu',
  'header-update-menu',
  'decimal',
  'date',
  'header',
  'exit',
  'menu',
  'row',
] as const) {
  test(`8b private null ${mode}: catch, reached phases, and actual modal return`, async () => {
    const prefix = 'NULLKEY';
    const m = headerExecutionFixture(prefix);
    const note = m.document.tables[2]!.id;
    const qualified = m.table.id + '.TENANT';
    const headerUpdate = mode === 'header-update-menu';
    const update = mode === 'update' || mode === 'update-menu' || headerUpdate;
    const reread = mode === 'tree' || update;
    const hasTree = mode === 'tree' || mode === 'tree-initial';
    const hasTabs =
      reread ||
      ['detail', 'later-throw', 'decimal', 'date', 'header', 'exit', 'menu', 'row'].includes(mode);
    const writesB = reread || ['detail', 'header', 'exit', 'menu', 'row', 'decimal'].includes(mode);
    const publishedB = mode === 'tree' || mode === 'update-menu' || headerUpdate;
    const specialKey = mode === 'decimal' || mode === 'date';
    const tenant = mode === 'decimal' ? '2026.00' : mode === 'date' ? '2026-12-31' : '2026';
    if (specialKey)
      for (const field of [m.table.fields[0]!, m.rows.fields[0]!]) {
        field.type = mode === 'decimal' ? 'DECIMAL' : 'DATE';
        field.scale = mode === 'decimal' ? 2 : 0;
        field.size = 10;
      }
    const write = (day: string, text: string) =>
      `instance.createTableOperator("INSERT INTO ${note} (DAY,REF,TEXT) VALUES ('2026-12-${day}','A','${text}')").execute();`;
    m.header.scripts = [
      headerRule("instance.setStatusMessage('HEADER_BR');", 'BR'),
      { ...headerRule("instance.returnMap.put('AS_REACHED',true);", 'AR', 'AS()'), id: 'summary' },
    ];
    m.root.scripts[0]!.text = `
      ${write('01', 'ancestor A')}
      ${mode === 'session' ? `var ret=session.executeFunction('${m.header.id}',instance.parmMap);` : `instance.callFunction('${m.header.id}'); var ret=instance.returnMap;`}
      instance.returnMap.put('CHILD_CODE',ret.get('RETURN_CODE'));
      instance.returnMap.put('CHILD_NULL',ret.get('${qualified}'));
      instance.returnMap.put('CALLER_AFTER','yes');
    `;
    if (mode === 'header' || headerUpdate) m.header.attributes.HeaderFunction = m.child.id;
    m.child.scripts[0]!.text = update
      ? `instance.returnMap.put('RETURN_CODE','${headerUpdate ? '20' : '10'}'); ${publishedB ? "instance.returnMap.put('RETURN_TO','MENU');" : ''}`
      : mode === 'header'
        ? `
        var p=instance.parmMap;
        instance.setStatusMessage('HEADER_ARGS '+p.containsKey('TENANT')+' '+p.get('TENANT')+' '+p.get('CODE')+' '+p.get('CONTEXT')+' '+p.containsKey('INSTANCE_MODE'));
      `
        : "instance.setStatusMessage('PARAMETER_CHILD '+instance.parmMap.get('CONTEXT')+' '+instance.parmMap.get('TENANT'));";
    if (!hasTabs) {
      m.header.details = [];
    } else {
      const first = m.header.details[0]!,
        second = m.header.details[1]!;
      // An orphan detail with initialized 0/empty is legitimate native selection context;
      // it is seeded physically, not exposed as a selectable row on the unloaded offer.
      first.scripts = [
        headerRule(
          `
          var n=Number(instance.getVariant('passes')||0)+1;instance.setVariant('passes',n);
          ${update ? `if(n===1) instance.parmMap.put('${qualified}',null);` : ''}
          instance.returnMap.put('DETAIL_BR',${m.table.id}_TITLE.value);
          ${specialKey ? `instance.returnMap.put('BR_KEY',String(${m.table.id}_TENANT.value));` : ''}
          if(n===${reread ? 2 : 1}) {
            ${mode === 'date' ? '' : write('02', 'detail B')}
            ${mode === 'tree' ? 'instance.commit();' : ''}
            ${mode === 'later-throw' ? "throw Error('later detail exception');" : ''}
          }
        `,
          'BR',
        ),
        {
          ...headerRule(
            `instance.returnMap.put('DETAIL_AR',${m.table.id}_TITLE.value+':'+${m.rows.id}_LABEL.value);
            ${specialKey ? `instance.returnMap.put('AR_KEY',String(${m.table.id}_TENANT.value));` : ''}`,
            'AR',
            'AR()',
          ),
          id: 'detail-ar',
        },
      ];
      second.scripts = [headerRule("instance.returnMap.put('SECOND_TAB',true);", 'BR')];
    }
    const structure = newTable(prefix + '_EDGE', 'Structure');
    if (hasTree) {
      structure.fields = ['ID', 'UP_YEAR', 'DOWN_YEAR'].map((id) => ({
        ...newField(id, id),
        type: 'INTEGER',
        size: 8,
      }));
      structure.fields.push(newField('UP_CODE', 'Upper'), newField('DOWN_CODE', 'Child'));
      structure.keys = [{ type: 'PK', fields: ['ID'] }];
      m.document.tables.push(structure);
      Object.assign(m.header.attributes, {
        StructureTable: structure.id,
        StructureUpperKeys: 'UP_YEAR;UP_CODE',
        StructureChildKeys: 'DOWN_YEAR;DOWN_CODE',
        StructureViewWidth: '200',
      });
    }
    const dir = mkdtempSync(join(tmpdir(), 'header-null-owner-'));
    const store = new ProjectStore(dir);
    try {
      const projectId = store.create({ name: 'Header null' }).id;
      store.saveApplication(projectId, 0, m.definition);
      store.applyApplication(projectId, 1, m.document.id);
      store.writeApplicationRecord(projectId, prefix + '_PROJECT_EDIT', 'create', {
        definitionRevision: 1,
        values: { TENANT: tenant, CODE: 'A', TITLE: 'loaded' },
      });
      if (hasTree)
        store.writeApplicationRecord(projectId, prefix + '_PROJECT_EDIT', 'create', {
          definitionRevision: 1,
          values: { TENANT: tenant, CODE: 'B', TITLE: 'real child' },
        });
      store.writeApplicationRecord(projectId, prefix + '_TASK_EDIT', 'create', {
        definitionRevision: 1,
        values: { YEAR: tenant, OWNER: 'A', SEQ: '1', LABEL: 'loaded row' },
      });
      const path = join(dir, projectId, 'data.sqlite3');
      using db = openDatabase(path);
      using observer = new DatabaseSync(path, { readOnly: true });
      const physical = (id: string) => quote(physicalTable(db, m.document.id, id));
      if (mode !== 'date')
        db.prepare(
          `INSERT INTO ${physical(m.rows.id)} (YEAR,OWNER,SEQ,LABEL) VALUES(?,?,1,'initial row')`,
        ).run(mode === 'decimal' ? '0.00' : 0, '        ');
      if (hasTree)
        db.prepare(
          `INSERT INTO ${physical(structure.id)} (ID,UP_YEAR,UP_CODE,DOWN_YEAR,DOWN_CODE) VALUES(1,2026,'A',2026,'B'),(2,2026,'A',2026,'ORPHAN'),(3,2026,'A',NULL,'BAD')`,
        ).run();
      const session = newRuntimeSession(db, m.document, 1);
      bindSession(db, session, m.document);
      const identity = {
        projectId,
        sessionId: session.id,
        definitionId: m.document.id,
        definitionRevision: 1,
      };
      const workspace = testApplicationWorkspacePort(db, identity);
      const coordinator = new ApplicationTransactionCoordinator(workspace.port, identity);
      const image = (view: DatabaseSync) => ({
        rows: view.prepare(`SELECT DAY,TEXT FROM ${physical(note)} ORDER BY DAY`).all(),
        audit: view
          .prepare(
            "SELECT function_id,operation,before_json,after_json FROM xtea_app_history WHERE operation='operator-insert' ORDER BY rowid",
          )
          .all(),
        versions: view
          .prepare(
            'SELECT record_key,token FROM xtea_app_versions WHERE table_id=? ORDER BY record_key',
          )
          .all(note),
      });
      if (writesB) {
        const owner = coordinator.borrow('seed A');
        if (owner.kind !== 'owned') throw Error('seed borrow');
        coordinator.manual(owner.owner, (view) =>
          executeTableOperator(
            view,
            m.document,
            {
              operation: 'insert',
              table: note,
              keys: [],
              order: '',
              fields: '',
              distinct: false,
              sqlConstructor: true,
              sqlText: `INSERT INTO ${note} (DAY,REF,TEXT) VALUES ('2026-12-01','A','A')`,
            },
            m.header.id,
          ),
        );
        expect(coordinator.retire(owner.owner).kind).toBe('returned');
      }
      const empty = image(observer);
      const prepared = vi.spyOn(db, 'prepare');
      const offers: string[] = [];
      let release!: () => void;
      const hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      let entered!: () => void;
      const offered = new Promise<void>((resolve) => {
        entered = resolve;
      });
      let finished = false;
      const selectTreeNode = HeaderInvocation.prototype.selectTreeNode;
      if (mode === 'tree')
        vi.spyOn(HeaderInvocation.prototype, 'selectTreeNode').mockImplementationOnce(
          async function (this: HeaderInvocation, id) {
            const rebind = this.rules.rebindParameters.bind(this.rules);
            const inject = vi
              .spyOn(this.rules, 'rebindParameters')
              .mockImplementationOnce((keys) => {
                expect(keys).toEqual({ TENANT: '2026', CODE: 'B' });
                rebind({ ...keys, TENANT: null });
              });
            try {
              return await selectTreeNode.call(this, id);
            } finally {
              inject.mockRestore();
            }
          },
        );
      const launch = new BorrowedXf000Execution(
        {
          document: m.document,
          coordinator,
          classifyOperator: classifyTableOperatorConstruction,
          authorize: () => {},
          header: async ({ stepId, dialog, tree }) => {
            offers.push(dialog.kind);
            if (reread) {
              if (dialog.kind !== 'header') throw Error('Expected loaded header');
              expect(dialog.header.values[m.table.id + '.TITLE']).toBe('loaded');
              expect(dialog.tabs[1]!.enabled).toBe(false);
              if (mode === 'tree') {
                expect(tree?.map(({ label }) => label)).toEqual(['2026 / B']);
                return { stepId, cancel: false, treeNode: tree![0]!.id, values: {} };
              }
              const button = dialog.buttons.find(({ action }) =>
                headerUpdate ? action === 'HEADER' : action.startsWith('CALL('),
              )!;
              return {
                stepId,
                cancel: false,
                action: 'headerButton',
                source: button.id,
                values: {},
              };
            }
            if (dialog.kind !== 'unloaded-after-catch')
              throw Error('Unexpected dialog: ' + dialog.kind);
            expect(dialog.headerValues).toHaveProperty([m.table.id + '.TITLE'], null);
            expect(dialog.parameters.TENANT).toBe(
              mode === 'instance' ? 2026 : mode === 'tree-initial' ? '2026' : null,
            );
            if (mode === 'tree-initial')
              expect(tree?.map(({ label }) => label)).toEqual(['2026 / B']);
            expect(dialog).not.toHaveProperty('header');
            expect(dialog).not.toHaveProperty('page');
            expect(image(observer)).toEqual(empty);
            expect(workspace.calls.filter((call) => call === 'rewind')).toHaveLength(2);
            if (offers.length === 1) {
              entered();
              await hold;
              if (mode === 'menu') return { stepId, cancel: false, menu: true, values: {} };
              if (mode === 'exit') {
                const exit = dialog.buttons.find(({ action }) => action === 'EXIT')!;
                return {
                  stepId,
                  cancel: false,
                  action: 'headerButton',
                  source: exit.id,
                  values: {},
                };
              }
              if (mode === 'row')
                return {
                  stepId,
                  cancel: false,
                  action: 'headerRow',
                  selection: { key: { YEAR: '0', OWNER: '', SEQ: '1' }, revision: 'not-offered' },
                  values: {},
                };
              if (mode === 'detail' || mode === 'header') {
                const button = dialog.buttons.find(({ action }) =>
                  mode === 'header' ? action === 'HEADER' : action.startsWith('CALL('),
                )!;
                return {
                  stepId,
                  cancel: false,
                  action: 'headerButton',
                  source: button.id,
                  values: {},
                };
              }
            }
            if (mode === 'row') expect(dialog.message).toContain('読み込まれた見出し');
            return { stepId, cancel: true, values: {} };
          },
        },
        mode === 'instance' || mode === 'session' ? m.root.id : m.header.id,
        {
          TENANT: reread || mode === 'tree-initial' ? '2026' : mode === 'instance' ? 2026 : null,
          CODE: 'A',
          CONTEXT: 'live',
          ...(mode === 'header' ? { INSTANCE_MODE: 'EDIT' } : {}),
          ...(mode === 'instance' || mode === 'tree-initial' ? { [qualified]: null } : {}),
          ...(reread ? { DISABLED_TAB_LIST: '1' } : {}),
        },
      );
      const pending = launch.start().then((outcome) => {
        finished = true;
        return outcome;
      });
      if (!reread && mode !== 'later-throw') {
        try {
          expect(
            await Promise.race([
              offered.then(() => 'offered'),
              pending.then((o) => (o.kind === 'failed' ? o.error.message : o.kind)),
            ]),
          ).toBe('offered');
          expect(finished).toBe(false);
          const probe = coordinator.borrow('busy while displayed');
          expect(probe.kind).toBe('refused');
        } finally {
          release();
        }
      }
      const outcome = await pending;
      if (outcome.kind !== 'returned')
        throw outcome.kind === 'failed' ? outcome.error : Error('Unexpected header outcome');
      const { returnMap } = outcome.result;
      expect(outcome.logs.filter((log) => log === 'HEADER_BR')).toHaveLength(reread ? 1 : 0);
      expect(
        prepared.mock.calls.filter(
          ([sql]) =>
            // Composition probes select explicit columns, not a full record.
            sql.startsWith('SELECT * FROM ' + physical(m.table.id) + ' AS ') &&
            sql.endsWith(' LIMIT 2'),
        ),
      ).toHaveLength(reread ? 1 : 0);
      prepared.mockRestore();
      expect(outcome.diagnostics[0]).toContain('見出しキーにNULL');
      if (mode === 'later-throw') {
        expect(offers).toEqual([]);
        expect(outcome.diagnostics[1]).toContain('later detail exception');
      } else if (reread) {
        expect(offers).toEqual(['header']);
        expect(returnMap).toMatchObject({ DETAIL_BR: 'loaded', DETAIL_AR: 'loaded:loaded row' });
        expect(returnMap.SECOND_TAB).toBe(mode === 'tree' ? true : undefined);
      } else if (mode === 'detail') {
        expect(offers).toEqual(['unloaded-after-catch', 'unloaded-after-catch']);
        expect(outcome.logs).toContain('PARAMETER_CHILD live null');
        expect(returnMap).toMatchObject({
          DETAIL_BR: '',
          DETAIL_AR: ':initial row',
          RETURN_TO: '',
        });
        expect(returnMap).not.toHaveProperty('SECOND_TAB');
      } else if (specialKey) {
        expect(offers).toEqual(['unloaded-after-catch']);
        expect(returnMap).toMatchObject({ DETAIL_BR: '', AS_REACHED: true });
        if (mode === 'decimal')
          expect(returnMap).toMatchObject({ BR_KEY: '0', AR_KEY: '0', DETAIL_AR: ':initial row' });
        else expect(returnMap).not.toHaveProperty('DETAIL_AR');
      } else if (mode === 'header') {
        expect(offers).toEqual(['unloaded-after-catch', 'unloaded-after-catch']);
        expect(outcome.logs).toContain('HEADER_ARGS true null A live false');
        expect(returnMap.INSTANCE_MODE).toBe('EDIT');
      } else if (mode === 'row') {
        expect(offers).toEqual(['unloaded-after-catch', 'unloaded-after-catch']);
        expect(outcome.logs).toEqual([]);
        expect(returnMap).toEqual({
          TENANT: null,
          CODE: 'A',
          CONTEXT: 'live',
          DETAIL_BR: '',
          DETAIL_AR: ':initial row',
          AS_REACHED: true,
          RETURN_CODE: '99',
          RETURN_TO: '',
        });
      } else {
        expect(offers).toEqual(['unloaded-after-catch']);
        if (mode === 'instance' || mode === 'session')
          expect(returnMap).toMatchObject({
            CALLER_AFTER: 'yes',
            CHILD_CODE: '99',
            CHILD_NULL: null,
          });
      }
      expect(returnMap.RETURN_CODE).toBe(
        mode === 'session' ? '00' : headerUpdate ? '20' : update ? '10' : '99',
      );
      if (mode === 'menu' || mode === 'update-menu' || headerUpdate)
        expect(returnMap.RETURN_TO).toBe('MENU');
      if (mode === 'exit') expect(returnMap.RETURN_TO).toBe('');
      if (mode === 'update') expect(returnMap).not.toHaveProperty('RETURN_TO');
      expect(await launch.start()).toEqual(outcome);
      const observerBefore = image(observer);
      const owner = coordinator.borrow('post-close probe');
      if (owner.kind !== 'owned') throw Error('borrow leaked');
      const local = coordinator.manual(owner.owner, image);
      if (writesB) {
        expect(local.rows).toEqual([{ DAY: '2026-12-02', TEXT: 'detail B' }]);
        expect(local.audit).toEqual([
          {
            function_id: m.header.id,
            operation: 'operator-insert',
            before_json: JSON.stringify({ table: note, rows: [] }),
            after_json: JSON.stringify({
              table: note,
              rows: [{ DAY: '2026-12-02', REF: 'A       ', TEXT: 'detail B', UPDCOUNTER: '0' }],
            }),
          },
        ]);
        expect(local.versions).toEqual([
          { record_key: '["2026-12-02"]', token: expect.any(String) },
        ]);
        if (!publishedB) {
          expect(observerBefore).toEqual(empty);
          expect(outcome.receipts).toHaveLength(0);
          expect(workspace.calls.filter((call) => call === 'rewind')).toHaveLength(2);
          if (mode === 'exit')
            expect(
              coordinator.checkpoint(owner.owner, randomUUID(), {
                kind: 'explicit',
                permitted: true,
              }).kind,
            ).toBe('committed');
        } else {
          expect(observerBefore).toEqual(local);
          expect(outcome.receipts).toHaveLength(1);
        }
        expect(image(observer)).toEqual(publishedB || mode === 'exit' ? local : empty);
      } else expect(local).toEqual(empty);
      expect(coordinator.retire(owner.owner).kind).toBe('returned');
      expect(returnMap.CONTEXT).toBe('live');
    } finally {
      if (mode === 'tree') vi.mocked(HeaderInvocation.prototype.selectTreeNode).mockRestore();
      await store.closeExecutions();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
