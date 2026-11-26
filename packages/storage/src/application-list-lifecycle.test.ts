import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  aggregateAdditionSchema,
  executeQuerySchema,
  newFunction,
  type ExecutionState,
} from '@xtea/model';
import { capacityDefinition } from '../../../tools/capacity-workload';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { OwnerClose } from './application-owner-close';
import { classifyTableOperatorConstruction } from './application-table-operator';
import { ProjectStore } from './index';
import { ListInvocation, OwnedListInvocation } from './application-list-invocation';
import { ApplicationTransactionCoordinator } from './application-transaction-coordinator';
import { createIndependentOperators } from './application-independent-operators';
import { bindSession, bindWorkspaceSession, newRuntimeSession } from './application-session';
import { SqliteSessionWorkspacePort } from './sqlite-session-workspace';
import type { WorkspaceOperator, WorkspaceOperatorResult } from './sqlite-workspace-image';
import type { WorkspaceIndependentReceipt } from './application-workspace-port';
import { BorrowedXf000Execution, ScriptExecution } from './application-execution';
import { RuleExecution } from './application-rule-execution';
import { listSnapshotRetention } from './application-list-read-snapshot';
import { physicalTable, quoteIdentifier } from './application-store';
import { openDatabase } from './sqlite';

const stores: ProjectStore[] = [];
const readers: { db: DatabaseSync; rules: RuleExecution }[] = [];
const executions: ScriptExecution[] = [];
beforeEach(() => {
  const query = ListInvocation.prototype.query;
  vi.spyOn(ListInvocation.prototype, 'query').mockImplementation(function (
    this: ListInvocation,
    input,
  ) {
    const db = Reflect.get(this, 'db') as DatabaseSync;
    if (!readers.some((reader) => reader.db === db))
      readers.push({ db, rules: Reflect.get(this, 'rules') as RuleExecution });
    return query.call(this, input);
  });
  const start = ScriptExecution.prototype.start;
  vi.spyOn(ScriptExecution.prototype, 'start').mockImplementation(function (this: ScriptExecution) {
    executions.push(this);
    return start.call(this);
  });
});
afterEach(async () => {
  for (const store of stores.splice(0)) {
    await store.closeExecutions();
    if (existsSync(store.root)) rmSync(store.root, { recursive: true, force: true });
  }
  expect(listSnapshotRetention()).toEqual({ bytes: 0, keys: 0 });
  readers.length = executions.length = 0;
  vi.restoreAllMocks();
  vi.useRealTimers();
});
function setup(
  rows = 123,
  configure?: (definition: ReturnType<typeof capacityDefinition>) => void,
  imported = false,
) {
  const authored = capacityDefinition(true, 'scripted');
  authored.documents[0]!.functions.find((fn) => fn.type === 'XF100')!.attributes.InitialListing =
    'T';
  configure?.(authored);
  const definition = imported
    ? (() => {
        const { bundle, sources } = importLegacyFiles({
          name: 'W4',
          files: [
            {
              name: 'workspace.xeaf',
              base64: Buffer.from(exportRuntimeFunctionsXml(authored.documents[0]!)).toString(
                'base64',
              ),
            },
          ],
        });
        return applicationFromLegacy(
          bundle,
          Object.fromEntries(sources.map(({ document, tree }) => [document.id, tree])),
        );
      })()
    : authored;
  const doc = definition.documents[0]!,
    table = doc.tables[0]!;
  const fn = doc.functions.find((f) => f.type === 'XF100')!;
  fn.attributes.InitialListing = 'T';
  let user = 'first';
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-list-dispose-')), () => ({
    ID: user,
  }));
  stores.push(store);
  const id = store.create({ name: 'List disposal' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  try {
    const physical = quoteIdentifier(physicalTable(db, doc.id, table.id));
    db.exec(
      `WITH RECURSIVE n(v) AS (VALUES(1) UNION ALL SELECT v+1 FROM n WHERE v<${rows}) INSERT INTO ${physical}(ID,TITLE,AMOUNT) SELECT v,'row '||v,'1.00' FROM n`,
    );
  } finally {
    db.close();
  }
  return {
    store,
    id,
    fn,
    doc,
    definition,
    replaceUser: () => {
      user = 'replacement';
    },
  };
}
function assertRulesReleased(rules: RuleExecution) {
  expect(Reflect.get(rules, 'closed')).toBe(true);
  for (const key of ['vm', 'asyncVm']) {
    const vm = Reflect.get(rules, key) as { alive: boolean } | undefined;
    if (vm) expect(vm.alive).toBe(false);
  }
}
function assertReleased(f: ReturnType<typeof setup>) {
  expect(listSnapshotRetention()).toEqual({ bytes: 0, keys: 0 });
  expect(readers.every((r) => !r.db.isOpen)).toBe(true);
  for (const reader of readers) assertRulesReleased(reader.rules);
  expect(executions.every((e) => !(Reflect.get(e, 'db') as DatabaseSync).isOpen)).toBe(true);
  // This is an actual handle check on Windows, not GC/timer-dependent cleanup.
  rmSync(f.store.root, { recursive: true, force: true });
  expect(existsSync(f.store.root)).toBe(false);
}

for (const path of [
  'exhaustion',
  'read-all',
  'session-end',
  'identity-replacement',
  'apply',
  'record-write',
  'expiry',
  'shutdown',
] as const)
  test(`D13 HTTP ${path} releases snapshots, VM and SQLite before immediate project-folder removal`, async () => {
    const f = setup(path === 'exhaustion' ? 3 : 123);
    const query = { refresh: 'owned' };
    const page = f.store.applicationList(f.id, f.fn.id, query, 'owner');
    if (path !== 'exhaustion') {
      expect(listSnapshotRetention().keys).toBe(123);
      expect(readers[0]!.db.isOpen).toBe(true);
    }
    switch (path) {
      case 'exhaustion':
        expect(
          f.store.applicationList(f.id, f.fn.id, { ...query, offset: 0 }, 'owner').records,
        ).toEqual(page.records);
        break;
      case 'read-all': {
        f.store.applicationList(f.id, f.fn.id, { ...query, readAll: true }, 'owner');
        expect(
          f.store.applicationList(f.id, f.fn.id, { ...query, offset: 50 }, 'owner').records[0]!.key
            .ID,
        ).toBe('51');
        break;
      }
      case 'session-end':
        f.store.endApplicationSession(f.id, 'owner');
        break;
      case 'identity-replacement':
        f.replaceUser();
        f.store.activeApplication(f.id, 'owner');
        break;
      case 'apply':
        f.store.applyApplication(f.id, 1, f.doc.id);
        break;
      case 'record-write': {
        const edit = f.doc.functions.find((fn) => fn.type === 'XF200' && fn.table === f.fn.table)!;
        f.store.writeApplicationRecord(f.id, edit.id, 'update', {
          definitionRevision: 1,
          key: page.records[0]!.key,
          revision: page.records[0]!.revision,
          values: { TITLE: 'updated' },
        });
        break;
      }
      case 'expiry': {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        // Arm a fresh owner on the controlled clock, rather than altering real timers.
        f.store.applicationList(f.id, f.fn.id, { refresh: 'timed' }, 'owner');
        vi.advanceTimersByTime(300001);
        break;
      }
      case 'shutdown': {
        const closing = f.store.closeExecutions();
        expect(listSnapshotRetention()).toEqual({ bytes: 0, keys: 0 });
        expect(readers.every((r) => !r.db.isOpen)).toBe(true);
        await closing;
      }
    }
    assertReleased(f);
  });

for (const query of [{ offset: 50 }, { more: false }])
  test(`first-request refusal ${JSON.stringify(query)} leaves no empty retained owner or open SQLite handle`, () => {
    const f = setup();
    expect(() => f.store.applicationList(f.id, f.fn.id, query, 'owner')).toThrow();
    expect(readers).toHaveLength(1);
    assertReleased(f);
  });

test('authentication revocation synchronously releases only its readers and keeps another authenticated list usable', async () => {
  const f = setup();
  const key = 'a'.repeat(64),
    one = `xtea-auth:${key}:tab`,
    two = `xtea-auth:${'b'.repeat(64)}:tab`;
  f.store.applicationList(f.id, f.fn.id, { refresh: 'one' }, one);
  const first = f.store.applicationList(f.id, f.fn.id, { refresh: 'two' }, two);
  expect(listSnapshotRetention().keys).toBe(246);
  const closing = f.store.revokeAuthenticatedSession(key);
  expect(readers[0]!.db.isOpen).toBe(false);
  expect(Reflect.get(readers[0]!.rules, 'closed')).toBe(true);
  expect(readers[1]!.db.isOpen).toBe(true);
  expect(listSnapshotRetention().keys).toBe(123);
  await closing;
  expect(
    f.store.applicationList(
      f.id,
      f.fn.id,
      { refresh: 'two', offset: first.readCount, more: true },
      two,
    ).loadedCount,
  ).toBe(100);
  f.store.endApplicationSession(f.id, two);
  assertReleased(f);
});

for (const path of ['session-end', 'shutdown', 'cancel'] as const)
  test(`D14 sparse ${path} releases the real reader, VM and SQLite without scanning the tail`, async () => {
    const f = setup(1203, (definition) => {
      const doc = definition.documents[0]!,
        table = doc.tables[0]!;
      table.fields.push({
        ...table.fields[0]!,
        id: 'SCORE',
        name: 'Score',
        virtual: true,
        attributes: { TypeOptions: 'VIRTUAL' },
      });
      const fn = doc.functions.find((fn) => fn.type === 'XF100')!;
      fn.filters = [
        { source: 'ITEMS.SCORE', caption: 'Score', visible: true, options: 'GE,VALUE(1)' },
      ];
      table.scripts[0]!.text +=
        "\nITEMS_SCORE.value=0;session.setAttribute('ROW_RUNS',String(Number(session.getAttribute('ROW_RUNS')||0)+1));";
    });
    if (path === 'cancel') {
      const state = await readNativeWindow(
        f,
        await f.store.startExecution(
          f.id,
          f.fn.id,
          { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
          'owner',
        ),
        'owner',
      );
      const dialog = state.pending!.dialog;
      if (dialog.kind !== 'selection') throw Error('No list');
      expect(dialog.page).toMatchObject({ loadedCount: 0, readCount: 500, hasMore: true });
      const rules = Reflect.get(executions[0]!, 'selectionRules') as RuleExecution;
      await f.store.cancelExecution(f.id, state.id, 'owner');
      assertRulesReleased(rules);
    } else {
      expect(f.store.applicationList(f.id, f.fn.id, {}, 'owner')).toMatchObject({
        loadedCount: 0,
        readCount: 500,
        hasMore: true,
      });
      expect(f.store.activeApplication(f.id, 'owner').session.attributes.ROW_RUNS).toBe('500');
      if (path === 'session-end') f.store.endApplicationSession(f.id, 'owner');
      else await f.store.closeExecutions();
    }
    assertReleased(f);
  });

function countReadRules(definition: ReturnType<typeof capacityDefinition>) {
  const doc = definition.documents[0]!,
    fn = doc.functions.find((f) => f.type === 'XF100')!;
  fn.scripts.push({
    id: 'count-query',
    name: 'count-query',
    event: 'BR',
    phase: '',
    attributes: { ReadScope: 'QUERY' },
    text: "session.setAttribute('QUERY_RUNS',String(Number(session.getAttribute('QUERY_RUNS')||0)+1));",
  });
  doc.tables[0]!.scripts[0]!.text +=
    "\nsession.setAttribute('ROW_RUNS',String(Number(session.getAttribute('ROW_RUNS')||0)+1));session.setAttribute('SEEN',String(session.getAttribute('SEEN')||'')+String(ITEMS_ID.getValue())+',');";
}
async function readNativeWindow(f: ReturnType<typeof setup>, state: ExecutionState, owner: string) {
  if (state.pending?.dialog.kind === 'selection' && !state.pending.dialog.page)
    state = await f.store.replyExecution(
      f.id,
      state.id,
      {
        stepId: state.pending.stepId,
        cancel: false,
        values: {},
        action: 'selectionQuery',
        query: executeQuerySchema.parse({}),
      },
      owner,
    );
  expect(state.status, state.error).toBe('waiting');
  return state;
}
function assertOtherOwnerContinues(
  f: ReturnType<typeof setup>,
  owner: string,
  reader: (typeof readers)[number],
) {
  expect(reader.db.isOpen).toBe(true);
  expect(Reflect.get(reader.rules, 'closed')).toBe(false);
  expect(listSnapshotRetention().keys).toBe(123);
  const stats = () => f.store.activeApplication(f.id, owner).session.attributes;
  expect(stats()).toMatchObject({ QUERY_RUNS: '1', ROW_RUNS: '50' });
  const vm = Reflect.get(reader.rules, 'vm');
  const page = f.store.applicationList(
    f.id,
    f.fn.id,
    { refresh: 'other-owner', more: true, offset: 50 },
    owner,
  );
  expect(page).toMatchObject({ loadedCount: 100, readCount: 100, hasMore: true });
  expect(page.records.map((row) => row.key.ID)).toEqual(
    Array.from({ length: 50 }, (_, i) => String(i + 51)),
  );
  expect(Reflect.get(reader.rules, 'vm')).toBe(vm);
  expect(stats()).toMatchObject({
    QUERY_RUNS: '1',
    ROW_RUNS: '100',
    SEEN: Array.from({ length: 100 }, (_, i) => String(i + 1)).join(',') + ',',
  });
}
test('W4 borrowed list publishes independent S before a native rewind and delivers the retained reply once', async () => {
  const f = setup(3, (definition) => {
    const fn = definition.documents[0]!.functions.find(({ type }) => type === 'XF100')!;
    fn.attributes.InitialReadCount = '0';
    fn.scripts = [
      {
        id: 'BR',
        name: 'BR',
        phase: '',
        event: 'BR',
        attributes: {},
        text: `
      if(session.getAttribute('w4')!=='yes') {
        session.setAttribute('w4','yes');
        const pending=instance.createTableOperator('Update','ITEMS');
        pending.addKeyValue('ID',1); pending.setValueOf('TITLE','private');
        if(pending.execute()!==1) throw Error('manual write');
        if(session.createTableOperator("UPDATE ITEMS SET TITLE='independent' WHERE ID=2").execute()!==1)
          throw Error('independent write');
        instance.returnMap.put('W4','delivered');
        instance.setErrorAndCloseFunction();
      }
    `,
      },
    ];
  });
  const path = join(f.store.root, f.id, 'data.sqlite3');
  const db = openDatabase(path);
  const port = new SqliteSessionWorkspacePort(path, f.id);
  const state = newRuntimeSession(db, f.doc, 1);
  bindSession(db, state, f.doc);
  const identity = {
    projectId: f.id,
    sessionId: state.id,
    definitionId: f.doc.id,
    definitionRevision: 1,
  };
  port.register(identity, false, (view) => bindWorkspaceSession(view, state, f.doc));
  const coordinator = new ApplicationTransactionCoordinator<
    DatabaseSync,
    WorkspaceOperator,
    WorkspaceOperatorResult
  >(port, identity);
  const observe = (id: number) =>
    db
      .prepare(
        'SELECT TITLE FROM ' +
          quoteIdentifier(physicalTable(db, f.doc.id, f.fn.table)) +
          ' WHERE ID=?',
      )
      .get(id)?.TITLE;
  const notifications: WorkspaceIndependentReceipt[] = [];
  const operators = createIndependentOperators(port, coordinator, (receipt) => {
    expect(observe(1)).toBe('row 1');
    expect(observe(2)).toBe('independent');
    notifications.push(receipt);
  });
  const list = new OwnedListInvocation(coordinator, f.fn.id, {}, undefined, operators);
  try {
    const binding = { coordinator, authorize: () => {}, currentView: () => db };
    const first = await list.query({}, 'w4-window', binding);
    expect(first).toMatchObject({
      kind: 'closed',
      returnMap: { W4: 'delivered', RETURN_CODE: '99' },
    });
    expect(await list.query({}, 'w4-window', binding)).toEqual(first);
    expect(notifications).toEqual([expect.objectContaining({ changedRows: 1, auditRows: 1 })]);
    expect(observe(1)).toBe('row 1');
    expect(observe(2)).toBe('independent');
  } finally {
    list.close();
    port.close();
    db.close();
  }
});

test.each([false, true])(
  'W4 real retained record, header, main list, report and registered CHECK (XML=%s)',
  async (imported) => {
    const f = setup(
      3,
      (definition) => {
        const doc = definition.documents[0]!;
        const header = doc.tables[0]!;
        const key = 'ID';
        const run = (label: string) => ({
          id: label,
          name: label,
          event: 'BR',
          phase: '',
          attributes: {},
          text: `
      if(${label === 'AGGREGATE' ? 'true' : `session.getAttribute('${label}')!=='yes'`}) {
        const read=session.createTableOperator('Count','ITEMS'); read.addKeyValue('ID',1);
        if(session.createTableOperator(read.getSqlText()).execute()!==1) throw Error('committed count');
        const write=session.createTableOperator("UPDATE ITEMS SET TITLE='${label}' WHERE ID=2");
        if(write.execute()!==1) throw Error('independent write');
        ${label === 'AGGREGATE' ? '' : `session.setAttribute('${label}','yes'); instance.rollback();`}
      }
    `,
        });
        for (const id of ['EDIT', 'INQUIRY', 'LIST', 'AGGREGATE'])
          doc.functions.find((fn) => fn.id === id)!.scripts = [run(id)];
        const report = newFunction('REPORT', header, 'XF290');
        report.headerKeys = [key];
        report.attributes.PageSize = 'A5';
        doc.editorSystem!.printFonts = [
          {
            id: 'BODY',
            attributes: { ID: 'BODY', PDFFontName: 'Helvetica', PDFEncoding: 'Cp1252' },
          },
        ];
        report.phrases = [
          {
            id: 'text',
            attributes: {
              Block: 'PARAGRAPH',
              FontID: 'BODY',
              FontSize: '10',
              Value: '&Text(Report)',
            },
          },
        ];
        report.scripts = [run('REPORT')];
        const root = newFunction('CHECKROOT', header, 'XF000');
        root.table = '';
        root.scripts = [
          { ...run('CHECKROOT'), event: 'execute', text: "instance.callFunction('AGGREGATE');" },
        ];
        doc.functions.push(report, root);
      },
      imported,
    );
    const path = join(f.store.root, f.id, 'data.sqlite3');
    using db = openDatabase(path);
    const state = newRuntimeSession(db, f.doc, 1);
    const identity = {
      projectId: f.id,
      sessionId: state.id,
      definitionId: f.doc.id,
      definitionRevision: 1,
    };
    const receipts: WorkspaceIndependentReceipt[] = [];
    const { coordinator, independent: independentOperators } = f.store.sessionWorkspaces.register(
      path,
      identity,
      false,
      (receipt) => receipts.push(receipt),
    );
    try {
      for (const id of ['EDIT', 'INQUIRY', 'LIST', 'REPORT', 'CHECKROOT']) {
        const receiptCount = receipts.length;
        const execution = new BorrowedXf000Execution(
          {
            document: f.doc,
            coordinator,
            independentOperators,
            classifyOperator: classifyTableOperatorConstruction,
            authorize: () => {},
            bindRoot: (view) => bindSession(view, state, f.doc),
            reports: true,
            header: async ({ stepId }) => ({ stepId, cancel: true, values: {} }),
            record: async ({ stepId }) => ({ stepId, cancel: true, values: {} }),
            selection: async () => ({ action: 'close' }),
            childAdapters: {
              XF310: async (fn, { owner }, _parameters, _transfer, register) => {
                const { rules, run } = register(
                  new OwnerClose('XF310', () => {}, { coordinator, owner }),
                );
                const checked = await run({
                  isClosing: () => false,
                  validate: async ({ rewind }) => {
                    rules.run(fn.scripts, 'W4 CHECK');
                    rewind();
                  },
                  offer: () => rules.snapshotMaps(true),
                });
                expect(checked.kind).toBe('checked');
                return { ...rules.snapshotMaps(true), normalErrorReturn: false };
              },
            },
          },
          id,
          { ID: '1' },
        );
        const outcome = await execution.start();
        expect(
          outcome.kind,
          `${id}: ${outcome.kind === 'failed' ? outcome.error.stack : JSON.stringify(outcome)}`,
        ).toBe('returned');
        const label = id === 'CHECKROOT' ? 'AGGREGATE' : id;
        if (id !== 'CHECKROOT') expect(state.attributes[label], id).toBe('yes');
        expect(receipts.slice(receiptCount), id).toEqual([
          expect.objectContaining({ changedRows: 1, auditRows: 1 }),
        ]);
      }
    } finally {
      f.store.sessionWorkspaces.discard(state.id);
    }
  },
  30000,
);

test('W4 registered Session invalidates an existing peer list before teardown', async () => {
  const f = setup(123, (definition) => {
    const doc = definition.documents[0]!;
    const root = newFunction('PUBLICATION', doc.tables[0]!, 'XF000');
    root.table = '';
    root.scripts = [
      {
        id: 's',
        name: 's',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `
      if(session.createTableOperator("UPDATE ITEMS SET TITLE='independent' WHERE ID=1").execute()!==1) throw Error('write');
      instance.rollback();
    `,
      },
    ];
    doc.functions.push(root);
  });
  f.store.enableSessionWorkspaceRoots();
  f.store.applicationList(f.id, f.fn.id, { refresh: 'peer' }, 'peer');
  const peer = readers.at(-1)!;
  expect(peer.db.isOpen).toBe(true);
  const state = await f.store.startExecution(
    f.id,
    'PUBLICATION',
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  expect(state.status, state.error).toBe('completed');
  expect(state.commits).toBe(0);
  expect(peer.db.isOpen).toBe(false);
  expect(() =>
    f.store.applicationList(f.id, f.fn.id, { refresh: 'peer', more: true, offset: 50 }, 'peer'),
  ).toThrow('保持期間');
});

for (const outcome of ['revoke', 'cancel', 'close', 'rollback-write', 'commit'] as const)
  test(`mixed HTTP/native root ${outcome} respects other-authentication read ownership and commit invalidation`, async () => {
    const f = setup(123, (definition) => {
      countReadRules(definition);
      const doc = definition.documents[0]!,
        root = newFunction('PUBLICATION', doc.tables[0]!, 'XF000');
      root.table = '';
      root.scripts = [
        {
          id: 'publish',
          name: 'publish',
          event: 'execute',
          phase: '',
          attributes: {},
          text:
            outcome === 'close'
              ? "session.setAttribute('CLOSED','yes');"
              : `session.createTableOperator("UPDATE ITEMS SET TITLE='persisted' WHERE ID=1").execute();${outcome === 'commit' ? 'instance.commit();' : "throw Error('undo this write');"}`,
        },
      ];
      doc.functions.push(root);
    });
    const key = 'd'.repeat(64),
      one = `xtea-auth:${key}:tab`,
      two = `xtea-auth:${'e'.repeat(64)}:tab`;
    f.store.applicationList(f.id, f.fn.id, { refresh: 'other-owner' }, two);
    const other = readers[0]!;
    let state = await f.store.startExecution(
      f.id,
      outcome === 'revoke' || outcome === 'cancel' ? f.fn.id : 'PUBLICATION',
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      },
      one,
    );
    const execution = executions[0]!;
    let rules: RuleExecution | undefined;
    if (outcome === 'revoke' || outcome === 'cancel') {
      state = await readNativeWindow(f, state, one);
      expect(state.commits).toBe(0);
      rules = Reflect.get(execution, 'selectionRules') as RuleExecution;
      expect(listSnapshotRetention().keys).toBe(246);
      if (outcome === 'revoke') await f.store.revokeAuthenticatedSession(key);
      else await f.store.cancelExecution(f.id, state.id, one);
    } else {
      expect(state.status, state.error).toBe('completed');
      if (outcome === 'rollback-write') expect(state.result?.RETURN_CODE).toBe('99');
      expect(state.commits).toBe(outcome === 'commit' ? 1 : 0);
      await f.store.revokeAuthenticatedSession(key);
    }
    expect((Reflect.get(execution, 'db') as DatabaseSync).isOpen).toBe(false);
    if (rules) assertRulesReleased(rules);
    if (outcome === 'commit') {
      expect(other.db.isOpen).toBe(false);
      assertRulesReleased(other.rules);
      expect(listSnapshotRetention().keys).toBe(0);
      expect(() =>
        f.store.applicationList(
          f.id,
          f.fn.id,
          { refresh: 'other-owner', more: true, offset: 50 },
          two,
        ),
      ).toThrow('保持期間');
    } else assertOtherOwnerContinues(f, two, other);
    if (outcome === 'commit' || outcome === 'rollback-write') {
      const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
      try {
        expect(
          db
            .prepare(
              `SELECT TITLE FROM ${quoteIdentifier(physicalTable(db, f.doc.id, f.fn.table))} WHERE ID=1`,
            )
            .get()!.TITLE,
        ).toBe(outcome === 'commit' ? 'persisted' : 'row 1');
      } finally {
        db.close();
      }
    }
    f.store.endApplicationSession(f.id, two);
    assertReleased(f);
  });

for (const outcome of ['rollback', 'close', 'commit'] as const)
  test(`mixed HTTP/native borrowed child ${outcome} invalidates only at a committed checkpoint`, async () => {
    const f = setup(123, (definition) => {
      countReadRules(definition);
      const doc = definition.documents[0]!,
        child = newFunction('BORROWED', doc.tables[0]!, 'XF000');
      child.table = '';
      child.scripts = [
        {
          id: 'child',
          name: 'child',
          event: 'execute',
          phase: '',
          attributes: {},
          text:
            outcome === 'rollback'
              ? "instance.callFunction('LIST');"
              : outcome === 'close'
                ? "instance.returnMap.put('RETURN_CODE','00');"
                : "session.createTableOperator(\"UPDATE ITEMS SET TITLE='committed child' WHERE ID=1\").execute();instance.commit();var dialog=session.getOptionDialog();dialog.addOption('continue');dialog.request('committed wait');",
        },
      ];
      doc.functions.push(child);
      doc.functions.find((fn) => fn.type === 'XF310')!.buttons = [
        { caption: 'Call', action: 'CALL_TO_ADD(BORROWED) GET_FROM(ITEMS.ID) GET_TO(LINES.SEQ)' },
      ];
    });
    const key = 'f'.repeat(64),
      one = `xtea-auth:${key}:tab`,
      two = `xtea-auth:${'9'.repeat(64)}:tab`;
    const aggregate = f.doc.functions.find((fn) => fn.type === 'XF310')!;
    const snapshot = f.store.applicationAggregate(f.id, aggregate.id, { ID: '1' }, one);
    f.store.applicationList(f.id, f.fn.id, { refresh: 'other-owner' }, two);
    const other = readers[0]!;
    const addition = await f.store.aggregateAddition(
      f.id,
      aggregate.id,
      aggregateAdditionSchema.parse({
        action: 'call',
        button: 0,
        key: { ID: '1' },
        revision: snapshot.revision,
        draft: { header: { ID: '1', TITLE: 'unchanged', AMOUNT: '1.00' }, rows: [] },
      }),
      one,
    );
    const execution = executions[0]!;
    let rules: RuleExecution | undefined;
    if (outcome === 'rollback') {
      const state = await readNativeWindow(f, addition.child!, one);
      expect(state.commits).toBe(0);
      rules = Reflect.get(execution, 'selectionRules') as RuleExecution;
      expect(listSnapshotRetention().keys).toBe(246);
    } else {
      expect(addition.child?.status, addition.child?.error).toBe(
        outcome === 'commit' ? 'waiting' : 'completed',
      );
      expect(addition.child?.commits).toBe(outcome === 'commit' ? 1 : 0);
      // The checkpoint must invalidate B now, before the child finishes or is revoked.
      if (outcome === 'commit') {
        expect(other.db.isOpen).toBe(false);
        expect(listSnapshotRetention().keys).toBe(0);
      }
    }
    await f.store.revokeAuthenticatedSession(key);
    expect((Reflect.get(execution, 'db') as DatabaseSync).isOpen).toBe(false);
    if (rules) assertRulesReleased(rules);
    if (outcome === 'commit') {
      expect(other.db.isOpen).toBe(false);
      assertRulesReleased(other.rules);
      expect(listSnapshotRetention().keys).toBe(0);
      expect(() =>
        f.store.applicationList(
          f.id,
          f.fn.id,
          { refresh: 'other-owner', more: true, offset: 50 },
          two,
        ),
      ).toThrow('保持期間');
      const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
      try {
        expect(
          db
            .prepare(
              `SELECT TITLE FROM ${quoteIdentifier(physicalTable(db, f.doc.id, f.fn.table))} WHERE ID=1`,
            )
            .get()!.TITLE,
        ).toBe('committed child');
      } finally {
        db.close();
      }
    } else assertOtherOwnerContinues(f, two, other);
    f.store.endApplicationSession(f.id, two);
    assertReleased(f);
  });

test('completed-reader disposal failure still closes SQLite and remains visible to shutdown', async () => {
  const f = setup();
  f.store.applicationList(f.id, f.fn.id, { refresh: 'failure' }, 'owner');
  const reader = readers[0]!;
  const close = reader.rules.close;
  vi.spyOn(reader.rules, 'close').mockImplementationOnce(() => {
    close.call(reader.rules);
    throw Error('disposal probe');
  });
  expect(() =>
    f.store.applicationList(f.id, f.fn.id, { refresh: 'failure', readAll: true }, 'owner'),
  ).toThrow('一覧の終了処理');
  expect(reader.db.isOpen).toBe(false);
  expect(listSnapshotRetention()).toEqual({ bytes: 0, keys: 0 });
  await expect(f.store.closeExecutions()).rejects.toThrow();
  stores.splice(stores.indexOf(f.store), 1);
  assertReleased(f);
});

for (const path of ['cancel', 'revoke', 'shutdown'] as const)
  test(`D13 native ${path} unwinds the live VM and releases captured keys/SQLite before folder removal`, async () => {
    const f = setup();
    const key = 'c'.repeat(64),
      owner = `xtea-auth:${key}:tab`;
    let state = await f.store.startExecution(
      f.id,
      f.fn.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      owner,
    );
    expect(state.status, state.error).toBe('waiting');
    if (state.pending?.dialog.kind === 'selection' && !state.pending.dialog.page)
      state = await f.store.replyExecution(
        f.id,
        state.id,
        {
          stepId: state.pending.stepId,
          cancel: false,
          values: {},
          action: 'selectionQuery',
          query: executeQuerySchema.parse({}),
        },
        owner,
      );
    expect(state.status, state.error).toBe('waiting');
    expect(listSnapshotRetention().keys).toBe(123);
    const rules = Reflect.get(executions[0]!, 'selectionRules') as RuleExecution;
    expect(rules).toBeDefined();
    if (path === 'cancel') {
      await f.store.cancelExecution(f.id, state.id, owner);
      f.store.endApplicationSession(f.id, owner);
    } else if (path === 'revoke') await f.store.revokeAuthenticatedSession(key);
    else await f.store.closeExecutions();
    assertRulesReleased(rules);
    assertReleased(f);
  });
