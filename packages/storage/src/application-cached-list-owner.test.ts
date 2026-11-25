import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';
import { newDocument, newField, newFunction, newTable } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { testApplicationWorkspacePort } from '../../../tests/fixtures/application-workspace-test-port';
import { ProjectStore } from './index';
import { bindTransactionGuard } from './connection-authorization';
import { ScriptExecution } from './application-execution';
import { ApplicationTransactionCoordinator } from './application-transaction-coordinator';
import { listReadScanClock } from './application-list-scan-clock';
import { bindSession, newRuntimeSession } from './application-session';
import { physicalTable, quoteIdentifier } from './application-store';
import { executeTableOperator } from './application-table-operator';
import { openDatabase } from './sqlite';

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const fnId = 'CachedList';
const update = `const u=instance.createTableOperator('Update','EFFECTS');u.addKeyValue('ID',1);u.setValueOf('NOTE','A');if(u.execute()!==1)throw Error('update count');`;
const remove = `const d=instance.createTableOperator('Delete','EFFECTS');d.addKeyValue('ID',2);if(d.execute()!==1)throw Error('delete count');`;
const observe = `const r=instance.createTableOperator('Select','EFFECTS');r.addKeyValue('ID',1);if(!r.next())throw Error('missing seed');`;
const insert = `const i=instance.createTableOperator('Insert','EFFECTS');i.setValueOf('ID',4);i.setValueOf('NOTE','B');if(i.execute()!==1)throw Error('insert count');`;
function fixture(
  imported: boolean,
  mode: 'null' | 'commit' | 'evict' | 'empty' | 'tail',
  detached = false,
) {
  const document = newDocument('runtime', 'CACHED', 'Cached list');
  const table = newTable('ROWS', 'Rows');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 8, nullable: false },
    { ...newField('NOTE', 'Note'), size: 30 },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const effects = { ...structuredClone(table), id: 'EFFECTS', name: 'Effects' };
  const fn = newFunction(fnId, table, 'XF100');
  fn.attributes.InitialReadCount = '0';
  fn.scripts = [
    {
      id: 'br',
      name: 'BR',
      event: 'BR',
      phase: '',
      attributes: {},
      text: `
    const count=Number(session.getAttribute('count')||0)+1;
    session.setAttribute('count',String(count));
    if(count===1) { ${update} ${remove} ${observe} session.setAttribute('first',r.getValueOf('NOTE')); }
    ${mode === 'commit' ? "if(count===50) { instance.commit(); session.setAttribute('afterCommit','yes'); }" : ''}
    if(count===51) {
      ${['null', 'commit', 'tail'].includes(mode) ? "if(instance.createTableOperator('Select','MISSING_TABLE')!==null)throw Error('expected null');" : ''}
      ${observe} session.setAttribute('second',r.getValueOf('NOTE'));
      instance.returnMap.put('AFTER_FACTORY',true);
    }
    if(count===${mode === 'tail' ? 101 : 51}) { ${insert} instance.returnMap.put('TAIL',count); }`,
    },
    {
      id: 'ar',
      name: 'AR',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: detached ? "ROWS_NOTE.setValue(session.getAttribute('lane') || 'public');" : '',
    },
  ];
  document.tables = [table, effects];
  document.functions = [fn, newFunction('EffectEdit', effects, 'XF200')];
  const authored = { formatVersion: 2 as const, documents: [document], mappings: [] };
  const definition = imported
    ? (() => {
        const { bundle, sources } = importLegacyFiles({
          name: 'Cached',
          files: [
            {
              name: 'cached.xeaf',
              base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
            },
          ],
        });
        return applicationFromLegacy(
          bundle,
          Object.fromEntries(sources.map(({ document, tree }) => [document.id, tree])),
        );
      })()
    : authored;
  const applied = definition.documents[0]!;
  const dir = mkdtempSync(join(tmpdir(), 'xtea-cached-owner-'));
  const store = new ProjectStore(dir);
  const id = store.create({ name: 'Cached list' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, applied.id);
  for (const [ID, NOTE] of [
    ['1', 'one'],
    ['2', 'two'],
  ])
    store.writeApplicationRecord(id, 'EffectEdit', 'create', {
      definitionRevision: 1,
      values: { ID: ID!, NOTE: NOTE! },
    });
  const path = join(dir, id, 'data.sqlite3');
  const seed = openDatabase(path);
  const physical = (id: string) => quoteIdentifier(physicalTable(seed, applied.id, id));
  if (mode !== 'empty')
    seed.exec(
      `WITH RECURSIVE n(id) AS (VALUES(1) UNION ALL SELECT id+1 FROM n WHERE id<${mode === 'tail' ? 101 : 51}) INSERT INTO ${physical('ROWS')}(ID,NOTE) SELECT id,'row '||id FROM n`,
    );
  const target = physical('EFFECTS');
  // The SQL test port holds a real writer lock. Isolate its image for the
  // cache routing test so the public connection can commit between windows.
  const manualPath = detached ? join(dir, 'manual.sqlite3') : path;
  if (detached) seed.prepare('VACUUM INTO ?').run(manualPath);
  const db = detached ? openDatabase(manualPath) : seed;
  if (detached) seed.close();
  const observer = new DatabaseSync(manualPath, { readOnly: true });
  const publicObserver = detached ? new DatabaseSync(path, { readOnly: true }) : observer;
  const session = newRuntimeSession(db, applied, 1);
  bindSession(db, session, applied);
  if (detached) session.attributes.lane = 'private';
  const snapshot = (view: DatabaseSync) => ({
    rows: view
      .prepare(`SELECT ID,NOTE FROM ${target} ORDER BY ID`)
      .all()
      .map(({ NOTE }) => NOTE),
    audit: view
      .prepare(
        'SELECT function_id,operation,before_json,after_json FROM xtea_app_history ORDER BY rowid',
      )
      .all(),
    versions: Object.fromEntries(
      view
        .prepare(
          'SELECT record_key,token FROM xtea_app_versions WHERE table_id=? ORDER BY record_key',
        )
        .all('EFFECTS')
        .map(({ record_key, token }) => [String(record_key), token]),
    ),
  });
  const pending = () => snapshot(db),
    durable = () => snapshot(observer);
  const identity = {
    sessionId: session.id,
    projectId: id,
    definitionId: applied.id,
    definitionRevision: 1,
  };
  const attach = () => {
    const port = testApplicationWorkspacePort(db, identity);
    let refuseResume = false;
    let returnFailure: Error | undefined;
    const coordinator = new ApplicationTransactionCoordinator(
      {
        ...port.port,
        resume(input) {
          if (refuseResume) {
            refuseResume = false;
            return { kind: 'refused', reason: 'busy' } as const;
          }
          return port.port.resume(input);
        },
        returnBorrow(use) {
          if (returnFailure) {
            const cause = returnFailure;
            returnFailure = undefined;
            return { kind: 'failed', cause } as const;
          }
          return port.port.returnBorrow(use);
        },
      },
      identity,
    );
    const prefix = coordinator.borrow('prefix');
    if (prefix.kind !== 'owned') throw Error('prefix not admitted');
    coordinator.manual(prefix.owner, (view) =>
      executeTableOperator(
        view,
        applied,
        {
          operation: 'Insert',
          table: 'EFFECTS',
          values: { ID: '3', NOTE: 'P' },
          keys: [],
          fields: '',
          order: '',
          distinct: false,
        },
        'prefix',
      ),
    );
    const committed = coordinator.checkpoint(prefix.owner, 'prefix', {
      kind: 'explicit',
      permitted: true,
    });
    if (committed.kind !== 'committed') throw Error('prefix not committed');
    coordinator.retire(prefix.owner);
    const authority = {
      coordinator,
      currentView: () => db,
      authorize: (fn: string) => {
        if (fn !== fnId) throw Error('Unexpected function');
      },
    };
    const request = (operationId: string, query = {}, searchId = 'current') =>
      store.applicationCachedListOnOwner(id, authority, {
        functionId: fnId,
        searchId,
        operationId,
        query,
      });
    return {
      coordinator,
      port,
      authority,
      request,
      prefix: committed.receipt,
      refuseNextResume: () => {
        refuseResume = true;
      },
      failNextReturn: (error: Error) => {
        returnFailure = error;
      },
    };
  };
  return {
    store,
    id,
    session,
    attach,
    pending,
    durable,
    publicDurable: () => snapshot(publicObserver),
    db,
    async close() {
      try {
        await store.closeExecutions();
      } finally {
        if (detached) publicObserver.close();
        observer.close();
        db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}
const journal = (operation: string, id: number, before?: string, after?: string) => {
  const image = (value?: string) =>
    JSON.stringify({
      table: 'EFFECTS',
      rows: value === undefined ? [] : [{ ID: String(id), NOTE: value, UPDCOUNTER: '0' }],
    });
  return {
    function_id: fnId,
    operation: 'operator-' + operation,
    before_json: image(before),
    after_json: image(after),
  };
};
const changes = [journal('update', 1, 'one', 'A'), journal('delete', 2, 'two')];
const aVersions = (
  before: ReturnType<ReturnType<typeof fixture>['pending']>,
  after: typeof before,
) => {
  for (const id of [1, 2]) {
    const key = JSON.stringify([String(id)]);
    expect(after.versions[key]).toEqual(expect.any(String));
    expect(after.versions[key]).not.toBe(before.versions[key]);
  }
  expect(after.versions['["3"]']).toBe(before.versions['["3"]']);
};

for (const imported of [false, true]) {
  test.each(['null', 'commit'] as const)(
    'cached 7a two windows, %s imported=' + imported,
    async (mode) => {
      const f = fixture(imported, mode);
      const clock = vi.spyOn(listReadScanClock, 'now').mockReturnValue(0);
      try {
        const { request, coordinator, port, prefix } = f.attach();
        const p = f.durable();
        const first = await request('first');
        expect(first).toMatchObject({
          kind: 'page',
          page: { readCount: 50, hasMore: true, total: 51 },
        });
        expect(f.session.attributes).toMatchObject({ count: '50', first: 'A' });
        const a = f.pending();
        expect(a.rows).toEqual(['A', 'P']);
        expect(a.audit.slice(p.audit.length)).toEqual(changes);
        aVersions(p, a);
        expect(f.durable()).toEqual(mode === 'commit' ? a : p);
        expect(port.receipts).toEqual(
          mode === 'commit'
            ? [prefix, expect.objectContaining({ reason: 'explicit', auditRows: 2 })]
            : [prefix],
        );
        const actions = [...port.calls];
        expect(await request('first')).toEqual(first);
        expect(await request('redraw')).toEqual(first);
        expect(port.calls).toEqual(actions); // no resume or checkpoint on redraw/idle
        await expect(request('wrong', { offset: 49, more: true })).rejects.toThrow(
          expect.objectContaining({ status: 409 }),
        );
        const second = await request('next', { offset: 50, more: true });
        expect(second).toMatchObject({
          kind: 'closed',
          returnMap: { RETURN_CODE: '99', AFTER_FACTORY: true },
          diagnostics: [expect.stringContaining('MISSING_TABLE')],
        });
        expect(second).not.toHaveProperty('page');
        expect(f.session.attributes).toMatchObject({
          count: '51',
          second: mode === 'commit' ? 'A' : 'one',
        });
        const pending = f.pending();
        const durable = mode === 'commit' ? a : p;
        expect(f.durable()).toEqual(durable);
        expect(pending.rows).toEqual(
          mode === 'commit' ? ['A', 'P', 'B'] : ['one', 'two', 'P', 'B'],
        );
        expect(pending.audit.slice(durable.audit.length)).toEqual([
          journal('insert', 4, undefined, 'B'),
        ]);
        expect(pending.versions).toEqual({ ...durable.versions, '["4"]': expect.any(String) });
        expect(port.calls.filter((call) => call === 'rewind')).toHaveLength(1);
        expect(await request('next', { offset: 50, more: true })).toEqual(second);
        await expect(request('first')).rejects.toThrow(expect.objectContaining({ status: 409 }));
        expect(f.pending()).toEqual(pending);
        const next = coordinator.borrow('next root');
        if (next.kind !== 'owned') throw Error('Cached close did not return its borrow');
        expect(
          coordinator.checkpoint(next.owner, 'B', { kind: 'explicit', permitted: true }),
        ).toMatchObject({ kind: 'committed', receipt: { auditRows: 1 } });
        expect(f.durable()).toEqual(pending);
        coordinator.retire(next.owner);
      } finally {
        clock.mockRestore();
        await f.close();
      }
    },
  );

  test(
    'cached 7a idle eviction returns, never settles or replays imported=' + imported,
    async () => {
      const f = fixture(imported, 'evict');
      const clock = vi.spyOn(listReadScanClock, 'now').mockReturnValue(0);
      try {
        const { request, coordinator, port, authority, prefix, refuseNextResume } = f.attach();
        const p = f.durable();
        expect(await request('first')).toMatchObject({ kind: 'page', page: { hasMore: true } });
        expect(port.turns.slice(-2)).toEqual(['borrow', 'wait']);
        const a = f.pending();
        expect(a.audit.slice(p.audit.length)).toEqual(changes);
        aVersions(p, a);
        expect(f.durable()).toEqual(p);
        refuseNextResume();
        expect(() => f.store.evictCachedListOnOwner(f.id, authority, 'current')).toThrow(/busy/);
        expect(port.turns.slice(-2)).toEqual(['borrow', 'wait']);
        expect(f.pending()).toEqual(a);
        expect(f.durable()).toEqual(p);
        // The same frozen cursor can still run, not just replay a cached DTO.
        expect(await request('next', { offset: 50, more: true })).toMatchObject({
          kind: 'page',
          page: { hasMore: false, readCount: 51 },
        });
        expect(f.session.attributes).toMatchObject({ count: '51', second: 'A' });
        const ab = f.pending();
        expect(ab.audit.slice(a.audit.length)).toEqual([journal('insert', 4, undefined, 'B')]);
        expect(ab.versions).toEqual({ ...a.versions, '["4"]': expect.any(String) });
        f.store.evictCachedListOnOwner(f.id, authority, 'current');
        expect(port.turns.slice(-2)).toEqual(['resume', 'return']);
        expect(port.receipts).toEqual([prefix]);
        expect(f.pending()).toEqual(ab);
        expect(f.durable()).toEqual(p);
        await expect(request('first')).rejects.toThrow(expect.objectContaining({ status: 409 }));
        await expect(request('next', { offset: 50, more: true })).rejects.toThrow(
          expect.objectContaining({ status: 409 }),
        );
        expect(f.session.attributes.count).toBe('51');
        const next = coordinator.borrow('new root');
        if (next.kind !== 'owned') throw Error('Eviction did not return its borrow');
        expect(
          coordinator.checkpoint(next.owner, 'A', { kind: 'explicit', permitted: true }),
        ).toMatchObject({ kind: 'committed', receipt: { auditRows: 3 } });
        expect(f.durable()).toEqual(ab);
        coordinator.retire(next.owner);
      } finally {
        clock.mockRestore();
        await f.close();
      }
    },
  );

  test(
    'cached 7a healthy EOF returns the borrow and keeps page-only replay imported=' + imported,
    async () => {
      const f = fixture(imported, 'evict');
      const clock = vi.spyOn(listReadScanClock, 'now').mockReturnValue(0);
      try {
        const { request, coordinator, port, prefix } = f.attach();
        const p = f.durable();
        expect(await request('first')).toMatchObject({ kind: 'page', page: { hasMore: true } });
        const end = await request('next', { more: true, offset: 50 });
        expect(end).toMatchObject({
          kind: 'page',
          page: { hasMore: false, readCount: 51, offset: 50, records: [{ key: { ID: '51' } }] },
        });
        expect(port.turns.slice(-2)).toEqual(['resume', 'return']);
        const turns = [...port.turns];
        expect(await request('next', { more: true, offset: 50 })).toEqual(end);
        expect(await request('redraw-start')).toMatchObject({
          kind: 'page',
          page: { offset: 0, readCount: 51 },
        });
        expect(port.turns).toEqual(turns);
        expect(port.receipts).toEqual([prefix]);
        expect(f.pending().audit.slice(p.audit.length)).toEqual([
          ...changes,
          journal('insert', 4, undefined, 'B'),
        ]);
        aVersions(p, f.pending());
        expect(f.durable()).toEqual(p);
        const next = coordinator.borrow('after EOF');
        if (next.kind !== 'owned') throw Error('Completion retained its borrow');
        coordinator.retire(next.owner);
      } finally {
        clock.mockRestore();
        await f.close();
      }
    },
  );

  test(
    'RV-01 constructor null drains rows 52–101 without another page imported=' + imported,
    async () => {
      const f = fixture(imported, 'tail');
      const clock = vi.spyOn(listReadScanClock, 'now').mockReturnValue(0);
      try {
        const { request, port, prefix } = f.attach();
        const p = f.durable();
        expect(await request('first')).toMatchObject({
          kind: 'page',
          page: { readCount: 50, total: 101 },
        });
        expect(f.pending().audit.slice(p.audit.length)).toEqual(changes);
        aVersions(p, f.pending());
        expect(f.durable()).toEqual(p);
        const result = await request('next', { offset: 50, more: true });
        expect(result).toMatchObject({
          kind: 'closed',
          returnMap: { RETURN_CODE: '99', AFTER_FACTORY: true, TAIL: 101 },
        });
        expect(result).not.toHaveProperty('page');
        expect(f.session.attributes).toMatchObject({ count: '101', second: 'one' });
        expect(port.turns.slice(-4)).toEqual(['borrow', 'wait', 'resume', 'return']);
        expect(port.receipts).toEqual([prefix]);
        const pending = f.pending();
        expect(pending.rows).toEqual(['one', 'two', 'P', 'B']);
        expect(pending.audit.slice(p.audit.length)).toEqual([journal('insert', 4, undefined, 'B')]);
        expect(pending.versions).toEqual({ ...p.versions, '["4"]': expect.any(String) });
        expect(f.durable()).toEqual(p);
        expect(await request('next', { offset: 50, more: true })).toEqual(result);
        expect(f.pending()).toEqual(pending);
      } finally {
        clock.mockRestore();
        await f.close();
      }
    },
  );

  test(
    'RV-03 replay and redraw consult the live guard without using a borrow imported=' + imported,
    async () => {
      const f = fixture(imported, 'evict');
      const clock = vi.spyOn(listReadScanClock, 'now').mockReturnValue(0);
      try {
        const { request, port } = f.attach();
        const first = await request('first');
        const turns = [...port.turns];
        const calls = [...port.calls];
        const a = f.pending();
        let denied = false;
        const guard = vi.fn(() => {
          if (denied) throw Error('revoked connection');
        });
        bindTransactionGuard(f.db, guard);
        expect(await request('first')).toEqual(first);
        expect(await request('redraw')).toEqual(first);
        denied = true;
        await expect(request('redraw')).rejects.toThrow('revoked connection');
        await expect(request('new redraw')).rejects.toThrow('revoked connection');
        expect(guard).toHaveBeenCalledTimes(4);
        expect(port.turns).toEqual(turns);
        expect(port.calls).toEqual(calls);
        expect(f.pending()).toEqual(a);
        expect(f.session.attributes.count).toBe('50');
      } finally {
        clock.mockRestore();
        await f.close();
      }
    },
  );

  test(
    'RV-05 explicit checkpoint conflict leaves A pending without replay or another BR imported=' +
      imported,
    async () => {
      const f = fixture(imported, 'commit');
      const clock = vi.spyOn(listReadScanClock, 'now').mockReturnValue(0);
      try {
        const { request, port, prefix } = f.attach();
        const p = f.durable();
        port.conflicts.remaining = 1;
        await expect(request('first')).rejects.toThrow('fixture dependency conflict');
        const a = f.pending();
        expect(a.rows).toEqual(['A', 'P']);
        expect(a.audit.slice(p.audit.length)).toEqual(changes);
        aVersions(p, a);
        expect(f.durable()).toEqual(p);
        expect(f.session.attributes).toMatchObject({ count: '50' });
        expect(f.session.attributes.afterCommit).toBeUndefined();
        expect(f.session.attributes.second).toBeUndefined();
        expect(port.receipts).toEqual([prefix]);
        expect(port.commits).toHaveLength(2); // prefix + one refused commit
        expect(port.calls).not.toContain('discard');
        const turns = [...port.turns];
        await expect(request('first')).rejects.toMatchObject({ status: 409 });
        await expect(request('next', { offset: 50, more: true })).rejects.toMatchObject({
          status: 409,
        });
        expect(port.commits).toHaveLength(2);
        expect(port.turns).toEqual(turns);
        expect(f.pending()).toEqual(a);
      } finally {
        clock.mockRestore();
        await f.close();
      }
    },
  );

  test(
    'RV-05 same-store public TTL/re-search and private eviction keep separate caches imported=' +
      imported,
    async () => {
      const f = fixture(imported, 'evict', true);
      const clock = vi.spyOn(listReadScanClock, 'now').mockReturnValue(0);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const { request, port, prefix, authority } = f.attach();
        const p = f.durable();
        const publicBefore = f.publicDurable();
        const publicRead = (refresh: string, query = {}) =>
          f.store.applicationList(f.id, fnId, { refresh, ...query });
        const first = await request('first');
        const publicFirst = publicRead('current');
        expect(first.kind === 'page' && first.page.records[0]?.values['ROWS.NOTE']).toBe('private');
        expect(publicFirst.records[0]?.values['ROWS.NOTE']).toBe('public');
        expect(publicFirst).not.toHaveProperty('kind');
        expect(f.publicDurable().audit.slice(publicBefore.audit.length)).toEqual(changes);
        const privateA = f.pending();
        expect(privateA.audit.slice(p.audit.length)).toEqual(changes);
        expect(f.durable()).toEqual(p);
        const publicEnd = publicRead('current', { more: true, offset: 50 });
        expect(publicEnd.records[0]?.values['ROWS.NOTE']).toBe('public');
        const publicAB = f.publicDurable();
        expect(publicAB.audit.slice(publicBefore.audit.length)).toEqual([
          ...changes,
          journal('insert', 4, undefined, 'B'),
        ]);
        aVersions(publicBefore, publicAB);
        vi.advanceTimersByTime(300_001);
        expect(() => publicRead('current', { more: true, offset: 50 })).toThrow(
          expect.objectContaining({ status: 409 }),
        );
        expect(await request('first')).toEqual(first);
        const publicNew = publicRead('replacement');
        expect(publicNew).toMatchObject({ hasMore: true, readCount: 50 });
        const privateEnd = await request('next', { more: true, offset: 50 });
        expect(privateEnd).toMatchObject({
          kind: 'page',
          page: {
            hasMore: false,
            records: [{ key: { ID: '51' }, values: { 'ROWS.NOTE': 'private' } }],
          },
        });
        const privateAB = f.pending();
        expect(privateAB.audit.slice(privateA.audit.length)).toEqual([
          journal('insert', 4, undefined, 'B'),
        ]);
        aVersions(p, privateAB);
        f.store.evictCachedListOnOwner(f.id, authority, 'current');
        await expect(request('first')).rejects.toMatchObject({ status: 409 });
        expect(publicRead('replacement')).toEqual(publicNew);
        const fresh = await request('first', {}, 'replacement');
        expect(fresh).toMatchObject({ kind: 'page', page: { hasMore: true, readCount: 50 } });
        f.store.evictCachedListOnOwner(f.id, authority, 'replacement');
        expect(publicRead('replacement', { more: true, offset: 50 })).toMatchObject({
          hasMore: false,
          readCount: 51,
        });
        expect(f.publicDurable()).toEqual(publicAB);
        expect(f.pending()).toEqual(privateAB);
        expect(f.durable()).toEqual(p);
        expect(port.receipts).toEqual([prefix]);
      } finally {
        vi.useRealTimers();
        clock.mockRestore();
        await f.close();
      }
    },
  );

  test(
    'RV-04 shutdown awaits an existing drain despite a private return failure imported=' + imported,
    async () => {
      const f = fixture(imported, 'evict', true);
      const clock = vi.spyOn(listReadScanClock, 'now').mockReturnValue(0);
      const realCancel = ScriptExecution.prototype.cancel;
      const started = latch();
      const delayed = latch();
      const privateFault = new Error('private return failed');
      const publicFault = new Error('existing drain failed');
      let close: Promise<unknown> | undefined;
      const cancel = vi.spyOn(ScriptExecution.prototype, 'cancel');
      try {
        const { request, failNextReturn } = f.attach();
        await request('first');
        const live = await f.store.startExecution(f.id, fnId, {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: {},
        });
        expect(live.status).toBe('waiting');
        cancel.mockImplementation(async function (this: ScriptExecution, message) {
          started.resolve();
          await delayed.promise;
          await realCancel.call(this, message);
          throw publicFault;
        });
        failNextReturn(privateFault);
        let settled = false;
        close = f.store
          .closeExecutions()
          .catch((error: unknown) => error)
          .finally(() => {
            settled = true;
          });
        await started.promise;
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(settled).toBe(false);
        delayed.resolve();
        expect(await close).toMatchObject({
          errors: [
            privateFault,
            expect.objectContaining({ errors: expect.arrayContaining([publicFault]) }),
          ],
        });
      } finally {
        delayed.resolve();
        await close;
        cancel.mockRestore();
        clock.mockRestore();
        await f.close();
      }
    },
  );

  test('cached 7a legacy ListInvocation still commits window 1 imported=' + imported, async () => {
    const f = fixture(imported, 'null');
    const clock = vi.spyOn(listReadScanClock, 'now').mockReturnValue(0);
    try {
      const before = f.durable();
      const page = f.store.applicationList(f.id, fnId, {});
      expect(page).toMatchObject({ readCount: 50, hasMore: true, total: 51 });
      expect(page).not.toHaveProperty('kind');
      const after = f.durable();
      expect(after.rows).toEqual(['A']);
      expect(after.audit.slice(before.audit.length)).toEqual(changes);
      aVersions(before, after);
      expect(f.store.applicationList(f.id, fnId, {})).toEqual(page);
      expect(f.durable()).toEqual(after);
    } finally {
      clock.mockRestore();
      await f.close();
    }
  });

  test(
    'cached 7a zero rows releases the completed cursor without BR imported=' + imported,
    async () => {
      const f = fixture(imported, 'empty');
      try {
        const { request, port, prefix } = f.attach();
        const p = f.durable();
        expect(await request('first')).toMatchObject({
          kind: 'page',
          page: { records: [], hasMore: false, readCount: 0 },
        });
        expect(port.turns.slice(-2)).toEqual(['borrow', 'return']);
        expect(port.receipts).toEqual([prefix]);
        expect(f.pending()).toEqual(p);
        expect(f.durable()).toEqual(p);
        expect(f.session.attributes.count).toBeUndefined();
      } finally {
        await f.close();
      }
    },
  );
}
