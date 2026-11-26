import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { executionFixture } from '../../../tests/fixtures/execution';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { createApp } from './app';
import { createStrongCredential, setupOwner } from './owner-credentials';
import { ProjectUsers } from './project-users';
import { RuntimeSessions } from './runtime-auth';

const rm = runtimeRootRemover();
const origin = 'http://localhost';
const password = 'workspace dialog test password';

test.each(['owner', 'runtime'] as const)(
  'U1 switched nested script dialogs (%s)',
  async (role) => {
    const directory = mkdtempSync(join(tmpdir(), 'xtea-dialog-'));
    const store = new ProjectStore(directory);
    const sessions = new RuntimeSessions(store);
    store.enableSessionWorkspaceRoots();
    try {
      const f = executionFixture('Dialog');
      f.root.scripts[0]!.text = `
      function insert(id) {
        const op = instance.createTableOperator('Insert', '${f.table.id}');
        op.setValueOf('ID', id); op.setValueOf('COUNT', id);
        if (op.execute() !== 1) throw Error('parent INSERT did not run');
      }
      if (instance.parmMap.get('VERIFY')) {
        for (const id of [1,2]) {
          const op = instance.createTableOperator('Select', '${f.table.id}');
          op.addKeyValue('ID', id); instance.returnMap.put('ROW'+id, op.next());
        }
      } else if (instance.parmMap.get('EXCHANGE')) {
        insert(1);
        const dialog = session.getInputDialog();
        const field = dialog.addField('Candidate', 'ALPHA', 0, 'value');
        field.setSize(30);
        const flag = dialog.addField('Flag', 'CHECKBOX', 1, 'flag');
        flag.setValue(false);
        field.setPrompter('${f.child.id}', 'value', 'CANDIDATE', 'BAD', 'flag');
        if (dialog.request('Exchange') !== 0) throw Error('unexpected cancellation');
        instance.commit();
        instance.returnMap.put('DRAFT', field.getValue());
      } else {
        instance.parmMap.put('BEFORE', 'one');
        instance.callFunction('${f.child.id}');
        instance.returnMap.put('PARENT_TAIL', instance.parmMap.get('BEFORE'));
      }
    `;
      f.child.scripts[0]!.text = `
      if (instance.parmMap.containsKey('CANDIDATE')) {
        const op = instance.createTableOperator('Insert', '${f.table.id}');
        op.setValueOf('ID', 2); op.setValueOf('COUNT', 2); op.execute();
        instance.returnMap.put('BAD', { invalid: true });
      } else if (instance.parmMap.get('PEER')) {
        instance.returnMap.put('PEER', session.getSessionID());
      } else {
        const option = session.getOptionDialog();
        option.addOption('Acknowledge');
        if (option.request('Message') !== 0) throw Error('unexpected choice');
        const dialog = session.getInputDialog();
        const field = dialog.addField('Value', 'KANJI');
        if (dialog.request('Input') !== 0) throw Error('unexpected cancellation');
        instance.returnMap.put('VALUE', field.getValue());
        const checks = session.getCheckListDialog();
        checks.addRow('A', 'Alpha', false); checks.addRow('B', 'Beta', true);
        if (checks.request('Choices') !== 0) throw Error('unexpected checklist cancellation');
        instance.returnMap.put('CHECKED', checks.getListSelected());
        instance.returnMap.put('SID', session.getSessionID());
      }
    `;
      const project = store.create({ name: 'Dialog workspace' }).id;
      store.saveApplication(project, 0, f.definition);
      store.applyApplication(project, 1, f.document.id);
      await setupOwner(directory, 'owner', password);
      new ProjectUsers(directory).create(
        project,
        {
          id: 'alice',
          name: 'Alice',
          email: '',
          employeeNumber: '',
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
          body: JSON.stringify(
            role === 'owner' ? { id: 'owner', password } : { project, id: 'alice', password },
          ),
        },
      );
      expect(login.status).toBe(200);
      const lifetime = (await login.json()).runtimeLifetime;
      const path = `${origin}/api/projects/${project}/execute/`;
      const client = () => {
        const headers = {
          origin,
          'content-type': 'application/json',
          'x-xtea-tab': randomUUID(),
          cookie:
            login.headers.get('set-cookie')!.split(';')[0]! + '; xtea-runtime=' + randomUUID(),
          ...(lifetime && { 'x-xtea-runtime-lifetime': lifetime }),
        };
        return (route: string, body?: object) =>
          app.request(path + route, {
            method: body ? 'POST' : 'GET',
            headers,
            ...(body && { body: JSON.stringify(body) }),
          });
      };
      const send = client(),
        peer = client();
      const request = (parameters: object) => ({
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters,
      });
      const json = async (response: Response) => {
        expect(response.status, await response.clone().text()).toBe(200);
        return response.json();
      };
      const opened = await json(await send(f.root.id + '/start', request({})));
      expect(opened).toMatchObject({
        status: 'waiting',
        commits: 0,
        pending: { dialog: { title: 'Message', kind: 'option' } },
      });
      const run = 'runs/' + opened.id;
      const option = { stepId: opened.pending.stepId, choice: 0, values: {} };
      expect((await peer(run + '/reply', option)).status).toBe(404);
      expect((await send(run + '/reply', { ...option, choice: 1 })).status).toBe(422);
      expect(await json(await send(run))).toEqual(opened);
      const other = await json(await peer(f.child.id + '/start', request({ PEER: true })));
      expect(other).toMatchObject({
        status: 'completed',
        commits: 0,
        result: { PEER: expect.any(String) },
      });
      const input = await json(await send(run + '/reply', option));
      expect(input).toMatchObject({
        status: 'waiting',
        commits: 0,
        pending: { dialog: { title: 'Input', kind: 'input' } },
      });
      expect(await json(await send(run + '/reply', option))).toEqual(input);
      expect((await send(run + '/reply', { ...option, cancel: true })).status).toBe(409);
      const entered = { stepId: input.pending.stepId, values: { '0': 'one value' } };
      expect((await send(run + '/reply', { ...entered, values: { OTHER: 'bad' } })).status).toBe(
        422,
      );
      const checklist = await json(await send(run + '/reply', entered));
      expect(checklist.pending.dialog).toMatchObject({
        kind: 'checklist',
        title: 'Choices',
        rows: [
          { key: 'A', label: 'Alpha', selected: false },
          { key: 'B', label: 'Beta', selected: true },
        ],
      });
      const checked = { stepId: checklist.pending.stepId, values: {}, checked: ['B', 'A'] };
      expect((await send(run + '/reply', { ...checked, checked: ['B', 'B'] })).status).toBe(422);
      expect((await send(run + '/reply', { ...checked, checked: ['forged'] })).status).toBe(422);
      expect(await json(await send(run))).toEqual(checklist);
      const done = await json(await send(run + '/reply', checked));
      expect(done).toMatchObject({
        status: 'completed',
        commits: 0,
        result: { VALUE: 'one value', CHECKED: 'A;B', PARENT_TAIL: 'one', SID: expect.any(String) },
      });
      expect(done.result.SID).not.toBe(other.result.PEER);
      expect(await json(await send(run + '/reply', checked))).toEqual(done);

      const exchange = await json(await send(f.root.id + '/start', request({ EXCHANGE: true })));
      expect(exchange).toMatchObject({
        status: 'waiting',
        pending: { dialog: { title: 'Exchange' } },
      });
      const reply = 'runs/' + exchange.id + '/reply';
      const candidate = {
        stepId: exchange.pending.stepId,
        action: 'inputPrompt',
        source: '0',
        values: { '0': 'accepted draft' },
      };
      const refused = await json(await send(reply, candidate));
      expect(refused).toMatchObject({
        status: 'waiting',
        commits: 0,
        pending: {
          dialog: {
            title: 'Exchange',
            message: expect.stringContaining('候補の呼出を終了しました'),
          },
        },
      });
      expect(refused.pending.stepId).not.toBe(exchange.pending.stepId);
      expect(await json(await send(reply, candidate))).toEqual(refused);
      const committed = await json(
        await send(reply, { stepId: refused.pending.stepId, values: {} }),
      );
      expect(committed).toMatchObject({
        status: 'completed',
        commits: 1,
        result: { DRAFT: 'accepted draft' },
      });
      expect(
        await json(await client()(f.root.id + '/start', request({ VERIFY: true }))),
      ).toMatchObject({
        status: 'completed',
        result: { ROW1: true, ROW2: false },
      });
    } finally {
      await store.closeExecutions();
      sessions.closeRecovery();
      rm(directory, { recursive: true, force: true });
    }
  },
  20000,
);
