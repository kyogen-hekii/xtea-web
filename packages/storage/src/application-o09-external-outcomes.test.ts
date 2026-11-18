import { expect, test } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID, createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  newDocument,
  newTable,
  newField,
  newFunction,
  type ApplicationDefinition,
} from '@xtea/model';
import reference from '../../../docs/inventory/driver-external-outcomes-1113b-reference.json';
import { provenanceErrors } from '../../../tools/o09-comparison';
import { readO09CapturedInput } from '../../../tests/fixtures/o09-captured-input';
import { legacyAuthFixture } from '../../../tests/fixtures/legacy-auth';
import { executionFixture } from '../../../tests/fixtures/execution';
import { workspaceBytes } from '../../../tests/fixtures/workspace-files';
import { startHostHttp } from '../../../tests/fixtures/host-http-fixture';
import { RuntimeSessions } from '../../../apps/server/src/runtime-auth';
import { ProjectUsers } from '../../../apps/server/src/project-users';
import { ProjectStore } from './index';
import { workspaceOperation } from './workspace-files';
import { physicalTable, quoteIdentifier as q } from './application-store';
import { isTerminalHostError } from './errors';
import { HostAccessPolicy, bindHostProject, presentHostAccess, hostOperation } from './host-access';
const hash = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
test('W17 actual original methods and owned runtime inputs qualify without inventing D1 D5 or OS delivery', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  const input = JSON.parse(
    readO09CapturedInput(reference, 'tests/fixtures/o09-external-input.json'),
  );
  for (const side of ['binary', 'pinned'] as const) {
    expect(reference[side].externalScope.nodeSha256).toBe(input.nodeSha256);
    const large = reference[side].externalHttp.find((c) => c.case === 'GET/large')!;
    expect(large.length).toBe(2 * 1024 * 1024 + 1);
    expect(large.sha256).toBe(hash(Buffer.alloc(large.length!)));
    expect(large.requests).toHaveLength(1);
    const ids = reference[side].legacyIdentity;
    expect(ids[0]!.error).toBe('java.lang.ClassCastException');
    expect(ids[0]!.errorStack).toContain('DialogLogin.isValidPassword');
    expect(ids[1]!.valid).toBe(true);
    for (const item of ids) expect(item.after).toEqual(item.before);
    expect(reference[side].legacyIdentityRows.getters).toEqual({
      ID: 'alice',
      Name: 'Alice',
      EmployeeNo: '007',
      EmailAddress: 'alice@example.test',
    });
    expect(
      reference[side].fileChoices.map((c) =>
        c.returned === '' ? 'cancel' : c.returned.endsWith('payload.bin'),
      ),
    ).toEqual([true, true, 'cancel']);
    for (const file of reference[side].externalFiles) {
      expect(file.copied.sha256).toBe(hash(workspaceBytes));
      expect(file.renamed).toBe(true);
      expect(file.deleted).toBe(true);
      expect(file.deletedTwice).toBe(false);
      expect(file.pending.durable).toEqual([]);
    }
  }
  const stable = (side: typeof reference.binary) => ({
    identities: side.legacyIdentity.map(
      ({ case: kind, user, passwordKind, valid, error, before, after, digest, attributes }) => ({
        kind,
        user,
        passwordKind,
        valid,
        error,
        before,
        after,
        digest,
        attributes,
      }),
    ),
    attributes: side.userAttributes,
    files: side.externalFiles.map(
      ({ case: kind, copied, returnMap, pending, renamed, deleted, deletedTwice }) => ({
        kind,
        copied,
        returnMap,
        pending,
        renamed,
        deleted,
        deletedTwice,
      }),
    ),
    programs: side.externalPrograms.map(({ arguments: args, returned }) => ({ args, returned })),
    http: side.externalHttp.map((item) => ({
      case: item.case,
      result: item.case === 'POST/echo' ? JSON.parse(item.returned!).body : item.returned,
      length: item.length,
      sha256: item.sha256,
      requests: item.requests?.length,
    })),
  });
  expect(stable(reference.binary)).toEqual(stable(reference.pinned));
});
type Identity = (typeof reference.binary.legacyIdentity)[number];
async function identity(imported: boolean, item: Identity) {
  const f = legacyAuthFixture(imported),
    store = new ProjectStore(mkdtempSync(join(tmpdir(), 'o09-legacy-'))),
    id = store.create({ name: 'Actual credential counterpart' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const path = join(store.root, id, 'data.sqlite3'),
    db = new DatabaseSync(path),
    row = item.before[0]!;
  try {
    db.prepare(
      `INSERT INTO ${q(physicalTable(db, f.document.id, f.users.id))}(IDUSER,TXPASSWORD,DTVALID,DTEXPIRE,TXNAME,NREMPLOYEE,TXEMAIL,TXMENUS) VALUES(?,?,?,?,?,?,?,?)`,
    ).run(
      row.IDUSER,
      row.TXPASSWORD,
      row.DTVALID,
      row.DTEXPIRE,
      row.TXNAME,
      row.NREMPLOYEE,
      row.TXEMAIL,
      row.TXMENUS,
    );
    db.prepare(
      `INSERT INTO ${q(physicalTable(db, f.document.id, f.categories.id))}(IDUSERKUBUN) VALUES(?)`,
    ).run('KBCALENDAR');
    db.prepare(
      `INSERT INTO ${q(physicalTable(db, f.document.id, f.variants.id))}(IDVARIANT,TXVALUE) VALUES(?,?)`,
    ).run('LOGIN_PERMITTED', 'T');
  } finally {
    db.close();
  }
  const before = readFileSync(path),
    users = new ProjectUsers(store.root);
  users.setLegacyCharset(id, 'UTF-8');
  const sessions = new RuntimeSessions(store);
  try {
    const token = await sessions.login(
      id,
      item.user,
      item.passwordKind === 'correct' ? 'password' : 'wrong',
    );
    expect(readFileSync(path)).toEqual(before);
    const source = new DatabaseSync(path);
    try {
      expect(
        source
          .prepare(
            `SELECT ${Object.keys(item.after[0]!).map(q).join(',')} FROM ${q(physicalTable(source, f.document.id, f.users.id))} ORDER BY IDUSER`,
          )
          .all(),
      ).toEqual(item.after);
    } finally {
      source.close();
    }
    return { valid: Boolean(token), user: users.authentication(id, 'alice')?.user };
  } finally {
    sessions.closeRecovery();
    await store.closeExecutions();
  }
}
const identities = new Map<string, ReturnType<typeof identity>>();
function observedIdentity(imported: boolean, item: Identity) {
  const key = imported + item.case;
  if (!identities.has(key)) identities.set(key, identity(imported, item));
  return identities.get(key)!;
}
for (const item of reference.binary.legacyIdentity) {
  test.each([false, true])(`W17 actual legacy login ${item.case} imported=%s`, async (imported) => {
    const result = await observedIdentity(imported, item);
    if (item.case === 'nullable-expiry') expect(result.valid).toBe(true);
    else expect(result.valid).toBe(item.valid);
    if (result.valid) expect(result.user).toMatchObject({ menuGrant: 'MAIN' });
  });
  if (item.case === 'nullable-expiry')
    test.fails.each([false, true])(
      `O09-1113B-29 nullable expiry native login outcome imported=%s`,
      async (imported) => {
        expect((await observedIdentity(imported, item)).valid).toBe(item.valid);
      },
    );
}
for (const item of reference.binary.externalFiles)
  test.each([false, true])(
    `W17 immediate file effects ${item.case} imported=%s`,
    async (imported) => {
      const document = newDocument('runtime', 'ExternalFiles', 'External files'),
        table = newTable('EXTERNAL_PENDING', 'Pending');
      table.fields = [{ ...newField('ID', 'ID'), type: 'INTEGER', nullable: false }];
      table.keys = [{ type: 'PK', fields: ['ID'] }];
      document.tables = [table];
      const fn = newFunction('External_Run', table, 'XF000');
      fn.table = '';
      fn.fields = [];
      fn.scripts = [
        {
          id: 'actual',
          name: 'actual',
          event: 'execute',
          phase: '',
          attributes: {},
          text: item.script,
        },
      ];
      document.functions = [fn];
      let definition: ApplicationDefinition = {
        formatVersion: 2 as const,
        documents: [document],
        mappings: [],
      };
      if (imported) {
        const { importLegacyFiles, applicationFromLegacy, exportRuntimeFunctionsXml } =
          await import('@xtea/legacy-import');
        const { bundle, sources } = importLegacyFiles({
          name: 'External imported',
          files: [
            {
              name: 'external.xeaf',
              base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
            },
          ],
        });
        definition = applicationFromLegacy(
          bundle,
          Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
        );
      }
      const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'o09-external-file-'))),
        id = store.create({ name: 'Immediate files' }).id;
      try {
        store.saveApplication(id, 0, definition);
        store.applyApplication(id, 1, definition.documents[0]!.id);
        store.putWorkspaceFile(id, 0, 'in/payload.bin', workspaceBytes.toString('base64'));
        const state = await store.startExecution(
          id,
          fn.id,
          { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
          'owner',
        );
        const bytes = store.readWorkspaceFile(id, 'before.bin').bytes;
        expect(hash(bytes)).toBe(item.copied.sha256);
        const main = join(store.root, id, 'data.sqlite3');
        expect(workspaceOperation(main, 'rename', 'before.bin', 'renamed.bin')).toBe(item.renamed);
        expect(workspaceOperation(main, 'delete', 'renamed.bin')).toBe(item.deleted);
        expect(workspaceOperation(main, 'delete', 'renamed.bin')).toBe(item.deletedTwice);
        const db = new DatabaseSync(join(store.root, id, 'data.sqlite3'));
        try {
          expect(
            db
              .prepare(
                `SELECT * FROM ${q(physicalTable(db, definition.documents[0]!.id, table.id))}`,
              )
              .all(),
          ).toEqual(item.pending.durable);
        } finally {
          db.close();
        }
        expect(['completed', 'failed', 'cancelled']).toContain(state.status);
        if (item.case === 'normal') expect(state.result?.COPIED).toBe(item.returnMap.COPIED);
        else expect(state.status).not.toBe('waiting');
      } finally {
        await store.closeExecutions();
      }
    },
  );
for (const item of reference.binary.externalPrograms)
  test(`W17 actual program ${item.arguments}`, () => {
    const root = mkdtempSync(join(tmpdir(), 'o09-program-')),
      policy = new HostAccessPolicy(root),
      db = new DatabaseSync(':memory:'),
      document = newDocument('runtime', 'Program', 'Program');
    try {
      bindHostProject(db, policy, 'project');
      policy.write(
        'project',
        0,
        { programs: [process.execPath], folders: [], destinations: [] },
        'owner',
      );
      const actual = hostOperation(db, document, 'runtime:alice', 'executeProgram', [
        process.execPath + '\t' + resolve('tests/fixtures/host-program.mjs') + ' ' + item.arguments,
      ]);
      expect(actual).toBe(item.returned);
    } finally {
      db.close();
    }
  });
test('W17 Desktop peer invocation intent has a real granted Web delivery consumer', () => {
  const native = reference.binary.externalDelivery,
    root = mkdtempSync(join(tmpdir(), 'o09-delivery-')),
    db = new DatabaseSync(':memory:'),
    policy = new HostAccessPolicy(root),
    document = newDocument('runtime', 'Delivery', 'Delivery'),
    events: unknown[] = [];
  try {
    bindHostProject(db, policy, 'project');
    presentHostAccess(db, (event) => events.push(event));
    policy.write(
      'project',
      0,
      { programs: [], folders: [root], destinations: ['https://example.test'] },
      'owner',
    );
    writeFileSync(join(root, 'readme.txt'), 'text');
    hostOperation(db, document, 'runtime:alice', 'browseFile', [native.calls[0]!.target]);
    hostOperation(db, document, 'runtime:alice', 'editFile', [join(root, 'readme.txt')]);
    expect(native.calls.map((c) => c.method)).toEqual(['browse', 'edit']);
    expect(events).toEqual([
      { url: native.calls[0]!.target },
      {
        name: native.calls[1]!.target!.replaceAll('\\', '/').split('/').at(-1),
        bytes: Buffer.from('text'),
      },
    ]);
  } finally {
    db.close();
  }
});
async function httpCase(item: (typeof reference.binary.externalHttp)[number]) {
  const root = mkdtempSync(join(tmpdir(), 'o09-http-')),
    server = await startHostHttp(root),
    db = new DatabaseSync(':memory:'),
    policy = new HostAccessPolicy(root),
    document = newDocument('runtime', 'Http', 'HTTP'),
    notices: unknown[] = [];
  try {
    bindHostProject(db, policy, 'project');
    presentHostAccess(db, (event) => notices.push(event));
    policy.write(
      'project',
      0,
      { programs: [], folders: [], destinations: [server.origin] },
      'owner',
    );
    const get = item.case.startsWith('GET'),
      path = item.case.slice(get ? 3 : 4);
    let value: string | null | undefined;
    let failure: unknown;
    try {
      value = hostOperation(
        db,
        document,
        'runtime:alice',
        get ? 'requestWebService' : 'createWebServiceRequest',
        get
          ? [server.origin + path, 'UTF-8']
          : [
              server.origin + path,
              'UTF-8',
              [
                ['a', 'one two'],
                ['a', '+&='],
              ],
              [['X-Test', 'ok']],
            ],
      );
    } catch (error) {
      if (!isTerminalHostError(error)) throw error;
      failure = error;
    }
    return { value, failure, requests: server.read(), notices };
  } finally {
    db.close();
    await server.stop();
  }
}
test.each([false, true])(
  'O09-1113B-31 visible response-bound refusal preserves a committed prefix and rolls back pending writes POST=%s',
  async (post) => {
    const root = mkdtempSync(join(tmpdir(), 'o09-http-atomic-')),
      server = await startHostHttp(root),
      store = new ProjectStore(root),
      id = store.create({ name: 'Bounded HTTP atomic refusal' }).id,
      f = executionFixture('HttpBound');
    f.root.scripts[0]!.text = `
    var a=instance.createTableOperator('Insert','${f.table.id}');a.setValueOf('ID',1);a.setValueOf('COUNT',1);a.execute();instance.commit();
    var b=instance.createTableOperator('Insert','${f.table.id}');b.setValueOf('ID',2);b.setValueOf('COUNT',2);b.execute();
    try { ${post ? `session.createWebServiceRequest(${JSON.stringify(server.origin + '/large')}).execute()` : `session.requestWebService(${JSON.stringify(server.origin + '/large')})`}; } catch (ignored) {}
    instance.commit(); // A catchable failure/null/ERROR return would wrongly commit ID2.
    instance.returnMap.put('IGNORED_LIMIT','continued');
  `;
    try {
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.document.id);
      store.hostAccess.write(
        id,
        0,
        { programs: [], folders: [], destinations: [server.origin] },
        'owner',
      );
      const state = await store.startExecution(
        id,
        f.root.id,
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        'owner',
      );
      expect(state.status).toBe('failed');
      expect(state.error).toContain('HTTP response size limit');
      expect(state.commits).toBe(1);
      expect(state.outputs ?? []).toEqual([]);
      expect(store.hostFeedback(id, 'owner')).toEqual([
        expect.objectContaining({ message: expect.stringContaining('HTTP response size limit') }),
      ]);
      expect(server.read()).toHaveLength(1);
      const db = new DatabaseSync(join(root, id, 'data.sqlite3'));
      try {
        expect(
          db
            .prepare(
              `SELECT ID FROM ${q(physicalTable(db, f.document.id, f.table.id))} ORDER BY ID`,
            )
            .all(),
        ).toEqual([{ ID: 1 }]);
      } finally {
        db.close();
      }
    } finally {
      await store.closeExecutions();
      await server.stop();
    }
  },
);
const http = new Map<string, ReturnType<typeof httpCase>>();
function observedHttp(item: (typeof reference.binary.externalHttp)[number]) {
  if (!http.has(item.case)) http.set(item.case, httpCase(item));
  return http.get(item.case)!;
}
for (const item of reference.binary.externalHttp) {
  test(`W17 actual HTTP ${item.case}`, async () => {
    const result = await observedHttp(item);
    if (item.case === 'GET/large') {
      expect(item.length).toBe(2097153);
      expect(result.value).toBeUndefined();
      expect(isTerminalHostError(result.failure)).toBe(true);
      expect(result.notices.length).toBeGreaterThan(0);
    } else if (item.case === 'GET/broken') {
      expect(result.value).toBe(item.returned);
      expect(result.requests).toHaveLength(item.requests!.length);
      expect(item.requests).toHaveLength(4);
    } else if (item.case === 'POST/echo') {
      const native = JSON.parse(item.returned!),
        actual = JSON.parse(result.value as string);
      expect(actual.method).toBe(native.method);
      expect(actual.url).toBe(native.url);
      expect(actual.body).toBe(native.body);
      expect(actual.parameters).toEqual(native.parameters);
      expect(actual.headers['x-test']).toBe(native.headers['x-test']);
      expect(actual.headers['content-type']).toBe(native.headers['content-type']);
    } else if (item.case === 'POST/broken') {
      expect(result.value).toMatch(/^ERROR:/);
      expect(item.returned).toMatch(/^ERROR:/);
      expect(result.requests).toHaveLength(1);
    } else expect(result.value).toBe(item.returned);
  });
  if (item.case === 'GET/broken')
    test('O09-1113B-30 original GET retry effects are retained', async () => {
      const result = await observedHttp(item);
      expect(result.requests).toHaveLength(item.requests!.length);
    });
  if (item.case === 'GET/large')
    test('O09-1113B-31 Web visibly refuses oversized HTTP under ADR0009', async () => {
      const result = await observedHttp(item);
      expect(result.value).toBeUndefined(); // No truncated string or ignorable null return.
      expect(isTerminalHostError(result.failure)).toBe(true);
      expect(result.failure).toMatchObject({ message: 'HTTP response size limit (2 MiB).' });
      expect(result.requests).toHaveLength(1); // Body consumption is not retried.
      expect(result.notices).toEqual([
        { message: expect.stringContaining('HTTP response size limit') },
      ]);
      // Original body measurement stays independent of the Web refusal.
      expect(item.length).toBe(2097153);
      expect(item.sha256).toBe(hash(Buffer.alloc(item.length!)));
    });
}
