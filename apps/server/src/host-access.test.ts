import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { executionFixture } from '../../../tests/fixtures/execution';
import { startHostSmtp } from '../../../tests/fixtures/host-smtp-fixture';
import { loginOwner } from '../../../tests/fixtures/owner-auth';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { setupOwner, createStrongCredential } from './owner-credentials';
import { ProjectUsers } from './project-users';
import { createApp } from './app';
const remove = runtimeRootRemover();
const origin = 'http://localhost';
function request(method: string, cookie = '', body?: unknown, lifetime?: string) {
  return {
    method,
    headers: {
      origin,
      cookie,
      ...(lifetime ? { 'x-xtea-runtime-lifetime': lifetime } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
}
function root() {
  mkdirSync(resolve('.scratch'), { recursive: true });
  return mkdtempSync(join(resolve('.scratch'), 's26-host-'));
}
const executable = realpathSync.native(process.execPath),
  program = resolve('tests/fixtures/host-program.mjs');
const command = JSON.stringify(`fixture-program ${program} integration`);

test('a revoked owner with a held policy body cannot widen the policy; cross-origin writes fail', async () => {
  const directory = root(),
    store = new ProjectStore(directory);
  try {
    await setupOwner(directory, 'owner', 'owner password');
    const id = store.create({ name: 'Policy revocation' }).id;
    const app = createApp(store, [origin]),
      owner = await loginOwner(app, 'owner', 'owner password');
    const path = `${origin}/api/projects/${id}/host-access`;
    const input = {
      revision: 0,
      policy: { programs: [executable], destinations: [], folders: [] },
    };
    const foreign = request('PUT', owner.cookie, input);
    foreign.headers.origin = 'https://foreign.test';
    expect((await app.request(path, foreign)).status).toBe(403);
    let reading!: () => void, release!: () => void;
    const consumed = new Promise<void>((done) => {
      reading = done;
    });
    const released = new Promise<void>((done) => {
      release = done;
    });
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          reading();
          await released;
          controller.enqueue(Buffer.from(JSON.stringify(input)));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const pending = app.request(
      new Request(path, {
        ...request('PUT', owner.cookie),
        headers: { origin, cookie: owner.cookie, 'content-type': 'application/json' },
        body,
        duplex: 'half',
      } as RequestInit & { duplex: 'half' }),
    );
    await consumed;
    expect(
      (await app.request(origin + '/api/auth/logout', request('POST', owner.cookie, {}))).status,
    ).toBe(200);
    release();
    expect((await pending).status).toBe(401);
    expect(store.hostAccess.read(id)).toMatchObject({
      revision: 0,
      policy: { programs: [], folders: [], destinations: [] },
    });
  } finally {
    await store.closeExecutions();
    remove(directory, { recursive: true, force: true });
  }
});

test('program timeout returns empty and a visible diagnostic without consuming the guest CPU budget', async () => {
  const directory = root(),
    store = new ProjectStore(directory);
  try {
    const id = store.create({ name: 'Bounded program' }).id,
      f = executionFixture('BoundedProgram');
    f.root.scripts[0]!.text = `var value=session.executeProgram(${JSON.stringify(`${executable} ${program} timeout`)});instance.returnMap.put('EMPTY',value==='');instance.returnMap.put('CONTINUED','yes');`;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    store.hostAccess.write(
      id,
      0,
      { programs: [executable], destinations: [], folders: [] },
      'owner',
    );
    const state = await store.startExecution(
      id,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(state.status, state.error).toBe('completed');
    expect(state.result).toMatchObject({ EMPTY: true, CONTINUED: 'yes' });
    expect(store.hostFeedback(id, 'owner')).toEqual([
      expect.objectContaining({ kind: 'message', message: expect.stringContaining('ETIMEDOUT') }),
    ]);
  } finally {
    await store.closeExecutions();
    remove(directory, { recursive: true, force: true });
  }
}, 15000);

test.each([false, true])(
  'owner and admitted runtime execute shared root/nested/rule adapter; imported=%s',
  async (imported) => {
    const directory = root(),
      store = new ProjectStore(directory);
    let smtp: Awaited<ReturnType<typeof startHostSmtp>> | undefined;
    try {
      smtp = await startHostSmtp(directory);
      await setupOwner(directory, 'owner', 'owner password');
      const f = executionFixture('HostBoundary');
      f.document.attributes = {
        SmtpHost: '127.0.0.1',
        SmtpPort: String(smtp.port),
        SmtpUser: 'fixture-user',
        SmtpPassword: 'fixture-password',
      };
      const simpleMail = (subject: string) =>
        `session.sendMail('from@example.test','to@example.test','cc@example.test','${subject}','本文');`;
      const rule = `session.setAttribute('RULE',session.executeProgram(${command}));session.sendMail('from@example.test','to@example.test','','rule','本文',session.getFileFolder()+'/mail.bin','資料.bin','iso-2022-jp');`;
      const child = `instance.returnMap.put('CHILD',session.executeProgram(${command})); session.browseFile('https://example.test/manual'); session.editFile(${JSON.stringify(join(directory, 'delivery.txt'))});`;
      const main = `session.setAttribute('ROOT',session.executeProgram(${command})); var op=instance.createTableEvaluator('HostBoundary_Rows');op.setValueOf('HostBoundary_Rows_ID',instance.parmMap.get('ID'));op.setValueOf('HostBoundary_Rows_COUNT',1);op.insert(); instance.callFunction('HostBoundary_Child');instance.returnMap.put('ROOT',session.getAttribute('ROOT'));instance.returnMap.put('RULE',session.getAttribute('RULE'));instance.commit();`;
      f.root.scripts[0]!.text = main + simpleMail('root');
      f.child.scripts[0]!.text = child + simpleMail('child');
      f.table.scripts.push({
        id: 'host-rule',
        name: 'host-rule',
        event: 'BC',
        phase: 'BR()',
        attributes: {},
        text: rule,
      });
      let id: string;
      if (imported) {
        const escape = (text: string) =>
          text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
        const xml = `<System Name="Imported host boundary" SmtpHost="127.0.0.1" SmtpPort="${smtp.port}" SmtpUser="fixture-user" SmtpPassword="fixture-password"><Table ID="HostBoundary_Rows" Name="Rows"><Field ID="ID" Name="ID" Type="INTEGER" Size="8" Nullable="F"/><Field ID="COUNT" Name="Count" Type="INTEGER" Size="8" Nullable="F"/><Key Type="PK" Fields="ID"/><Script Name="host-rule" EventP="BC" EventR="BR()"><![CDATA[${rule}]]></Script></Table><Function ID="HostBoundary_Start" Name="Start" Type="XF000" Script="${escape(main + simpleMail('root'))}"/><Function ID="HostBoundary_Child" Name="Child" Type="XF000" Script="${escape(child + simpleMail('child'))}"/><Menu ID="MAIN" Name="Main"><Option FunctionID="HostBoundary_Start"/></Menu></System>`;
        id = store.importLegacy({
          name: 'Imported external access',
          files: [{ name: 'host.xeaf', base64: Buffer.from(xml).toString('base64') }],
        }).id;
        const state = store.application(id),
          document = state.definition.documents[0]!;
        // Imported menu syntax varies by Driver version; the canonical editor can set
        // the same grants without rewriting any script or platform behavior.
        document.menus = [{ id: 'MAIN', name: 'Main', functions: ['HostBoundary_Start'] }];
        store.saveApplication(id, state.revision, state.definition);
        store.applyApplication(id, state.revision + 1, document.id);
      } else {
        id = store.create({ name: 'Authored external access' }).id;
        store.saveApplication(id, 0, f.definition);
        store.applyApplication(id, 1, f.document.id);
      }
      store.putWorkspaceFile(id, 0, 'mail.bin', Buffer.from([0, 255, 42]).toString('base64'));
      writeFileSync(join(directory, 'delivery.txt'), 'browser file');
      const app = createApp(store, [origin]),
        owner = await loginOwner(app, 'owner', 'owner password');
      const policyPath = `${origin}/api/projects/${id}/host-access`;
      expect((await app.request(policyPath, request('GET'))).status).toBe(401);
      expect(
        await (await app.request(policyPath, request('GET', owner.cookie))).json(),
      ).toMatchObject({ revision: 0, policy: { programs: [], destinations: [], folders: [] } });
      const policy = {
        programs: ['fixture-program => ' + executable],
        destinations: ['https://example.test', `smtp://127.0.0.1:${smtp.port}`],
        folders: [directory],
      };
      expect(
        (await app.request(policyPath, request('PUT', owner.cookie, { revision: 0, policy })))
          .status,
      ).toBe(200);
      expect(
        (await app.request(policyPath, request('PUT', owner.cookie, { revision: 0, policy })))
          .status,
      ).toBe(409);
      await new ProjectUsers(directory).create(
        id,
        {
          id: 'alice',
          name: 'Alice',
          employeeNumber: '',
          email: 'alice@example.test',
          validFrom: '2020-01-01T00:00:00.000Z',
          validUntil: null,
          enabled: true,
          menuGrant: 'ALL',
        },
        await createStrongCredential('runtime password'),
      );
      const login = await app.request(
        origin + '/api/auth/runtime/login',
        request('POST', '', { project: id, id: 'alice', password: 'runtime password' }),
      );
      expect(login.status).toBe(200);
      const runtimeCookie = login.headers.get('set-cookie')!.split(';')[0]!,
        runtime = await login.json();
      for (const method of ['GET', 'PUT'])
        expect(
          (
            await app.request(
              policyPath,
              request(
                method,
                runtimeCookie,
                method === 'PUT'
                  ? {
                      revision: 1,
                      policy: { programs: [executable], destinations: [], folders: [directory] },
                    }
                  : undefined,
                runtime.runtimeLifetime,
              ),
            )
          ).status,
        ).toBe(403);
      const revision = store.application(id).activeRevision!;
      for (const [index, cookie, lifetime] of [
        [1, owner.cookie, undefined],
        [2, runtimeCookie, runtime.runtimeLifetime],
      ] as const) {
        const clientCookie = cookie + '; xtea-runtime=' + randomUUID();
        const started = await app.request(
          `${origin}/api/projects/${id}/execute/HostBoundary_Start/start`,
          request(
            'POST',
            clientCookie,
            { requestId: randomUUID(), definitionRevision: revision, parameters: { ID: index } },
            lifetime,
          ),
        );
        expect(started.status, await started.clone().text()).toBe(200);
        const state = await started.json();
        expect(state.status, state.error).toBe('completed');
        expect(state.logs).toEqual([]);
        expect(state.result).toMatchObject({
          ROOT: 'first\nintegration',
          CHILD: 'first\nintegration',
          RULE: 'first\nintegration',
        });
        const feedbackPath = `${origin}/api/projects/${id}/execute/host-feedback`;
        const feedback = (
          await (
            await app.request(feedbackPath, request('GET', clientCookie, undefined, lifetime))
          ).json()
        ).entries;
        expect(feedback).toContainEqual(
          expect.objectContaining({ kind: 'url', url: 'https://example.test/manual' }),
        );
        const file = feedback.find((entry: { kind: string }) => entry.kind === 'file');
        expect(file).toMatchObject({ name: 'delivery.txt' });
        const output = await app.request(
          `${feedbackPath}/${file.id}/download`,
          request('GET', clientCookie, undefined, lifetime),
        );
        expect(output.status).toBe(200);
        expect(await output.text()).toBe('browser file');
      }
      expect(store.hostAccess.history(id)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            actor: 'runtime:alice',
            operation: 'executeProgram',
            allowed: 1,
          }),
        ]),
      );
      expect(store.hostAccess.read(id).revision).toBe(1);
      const messages = smtp.read().messages;
      expect(messages).toHaveLength(6);
      expect(messages.filter((mail) => mail.content.includes('charset=iso-2022-jp'))).toHaveLength(
        2,
      );
      expect(messages.every((mail) => mail.commands.includes('AUTH LOGIN'))).toBe(true);
      expect(messages.filter((mail) => mail.content.includes('AP8q'))).toHaveLength(2);
      expect(JSON.stringify(store.hostAccess.history(id))).not.toContain('fixture-password');
      // A new restored identity cannot inherit the source project's server grants.
      const backup = store.exportBackup(id);
      const preview = store.previewBackup(Buffer.from(JSON.stringify(backup)), 'owner');
      const restored = store.confirmRestore(preview.id, 'owner');
      expect(store.hostAccess.read(restored.id).policy).toEqual({
        programs: [],
        folders: [],
        destinations: [],
      });
    } finally {
      await store.closeExecutions();
      await smtp?.stop();
      remove(directory, { recursive: true, force: true });
    }
  },
  30000,
);
