import { afterEach, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import type { ApplicationDefinition } from '@xtea/model';
import { zipAddressFixture } from '../../../tests/fixtures/r14-zip-address';
import { startHostHttpRetry } from '../../../tests/fixtures/host-http-retry-fixture';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as q } from './application-store';
import { RecordInvocation } from './application-runtime';
import { StorageError } from './errors';
import { zipAddressUrl } from './host-access';
import * as transport from './host-http';
afterEach(() => vi.restoreAllMocks());

for (const item of [
  { path: '/xml-depth', message: 'HTTP ZIP XML depth limit (64).' },
  { path: '/xml-nodes', message: 'HTTP ZIP XML node count limit (100000).' },
])
  for (const imported of [false, true])
    for (const handling of ['catch', 'finally'] as const) {
      test(`RV-FIX-1118a-06 retained ZIPADRS ${item.path} imported=${imported} parent=${handling}: terminal unwind fences save and commit`, async () => {
        const root = mkdtempSync(join(tmpdir(), 'zip-direct-terminal-'));
        const server = await startHostHttpRetry(root),
          store = new ProjectStore(root);
        const id = store.create({ name: 'Direct postal resource refusal' }).id;
        const f = zipAddressFixture('DirectPostal');
        const insert = (key: string) =>
          `var op=instance.createTableOperator('Insert','${f.log.id}');op.setValueOf('ID','${key}');op.setValueOf('TEXT','${key}');op.execute();`;
        f.root.scripts[0]!.text = `
      ${insert('PREFIX')}
      session.setAttribute('committed','kept');instance.commit();
      ${insert('PENDING')}
      session.setAttribute('pending','discard');
      instance.parmMap.put('ID','A');instance.parmMap.put('INSTANCE_MODE','EDIT');
      ${
        handling === 'catch'
          ? `try {instance.callFunction('${f.form.id}');}catch(ignored){} instance.commit();`
          : `try {instance.callFunction('${f.form.id}');}finally{instance.commit();}`
      }
      ${insert('AFTER')}
      instance.commit();instance.returnMap.put('RESUMED','yes');
    `;
        let definition: ApplicationDefinition = f.definition;
        if (imported) {
          const { bundle, sources } = importLegacyFiles({
            name: 'Direct postal imported',
            files: [
              {
                name: 'postal.xeaf',
                base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
              },
            ],
          });
          definition = applicationFromLegacy(
            bundle,
            Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
          );
        }
        const document = definition.documents[0]!;
        const dbPath = join(root, id, 'data.sqlite3');
        const logs = (db: DatabaseSync) =>
          db
            .prepare(
              `SELECT ID,TEXT FROM ${q(physicalTable(db, document.id, f.log.id))} ORDER BY ID`,
            )
            .all();
        const snapshot = () => {
          const db = new DatabaseSync(dbPath);
          try {
            return {
              logs: logs(db),
              rows: db
                .prepare(
                  `SELECT * FROM ${q(physicalTable(db, document.id, f.table.id))} ORDER BY ID`,
                )
                .all(),
            };
          } finally {
            db.close();
          }
        };
        try {
          store.saveApplication(id, 0, definition);
          store.applyApplication(id, 1, document.id);
          store.writeApplicationRecord(id, f.form.id, 'create', {
            definitionRevision: 1,
            values: {
              ID: 'A',
              TITLE: 'before',
              ZIP: '1234567',
              ADDRESS: 'before address',
              READONLY: 'locked',
              DISABLED: 'disabled',
            },
          });
          const seeded = snapshot();
          store.hostAccess.write(
            id,
            0,
            { programs: [], folders: [], destinations: [server.origin] },
            'owner',
          );
          const realHttp = transport.httpRequest;
          const request = vi
            .spyOn(transport, 'httpRequest')
            .mockImplementation((input, ...args) => {
              expect(String(input.uri)).toBe(zipAddressUrl + 'zn=1234567');
              return realHttp({ ...input, uri: server.origin + item.path }, ...args);
            });
          const close = vi.spyOn(RecordInvocation.prototype, 'close');
          let ownerRows: ReturnType<typeof logs> | undefined;
          const realLookup = RecordInvocation.prototype.lookupZip;
          const lookup = vi
            .spyOn(RecordInvocation.prototype, 'lookupZip')
            .mockImplementation(function (this: RecordInvocation, source: string) {
              // Observation only. Retain the actual lookup method and Session/HTTP/XML
              // path; do not fake its result or inject the terminal exception.
              ownerRows = logs((this as unknown as { db: DatabaseSync }).db);
              return realLookup.call(this, source);
            });
          const offered = await store.startExecution(
            id,
            f.root.id,
            { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
            'owner',
          );
          expect(offered.status, offered.error).toBe('waiting');
          expect(offered.pending?.dialog.kind).toBe('record');
          expect(offered.commits).toBe(1);
          expect(snapshot()).toEqual({
            logs: [{ ID: 'PREFIX', TEXT: 'PREFIX' }],
            rows: seeded.rows,
          });
          expect(server.read()).toEqual([]);
          const input = {
            stepId: offered.pending!.stepId,
            cancel: false,
            action: 'recordZip' as const,
            source: f.table.id + '.ADDRESS',
            values: {
              [f.table.id + '.ZIP']: '123-4567',
              [f.table.id + '.TITLE']: 'uncommitted draft',
            },
          };
          const failed = await store.replyExecution(id, offered.id, input, 'owner');
          expect(lookup).toHaveBeenCalledTimes(1);
          expect(ownerRows).toEqual([
            { ID: 'PENDING', TEXT: 'PENDING' },
            { ID: 'PREFIX', TEXT: 'PREFIX' },
          ]);
          expect(failed.status).toBe('failed');
          expect(failed.error).toBe(item.message);
          expect(failed.pending).toBeUndefined();
          expect(failed.commits).toBe(1);
          expect(failed.result).toBeUndefined();
          expect(failed.outputs ?? []).toEqual([]);
          expect(close).toHaveBeenCalledTimes(1);
          expect(store.hostFeedback(id, 'owner')).toContainEqual(
            expect.objectContaining({ message: expect.stringContaining(item.message) }),
          );
          expect(store.activeApplication(id, 'owner').session.attributes).toMatchObject({
            committed: 'kept',
          });
          // Session attributes are in-memory effects, not SQL transaction contents
          // (Session.java:3297–3328, 4289–4298; FIX-1113b review round 5): an attribute
          // the parent already executed survives the terminal unwind, while its SQL rolls back.
          expect(store.activeApplication(id, 'owner').session.attributes.pending).toBe('discard');
          expect(snapshot()).toEqual({
            logs: [{ ID: 'PREFIX', TEXT: 'PREFIX' }],
            rows: seeded.rows,
          });
          expect(server.read()).toHaveLength(1);
          expect(request).toHaveBeenCalledTimes(1);
          // Exact failure replay is immutable, never a second request. A stale SAVE
          // or a fresh forged step cannot reopen the retired form or commit its draft.
          expect(await store.replyExecution(id, offered.id, input, 'owner')).toEqual(failed);
          for (const stepId of [input.stepId, randomUUID()])
            expect(() =>
              store.replyExecution(
                id,
                offered.id,
                {
                  stepId,
                  cancel: false,
                  action: 'save',
                  values: { [f.table.id + '.TITLE']: 'late save' },
                },
                'owner',
              ),
            ).toThrow(StorageError);
          expect(store.executionState(id, offered.id, 'owner')).toEqual(failed);
          expect(request).toHaveBeenCalledTimes(1);
          expect(snapshot()).toEqual({
            logs: [{ ID: 'PREFIX', TEXT: 'PREFIX' }],
            rows: seeded.rows,
          });
          const independent = new DatabaseSync(dbPath);
          try {
            independent.exec('BEGIN IMMEDIATE');
            expect(logs(independent)).toEqual([{ ID: 'PREFIX', TEXT: 'PREFIX' }]);
            independent.exec('ROLLBACK');
          } finally {
            independent.close();
          }
        } finally {
          await store.closeExecutions();
          await server.stop();
          rmSync(root, { recursive: true, force: true });
        }
      });
    }
