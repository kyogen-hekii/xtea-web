import { afterEach, expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newField,
  type ExecutionReply,
  type ExecutionState,
  type ScriptParameters,
} from '@xtea/model';
import {
  aggregateKeyInputFixture,
  aggregateUiAddFixture,
  keyOwnerCase,
  keyNestedCase,
  keyRule,
} from '../../../tests/fixtures/aggregate-key-input';
import { ProjectStore } from './index';

const stores: ProjectStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.closeExecutions();
});
function setup(native = false, change?: (f: ReturnType<typeof aggregateKeyInputFixture>) => void) {
  const f = aggregateKeyInputFixture(native);
  change?.(f);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'r22-keys-')));
  stores.push(store);
  const id = store.create({ name: 'key ownership' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(id, 'HeaderEdit', 'create', {
    definitionRevision: 1,
    values: { ...f.key, TITLE: 'parent' },
  });
  store.writeApplicationRecord(id, 'LineEdit', 'create', {
    definitionRevision: 1,
    values: { ...f.rowLinks(f.key), [f.number]: '1', TEXT: 'detail' },
  });
  const start = (functionId = f.root.id, parameters: ScriptParameters = {}) =>
    store.startExecution(
      id,
      functionId,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  const reply = (s: ExecutionState, input: Partial<ExecutionReply> = {}) =>
    store.replyExecution(
      id,
      s.id,
      { stepId: s.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  return { ...f, store, id, start, reply };
}
function input(s: ExecutionState) {
  expect(s.status, s.error).toBe('waiting');
  expect(s.pending?.dialog.kind).toBe('input');
  return s.pending!.dialog;
}
function aggregate(s: ExecutionState) {
  expect(s.status, s.error).toBe('waiting');
  if (s.pending?.dialog.kind !== 'aggregate') throw Error('expected aggregate');
  return s.pending.dialog;
}

for (const native of [false, true]) {
  for (const invocation of ['instance', 'session', 'session-separate'] as const) {
    for (const ending of ['confirmed', 'cancel', 'retry-cancel', 'failure'] as const) {
      test(`R22 Web/imported=${native} ${invocation} ${ending}: borrowed Map, shared graph and RETURN are independent`, async () => {
        const f = setup(native, (f) => keyOwnerCase(f, invocation, ending));
        let s = await f.start();
        expect(input(s).fields.every((field) => field.value === '')).toBe(true);
        // Recovery is observation, not a second invoke or key-Map rebind.
        expect(f.store.executionState(f.id, s.id, 'owner')).toEqual(s);
        if (ending === 'cancel') s = await f.reply(s, { cancel: true });
        else {
          const answer = { stepId: s.pending!.stepId, values: f.otherKey, cancel: false };
          s = await f.store.replyExecution(f.id, s.id, answer, 'owner');
          if (ending !== 'failure') {
            expect(input(s).message).toContain('見つかりません');
            expect(
              Object.fromEntries(input(s).fields.map((field) => [field.key, field.value])),
            ).toEqual(f.otherKey);
            expect(await f.store.replyExecution(f.id, s.id, answer, 'owner')).toEqual(s);
            expect(f.store.executionState(f.id, s.id, 'owner')).toEqual(s);
            if (ending === 'retry-cancel') s = await f.reply(s, { cancel: true });
            else {
              s = await f.reply(s, { values: f.key });
              expect(aggregate(s).snapshot.header.key).toEqual(f.key);
              s = await f.reply(s, { cancel: true });
            }
          }
        }
        if (ending === 'failure') {
          expect(s.status).toBe('completed');
          expect(s.result?.RETURN_CODE).toBe(invocation === 'instance' ? '99' : '00');
          expect(s.logs.join('\n')).toContain('key BR failed');
          expect(s.logs).toContain('FAILURE_MAP_OK');
          expect(s.result?.MAP_OK).toBe(true);
        } else {
          expect(s.status, s.error).toBe('completed');
          expect(s.result?.MAP_OK).toBe(true);
        }
      });
    }
    test(`R22 Web/imported=${native} ${invocation}: complete supplied keys keep the borrowed Map`, async () => {
      const f = setup(native, (f) => keyOwnerCase(f, invocation, 'confirmed', true));
      let s = await f.start();
      aggregate(s);
      s = await f.reply(s, { cancel: true });
      expect(s.status, s.error).toBe('completed');
      expect(s.result?.MAP_OK).toBe(true);
    });
  }
  test(`R22 Web/imported=${native}: cancelling after rejected blank input preserves original RETURN arguments`, async () => {
    const f = setup(native, (f) => keyOwnerCase(f, 'instance', 'cancel'));
    let s = await f.start();
    input(s);
    s = await f.reply(s);
    input(s);
    s = await f.reply(s, { cancel: true });
    expect(s.status, s.error).toBe('completed');
    expect(s.result?.MAP_OK).toBe(true);
  });
  test(`R22 Web/imported=${native}: menu/direct key entry, invalid blank, retry and RETURN arguments`, async () => {
    const f = setup(native);
    let s = await f.start(f.aggregate.id, { KEEP: 'menu' });
    input(s);
    s = await f.reply(s); // Blank validation keeps the same wait, no read.
    input(s);
    s = await f.reply(s, { values: f.otherKey });
    input(s);
    s = await f.reply(s, { values: f.key });
    aggregate(s);
    s = await f.reply(s, { cancel: true });
    expect(s.result).toMatchObject({ KEEP: 'menu', ...f.key, RETURN_CODE: '21' });
  });
}

for (const invocation of ['instance', 'session'] as const) {
  test(`R22 nested ${invocation}: owned Map survives a waiting child and RETURN follows the call API`, async () => {
    const f = setup(false, (f) => {
      keyNestedCase(f, invocation);
      f.header.fields.push({
        ...newField('REPLAY_AMOUNT', 'Replay amount'),
        type: 'DECIMAL',
        size: 12,
        scale: 2,
      });
      const root = f.root.scripts[0]!;
      root.text = root.text.replace('owner.size()!==1', 'owner.size()!==3').replace(
        `instance.callFunction('${f.aggregate.id}');`,
        `
        const ev=instance.createTableEvaluator('${f.header.id}');ev.addKeyValue('REPLAY_AMOUNT >','0.1');
        const sql=ev.getSQLToSelect();
        owner.put('SQL_UNCHANGED',sql);owner.put('SQL_REPLACED',sql);owner.put('SQL_REPLACED',String(sql));
        owner.put('SQL_DELETED',sql);owner.remove('SQL_DELETED');
        instance.callFunction('${f.aggregate.id}');
        if(owner.get('SQL_UNCHANGED')!==sql || owner.get('SQL_REPLACED')!==String(sql) || owner.containsKey('SQL_DELETED'))
          throw Error('caller diagnostic slots changed');
        if(instance.createTableOperator(owner.get('SQL_UNCHANGED')).execute()!==0) throw Error('wrong diagnostic result');
      `,
      );
    });
    let s = await f.start();
    input(s);
    s = await f.reply(s, { values: f.key });
    expect(input(s).title).toBe('nested key owner');
    expect(f.store.executionState(f.id, s.id, 'owner')).toEqual(s);
    s = await f.reply(s);
    aggregate(s);
    s = await f.reply(s, { cancel: true });
    expect(s.status, s.error).toBe('completed');
    expect(s.result?.MAP_OK).toBe(true);
  });
}

for (const retirement of ['session', 'store', 'project-restore'] as const) {
  test(`R22 ${retirement}: waiting owner follows existing retirement/restore policy`, async () => {
    const f = setup();
    const backup = f.store.exportBackup(f.id);
    const s = await f.start(f.aggregate.id);
    input(s);
    if (retirement === 'session') {
      expect(() => f.store.endApplicationSession(f.id, 'owner')).toThrow('実行中');
      expect(f.store.executionState(f.id, s.id, 'owner')).toEqual(s);
      await f.store.cancelExecution(f.id, s.id, 'owner');
      f.store.endApplicationSession(f.id, 'owner');
    } else if (retirement === 'store') await f.store.closeExecutions();
    else {
      // Restore creates an independent project, never replaces a live owner's graph.
      const preview = f.store.previewBackup(Buffer.from(JSON.stringify(backup)), 'restore-owner');
      f.store.confirmRestore(preview.id, 'restore-owner');
      expect(f.store.executionState(f.id, s.id, 'owner')).toEqual(s);
      await f.store.cancelExecution(f.id, s.id, 'owner');
    }
    expect(() => f.reply(s, { values: f.key })).toThrow();
  });
}

test('R22 UI ADD from XF300 uses the shared graph guard for an XF310 key-entry child', async () => {
  const f = aggregateUiAddFixture();
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'r22-add-')));
  stores.push(store);
  const id = store.create({ name: 'UI ADD key Map' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  for (const [fn, values] of [
    [f.edit.id, { TENANT: '0', CODE: 'A', TITLE: 'parent' }],
    ['AggregateAdd_TASK_EDIT', { YEAR: '0', OWNER: 'A', SEQ: '1', LABEL: 'detail' }],
    ['HeaderEdit', { ...f.childKey, TITLE: 'child parent' }],
    ['LineEdit', { ...f.childLinks, SLOT: '1', TEXT: 'child detail' }],
  ] as const)
    store.writeApplicationRecord(id, fn, 'create', { definitionRevision: 1, values });
  const reply = (s: ExecutionState, payload: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      s.id,
      { stepId: s.pending!.stepId, cancel: false, values: {}, ...payload },
      'owner',
    );
  let s = await store.startExecution(
    id,
    f.root.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  if (s.pending?.dialog.kind !== 'header') throw Error(s.error);
  s = await reply(s, {
    action: 'headerButton',
    source: s.pending.dialog.buttons.find((b) => b.action === 'ADD')!.id,
  });
  input(s);
  s = await reply(s, { values: f.childKey });
  aggregate(s);
  s = await reply(s, { cancel: true });
  if (s.pending?.dialog.kind !== 'header') throw Error(s.error);
  s = await reply(s, {
    action: 'headerButton',
    source: s.pending.dialog.buttons.find((b) => b.action.startsWith('CALL('))!.id,
  });
  expect(s.pending?.dialog.kind, s.error).toBe('header');
  s = await reply(s, { cancel: true });
  expect(s.status, s.error).toBe('completed');
  expect(s.result?.ADD_MAP_OK).toBe(true);
});

test('R22 CALL_TO_ADD consumes child RETURN keys while its own parameter Map remains independent', async () => {
  const f = setup(false, (f) => {
    const child = structuredClone(f.aggregate);
    child.id = 'AdditionKeys';
    child.name = '行追加キー';
    child.scripts = [
      keyRule(
        "instance.returnMap.put('RETURN_CODE','00');instance.returnMap.put('PICK','from RETURN');",
      ),
    ];
    f.document.functions.push(child);
    f.aggregate.buttons.push({
      action: `CALL_TO_ADD(${child.id}) PUT_FROM(${f.header.id}.TITLE) PUT_TO(EXTRA) GET_FROM(PICK) GET_TO(${f.line.id}.TEXT)`,
      caption: '外部追加',
      number: '8',
      position: 4,
    });
    f.root.scripts = [
      keyRule(
        `instance.parmMap.put('REGION','north');instance.parmMap.put('DOC','A');instance.parmMap.put('KEEP','caller');instance.callFunction('${f.aggregate.id}');if(instance.parmMap.containsKey('EXTRA') || instance.parmMap.get('KEEP')!=='caller')throw Error('exchange Map leaked');instance.returnMap.put('MAP_OK',true);`,
        'execute',
      ),
    ];
  });
  let s = await f.start();
  const d = aggregate(s);
  const button = d.buttons!.find((button) => button.action.startsWith('CALL_TO_ADD'))!;
  const snapshot = d.snapshot;
  s = await f.reply(s, {
    action: 'aggregateAddition',
    aggregateAddition: {
      action: 'call',
      key: f.key,
      revision: snapshot.revision,
      button: Number(button.id),
      draft: {
        header: {},
        rows: snapshot.rows.map((row) => ({
          operation: 'update',
          key: row.key,
          revision: row.revision,
          values: {},
        })),
      },
    },
  });
  input(s);
  s = await f.reply(s, { values: f.key });
  aggregate(s);
  s = await f.reply(s, { cancel: true });
  const restored = aggregate(s);
  expect(restored.input?.rows.at(-1)?.values.TEXT).toBe('from RETURN');
  s = await f.reply(s, { cancel: true });
  expect(s.status, s.error).toBe('completed');
  expect(s.result?.MAP_OK).toBe(true);
});
