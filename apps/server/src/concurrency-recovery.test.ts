import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ProjectStore } from '@xtea/storage';
import { concurrencyRecoveryFixture } from '../../../tests/fixtures/concurrency-recovery';
import { reportFixture } from '../../../tests/fixtures/report-pdf';
import { ownerApp as createApp } from '../../../tests/fixtures/owner-auth';

test('same cookie tabs cannot discover/reply/query/cancel/download another owner; auth resolver still receives the cookie identity', async () => {
  const cookieId = randomUUID();
  let user = 'one';
  const identities: string[] = [];
  const store = new ProjectStore(
    mkdtempSync(join(tmpdir(), 'xtea-tab-http-')),
    (_project, client) => {
      identities.push(client);
      return { ID: user, Name: user };
    },
  );
  const f = concurrencyRecoveryFixture('HttpTabs');
  const id = store.create({ name: 'Tab isolation' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const otherProject = store.create({ name: 'Other' }).id;
  const app = createApp(store, ['http://localhost']);
  const base = '/api/projects/' + id + '/execute';
  const one = randomUUID(),
    two = randomUUID();
  const request = (path: string, tab: string = one, method = 'GET', body?: unknown) =>
    app.request(path, {
      method,
      headers: {
        cookie: 'xtea-runtime=' + cookieId,
        'X-Xtea-Tab': tab,
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const input = { requestId: randomUUID(), definitionRevision: 1, parameters: {} };
  const state = await (
    await request(base + '/' + f.controller.id + '/start', one, 'POST', input)
  ).json();
  expect(state.status, state.error).toBe('waiting');
  const run = base + '/runs/' + state.id;
  expect((await request(base, two)).status).toBe(409);
  expect((await request(run, two)).status).toBe(404);
  expect((await request(run.replace(id, otherProject))).status).toBe(404);
  expect((await request(run, two, 'DELETE', {})).status).toBe(404);
  expect(
    (
      await request(run + '/reply', two, 'POST', {
        stepId: state.pending.stepId,
        values: {},
        cancel: false,
      })
    ).status,
  ).toBe(404);
  expect(
    (await request(run + '/query', two, 'POST', { stepId: state.pending.stepId, query: {} }))
      .status,
  ).toBe(404);
  expect(
    (await request(run + '/output/excel', two, 'POST', { stepId: state.pending.stepId })).status,
  ).not.toBe(200);
  expect((await request(run + '/outputs/' + randomUUID(), two)).status).toBe(404);
  expect((await request(run, 'not-a-tab')).status).toBe(422);
  expect(
    (await (await request(base + '/' + f.controller.id + '/start', one, 'POST', input)).json()).id,
  ).toBe(state.id);
  expect(
    (
      await request(run + '/reply', one, 'POST', {
        stepId: randomUUID(),
        values: {},
        cancel: false,
      })
    ).status,
  ).toBe(409);
  user = 'different-user';
  expect((await request(run)).status).toBe(404);
  user = 'one';
  expect(await (await request(run)).json()).toEqual(state);
  expect(identities.every((client) => client === cookieId)).toBe(true);
  await request(run, one, 'DELETE', {});
  const restarted = createApp(new ProjectStore(store.root), ['http://localhost']);
  expect(
    (
      await restarted.request(run, {
        headers: { cookie: 'xtea-runtime=' + cookieId, 'X-Xtea-Tab': one },
      })
    ).status,
  ).toBe(404);
});

test('real completed PDF bytes belong to their tab, project and authenticated user', async () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-tab-pdf-')));
  const f = reportFixture('TabPdf');
  const id = store.create({ name: 'PDF tabs' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const app = createApp(store, ['http://localhost']);
  const base = '/api/projects/' + id + '/execute';
  const cookie = 'xtea-runtime=' + randomUUID();
  const tab = randomUUID();
  const headers = { cookie, 'X-Xtea-Tab': tab, 'content-type': 'application/json' };
  const state = await (
    await app.request(base + '/' + f.root.id + '/start', {
      method: 'POST',
      headers,
      body: JSON.stringify({ requestId: randomUUID(), definitionRevision: 1, parameters: {} }),
    })
  ).json();
  expect(state.status, state.error).toBe('completed');
  const url = base + '/runs/' + state.id + '/outputs/' + state.outputs[0].id;
  expect((await app.request(url, { headers })).status).toBe(200);
  expect(
    (await app.request(url, { headers: { ...headers, 'X-Xtea-Tab': randomUUID() } })).status,
  ).toBe(404);
  expect((await app.request(url, { headers: { cookie } })).status).toBe(404);
  expect(
    (await app.request(url, { headers: { ...headers, cookie: 'xtea-runtime=' + randomUUID() } }))
      .status,
  ).toBe(404);
});
