import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { runtimePreloadFixture } from '../../../tests/fixtures/runtime-preload';
import { ownerApp as createApp } from '../../../tests/fixtures/owner-auth';

test('the authenticated owner supplies script identity, not runtime cookies, headers or invocation parameters', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-user-api-'));
  // Login through the real owner guard; caller-controlled values are only selectors.
  const store = new ProjectStore(root, () => ({ ID: 'forged-host-adapter' }));
  try {
    const app = createApp(store, ['http://localhost']);
    const f = runtimePreloadFixture();
    f.root.scripts[0]!.text = "instance.returnMap.put('USER', session.getUserID());";
    const id = store.create({ name: 'Unbound HTTP' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const base = `/api/projects/${id}/execute`;
    const headers = {
      cookie: 'xtea-runtime=' + randomUUID(),
      'x-xtea-tab': randomUUID(),
      'x-xtea-user': 'alice',
      origin: 'http://localhost',
      'content-type': 'application/json',
    };
    const anonymous = await app.rawRequest('/api/auth/session', { headers });
    expect((await anonymous.json()).authenticated).toBe(false);
    expect((await app.rawRequest(base, { headers })).status).toBe(401);
    expect((await app.request(base, { headers })).status).toBe(200);
    const response = await app.request(base + '/ROOT/start', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { userID: 'alice', ID: 'alice' },
      }),
    });
    expect(response.status).toBe(200);
    const execution = await response.json();
    expect(execution.status, execution.error).toBe('completed');
    expect(execution.result?.USER).toBe('test-owner');
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});
