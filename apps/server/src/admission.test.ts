import { existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { expect, test, vi } from 'vite-plus/test';
import { ProjectStore } from '@xtea/storage';
import { executionFixture } from '../../../tests/fixtures/execution';
import { excelOutputFixture } from '../../../tests/fixtures/excel-output';
import { readXlsx } from '../../../tests/fixtures/read-xlsx';
import { numberingFixture } from '../../../tests/fixtures/numbering';
import { DatabaseSync } from 'node:sqlite';
import { physicalTable, quoteIdentifier } from '../../../packages/storage/src/application-store';
import { loginOwner, testLogout } from '../../../tests/fixtures/owner-auth';
import { createLegacyApp } from '../../../tests/fixtures/legacy-host';
import { createApp } from './app';
import { OwnerSessions } from './auth';
import { recoverOwner, setupOwner } from './owner-credentials';

const origin = 'http://localhost';
function root() {
  mkdirSync(resolve('.scratch'), { recursive: true });
  return mkdtempSync(join(resolve('.scratch'), 's12-admission-'));
}
const json = (method: string, cookie: string, data: unknown = {}) => ({
  method,
  headers: { cookie, origin, 'content-type': 'application/json' },
  body: JSON.stringify(data),
});

test('every registered project, mounted and unknown API route denies anonymous forged identities before stores or runtime allocation', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'owner', 'local password');
    const actual = new ProjectStore(directory);
    const project = actual.create({ name: 'Protected' });
    let calls = 0;
    const store = new Proxy(actual, {
      get(target, property) {
        const value = Reflect.get(target, property, target);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          calls++;
          return Reflect.apply(value, target, args);
        };
      },
    });
    const app = createApp(store, [origin]);
    calls = 0; // Ignore trusted identity-adapter registration during app construction.
    const paths = new Set<string>(['/api', '/api/not-registered']);
    for (const route of app.routes) {
      if (!route.path.startsWith('/api/') || route.method === 'ALL') continue;
      paths.add(route.path.replace(/:[^/]+/g, project.id));
    }
    expect(paths.size).toBeGreaterThan(35);
    for (const path of paths)
      for (const method of ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE']) {
        if (method === 'GET' && ['/api/health', '/api/auth/session'].includes(path)) continue;
        if (method === 'POST' && path === '/api/auth/login') continue;
        const response = await app.request(origin + path, {
          method,
          headers: {
            origin,
            'content-type': 'application/json',
            cookie: 'xtea-auth=forged; xtea-runtime=' + randomUUID(),
            'x-xtea-tab': randomUUID(),
            'x-xtea-user': 'owner',
          },
          ...(['GET', 'HEAD'].includes(method) ? {} : { body: '{}' }),
        });
        const run = /^\/api\/projects\/[^/]+\/execute\/runs(?:\/|$)/.test(path);
        expect(response.status, method + ' ' + path).toBe(run ? 404 : 401);
        expect(response.headers.get('set-cookie'), method + ' ' + path).toBeNull();
      }
    expect(calls).toBe(0);
    expect((await app.request(origin + '/api/health')).status).toBe(200);
    const { cookie } = await loginOwner(app, 'owner', 'local password');
    for (const path of paths)
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'])
        for (const suppliedOrigin of [undefined, 'https://evil.example']) {
          const response = await app.request(origin + path, {
            method,
            headers: {
              cookie,
              'content-type': 'application/json',
              ...(suppliedOrigin ? { origin: suppliedOrigin } : {}),
            },
            body: '{}',
          });
          expect(response.status, method + ' ' + path).toBe(403);
          expect(response.headers.get('set-cookie')).toBeNull();
        }
    expect(calls).toBe(0);
    expect(
      (await app.request(origin + '/api/projects', { headers: { cookie, origin } })).status,
    ).toBe(200);
    expect(calls).toBeGreaterThan(0);
    expect(actual.list().projects.map((item) => item.id)).toEqual([project.id]);
    expect(
      (await app.request(origin + '/api/unknown', { headers: { cookie, origin } })).status,
    ).toBe(404);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('RV-S12-CP1C-01: cross-origin reads cannot initialize a runtime or reserve a LoginScript number', async () => {
  const directory = root();
  const store = new ProjectStore(directory);
  try {
    await setupOwner(directory, 'owner', 'local password');
    const f = numberingFixture('CsrfRead');
    f.document.scripts = [
      {
        id: 'login',
        name: 'login',
        event: 'LoginScript',
        phase: '',
        attributes: {},
        text: "session.setAttribute('reserved',session.getNextNumber('PLAIN'));",
      },
    ];
    const id = store.create({ name: 'CSRF runtime reads' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const file = join(directory, id, 'data.sqlite3');
    const db = new DatabaseSync(file);
    const table = quoteIdentifier(physicalTable(db, f.document.id, f.numbers.id));
    db.prepare(
      'INSERT INTO ' +
        table +
        ' (IDNUMBER,NRCURRENT,NRNUMDIGIT,TXPREFIX,FGWITHCD) VALUES (?,?,?,?,?)',
    ).run('PLAIN'.padEnd(16), 9, 3, 'P', 'F');
    db.close();
    const number = () => {
      const current = new DatabaseSync(file, { readOnly: true });
      try {
        return current.prepare('SELECT NRCURRENT FROM ' + table).get()!.NRCURRENT;
      } finally {
        current.close();
      }
    };
    const events = () => {
      if (!existsSync(file + '.numbers')) return 0;
      const journal = new DatabaseSync(file + '.numbers', { readOnly: true });
      try {
        return Number(journal.prepare('SELECT COUNT(*) AS n FROM events').get()!.n);
      } finally {
        journal.close();
      }
    };
    const app = createApp(store, [origin]);
    const owner = await loginOwner(app, 'owner', 'local password');
    const runtime = 'xtea-runtime=' + randomUUID();
    const cookie = owner.cookie + '; ' + runtime;
    const base = `/api/projects/${id}/execute`;
    const before = { number: number(), events: events() };
    const blockedHeaders: Record<string, string>[] = [
      { 'sec-fetch-site': 'same-site' },
      { 'sec-fetch-site': 'same-site', 'x-xtea-request': '1', origin },
      { 'sec-fetch-site': 'cross-site' },
      { 'sec-fetch-site': 'none' },
      {},
    ];
    for (const path of [
      base,
      base + '/' + f.launch.id + '/records',
      base + '/' + f.launch.id + '/picker',
      base + '/' + f.launch.id + '/field-options',
      base + '/runs/' + randomUUID(),
    ]) {
      for (const extra of blockedHeaders) {
        const response = await app.request(origin + path, { headers: { cookie, ...extra } });
        expect(response.status, path + ' ' + JSON.stringify(extra)).toBe(403);
        expect(response.headers.get('set-cookie')).toBeNull();
      }
    }
    expect(
      (
        await app.request(origin + base, {
          method: 'HEAD',
          headers: { cookie, 'sec-fetch-site': 'same-site' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request('https://localhost' + base, {
          headers: { cookie, 'x-xtea-request': '1' },
        })
      ).status,
    ).toBe(403); // An allowed host is not proof of an allowed scheme/origin.
    expect(number()).toBe(before.number);
    expect(events()).toBe(before.events);
    expect((Reflect.get(store, 'sessions') as Map<unknown, unknown>).size).toBe(0);
    const first = await app.request(origin + base, { headers: { cookie, origin } });
    expect(first.status).toBe(200);
    const session = (await first.json()).session;
    expect(session.attributes.reserved).toBe('P009');
    expect(number()).toBe(10);
    expect(events()).toBe(before.events + 1);
    const sameOrigin = await app.request(origin + base, {
      headers: { cookie, 'sec-fetch-site': 'same-origin' },
    });
    expect(sameOrigin.status).toBe(200);
    expect((await sameOrigin.json()).session.id).toBe(session.id);
    const marked = await app.request(origin + base, { headers: { cookie, 'x-xtea-request': '1' } });
    expect(marked.status).toBe(200);
    expect((await marked.json()).session.id).toBe(session.id);
    expect(number()).toBe(10);
    expect(events()).toBe(before.events + 1);
  } finally {
    await store.closeExecutions();
    rmSync(directory, { recursive: true, force: true });
  }
});

for (const mode of ['logout', 'recovery'] as const)
  test(`${mode} revokes both projects' owned waiting runs, rolls back and cannot adopt them with another login`, async () => {
    const directory = root();
    try {
      await setupOwner(directory, 'owner', 'old password');
      const store = new ProjectStore(directory);
      // The legacy logout oracle rolls back waiting work rather than offering settlement.
      const app = createLegacyApp(store, [origin]);
      const first = await loginOwner(app, 'owner', 'old password');
      const other = await loginOwner(app, 'owner', 'old password');
      const tab = randomUUID();
      const fixtures = ['One', 'Two'].map((name) => {
        const f = executionFixture('Revoked' + name);
        f.root.scripts[0]!.text = `
          var read=instance.createTableOperator('Select','${f.table.id}'); read.addKeyValue('ID',1);
          if (!read.next()) {
            var first=instance.createTableOperator('Insert','${f.table.id}');
            first.setValueOf('ID',1); first.setValueOf('COUNT',1); first.execute(); instance.commit();
          }
          var op=instance.createTableOperator('Insert','${f.table.id}');
          op.setValueOf('ID',2); op.setValueOf('COUNT',2); op.execute();
          var dialog=session.getOptionDialog(); dialog.addOption('Finish'); dialog.request('Waiting');
          instance.commit();
        `;
        const project = store.create({ name }).id;
        store.saveApplication(project, 0, f.definition);
        store.applyApplication(project, 1, f.document.id);
        return { f, project, base: `/api/projects/${project}/execute` };
      });
      let runtimeCookie = '';
      const runs: { path: string; id: string }[] = [];
      for (const { f, base } of fixtures) {
        const headers = {
          cookie: first.cookie + (runtimeCookie ? '; ' + runtimeCookie : ''),
          origin,
          'content-type': 'application/json',
          'x-xtea-tab': tab,
        };
        const response = await app.request(origin + base + '/' + f.root.id + '/start', {
          method: 'POST',
          headers,
          body: JSON.stringify({ requestId: randomUUID(), definitionRevision: 1, parameters: {} }),
        });
        expect(response.status).toBe(200);
        runtimeCookie ||= response.headers.get('set-cookie')!.split(';')[0]!;
        const state = await response.json();
        expect(state.status, state.error).toBe('waiting');
        runs.push({ path: base + '/runs/' + state.id, id: state.id });
        const stolen = await app.request(origin + base + '/runs/' + state.id, {
          headers: { cookie: other.cookie + '; ' + runtimeCookie, origin, 'x-xtea-tab': tab },
        });
        expect(stolen.status).toBe(404);
      }
      if (mode === 'logout') {
        expect(
          (await app.request(origin + '/api/auth/logout', json('POST', first.cookie))).status,
        ).toBe(200);
        expect(
          (
            await (
              await app.request(origin + '/api/auth/session', {
                headers: { cookie: other.cookie, origin },
              })
            ).json()
          ).authenticated,
        ).toBe(true);
      } else {
        await recoverOwner(directory, 'new password');
        expect(
          (
            await (
              await app.request(origin + '/api/auth/session', {
                headers: { cookie: first.cookie, origin },
              })
            ).json()
          ).authenticated,
        ).toBe(false);
        expect(
          (
            await (
              await app.request(origin + '/api/auth/session', {
                headers: { cookie: other.cookie, origin },
              })
            ).json()
          ).authenticated,
        ).toBe(false);
      }
      for (const run of runs) {
        expect(
          (
            await app.request(origin + run.path, {
              headers: { cookie: first.cookie + '; ' + runtimeCookie, origin, 'x-xtea-tab': tab },
            })
          ).status,
        ).toBe(404);
      }
      for (const { f, project } of fixtures) {
        const list = f.document.functions.find((fn) => fn.type === 'XF100')!.id;
        const rows = store.applicationList(project, list, {}).records;
        expect(rows).toHaveLength(1);
        expect(Number(rows[0]!.values[f.table.id + '.ID'])).toBe(1);
      }
      const usable = mode === 'logout' ? other : await loginOwner(app, 'owner', 'new password');
      const { f, base } = fixtures[0]!;
      const restarted = await app.request(origin + base + '/' + f.root.id + '/start', {
        ...json('POST', usable.cookie + '; ' + runtimeCookie, {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: {},
        }),
        headers: {
          cookie: usable.cookie + '; ' + runtimeCookie,
          origin,
          'content-type': 'application/json',
          'x-xtea-tab': tab,
        },
      });
      expect(restarted.status).toBe(200);
      const state = await restarted.json();
      expect(state.status).toBe('waiting');
      await app.request(origin + base + '/runs/' + state.id, {
        ...json('DELETE', usable.cookie + '; ' + runtimeCookie),
        headers: {
          cookie: usable.cookie + '; ' + runtimeCookie,
          origin,
          'content-type': 'application/json',
          'x-xtea-tab': tab,
        },
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

test('portable transfers and backup previews belong to their auth session and are removed on logout', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'owner', 'secret password');
    const store = new ProjectStore(directory);
    const project = store.create({ name: 'Staging ownership' }).id;
    const app = createApp(store, [origin]);
    const first = await loginOwner(app, 'owner', 'secret password');
    const other = await loginOwner(app, 'owner', 'secret password');
    const call = (path: string, auth: string, method: string, data: unknown = {}) =>
      app.request(origin + path, json(method, auth, data));
    const assetPath = `/api/projects/${project}/assets/portable/transfers`;
    const state = store.assets(project);
    const asset = await (
      await call(assetPath, first.cookie, 'POST', {
        size: 2,
        revision: state.revision,
        definitionRevision: state.definitionRevision,
      })
    ).json();
    expect(asset.id).toBeTruthy();
    if (process.platform !== 'win32')
      expect(statSync(join(directory, '.asset-imports', asset.id + '.json')).mode & 0o777).toBe(
        0o600,
      );
    expect(
      (await call(assetPath + '/' + asset.id, other.cookie, 'PUT', { offset: 0, base64: 'eA==' }))
        .status,
    ).toBe(404);
    expect((await call(assetPath + '/' + asset.id, other.cookie, 'DELETE')).status).toBe(404);
    expect(
      (await call(assetPath + '/' + asset.id, first.cookie, 'PUT', { offset: 0, base64: 'eA==' }))
        .status,
    ).toBe(200);
    const bytes = Buffer.from(JSON.stringify(store.exportBackup(project)));
    const upload = await (
      await call('/api/restores/uploads', first.cookie, 'POST', { size: bytes.length })
    ).json();
    expect(
      (
        await call('/api/restores/uploads/' + upload.id, other.cookie, 'PUT', {
          offset: 0,
          base64: bytes.toString('base64'),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call('/api/restores/uploads/' + upload.id, first.cookie, 'PUT', {
          offset: 0,
          base64: bytes.toString('base64'),
        })
      ).status,
    ).toBe(200);
    const previewResponse = await call(
      '/api/restores/uploads/' + upload.id + '/preview',
      first.cookie,
      'POST',
    );
    expect(previewResponse.status).toBe(200);
    const preview = await previewResponse.json();
    expect(
      (await call('/api/restores/' + preview.id + '/confirm', other.cookie, 'POST')).status,
    ).toBe(404);
    expect((await call('/api/restores/' + preview.id, other.cookie, 'DELETE')).status).toBe(404);
    const pending = await (
      await call('/api/restores/uploads', first.cookie, 'POST', { size: 2 })
    ).json();
    expect((await call('/api/restores/uploads/' + pending.id, other.cookie, 'DELETE')).status).toBe(
      404,
    );
    expect((await testLogout(app.request.bind(app), origin, first.cookie)).status).toBe(200);
    expect(readdirSync(join(directory, '.asset-imports'))).toEqual([]);
    expect(readdirSync(join(directory, '.backup-uploads'))).toEqual([]);
    expect(readdirSync(join(directory, '.project-restores'))).toEqual([]);
    expect((await call(assetPath + '/' + asset.id, other.cookie, 'DELETE')).status).toBe(404);
    expect((await call('/api/restores/uploads/' + pending.id, other.cookie, 'DELETE')).status).toBe(
      404,
    );
    expect(
      (await call('/api/restores/' + preview.id + '/confirm', other.cookie, 'POST')).status,
    ).toBe(404);
    const fresh = await call(assetPath, other.cookie, 'POST', {
      size: 2,
      revision: state.revision,
      definitionRevision: state.definitionRevision,
    });
    expect(fresh.status).toBe(201);
    const replacement = await fresh.json();
    expect((await call(assetPath + '/' + replacement.id, other.cookie, 'DELETE')).status).toBe(200);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('owner can export real retained XLSX while another auth session with the copied runtime cookie cannot', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'owner', 'secret password');
    const store = new ProjectStore(directory);
    const f = excelOutputFixture('AuthExcel', 'XF200');
    const project = store.create({ name: 'Excel ownership' }).id;
    store.saveApplication(project, 0, f.definition);
    store.applyApplication(project, 1, f.document.id);
    for (const values of f.headers)
      store.writeApplicationRecord(project, f.form.id, 'create', { definitionRevision: 1, values });
    const app = createLegacyApp(store, [origin]);
    const first = await loginOwner(app, 'owner', 'secret password');
    const other = await loginOwner(app, 'owner', 'secret password');
    const base = `/api/projects/${project}/execute`;
    const tab = randomUUID();
    const start = await app.request(origin + base + '/' + f.root.id + '/start', {
      method: 'POST',
      headers: {
        cookie: first.cookie,
        origin,
        'content-type': 'application/json',
        'x-xtea-tab': tab,
      },
      body: JSON.stringify({ requestId: randomUUID(), definitionRevision: 1, parameters: {} }),
    });
    const runtime = start.headers.get('set-cookie')!.split(';')[0]!;
    const state = await start.json();
    expect(state.status, state.error).toBe('waiting');
    const path = base + '/runs/' + state.id + '/output/excel';
    const input = {
      stepId: state.pending.stepId,
      source: 'definition-0',
      values: { [f.header.id + '.TITLE']: '-draft' },
    };
    const headers = (auth: string) => ({
      cookie: auth + '; ' + runtime,
      origin,
      'content-type': 'application/json',
      'x-xtea-tab': tab,
    });
    const otherResponse = await app.request(origin + path, {
      method: 'POST',
      headers: headers(other.cookie),
      body: JSON.stringify(input),
    });
    expect(otherResponse.status).toBe(404);
    const authorized = await app.request(origin + path, {
      method: 'POST',
      headers: headers(first.cookie),
      body: JSON.stringify(input),
    });
    expect(authorized.status).toBe(200);
    expect(authorized.headers.get('content-type')).toContain('spreadsheetml.sheet');
    expect(
      readXlsx(Buffer.from(await authorized.arrayBuffer()))['xl/worksheets/sheet1.xml'],
    ).toContain('-draft');
    await app.request(origin + base + '/runs/' + state.id, {
      method: 'DELETE',
      headers: headers(first.cookie),
      body: '{}',
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

for (const mode of ['runtime', 'project'] as const)
  for (const end of ['logout', 'recovery'] as const)
    test(`a ${mode} mutation admitted before ${end} cannot execute after its delayed body is released`, async () => {
      const directory = root();
      const store = new ProjectStore(directory);
      try {
        await setupOwner(directory, 'owner', 'secret password');
        const f = executionFixture('LateStart');
        const project = store.create({ name: 'Delayed start' }).id;
        store.saveApplication(project, 0, f.definition);
        store.applyApplication(project, 1, f.document.id);
        const app = createApp(store, [origin]);
        const { cookie } = await loginOwner(app, 'owner', 'secret password');
        const path =
          mode === 'runtime'
            ? `/api/projects/${project}/execute/${f.root.id}/start`
            : '/api/projects';
        let entered!: () => void;
        const bodyRead = new Promise<void>((resolveRead) => {
          entered = resolveRead;
        });
        const payload = JSON.stringify(
          mode === 'runtime'
            ? { requestId: randomUUID(), definitionRevision: 1, parameters: {} }
            : { name: 'Must not be created' },
        );
        let release!: () => void;
        let released = false;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            release = () => {
              if (released) return;
              released = true;
              controller.enqueue(new TextEncoder().encode(payload));
              controller.close();
            };
          },
        });
        const text = Request.prototype.text;
        const observer = vi.spyOn(Request.prototype, 'text').mockImplementation(function (
          this: Request,
        ) {
          if (new URL(this.url).pathname === path) entered();
          return Reflect.apply(text, this, []);
        });
        try {
          const request = new Request(origin + path, {
            method: 'POST',
            headers: {
              cookie,
              origin,
              'content-type': 'application/json',
              'content-length': String(Buffer.byteLength(payload)),
            },
            body: stream,
            duplex: 'half',
          } as RequestInit & { duplex: 'half' });
          const pending = app.request(request);
          await bodyRead;
          if (end === 'logout')
            expect((await testLogout(app.request.bind(app), origin, cookie)).status).toBe(200);
          else await recoverOwner(directory, 'replacement password');
          release();
          expect((await pending).status).toBe(401);
          const key = createHash('sha256')
            .update(cookie.slice('xtea-auth='.length), 'ascii')
            .digest('hex');
          expect(() =>
            store.activeApplication(project, `xtea-auth:${key}:${randomUUID()}`),
          ).toThrow('認証セッション');
          expect(store.list().projects.map((item) => item.id)).toEqual([project]);
          expect(
            store.applicationList(
              project,
              f.document.functions.find((fn) => fn.type === 'XF100')!.id,
              {},
            ).records,
          ).toEqual([]);
        } finally {
          release();
          observer.mockRestore();
        }
      } finally {
        await store.closeExecutions();
        rmSync(directory, { recursive: true, force: true });
      }
    });

test('failed revocation cleanup blocks later admissions rather than silently issuing another session', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'owner', 'secret password');
    const sessions = new OwnerSessions(directory, {
      onRevoke: () => {
        throw Error('cleanup failed');
      },
    });
    const token = await sessions.login('owner', 'secret password');
    sessions.logout(token);
    await expect(sessions.waitForRevocations()).rejects.toThrow('cleanup failed');
    await expect(sessions.login('owner', 'secret password')).rejects.toThrow('cleanup failed');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
