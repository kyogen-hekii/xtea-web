import { test, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectStore } from './index';
import { callLifetimeFixture } from '../../../tests/fixtures/call-lifetime';
import { numberingFixture } from '../../../tests/fixtures/numbering';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';
import type { ExecutionReply, ExecutionState, ScriptParameters } from '@xtea/model';

function setup(
  prefix: string,
  configure?: (fixture: ReturnType<typeof callLifetimeFixture>) => void,
  workspaceEnabled = false,
) {
  const f = callLifetimeFixture(prefix);
  configure?.(f);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-lifetime-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  if (workspaceEnabled) store.enableSessionWorkspaceRoots();
  store.writeApplicationRecord(
    id,
    f.form.id,
    'create',
    {
      definitionRevision: 1,
      values: { ID: 'A', LABEL: '保存前' },
    },
    'owner',
  );
  const start = (
    functionId = f.form.id,
    parameters: ScriptParameters = { ID: 'A', INSTANCE_MODE: 'EDIT' },
  ) =>
    store.startExecution(
      id,
      functionId,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  const reply = (
    state: ExecutionState,
    input: Omit<ExecutionReply, 'stepId' | 'cancel'> & { cancel?: boolean },
  ) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, ...input },
      'owner',
    );
  const rows = () =>
    store
      .applicationList(id, f.child.id, {}, 'owner')
      .records.map((row) => row.key.ID)
      .sort();
  return { f, store, id, start, reply, rows };
}

function seedNumberControl(store: ProjectStore, id: string, documentId: string, tableId: string) {
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  try {
    db.prepare(
      `INSERT INTO ${quoteIdentifier(physicalTable(db, documentId, tableId))} (IDNUMBER,NRCURRENT,NRNUMDIGIT,TXPREFIX,FGWITHCD) VALUES (?,9,8,'N','F')`,
    ).run('PLAIN'.padEnd(16));
  } finally {
    db.close();
  }
}

function currentNumber(store: ProjectStore, id: string, documentId: string, tableId: string) {
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  try {
    return db
      .prepare(
        `SELECT NRCURRENT FROM ${quoteIdentifier(physicalTable(db, documentId, tableId))} WHERE IDNUMBER=?`,
      )
      .get('PLAIN'.padEnd(16))?.NRCURRENT;
  } finally {
    db.close();
  }
}

test('retained XF200 creates plain records without a NumberingTable', async () => {
  for (const workspaceEnabled of [false, true]) {
    const { f, store, id, start, reply } = setup(
      'PlainRecord' + (workspaceEnabled ? 'On' : 'Off'),
      undefined,
      workspaceEnabled,
    );
    const state = await start(f.controller.id, {});
    expect(state.pending?.dialog.kind).toBe('input');
    const record = await reply(state, { values: { '0': 'plain form' } });
    expect(record.pending?.dialog.kind).toBe('record');
    const written = await reply(record, {
      action: 'save',
      values: { [f.log.id + '.ID']: 'B', [f.log.id + '.TEXT']: 'plain form' },
    });
    expect(written.status, written.error).toBe('completed');
    if (written.status === 'failed') throw new Error(written.error);
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      expect(
        db
          .prepare(
            `SELECT ID,TEXT FROM ${quoteIdentifier(physicalTable(db, f.document.id, f.log.id))} WHERE ID='B'`,
          )
          .get(),
      ).toEqual({ ID: 'B', TEXT: 'plain form' });
    } finally {
      db.close();
    }
    await store.closeExecutions();
  }
});

test('retained XF200 rules can reach Session numbering callbacks', async () => {
  for (const workspaceEnabled of [false, true]) {
    const prefix = 'BorrowedNumbers' + (workspaceEnabled ? 'On' : 'Off');
    let controlId = '';
    const { f, store, id, start, reply } = setup(
      prefix,
      (fixture) => {
        const numbering = numberingFixture(prefix + '_Numbering');
        controlId = numbering.numbers.id;
        fixture.document.tables.push(numbering.numbers);
        fixture.document.attributes.NumberingTable = controlId;
        fixture.child.scripts.push(
          fixture.script(
            'BC',
            '',
            "session.setNextNumber('PLAIN',43); session.getNextNumber('PLAIN');",
          ),
        );
      },
      workspaceEnabled,
    );
    seedNumberControl(store, id, f.document.id, controlId);
    let state = await start(f.controller.id, {});
    expect(state.status, state.error).toBe('waiting');
    state = await reply(state, { values: { '0': 'answer' } });
    expect(state.pending?.dialog.kind).toBe('record');
    state = await reply(state, {
      action: 'save',
      values: { [f.log.id + '.ID']: 'B', [f.log.id + '.TEXT']: 'numbered child' },
    });
    expect(Number(currentNumber(store, id, f.document.id, controlId))).toBe(44);
    expect(state.status, state.error).toBe('completed');
    if (state.status === 'failed') throw new Error(state.error);
    await store.closeExecutions();
  }
});

test('ordinary record CALL retains mode, draft, field, oldValue and variant through input, nested child and recovery', async () => {
  for (const prefix of ['AlphaLifetime', 'DifferentLifetime']) {
    const { f, store, id, start, reply, rows } = setup(prefix);
    const parent = await start();
    const entered = await reply(parent, {
      action: 'recordButton',
      source: 'definition-1',
      values: { [f.table.id + '.LABEL']: 'draft' },
    });
    expect(entered.pending?.dialog.kind).toBe('input');
    const request = { stepId: entered.pending!.stepId, cancel: false, values: { '0': 'answer' } };
    const child = await store.replyExecution(id, parent.id, request, 'owner');
    expect(child.pending?.dialog.kind).toBe('record');
    expect(await store.replyExecution(id, parent.id, request, 'owner')).toEqual(child);
    expect(() =>
      store.replyExecution(id, parent.id, { ...request, values: { '0': 'forged' } }, 'owner'),
    ).toThrow('異なる');
    expect(() => store.executionState(id, parent.id, 'other')).toThrow('見つかりません');
    expect(await store.executionState(id, parent.id, 'owner')).toEqual(child);
    expect(() =>
      store.replyExecution(
        id,
        parent.id,
        { stepId: randomUUID(), cancel: true, values: {} },
        'owner',
      ),
    ).toThrow('終了');
    const restored = await reply(child, { cancel: true, values: {} });
    expect(restored.status, restored.error).toBe('waiting');
    const dialog = restored.pending!.dialog;
    expect(dialog.kind).toBe('record');
    if (dialog.kind !== 'record') throw new Error('record missing');
    expect(dialog.mode).toBe('EDIT');
    expect(dialog.values[f.table.id + '.LABEL']).toBe('draft');
    expect(dialog.values[f.table.id + '.TRACE']).toBe('checks:1');
    expect(dialog.message).toBe('answer / retained');
    const checked = await reply(restored, { action: 'check', values: {} });
    if (checked.pending?.dialog.kind !== 'record') throw new Error(checked.error);
    expect(checked.pending.dialog.values[f.table.id + '.TRACE']).toBe('checks:2');
    await reply(checked, { cancel: true, values: {} });
    expect(rows()).toEqual([]);
  }
});

test('a completed grandchild commits shared preceding work but parent cancellation removes only subsequent writes', async () => {
  const { f, start, reply, rows } = setup('DurableLifetime');
  let state = await start();
  state = await reply(state, { action: 'recordButton', source: 'definition-1', values: {} });
  state = await reply(state, { values: { '0': 'saved' } });
  state = await reply(state, {
    action: 'save',
    values: { [f.log.id + '.ID']: 'child', [f.log.id + '.TEXT']: 'durable' },
  });
  expect(state.status, state.error).toBe('waiting');
  expect(state.commits).toBe(1);
  await reply(state, { cancel: true, values: {} });
  expect(rows()).toEqual(['before-normal', 'child']);
});

test('numbered record CALL recovers 99 and exceptions, preserving explicit child commits', async () => {
  for (const [source, scenario, durable] of [
    ['definition-2', '99', false],
    ['definition-3', 'error', false],
    ['definition-4', 'committed-error', true],
  ] as const) {
    const { start, reply, rows } = setup('Recover' + scenario.replaceAll('-', ''));
    let state = await start();
    expect(state.status, state.error).toBe('waiting');
    state = await reply(state, { action: 'recordButton', source, values: {} });
    expect(state.status, state.error).toBe('waiting');
    expect(state.pending?.dialog.kind).toBe('record');
    await reply(state, { cancel: true, values: {} });
    expect(rows()).toEqual(durable ? ['before-' + scenario] : []);
  }
});

test('ordinary XF100 read suspends into input and child without replaying its VM, and retains page/query on recovery', async () => {
  const { f, store, id, start, reply } = setup('ListLifetime');
  let state = await start(f.list.id, {});
  const read = {
    stepId: state.pending!.stepId,
    action: 'selectionQuery' as const,
    cancel: false,
    query: { search: '保存', offset: 0, direction: 'asc' as const, refresh: randomUUID() },
    values: {},
  };
  const input = await store.replyExecution(id, state.id, read, 'owner');
  expect(input.pending?.dialog.kind).toBe('input');
  expect(await store.replyExecution(id, state.id, read, 'owner')).toEqual(input);
  expect(await store.executionState(id, state.id, 'owner')).toEqual(input);
  const child = await reply(input, { values: { '0': 'response' } });
  state = await reply(child, { cancel: true, values: {} });
  expect(state.status, state.error).toBe('waiting');
  if (state.pending?.dialog.kind !== 'selection') throw new Error(state.error);
  expect(state.pending.dialog.lastQuery?.search).toBe('保存');
  expect(state.pending.dialog.page?.records).toHaveLength(1);
  expect(state.pending.dialog.page?.records[0]?.values[f.table.id + '.TRACE']).toBe('resumed once');
  const stepId = state.pending.stepId;
  const requery = await reply(state, {
    action: 'selectionQuery',
    query: { search: '保存', offset: 0, direction: 'asc', refresh: randomUUID() },
    values: {},
  });
  expect(requery.pending?.dialog.kind).toBe('selection');
  expect(() =>
    store.replyExecution(id, state.id, { stepId, cancel: true, values: {} }, 'owner'),
  ).toThrow('異なる');
  await reply(requery, { cancel: true, values: {} });
});

test('async list query retains unconfirmed checked row models across read blocks and rejects forged offers', async () => {
  const { f, store, id, start, reply } = setup('CheckedQuery', (f) => {
    f.list.scripts = [];
    f.list.attributes.DetailFunction = '';
    f.list.attributes.InitialReadCount = '1';
    f.list.buttons = [{ caption: '返信', action: 'RETURN_ROWS' }];
  });
  store.writeApplicationRecord(
    id,
    f.form.id,
    'create',
    { definitionRevision: 1, values: { ID: 'B', LABEL: '保存前' } },
    'owner',
  );
  let state = await start(f.list.id, {});
  const refresh = randomUUID();
  state = await reply(state, {
    action: 'selectionQuery',
    query: { search: '', offset: 0, direction: 'asc', refresh },
    values: {},
  });
  if (state.pending?.dialog.kind !== 'selection') throw new Error(state.error);
  const row = state.pending.dialog.page!.records[0]!;
  const selection = { key: row.key, revision: row.revision };
  state = await reply(state, {
    action: 'selectionQuery',
    query: { search: '', offset: 1, direction: 'asc', refresh, more: true },
    selections: [selection],
    values: {},
  });
  if (state.pending?.dialog.kind !== 'selection') throw new Error(state.error);
  expect(state.pending.dialog.selected).toEqual([selection]);
  expect(state.pending.dialog.page?.records).toHaveLength(2);
  expect(() =>
    reply(state, {
      action: 'selectionQuery',
      query: { search: '', offset: 0, direction: 'asc' },
      selections: [{ key: row.key, revision: 'forged' }],
      values: {},
    }),
  ).toThrow('選び直し');
  await reply(state, { cancel: true, values: {} });
});

test('XF100 read child commits survive a later read-rule exception, without falsely flagging committed writes as pending', async () => {
  for (const fail of [false, true]) {
    const { f, start, reply, rows } = setup('ListCommit' + fail, (f) => {
      f.list.scripts[0]!.text += fail
        ? `
        var op=instance.createTableOperator('Insert','${f.log.id}'); op.addValue('ID','uncommitted'); op.execute();
        throw new Error('after committed read child');
      `
        : '';
    });
    let state = await start(f.list.id, {});
    state = await reply(state, {
      action: 'selectionQuery',
      query: { search: '', offset: 0, direction: 'asc' },
      values: {},
    });
    state = await reply(state, { values: { '0': 'answer' } });
    state = await reply(state, { action: 'save', values: { [f.log.id + '.ID']: 'read-child' } });
    if (fail) {
      // Direct XF100 has no parent guard to throw on99. XF100.java:1223–1230
      // catches the script exception; :855–867 displays/logs it, rolls back and
      // :815–818 closes with99 (not another commit, :833–837); execute returns
      // the Map normally at :506. Earlier real
      // child commits survive; only the subsequent uncommitted insert is undone.
      expect(state.status).toBe('completed');
      // FIX-1118c/49 preserves the live child-return members and logs the fault
      // without adding RETURN_MESSAGE to the XF100 Map.
      expect(state.result).toEqual({ RETURN_CODE: '99', ID: 'read-child' });
      expect(state.logs.some((line) => line.includes('after committed read child'))).toBe(true);
      expect(state.pending).toBeUndefined();
      expect(state.commits).toBe(1);
    } else {
      expect(state.status, state.error).toBe('waiting');
      state = await reply(state, { cancel: true, values: {} });
      expect(state.status, state.error).toBe('completed');
    }
    expect(rows()).toEqual(['read-child']);
  }
});

test('ordinary record picking does not execute invocation read rules; the retained open executes them once', async () => {
  const { f, store, id, start, reply } = setup('PickerLifetime', (f) => {
    f.form.scripts.push(
      f.script(
        'AR',
        'BR()',
        `
      var count=(instance.getVariant('opens')||0)+1; instance.setVariant('opens',count);
      if(count!==1) throw new Error('open replay');
      var input=session.getInputDialog(); input.request('record open');
    `,
      ),
    );
  });
  expect(store.applicationPicker(id, f.form.id, {}, 'owner').records).toHaveLength(1);
  const state = await start();
  expect(state.pending?.dialog.kind).toBe('input');
  const opened = await reply(state, { values: {} });
  expect(opened.pending?.dialog.kind).toBe('record');
  await reply(opened, { cancel: true, values: {} });
});

test('record buttons route self, ancestor and MENU according to XF200.returnTo, rejecting disabled or forged button sources', async () => {
  for (const route of ['self', 'ancestor', 'MENU']) {
    const { f, start, reply } = setup('Route' + route, (f) => {
      f.controller.scripts[0]!.text = `instance.returnMap.put('RETURN_TO','${route === 'self' ? f.form.id : route}');`;
    });
    const parent = await start();
    const state = await reply(parent, {
      action: 'recordButton',
      source: 'definition-1',
      values: {},
    });
    if (route === 'self') {
      expect(state.pending?.dialog.kind).toBe('record');
      const closed = await reply(state, { cancel: true, values: {} });
      expect(closed.result?.RETURN_TO).toBeUndefined();
    } else {
      expect(state.status, state.error).toBe('completed');
      expect(state.result?.RETURN_TO).toBe(route === 'MENU' ? 'MENU' : undefined);
    }
    const disabled = await start(f.form.id, {
      ID: 'A',
      INSTANCE_MODE: 'EDIT',
      DISABLED_BUTTON_LIST: '3',
    });
    expect(() =>
      reply(disabled, { action: 'recordButton', source: 'definition-1', values: {} }),
    ).toThrow('呼出');
    expect(() =>
      reply(disabled, { action: 'recordButton', source: f.controller.id, values: {} }),
    ).toThrow('呼出');
    await reply(disabled, { cancel: true, values: {} });
  }
});

const routedCallCases = (['DISPLAY', 'EDIT', 'ADD', 'COPY'] as const).flatMap((mode) =>
  (['MENU', 'ancestor', 'self'] as const).flatMap((route) =>
    (['00', '10', '20', '30', '99'] as const).map((code) => ({ mode, route, code })),
  ),
);

test.each(routedCallCases)(
  'RV-01: $mode CALL $route/$code routes, copies code, then rereads without a second close normalization',
  async ({ mode, route, code }) => {
    const { f, start, reply, store, id } = setup('Routed' + mode + route + code, (f) => {
      f.form.buttons.push({ caption: 'copy', action: 'COPY', number: '9', position: 6 });
      f.form.scripts = [
        f.script(
          'AR',
          'BR()',
          `
      var count=(instance.getVariant('reads')||0)+1; instance.setVariant('reads',count);
      if(count===1) {
        instance.setVariant('field',${f.table.id}_LABEL);
        instance.returnMap.put('RETURN_CODE','00');
      } else {
        if(instance.getVariant('field')!==${f.table.id}_LABEL) throw new Error('reread replaced field');
        if(instance.returnMap.get('RETURN_CODE')!=='${code}') throw new Error('code not copied before reread');
        var input=session.getInputDialog(); input.request('CALL reread after routing');
      }
      session.setAttribute('CallReads',String(count));
      ${f.table.id}_TRACE.value='reads:'+count;
    `,
        ),
      ];
      f.controller.scripts[0]!.text = `
      var op=instance.createTableOperator('Update','${f.table.id}');
      op.addKeyValue('ID','A'); op.addValue('LABEL','child value'); op.execute(); instance.commit();
      instance.returnMap.put('RETURN_TO','${route === 'self' ? f.form.id : route}');
      instance.returnMap.put('RETURN_CODE','${code}');
      instance.returnMap.put('CHILD_ONLY','must not merge');
    `;
    });
    let state = await start(f.form.id, {
      ID: 'A',
      ...(['EDIT', 'ADD'].includes(mode) ? { INSTANCE_MODE: mode } : {}),
    });
    if (mode === 'COPY') state = await reply(state, { action: 'copy', values: {} });
    expect(state.pending?.dialog.kind, state.error).toBe('record');
    state = await reply(state, { action: 'recordButton', source: 'definition-1', values: {} });
    const reread = ['10', '20'].includes(code);
    if (reread) {
      // Even a non-self returnTo has already closed the native screen, but CALL still rereads.
      expect(state.pending?.dialog.kind, state.error).toBe('input');
      expect(state.pending?.dialog.title).toBe('CALL reread after routing');
      state = await reply(state, { values: {} });
    }
    if (route === 'self') {
      expect(state.pending?.dialog.kind, state.error).toBe('record');
      if (state.pending?.dialog.kind !== 'record') throw new Error(state.error);
      expect(state.pending.dialog.mode).toBe(mode);
      expect(state.pending.dialog.values[f.table.id + '.TRACE']).toBe(
        reread ? 'reads:2' : 'reads:1',
      );
      state = await reply(state, { cancel: true, values: {} });
    }
    expect(state.status, state.error).toBe('completed');
    const normalCloseCode = mode === 'EDIT' ? '21' : mode === 'DISPLAY' ? '00' : '11';
    expect(state.result?.RETURN_CODE).toBe(
      route === 'self' && code === '00' ? normalCloseCode : code,
    );
    expect(state.result?.RETURN_TO).toBe(route === 'MENU' ? 'MENU' : undefined);
    expect(state.result?.CHILD_ONLY).toBeUndefined();
    expect(store.activeApplication(id, 'owner').session.attributes.CallReads).toBe(
      reread ? '2' : '1', // Session read counters survive self EXIT's SQL rollback.
    );
  },
);

test('record CALL rereads only on 10/20, using the same VM and current mode rather than reconstructing an invocation', async () => {
  for (const code of ['00', '10', '20', '30']) {
    const { f, start, reply } = setup('Refresh' + code, (f) => {
      f.form.scripts = [
        f.script(
          'AR',
          'BR()',
          `
        var held=instance.getVariant('field');
        if(held && held!==${f.table.id}_LABEL) throw new Error('field replaced on reread');
        instance.setVariant('field',${f.table.id}_LABEL);
        var count=(instance.getVariant('reads')||0)+1; instance.setVariant('reads',count);
        ${f.table.id}_TRACE.value='reads:'+count;
      `,
        ),
      ];
      f.controller.scripts[0]!.text = `
        var op=instance.createTableOperator('Update','${f.table.id}');
        op.addKeyValue('ID','A'); op.addValue('LABEL','child value'); op.execute();
        instance.commit(); instance.returnMap.put('RETURN_CODE','${code}');
      `;
    });
    let state = await start();
    state = await reply(state, {
      action: 'recordButton',
      source: 'definition-1',
      values: { [f.table.id + '.LABEL']: 'draft' },
    });
    expect(state.status, state.error).toBe('waiting');
    if (state.pending?.dialog.kind !== 'record') throw new Error(state.error);
    expect(state.pending.dialog.mode).toBe('EDIT');
    const reread = ['10', '20'].includes(code);
    expect(state.pending.dialog.values[f.table.id + '.LABEL']).toBe(
      reread ? 'child value' : 'draft',
    );
    expect(state.pending.dialog.values[f.table.id + '.TRACE']).toBe(reread ? 'reads:2' : 'reads:1');
    await reply(state, { cancel: true, values: {} });
  }
});

test('XF390 owning report runtime diagnoses malformed block definitions on direct and common invocation', async () => {
  const { f, start, reply } = setup('MalformedXF390', (f) => {
    f.controller.type = 'XF390';
    f.form.scripts[0]!.text = `instance.callFunction('${f.controller.id}');`;
  });
  // XF390:147–153 loads specifications inside execute's catch188–192;
  // :493–507 rolls back and returns99. A native caller receives that Map,
  // not an escaping exception (XF000:471–497); diagnostics are separate.
  const direct = await start(f.controller.id, {});
  expect(direct.status).toBe('failed'); // Direct-root presentation only.
  expect(direct.error).toContain('表ブロックは1〜10');
  expect(direct.result?.RETURN_CODE).toBe('99');
  const common = await start();
  expect(common.status, common.error).toBe('waiting');
  expect(common.pending?.dialog.kind).toBe('record');
  expect(common.pending?.dialog.message).toContain('表ブロックは1〜10');
  expect(common.logs.join('\n')).toContain('表ブロックは1〜10');
  expect(common.commits).toBe(0);
  const closed = await reply(common, { cancel: true, values: {} });
  expect(closed.status, closed.error).toBe('completed');
  expect(closed.result?.RETURN_CODE).toBe('99');
  expect(closed.result).not.toHaveProperty('RETURN_MESSAGE');
  expect(closed.outputs ?? []).toEqual([]);
});

test('XF310 uses its owning runtime and explicitly rejects a malformed aggregate rather than emulating another screen', async () => {
  const { f, start } = setup('MalformedAggregate', (f) => {
    f.controller.type = 'XF310';
    f.form.scripts[0]!.text = `instance.callFunction('${f.controller.id}');`;
  });
  const ordinary = await start(f.controller.id, { ID: 'A' });
  expect(ordinary.status, ordinary.error).toBe('failed');
  expect(ordinary.error).toContain('1つの明細定義');
  const common = await start();
  expect(common.status, common.error).toBe('failed');
  expect(common.error).toContain('1つの明細定義');
});
