import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { physicalTable, quoteIdentifier } from '../../../packages/storage/src/application-store';
import { legacyAuthFixture } from '../../../tests/fixtures/legacy-auth';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { loginOwner } from '../../../tests/fixtures/owner-auth';
import { RuntimeSessions } from './runtime-auth';
import { ProjectUsers } from './project-users';
import { createApp } from './app';
import * as credentials from './owner-credentials';
import { legacyCredentialWork } from './legacy-credentials';
import nativeExternal from '../../../docs/inventory/driver-external-outcomes-1113b-reference.json';

const rm = runtimeRootRemover();
const origin = 'http://localhost';
const json = (data: unknown, cookie = '') => ({
  method: 'POST',
  headers: { origin, cookie, 'content-type': 'application/json' },
  body: JSON.stringify(data),
});
async function fixture(imported = false, format?: string, loginScript?: string) {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-legacy-'));
  const store = new ProjectStore(root);
  const f = legacyAuthFixture(imported);
  if (format !== undefined) f.document.attributes.HashFormat = format;
  if (loginScript !== undefined) f.document.scripts[0]!.text = loginScript;
  const id = store.create({ name: 'Legacy source' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const db = new DatabaseSync(join(root, id, 'data.sqlite3'));
  const usersTable = quoteIdentifier(physicalTable(db, f.document.id, f.users.id));
  db.prepare(
    `INSERT INTO ${usersTable}(IDUSER,TXPASSWORD,DTVALID,DTEXPIRE,TXNAME,NREMPLOYEE,TXEMAIL,TXMENUS) VALUES(?,?,?,?,?,?,?,?)`,
  ).run(
    'alice',
    '5f4dcc3b5aa765d61d8327deb882cf99',
    '2020-01-01',
    null,
    'Alice',
    '007',
    'alice@example.test',
    'MAIN',
  );
  db.prepare(
    `INSERT INTO ${quoteIdentifier(physicalTable(db, f.document.id, f.categories.id))}(IDUSERKUBUN) VALUES(?)`,
  ).run('KBCALENDAR');
  db.prepare(
    `INSERT INTO ${quoteIdentifier(physicalTable(db, f.document.id, f.variants.id))}(IDVARIANT,TXVALUE) VALUES(?,?)`,
  ).run('LOGIN_PERMITTED', 'T');
  db.close();
  const users = new ProjectUsers(root);
  users.setLegacyCharset(id, 'UTF-8');
  let clock = Date.parse('2026-11-02T00:00:00.000Z');
  const sessions = new RuntimeSessions(store, () => clock);
  const close = async () => {
    await store.closeExecutions();
    sessions.closeRecovery();
    rm(root, { recursive: true, force: true });
  };
  const update = (field: string, value: string | null) => {
    const writer = new DatabaseSync(join(root, id, 'data.sqlite3'));
    try {
      writer
        .prepare(`UPDATE ${usersTable} SET ${quoteIdentifier(field)}=? WHERE IDUSER='alice'`)
        .run(value);
    } finally {
      writer.close();
    }
  };
  return {
    root,
    store,
    f,
    id,
    users,
    sessions,
    close,
    update,
    setClock: (time: number) => {
      clock = time;
    },
  };
}

test.each([false, true])(
  'C3.1/6/10 legacy verified login upgrades atomically, preserves source, and strong precedence survives restart (imported=%s)',
  async (imported) => {
    const h = await fixture(imported);
    try {
      const before = readFileSync(join(h.root, h.id, 'data.sqlite3'));
      expect(await h.sessions.login(h.id, 'alice', 'wrong')).toBeUndefined();
      expect(h.users.authentication(h.id, 'alice')).toBeUndefined();
      const token = await h.sessions.login(h.id, 'alice', 'password');
      expect(token).toBeTruthy();
      const upgraded = h.users.authentication(h.id, 'alice')!;
      expect(upgraded.legacySource).toBe(JSON.stringify([h.f.document.id, h.f.users.id]));
      expect(upgraded.user.menuGrant).toBe('MAIN');
      const native = nativeExternal.binary.legacyIdentity.find((c) => c.case === 'finite-expiry')!;
      expect(upgraded.user.menuGrant).toBe(native.attributes!.Menus);
      expect(h.users.authentication(h.id, 'alice')!.legacySource).toContain(h.f.users.id); // D1 upgrade is Web-only, not a Native token comparison.
      expect(
        await credentials.verifyStrongCredential('password', upgraded.salt, upgraded.verifier),
      ).toBe(true);
      expect(readFileSync(join(h.root, h.id, 'data.sqlite3'))).toEqual(before);
      expect(await h.sessions.changePassword(token, 'password', 'changed password')).toBe(true);
      expect(h.sessions.resolve(token)).toBeUndefined();
      h.sessions.closeRecovery();
      const restarted = new RuntimeSessions(h.store);
      try {
        expect(await restarted.login(h.id, 'alice', 'password')).toBeUndefined();
        expect(await restarted.login(h.id, 'alice', 'changed password')).toBeTruthy();
        expect(readFileSync(join(h.root, h.id, 'data.sqlite3'))).toEqual(before);
      } finally {
        restarted.closeRecovery();
      }
    } finally {
      await h.close();
    }
  },
  30000,
);

test.each([false, true])(
  'RV-S12-CP3-1102B-03 actual login has identical bounded MD2 work for existing, missing, expired, disabled, malformed-digest and invalid-profile accounts (imported=%s)',
  async (imported) => {
    const h = await fixture(imported, 'MD2;10000;true');
    try {
      const db = new DatabaseSync(join(h.root, h.id, 'data.sqlite3'));
      try {
        const table = quoteIdentifier(physicalTable(db, h.f.document.id, h.f.users.id));
        for (const [id, expires, digest, name] of [
          ['older', '2021-01-01', '5f4dcc3b5aa765d61d8327deb882cf99', 'Expired'],
          ['dizzy', null, '5f4dcc3b5aa765d61d8327deb882cf99', 'Disabled'],
          ['broke', null, 'malformed', 'Malformed'],
          ['badpf', null, '5f4dcc3b5aa765d61d8327deb882cf99', 'Invalid profile'],
        ] as const)
          db.prepare(
            `INSERT INTO ${table}(IDUSER,TXPASSWORD,DTVALID,DTEXPIRE,TXNAME,NREMPLOYEE,TXEMAIL,TXMENUS) VALUES(?,?,?,?,?,?,?,?)`,
          ).run(id, digest, '2020-01-01', expires, name, '', '', 'MAIN');
        db.prepare(`UPDATE ${table} SET DTVALID=? WHERE IDUSER=?`).run('not-a-date', 'badpf');
      } finally {
        db.close();
      }
      const disabled = h.store.legacyAccount(h.id, 'dizzy')!;
      h.users.create(
        h.id,
        { ...disabled.profile, enabled: false },
        await credentials.createStrongCredential('disabled private password'),
        disabled.source,
      );
      const initial = h.users.authentication(h.id, 'dizzy')!.credentialTag;
      const before = readFileSync(join(h.root, h.id, 'data.sqlite3'));
      const app = createApp(h.store, [origin], { runtimeSessions: h.sessions });
      const work = vi.spyOn(legacyCredentialWork, 'round');
      const responses: string[] = [];
      try {
        for (const id of ['alice', 'empty', 'older', 'dizzy', 'broke', 'badpf']) {
          work.mockClear();
          const response = await app.request(
            origin + '/api/auth/runtime/login',
            json({ project: h.id, id, password: 'wrong password' }),
          );
          expect(response.status).toBe(401);
          expect(response.headers.get('set-cookie')).toBeNull();
          expect(work).toHaveBeenCalledTimes(10_000);
          responses.push(await response.text());
        }
      } finally {
        work.mockRestore();
      }
      expect(responses.every((body) => body === responses[0])).toBe(true);
      expect(h.users.list(h.id).map((user) => user.id)).toEqual(['dizzy']);
      expect(h.users.authentication(h.id, 'dizzy')!.credentialTag).toBe(initial);
      expect(readFileSync(join(h.root, h.id, 'data.sqlite3'))).toEqual(before);
    } finally {
      await h.close();
    }
  },
  30000,
);

test('RV-S12-CP3-1102B-03 a changed project format between policy and account snapshots cannot authorize a stale verifier', async () => {
  const h = await fixture(false, 'MD2;1;false');
  try {
    const read = h.store.authorizationDefinition.bind(h.store);
    const policy = vi.spyOn(h.store, 'authorizationDefinition').mockImplementation((project) => {
      const active = read(project);
      // Model an old MD5 policy read racing the current MD2 account snapshot.
      return {
        ...active,
        document: {
          ...active.document,
          attributes: { ...active.document.attributes, HashFormat: 'MD5;1;false' },
        },
      };
    });
    try {
      expect(await h.sessions.login(h.id, 'alice', 'password')).toBeUndefined();
    } finally {
      policy.mockRestore();
    }
    expect(h.users.list(h.id)).toEqual([]);
  } finally {
    await h.close();
  }
}, 30000);

test('RV-S12-CP3-1102B-03 excessive project digest work is uniformly refused before hashing', async () => {
  const h = await fixture(false, 'MD2;10001;true');
  try {
    const app = createApp(h.store, [origin], { runtimeSessions: h.sessions });
    const work = vi.spyOn(legacyCredentialWork, 'round');
    try {
      for (const id of ['alice', 'empty']) {
        const denied = await app.request(
          origin + '/api/auth/runtime/login',
          json({ project: h.id, id, password: 'wrong password' }),
        );
        expect(denied.status).toBe(401);
        expect(denied.headers.get('set-cookie')).toBeNull();
      }
      h.update('DTEXPIRE', '2021-01-01');
      expect(
        (
          await app.request(
            origin + '/api/auth/runtime/login',
            json({ project: h.id, id: 'alice', password: 'wrong password' }),
          )
        ).status,
      ).toBe(401);
      expect(work).not.toHaveBeenCalled();
      expect(h.users.list(h.id)).toEqual([]);
    } finally {
      work.mockRestore();
    }
  } finally {
    await h.close();
  }
}, 30000);

test('C3.7 simultaneous migrations have one strong row; failed commit rolls back and permits a later verified migration', async () => {
  const h = await fixture();
  try {
    const original = DatabaseSync.prototype.exec;
    const commit = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      if (sql === 'COMMIT' && this.location()?.includes('project-users'))
        throw Error('injected commit failure');
      return original.call(this, sql);
    });
    try {
      expect(await h.sessions.login(h.id, 'alice', 'password')).toBeUndefined();
    } finally {
      commit.mockRestore();
    }
    expect(h.users.authentication(h.id, 'alice')).toBeUndefined();
    const result = await Promise.all([
      h.sessions.login(h.id, 'alice', 'password'),
      h.sessions.login(h.id, 'alice', 'password'),
    ]);
    expect(result.every(Boolean)).toBe(true);
    expect(h.users.list(h.id)).toHaveLength(1);
    expect(h.users.list(h.id)[0]?.revision).toBe(1);
  } finally {
    await h.close();
  }
}, 30000);

test('C3.7/8 a source or validity change during scrypt never installs a stale migration; wrong/expired/unknown format and charset fail closed', async () => {
  const h = await fixture();
  try {
    h.update('DTEXPIRE', '2020-02-01');
    expect(await h.sessions.login(h.id, 'alice', 'password')).toBeUndefined();
    h.update('DTEXPIRE', null);
    const derive = credentials.createStrongCredential;
    const spy = vi
      .spyOn(credentials, 'createStrongCredential')
      .mockImplementation(async (password) => {
        const credential = await derive(password);
        h.update('TXMENUS', 'OTHER');
        return credential;
      });
    try {
      expect(await h.sessions.login(h.id, 'alice', 'password')).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
    expect(h.users.list(h.id)).toEqual([]);
    h.update('TXPASSWORD', 'not-a-digest');
    expect(await h.sessions.login(h.id, 'alice', 'password')).toBeUndefined();
    expect(h.users.list(h.id)).toEqual([]);
  } finally {
    await h.close();
  }
}, 30000);

test('CP3 grants and validity come from the configured source; owner disable and changes revoke on next request', async () => {
  const h = await fixture();
  try {
    const token = await h.sessions.login(h.id, 'alice', 'password');
    const principal = h.sessions.resolve(token)!;
    expect(h.sessions.authorizationBySessionKey(principal.sessionKey)?.menuGrant).toBe('MAIN');
    h.update('TXMENUS', 'OTHER');
    expect(h.sessions.resolve(token)).toBeUndefined();
    const fresh = await h.sessions.login(h.id, 'alice', 'password');
    expect(
      h.sessions.authorizationBySessionKey(h.sessions.resolve(fresh)!.sessionKey)?.menuGrant,
    ).toBe('OTHER');
    h.update('TXMENUS', 'ALL,MAIN');
    expect(h.sessions.resolve(fresh)).toBeUndefined();
    expect(await h.sessions.login(h.id, 'alice', 'password')).toBeUndefined();
    h.update('TXMENUS', '');
    const empty = await h.sessions.login(h.id, 'alice', 'password');
    const active = h.sessions.resolve(empty)!;
    expect(h.sessions.authorizationBySessionKey(active.sessionKey)?.menuGrant).toBe('');
    const { revision, ...profile } = h.users.list(h.id)[0]!;
    h.users.edit(h.id, { ...profile, enabled: false }, revision);
    expect(h.sessions.resolve(empty)).toBeUndefined();
  } finally {
    await h.close();
  }
}, 30000);

test('C3.9/12 owner resets unknown legacy scheme without source rewrite; runtime cannot access configuration/originals/backups', async () => {
  const h = await fixture(true, 'Unknown;1;false');
  try {
    await credentials.setupOwner(h.root, 'owner', 'owner secret');
    const app = createApp(h.store, [origin], { runtimeSessions: h.sessions });
    const owner = await loginOwner(app, 'owner', 'owner secret');
    const base = `${origin}/api/projects/${h.id}`;
    const before = readFileSync(join(h.root, h.id, 'data.sqlite3'));
    expect(
      (
        await app.request(
          origin + '/api/auth/runtime/login',
          json({ project: h.id, id: 'alice', password: 'password' }),
        )
      ).status,
    ).toBe(401);
    const listing = await app.request(base + '/users/legacy', {
      headers: { origin, cookie: owner.cookie },
    });
    expect(listing.status).toBe(200);
    const text = await listing.text();
    expect(text).not.toContain('5f4dcc3b');
    expect(text).not.toContain('TXPASSWORD');
    const reset = await app.request(
      base + '/users/legacy/reset',
      json(
        { id: 'alice', password: 'owner replacement', confirmation: 'owner replacement' },
        owner.cookie,
      ),
    );
    expect(reset.status).toBe(200);
    expect(await reset.text()).not.toContain('5f4dcc3b');
    expect(readFileSync(join(h.root, h.id, 'data.sqlite3'))).toEqual(before);
    const login = await app.request(
      origin + '/api/auth/runtime/login',
      json({ project: h.id, id: 'alice', password: 'owner replacement' }),
    );
    expect(login.status).toBe(200);
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    for (const path of [
      '/users/legacy',
      '/legacy',
      '/legacy-data',
      '/legacy-data/original',
      '/application',
      '/backup',
    ])
      expect((await app.request(base + path, { headers: { origin, cookie } })).status, path).toBe(
        403,
      );
    expect(
      (
        await app.request(
          base + '/users/legacy/reset',
          json({ id: 'alice', password: 'attack', confirmation: 'attack' }, cookie),
        )
      ).status,
    ).toBe(403);
    expect(await h.sessions.login(h.id, 'alice', 'password')).toBeUndefined();
  } finally {
    await h.close();
  }
}, 30000);

test('C3.12 backup/restore never rolls back same-project credentials; new project has no implicit migration policy', async () => {
  const h = await fixture(true);
  try {
    const oldBackup = h.store.exportBackup(h.id);
    const token = await h.sessions.login(h.id, 'alice', 'password');
    expect(await h.sessions.changePassword(token, 'password', 'replacement password')).toBe(true);
    const authBefore = readFileSync(join(h.root, '.xtea-project-users.sqlite3'));
    expect(oldBackup.files.some((file) => file.path.includes('project-users'))).toBe(false);
    const preview = h.store.previewBackup(Buffer.from(JSON.stringify(oldBackup)));
    const restored = h.store.confirmRestore(preview.id);
    expect(restored.id).not.toBe(h.id);
    expect(readFileSync(join(h.root, '.xtea-project-users.sqlite3'))).toEqual(authBefore);
    expect(h.store.legacyAccount(restored.id, 'alice')?.digest).toBe(
      '5f4dcc3b5aa765d61d8327deb882cf99',
    );
    expect(await h.sessions.login(h.id, 'alice', 'password')).toBeUndefined();
    expect(await h.sessions.login(h.id, 'alice', 'replacement password')).toBeTruthy();
    expect(await h.sessions.login(restored.id, 'alice', 'password')).toBeUndefined();
  } finally {
    await h.close();
  }
}, 30000);

test('C3.7 owner reset winning during verified-login derivation cannot be overwritten or bypassed', async () => {
  const h = await fixture();
  try {
    const original = credentials.createStrongCredential;
    const spy = vi
      .spyOn(credentials, 'createStrongCredential')
      .mockImplementation(async (password) => {
        const next = await original(password);
        const source = h.store.legacyAccount(h.id, 'alice')!;
        h.users.create(h.id, source.profile, await original('owner winner'), source.source);
        return next;
      });
    try {
      expect(await h.sessions.login(h.id, 'alice', 'password')).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
    expect(await h.sessions.login(h.id, 'alice', 'owner winner')).toBeTruthy();
    expect(h.users.list(h.id)).toHaveLength(1);
  } finally {
    await h.close();
  }
}, 30000);

test('version-one strong account storage upgrades additively without changing its verifier or enabling legacy fallback', async () => {
  const h = await fixture();
  try {
    const source = h.store.legacyAccount(h.id, 'alice')!;
    h.users.create(h.id, source.profile, await credentials.createStrongCredential('strong only'));
    const db = new DatabaseSync(join(h.root, '.xtea-project-users.sqlite3'));
    db.exec(
      'DROP TABLE project_login; DROP TABLE legacy_accounts; DROP TABLE legacy_policy; PRAGMA user_version=1',
    );
    db.close();
    const before = h.users.authentication(h.id, 'alice')!;
    expect(await h.sessions.login(h.id, 'alice', 'password')).toBeUndefined();
    expect(await h.sessions.login(h.id, 'alice', 'strong only')).toBeTruthy();
    h.users.setLegacyCharset(h.id, 'UTF-8');
    expect(h.users.authentication(h.id, 'alice')?.credentialTag).toBe(before.credentialTag);
    expect(h.users.authentication(h.id, 'alice')?.legacySource).toBeUndefined();
  } finally {
    await h.close();
  }
}, 30000);

test('C3.11 admitted legacy identity runs allowed business scripts without credential fields in presentation', async () => {
  const h = await fixture();
  try {
    const app = createApp(h.store, [origin], { runtimeSessions: h.sessions });
    const login = await app.request(
      origin + '/api/auth/runtime/login',
      json({ project: h.id, id: 'alice', password: 'password' }),
    );
    expect(login.status).toBe(200);
    const body = await login.json();
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const headers = {
      origin,
      cookie,
      'x-xtea-runtime-lifetime': body.runtimeLifetime,
      'x-xtea-tab': randomUUID(),
    };
    const base = `${origin}/api/projects/${h.id}/execute`;
    const view = await app.request(base + '/presentation', { headers });
    expect(view.status, await view.clone().text()).toBe(200);
    const raw = await view.text();
    expect(raw).not.toContain('5f4dcc3b');
    expect(raw).not.toContain('TXPASSWORD');
    const start = await app.request(base + '/' + h.f.root.id + '/start', {
      ...json({ requestId: randomUUID(), definitionRevision: 1, parameters: {} }, cookie),
      headers: { ...headers, 'content-type': 'application/json' },
    });
    expect(start.status).toBe(200);
    expect((await start.json()).status).toBe('waiting');
  } finally {
    await h.close();
  }
}, 30000);

test('C3.11 admitted runtime LoginScript cannot transform a credential into attributes/output; owner retains exact raw access', async () => {
  const h = await fixture(
    false,
    undefined,
    "var q=session.createTableOperator('SELECT substr(TXPASSWORD,1,32) AS ordinary FROM PeopleControl'); if(q.next()) session.setAttribute('leak',q.getValueOf('ordinary'));",
  );
  try {
    const app = createApp(h.store, [origin], { runtimeSessions: h.sessions });
    const login = await app.request(
      origin + '/api/auth/runtime/login',
      json({ project: h.id, id: 'alice', password: 'password' }),
    );
    expect(login.status).toBe(200);
    const body = await login.json();
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const view = await app.request(`${origin}/api/projects/${h.id}/execute/presentation`, {
      headers: {
        origin,
        cookie,
        'x-xtea-runtime-lifetime': body.runtimeLifetime,
        'x-xtea-tab': randomUUID(),
      },
    });
    expect(view.ok).toBe(false);
    const denied = await view.text();
    expect(denied).not.toContain('5f4dcc3b');
    expect(denied).not.toContain('35663464');
    expect((Reflect.get(h.store, 'sessions') as Map<unknown, unknown>).size).toBe(0);
    const owner = h.store.activeApplication(h.id);
    expect(owner.session.attributes.leak).toBe('5f4dcc3b5aa765d61d8327deb882cf99');
  } finally {
    await h.close();
  }
}, 30000);
