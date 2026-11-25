import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { newFunction } from '@xtea/model';
import { ProjectStore } from '@xtea/storage';
import { rowAdditionFixture } from '../../../tests/fixtures/detail-row-add';
import { reportTransactionFixture } from '../../../tests/fixtures/report-transactions';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { physicalTable, quoteIdentifier } from '../../../packages/storage/src/application-store';
import { setupOwner, createStrongCredential } from './owner-credentials';
import { ProjectUsers } from './project-users';
import { RuntimeSessions } from './runtime-auth';
import { createApp } from './app';

const origin = 'http://localhost';
const rm = runtimeRootRemover();

test.each([
  ['call', 'owner'],
  ['call', 'runtime'],
  ['prompt', 'owner'],
  ['prompt', 'runtime'],
  ['list', 'owner'],
  ['list', 'runtime'],
  ['conflict', 'owner'],
  ['conflict', 'runtime'],
  ['epoch', 'owner'],
  ['epoch', 'runtime'],
  ['timer', 'owner'],
  ['timer', 'runtime'],
  ['picker', 'owner'],
  ['picker', 'runtime'],
  ['XF110', 'owner'],
  ['XF110', 'runtime'],
  ['XF200', 'owner'],
  ['XF200', 'runtime'],
  ['XF300', 'owner'],
  ['XF300', 'runtime'],
  ['XF310', 'owner'],
  ['XF310', 'runtime'],
  ['XF290', 'owner'],
  ['XF290', 'runtime'],
  ['XF390', 'owner'],
  ['XF390', 'runtime'],
  ['veto', 'owner'],
  ['veto', 'runtime'],
] as const)(
  'W1f real aggregate add %s (%s)',
  async (action, role) => {
    const root = mkdtempSync(join(tmpdir(), 'xtea-w1f-'));
    const f = rowAdditionFixture('W1F');
    const store = new ProjectStore(root);
    const sessions = new RuntimeSessions(store);
    let permitRetry = false;
    store.enableSessionWorkspaceRoots(() => permitRetry);
    try {
      const lookup = f.dictionary.id;
      const report =
        action === 'XF290' || action === 'XF390'
          ? reportTransactionFixture(
              'ADDREPORT',
              false,
              action === 'XF290' ? 'XF290' : 'XF390-modern',
            )
          : undefined;
      if (report) {
        f.document.tables.push(...report.document.tables);
        f.document.functions.push(...report.document.functions);
        f.document.editorSystem = report.document.editorSystem;
        f.edit.buttons[0]!.action = `CALL_TO_ADD(${report.report.id}) PUT_FROM(${f.header.id}.YEAR;${f.header.id}.ACCOUNT) PUT_TO(TENANT;KEY)`;
      }
      const formChild =
        action === 'XF110' || action === 'XF200' || action === 'XF300' || action === 'XF310';
      if (formChild) {
        const fn = newFunction('CHILD_FORM', f.header, action);
        if (action === 'XF310') fn.details = structuredClone(f.edit.details);
        f.document.functions.push(fn);
        f.edit.buttons[0]!.action = `CALL_TO_ADD(${fn.id}) PUT_FROM(${f.header.id}.YEAR;${f.header.id}.ACCOUNT) PUT_TO(YEAR;ACCOUNT)`;
      }
      if (action === 'timer') f.child.attributes.TimerOption = 'NOW';
      if (action === 'picker') {
        f.child.type = 'XF100';
        f.child.table = f.header.id;
        f.edit.buttons[0]!.action = `CALL_TO_ADD(${f.child.id}) GET_FROM(ACCOUNT;YEAR) GET_TO(${f.detail.id}.SKU;${f.detail.id}.EDITION)`;
      }
      if (action === 'veto') f.edit.buttons.push({ caption: 'Delete', action: 'DELETE' });
      f.child.scripts[0]!.text = `
      var op=instance.createTableOperator('Update','${lookup}');
      op.addKeyValue('STATE','Y'); op.setValueOf('DESCRIPTION','durable child');
      if(op.execute()!==1)throw Error('child UPDATE');
      instance.commit();
      ${action === 'prompt' ? "instance.returnMap.put('TITLE','prompt result'); instance.returnMap.put('RETURN_CODE','00');" : f.child.scripts[0]!.text}`;
      if (action === 'prompt')
        f.edit.fields.find(({ source }) => source === f.header.id + '.TITLE')!.options +=
          `,PROMPT_CALL(${f.child.id}),PROMPT_CALL_TO_GET(TITLE),PROMPT_CALL_TO_GET_TO(${f.header.id}.TITLE)`;
      f.detail.scripts.push({
        ...f.child.scripts[0]!,
        id: 'trial',
        event: 'BC',
        phase: '',
        text: `
      if (${f.detail.id}_LABEL.value === '外部候補') {
        var op=instance.createTableOperator('Update','${lookup}');
        op.addKeyValue('STATE','Y'); op.setValueOf('DESCRIPTION','trial only');
        if(op.execute()!==1)throw Error('trial UPDATE');
      }`,
      });
      if (action === 'picker') f.child.scripts = [];
      if (action === 'veto')
        f.header.scripts.push({
          ...f.child.scripts[0]!,
          id: 'veto',
          event: 'BD',
          phase: '',
          text: `instance.setErrorAndCloseFunction(); ${f.header.id}_TITLE.setError('veto marker');`,
        });
      f.document.menus = [{ id: 'MAIN', name: 'Main', functions: [f.edit.id] }];
      const project = store.create({ name: 'Workspace addition' }).id;
      store.saveApplication(project, 0, f.definition);
      store.applyApplication(project, 1, f.document.id);
      const seed = (table: string, values: Record<string, string | null>) =>
        store.writeApplicationRecord(project, table + '_CRUD', 'create', {
          definitionRevision: 1,
          values,
        });
      seed(f.header.id, { ...f.key, TITLE: 'original' });
      seed(lookup, { STATE: 'Y', DESCRIPTION: 'seed' });
      if (report) {
        const edit = report.document.functions.find(
          (fn) => fn.type === 'XF200' && fn.table === report.table.id,
        )!;
        store.writeApplicationRecord(project, edit.id, 'create', {
          definitionRevision: 1,
          values: { TENANT: '2026', KEY: 'A', TITLE: 'Report' },
        });
      }
      for (const row of f.candidates) seed(f.source.id, row);
      const password = 'workspace add fixture';
      await setupOwner(root, 'owner', password);
      new ProjectUsers(root).create(
        project,
        {
          id: 'alice',
          name: 'Alice',
          employeeNumber: '',
          email: '',
          enabled: true,
          validFrom: '2020-01-01T00:00:00.000Z',
          validUntil: null,
          menuGrant: 'MAIN',
        },
        await createStrongCredential(password),
      );
      const app = createApp(store, [origin], { runtimeSessions: sessions });
      const login = await app.request(
        origin + '/api/auth/' + (role === 'owner' ? 'login' : 'runtime/login'),
        {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json' },
          body: JSON.stringify({
            ...(role === 'runtime' && { project }),
            id: role === 'owner' ? 'owner' : 'alice',
            password,
          }),
        },
      );
      expect(login.status).toBe(200);
      const lifetime = (await login.json()).runtimeLifetime;
      const headers = {
        origin,
        'content-type': 'application/json',
        cookie: login.headers.get('set-cookie')!.split(';')[0] + '; xtea-runtime=' + randomUUID(),
        'x-xtea-tab': randomUUID(),
        ...(lifetime && { 'x-xtea-runtime-lifetime': lifetime }),
      };
      const base = `${origin}/api/projects/${project}/execute/`;
      const send = (path: string, data?: object, extra = {}) =>
        app.request(base + path, {
          method: data ? 'POST' : 'GET',
          headers: { ...headers, ...extra },
          ...(data && { body: JSON.stringify(data) }),
        });
      const path = f.edit.id + '/aggregate';
      const opened = await send(path, f.key);
      expect(opened.status, await opened.clone().text()).toBe(200);
      const offer = await opened.json();
      const common = { key: f.key, revision: offer.revision };
      const operation = (input: object, id = randomUUID(), extra = {}) =>
        send(
          path + '/add',
          { ...common, ...input },
          { 'x-xtea-aggregate-owner': offer.frameId, 'x-xtea-aggregate-attempt': id, ...extra },
        );
      using db = new DatabaseSync(join(root, project, 'data.sqlite3'));
      const physical = (id: string) => quoteIdentifier(physicalTable(db, f.document.id, id));
      const rows = () => db.prepare(`SELECT DESCRIPTION FROM ${physical(lookup)}`).all();
      const receipts = () =>
        db.prepare('SELECT id FROM xtea_workspace_receipts ORDER BY rowid').all();
      const draft = { header: {}, rows: [] };
      const before = receipts();
      if (action === 'veto') {
        const deleted = await send(
          path + '/delete',
          { ...common, definitionRevision: 1, offerRevision: offer.offerRevision, ...draft },
          { 'x-xtea-aggregate-owner': offer.frameId, 'x-xtea-aggregate-attempt': randomUUID() },
        );
        expect(deleted.status, await deleted.clone().text()).toBe(422);
        expect(await deleted.json()).toMatchObject({
          error: expect.stringContaining('veto marker'),
        });
        expect((await operation({ action: 'list', draft })).status).toBe(409);
        expect((await operation({ action: 'finish', executionId: randomUUID() })).status).toBe(409);
        expect(receipts()).toEqual(before);
        expect(db.prepare(`SELECT TITLE FROM ${physical(f.header.id)}`).get()?.TITLE).toBe(
          'original',
        );
        expect(
          (await send(path + '/close', {}, { 'x-xtea-aggregate-owner': offer.frameId })).status,
        ).toBe(200);
        return;
      }
      if (action === 'epoch') {
        const owner = [...(Reflect.get(store, 'sessions') as Map<string, { id: string }>)].find(
          ([key]) => key.includes(headers['x-xtea-tab']),
        )![1];
        const registration = store.sessionWorkspaces.lookup(owner.id)!;
        const loan = registration.port.borrow({
          session: registration.coordinator.session,
          ownerId: randomUUID(),
        });
        if (loan.kind !== 'borrowed') throw new Error('Expected parked aggregate');
        const newer = registration.port.rewind(loan.borrow);
        if (newer.kind !== 'borrowed') throw new Error('Expected new workspace epoch');
        expect(registration.port.returnBorrow(newer.borrow).kind).toBe('returned');
        expect((await operation({ action: 'list', draft })).status).toBe(409);
        expect(receipts()).toEqual(before);
        expect(rows()).toEqual([{ DESCRIPTION: 'seed' }]);
        return;
      }
      if (action === 'list') {
        const listed = await operation({ action: 'list', draft });
        expect(listed.status, await listed.clone().text()).toBe(200);
        const candidates = await listed.json();
        expect(candidates.candidates).toHaveLength(3);
        expect((await operation({ action: 'cancel', offerId: randomUUID() })).status).toBe(409);
        const stale = candidates.candidates[1];
        db.prepare(`UPDATE ${physical(f.source.id)} SET NAME=? WHERE rtrim(CODE)=?`).run(
          'peer offer',
          stale.key.CODE,
        );
        expect(
          (
            await operation({
              action: 'select',
              offerId: candidates.offerId,
              selections: [{ key: stale.key, revision: stale.revision }],
            })
          ).status,
        ).toBe(409);
        const first = candidates.candidates[0];
        const selected = await operation({
          action: 'select',
          offerId: candidates.offerId,
          selections: [{ key: first.key, revision: first.revision }],
        });
        expect(selected.status, await selected.clone().text()).toBe(200);
        expect((await selected.json()).added).toHaveLength(1);
        const next = await (await operation({ action: 'list', draft })).json();
        expect((await operation({ action: 'cancel', offerId: next.offerId })).status).toBe(200);
        expect((await operation({ action: 'cancel', offerId: next.offerId })).status).toBe(409);
        expect(receipts()).toEqual(before);
        return;
      }
      let intent;
      if (role === 'runtime') {
        const response = await send('session-recovery/intent', {
          requestId: randomUUID(),
          functionId: f.edit.id,
        });
        expect(response.status, await response.clone().text()).toBe(200);
        intent = await response.json();
      }
      const start =
        action !== 'prompt'
          ? { action: 'call', button: 0, draft }
          : { action, source: f.header.id + '.TITLE', frameId: offer.frameId, draft };
      const startAttempt = randomUUID();
      if (action === 'conflict') db.exec(`UPDATE ${physical(lookup)} SET DESCRIPTION='peer'`);
      const request = await operation(
        start,
        startAttempt,
        intent && { 'x-xtea-detached-request': intent.attemptId },
      );
      expect(request.status, await request.clone().text()).toBe(action === 'conflict' ? 409 : 200);
      if (report) {
        const { child } = await request.json();
        expect(child, JSON.stringify(child)).toMatchObject({
          status: 'completed',
          commits: 1,
          result: { RETURN_CODE: '00' },
        });
        if (intent)
          expect(
            (
              await send('session-recovery/confirm', {
                attemptId: intent.attemptId,
                runId: child.id,
              })
            ).status,
          ).toBe(200);
        const finished = await operation({ action: 'finish', executionId: child.id });
        expect(finished.status, await finished.clone().text()).toBe(200);
        expect(receipts()).toHaveLength(before.length + 1);
        return;
      }
      if (formChild) {
        const { child } = await request.json();
        const kind =
          action === 'XF110'
            ? 'selection'
            : action === 'XF200'
              ? 'record'
              : action === 'XF300'
                ? 'header'
                : 'aggregate';
        expect(child, JSON.stringify(child)).toMatchObject({
          status: 'waiting',
          pending: { dialog: { kind } },
        });
        if (intent)
          expect(
            (
              await send('session-recovery/confirm', {
                attemptId: intent.attemptId,
                runId: child.id,
              })
            ).status,
          ).toBe(200);
        const closed = await send('runs/' + child.id + '/reply', {
          stepId: child.pending.stepId,
          values: {},
          cancel: true,
        });
        expect(closed.status, await closed.clone().text()).toBe(200);
        expect(await closed.json()).toMatchObject({ status: 'completed' });
        const finished = await operation({ action: 'finish', executionId: child.id });
        expect(finished.status, await finished.clone().text()).toBe(200);
        expect(db.prepare(`SELECT COUNT(*) AS n FROM ${physical(f.detail.id)}`).get()?.n).toBe(0);
        return;
      }
      if (action === 'timer' || action === 'picker') {
        const { child } = await request.json();
        expect(child).toMatchObject({
          status: 'waiting',
          pending: { dialog: { kind: action === 'timer' ? 'timerConsole' : 'selection' } },
        });
        if (intent)
          expect(
            (
              await send('session-recovery/confirm', {
                attemptId: intent.attemptId,
                runId: child.id,
              })
            ).status,
          ).toBe(200);
        let state = child;
        if (action === 'timer') {
          const triggered = await send('runs/' + child.id + '/reply', {
            stepId: child.pending.stepId,
            choice: 0,
            values: {},
            cancel: false,
          });
          expect(triggered.status, await triggered.clone().text()).toBe(200);
          state = await triggered.json();
          expect(state.commits).toBe(1);
        }
        const selected = state.pending.dialog.page?.records[0];
        const closed = await send('runs/' + child.id + '/reply', {
          stepId: state.pending.stepId,
          ...(action === 'timer'
            ? { choice: 1 }
            : { selection: { key: selected.key, revision: selected.revision } }),
          values: {},
          cancel: false,
        });
        expect(closed.status, await closed.clone().text()).toBe(200);
        expect(await closed.json()).toMatchObject({ status: 'completed' });
        const finished = await operation({ action: 'finish', executionId: child.id });
        expect(finished.status, await finished.clone().text()).toBe(200);
        expect((await finished.json()).added).toHaveLength(action === 'timer' ? 2 : 1);
        expect(receipts()).toHaveLength(before.length + 1);
        return;
      }
      if (action === 'conflict') {
        const blocked = await request.json();
        expect(blocked).toEqual({
          child: expect.objectContaining({
            commits: 0,
            checkpointConflict: { checkpointId: expect.any(String), message: expect.any(String) },
          }),
        });
        expect(receipts()).toEqual(before);
        expect(rows()).toEqual([{ DESCRIPTION: 'peer' }]);
        if (role === 'owner')
          expect(await (await operation(start, startAttempt)).json()).toEqual(blocked);
        const child = blocked.child;
        const retry = {
          checkpointId: child.checkpointConflict.checkpointId,
          retryId: randomUUID(),
        };
        if (intent) {
          const confirmed = await send('session-recovery/confirm', {
            attemptId: intent.attemptId,
            runId: child.id,
          });
          expect(confirmed.status, await confirmed.clone().text()).toBe(200);
          intent = undefined;
        }
        expect((await send('runs/' + child.id + '/checkpoint/retry', retry)).status).toBe(401);
        db.exec(`UPDATE ${physical(lookup)} SET DESCRIPTION='seed'`);
        permitRetry = true;
        const next = await send('runs/' + child.id + '/checkpoint/retry', retry);
        expect(next.status, await next.clone().text()).toBe(200);
        const done = await next.json();
        expect(done).toMatchObject({ status: 'completed', commits: 1 });
        expect(await (await send('runs/' + child.id + '/checkpoint/retry', retry)).json()).toEqual(
          done,
        );
      } // Positive initial response deliberately not consumed.
      expect(rows()).toEqual([{ DESCRIPTION: 'durable child' }]);
      expect(receipts()).toHaveLength(before.length + 1);
      const restored = await send(path, f.key);
      expect(restored.status, await restored.clone().text()).toBe(200);
      const child = (await restored.json()).rowAddition.child;
      expect(child).toMatchObject({ id: expect.any(String), status: 'completed', commits: 1 });
      expect((await send('runs/' + child.id, undefined, { 'x-xtea-tab': randomUUID() })).ok).toBe(
        false,
      );
      const retained = await send('runs/' + child.id);
      expect(retained.status, await retained.clone().text()).toBe(200);
      if (intent) {
        const confirm = await send('session-recovery/confirm', {
          attemptId: intent.attemptId,
          runId: child.id,
        });
        expect(confirm.status, await confirm.clone().text()).toBe(200);
      }
      const overlaps = await send(f.edit.id + '/start', {
        parameters: f.key,
        requestId: randomUUID(),
        definitionRevision: 1,
      });
      expect(overlaps.status).toBe(409);
      const finish = { action: 'finish', executionId: child.id };
      const attempt = randomUUID();
      db.exec(`UPDATE ${physical(f.header.id)} SET TITLE='peer header'`);
      expect((await operation(finish)).status).toBe(409);
      expect(receipts()).toHaveLength(before.length + 1);
      db.exec(`UPDATE ${physical(f.header.id)} SET TITLE='original'`);
      const returned = await operation(finish, attempt);
      expect(returned.status, await returned.clone().text()).toBe(200);
      const state = await returned.json();
      if (action !== 'prompt') expect(state.added).toHaveLength(2);
      else expect(state.draft.header).toMatchObject({ TITLE: 'prompt result' });
      expect(await (await operation(finish, attempt)).json()).toEqual(state);
      expect((await operation(finish)).status).toBe(409);
      expect(rows()).toEqual([{ DESCRIPTION: 'durable child' }]);
      expect(db.prepare(`SELECT * FROM ${physical(f.detail.id)}`).all()).toEqual([]);
      expect(receipts()).toHaveLength(before.length + 1);
      if (action === 'call') {
        const current = await (await send(path, f.key)).json();
        const writeAttempt = randomUUID();
        const save = (extra = {}) =>
          app.request(base + path, {
            method: 'PUT',
            headers: {
              ...headers,
              'x-xtea-aggregate-owner': offer.frameId,
              'x-xtea-aggregate-attempt': writeAttempt,
              ...extra,
            },
            body: JSON.stringify({
              ...common,
              ...state.draft,
              revision: current.revision,
              offerRevision: current.offerRevision,
              definitionRevision: 1,
            }),
          });
        db.exec(`UPDATE ${physical(lookup)} SET DESCRIPTION='peer during SAVE'`);
        const failed = await save();
        expect(failed.status, await failed.clone().text()).toBe(409);
        const conflict = await failed.json();
        expect(conflict).toMatchObject({
          kind: 'checkpoint-conflict',
          checkpointId: expect.any(String),
        });
        expect(await (await save()).json()).toEqual(conflict);
        expect(db.prepare(`SELECT SKU FROM ${physical(f.detail.id)}`).all()).toEqual([]);
        expect(receipts()).toHaveLength(before.length + 1);
        expect(rows()).toEqual([{ DESCRIPTION: 'peer during SAVE' }]);
        db.exec(`UPDATE ${physical(lookup)} SET DESCRIPTION='durable child'`);
        const retry = {
          'x-xtea-aggregate-checkpoint': conflict.checkpointId,
          'x-xtea-aggregate-retry': randomUUID(),
        };
        expect((await save(retry)).status).toBe(401);
        permitRetry = true;
        const saved = await save(retry);
        expect(saved.status, await saved.clone().text()).toBe(200);
        expect(await (await save(retry)).json()).toEqual(await saved.clone().json());
        expect(await saved.json()).toMatchObject({ kind: 'updated' });
        expect(
          db.prepare(`SELECT SKU FROM ${physical(f.detail.id)} ORDER BY SKU`).all(),
        ).toHaveLength(2);
        expect(receipts()).toHaveLength(before.length + 2);
      }
    } finally {
      await store.closeExecutions();
      sessions.closeRecovery();
      rm(root, { recursive: true, force: true });
    }
  },
  20000,
);
