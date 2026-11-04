import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vite-plus/test';
import { scriptSyntaxActivity } from '../../../packages/storage/src/application-script-syntax';
import { ProjectStore, SCRIPT_SYNTAX_BODY_LIMIT, SCRIPT_SYNTAX_MAX_TEXT } from '@xtea/storage';
import { ownerApp as createApp } from '../../../tests/fixtures/owner-auth';
import { sessionFixture } from '../../../tests/fixtures/session';

function fixture() {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-syntax-test-')));
  return { store, app: createApp(store, ['http://localhost']) };
}
const validResult = { ok: true, line: 1, column: 1, selectionStart: 0, selectionEnd: 0 };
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
  expect(await response.json()).toEqual(validResult);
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
    expect(await dangerous.json()).toEqual(validResult);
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
    classification: 'invalid',
    message: expect.stringContaining('unexpected token'),
    line: 1,
    column: 26, // code points: the emoji is one column
    selectionStart: 26, // UTF-16 units into the checked text
    selectionEnd: 27,
  });
});

test('route distinguishes native-valid unsupported syntax from native-invalid modern syntax without state changes', async () => {
  const { app, store } = fixture();
  for (const [text, classification] of [
    ['for each(var x in y) {}', 'unsupported'],
    ['const x=1;', 'web-only'],
  ] as const) {
    const response = await app.request('/api/script-syntax', json({ text }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: classification === 'web-only',
      classification,
      line: 1,
      selectionStart: expect.any(Number),
      selectionEnd: expect.any(Number),
    });
  }
  expect(store.list().projects).toEqual([]);
});

test('RV-03 route classifies native setter/block differences and rejects malformed tails', async () => {
  const { app } = fixture();
  for (const [text, classification] of [
    ['var o = { set x() {} };', 'unsupported'],
    ['"use strict"; { function f() {} }', 'web-only'],
  ] as const) {
    const response = await app.request('/api/script-syntax', json({ text }));
    expect(await response.json()).toMatchObject({
      classification,
      selectionStart: expect.any(Number),
    });
    const tail = await app.request('/api/script-syntax', json({ text: text + '\nvar tail = ;' }));
    expect(await tail.json()).toMatchObject({ ok: false, classification: 'invalid' });
  }
});
test.each([
  ['1 = 2;', 'invalid'],
  ['1 += 2;', 'invalid'],
  ['++(1);', 'invalid'],
  ['--(1);', 'invalid'],
  ['(1)++;', 'invalid'],
  ['(1)--;', 'invalid'],
  ['([x] = y);', 'web-only'],
  ['({x: x} = y);', 'web-only'],
  ['x=2; obj.x+=2; ++x; --obj[key]; x++; obj.x--;', 'valid'],
  ['this=2; this+=2; ++this; --this; this++; this--;', 'unsupported'],
] as const)('RV-04 HTTP lvalue default/exception: %s', async (text, classification) => {
  const { app } = fixture();
  const response = await app.request('/api/script-syntax', json({ text }));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    ok: classification === 'valid' || classification === 'web-only',
    ...(classification === 'valid' ? {} : { classification }),
    selectionStart: expect.any(Number),
    selectionEnd: expect.any(Number),
  });
  const tail = await app.request('/api/script-syntax', json({ text: text + '\nvar tail = ;' }));
  expect(await tail.json()).toMatchObject({ ok: false, classification: 'invalid' });
});

test.each([
  '"use strict"\nin obj; with (scope) {}',
  '"use strict"\ninstanceof obj; with (scope) {}',
  '("use strict")\nin obj; with (scope) {}',
  '("use strict")\ninstanceof obj; with (scope) {}',
  'function f(a,a) { "use strict"\nin obj; with (scope) {} }',
  'function f(a,a) { ("use strict")\ninstanceof obj; with (scope) {} }',
])('RV-05 HTTP keyword continuation has no compatibility notice: %s', async (text) => {
  const { app } = fixture();
  const response = await app.request('/api/script-syntax', json({ text }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(validResult);
  const tail = await app.request('/api/script-syntax', json({ text: text + '\nvar tail = ;' }));
  expect(await tail.json()).toMatchObject({ ok: false, classification: 'invalid' });
});

test('RV-02 another HTTP request is answered while a within-limit repetitive check actually runs', async () => {
  const { app } = fixture();
  let completed = false;
  const checking = Promise.resolve(
    app.request('/api/script-syntax', json({ text: 'function(){}\n'.repeat(150000) })),
  ).then((response) => {
    completed = true;
    return response;
  });
  await vi.waitFor(() => expect(scriptSyntaxActivity().running).toBe(1), {
    timeout: 4000,
    interval: 1,
  });
  const unrelated = await app.request('/api/projects');
  expect(unrelated.status).toBe(200);
  expect(completed).toBe(false);
  const response = await checking;
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ classification: 'unsupported', selectionStart: 0 });
  expect(scriptSyntaxActivity()).toEqual({ active: 0, running: 0 });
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
