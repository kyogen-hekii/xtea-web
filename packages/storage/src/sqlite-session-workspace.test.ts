import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { constants, DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { newDocument, newTable, newField, newFunction } from '@xtea/model';
import { randomUUID } from 'node:crypto';
import { ProjectStore } from './index';
import { currentApplicationRevision, withApplicationRevisionReader } from './application-runtime';
import { physicalTable, quoteIdentifier as q } from './application-store';
import { SqliteSessionWorkspacePort } from './sqlite-session-workspace';
import { ApplicationTransactionCoordinator } from './application-transaction-coordinator';
import {
  createIndependentOperators,
  IndependentReceiptDeliveryError,
} from './application-independent-operators';
import { bindSession, newRuntimeSession, sessionApi } from './application-session';
import { evaluateLoginScript } from './application-rules';
import { activeApplication } from './application-store';
import {
  executeWorkspaceOperator,
  readWorkspaceVersion,
  withWorkspaceGeneratedRecord,
  type SqliteWorkspaceView,
  type WorkspaceOperator,
} from './sqlite-workspace-image';
import { readOne, withWorkspaceHistoryAppend, withWorkspaceSqlTurn } from './sqlite-workspace-view';
import { withSqlPolicy } from './connection-sql-policy';
import {
  authorizeConnection,
  authorizeGeneratedConnectionRead,
  bindTransactionGuard,
  withGeneratedReadAuthorization,
} from './connection-authorization';
import { ApplicationSessionWorkspaces } from './application-session-workspaces';
import { classifyTableOperatorConstruction } from './application-table-operator';
import { numberingFixture } from '../../../tests/fixtures/numbering';
import { numberingJournalPath } from './numbering-journal';
import { getNextNumber } from './application-numbering';
import { openDatabase } from './sqlite';
import { compileFixedWhere } from './application-fixed-where';
import { writeSqlContext } from './sql-compatibility-context';
import { referenceTable } from './application-reference-table';
import { ListReadSnapshot } from './application-list-read-snapshot';
import { optionOwnerFixture } from '../../../tests/fixtures/option-owners';
import { systemVariantsFixture } from '../../../tests/fixtures/system-variants';
import type { WorkspaceSession } from './application-workspace-port';

function kind<T extends { kind: string }, K extends T['kind']>(value: T, want: K) {
  if (value.kind === 'failed' && 'cause' in value) throw value.cause;
  if (value.kind === 'terminal' && 'fault' in value)
    throw new Error('Terminal fault', { cause: value.fault });
  expect(value.kind).toBe(want);
  return value as Extract<T, { kind: K }>;
}
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse()) dispose();
});

function setup(
  remote = false,
  valueField = { ...newField('VALUE', 'Value'), size: 80 },
  initialValues: readonly [number, string][] = [
    [1, 'one'],
    [2, 'two'],
  ],
  triggerPeer = false,
) {
  const root = mkdtempSync(join(tmpdir(), 'xtea-sqlite-workspace-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const projectId = store.create({ name: 'Ledger' }).id;
  const document = newDocument('runtime', 'LEDGER', 'Ledger');
  const table = newTable('ENTRY', 'Entry');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 8, nullable: false },
    valueField,
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  document.tables = [table];
  document.functions = [newFunction('List', table, 'XF100')];
  if (triggerPeer) document.tables.push({ ...structuredClone(table), id: 'PEER' });
  if (remote) {
    document.editorSystem!.subDBs = [{ id: 'READ', attributes: { ID: 'READ' } }];
    document.tables.push({
      ...structuredClone(table),
      id: 'REFERENCE',
      attributes: { DB: 'READ', UpdateCounter: '*NONE' },
    });
  }
  store.saveApplication(projectId, 0, { formatVersion: 2, documents: [document], mappings: [] });
  if (remote) {
    const source = join(root, 'reference.sqlite3');
    const snapshot = new DatabaseSync(source);
    snapshot.exec(
      "CREATE TABLE REFERENCE(ID INTEGER PRIMARY KEY,VALUE TEXT); INSERT INTO REFERENCE VALUES(1,'snapshot')",
    );
    snapshot.close();
    store.bindSubDb(projectId, 'READ', source, document.id);
  }
  store.applyApplication(projectId, 1, document.id);
  const path = join(root, projectId, 'data.sqlite3');
  const db = new DatabaseSync(path);
  cleanup.push(() => db.close());
  db.exec('PRAGMA journal_mode=WAL');
  const physical = q(physicalTable(db, document.id, table.id));
  db.exec('CREATE UNIQUE INDEX value_unique ON ' + physical + '(VALUE)');
  const insert = db.prepare('INSERT INTO ' + physical + ' (ID,VALUE) VALUES (?,?)');
  for (const [id, value] of initialValues) insert.run(id, value);
  const port = new SqliteSessionWorkspacePort(path, projectId);
  cleanup.push(() => port.close());
  const a: WorkspaceSession = {
    sessionId: 'a',
    projectId,
    definitionId: document.id,
    definitionRevision: 1,
  };
  const b = { ...a, sessionId: 'b' };
  port.register(a, true);
  port.register(b, true);
  const borrow = (session = a, ownerId = 'root') =>
    kind(port.borrow({ session, ownerId }), 'borrowed').borrow;
  const data = () => db.prepare('SELECT ID,VALUE FROM ' + physical + ' ORDER BY ID').all();
  const count = (name: string) => db.prepare('SELECT COUNT(*) AS n FROM ' + q(name)).get()!.n;
  const receipts = () => count('xtea_workspace_receipts');
  return { a, b, db, path, port, borrow, data, receipts, physical, count, projectId, store };
}
test('retained editor refresh sees a peer commit only when no pending SQL or output can be lost', () => {
  const f = setup();
  const tx = new ApplicationTransactionCoordinator(f.port, f.a);
  const { owner } = kind(tx.borrow('editor'), 'owned');
  const value = () =>
    tx.manual(
      owner,
      (view) => view.prepare('SELECT VALUE FROM ' + f.physical + ' WHERE ID=1').get()!.VALUE,
    );
  expect(value()).toBe('one');
  const peer = f.borrow(f.b);
  expect(peer.view.execute(op('update', 1, 'peer'))).toBe(1);
  kind(f.port.commit({ ...checkpoint(f.b, 'root', 'peer-edit'), use: peer }), 'committed');
  const receipts = f.receipts();
  expect(value()).toBe('one');
  kind(tx.refreshCleanRoot(owner), 'rewound');
  expect(value()).toBe('peer');
  expect(f.receipts()).toBe(receipts);
  expect(tx.manual(owner, (view) => view.execute(op('update', 1, 'pending')))).toBe(1);
  kind(tx.refreshCleanRoot(owner), 'skipped');
  expect(value()).toBe('pending');
  expect(f.data()[0]!.VALUE).toBe('peer');
  kind(tx.rewind(owner), 'rewound');
  let discarded = false;
  kind(
    tx.stage(owner, {
      outputId: 'pending-output',
      discard: () => {
        discarded = true;
      },
    }),
    'staged',
  );
  kind(tx.refreshCleanRoot(owner), 'skipped');
  expect(discarded).toBe(false);
  expect(f.receipts()).toBe(receipts);
});

test.each([false, true])(
  'S12f draft-only saves do not conflict; changed applied content does (%s)',
  (changed) => {
    const f = setup();
    const use = f.borrow();
    expect(use.view.execute(op('update', 1, 'workspace edit'))).toBe(1);
    const next = f.store.application(f.projectId).definition;
    next.documents[0]!.name = 'Edited draft';
    f.store.saveApplication(f.projectId, 1, next);
    if (changed) f.db.exec('UPDATE xtea_application SET active=draft WHERE id=1');
    const outcome = f.port.commit({ ...checkpoint(f.a, 'root', 'editor-save'), use });
    if (changed) {
      expect(outcome).toMatchObject({
        kind: 'merge-conflict',
        reason: 'Workspace applied definition changed.',
      });
      expect(f.data()[0]).toMatchObject({ VALUE: 'one' });
      expect(f.receipts()).toBe(0);
    } else {
      expect(outcome).toMatchObject({ kind: 'committed', receipt: { changedRows: 1 } });
      expect(f.data()[0]).toMatchObject({ VALUE: 'workspace edit' });
      expect(f.receipts()).toBe(1);
    }
  },
);

test('S12d workspace reads preserve the pinned SQL context on the physical reader', () => {
  const f = setup();
  using db = openDatabase(f.path);
  writeSqlContext(db, 0, {
    version: 1,
    connectionUser: 'one',
    currentSchema: 'APP',
    currentRole: null,
    sqlAuthorization: true,
    territory: null,
    formatProfile: null,
  });
  const document = activeApplication(db).document;
  const view = f.borrow().view;
  const fixed = compileFixedWhere(
    view,
    document.tables[0]!,
    'VALUE=CURRENT_USER',
    'r',
    undefined,
    document,
  );
  const statement = view.prepare(`SELECT ID FROM ${f.physical} AS r WHERE ${fixed.sql}`);
  expect([...statement.iterate(...fixed.params)]).toEqual([{ ID: 1 }]);
  const snapshot = new ListReadSnapshot();
  try {
    expect(snapshot.captureRows(view, statement, fixed.params)).toEqual(['ID']);
    expect(snapshot.state?.keys).toEqual([[1n]]);
  } finally {
    snapshot.clear();
  }
});

test('S12d changed SQL context leaves the pending journal and its epoch intact', () => {
  const f = setup();
  const before = f.borrow();
  expect(before.view.execute(op('update', 1, 'pending'))).toBe(1);
  kind(f.port.returnBorrow(before), 'returned');
  writeSqlContext(f.db, 0, {
    version: 1,
    connectionUser: 'LaterOwner',
    currentSchema: 'APP',
    currentRole: null,
    sqlAuthorization: true,
    territory: null,
    formatProfile: null,
  });
  f.port.refreshIdleSqlContext(f.a);
  const after = f.borrow();
  expect(after.epoch).toBe(before.epoch);
  expect(after.view.prepare(`SELECT VALUE FROM ${f.physical} WHERE ID=1`).get()).toEqual({
    VALUE: 'pending',
  });
  expect(f.data()[0]).toEqual({ ID: 1, VALUE: 'one' });
  expect(f.receipts()).toBe(0);
});

test('S12d workspace reader resolves the verified managed sub-DB without opening guest ATTACH', () => {
  const f = setup(true);
  const document = activeApplication(f.db).document;
  const view = f.borrow().view;
  const from = referenceTable(view, document, document.tables[1]!);
  expect(view.prepare('SELECT VALUE FROM ' + from).get()).toEqual({ VALUE: 'snapshot' });
  expect(() => view.exec("ATTACH DATABASE ':memory:' AS guest")).toThrow();
});

test('S12d runtime raw DML resolves mixed-case logical IDs without widening the native startup constructor', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-raw-dml-workspace-'));
  const store = new ProjectStore(root);
  try {
    const document = newDocument('runtime', 'RAW', 'Raw');
    const table = newTable('MixedRows', 'Rows');
    table.fields = [{ ...newField('ID', 'ID'), type: 'INTEGER', nullable: false }];
    table.keys = [{ type: 'PK', fields: ['ID'] }];
    const fn = newFunction('DoWrite', table, 'XF000');
    fn.table = '';
    fn.scripts = [
      {
        id: 'body',
        name: 'body',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `
      const insert = instance.createTableOperator('INSERT INTO MixedRows (ID) VALUES (1)');
      instance.returnMap.put('INSERTED', insert.execute());
      instance.returnMap.put('DELETED', instance.createTableOperator('DELETE FROM MixedRows WHERE ID=1').execute());
      const read = session.createTableOperator('WITH Q AS (SELECT ID FROM MixedRows) SELECT ID FROM Q');
      instance.returnMap.put('CTE', read.execute());
      const independent = session.createTableOperator('DELETE FROM MixedRows WHERE ID=99');
      instance.returnMap.put('UNMATCHED', independent.execute());
      let caught = false;
      try { instance.createTableOperator('PRAGMA database_list'); } catch(e) { caught = true; }
      instance.returnMap.put('REFUSED', caught);
      instance.commit();
    `,
      },
    ];
    document.tables = [table];
    document.functions = [fn];
    store.enableSessionWorkspaceRoots();
    const project = store.create({ name: 'Raw SQL' }).id;
    store.saveApplication(project, 0, { formatVersion: 2, documents: [document], mappings: [] });
    store.applyApplication(project, 1, document.id);
    using db = openDatabase(join(root, project, 'data.sqlite3'));
    expect(
      classifyTableOperatorConstruction(db, document, {
        receiver: 'session',
        form: { kind: 'sql', text: 'DELETE FROM MixedRows WHERE ID=1' },
      }).outcome,
    ).toBe('constructor-failure');
    const state = await store.startExecution(project, fn.id, {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: {},
    });
    expect(state, state.error).toMatchObject({
      status: 'completed',
      commits: 1,
      result: { INSERTED: 1, DELETED: 1, CTE: 0, UNMATCHED: 0, REFUSED: true },
    });
    expect(
      db.prepare(`SELECT * FROM ${q(physicalTable(db, document.id, table.id))}`).all(),
    ).toEqual([]);
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});

test('S12d XF100 initial page evaluates pinned FixedWhere on the admitted reader', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-sql-context-workspace-'));
  const store = new ProjectStore(root);
  try {
    store.enableSessionWorkspaceRoots();
    const project = store.create({ name: 'SQL context' }).id;
    const document = newDocument('runtime', 'CONTEXT', 'Context');
    const table = newTable('ROWS', 'Rows');
    table.fields = [
      { ...newField('ID', 'ID'), type: 'INTEGER', nullable: false },
      { ...newField('OWNER', 'Owner'), attributes: { Default: 'CURRENT_USER' } },
    ];
    table.keys = [{ type: 'PK', fields: ['ID'] }];
    const browse = newFunction('BROWSE', table, 'XF100');
    browse.attributes.FixedWhere = 'OWNER=CURRENT_USER';
    document.tables = [table];
    document.functions = [browse];
    const context = {
      version: 1 as const,
      connectionUser: 'Owner',
      currentSchema: 'APP',
      currentRole: null,
      sqlAuthorization: true,
      territory: null,
      formatProfile: null,
    };
    store.saveSqlCompatibilityContext(project, 0, context);
    store.saveApplication(project, 0, { formatVersion: 2, documents: [document], mappings: [] });
    store.applyApplication(project, 1, document.id);
    using db = openDatabase(join(root, project, 'data.sqlite3'));
    db.exec(`INSERT INTO ${q(physicalTable(db, document.id, table.id))}(ID) VALUES (1)`);
    const state = await store.startExecution(project, browse.id, {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: {},
    });
    expect(state, state.error).toMatchObject({
      status: 'waiting',
      pending: { dialog: { kind: 'selection', page: { records: [{ key: { ID: '1' } }] } } },
    });
    await store.cancelExecution(project, state.id);
    store.saveSqlCompatibilityContext(project, 1, { ...context, connectionUser: 'LaterOwner' });
    db.exec(`INSERT INTO ${q(physicalTable(db, document.id, table.id))}(ID) VALUES (2)`);
    const updated = await store.startExecution(project, browse.id, {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: {},
    });
    expect(updated, updated.error).toMatchObject({
      status: 'waiting',
      pending: { dialog: { kind: 'selection', page: { records: [{ key: { ID: '2' } }] } } },
    });
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});

test('S12d XF110 cancel during Evaluator AC returns the parked graph and aborts its scope', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-batch-retire-'));
  const store = new ProjectStore(root);
  const f = optionOwnerFixture('XF110', true);
  try {
    store.enableSessionWorkspaceRoots();
    const project = store.create({ name: 'Batch retirement' }).id;
    store.saveApplication(project, 0, f.definition);
    store.applyApplication(project, 1, f.document.id);
    const start = (fn: string) =>
      store.startExecution(project, fn, {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      });
    expect(await start(f.batch.seed.id)).toMatchObject({ status: 'completed' });
    let state = await start(f.root.id);
    const id = state.id;
    const reply = async (extra: Partial<Parameters<ProjectStore['replyExecution']>[2]>) => {
      expect(state, JSON.stringify(state)).toMatchObject({ status: 'waiting' });
      state = await store.replyExecution(project, id, {
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        ...extra,
      });
      return state.pending?.dialog;
    };
    const page = await reply({
      action: 'batchQuery',
      query: { offset: 0, search: '', direction: 'asc' },
    });
    if (page?.kind !== 'batch') throw new Error(JSON.stringify(state));
    const row = page.page?.records.find(({ key }) => key.ID === '1');
    if (!row) throw new Error('Missing selected row');
    const selected = { key: row.key, revision: row.revision };
    await reply({ action: 'batchSelect', selectionDelta: { select: true, rows: [selected] } });
    await reply({ action: 'batchButton', source: '1' });
    expect(
      await reply({
        action: 'batchButton',
        source: '3',
        edits: [{ ...selected, values: { [f.batch.table.id + '.COUNT']: '12' } }],
      }),
    ).toMatchObject({ title: 'Before write' });
    expect(await reply({ choice: 1 })).toMatchObject({ title: 'After write' });
    expect(await store.cancelExecution(project, id)).toMatchObject({
      status: 'cancelled',
      commits: 0,
    });
    const next = await start(f.effectsList.id);
    expect(next, JSON.stringify(next)).toMatchObject({ status: 'waiting' });
    const empty = await store.replyExecution(project, next.id, {
      stepId: next.pending!.stepId,
      action: 'selectionQuery',
      query: { offset: 0, search: '', direction: 'asc' },
      cancel: false,
      values: {},
    });
    expect(empty, JSON.stringify(empty)).toMatchObject({
      pending: { dialog: { kind: 'selection', page: { records: [] } } },
    });
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});

function op(operation: string, id?: number, value?: string | null): WorkspaceOperator {
  return {
    functionId: 'test',
    input: {
      operation,
      table: 'ENTRY',
      distinct: false,
      fields: '',
      order: '',
      keys:
        operation === 'insert' || id === undefined
          ? []
          : [{ field: 'ID', value: id, prefix: '', postfix: '' }],
      values:
        value === undefined
          ? {}
          : operation === 'insert'
            ? { ID: id!, VALUE: value }
            : { VALUE: value },
    },
  };
}
const explicit = { kind: 'explicit', permitted: true } as const;
const checkpoint = (session: WorkspaceSession, ownerId: string, checkpointId: string) => ({
  session,
  ownerId,
  checkpointId,
  reason: 'explicit' as const,
  outputIds: [],
});

function controlReadWorkspace(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), 'xtea-control-read-reservation-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const f = numberingFixture(prefix);
  const control = newFunction(prefix + '_Control', f.numbers, 'XF200');
  f.document.functions.push(control);
  const projectId = store.create({ name: prefix }).id;
  store.saveApplication(projectId, 0, f.definition);
  store.applyApplication(projectId, 1, f.document.id);
  store.writeApplicationRecord(projectId, control.id, 'create', {
    definitionRevision: 1,
    values: {
      IDNUMBER: 'PLAIN',
      NRCURRENT: '0',
      NRNUMDIGIT: '3',
      TXPREFIX: 'N',
      FGWITHCD: 'F',
    },
  });
  const path = join(root, projectId, 'data.sqlite3');
  const db = openDatabase(path);
  cleanup.push(() => db.close());
  const port = new SqliteSessionWorkspacePort(path, projectId);
  cleanup.push(() => port.close());
  const session: WorkspaceSession = {
    sessionId: prefix + '-owner',
    projectId,
    definitionId: f.document.id,
    definitionRevision: 1,
  };
  port.register(session, false);
  const use = kind(port.borrow({ session, ownerId: 'owner' }), 'borrowed').borrow;
  const runtime = newRuntimeSession(db, f.document, 1);
  bindSession(use.view, runtime, f.document, undefined, {
    getNextNumber: (numberId) => port.getNextNumber(use, numberId, () => {}),
    setNextNumber: (numberId, value) => port.setNextNumber(use, numberId, value, () => {}),
  });
  return { f, control, db, port, session, use };
}

test('direct XF200 CONTROL read advances across owned AUTO_NUMBER rollback', () => {
  const h = controlReadWorkspace('ControlReadRollback');
  const versionSql =
    'SELECT token FROM xtea_app_versions WHERE document=? AND table_id=? AND record_key=?';
  const recordKey = JSON.stringify(['PLAIN']);
  currentApplicationRevision(h.use.view, h.control.id, { IDNUMBER: 'PLAIN' });
  const before = h.use.view
    .prepare(versionSql)
    .get(h.f.document.id, h.f.numbers.id, recordKey)?.token;
  const numbers = q(physicalTable(h.db, h.f.document.id, h.f.numbers.id));
  const target = q(physicalTable(h.db, h.f.document.id, h.f.rows.id));
  h.use.view.scope('savepoint', 'outer');
  h.use.view.scope('savepoint', 'evaluator');
  const generated = h.port.reserveEvaluatorNumbers(h.use, h.f.rows.id, () => {});
  expect(generated).toEqual({ ID: 'N000' });
  h.use.view
    .prepare(`INSERT INTO ${target} (ID,LABEL) VALUES (?,?)`)
    .run(generated.ID!, 'rollback');
  const reserved = h.use.view
    .prepare(versionSql)
    .get(h.f.document.id, h.f.numbers.id, recordKey)?.token;
  expect(reserved).not.toBe(before);
  h.use.view.scope('rollback-to', 'evaluator');
  h.use.view.scope('release', 'evaluator');
  h.use.view.scope('rollback-to', 'outer');
  h.use.view.scope('release', 'outer');
  expect(h.use.view.prepare(`SELECT ID FROM ${target}`).all()).toEqual([]);
  expect(h.use.view.prepare(`SELECT NRCURRENT FROM ${numbers}`).get()).toMatchObject({
    NRCURRENT: 1,
  });
  const committed = kind(
    h.port.commit({ ...checkpoint(h.session, 'owner', 'control-read-rollback'), use: h.use }),
    'committed',
  );
  expect(committed.receipt).toMatchObject({ changedRows: 0, auditRows: 0 });
  expect(h.db.prepare(`SELECT ID FROM ${target}`).all()).toEqual([]);
  expect(h.db.prepare(`SELECT NRCURRENT FROM ${numbers}`).get()).toMatchObject({ NRCURRENT: 1 });
});

test('direct XF200 CONTROL read still conflicts with a separate Session reservation', () => {
  const h = controlReadWorkspace('ControlReadExternal');
  const versionSql =
    'SELECT token FROM xtea_app_versions WHERE document=? AND table_id=? AND record_key=?';
  const recordKey = JSON.stringify(['PLAIN']);
  currentApplicationRevision(h.use.view, h.control.id, { IDNUMBER: 'PLAIN' });
  expect(h.port.reserveEvaluatorNumbers(h.use, h.f.rows.id, () => {})).toEqual({ ID: 'N000' });
  const ownedToken = h.db
    .prepare(versionSql)
    .get(h.f.document.id, h.f.numbers.id, recordKey)?.token;
  const external = { ...h.session, sessionId: 'external-control-owner' };
  h.port.register(external, false);
  const externalUse = kind(
    h.port.borrow({ session: external, ownerId: 'external' }),
    'borrowed',
  ).borrow;
  expect(h.port.getNextNumber(externalUse, 'PLAIN', () => {})).toBe('N001');
  const externalToken = h.db
    .prepare(versionSql)
    .get(h.f.document.id, h.f.numbers.id, recordKey)?.token;
  expect(externalToken).not.toBe(ownedToken);
  expect(
    kind(
      h.port.commit({ ...checkpoint(h.session, 'owner', 'control-read-external'), use: h.use }),
      'merge-conflict',
    ),
  ).toBeDefined();
  kind(h.port.returnBorrow(externalUse), 'returned');
});

test.each(['value', 'version', 'position', 'none'] as const)(
  'F9 two-target numbering preflight with %s journal state',
  (conflict) => {
    const root = mkdtempSync(join(tmpdir(), 'xtea-workspace-numbers-'));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    const store = new ProjectStore(root);
    const f = numberingFixture('WorkspaceNumbers');
    f.rows.fields[1]!.attributes.TypeOptions = 'AUTO_NUMBER(SECOND)';
    const projectId = store.create({ name: 'Workspace numbering' }).id;
    store.saveApplication(projectId, 0, f.definition);
    store.applyApplication(projectId, 1, f.document.id);
    const path = join(root, projectId, 'data.sqlite3');
    using db = openDatabase(path);
    const physical = q(physicalTable(db, f.document.id, f.numbers.id));
    for (const id of ['PLAIN', 'SECOND'])
      db.prepare(
        `INSERT INTO ${physical} (IDNUMBER,NRCURRENT,NRNUMDIGIT,TXPREFIX,FGWITHCD) VALUES (?,7,2,'P','F')`,
      ).run(id.padEnd(16));
    const baseline = (view: DatabaseSync) => ({
      numbers: view.prepare(`SELECT * FROM ${physical} ORDER BY IDNUMBER`).all(),
      audit: view.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
      versions: view.prepare('SELECT * FROM xtea_app_versions ORDER BY record_key').all(),
    });
    const events = () => {
      using journal = new DatabaseSync(numberingJournalPath(db), { readOnly: true });
      return journal.prepare('SELECT * FROM events ORDER BY sequence').all();
    };
    // Establish the checkpoint table before the snapshot. The position case
    // changes a journal position, not the workspace's schema.
    if (conflict === 'position') expect(getNextNumber(db, f.document, 'SECOND')).toBe('P07');
    const port = new SqliteSessionWorkspacePort(path, projectId);
    cleanup.push(() => port.close());
    const session = {
      sessionId: 'numbering',
      projectId,
      definitionId: f.document.id,
      definitionRevision: 1,
    };
    port.register(session, false);
    const use = kind(port.borrow({ session, ownerId: 'create' }), 'borrowed').borrow;
    if (conflict === 'value') {
      use.view
        .prepare(`UPDATE ${physical} SET TXPREFIX='Q' WHERE IDNUMBER=?`)
        .run('SECOND'.padEnd(16));
    } else if (conflict === 'version') {
      use.view
        .prepare('INSERT INTO xtea_app_versions VALUES (?,?,?,?)')
        .run(f.document.id, f.numbers.id, '["SECOND"]', 'pending');
    } else if (conflict === 'position') {
      expect(getNextNumber(db, f.document, 'SECOND')).toBe('P08');
    }
    const before = baseline(db),
      journalBefore = events();
    if (conflict === 'none' || conflict === 'position') {
      const rowPhysical = q(physicalTable(db, f.document.id, f.rows.id));
      use.view.scope('savepoint', 'outer');
      use.view.scope('savepoint', 'inner');
      const values = port.reserveRecordNumbers(use, f.document.id + '_Edit', () => {});
      expect(values).toEqual(
        conflict === 'position' ? { ID: 'P07', LABEL: 'P09' } : { ID: 'P07', LABEL: 'P07' },
      );
      expect(events()).toHaveLength(conflict === 'position' ? 4 : 2);
      const reserved = baseline(db);
      expect(reserved.numbers.map(({ NRCURRENT }) => NRCURRENT)).toEqual(
        conflict === 'position' ? [8, 10] : [8, 8],
      );
      expect(reserved.audit).toHaveLength(conflict === 'position' ? 4 : 2);
      expect(reserved.versions).toHaveLength(2);
      use.view
        .prepare(`INSERT INTO ${rowPhysical} (ID,LABEL) VALUES (?,?)`)
        .run(values.ID!, values.LABEL!);
      use.view.scope('rollback-to', 'inner');
      use.view.scope('release', 'inner');
      use.view.scope('rollback-to', 'outer');
      use.view.scope('release', 'outer');
      expect(baseline(use.view)).toEqual(reserved);
      expect(use.view.prepare(`SELECT ID,LABEL FROM ${rowPhysical}`).all()).toEqual([]);
      const committed = kind(
        port.commit({ ...checkpoint(session, 'create', 'check-counts'), use }),
        'committed',
      );
      expect(committed.receipt).toMatchObject({ changedRows: 0, auditRows: 0 });
      expect(baseline(db)).toEqual(reserved);
      expect(events()).toHaveLength(conflict === 'position' ? 4 : 2);
      return;
    }
    expect(() => port.reserveRecordNumbers(use, f.document.id + '_Edit', () => {})).toThrow(
      /独立確定: 採番/,
    );
    expect(events()).toEqual(journalBefore);
    expect(baseline(db)).toEqual(before);
    kind(port.returnBorrow(use), 'returned');
    using reopened = openDatabase(path);
    expect(baseline(reopened)).toEqual(before);
    expect(events()).toEqual(journalBefore);
  },
);

test('Session number changes reserve independently and mirror into the workspace', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-workspace-session-numbers-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const f = numberingFixture('WorkspaceSessionNumbers');
  const projectId = store.create({ name: 'Workspace Session numbering' }).id;
  store.saveApplication(projectId, 0, f.definition);
  store.applyApplication(projectId, 1, f.document.id);
  const path = join(root, projectId, 'data.sqlite3');
  using db = openDatabase(path);
  const physical = q(physicalTable(db, f.document.id, f.numbers.id));
  const numberKey = 'PLAIN'.padEnd(16);
  db.prepare(
    `INSERT INTO ${physical} (IDNUMBER,NRCURRENT,NRNUMDIGIT,TXPREFIX,FGWITHCD) VALUES (?,7,2,'P','F')`,
  ).run(numberKey);
  const port = new SqliteSessionWorkspacePort(path, projectId);
  cleanup.push(() => port.close());
  const runtimeSession = newRuntimeSession(db, f.document, 1);
  const session = {
    sessionId: runtimeSession.id,
    projectId,
    definitionId: f.document.id,
    definitionRevision: 1,
  };
  port.register(session, false);
  const use = kind(port.borrow({ session, ownerId: 'create' }), 'borrowed').borrow;
  bindSession(use.view, runtimeSession, f.document, undefined, {
    getNextNumber: (numberId) => port.getNextNumber(use, numberId, () => {}),
    setNextNumber: (numberId, value) => port.setNextNumber(use, numberId, value, () => {}),
  });
  expect(sessionApi(use.view, f.document).getNextNumber!('PLAIN')).toBe('P07');
  expect(sessionApi(use.view, f.document).setNextNumber!('PLAIN', 12)).toBeNull();
  const query = `SELECT NRCURRENT FROM ${physical} WHERE IDNUMBER=?`;
  const committedNumber = db.prepare(query).get(numberKey);
  expect(committedNumber).toMatchObject({ NRCURRENT: 12 });
  expect(use.view.prepare(query).get(numberKey)).toEqual(committedNumber);
  using journal = new DatabaseSync(numberingJournalPath(db), { readOnly: true });
  expect(journal.prepare('SELECT * FROM events ORDER BY sequence').all()).toHaveLength(2);
  const committed = kind(
    port.commit({ ...checkpoint(session, 'create', 'session-numbering'), use }),
    'committed',
  );
  expect(committed.receipt).toMatchObject({ changedRows: 0, auditRows: 0 });
  expect(db.prepare(query).get(numberKey)).toEqual(committedNumber);
});

test.each([
  'unrelated',
  'read-conflict',
  'shared-counter-fields',
  'intervening-same-counter',
] as const)('F11 concurrent Session numbering preserves workspace dependencies: %s', (scenario) => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-workspace-concurrent-numbers-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const fixture = numberingFixture('ConcurrentWorkspaceNumbers');
  if (scenario === 'shared-counter-fields')
    fixture.rows.fields.push({
      ...newField('ID2', 'Second generated ID'),
      type: 'CHAR',
      size: 30,
      nullable: false,
      attributes: { TypeOptions: 'AUTO_NUMBER(PLAIN)' },
    });
  else delete fixture.rows.fields[0]!.attributes.TypeOptions;
  const projectId = store.create({ name: 'Concurrent workspace numbering' }).id;
  store.saveApplication(projectId, 0, fixture.definition);
  store.applyApplication(projectId, 1, fixture.document.id);
  const edit = fixture.document.functions.find(({ type }) => type === 'XF200')!;
  const path = join(root, projectId, 'data.sqlite3');
  using db = openDatabase(path);
  const numberPhysical = q(physicalTable(db, fixture.document.id, fixture.numbers.id));
  for (const [id, prefix] of [
    ['PLAIN', 'N'],
    ['SECOND', 'S'],
  ] as const)
    db.prepare(
      `INSERT INTO ${numberPhysical} (IDNUMBER,NRCURRENT,NRNUMDIGIT,TXPREFIX,FGWITHCD) VALUES (?,7,2,?,'F')`,
    ).run(id.padEnd(16), prefix);
  store.writeApplicationRecord(projectId, edit.id, 'create', {
    definitionRevision: 1,
    values:
      scenario === 'shared-counter-fields' ? { LABEL: 'before' } : { ID: 'R1', LABEL: 'before' },
  });
  const port = new SqliteSessionWorkspacePort(path, projectId);
  cleanup.push(() => port.close());
  const a: WorkspaceSession = {
    sessionId: 'concurrent-a',
    projectId,
    definitionId: fixture.document.id,
    definitionRevision: 1,
  };
  const b = { ...a, sessionId: 'concurrent-b' };
  port.register(a, false);
  port.register(b, false);
  const aUse = kind(port.borrow({ session: a, ownerId: 'a-root' }), 'borrowed').borrow;
  const bUse = kind(port.borrow({ session: b, ownerId: 'b-root' }), 'borrowed').borrow;
  const events = () => {
    using journal = new DatabaseSync(numberingJournalPath(db), { readOnly: true });
    return Number(journal.prepare('SELECT count(*) AS n FROM events').get()!.n);
  };
  const initialEvents = events();
  const update: WorkspaceOperator = {
    functionId: 'test',
    input: {
      operation: 'update',
      table: fixture.rows.id,
      distinct: false,
      fields: '',
      order: '',
      keys: [{ field: 'ID', value: 'R1', prefix: '', postfix: '' }],
      values: { LABEL: 'A local write' },
    },
  };
  const readOtherNumber: WorkspaceOperator = {
    functionId: 'test',
    input: {
      operation: 'select',
      table: fixture.numbers.id,
      distinct: false,
      fields: 'NRCURRENT',
      order: '',
      keys: [{ field: 'IDNUMBER', value: 'SECOND', prefix: '', postfix: '' }],
      values: {},
    },
  };
  const readLocalWrite: WorkspaceOperator = {
    functionId: 'test',
    input: {
      operation: 'select',
      table: fixture.rows.id,
      distinct: false,
      fields: 'LABEL',
      order: '',
      keys: [{ field: 'ID', value: 'R1', prefix: '', postfix: '' }],
      values: {},
    },
  };
  if (scenario === 'unrelated') expect(executeWorkspaceOperator(aUse.view, update)).toBe(1);
  else if (scenario === 'read-conflict')
    expect(executeWorkspaceOperator(aUse.view, readOtherNumber)).toHaveLength(1);

  if (scenario === 'shared-counter-fields') {
    expect(initialEvents).toBe(2);
    expect(port.reserveRecordNumbers(bUse, edit.id, () => {})).toEqual({
      ID: 'N09',
      ID2: 'N10',
    });
    expect(events()).toBe(initialEvents + 2);
    expect(port.getNextNumber(aUse, 'PLAIN', () => {})).toBe('N11');
    expect(events()).toBe(initialEvents + 3);
    expect(
      Number(
        db
          .prepare(`SELECT NRCURRENT FROM ${numberPhysical} WHERE IDNUMBER=?`)
          .get('PLAIN'.padEnd(16))!.NRCURRENT,
      ),
    ).toBe(12);
  } else if (scenario === 'intervening-same-counter') {
    expect(port.getNextNumber(bUse, 'SECOND', () => {})).toBe('S07');
    expect(port.getNextNumber(bUse, 'SECOND', () => {})).toBe('S08');
    expect(events()).toBe(initialEvents + 2);
    expect(port.getNextNumber(aUse, 'PLAIN', () => {})).toBe('N07');
    expect(events()).toBe(initialEvents + 3);
    expect(
      Number(
        db
          .prepare(`SELECT NRCURRENT FROM ${numberPhysical} WHERE IDNUMBER=?`)
          .get('SECOND'.padEnd(16))!.NRCURRENT,
      ),
    ).toBe(9);
  } else {
    expect(port.getNextNumber(bUse, 'SECOND', () => {})).toBe('S07');
    expect(events()).toBe(initialEvents + 1);
    if (scenario === 'unrelated') {
      expect(port.getNextNumber(aUse, 'PLAIN', () => {})).toBe('N07');
      expect(events()).toBe(initialEvents + 2);
      expect(executeWorkspaceOperator(aUse.view, readLocalWrite)).toMatchObject([
        { LABEL: 'A local write' },
      ]);
      const committed = kind(
        port.commit({ ...checkpoint(a, 'a-root', 'unrelated-session-reservation'), use: aUse }),
        'committed',
      );
      expect(committed.receipt).toMatchObject({ changedRows: 1, auditRows: 1 });
      expect(
        store.applicationRecord(projectId, edit.id, { ID: 'R1' }).values[
          fixture.rows.id + '.LABEL'
        ],
      ).toBe('A local write');
      expect(
        Number(
          db
            .prepare(`SELECT NRCURRENT FROM ${numberPhysical} WHERE IDNUMBER=?`)
            .get('PLAIN'.padEnd(16))!.NRCURRENT,
        ),
      ).toBe(8);
      expect(
        Number(
          db
            .prepare(`SELECT NRCURRENT FROM ${numberPhysical} WHERE IDNUMBER=?`)
            .get('SECOND'.padEnd(16))!.NRCURRENT,
        ),
      ).toBe(8);
      expect(events()).toBe(initialEvents + 2);
    } else {
      expect(() => port.getNextNumber(aUse, 'PLAIN', () => {})).toThrow(
        /独立確定: 採番の基準が変更されました/,
      );
      expect(events()).toBe(initialEvents + 1);
      expect(
        Number(
          aUse.view
            .prepare(`SELECT NRCURRENT FROM ${numberPhysical} WHERE IDNUMBER=?`)
            .get('SECOND'.padEnd(16))!.NRCURRENT,
        ),
      ).toBe(7);
      kind(port.returnBorrow(aUse), 'returned');
    }
  }
  kind(port.returnBorrow(bUse), 'returned');
  if (scenario === 'shared-counter-fields' || scenario === 'intervening-same-counter')
    kind(port.returnBorrow(aUse), 'returned');
});

test('F9 nested savepoint abort preserves an independent system-variant reservation', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-workspace-variants-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const fixture = systemVariantsFixture('WorkspaceVariants');
  const projectId = store.create({ name: 'Workspace variants' }).id;
  store.saveApplication(projectId, 0, fixture.definition);
  store.applyApplication(projectId, 1, fixture.document.id);
  const path = join(root, projectId, 'data.sqlite3');
  using db = openDatabase(path);
  const physical = q(physicalTable(db, fixture.document.id, fixture.table.id));
  const port = new SqliteSessionWorkspacePort(path, projectId);
  cleanup.push(() => port.close());
  const session: WorkspaceSession = {
    sessionId: 'workspace-variants',
    projectId,
    definitionId: fixture.document.id,
    definitionRevision: 1,
  };
  port.register(session, false);
  const use = kind(port.borrow({ session, ownerId: 'create' }), 'borrowed').borrow;
  const baseline = (view: DatabaseSync) => ({
    variants: view.prepare(`SELECT * FROM ${physical} ORDER BY IDVARIANT`).all(),
    audit: view.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
    versions: view.prepare('SELECT * FROM xtea_app_versions ORDER BY record_key').all(),
  });
  const events = () => {
    using journal = new DatabaseSync(numberingJournalPath(db), { readOnly: true });
    return journal.prepare('SELECT * FROM events ORDER BY sequence').all();
  };
  use.view.scope('savepoint', 'outer');
  use.view.scope('savepoint', 'inner');
  expect(port.setSystemVariant(use, 'NESTED_SYSTEM_VARIANT', 'kept', () => {})).toBeNull();
  expect(events()).toHaveLength(1);
  const reserved = baseline(use.view);
  use.view
    .prepare(`UPDATE ${physical} SET TXVALUE=? WHERE IDVARIANT=?`)
    .run('temporary', 'NESTED_SYSTEM_VARIANT');
  use.view.scope('rollback-to', 'inner');
  use.view.scope('release', 'inner');
  use.view.scope('rollback-to', 'outer');
  use.view.scope('release', 'outer');
  expect(baseline(use.view)).toEqual(reserved);
  expect(events()).toHaveLength(1);
  const committed = kind(
    port.commit({ ...checkpoint(session, 'create', 'nested-variant'), use }),
    'committed',
  );
  expect(committed.receipt).toMatchObject({ changedRows: 0, auditRows: 0 });
  expect(baseline(db)).toEqual(reserved);
  expect(events()).toHaveLength(1);
});

test('F10 an overlapping workspace version read still rejects an independent mutation', () => {
  const f = setup();
  const registry = new ApplicationSessionWorkspaces();
  cleanup.push(() => registry.close());
  const { coordinator, independent } = registry.register(f.path, f.a, true);
  const { owner } = kind(coordinator.borrow('root'), 'owned');
  const recordKey = JSON.stringify(['1']);
  expect(
    coordinator.manual(owner, (view) =>
      readWorkspaceVersion(view, f.a.definitionId, 'ENTRY', recordKey),
    ),
  ).toBeUndefined();

  const runIndependent = independent(
    () => owner,
    () => {},
  );
  expect(
    runIndependent.execute(runIndependent.issue(), op('update', 1, 'overlapping'), () => {}),
  ).toBe(1);
  expect(
    f.db
      .prepare(
        'SELECT token FROM xtea_app_versions WHERE document=? AND table_id=? AND record_key=?',
      )
      .get(f.a.definitionId, 'ENTRY', recordKey),
  ).toMatchObject({ token: expect.any(String) });

  const conflict = kind(
    coordinator.checkpoint(owner, 'overlapping-version', explicit),
    'merge-conflict',
  );
  expect(conflict.reason).toBe('Workspace version dependency changed.');
  expect(f.data()).toEqual([
    { ID: 1, VALUE: 'overlapping' },
    { ID: 2, VALUE: 'two' },
  ]);
  expect(f.receipts()).toBe(1);
});

test('F10 aborting an owner scope preserves an unrelated independent receipt', () => {
  const f = setup();
  const registry = new ApplicationSessionWorkspaces();
  cleanup.push(() => registry.close());
  const { coordinator, independent } = registry.register(f.path, f.a, true);
  const { owner } = kind(coordinator.borrow('root'), 'owned');
  const { scope } = kind(
    coordinator.openScope(owner, (view) => {
      const workspaceView = view as SqliteWorkspaceView;
      return {
        activate: () => workspaceView.scope('savepoint', 'evaluator'),
        finish: () => workspaceView.scope('release', 'evaluator'),
        abort: () => {
          workspaceView.scope('rollback-to', 'evaluator');
          workspaceView.scope('release', 'evaluator');
        },
      };
    }),
    'opened',
  );
  coordinator.manual(owner, (view) => {
    expect(executeWorkspaceOperator(view, op('update', 1, 'discarded'))).toBe(1);
  });

  const runIndependent = independent(
    () => owner,
    () => {},
  );
  expect(
    runIndependent.execute(runIndependent.issue(), op('update', 2, 'independent'), () => {}),
  ).toBe(1);
  const receiptIds = () =>
    f.db
      .prepare('SELECT id FROM xtea_workspace_receipts ORDER BY rowid')
      .all()
      .map((row) => row.id);
  const independentReceiptId = receiptIds().at(-1);
  expect(independentReceiptId).toBeDefined();
  expect(f.receipts()).toBe(1);

  kind(coordinator.abortScope(owner, scope), 'closed');
  expect(receiptIds()).toContain(independentReceiptId);
  expect(f.data()).toEqual([
    { ID: 1, VALUE: 'one' },
    { ID: 2, VALUE: 'independent' },
  ]);
  const committed = kind(coordinator.checkpoint(owner, 'after-scope-abort', explicit), 'committed');
  expect(committed.receipt).toMatchObject({ changedRows: 0, auditRows: 0 });
  expect(receiptIds()).toContain(independentReceiptId);
  expect(f.receipts()).toBe(2);
  expect(f.data()).toEqual([
    { ID: 1, VALUE: 'one' },
    { ID: 2, VALUE: 'independent' },
  ]);
});

test.each(['disjoint', 'same-key', 'phantom', 'untracked', 'scope-abort'] as const)(
  'F10 tracked manual facade: %s dependency',
  (scenario) => {
    const { a, db, path, data, physical, receipts } = setup();
    const registry = new ApplicationSessionWorkspaces();
    cleanup.push(() => registry.close());
    const { coordinator, independent } = registry.register(path, a, true);
    const { owner } = kind(coordinator.borrow('root'), 'owned');
    const runIndependent = independent(
      () => owner,
      () => {},
    );
    const seen: string[] = [];
    const manual = (command: WorkspaceOperator) =>
      coordinator.manual(owner, (view) => {
        // Exercise the real Session facade and the same fixed probes used by an
        // owner VM, rather than invoking a bare port view's execute method.
        expect(view.isOpen).toBe(true);
        expect(view.isTransaction).toBe(true);
        expect(view.location()).toBeNull();
        expect(view.prepare('PRAGMA database_list').get()).toMatchObject({ name: 'main' });
        const document = activeApplication(db).document;
        expect(
          classifyTableOperatorConstruction(view, document, {
            receiver: 'owner',
            form: { kind: 'sql', text: 'SELECT ID FROM ENTRY WHERE ID=1' },
          }).outcome,
        ).toBe('constructed');
        return executeWorkspaceOperator(view, {
          ...command,
          statement: { notice: (message) => seen.push(message) },
        });
      });
    expect(executeWorkspaceOperator(db, op('select', 1))).toBeUndefined();
    if (scenario === 'untracked')
      coordinator.manual(owner, (view) => {
        expect(view.prepare('SELECT VALUE FROM ' + physical + ' WHERE ID=2').get()).toEqual({
          VALUE: 'two',
        });
      });
    if (scenario === 'scope-abort')
      coordinator.manual(owner, (view) => {
        const workspaceView = view as SqliteWorkspaceView;
        workspaceView.scope('savepoint', 'dependency');
        expect(executeWorkspaceOperator(view, op('select', 2))).toMatchObject([
          { ID: '2', VALUE: 'two' },
        ]);
        workspaceView.scope('rollback-to', 'dependency');
        workspaceView.scope('release', 'dependency');
      });
    if (scenario === 'phantom') expect(manual(op('count', 7))).toBe(0);
    expect(manual(op('update', 1, 'manual'))).toBe(1);
    const peer =
      scenario === 'phantom'
        ? op('insert', 7, 'independent')
        : op('update', scenario === 'same-key' ? 1 : 2, 'independent');
    expect(runIndependent.execute(runIndependent.issue(), peer, () => {})).toBe(1);
    const outcome = coordinator.checkpoint(owner, 'save', explicit);
    if (scenario === 'disjoint' || scenario === 'scope-abort') {
      expect(kind(outcome, 'committed').receipt).toMatchObject({ changedRows: 1, auditRows: 1 });
      expect(data()).toEqual([
        { ID: 1, VALUE: 'manual' },
        { ID: 2, VALUE: 'independent' },
      ]);
      expect(receipts()).toBe(2);
    } else {
      const conflict = kind(outcome, 'merge-conflict');
      expect(conflict.reason).toMatch(
        scenario === 'untracked' ? /dependency changed/ : /predicate changed/,
      );
      expect(data()[0]?.VALUE).toBe(scenario === 'same-key' ? 'independent' : 'one');
      expect(receipts()).toBe(1);
    }
    expect(seen).toEqual([]);
  },
);

test('nested admission, return across roots, retained step/approval identity and off-turn fencing', () => {
  const { a, b, port, borrow, data } = setup();
  const root = borrow();
  expect(kind(port.borrow({ session: b, ownerId: 'child' }, root), 'ownership-lost')).toBeTruthy();
  const child = kind(port.borrow({ session: a, ownerId: 'child' }, root), 'borrowed').borrow;
  expect(() => root.view.execute(op('count'))).toThrow(/Expired/);
  expect(child.view.execute(op('update', 1, 'private'))).toBe(1);
  const step = { stepId: 'step', approvalId: 'approval', revision: 'v1' };
  const { retained } = kind(port.wait(child, step), 'waiting');
  const request = { session: a, ownerId: 'child', ...step, ...retained };
  for (const mismatch of [
    { session: b },
    { ownerId: 'root' },
    { revision: 'v2' },
    { approvalId: 'other' },
    { stepId: 'other' },
  ])
    kind(port.resume({ ...request, ...mismatch }), 'refused');
  const later = borrow(a, 'sibling');
  expect(later.view.execute(op('select', 1))).toMatchObject([{ VALUE: 'private' }]);
  kind(port.resume(request), 'refused');
  kind(port.returnBorrow(later), 'returned');
  const resumed = kind(port.resume(request), 'borrowed').borrow;
  kind(port.returnBorrow(retained), 'returned');
  const parent = kind(port.returnBorrow(resumed), 'returned').parent!;
  kind(port.returnBorrow(parent), 'returned');
  expect(data()[0]?.VALUE).toBe('one');
  const next = borrow(a, 'next');
  expect(next.view.execute(op('select', 1))).toMatchObject([{ VALUE: 'private' }]);
  kind(port.commit({ ...checkpoint(a, 'next', 'later'), use: next }), 'committed');
  expect(data()[0]?.VALUE).toBe('private');
});

test('two Sessions update disjoint rows and both merge, while same-row conflict retains pending state', () => {
  const { a, b, port, borrow, data, count } = setup();
  const x = borrow(a),
    y = borrow(b);
  x.view.execute(op('update', 1, 'A'));
  y.view.execute(op('update', 2, 'B'));
  const left = kind(port.commit({ ...checkpoint(a, 'root', 'first'), use: x }), 'committed');
  expect(left.receipt).toMatchObject({ changedRows: 1, auditRows: 1 });
  const right = kind(port.commit({ ...checkpoint(b, 'root', 'second'), use: y }), 'committed');
  expect(data()).toEqual([
    { ID: 1, VALUE: 'A' },
    { ID: 2, VALUE: 'B' },
  ]);
  const x2 = kind(port.rebase({ use: x, receipt: left.receipt }), 'borrowed').borrow;
  const y2 = kind(port.rebase({ use: y, receipt: right.receipt }), 'borrowed').borrow;
  x2.view.execute(op('update', 1, 'A2'));
  y2.view.execute(op('update', 1, 'B2'));
  kind(port.commit({ ...checkpoint(a, 'root', 'left'), use: x2 }), 'committed');
  kind(port.commit({ ...checkpoint(b, 'root', 'right'), use: y2 }), 'merge-conflict');
  expect(y2.view.execute(op('select', 1))).toMatchObject([{ VALUE: 'B2' }]);
  expect(count('xtea_app_history')).toBe(3);
  expect(data()[0]?.VALUE).toBe('A2');
});

test('unique conflict retries only the checkpoint after resolution, and publication happens once', () => {
  const { a, b, port, count, receipts, data } = setup();
  const published: string[] = [];
  const tx = new ApplicationTransactionCoordinator(port, a, {
    publish: (receipt) => published.push(receipt.id),
  });
  const { owner } = kind(tx.borrow('editor'), 'owned');
  tx.manual(owner, (view) => view.execute(op('insert', 3, 'claimed')));
  tx.stage(owner, { outputId: 'output', discard() {} });
  const independent = (statementId: string, command: WorkspaceOperator) =>
    kind(
      port.executeIndependent({
        session: b,
        origin: { kind: 'startup' },
        statementId,
        command,
      }),
      'executed',
    );
  independent('claim', op('insert', 4, 'claimed'));
  const conflict = kind(tx.checkpoint(owner, 'save', explicit), 'merge-conflict');
  expect(tx.checkpoint(owner, 'save', explicit)).toBe(conflict);
  const second = kind(tx.retryCheckpoint(owner, 'still-blocked', conflict), 'merge-conflict');
  expect(receipts()).toBe(1);
  expect(published).toEqual([]);
  independent('release', op('delete', 4));
  const done = kind(tx.retryCheckpoint(owner, 'resolved', second), 'committed');
  expect(tx.retryCheckpoint(owner, 'resolved', second)).toBe(done);
  expect(done.receipt).toMatchObject({ changedRows: 1, auditRows: 1, outputIds: ['output'] });
  expect(published).toEqual([done.receipt.id]);
  expect(count('xtea_app_history')).toBe(3);
  expect(receipts()).toBe(3);
  expect(count('xtea_app_versions')).toBe(2);
  expect(data().at(-1)).toEqual({ ID: 3, VALUE: 'claimed' });
});

test('rejected insert depends on the value after quoted input is bound', () => {
  const f = setup(false, undefined, [
    [1, 'one'],
    [2, 'two'],
    [3, 'C'],
    [4, "'C'"],
  ]);
  const owner = f.borrow();
  expect(
    owner.view.execute({
      ...op('insert', 5, "'C'"),
      statement: { notice: () => {} },
    }),
  ).toBe(-1);
  kind(
    f.port.executeIndependent({
      session: f.b,
      origin: { kind: 'startup' },
      statementId: 'delete-quoted-collision',
      command: op('delete', 3),
    }),
    'executed',
  );
  expect(
    kind(
      f.port.commit({ ...checkpoint(f.a, 'root', 'quoted-collision'), use: owner }),
      'merge-conflict',
    ),
  ).toBeDefined();
});

test('rejected SQL-text insert does not use the replaced request values for dependencies', () => {
  const f = setup(false, undefined, [
    [1, 'one'],
    [2, 'two'],
    [3, 'C'],
  ]);
  const owner = f.borrow();
  const command = op('insert', 5, 'one');
  command.input.sqlText = "INSERT INTO ENTRY (ID,VALUE) VALUES (5,'C')";
  command.input.sqlConstructor = true;
  Object.assign(command, { statement: { notice: () => {} } });
  expect(owner.view.execute(command)).toBe(-1);
  kind(
    f.port.executeIndependent({
      session: f.b,
      origin: { kind: 'startup' },
      statementId: 'delete-replaced-collision',
      command: op('delete', 3),
    }),
    'executed',
  );
  expect(
    kind(
      f.port.commit({ ...checkpoint(f.a, 'root', 'replaced-collision'), use: owner }),
      'merge-conflict',
    ),
  ).toBeDefined();
});

test('rejected decimal insert uses its already-bound value', () => {
  const f = setup(
    false,
    { ...newField('VALUE', 'Value'), type: 'DECIMAL', size: 8, scale: 2, nullable: false },
    [
      [1, '1.00'],
      [2, '2.00'],
    ],
  );
  expect(
    f.borrow().view.execute({
      ...op('insert', 3, '1'),
      statement: { notice: () => {} },
    }),
  ).toBe(-1);
  expect(f.data()).toEqual([
    { ID: 1, VALUE: '1.00' },
    { ID: 2, VALUE: '2.00' },
  ]);
});

test('rejected insert with a null indexed value keeps its original result', () => {
  const f = setup();
  expect(
    f.borrow().view.execute({
      ...op('insert', 1, null),
      statement: { notice: () => {} },
    }),
  ).toBe(-1);
});

test('independent lease sees committed rows during think time and validates read dependencies including phantoms', () => {
  const { a, b, port, borrow, data } = setup();
  const x = borrow();
  expect(x.view.execute(op('select', 1))).toMatchObject([{ VALUE: 'one' }]);
  x.view.execute(op('update', 2, 'informed by one'));
  const independent = (statementId: string, command: WorkspaceOperator) =>
    kind(
      port.executeIndependent({
        session: a,
        origin: { kind: 'owner', ownerId: 'root', use: x },
        statementId,
        command,
      }),
      'executed',
    );
  const read = independent('observe', op('select', 2));
  expect(read.result).toMatchObject([{ VALUE: 'two' }]);
  expect(read.receipt).toBeUndefined();
  const rejected = independent('overlap', op('insert', 1, 'duplicate key'));
  expect(rejected).toEqual({ kind: 'executed', result: -1 });
  expect(independent('overlap', op('delete', 1))).toEqual(rejected);
  const sql = op('update');
  sql.input.sqlConstructor = true;
  sql.input.sqlText = "UPDATE ENTRY SET VALUE='outside' WHERE ID=1";
  const write = independent('external', sql);
  expect(independent('external', op('delete', 2))).toEqual(write);
  const zero = independent('zero', op('update', 99, 'unused'));
  expect(zero.receipt).toMatchObject({
    changedRows: 0,
    auditRows: 0,
    revision: write.receipt!.revision,
  });
  const other = borrow(b);
  expect(other.view.execute(op('select', 1))).toMatchObject([{ VALUE: 'outside' }]);
  kind(port.commit({ ...checkpoint(a, 'root', 'informed'), use: x }), 'merge-conflict');
  expect(data()[1]?.VALUE).toBe('two');
  expect(other.view.execute(op('count', 7))).toBe(0);
  independent('phantom', op('insert', 7, 'new'));
  kind(port.commit({ ...checkpoint(b, 'root', 'phantom'), use: other }), 'merge-conflict');
});

test.each([false, true])(
  'W4 independent receipt with %s overlapping manual dependencies',
  (overlap) => {
    const { a, port, data, receipts } = setup(true);
    const tx = new ApplicationTransactionCoordinator(port, a);
    const { owner } = kind(tx.borrow('root'), 'owned');
    const notices: string[] = [];
    const effects: number[] = [];
    let authorized = true;
    const independent = createIndependentOperators(port, tx, (receipt) =>
      effects.push(receipt.changedRows),
    )(
      () => owner,
      () => {
        if (!authorized) throw new Error('Revoked');
      },
    );
    tx.manual(owner, (view) => {
      expect(view.execute(op('select', 1))).toMatchObject([{ VALUE: 'one' }]);
      expect(view.execute(op('update', 1, 'manual'))).toBe(1);
    });
    const target = overlap ? 1 : 2;
    expect(
      independent.execute('write', op('update', target, 'independent'), (text) =>
        notices.push(text),
      ),
    ).toBe(1);
    expect(data()[target - 1]?.VALUE).toBe('independent');
    authorized = false;
    expect(() => independent.execute('write', op('delete', 1), () => {})).toThrow('Revoked');
    authorized = true;
    const remote = (operation: string) => {
      const command = op(operation, 1, operation === 'update' ? 'not permitted' : undefined);
      command.input.table = 'REFERENCE';
      return command;
    };
    expect(independent.execute('remote-read', remote('select'), () => {})).toMatchObject([
      { VALUE: 'snapshot' },
    ]);
    expect(() => independent.execute('remote-write', remote('update'), () => {})).toThrow(
      /更新|read.only/i,
    );
    expect(independent.execute('write', op('delete', 1), () => {})).toBe(1);
    expect(effects).toEqual([1]);
    expect(notices).toEqual([]);
    expect(receipts()).toBe(1);
    const checkpoint = tx.checkpoint(owner, 'save', explicit);
    expect(checkpoint.kind).toBe(overlap ? 'merge-conflict' : 'committed');
    expect(data()[0]?.VALUE).toBe(overlap ? 'independent' : 'manual');
  },
);

test('W4 managed sub-DB normal/replay reads and catchable read-only refusal in the real VM', () => {
  const { a, port, db } = setup(true);
  const document = activeApplication(db).document;
  const state = newRuntimeSession(db, document, 1);
  bindSession(db, state, document);
  const tx = new ApplicationTransactionCoordinator(port, a);
  const independent = createIndependentOperators(port, tx, () => {})(
    () => 'startup',
    () => {},
  );
  evaluateLoginScript(
    db,
    {
      ...document,
      scripts: [
        {
          id: 'w4',
          name: 'w4',
          event: 'LoginScript',
          phase: '',
          attributes: {},
          text: `
    const normal=session.createTableOperator('Select','REFERENCE');
    const replay=session.createTableOperator(normal.getSqlText());
    if(!normal.next() || !replay.next() || normal.getValueOf('VALUE')!=='snapshot' || replay.getValueOf('VALUE')!==normal.getValueOf('VALUE')) throw Error('managed carrier');
    const count=session.createTableOperator('Count','REFERENCE');
    if(count.execute()!==1 || session.createTableOperator(count.getSqlText()).execute()!==1) throw Error('managed count');
    const refused=session.createTableOperator('Update','REFERENCE');
    refused.setValueOf('VALUE','never');
    let caught=false;
    try { refused.execute(); } catch(e) { caught=true; }
    if(!caught || count.execute()!==1) throw Error('native readonly exception missing');
    session.setAttribute('passed','yes');
  `,
        },
      ],
    },
    true,
    independent,
  );
  expect(state.attributes.passed).toBe('yes');
  expect(tx.borrow('after-login').kind).toBe('owned');
});

test('W4 refuses FK cascades with no child/parent, audit, version or receipt effects', () => {
  const { a, port, db, data, count, receipts, physical } = setup();
  db.exec(
    `PRAGMA foreign_keys=ON; CREATE TABLE children (id INTEGER PRIMARY KEY, parent INTEGER REFERENCES ${physical}(ID) ON DELETE CASCADE); INSERT INTO children VALUES(1,1)`,
  );
  const snapshot = () => [
    data(),
    db.prepare('SELECT * FROM children').all(),
    count('xtea_app_history'),
    count('xtea_app_versions'),
    receipts(),
  ];
  const before = snapshot();
  const result = port.executeIndependent({
    session: a,
    origin: { kind: 'startup' },
    statementId: 'cascade',
    command: { ...op('delete', 1), statement: { notice: () => {} } },
  });
  expect(result.kind).toBe('failed');
  expect(snapshot()).toEqual(before);
});

test('W4 publication claim survives re-entry and a partial sink failure; collected reads never execute', () => {
  const { a, port, data, receipts } = setup();
  const tx = new ApplicationTransactionCoordinator(port, a);
  let calls = 0;
  let id: string;
  const replay = createIndependentOperators(port, tx, () => {
    throw Error('published twice');
  })(
    () => 'startup',
    () => {},
  );
  const first = createIndependentOperators(port, tx, () => {
    calls++;
    expect(replay.execute(id, op('delete', 1), () => {})).toBe(1);
    throw Error('sink failed after effect');
  })(
    () => 'startup',
    () => {},
  );
  id = first.issue();
  expect(() => first.execute(id, op('update', 1, 'committed'), () => {})).toThrow(
    IndependentReceiptDeliveryError,
  );
  expect(replay.execute(id, op('delete', 1), () => {})).toBe(1);
  expect(calls).toBe(1);
  const collected = replay.issue();
  expect(replay.execute(collected, { ...op('count', 1), retainResult: false }, () => {})).toBe(1);
  expect(() => replay.execute(collected, op('delete', 1), () => {})).toThrow(/refused/);
  const evicted = replay.issue();
  expect(replay.execute(evicted, op('count', 1), () => {})).toBe(1);
  for (let n = 0; n < 8; n++)
    expect(replay.execute(replay.issue(), op('count', 1), () => {})).toBe(1);
  expect(() => replay.execute(evicted, op('delete', 1), () => {})).toThrow(/refused/);
  expect(data()[0]?.VALUE).toBe('committed');
  expect(receipts()).toBe(1);
});

test('rewind, trial, savepoint rollback, delete tombstone and rebase fence old epochs', () => {
  const { a, port, borrow, db, data } = setup();
  const x = borrow();
  x.view.execute(op('update', 1, 'rewind me'));
  const parked = kind(port.wait(x, { stepId: 'offer' }), 'waiting').retained;
  const second = borrow();
  const y = kind(port.rewind(second), 'borrowed').borrow;
  kind(port.resume({ session: a, ownerId: 'root', stepId: 'offer', ...parked }), 'refused');
  kind(port.forceDiscard(a, { kind: 'fault', use: x }), 'ownership-lost');
  expect(y.epoch).not.toBe(x.epoch);
  expect(y.view.execute(op('select', 1))).toMatchObject([{ VALUE: 'one' }]);
  y.view.scope('savepoint', 'draft');
  y.view.execute(op('update', 2, 'aborted scope'));
  y.view.scope('rollback-to', 'draft');
  y.view.scope('release', 'draft');
  y.view.execute(op('delete', 1));
  const probe = kind(
    port.trial(y, (scratch) => {
      const table = q(physicalTable(scratch, a.definitionId, 'ENTRY'));
      expect(scratch.prepare('SELECT ID FROM ' + table).all()).toMatchObject([{ ID: 2 }]);
      scratch.exec('DELETE FROM ' + table);
      return 42;
    }),
    'probed',
  );
  expect(probe.result).toBe(42);
  const { receipt } = kind(
    port.commit({ ...checkpoint(a, 'root', 'delete'), use: y }),
    'committed',
  );
  expect(receipt).toMatchObject({ changedRows: 1, auditRows: 1 });
  expect(db.prepare('SELECT record_key FROM xtea_app_versions').all()).toMatchObject([
    { record_key: '["1"]' },
  ]);
  expect(() => y.view.execute(op('count'))).toThrow();
  kind(port.rebase({ use: y, receipt: { ...receipt } }), 'ownership-lost');
  const z = kind(port.rebase({ use: y, receipt }), 'borrowed').borrow;
  expect(data()).toEqual([{ ID: 2, VALUE: 'two' }]);
  expect(z.view.execute(op('count', 1))).toBe(0);
});

test('explicit end commits before closing work, while forced discard expires only its selected lifetime', () => {
  const { a, b, port, borrow, data, receipts } = setup();
  const x = borrow();
  kind(port.beginEnd({ session: a, ownerId: 'close' }), 'refused');
  x.view.execute(op('update', 1, 'settled'));
  kind(port.returnBorrow(x), 'returned');
  const other = borrow(b);
  other.view.execute(op('update', 2, 'discard'));
  const parked = kind(port.wait(other, { stepId: 'wait' }), 'waiting').retained;
  const end = kind(port.beginEnd({ session: a, ownerId: 'close' }), 'borrowed').borrow;
  kind(port.borrow({ session: a, ownerId: 'new' }), 'refused');
  kind(port.finishEnd(end), 'ownership-lost');
  const { receipt } = kind(
    port.commit({ ...checkpoint(a, 'close', 'end'), use: end, reason: 'explicit-end' }),
    'committed',
  );
  const closing = kind(port.rebase({ use: end, receipt }), 'borrowed').borrow;
  const run = (statementId: string, command: WorkspaceOperator) =>
    kind(
      port.executeIndependent({
        session: a,
        origin: { kind: 'owner', ownerId: 'close', use: closing },
        statementId,
        command,
      }),
      'executed',
    );
  expect(run('closing-read', op('select', 1)).result).toMatchObject([{ VALUE: 'settled' }]);
  run('marker', op('insert', 3, 'closed'));
  closing.view.execute(op('update', 2, 'tail'));
  kind(port.forceDiscard(b, { kind: 'lifecycle', reason: 'revocation' }), 'discarded');
  kind(port.resume({ session: b, ownerId: 'root', stepId: 'wait', ...parked }), 'refused');
  kind(port.finishEnd(closing), 'ended');
  kind(port.beginEnd({ session: a, ownerId: 'close' }), 'refused');
  expect(data()).toEqual([
    { ID: 1, VALUE: 'settled' },
    { ID: 2, VALUE: 'two' },
    { ID: 3, VALUE: 'closed' },
  ]);
  expect(receipts()).toBe(2);
});

test('receipt insert failure rolls back every merge effect and conditional fault disposal permits a fresh epoch', () => {
  const { a, port, borrow, db, data, count } = setup();
  db.exec(
    "CREATE TRIGGER fail_receipt BEFORE INSERT ON xtea_workspace_receipts BEGIN SELECT raise(ABORT,'receipt full'); END",
  );
  const x = borrow();
  x.view.execute(op('delete', 1));
  expect(port.commit({ ...checkpoint(a, 'root', 'abort'), use: x })).toMatchObject({
    kind: 'failed',
  });
  expect(count('xtea_app_history')).toBe(0);
  expect(count('xtea_app_versions')).toBe(0);
  expect(data()).toHaveLength(2);
  kind(port.forceDiscard(a, { kind: 'fault', use: x }), 'discarded');
  expect(borrow().epoch).not.toBe(x.epoch);
});

test('native host SQL reads its pending image, fences prepared statements and merges enlisted metadata once', () => {
  const { a, port, borrow, physical, data, count } = setup();
  const x = borrow();
  const db = x.view;
  const select = db.prepare('SELECT VALUE FROM ' + physical + ' WHERE ID=?');
  const update = db.prepare('UPDATE ' + physical + ' SET VALUE=? WHERE ID=?');
  expect(update.run('native', 1).changes).toBe(1);
  db.prepare('INSERT INTO xtea_app_versions VALUES (?,?,?,?)').run(
    a.definitionId,
    'ENTRY',
    '["1"]',
    'native-version',
  );
  db.prepare('INSERT INTO xtea_app_history VALUES (?,?,?,?,?,?,?)').run(
    'native-audit',
    a.definitionId,
    'form',
    'update',
    'now',
    '{}',
    '{}',
  );
  expect(select.get(1)?.VALUE).toBe('native');
  expect(() => db.exec('COMMIT')).toThrow();
  const step = { stepId: 'continue' };
  const retained = kind(port.wait(x, step), 'waiting').retained;
  expect(() => select.get(1)).toThrow(/Expired/);
  expect(data()[0]?.VALUE).toBe('one');
  const y = kind(
    port.resume({ session: a, ownerId: 'root', ...retained, ...step }),
    'borrowed',
  ).borrow;
  expect(() => update.run('stale', 1)).toThrow(/Expired/);
  const done = kind(port.commit({ ...checkpoint(a, 'root', 'native'), use: y }), 'committed');
  expect(done.receipt).toMatchObject({ auditRows: 1, changedRows: 1 });
  expect(data()[0]?.VALUE).toBe('native');
  expect(count('xtea_app_history')).toBe(1);
  const next = kind(port.rebase({ use: y, receipt: done.receipt }), 'borrowed').borrow;
  next.view.exec('DELETE FROM ' + physical);
  expect(port.commit({ ...checkpoint(a, 'root', 'unaudited'), use: next })).toMatchObject({
    kind: 'failed',
  });
  expect(data()).toHaveLength(2);
});

function generatedTriggerWrite(
  f: ReturnType<typeof setup>,
  view: SqliteWorkspaceView,
  operation: 'INSERT' | 'UPDATE' | 'DELETE',
  id: number,
  value = 'new',
) {
  const key = JSON.stringify([String(id)]);
  const target = physicalTable(f.db, f.a.definitionId, 'ENTRY');
  const sql =
    operation === 'INSERT'
      ? `INSERT INTO ${f.physical}(VALUE,ID) VALUES (?,?)`
      : operation === 'UPDATE'
        ? `UPDATE ${f.physical} SET VALUE=? WHERE ID=?`
        : `DELETE FROM ${f.physical} WHERE ID=?`;
  const count = withWorkspaceGeneratedRecord(
    view,
    { physical: target, functionId: 'form', operation, key },
    (db) => db.prepare(sql).run(...(operation === 'DELETE' ? [id] : [value, id])).changes,
  );
  view
    .prepare(
      'INSERT INTO xtea_app_versions VALUES (?,?,?,?) ON CONFLICT(document,table_id,record_key) DO UPDATE SET token=excluded.token',
    )
    .run(f.a.definitionId, 'ENTRY', key, randomUUID());
  view
    .prepare('INSERT INTO xtea_app_history VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(randomUUID(), f.a.definitionId, 'form', operation.toLowerCase(), 'now', null, null);
  return count;
}

function triggerFixture() {
  const f = setup(false, undefined, undefined, true);
  const peer = q(physicalTable(f.db, f.a.definitionId, 'PEER'));
  f.db.exec(`CREATE TABLE audit(v TEXT, n BLOB);
    CREATE TRIGGER add_peer AFTER INSERT ON ${f.physical} BEGIN INSERT INTO ${peer}(ID,VALUE) VALUES(new.ID,new.VALUE); END;
    CREATE TRIGGER peer_audit AFTER INSERT ON ${peer} BEGIN INSERT INTO audit VALUES(new.VALUE,randomblob(16)); END;
    CREATE TRIGGER edit_peer AFTER UPDATE ON ${f.physical} BEGIN UPDATE ${peer} SET VALUE=new.VALUE WHERE ID=old.ID; UPDATE audit SET v=new.VALUE WHERE v=old.VALUE; END;
    CREATE TRIGGER del_peer AFTER DELETE ON ${f.physical} BEGIN DELETE FROM ${peer} WHERE ID=old.ID; DELETE FROM audit WHERE v=old.VALUE; END;`);
  return { ...f, peer };
}

test('S12j generated INSERT, UPDATE and DELETE settle model and unmanaged trigger effects exactly once', () => {
  const f = triggerFixture();
  const schema = () =>
    f.db.prepare("SELECT name,sql FROM sqlite_schema WHERE type='trigger' ORDER BY name").all();
  const original = schema();
  const audit = (db: DatabaseSync) => db.prepare('SELECT rowid,v,hex(n) AS n FROM audit').all();
  let use = f.borrow();
  let priorTokens: unknown[] = [];
  for (const [operation, value] of [
    ['INSERT', 'inserted'],
    ['UPDATE', 'updated'],
    ['DELETE', 'unused'],
  ] as const) {
    const before = audit(f.db);
    expect(generatedTriggerWrite(f, use.view, operation, 3, value)).toBe(1);
    const pending = audit(use.view);
    expect(pending).toEqual(
      operation === 'DELETE'
        ? []
        : [{ rowid: 1, v: value, n: expect.stringMatching(/^[0-9A-F]{32}$/) }],
    );
    expect(audit(f.db)).toEqual(before);
    const { receipt } = kind(
      f.port.commit({ ...checkpoint(f.a, 'root', operation), use }),
      'committed',
    );
    expect(receipt).toMatchObject({ changedRows: 3, auditRows: 3 });
    expect(audit(f.db)).toEqual(pending); // includes exact bytes from randomblob, not a second evaluation
    expect(schema()).toEqual(original);
    const tokens = f.db
      .prepare('SELECT table_id,record_key,token FROM xtea_app_versions ORDER BY table_id')
      .all();
    expect(tokens.map(({ table_id, record_key }) => [table_id, record_key])).toEqual([
      ['@sqlite:audit', '["1"]'],
      ['ENTRY', '["3"]'],
      ['PEER', '["3"]'],
    ]);
    for (const token of tokens) expect(priorTokens).not.toContain(token.token);
    priorTokens = tokens.map(({ token }) => token);
    expect(f.db.prepare(`SELECT VALUE FROM ${f.peer} WHERE ID=3`).get()?.VALUE).toBe(
      operation === 'DELETE' ? undefined : value,
    );
    use = kind(f.port.rebase({ use, receipt }), 'borrowed').borrow;
  }
  expect(
    f.db
      .prepare(
        'SELECT operation,count(*) AS n FROM xtea_app_history GROUP BY operation ORDER BY operation',
      )
      .all(),
  ).toEqual([
    { operation: 'delete', n: 1 },
    { operation: 'insert', n: 1 },
    { operation: 'trigger-delete', n: 2 },
    { operation: 'trigger-insert', n: 2 },
    { operation: 'trigger-update', n: 2 },
    { operation: 'update', n: 1 },
  ]);
});

test.each(['business', 'rowid'] as const)(
  'S12j a concurrent edit to the trigger target blocks publication (%s)',
  (peer) => {
    const f = triggerFixture();
    f.db.prepare(`INSERT INTO ${f.physical}(ID,VALUE) VALUES (3,'seed')`).run();
    const use = f.borrow();
    expect(generatedTriggerWrite(f, use.view, 'UPDATE', 3, 'private')).toBe(1);
    if (peer === 'business') f.db.exec(`UPDATE ${f.peer} SET VALUE='concurrent' WHERE ID=3`);
    else f.db.exec('UPDATE audit SET rowid=50'); // identical columns; different touched physical key
    expect(f.port.commit({ ...checkpoint(f.a, 'root', 'conflict'), use })).toMatchObject({
      kind: 'merge-conflict',
    });
    expect(f.data().at(-1)?.VALUE).toBe('seed');
    expect(f.count('xtea_app_history')).toBe(0);
    expect(f.count('xtea_app_versions')).toBe(0);
    expect(f.receipts()).toBe(0);
  },
);

test('S12j records net-zero trigger operations and rolls trigger restoration back with a failed receipt', () => {
  const f = setup();
  f.db.exec(`CREATE TABLE keyed(id INTEGER PRIMARY KEY, v TEXT);
    CREATE TRIGGER history_one AFTER INSERT ON ${f.physical} BEGIN INSERT INTO keyed VALUES(new.ID,new.VALUE); END;
    CREATE TRIGGER undo AFTER INSERT ON keyed WHEN new.v='temporary' BEGIN DELETE FROM keyed WHERE id=new.id; END;
    CREATE TRIGGER fail_publish BEFORE INSERT ON xtea_workspace_receipts BEGIN SELECT RAISE(ABORT,'receipt refused'); END;`);
  const schema = () =>
    f.db
      .prepare("SELECT name,tbl_name,sql FROM sqlite_schema WHERE type='trigger' ORDER BY name")
      .all();
  const original = schema();
  const use = f.borrow();
  expect(generatedTriggerWrite(f, use.view, 'INSERT', 3, 'temporary')).toBe(1);
  expect(use.view.prepare('SELECT * FROM keyed').all()).toEqual([]);
  const failed = f.port.commit({ ...checkpoint(f.a, 'root', 'failed-receipt'), use });
  expect(failed).toMatchObject({
    kind: 'failed',
    cause: expect.objectContaining({ message: 'receipt refused' }),
  });
  expect(schema()).toEqual(original);
  expect(f.count('keyed')).toBe(0);
  expect(f.count('xtea_app_history')).toBe(0);
  expect(f.count('xtea_app_versions')).toBe(0);
  expect(f.data()).toHaveLength(2);
  kind(f.port.forceDiscard(f.a, { kind: 'fault', use }), 'discarded');
  f.db.exec('DROP TRIGGER fail_publish');
  const fresh = f.borrow();
  expect(generatedTriggerWrite(f, fresh.view, 'INSERT', 3, 'temporary')).toBe(1);
  expect(generatedTriggerWrite(f, fresh.view, 'INSERT', 4, 'durable')).toBe(1);
  const { receipt } = kind(
    f.port.commit({ ...checkpoint(f.a, 'root', 'keyed-effects'), use: fresh }),
    'committed',
  );
  expect(receipt).toMatchObject({ changedRows: 5, auditRows: 5 });
  expect(f.db.prepare('SELECT * FROM keyed').all()).toEqual([{ id: 4, v: 'durable' }]);
  expect(
    f.db
      .prepare(
        "SELECT record_key FROM xtea_app_versions WHERE table_id='@sqlite:keyed' ORDER BY record_key",
      )
      .all(),
  ).toEqual([{ record_key: '["3"]' }, { record_key: '["4"]' }]);
});

test('S12j statement failure, scope rollback and forced discard remove private effects and metadata', () => {
  const f = triggerFixture();
  f.db.exec(`CREATE TRIGGER bad_insert AFTER INSERT ON ${f.physical} WHEN new.VALUE='blocked'
      BEGIN INSERT INTO audit VALUES('transient',null); SELECT RAISE(FAIL,'blocked'); END;`);
  const use = f.borrow();
  expect(() => generatedTriggerWrite(f, use.view, 'INSERT', 3, 'blocked')).toThrow(/blocked/);
  expect(use.view.prepare('SELECT * FROM audit').all()).toEqual([]);
  expect(use.view.prepare(`SELECT * FROM ${f.physical} WHERE ID=3`).all()).toEqual([]);
  use.view.scope('savepoint', 'generated');
  expect(generatedTriggerWrite(f, use.view, 'INSERT', 3)).toBe(1);
  expect(use.view.prepare('SELECT * FROM audit').all()).toHaveLength(1);
  use.view.scope('rollback-to', 'generated');
  use.view.scope('release', 'generated');
  expect(use.view.prepare('SELECT * FROM audit').all()).toEqual([]);
  const { receipt } = kind(
    f.port.commit({ ...checkpoint(f.a, 'root', 'scope-cancel'), use }),
    'committed',
  );
  expect(receipt).toMatchObject({ changedRows: 0, auditRows: 0 });
  const fresh = kind(f.port.rebase({ use, receipt }), 'borrowed').borrow;
  expect(generatedTriggerWrite(f, fresh.view, 'INSERT', 3)).toBe(1);
  kind(f.port.forceDiscard(f.a, { kind: 'fault', use: fresh }), 'discarded');
  expect(f.count('audit')).toBe(0);
  expect(f.count('xtea_app_versions')).toBe(0);
  expect(f.count('xtea_app_history')).toBe(0);
  expect(f.receipts()).toBe(1);
});

test.each([
  [
    'CREATE TABLE unsafe(v TEXT GENERATED ALWAYS AS (1), k TEXT)',
    "INSERT INTO unsafe(k) VALUES('x')",
    /write to unsafe/,
  ],
  [
    'CREATE TABLE unsafe(id INTEGER PRIMARY KEY AUTOINCREMENT)',
    'INSERT INTO unsafe VALUES(NULL)',
    /write to unsafe/,
  ],
  [
    'CREATE TABLE unsafe(id INTEGER REFERENCES parent(id))',
    'INSERT INTO unsafe VALUES(NULL)',
    /write to unsafe/,
  ],
  [
    'CREATE VIEW unsafe AS SELECT 1 AS id',
    'INSERT INTO unsafe VALUES(1)',
    /modify unsafe because it is a view|write to unsafe/,
  ],
  [null, "SELECT RAISE(ROLLBACK,'no')", /Unsupported workspace trigger/],
  [null, 'DELETE FROM xtea_app_versions', /write to xtea_app_versions/],
])('S12j refuses unsupported trigger actions atomically (%s, %s)', (ddl, sql, reason) => {
  const f = setup();
  f.db.exec('CREATE TABLE parent(id INTEGER PRIMARY KEY)');
  if (ddl) f.db.exec(ddl);
  f.db.exec(`CREATE TRIGGER rejected AFTER INSERT ON ${f.physical} BEGIN ${sql}; END`);
  const use = f.borrow();
  expect(() => generatedTriggerWrite(f, use.view, 'INSERT', 3)).toThrow(reason);
  expect(use.view.isTransaction).toBe(true);
  const { receipt } = kind(
    f.port.commit({ ...checkpoint(f.a, 'root', 'refused'), use }),
    'committed',
  );
  expect(receipt).toMatchObject({ changedRows: 0, auditRows: 0 });
  expect(f.data()).toHaveLength(2);
});

test('S12m generated read authorization is lexical and does not authorize effects', async () => {
  const { view } = setup().borrow();
  let checks = 0;
  let revoked = false;
  const guard = () => {
    checks++;
    if (revoked) throw new Error('revoked');
  };
  bindTransactionGuard(view, guard);
  let afterAwait!: Promise<void>;
  withGeneratedReadAuthorization(() => {
    authorizeGeneratedConnectionRead(view);
    withGeneratedReadAuthorization(() => authorizeGeneratedConnectionRead(view));
    expect(checks).toBe(1);
    revoked = true;
    // An effect cannot use the generated read authorization, even on this stack.
    expect(() => authorizeConnection(view)).toThrow('revoked');
    afterAwait = Promise.resolve().then(() => authorizeGeneratedConnectionRead(view));
  });
  await expect(afterAwait).rejects.toThrow('revoked');
  expect(checks).toBe(3);
});

test('S12m grouped offer reads check each live row/version and become unavailable on wait', () => {
  const f = setup();
  const use = f.borrow();
  const { document, revision } = activeApplication(f.db);
  const view = use.view;
  bindSession(view, newRuntimeSession(view, document, revision), document);
  const key = { ID: '1' };
  const original = currentApplicationRevision(view, 'List', key);
  expect(original).toBeDefined();
  let retained!: ReturnType<typeof view.prepare>;
  withWorkspaceSqlTurn(view, () => {
    withApplicationRevisionReader(view, 'List', (read) => {
      expect(read(key)).toBe(original);
      expect(read({ ID: '999' })).toBeUndefined();
      view
        .prepare('INSERT INTO xtea_app_versions VALUES (?,?,?,?)')
        .run(document.id, 'ENTRY', '["1"]', 'changed');
      expect(read(key)).not.toBe(original);
      expect(read(key)).toBe(currentApplicationRevision(view, 'List', key));
    });
    const sql = `SELECT VALUE FROM ${f.physical} WHERE ID=1`;
    retained = view.prepare(sql);
    expect(retained.get()?.VALUE).toBe('one');
    expect(readOne(view, sql)?.VALUE).toBe('one'); // warm the generated statement cache
    const denyReads = (code: number, table: string | null) =>
      code === constants.SQLITE_READ && table === f.physical.slice(1, -1)
        ? constants.SQLITE_DENY
        : constants.SQLITE_OK;
    expect(() => withSqlPolicy(view, denyReads, () => retained.get())).toThrow(
      /prohibited|authorized/,
    );
    expect(() => withSqlPolicy(view, denyReads, () => readOne(view, sql))).toThrow(
      /prohibited|authorized/,
    );
    expect(retained.get()?.VALUE).toBe('one');
    expect(readOne(view, sql)?.VALUE).toBe('one');
    expect(() => view.exec('COMMIT')).toThrow(/authorized/);
  });
  kind(f.port.wait(use, { stepId: 'wait' }), 'waiting');
  expect(() => retained.get()).toThrow(/Expired/);
  expect(() => withWorkspaceSqlTurn(view, () => view.isOpen)).toThrow(/Expired/);
  expect(f.count('xtea_app_versions')).toBe(0);
  expect(f.receipts()).toBe(0);
});

test('trigger-bearing audit append can run locally but cannot publish an unsupported merge schema', () => {
  const { a, db, port, borrow, count, receipts } = setup();
  db.exec(`CREATE TRIGGER unchecked_audit BEFORE INSERT ON xtea_app_history
    BEGIN SELECT 1; END`);
  const x = borrow();
  const append = withWorkspaceHistoryAppend(x.view, () =>
    x.view
      .prepare('INSERT INTO xtea_app_history VALUES (?,?,?,?,?,?,?)')
      .run('audit', a.definitionId, 'form', 'update', 'now', '{}', '{}'),
  );
  expect(append.changes).toBe(1);
  expect(() => x.view.exec("UPDATE xtea_app_history SET operation='delete'")).toThrow(
    /not authorized/i,
  );
  expect(() => x.view.exec('DELETE FROM xtea_app_history')).toThrow(/not authorized/i);

  const result = port.commit({ ...checkpoint(a, 'root', 'audit'), use: x });
  expect(result.kind).toBe('failed');
  if (result.kind === 'failed')
    expect(String(result.cause)).toContain(
      'Unsupported workspace merge schema for xtea_app_history',
    );
  expect(count('xtea_app_history')).toBe(0);
  expect(receipts()).toBe(0);
});

test('trigger writes remain denied when a top-level history insert is admitted', () => {
  const { a, db, borrow, count, receipts } = setup();
  db.exec(`CREATE TRIGGER audit_side_effect AFTER INSERT ON xtea_app_history
    BEGIN INSERT INTO xtea_app_versions VALUES ('audit', 'ENTRY', '["1"]', 'token'); END`);
  const x = borrow();

  const insert = () =>
    x.view
      .prepare('INSERT INTO xtea_app_history VALUES (?,?,?,?,?,?,?)')
      .run('audit', a.definitionId, 'form', 'update', 'now', '{}', '{}');
  expect(insert).toThrow(/not authorized/i);
  expect(() => withWorkspaceHistoryAppend(x.view, insert)).toThrow(/not authorized/i);
  expect(count('xtea_app_history')).toBe(0);
  expect(count('xtea_app_versions')).toBe(0);
  expect(receipts()).toBe(0);
});

test('SQL constructor writes merge disjoint predicates and a post-commit rebase fault preserves its receipt', () => {
  const { a, b, db, borrow, port, data, receipts } = setup();
  const x = borrow(),
    y = borrow(b);
  const sql = (id: number, value: string) => ({
    ...op('update'),
    input: {
      ...op('update').input,
      sqlConstructor: true,
      sqlText: `UPDATE ENTRY SET VALUE='${value}' WHERE ID=${id}`,
    },
  });
  x.view.execute(sql(1, 'raw'));
  y.view.execute(sql(2, 'other'));
  kind(port.commit({ ...checkpoint(a, 'root', 'raw-a'), use: x }), 'committed');
  const { receipt } = kind(port.commit({ ...checkpoint(b, 'root', 'raw-b'), use: y }), 'committed');
  db.exec('UPDATE xtea_application SET active=NULL');
  expect(port.rebase({ use: y, receipt })).toMatchObject({ kind: 'failed' });
  kind(port.forceDiscard(b, { kind: 'fault', use: y }), 'discarded');
  expect(receipts()).toBe(2);
  expect(data()).toEqual([
    { ID: 1, VALUE: 'raw' },
    { ID: 2, VALUE: 'other' },
  ]);
});

test('managed sub-DB reads use the immutable binding and sub-DB writes have no receipt', () => {
  const { a, port, borrow, receipts } = setup(true);
  const read = op('select', 1);
  read.input.table = 'REFERENCE';
  const x = borrow();
  expect(x.view.execute(read)).toMatchObject([{ VALUE: 'snapshot' }]);
  const independent = (command: WorkspaceOperator, statementId: string) =>
    port.executeIndependent({
      session: a,
      origin: { kind: 'owner', ownerId: 'root', use: x },
      command,
      statementId,
    });
  expect(kind(independent(read, 'read'), 'executed').result).toMatchObject([{ VALUE: 'snapshot' }]);
  const write = op('update', 1, 'bad');
  write.input.table = 'REFERENCE';
  expect(independent(write, 'write')).toMatchObject({ kind: 'failed' });
  expect(receipts()).toBe(0);
});

test('implicit SQLite rollback cannot acknowledge earlier pending writes', () => {
  const { a, port, borrow, physical, data, receipts } = setup();
  const wait = kind(port.wait(borrow(a, 'parked'), { stepId: 'step' }), 'waiting').retained;
  const x = borrow();
  x.view.execute(op('update', 1, 'pending'));
  expect(() =>
    x.view.exec('INSERT OR ROLLBACK INTO ' + physical + " (ID,VALUE) VALUES (2,'collision')"),
  ).toThrow();
  expect(port.commit({ ...checkpoint(a, 'root', 'lost-tx'), use: x })).toMatchObject({
    kind: 'failed',
  });
  expect(data()[0]?.VALUE).toBe('one');
  expect(receipts()).toBe(0);
  kind(port.returnBorrow(x), 'returned');
  const resume = { session: a, ownerId: 'parked', stepId: 'step', ...wait };
  expect(port.resume(resume)).toMatchObject({ kind: 'failed' });
  expect(port.resume(resume)).toMatchObject({ kind: 'refused', reason: 'stale' });
  expect(borrow().epoch).not.toBe(x.epoch);
});

test('abrupt process exit loses pending work but preserves committed receipts and independent redelivery', () => {
  const { a, path, projectId, port, data, receipts, count } = setup();
  port.close();
  const moduleUrl = new URL('./sqlite-session-workspace.ts', import.meta.url).href;
  const source = `
    import { SqliteSessionWorkspacePort } from ${JSON.stringify(moduleUrl)};
    const p = new SqliteSessionWorkspacePort(${JSON.stringify(path)},${JSON.stringify(projectId)});
    const a=${JSON.stringify(a)};
    p.register(a,true);
    const use=p.borrow({session:a,ownerId:'root'}).borrow;
    use.view.execute(${JSON.stringify(op('update', 1, 'durable'))});
    const committed=p.commit({... ${JSON.stringify(checkpoint(a, 'root', 'saved'))},use});
    if(committed.kind!=='committed') throw new Error(JSON.stringify(committed));
    const next=p.rebase({use,receipt:committed.receipt}).borrow;
    const s=p.executeIndependent({session:a,origin:{kind:'owner',ownerId:'root',use:next},statementId:'s',command:${JSON.stringify(op('insert', 3, 'independent'))}});
    if(s.kind!=='executed') throw new Error(JSON.stringify(s));
    next.view.execute(${JSON.stringify(op('update', 2, 'crash'))});
    process.exit(73);`;
  const child = spawnSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e', source],
    { encoding: 'utf8' },
  );
  expect(child.status, child.stderr).toBe(73);
  expect(data()).toEqual([
    { ID: 1, VALUE: 'durable' },
    { ID: 2, VALUE: 'two' },
    { ID: 3, VALUE: 'independent' },
  ]);
  const restarted = new SqliteSessionWorkspacePort(path, projectId);
  cleanup.push(() => restarted.close());
  expect(restarted.borrow({ session: a, ownerId: 'root' })).toMatchObject({
    kind: 'refused',
    reason: 'missing',
  });
  restarted.register(a, true);
  const fresh = kind(restarted.borrow({ session: a, ownerId: 'new' }), 'borrowed').borrow;
  expect(fresh.view.execute(op('select', 2))).toMatchObject([{ VALUE: 'two' }]);
  kind(restarted.returnBorrow(fresh), 'returned');
  expect(
    kind(
      restarted.executeIndependent({
        session: a,
        origin: { kind: 'startup' },
        statementId: 's',
        command: op('delete', 1),
      }),
      'executed',
    ).receipt?.changedRows,
  ).toBe(1);
  expect(receipts()).toBe(2);
  expect(count('xtea_app_history')).toBe(2);
});
