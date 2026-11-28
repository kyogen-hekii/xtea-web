import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setImmediate } from 'node:timers/promises';
import { expect, test, vi } from 'vitest';
import { newDetail, newFunction } from '@xtea/model';
import { ProjectStore } from '@xtea/storage';
import { rowAdditionFixture } from '../../../tests/fixtures/detail-row-add';
import { headerRule } from '../../../tests/fixtures/header-tabs';
import { RuleExecution } from '../../../packages/storage/src/application-rule-execution';
import { reportTransactionFixture } from '../../../tests/fixtures/report-transactions';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import type { WorkspaceExecution } from '../../../packages/storage/src/application-workspace-execution';
import { physicalTable, quoteIdentifier } from '../../../packages/storage/src/application-store';
import { WorkspaceImage } from '../../../packages/storage/src/sqlite-workspace-image';
import { setupOwner, createStrongCredential } from './owner-credentials';
import { ProjectUsers } from './project-users';
import { RuntimeSessions } from './runtime-auth';
import { createApp } from './app';

const origin = 'http://localhost';
const rm = runtimeRootRemover();

test.each([
  ['call', 'owner'],
  ['call', 'runtime'],
  ['preview-cancel', 'owner'],
  ['scan-yield-cancel', 'owner'],
  ['scan-wait-cancel', 'owner'],
  ['script-wait-cancel', 'owner'],
  ['prompt-wait-cancel', 'owner'],
  ['post-commit-cancel', 'owner'],
  ['cancel-to-successor', 'owner'],
  ['prompt', 'owner'],
  ['prompt', 'runtime'],
  ['list', 'owner'],
  ['list', 'runtime'],
  ['conflict', 'owner'],
  ['conflict', 'runtime'],
  ['conflict-delete', 'owner'],
  ['conflict-delete-release-fault', 'owner'],
  ['epoch', 'owner'],
  ['epoch', 'runtime'],
  ['timer', 'owner'],
  ['timer', 'runtime'],
  ['repeat', 'owner'],
  ['repeat', 'runtime'],
  ['sublist', 'owner'],
  ['sublist', 'runtime'],
  ['aggregate-key', 'owner'],
  ['aggregate-key', 'runtime'],
  ['aggregate-key-cancel', 'owner'],
  ['aggregate-key-cancel', 'runtime'],
  ['aggregate-delete', 'owner'],
  ['aggregate-delete', 'runtime'],
  ['aggregate-removal', 'owner'],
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
    let now = Date.parse('2028-07-15T12:00:10Z');
    const store = new ProjectStore(root, undefined, {}, () => now);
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
      if (action === 'preview-cancel') {
        f.edit.buttons.push({ caption: 'New detail', action: 'ADD_ROW' });
        f.detail.scripts = [
          {
            id: 'holdBC',
            name: 'holdBC',
            event: 'BC',
            phase: '',
            attributes: {},
            text: `const op = instance.createTableOperator('Update','${lookup}');
            op.addKeyValue('STATE','Y'); op.setValueOf('DESCRIPTION','pending BC');
            if(op.execute()!==1) throw Error('BC UPDATE did not run');
            const dialog=session.getOptionDialog(); dialog.addOption('Continue'); dialog.request('BC wait');`,
          },
        ];
      }
      if (action === 'timer') f.child.attributes.TimerOption = 'NOW';
      if (action === 'repeat') {
        f.child.attributes.TimerOption = 'REPEAT(00:00,23:59,2)';
      }
      const keyInput =
        action === 'aggregate-key' ||
        action === 'aggregate-key-cancel' ||
        action === 'aggregate-delete' ||
        action === 'aggregate-removal';
      if (action === 'sublist' || keyInput) {
        const fn = newFunction(
          'CHILD_FORM',
          action === 'sublist' ? f.dictionary : f.header,
          action === 'sublist' ? 'XF110' : 'XF310',
        );
        if (action === 'sublist') {
          fn.attributes.InitialListing = 'T';
          fn.buttons = [
            { caption: 'Next', action: 'NEXT' },
            { caption: 'Update', action: 'UPDATE' },
          ];
        } else {
          fn.details = structuredClone(f.edit.details);
          fn.buttons = [
            { caption: 'Update', action: 'UPDATE' },
            { caption: 'Delete', action: 'DELETE' },
          ];
          if (action === 'aggregate-removal')
            fn.buttons.push({ caption: 'Remove row', action: 'REMOVE_ROW' });
        }
        f.document.functions.push(fn);
        f.edit.buttons[0]!.action = `CALL_TO_ADD(${fn.id})`;
      }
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
      if (action === 'repeat')
        f.child.scripts[0]!.text = `
        const n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
        if(n===1) instance.setErrorAndCloseFunction();
        else {
          const op=instance.createTableOperator('Update','${lookup}');
          op.addKeyValue('STATE','Y'); op.setValueOf('DESCRIPTION','wake '+n);
          if(op.execute()!==1)throw Error('tick UPDATE');
          instance.commit();
        }`;
      const promptCancel = action === 'prompt-wait-cancel';
      const prompt = action === 'prompt' || promptCancel;
      if (prompt)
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
      const scanCancel = action === 'scan-yield-cancel' || action === 'scan-wait-cancel';
      const postCommit = action === 'post-commit-cancel';
      const attachedCancel =
        scanCancel ||
        action === 'script-wait-cancel' ||
        promptCancel ||
        postCommit ||
        action === 'cancel-to-successor';
      const releaseFault = action === 'conflict-delete-release-fault';
      const cancelConflict = action === 'conflict-delete' || releaseFault;
      const conflict = action === 'conflict' || cancelConflict;
      const probe =
        action === 'conflict-delete'
          ? newFunction('READ_PENDING', f.dictionary, 'XF000')
          : undefined;
      if (probe) {
        probe.scripts = [
          {
            ...f.child.scripts[0]!,
            text: `
          const op=instance.createTableOperator('Select','${lookup}');
          op.addKeyValue('STATE','Y');
          if(!op.next()) throw Error('missing lookup row');
          instance.returnMap.put('DESCRIPTION',op.getValueOf('DESCRIPTION'));
        `,
          },
        ];
        f.document.functions.push(probe);
      }
      if (attachedCancel) {
        const write = (key: string, text: string) => `{
          const op=instance.createTableOperator('Update','${lookup}');
          op.addKeyValue('STATE','${key}'); op.setValueOf('DESCRIPTION','${text}');
          if(op.execute()!==1) throw Error('missing ${key}');
        }`;
        f.child.scripts[0]!.text = `const mode=instance.parmMap.get('MODE');
          if(mode==='checkpoint'){ ${write('C', 'committed')} instance.commit(); }
          else if(mode==='parent'){ ${write('P', 'parent pending')} }
          else {
            ${postCommit ? `${write('Y', 'child checkpoint')} instance.commit();` : ''}
            ${write('Y', 'child pending')}
            const dialog=session.getOptionDialog(); dialog.addOption('Continue'); dialog.request('child wait');
          }`;
        if (scanCancel) {
          const headerChild = newFunction('CHILD_SCAN', f.header, 'XF300');
          const scan = newDetail('scan', f.header, f.source);
          scan.attributes.InitialReadCount = '50';
          scan.attributes.InitialListing = 'T';
          scan.scripts.push({
            ...headerRule(
              `const seen=Number(instance.getVariant('rowsSeen')||0)+1;
               instance.setVariant('rowsSeen',seen);
               if(seen===${action === 'scan-wait-cancel' ? 1 : 51}) {
                 ${write('Y', 'child pending')}
                 instance.setProcessLog('pending scan write ran');
               }`,
              'AR',
              'BR()',
            ),
            id: 'child-scan-write',
          });
          headerChild.details = [scan];
          headerChild.scripts.push(
            headerRule(`${write('Y', 'summary')} instance.commit();`, 'AR', 'AS()'),
          );
          f.document.functions.push(headerChild);
          f.edit.buttons[0]!.action = `CALL_TO_ADD(${headerChild.id}) PUT_FROM(${f.header.id}.YEAR;${f.header.id}.ACCOUNT) PUT_TO(YEAR;ACCOUNT)`;
        }
      }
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
      if (
        action === 'aggregate-key' ||
        action === 'aggregate-delete' ||
        action === 'aggregate-removal'
      )
        seed(f.header.id, { ...f.key, ACCOUNT: 'B', TITLE: 'second' });
      if (action === 'aggregate-removal')
        seed(f.detail.id, { ...f.key, ACCOUNT: 'B', SKU: 'X', EDITION: '1', LABEL: 'remove me' });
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
      if (attachedCancel) {
        seed(lookup, { STATE: 'C', DESCRIPTION: 'old committed' });
        seed(lookup, { STATE: 'P', DESCRIPTION: 'old parent' });
      }
      if (scanCancel) {
        using seedDb = new DatabaseSync(join(root, project, 'data.sqlite3'));
        const source = quoteIdentifier(physicalTable(seedDb, f.document.id, f.source.id));
        seedDb.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<200)
          INSERT INTO ${source}(YEAR,ACCOUNT,CODE,VER) SELECT 2026,'A       ','Z       ',i FROM n`);
      }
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
      if (attachedCancel) {
        for (const MODE of ['checkpoint', 'parent']) {
          const response = await send(f.child.id + '/start', {
            requestId: randomUUID(),
            definitionRevision: 1,
            parameters: { MODE },
          });
          expect(response.status, await response.clone().text()).toBe(200);
          expect(await response.json()).toMatchObject({
            status: 'completed',
            commits: MODE === 'checkpoint' ? 1 : 0,
          });
        }
      }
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
      if (action === 'preview-cancel') {
        expect(
          (await send(path + '/close', {}, { 'x-xtea-aggregate-owner': offer.frameId })).status,
        ).toBe(200);
        const started = await send(f.edit.id + '/start', {
          parameters: f.key,
          definitionRevision: 1,
          requestId: randomUUID(),
        });
        expect(started.status, await started.clone().text()).toBe(200);
        const run = await started.json();
        expect(run.pending?.dialog.kind, JSON.stringify(run)).toBe('aggregate');
        const snapshot = run.pending.dialog.snapshot;
        const route = 'runs/' + run.id;
        const preview = await send(route + '/reply', {
          stepId: run.pending.stepId,
          action: 'aggregateRow',
          values: {},
          row: { rowId: randomUUID(), version: 1, values: {} },
          aggregate: {
            ...draft,
            key: snapshot.header.key,
            revision: snapshot.revision,
            definitionRevision: 1,
            offerRevision: snapshot.offerRevision,
          },
        });
        expect(preview.status, await preview.clone().text()).toBe(200);
        const waiting = await preview.json();
        expect(waiting).toMatchObject({
          status: 'waiting',
          pending: { dialog: { title: 'BC wait' } },
        });
        expect(rows()).toEqual([{ DESCRIPTION: 'seed' }]);
        const accepted = await send(route + '/reply', {
          stepId: waiting.pending.stepId,
          choice: 0,
          values: {},
        });
        expect(accepted.status, await accepted.clone().text()).toBe(200);
        const editor = await accepted.json();
        expect(editor).toMatchObject({
          status: 'waiting',
          pending: { dialog: { kind: 'aggregate' } },
        });
        expect(editor.pending.dialog.message).toBe('');
        const exit = await send(route + '/reply', {
          stepId: editor.pending.stepId,
          cancel: true,
          values: {},
        });
        expect(exit.status, await exit.clone().text()).toBe(200);
        expect(await exit.json()).toMatchObject({ status: 'completed', commits: 0 });
        const ended = await app.request(base + 'session', {
          method: 'DELETE',
          headers,
          body: '{}',
        });
        expect(ended.ok, await ended.text()).toBe(true);
        expect(rows()).toEqual([{ DESCRIPTION: 'seed' }]);
        return;
      }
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
      const start = prompt
        ? { action: 'prompt', source: f.header.id + '.TITLE', frameId: offer.frameId, draft }
        : { action: 'call', button: 0, draft };
      const startAttempt = randomUUID();
      if (conflict) db.exec(`UPDATE ${physical(lookup)} SET DESCRIPTION='peer'`);
      const request = await operation(
        start,
        startAttempt,
        intent && { 'x-xtea-detached-request': intent.attemptId },
      );
      expect(request.status, await request.clone().text()).toBe(conflict ? 409 : 200);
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
      if (attachedCancel) {
        const { child } = await request.json();
        const childCommits = postCommit ? 1 : 0;
        expect(child).toMatchObject({
          status: 'waiting',
          commits: childCommits,
          pending: { dialog: { kind: scanCancel ? 'headerRead' : 'option' } },
        });
        expect(before).toHaveLength(1);
        const childReceipts = receipts();
        expect(childReceipts).toEqual(
          postCommit ? [...before, expect.objectContaining({ id: expect.any(String) })] : before,
        );
        const runPath = 'runs/' + child.id;
        const cancel = () => app.request(base + runPath, { method: 'DELETE', headers, body: '{}' });
        let stopped: Response;
        if (action === 'scan-yield-cancel') {
          let stopping: Promise<Response> | undefined;
          const original = RuleExecution.prototype.evaluateAsync;
          const evaluate = vi
            .spyOn(RuleExecution.prototype, 'evaluateAsync')
            .mockImplementation(function (this: RuleExecution, ...args) {
              if (!stopping && args[0].id === f.source.id && args[3] === 'BR' && args[9] === 'ROW')
                stopping = setImmediate().then(cancel);
              return original.apply(this, args);
            });
          try {
            const readAll = await send(runPath + '/reply', {
              stepId: child.pending.stepId,
              choice: 2,
              values: {},
            });
            expect(stopping).toBeDefined();
            stopped = (await stopping)!;
            expect(readAll.status, await readAll.clone().text()).toBe(200);
            const result = await readAll.json();
            expect(result).toMatchObject({ status: 'cancelled', commits: 0 });
            expect(result.pending).toBeUndefined();
            expect(
              evaluate.mock.calls.some(
                ([, , , event, phase]) => event === 'AR' && phase === 'AS()',
              ),
            ).toBe(false);
          } finally {
            evaluate.mockRestore();
          }
        } else stopped = await cancel();
        expect(stopped.status, await stopped.clone().text()).toBe(200);
        expect(await stopped.json()).toMatchObject({
          status: 'cancelled',
          commits: childCommits,
          ...(scanCancel && { logs: expect.arrayContaining(['pending scan write ran']) }),
        });
        const lookupRows = () =>
          db.prepare(`SELECT STATE,DESCRIPTION FROM ${physical(lookup)} ORDER BY STATE`).all();
        const initial = [
          { STATE: 'C', DESCRIPTION: 'committed' },
          { STATE: 'P', DESCRIPTION: postCommit ? 'parent pending' : 'old parent' },
          { STATE: 'Y', DESCRIPTION: postCommit ? 'child checkpoint' : 'seed' },
        ];
        expect(lookupRows()).toEqual(initial);
        expect(receipts()).toEqual(childReceipts);
        if (action === 'cancel-to-successor') {
          // Like the switch UI, do not send a row-add finish or close first.
          const successor = await send(f.child.id + '/start', {
            requestId: randomUUID(),
            definitionRevision: 1,
            parameters: { MODE: 'parent' },
          });
          expect(successor.status, await successor.clone().text()).toBe(200);
          expect(successor.headers.get('x-xtea-session-id')).toBe(
            opened.headers.get('x-xtea-session-id'),
          );
          expect(await successor.json()).toMatchObject({ status: 'completed', commits: 0 });
          expect(receipts()).toEqual(childReceipts);
          expect(lookupRows()).toEqual(initial);
          return;
        }
        const finished = await operation({ action: 'finish', executionId: child.id });
        expect(finished.status, await finished.clone().text()).toBe(200);
        expect(await finished.json()).toMatchObject({ draft });
        expect(db.prepare(`SELECT * FROM ${physical(f.detail.id)}`).all()).toEqual([]);
        const end = await app.request(base + 'session', { method: 'DELETE', headers, body: '{}' });
        expect(end.status, await end.clone().text()).toBe(200);
        expect(lookupRows()).toEqual([
          initial[0],
          { STATE: 'P', DESCRIPTION: 'parent pending' },
          initial[2],
        ]);
        expect(receipts()).toEqual([
          ...childReceipts,
          expect.objectContaining({ id: expect.any(String) }),
        ]);
        return;
      }
      if (formChild) {
        const { child } = await request.json();
        // XF310.java:2367–2373 calls the child normally. XF110.java:427–450,
        // 1276–1289 displays Main first and enters SubList only on NEXT.
        const kind =
          action === 'XF110'
            ? 'batch'
            : action === 'XF200'
              ? 'record'
              : action === 'XF300'
                ? 'header'
                : 'aggregate';
        expect(child, JSON.stringify(child)).toMatchObject({
          status: 'waiting',
          pending: {
            dialog: {
              kind,
              ...(action === 'XF110' && {
                stage: 'main',
                selected: [],
                buttons: expect.arrayContaining([
                  expect.objectContaining({ action: 'NEXT', enabled: true }),
                ]),
              }),
            },
          },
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
      if (action === 'repeat' || action === 'sublist' || keyInput) {
        let { child } = await request.json();
        expect(child).toMatchObject({ status: 'waiting' });
        if (intent) {
          const confirmed = await send('session-recovery/confirm', {
            attemptId: intent.attemptId,
            runId: child.id,
          });
          expect(confirmed.status, await confirmed.clone().text()).toBe(200);
        }
        const runPath = 'runs/' + child.id;
        const rawReply = (input: object, stepId = child.pending.stepId, extra = {}) =>
          send(runPath + '/reply', { stepId, values: {}, ...input }, extra);
        const reply = async (input: object) => {
          const response = await rawReply(input);
          expect(response.status, await response.clone().text()).toBe(200);
          child = await response.json();
          return child;
        };
        const finish = () => operation({ action: 'finish', executionId: child.id });
        if (action === 'repeat') {
          expect(child.pending.dialog.kind).toBe('timerConsole');
          await reply({ choice: 0, values: { repeat: true, runNow: false, runOnOffDays: true } });
          const due = child.console.schedule;
          now = due.target + 1;
          expect(
            await reply({ choice: 2, values: { target: due.target, generation: due.generation } }),
          ).toMatchObject({ status: 'completed', commits: 0 });
          const run = (
            Reflect.get(store, 'executions') as Map<string, { execution: WorkspaceExecution }>
          ).get(child.id)!.execution;
          expect(run.hasDetachedTimer).toBe(true);
          now += 180_000;
          // The child has handed off, but the unconsumed parent still reserves its turn.
          expect(
            (
              await send(f.edit.id + '/start', {
                parameters: f.key,
                requestId: randomUUID(),
                definitionRevision: 1,
              })
            ).status,
          ).toBe(409);
          await new Promise((resolve) => setTimeout(resolve, 1100));
          expect(rows()).toEqual([{ DESCRIPTION: 'seed' }]);
          const finished = await finish();
          expect(finished.status, await finished.clone().text()).toBe(200);
          const closed = await send(
            path + '/close',
            {},
            { 'x-xtea-aggregate-owner': offer.frameId },
          );
          expect(closed.status, await closed.clone().text()).toBe(200);
          await expect.poll(rows, { timeout: 4000 }).toEqual([{ DESCRIPTION: 'wake 2' }]);
          expect(receipts()).toHaveLength(before.length + 1);
          const end = await app.request(base + 'session', {
            method: 'DELETE',
            headers,
            body: '{}',
          });
          expect(end.status, await end.clone().text()).toBe(200);
          expect(run.hasDetachedTimer).toBe(false);
          const ended = receipts(); // End can issue its own settlement receipt.
          now += 180_000;
          await new Promise((resolve) => setTimeout(resolve, 1100));
          expect(rows()).toEqual([{ DESCRIPTION: 'wake 2' }]);
          expect(receipts()).toEqual(ended);
          return;
        }
        if (action === 'sublist') {
          expect(child.pending.dialog).toMatchObject({
            page: { records: [expect.objectContaining({ key: { STATE: 'Y' } })] },
          });
          const { key, revision } = child.pending.dialog.page.records[0];
          expect(
            (
              await rawReply({
                action: 'batchButton',
                source: '0',
                selections: [{ key, revision: '0'.repeat(64) }],
              })
            ).ok,
          ).toBe(false);
          await reply({ action: 'batchButton', source: '0', selections: [{ key, revision }] });
          expect(child.pending.dialog).toMatchObject({ kind: 'batch', stage: 'edit' });
          const edit = {
            key,
            revision: child.pending.dialog.rows[0].revision,
            values: { [lookup + '.DESCRIPTION']: 'batch update' },
          };
          await reply({ action: 'batchCheck', edits: [edit] });
          expect(child.pending.dialog).toMatchObject({ kind: 'batch', stage: 'edit' });
          expect(rows()).toEqual([{ DESCRIPTION: 'seed' }]);
          expect(receipts()).toHaveLength(before.length + 1); // Native CHECK checkpoint, no DML.
          const step = child.pending.stepId;
          const update = { action: 'batchButton', source: '1' };
          const completed = await reply(update);
          expect(completed).toMatchObject({ status: 'completed', result: { RETURN_CODE: '20' } });
          expect(await (await rawReply(update, step)).json()).toEqual(completed);
          expect(rows()).toEqual([{ DESCRIPTION: 'batch update' }]);
          expect(receipts()).toHaveLength(before.length + 2);
        } else {
          expect(child.pending.dialog).toMatchObject({ kind: 'input' });
          const step = child.pending.stepId;
          expect((await rawReply({ values: { NOT_OFFERED: 'A' } })).status).toBe(422);
          expect((await rawReply({ values: { ACCOUNT: 'A', YEAR: '' } })).status).toBe(422);
          expect((await rawReply({ values: f.key }, step, { 'x-xtea-tab': randomUUID() })).ok).toBe(
            false,
          );
          await reply({ values: { ...f.key, ACCOUNT: 'missing' } });
          expect(child.pending.dialog).toMatchObject({
            kind: 'input',
            fields: expect.arrayContaining([
              expect.objectContaining({ key: 'ACCOUNT', value: 'missing' }),
            ]),
          });
          expect((await rawReply({ values: f.key }, step)).status).toBe(409);
          if (action === 'aggregate-key-cancel') {
            const cancelled = await reply({ cancel: true });
            expect(cancelled).toMatchObject({ status: 'completed', result: { RETURN_CODE: '01' } });
            const finished = await finish();
            expect(finished.status, await finished.clone().text()).toBe(200);
            expect(receipts()).toEqual(before);
            return;
          }
          const second = { ...f.key, ACCOUNT: 'B' };
          await reply({ values: second });
          expect(child.pending.dialog).toMatchObject({
            kind: 'aggregate',
            snapshot: { header: { key: second } },
          });
          if (action === 'aggregate-removal') {
            const snapshot = child.pending.dialog.snapshot;
            expect(snapshot.rows).toHaveLength(1);
            const row = snapshot.rows[0]!;
            const removal = {
              action: 'aggregateRemove',
              rowIndex: 0,
              aggregate: {
                key: second,
                definitionRevision: 1,
                revision: snapshot.revision,
                offerRevision: snapshot.offerRevision,
                header: {},
                rows: [{ operation: 'update', key: row.key, revision: row.revision, values: {} }],
              },
            };
            const removeRow = (source?: string) =>
              send(runPath + '/reply', { stepId: child.pending.stepId, ...removal, source });
            expect((await removeRow('0')).status).toBe(422);
            const removing = await removeRow();
            expect(removing.status, await removing.clone().text()).toBe(200);
            child = await removing.json();
            expect(child.pending.dialog.kind).toBe('aggregateRemovalApproval');
            const { stepId, dialog } = child.pending;
            const approval = {
              stepId,
              approvalId: dialog.approvalId,
              revision: dialog.revision,
              approve: true,
            };
            const approved = await send(runPath + '/reply', approval);
            expect(approved.status, await approved.clone().text()).toBe(200);
            child = await approved.json();
            expect(child.pending.dialog).toMatchObject({
              kind: 'aggregate',
              input: { rows: [{ operation: 'delete', key: row.key }] },
            });
            expect(await (await send(runPath + '/reply', approval)).json()).toEqual(child);
            expect(receipts()).toHaveLength(before.length + 1); // Automatic CHECK, no DELETE DML.
            expect(db.prepare(`SELECT LABEL FROM ${physical(f.detail.id)}`).get()?.LABEL).toBe(
              'remove me',
            );
            await reply({ action: 'delete', source: '1', aggregate: child.pending.dialog.input });
            expect(child.pending.dialog.title).toBe('見出し削除の確認');
            await reply({ choice: 0 });
            expect(child).toMatchObject({ status: 'completed', result: { RETURN_CODE: '30' } });
            expect(db.prepare(`SELECT LABEL FROM ${physical(f.detail.id)}`).all()).toEqual([]);
            expect(receipts()).toHaveLength(before.length + 2);
            expect((await finish()).status).toBe(200);
            return;
          }
          if (action === 'aggregate-delete') {
            const staleStep = child.pending.stepId;
            await reply({ action: 'aggregateReload' });
            const snapshot = child.pending.dialog.snapshot;
            expect(snapshot.header.key).toEqual(second);
            expect(receipts()).toEqual(before);
            const remove = {
              action: 'delete',
              source: '1',
              aggregate: {
                key: second,
                definitionRevision: 1,
                revision: snapshot.revision,
                offerRevision: snapshot.offerRevision,
                header: {},
                rows: [],
              },
            };
            expect((await rawReply(remove, staleStep)).status).toBe(409);
            await reply(remove);
            expect(child.pending.dialog.kind).toBe('option');
            expect((await rawReply({ choice: 9 })).status).toBe(422);
            await reply({ choice: 1 });
            expect(child.pending.dialog.kind).toBe('aggregate');
            expect(receipts()).toEqual(before);
            await reply(remove);
            const confirming = child.pending.stepId;
            const deleted = await reply({ choice: 0 });
            expect(deleted).toMatchObject({ status: 'completed', result: { RETURN_CODE: '30' } });
            expect(await (await rawReply({ choice: 0 }, confirming)).json()).toEqual(deleted);
            expect(receipts()).toHaveLength(before.length + 1);
            expect(db.prepare(`SELECT TITLE FROM ${physical(f.header.id)}`).all()).toEqual([
              { TITLE: 'original' },
            ]);
            expect((await finish()).status).toBe(200);
            return;
          }
          const snapshot = child.pending.dialog.snapshot;
          const save = {
            action: 'save',
            aggregate: {
              key: snapshot.header.key,
              definitionRevision: 1,
              revision: snapshot.revision,
              offerRevision: snapshot.offerRevision,
              header: { TITLE: 'edited' },
              rows: [],
            },
          };
          const saveStep = child.pending.stepId;
          const completed = await reply(save);
          expect(completed, JSON.stringify(completed)).toMatchObject({
            status: 'completed',
            result: { RETURN_CODE: '20' },
          });
          expect(await (await rawReply(save, saveStep)).json()).toEqual(completed);
          expect(
            db.prepare(`SELECT TITLE FROM ${physical(f.header.id)} ORDER BY ACCOUNT`).all(),
          ).toEqual([{ TITLE: 'original' }, { TITLE: 'edited' }]);
          expect(receipts()).toHaveLength(before.length + 1);
        }
        const finished = await finish();
        expect(finished.status, await finished.clone().text()).toBe(200);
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
      if (conflict) {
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
        if (cancelConflict) {
          const sessionId = opened.headers.get('x-xtea-session-id');
          expect(sessionId).toBeTruthy();
          const scope = WorkspaceImage.prototype.scope;
          const missingSavepoint = 'missing_conflict_savepoint';
          let failedRelease = false;
          const release = releaseFault
            ? vi.spyOn(WorkspaceImage.prototype, 'scope').mockImplementation(function (
                this: WorkspaceImage,
                operation,
                name,
              ) {
                if (!failedRelease && operation === 'release') {
                  failedRelease = true;
                  // Run the real SQLite RELEASE against a nonexistent savepoint.
                  return scope.call(this, operation, missingSavepoint);
                }
                return scope.call(this, operation, name);
              })
            : undefined;
          let retiredState;
          try {
            const retired = await app.request(base + 'runs/' + child.id, {
              method: 'DELETE',
              headers,
              body: '{}',
            });
            expect(retired.status, await retired.clone().text()).toBe(200);
            retiredState = await retired.json();
          } finally {
            release?.mockRestore();
          }
          if (releaseFault) expect(failedRelease).toBe(true);
          expect(retiredState).toMatchObject({
            status: releaseFault ? 'failed' : 'cancelled',
            commits: 0,
          });
          expect(retiredState.checkpointConflict).toBeUndefined();
          if (releaseFault) {
            expect(retiredState.error).toContain('no such savepoint: scope_' + missingSavepoint);
            expect(retiredState.result).toBeUndefined();
            expect(receipts()).toEqual(before);
            expect(rows()).toEqual([{ DESCRIPTION: 'peer' }]);
            return;
          }
          // Conflict retirement keeps the row-add reservation until Finish,
          // even across a repeated DELETE (unlike an ordinary child cancel).
          const startProbe = () =>
            send(probe!.id + '/start', {
              requestId: randomUUID(),
              definitionRevision: 1,
              parameters: {},
            });
          expect((await startProbe()).status).toBe(409);
          const again = await app.request(base + 'runs/' + child.id, {
            method: 'DELETE',
            headers,
            body: '{}',
          });
          expect(again.status, await again.clone().text()).toBe(200);
          expect((await startProbe()).status).toBe(409);
          const finished = await operation({ action: 'finish', executionId: child.id });
          expect(finished.status, await finished.clone().text()).toBe(200);
          expect(await finished.json()).toMatchObject({ draft });
          expect(
            await (
              await send('runs/' + child.id + '/checkpoint/retry', {
                checkpointId: child.checkpointConflict.checkpointId,
                retryId: randomUUID(),
              })
            ).status,
          ).toBe(409);
          const observed = await send(probe!.id + '/start', {
            requestId: randomUUID(),
            definitionRevision: 1,
            parameters: {},
          });
          expect(observed.status, await observed.clone().text()).toBe(200);
          expect(observed.headers.get('x-xtea-session-id')).toBe(sessionId);
          expect(await observed.json()).toMatchObject({
            status: 'completed',
            commits: 0,
            result: { DESCRIPTION: 'durable child' },
          });
          expect(rows()).toEqual([{ DESCRIPTION: 'peer' }]);
          expect(receipts()).toEqual(before);
          return;
        }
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
      try {
        const closing = store.closeExecutions();
        if (action === 'conflict-delete-release-fault')
          await expect(closing).rejects.toThrow('disposal failed');
        else await closing;
      } finally {
        sessions.closeRecovery();
        rm(root, { recursive: true, force: true });
      }
    }
  },
  20000,
);
