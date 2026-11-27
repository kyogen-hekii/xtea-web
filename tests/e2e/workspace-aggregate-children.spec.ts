import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from './support/owner-test';
import { newFunction, type ExecutionState } from '@xtea/model';
import { physicalTable, quoteIdentifier } from '../../packages/storage/src/application-store';
import { rowAdditionFixture } from '../fixtures/detail-row-add';
import { reportTransactionFixture } from '../fixtures/report-transactions';
import { inspectPdf } from '../fixtures/pdf-inspection';
import { loginOwner } from './support/owner-auth';
import { timerOwner, timerServer } from './support/timer-server';
import { loginWorkspaceRuntime } from './support/workspace-record';

const lanes = [
  ['timer', 'timerConsole'],
  ['XF100', 'selection'],
  ['XF110', 'batch'],
  ['XF200', 'record'],
  ['XF300', 'header'],
  ['XF310', 'aggregate'],
  ['XF290', null],
  ['XF390', null],
] as const;

for (const role of ['owner', 'runtime'] as const)
  for (const [type, dialog] of lanes)
    test(`W1j ${role} detached ${type}: restore child and finish through workspace HTTP`, async ({
      page,
    }) => {
      const server = await timerServer({ workspaceRoots: true });
      try {
        const owner = timerOwner(server.origin)!;
        await page.context().clearCookies();
        await loginOwner(page.request, server.origin, owner.id, owner.password);
        const admin = { Origin: server.origin, 'x-xtea-tab': randomUUID() };
        const f = rowAdditionFixture('W1JAdd');
        const report =
          type === 'XF290' || type === 'XF390'
            ? reportTransactionFixture('W1JReport', false, type === 'XF290' ? type : 'XF390-modern')
            : undefined;
        let child = f.child;
        if (report) {
          child = report.report;
          f.document.editorSystem = report.document.editorSystem;
          f.document.tables.push(...report.document.tables);
          f.document.functions.push(...report.document.functions);
          f.edit.buttons[0]!.action = `CALL_TO_ADD(${child.id}) PUT_FROM(${f.header.id}.YEAR;${f.header.id}.ACCOUNT) PUT_TO(TENANT;KEY)`;
        } else if (type === 'timer') {
          child.attributes.TimerOption = 'NOW';
          child.scripts[0]!.text = `
            const op=instance.createTableOperator('Update','${f.dictionary.id}');
            op.addKeyValue('STATE','Y');op.setValueOf('DESCRIPTION','timer checkpoint');
            if(op.execute()!==1)throw Error('timer write');instance.commit();
            ${child.scripts[0]!.text}`;
        } else {
          child = newFunction(
            'W1JChild',
            f.header,
            type as 'XF100' | 'XF110' | 'XF200' | 'XF300' | 'XF310',
          );
          f.document.functions.push(child);
          if (type === 'XF310') child.details = structuredClone(f.edit.details);
          f.edit.buttons[0]!.action =
            type === 'XF100'
              ? `CALL_TO_ADD(${child.id}) GET_FROM(ACCOUNT;YEAR) GET_TO(${f.detail.id}.SKU;${f.detail.id}.EDITION)`
              : `CALL_TO_ADD(${child.id}) PUT_FROM(${f.header.id}.YEAR;${f.header.id}.ACCOUNT) PUT_TO(YEAR;ACCOUNT)`;
        }
        // Only the parent is granted to runtime. The child belongs to its exact retained run.
        f.document.menus = [{ id: 'MAIN', name: 'Main', functions: [f.edit.id] }];
        const created = await page.request.post(server.origin + '/api/projects', {
          headers: admin,
          data: { name: 'Detached report and modal children' },
        });
        expect(created.ok(), await created.text()).toBe(true);
        const project = (await created.json()).project.id as string;
        const base = `${server.origin}/api/projects/${project}`;
        const saved = await page.request.put(base + '/application', {
          headers: admin,
          data: { revision: 0, definition: f.definition },
        });
        expect(saved.ok(), await saved.text()).toBe(true);
        const applied = await page.request.post(base + '/application/apply', {
          headers: admin,
          data: { revision: 1, documentId: f.document.id },
        });
        expect(applied.ok(), await applied.text()).toBe(true);
        const seed = async (id: string, values: Record<string, string | null>) => {
          const r = await page.request.post(`${base}/execute/${id}/records`, {
            headers: { ...admin, 'x-xtea-record-attempt': randomUUID() },
            data: { definitionRevision: 1, values },
          });
          expect(r.status(), await r.text()).toBe(201);
        };
        await seed(f.header.id + '_CRUD', { ...f.key, TITLE: 'parent' });
        if (type === 'timer')
          await seed(f.dictionary.id + '_CRUD', { STATE: 'Y', DESCRIPTION: 'before' });
        if (report) {
          await seed(report.prefix + '_Edit', {
            TENANT: '2026',
            KEY: 'A',
            TITLE: 'Detached report header',
          });
          if (report.detailTable)
            await seed(report.prefix + '_OutputEdit', {
              ORG: '2026',
              OWNER: 'A',
              SEQ: '1',
              TEXT: 'Detached detail',
            });
        }
        const headers =
          role === 'runtime' ? await loginWorkspaceRuntime(page, server.origin, project) : admin;
        const send = (path: string, data: object, extra = {}) =>
          page.request.post(`${base}/execute/${path}`, { headers: { ...headers, ...extra }, data });
        const get = (path: string, extra = {}) =>
          page.request.get(`${base}/execute/${path}`, { headers: { ...headers, ...extra } });
        if (role === 'runtime') {
          const denied = await send(child.id + '/start', {
            requestId: randomUUID(),
            definitionRevision: 1,
            parameters: {},
          });
          expect(denied.status()).toBe(403);
        }
        const path = f.edit.id + '/aggregate';
        const opened = await send(path, f.key);
        expect(opened.ok(), await opened.text()).toBe(true);
        const { frameId, revision } = await opened.json();
        const add = (data: object, attempt: string, extra = {}) =>
          send(
            path + '/add',
            { key: f.key, revision, ...data },
            {
              'x-xtea-aggregate-owner': frameId,
              'x-xtea-aggregate-attempt': attempt,
              ...extra,
            },
          );
        const recovery = async () => {
          if (role !== 'runtime') return undefined;
          const r = await send('session-recovery/intent', {
            requestId: randomUUID(),
            functionId: f.edit.id,
          });
          expect(r.status(), await r.text()).toBe(200);
          return (await r.json()).attemptId as string;
        };
        const intent = await recovery();
        using db = new DatabaseSync(join(server.root, project, 'data.sqlite3'), { readOnly: true });
        const physical = (id: string) => quoteIdentifier(physicalTable(db, f.document.id, id));
        const receipts = () =>
          db.prepare('SELECT body FROM xtea_workspace_receipts ORDER BY rowid').all();
        const before = receipts();
        const started = await add(
          { action: 'call', button: 0, draft: { header: {}, rows: [] } },
          randomUUID(),
          intent && { 'x-xtea-detached-request': intent },
        );
        expect(started.status(), await started.text()).toBe(200);
        const state = (await started.json()).child as ExecutionState;
        expect(state).toMatchObject({
          functionId: child.id,
          status: dialog ? 'waiting' : 'completed',
          commits: report ? 1 : 0,
        });
        if (dialog) expect(state.pending?.dialog.kind).toBe(dialog);
        const run = 'runs/' + state.id;
        const forbidden = await get(run, { 'x-xtea-tab': randomUUID() });
        expect(forbidden.status()).toBe(404);
        const restored = await get(run);
        expect(restored.status(), await restored.text()).toBe(200);
        expect(await restored.json()).toMatchObject({
          id: state.id,
          status: state.status,
          commits: state.commits,
          ...(state.pending && { pending: { stepId: state.pending.stepId } }),
        });
        if (intent) {
          const confirmed = await send('session-recovery/confirm', {
            attemptId: intent,
            runId: state.id,
          });
          expect(confirmed.status(), await confirmed.text()).toBe(200);
          expect(await confirmed.json()).toEqual({
            confirmed: true,
            attemptId: intent,
            runId: state.id,
          });
          expect((await (await send('session-recovery/marker', {})).json()).marker).toBeNull();
        }
        if (report) {
          expect(state.outputs).toHaveLength(1);
          const output = `${run}/presentation/outputs/${state.outputs![0]!.id}`;
          const pdf = await get(output);
          expect(pdf.status(), await pdf.text()).toBe(200);
          expect(pdf.headers()['content-type']).toBe('application/pdf');
          const { text } = await inspectPdf(await pdf.body());
          expect(text).toContain('Detached report header');
          if (report.detailTable) expect(text).toContain('Detached detail');
          expect((await get(output, { 'x-xtea-tab': randomUUID() })).status()).toBe(404);
        } else {
          let pending = state.pending!;
          const reply = async (data: object) => {
            const r = await send(run + '/reply', { stepId: pending.stepId, values: {}, ...data });
            expect(r.status(), await r.text()).toBe(200);
            return (await r.json()) as ExecutionState;
          };
          if (type === 'timer') {
            const tick = await reply({ choice: 0 });
            expect(tick).toMatchObject({ status: 'waiting', commits: 1 });
            pending = tick.pending!;
            expect((await reply({ choice: 1 })).status).toBe('completed');
          } else if (type === 'XF100') {
            const selected =
              pending.dialog.kind === 'selection' ? pending.dialog.page?.records[0] : undefined;
            if (!selected) throw new Error('Missing offered selection');
            const { key, revision } = selected;
            expect((await reply({ selection: { key, revision } })).status).toBe('completed');
          } else {
            if (type === 'XF110') {
              expect(pending.dialog).toMatchObject({ kind: 'batch', stage: 'main', selected: [] });
            }
            expect((await reply({ cancel: true })).status).toBe('completed');
          }
        }
        const finish = { action: 'finish', executionId: state.id };
        const attempt = randomUUID();
        const finished = await add(finish, attempt);
        expect(finished.status(), await finished.text()).toBe(200);
        const result = await finished.json();
        if (type === 'timer' || type === 'XF100')
          expect(result.added).toHaveLength(type === 'timer' ? 2 : 1);
        const after = receipts();
        const terminal = (await (await get(run)).json()) as ExecutionState;
        expect(after).toHaveLength(before.length + terminal.commits);
        if (report || type === 'timer' || type === 'XF100') expect(terminal.commits).toBe(1);
        expect(await (await add(finish, attempt)).json()).toEqual(result);
        expect(receipts()).toEqual(after);
        expect(db.prepare(`SELECT * FROM ${physical(f.detail.id)}`).all()).toEqual([]);
      } finally {
        await page.context().close();
        await server.close();
      }
    });
