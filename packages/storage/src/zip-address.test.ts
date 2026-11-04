import { afterEach, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  newDocument,
  newField,
  type ApplicationDefinition,
  type ExecutionReply,
  type ExecutionState,
  type RecordDialog,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import {
  HostAccessPolicy,
  bindHostProject,
  hostOperation,
  presentHostAccess,
  zipAddressResponse,
  zipAddressUrl,
  type HostPresentation,
} from './host-access';
import * as transport from './host-http';
import { ProjectStore } from './index';
import { RecordInvocation } from './application-runtime';
import { startHostHttp } from '../../../tests/fixtures/host-http-fixture';
import { zipAddressFixture } from '../../../tests/fixtures/r14-zip-address';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});
async function localProvider() {
  const root = mkdtempSync(join(tmpdir(), 'xtea-postal-'));
  const server = await startHostHttp(root);
  cleanup.push(async () => {
    await server.stop();
    rmSync(root, { recursive: true, force: true });
  });
  return { root, server };
}
// The original has no endpoint configuration. Substitute only the transport URI in
// tests, retaining the real S27 sockets/authorization/parser; never contact the live provider.
function localEndpoint(origin: string) {
  const real = transport.httpRequest;
  return vi.spyOn(transport, 'httpRequest').mockImplementation((input, ...args) => {
    expect(String(input.uri)).toMatch(/^http:\/\/zip\.cgis\.biz\/xml\/zip\.php\?zn=/);
    const query = new URL(String(input.uri)).search;
    return real({ ...input, uri: origin + '/zip' + query }, ...args);
  });
}

test('ZIP uses original default, default-deny notice, proxy refusal and empty-string failure without I/O', async () => {
  const { root, server } = await localProvider();
  const db = new DatabaseSync(':memory:');
  cleanup.push(async () => db.close());
  const document = newDocument('runtime', 'Postal', 'Postal');
  const policy = new HostAccessPolicy(root);
  const events: HostPresentation[] = [];
  bindHostProject(db, policy, 'project');
  presentHostAccess(db, (event) => events.push(event));
  const call = () => hostOperation(db, document, 'owner', 'getAddressFromZipNo', ['123-4567']);
  expect(zipAddressUrl).toBe('http://zip.cgis.biz/xml/zip.php?');
  expect(call()).toBe('');
  expect(events.at(-1)).toEqual({ message: expect.stringContaining('not allowlisted') });
  expect(events.at(-1)).toEqual({ message: expect.stringContaining('Proxyを使わない設定') });
  policy.write('project', 0, { programs: [], folders: [], destinations: [server.origin] }, 'owner');
  const request = localEndpoint(server.origin);
  document.attributes.ProxyIP = '127.0.0.1';
  document.attributes.ProxyPort = '8080';
  expect(call()).toBe('');
  expect(request).not.toHaveBeenCalled();
  expect(events.at(-1)).toEqual({ message: expect.stringContaining('設定されたProxyには未対応') });
  expect(document.attributes.ProxyIP).toBe('127.0.0.1');
  expect(() => server.read()).toThrow(/ENOENT/); // no fixture request reached the server
  presentHostAccess(db, () => {
    throw Error('closed presenter');
  });
  expect(call()).toBe('');
});

test('RV-R14-1104A-02 empty ProxyIP with a nonempty ProxyPort connects directly and uses the no-proxy failure message', async () => {
  const { root, server } = await localProvider();
  const db = new DatabaseSync(':memory:');
  cleanup.push(async () => db.close());
  const document = newDocument('runtime', 'Postal', 'Postal');
  document.attributes.ProxyIP = '';
  document.attributes.ProxyPort = '8080';
  const policy = new HostAccessPolicy(root);
  const events: HostPresentation[] = [];
  bindHostProject(db, policy, 'project');
  presentHostAccess(db, (event) => events.push(event));
  policy.write('project', 0, { programs: [], folders: [], destinations: [server.origin] }, 'owner');
  localEndpoint(server.origin);
  const call = () => hostOperation(db, document, 'owner', 'getAddressFromZipNo', ['123-4567']);
  expect(call()).toBe('東京都渋谷区神宮前会社 & 支店');
  expect(server.read()).toHaveLength(1);
  expect(events).toHaveLength(0);
  policy.write('project', 1, { programs: [], folders: [], destinations: [] }, 'owner');
  expect(call()).toBe('');
  expect(events).toEqual([{ message: expect.stringContaining('Proxyを使わない設定') }]);
  expect(server.read()).toHaveLength(1);
  expect(document.attributes).toMatchObject({ ProxyIP: '', ProxyPort: '8080' });
});

test('RV-R14-1104A-03 ZIP discards truncated, huge and never-ending HTTP error bodies at headers without a failure notice', async () => {
  const { root, server } = await localProvider();
  const db = new DatabaseSync(':memory:');
  cleanup.push(async () => db.close());
  const document = newDocument('runtime', 'Postal', 'Postal');
  const policy = new HostAccessPolicy(root);
  const events: HostPresentation[] = [];
  bindHostProject(db, policy, 'project');
  presentHostAccess(db, (event) => events.push(event));
  policy.write('project', 0, { programs: [], folders: [], destinations: [server.origin] }, 'owner');
  localEndpoint(server.origin);
  for (const shape of ['truncated', 'large', 'open']) {
    expect(hostOperation(db, document, 'owner', 'getAddressFromZipNo', ['error-' + shape])).toBe(
      '',
    );
    expect(events, shape).toHaveLength(0);
  }
  expect(server.read().map((request) => request.url)).toEqual([
    '/zip?zn=errortruncated',
    '/zip?zn=errorlarge',
    '/zip?zn=erroropen',
  ]);
});

test('ZIP local XML position parser, hyphens, none, no values, HTTP error, malformed XML and message mapping', async () => {
  const { root, server } = await localProvider();
  const db = new DatabaseSync(':memory:');
  cleanup.push(async () => db.close());
  const document = newDocument('runtime', 'Postal', 'Postal');
  const policy = new HostAccessPolicy(root);
  const events: HostPresentation[] = [];
  bindHostProject(db, policy, 'project');
  presentHostAccess(db, (event) => events.push(event));
  policy.write('project', 0, { programs: [], folders: [], destinations: [server.origin] }, 'owner');
  localEndpoint(server.origin);
  const call = (zip: string) =>
    hostOperation(db, document, 'runtime:alice', 'getAddressFromZipNo', [zip]);
  expect(call('123-45-67')).toBe('東京都渋谷区神宮前会社 & 支店');
  expect(server.read()[0]).toMatchObject({ method: 'GET', url: '/zip?zn=1234567', body: '' });
  expect(call('partial')).toBe('東京都渋谷区');
  expect(call('legacy')).toBe('東京都C');
  expect(call('utf16')).toBe('東京都C');
  expect(events).toHaveLength(0);
  expect(call('empty')).toBe('');
  expect(events.pop()).toEqual({ message: '郵便番号の値が無効です。\nempty' });
  expect(call('error')).toBe('');
  expect(events).toHaveLength(0); // >=400 ignores even unsupported charset / non-XML body
  for (const zip of ['short', 'malformed']) {
    expect(call(zip)).toBe('');
    expect(events.pop()).toEqual({
      message: expect.stringContaining('WEBサービスに接続できません'),
    });
  }
  const notify = vi.fn();
  expect(
    zipAddressResponse(
      '<ZIP_result><value/><value/><value/><value/><value state="none"/><value city="none"/><value address="none"/><value company="none"/></ZIP_result>',
      'x',
      notify,
    ),
  ).toBe('nonenone'); // Session.java:3562–3576 normalizes only address/company.
  expect(notify).not.toHaveBeenCalled();
  expect(() =>
    zipAddressResponse(
      '<!DOCTYPE ZIP_result SYSTEM "http://never.test/entity"><ZIP_result/>',
      'x',
      notify,
    ),
  ).toThrow('DOCTYPE');
  expect(() => zipAddressResponse('<other/>', 'x', notify)).toThrow('ZIP_result');
  expect(policy.history('project').every((row) => !String(row.target).includes('zn='))).toBe(true);
});

for (const imported of [false, true]) {
  test(`${imported ? 'imported' : 'Web'} ZIP session root/rule bridge and retained XF200 action preserve old values, tabs, retry and protected targets`, async () => {
    const { root, server } = await localProvider();
    const f = zipAddressFixture(imported ? 'ImportedPostal' : 'OtherPostal');
    for (const id of ['ZIP4', 'HIDDENDEF', 'ZIP5', 'HIDDENRULE']) {
      f.table.fields.push({
        ...newField(id, id),
        size: 200,
        attributes: id.startsWith('HIDDEN') ? { TypeOptions: 'ZIPADRS' } : {},
      });
      f.form.fields.push({
        source: f.table.id + '.' + id,
        caption: id,
        tab: f.tab,
        visible: id !== 'HIDDENDEF',
        options: id === 'HIDDENDEF' ? 'HIDDEN' : '',
      });
    }
    f.table.scripts[0]!.text += `${f.table.id}_HIDDENRULE.setVisible(false);`;
    const code = `if(session.getAddressFromZipNo('123-4567')!=='東京都渋谷区神宮前会社 & 支店')throw Error('ZIP bridge');`;
    f.root.scripts[0]!.text = code + f.root.scripts[0]!.text;
    f.table.scripts[0]!.text = code + f.table.scripts[0]!.text;
    let definition: ApplicationDefinition = f.definition;
    if (imported) {
      const { bundle, sources } = importLegacyFiles({
        name: 'Postal',
        files: [
          {
            name: 'postal.xeaf',
            base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
          },
        ],
      });
      definition = applicationFromLegacy(
        bundle,
        Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
      );
    }
    const store = new ProjectStore(root);
    const id = store.create({ name: 'Postal' }).id;
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, definition.documents[0]!.id);
    store.writeApplicationRecord(id, f.form.id, 'create', {
      definitionRevision: 1,
      values: {
        ID: 'A',
        TITLE: 'before',
        ZIP: '1234567',
        ADDRESS: 'before address',
        READONLY: 'locked',
        DISABLED: 'disabled',
        ZIP4: '123-4567',
        ZIP5: '123-4567',
      },
    });
    store.hostAccess.write(
      id,
      0,
      { programs: [], folders: [], destinations: [server.origin] },
      'owner',
    );
    const request = localEndpoint(server.origin);
    const source = f.table.id + '.ADDRESS';
    const record = (state: ExecutionState) => {
      expect(state.status, state.error).toBe('waiting');
      expect(state.pending?.dialog.kind).toBe('record');
      return state.pending!.dialog as RecordDialog;
    };
    const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
      store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, values: {}, cancel: false, ...input },
        'owner',
      );
    let state = await store.startExecution(
      id,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    cleanup.push(async () => {
      if (store.executionState(id, state.id, 'owner').status === 'waiting')
        await store.cancelExecution(id, state.id, 'owner');
      store.endApplicationSession(id, 'owner');
    });
    expect(server.read()).toHaveLength(2); // common root + synchronous AR rule
    expect(record(state).values[source]).toBe('before address');
    const initialTab = record(state).tab;
    const hidden = ['HIDDENDEF', 'HIDDENRULE'].map((id) => f.table.id + '.' + id);
    for (const name of hidden) expect(record(state).controls[name]?.visible).toBe(false);
    for (const field of ['READONLY', 'DISABLED', 'TITLE', 'HIDDENDEF', 'HIDDENRULE']) {
      await expect(async () =>
        reply(state, {
          action: 'recordZip',
          source: f.table.id + '.' + field,
          values: { [f.table.id + '.TITLE']: 'forged' },
        }),
      ).rejects.toThrow('住所を検索できません');
      expect(store.executionState(id, state.id, 'owner')).toEqual(state);
      expect(request).toHaveBeenCalledTimes(2);
      expect(server.read()).toHaveLength(2);
    }
    // Independently exercise visibility rather than relying on editable=false as
    // a redundant guard. Removing validateZip's visibility check must fail here.
    const originalDialog = RecordInvocation.prototype.dialog;
    const hiddenOffer = vi.spyOn(RecordInvocation.prototype, 'dialog').mockImplementation(function (
      this: RecordInvocation,
      ...args
    ) {
      const dialog = originalDialog.apply(this, args);
      for (const name of hidden)
        dialog.controls[name] = { ...dialog.controls[name]!, editable: true, enabled: true };
      return dialog;
    });
    try {
      for (const name of hidden) {
        await expect(async () =>
          reply(state, {
            action: 'recordZip',
            source: name,
            values: { [f.table.id + '.TITLE']: 'forged hidden draft' },
          }),
        ).rejects.toThrow('住所を検索できません');
        expect(store.executionState(id, state.id, 'owner')).toEqual(state);
        expect(request).toHaveBeenCalledTimes(2);
        expect(server.read()).toHaveLength(2);
      }
    } finally {
      hiddenOffer.mockRestore();
    }
    state = await reply(state, {
      action: 'recordZip',
      source,
      values: { [f.table.id + '.ZIP']: '' },
    });
    expect(server.read()).toHaveLength(2);
    expect(record(state).values[source]).toBe('before address');
    state = await reply(state, {
      action: 'recordZip',
      source,
      values: { [f.table.id + '.ZIP']: '123-4567', [f.table.id + '.TITLE']: 'draft' },
    });
    expect(record(state).values[source]).toBe('東京都渋谷区神宮前会社 & 支店');
    expect(record(state).tab).toBe(initialTab);
    expect(store.executionState(id, state.id, 'owner')).toEqual(state);
    for (const zip of ['0000000', '4000000', '5000000']) {
      state = await reply(state, {
        action: 'recordZip',
        source,
        values: { [f.table.id + '.ZIP']: zip },
      });
      expect(record(state).values[source]).toBe('東京都渋谷区神宮前会社 & 支店');
    }
    state = await reply(state, { action: 'save', values: { [f.table.id + '.TITLE']: 'reject' } });
    expect(record(state).controls[f.table.id + '.TITLE']?.error).toBe('retry postal');
    state = await reply(state, {
      action: 'check',
      values: { [f.table.id + '.TITLE']: 'accepted' },
    });
    expect(record(state).messageKind).toBe('success');
    state = await reply(state, { action: 'save' });
    expect(state.status, state.error).toBe('completed');
    expect(store.applicationRecord(id, f.form.id, { ID: 'A' }).values[source]).toBe(
      '東京都渋谷区神宮前会社 & 支店',
    );
  });
}
