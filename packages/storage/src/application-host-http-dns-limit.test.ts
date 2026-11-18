import { afterEach, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { newDocument } from '@xtea/model';
import { executionFixture } from '../../../tests/fixtures/execution';
import { startHostHttpRetry } from '../../../tests/fixtures/host-http-retry-fixture';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as q } from './application-store';
import { HostAccessPolicy, bindHostProject, hostOperation } from './host-access';
import * as transport from './host-http';
afterEach(() => vi.restoreAllMocks());

for (const count of [64, 65])
  for (const post of [false, true])
    for (const rule of [false, true]) {
      test(`RV-FIX-1118a-05 DNS ${count} answers POST=${post} rule=${rule}: real boundary, no truncation, catch cannot commit overflow`, async () => {
        const root = mkdtempSync(join(tmpdir(), 'http-dns-bound-'));
        const server = await startHostHttpRetry(root),
          store = new ProjectStore(root);
        const id = store.create({ name: 'DNS count boundary' }).id,
          f = executionFixture('DnsBoundary');
        const port = new URL(server.origin).port,
          origin = `http://answers.test:${port}`;
        const answers = Array.from({ length: count }, (_, i) => ({ address: `127.0.0.${i + 1}` }));
        const grants = [origin, ...answers.map((a) => `http://${a.address}:${port}`)];
        const real = transport.httpRequest;
        let lookups = 0;
        vi.spyOn(transport, 'httpRequest').mockImplementation(
          (input, post, authorize, _resolver, onStatus) =>
            real(
              input,
              post,
              authorize,
              (host) => {
                expect(host).toBe('answers.test');
                lookups++;
                return answers;
              },
              onStatus,
            ),
        );
        const call = post
          ? `session.createWebServiceRequest(${JSON.stringify(origin + '/ok')}).execute()`
          : `session.requestWebService(${JSON.stringify(origin + '/ok')})`;
        const attempt = `try { ${call}; } catch (ignored) {} session.setAttribute('escaped','yes');`;
        if (rule)
          f.table.scripts.push({
            id: 'dns',
            name: 'dns',
            event: 'BC',
            phase: 'BR()',
            attributes: {},
            text: attempt,
          });
        f.root.scripts[0]!.text = `
      var a=instance.createTableOperator('Insert','${f.table.id}');a.setValueOf('ID',1);a.setValueOf('COUNT',1);a.execute();instance.commit();
      var b=instance.createTableOperator('Insert','${f.table.id}');b.setValueOf('ID',2);b.setValueOf('COUNT',2);b.execute();
      ${rule ? `var e=instance.createTableEvaluator('${f.table.id}');e.setValueOf('${f.table.id}_ID',3);e.setValueOf('${f.table.id}_COUNT',3);try{e.insert();}catch(ignored){}` : attempt}
      instance.commit();instance.returnMap.put('DONE','yes');
    `;
        try {
          store.saveApplication(id, 0, f.definition);
          store.applyApplication(id, 1, f.document.id);
          store.hostAccess.write(
            id,
            0,
            { programs: [], folders: [], destinations: grants },
            'owner',
          );
          expect(store.hostAccess.read(id).policy.destinations).toEqual(grants);
          const state = await store.startExecution(
            id,
            f.root.id,
            { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
            'owner',
          );
          expect(state.status, state.error).toBe(count === 64 ? 'completed' : 'failed');
          expect(state.commits).toBe(count === 64 ? 2 : 1);
          expect(lookups).toBe(1);
          expect(server.read()).toHaveLength(count === 64 ? 1 : 0);
          if (count === 65) {
            expect(state.error).toContain('HTTP DNS answer count limit (64)');
            expect(state.outputs ?? []).toEqual([]);
            expect(store.activeApplication(id, 'owner').session.attributes.escaped).toBeUndefined();
            expect(store.hostFeedback(id, 'owner')).toContainEqual(
              expect.objectContaining({
                message: expect.stringContaining('HTTP DNS answer count limit'),
              }),
            );
          } else {
            expect(store.activeApplication(id, 'owner').session.attributes.escaped).toBe('yes');
            expect(store.hostFeedback(id, 'owner')).toEqual([]);
          }
          const db = new DatabaseSync(join(root, id, 'data.sqlite3'));
          try {
            expect(
              db
                .prepare(
                  `SELECT ID FROM ${q(physicalTable(db, f.document.id, f.table.id))} ORDER BY ID`,
                )
                .all(),
            ).toEqual(
              count === 65
                ? [{ ID: 1 }]
                : rule
                  ? [{ ID: 1 }, { ID: 2 }, { ID: 3 }]
                  : [{ ID: 1 }, { ID: 2 }],
            );
          } finally {
            db.close();
          }
        } finally {
          await store.closeExecutions();
          await server.stop();
          rmSync(root, { recursive: true, force: true });
        }
      });
    }

test.each(['empty', 'invalid', 'not-array', 'lookup-failure'] as const)(
  'ordinary DNS %s remains nonthrowing GET/POST and sends nothing',
  async (kind) => {
    const root = mkdtempSync(join(tmpdir(), 'http-dns-input-')),
      server = await startHostHttpRetry(root);
    const db = new DatabaseSync(':memory:'),
      policy = new HostAccessPolicy(root),
      document = newDocument('runtime', 'DnsInput', 'DNS input');
    const origin = `http://answers.test:${new URL(server.origin).port}`;
    const resolver: transport.HttpResolver = () => {
      if (kind === 'lookup-failure')
        throw Object.assign(Error('Unknown host'), { code: 'ENOTFOUND' });
      if (kind === 'not-array') return {} as unknown as { address: string }[];
      return kind === 'empty' ? [] : [{ address: 'not-an-IP' }];
    };
    try {
      bindHostProject(db, policy, 'project');
      policy.write(
        'project',
        0,
        { programs: [], folders: [], destinations: [origin, server.origin] },
        'owner',
      );
      expect(
        hostOperation(db, document, 'owner', 'requestWebService', [origin + '/ok'], resolver),
      ).toBeNull();
      expect(
        hostOperation(db, document, 'owner', 'createWebServiceRequest', [origin + '/ok'], resolver),
      ).toMatch(/^ERROR:/);
      expect(server.read()).toEqual([]);
    } finally {
      db.close();
      await server.stop();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

for (const item of [
  { path: '/xml-depth', message: 'HTTP ZIP XML depth limit (64).' },
  { path: '/xml-nodes', message: 'HTTP ZIP XML node count limit (100000).' },
  { path: '/xml-malformed', message: '' },
])
  test(`R3 shared ZIP parser ${item.path}: quota is terminal, malformed XML is ordinary`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'http-zip-parser-')),
      server = await startHostHttpRetry(root),
      store = new ProjectStore(root);
    const id = store.create({ name: 'HTTP XML quota' }).id,
      f = executionFixture('ZipQuota');
    const real = transport.httpRequest;
    vi.spyOn(transport, 'httpRequest').mockImplementation((input, ...args) =>
      real({ ...input, uri: server.origin + item.path }, ...args),
    );
    f.root.scripts[0]!.text = `
    var a=instance.createTableOperator('Insert','${f.table.id}');a.setValueOf('ID',1);a.setValueOf('COUNT',1);a.execute();instance.commit();
    var b=instance.createTableOperator('Insert','${f.table.id}');b.setValueOf('ID',2);b.setValueOf('COUNT',2);b.execute();
    try { session.getAddressFromZipNo('1234567'); } catch(ignored){}
    instance.commit();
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
      expect(state.status, state.error).toBe(item.message ? 'failed' : 'completed');
      expect(state.commits).toBe(item.message ? 1 : 2);
      if (item.message) expect(state.error).toBe(item.message);
      expect(server.read()).toHaveLength(1);
      const db = new DatabaseSync(join(root, id, 'data.sqlite3'));
      try {
        expect(
          db
            .prepare(
              `SELECT ID FROM ${q(physicalTable(db, f.document.id, f.table.id))} ORDER BY ID`,
            )
            .all(),
        ).toEqual(item.message ? [{ ID: 1 }] : [{ ID: 1 }, { ID: 2 }]);
      } finally {
        db.close();
      }
    } finally {
      await store.closeExecutions();
      await server.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

test('ordinary HTTP shape/type errors are not resource refusals', () => {
  const root = mkdtempSync(join(tmpdir(), 'http-shape-')),
    db = new DatabaseSync(':memory:'),
    policy = new HostAccessPolicy(root);
  const document = newDocument('runtime', 'Shapes', 'Shapes'),
    origin = 'http://example.test';
  try {
    bindHostProject(db, policy, 'project');
    policy.write('project', 0, { programs: [], folders: [], destinations: [origin] }, 'owner');
    expect(hostOperation(db, document, 'owner', 'requestWebService', [42])).toBeNull();
    for (const args of [
      [42],
      [origin, 'UTF-8', {}],
      [origin, 'UTF-8', [], {}],
      [origin, 'UTF-8', [['one']]],
      [origin, 'UTF-8', [[1, 'two']]],
    ])
      expect(hostOperation(db, document, 'owner', 'createWebServiceRequest', args)).toMatch(
        /^ERROR:/,
      );
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
