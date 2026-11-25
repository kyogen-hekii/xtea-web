import { expect, test, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { getQuickJS } from 'quickjs-emscripten';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationDefinition, ExecutionState } from '@xtea/model';
import { evaluatorReportFixture } from '../../../tests/fixtures/evaluator-report';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { testApplicationWorkspacePort } from '../../../tests/fixtures/application-workspace-test-port';
import { reportRule } from '../../../tests/fixtures/report-pdf';
import { ApplicationTransactionCoordinator } from './application-transaction-coordinator';
import { bindSession, newRuntimeSession } from './application-session';
import {
  TableEvaluators,
  type EvaluatorProgramRequest,
  type EvaluatorRequest,
} from './application-table-evaluator';
import { executeTableOperator } from './application-table-operator';
import {
  guestIntrinsics,
  publishScriptGlobals,
  scriptHostEnvironment,
} from './application-script-environment';
import { scriptDialogEnvironment } from './application-script-dialogs';

function harness(prefix: string, change?: (f: ReturnType<typeof evaluatorReportFixture>) => void) {
  const f = evaluatorReportFixture(prefix);
  change?.(f);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-evaluator-report-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const start = (caller: 'direct' | 'common', mode: string, wait = true) =>
    store.startExecution(
      id,
      caller === 'direct' ? f.report.id : f.root.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { KEY: 'one', MODE: mode, WAIT: wait },
      },
      'owner',
    );
  const reply = (s: ExecutionState) =>
    store.replyExecution(
      id,
      s.id,
      {
        stepId: s.pending!.stepId,
        cancel: false,
        values: {},
        choice: 0,
      },
      'owner',
    );
  const snapshot = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        tables: f.document.tables.map((t) =>
          db
            .prepare(
              'SELECT * FROM ' + quote(physicalTable(db, f.document.id, t.id)) + ' ORDER BY rowid',
            )
            .all(),
        ),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      db.close();
    }
  };
  const seed = () => {
    store.writeApplicationRecord(id, prefix + '_PartyEdit', 'create', {
      definitionRevision: 1,
      values: { CODE: 'P', LABEL: 'Reference party' },
    });
    store.writeApplicationRecord(id, f.edit.id, 'create', {
      definitionRevision: 1,
      values: { KEY: 'one', TITLE: 'Original', LOOKUP: 'P' },
    });
  };
  const pdf = (s: ExecutionState) => store.executionOutput(id, s.id, s.outputs![0]!.id, 'owner');
  return { ...f, store, id, start, reply, snapshot, seed, pdf };
}

for (const caller of ['direct', 'common'] as const)
  for (const mode of ['save', 'crud', 'preview', 'lateFailure'] as const)
    test(`XF290 ${caller}: Evaluator ${mode}, references, bindings and child suspension share the real report owner`, async () => {
      const f = harness('Report_' + caller + '_' + mode);
      if (caller === 'direct') f.seed();
      const before = f.snapshot();
      const waiting = await f.start(caller, mode);
      expect(waiting.status, waiting.error).toBe('waiting');
      expect(waiting.pending?.dialog.title).toBe('Report evaluator wait');
      expect(f.snapshot()).toEqual(before); // No rows/audit/revisions leak while suspended.
      expect(f.store.executionState(f.id, waiting.id, 'owner')).toEqual(waiting);
      expect(waiting.outputs).toBeUndefined();
      const done = await f.reply(waiting);
      expect(done.status, done.error).toBe('completed');
      expect(await f.reply(waiting)).toEqual(done); // No rule replay or second PDF/write.
      expect(done.commits).toBe(1); // Native XF290 normal close, not child XF000 close.
      expect(done.result?.COUNT).toBe(mode === 'preview' ? 0 : mode === 'lateFailure' ? -1 : 1);
      expect(done.outputs).toHaveLength(1);
      expect((await inspectPdf(f.pdf(done).bytes)).text).toContain('Evaluator ' + mode);
      const after = f.snapshot();
      const saved = mode === 'save' || mode === 'crud';
      expect(after.tables[2]!.map((row) => row.CODE).sort()).toEqual(
        saved ? ['CHILD', 'INNER', 'OUTER'] : [],
      );
      if (saved)
        expect(after.tables[2]).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ CODE: 'OUTER', QTY: 10, REF: 'P' }),
            expect.objectContaining({ CODE: 'INNER', QTY: 20, REF: 'P' }),
            expect.objectContaining({ CODE: 'CHILD', QTY: 30, REF: 'P' }),
          ]),
        );
      const parentWrites = caller === 'common' ? 3 : 0;
      const evaluatorWrites = saved ? (mode === 'crud' ? 6 : 3) : 0;
      expect(after.history.length - before.history.length).toBe(parentWrites + evaluatorWrites);
      const workHistory = after.history.filter(
        (row) => JSON.parse(String(row.after_json)).table === f.work.id,
      );
      expect(workHistory.map((row) => row.operation).sort()).toEqual(
        mode === 'crud'
          ? [
              'operator-insert',
              'operator-insert',
              'operator-insert',
              'operator-insert',
              'operator-delete',
              'operator-update',
            ].sort()
          : saved
            ? ['operator-insert', 'operator-insert', 'operator-insert']
            : [],
      );
      expect(workHistory.filter((row) => row.function_id === f.child.id)).toHaveLength(
        saved ? 1 : 0,
      );
      expect(workHistory.filter((row) => row.function_id === f.report.id)).toHaveLength(
        saved ? (mode === 'crud' ? 5 : 2) : 0,
      );
      expect(
        after.versions
          .filter((row) => row.table_id === f.work.id)
          .map((row) => row.record_key)
          .sort(),
      ).toEqual(
        saved
          ? [
              '["CHILD"]',
              '["INNER"]',
              '["OUTER"]',
              ...(mode === 'crud' ? ['["PROBE"]'] : []),
            ].sort()
          : [],
      );
      for (const key of ['ReportEvaluatorChild', 'ReportEvaluatorAttempt'])
        expect(f.store.activeApplication(f.id, 'owner').session.attributes[key]).toBe('pending');
      if (caller === 'direct' && !saved) expect(after).toEqual(before);
      // Render-only field mutation and reference lookups must not update the report record.
      expect(after.tables[0]![0]!.TITLE).toBe(
        caller === 'direct' ? 'Original' : 'Uncommitted record',
      );
      if (caller === 'common')
        expect(after.tables[1]!.map((row) => row.CODE).sort()).toEqual(['P', 'PARENT']);
    });

for (const caller of ['direct', 'common'] as const)
  for (const mode of ['cancel', 'uncaught', 'quota', 'interrupt'] as const)
    test(`XF290 ${caller}: ${mode} unwinds Evaluators, report/parent effects and allows a fresh invocation`, async () => {
      const f = harness('Report_cleanup_' + caller + '_' + mode);
      if (caller === 'direct') f.seed();
      const before = f.snapshot();
      let failed = await f.start(caller, mode);
      if (mode === 'cancel' || mode === 'uncaught') {
        expect(failed.status, failed.error).toBe('waiting');
        expect(f.snapshot()).toEqual(before);
        failed =
          mode === 'cancel'
            ? await f.store.cancelExecution(f.id, failed.id, 'owner')
            : await f.reply(failed);
      }
      const normal99 = caller === 'common' && mode === 'uncaught';
      expect(failed.status, failed.error).toBe(
        mode === 'cancel' ? 'cancelled' : normal99 ? 'completed' : 'failed',
      );
      if (normal99) {
        expect(failed.result?.RETURN_CODE).toBe('99');
        expect(failed.logs.join('\n')).toContain('parent cannot see report evaluator writes');
      } else if (mode !== 'cancel')
        expect(failed.error).toContain(
          mode === 'quota'
            ? 'API呼出回数'
            : mode === 'interrupt'
              ? 'interrupt'
              : caller === 'common'
                ? 'parent cannot see report evaluator writes'
                : 'report evaluator late failure',
        );
      if (mode === 'uncaught')
        expect(failed.logs.join('\n')).toContain('report evaluator late failure');
      expect(failed.error ?? '').not.toMatch(/no such savepoint|復帰順序/);
      expect(failed.commits).toBe(0);
      expect(failed.outputs).toEqual(normal99 ? [] : undefined);
      expect(f.snapshot()).toEqual(before);
      for (const key of ['ReportEvaluatorChild', 'ReportEvaluatorAttempt'])
        expect(f.store.activeApplication(f.id, 'owner').session.attributes[key]).toBe(
          key === 'ReportEvaluatorChild' && ['quota', 'interrupt'].includes(mode)
            ? undefined
            : 'pending',
        );
      const fresh = await f.start(caller, 'save', false);
      expect(fresh.status, fresh.error).toBe('completed');
      expect(fresh.commits).toBe(1);
      expect(fresh.outputs).toHaveLength(1);
      expect(f.snapshot().tables[2]).toHaveLength(3);
      expect(f.snapshot().history.length - before.history.length).toBe(caller === 'common' ? 6 : 3);
    });

for (const [event, phase] of [
  ['BR', ''],
  ['AR', 'BR()'],
  ['AR', 'BR(party)'],
  ['AR', 'AR(party)'],
  ['AR', 'AR()'],
] as const)
  test(`XF290 ${event}/${phase}: every native report read phase exposes the shared Evaluator`, async () => {
    const f = harness('Report_phase_' + phase.replaceAll(/[^a-z]/gi, '') + event, (f) => {
      const rule = f.table.scripts.find((s) => s.id === 'evaluator')!;
      rule.event = event;
      rule.phase = phase;
    });
    f.seed();
    const before = f.snapshot();
    const done = await f.start('direct', 'save', false);
    expect(done.status, done.error).toBe('completed');
    expect(done.result?.COUNT).toBe(1);
    expect(f.snapshot().tables[2]).toHaveLength(3);
    expect(f.snapshot().history.length - before.history.length).toBe(3);
    expect((await inspectPdf(f.pdf(done).bytes)).text).toContain(
      event === 'BR' ? 'Original' : 'Evaluator save',
    );
  });

for (const checkpoint of ['rollback', 'commitThenException'] as const)
  test(`XF290 explicit ${checkpoint} after Evaluator completion uses the report's shared transaction`, async () => {
    const f = harness('Report_checkpoint_' + checkpoint, (f) => {
      f.table.scripts.find((s) => s.id === 'evaluator')!.text +=
        checkpoint === 'rollback'
          ? 'instance.rollback();'
          : "instance.commit();throw Error('after report evaluator checkpoint');";
    });
    f.seed();
    const before = f.snapshot();
    const done = await f.start('direct', 'save', false);
    if (checkpoint === 'rollback') {
      expect(done.status, done.error).toBe('completed');
      expect(done.outputs).toHaveLength(1);
      expect(f.snapshot()).toEqual(before);
      expect(f.store.activeApplication(f.id, 'owner').session.attributes.ReportEvaluatorChild).toBe(
        'pending',
      );
    } else {
      expect(done.status, done.error).toBe('failed');
      expect(done.error).toContain('after report evaluator checkpoint');
      expect(done.commits).toBe(1);
      expect(done.outputs).toBeUndefined();
      const after = f.snapshot();
      expect(after.tables[2]).toHaveLength(3);
      expect(after.history.length - before.history.length).toBe(3);
      expect(after.versions.length - before.versions.length).toBe(3);
      expect(f.store.activeApplication(f.id, 'owner').session.attributes.ReportEvaluatorChild).toBe(
        'pending',
      );
    }
  });

test.each(['authored', 'imported'] as const)(
  'private XF290 Evaluator keeps the INSERT count and logical token across two child rewinds (%s)',
  async (route) => {
    const f = evaluatorReportFixture('ScopeReport');
    const w = f.work.id;
    f.work.scripts = [
      reportRule(
        'check',
        'BC',
        'BR()',
        `
        if (${w}_CODE.value === 'CHECK' && write('Nested').count !== 1) throw Error('nested write');
      `,
      ),
      reportRule(
        'child-rewind',
        'AC',
        '',
        `
        if (${w}_CODE.value === 'A') {
          session.setAttribute('AC','before');
          instance.setStatusMessage('first rewind');
          if (write('Between').count !== 1) throw Error('new epoch nested write');
          instance.setStatusMessage('second rewind');
          session.setAttribute('AC','after');
          instance.returnMap.put('continued',true);
        }
      `,
      ),
    ];
    let definition: ApplicationDefinition = f.definition;
    if (route === 'imported') {
      const { bundle, sources } = importLegacyFiles({
        name: 'Report scopes',
        files: [
          {
            name: 'scopes.xeaf',
            base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
          },
        ],
      });
      definition = applicationFromLegacy(
        bundle,
        Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
      );
    }
    const document = definition.documents[0]!;
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-evaluator-scopes-')));
    const projectId = store.create({ name: route }).id;
    store.saveApplication(projectId, 0, definition);
    store.applyApplication(projectId, 1, document.id);
    store.writeApplicationRecord(projectId, f.lookup.id + 'Edit', 'create', {
      definitionRevision: 1,
      values: { CODE: 'P', LABEL: 'Reference party' },
    });
    for (const CODE of ['P', 'D'])
      store.writeApplicationRecord(projectId, f.workEdit.id, 'create', {
        definitionRevision: 1,
        values: { CODE, QTY: '1', REF: 'P' },
      });
    const path = join(store.root, projectId, 'data.sqlite3');
    using db = openDatabase(path);
    using observer = new DatabaseSync(path, { readOnly: true });
    const physical = quote(physicalTable(db, document.id, w));
    const snapshot = (view: DatabaseSync) => ({
      rows: view.prepare(`SELECT * FROM ${physical} ORDER BY CODE`).all(),
      audit: view.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
      versions: view
        .prepare(
          'SELECT record_key,token FROM xtea_app_versions WHERE table_id=? ORDER BY record_key',
        )
        .all(w),
    });
    const keys = (s: ReturnType<typeof snapshot>) =>
      s.rows.map((row) => String(row.CODE).trimEnd());
    const prefix = snapshot(observer);
    expect(keys(prefix)).toEqual(['D', 'P']);
    const session = newRuntimeSession(db, document, 1);
    bindSession(db, session, document);
    const identity = {
      sessionId: session.id,
      projectId,
      definitionId: document.id,
      definitionRevision: 1,
    };
    const { port, calls, receipts } = testApplicationWorkspacePort(db, identity);
    const tx = new ApplicationTransactionCoordinator(port, identity);
    const root = tx.borrow(f.report.id);
    if (root.kind !== 'owned') throw new Error('Missing report owner');
    const { owner } = root;
    const registry = new TableEvaluators({ coordinator: tx, owner }, document, f.report.id);
    const exec = vi.spyOn(db, 'exec');
    const attempts: { id?: number; action: string; token: unknown }[] = [];
    const epochs = [root.epoch];
    const pendingOutputs = new Set<string>();
    let events = 0;
    const sql = (view: DatabaseSync, operation: 'update' | 'delete', CODE: string) =>
      executeTableOperator(
        view,
        document,
        {
          operation,
          table: w,
          keys: [{ field: 'CODE', value: CODE, prefix: '', postfix: '' }],
          order: '',
          fields: '',
          distinct: false,
          values: operation === 'update' ? { QTY: '9' } : {},
        },
        f.child.id,
        { literalValues: true, throwWriteFailure: true },
      );
    try {
      // Inject the borrowed registries into the shared VM adapters, not the
      // legacy ScriptExecution transaction. Status is only the test trigger.
      using vm = (await getQuickJS()).newContext();
      const bridge = <T>(name: string, run: (input: T) => unknown) =>
        vm.newFunction(name, (wire) =>
          vm.newString(JSON.stringify(run(JSON.parse(vm.getString(wire)) as T) ?? null)),
        );
      using evaluator = bridge<EvaluatorRequest>('__evaluator', (input) => {
        const result = registry.request(input);
        if (['beginWrite', 'finish', 'abort'].includes(input.action))
          attempts.push({
            id: input.id,
            action: input.action,
            token: input.action === 'beginWrite' ? result : input.args[0],
          });
        return result;
      });
      using compile = bridge<EvaluatorProgramRequest>('__evaluatorCompile', (input) =>
        registry.program(input),
      );
      using attributes = bridge<{ name: string; args: [string, string] }>(
        '__session',
        ({ name, args: [key, value] }) => {
          expect(name).toBe('setAttribute');
          session.attributes[key] = value;
        },
      );
      using control = bridge<{ action: string; args: unknown[] }>('__control', (input) => {
        expect(input.action).toBe('status');
        expect(++events).toBe(input.args[0] === 'first rewind' ? 1 : 2);
        const outer = attempts.filter((entry) => entry.action === 'beginWrite')[2]!;
        const child = tx.borrow(f.child.id, owner);
        if (child.kind !== 'owned') throw new Error('Missing child owner');
        const before = tx.manual(child.owner, snapshot);
        expect(keys(before)).toEqual(
          events === 1 ? ['A', 'D', 'Nested', 'P'] : ['Between', 'D', 'P'],
        );
        expect(insertAuditKeys(before.audit.slice(prefix.audit.length), w)).toEqual(
          events === 1 ? ['Nested', 'A'] : ['Between'],
        );
        const childEv = new TableEvaluators(
          { coordinator: tx, owner: child.owner },
          document,
          f.child.id,
        );
        try {
          const { id } = childEv.request({ action: 'create', args: [w] }) as { id: number };
          const token = childEv.request({ id, action: 'beginWrite', args: [false, 'insert'] });
          expect(() => registry.abortPending()).toThrow('復帰順序'); // Parent is still live, but off turn.
          expect(registry.hasPendingOperations).toBe(true);
          expect(() => childEv.request({ id, action: 'finish', args: [outer.token] })).toThrow(
            '処理順序',
          );
          expect(
            tx.manual(child.owner, (view) => [sql(view, 'update', 'P'), sql(view, 'delete', 'D')]),
          ).toEqual([1, 1]);
          const dirty = tx.manual(child.owner, snapshot);
          expect(dirty.rows.find((row) => String(row.CODE).trimEnd() === 'P')?.QTY).toBe(9);
          expect(keys(dirty)).not.toContain('D');
          for (const v of prefix.versions)
            expect(dirty.versions.find((row) => row.record_key === v.record_key)?.token).not.toBe(
              v.token,
            );
          expect(snapshot(observer)).toEqual(prefix);
          const outputId = `old-report-draft-${events}`;
          pendingOutputs.add(outputId);
          expect(
            tx.stage(child.owner, {
              outputId,
              discard: () => {
                pendingOutputs.delete(outputId);
              },
            }),
          ).toEqual({ kind: 'staged' });
          const rewind = tx.rewind(child.owner);
          if (rewind.kind !== 'rewound') throw new Error('Expected child rewind');
          epochs.push(rewind.epoch);
          expect(tx.manual(child.owner, snapshot)).toEqual(prefix);
          childEv.request({ id, action: 'finish', args: [token] });
          childEv.request({ id, action: 'abort', args: [token] });
          expect(tx.retire(child.owner)).toEqual({ kind: 'returned' });
        } finally {
          childEv.close();
        }
        expect(tx.manual(owner, snapshot)).toEqual(prefix);
        expect(pendingOutputs.size).toBe(0);
        expect(() =>
          registry.request({
            id: outer.id,
            action: 'persistWrite',
            args: [outer.token, { CODE: 'replayed', QTY: '1', REF: 'P' }, false],
          }),
        ).toThrow('処理順序');
        expect(session.attributes.AC).toBe('before');
      });
      using refuse = vm.newFunction('unported', () => {
        throw new Error('Unexpected bridge in 3a probe');
      });
      using legacyAC = vm.newFunction('__nativeEvaluatorInsertAC', () => vm.false);
      using environment = vm.unwrapResult(
        vm.evalCode(`
        (function(__evaluator,__evaluatorCompile,__session,__control,__table,__dynamicProgram,__adapterRefusal,__refuseGuestTransport,__nativeEvaluatorInsertAC){
          ${guestIntrinsics}
          const __cells={};
          ${scriptHostEnvironment(f.report.id, ['setAttribute'], {}, 'XF290')}
          ${scriptDialogEnvironment}
          ${publishScriptGlobals}
        })
      `),
      );
      vm.unwrapResult(
        vm.callFunction(environment, vm.global, [
          evaluator,
          compile,
          attributes,
          control,
          refuse,
          refuse,
          refuse,
          refuse,
          legacyAC,
        ]),
      ).dispose();
      using output = vm.unwrapResult(
        vm.evalCode(`
        function write(code, check=false) {
          const ev=instance.createTableEvaluator('${w}');
          ev.setValueOf('${w}_CODE',code); ev.setValueOf('${w}_QTY',2); ev.setValueOf('${w}_REF','P');
          return {count:ev.insert(check), code:ev.getValueOf('${w}_CODE')};
        }
        const check=write('CHECK', true), a=write('A');
        if (typeof __evaluator!=='undefined') throw Error('exposed bridge');
        const b=write('B');
        JSON.stringify({check,a,b,continued:instance.returnMap.get('continued')});
      `),
      );
      expect(JSON.parse(vm.getString(output))).toEqual({
        check: { count: 0, code: 'CHECK' },
        a: { count: 1, code: 'A' },
        b: { count: 1, code: 'B' },
        continued: true,
      });
      expect(new Set(epochs).size).toBe(3);
      expect(session.attributes.AC).toBe('after');
      const tokens = attempts.filter((entry) => entry.action === 'beginWrite');
      expect(tokens).toHaveLength(5);
      const saves = exec.mock.calls
        .map(([sql]) => sql)
        .filter((sql) => sql.startsWith('SAVEPOINT evaluator_'));
      expect(saves).toHaveLength(11); // Five guest, two child, two pairs of current-epoch rebinds.
      expect(new Set(saves).size).toBe(saves.length);
      for (const { token, id } of tokens) {
        expect(typeof token).toBe('string');
        expect(saves.every((sql) => !sql.includes(String(token)))).toBe(true);
        expect(attempts).toContainEqual({ id, token, action: 'finish' });
      }
      expect(snapshot(observer)).toEqual(prefix);
      const pending = tx.manual(owner, snapshot);
      expect(keys(pending)).toEqual(['B', 'D', 'P']);
      expect(insertAuditKeys(pending.audit.slice(prefix.audit.length), w)).toEqual(['B']);
      expect(pending.versions.filter((row) => row.record_key !== '["B"]')).toEqual(prefix.versions);
      expect(pending.versions).toHaveLength(prefix.versions.length + 1);
      expect(
        tx.checkpoint(owner, 'B', { kind: 'native-automatic', decision: 'commit' }),
      ).toMatchObject({
        kind: 'committed',
        receipt: { changedRows: 1, auditRows: 1, outputIds: [] },
      });
      expect(receipts).toHaveLength(1);
      expect(calls).toEqual(['rewind', 'rewind', 'commit', 'rebase']);
      expect(snapshot(observer)).toEqual(pending);
      expect(registry.hasPendingOperations).toBe(false);
      expect(tx.retire(owner)).toEqual({ kind: 'returned' });
    } finally {
      exec.mockRestore();
      try {
        registry.close();
      } finally {
        tx.forceDiscard('expiry');
      }
    }
  },
);

function insertAuditKeys(rows: Record<string, unknown>[], table: string) {
  return rows.map((row) => {
    expect(row.operation).toBe('operator-insert');
    expect(JSON.parse(String(row.before_json))).toEqual({ table, rows: [] });
    const after = JSON.parse(String(row.after_json));
    expect(after).toMatchObject({
      table,
      rows: [{ QTY: '2', REF: expect.stringMatching(/^P *$/) }],
    });
    return String(after.rows[0].CODE).trimEnd();
  });
}

test('XF290 cannot swallow Evaluator setErrorAndCloseFunction and publish or commit failed work', async () => {
  const f = harness('Report_fatal_close', (f) => {
    f.work.scripts[1]!.text += `
      if(${f.work.id}_CODE.value==='OUTER') {
        var close=instance.createTableEvaluator('${f.work.id}');
        close.getExceptionStream().println('report evaluator closed');close.setErrorAndCloseFunction();
      }`;
    f.table.scripts.find((s) => s.id === 'evaluator')!.text = f.table.scripts
      .find((s) => s.id === 'evaluator')!
      .text.replace("if(mode!=='lateFailure') throw error;", '')
      .replace("if(error.message!=='report evaluator late failure') throw error;", '')
      .replace("mode==='preview'?0:mode==='lateFailure'?-1:1", '-1');
  });
  f.seed();
  const before = f.snapshot();
  const done = await f.start('direct', 'save', false);
  expect(done.status).toBe('failed');
  expect(done.error).toContain('report evaluator closed');
  expect(done.outputs).toBeUndefined();
  expect(done.commits).toBe(0);
  expect(f.snapshot()).toEqual(before);
  expect(f.store.activeApplication(f.id, 'owner').session.attributes.ReportEvaluatorChild).toBe(
    'pending',
  );
});
