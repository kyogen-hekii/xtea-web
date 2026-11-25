import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationDefinition, ExecutionState } from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { evaluatorHeaderDetailReportFixture } from '../../../tests/fixtures/evaluator-header-detail-report';
import { legacyHeaderDetailXml } from '../../../tests/fixtures/header-detail-report-legacy';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { DatabaseSync } from 'node:sqlite';
import { RuleExecution } from './application-rule-execution';
import { OwnerClose } from './application-owner-close';
import { RegisteredOfferProjection } from './application-offer-projection';
import { bindSession, newRuntimeSession } from './application-session';
import { ApplicationTransactionCoordinator } from './application-transaction-coordinator';
import { executeTableOperator } from './application-table-operator';
import { testApplicationWorkspacePort } from '../../../tests/fixtures/application-workspace-test-port';
import { physicalTable, quoteIdentifier as quote } from './application-store';

for (const location of ['header', 'detail'] as const) {
  function harness(
    legacy = false,
    change?: (f: ReturnType<typeof evaluatorHeaderDetailReportFixture>) => void,
  ) {
    const prefix = legacy ? 'ArchiveEvaluator' : 'IndependentEvaluator';
    const f = evaluatorHeaderDetailReportFixture(prefix, legacy, location);
    change?.(f);
    let definition: ApplicationDefinition = f.definition;
    if (legacy) {
      const { bundle, sources } = importLegacyFiles({
        name: 'Evaluator legacy report',
        files: [
          {
            name: 'evaluator.xeaf',
            base64: Buffer.from(legacyHeaderDetailXml(f.document)).toString('base64'),
          },
        ],
      });
      definition = applicationFromLegacy(
        bundle,
        Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
      );
    }
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-evaluator-390-')));
    const id = store.create({ name: prefix }).id;
    store.saveApplication(id, 0, definition);
    const documentId = definition.documents[0]!.id;
    store.applyApplication(id, 1, documentId);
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
                'SELECT * FROM ' + quote(physicalTable(db, documentId, t.id)) + ' ORDER BY rowid',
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
      for (const [fn, values] of [
        [prefix + '_PartyEdit', { CODE: 'P', LABEL: 'Reference party' }],
        [f.edit.id, { KEY: 'one', TITLE: 'Original', LOOKUP: 'P' }],
        [prefix + '_LinesEdit', { OWNER: 'one', SEQ: '1', TEXT: 'Stored line', REF: 'P' }],
      ] as const)
        store.writeApplicationRecord(id, fn, 'create', { definitionRevision: 1, values });
    };
    const pdf = (s: ExecutionState) => store.executionOutput(id, s.id, s.outputs![0]!.id, 'owner');
    return { ...f, store, id, start, reply, snapshot, seed, pdf };
  }

  if (location === 'detail')
    test.each([false, true])(
      '3b registered XF390 detail-rule owner: fetched reference catch returns true (imported=%s)',
      async (legacy) => {
        const f = harness(legacy, (f) => {
          f.work.scripts = [];
          f.lines.scripts = [
            {
              id: 'reference fault',
              name: 'reference fault',
              event: 'AR',
              phase: 'AR(party)',
              attributes: {},
              text: `party_LABEL.value += ' / retained'; throw Error('ordinary reference exception');`,
            },
            {
              id: 'skipped summary',
              name: 'skipped summary',
              event: 'AR',
              phase: 'AR()',
              attributes: {},
              text: "instance.getReturnMap().put('UNEXPECTED_SUMMARY',true);",
            },
          ];
        });
        f.seed();
        const document = f.store.application(f.id).definition.documents[0]!;
        const path = join(f.store.root, f.id, 'data.sqlite3');
        using db = openDatabase(path);
        using observer = new DatabaseSync(path, { readOnly: true });
        const session = newRuntimeSession(db, document, 1);
        bindSession(db, session, document);
        const identity = {
          sessionId: session.id,
          projectId: f.id,
          definitionId: document.id,
          definitionRevision: 1,
        };
        const { port, calls, receipts } = testApplicationWorkspacePort(db, identity);
        const tx = new ApplicationTransactionCoordinator(port, identity);
        const admitted = tx.borrow(f.report.id);
        if (admitted.kind !== 'owned') throw Error('Expected report borrow');
        const { owner } = admitted;
        const snapshot = (view: DatabaseSync) => ({
          work: view
            .prepare(
              `SELECT CODE,QTY,REF FROM ${quote(physicalTable(view, document.id, f.work.id))} ORDER BY CODE`,
            )
            .all(),
          audit: view.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
          versions: view
            .prepare('SELECT * FROM xtea_app_versions ORDER BY table_id,record_key')
            .all(),
        });
        const prefix = snapshot(observer);
        const projection = new RegisteredOfferProjection(tx, owner, document);
        const close = new OwnerClose(
          'XF390',
          () => {
            // XF390.java:493–509 setter rewinds, independent of the helper's rewind.
            expect(tx.manual(owner, snapshot)).toEqual(prefix);
            expect(tx.rewind(owner)).toMatchObject({ kind: 'rewound' });
          },
          { coordinator: tx, owner },
        );
        const rules = new RuleExecution(
          db,
          document,
          f.report.id,
          {},
          undefined,
          undefined,
          { main: close },
          projection,
        );
        try {
          const pending = tx.manual(owner, (view) => {
            expect(
              executeTableOperator(
                view,
                document,
                {
                  operation: 'insert',
                  table: f.work.id,
                  keys: [],
                  order: '',
                  fields: '',
                  distinct: false,
                  values: { CODE: 'A', QTY: '1', REF: 'P' },
                },
                f.report.id,
                { throwWriteFailure: true },
              ),
            ).toBe(1);
            return snapshot(view);
          });
          expect(pending.work).toHaveLength(1);
          expect(pending.audit).toHaveLength(prefix.audit.length + 1);
          expect(pending.versions).toHaveLength(prefix.versions.length + 1);
          expect(snapshot(observer)).toEqual(prefix);
          rules.run(
            [
              {
                id: 'detail boundary',
                name: 'detail boundary',
                event: 'AR',
                phase: 'AR()',
                attributes: {},
                text: `const ev=instance.createTableEvaluator('${f.lines.id}');
            ev.addKeyValue('OWNER','one');
            instance.getReturnMap().put('FOUND',ev.next());
            instance.getReturnMap().put('VALUE',ev.getValueOf('party_LABEL'));
            const tail=instance.createTableEvaluator('${f.work.id}');
            tail.setValueOf('${f.work.id}_CODE','B'); tail.setValueOf('${f.work.id}_QTY',2); tail.setValueOf('${f.work.id}_REF','P');
            instance.getReturnMap().put('AFTER_METHOD',tail.insert());`,
              },
            ],
            'private XF390 detail rule',
          );
          expect(close.lastSignal).toMatchObject({
            origin: 'native-catch',
            error: { message: 'ordinary reference exception' },
          });
          expect(rules.snapshotMaps(true).returnMap).toEqual({
            RETURN_CODE: '99',
            FOUND: true,
            VALUE: 'Reference party / retained',
            AFTER_METHOD: 1,
          });
          const b = tx.manual(owner, snapshot);
          expect(b.work).toEqual([
            { CODE: expect.stringMatching(/^B *$/), QTY: 2, REF: expect.stringMatching(/^P *$/) },
          ]);
          expect(b.audit.slice(0, prefix.audit.length)).toEqual(prefix.audit);
          expect(b.audit.at(-1)).toMatchObject({
            function_id: f.report.id,
            operation: 'operator-insert',
          });
          const audit = b.audit.at(-1)!;
          expect(JSON.parse(String(audit.before_json))).toEqual({ table: f.work.id, rows: [] });
          expect(JSON.parse(String(audit.after_json))).toMatchObject({
            table: f.work.id,
            rows: [
              {
                CODE: expect.stringMatching(/^B *$/),
                QTY: '2',
                REF: expect.stringMatching(/^P *$/),
              },
            ],
          });
          expect(b.versions.filter(({ table_id }) => table_id !== f.work.id)).toEqual(
            prefix.versions,
          );
          expect(b.versions.filter(({ table_id }) => table_id === f.work.id)).toEqual([
            expect.objectContaining({ record_key: '["B"]', token: expect.any(String) }),
          ]);
          expect(snapshot(observer)).toEqual(prefix);
          const committed = tx.checkpoint(owner, 'report continuation B', {
            kind: 'explicit',
            permitted: true,
          });
          expect(committed).toMatchObject({
            kind: 'committed',
            receipt: { auditRows: 1, reason: 'explicit' },
          });
          if (committed.kind === 'committed') expect(committed.receipt).toBe(receipts[0]);
          expect(calls).toEqual(['rewind', 'rewind', 'commit', 'rebase']);
          expect(snapshot(observer)).toEqual(b);
          expect(tx.retire(owner)).toEqual({ kind: 'returned' });
        } finally {
          rules.close();
          tx.forceDiscard('expiry');
          await f.store.closeExecutions();
        }
      },
    );

  for (const legacy of [false, true])
    for (const kind of ['insert', 'update', 'delete'] as const)
      for (const stage of ['checkOnly', 'after', 'uncaughtAfter'] as const)
        test(`RV-S08-1020-02 XF390 ${location} ${legacy ? 'legacy' : 'multiple'}: missing identifier in ${kind}/${stage} rolls back rows, history, versions but retains Session memory`, async () => {
          const f = harness(legacy, (f) => {
            const checkOnly = stage === 'checkOnly';
            const event = (checkOnly ? 'B' : 'A') + { insert: 'C', update: 'U', delete: 'D' }[kind];
            f.work.scripts.push({
              id: 'missingIdentifier',
              name: '',
              event,
              phase: checkOnly ? 'AR()' : '',
              attributes: {},
              text: `if(instance.parmMap.get('MODE')==='missingLookup') {
                  session.setAttribute('MissingLookupAttempt','pending');
                  var side=instance.createTableOperator('Insert','${f.lookup.id}');
                  side.setValueOf('CODE','SIDE');side.setValueOf('LABEL','must roll back');side.execute();
                  if(typeof missingEvaluatorFlag!=='undefined') throw Error('typeof missing');
                  if(missingEvaluatorFlag) session.setAttribute('MissingBranch','unexpected');
                }`,
            });
            const action = (location === 'header' ? f.table : f.lines).scripts.find(
              (s) => s.id === 'evaluator',
            )!;
            const operation = `var e=instance.createTableEvaluator('${f.work.id}');
              ${kind === 'insert' ? '' : "e.addKeyValue('CODE','TARGET');if(!e.next()) throw Error('target missing');"}
              e.setValueOf('${f.work.id}_CODE','TARGET');e.setValueOf('${f.work.id}_QTY',99);e.setValueOf('${f.work.id}_REF','P');
              e.${kind}(${checkOnly});`;
            action.text = `if(instance.getFunctionID()==='${f.report.id}' && instance.parmMap.get('MODE')==='missingLookup') {
              ${stage === 'uncaughtAfter' ? operation : `try { ${operation} } catch(error) { instance.returnMap.put('MISSING',error.message); }`}
            } else { ${action.text} }`;
          });
          f.seed();
          if (kind !== 'insert')
            f.store.writeApplicationRecord(f.id, f.workEdit.id, 'create', {
              definitionRevision: 1,
              values: { CODE: 'TARGET', QTY: '5', REF: 'P' },
            });
          const before = f.snapshot();
          const done = await f.start('direct', 'missingLookup', false);
          expect(done.status, done.error).toBe(stage === 'uncaughtAfter' ? 'failed' : 'completed');
          if (stage === 'uncaughtAfter') {
            expect(done.error).toContain('missingEvaluatorFlag');
            expect(done.outputs).toBeUndefined();
            expect(done.commits).toBe(0);
          } else {
            expect(done.result?.MISSING).toContain('missingEvaluatorFlag');
            expect(done.outputs).toHaveLength(1);
          }
          expect(f.snapshot()).toEqual(before);
          expect(
            f.store.activeApplication(f.id, 'owner').session.attributes.MissingLookupAttempt,
          ).toBe('pending');
          expect(
            f.store.activeApplication(f.id, 'owner').session.attributes.MissingBranch,
          ).toBeUndefined();
          const fresh = await f.start('direct', 'save', false);
          expect(fresh.status, fresh.error).toBe('completed');
          expect(f.snapshot().tables[2]).toHaveLength(kind === 'insert' ? 3 : 4);
        });

  for (const legacy of [false, true])
    for (const caller of ['direct', 'common'] as const)
      for (const mode of ['save', 'crud', 'preview', 'lateFailure'] as const)
        test(`XF390 ${location} ${legacy ? 'legacy' : 'multiple'} ${caller}: ${mode} shares Evaluators, references, bindings and nested child suspension`, async () => {
          const f = harness(legacy);
          if (caller === 'direct') f.seed();
          const before = f.snapshot();
          const waiting = await f.start(caller, mode);
          expect(waiting.status, waiting.error).toBe('waiting');
          expect(waiting.pending?.dialog.title).toBe('Report evaluator wait');
          expect(f.snapshot()).toEqual(before);
          expect(f.store.executionState(f.id, waiting.id, 'owner')).toEqual(waiting);
          expect(waiting.outputs).toBeUndefined();
          const done = await f.reply(waiting);
          expect(done.status, done.error).toBe('completed');
          expect(await f.reply(waiting)).toEqual(done);
          expect(done.commits).toBe(1);
          expect(done.result?.COUNT).toBe(mode === 'preview' ? 0 : mode === 'lateFailure' ? -1 : 1);
          expect(done.result?.BLOCKS).toBe(legacy ? 1 : 2);
          const text = (await inspectPdf(f.pdf(done).bytes)).text;
          // Native paragraphs are rendered before detail scripts, not retroactively.
          expect(text).toContain(
            location === 'header'
              ? 'Evaluator ' + mode
              : caller === 'direct'
                ? 'Original'
                : 'Uncommitted record',
          );
          expect(text.match(/Detail restored/g)).toHaveLength(legacy ? 1 : 2);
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
          expect(after.history.length - before.history.length).toBe(
            (caller === 'common' ? 4 : 0) + (saved ? (mode === 'crud' ? 6 : 3) : 0),
          );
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
            expect(f.store.activeApplication(f.id, 'owner').session.attributes[key]).toBe(
              'pending',
            );
          if (caller === 'direct' && !saved) expect(after).toEqual(before);
          expect(after.tables[0]![0]!.TITLE).toBe(
            caller === 'direct' ? 'Original' : 'Uncommitted record',
          );
          expect(after.tables[3]![0]!.TEXT).toBe('Stored line');
          if (caller === 'common')
            expect(after.tables[1]!.map((row) => row.CODE).sort()).toEqual(['P', 'PARENT']);
        });

  for (const legacy of [false, true])
    for (const caller of ['direct', 'common'] as const)
      for (const mode of ['cancel', 'uncaught', 'quota', 'interrupt'] as const)
        test(`XF390 ${location} ${legacy ? 'legacy' : 'multiple'} ${caller}: ${mode} cleanup and fresh invocation`, async () => {
          const f = harness(legacy);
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
          expect(f.snapshot().tables[2]).toHaveLength(3);
        });

  for (const legacy of [false, true])
    for (const checkpoint of ['rollback', 'commitThenException'] as const)
      test(`XF390 ${location} ${legacy ? 'legacy' : 'multiple'} explicit ${checkpoint} after Evaluator completion`, async () => {
        const f = harness(legacy, (f) => {
          (location === 'header' ? f.table : f.lines).scripts.find(
            (s) => s.id === 'evaluator',
          )!.text +=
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
          expect(
            f.store.activeApplication(f.id, 'owner').session.attributes.ReportEvaluatorChild,
          ).toBe('pending');
        } else {
          expect(done.status).toBe('failed');
          expect(done.error).toContain('after report evaluator checkpoint');
          expect(done.commits).toBe(1);
          expect(done.outputs).toBeUndefined();
          const after = f.snapshot();
          expect(after.tables[2]).toHaveLength(3);
          expect(after.history.length - before.history.length).toBe(3);
          expect(after.versions.length - before.versions.length).toBe(3);
          expect(
            f.store.activeApplication(f.id, 'owner').session.attributes.ReportEvaluatorChild,
          ).toBe('pending');
        }
      });

  for (const legacy of [false, true])
    test(`XF390 ${location} ${legacy ? 'legacy' : 'multiple'} cannot swallow fatal Evaluator close`, async () => {
      const f = harness(legacy, (f) => {
        f.work.scripts[1]!.text += `if(${f.work.id}_CODE.value==='OUTER') { var close=instance.createTableEvaluator('${f.work.id}');close.getExceptionStream().println('report evaluator closed');close.setErrorAndCloseFunction(); }`;
        const rule = (location === 'header' ? f.table : f.lines).scripts.find(
          (s) => s.id === 'evaluator',
        )!;
        rule.text = rule.text
          .replace("if(mode!=='lateFailure') throw error;", '')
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
    });

  for (const legacy of [false, true])
    for (const [event, phase] of [
      ['BR', ''],
      ['AR', 'BR()'],
      ['AR', 'BR(party)'],
      ['AR', 'AR(party)'],
      ['AR', 'AR()'],
    ] as const)
      test(`XF390 ${location} ${legacy ? 'legacy' : 'multiple'} ${event}/${phase}: native phase invokes full Evaluator CRUD`, async () => {
        const f = harness(legacy, (f) => {
          const action = (location === 'header' ? f.table : f.lines).scripts.find(
            (s) => s.id === 'evaluator',
          )!;
          action.event = event;
          action.phase = phase;
        });
        f.seed();
        const before = f.snapshot();
        const done = await f.start('direct', 'crud', false);
        expect(done.status, done.error).toBe('completed');
        expect(done.result?.COUNT).toBe(1);
        expect(done.result?.BLOCKS).toBe(legacy ? 1 : 2);
        expect(f.snapshot().tables[2]).toHaveLength(3);
        expect(f.snapshot().history.length - before.history.length).toBe(6);
        expect((await inspectPdf(f.pdf(done).bytes)).text).toContain('Detail restored');
      });

  for (const legacy of [false, true])
    test(`XF390 ${location} ${legacy ? 'legacy' : 'multiple'} parent-scoped SMALLINT sequence/checkOnly/conflict/rollback`, async () => {
      const f = harness(legacy, (f) => {
        const action = (location === 'header' ? f.table : f.lines).scripts.find(
          (s) => s.id === 'evaluator',
        )!;
        const l = f.lines.id;
        action.text += `if(!instance.getVariant('sequenceDone')) { instance.setVariant('sequenceDone',true);
        function detail(parent) { var e=instance.createTableEvaluator('${l}'); e.setValueOf('${l}_OWNER',parent);e.setValueOf('${l}_TEXT','sequence');return e; }
        var a=detail('alpha');
        if(a.getDetailRowNoID()!=='SEQ' || !a.getFieldOf('${l}_SEQ').isAutoDetailRowNumber()) throw Error('sequence metadata');
        if(a.insert(true)!==0 || a.insert()!==1 || a.getValueOf('${l}_SEQ')!=='1') throw Error('preview reserved number');
        var b=detail('beta');if(b.insert()!==1 || b.getValueOf('${l}_SEQ')!=='1') throw Error('parent scope');
        var next=detail('alpha');if(next.insert()!==1 || next.getValueOf('${l}_SEQ')!=='2') throw Error('next sequence');
        var conflict=instance.createTableEvaluator('${l}');conflict.addKeyValue('OWNER','alpha');conflict.addKeyValue('SEQ',1);if(!conflict.next()) throw Error('sequence lookup');
        var fresh=instance.createTableEvaluator('${l}');fresh.addKeyValue('OWNER','alpha');fresh.addKeyValue('SEQ',1);fresh.next();fresh.setValueOf('${l}_TEXT','changed');if(fresh.update()!==1) throw Error('sequence update');
        // XFTableEvaluator.java:624–630 returns0 for a stale UPDATE, not an exception.
        conflict.setValueOf('${l}_TEXT','stale');if(conflict.update()!==0) throw Error('sequence conflict');
        instance.rollback();
        var retry=detail('alpha');if(retry.insert()!==1 || retry.getValueOf('${l}_SEQ')!=='1') throw Error('rollback consumed number');
        instance.returnMap.put('SEQUENCE',retry.getValueOf('${l}_SEQ'));
      }`;
      });
      f.seed();
      const before = f.snapshot();
      const done = await f.start('direct', 'save', false);
      expect(done.status, done.error).toBe('completed');
      expect(done.result?.SEQUENCE).toBe('1');
      const after = f.snapshot();
      expect(after.tables[2]).toEqual([]); // explicit rollback also removed prior Evaluator work
      expect(after.tables[3]).toEqual([
        ...before.tables[3]!,
        expect.objectContaining({ OWNER: 'alpha', SEQ: 1, TEXT: 'sequence' }),
      ]);
      expect(after.history.length - before.history.length).toBe(1);
      expect(after.versions.length - before.versions.length).toBe(1);
      expect(after.history.at(-1)).toMatchObject({
        function_id: f.report.id,
        operation: 'operator-insert',
      });
      expect(after.versions.at(-1)?.record_key).toBe('["alpha","1"]');
    });
}
