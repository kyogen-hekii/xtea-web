import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { newFunction } from '@xtea/model';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { ownerApp as createApp } from '../../../tests/fixtures/owner-auth';

for (const child of [false, true]) {
  test(`RV-03 HTTP ${child ? 'common child' : 'ordinary'}: disabled numbered UPDATE rejects direct save with 422 and keeps the same pending offer`, async () => {
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-disabled-aggregate-')));
    const id = store.create({ name: 'Disabled update' }).id;
    const definition = headerDetailFixture('HTTP');
    const document = definition.documents[0]!;
    const fn = document.functions.find((fn) => fn.type === 'XF310')!;
    fn.buttons[0]!.number = '7';
    fn.buttons[0]!.position = 0;
    const root = newFunction('HTTP_ROOT', document.tables[0]!, 'XF000');
    root.scripts = [
      {
        id: 'call',
        name: '',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `instance.callFunction('${fn.id}');`,
      },
    ];
    document.functions.push(root);
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, 'HTTP');
    const key = { TENANT: '2026', CODE: 'A' };
    store.writeApplicationRecord(id, 'HTTP_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { ...key, TITLE: 'before' },
    });
    const app = createApp(store, ['http://localhost']);
    const base = '/api/projects/' + id + '/execute';
    const cookie = (await app.request(base)).headers.get('set-cookie')!.split(';')[0]!;
    const post = (path: string, data: unknown) =>
      app.request(base + path, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify(data),
      });
    const started = await post('/' + (child ? root.id : fn.id) + '/start', {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: { ...key, DISABLED_BUTTON_LIST: '7' },
    });
    expect(started.status).toBe(200);
    const state = await started.json();
    const offer = state.pending.dialog;
    expect(offer.kind).toBe('aggregate');
    expect(offer.operations.save).toBe(false);
    const aggregate = {
      key,
      revision: offer.snapshot.revision,
      definitionRevision: 1,
      header: { TITLE: 'forged save' },
      rows: [],
    };
    const path = '/runs/' + state.id;
    const rejected = await post(path + '/reply', {
      stepId: state.pending.stepId,
      action: 'save',
      aggregate,
      values: {},
    });
    expect(rejected.status).toBe(422);
    expect((await rejected.json()).error).toContain('UPDATE');
    const resumed = await (await app.request(base + path, { headers: { cookie } })).json();
    expect(resumed.pending).toEqual(state.pending);
    const checked = await post(path + '/reply', {
      stepId: state.pending.stepId,
      action: 'check',
      aggregate,
      values: {},
    });
    expect(checked.status).toBe(200);
    const checkState = await checked.json();
    expect(checkState.pending.dialog.message).toContain('まだ保存していません');
    expect(checkState.pending.dialog.operations.save).toBe(false);
    expect(
      (await post(path + '/reply', { stepId: checkState.pending.stepId, cancel: true, values: {} }))
        .status,
    ).toBe(200);
    const baseline = await (await post('/HTTP_BATCH/aggregate', key)).json();
    expect(baseline.header.values['HTTP_PROJECT.TITLE']).toBe('before');
    expect(baseline.revision).toBe(offer.snapshot.revision);
  });
}
