import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { executionFixture } from '../../../tests/fixtures/execution';
import { startHostHttp } from '../../../tests/fixtures/host-http-fixture';
import { loginOwner } from '../../../tests/fixtures/owner-auth';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { setupOwner, createStrongCredential } from './owner-credentials';
import { ProjectUsers } from './project-users';
import { createApp } from './app';
const remove = runtimeRootRemover(),
  origin = 'http://localhost',
  tab = randomUUID();
function request(method: string, cookie: string, lifetime?: string, body?: unknown) {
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
test.each([false, true])(
  'S27 authored/imported HTTP through root, nested, BC and LoginScript for owner/runtime; imported=%s',
  async (imported) => {
    mkdirSync(resolve('.scratch'), { recursive: true });
    const root = mkdtempSync(join(resolve('.scratch'), 's27-server-')),
      store = new ProjectStore(root),
      http = await startHostHttp(root);
    try {
      await setupOwner(root, 'owner', 'owner password');
      const f = executionFixture('HttpFlow');
      const uri = JSON.stringify(http.origin);
      const login = `session.setAttribute('LOGIN',String(session.requestWebService(${uri}+'/xml?zn=1234567')));session.setAttribute('DENIED',String(session.requestWebService(${JSON.stringify('http://localhost:' + http.port)}+'/denied')));`;
      const rule = `var r=session.createWebServiceRequest(${uri}+'/echo','Shift_JIS');r.setParameter('q','日本');r.setParameter('q','two words');r.setHeader('X-Rule','old');r.setHeader('x-rule','new');var v=JSON.parse(r.execute());if(v.method!=='POST'||v.body!=='q=%93%FA%96%7B&q=two+words'||v.headers['x-rule']!=='new'||JSON.stringify(v.parameters)!==JSON.stringify([['q','日本'],['q','two words']]))throw Error('HTTP rule mismatch');if(v.headers.cookie||v.headers.authorization||v.headers['x-xtea-runtime-lifetime'])throw Error('ambient credentials');session.setAttribute('RULE','ok');`;
      const child = `instance.returnMap.put('CHILD',session.requestWebService(${uri}+'/bytes?hex=93fa967b','Shift_JIS'));var r=session.createWebServiceRequest(${uri}+'/echo');r.setParameter('a','one');var one=JSON.parse(r.execute());r.setParameter('a','two');var two=JSON.parse(r.execute());if(one.body!=='a=one'||two.body!=='a=one&a=two')throw Error('request reuse');`;
      const main = `instance.returnMap.put('ROOT',session.requestWebService(${uri}+'/status'));var op=instance.createTableEvaluator('HttpFlow_Rows');op.setValueOf('HttpFlow_Rows_ID',instance.parmMap.get('ID'));op.setValueOf('HttpFlow_Rows_COUNT',1);op.insert();instance.callFunction('HttpFlow_Child');instance.returnMap.put('ROOT',session.requestWebService(${uri}+'/status'));instance.returnMap.put('RULE',session.getAttribute('RULE'));instance.returnMap.put('LOGIN',session.getAttribute('LOGIN'));instance.returnMap.put('DENIED',session.getAttribute('DENIED'));instance.commit();`;
      f.root.scripts[0]!.text = main;
      f.child.scripts[0]!.text = child;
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
        event: 'BC',
        phase: 'BR()',
        attributes: {},
        text: rule,
      });
      let id: string;
      if (imported) {
        const escape = (s: string) =>
          s.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
        const xml = `<System Name="HTTP imported" LoginScript="${escape(login)}"><Table ID="HttpFlow_Rows" Name="Rows"><Field ID="ID" Name="ID" Type="INTEGER" Size="8" Nullable="F"/><Field ID="COUNT" Name="Count" Type="INTEGER" Size="8" Nullable="F"/><Key Type="PK" Fields="ID"/><Script Name="rule" EventP="BC" EventR="BR()"><![CDATA[${rule}]]></Script></Table><Function ID="HttpFlow_Start" Name="Start" Type="XF000" Script="${escape(main)}"/><Function ID="HttpFlow_Child" Name="Child" Type="XF000" Script="${escape(child)}"/></System>`;
        id = store.importLegacy({
          name: 'Imported HTTP',
          files: [{ name: 'http.xeaf', base64: Buffer.from(xml).toString('base64') }],
        }).id;
        const state = store.application(id),
          document = state.definition.documents[0]!;
        document.menus = [{ id: 'MAIN', name: 'Main', functions: ['HttpFlow_Start'] }];
        store.saveApplication(id, state.revision, state.definition);
        store.applyApplication(id, state.revision + 1, document.id);
      } else {
        id = store.create({ name: 'Authored HTTP' }).id;
        store.saveApplication(id, 0, f.definition);
        store.applyApplication(id, 1, f.document.id);
      }
      const app = createApp(store, [origin]),
        owner = await loginOwner(app, 'owner', 'owner password');
      await new ProjectUsers(root).create(
        id,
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
      const logged = await app.request(
        origin + '/api/auth/runtime/login',
        request('POST', '', undefined, { project: id, id: 'alice', password: 'runtime password' }),
      );
      expect(logged.status).toBe(200);
      const runtime = await logged.json(),
        runtimeCookie = logged.headers.get('set-cookie')!.split(';')[0]!;
      const base = `${origin}/api/projects/${id}`,
        revision = store.application(id).activeRevision!;
      // Bootstrap once before grants: standalone diagnostics survive, scripts see null.
      const deniedClient = owner.cookie + '; xtea-runtime=' + randomUUID();
      const deniedBootstrap = await app.request(base + '/execute', request('GET', deniedClient));
      expect(deniedBootstrap.status, await deniedBootstrap.clone().text()).toBe(200);
      const denied = await (
        await app.request(base + '/execute/host-feedback', request('GET', deniedClient))
      ).json();
      expect(denied.entries).toHaveLength(2);
      store.hostAccess.write(
        id,
        0,
        { programs: [], destinations: [http.origin], folders: [] },
        'owner',
      );
      for (const [index, cookie, lifetime] of [
        [1, owner.cookie, undefined],
        [2, runtimeCookie, runtime.runtimeLifetime],
      ] as const) {
        const client = cookie + '; xtea-runtime=' + randomUUID();
        const bootstrap = await app.request(
          base + '/execute' + (lifetime ? '/presentation' : ''),
          request('GET', client, lifetime),
        );
        expect(bootstrap.status, await bootstrap.clone().text()).toBe(200);
        const feedback = await (
          await app.request(base + '/execute/host-feedback', request('GET', client, lifetime))
        ).json();
        expect(feedback.entries).toHaveLength(1);
        expect(feedback.entries[0].message).toContain('not allowlisted');
        const started = await app.request(
          base + '/execute/HttpFlow_Start/start',
          request('POST', client, lifetime, {
            requestId: randomUUID(),
            definitionRevision: revision,
            parameters: { ID: index },
          }),
        );
        expect(started.status, await started.clone().text()).toBe(200);
        const state = await started.json();
        expect(state.status, state.error).toBe('completed');
        expect(state.result).toMatchObject({ ROOT: 'local response', CHILD: '日本', RULE: 'ok' });
        expect(state.result.LOGIN).toBe(
          '<ZIP_result><address>local address</address></ZIP_result>',
        );
        expect(state.result.DENIED).toBe('null');
      }
      const all = http.read();
      expect(all.some((r) => r.body === 'q=%93%FA%96%7B&q=two+words')).toBe(true);
      expect(
        all.every(
          (r) =>
            !r.headers.cookie && !r.headers.authorization && !r.headers['x-xtea-runtime-lifetime'],
        ),
      ).toBe(true);
      expect(store.hostAccess.history(id)).toContainEqual(
        expect.objectContaining({
          actor: 'runtime:alice',
          operation: 'createWebServiceRequest',
          allowed: 1,
        }),
      );
    } finally {
      await store.closeExecutions();
      await http.stop();
      remove(root, { recursive: true, force: true });
    }
  },
  30000,
);

test('S27 timeouts in synchronous LoginScript and common VM resume guest CPU and preserve visible failure', async () => {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's27-timeout-')),
    store = new ProjectStore(root),
    http = await startHostHttp(root);
  try {
    const id = store.create({ name: 'HTTP timeout' }).id,
      f = executionFixture('HttpTimeout');
    f.document.scripts.push({
      id: 'login',
      name: 'login',
      event: 'LoginScript',
      phase: '',
      attributes: {},
      text: `var r=session.createWebServiceRequest(${JSON.stringify(http.origin + '/timeout')});session.setAttribute('FAILURE',r.execute());session.setAttribute('CONTINUED','yes');`,
    });
    f.root.scripts[0]!.text = `instance.returnMap.put('FAILURE',session.getAttribute('FAILURE'));instance.returnMap.put('CONTINUED',session.getAttribute('CONTINUED'));instance.returnMap.put('GET_FAILURE',session.requestWebService(${JSON.stringify(http.origin + '/timeout')}));instance.returnMap.put('AFTER_GET','yes');`;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    store.hostAccess.write(
      id,
      0,
      { programs: [], destinations: [http.origin], folders: [] },
      'owner',
    );
    const state = await store.startExecution(
      id,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(state.status, state.error).toBe('completed');
    expect(state.result).toMatchObject({
      FAILURE: expect.stringMatching(/^ERROR:/),
      CONTINUED: 'yes',
      GET_FAILURE: null,
      AFTER_GET: 'yes',
    });
    expect(store.hostFeedback(id, 'owner')).toContainEqual(
      expect.objectContaining({ kind: 'message', message: expect.stringContaining('timed out') }),
    );
  } finally {
    await store.closeExecutions();
    await http.stop();
    remove(root, { recursive: true, force: true });
  }
}, 20000);
