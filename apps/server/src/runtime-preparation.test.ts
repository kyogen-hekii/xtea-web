import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { ownerApp as createApp } from '../../../tests/fixtures/owner-auth';
import { runtimePreloadFixture } from '../../../tests/fixtures/runtime-preload';

test('C7–C12 HTTP menu preparation reports diagnostics without executing; ordinary caller and skipped preload remain compatible', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'xtea-preload-api-'));
  const store = new ProjectStore(directory);
  try {
    const app = createApp(store, ['http://localhost']);
    const id = store.create({ name: 'Preload HTTP' }).id;
    const f = runtimePreloadFixture();
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const base = `/api/projects/${id}/execute`;
    const response = await app.request(base);
    expect(response.status).toBe(200);
    const headers = {
      cookie: response.headers.get('set-cookie')!.split(';')[0]!,
      'content-type': 'application/json',
    };
    const prepared = await response.json();
    expect(prepared.preload).toMatchObject({
      skipped: false,
      prepared: [{ functionId: 'ROOT' }, { functionId: 'CHILD' }, { functionId: 'LIST' }],
    });
    expect(prepared.preload.diagnostics).toHaveLength(3);
    expect(prepared.session.attributes.PreloadEffect).toBeUndefined();
    const rows = await app.request(base + '/LIST/records', { headers });
    expect((await rows.json()).records).toEqual([]);
    const started = await app.request(base + '/ROOT/start', {
      method: 'POST',
      headers,
      body: JSON.stringify({ requestId: randomUUID(), definitionRevision: 1, parameters: {} }),
    });
    expect(started.status).toBe(200);
    expect(await started.json()).toMatchObject({
      status: 'completed',
      result: { VERSION: 'first', CHILD: 'called' },
    });
    const active = await (await app.request(base, { headers })).json();
    expect(active.session.attributes.PreloadEffect).toBe('first');
    expect(active.document.menus[0].attributes.FutureMenuSetting).toBe('keep');
    expect(
      active.document.functions.find((fn: { id: string }) => fn.id === 'BAD').phrases[0].attributes
        .Value,
    ).toBe('&Unknown(kept)');
    f.document.attributes.WebSkipPreload = 'T';
    store.saveApplication(id, 1, f.definition);
    store.applyApplication(id, 2, f.document.id);
    const skipped = await (await app.request(base, { headers })).json();
    expect(skipped.preload).toMatchObject({ skipped: true, prepared: [], diagnostics: [] });
    expect(skipped.document.menus[0].attributes.FunctionsToBeLoaded).toContain('MISSING');
    // No invented menu permission field/grant in the preload response.
    expect(Object.keys(skipped.preload).sort()).toEqual([
      'diagnostics',
      'prepared',
      'requested',
      'skipped',
    ]);
  } finally {
    await store.closeExecutions();
    rmSync(directory, { recursive: true, force: true });
  }
});
