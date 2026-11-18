import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { executionFixture } from '../../../tests/fixtures/execution';
import { startHostHttpRetry } from '../../../tests/fixtures/host-http-retry-fixture';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as q } from './application-store';

const limits = [
  { path: '/large', message: 'HTTP response size limit', requests: 1 },
  { path: '/headers', message: 'HTTP response header size limit', requests: 1 },
  { path: '/trailers', message: 'HTTP response header size limit', requests: 1 },
  { path: '/header-count', message: 'HTTP response header count limit', requests: 1 },
  { path: '/informational-count', message: 'HTTP response header count limit', requests: 1 },
  { path: '/trailer-count', message: 'HTTP response header count limit', requests: 1 },
  { path: '/chunk-extensions', message: 'HTTP chunk extension size limit', requests: 1 },
  { path: '/loop', message: 'HTTP redirect limit', requests: 6 },
];
for (const limit of limits) {
  for (const post of [false, true]) {
    for (const rule of [false, true]) {
      test(`RV-FIX-1118a-02/04 shared terminal HTTP ${limit.path} cannot be caught before commit POST=${post} rule=${rule}`, async () => {
        const root = mkdtempSync(join(tmpdir(), 'http-terminal-limit-'));
        const server = await startHostHttpRetry(root),
          store = new ProjectStore(root);
        const id = store.create({ name: 'Terminal HTTP resource refusal' }).id;
        const f = executionFixture('TerminalHttp');
        const call = post
          ? `session.createWebServiceRequest(${JSON.stringify(server.origin + limit.path)}).execute()`
          : `session.requestWebService(${JSON.stringify(server.origin + limit.path)})`;
        const attempt = `try { ${call}; } catch (ignored) {} session.setAttribute('escaped','yes');`;
        if (rule)
          f.table.scripts.push({
            id: 'bound',
            name: 'bound',
            event: 'BC',
            phase: 'BR()',
            attributes: {},
            text: attempt,
          });
        f.root.scripts[0]!.text = `
        var a=instance.createTableOperator('Insert','${f.table.id}');a.setValueOf('ID',1);a.setValueOf('COUNT',1);a.execute();instance.commit();
        var b=instance.createTableOperator('Insert','${f.table.id}');b.setValueOf('ID',2);b.setValueOf('COUNT',2);b.execute();
        ${rule ? `var e=instance.createTableEvaluator('${f.table.id}');e.setValueOf('${f.table.id}_ID',3);e.setValueOf('${f.table.id}_COUNT',3);try {e.insert();}catch(ignored){}` : attempt}
        instance.commit();instance.returnMap.put('CONTINUED','yes');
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
          expect(state.error).toContain(limit.message);
          expect(state.commits).toBe(1);
          expect(state.outputs ?? []).toEqual([]);
          expect(store.activeApplication(id, 'owner').session.attributes.escaped).toBeUndefined();
          expect(store.hostFeedback(id, 'owner')).toContainEqual(
            expect.objectContaining({ message: expect.stringContaining(limit.message) }),
          );
          expect(server.read()).toHaveLength(limit.requests);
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
          rmSync(root, { recursive: true, force: true });
        }
      });
    }
  }
}
