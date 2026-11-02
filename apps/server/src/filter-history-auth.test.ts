import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { filterHistoryFixture } from '../../../tests/fixtures/filter-history';
import { loginOwner } from '../../../tests/fixtures/owner-auth';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { createApp } from './app';
import { setupOwner } from './owner-credentials';
import { RuntimeSessions } from './runtime-auth';

const rmSync = runtimeRootRemover();
const origin = 'http://localhost';
const password = 'history private password';

test('expired HTTP sessions cannot read, overwrite or reassign durable history; fresh login restores only its principal', async () => {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 'r26-auth-expiry-'));
  const store = new ProjectStore(root, () => ({ ID: 'forged-host' }));
  let now = Date.parse('2029-01-01T00:00:00Z');
  const sessions = new RuntimeSessions(store, () => now);
  try {
    await setupOwner(root, 'alice', password);
    const app = createApp(store, [origin], { runtimeSessions: sessions });
    const owner = await loginOwner(app, 'alice', password);
    const f = filterHistoryFixture('ExpiryHistory');
    f.document.menus = [{ id: 'MAIN', name: 'Main', functions: [f.start.id] }];
    f.document.scripts = [
      {
        id: 'login',
        name: 'login',
        event: 'LoginScript',
        phase: '',
        attributes: {},
        text: "session.setAttribute('PrincipalID',session.getUserID());",
      },
    ];
    const id = store.create({ name: 'Expiry history' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const base = origin + '/api/projects/' + id;
    const json = (data: unknown, headers: Record<string, string> = {}) => ({
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', ...headers },
      body: JSON.stringify(data),
    });
    const created = await app.request(
      base + '/users',
      json(
        {
          id: 'alice',
          name: 'Alice',
          employeeNumber: '',
          email: '',
          enabled: true,
          validFrom: '2020-01-01T00:00:00.000Z',
          validUntil: null,
          menuGrant: 'MAIN',
          password,
          confirmation: password,
        },
        { cookie: owner.cookie },
      ),
    );
    expect(created.status).toBe(201);
    const login = async () => {
      const response = await app.request(
        origin + '/api/auth/runtime/login',
        json({ project: id, id: 'alice', password }),
      );
      expect(response.status).toBe(200);
      return {
        cookie:
          response.headers.get('set-cookie')!.split(';')[0]! + '; xtea-runtime=' + randomUUID(),
        'x-xtea-tab': randomUUID(),
        'x-xtea-runtime-lifetime': (await response.json()).runtimeLifetime as string,
      };
    };
    const start = async (headers: Record<string, string>) => {
      const response = await app.request(
        base + '/execute/' + f.start.id + '/start',
        json(
          {
            requestId: randomUUID(),
            definitionRevision: 1,
            parameters: { userID: 'forged', ID: 'forged' },
          },
          { ...headers, 'x-xtea-user': 'forged' },
        ),
      );
      expect(response.status).toBe(200);
      const state = await response.json();
      expect(state.status, state.error).toBe('waiting');
      return state;
    };
    const first = await login();
    const run = await start(first);
    expect(run.pending.dialog.metadata.filterDefaults['0']).toBe('');
    const query = (value: string) => ({
      stepId: run.pending.stepId,
      action: 'selectionQuery',
      values: {},
      query: { filters: JSON.stringify({ 0: value }), remember: true, refresh: randomUUID() },
    });
    const path = base + '/execute/runs/' + run.id + '/reply';
    expect((await app.request(path, json(query('saved'), first))).status).toBe(200);
    now += 30 * 60_000;
    expect(
      (await app.request(base + '/execute/presentation', { headers: { origin, ...first } })).status,
    ).toBe(401);
    expect((await app.request(path, json(query('expired overwrite'), first))).status).toBe(404);
    await sessions.waitForRevocations();
    const fresh = await login();
    const reopened = await start(fresh);
    expect(reopened.pending.dialog.metadata.filterDefaults['0']).toBe('saved');
    const close = await app.request(
      base + '/execute/runs/' + reopened.id + '/reply',
      json({ stepId: reopened.pending.stepId, cancel: true, values: {} }, fresh),
    );
    expect(close.status).toBe(200);
    // Expiry did not assign runtime history to the equal-ID owner or hostile adapter.
    const ownerClient =
      'xtea-auth:' +
      createHash('sha256').update(owner.cookie.slice('xtea-auth='.length), 'ascii').digest('hex') +
      ':' +
      randomUUID();
    expect(store.activeApplication(id, ownerClient).session.attributes.PrincipalID).toBe('alice');
    expect(
      store.applicationFieldOptions(id, f.list.id, ownerClient).filterMetadata?.filterDefaults?.[
        '0'
      ],
    ).toBe('');
    // A completed step cannot write preferences even with a still-current cookie.
    const stale = await app.request(
      base + '/execute/runs/' + reopened.id + '/reply',
      json({ ...query('stale overwrite'), stepId: reopened.pending.stepId }, fresh),
    );
    expect(stale.status).toBe(409);
    const final = await start(fresh);
    expect(final.pending.dialog.metadata.filterDefaults['0']).toBe('saved');
  } finally {
    await store.closeExecutions();
    sessions.closeRecovery();
    rmSync(root, { recursive: true, force: true });
  }
});
