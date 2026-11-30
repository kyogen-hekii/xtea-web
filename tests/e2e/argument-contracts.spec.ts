import { e2eDataRoot } from './support/data-root';
import { expect, test, type APIRequestContext, type Page } from './support/runtime-test';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { newField, type ExecutionState } from '@xtea/model';
import {
  physicalTable,
  quoteIdentifier as quote,
} from '../../packages/storage/src/application-store';
import { inspectPdf } from '../fixtures/pdf-inspection';
import { argumentContractsFixture } from '../fixtures/argument-contracts';
import { headerRule } from '../fixtures/header-execution';
import { retainedArgumentsFixture } from '../fixtures/retained-arguments';
import { cancellationMapTiming } from '../fixtures/cancellation-map-timing';
import { acknowledgeAggregateCancellation } from './support/aggregate-cancellation';
import { deleteArgumentsFixture, deleteArgumentParameters } from '../fixtures/delete-arguments';
import { returnMapIdentityFixture } from '../fixtures/return-map-identity';
import { mapIterationEpochFixture } from '../fixtures/map-iteration-epoch';
import {
  reportArgumentsFixture,
  reportArgumentParameters,
  configureNestedReportFailure,
  configureNestedReportCallFailure,
  configureReportDetailArguments,
} from '../fixtures/report-arguments';
import { transactionReportKinds } from '../fixtures/report-transactions';
import { reloadSettled, settled, startAndSettle } from './support/settle';
import { readRecords } from './support/read-records';
import { businessSnapshot, committedRows } from './support/business-snapshot';
import { exhaustQuickJSHeap } from '../fixtures/quickjs-exhaustion';
import { test as workspaceTest } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { executionFixture } from '../fixtures/execution';
import { timerOwner, timerServer } from './support/timer-server';
import { loginOwner } from './support/owner-auth';
import { loginWorkspaceRuntime } from './support/workspace-record';
import { recordSeedHeaders } from './support/record-seed';

// This spec uses the configured workspace host. W1h explicitly selects the
// same mode on its isolated retry-authorized fixture.
function reportDiagnostics(state: Pick<ExecutionState, 'errorDiagnostics'>) {
  return (state.errorDiagnostics ?? []).join('\n');
}

async function reportOutputText(page: Page, base: string, state: ExecutionState, id: unknown) {
  expect(id).toEqual(expect.any(String));
  expect(state.outputs).toContainEqual(expect.objectContaining({ id, mime: 'application/pdf' }));
  const output = await page.request.get(`${base}/execute/runs/${state.id}/outputs/${id}`);
  expect(output.status()).toBe(200);
  return (await inspectPdf(await output.body())).text;
}

for (const mode of [
  'owner-conflict',
  'runtime-conflict',
  'runtime-one',
  'runtime-closed',
  'runtime-multi',
] as const)
  workspaceTest(
    `W1h HTTP query ${mode}: checkpoint, page and retained selection agree`,
    async ({ page }) => {
      const server = await timerServer({ workspaceRoots: true, authorizeRetry: () => true });
      try {
        const owner = timerOwner(server.origin)!;
        await page.context().clearCookies();
        await loginOwner(page.request, server.origin, owner.id, owner.password);
        let headers: Record<string, string> = { Origin: server.origin, 'x-xtea-tab': randomUUID() };
        const { document, definition, table, root } = executionFixture('W1DQUERY');
        const list = document.functions.find((fn) => fn.type === 'XF100')!;
        const record = document.functions.find((fn) => fn.type === 'XF200')!;
        list.filters = [
          { source: table.id + '.NOTE', caption: 'Note', visible: true, options: 'SCAN' },
        ];
        list.attributes.InitialListing = 'F';
        list.attributes.ProcessRowIfOnlyOne = 'T';
        list.scripts = [
          {
            ...root.scripts[0]!,
            event: 'BR',
            phase: '',
            text: `
      if(instance.parmMap.get('CONTROL')==='close'){ instance.setErrorAndCloseFunction(); }
      else {
      const w=instance.createTableOperator('Update','${table.id}');
      w.addKeyValue('ID',2); w.setValueOf('NOTE','pending');
      if(w.execute()!==1) throw Error('missing update');
      instance.commit(); }`,
          },
        ];
        const created = await page.request.post(server.origin + '/api/projects', {
          headers,
          data: { name: 'Read checkpoint' },
        });
        expect(created.ok(), await created.text()).toBe(true);
        const project = (await created.json()).project.id as string;
        const base = server.origin + '/api/projects/' + project;
        const saved = await page.request.put(base + '/application', {
          headers,
          data: { revision: 0, definition },
        });
        expect(saved.ok(), await saved.text()).toBe(true);
        const applied = await page.request.post(base + '/application/apply', {
          headers,
          data: { revision: 1, documentId: document.id },
        });
        expect(applied.ok(), await applied.text()).toBe(true);
        for (const [ID, NOTE] of [
          ['1', 'select me'],
          ['2', 'seed'],
        ]) {
          const res = await page.request.post(base + '/execute/' + record.id + '/records', {
            headers: { ...headers, 'x-xtea-record-attempt': randomUUID() },
            data: { definitionRevision: 1, values: { ID, COUNT: '1', NOTE } },
          });
          expect(res.status(), await res.text()).toBe(201);
        }
        if (mode.startsWith('runtime'))
          headers = await loginWorkspaceRuntime(page, server.origin, project);
        const start = await page.request.post(base + '/execute/' + list.id + '/start', {
          headers,
          data: {
            requestId: randomUUID(),
            definitionRevision: 1,
            parameters: mode === 'runtime-closed' ? { CONTROL: 'close' } : {},
          },
        });
        expect(start.ok(), await start.text()).toBe(true);
        const state: ExecutionState = await start.json();
        const run = base + '/execute/runs/' + state.id;
        const data = {
          stepId: state.pending!.stepId,
          query: mode === 'runtime-multi' ? {} : { filters: JSON.stringify({ 0: 'select me' }) },
        };
        using db = new DatabaseSync(join(server.root, project, 'data.sqlite3'));
        const physical = quote(physicalTable(db, document.id, table.id));
        const change = db.prepare(`UPDATE ${physical} SET NOTE=? WHERE ID=2`);
        const receipts = () =>
          db.prepare('SELECT id FROM xtea_workspace_receipts ORDER BY rowid').all();
        const before = receipts();
        if (!mode.endsWith('conflict')) {
          const response = await page.request.post(run + '/query', { headers, data });
          expect(response.status(), await response.text()).toBe(200);
          const result = await response.json();
          const live = await (await page.request.get(run, { headers })).json();
          if (mode === 'runtime-closed') {
            expect(result).toEqual({ kind: 'closed' });
            expect(live.status).toBe('completed');
            expect(receipts()).toEqual(before);
          } else {
            const multi = mode === 'runtime-multi';
            expect(result.records).toHaveLength(multi ? 2 : 1);
            expect(live.status).toBe(multi ? 'waiting' : 'completed');
            expect(receipts().length).toBeGreaterThan(before.length);
            const after = receipts();
            expect(
              await (await page.request.post(run + '/query', { headers, data })).json(),
            ).toEqual(result);
            expect(receipts()).toEqual(after);
          }
          return;
        }
        change.run('peer');
        const res = await page.request.post(run + '/query', { headers, data });
        expect(res.status(), await res.text()).toBe(409);
        const conflict = await res.json();
        expect(conflict).toEqual({
          kind: 'checkpoint-conflict',
          checkpointId: expect.any(String),
          message: expect.any(String),
        });
        expect(await (await page.request.post(run + '/query', { headers, data })).json()).toEqual(
          conflict,
        );
        expect(receipts()).toEqual(before);
        change.run('seed');
        const retry = { checkpointId: conflict.checkpointId, retryId: randomUUID() };
        const resumed = await page.request.post(run + '/checkpoint/retry', {
          headers,
          data: retry,
        });
        expect(resumed.ok(), await resumed.text()).toBe(true);
        const done = await resumed.json();
        expect(done).toMatchObject({ status: 'completed', result: { RETURN_CODE: '00' } });
        const after = receipts();
        expect(after.length).toBeGreaterThan(before.length);
        expect(
          await (
            await page.request.post(run + '/checkpoint/retry', { headers, data: retry })
          ).json(),
        ).toEqual(done);
        expect(receipts()).toEqual(after);
        expect(db.prepare(`SELECT NOTE FROM ${physical} WHERE ID=2`).get()?.NOTE).toBe('pending');
      } finally {
        await page.context().close();
        await server.close();
      }
    },
  );

for (const kind of transactionReportKinds) {
  for (const placement of kind === 'XF290' ? ['header'] : ['header', 'detail'])
    for (const invocation of ['instance', 'session'] as const)
      for (const outcome of [
        'zero',
        'replace',
        'string99',
        'long99',
        'cancel',
        'lateKeys',
        'lateReplace',
        ...(placement === 'detail'
          ? ['removeFileName', 'nullFileName', 'zeroFileName', 'emptyFileName']
          : []),
        'missing',
        'null',
        'invalidMap99',
        'lateMissing',
        'lateNull',
        'lateMap',
        'error',
        'outputError',
      ])
        test(`${kind} ${placement} Maps ${invocation}/${outcome} preserve nested continuation, reload/replay and output/transaction contracts`, async ({
          page,
        }) => {
          const f = reportArgumentsFixture(invocation, outcome, 'ReportArguments', kind);
          if (placement === 'detail') configureReportDetailArguments(f, outcome);
          const { project } = await (
            await page.request.post('/api/projects', { data: { name: 'Report argument Maps' } })
          ).json();
          const base = '/api/projects/' + project.id;
          expect(
            (
              await page.request.put(base + '/application', {
                data: { revision: 0, definition: f.definition },
              })
            ).ok(),
          ).toBe(true);
          expect(
            (
              await page.request.post(base + '/application/apply', {
                data: { revision: 1, documentId: f.document.id },
              })
            ).ok(),
          ).toBe(true);
          expect(
            (
              await page.request.post(base + '/execute/' + f.prefix + '_Edit/records', {
                headers: recordSeedHeaders(),
                data: {
                  definitionRevision: 1,
                  values: { TENANT: '2026', KEY: 'one', TITLE: 'Map report bytes' },
                },
              })
            ).ok(),
          ).toBe(true);
          if (placement === 'detail')
            expect(
              (
                await page.request.post(base + '/execute/' + f.prefix + '_OutputEdit/records', {
                  headers: recordSeedHeaders(),
                  data: {
                    definitionRevision: 1,
                    values: { ORG: '2026', OWNER: 'one', SEQ: '1', TEXT: 'Map detail bytes' },
                  },
                })
              ).ok(),
            ).toBe(true);
          const rows = () => committedRows(project.id, f.document.id, [f.table.id]);
          const notesUrl = base + '/execute/' + f.prefix + '_PartyEdit/records';
          const before = rows();
          expect(before[0]!.rows).toHaveLength(1);
          const sessionBefore = (await (await page.request.get(base + '/execute')).json()).session
            .attributes;
          let state = await (
            await page.request.post(base + '/execute/' + f.root.id + '/start', {
              data: {
                requestId: crypto.randomUUID(),
                definitionRevision: 1,
                parameters: reportArgumentParameters,
              },
            })
          ).json();
          await page.goto('/#/projects/' + project.id + '/run');
          for (const title of [
            'Report BR Map wait',
            ...(placement === 'detail' ? ['Report detail BR Map wait'] : []),
            'Report child Map wait',
            'Report AR Map wait',
          ]) {
            expect(state.pending?.dialog.title, state.error).toBe(title);
            await reloadSettled(page);
            const dialog = page.getByRole('dialog', { name: title, exact: true });
            await expect(dialog).toBeVisible();
            const received = page.waitForResponse((r) => r.url().endsWith('/reply'));
            await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
            const response = await received;
            state = await response.json();
            expect(
              await (
                await page.request.post(base + '/execute/runs/' + state.id + '/reply', {
                  data: response.request().postDataJSON(),
                })
              ).json(),
            ).toEqual(state);
          }
          const success = [
            'zero',
            'replace',
            'string99',
            'long99',
            'cancel',
            'removeFileName',
            'nullFileName',
            'zeroFileName',
            'emptyFileName',
          ].includes(outcome);
          // outputError is a font-policy refusal, not a host resource cap:
          // XF290315–354 / XF390493–532 report-error rollback/Map99 applies.
          if (outcome === 'error' || outcome === 'outputError') {
            state = await replyRecoveredReportCall(page, state, base, 'Parent after report Maps');
            expect(state.status, state.error).toBe('completed');
            expect(state.result.RETURN_CODE).toBe(invocation === 'instance' ? '99' : '00');
            expect(state.result.PARENT_OK).toBe(true);
            const returned = invocation === 'instance' ? state.result : state.result.CHILD_RESULT;
            expect(returned).toMatchObject({
              RETURN_CODE: '99',
              ZERO: 0,
              EMPTY: '',
              OBJECT: { value: 3 },
            });
            if (outcome === 'error') {
              expect(state.outputs).toHaveLength(1);
              const text = await reportOutputText(page, base, state, returned.OUTPUT_ID);
              expect(text).toContain('Map report bytes');
              if (placement === 'detail') expect(text).not.toContain('Map detail bytes');
            } else {
              expect(returned).not.toHaveProperty('OUTPUT_ID');
              expect(state.outputs ?? []).toEqual([]);
            }
            expect(reportDiagnostics(state)).toMatch(
              outcome === 'error' ? /report Map failure/ : /font|Font|フォント/,
            );
            expect(state.commits).toBe(0);
          } else if (success) {
            expect(state.pending?.dialog.title, state.error).toBe('Parent after report Maps');
            await reloadSettled(page);
            const dialog = page.getByRole('dialog', {
              name: 'Parent after report Maps',
              exact: true,
            });
            await expect(dialog).toBeVisible();
            const received = page.waitForResponse((r) => r.url().endsWith('/reply'));
            await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
            const response = await received;
            state = await response.json();
            expect(
              await (
                await page.request.post(base + '/execute/runs/' + state.id + '/reply', {
                  data: response.request().postDataJSON(),
                })
              ).json(),
            ).toEqual(state);
            expect(state.status, state.error).toBe('completed');
            const result = invocation === 'instance' ? state.result : state.result.CHILD_RESULT;
            expect(state.result.PARENT_OK).toBe(true);
            expect(result).toMatchObject({
              RETURN_CODE:
                outcome === 'string99'
                  ? '99'
                  : outcome === 'long99'
                    ? { $xteaLong: '99' }
                    : outcome === 'cancel'
                      ? '01'
                      : 0,
              RETURN_MESSAGE: '',
              ZERO: 0,
              EMPTY: '',
              OBJECT: { value: 3 },
              NESTED: { ZERO: 0, OBJECT: { value: 3 } },
            });
            expect(result).not.toHaveProperty('REMOVE_RETURN');
            if (outcome === 'lateKeys') expect(result).not.toHaveProperty('NULL_VALUE');
            else expect(result.NULL_VALUE).toBeNull();
            if (outcome === 'cancel' && placement === 'header') {
              expect(result).not.toHaveProperty('FILE_NAME');
              expect(state.outputs ?? []).toEqual([]);
              expect(state.logs).toContain('report cancelled');
            } else {
              const losesName =
                kind !== 'XF290' &&
                (outcome === 'lateReplace' ||
                  (placement === 'detail' &&
                    (invocation === 'instance' ||
                      ['replace', 'removeFileName'].includes(outcome))));
              const customName =
                placement === 'detail' &&
                ['nullFileName', 'zeroFileName', 'emptyFileName'].includes(outcome);
              if (customName)
                expect(result.FILE_NAME).toBe(
                  outcome === 'nullFileName' ? null : outcome === 'zeroFileName' ? 0 : '',
                );
              else if (losesName) expect(result).not.toHaveProperty('FILE_NAME');
              else expect(result.FILE_NAME).toMatch(/^report-.*\.pdf$/);
              expect(result.OUTPUT_ID).toEqual(expect.any(String));
              expect(state.outputs).toHaveLength(1);
              expect(state.outputs[0]).toMatchObject({
                id: result.OUTPUT_ID,
                ...(losesName || customName ? {} : { name: result.FILE_NAME }),
              });
              const pdf = await page.request.get(
                base + '/execute/runs/' + state.id + '/outputs/' + result.OUTPUT_ID,
              );
              expect(pdf.ok()).toBe(true);
              const inspected = await inspectPdf(await pdf.body());
              expect(inspected.text).toContain('Map report bytes');
              if (placement === 'detail') expect(inspected.text).toContain('Map detail bytes');
            }
            expect(state.commits).toBe(outcome === 'string99' ? 0 : 1);
          } else {
            expect(state.status).toBe('failed');
            expect(state.error).toMatch(
              outcome.startsWith('late')
                ? /Call wire: property/
                : outcome.includes('Map')
                  ? /returnMap must be a Map/
                  : outcome === 'error'
                    ? /report Map failure/
                    : outcome === 'outputError'
                      ? /font|Font|フォント/
                      : /RETURN_CODE must be a non-null scalar/,
            );
            expect(state.commits).toBe(0);
            expect(state.outputs ?? []).toEqual([]);
          }
          const committed = success && outcome !== 'string99';
          await settled(page);
          expect(rows()).toEqual(before);
          expect((await readRecords(page, notesUrl, { settle: true })).records).toHaveLength(
            committed ? 1 : 0,
          );
          expect(
            (await (await page.request.get(base + '/execute')).json()).session.attributes,
          ).toEqual({ ...sessionBefore, reportMap: 'pending' });
          await reloadSettled(page);
          await settled(page);
          expect(rows()).toEqual(before);
        });

  for (const invocation of ['instance', 'session'] as const)
    test(`${kind} nested failed report ${invocation} returns a live99 Map and continues after browser reload/replay`, async ({
      page,
    }) => {
      const f = reportArgumentsFixture('instance', 'zero', 'ReportArguments', kind);
      configureNestedReportFailure(f, invocation);
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: 'Nested report failure Maps' } })
      ).json();
      const base = '/api/projects/' + project.id;
      expect(
        (
          await page.request.put(base + '/application', {
            data: { revision: 0, definition: f.definition },
          })
        ).ok(),
      ).toBe(true);
      expect(
        (
          await page.request.post(base + '/application/apply', {
            data: { revision: 1, documentId: f.document.id },
          })
        ).ok(),
      ).toBe(true);
      expect(
        (
          await page.request.post(base + '/execute/' + f.prefix + '_Edit/records', {
            headers: recordSeedHeaders(),
            data: {
              definitionRevision: 1,
              values: { TENANT: '2026', KEY: 'one', TITLE: 'Continued report bytes' },
            },
          })
        ).ok(),
      ).toBe(true);
      const rows = () => committedRows(project.id, f.document.id, [f.table.id]);
      const before = rows();
      expect(before[0]!.rows).toHaveLength(1);
      let state = await (
        await page.request.post(base + '/execute/' + f.report.id + '/start', {
          data: {
            requestId: crypto.randomUUID(),
            definitionRevision: 1,
            parameters: reportArgumentParameters,
          },
        })
      ).json();
      await page.goto('/#/projects/' + project.id + '/run');
      for (const title of ['Nested failed report', 'Continued report']) {
        expect(state.pending?.dialog.title, state.error).toBe(title);
        await reloadSettled(page);
        const dialog = page.getByRole('dialog', { name: title, exact: true });
        await expect(dialog).toBeVisible();
        const received = page.waitForResponse((r) => r.url().endsWith('/reply'));
        await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
        const response = await received;
        state = await response.json();
        expect(
          await (
            await page.request.post(base + '/execute/runs/' + state.id + '/reply', {
              data: response.request().postDataJSON(),
            })
          ).json(),
        ).toEqual(state);
      }
      expect(state.status, state.error).toBe('completed');
      expect(state.result.RETURN_CODE).toBe('00');
      expect(state.result.FAILED_REPORT).toMatchObject({
        RETURN_CODE: '99',
        RETURN_MESSAGE: '',
        ZERO: 0,
        EMPTY: '',
        NIL: null,
        OBJECT: { value: 2 },
      });
      // XF390.java:1179–1186 catches the BR failure without setting isClosing;
      // execute :179–186 still browses its PDF and :594–599 puts FILE_NAME.
      const { FILE_NAME, OUTPUT_ID } = state.result.FAILED_REPORT;
      expect(FILE_NAME).toMatch(/^report-.*\.pdf$/);
      expect(OUTPUT_ID).toEqual(expect.any(String));
      expect(state.outputs).toContainEqual(
        expect.objectContaining({ id: OUTPUT_ID, name: FILE_NAME }),
      );
      const failedPdf = await page.request.get(
        base + '/execute/runs/' + state.id + '/outputs/' + OUTPUT_ID,
      );
      expect(failedPdf.status()).toBe(200);
      expect(
        Buffer.from(await failedPdf.body())
          .subarray(0, 5)
          .toString(),
      ).toBe('%PDF-');
      expect(state.outputs).toHaveLength(2);
      expect(state.commits).toBe(1);
      await settled(page);
      expect(rows()).toEqual(before);
      const notes = (
        await readRecords(page, base + '/execute/' + f.prefix + '_PartyEdit/records', {
          settle: true,
        })
      ).records;
      expect(notes).toHaveLength(1);
      expect(notes[0].values[f.lookup.id + '.CODE']).toBe('AFTER');
      expect((await (await page.request.get(base + '/execute')).json()).session.attributes).toEqual(
        {
          parentPending: 'discard',
          childPending: 'discard',
          afterFailure: 'kept',
        },
      );
    });
}

async function installRecoveredReportCall(
  request: APIRequestContext,
  invocation: 'instance' | 'session',
  leafInvocation: 'instance' | 'session',
  checkpoint: 'none' | 'parent' | 'leaf',
  outcome: 'success' | 'priorFailure' | 'priorTerminal' | 'parentError' | 'invalidMap' = 'success',
) {
  const f = reportArgumentsFixture();
  configureNestedReportCallFailure(f, invocation, leafInvocation, checkpoint, outcome);
  const { project } = await (
    await request.post('/api/projects', { data: { name: 'RV01 nested call recovery' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await request.put(base + '/application', { data: { revision: 0, definition: f.definition } })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await request.post(base + '/application/apply', {
        data: { revision: 1, documentId: f.document.id },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await request.post(base + '/execute/' + f.prefix + '_Edit/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 1,
          values: { TENANT: '2026', KEY: 'one', TITLE: 'RV01 report bytes' },
        },
      })
    ).ok(),
  ).toBe(true);
  const observe = () => {
    const db = new DatabaseSync(join(e2eDataRoot(), project.id, 'data.sqlite3'), {
      readOnly: true,
    });
    try {
      return {
        tables: f.document.tables.map((table) =>
          db
            .prepare(
              'SELECT * FROM ' + quote(physicalTable(db, f.document.id, table.id)) + ' ORDER BY 1',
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
  const before = observe();
  const state = (await (
    await request.post(base + '/execute/' + f.report.id + '/start', {
      data: {
        requestId: crypto.randomUUID(),
        definitionRevision: 1,
        parameters: reportArgumentParameters,
      },
    })
  ).json()) as ExecutionState;
  return { ...f, project, base, before, state, observe };
}

async function replyRecoveredReportCall(
  page: Page,
  state: ExecutionState,
  base: string,
  title: string,
) {
  expect(state.pending?.dialog.title, state.error).toBe(title);
  await reloadSettled(page);
  const dialog = page.getByRole('dialog', { name: title, exact: true });
  await expect(dialog).toBeVisible();
  const received = page.waitForResponse((r) => r.url().endsWith('/reply'));
  await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
  const response = await received;
  expect(response.ok()).toBe(true);
  const next = (await response.json()) as ExecutionState;
  expect(
    await (
      await page.request.post(base + '/execute/runs/' + state.id + '/reply', {
        data: response.request().postDataJSON(),
      })
    ).json(),
  ).toEqual(next);
  return next;
}

for (const invocation of ['instance', 'session'] as const)
  for (const leafInvocation of ['instance', 'session'] as const)
    for (const checkpoint of ['none', 'parent', 'leaf'] as const)
      test(`RV01 recovered nested call ${invocation}/${leafInvocation}/${checkpoint} preserves reload/replay, checkpoints and continuation PDF`, async ({
        page,
      }) => {
        const f = await installRecoveredReportCall(
          page.request,
          invocation,
          leafInvocation,
          checkpoint,
        );
        const kept = f.observe();
        const committedCodes =
          checkpoint === 'parent'
            ? ['CHECKPOINT']
            : checkpoint === 'leaf'
              ? ['CHILD', 'LEAF_KEPT', 'PARENT']
              : [];
        expect(kept.tables[1]!.map((row) => row.CODE)).toEqual(committedCodes);
        expect(kept.history.length).toBe(f.before.history.length + committedCodes.length);
        expect(kept.versions.length).toBe(f.before.versions.length + committedCodes.length);
        expect(f.state.commits).toBe(checkpoint === 'none' ? 0 : 1);
        await page.goto('/#/projects/' + f.project.id + '/run');
        let state = await replyRecoveredReportCall(
          page,
          f.state,
          f.base,
          'Nested throwing function',
        );
        expect(f.observe()).toEqual(kept);
        state = await replyRecoveredReportCall(page, state, f.base, 'Continued nested call');
        expect(state.status, state.error).toBe('completed');
        expect(state.result!.RETURN_CODE).toBe('00');
        // XF000:286–302,349–357,579–627; XF290:359–369. An instance
        // leaf call adopts its parameter-copy Map; Session retains the report Map.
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
        expect(
          await reportOutputText(
            page,
            f.base,
            state,
            (state.result!.FAILED_REPORT as { OUTPUT_ID: unknown }).OUTPUT_ID,
          ),
        ).toContain('RV01 report bytes');
        expect(reportDiagnostics(state)).toContain('nested valid function failure');
        expect(state.commits).toBe(checkpoint === 'parent' ? 3 : checkpoint === 'leaf' ? 2 : 1);
        const after = f.observe();
        expect(after.tables[0]).toEqual(f.before.tables[0]);
        expect(after.tables.slice(2)).toEqual(f.before.tables.slice(2));
        expect(after.tables[1]!.map((row) => row.CODE)).toEqual(['AFTER', ...committedCodes]);
        expect(after.history.slice(0, kept.history.length)).toEqual(kept.history);
        expect(after.versions.slice(0, kept.versions.length)).toEqual(kept.versions);
        expect(after.history.length).toBe(kept.history.length + 1);
        expect(after.versions.length).toBe(kept.versions.length + 1);
        expect(
          (await (await page.request.get(f.base + '/execute')).json()).session.attributes,
        ).toEqual({
          ...(checkpoint === 'none' ? {} : { checkpoint }),
          parentPending: 'discard',
          childPending: 'discard',
          leafPending: 'discard',
          afterFailure: 'kept',
        });
        expect(state.outputs).toHaveLength(checkpoint === 'leaf' ? 3 : 2);
        for (const output of state.outputs!) {
          const pdf = await page.request.get(
            f.base + '/execute/runs/' + state.id + '/outputs/' + output.id,
          );
          expect(pdf.ok()).toBe(true);
          expect((await inspectPdf(await pdf.body())).text).toContain('RV01 report bytes');
        }
        await reloadSettled(page);
        expect(f.observe()).toEqual(after);
      });

for (const invocation of ['instance', 'session'] as const)
  for (const outcome of ['priorFailure', 'priorTerminal', 'parentError', 'invalidMap'] as const)
    test(`RV01 nested call ${invocation}/${outcome} distinguishes returned99 from terminal failure and retains checkpoints`, async ({
      page,
    }) => {
      const f = await installRecoveredReportCall(
        page.request,
        invocation,
        invocation,
        'parent',
        outcome,
      );
      const kept = f.observe(),
        sessionKept = (await (await page.request.get(f.base + '/execute')).json()).session
          .attributes;
      expect(kept.tables[1]).toMatchObject([{ CODE: 'CHECKPOINT' }]);
      // Session.java:3297–3328,4289–4298: the receipt-backed observer sees
      // the checkpoint prefix, not any attribute written by the later rules.
      expect(sessionKept).toEqual({ checkpoint: 'parent' });
      await page.goto('/#/projects/' + f.project.id + '/run');
      let state = f.state;
      if (outcome !== 'priorTerminal') {
        state = await replyRecoveredReportCall(page, state, f.base, 'Nested throwing function');
        state = await replyRecoveredReportCall(page, state, f.base, 'Continued nested call');
      }
      if (outcome === 'priorFailure') {
        // A valid XF000 failure is caught before return99, not an escaping failure.
        expect(state.status, state.error).toBe('completed');
        expect(state.result!.RETURN_CODE).toBe('00');
        expect(state.result).not.toHaveProperty('PRIOR_FAILURE_CAUGHT');
        expect(reportDiagnostics(state)).toContain('prior unrecovered function failure');
        expect(state.commits).toBe(3);
        expect(state.outputs).toHaveLength(2);
        const after = f.observe();
        expect(after.tables[0]).toEqual(kept.tables[0]);
        expect(after.tables.slice(2)).toEqual(kept.tables.slice(2));
        expect(after.tables[1]!.map((row) => row.CODE)).toEqual(['AFTER', 'CHECKPOINT']);
        expect(after.history.slice(0, kept.history.length)).toEqual(kept.history);
        expect(after.versions.slice(0, kept.versions.length)).toEqual(kept.versions);
        expect(after.history.length).toBe(kept.history.length + 1);
        expect(after.versions.length).toBe(kept.versions.length + 1);
        expect(
          (await (await page.request.get(f.base + '/execute')).json()).session.attributes,
        ).toEqual({
          ...sessionKept,
          parentPending: 'discard',
          childPending: 'discard',
          leafPending: 'discard',
          afterFailure: 'kept',
        });
        for (const [index, { id }] of state.outputs!.entries()) {
          const link = page.getByRole('link', {
            name: `PDFをダウンロード (${index + 1})`,
            exact: true,
          });
          await expect(link).toBeVisible();
          await expect(link).toHaveAttribute(
            'href',
            `${f.base}/execute/runs/${state.id}/outputs/${id}`,
          );
          expect(await reportOutputText(page, f.base, state, id)).toContain('RV01 report bytes');
        }
        await reloadSettled(page);
        expect(f.observe()).toEqual(after);
        return;
      }
      if (outcome === 'parentError') {
        expect(state.status).toBe('completed');
        expect(state.result!.RETURN_CODE).toBe('99');
        expect(reportDiagnostics(state)).toContain('parent unrecovered failure');
      } else {
        expect(state.status).toBe('failed');
        expect(state.error).toMatch(
          outcome === 'priorTerminal' ? /RETURN_CODE|returnMap/ : /returnMap must be a Map/,
        );
      }
      expect(state.commits).toBe(1);
      if (outcome === 'parentError') {
        expect(state.outputs).toHaveLength(2);
        for (const [index, { id }] of state.outputs!.entries()) {
          const link = page.getByRole('link', {
            name: `PDFをダウンロード (${index + 1})`,
            exact: true,
          });
          await expect(link).toBeVisible();
          await expect(link).toHaveAttribute(
            'href',
            `${f.base}/execute/runs/${state.id}/outputs/${id}`,
          );
          expect(await reportOutputText(page, f.base, state, id)).toContain('RV01 report bytes');
        }
      } else expect(state.outputs ?? []).toEqual([]);
      expect(f.observe()).toEqual(kept);
      expect(
        (await (await page.request.get(f.base + '/execute')).json()).session.attributes,
      ).toEqual(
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
      await reloadSettled(page);
      expect(f.observe()).toEqual(kept);
    });

async function installDelete(
  request: APIRequestContext,
  invocation: 'instance' | 'session',
  outcome: string,
) {
  const m = deleteArgumentsFixture(invocation, outcome);
  const { project } = await (
    await request.post('/api/projects', { data: { name: 'Delete arguments' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await request.put(base + '/application', { data: { revision: 0, definition: m.definition } })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await request.post(base + '/application/apply', {
        data: { revision: 1, documentId: m.document.id },
      })
    ).ok(),
  ).toBe(true);
  for (const key of [m.key, m.otherKey])
    expect(
      (
        await request.post(base + '/execute/HeaderEdit/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values: { ...key, TITLE: 'parent', FLOAT_CODE: '99' } },
        })
      ).ok(),
    ).toBe(true);
  const baselineResponse = await request.get(base + '/execute/HeaderEdit/records');
  expect(baselineResponse.ok()).toBe(true);
  const before = await baselineResponse.json();
  expect(before.records).toHaveLength(2);
  const state = await (
    await request.post(base + '/execute/' + m.root.id + '/start', {
      data: {
        requestId: crypto.randomUUID(),
        definitionRevision: 1,
        parameters: { ...m.key, ...deleteArgumentParameters },
      },
    })
  ).json();
  expect(state.status, state.error).toBe('waiting');
  return { ...m, base, project, state, before };
}

for (const invocation of ['instance', 'session'] as const)
  for (const outcome of [
    'zero',
    'string99',
    'float99',
    'missing',
    'null',
    'object',
    'invalidMap99',
    'lateMissing',
    'lateNull',
    'lateKeys',
    'late99',
    'lateFloat99',
    'snapshotFloat99',
    'snapshotCodeAccessor',
    'snapshotReplacementFloat99',
    'snapshot99',
    'lateLong99',
    'snapshotLong99',
    'snapshotNull',
    'snapshotInvalidMap99',
    'snapshotEpoch',
    'snapshotValueOnly',
  ])
    test(`header DELETE ${invocation}/${outcome} retains live Maps through BD/child/AD browser reloads and replay`, async ({
      page,
    }) => {
      const f = await installDelete(page.request, invocation, outcome);
      const rowsUrl = f.base + '/execute/HeaderEdit/records';
      const before = f.before;
      const sessionBefore = (await (await page.request.get(f.base + '/execute')).json()).session
        .attributes;
      const snapshot = f.state.pending.dialog.snapshot;
      const sent = {
        stepId: f.state.pending.stepId,
        cancel: false,
        values: {},
        action: 'delete',
        aggregate: {
          key: snapshot.header.key,
          revision: snapshot.revision,
          definitionRevision: 1,
          header: {},
          rows: [],
        },
      };
      let state = await (
        await page.request.post(f.base + '/execute/runs/' + f.state.id + '/reply', { data: sent })
      ).json();
      expect(state.pending.dialog.title).toBe('見出し削除の確認');
      state = await (
        await page.request.post(f.base + '/execute/runs/' + state.id + '/reply', {
          data: { stepId: state.pending.stepId, cancel: false, values: {}, choice: 0 },
        })
      ).json();
      await page.goto('/#/projects/' + f.project.id + '/run');
      for (const title of ['BD Map wait', 'Child Map wait', 'AD Map wait']) {
        expect(state.pending.dialog.title, state.error).toBe(title);
        await reloadSettled(page);
        const dialog = page.getByRole('dialog', { name: title, exact: true });
        await expect(dialog).toBeVisible();
        // The execution owns this connection while a guest rule/child is waiting.
        // Independent durable reads during these waits are checked in the storage suite.
        expect((await page.request.get(rowsUrl)).status()).toBe(409);
        const responsePromise = page.waitForResponse((r) => r.url().endsWith('/reply'));
        await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
        const response = await responsePromise;
        state = await response.json();
        expect(
          await (
            await page.request.post(f.base + '/execute/runs/' + state.id + '/reply', {
              data: response.request().postDataJSON(),
            })
          ).json(),
        ).toEqual(state);
      }
      const after = await readRecords(page, rowsUrl, { settle: true });
      const accessorRefusal = outcome.startsWith('late') || outcome.startsWith('snapshot');
      if (['zero', 'string99', 'float99'].includes(outcome)) {
        expect(state.status, state.error).toBe('completed');
        const result = invocation === 'instance' ? state.result : state.result.CHILD_RESULT;
        expect(result).toMatchObject({
          RETURN_CODE: outcome === 'string99' ? '99' : '30',
          RETURN_MESSAGE: '',
          OBJECT: { value: 3 },
          ZERO: 0,
          EMPTY: '',
          NULL_VALUE: null,
          AD_EMPTY: '',
          AD_NULL: null,
        });
        expect(result).not.toHaveProperty('REMOVE_RETURN');
        expect(result).not.toHaveProperty('BD_ZERO');
        expect(state.result.PARENT_OK).toBe(true);
        if (invocation === 'session')
          expect(state.result).toMatchObject({
            RETURN_CODE: '00',
            REMOVE_RETURN: 0,
            REMOVE_ME: '',
          });
        expect(state.commits).toBe(1);
        expect(after.records).toHaveLength(1);
        expect(after.records[0]).toEqual(
          before.records.find((row: { key: Record<string, string> }) =>
            Object.entries(f.otherKey).every(([key, value]) => row.key[key] === value),
          ),
        );
      } else {
        expect(state.status, state.error).toBe('failed');
        expect(state.error).toContain(
          accessorRefusal
            ? 'Call wire: property value'
            : outcome === 'invalidMap99'
              ? 'returnMap must be a Map'
              : 'RETURN_CODE',
        );
        expect(state.commits).toBe(0);
        expect(after.records).toEqual(before.records);
      }
      expect(
        (await (await page.request.get(f.base + '/execute')).json()).session.attributes,
      ).toEqual(
        outcome === 'invalidMap99'
          ? { ...sessionBefore, DELETE_PENDING: 'discard' }
          : accessorRefusal
            ? { ...sessionBefore, DELETE_PENDING: 'pending' }
            : sessionBefore,
      );
      await reloadSettled(page);
      expect((await readRecords(page, rowsUrl, { settle: true })).records).toEqual(after.records);
    });

for (const invocation of ['instance', 'session'] as const)
  for (const mode of ['fresh', 'existing', 'parameters'] as const)
    test(`RV-11 record ${invocation}/${mode} returns the same mutable Map and preserves Session non-adoption`, async ({
      page,
    }) => {
      const f = returnMapIdentityFixture('XF200', invocation, mode);
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: 'Return Map identity' } })
      ).json();
      const base = '/api/projects/' + project.id;
      expect(
        (
          await page.request.put(base + '/application', {
            data: { revision: 0, definition: f.definition },
          })
        ).ok(),
      ).toBe(true);
      expect(
        (
          await page.request.post(base + '/application/apply', {
            data: { revision: 1, documentId: f.document.id },
          })
        ).ok(),
      ).toBe(true);
      expect(
        (
          await page.request.post(base + '/execute/' + f.headerEdit.id + '/records', {
            headers: recordSeedHeaders(),
            data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'parent' } },
          })
        ).ok(),
      ).toBe(true);
      const started = await (
        await page.request.post(base + '/execute/' + f.root.id + '/start', {
          data: {
            requestId: crypto.randomUUID(),
            definitionRevision: 1,
            parameters: { TENANT: 2026, CODE: 'A' },
          },
        })
      ).json();
      expect(started.status, started.error).toBe('waiting');
      await page.goto('/#/projects/' + project.id + '/run');
      await reloadSettled(page);
      await expect(page.getByRole('dialog', { name: f.target.name, exact: true })).toBeVisible();
      const replyUrl = base + '/execute/runs/' + started.id + '/reply';
      const reply = { stepId: started.pending.stepId, cancel: true, values: {} };
      const state = await (await page.request.post(replyUrl, { data: reply })).json();
      expect(state.status, state.error).toBe('completed');
      expect(await (await page.request.post(replyUrl, { data: reply })).json()).toEqual(state);
      const result = invocation === 'instance' ? state.result : state.result.CHILD_RESULT;
      expect(result).toMatchObject({
        RETURN_MESSAGE: 'identity checked',
        IDENTITY_OK: true,
        ROUND_TRIP: true,
        ZERO: 0,
        EMPTY: '',
        NULL_VALUE: null,
      });
      expect(state.result.PARENT_OK).toBe(true);
      if (invocation === 'session') expect(state.result.RETURN_CODE).toBe('00');
      expect(JSON.stringify(state.result)).not.toMatch(/\$ref|MapId|nodes/);
      await reloadSettled(page);
      expect(await (await page.request.get(base + '/execute/runs/' + state.id)).json()).toEqual(
        state,
      );
    });

for (const invocation of ['instance', 'session'] as const)
  for (const scope of ['root', 'nested', 'returned'] as const)
    for (const mutation of ['add-remove', 'values'] as const)
      test(`RV-12 ${invocation}/${scope}/${mutation} preserves Map epochs and value-only iterators through nested waits, reloads and replay`, async ({
        page,
      }) => {
        const f = mapIterationEpochFixture(invocation, scope, mutation, true);
        const { project } = await (
          await page.request.post('/api/projects', { data: { name: 'Map iterator epochs' } })
        ).json();
        const base = '/api/projects/' + project.id;
        expect(
          (
            await page.request.put(base + '/application', {
              data: { revision: 0, definition: f.definition },
            })
          ).ok(),
        ).toBe(true);
        expect(
          (
            await page.request.post(base + '/application/apply', {
              data: { revision: 1, documentId: f.document.id },
            })
          ).ok(),
        ).toBe(true);
        let state = await (
          await page.request.post(base + '/execute/' + f.root.id + '/start', {
            data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
          })
        ).json();
        await page.goto('/#/projects/' + project.id + '/run');
        for (let round = 0; round < 2; round++) {
          expect(state.status, state.error).toBe('waiting');
          expect(state.pending.dialog.title).toBe('Iterator epoch wait');
          await reloadSettled(page);
          const dialog = page.getByRole('dialog', { name: 'Iterator epoch wait', exact: true });
          await expect(dialog).toBeVisible();
          expect(await (await page.request.get(base + '/execute/runs/' + state.id)).json()).toEqual(
            state,
          );
          const responsePromise = page.waitForResponse((response) =>
            response.url().endsWith('/reply'),
          );
          await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
          const response = await responsePromise;
          state = await response.json();
          expect(
            await (
              await page.request.post(base + '/execute/runs/' + state.id + '/reply', {
                data: response.request().postDataJSON(),
              })
            ).json(),
          ).toEqual(state);
        }
        expect(state.status, state.error).toBe('completed');
        const result = invocation === 'instance' ? state.result : state.result.CHILD_RESULT;
        expect(result).toMatchObject({
          RETURN_CODE: '00',
          KEEP: 2,
          ROUND_TRIP: 2,
          ITERATORS_OK: true,
        });
        expect(state.result.PARENT_OK).toBe(true);
        expect(state.commits).toBe(0);
        expect(JSON.stringify(state.result)).not.toMatch(/\$ref|MapId|mapEpoch|nodes/);
        await reloadSettled(page);
        expect(await (await page.request.get(base + '/execute/runs/' + state.id)).json()).toEqual(
          state,
        );
      });

async function installRetained(
  request: APIRequestContext,
  prefix: string,
  configure?: (m: ReturnType<typeof retainedArgumentsFixture>) => void,
) {
  const m = retainedArgumentsFixture(prefix);
  configure?.(m);
  const { project } = await (
    await request.post('/api/projects', { data: { name: prefix } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await request.put(base + '/application', { data: { revision: 0, definition: m.definition } })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await request.post(base + '/application/apply', {
        data: { revision: 1, documentId: m.document.id },
      })
    ).ok(),
  ).toBe(true);
  const seeded = await (
    await request.post(base + '/execute/' + m.seed.id + '/start', {
      data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
    })
  ).json();
  expect(seeded.status, seeded.error).toBe('completed');
  expect(
    (
      await request.post(base + '/execute/' + m.headerEdit.id + '/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'parent' } },
      })
    ).ok(),
  ).toBe(true);
  return { ...m, base, project };
}

async function install(
  request: APIRequestContext,
  prefix: string,
  configure?: (m: ReturnType<typeof argumentContractsFixture>) => void,
) {
  const m = argumentContractsFixture(prefix);
  configure?.(m);
  const { project } = await (
    await request.post('/api/projects', { data: { name: prefix } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await request.put(base + '/application', { data: { revision: 0, definition: m.definition } })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await request.post(base + '/application/apply', {
        data: { revision: 1, documentId: m.document.id },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await request.post(base + '/execute/' + m.edit.id + '/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'parent' } },
      })
    ).ok(),
  ).toBe(true);
  return { ...m, base, project };
}

test('XF100 recoverable INITIAL_MESSAGE refusal allows browser re-search and close', async ({
  page,
}) => {
  const f = await install(page.request, 'RecoverableSelection', (m) => {
    m.list.attributes.InitialListing = 'F';
    m.list.filters = [
      { source: m.table.id + '.TITLE', caption: 'Title', visible: true, options: 'SCAN' },
    ];
    m.list.scripts = [
      {
        ...headerRule(
          `
      const p=instance.parmMap,r=instance.returnMap;
      if(!instance.getVariant('SEARCHED')) {
        instance.setVariant('SEARCHED',true);p.remove('REMOVE_ME');r.put('BUSINESS','kept');
      } else {p.remove('INITIAL_MESSAGE');r.put('RECOVERED',true);}
    `,
          'BR',
        ),
        phase: 'BR()',
      },
    ];
    m.root.scripts = [
      headerRule(
        `
      const p=instance.parmMap;p.put('INITIAL_MESSAGE',null);p.put('REMOVE_ME','present');
      instance.callFunction('${m.list.id}');
      if(p.containsKey('REMOVE_ME') || p.containsKey('INITIAL_MESSAGE')) throw Error('Lost captured argument changes');
      instance.returnMap.put('RETURN_MESSAGE','selection recovered');
    `,
        'execute',
      ),
    ];
  });
  await page.goto('/#/projects/' + f.project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const picker = page.getByRole('dialog', { name: f.list.name });
  await picker.getByRole('button', { name: '検索', exact: true }).click();
  await expect(
    picker.getByText('INITIAL_MESSAGE must be a non-null string for XF100.'),
  ).toBeVisible();
  await picker.getByRole('button', { name: '検索', exact: true }).click();
  await expect(picker.getByRole('row').filter({ hasText: 'parent' })).toBeVisible();
  await picker.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('selection recovered');
});

for (const api of ['instance', 'session'] as const)
  test(`RV-08 XF200 displays diagnostic INITIAL_MESSAGE via ${api}`, async ({ page }) => {
    const f = await install(page.request, 'DiagnosticMessage', (m) => {
      m.table.fields.push({ ...newField('AMOUNT', 'Amount'), type: 'DECIMAL', size: 12, scale: 2 });
      m.root.scripts = [
        headerRule(
          `
        const p=instance.parmMap;
        p.put('TENANT','2026');p.put('CODE','A');p.put('INSTANCE_MODE','INQ');
        const ev=instance.createTableEvaluator('${m.table.id}');ev.addKeyValue('AMOUNT >','0.1');
        const sql=ev.getSQLToSelect();p.put('INITIAL_MESSAGE',sql);p.put('KEEP_SQL',sql);
        ${api === 'instance' ? `instance.callFunction('${m.edit.id}');const result=instance.returnMap;` : `const result=session.executeFunction('${m.edit.id}',p);`}
        if(p.containsKey('INITIAL_MESSAGE') || result.get('INITIAL_MESSAGE')!==String(sql)) throw Error('Wrong message ownership');
        if(p.get('KEEP_SQL')!==sql) throw Error('Lost replay');
        instance.createTableOperator(p.get('KEEP_SQL')).execute();
        instance.returnMap.put('RETURN_MESSAGE','diagnostic displayed');
      `,
          'execute',
        ),
      ];
    });
    await page.goto('/#/projects/' + f.project.id + '/run');
    const start = page.waitForResponse((r) => r.url().endsWith('/start') && r.ok());
    await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
    const state = await (await start).json();
    const record = page.getByRole('dialog', { name: f.edit.name, exact: true });
    await expect(record.getByText(/xtea_number_key/)).toBeVisible();
    const response = await page.request.post(f.base + '/execute/runs/' + state.id + '/reply', {
      data: { stepId: state.pending.stepId, cancel: true, values: {} },
    });
    const done = await response.json();
    expect(done.status, done.error).toBe('completed');
    expect(done.result.RETURN_MESSAGE).toBe('diagnostic displayed');
  });

test('live Map state survives header ADD, reload and reply replay without changing parent data', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const f = await install(page.request, 'ArgumentBrowser');
  await page.goto('/#/projects/' + f.project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const header = page.getByRole('dialog', { name: f.header.name, exact: true });
  await expect(header.getByText('Argument contract message', { exact: true })).toBeVisible();
  await reloadSettled(page);
  await expect(header.getByText('Argument contract message', { exact: true })).toBeVisible();
  await header.getByRole('button', { name: '子の追加処理', exact: true }).click();
  await expect(header.getByText('child message', { exact: true })).toBeVisible();
  const active = await (await page.request.get(f.base + '/execute')).json();
  const run = active.execution;
  expect(run.status).toBe('waiting');
  await reloadSettled(page);
  await expect(header.getByText('child message', { exact: true })).toBeVisible();
  const response = page.waitForResponse(
    (r) => r.url().endsWith('/reply') && r.request().postDataJSON().cancel,
  );
  await header.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  const reply = await response;
  const state = await reply.json();
  expect(state.status, state.error).toBe('completed');
  expect(state.result).toMatchObject({
    PARENT_STATE: 'retained',
    ZERO: 0,
    EMPTY: '',
    NULL_VALUE: null,
    OBJECT: { value: 2 },
    RETURN_MESSAGE: 'argument contracts completed',
    INITIAL_MESSAGE: 'Argument contract message',
  });
  expect(state.commits).toBe(1);
  const replay = await page.request.post(f.base + '/execute/runs/' + run.id + '/reply', {
    data: reply.request().postDataJSON(),
  });
  expect(await replay.json()).toEqual(state);
  const rows = await readRecords(page, f.base + '/execute/' + f.list.id + '/records', {
    settle: true,
  });
  expect(rows.records).toHaveLength(1);
  expect(rows.records[0].values[f.table.id + '.TITLE']).toBe('parent');
  expect(errors).toEqual([]);
});

test('XF100 consumes a nonempty-list message from both maps; XF200 retains its return copy', async ({
  page,
}) => {
  const f = await install(page.request, 'ArgumentTypes');
  const parms = {
    TENANT: 2026,
    CODE: 'A',
    INITIAL_MESSAGE: 'typed argument message',
    INSTANCE_MODE: 'INQ',
    ZERO: 0,
    EMPTY: '',
    NULL_VALUE: null,
    DISABLED_BUTTON_LIST: '8',
  };
  for (const fn of [f.list, f.edit]) {
    const started = await page.request.post(f.base + '/execute/' + fn.id + '/start', {
      data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: parms },
    });
    let state = await started.json();
    expect(state.status, state.error).toBe('waiting');
    if (fn.type === 'XF100') {
      const query = await page.request.post(f.base + '/execute/runs/' + state.id + '/query', {
        data: { stepId: state.pending.stepId, query: {} },
      });
      expect(query.ok(), await query.text()).toBe(true);
      state = await (await page.request.get(f.base + '/execute/runs/' + state.id)).json();
    }
    expect(state.pending.dialog.message).toBe('typed argument message');
    await page.goto('/#/projects/' + f.project.id + '/run');
    await reloadSettled(page);
    const dialog = page.getByRole('dialog', { name: fn.name, exact: true });
    await expect(dialog).toBeVisible();
    const finished = await page.request.post(f.base + '/execute/runs/' + state.id + '/reply', {
      data: { stepId: state.pending.stepId, cancel: true, values: {} },
    });
    const result = await finished.json();
    expect(result.status, result.error).toBe('completed');
    expect(result.result).toMatchObject({
      ZERO: 0,
      EMPTY: '',
      NULL_VALUE: null,
      DISABLED_BUTTON_LIST: '8',
    });
    expect(Object.hasOwn(result.result, 'INITIAL_MESSAGE')).toBe(fn.type === 'XF200');
  }
});

for (const forced of [false, true])
  test(
    'XF200 CALL copies arguments, preserves explicit empty message, rereads child writes and rolls them back on close' +
      (forced ? ' (forced DELETE)' : ''),
    async ({ page }) => {
      const f = await install(page.request, 'ArgumentCall', (m) => {
        m.edit.buttons = [
          {
            caption: 'Call mapped child',
            action: `CALL(${m.child.id},INSTANCE_MODE:EDIT)`,
            number: '4',
            position: 1,
          },
        ];
        m.child.scripts[0]!.text = `
      if(instance.parmMap.get('INSTANCE_MODE')!=='EDIT') throw Error('mode cleanup order');
      instance.parmMap.remove('PARENT_ONLY');
      var op=instance.createTableOperator('Update','${m.table.id}');op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.setValueOf('TITLE','child pending update');op.execute();
      instance.returnMap.put('RETURN_CODE','20');instance.returnMap.put('RETURN_MESSAGE','');instance.returnMap.put('LEAK','not copied');
    `;
      });
      const started = await page.request.post(f.base + '/execute/' + f.edit.id + '/start', {
        data: {
          requestId: crypto.randomUUID(),
          definitionRevision: 1,
          parameters: {
            TENANT: 2026,
            CODE: 'A',
            INSTANCE_MODE: 'INQ',
            INITIAL_MESSAGE: 'record initial',
            PARENT_ONLY: 0,
          },
        },
      });
      const initial = await started.json();
      expect(initial.status, initial.error).toBe('waiting');
      await page.goto('/#/projects/' + f.project.id + '/run');
      const record = page.getByRole('dialog', { name: f.edit.name, exact: true });
      await expect(record.getByText('record initial', { exact: true })).toBeVisible();
      const called = page.waitForResponse(
        (r) => r.url().endsWith('/reply') && r.request().postDataJSON().action === 'call',
      );
      await record.getByRole('button', { name: 'Call mapped child', exact: true }).click();
      const response = await called;
      const child = await response.json();
      expect(child.status, child.error).toBe('waiting');
      expect(child.pending.dialog.message).toBe('');
      await expect(record.getByLabel('プロジェクト名', { exact: true })).toHaveValue(
        'child pending update',
      );
      await reloadSettled(page);
      await expect(record.getByLabel('プロジェクト名', { exact: true })).toHaveValue(
        'child pending update',
      );
      const run = f.base + '/execute/runs/' + initial.id;
      const finished = forced
        ? await page.request.delete(run, { data: {} })
        : await page.request.post(run + '/reply', {
            data: { stepId: child.pending.stepId, cancel: true, values: {} },
          });
      expect(finished.ok(), await finished.text()).toBe(true);
      const state = await finished.json();
      expect(state.status, state.error).toBe(forced ? 'cancelled' : 'completed');
      if (!forced)
        expect(state.result).toEqual({
          TENANT: 2026,
          CODE: 'A',
          INSTANCE_MODE: 'INQ',
          INITIAL_MESSAGE: 'record initial',
          PARENT_ONLY: 0,
          RETURN_CODE: '20',
        });
      expect(state.commits).toBe(0);
      const rows = await readRecords(page, f.base + '/execute/' + f.list.id + '/records', {
        settle: true,
      });
      expect(rows.records[0].values[f.table.id + '.TITLE']).toBe('parent');
    },
  );

for (const type of ['XF100', 'XF300'] as const)
  test(`RV-01 ${type} malformed close rolls back parent/read writes after reload and reply replay`, async ({
    page,
  }) => {
    const f = await install(page.request, 'BadClose' + type, (m) => {
      const screen = type === 'XF100' ? m.list : m.header;
      const write = (title: string) =>
        `var op=instance.createTableOperator('Update','${m.table.id}');op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.setValueOf('TITLE','${title}');op.execute();`;
      m.root.scripts = [
        headerRule(
          `session.setAttribute('parent-pending','discard');${write('pending parent')}instance.parmMap.put('TENANT',2026);instance.parmMap.put('CODE','A');instance.callFunction('${screen.id}');`,
          'execute',
        ),
      ];
      screen.scripts = [
        headerRule(
          `session.setAttribute('read-pending','discard');${write('pending read')}instance.returnMap.put('RETURN_CODE',null);`,
          type === 'XF100' ? 'BR' : 'AR',
        ),
      ];
    });
    // Use an unaffected list for the durable row/version observation, not the malformed
    // read-rule screen (which would itself execute another write on a normal records GET).
    // The same table's XF200 list API is a rule-free reader.
    const durableUrl = f.base + '/execute/' + f.edit.id + '/records';
    const before = await readRecords(page, durableUrl);
    expect(before.records).toHaveLength(1);
    const beforeSession = (await (await page.request.get(f.base + '/execute')).json()).session
      .attributes;
    await page.goto('/#/projects/' + f.project.id + '/run');
    await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
    const screen = page.getByRole('dialog', {
      name: (type === 'XF100' ? f.list : f.header).name,
      exact: true,
    });
    await expect(screen).toBeVisible();
    if (type === 'XF100') {
      const active = await (await page.request.get(f.base + '/execute')).json();
      await page.request.post(f.base + '/execute/runs/' + active.execution.id + '/query', {
        data: { stepId: active.execution.pending.stepId, query: {} },
      });
    }
    await reloadSettled(page);
    await expect(screen).toBeVisible();
    const closing = page.waitForResponse(
      (r) => r.url().endsWith('/reply') && r.request().postDataJSON().cancel,
    );
    await screen.getByRole('button', { name: '閉じて戻る', exact: true }).click();
    const response = await closing;
    const state = await response.json();
    expect(state.status).toBe('failed');
    expect(state.error).toContain('RETURN_CODE');
    expect(state.commits).toBe(0);
    await expect(page.getByText(state.error, { exact: true })).toBeVisible();
    const replay = await page.request.post(f.base + '/execute/runs/' + state.id + '/reply', {
      data: response.request().postDataJSON(),
    });
    expect(await replay.json()).toEqual(state);
    const after = await readRecords(page, durableUrl, { settle: true });
    expect(after.records).toEqual(before.records);
    expect((await (await page.request.get(f.base + '/execute')).json()).session.attributes).toEqual(
      { ...beforeSession, 'parent-pending': 'discard', 'read-pending': 'discard' },
    );
  });

for (const type of ['XF110', 'XF310'] as const)
  test(`${type} retained nested Map return survives reload/close/replay with numeric zero and parent state`, async ({
    page,
  }) => {
    const f = await installRetained(page.request, 'ArgumentRetained' + type);
    const fn = type === 'XF110' ? f.batch : f.aggregate;
    const root = type === 'XF110' ? f.root : f.aggregateRoot;
    const rowsUrl = f.base + '/execute/' + f.headerEdit.id + '/records';
    const before = await readRecords(page, rowsUrl);
    let state = await (
      await page.request.post(f.base + '/execute/' + root.id + '/start', {
        data: {
          requestId: crypto.randomUUID(),
          definitionRevision: 1,
          parameters: {
            TENANT: 2026,
            CODE: 'A',
            INITIAL_MESSAGE: 'start message',
            OBJECT: { value: 1 },
            REMOVE_ME: 'delete',
            ZERO: 0,
            EMPTY: '',
            NULL_VALUE: null,
            INSTANCE_MODE: 'not-a-panel-mode',
            DISABLED_BUTTON_LIST: null,
          },
        },
      })
    ).json();
    expect(state.status, state.error).toBe('waiting');
    if (type === 'XF110')
      state = await (
        await page.request.post(f.base + '/execute/runs/' + state.id + '/reply', {
          data: {
            stepId: state.pending.stepId,
            cancel: false,
            values: {},
            action: 'batchQuery',
            query: {
              search: '',
              offset: 0,
              direction: 'asc',
              filters: '{}',
              refresh: crypto.randomUUID(),
            },
          },
        })
      ).json();
    expect(state.status, state.error).toBe('waiting');
    await page.goto('/#/projects/' + f.project.id + '/run');
    const screen = page.getByRole('dialog', { name: fn.name, exact: true });
    await expect(screen).toBeVisible();
    if (type === 'XF310')
      await expect(screen.getByText('read supplied message', { exact: true })).toBeVisible();
    await reloadSettled(page);
    await expect(screen).toBeVisible();
    const closing = page.waitForResponse(
      (r) => r.url().endsWith('/reply') && r.request().postDataJSON().cancel,
    );
    await screen.getByRole('button', { name: '閉じる', exact: true }).click();
    const response = await closing;
    const done = await response.json();
    expect(done.status, done.error).toBe('completed');
    expect(done.result).toEqual({
      RETURN_CODE: 0,
      RETURN_MESSAGE: '',
      ZERO: 0,
      EMPTY: '',
      NULL_VALUE: null,
      PARENT_STATE: 'retained',
      ARG_HAS_MESSAGE: type === 'XF110',
      ARG_MESSAGE: type === 'XF110' ? 'read supplied message' : null,
    });
    expect(done.commits).toBe(0);
    expect(
      await (
        await page.request.post(f.base + '/execute/runs/' + done.id + '/reply', {
          data: response.request().postDataJSON(),
        })
      ).json(),
    ).toEqual(done);
    expect((await readRecords(page, rowsUrl, { settle: true })).records).toEqual(before.records);
  });

test('RV17 ordinary-script synchronous XF100 query releases the wait on VM exhaustion', async ({
  page,
}) => {
  const f = await install(page.request, 'QueryHeapLimit', (m) => {
    // XF100.java:433–469 still lists when there is no editable filter.
    // Supply one so exhaustion happens in the explicit /query, not at launch.
    m.list.attributes.InitialListing = 'F';
    m.list.filters = [
      { source: m.list.table + '.TITLE', caption: 'Title', visible: true, options: 'SCAN' },
    ];
    m.root.scripts = [headerRule(`instance.callFunction('${m.list.id}');`, 'execute')];
    m.list.scripts = [
      headerRule(
        `
      var op=instance.createTableOperator('Update','${m.edit.table}');
      op.addKeyValue('CODE','A');op.setValueOf('TITLE','query tail');op.execute();
      ${exhaustQuickJSHeap}
    `,
        'AR',
      ),
    ];
    m.list.scripts[0]!.phase = 'AR()';
  });
  const snapshot = () => businessSnapshot(f.project.id, f.document.id, [f.edit.table]);
  const before = snapshot();
  const started = await page.request.post(f.base + '/execute/' + f.root.id + '/start', {
    data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
  });
  expect(started.ok()).toBe(true);
  const waiting = await started.json();
  expect(waiting).toMatchObject({ status: 'waiting', pending: { dialog: { kind: 'selection' } } });
  const run = f.base + '/execute/runs/' + waiting.id;
  const query = await page.request.post(run + '/query', {
    data: { stepId: waiting.pending.stepId, query: {} },
  });
  expect(query.ok()).toBe(false);
  await expect.poll(async () => (await (await page.request.get(run)).json()).status).toBe('failed');
  const done = await (await page.request.get(run)).json();
  expect(done).toMatchObject({ commits: 0, error: expect.stringMatching(/out of memory/i) });
  expect(done).not.toHaveProperty('pending');
  expect(snapshot()).toEqual(before);
});

test('RV17 ordinary-script XF310 CALL_TO_ADD does not reopen editing after terminal child failure', async ({
  page,
}) => {
  const f = await installRetained(page.request, 'AdditionTerminal', (m) => {
    m.aggregate.scripts = [];
    const detail = m.aggregate.details[0]!.table;
    m.aggregate.buttons.push({
      caption: 'Terminal child',
      action: `CALL_TO_ADD(${m.child.id}) GET_FROM(SEQ) GET_TO(${detail}.SEQ)`,
    });
    m.child.scripts[0]!.text = `
      var op=instance.createTableOperator('Update','${m.aggregate.table}');
      op.addKeyValue('CODE','A');op.setValueOf('TITLE','child tail');op.execute();
      instance.returnMap.put('INVALID',Object.assign([1],{label:'refuse'}));
    `;
  });
  const snapshot = () =>
    businessSnapshot(f.project.id, f.document.id, [
      f.aggregate.table,
      f.aggregate.details[0]!.table,
    ]);
  const before = snapshot();
  const started = await page.request.post(f.base + '/execute/' + f.aggregate.id + '/start', {
    data: {
      requestId: crypto.randomUUID(),
      definitionRevision: 1,
      parameters: { TENANT: 2026, CODE: 'A' },
    },
  });
  const waiting = await started.json();
  expect(waiting).toMatchObject({ status: 'waiting', pending: { dialog: { kind: 'aggregate' } } });
  const run = f.base + '/execute/runs/' + waiting.id;
  const sent = {
    stepId: waiting.pending.stepId,
    cancel: false,
    values: {},
    action: 'aggregateAddition',
    aggregateAddition: {
      action: 'call',
      key: waiting.pending.dialog.snapshot.header.key,
      revision: waiting.pending.dialog.snapshot.revision,
      button: 2,
      draft: { header: { TITLE: 'parent draft' }, rows: [] },
    },
  };
  const reply = await page.request.post(run + '/reply', { data: sent });
  expect(reply.ok(), await reply.text()).toBe(true);
  const done = await reply.json();
  expect(done).toMatchObject({
    status: 'failed',
    commits: 0,
    error: expect.stringMatching(/named array member.*D16/),
  });
  expect(done).not.toHaveProperty('pending');
  expect(await (await page.request.post(run + '/reply', { data: sent })).json()).toEqual(done);
  expect(snapshot()).toEqual(before);
});

for (const code of ['00', '10'])
  test(`retained XF310 CALL_TO_ADD ${code} maps only declared arguments/returns and keeps parent after reload/replay`, async ({
    page,
  }) => {
    const f = await installRetained(page.request, 'ArgumentAddition' + code, (m) => {
      m.aggregate.scripts = [];
      const table = m.document.tables.find((t) => t.id === m.aggregate.details[0]!.table)!;
      m.aggregate.buttons.push({
        caption: 'Mapped argument child',
        action: `CALL_TO_ADD(${m.child.id}) PUT_FROM(${m.aggregate.table}.TITLE) PUT_TO(TITLE) GET_FROM(SEQ;LABEL;COST) GET_TO(${table.id}.SEQ;${table.id}.LABEL;${table.id}.COST)`,
      });
      m.child.scripts[0]!.text = `
        if(instance.parmMap.size()!==2 || instance.parmMap.get('TITLE')!=='parent draft' || instance.parmMap.get('RETURN_TO')!=='${m.aggregate.id}') throw Error('call mapping');
        instance.parmMap.put('LEAK','not shared');
        instance.returnMap.put('RETURN_CODE','${code}');instance.returnMap.put('SEQ','1<ListSeparator>2');instance.returnMap.put('LABEL','constant');instance.returnMap.put('COST',0);
        instance.returnMap.put('RETURN_MESSAGE','not adopted');
      `;
    });
    let state = await (
      await page.request.post(f.base + '/execute/' + f.aggregate.id + '/start', {
        data: {
          requestId: crypto.randomUUID(),
          definitionRevision: 1,
          parameters: {
            TENANT: 2026,
            CODE: 'A',
            INITIAL_MESSAGE: null,
            ZERO: 0,
            EMPTY: '',
            NULL_VALUE: null,
          },
        },
      })
    ).json();
    expect(state.status, state.error).toBe('waiting');
    const sent = {
      stepId: state.pending.stepId,
      cancel: false,
      values: {},
      action: 'aggregateAddition',
      aggregateAddition: {
        action: 'call',
        key: state.pending.dialog.snapshot.header.key,
        revision: state.pending.dialog.snapshot.revision,
        button: 2,
        draft: { header: { TITLE: 'parent draft' }, rows: [] },
      },
    };
    const response = await page.request.post(f.base + '/execute/runs/' + state.id + '/reply', {
      data: sent,
    });
    const called = await response.json();
    expect(called.status, called.error).toBe('waiting');
    expect(called.pending.dialog.snapshot.rowAddition.added).toHaveLength(2);
    expect(called.pending.dialog.input.header.TITLE).toBe('parent draft');
    expect(called.pending.dialog.input.rows.map((r: { values: unknown }) => r.values)).toEqual([
      expect.objectContaining({ SEQ: '1', LABEL: 'constant', COST: '0.00' }),
      expect.objectContaining({ SEQ: '2', LABEL: 'constant', COST: '0.00' }),
    ]);
    expect(
      await (
        await page.request.post(f.base + '/execute/runs/' + state.id + '/reply', { data: sent })
      ).json(),
    ).toEqual(called);
    await page.goto('/#/projects/' + f.project.id + '/run');
    await reloadSettled(page);
    // A directly invoked XF310 is inline; nested XF310 frames use the modal above.
    await expect(page.locator('.aggregate-editor')).toBeVisible();
    const done = await (
      await page.request.post(f.base + '/execute/runs/' + state.id + '/reply', {
        data: { stepId: called.pending.stepId, cancel: true, values: {} },
      })
    ).json();
    expect(done.status, done.error).toBe('completed');
    expect(done.result).toEqual({
      TENANT: 2026,
      CODE: 'A',
      INITIAL_MESSAGE: null,
      ZERO: 0,
      EMPTY: '',
      NULL_VALUE: null,
      RETURN_CODE: '21',
    });
    expect(done.commits).toBe(0);
    const rows = await readRecords(page, f.base + '/execute/' + f.headerEdit.id + '/records', {
      settle: true,
    });
    expect(rows.records[0].values[f.aggregate.table + '.TITLE']).toBe('parent');
  });

for (const code of ['zero', '99', 'missing', 'null'] as const)
  test(`RV-04/05 SubList ${code} cancellation after reload preserves code and conditional parent checkpoint`, async ({
    page,
  }) => {
    const f = await installRetained(page.request, 'ResumeSubList' + code, (m) => {
      m.batch.scripts = [
        headerRule(
          `
        ${code === 'missing' ? "instance.returnMap.remove('RETURN_CODE');" : `instance.returnMap.put('RETURN_CODE',${code === 'zero' ? '0' : code === 'null' ? 'null' : "'99'"});`}
        instance.cancelWithMessage('SubList diagnostic');
      `,
          'BU',
        ),
      ];
      m.batch.scripts[0]!.phase = 'AR()';
      m.root.scripts = [
        headerRule(
          `
        var a=new instance.parmMap.constructor({n:0}), b=a.clone(), values=new a.constructor({x:a});
        if(a===b || !values.containsValue(b) || !values.remove('x',b)) throw Error('RV-05 Map equality');
        session.setAttribute('parent-pending','pending');
        var op=instance.createTableOperator('Update','${m.headerEdit.table}');op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.setValueOf('TITLE','parent pending');op.execute();
        instance.callFunction('${m.batch.id}');
        if(instance.returnMap.get('RETURN_CODE')!=='99') instance.commit();
      `,
          'execute',
        ),
      ];
    });
    const rowsUrl = f.base + '/execute/' + f.headerEdit.id + '/records';
    const before = await readRecords(page, rowsUrl);
    const beforeSession = (await (await page.request.get(f.base + '/execute')).json()).session
      .attributes;
    let state = await (
      await page.request.post(f.base + '/execute/' + f.root.id + '/start', {
        data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
      })
    ).json();
    expect(state.status, state.error).toBe('waiting');
    state = await (
      await page.request.post(f.base + '/execute/runs/' + state.id + '/reply', {
        data: {
          stepId: state.pending.stepId,
          cancel: false,
          values: {},
          action: 'batchQuery',
          query: {
            search: '',
            offset: 0,
            direction: 'asc',
            filters: '{}',
            refresh: crypto.randomUUID(),
          },
        },
      })
    ).json();
    await page.goto('/#/projects/' + f.project.id + '/run');
    await reloadSettled(page);
    await expect(page.getByRole('dialog', { name: f.batch.name, exact: true })).toBeVisible();
    const d = state.pending.dialog,
      row = d.page.records[0];
    const sent = {
      stepId: state.pending.stepId,
      cancel: false,
      values: {},
      action: 'batchButton',
      source: d.buttons.find((b: { action: string }) => b.action === 'NEXT').id,
      selections: [{ key: row.key, revision: row.revision }],
    };
    const done = await (
      await page.request.post(f.base + '/execute/runs/' + state.id + '/reply', { data: sent })
    ).json();
    expect(done.status, done.error).toBe(
      code === 'missing' || code === 'null' ? 'failed' : 'completed',
    );
    if (code === 'missing' || code === 'null') expect(done.error).toContain('RETURN_CODE');
    else expect(done.result.RETURN_CODE).toBe(code === 'zero' ? 0 : '99');
    expect(done.commits).toBe(code === 'zero' ? 1 : 0);
    const after = await readRecords(page, rowsUrl, { settle: true });
    const afterSession = (await (await page.request.get(f.base + '/execute')).json()).session
      .attributes;
    if (code === 'zero') {
      expect(after.records[0].values[f.headerEdit.table + '.TITLE']).toBe('parent pending');
      expect(after.records[0].revision).not.toBe(before.records[0].revision);
      expect(afterSession['parent-pending']).toBe('pending');
    } else {
      expect(after.records).toEqual(before.records);
      expect(afterSession).toEqual({ ...beforeSession, 'parent-pending': 'pending' });
    }
    expect(
      await (
        await page.request.post(f.base + '/execute/runs/' + state.id + '/reply', { data: sent })
      ).json(),
    ).toEqual(done);
    expect((await readRecords(page, rowsUrl, { settle: true })).records).toEqual(after.records);
  });

for (const path of ['main', 'aggregateRead', 'aggregateWrite'] as const)
  for (const tail of ['keep', 'child-zero', 'child-99'] as const) {
    // The aggregate-write child-99 recovery/closure guard is independently owned by R29.
    if (path === 'aggregateWrite' && tail === 'child-99') continue;
    test(`RV-07 ${path} API-time Map mutation and ${tail} final code survive reload/replay`, async ({
      page,
    }) => {
      let contract!: ReturnType<typeof cancellationMapTiming>;
      const f = await installRetained(
        page.request,
        'CancelTiming' + path + tail.replaceAll('-', ''),
        (m) => {
          contract = cancellationMapTiming(m, path, tail);
        },
      );
      const rowsUrl = f.base + '/execute/' + f.headerEdit.id + '/records';
      const before = await readRecords(page, rowsUrl);
      const beforeSession = (await (await page.request.get(f.base + '/execute')).json()).session
        .attributes;
      let state = await (
        await page.request.post(f.base + '/execute/' + f.root.id + '/start', {
          data: {
            requestId: crypto.randomUUID(),
            definitionRevision: 1,
            parameters: { TENANT: 2026, CODE: 'A' },
          },
        })
      ).json();
      expect(state.status, state.error).toBe('waiting');
      if (path === 'main')
        state = await (
          await page.request.post(f.base + '/execute/runs/' + state.id + '/reply', {
            data: {
              stepId: state.pending.stepId,
              cancel: false,
              values: {},
              action: 'batchQuery',
              query: {
                search: '',
                offset: 0,
                direction: 'asc',
                filters: '{}',
                refresh: crypto.randomUUID(),
              },
            },
          })
        ).json();
      else if (path === 'aggregateWrite') {
        const s = state.pending.dialog.snapshot;
        state = await (
          await page.request.post(f.base + '/execute/runs/' + state.id + '/reply', {
            data: {
              stepId: state.pending.stepId,
              cancel: false,
              values: {},
              action: 'save',
              aggregate: {
                definitionRevision: s.definitionRevision,
                key: s.header.key,
                revision: s.revision,
                offerRevision: s.offerRevision,
                header: { TITLE: 'cancel-draft' },
                rows: [],
              },
            },
          })
        ).json();
      }
      expect(state.pending.dialog.title, state.error).toBe('Cancellation pause');
      await page.goto('/#/projects/' + f.project.id + '/run');
      await reloadSettled(page);
      const pause = page.getByRole('dialog', { name: 'Cancellation pause', exact: true });
      await expect(pause).toBeVisible();
      let responsePromise = page.waitForResponse((r) => r.url().endsWith('/reply'));
      await pause.getByRole('button', { name: 'Continue', exact: true }).click();
      let response = await responsePromise;
      let done = await response.json();
      expect(
        await (
          await page.request.post(f.base + '/execute/runs/' + state.id + '/reply', {
            data: response.request().postDataJSON(),
          })
        ).json(),
      ).toEqual(done);
      if (path !== 'main') {
        response = await acknowledgeAggregateCancellation(response, 'timing diagnostic', {
          reload: true,
        });
        done = await response.json();
        expect(done.id).toBe(state.id);
        if (tail.startsWith('child-')) {
          expect(
            await (
              await page.request.post(f.base + '/execute/runs/' + state.id + '/reply', {
                data: response.request().postDataJSON(),
              })
            ).json(),
          ).toEqual(done);
        }
      }
      if (tail.startsWith('child-')) {
        expect(done.status, done.error).toBe('waiting');
        expect(done.pending.dialog.title).toBe('After cancellation child');
        await reloadSettled(page);
        const child = page.getByRole('dialog', { name: 'After cancellation child', exact: true });
        await expect(child).toBeVisible();
        responsePromise = page.waitForResponse((r) => r.url().endsWith('/reply'));
        await child.getByRole('button', { name: 'Continue', exact: true }).click();
        response = await responsePromise;
        done = await response.json();
      }
      if (path === 'main') {
        // XF110.java:751–784,5857–5871: cancelWithMessage writes 01 and
        // sets isClosing without hiding the displayed list during a requery.
        expect(done.status, done.error).toBe('waiting');
        expect(done.pending.dialog).toMatchObject({
          kind: 'batch',
          stage: 'main',
          functionId: f.batch.id,
        });
        await reloadSettled(page);
        const main = page.getByRole('dialog', { name: f.batch.name, exact: true });
        await expect(main).toBeVisible();
        const exit = page.waitForResponse((r) => r.url().endsWith('/reply'));
        await main.getByRole('button', { name: '閉じて戻る', exact: true }).click();
        response = await exit;
        done = await response.json();
      }
      expect(done.status, done.error).toBe('completed');
      // XF310.java:1744–1749 stamps 20 after AU, even if BU adopted 0.
      const finalCode = path === 'aggregateWrite' ? '20' : contract.finalCode;
      expect(done.result).toMatchObject({
        RETURN_CODE: finalCode,
        SEEN: contract.immediateCode,
        VIEW_SEEN: contract.immediateCode,
        SAME_MAP: true,
        PARENT_STATE: 'retained',
        RETURN_MESSAGE: tail === 'keep' ? 'existing return' : 'child return',
      });
      expect(done.logs).toContain('timing diagnostic');
      expect(done.commits).toBe(finalCode === '99' ? 0 : 1);
      const after = await readRecords(page, rowsUrl, { settle: true });
      const afterSession = (await (await page.request.get(f.base + '/execute')).json()).session
        .attributes;
      // XF310.java:1086–1091,1764–1769,1155–1160: closing rewinds
      // the shared transaction before the caller resumes and commits.
      if (path === 'aggregateWrite' || finalCode === '99') {
        expect(after.records).toEqual(before.records);
        expect(afterSession).toEqual({ ...beforeSession, 'parent-pending': 'pending' });
      } else {
        expect(after.records[0].values[f.headerEdit.table + '.TITLE']).toBe('parent pending');
        expect(after.records[0].revision).not.toBe(before.records[0].revision);
        expect(afterSession['parent-pending']).toBe('pending');
      }
      expect(
        await (
          await page.request.post(f.base + '/execute/runs/' + state.id + '/reply', {
            data: response.request().postDataJSON(),
          })
        ).json(),
      ).toEqual(done);
      expect((await readRecords(page, rowsUrl, { settle: true })).records).toEqual(after.records);
    });
  }

for (const existing of ['absent', 'text'] as const)
  test(`RV-06 XF200 diagnostic stays separate from ${existing} return message across rule wait/reload/replay`, async ({
    page,
  }) => {
    const f = await installRetained(page.request, 'ResumeRecord' + existing, (m) => {
      m.root.scripts = [
        headerRule(
          `instance.callFunction('${m.headerEdit.id}');instance.returnMap.put('PARENT_STATE','retained');`,
          'execute',
        ),
      ];
      m.headerEdit.scripts = [
        headerRule(
          `
        ${existing === 'absent' ? "instance.returnMap.remove('RETURN_MESSAGE');" : "instance.returnMap.put('RETURN_MESSAGE','existing return');"}
        var d=session.getOptionDialog();d.addOption('Continue');d.request('Cancellation pause');
        instance.cancelWithMessage('record diagnostic');
      `,
          'AR',
        ),
      ];
    });
    const rows = () => committedRows(f.project.id, f.document.id, [f.headerEdit.table]);
    const before = rows();
    expect(before[0]!.rows).toHaveLength(1);
    const state = await (
      await page.request.post(f.base + '/execute/' + f.root.id + '/start', {
        data: {
          requestId: crypto.randomUUID(),
          definitionRevision: 1,
          parameters: { TENANT: 2026, CODE: 'A', INSTANCE_MODE: 'EDIT' },
        },
      })
    ).json();
    expect(state.status, state.error).toBe('waiting');
    expect(state.pending.dialog.kind).toBe('option');
    await page.goto('/#/projects/' + f.project.id + '/run');
    await reloadSettled(page);
    await expect(
      page.getByRole('dialog', { name: 'Cancellation pause', exact: true }),
    ).toBeVisible();
    const sent = { stepId: state.pending.stepId, cancel: false, choice: 0, values: {} };
    const done = await (
      await page.request.post(f.base + '/execute/runs/' + state.id + '/reply', { data: sent })
    ).json();
    expect(done.status, done.error).toBe('completed');
    expect(done.result).toMatchObject({ RETURN_CODE: '21', PARENT_STATE: 'retained' });
    expect(Object.hasOwn(done.result, 'RETURN_MESSAGE')).toBe(existing !== 'absent');
    if (existing === 'text') expect(done.result.RETURN_MESSAGE).toBe('existing return');
    expect(done.logs).toContain('record diagnostic');
    expect(done.commits).toBe(0);
    expect(
      await (
        await page.request.post(f.base + '/execute/runs/' + state.id + '/reply', { data: sent })
      ).json(),
    ).toEqual(done);
    await settled(page);
    expect(rows()).toEqual(before);
  });
