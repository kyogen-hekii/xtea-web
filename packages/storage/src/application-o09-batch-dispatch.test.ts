import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { BatchDialog, ExecutionReply } from '@xtea/model';
import reference from '../../../docs/inventory/driver-batch-dispatch-1113b-reference.json';
import update from '../../../docs/inventory/driver-batch-update-endings-1118-reference.json';
import { o09NativeBatch } from '../../../tests/fixtures/o09-native-batch';
import historical from '../../../docs/inventory/driver-batch-1111a-reference.json';
import { provenanceErrors } from '../../../tools/o09-comparison';
import {
  o09BatchDispatch,
  dispatchLogical,
  type BatchDispatchCase,
} from '../../../tests/fixtures/o09-batch-dispatch';
import { ProjectStore } from './index';
import { ScriptExecution } from './application-execution';
import { newRuntimeSession } from './application-session';
import { StorageError } from './errors';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';

test('W06 actual original dispatch catch is separate from historical Headless and ordinary XF00099', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  for (const side of ['binary', 'pinned'] as const) {
    const old = historical[side].batchWrites[8]!;
    expect(old.case).toBe('dispatch-error');
    expect(old.exceptions).toEqual(['java.awt.HeadlessException']);
    expect(old.reply).toBe('ERROR');
    for (const item of reference[side].batchDispatchOutcomes) {
      expect(item.originalHandlers).toBe(true);
      expect(item.reply).toBe('UPDATE');
      expect(item.successors).toHaveLength(2);
      if (item.case === 'dispatch-error') {
        expect(item.successors[0]!.returned!.RETURN_CODE).toBe('00');
        expect(item.successors[1]!.returned).toBeUndefined();
        expect(item.notifications).toBe(1);
        expect(
          item.notificationStacks.some((s) => s?.includes('XF110_SubList.checkErrorsToUpdate')),
        ).toBe(true);
        expect(item.durableAudit).toEqual([]);
      }
      if (item.case === 'child99') {
        expect(item.successors.map((c) => c.returned?.RETURN_CODE)).toEqual(['99', '00']);
        expect(item.durableAudit).toEqual([{ TAG: 'B' }]);
        expect(
          item.notificationStacks.some((s) => s?.includes('XF000.cancelWithScriptException')),
        ).toBe(true);
      }
    }
  }
  const stable = (side: typeof reference.binary) =>
    side.batchDispatchOutcomes.map(
      ({
        case: kind,
        checkpoint,
        durableDetails,
        durableHeaders,
        durableAudit,
        durableCallerPending,
        reply,
        trace,
      }) => ({
        kind,
        checkpoint,
        durableDetails,
        durableHeaders,
        durableAudit,
        durableCallerPending,
        reply,
        trace,
      }),
    );
  expect(stable(reference.binary)).toEqual(stable(reference.pinned));
});
type UpdateCase = (typeof update.binary.batchUpdateEndings)[number];
async function observe(
  imported: boolean,
  item: BatchDispatchCase | UpdateCase,
  catchRefusal?: boolean,
  transfer?:
    | 'argument'
    | 'return'
    | 'nested'
    | 'value'
    | 'cycle'
    | 'type'
    | 'json'
    | 'argumentGetter'
    | 'returnGetter'
    | 'dialog'
    | 'candidates'
    | 'candidateShape'
    | 'dialogSchema'
    | 'checkListText'
    | 'operatorWire'
    | 'sessionWire'
    | 'evaluatorWire',
) {
  const f = 'scenario' in item ? o09NativeBatch(imported, item) : o09BatchDispatch(imported, item),
    store = new ProjectStore(mkdtempSync(join(tmpdir(), 'o09-dispatch-'))),
    id = store.create({ name: 'Dispatch boundary' }).id;
  if ('scenario' in item) {
    f.caller.scripts[0]!.text = item.rootScript;
    if (catchRefusal !== undefined) {
      const phase = phaseName(item);
      const [setup, statement, cleanup]: readonly [string, string, string] =
        transfer === undefined
          ? [
              '',
              "instance.createTableOperator('UPDATE BATCH_PENDING SET ID=ABS(ID)').execute();",
              '',
            ]
          : (
              {
                argument: [
                  "instance.parmMap.put(5,'bad');",
                  `instance.callFunction('${f.child.id}');`,
                  'instance.parmMap.remove(5);',
                ],
                return: [
                  "instance.returnMap.put(5,'bad');",
                  `instance.callFunction('${f.child.id}');`,
                  'instance.returnMap.remove(5);',
                ],
                argumentGetter: [
                  `var prop='parmMap', saved=instance[prop], bad=new ScriptMap(); bad.put(5,1);
                   Object.defineProperty(instance,prop,{configurable:true,get(){bad.toJSON();}});`,
                  `instance.callFunction('${f.child.id}');`,
                  'Object.defineProperty(instance,prop,{configurable:true,writable:true,value:saved});',
                ],
                returnGetter: [
                  `var prop='returnMap', saved=instance[prop], bad=new ScriptMap(); bad.put(5,1);
                   Object.defineProperty(instance,prop,{configurable:true,get(){bad.toJSON();}});`,
                  `instance.callFunction('${f.child.id}');`,
                  'Object.defineProperty(instance,prop,{configurable:true,writable:true,value:saved});',
                ],
                dialog: [
                  '',
                  `session.getInputDialog().addField('Field','ALPHA').setSize(10001);`,
                  '',
                ],
                candidates: ['', "BATCH_ROWS_AMOUNT.setValueList(Array(1001).fill('1'));", ''],
                candidateShape: ['', 'BATCH_ROWS_AMOUNT.setValueList([1]);', ''],
                dialogSchema: [
                  "var dialog=session.getOptionDialog(); dialog.addOption('yes');",
                  "dialog.request('x'.repeat(1001));",
                  '',
                ],
                checkListText: [
                  '',
                  "session.getCheckListDialog().addRow('A','x'.repeat(1001));",
                  '',
                ],
                operatorWire: [
                  "var op=instance.createTableOperator('SELECT','BATCH_ROWS'); op.addKeyValue('ID',1n);",
                  'op.execute();',
                  '',
                ],
                sessionWire: ['', "session.setAttribute('bad',1n);", ''],
                evaluatorWire: [
                  "var evaluator=instance.createTableEvaluator('BATCH_ROWS'); evaluator.addKeyValue('ID',1n);",
                  'evaluator.select();',
                  '',
                ],
                nested: [
                  "var m=new ScriptMap(), inner=new ScriptMap(); inner.put(false,1); m.put('inner',inner);",
                  `session.executeFunction('${f.child.id}',m);`,
                  'inner.remove(false);',
                ],
                value: [
                  "var m=new ScriptMap(); m.put('value',Symbol('unsupported wire value'));",
                  `session.executeFunction('${f.child.id}',m);`,
                  "m.remove('value');",
                ],
                cycle: [
                  "var m=new ScriptMap(), cyclic={}; cyclic.self=cyclic; m.put('value',cyclic);",
                  `session.executeFunction('${f.child.id}',m);`,
                  'delete cyclic.self;',
                ],
                type: ['', `session.executeFunction('${f.child.id}',{});`, ''],
                json: [
                  "var m=new ScriptMap(); m.put('value',{toJSON(){throw Error('bad wire');}});",
                  `session.executeFunction('${f.child.id}',m);`,
                  "m.remove('value');",
                ],
              } as const
            )[transfer];
      const denial =
        setup +
        (catchRefusal ? `try {${statement}} catch(e){${cleanup}} instance.commit();` : statement);
      const target = (phase === 'AC' ? f.header : f.detail).scripts.find((s) =>
        s.text.includes(`actual batch update ${phase} failure`),
      )!;
      target.text = target.text.replace(
        `throw Error('actual batch update ${phase} failure');`,
        denial,
      );
      f.caller.scripts[0]!.text = item.rootScript.replace(
        `instance.callFunction('${f.batch.id}');`,
        `instance.createTableOperator('INSERT INTO BATCH_PENDING (ID) VALUES(2)').execute();
         try { instance.callFunction('${f.batch.id}'); } catch(e) { try { instance.commit(); } catch(e) {} }`,
      );
    }
  }
  let execution: ScriptExecution | undefined;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const path = join(store.root, id, 'data.sqlite3');
  function snapshot(connection?: ReturnType<typeof openDatabase>) {
    const db = connection ?? openDatabase(path);
    try {
      const rows = (table: string, order: string) =>
        db
          .prepare(
            `SELECT * FROM ${q(physicalTable(db, f.document.id, table))} ORDER BY ${q(order)}`,
          )
          .all() as Record<string, unknown>[];
      return {
        details: dispatchLogical(rows(f.detail.id, 'ID')),
        headers: dispatchLogical(rows(f.header.id, 'TAG')),
        audit: dispatchLogical(rows(f.audit.id, 'TAG')),
        pending: dispatchLogical(rows('BATCH_PENDING', 'ID')),
        versions: db
          .prepare('SELECT * FROM xtea_app_versions ORDER BY document,table_id,record_key')
          .all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
      };
    } finally {
      if (!connection) db.close();
    }
  }
  try {
    const seed = await store.startExecution(
      id,
      f.seed.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'seed-owner',
    );
    expect(seed.status, seed.error).toBe('completed');
    const baseline = snapshot(),
      db = openDatabase(path),
      session = newRuntimeSession(db, f.document, 1),
      entered: string[] = [],
      left: string[] = [],
      published: unknown[] = [];
    let checkpoint = baseline,
      deny = false,
      beforeDenied: ReturnType<typeof snapshot> | undefined,
      deniedFrames: { functionId: string; depth: number }[] | undefined,
      closed = false;
    execution = new ScriptExecution(
      db,
      f.document,
      session,
      f.caller.id,
      {},
      (value, reason) => {
        published.push({ reason, attributes: structuredClone(value.attributes) });
        if (reason === 'commit' && item.checkpoint && checkpoint === baseline)
          checkpoint = snapshot();
      },
      () => {
        closed = true; // ScriptExecution already disposes its owned connection.
      },
      undefined,
      undefined,
      undefined,
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      (phase) => {
        if (item.case === 'dispatch-error' && phase === 'dispatch' && deny) {
          deniedFrames = execution!.authorizationFrames();
          beforeDenied = snapshot(db);
          throw new StorageError('W06 trusted second successor dispatch denied', 503);
        }
      },
      {
        enter: (frame) => {
          entered.push(frame.functionId);
        },
        leave: (frame) => {
          left.push(frame.functionId);
          if (frame.functionId === f.child.id) deny = true;
        },
      },
    );
    let state = await execution.start();
    const reply = async (input: Partial<ExecutionReply>) => {
      state = await execution!.reply({
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        ...input,
      });
      return state;
    };
    const dialog = () => {
      expect(state.status, state.error).toBe('waiting');
      if (state.pending?.dialog.kind !== 'batch') throw Error('Batch pipeline not entered');
      return state.pending.dialog as BatchDialog;
    };
    await reply({ action: 'batchQuery', query: { search: '', offset: 0, direction: 'asc' } });
    const selected = dialog().page!.records.map(({ key, revision }) => ({ key, revision }));
    expect(selected).toHaveLength(3);
    await reply({
      action: 'batchButton',
      source: dialog().buttons.find((b) => b.action === 'NEXT')!.id,
      selections: selected,
    });
    expect(dialog().stage).toBe('edit');
    await reply({
      action: 'batchButton',
      source: dialog().buttons.find((b) => b.action === 'UPDATE')!.id,
    });
    expect(state.status, 'UPDATE must reach a terminal state for these inputs').not.toBe('waiting');
    const after = snapshot();
    expect(closed).toBe(true);
    expect(() => db.prepare('SELECT 1')).toThrow('not open');
    return {
      state,
      after,
      baseline,
      checkpoint,
      beforeDenied,
      deniedFrames,
      entered,
      left,
      published,
      child: f.child.id,
      batch: f.batch.id,
      root: f.caller.id,
    };
  } finally {
    if (execution?.state.status === 'waiting') await execution.cancel('test cleanup');
    await store.closeExecutions();
    rmSync(store.root, { recursive: true, force: true });
  }
}
const normal = 'update-multiple';
const completionMessage = '3件のRowsを更新しました。2件のHeadersを登録しました。';
const phaseName = (item: { scenario: string }) => item.scenario.split('-')[0]!.toUpperCase();
const outcomeData = (item: UpdateCase) => ({
  details: dispatchLogical(item.durableDetails),
  headers: dispatchLogical(item.durableHeaders),
  pending: dispatchLogical(item.durableCallerPending),
  audit: dispatchLogical(item.durableAudit),
});
const webData = ({
  after: { details, headers, pending, audit },
}: Awaited<ReturnType<typeof observe>>) => ({ details, headers, pending, audit });
test('W06 actual NEXT and SubList UPDATE qualify in both originals', () => {
  expect(provenanceErrors('.', update)).toEqual([]);
  expect(update.originalFilesUnchanged).toBe(true);
  const expected = ['pending', 'prefix'].flatMap((prefix) =>
    [normal, 'bu-error', 'au-error', 'ac-error'].map((scenario) => `${scenario}-${prefix}`),
  );
  type NativeCase = (typeof update.binary | typeof update.pinned)['batchUpdateEndings'][number];
  const semantic = (
    items: (NativeCase & { exceptionTrace?: string; notificationStacks?: (string | null)[] })[],
  ) =>
    items.map(({ exceptionTrace, notificationStacks, ...item }) => {
      const ok = item.scenario === normal,
        bu = item.scenario === 'bu-error';
      expect(item.callerReturn.CALLER_AFTER).toBe('yes');
      expect(item.callerReturn.RETURN_CODE).toBe(ok || bu ? '20' : '99');
      expect(item.reply).toBe(ok || bu ? 'UPDATE' : 'ERROR');
      expect(item.closed.map((c) => c.returnCode)).toEqual(
        ok || bu ? ['00', '00', '20', '20'] : ['99', '99'],
      );
      const owner = item.closed[ok || bu ? 2 : 0]!;
      expect(
        owner.operations.match(/select ID,ID,TAG,AMOUNT,HEADER_TAG from BATCH_ROWS where ID=/g),
      ).toHaveLength(3);
      expect(owner.operations).toContain('insert into BATCH_HEADERS');
      expect(owner.operations).toContain('update BATCH_ROWS');
      expect(owner.errorsPresent).toBe(!ok);
      expect(item.notifications).toBe(ok ? 0 : bu ? 3 : 1);
      expect(notificationStacks).toHaveLength(item.notifications);
      for (const stack of notificationStacks ?? [])
        expect(stack).toContain('XF110_SubList.cancelWithScriptException');
      if (ok) expect(exceptionTrace).toBe('');
      else {
        expect(exceptionTrace).toContain(`actual batch update ${phaseName(item)} failure`);
        expect(item.callerReturn.PHASE_BEFORE).toBe(phaseName(item));
      }
      expect(item.successors.map((s) => s.returned)).toEqual(
        ok || bu
          ? [
              { TAG: 'A', RETURN_CODE: '00' },
              { TAG: 'B', RETURN_CODE: '00' },
            ]
          : [],
      );
      expect(item.durableCallerPending).toEqual(ok || item.checkpoint ? [{ ID: 1 }] : []);
      if (bu) {
        expect(item.callerReturn.BU_VISITS).toBe(6);
        expect(owner.operations.match(/Local-rollback succeeded/g)).toHaveLength(3);
        expect(owner.operations.lastIndexOf('Local-rollback succeeded')).toBeLessThan(
          owner.operations.indexOf('insert into BATCH_HEADERS'),
        );
      }
      return item;
    });
  expect(update.binary.batchUpdateEndings.map((i) => i.case)).toEqual(expected);
  expect(semantic(update.binary.batchUpdateEndings)).toEqual(
    semantic(update.pinned.batchUpdateEndings),
  );
});
const updates = new Map<string, ReturnType<typeof observe>>();
function updated(imported: boolean, item: UpdateCase) {
  const key = imported + item.case;
  if (!updates.has(key)) updates.set(key, observe(imported, item));
  return updates.get(key)!;
}
for (const item of update.binary.batchUpdateEndings) {
  test.each([false, true])(
    `W06 actual NEXT UPDATE common controls ${item.case} imported=%s`,
    async (imported) => {
      const r = await updated(imported, item);
      const ok = item.scenario === normal;
      const continues = ok || item.scenario === 'bu-error';
      expect(r.entered).toEqual(
        continues ? [r.root, r.batch, r.child, r.child] : [r.root, r.batch],
      );
      expect(r.left.filter((id) => id === r.child)).toHaveLength(continues ? 2 : 0);
      expect(r.state.status, r.state.error).toBe('completed');
      expect(r.state.pending).toBeUndefined();
      expect(webData(r)).toEqual(outcomeData(item));
      if (!ok) {
        const phase = phaseName(item);
        expect(
          r.state.logs.filter((message) =>
            message.includes(
              `[${phase}/${phase === 'BU' ? 'BR()' : ''}]: actual batch update ${phase} failure`,
            ),
          ),
        ).toHaveLength(item.notifications);
      }
      if (continues) {
        const previous = r.checkpoint.history;
        expect(r.after.history.slice(0, previous.length)).toEqual(previous);
        const pendingInCommit = ok && !item.checkpoint;
        expect(
          r.after.history.slice(previous.length).map((row) => {
            const image = JSON.parse(String(row.after_json));
            return [
              row.operation,
              image.table ?? row.function_id,
              image.rows?.map((record: Record<string, unknown>) => record.ID ?? record.TAG) ?? [
                image.key.ID ?? image.key.TAG,
              ],
            ];
          }),
        ).toEqual([
          ...(pendingInCommit ? [['operator-insert', 'BATCH_PENDING', ['1']]] : []),
          ['create', r.batch, ['A']],
          ['update', r.batch, ['1']],
          ['update', r.batch, ['2']],
          ['create', r.batch, ['B']],
          ['update', r.batch, ['3']],
          ['operator-update', 'BATCH_HEADERS', ['A']],
          ['operator-update', 'BATCH_HEADERS', ['B']],
          ['operator-insert', 'BATCH_AUDIT', ['A']],
          ['operator-insert', 'BATCH_AUDIT', ['B']],
        ]);
        const previousVersions = new Map(
          r.checkpoint.versions.map((row) => [`${row.table_id}:${row.record_key}`, row]),
        );
        const versionKeys = [
          'BATCH_AUDIT:["A"]',
          'BATCH_AUDIT:["B"]',
          'BATCH_HEADERS:["A"]',
          'BATCH_HEADERS:["B"]',
          ...(ok || item.checkpoint ? ['BATCH_PENDING:["1"]'] : []),
          'BATCH_ROWS:["1"]',
          'BATCH_ROWS:["2"]',
          'BATCH_ROWS:["3"]',
        ];
        expect(r.after.versions.map((row) => `${row.table_id}:${row.record_key}`)).toEqual(
          versionKeys,
        );
        for (const row of r.after.versions) {
          const old = previousVersions.get(`${row.table_id}:${row.record_key}`);
          if (row.table_id === 'BATCH_PENDING' && item.checkpoint) expect(row).toEqual(old);
          else expect(row.token).not.toBe(old?.token);
        }
      } else {
        expect(r.after.history).toEqual(r.checkpoint.history);
        expect(r.after.versions).toEqual(r.checkpoint.versions);
        expect(r.state.commits).toBe(item.checkpoint ? 1 : 0);
      }
    },
  );
  if (item.scenario === 'bu-error')
    test.each([false, true])(
      `O09-1113B-58 original SubList BU rollback continues writes ${item.case} imported=%s`,
      async (imported) => {
        expect(webData(await updated(imported, item))).toEqual(outcomeData(item));
      },
    );
  if (item.scenario !== normal)
    test.each([false, true])(
      `O09-1113B-59 original SubList failure resumes XF000 ${item.case} imported=%s`,
      async (imported) => {
        const { state } = await updated(imported, item);
        expect(state.status).toBe('completed');
        expect(state.result).toEqual(
          item.scenario === 'bu-error'
            ? { ...item.callerReturn, RETURN_MESSAGE: completionMessage }
            : item.callerReturn,
        );
      },
    );
  if (item.scenario === normal)
    test.each([false, true])(
      `O09-1113B-60 original SubList completion reports new header count ${item.case} imported=%s`,
      async (imported) => {
        expect(item.callerReturn.RETURN_MESSAGE).toBe(
          '＊3件のRowsが更新され、2件のHeadersが登録されました。',
        );
        expect((await updated(imported, item)).state.result).toEqual({
          ...item.callerReturn,
          RETURN_MESSAGE: completionMessage,
        });
      },
    );
}
for (const item of update.binary.batchUpdateEndings.filter(
  (c) => c.checkpoint && c.scenario !== normal,
)) {
  for (const caught of [false, true])
    test.each([false, true])(
      `FIX-1118d RV-01 ${item.scenario} caught=${caught} imported=%s`,
      async (imported) => {
        const r = await observe(imported, item, caught);
        expect(r.state.status).toBe('failed');
        expect(r.state.error).toContain('副問合せ・関数・未対応の式は禁止');
        expect(r.state.result).toBeUndefined();
        expect(r.state.commits).toBe(1);
        expect(r.entered).toEqual([r.root, r.batch]);
        expect(r.after).toEqual(r.checkpoint);
        expect(r.after.pending).toEqual([{ ID: '1' }]);
      },
    );
}
for (const [scenario, transfer] of [
  ['bu-error', 'argument'],
  ['au-error', 'argument'],
  ['ac-error', 'argument'],
  ['bu-error', 'return'],
  ['au-error', 'nested'],
  ['ac-error', 'value'],
  ['bu-error', 'cycle'],
  ['au-error', 'type'],
  ['ac-error', 'json'],
  ['bu-error', 'argumentGetter'],
  ['au-error', 'returnGetter'],
  ['bu-error', 'dialog'],
  ['au-error', 'dialog'],
  ['ac-error', 'dialog'],
  ['bu-error', 'operatorWire'],
  ['au-error', 'sessionWire'],
  ['ac-error', 'evaluatorWire'],
  ['bu-error', 'candidates'],
  ['bu-error', 'candidateShape'],
  ['bu-error', 'dialogSchema'],
  ['bu-error', 'checkListText'],
] as const) {
  const item = update.binary.batchUpdateEndings.find(
    (c) => c.checkpoint && c.scenario === scenario,
  )!;
  for (const caught of [false, true])
    test.each([false, true])(
      `FIX-1118d RV-01 Map ${scenario}/${transfer} caught=${caught} imported=%s`,
      async (imported) => {
        const r = await observe(imported, item, caught, transfer);
        expect(r.state.status).toBe('failed');
        const diagnostics: Partial<Record<typeof transfer, string>> = {
          dialog: '入力項目の桁数は0〜10000',
          candidates: '動的候補は1000件以内の文字列配列で指定してください。',
          candidateShape: '動的候補は1000件以内の文字列配列で指定してください。',
          dialogSchema: '未対応または不正なダイアログ定義です。',
          checkListText: 'チェックリストの文字列・長さを確認してください。',
        };
        if (diagnostics[transfer]) expect(r.state.error).toContain(diagnostics[transfer]);
        else
          expect(r.state.error).toMatch(
            /Script adapter transfer refused|Webのスクリプト転送ではこの値を読み取れません/,
          );
        expect(r.state.result).toBeUndefined();
        expect(r.state.commits).toBe(1);
        expect(r.entered).toEqual([r.root, r.batch]);
        expect(r.after).toEqual(r.checkpoint);
        expect(r.after.pending).toEqual([{ ID: '1' }]);
      },
    );
}
const observations = new Map<string, ReturnType<typeof observe>>();
function observed(imported: boolean, item: BatchDispatchCase) {
  const key = imported + item.case + item.checkpoint;
  if (!observations.has(key)) observations.set(key, observe(imported, item));
  return observations.get(key)!;
}
for (const item of reference.binary.batchDispatchOutcomes) {
  test.each([false, true])(
    `W06 actual batch ${item.case} checkpoint=${item.checkpoint} imported=%s`,
    async (imported) => {
      const result = await observed(imported, item);
      expect(result.after.details).toEqual(dispatchLogical(item.durableDetails));
      expect(result.after.headers).toEqual(dispatchLogical(item.durableHeaders));
      expect(result.after.audit).toEqual(dispatchLogical(item.durableAudit));
      expect(result.after.pending).toEqual(dispatchLogical(item.durableCallerPending));
      if (item.case === 'dispatch-error') {
        expect(result.state.status).toBe('failed');
        expect(result.state.pending).toBeUndefined();
        expect(result.state.error).toContain('W06 trusted second successor dispatch denied');
        expect(result.state.result?.CALLER_AFTER).toBeUndefined();
        expect(result.state.commits).toBe(item.checkpoint ? 1 : 0);
        expect(result.entered.filter((id) => id === result.child)).toHaveLength(1);
        expect(result.left.filter((id) => id === result.child)).toHaveLength(1);
        expect(result.deniedFrames!.at(-1)!.functionId).toBe(result.batch);
        expect(result.beforeDenied!.audit).toEqual([{ TAG: 'A' }]);
        expect(result.beforeDenied!.headers).toHaveLength(2);
        expect(result.beforeDenied!.history.length).toBeGreaterThan(
          result.checkpoint.history.length,
        );
        expect(result.beforeDenied!.pending).toEqual(
          item.checkpoint ? [{ ID: '1' }, { ID: '2' }] : [],
        );
        expect(result.beforeDenied!.details.every((row) => row.HEADER_TAG === row.TAG)).toBe(true);
        expect(result.after.versions).toEqual(result.checkpoint.versions);
        expect(result.after.history).toEqual(result.checkpoint.history);
        // Native post-notification SubList reply is UPDATE, whereas this is a true
        // terminal host denial. Data equality is NOT a native transport/return match.
        expect(item.reply).toBe('UPDATE');
      } else {
        expect(result.state.status, result.state.error).toBe('completed');
        expect(result.state.result).toMatchObject({ RETURN_CODE: '20', CALLER_AFTER: 'yes' });
        expect(result.entered.filter((id) => id === result.child)).toHaveLength(2);
        expect(result.after.history.length).toBeGreaterThanOrEqual(result.baseline.history.length);
      }
    },
  );
}
