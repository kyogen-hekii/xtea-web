import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { newField, newFunction, newTable, type ModelScript } from '@xtea/model';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { testApplicationWorkspacePort } from '../../../tests/fixtures/application-workspace-test-port';
import { ProjectStore } from './index';
import {
  ApplicationTransactionCoordinator,
  type TransactionOwner,
} from './application-transaction-coordinator';
import {
  applicationAggregate,
  applicationBatchRows,
  applicationList,
  type ApplicationSyncRead,
} from './application-runtime';
import { RuleExecution, type SyncReadResult } from './application-rule-execution';
import { bindSession, newRuntimeSession } from './application-session';
import { executeTableOperator, type OperatorRequest } from './application-table-operator';
import { isTerminalHostError } from './errors';
import { physicalTable, quoteIdentifier } from './application-store';
import { openDatabase } from './sqlite';

const log = 'S7_LOG';
const record = 'S7_PROJECT_EDIT',
  inquiry = 'S7_INQUIRY',
  aggregate = 'S7_BATCH',
  batch = 'S7_MULTI';
const key = { TENANT: '2026', CODE: 'A' };
const places = [
  'record',
  'header',
  'tab',
  'aggregate-header',
  'aggregate-detail',
  'batch-detail',
] as const;
type Place = (typeof places)[number];
const trace = (text: string) =>
  `session.setAttribute('trace',(session.getAttribute('trace')||'')+${JSON.stringify(text)});`;
const mutation = (operation: string, id: number, note?: string) => `{
  const op=instance.createTableOperator('${operation}','${log}');
  ${operation === 'Insert' ? `op.setValueOf('ID',${id});` : `op.addKeyValue('ID',${id});`}
  ${note === undefined ? '' : `op.setValueOf('NOTE',${JSON.stringify(note)});`}
  if(op.execute()!==1) throw Error('Unexpected write count');
}`;
const a = mutation('Update', 1, 'A') + mutation('Delete', 2);
const b = mutation('Insert', 4, 'B');
const observeSignal = `{
  const op=instance.createTableOperator('Select','${log}');op.addKeyValue('ID',1);
  session.setAttribute('atSignal',op.next()?op.getValueOf('NOTE'):'missing');
}`;
const script = (id: string, event: string, phase: string, text: string): ModelScript => ({
  id,
  name: id,
  event,
  phase,
  text,
  attributes: {},
});

function fixture(imported: boolean, place?: Place, body = '', tail = '') {
  const authored = headerDetailFixture('S7');
  const model = authored.documents[0]!;
  const logTable = newTable(log, 'Read effects');
  logTable.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 8, nullable: false },
    { ...newField('NOTE', 'Note'), size: 60 },
  ];
  logTable.keys = [{ type: 'PK', fields: ['ID'] }];
  model.tables.push(logTable);
  model.functions.push(
    newFunction('S7_LOG_EDIT', logTable, 'XF200'),
    newFunction(batch, model.tables[0]!, 'XF110'),
  );
  const fn = (name: string) => model.functions.find((item) => item.id === name)!;
  if (place === 'record')
    fn(record).scripts.push(
      script('body', 'BR', '', body),
      script('record-tail', 'AR', 'AR()', tail),
    );
  if (place === 'header')
    fn(inquiry).scripts.push(
      script('body', 'BR', '', body),
      script('header-tail', 'AR', 'AR()', tail),
    );
  if (place === 'tab')
    fn(inquiry).details[0]!.scripts.push(
      script('body', 'BR', '', body),
      script('tab-tail', 'AR', 'AR()', tail),
    );
  if (place === 'aggregate-header') {
    fn(aggregate).scripts.push(
      script('body', 'BR', '', body),
      script('aggregate-tail', 'AR', 'AR()', tail),
    );
    model.tables
      .find((table) => table.id === 'S7_TASK')!
      .scripts.push(script('should-not-read', 'BR', '', trace('detail;')));
  }
  if (place === 'aggregate-detail') {
    model.tables
      .find((table) => table.id === 'S7_TASK')!
      .scripts.push(script('body', 'BR', '', body));
    fn(aggregate).scripts.push(script('summary', 'AR', 'AS()', tail));
  }
  if (place === 'batch-detail')
    fn(batch).scripts.push(
      script('body', 'BU', 'BR()', body),
      script('sublist-tail', 'BU', 'AR()', tail),
    );
  let definition = authored;
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: '7c',
      files: [
        {
          name: 'sync-read.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(model)).toString('base64'),
        },
      ],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map(({ document, tree }) => [document.id, tree])),
    );
  }
  const document = definition.documents[0]!;
  const dir = mkdtempSync(join(tmpdir(), 'xtea-sync-read-'));
  const store = new ProjectStore(dir);
  const id = store.create({ name: 'Sync read adapters' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  const seed = (functionId: string, values: Record<string, string>) =>
    store.writeApplicationRecord(id, functionId, 'create', { definitionRevision: 1, values });
  seed(record, { ...key, TITLE: 'Header' });
  seed('S7_TASK_EDIT', { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'Detail', COST: '1.25' });
  seed('S7_LOG_EDIT', { ID: '1', NOTE: 'first' });
  seed('S7_LOG_EDIT', { ID: '2', NOTE: 'second' });
  const path = join(dir, id, 'data.sqlite3');
  const db = openDatabase(path);
  const observer = new DatabaseSync(path, { readOnly: true });
  const session = newRuntimeSession(db, document, 1);
  bindSession(db, session, document);
  const detailId = document.functions.find((item) => item.id === inquiry)!.details[0]!.id;
  const offers = place === 'batch-detail' || !place ? applicationList(db, batch, {}).records : [];
  const snapshot = (view: DatabaseSync) => ({
    rows: view
      .prepare(
        'SELECT ID,NOTE FROM ' +
          quoteIdentifier(physicalTable(view, document.id, log)) +
          ' ORDER BY ID',
      )
      .all(),
    audit: view
      .prepare(
        'SELECT function_id,operation,before_json,after_json FROM xtea_app_history ORDER BY rowid',
      )
      .all(),
    versions: Object.fromEntries(
      view
        .prepare('SELECT record_key,token FROM xtea_app_versions WHERE document=? AND table_id=?')
        .all(document.id, log)
        .map(({ record_key, token }) => [String(record_key), token]),
    ),
  });
  const committed = () => snapshot(observer);
  const pending = () => snapshot(db);
  const initial = committed();
  const identity = {
    sessionId: session.id,
    projectId: id,
    definitionId: document.id,
    definitionRevision: 1,
  };
  let tx: ApplicationTransactionCoordinator<DatabaseSync> | undefined;
  let port: ReturnType<typeof testApplicationWorkspacePort>;
  const rewinds: { before: ReturnType<typeof snapshot>; after: ReturnType<typeof snapshot> }[] = [];
  const coordinator = () => {
    if (tx) return tx;
    port = testApplicationWorkspacePort(db, identity);
    return (tx = new ApplicationTransactionCoordinator(
      {
        ...port.port,
        rewind(use) {
          const before = pending();
          const result = port.port.rewind(use);
          rewinds.push({ before, after: pending() });
          return result;
        },
      },
      identity,
    ));
  };
  const authority = (parent?: TransactionOwner) => ({
    coordinator: coordinator(),
    parent,
    authorize: () => {},
  });
  const own = (parent?: TransactionOwner) => {
    const result = coordinator().borrow('fixture', parent);
    if (result.kind !== 'owned') throw Error('Fixture could not borrow');
    return result.owner;
  };
  const commit = (owner: TransactionOwner, id: string) => {
    const result = coordinator().checkpoint(owner, id, { kind: 'explicit', permitted: true });
    if (result.kind !== 'committed') throw Error('Fixture checkpoint failed');
    return result.receipt;
  };
  const write = (owner: TransactionOwner, number: number, note: string) => {
    const request: OperatorRequest = {
      operation: 'Insert',
      table: log,
      keys: [],
      fields: '',
      order: '',
      distinct: false,
      values: { ID: String(number), NOTE: note },
    };
    expect(
      coordinator().manual(owner, (view) =>
        executeTableOperator(view, document, request, 'fixture'),
      ),
    ).toBe(1);
  };
  const request = (where: Place): ApplicationSyncRead => {
    switch (where) {
      case 'record':
        return { kind: 'record', functionId: record, key };
      case 'header':
        return { kind: 'record', functionId: inquiry, key };
      case 'tab':
        return { kind: 'detail', functionId: inquiry, detailId, key, query: {} };
      case 'aggregate-header':
      case 'aggregate-detail':
        return { kind: 'aggregate', functionId: aggregate, key };
      case 'batch-detail':
        return { kind: 'batch', functionId: batch, offers };
    }
  };
  const legacy = async (where: Place) => {
    switch (where) {
      case 'record':
        return store.applicationRecord(id, record, key);
      case 'header':
        return store.applicationRecord(id, inquiry, key);
      case 'tab':
        return store.applicationDetail(id, inquiry, detailId, key, {});
      case 'aggregate-header':
        return store.applicationAggregate(id, aggregate, key);
      case 'aggregate-detail':
        return applicationAggregate(db, aggregate, key);
      case 'batch-detail': {
        const rules = new RuleExecution(db, document, batch);
        try {
          rules.setBatchEditing(true);
          await rules.enableAsync(async () => {
            throw Error('Unexpected control');
          });
          return await applicationBatchRows(db, batch, offers, rules);
        } finally {
          rules.close();
        }
      }
    }
  };
  return {
    store,
    id,
    db,
    session,
    initial,
    rewinds,
    committed,
    pending,
    authority,
    own,
    commit,
    write,
    request,
    legacy,
    get port() {
      return port;
    },
    async close() {
      db.close();
      observer.close();
      await store.closeExecutions();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
function closed<T>(result: SyncReadResult<T>) {
  expect(result).not.toHaveProperty('value');
  if (result.kind !== 'closed') throw Error('Expected typed close');
  return result;
}
const effect = (
  functionId: string,
  operation: string,
  id: number,
  from: string | null,
  to: string | null,
) => {
  const image = (value: string | null) =>
    JSON.stringify({
      table: log,
      rows: value === null ? [] : [{ ID: String(id), NOTE: value, UPDCOUNTER: '0' }],
    });
  return {
    function_id: functionId,
    operation: 'operator-' + operation,
    before_json: image(from),
    after_json: image(to),
  };
};

for (const imported of [false, true]) {
  test.each(places)(
    '7c matching healthy sync read and public DTO: %s imported=' + imported,
    async (place) => {
      const f = fixture(imported, place);
      try {
        const legacy = await f.legacy(place);
        expect(legacy).not.toHaveProperty('kind');
        const tx = f.authority();
        const result = f.store.applicationReadOnOwner(f.id, tx, f.request(place));
        expect(result).toMatchObject({ kind: 'read', diagnostics: [] });
        if (result.kind === 'read') {
          if ('offerRevision' in legacy) {
            // Public AggregateFrame keeps an editing offer; the one-shot read deliberately does not.
            const { offerRevision, ...snapshot } = legacy;
            expect(offerRevision).toEqual(expect.any(String));
            expect(result.value).toEqual(snapshot);
          } else expect(result.value).toEqual(legacy);
        }
        expect(f.pending()).toEqual(f.initial);
        expect(f.committed()).toEqual(f.initial);
        expect(f.port.commits).toEqual([]);
        expect(f.port.turns).toEqual(['borrow', 'return']);
      } finally {
        await f.close();
      }
    },
  );

  test.each(places)(
    '7c native setter/constructor returns a live typed close: %s imported=' + imported,
    async (place) => {
      const immediate = place === 'header' || place === 'tab';
      const sublist = place === 'batch-detail';
      const f = fixture(
        imported,
        place,
        `${trace('BR;')}${a}
      const old=instance.returnMap;
      ${sublist ? "instance.setErrorAndCloseFunction(); if(old.get('RETURN_CODE')!=='21') throw Error('SubList replaced main code');" : place === 'record' ? "if(instance.createTableOperator('Select','GONE_TABLE')!==null) throw Error('native constructor');" : 'instance.setErrorAndCloseFunction();'}
      if(instance.returnMap!==old) throw Error('Map identity changed');
      old.put('AFTER_SETTER',true);
      ${observeSignal}${b}`,
        `instance.returnMap.put('AFTER_READ',true);${trace('tail;')}`,
      );
      try {
        const parent = f.own();
        f.write(parent, 3, 'P');
        const receipt = f.commit(parent, 'P');
        const durable = f.committed();
        // Alternate fresh/child ownership with real SQL on the same Session.
        const nested = place !== 'tab' && place !== 'aggregate-detail';
        if (!nested) expect(f.authority().coordinator.retire(parent).kind).toBe('returned');
        const request = f.request(place);
        const result = closed(
          f.store.applicationReadOnOwner(f.id, f.authority(nested ? parent : undefined), request),
        );
        expect(result.returnMap).toMatchObject({
          AFTER_SETTER: true,
          AFTER_READ: true,
          RETURN_CODE: sublist ? '21' : '99',
        });
        expect(result.sublistReply).toBe(sublist ? 'ERROR' : undefined);
        expect(f.session.attributes).toMatchObject({
          trace: 'BR;tail;',
          atSignal: immediate ? 'first' : 'A',
        });
        expect(f.committed()).toEqual(durable);
        const changes = [
          effect(request.functionId, 'update', 1, 'first', 'A'),
          effect(request.functionId, 'delete', 2, 'second', null),
        ];
        const pending = f.pending();
        expect(pending.rows.map(({ NOTE }) => NOTE)).toEqual(
          immediate ? ['first', 'second', 'P', 'B'] : ['A', 'P', 'B'],
        );
        expect(pending.audit.slice(durable.audit.length)).toEqual([
          ...(immediate ? [] : changes),
          effect(request.functionId, 'insert', 4, null, 'B'),
        ]);
        expect(pending.versions['["3"]']).toBe(durable.versions['["3"]']);
        expect(pending.versions['["4"]']).toEqual(expect.any(String));
        expect(durable.versions['["4"]']).toBeUndefined();
        if (immediate) {
          expect(f.rewinds).toHaveLength(1);
          expect(f.rewinds[0]!.before.audit.slice(durable.audit.length)).toEqual(changes);
          expect(f.rewinds[0]!.before.versions['["2"]']).not.toBe(durable.versions['["2"]']);
          expect(f.rewinds[0]!.after).toEqual(durable);
        } else {
          expect(f.rewinds).toEqual([]);
          expect(pending.versions['["2"]']).not.toBe(durable.versions['["2"]']);
        }
        expect(f.port.receipts).toEqual([receipt]);
        const resumed = nested ? parent : f.own();
        expect(f.commit(resumed, 'after read').auditRows).toBe(immediate ? 1 : 3);
        expect(f.committed()).toEqual(pending); // caller, not helper, committed B
        expect(f.authority().coordinator.retire(resumed).kind).toBe('returned');
      } finally {
        await f.close();
      }
    },
  );

  test.each(['record', 'tab', 'aggregate-header', 'batch-detail'] as const)(
    '7c ordinary rule catch is not a terminal/presentation error: %s imported=' + imported,
    async (place) => {
      const f = fixture(
        imported,
        place,
        `${trace('before;')}
        if(typeof instance.setErrorAndCloseFunction==='function') {${a}}
        instance.returnMap.put('beforeException',true); throw Error('native read failure');`,
        trace('unreached;'),
      );
      try {
        await expect(f.legacy(place)).rejects.toThrow('native read failure');
        delete f.session.attributes.trace; // only the legacy SubList uses this fixture's Session
        const parent = f.own();
        f.write(parent, 3, 'P');
        f.commit(parent, 'P');
        const before = f.committed();
        const result = closed(
          f.store.applicationReadOnOwner(f.id, f.authority(parent), f.request(place)),
        );
        expect(result.returnMap).toMatchObject({
          beforeException: true,
          RETURN_CODE: place === 'batch-detail' ? '21' : '99',
        });
        expect(result.diagnostics).toEqual([expect.stringContaining('native read failure')]);
        expect(f.session.attributes.trace).toBe('before;');
        expect(f.rewinds).toHaveLength(place === 'tab' ? 2 : 1);
        expect(f.pending()).toEqual(before);
        expect(f.committed()).toEqual(before);
        expect(f.port.receipts).toHaveLength(1);
        expect(f.authority().coordinator.retire(parent).kind).toBe('returned');
      } finally {
        await f.close();
      }
    },
  );

  test(
    '7c only a generated missing row closes, not a definition 404 or a picker row imported=' +
      imported,
    async () => {
      const f = fixture(
        imported,
        'record',
        "if (String(S7_PROJECT_CODE.getValue()).trim()!=='ABSENT') throw Error('picker must not evaluate BR');",
      );
      try {
        const picker = f.store.applicationPicker(f.id, record, {});
        const active = f.authority();
        const ownPicker = f.store.applicationReadOnOwner(f.id, active, {
          kind: 'picker',
          functionId: record,
          query: {},
        });
        expect(ownPicker).toEqual({ kind: 'read', value: picker, diagnostics: [] });
        const missing = { ...key, CODE: 'ABSENT' };
        for (const functionId of [record, inquiry, aggregate]) {
          expect(() => f.store.applicationRecord(f.id, functionId, missing)).toThrow(
            expect.objectContaining({ status: 404 }),
          );
          expect(
            closed(
              f.store.applicationReadOnOwner(f.id, active, {
                kind: 'record',
                functionId,
                key: missing,
              }),
            ).returnMap.RETURN_CODE,
          ).toBe('01');
        }
        const detail = f.request('tab');
        if (detail.kind !== 'detail') throw Error('Fixture expected a tab');
        expect(
          closed(f.store.applicationReadOnOwner(f.id, active, { ...detail, key: missing }))
            .returnMap.RETURN_CODE,
        ).toBe('01');
        expect(
          closed(
            f.store.applicationReadOnOwner(f.id, active, {
              kind: 'batch',
              functionId: batch,
              offers: [{ key: missing, revision: 'absent' }],
            }),
          ).sublistReply,
        ).toBe('ERROR');
        expect(
          closed(
            f.store.applicationReadOnOwner(f.id, active, {
              kind: 'aggregate',
              functionId: aggregate,
              key: missing,
            }),
          ).returnMap.RETURN_CODE,
        ).toBe('01');
        expect(() =>
          f.store.applicationReadOnOwner(f.id, active, {
            kind: 'detail',
            functionId: inquiry,
            detailId: 'not-a-tab',
            key,
            query: {},
          }),
        ).toThrow(expect.objectContaining({ status: 404 }));
        expect(f.port.commits).toEqual([]);
        expect(f.rewinds).toEqual([]);
      } finally {
        await f.close();
      }
    },
  );

  test(
    '7c an open read sees real pending rows but not getter SQL imported=' + imported,
    async () => {
      const f = fixture(
        imported,
        'record',
        `${a}${observeSignal}`,
        `
      let once=true;
      Object.defineProperty(S7_PROJECT_TITLE,'warning',{get(){
        if(!once) return 'scratch';
        once=false;
        ${mutation('Insert', 4, 'getter only')}
        const op=instance.createTableOperator('Select','${log}');op.addKeyValue('ID',4);
        if(!op.next() || op.getValueOf('NOTE')!=='getter only') throw Error('wrong scratch view');
        return 'scratch';
      }});`,
      );
      try {
        const parent = f.own();
        f.write(parent, 3, 'P');
        const receipt = f.commit(parent, 'P');
        const durable = f.committed();
        const result = f.store.applicationReadOnOwner(f.id, f.authority(parent), {
          kind: 'record',
          functionId: record,
          key,
        });
        expect(result.kind).toBe('read');
        if (result.kind === 'read') {
          expect(result.value.values['S7_PROJECT.TITLE']).toBe('Header');
          expect(result.value.fieldStates?.['S7_PROJECT.TITLE']?.warning).toBe('scratch');
        }
        expect(f.session.attributes.atSignal).toBe('A');
        const pending = f.pending();
        expect(pending.rows.map(({ NOTE }) => NOTE)).toEqual(['A', 'P']);
        expect(pending.audit.slice(durable.audit.length)).toEqual([
          effect(record, 'update', 1, 'first', 'A'),
          effect(record, 'delete', 2, 'second', null),
        ]);
        expect(pending.versions['["4"]']).toBeUndefined();
        expect(f.committed()).toEqual(durable);
        expect(f.port.receipts).toEqual([receipt]);
        expect(f.commit(parent, 'explicit outside the reader').auditRows).toBe(2);
        expect(f.committed()).toEqual(pending);
        f.authority().coordinator.retire(parent);
      } finally {
        await f.close();
      }
    },
  );

  test(
    '7c SubList constructor delegates only to its exact main receiver imported=' + imported,
    async () => {
      const f = fixture(
        imported,
        'batch-detail',
        `${a}
      if(instance.createTableOperator('Select','GONE_TABLE')!==null) throw Error('native constructor');
      ${observeSignal}${b}`,
        trace('AR;'),
      );
      try {
        const parent = f.own();
        f.write(parent, 3, 'P');
        f.commit(parent, 'P');
        const durable = f.committed();
        const result = closed(
          f.store.applicationReadOnOwner(f.id, f.authority(parent), f.request('batch-detail')),
        );
        expect(result.returnMap.RETURN_CODE).toBe('99');
        expect(result.sublistReply).toBeUndefined();
        expect(result.diagnostics).toEqual([expect.stringContaining('GONE_TABLE')]);
        expect(f.session.attributes).toMatchObject({ atSignal: 'A', trace: 'AR;' });
        expect(f.pending().audit.slice(durable.audit.length)).toEqual([
          effect(batch, 'update', 1, 'first', 'A'),
          effect(batch, 'delete', 2, 'second', null),
          effect(batch, 'insert', 4, null, 'B'),
        ]);
        expect(f.rewinds).toEqual([]);
        expect(f.committed()).toEqual(durable);
        expect(f.port.receipts).toHaveLength(1);
        f.authority().coordinator.retire(parent);
      } finally {
        await f.close();
      }
    },
  );

  test(
    '7c terminal refusal caught by guest cannot become a row or a new checkpoint imported=' +
      imported,
    async () => {
      const f = fixture(
        imported,
        'record',
        `${a}
      try { instance.createTableOperator("SELECT X'01'||X'02' FROM ${log}"); } catch(e) {}
      try { instance.commit(); } catch(e) {}`,
      );
      try {
        const parent = f.own();
        f.write(parent, 3, 'P');
        f.commit(parent, 'P');
        const before = f.committed();
        try {
          f.store.applicationReadOnOwner(f.id, f.authority(parent), f.request('record'));
          throw Error('Expected terminal result');
        } catch (error) {
          expect(isTerminalHostError(error)).toBe(true);
          expect((error as Error).message).toContain('D16');
        }
        expect(f.port.calls).toEqual(['commit', 'rebase', 'discard']);
        expect(f.pending()).toEqual(before);
        expect(f.committed()).toEqual(before);
        expect(f.authority().coordinator.activeEpoch(parent)).toBeUndefined();
      } finally {
        await f.close();
      }
    },
  );
}
