import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { ProjectStore, SCRIPT_SYNTAX_BODY_LIMIT, SCRIPT_SYNTAX_MAX_TEXT } from '@xtea/storage';
import { ownerApp as createApp } from '../../../tests/fixtures/owner-auth';
import { sessionFixture } from '../../../tests/fixtures/session';

function fixture() {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-syntax-test-')));
  return { store, app: createApp(store, ['http://localhost']) };
}
const json = (body: unknown, method = 'POST') => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

/** Seeds one project with an applied definition and one business record. */
function seeded(store: ProjectStore) {
  const id = store.create({ name: '構文検査の業務データ' }).id;
  store.saveApplication(id, 0, sessionFixture());
  store.applyApplication(id, 1, 'AGENDA');
  store.writeApplicationRecord(id, 'AGENDA_EDIT', 'create', {
    definitionRevision: 1,
    values: { ID: '1', DAY: '2028-03-01', NOTE: '変更されていない' },
  });
  return id;
}

test('checks current unsaved text compile-only: dangerous bodies never run', async () => {
  const { store, app } = fixture();
  const response = await app.request('/api/script-syntax', json({ text: 'var x = 1;' }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true });
  expect(response.headers.get('set-cookie')).toBeNull(); // No execution session is opened.

  // If any of these were executed instead of compiled, they would throw, hang, or call hosts.
  for (const text of [
    'cancelWithMessage("検査が実行されました");',
    'for(;;){}',
    'while (true) { createTableOperator("DELETE", "T").execute(); }',
    'throw new Error("never");',
    '__control("{}"); __table("{}"); __session("{}"); __evaluator("{}");',
  ]) {
    const dangerous = await app.request('/api/script-syntax', json({ text }));
    expect(dangerous.status).toBe(200);
    expect(await dangerous.json()).toEqual({ ok: true });
  }
  expect(store.list().projects).toHaveLength(0); // The checks created no project or persisted file.
});

test('checking leaves business data, revisions and the project list untouched', async () => {
  const { store, app } = fixture();
  const id = seeded(store);
  const before = {
    state: store.application(id),
    record: store.applicationRecord(id, 'AGENDA_EDIT', { ID: '1' }),
    projects: store.list().projects.length,
  };
  const response = await app.request(
    '/api/script-syntax',
    json({ text: '// 日本語のコメント\nvar x = ;' }),
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ ok: false });
  expect(store.application(id)).toEqual(before.state); // revision and definition unchanged
  expect(store.applicationRecord(id, 'AGENDA_EDIT', { ID: '1' })).toEqual(before.record);
  expect(store.list().projects).toHaveLength(before.projects);
});

test('reports the engine position and UTF-16 selection for invalid scripts', async () => {
  const { app } = fixture();
  const response = await app.request(
    '/api/script-syntax',
    json({ text: 'const 名 = "😀"; const x = ;' }),
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    ok: false,
    message: expect.stringContaining('unexpected token'),
    line: 1,
    column: 26, // code points: the emoji is one column
    selectionStart: 26, // UTF-16 units into the checked text
    selectionEnd: 27,
  });
});

test('rejects malformed requests without asserting any syntax verdict', async () => {
  const { store, app } = fixture();
  seeded(store);
  const invalid = async (body: unknown) => {
    const response = await app.request('/api/script-syntax', json(body));
    expect(response.status).toBe(422);
    expect((await response.json()).error).toBeTruthy();
  };
  await invalid('not json');
  await invalid({});
  await invalid({ text: 12 });
  await invalid({ text: 'var x = 1;', extra: true });
  await invalid({ text: 'a'.repeat(SCRIPT_SYNTAX_MAX_TEXT + 1) });

  const nonJson = await app.request('/api/script-syntax', {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: 'var x = 1;',
  });
  expect(nonJson.status).toBe(415);

  const oversize = await app.request('/api/script-syntax', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'a'.repeat(SCRIPT_SYNTAX_BODY_LIMIT) }),
  });
  expect(oversize.status).toBe(413);

  expect((await app.request('/api/script-syntax')).status).toBe(404);
  expect(store.list().projects).toHaveLength(1); // The failed attempts left no trace either.
});
