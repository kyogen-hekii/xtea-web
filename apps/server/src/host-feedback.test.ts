import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, vi } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { executionFixture } from '../../../tests/fixtures/execution';
import { startHostSmtp } from '../../../tests/fixtures/host-smtp-fixture';
import { loginOwner } from '../../../tests/fixtures/owner-auth';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { openDatabase } from '../../../packages/storage/src/sqlite';
import { physicalTable, quoteIdentifier } from '../../../packages/storage/src/application-store';
import { createApp } from './app';
import { setupOwner, createStrongCredential } from './owner-credentials';
import { ProjectUsers } from './project-users';
const remove = runtimeRootRemover(),
  origin = 'http://localhost';
function req(method: string, cookie: string, tab: string, lifetime?: string, body?: unknown) {
  return {
    method,
    headers: {
      origin,
      cookie,
      'X-Xtea-Tab': tab,
      ...(lifetime ? { 'X-Xtea-Runtime-Lifetime': lifetime } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
}
async function fixture(imported: boolean, failing = false, failedRule = false) {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's26-feedback-')),
    store = new ProjectStore(root);
  await setupOwner(root, 'owner', 'owner password');
  const f = executionFixture('StandaloneHost');
  writeFileSync(join(root, '通知.txt'), 'standalone file');
  const login = `session.browseFile('https://example.test/login');session.editFile(${JSON.stringify(join(root, '通知.txt'))});session.executeProgram('ungranted');session.sendMail('from@example.test','to@example.test','','mail failure','body');${failing ? "throw Error('failed bootstrap');" : ''}`;
  const rule = `session.browseFile('https://example.test/rule');session.editFile(${JSON.stringify(join(root, '通知.txt'))});session.sendMail('from@example.test','to@example.test','','rule failure','body');${failedRule ? "throw Error('failed stateless rule');" : ''}`;
  f.document.scripts.push({
    id: 'login',
    name: 'login',
    event: 'LoginScript',
    phase: '',
    attributes: {},
    text: login,
  });
  f.table.scripts.push({
    id: 'rule',
    name: 'rule',
    event: 'BR',
    phase: 'AR()',
    attributes: {},
    text: rule,
  });
  let project: string;
  if (imported) {
    const escape = (text: string) =>
      text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
    const xml = `<System Name="Standalone imported" LoginScript="${escape(login)}"><Table ID="StandaloneHost_Rows" Name="Rows"><Field ID="ID" Name="ID" Type="INTEGER" Size="8" Nullable="F"/><Field ID="COUNT" Name="Count" Type="INTEGER" Size="8" Nullable="F"/><Field ID="NOTE" Name="Note" Type="VARCHAR" Size="100"/><Key Type="PK" Fields="ID"/><Script Name="rule" EventP="BR" EventR="AR()" Text="${escape(rule)}"/></Table><Function ID="StandaloneHost_List" Name="List" Type="XF100" PrimaryTable="StandaloneHost_Rows"><Column DataSource="StandaloneHost_Rows.ID"/></Function><Menu ID="MAIN" Name="Main"><Option FunctionID="StandaloneHost_List" Index="0"/></Menu></System>`;
    project = store.importLegacy({
      name: 'Imported standalone host',
      files: [{ name: 'host.xeaf', base64: Buffer.from(xml).toString('base64') }],
    }).id;
    const state = store.application(project),
      document = state.definition.documents[0]!;
    document.menus = [{ id: 'MAIN', name: 'Main', functions: ['StandaloneHost_List'] }];
    store.saveApplication(project, state.revision, state.definition);
    store.applyApplication(project, state.revision + 1, document.id);
  } else {
    project = store.create({ name: 'Authored standalone host' }).id;
    store.saveApplication(project, 0, f.definition);
    store.applyApplication(project, 1, f.document.id);
  }
  const document = store.authorizationDefinition(project).document;
  const db = openDatabase(join(root, project, 'data.sqlite3'));
  try {
    db.prepare(
      `INSERT INTO ${quoteIdentifier(physicalTable(db, document.id, 'StandaloneHost_Rows'))}(ID,COUNT,NOTE) VALUES(1,1,'row')`,
    ).run();
  } finally {
    db.close();
  }
  store.hostAccess.write(
    project,
    0,
    { programs: [], destinations: ['https://example.test'], folders: [root] },
    'owner',
  );
  const app = createApp(store, [origin]),
    owner = await loginOwner(app, 'owner', 'owner password');
  await new ProjectUsers(root).create(
    project,
    {
      id: 'alice',
      name: 'Alice',
      employeeNumber: '',
      email: '',
      validFrom: '2020-01-01T00:00:00.000Z',
      validUntil: null,
      enabled: true,
      menuGrant: 'ALL',
    },
    await createStrongCredential('runtime password'),
  );
  const logged = await app.request(origin + '/api/auth/runtime/login', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ project, id: 'alice', password: 'runtime password' }),
  });
  expect(logged.status).toBe(200);
  const runtime = await logged.json(),
    cookie = logged.headers.get('set-cookie')!.split(';')[0]!;
  return {
    root,
    store,
    app,
    project,
    owner: owner.cookie,
    runtime: cookie,
    lifetime: runtime.runtimeLifetime as string,
  };
}

test.each([false, true])(
  'standalone authored/imported LoginScript and stateless rules deliver to owner/runtime only; imported=%s',
  async (imported) => {
    const f = await fixture(imported);
    try {
      const base = `${origin}/api/projects/${f.project}/execute`,
        path = base + '/host-feedback';
      const run = vi.spyOn(f.store, 'startExecution');
      for (const [auth, lifetime] of [
        [f.owner, undefined],
        [f.runtime, f.lifetime],
      ] as const) {
        const tab = randomUUID(),
          cookie = auth + '; xtea-runtime=' + randomUUID();
        const request = (method: string, body?: unknown) =>
          req(method, cookie, tab, lifetime, body);
        const missingCookie = await f.app.request(path, req('GET', auth, tab, lifetime));
        expect(missingCookie.status).toBe(404);
        expect(missingCookie.headers.get('set-cookie')).toBeNull();
        const bootstrap = await f.app.request(
          base + (lifetime ? '/presentation' : ''),
          request('GET'),
        );
        expect(bootstrap.status, await bootstrap.clone().text()).toBe(200);
        expect(bootstrap.headers.get('X-Xtea-Host-Feedback')).toBe('1');
        const entries = (await (await f.app.request(path, request('GET'))).json()).entries;
        expect(entries).toHaveLength(4);
        expect(entries.filter((entry: { kind: string }) => entry.kind === 'message')).toHaveLength(
          2,
        );
        const file = entries.find((entry: { kind: string }) => entry.kind === 'file');
        const downloaded = await f.app.request(`${path}/${file.id}/download`, request('GET'));
        expect(downloaded.status).toBe(200);
        expect(await downloaded.text()).toBe('standalone file');
        expect(downloaded.headers.get('content-type')).toBe('application/octet-stream');
        expect(downloaded.headers.get('content-disposition')).toContain("filename*=UTF-8''");
        const auditCount = f.store.hostAccess.history(f.project).length;
        await f.app.request(path, request('GET'));
        await f.app.request(`${path}/${file.id}/download`, request('GET'));
        expect(f.store.hostAccess.history(f.project)).toHaveLength(auditCount);
        const foreignTab = randomUUID();
        expect(
          (await (await f.app.request(path, req('GET', cookie, foreignTab, lifetime))).json())
            .entries,
        ).toEqual([]);
        expect(
          (
            await f.app.request(
              `${path}/${file.id}/download`,
              req('GET', cookie, foreignTab, lifetime),
            )
          ).status,
        ).toBe(404);
        expect(
          (
            await f.app.request(
              `${path}/${file.id}/ack`,
              req('POST', cookie, foreignTab, lifetime, {}),
            )
          ).status,
        ).toBe(404);
        const records = await f.app.request(base + '/StandaloneHost_List/records', request('GET'));
        expect(records.status, await records.clone().text()).toBe(200);
        expect(records.headers.get('X-Xtea-Host-Feedback')).toBe('1');
        const afterRule = (await (await f.app.request(path, request('GET'))).json()).entries;
        expect(afterRule).toHaveLength(7);
        expect(afterRule).toContainEqual(
          expect.objectContaining({ kind: 'url', url: 'https://example.test/rule' }),
        );
        expect((await f.app.request(`${path}/${file.id}/ack`, request('POST', {}))).status).toBe(
          200,
        );
        expect((await (await f.app.request(path, request('GET'))).json()).entries).toHaveLength(6);
        expect((await f.app.request(base + '/session', request('DELETE', {}))).status).toBe(200);
        expect((await (await f.app.request(path, request('GET'))).json()).entries).toEqual([]);
      }
      expect(run).not.toHaveBeenCalled();
    } finally {
      await f.store.closeExecutions();
      remove(f.root, { recursive: true, force: true });
    }
  },
  30000,
);

test.each([false, true])(
  'standalone success retains program results and both mail forms for owner/runtime; imported=%s',
  async (imported) => {
    const f = await fixture(imported);
    const smtp = await startHostSmtp(f.root);
    try {
      const state = f.store.application(f.project),
        document = state.definition.documents[0]!;
      document.attributes = {
        ...document.attributes,
        SmtpHost: '127.0.0.1',
        SmtpPort: String(smtp.port),
        SmtpUser: 'fixture-user',
        SmtpPassword: 'fixture-password',
      };
      const command = JSON.stringify(
        'fixture-program ' + resolve('tests/fixtures/host-program.mjs') + ' standalone',
      );
      document.scripts.find((script) => script.event === 'LoginScript')!.text =
        `session.setAttribute('PROGRAM',session.executeProgram(${command}));session.sendMail('from@example.test','to@example.test','cc@example.test','login success','body');`;
      document.tables[0]!.scripts.find((script) => script.event === 'BR')!.text =
        `var result=session.executeProgram(${command});session.sendMail('from@example.test','to@example.test','','rule success',result,session.getFileFolder()+'/mail.bin','資料.bin','iso-2022-jp');`;
      f.store.saveApplication(f.project, state.revision, state.definition);
      f.store.applyApplication(f.project, state.revision + 1, document.id);
      f.store.putWorkspaceFile(
        f.project,
        0,
        'mail.bin',
        Buffer.from([0, 255, 42]).toString('base64'),
      );
      f.store.hostAccess.write(
        f.project,
        1,
        {
          programs: ['fixture-program => ' + realpathSync.native(process.execPath)],
          destinations: [`smtp://127.0.0.1:${smtp.port}`],
          folders: [],
        },
        'owner',
      );
      const base = `${origin}/api/projects/${f.project}/execute`;
      for (const [auth, lifetime] of [
        [f.owner, undefined],
        [f.runtime, f.lifetime],
      ] as const) {
        const cookie = auth + '; xtea-runtime=' + randomUUID(),
          tab = randomUUID();
        const bootstrap = await f.app.request(
          base + (lifetime ? '/presentation' : ''),
          req('GET', cookie, tab, lifetime),
        );
        expect(bootstrap.status, await bootstrap.clone().text()).toBe(200);
        if (!lifetime)
          expect((await bootstrap.json()).session.attributes.PROGRAM).toBe('first\nstandalone');
        const records = await f.app.request(
          base + '/StandaloneHost_List/records',
          req('GET', cookie, tab, lifetime),
        );
        expect(records.status, await records.clone().text()).toBe(200);
        expect((await records.json()).records).toHaveLength(1);
        expect(
          (
            await (
              await f.app.request(base + '/host-feedback', req('GET', cookie, tab, lifetime))
            ).json()
          ).entries,
        ).toEqual([]);
      }
      expect(smtp.read().messages).toHaveLength(4);
      expect(smtp.read().messages.filter((mail) => mail.content.includes('AP8q'))).toHaveLength(2);
      expect(
        smtp
          .read()
          .messages.filter((mail) =>
            mail.content.includes(Buffer.from('first\nstandalone').toString('base64')),
          ),
      ).toHaveLength(2);
      expect(
        f.store.hostAccess
          .history(f.project)
          .filter((entry) => entry.operation === 'sendMail' && entry.result === 'sent'),
      ).toHaveLength(4);
    } finally {
      await smtp.stop();
      await f.store.closeExecutions();
      remove(f.root, { recursive: true, force: true });
    }
  },
  30000,
);

test('failed stateless rules retain delivery and nonthrowing mail diagnostics outside a common execution', async () => {
  const f = await fixture(false, false, true);
  try {
    const tab = randomUUID(),
      cookie = f.runtime + '; xtea-runtime=' + randomUUID();
    const base = `${origin}/api/projects/${f.project}/execute`;
    const request = (method: string) => req(method, cookie, tab, f.lifetime);
    expect((await f.app.request(base + '/presentation', request('GET'))).status).toBe(200);
    const failed = await f.app.request(base + '/StandaloneHost_List/records', request('GET'));
    expect(failed.ok).toBe(false);
    expect(failed.headers.get('X-Xtea-Host-Feedback')).toBe('1');
    const before = f.store.hostAccess.history(f.project).length;
    const entries = (await (await f.app.request(base + '/host-feedback', request('GET'))).json())
      .entries;
    expect(entries).toHaveLength(7);
    expect(entries).toContainEqual(
      expect.objectContaining({
        kind: 'message',
        message: expect.stringContaining("Sending mail with subject 'rule failure' failed."),
      }),
    );
    expect(f.store.hostAccess.history(f.project)).toHaveLength(before);
  } finally {
    await f.store.closeExecutions();
    remove(f.root, { recursive: true, force: true });
  }
});

test('runtime standalone presentation retains definition-secret guards and cannot access a foreign project', async () => {
  const f = await fixture(false);
  try {
    const secret = 'definition-private-value',
      file = join(f.root, secret + '.txt');
    writeFileSync(file, secret);
    const state = f.store.application(f.project),
      document = state.definition.documents[0]!;
    document.attributes.SmtpPassword = secret;
    document.scripts.find((script) => script.event === 'LoginScript')!.text =
      `session.browseFile('https://example.test/?token=${secret}');session.editFile(${JSON.stringify(file)});session.sendMail('from@example.test','to@example.test','','${secret}','body');`;
    f.store.saveApplication(f.project, state.revision, state.definition);
    f.store.applyApplication(f.project, state.revision + 1, document.id);
    const tab = randomUUID(),
      cookie = f.runtime + '; xtea-runtime=' + randomUUID();
    const base = `${origin}/api/projects/${f.project}/execute`,
      request = (method: string) => req(method, cookie, tab, f.lifetime);
    expect((await f.app.request(base + '/presentation', request('GET'))).status).toBe(200);
    const response = await f.app.request(base + '/host-feedback', request('GET')),
      data = await response.json();
    expect(JSON.stringify(data)).not.toContain(secret);
    expect(data.entries).toContainEqual(
      expect.objectContaining({
        kind: 'message',
        message: '外部URLは資格情報を含むため表示できません。',
      }),
    );
    const output = data.entries.find((item: { kind: string }) => item.kind === 'file');
    expect(output.name).toBe('[redacted].txt');
    expect(
      (await f.app.request(base + `/host-feedback/${output.id}/download`, request('GET'))).status,
    ).toBe(404);
    const other = f.store.create({ name: 'Other feedback project' }).id;
    expect(
      (await f.app.request(`${origin}/api/projects/${other}/execute/host-feedback`, request('GET')))
        .status,
    ).toBe(403);
    const ownerCookie = f.owner + '; xtea-runtime=' + cookie.split('xtea-runtime=')[1];
    expect(
      (
        await f.app.request(
          base + `/host-feedback/${output.id}/download`,
          req('GET', ownerCookie, tab),
        )
      ).status,
    ).toBe(404);
  } finally {
    await f.store.closeExecutions();
    remove(f.root, { recursive: true, force: true });
  }
});

test('applying a replacement definition retires old feedback instead of scanning it with new credential provenance', async () => {
  const f = await fixture(false);
  try {
    const tab = randomUUID(),
      cookie = f.runtime + '; xtea-runtime=' + randomUUID();
    const base = `${origin}/api/projects/${f.project}/execute`,
      request = () => req('GET', cookie, tab, f.lifetime);
    expect((await f.app.request(base + '/presentation', request())).status).toBe(200);
    const old = (await (await f.app.request(base + '/host-feedback', request())).json()).entries;
    const file = old.find((entry: { kind: string }) => entry.kind === 'file');
    const state = f.store.application(f.project),
      document = state.definition.documents[0]!;
    document.attributes.SmtpPassword = 'replacement definition secret';
    f.store.saveApplication(f.project, state.revision, state.definition);
    f.store.applyApplication(f.project, state.revision + 1, document.id);
    const auditCount = f.store.hostAccess.history(f.project).length;
    expect(
      (await (await f.app.request(base + '/host-feedback', request())).json()).entries,
    ).toEqual([]);
    expect(
      (await f.app.request(base + `/host-feedback/${file.id}/download`, request())).status,
    ).toBe(404);
    expect(f.store.hostAccess.history(f.project)).toHaveLength(auditCount);
  } finally {
    await f.store.closeExecutions();
    remove(f.root, { recursive: true, force: true });
  }
});

test('failed bootstrap retains notices and files without publishing a runtime session or replaying LoginScript', async () => {
  const f = await fixture(false, true);
  try {
    const tab = randomUUID(),
      cookie = f.runtime + '; xtea-runtime=' + randomUUID();
    const base = `${origin}/api/projects/${f.project}/execute`;
    const request = (method: string, body?: unknown) => req(method, cookie, tab, f.lifetime, body);
    const bootstrap = await f.app.request(base + '/presentation', request('GET'));
    expect(bootstrap.ok).toBe(false);
    expect(bootstrap.headers.get('X-Xtea-Host-Feedback')).toBe('1');
    const before = f.store.hostAccess.history(f.project).length;
    const feedback = await f.app.request(base + '/host-feedback', request('GET'));
    expect(feedback.status).toBe(200);
    expect((await feedback.json()).entries).toHaveLength(4);
    expect(f.store.hostAccess.history(f.project)).toHaveLength(before);
    expect((await f.app.request(origin + '/api/auth/logout', request('POST', {}))).status).toBe(
      200,
    );
    expect((await f.app.request(base + '/host-feedback', request('GET'))).status).toBe(401);
    const replacement = await f.app.request(origin + '/api/auth/runtime/login', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ project: f.project, id: 'alice', password: 'runtime password' }),
    });
    const identity = await replacement.json(),
      fresh =
        replacement.headers.get('set-cookie')!.split(';')[0]! +
        '; xtea-runtime=' +
        cookie.split('xtea-runtime=')[1];
    expect(
      (
        await (
          await f.app.request(
            base + '/host-feedback',
            req('GET', fresh, tab, identity.runtimeLifetime),
          )
        ).json()
      ).entries,
    ).toEqual([]);
  } finally {
    await f.store.closeExecutions();
    remove(f.root, { recursive: true, force: true });
  }
});
