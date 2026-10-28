import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { createApp } from './app';
import { setupOwner } from './owner-credentials';
import { loginOwner } from '../../../tests/fixtures/owner-auth';

const origin = 'http://localhost';

test('sub-DB status requires a real owner and same-origin proof; binding has no HTTP route', async () => {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 'i04-auth-'));
  try {
    await setupOwner(root, 'owner', 'local password');
    const store = new ProjectStore(root);
    const project = store.create({ name: 'Sub-DB authorization' });
    const application = store.application(project.id);
    const document = application.definition.documents.find((item) => item.kind === 'runtime')!;
    document.editorSystem!.subDBs = [
      { id: 'READ', attributes: { ID: 'READ', Password: 'secret' } },
    ];
    store.saveApplication(project.id, application.revision, application.definition);
    const source = join(root, 'local-source.sqlite');
    const db = new DatabaseSync(source);
    db.exec('CREATE TABLE rows(id INTEGER PRIMARY KEY);INSERT INTO rows VALUES(1)');
    db.close();
    const binding = store.bindSubDb(project.id, 'READ', source, document.id);
    const app = createApp(store, [origin]);
    const path = origin + '/api/projects/' + project.id + '/subdb';
    expect((await app.request(path, { headers: { origin } })).status).toBe(401);
    const { cookie } = await loginOwner(app, 'owner', 'local password');
    expect((await app.request(path, { headers: { cookie } })).status).toBe(403);
    expect(
      (await app.request(path, { headers: { cookie, origin: 'https://evil.example' } })).status,
    ).toBe(403);
    const status = await app.request(path, { headers: { cookie, origin } });
    expect(status.status).toBe(200);
    const text = await status.text();
    expect(text).not.toContain(source);
    expect(text).not.toContain('secret');
    expect(JSON.parse(text).entries).toMatchObject([
      { id: 'READ', status: 'bound', file: 'subdb/' + binding.sha256 + '.sqlite3' },
    ]);
    for (const suffix of ['', '/bind', '/unbind'])
      for (const method of ['POST', 'PUT', 'DELETE']) {
        const init = {
          method,
          headers: { origin, 'content-type': 'application/json' },
          body: JSON.stringify({ id: 'READ', source }),
        };
        expect((await app.request(path + suffix, init)).status).toBe(401);
        expect(
          (await app.request(path + suffix, { ...init, headers: { ...init.headers, cookie } }))
            .status,
        ).toBe(404);
      }
    expect(store.subDbs(project.id)[0]!.file).toBe('subdb/' + binding.sha256 + '.sqlite3');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
