import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ExecutionState } from '@xtea/model';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import {
  reportArgumentsFixture,
  reportArgumentParameters,
  configureNestedReportFailure,
  configureNestedReportCallFailure,
  configureReportDetailArguments,
} from '../../../tests/fixtures/report-arguments';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import { reportRule } from '../../../tests/fixtures/report-pdf';
import { transactionReportKinds } from '../../../tests/fixtures/report-transactions';

for (const kind of transactionReportKinds) {
  function expectAccessorRefusal(
    f: ReturnType<typeof setup>,
    state: ExecutionState,
    before: ReturnType<ReturnType<typeof setup>['raw']>,
  ) {
    expect(state.status).toBe('failed');
    expect(state.error).toMatch(/Call wire: property value .*enumerable data/);
    expect(state.commits).toBe(0);
    expect(state.result).toBeUndefined();
    expect(state.outputs ?? []).toEqual([]);
    expect(f.raw()).toEqual(before);
    expect(
      f.store.activeApplication(f.id, 'owner').session.attributes.reportAccessor,
    ).toBeUndefined();
  }

  function setup(
    invocation: 'instance' | 'session',
    outcome: string,
    configure?: (f: ReturnType<typeof reportArgumentsFixture>) => void,
  ) {
    const f = reportArgumentsFixture(invocation, outcome, 'ReportArguments', kind);
    configure?.(f);
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-report-maps-')));
    const id = store.create({ name: 'Report Maps' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    store.writeApplicationRecord(id, f.prefix + '_Edit', 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', KEY: 'one', TITLE: 'Map report bytes' },
    });
    if (f.detailTable)
      store.writeApplicationRecord(id, f.prefix + '_OutputEdit', 'create', {
        definitionRevision: 1,
        values: { ORG: '2026', OWNER: 'one', SEQ: '1', TEXT: 'Map detail bytes' },
      });
    const raw = () => {
      const db = new DatabaseSync(join(store.root, id, 'data.sqlite3'), { readOnly: true });
      try {
        return {
          tables: f.document.tables.map((t) =>
            db
              .prepare(
                'SELECT * FROM ' + quote(physicalTable(db, f.document.id, t.id)) + ' ORDER BY 1',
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
    const start = (parameters = reportArgumentParameters, functionId = f.root.id) =>
      store.startExecution(
        id,
        functionId,
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters,
        },
        'owner',
      );
    const reply = (state: ExecutionState) =>
      store.replyExecution(
        id,
        state.id,
        {
          stepId: state.pending!.stepId,
          cancel: false,
          values: {},
          choice: 0,
        },
        'owner',
      );
    return { ...f, store, id, raw, start, reply };
  }

  async function caughtReportError(
    f: ReturnType<typeof setup>,
    state: ExecutionState,
    before: unknown,
    sessionBefore: Record<string, unknown>,
    invocation: 'instance' | 'session',
    outcome: string,
  ) {
    // XF290:145–161,315–369 / XF390:188–201,493–542 return current99;
    // the outer XF000 continues instead of catching a fabricated exception.
    expect(state.pending?.dialog.title, state.error).toBe('Parent after report Maps');
    const sent = state;
    state = await f.reply(sent);
    expect(await f.reply(sent)).toEqual(state);
    expect(state.status, state.error).toBe('completed');
    expect(state.result!.RETURN_CODE).toBe(invocation === 'instance' ? '99' : '00');
    expect(state.result!.PARENT_OK).toBe(true);
    const returned = invocation === 'instance' ? state.result! : state.result!.CHILD_RESULT;
    expect(returned).toMatchObject({ RETURN_CODE: '99', ZERO: 0, EMPTY: '', OBJECT: { value: 3 } });
    expect(returned).not.toHaveProperty('OUTPUT_ID');
    expect(returned).not.toHaveProperty('REMOVE_RETURN');
    expect(state.logs.join('\n')).toMatch(
      outcome === 'error' ? /report Map failure/ : /font|Font|フォント/,
    );
    expect(state.commits).toBe(0);
    expect(state.outputs ?? []).toEqual([]);
    expect(f.raw()).toEqual(before);
    expect(f.store.activeApplication(f.id, 'owner').session.attributes).toEqual({
      ...sessionBefore,
      reportMap: 'pending',
    });
  }

  if (kind !== 'XF290')
    for (const invocation of ['instance', 'session'] as const)
      for (const outcome of [
        'zero',
        'replace',
        'lateReplace',
        'lateKeys',
        'string99',
        'long99',
        'cancel',
        'removeFileName',
        'nullFileName',
        'zeroFileName',
        'emptyFileName',
        'missing',
        'null',
        'object',
        'invalidMap99',
        'lateMissing',
        'lateNull',
        'lateMap',
        'error',
        'outputError',
      ])
        test(`${kind} detail Maps ${invocation}/${outcome}: late replacement/deletion, cancellation and publication preserve native name timing`, async () => {
          const f = setup(invocation, outcome, (f) => configureReportDetailArguments(f, outcome));
          const before = f.raw(),
            sessionBefore = f.store.activeApplication(f.id, 'owner').session.attributes;
          let state = await f.start();
          for (const title of [
            'Report BR Map wait',
            'Report detail BR Map wait',
            'Report child Map wait',
            'Report AR Map wait',
          ]) {
            expect(state.pending?.dialog.title, state.error).toBe(title);
            expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
            expect(f.raw()).toEqual(before);
            const sent = state;
            state = await f.reply(sent);
            expect(await f.reply(sent)).toEqual(state);
          }
          if (outcome === 'error' || outcome === 'outputError') {
            await caughtReportError(f, state, before, sessionBefore, invocation, outcome);
            return;
          }
          if (outcome.startsWith('late')) {
            expectAccessorRefusal(f, state, before);
            return;
          }
          const invalid = [
            'missing',
            'null',
            'object',
            'invalidMap99',
            'lateMissing',
            'lateNull',
            'lateMap',
            'error',
            'outputError',
          ].includes(outcome);
          if (invalid) {
            expect(state.status).toBe('failed');
            expect(state.error).toMatch(
              outcome.includes('Map')
                ? /returnMap must be a Map/
                : outcome === 'error'
                  ? /report Map failure/
                  : outcome === 'outputError'
                    ? /font|Font|フォント/
                    : /RETURN_CODE must be a non-null scalar/,
            );
            expect(state.commits).toBe(0);
            expect(state.outputs ?? []).toEqual([]);
            expect(f.raw()).toEqual(before);
            expect(f.store.activeApplication(f.id, 'owner').session.attributes).toEqual({
              ...sessionBefore,
              reportMap: 'pending',
            });
            return;
          }
          expect(state.pending?.dialog.title, state.error).toBe('Parent after report Maps');
          const kept = f.raw();
          expect(kept.tables[0]).toEqual(before.tables[0]);
          expect(kept.tables.slice(2)).toEqual(before.tables.slice(2));
          expect(kept.history.slice(0, before.history.length)).toEqual(before.history);
          expect(kept.versions.slice(0, before.versions.length)).toEqual(before.versions);
          const parentWait = state;
          state = await f.reply(state);
          expect(await f.reply(parentWait)).toEqual(state);
          expect(state.status, state.error).toBe('completed');
          const result =
            invocation === 'instance'
              ? state.result!
              : (state.result!.CHILD_RESULT as Record<string, unknown>);
          expect(state.result!.PARENT_OK).toBe(true);
          expect(result).toMatchObject({
            RETURN_CODE:
              outcome === 'cancel'
                ? '01'
                : outcome === 'string99'
                  ? '99'
                  : outcome === 'long99'
                    ? { $xteaLong: '99' }
                    : 0,
            RETURN_MESSAGE: '',
            ZERO: 0,
            EMPTY: '',
            OBJECT: { value: 3 },
            NESTED: { ZERO: 0, OBJECT: { value: 3 } },
          });
          expect(result).not.toHaveProperty('REMOVE_RETURN');
          if (outcome === 'nullFileName') expect(result.FILE_NAME).toBeNull();
          else if (outcome === 'zeroFileName') expect(result.FILE_NAME).toBe(0);
          else if (outcome === 'emptyFileName') expect(result.FILE_NAME).toBe('');
          else if (
            invocation === 'instance' ||
            ['replace', 'lateReplace', 'removeFileName'].includes(outcome)
          )
            expect(result).not.toHaveProperty('FILE_NAME');
          else expect(result.FILE_NAME).toMatch(/^report-.*\.pdf$/);
          expect(result.OUTPUT_ID).toEqual(expect.any(String));
          const published = outcome !== 'string99' || invocation === 'session';
          expect(state.outputs).toHaveLength(published ? 1 : 0);
          if (published) {
            const pdf = await inspectPdf(
              f.store.executionOutput(f.id, state.id, String(result.OUTPUT_ID), 'owner').bytes,
            );
            expect(pdf.text).toContain('Map detail bytes');
            expect(pdf.text).toContain('Map report bytes');
          }
          expect(state.commits).toBe(outcome === 'string99' ? 0 : 1);
          if (outcome === 'string99') {
            expect(kept).toEqual(before);
            expect(f.store.activeApplication(f.id, 'owner').session.attributes).toEqual({
              ...sessionBefore,
              reportMap: 'pending',
            });
          } else {
            expect(kept.tables[1]).toMatchObject([{ CODE: 'REPORT' }]);
            expect(kept.history.length).toBe(before.history.length + 1);
            expect(kept.versions.length).toBe(before.versions.length + 1);
            expect(f.store.activeApplication(f.id, 'owner').session.attributes).toEqual({
              ...sessionBefore,
              reportMap: 'pending',
            });
          }
          expect(f.raw()).toEqual(kept);
        });

  for (const invocation of ['instance', 'session'] as const)
    for (const outcome of [
      'zero',
      'emptyCode',
      'replace',
      'long99',
      'string99',
      'cancel',
      'lateKeys',
      'late99',
      'lateReplace',
      'nullMessage',
      'absentMessage',
      'zeroMessage',
    ])
      test(`${kind} ${invocation}/${outcome}: shared/live Maps, code/messages and output checkpoint survive every wait and replay`, async () => {
        const f = setup(invocation, outcome);
        const before = f.raw();
        const sessionBefore = f.store.activeApplication(f.id, 'owner').session.attributes;
        let state = await f.start();
        for (const title of ['Report BR Map wait', 'Report child Map wait', 'Report AR Map wait']) {
          expect(state.status, state.error).toBe('waiting');
          expect(state.pending!.dialog.title).toBe(title);
          expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
          expect(f.raw()).toEqual(before);
          expect(f.store.activeApplication(f.id, 'owner').session.attributes).toEqual(
            sessionBefore,
          );
          const sent = state;
          state = await f.reply(sent);
          expect(await f.reply(sent)).toEqual(state);
        }
        if (outcome.startsWith('late')) {
          expectAccessorRefusal(f, state, before);
          return;
        }
        expect(state.pending?.dialog.title, state.error).toBe('Parent after report Maps');
        const checkpoint = f.raw();
        expect(checkpoint.tables[0]).toEqual(before.tables[0]);
        expect(checkpoint.tables.slice(2)).toEqual(before.tables.slice(2));
        expect(checkpoint.history.slice(0, before.history.length)).toEqual(before.history);
        expect(checkpoint.versions.slice(0, before.versions.length)).toEqual(before.versions);
        const normal99 = ['string99', 'late99'].includes(outcome);
        expect(state.commits).toBe(normal99 ? 0 : 1);
        if (normal99) {
          expect(checkpoint).toEqual(before);
          expect(f.store.activeApplication(f.id, 'owner').session.attributes).toEqual(
            sessionBefore,
          );
        } else {
          expect(checkpoint.tables[1]).toMatchObject([{ CODE: 'REPORT' }]);
          expect(checkpoint.history.length).toBe(before.history.length + 1);
          expect(checkpoint.versions.length).toBe(before.versions.length + 1);
          expect(f.store.activeApplication(f.id, 'owner').session.attributes.reportMap).toBe(
            'pending',
          );
        }
        const waiting = state;
        state = await f.reply(state);
        expect(state.status, state.error).toBe('completed');
        expect(await f.reply(waiting)).toEqual(state);
        const result =
          invocation === 'instance'
            ? state.result!
            : (state.result!.CHILD_RESULT as Record<string, unknown>);
        expect(state.result!.PARENT_OK).toBe(true);
        expect(result.RETURN_CODE).toEqual(
          normal99
            ? '99'
            : outcome === 'cancel'
              ? '01'
              : outcome === 'long99'
                ? { $xteaLong: '99' }
                : outcome === 'emptyCode'
                  ? ''
                  : 0,
        );
        expect(result).toMatchObject({
          ZERO: 0,
          EMPTY: '',
          OBJECT: { value: 3 },
          NESTED: { ZERO: 0, OBJECT: { value: 3 } },
        });
        if (outcome === 'absentMessage') expect(result).not.toHaveProperty('RETURN_MESSAGE');
        else
          expect(result.RETURN_MESSAGE).toBe(
            outcome === 'nullMessage' ? null : outcome === 'zeroMessage' ? 0 : '',
          );
        if (invocation === 'session' && !['replace', 'lateReplace'].includes(outcome))
          expect(result).toMatchObject({
            INSTANCE_MODE: 0,
            INITIAL_MESSAGE: null,
            DISABLED_BUTTON_LIST: '',
            DISABLED_TAB_LIST: null,
          });
        expect(result).not.toHaveProperty('REMOVE_RETURN');
        if (outcome === 'lateKeys') {
          expect(result).not.toHaveProperty('NULL_VALUE');
          expect(result.LATE_OBJECT).toEqual({ value: 3 });
        } else expect(result.NULL_VALUE).toBeNull();
        if (outcome === 'cancel') {
          expect(result).not.toHaveProperty('FILE_NAME');
          expect(result).not.toHaveProperty('OUTPUT_ID');
          expect(state.outputs).toEqual([]);
          expect(state.logs).toContain('report cancelled');
        } else {
          // XF390 stamps before detail/capture; a later replacement loses the key.
          const losesName = kind !== 'XF290' && outcome === 'lateReplace';
          if (losesName) expect(result).not.toHaveProperty('FILE_NAME');
          else expect(result.FILE_NAME).toMatch(/^report-.*\.pdf$/);
          expect(result.OUTPUT_ID).toEqual(expect.any(String));
          if (!normal99 || invocation === 'session') {
            expect(state.outputs).toHaveLength(1);
            expect(state.outputs![0]).toMatchObject({ id: result.OUTPUT_ID });
            if (!losesName) expect(state.outputs![0]!.name).toBe(result.FILE_NAME);
            expect(
              (
                await inspectPdf(
                  f.store.executionOutput(f.id, state.id, state.outputs![0]!.id, 'owner').bytes,
                )
              ).text,
            ).toContain('Map report bytes');
          } else expect(state.outputs).toEqual([]); // final launcher99 output policy belongs to R29
        }
        expect(f.raw()).toEqual(checkpoint);
      });

  for (const invocation of ['instance', 'session'] as const)
    for (const outcome of [
      'missing',
      'null',
      'object',
      'invalidMap99',
      'lateMissing',
      'lateNull',
      'lateMap',
      'error',
      'outputError',
    ])
      test(`${kind} ${invocation}/${outcome}: invalid final Maps/output failure diagnose before checkpoint, without durable effects`, async () => {
        const f = setup(invocation, outcome);
        const before = f.raw();
        const sessionBefore = f.store.activeApplication(f.id, 'owner').session.attributes;
        let state = await f.start();
        for (const title of ['Report BR Map wait', 'Report child Map wait', 'Report AR Map wait']) {
          expect(state.pending?.dialog.title, state.error).toBe(title);
          const sent = state;
          state = await f.reply(sent);
          expect(await f.reply(sent)).toEqual(state);
        }
        if (outcome === 'error' || outcome === 'outputError') {
          await caughtReportError(f, state, before, sessionBefore, invocation, outcome);
          return;
        }
        if (outcome.startsWith('late')) {
          expectAccessorRefusal(f, state, before);
          return;
        }
        expect(state.status).toBe('failed');
        expect(state.error).toMatch(
          outcome.includes('Map')
            ? /returnMap must be a Map/
            : outcome === 'error'
              ? /report Map failure/
              : outcome === 'outputError'
                ? /font|Font|フォント/
                : /RETURN_CODE must be a non-null scalar/,
        );
        expect(state.commits).toBe(0);
        expect(state.outputs ?? []).toEqual([]);
        expect(f.raw()).toEqual(before);
        expect(f.store.activeApplication(f.id, 'owner').session.attributes).toEqual({
          ...sessionBefore,
          reportMap: 'pending',
        });
        expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
      });

  for (const failure of ['rule', 'output'] as const)
    test(`${kind} actual ${failure} failure returns the current replacement Map with99, not a fabricated success or message`, async () => {
      const f = setup('session', failure === 'output' ? 'outputError' : 'zero', (f) => {
        const wrapper = structuredClone(f.report);
        wrapper.id = f.report.id + '_Wrapper';
        wrapper.phrases![0]!.attributes.FontID = 'BODY';
        f.document.functions.push(wrapper);
        f.table.scripts = [
          reportRule(
            'failureMap',
            'AR',
            'AR()',
            `
        var p=instance.parmMap, object=p.get('OBJECT');
        if(instance.getFunctionID()==='${f.report.id}'){
          object.value=2;
          instance.returnMap=new p.constructor({RETURN_CODE:0,RETURN_MESSAGE:null,ZERO:0,EMPTY:'',NIL:null,OBJECT:object});
          ${f.note('REPORT')}session.setAttribute('reportMap','discard');
          ${f.wait('Failure Map wait')}
          ${failure === 'rule' ? "throw Error('native report failure');" : ''}
        }else{
          var old=instance.returnMap, failed=session.executeFunction('${f.report.id}',p);
          if(instance.returnMap!==old || p!==instance.parmMap || object!==p.get('OBJECT') || failed.get('OBJECT')!==object)throw Error('failed report Map alias');
          instance.returnMap.put('FAILED_REPORT',failed);
        }
      `,
          ),
        ];
      });
      const before = f.raw(),
        sessionBefore = f.store.activeApplication(f.id, 'owner').session.attributes;
      const waiting = await f.start(reportArgumentParameters, f.report.id + '_Wrapper');
      expect(waiting.pending?.dialog.title, waiting.error).toBe('Failure Map wait');
      expect(f.store.executionState(f.id, waiting.id, 'owner')).toEqual(waiting);
      const done = await f.reply(waiting);
      expect(await f.reply(waiting)).toEqual(done);
      expect(done.status, done.error).toBe('completed');
      expect(done.result!.RETURN_CODE).toBe('00');
      const failedMap = done.result!.FAILED_REPORT;
      expect(failedMap).toMatchObject({
        RETURN_CODE: '99',
        RETURN_MESSAGE: null,
        ZERO: 0,
        EMPTY: '',
        NIL: null,
        OBJECT: { value: 2 },
      });
      expect(failedMap).not.toHaveProperty('REMOVE_RETURN');
      expect(failedMap).not.toHaveProperty('OUTPUT_ID');
      if (failure === 'output')
        expect((failedMap as Record<string, unknown>).FILE_NAME).toMatch(/^report-.*\.pdf$/);
      else expect(failedMap).not.toHaveProperty('FILE_NAME');
      expect(done.logs.join('\n')).toMatch(
        failure === 'rule' ? /native report failure/ : /font|Font|フォント/,
      );
      // Only the successful wrapper renders/checkpoints, never the failed child.
      expect(done.commits).toBe(1);
      expect(done.outputs).toHaveLength(1);
      expect(done.outputs![0]!.id).toBe(done.result!.OUTPUT_ID);
      expect(f.raw()).toEqual(before);
      expect(f.store.activeApplication(f.id, 'owner').session.attributes).toEqual({
        ...sessionBefore,
        reportMap: 'discard',
      });
    });

  for (const invocation of ['instance', 'session'] as const)
    test(`${kind} nested failed report ${invocation} exposes99 Map and can continue without losing argument aliases or parent state`, async () => {
      const f = setup('session', 'zero', (f) => configureNestedReportFailure(f, invocation));
      const before = f.raw();
      let state = await f.start(reportArgumentParameters, f.report.id);
      expect(state.pending?.dialog.title, state.error).toBe('Nested failed report');
      const childWait = state;
      state = await f.reply(state);
      expect(await f.reply(childWait)).toEqual(state);
      expect(state.pending?.dialog.title, state.error).toBe('Continued report');
      expect(f.raw()).toEqual(before);
      state = await f.reply(state);
      expect(state.status, state.error).toBe('completed');
      expect(state.result!.RETURN_CODE).toBe('00');
      expect(state.result!.FAILED_REPORT).toMatchObject({
        RETURN_CODE: '99',
        RETURN_MESSAGE: '',
        ZERO: 0,
        EMPTY: '',
        NIL: null,
        OBJECT: { value: 2 },
      });
      expect(state.outputs).toHaveLength(1);
      expect(state.commits).toBe(1);
      expect(f.raw().tables[1]).toMatchObject([{ CODE: 'AFTER' }]);
      expect(f.store.activeApplication(f.id, 'owner').session.attributes).toEqual({
        parentPending: 'discard',
        childPending: 'discard',
        afterFailure: 'kept',
      });
    });

  for (const invocation of ['instance', 'session'] as const)
    for (const leafInvocation of ['instance', 'session'] as const)
      for (const checkpoint of ['none', 'parent', 'leaf'] as const)
        test(`RV01 ${kind} recovered call ${invocation}/${leafInvocation}/${checkpoint} can commit continuation without losing a prior checkpoint`, async () => {
          const f = setup('session', 'zero', (f) =>
            configureNestedReportCallFailure(f, invocation, leafInvocation, checkpoint),
          );
          const before = f.raw();
          let state = await f.start(reportArgumentParameters, f.report.id);
          expect(state.pending?.dialog.title, state.error).toBe('Nested throwing function');
          const committedCodes =
            checkpoint === 'parent'
              ? ['CHECKPOINT']
              : checkpoint === 'leaf'
                ? ['CHILD', 'LEAF_KEPT', 'PARENT']
                : [];
          const kept = f.raw();
          expect(kept.tables[1]!.map((row) => row.CODE)).toEqual(committedCodes);
          expect(kept.history.length).toBe(before.history.length + committedCodes.length);
          expect(kept.versions.length).toBe(before.versions.length + committedCodes.length);
          expect(state.commits).toBe(checkpoint === 'none' ? 0 : 1);
          const sent = state;
          state = await f.reply(sent);
          expect(await f.reply(sent)).toEqual(state);
          expect(state.pending?.dialog.title, state.error).toBe('Continued nested call');
          expect(f.raw()).toEqual(kept);
          expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
          const continued = state;
          state = await f.reply(state);
          expect(await f.reply(continued)).toEqual(state);
          expect(state.status, state.error).toBe('completed');
          expect(state.result!.RETURN_CODE).toBe('00');
          // XF000:286–302,349–357,579–627 returns its parameter-copy Map99.
          // XF290:359–369 / XF390:534–542 adopt that Map only for instance.callFunction.
          expect(state.result!.FAILED_REPORT).toMatchObject({
            RETURN_CODE: '99',
            ZERO: 0,
            EMPTY: '',
            OBJECT: { value: 2 },
            ...(leafInvocation === 'instance'
              ? { TENANT: '2026', KEY: 'one', NULL_VALUE: null, CHILD_ZERO: 0, INNER: true }
              : { RETURN_MESSAGE: '', NIL: null }),
          });
          if (leafInvocation === 'instance') {
            expect(state.result!.FAILED_REPORT).not.toHaveProperty('RETURN_MESSAGE');
            expect(state.result!.FAILED_REPORT).not.toHaveProperty('NIL');
          }
          expect(state.result!.FAILED_REPORT).not.toHaveProperty('FILE_NAME');
          expect(state.result!.FAILED_REPORT).not.toHaveProperty('OUTPUT_ID');
          expect(state.logs.join('\n')).toContain('nested valid function failure');
          expect(state.commits).toBe(checkpoint === 'parent' ? 3 : checkpoint === 'leaf' ? 2 : 1);
          const after = f.raw();
          expect(after.tables[0]).toEqual(before.tables[0]);
          expect(after.tables.slice(2)).toEqual(before.tables.slice(2));
          expect(after.tables[1]!.map((row) => row.CODE)).toEqual(['AFTER', ...committedCodes]);
          expect(after.history.slice(0, kept.history.length)).toEqual(kept.history);
          expect(after.versions.slice(0, kept.versions.length)).toEqual(kept.versions);
          expect(after.history.length).toBe(kept.history.length + 1);
          expect(after.versions.length).toBe(kept.versions.length + 1);
          expect(f.store.activeApplication(f.id, 'owner').session.attributes).toEqual({
            ...(checkpoint === 'none' ? {} : { checkpoint }),
            parentPending: 'discard',
            childPending: 'discard',
            leafPending: 'discard',
            afterFailure: 'kept',
          });
          expect(state.outputs).toHaveLength(checkpoint === 'leaf' ? 2 : 1);
          for (const output of state.outputs!)
            expect(
              (await inspectPdf(f.store.executionOutput(f.id, state.id, output.id, 'owner').bytes))
                .text,
            ).toContain('Map report bytes');
        });

  for (const invocation of ['instance', 'session'] as const)
    for (const outcome of ['priorFailure', 'priorTerminal', 'parentError', 'invalidMap'] as const)
      test(`RV01 ${kind} recovery ${invocation}/${outcome} distinguishes returned99 from unrelated terminal failures`, async () => {
        const f = setup('session', 'zero', (f) =>
          configureNestedReportCallFailure(f, invocation, invocation, 'parent', outcome),
        );
        let state = await f.start(reportArgumentParameters, f.report.id);
        if (outcome !== 'priorTerminal')
          expect(state.pending?.dialog.title, state.error).toBe('Nested throwing function');
        const kept = f.raw(),
          sessionKept = f.store.activeApplication(f.id, 'owner').session.attributes;
        expect(kept.tables[1]).toMatchObject([{ CODE: 'CHECKPOINT' }]);
        if (outcome !== 'priorTerminal') {
          state = await f.reply(state);
          expect(state.pending?.dialog.title, state.error).toBe('Continued nested call');
          const sent = state;
          state = await f.reply(sent);
          expect(await f.reply(sent)).toEqual(state);
        }
        if (outcome === 'priorFailure') {
          // XF000:349–357,579–627 caught this valid script failure itself.
          // Report callFunction (:359–369/:534–542) has no XF000 sticky-error flag.
          expect(state.status, state.error).toBe('completed');
          expect(state.result!.RETURN_CODE).toBe('00');
          expect(state.result).not.toHaveProperty('PRIOR_FAILURE_CAUGHT');
          expect(state.result!.FAILED_REPORT).toMatchObject({ RETURN_CODE: '99' });
          expect(state.logs.join('\n')).toContain('prior unrecovered function failure');
          expect(state.commits).toBe(3);
          expect(state.outputs).toHaveLength(1);
          expect(
            (
              await inspectPdf(
                f.store.executionOutput(f.id, state.id, state.outputs![0]!.id, 'owner').bytes,
              )
            ).text,
          ).toContain('Map report bytes');
          const after = f.raw();
          expect(after.tables[0]).toEqual(kept.tables[0]);
          expect(after.tables.slice(2)).toEqual(kept.tables.slice(2));
          expect(after.tables[1]!.map((row) => row.CODE)).toEqual(['AFTER', 'CHECKPOINT']);
          expect(after.history.slice(0, kept.history.length)).toEqual(kept.history);
          expect(after.versions.slice(0, kept.versions.length)).toEqual(kept.versions);
          expect(after.history.length).toBe(kept.history.length + 1);
          expect(after.versions.length).toBe(kept.versions.length + 1);
          expect(f.store.activeApplication(f.id, 'owner').session.attributes).toEqual({
            ...sessionKept,
            parentPending: 'discard',
            childPending: 'discard',
            leafPending: 'discard',
            afterFailure: 'kept',
          });
          return;
        }
        if (outcome === 'parentError') {
          // Direct-root error presentation is separate; its native Map99 survives.
          expect(state.status).toBe('failed');
          expect(state.result!.RETURN_CODE).toBe('99');
          expect(state.logs.join('\n')).toContain('parent unrecovered failure');
        } else {
          expect(state.status).toBe('failed');
          expect(state.error).toMatch(
            outcome === 'priorTerminal' ? /RETURN_CODE|returnMap/ : /returnMap must be a Map/,
          );
        }
        expect(state.commits).toBe(1);
        expect(state.outputs ?? []).toEqual([]);
        expect(f.raw()).toEqual(kept);
        expect(f.store.activeApplication(f.id, 'owner').session.attributes).toEqual(
          outcome === 'priorTerminal'
            ? sessionKept
            : {
                ...sessionKept,
                parentPending: 'discard',
                childPending: 'discard',
                leafPending: 'discard',
                afterFailure: 'kept',
              },
        );
      });

  for (const invocation of ['instance', 'session'] as const)
    test(`${kind} missing primary row ${invocation} changes only01 without prematurely serializing/replacing held objects`, async () => {
      const f = setup(invocation, 'zero', (f) => {
        f.table.scripts = [
          reportRule(
            'missingMap',
            'BR',
            '',
            `
        var p=instance.parmMap, object=p.get('OBJECT');
        object.probe=1;
        p.put('FINAL_RETURN',instance.returnMap);
        ${f.wait('Missing report Map')}
      `,
          ),
        ];
        f.root.scripts[0]!.text = `
        var p=instance.parmMap, object=p.get('OBJECT'), old=instance.returnMap;
        p.put('KEY','absent');
        ${invocation === 'instance' ? `instance.callFunction('${f.report.id}');var result=instance.returnMap;` : `var result=session.executeFunction('${f.report.id}',p);`}
        if(p!==instance.parmMap || object!==p.get('OBJECT') || object!==result.get('OBJECT') || object.probe!==1 || result!==p.get('FINAL_RETURN')) throw Error('missing-row Map identity');
        ${invocation === 'session' ? "if(instance.returnMap!==old)throw Error('Session adoption');instance.returnMap.put('CHILD_RESULT',result);" : ''}
      `;
      });
      const before = f.raw();
      const waiting = await f.start();
      expect(waiting.pending?.dialog.title, waiting.error).toBe('Missing report Map');
      const done = await f.reply(waiting);
      expect(await f.reply(waiting)).toEqual(done);
      expect(done.status, done.error).toBe('completed');
      const result =
        invocation === 'instance'
          ? done.result!
          : (done.result!.CHILD_RESULT as Record<string, unknown>);
      expect(result).toMatchObject({
        RETURN_CODE: '01',
        OBJECT: { value: 1, probe: 1 },
        INITIAL_MESSAGE: null,
        INSTANCE_MODE: 0,
      });
      expect(done.outputs).toEqual([]);
      expect(done.commits).toBe(1);
      expect(f.raw()).toEqual(before);
    });

  for (const argumentsExpression of ['', ',null'])
    test(`${kind} Session.executeFunction with ${argumentsExpression ? 'null' : 'absent'} arguments creates an empty Map, not the caller Map`, async () => {
      const f = setup('session', 'zero', (f) => {
        f.root.scripts[0]!.text = `
        var old=instance.returnMap, p=instance.parmMap, object=p.get('OBJECT');
        var result=session.executeFunction('${f.report.id}'${argumentsExpression});
        if(instance.returnMap!==old || instance.parmMap!==p || p.get('OBJECT')!==object || object.value!==1 || p.containsKey('FROM_REPORT')) throw Error('null argument isolation');
        instance.returnMap.put('CHILD_RESULT',result);
      `;
        f.table.scripts = [
          reportRule(
            'emptyArgs',
            'BR',
            '',
            `
        var p=instance.parmMap;if(!p.isEmpty() || instance.returnMap.size()!==1 || instance.returnMap.get('RETURN_CODE')!=='00')throw Error('null report start Map');
        p.put('FROM_REPORT',0);instance.returnMap.put('ZERO',0);instance.returnMap.put('EMPTY','');instance.returnMap.put('NIL',null);
        ${f.table.id}_TENANT.setValue('2026');${f.table.id}_KEY.setValue('one');
      `,
          ),
        ];
      });
      const before = f.raw();
      const state = await f.start();
      expect(state.status, state.error).toBe('completed');
      expect(state.result!.CHILD_RESULT).toMatchObject({
        RETURN_CODE: '00',
        ZERO: 0,
        EMPTY: '',
        NIL: null,
      });
      expect(state.result!.CHILD_RESULT).not.toHaveProperty('OBJECT');
      expect(state.outputs).toHaveLength(1);
      expect(state.commits).toBe(1);
      expect(f.raw()).toEqual(before);
    });

  test(`${kind} missing primary row stamps01 only, preserving returned null/empty/reserved values and live aliases`, async () => {
    const f = setup('session', 'zero');
    f.table.scripts = []; // install a separate no-script definition through the same editing path
    const revision = f.store.application(f.id).revision;
    f.store.saveApplication(f.id, revision, f.definition);
    f.store.applyApplication(f.id, revision + 1, f.document.id);
    const state = await f.store.startExecution(
      f.id,
      f.report.id,
      {
        requestId: randomUUID(),
        definitionRevision: revision + 1,
        parameters: {
          KEY: 'absent',
          TENANT: '2026',
          INSTANCE_MODE: 0,
          INITIAL_MESSAGE: null,
          FILE_NAME: '',
          ZERO: 0,
          EMPTY: '',
          NIL: null,
        },
      },
      'owner',
    );
    expect(state.status, state.error).toBe('completed');
    expect(state.result).toMatchObject({
      RETURN_CODE: '01',
      INSTANCE_MODE: 0,
      INITIAL_MESSAGE: null,
      FILE_NAME: '',
      ZERO: 0,
      EMPTY: '',
      NIL: null,
    });
    expect(state.outputs).toEqual([]);
    expect(state.commits).toBe(1);
  });
}
