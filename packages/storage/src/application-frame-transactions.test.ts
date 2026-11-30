import { expect, test, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { newAsyncContext, type QuickJSContext, type QuickJSHandle } from 'quickjs-emscripten';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newField,
  newFunction,
  type AggregateDialog,
  type AggregateWrite,
  type BatchDialog,
  type ExecutionReply,
  type ExecutionState,
  type ModelScript,
} from '@xtea/model';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { batchFixture } from '../../../tests/fixtures/batch-list';
import { workspaceRootFixture } from '../../../tests/fixtures/workspace-root';
import { systemVariantsFixture } from '../../../tests/fixtures/system-variants';
import { numberingFixture } from '../../../tests/fixtures/numbering';
import { testApplicationWorkspacePort } from '../../../tests/fixtures/application-workspace-test-port';
import {
  borrowedAuditDelta,
  borrowedAuditEntry,
  borrowedIds,
  borrowedRead,
  borrowedVersionTokens,
  borrowedXf000Fixture,
  borrowedXf000Routes,
  deleteBorrowed,
  insertBorrowed,
  updateBorrowed,
} from '../../../tests/fixtures/owner-close-xf000';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import {
  ApplicationTransactionCoordinator,
  type CheckpointPreparation,
} from './application-transaction-coordinator';
import {
  AggregateFrame,
  currentApplicationRevision,
  loadAggregateAsync,
  planApplicationAggregateTrial,
  type PreparedWrite,
} from './application-runtime';
import { bindSession, newRuntimeSession } from './application-session';
import { RuleExecution } from './application-rule-execution';
import {
  BorrowedXf000Execution,
  createXf000VmOwner,
  ScriptExecution,
} from './application-execution';
import { RegisteredOfferProjection } from './application-offer-projection';
import { OwnerClose } from './application-owner-close';
import { bindTransactionGuard } from './connection-authorization';
import { FieldValidationError, isTerminalHostError, StorageError } from './errors';
import {
  bindOperatorStatementTurn,
  bindRuntimeOperatorStatements,
  classifyTableOperatorConstruction,
  executeTableOperator,
  privateOperatorStatementPolicy,
  type OperatorStatementEffect,
} from './application-table-operator';
import { StatementDiagnosticStore } from './application-statement-diagnostics';

const script = (text: string, event = 'execute', phase = ''): ModelScript => ({
  id: randomUUID(),
  name: '',
  event,
  phase,
  attributes: {},
  text,
});

test.each([false, true])(
  'W1a XF000, XF110 99 and passive XF200 return the real Session borrow, imported=%s',
  async (imported) => {
    const f = workspaceRootFixture(imported);
    const dir = mkdtempSync(join(tmpdir(), 'xtea-real-frame-'));
    const store = new ProjectStore(dir);
    store.enableSessionWorkspaceRoots();
    const id = store.create({ name: 'Workspace frame' }).id;
    try {
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.document.id);
      store.writeApplicationRecord(id, f.edit, 'create', {
        definitionRevision: 1,
        values: { ...f.key, TITLE: 'seed' },
      });
      const start = (fn: string, parameters = {}) =>
        store.startExecution(
          id,
          fn,
          { requestId: randomUUID(), definitionRevision: 1, parameters },
          'one',
        );
      expect(await start(f.writer)).toMatchObject({ status: 'completed', commits: 0 });
      expect(await start(f.list.id)).toMatchObject({
        status: 'completed',
        commits: 0,
        result: { RETURN_CODE: '99' },
      });
      const record = await start(f.edit, { ...f.key, INSTANCE_MODE: 'INQ' });
      expect(record, record.error).toMatchObject({
        status: 'waiting',
        pending: { dialog: { kind: 'record' } },
      });
      expect(
        await store.replyExecution(
          id,
          record.id,
          { stepId: record.pending!.stepId, cancel: true, values: {} },
          'one',
        ),
      ).toMatchObject({ status: 'completed', commits: 0 });
      const second = await start(f.edit, { ...f.key, INSTANCE_MODE: 'INQ' });
      expect(second.status).toBe('waiting');
      expect(await store.cancelExecution(id, second.id, 'one')).toMatchObject({
        status: 'cancelled',
        commits: 0,
      });
      expect(await start(f.read)).toMatchObject({ status: 'completed', result: { TITLE: 'A' } });
      expect(await start(f.read, { MODE: 'commit' })).toMatchObject({
        status: 'completed',
        commits: 1,
        result: { TITLE: 'A' },
      });
      expect(
        store.applicationRecord(id, f.edit, f.key, 'two').values[f.header.table + '.TITLE'],
      ).toBe('A');
    } finally {
      await store.closeExecutions();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test('root cancellation discards a mirrored business delta but keeps variant and committed receipt', async () => {
  const f = workspaceRootFixture(false);
  const variants = systemVariantsFixture('WorkspaceRoot');
  f.document.tables.push(variants.table);
  f.document.functions.push(...variants.document.functions);
  f.document.attributes.VariantsTable = variants.table.id;
  const update = (code: string, title: string) => `
    var op=instance.createTableOperator('Update','${f.header.table}');
    op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','${code}');
    op.setValueOf('TITLE','${title}');if(op.execute()!==1)throw Error('expected one update');`;
  f.document.functions.find(({ id }) => id === f.writer)!.scripts[0]!.text =
    update('A', 'durable') + 'instance.commit();';
  const ownerTable = f.document.tables.find(({ id }) => id === f.header.table)!;
  const cancellation = newFunction('WorkspaceRoot_CANCEL_VARIANT', ownerTable, 'XF000');
  cancellation.scripts = [
    script(
      update('A', 'cancelled') +
        `session.setSystemVariant('CANCEL_VARIANT','kept');var d=session.getOptionDialog();d.addOption('cancel');d.request('Parent wait');`,
    ),
  ];
  const later = newFunction('WorkspaceRoot_LATER_COMMIT', ownerTable, 'XF000');
  later.scripts = [script(update('B', 'later') + 'instance.commit();')];
  f.document.functions.push(cancellation, later);

  const dir = mkdtempSync(join(tmpdir(), 'xtea-root-variant-cancel-'));
  const store = new ProjectStore(dir);
  store.enableSessionWorkspaceRoots();
  const project = store.create({ name: 'Root variant cancellation' }).id;
  try {
    store.saveApplication(project, 0, f.definition);
    store.applyApplication(project, 1, f.document.id);
    for (const [code, title] of [
      ['A', 'seed'],
      ['B', 'other'],
    ] as const)
      store.writeApplicationRecord(project, f.edit, 'create', {
        definitionRevision: 1,
        values: { ...f.key, CODE: code, TITLE: title },
      });
    const start = (functionId: string) =>
      store.startExecution(
        project,
        functionId,
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        'one',
      );
    const title = (code: string) =>
      store.applicationRecord(project, f.edit, { TENANT: '2026', CODE: code }, 'one').values[
        f.header.table + '.TITLE'
      ];

    expect(await start(f.writer)).toMatchObject({ status: 'completed', commits: 1 });
    expect(title('A')).toBe('durable');
    using observer = new DatabaseSync(join(dir, project, 'data.sqlite3'), { readOnly: true });
    const receiptIds = () =>
      observer
        .prepare('SELECT id FROM xtea_workspace_receipts ORDER BY rowid')
        .all()
        .map((row) => row.id);
    const priorReceiptId = receiptIds().at(-1);
    expect(priorReceiptId).toBeDefined();

    const waiting = await start(cancellation.id);
    expect(waiting, waiting.error).toMatchObject({
      status: 'waiting',
      pending: { dialog: { kind: 'option' } },
    });
    expect(await store.cancelExecution(project, waiting.id, 'one')).toMatchObject({
      status: 'cancelled',
    });
    expect(title('A')).toBe('durable');
    expect(receiptIds()).toContain(priorReceiptId);
    const variant = store.applicationRecord(
      project,
      variants.document.functions[0]!.id,
      { IDVARIANT: 'CANCEL_VARIANT' },
      'one',
    );
    expect(variant.values[variants.table.id + '.TXVALUE']).toBe('kept');

    const laterCommit = await start(later.id);
    expect(laterCommit, laterCommit.error).toMatchObject({ status: 'completed' });
    expect(title('A')).toBe('durable');
    expect(title('B')).toBe('later');
    expect(receiptIds()).toContain(priorReceiptId);
  } finally {
    await store.closeExecutions();
    rmSync(dir, { recursive: true, force: true });
  }
});

test.each(['none', 'return', 'list'] as const)(
  'W1a receipt before child wait and drain: %s',
  async (fault) => {
    const f = workspaceRootFixture(false, ({ root, header }) => {
      root.scripts[0]!.text += `instance.commit(); instance.parmMap.put('TENANT',2026); instance.parmMap.put('CODE','A'); instance.callFunction('${header.id}');`;
    });
    const dir = mkdtempSync(join(tmpdir(), 'xtea-workspace-drain-'));
    const store = new ProjectStore(dir);
    store.enableSessionWorkspaceRoots();
    let drained = false;
    try {
      const project = store.create({ name: 'Receipt while waiting' }).id;
      store.saveApplication(project, 0, f.definition);
      store.applyApplication(project, 1, f.document.id);
      store.writeApplicationRecord(project, f.edit, 'create', {
        definitionRevision: 1,
        values: { ...f.key, TITLE: 'seed' },
      });
      const list = f.document.functions.find((fn) => fn.id === 'WorkspaceRoot_LIST')!;
      const query = { refresh: randomUUID() };
      const cached = store.applicationList(project, list.id, query, 'peer');
      expect(cached.records[0]!.values[f.header.table + '.TITLE']).toBe('seed');
      const entries = (
        store as unknown as { listingCache: Map<string, { reader: { close(): void } }> }
      ).listingCache;
      const reader = [...entries.values()][0]!.reader;
      const close = reader.close.bind(reader);
      const disposal = vi.spyOn(reader, 'close');
      if (fault === 'list')
        disposal.mockImplementationOnce(() => {
          close();
          throw new Error('fixture list disposal');
        });
      const start = (fn: string) =>
        store.startExecution(
          project,
          fn,
          { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
          'first',
        );
      const state = await start(f.writer);
      expect(state, state.error).toMatchObject({
        status: fault === 'list' ? 'failed' : 'waiting',
        commits: 1,
      });
      expect(disposal).toHaveBeenCalledTimes(1);
      const visible = store.applicationList(project, list.id, query, 'peer');
      expect(visible.records[0]!.values[f.header.table + '.TITLE']).toBe('A');
      using observer = new DatabaseSync(join(dir, project, 'data.sqlite3'), { readOnly: true });
      const receipts = () => observer.prepare('SELECT id FROM xtea_workspace_receipts').all();
      const [receipt] = receipts();
      expect(receipt).toBeDefined();
      if (fault !== 'list') {
        if (fault === 'return') {
          const port = store.sessionWorkspaces.lookup(
            store.activeApplication(project, 'first').session.id,
          )!.port;
          vi.spyOn(port, 'returnBorrow').mockReturnValueOnce({
            kind: 'failed',
            cause: new Error('fixture borrow return'),
          });
        }
        const end = await store.cancelExecution(project, state.id, 'first');
        expect(end).toMatchObject({ commits: 1 });
      }
      expect(receipts()).toEqual([receipt]);
      expect(disposal).toHaveBeenCalledTimes(1);
      drained = true;
      if (fault === 'none') await store.closeExecutions();
      else
        await expect(store.closeExecutions()).rejects.toThrow('Runtime connection disposal failed');
    } finally {
      if (!drained) await store.closeExecutions();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

function aggregateSetup(
  prefix: string,
  configure: (f: ReturnType<typeof headerDetailFixture>) => void,
  rootText = '',
  workspaceRoots = false,
) {
  const definition = headerDetailFixture(prefix);
  const document = definition.documents[0]!;
  const fn = document.functions.find((item) => item.type === 'XF310')!;
  const root = newFunction(prefix + '_Root', document.tables[0]!, 'XF000');
  root.table = '';
  root.scripts = [script(rootText || `instance.callFunction('${fn.id}');`)];
  document.functions.push(root);
  configure(definition);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-frame-tx-')));
  if (workspaceRoots) store.enableSessionWorkspaceRoots();
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'before' },
  });
  store.writeApplicationRecord(id, prefix + '_TASK_EDIT', 'create', {
    definitionRevision: 1,
    values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before' },
  });
  const start = (functionId = root.id, client = 'owner') =>
    store.startExecution(
      id,
      functionId,
      { requestId: randomUUID(), definitionRevision: 1, parameters: { TENANT: '2026', CODE: 'A' } },
      client,
    );
  const reply = (state: ExecutionState, input: Partial<ExecutionReply>, client = 'owner') =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      client,
    );
  const raw = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        tables: document.tables.map((table) =>
          db
            .prepare(
              'SELECT * FROM ' + quote(physicalTable(db, document.id, table.id)) + ' ORDER BY 1,2',
            )
            .all(),
        ),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      db.close();
    }
  };
  const session = (client = 'owner') => store.activeApplication(id, client).session.attributes;
  const dialog = (state: ExecutionState) => {
    expect(state.status, state.error).toBe('waiting');
    expect(state.pending!.dialog.kind).toBe('aggregate');
    return state.pending!.dialog as AggregateDialog;
  };
  const input = (state: ExecutionState, title = 'after'): AggregateWrite => {
    const snapshot = dialog(state).snapshot;
    return {
      definitionRevision: snapshot.definitionRevision,
      revision: snapshot.revision,
      key: snapshot.header.key,
      header: { TITLE: title },
      rows: snapshot.rows.map((row) => ({
        operation: 'update',
        key: row.key,
        revision: row.revision,
        values: {},
      })),
    };
  };
  return { store, id, document, fn, root, start, reply, raw, session, dialog, input };
}
const recordId = 'BORROWED_Edit';
const recordSource = (field: string) => `${borrowedIds.table}.${field}`;
const imageOfGeneratedWrite = (
  operation: 'update' | 'delete',
  seed: ReturnType<ReturnType<typeof borrowedXf000Fixture>['pending']>,
  image: typeof seed,
  title: string,
) => {
  const old = borrowedVersionTokens(seed);
  const tokens = borrowedVersionTokens(image);
  expect(tokens['["1"]']).toMatch(/^[0-9a-f-]{36}$/);
  expect(tokens['["1"]']).not.toBe(old['["1"]']);
  expect(tokens['["2"]']).toBe(old['["2"]']);
  const row = (NOTE: string, UPDCOUNTER: string, token: unknown) => {
    const values = { ID: '1', COUNT: '1', NOTE };
    return {
      key: { ID: '1' },
      values,
      revision: createHash('sha256')
        .update(JSON.stringify([Object.entries({ ...values, UPDCOUNTER }), token]))
        .digest('hex'),
    };
  };
  expect(
    borrowedAuditDelta(seed, image).filter(
      ({ operation }) => !String(operation).startsWith('operator-'),
    ),
  ).toEqual([
    {
      function_id: recordId,
      operation,
      before: row('seed 1', '0', old['["1"]']),
      after: operation === 'delete' ? null : row(title, '1', tokens['["1"]']),
    },
  ]);
};
const recordPhase = (event: string, phase: string, body = ''): ModelScript => ({
  ...script(
    `if (instance.parmMap.get('RUN')) {
    session.setAttribute('phases', (session.getAttribute('phases') || '') + '${event}:${phase};');
    ${body}
  }`,
    event,
    phase,
  ),
  name: `${event}${phase}`,
});

for (const definition of borrowedXf000Routes) {
  test(`5a ${definition}: automatic UPDATE parks only its checkpoint; replay and retry do not revisit AU`, async () => {
    const f = borrowedXf000Fixture(
      definition,
      `
      ${insertBorrowed(4, 'caller pending')}
      instance.callFunction('${recordId}');
      instance.returnMap.put('OUTER', instance.returnMap.get('RETURN_CODE'));
      instance.returnMap.put('ALIAS_MATCH', instance.returnMap.get('FIRST') === instance.returnMap.get('SECOND'));
    `,
      '',
      '',
      'XF000',
      undefined,
      [
        recordPhase('BR', ''),
        recordPhase('AR', 'AR()'),
        recordPhase('BU', 'AR()'),
        recordPhase(
          'AU',
          '',
          `
        ${insertBorrowed(3, 'AU pending')}
        instance.returnMap.put('AU',instance.returnMap.get('RETURN_CODE'));
        var alias = { marker: 'shared' };
        instance.returnMap.put('FIRST', alias);
        instance.returnMap.put('SECOND', alias);
      `,
        ),
      ],
    );
    let retry = false;
    const offers: string[] = [];
    const run = new BorrowedXf000Execution(
      {
        document: f.document,
        coordinator: f.tx,
        classifyOperator: classifyTableOperatorConstruction,
        record: async ({ stepId, dialog }) => {
          offers.push(dialog.kind);
          if (dialog.kind !== 'record') throw Error('Unexpected post-action offer');
          expect(dialog.mode).toBe('EDIT');
          expect(dialog.values).toMatchObject({ [`${borrowedIds.table}.NOTE`]: 'seed 1' });
          return {
            stepId,
            cancel: false,
            action: 'save',
            values: { [`${borrowedIds.table}.NOTE`]: 'updated' },
          };
        },
        authorize: (phase, id) => {
          if (phase === 'retry' && (!retry || id !== recordId)) throw Error('retry denied');
        },
      },
      borrowedIds.root,
      { ID: '1', INSTANCE_MODE: 'EDIT', RUN: 'yes' },
    );
    try {
      f.workspace.conflicts.remaining = 1;
      const blocked = await run.start();
      if (blocked.kind === 'failed') throw blocked.error;
      expect(blocked).toMatchObject({
        kind: 'merge-conflict',
        message: expect.stringContaining('Not committed; pending work retained'),
        receipts: [],
        diagnostics: [],
      });
      if (blocked.kind !== 'merge-conflict') throw Error(JSON.stringify(blocked));
      expect(blocked).not.toHaveProperty('result');
      expect(offers).toEqual(['record']);
      expect(f.session.attributes.phases).toBe('BR:;AR:AR();BU:AR();BU:AR();AU:;');
      expect(f.workspace.commits).toHaveLength(1);
      expect(f.workspace.calls).not.toContain('rewind');
      const pending = f.pending();
      expect(pending.rows).toEqual([
        { ID: 1, NOTE: 'updated' },
        { ID: 2, NOTE: 'seed 2' },
        { ID: 3, NOTE: 'AU pending' },
        { ID: 4, NOTE: 'caller pending' },
      ]);
      expect(pending.audit).toHaveLength(f.seed.audit.length + 3);
      imageOfGeneratedWrite('update', f.seed, pending, 'updated');
      expect(f.committed()).toEqual(f.seed);
      expect(await run.start()).toBe(blocked);
      expect(() => run.retryCheckpoint('denied', blocked.conflict)).toThrow('retry denied');
      expect(f.pending()).toEqual(pending);
      retry = true;
      const done = await run.retryCheckpoint('authorized', blocked.conflict);
      expect(done).toMatchObject({
        kind: 'returned',
        result: { returnMap: { RETURN_CODE: '20', AU: '21', OUTER: '20', ALIAS_MATCH: true } },
        receipts: [{ checkpointId: blocked.conflict.checkpoint.checkpointId, auditRows: 3 }],
      });
      const turns = [...f.workspace.turns];
      const calls = [...f.workspace.calls];
      const committed = f.committed();
      expect(await run.retryCheckpoint('authorized', blocked.conflict)).toBe(done);
      expect(await run.start()).toBe(blocked);
      expect(f.workspace.turns).toEqual(turns);
      expect(f.workspace.calls).toEqual(calls);
      expect(f.pending()).toEqual(committed);
      expect(f.committed()).toEqual(committed);
      expect(f.session.attributes.phases).toBe('BR:;AR:AR();BU:AR();BU:AR();AU:;');
      expect(f.committed()).toEqual(pending);
      expect(f.workspace.commits).toHaveLength(2);
      expect(f.workspace.calls).not.toContain('rewind');
      expect(offers).toEqual(['record']);
    } finally {
      await f.close();
    }
  });

  test(`5a ${definition}: reply action and candidate admission precede draft adoption`, async () => {
    const f = borrowedXf000Fixture(definition, '', '', '', 'XF000', undefined, [], { list: true });
    const choices: string[] = [];
    let referenceReplies = 0;
    const run = new BorrowedXf000Execution(
      {
        document: f.document,
        coordinator: f.tx,
        classifyOperator: classifyTableOperatorConstruction,
        authorize: () => {},
        record: async ({ stepId, dialog, reference }) => {
          if (dialog.kind === 'selection') {
            if (!reference) throw Error('Reference selection was not admitted');
            const candidate = reference
              .page({ search: '', offset: 0, direction: 'asc' })
              .records.find(({ values }) => values.NOTE === 'seed 2');
            if (!candidate) throw Error('Reference candidate was not offered');
            return {
              stepId,
              cancel: false,
              selection: {
                key: candidate.key,
                revision: ++referenceReplies === 1 ? 'stale' : candidate.revision,
              },
              values: {},
            };
          }
          if (dialog.kind !== 'record') throw Error('Unadmitted selection was presented');
          const mode = dialog.mode;
          choices.push(mode);
          const note = recordSource('NOTE');
          const count = recordSource('COUNT');
          if (choices.length === 1) return { stepId, cancel: false, action: 'edit', values: {} };
          if (choices.length === 2)
            return {
              stepId,
              cancel: false,
              action: 'reference',
              source: recordSource('ID'),
              values: { [note]: 'forged' },
            };
          if (choices.length === 3) {
            expect(dialog.values[note]).toBe('seed 1');
            expect(dialog.message).toContain('この項目から候補を選択できません');
            return {
              stepId,
              cancel: false,
              action: 'reference',
              source: count,
              values: { [note]: 'forged' },
            };
          }
          expect(dialog.values[note]).toBe('forged');
          if (choices.length === 4) {
            expect(dialog.message).toContain('参照候補を再検索して選び直してください');
            return {
              stepId,
              cancel: false,
              action: 'reference',
              source: count,
              values: { [note]: 'forged' },
            };
          }
          expect(dialog.values).toMatchObject({ [count]: '2', 'lookup.NOTE': 'seed 2' });
          if (choices.length === 5)
            return {
              stepId,
              cancel: false,
              action: 'recordList',
              source: 'lookup.NOTE',
              choice: 999,
              values: { [note]: 'must not change' },
            };
          const index = dialog.recordLists!['lookup.NOTE']!.findIndex(
            ({ label }) => label === 'seed 2',
          );
          expect(index).toBeGreaterThan(0);
          if (choices.length === 6) {
            expect(dialog.message).toContain('提示したリスト候補');
            return {
              stepId,
              cancel: false,
              action: 'recordList',
              source: 'lookup.NOTE',
              choice: index,
              values: { [count]: '1' },
            };
          }
          expect(dialog.values).toMatchObject({
            [count]: '2',
            [note]: 'forged',
            'lookup.NOTE': 'seed 2',
          });
          return { stepId, cancel: true, values: {} };
        },
      },
      recordId,
      { ID: '1' },
    );
    try {
      const outcome = await run.start();
      expect(outcome).toMatchObject({
        kind: 'returned',
        result: { returnMap: { RETURN_CODE: '21' } },
        receipts: [],
      });
      expect(choices).toEqual(['DISPLAY', 'EDIT', 'EDIT', 'EDIT', 'EDIT', 'EDIT', 'EDIT']);
      expect(f.pending()).toEqual(f.seed);
    } finally {
      await f.close();
    }
  });

  test(`5a ${definition}: invalid SAVE with editable fields does not adopt input`, async () => {
    const f = borrowedXf000Fixture(definition, '', '', '', 'XF000', undefined, [], {
      saveDisabled: true,
    });
    let offers = 0;
    const run = new BorrowedXf000Execution(
      {
        document: f.document,
        coordinator: f.tx,
        classifyOperator: classifyTableOperatorConstruction,
        authorize: () => {},
        record: async ({ stepId, dialog }) => {
          if (dialog.kind !== 'record') throw Error('Unexpected option');
          expect(dialog.controls[recordSource('NOTE')]?.editable).toBe(true);
          expect(dialog.actions).not.toContain('save');
          expect(dialog.values[recordSource('NOTE')]).toBe('seed 1');
          if (++offers === 1)
            return {
              stepId,
              cancel: false,
              action: 'save',
              values: { [recordSource('NOTE')]: 'must not change' },
            };
          expect(dialog.message).toContain('実行できない操作');
          return { stepId, cancel: true, values: {} };
        },
      },
      recordId,
      { ID: '1', INSTANCE_MODE: 'EDIT', DISABLED_BUTTON_LIST: '1' },
    );
    try {
      expect(await run.start()).toMatchObject({ kind: 'returned', receipts: [] });
      expect(offers).toBe(2);
      expect(f.pending()).toEqual(f.seed);
    } finally {
      await f.close();
    }
  });

  test(`5a ${definition}: stale confirmation never resumes the owner or consumes the action`, async () => {
    const f = borrowedXf000Fixture(
      definition,
      insertBorrowed(4, 'caller pending'),
      '',
      '',
      'XF000',
      undefined,
      [recordPhase('BD', 'AR()', insertBorrowed(3, 'BD pending')), recordPhase('AD', '')],
    );
    let oldStep: string | undefined;
    let staleOffer:
      | { id: string; pending: ReturnType<typeof f.pending>; calls: string[] }
      | undefined;
    const run = new BorrowedXf000Execution(
      {
        document: f.document,
        coordinator: f.tx,
        classifyOperator: classifyTableOperatorConstruction,
        authorize: () => {},
        record: async ({ stepId, dialog, refusal }) => {
          if (dialog.kind === 'record') {
            oldStep = stepId;
            return { stepId, cancel: false, action: 'delete', values: {} };
          }
          expect(dialog.kind).toBe('option');
          if (!staleOffer) {
            staleOffer = { id: stepId, pending: f.pending(), calls: [...f.workspace.calls] };
            return {
              stepId: oldStep!,
              get cancel(): boolean {
                throw Error('stale cancel read');
              },
              get values(): never {
                throw Error('stale values read');
              },
              choice: 1,
            };
          }
          expect(refusal).toContain('古く');
          expect(stepId).toBe(staleOffer.id);
          expect(f.pending()).toEqual(staleOffer.pending);
          expect(f.workspace.calls).toEqual(staleOffer.calls);
          expect(f.committed()).toEqual(f.seed);
          expect(f.session.attributes.phases).toBe('BD:AR();');
          return { stepId, cancel: false, choice: 0, values: {} };
        },
      },
      recordId,
      { ID: '1', RUN: 'yes' },
    );
    try {
      await f.run().start();
      const done = await run.start();
      expect(done).toMatchObject({
        kind: 'returned',
        result: { returnMap: { RETURN_CODE: '30' } },
        receipts: [{ auditRows: 3 }],
      });
      expect(f.session.attributes.phases).toBe('BD:AR();AD:;');
      expect(f.committed()).toEqual(f.pending());
      imageOfGeneratedWrite('delete', f.seed, f.committed(), '');
      const settled = f.committed();
      const calls = [...f.workspace.calls];
      expect(await run.start()).toBe(done);
      expect(f.workspace.calls).toEqual(calls);
      expect(f.pending()).toEqual(settled);
      expect(f.committed()).toEqual(settled);
    } finally {
      await f.close();
    }
  });

  test(`5a ${definition}: strict XF200 transfer refuses a non-data Map member atomically`, async () => {
    const f = borrowedXf000Fixture(
      definition,
      `${insertBorrowed(6, 'prefix')} instance.commit(); ${insertBorrowed(4, 'caller pending')}`,
      '',
      '',
      'XF000',
      undefined,
      [
        recordPhase(
          'AU',
          '',
          `${insertBorrowed(3, 'AU pending')} instance.returnMap.put('ILLEGAL', { get value() { throw Error('accessor must not run'); } });`,
        ),
      ],
    );
    let offers = 0;
    const run = new BorrowedXf000Execution(
      {
        document: f.document,
        coordinator: f.tx,
        classifyOperator: classifyTableOperatorConstruction,
        authorize: () => {},
        record: async ({ stepId }) => {
          offers++;
          return {
            stepId,
            cancel: false,
            action: 'save',
            values: { [recordSource('NOTE')]: 'updated' },
          };
        },
      },
      recordId,
      { ID: '1', INSTANCE_MODE: 'EDIT', RUN: 'yes' },
    );
    try {
      const prefix = await f.run().start();
      expect(prefix.receipts).toHaveLength(1);
      const durable = f.committed();
      expect(f.pending()).not.toEqual(durable);
      const result = await run.start();
      expect(result).toMatchObject({
        kind: 'failed',
        error: { message: expect.stringMatching(/Call wire: property value .*enumerable data/) },
        receipts: [],
      });
      expect(f.session.attributes.phases).toBe('AU:;');
      expect(f.workspace.commits).toHaveLength(1);
      expect(f.workspace.calls).toContain('discard');
      expect(f.workspace.calls).not.toContain('rewind');
      expect(f.pending()).toEqual(durable);
      expect(f.committed()).toEqual(durable);
      expect(offers).toBe(1);
      expect(await run.start()).toBe(result);
      expect(offers).toBe(1);
    } finally {
      await f.close();
    }
  });

  test.each([false, true])(`5a ${definition}: ContinueAdd with closing=%s`, async (closing) => {
    const f = borrowedXf000Fixture(
      definition,
      '',
      '',
      '',
      'XF000',
      undefined,
      [
        recordPhase(
          'AC',
          '',
          `session.setAttribute('LIVE_CODE', instance.returnMap.get('RETURN_CODE')); ${closing ? 'instance.setErrorAndCloseFunction();' : ''}`,
        ),
      ],
      { continueAdd: true },
    );
    const offers: string[] = [];
    const run = new BorrowedXf000Execution(
      {
        document: f.document,
        coordinator: f.tx,
        classifyOperator: classifyTableOperatorConstruction,
        authorize: () => {},
        record: async ({ stepId, dialog }) => {
          offers.push(dialog.kind);
          if (dialog.kind === 'option') {
            expect(dialog.title).toBe('続けて登録');
            expect(f.workspace.receipts).toHaveLength(offers.length === 2 ? 1 : 2);
            return { stepId, cancel: false, choice: offers.length === 2 ? 1 : 0, values: {} };
          }
          if (dialog.kind !== 'record') throw Error('Unexpected offer');
          const id = offers.length === 1 ? '7' : '8';
          if (id === '8') {
            expect(dialog.values[recordSource('ID')]).toBe('7');
            expect(dialog.message).toContain('次の内容');
          }
          return {
            stepId,
            cancel: false,
            action: 'save',
            values: { [recordSource('ID')]: id, [recordSource('COUNT')]: id },
          };
        },
      },
      recordId,
      { RUN: 'yes' },
    );
    try {
      const result = await run.start();
      if (result.kind === 'failed') throw result.error;
      expect(result).toMatchObject({
        kind: 'returned',
        result: { returnMap: { RETURN_CODE: closing ? '99' : '10' } },
      });
      expect(offers).toEqual(closing ? ['record'] : ['record', 'option', 'record', 'option']);
      expect(f.session.attributes.LIVE_CODE).toBe('11');
      expect(result.receipts).toHaveLength(closing ? 0 : 2);
      expect(f.committed().rows.map(({ ID }) => ID)).toEqual(closing ? [1, 2] : [1, 2, 7, 8]);
    } finally {
      await f.close();
    }
  });

  test.each(['successor', 'closing', 'key alarm'] as const)(
    `5a ${definition}: ADD key prompt and %s`,
    async (scenario) => {
      const f = borrowedXf000Fixture(
        definition,
        '',
        `if (instance.parmMap.get('RETURN_TO')) {
          if (instance.parmMap.get('PUT_COUNT') !== '7') throw Error('prompt did not receive latest reply');
          instance.returnMap.put('PICK', '${scenario === 'key alarm' ? '1' : '7'}');
        } else {
          session.setAttribute('successor', String(instance.parmMap.get('ID')));
          ${insertBorrowed(5, 'successor pending')}
        }`,
        '',
        'XF000',
        undefined,
        [
          recordPhase(
            'AC',
            '',
            scenario === 'closing' ? 'instance.setErrorAndCloseFunction();' : '',
          ),
        ],
        { afterInsert: true, keyPrompt: true },
      );
      let offers = 0;
      const keySource = `${borrowedIds.table}.ID`;
      const run = new BorrowedXf000Execution(
        {
          document: f.document,
          coordinator: f.tx,
          classifyOperator: classifyTableOperatorConstruction,
          authorize: () => {},
          record: async ({ stepId, dialog }) => {
            if (dialog.kind !== 'record') throw Error('Unexpected ' + dialog.kind);
            offers++;
            if (offers === 1)
              return {
                stepId,
                cancel: false,
                action: 'prompt',
                source: keySource,
                values: { [recordSource('COUNT')]: '7' },
              };
            expect(dialog.values[keySource]).toBe(scenario === 'key alarm' ? '1' : '7');
            if (offers === 2)
              return {
                stepId,
                cancel: false,
                action: 'save',
                values: { [`${borrowedIds.table}.COUNT`]: '7' },
              };
            expect(scenario).toBe('key alarm');
            expect(dialog.message).toMatch(/キー|重複/);
            return { stepId, cancel: true, values: {} };
          },
        },
        recordId,
        { RUN: 'yes' },
      );
      try {
        const result = await run.start();
        if (result.kind === 'failed') throw result.error;
        expect(result).toMatchObject({
          kind: 'returned',
          result: {
            returnMap: {
              RETURN_CODE: scenario === 'successor' ? '10' : scenario === 'closing' ? '99' : '11',
            },
          },
        });
        if (scenario === 'successor') {
          expect(result.receipts).toHaveLength(1);
          expect(f.session.attributes.successor).toBe('7');
          expect(f.committed().rows.map(({ ID }) => ID)).toEqual([1, 2, 7]);
          expect(f.pending().rows.map(({ ID }) => ID)).toEqual([1, 2, 5, 7]);
        } else {
          expect(result.receipts).toHaveLength(0);
          expect(f.session.attributes.successor).toBeUndefined();
          expect(f.committed()).toEqual(f.seed);
          expect(f.pending()).toEqual(f.seed);
          expect(offers).toBe(scenario === 'key alarm' ? 3 : 2);
        }
      } finally {
        await f.close();
      }
    },
  );

  test.each([
    ['create', 'before', '99'],
    ['update', 'before', '99'],
    ['delete', 'before', '99'],
    ['create', 'after', '99'],
    ['update', 'after', '99'],
    ['delete', 'after', '99'],
    ['create', 'normal', '10'],
    ['update', 'normal', '20'],
    ['delete', 'normal', '30'],
    ['update', 'check', '99'],
    ['delete', 'decline', '00'],
    ['create', 'passive', '11'],
    ['update', 'passive', '21'],
    ['delete', 'passive', '00'],
    ['update', 'load', '99'],
    ['delete', 'load', '99'],
    ['update', 'cancel load', '21'],
    ['update', 'explicit', '99'],
    ['update', 'normalized', '21'],
    ['create', 'normalized', '11'],
    ['update', 'fault', '99'],
    ['delete', 'fault', '99'],
  ] as const)(
    `5a ${definition}: %s %s returns %s with the native SQL boundary`,
    async (operation, scenario, code) => {
      const before = operation === 'create' ? 'BC' : operation === 'update' ? 'BU' : 'BD';
      const after = 'A' + before[1];
      const close = `instance.setErrorAndCloseFunction();`;
      const markAfter = `${insertBorrowed(3, 'after')} instance.returnMap.put('AFTER', 'yes');`;
      const f = borrowedXf000Fixture(
        definition,
        `
      ${insertBorrowed(4, 'caller pending')}
    `,
        '',
        '',
        'XF000',
        undefined,
        [
          recordPhase(
            'BR',
            '',
            scenario === 'load'
              ? close
              : scenario === 'cancel load'
                ? "instance.cancelWithMessage('');"
                : '',
          ),
          recordPhase('AR', 'AR()'),
          recordPhase(
            before,
            'BR()',
            `
        let turns = Number(session.getAttribute('turns') || 0) + 1;
        session.setAttribute('turns', String(turns));
        ${['before', 'check', 'normalized'].includes(scenario) ? `if (turns === ${operation === 'delete' ? 1 : 2}) { ${close} ${scenario === 'normalized' ? "instance.returnMap.put('RETURN_CODE','00');" : ''} }` : ''}
      `,
          ),
          recordPhase(before, 'AR()', `instance.returnMap.put('VALIDATION','ran');`),
          recordPhase(
            after,
            '',
            markAfter +
              (scenario === 'after'
                ? close
                : scenario === 'fault'
                  ? 'throw Error("after fault");'
                  : scenario === 'explicit'
                    ? `instance.commit(); ${insertBorrowed(5, 'after receipt')} ${close}`
                    : scenario === 'normalized'
                      ? `if (instance.returnMap.get('RETURN_CODE') === '${code}') { instance.commit(); ${insertBorrowed(5, 'after receipt')} }`
                      : ''),
          ),
        ],
      );
      const parameters = {
        RUN: 'yes',
        ...(operation === 'create' ? {} : { ID: '1' }),
        ...(operation === 'update' ? { INSTANCE_MODE: 'EDIT' } : {}),
      };
      const offers: string[] = [];
      const run = new BorrowedXf000Execution(
        {
          document: f.document,
          coordinator: f.tx,
          classifyOperator: classifyTableOperatorConstruction,
          authorize: () => {},
          record: async ({ stepId, dialog }) => {
            offers.push(dialog.kind);
            if (dialog.kind === 'option')
              return { stepId, cancel: false, choice: scenario === 'decline' ? 1 : 0, values: {} };
            expect(dialog.kind).toBe('record');
            if (scenario === 'passive' || offers.length > (operation === 'delete' ? 2 : 1))
              return { stepId, cancel: true, values: {} };
            return {
              stepId,
              cancel: false,
              action: scenario === 'check' ? 'check' : operation === 'delete' ? 'delete' : 'save',
              values:
                operation === 'delete'
                  ? {}
                  : {
                      ...(operation === 'create'
                        ? { [`${borrowedIds.table}.ID`]: '7', [`${borrowedIds.table}.COUNT`]: '7' }
                        : {}),
                      [`${borrowedIds.table}.NOTE`]: 'new value',
                    },
            };
          },
        },
        recordId,
        parameters,
      );
      try {
        expect(await f.run().start()).toMatchObject({ kind: 'returned', receipts: [] });
        const result = await run.start();
        if (result.kind === 'failed') throw result.error;
        const wrote = ['normal', 'before', 'after', 'fault', 'explicit', 'normalized'].includes(
          scenario,
        );
        const explicit = scenario === 'explicit' || scenario === 'normalized';
        if (wrote && operation !== 'create')
          imageOfGeneratedWrite(
            operation,
            f.seed,
            f.images.find(
              ({ kind }) => kind === (scenario === 'normal' || explicit ? 'commit' : 'rewind'),
            )!.before,
            'new value',
          );
        expect(result).toMatchObject({
          kind: 'returned',
          result: {
            returnMap: { RETURN_CODE: code, ...(wrote ? { AFTER: 'yes', VALIDATION: 'ran' } : {}) },
          },
        });
        const phases = String(f.session.attributes.phases ?? '');
        expect(phases.includes(`${after}:;`)).toBe(wrote);
        if (scenario === 'load' || scenario === 'cancel load') {
          expect(phases).toContain('BR:;AR:AR();');
          expect(offers).toEqual([]);
        }
        const rewinds = f.images.filter(({ kind }) => kind === 'rewind');
        expect(rewinds).toHaveLength(wrote && scenario !== 'normal' ? 1 : 0);
        if (rewinds.length) {
          expect(rewinds[0]!.before.rows).toContainEqual({ ID: 3, NOTE: 'after' });
          expect(rewinds[0]!.before.audit).toHaveLength(f.seed.audit.length + (explicit ? 4 : 3));
          expect(rewinds[0]!.after).toEqual(explicit ? f.committed() : f.seed);
          if (explicit) {
            expect(borrowedAuditDelta(f.committed(), rewinds[0]!.before)).toEqual([
              borrowedAuditEntry('insert', 5, null, 'after receipt', recordId),
            ]);
            const tokens = borrowedVersionTokens(rewinds[0]!.before);
            expect(tokens['["5"]']).toMatch(/^[0-9a-f-]{36}$/);
            expect(borrowedVersionTokens(f.committed())).not.toHaveProperty('["5"]');
            expect(rewinds[0]!.before.rows).toContainEqual({ ID: 5, NOTE: 'after receipt' });
          }
        }
        if (scenario === 'normal' || explicit) {
          expect(result.receipts).toHaveLength(1);
          if (explicit) expect(result.receipts[0]!.reason).toBe('explicit');
          expect(f.committed().audit).toHaveLength(f.seed.audit.length + 3);
        } else {
          expect(result.receipts).toHaveLength(0);
          expect(f.committed()).toEqual(f.seed);
          expect(f.pending().rows.some(({ ID }) => ID === 4)).toBe(rewinds.length === 0);
        }
      } finally {
        await f.close();
      }
    },
  );
}

const note = (prefix: string, day: number) =>
  `var op=instance.createTableOperator('Insert','${prefix}_NOTE');op.setValueOf('DAY','2026-10-0${day}');op.setValueOf('REF','A');op.setValueOf('TEXT','note ${day}');op.execute();`;

for (const operation of ['commit', 'rollback'] as const)
  for (const serialization of ['warning', 'parameter'] as const)
    test(`S09-RV01 recovery ${serialization} getter cannot ${operation} shared work; recovery preserves the last real checkpoint`, async () => {
      const prefix =
        (operation === 'commit' ? 'RecoveryCommit' : 'RecoveryRollback') + serialization;
      const f = aggregateSetup(
        prefix,
        (definition) => {
          const fn = definition.documents[0]!.functions.find((fn) => fn.type === 'XF310')!;
          fn.scripts.push(
            script(
              `var armed=false;var consumed=0;var rejected=false;var warning='';var refusal='';var heldTitle=${prefix}_PROJECT_TITLE;
          var payload={};${serialization === 'warning' ? '' : "instance.parmMap.put('RECOVERY',payload);"}
          Object.defineProperty(${serialization === 'warning' ? "heldTitle,'warning'" : "payload,'value'"},{enumerable:true,get:function(){if(armed && !consumed){consumed++;try{instance.${operation}();}catch(error){refusal=String(error);}}return warning+' consumed '+consumed;},set:function(value){warning=value;}});`,
              'AR',
              'AR()',
            ),
            script(
              `if(${prefix}_PROJECT_TITLE.value==='reject' && !rejected){rejected=true;${note(prefix, 2)}session.setAttribute('pending','discard');armed=true;${prefix}_PROJECT_TITLE.setError('failed SAVE');}
          else if(armed && (consumed!==1 || refusal.indexOf('共有取引')<0))throw Error('getter did not observe checkpoint refusal exactly once');`,
              'BU',
              'AR()',
            ),
          );
        },
        `${note(prefix, 1)}session.setAttribute('checkpoint','kept');instance.commit();${note(prefix, 4)}session.setAttribute('parent','retained');instance.callFunction('${prefix}_BATCH');`,
      );
      const state = await f.start();
      const checkpoint = f.raw();
      expect(checkpoint.tables[2]).toMatchObject([{ TEXT: 'note 1' }]);
      const failed = await f.reply(state, { action: 'save', aggregate: f.input(state, 'reject') });
      expect(f.dialog(failed).message).toContain('failed SAVE');
      expect(failed.commits).toBe(1);
      expect(f.raw()).toEqual(checkpoint);
      expect(f.session()).toMatchObject({ checkpoint: 'kept' });
      expect(f.session().pending).toBeUndefined();
      expect(f.session().parent).toBeUndefined();
      if (serialization === 'warning')
        expect(
          f.dialog(failed).snapshot.header.fieldStates![prefix + '_PROJECT.TITLE']!.warning,
        ).toContain('consumed 1');
      const retry = { action: 'save' as const, aggregate: f.input(failed, 'corrected') };
      const saved = await f.reply(failed, retry);
      if (serialization === 'parameter') {
        // Recovery has already proved that the hook cannot checkpoint. The final
        // closed-set snapshot refuses the still-present descriptor on retry.
        expect(saved.status).toBe('failed');
        expect(saved.error).toMatch(/Call wire: property value .*enumerable data/);
        expect(saved.result).toBeUndefined();
        expect(saved.commits).toBe(1);
        expect(f.raw()).toEqual(checkpoint);
        expect(f.session().checkpoint).toBe('kept');
        expect(await f.reply(failed, retry)).toEqual(saved);
        return;
      }
      expect(saved.status, saved.error).toBe('completed');
      expect(saved.commits).toBe(2);
      const after = f.raw();
      expect(after.tables[0]![0]!.TITLE).toBe('corrected');
      expect(after.tables[2]).toMatchObject([{ TEXT: 'note 1' }, { TEXT: 'note 4' }]);
      expect(after.history.length).toBe(checkpoint.history.length + 3);
      expect(after.versions.length).toBe(checkpoint.versions.length + 1);
      expect(f.session()).toMatchObject({
        checkpoint: 'kept',
        parent: 'retained',
        pending: 'discard',
      });
    });

// Pinned XeadDriver 6c077773b74c6d7dbcc253835cf8d347e4ffb1ef, XF310.java:102–107,
// 470–476, 1598–1668: CHECK validates the detail rows already displayed by the initial selection.
test.each([
  'recovery',
  'sql',
  'ownership',
  'commit',
  'rollback',
  'dialog',
  'I/O',
  'numbering',
  'setter',
  'session named',
  'session SQL',
  'deferred FK',
  'preflight',
  'preflight commit',
] as const)(
  '4b imported XF000 snapshot: %s never lends the real commit lane to a getter',
  async (scenario) => {
    const xml = `<System Name="RecoveryScope">
      <Table ID="H" Name="Rows"><Field ID="ID" Type="INTEGER" Size="4" Nullable="F"/><Field ID="TITLE" Type="VARCHAR" Size="32"/><Key Type="PK" Fields="ID"/></Table>
      <Table ID="D" Name="Child"><Field ID="ID" Type="INTEGER" Size="4" Nullable="F"/><Field ID="PARENT" Type="INTEGER" Size="4" Nullable="F"/><Key Type="PK" Fields="ID"/></Table>
      <Function ID="Edit" Type="XF200" PrimaryTable="H"><Field DataSource="H.ID"/><Field DataSource="H.TITLE"/></Function>
      <Function ID="Root" Type="XF000"/>
    </System>`;
    const { bundle, sources } = importLegacyFiles({
      name: 'recovery.xeaf',
      files: [{ name: 'recovery.xeaf', base64: Buffer.from(xml).toString('base64') }],
    });
    const definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map(({ document, tree }) => [document.id, tree])),
    );
    const document = definition.documents[0]!;
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-projection-recovery-')));
    const id = store.create({ name: '4b projection' }).id;
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, document.id);
    store.writeApplicationRecord(id, 'Edit', 'create', {
      definitionRevision: 1,
      values: { ID: '1', TITLE: 'P' },
    });
    const path = join(store.root, id, 'data.sqlite3');
    const db = openDatabase(path);
    const observer = new DatabaseSync(path, { readOnly: true });
    const vm = await newAsyncContext();
    const header = quote(physicalTable(db, document.id, 'H'));
    const detail = quote(physicalTable(db, document.id, 'D'));
    const snapshot = (view: DatabaseSync) => ({
      rows: view.prepare(`SELECT * FROM ${header}`).all(),
      details: view.prepare(`SELECT * FROM ${detail}`).all(),
      audit: view.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
      versions: view.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
    });
    let boot: ReturnType<typeof createXf000VmOwner> | undefined;
    try {
      if (scenario === 'sql')
        db.exec(`CREATE TRIGGER fault BEFORE UPDATE ON ${header}
        WHEN NEW.TITLE='getter' BEGIN SELECT RAISE(ROLLBACK,'scratch transaction lost'); END;`);
      if (scenario === 'deferred FK') {
        // Physical fixture constraint, not a generated application relation.
        db.exec(`DROP TABLE ${detail}; CREATE TABLE ${detail}(ID INTEGER PRIMARY KEY,
          PARENT INTEGER NOT NULL REFERENCES ${header}(ID) DEFERRABLE INITIALLY DEFERRED);`);
      }
      const prefix = snapshot(observer);
      const identity = {
        sessionId: 'projection-session',
        projectId: id,
        definitionId: document.id,
        definitionRevision: 1,
      };
      const { port, calls, receipts } = testApplicationWorkspacePort(db, identity);
      let preflight: ((borrow: CheckpointPreparation<DatabaseSync>) => void) | undefined;
      const tx = new ApplicationTransactionCoordinator(port, identity, {
        prepare: (_, borrow) => preflight?.(borrow),
      });
      const admitted = tx.borrow('Root');
      if (admitted.kind !== 'owned') throw Error('workspace admission');
      const { owner } = admitted;
      const projection = new RegisteredOfferProjection(tx, owner, document);
      let hostFailure: Error | undefined;
      let legacyCalls = 0;
      const close = new OwnerClose('XF000', () => {}, { coordinator: tx, owner });
      const unwrap = (result: ReturnType<QuickJSContext['evalCode']>) => vm.unwrapResult(result);
      using unused = vm.newFunction('never', () => {
        legacyCalls++;
        throw Error('legacy bridge called');
      });
      boot = createXf000VmOwner(
        vm,
        'Root',
        ['existsFile', 'getNextNumber'],
        {},
        undefined,
        Array<QuickJSHandle>(9).fill(unused),
        unwrap,
        {
          db,
          projection,
          receiver: () => close,
          guard: () => {},
          failure: () => hostFailure,
          rememberFailure: (error) => {
            hostFailure ??= error;
          },
        },
      );
      const setTitle = (title: string) =>
        tx.manual(owner, (view) =>
          expect(
            executeTableOperator(view, document, {
              operation: 'update',
              table: 'H',
              sqlConstructor: true,
              order: '',
              fields: '',
              distinct: false,
              keys: [],
              sqlText: `UPDATE H SET TITLE='${title}' WHERE ID=1`,
            }),
          ).toBe(1),
        );
      setTitle('A');
      const pending = tx.manual(owner, snapshot);
      const operation = {
        recovery: "throw Error('ordinary recovery failure');",
        sql: '',
        ownership: '',
        commit: 'instance.commit();',
        rollback: 'instance.rollback();',
        dialog: "const d=session.getOptionDialog();d.addOption('one');d.request('getter');",
        'I/O': "session.existsFile('do-not-open');",
        numbering: "session.getNextNumber('PLAIN');",
        setter: 'instance.setErrorAndCloseFunction();',
        'session named':
          "const op=session.createTableOperator('Select','H');if(op.next())held.put('LEAK',op.getValueOf('TITLE'));",
        'session SQL': `const op=instance.getSession().createTableOperator("SELECT TITLE FROM H WHERE ID=1");if(op.next())held.put('LEAK',op.getValueOf('TITLE'));`,
        'deferred FK': `
          if(instance.createTableOperator('INSERT INTO D(ID,PARENT) VALUES (1,9)').execute()!==1) throw Error('deferred child insert');
          const child=instance.createTableOperator('SELECT PARENT FROM D WHERE ID=1');
          if(!child.next() || child.getValueOf('PARENT')!=='9') throw Error('bounded read missed uncommitted child');
          if(instance.createTableOperator("INSERT INTO H(ID,TITLE) VALUES (9,'getter parent')").execute()!==1) throw Error('deferred parent insert');
          held.put('DEFERRED',true);`,
        preflight: "held.put('PREPARED',true);",
        'preflight commit': 'instance.commit();',
      }[scenario];
      const fromPrepare = scenario === 'preflight' || scenario === 'preflight commit';
      const sessionFactory = scenario === 'session named' || scenario === 'session SQL';
      const simpleGetter = fromPrepare || sessionFactory || scenario === 'setter';
      const source = `
        globalThis.held=instance.returnMap;globalThis.caught=false;let armed=true;
        Object.defineProperty(instance,'returnMap',{configurable:true,get(){
          if(armed){armed=false;try {
            ${
              simpleGetter
                ? ''
                : `const sel=instance.createTableOperator('Select','H');
            if(!sel.next() || sel.getValueOf('TITLE')!=='A') throw Error('pending row missing');
            if(instance.createTableOperator("UPDATE H SET TITLE='getter' WHERE ID=1").execute()!==1) throw Error('getter write failed');
            held.put('AFTER_GETTER',true);`
            }
            ${operation}
          } catch(error) {
            caught=true;
            ${
              scenario === 'recovery' || scenario === 'deferred FK'
                ? 'throw error;'
                : scenario === 'setter' || sessionFactory
                  ? '' // no second refusal may stand in for this one
                  : 'try{instance.commit();}catch(denial){}'
            }
          }}
          return held;
        }});`;
      unwrap(await vm.evalCodeAsync(source)).dispose();
      const granted = new StorageError('workspace grant lost during getter SQL', 401);
      if (scenario === 'ownership') {
        let checks = 0;
        bindTransactionGuard(db, () => {
          if (++checks > 1) throw granted;
        });
      }
      const read = boot.snapshot!;
      const checkpoint = () =>
        tx.checkpoint(owner, 'continuation', { kind: 'explicit', permitted: true });
      if (fromPrepare) {
        let prepared: ReturnType<typeof read> | undefined;
        let expired: CheckpointPreparation<DatabaseSync> | undefined;
        preflight = (borrow) => {
          expired = borrow;
          expect(tx.activeEpoch(owner)).toBeUndefined();
          expect(tx.checkpoint(owner, 'reentrant', { kind: 'explicit', permitted: true })).toEqual({
            kind: 'refused',
            reason: 'stale',
          });
          expect(() => tx.manual(owner, snapshot)).toThrow('No active manual');
          if (scenario === 'preflight') prepared = projection.preflight(borrow, read);
          // Even an upstream host handler cannot turn the caught guest refusal into a merge.
          else expect(() => projection.preflight(borrow, read)).toThrow('control');
        };
        if (scenario === 'preflight') {
          expect(checkpoint()).toMatchObject({
            kind: 'committed',
            receipt: { auditRows: 1, outputIds: [] },
          });
          expect(prepared?.returnMap).toEqual({ RETURN_CODE: '00', PREPARED: true });
          expect(snapshot(observer)).toEqual(pending);
          expect(calls).toEqual(['commit', 'rebase']);
          expect(receipts).toHaveLength(1);
        } else {
          expect(checkpoint()).toMatchObject({
            kind: 'terminal',
            fault: { kind: 'failed', cause: projection.failure },
          });
          expect(isTerminalHostError(projection.failure)).toBe(true);
          expect(snapshot(db)).toEqual(prefix);
          expect(snapshot(observer)).toEqual(prefix);
          expect(calls).toEqual(['discard']);
          expect(receipts).toEqual([]);
        }
        expect(() => expired!.read(snapshot)).toThrow('No active checkpoint preparation borrow');
      } else if (scenario === 'deferred FK') {
        expect(read().returnMap).toMatchObject({ AFTER_GETTER: true, DEFERRED: true });
        expect(tx.manual(owner, snapshot)).toEqual(pending);
        expect(snapshot(observer)).toEqual(prefix);
        expect(checkpoint()).toMatchObject({
          kind: 'committed',
          receipt: { auditRows: 1, outputIds: [] },
        });
        expect(snapshot(observer)).toEqual(pending);
        expect(calls).toEqual(['trial', 'commit', 'rebase']);
        expect(receipts).toHaveLength(1);
      } else if (scenario === 'recovery') {
        expect(read).toThrow('ordinary recovery failure');
        expect(projection.failure).toBeUndefined();
        expect(tx.manual(owner, snapshot)).toEqual(pending);
        expect(snapshot(observer)).toEqual(prefix);
        unwrap(
          vm.evalCode(
            `Object.defineProperty(instance,'returnMap',{value:held,writable:true,configurable:true});`,
          ),
        ).dispose();
        boot.close!.signal(close, {
          origin: 'native-catch',
          error: new Error('ordinary native failure'),
        });
        expect(read().returnMap).toEqual({ RETURN_CODE: '99', AFTER_GETTER: true });
        unwrap(vm.evalCode(`if(held!==instance.returnMap) throw Error('lost map');`)).dispose();
        setTitle('B');
        const expected = tx.manual(owner, snapshot);
        expect(expected.audit.slice(prefix.audit.length).map((row) => row.operation)).toEqual([
          'operator-update',
          'operator-update',
        ]);
        expect(checkpoint()).toMatchObject({
          kind: 'committed',
          receipt: { auditRows: 2, outputIds: [] },
        });
        expect(snapshot(observer)).toEqual(expected);
        expect(calls).toEqual(['trial', 'commit', 'rebase']);
        expect(receipts).toHaveLength(1);
        projection.close();
        expect(tx.retire(owner).kind).toBe('returned');
      } else {
        expect(read).toThrow();
        expect(isTerminalHostError(projection.failure)).toBe(true);
        if (scenario === 'sql')
          expect(projection.failure?.message).toMatch(/savepoint|transaction lost/);
        if (scenario === 'ownership') expect(projection.failure).toBe(granted);
        if (scenario === 'setter')
          expect(projection.failure?.message).toContain('not allowed during serialization');
        if (sessionFactory) {
          expect(projection.failure?.message).toContain(
            'Webの画面表示中は実行できません: Session TableOperator factory',
          );
          unwrap(
            vm.evalCode("if(held.containsKey('LEAK'))throw Error('pending row disclosed');"),
          ).dispose();
        }
        using caught = vm.getProp(vm.global, 'caught');
        expect(vm.eq(caught, vm.true)).toBe(true);
        expect(checkpoint()).toEqual({ kind: 'refused', reason: 'stale' });
        expect(snapshot(observer)).toEqual(prefix);
        expect(snapshot(db)).toEqual(prefix);
        expect(calls).toEqual(
          scenario === 'ownership' || simpleGetter ? ['discard'] : ['trial', 'discard'],
        );
        expect(receipts).toEqual([]);
      }
      expect(legacyCalls).toBe(0);
    } finally {
      boot?.close?.dispose();
      boot?.command.dispose();
      vm.dispose();
      observer.close();
      db.close();
      await store.closeExecutions();
      rmSync(store.root, { recursive: true, force: true });
    }
  },
);

test('R13 RV-01: XF200 successor XF310 AR commit then pending write/exception keeps registration, successor checkpoint and parent code 10', async () => {
  const prefix = 'SuccessorAggregateCheckpoint';
  const f = aggregateSetup(prefix, (definition) => {
    const document = definition.documents[0]!;
    const fn = document.functions.find((fn) => fn.type === 'XF310')!;
    document.functions.find(
      (fn) => fn.id === prefix + '_PROJECT_EDIT',
    )!.attributes.FunctionAfterInsert = fn.id;
    fn.scripts.push(
      script(
        `${note(prefix, 1)}session.setAttribute('successor','kept');instance.commit();${note(prefix, 2)}session.setAttribute('pending','discard');throw Error('successor after checkpoint');`,
        'AR',
        'AR()',
      ),
    );
  });
  const before = f.raw();
  const state = await f.store.startExecution(
    f.id,
    prefix + '_PROJECT_EDIT',
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  expect(state.pending!.dialog.kind).toBe('record');
  const failedSuccessor = await f.reply(state, {
    action: 'save',
    values: {
      [prefix + '_PROJECT.TENANT']: '2027',
      [prefix + '_PROJECT.CODE']: 'B',
      [prefix + '_PROJECT.TITLE']: 'registered',
    },
  });
  expect(failedSuccessor.pending!.dialog.title).toBe('登録後の処理');
  expect(failedSuccessor.pending!.dialog.message).toContain('successor after checkpoint');
  expect(failedSuccessor.commits).toBe(2);
  const checkpoint = f.raw();
  expect(checkpoint.tables[0]).toMatchObject([{ TITLE: 'before' }, { TITLE: 'registered' }]);
  expect(checkpoint.tables[1]).toEqual(before.tables[1]);
  expect(checkpoint.tables[2]).toMatchObject([{ TEXT: 'note 1' }]);
  expect(checkpoint.history.length).toBe(before.history.length + 2);
  expect(checkpoint.versions.length).toBe(before.versions.length + 2);
  expect(f.session().successor).toBe('kept');
  expect(f.session().pending).toBeUndefined();
  const done = await f.reply(failedSuccessor, { choice: 0 });
  expect(done.status, done.error).toBe('completed');
  expect(done.result).toMatchObject({ RETURN_CODE: '10', TENANT: 2027, CODE: 'B' });
  expect(f.raw()).toEqual(checkpoint);
  expect(await f.reply(failedSuccessor, { choice: 0 })).toEqual(done);
  expect(f.session().successor).toBe('kept');
  expect(f.session().pending).toBe('discard');
});

test('R13 RV-01: XF310 caller to XF200 commits registration before its successor; successor commit survives outer cancel', async () => {
  const prefix = 'AggregateFormSuccessor';
  const f = aggregateSetup(prefix, (definition) => {
    const document = definition.documents[0]!;
    const child = document.functions.find((fn) => fn.id === prefix + '_NOTE_EDIT')!;
    const successor = newFunction(prefix + '_Successor', document.tables[2]!, 'XF000');
    successor.table = '';
    successor.scripts = [
      script(
        `if(instance.parmMap.get('DAY')!=='2026-10-03')throw Error('successor inserted key lost');${note(prefix, 1)}session.setAttribute('successor','kept');instance.commit();`,
      ),
    ];
    document.functions.push(successor);
    child.attributes.FunctionAfterInsert = successor.id;
    child.scripts.push(script(`session.setAttribute('registered','yes');`, 'AC'));
    document.functions
      .find((fn) => fn.type === 'XF310')!
      .scripts.push(
        script(
          `if(${prefix}_PROJECT_TITLE.value==='child'){${note(prefix, 4)}session.setAttribute('parent','kept');instance.callFunction('${child.id}');${note(prefix, 2)}session.setAttribute('pending','discard');var option=session.getOptionDialog();option.addOption('wait');option.request('After successor');}`,
          'BU',
          'AR()',
        ),
      );
  });
  const before = f.raw();
  const state = await f.start();
  const child = await f.reply(state, { action: 'save', aggregate: f.input(state, 'child') });
  expect(child.pending!.dialog.kind).toBe('record');
  expect(f.raw()).toEqual(before);
  const returned = await f.reply(child, {
    action: 'save',
    values: {
      [prefix + '_NOTE.DAY']: '2026-10-03',
      [prefix + '_NOTE.REF']: 'A',
      [prefix + '_NOTE.TEXT']: 'registered',
    },
  });
  expect(returned.pending!.dialog.title).toBe('After successor');
  expect(returned.commits).toBe(2);
  const checkpoint = f.raw();
  expect(checkpoint.tables[0]).toEqual(before.tables[0]);
  expect(checkpoint.tables[1]).toEqual(before.tables[1]);
  expect(checkpoint.tables[2]).toMatchObject([
    { TEXT: 'note 1' },
    { TEXT: 'registered' },
    { TEXT: 'note 4' },
  ]);
  expect(checkpoint.history.length).toBe(before.history.length + 3);
  expect(checkpoint.versions.length).toBe(before.versions.length + 3);
  expect(f.session()).toMatchObject({ registered: 'yes', successor: 'kept', parent: 'kept' });
  expect(f.session().pending).toBeUndefined();
  const cancelled = await f.store.cancelExecution(f.id, returned.id, 'owner');
  expect(cancelled.status).toBe('cancelled');
  expect(f.raw()).toEqual(checkpoint);
  expect(f.session()).toMatchObject({ registered: 'yes', successor: 'kept', parent: 'kept' });
  expect(f.session().pending).toBe('discard');
});

test.each(['resume', 'commit', 'rollback'] as const)(
  'FIX-1124c 1c2 XF310 AR effective DELETE survives the dirty wait (%s)',
  async (mode) => {
    const prefix = 'ParkReplacement';
    const noteTable = prefix + '_NOTE';
    const day = '2026-10-01';
    const f = aggregateSetup(prefix, (definition) => {
      const doc = definition.documents[0]!;
      const fn = doc.functions.find((item) => item.type === 'XF310')!;
      fn.scripts.push(
        script(
          `
      const op=session.createTableOperator('Update','${doc.tables[0]!.id}');
      op.setSqlText("DELETE FROM ${noteTable} WHERE DAY='${day}'");
      if(op.execute()!==1) throw Error('Expected effective DELETE');
    `,
          'AR',
          'AR()',
        ),
      );
      if (mode === 'commit')
        fn.scripts.push(
          script(
            `
      if (${prefix}_PROJECT_TITLE.value==='resumed') { instance.commit(); throw Error('Close after the explicit checkpoint'); }
    `,
            'BU',
            'AR()',
          ),
        );
    });
    f.store.writeApplicationRecord(f.id, prefix + '_NOTE_EDIT', 'create', {
      definitionRevision: 1,
      values: { DAY: day, REF: 'A', TEXT: 'delete me' },
    });
    const path = join(f.store.root, f.id, 'data.sqlite3');
    const view = openDatabase(path);
    const reader = openDatabase(path, true);
    const diagnosticStore = new StatementDiagnosticStore(path + '.statement-test');
    const record = diagnosticStore.createRecord();
    const session = newRuntimeSession(view, f.document, 1);
    const committedSession = newRuntimeSession(reader, f.document, 1);
    committedSession.principalRole = 'runtime';
    bindSession(reader, committedSession, f.document);
    const identity = {
      projectId: f.id,
      sessionId: session.id,
      definitionId: f.document.id,
      definitionRevision: 1,
    };
    const { port } = testApplicationWorkspacePort(view, identity);
    const coordinator = new ApplicationTransactionCoordinator(port, identity);
    const borrow = coordinator.borrow(f.fn.id);
    if (borrow.kind !== 'owned') throw new Error('No borrowed Session view.');
    // The real legacy run opens the (currently empty) transaction on this view
    // and owns the legacy checkpoints; the private test port owns view admission.
    // No Workspace/legacy publication reroute and no production checkpoint hook.
    view.exec('ROLLBACK');
    const effects: OperatorStatementEffect[] = [];
    const turn = Object.freeze({
      policy: privateOperatorStatementPolicy(view),
      record,
      onEffect: (effect: OperatorStatementEffect) => effects.push(effect),
      assertActive: () => {
        if (!coordinator.activeEpoch(borrow.owner) || !view.isTransaction)
          throw new Error('No statement right.');
      },
    });
    const detach = bindOperatorStatementTurn(view, turn);
    const sqlNote = quote(physicalTable(view, f.document.id, noteTable));
    const capture = (conn: DatabaseSync) => ({
      rows: conn.prepare(`SELECT DAY,TEXT FROM ${sqlNote} ORDER BY DAY`).all(),
      history: conn
        .prepare('SELECT operation,before_json,after_json FROM xtea_app_history ORDER BY rowid')
        .all(),
      version: conn
        .prepare('SELECT token FROM xtea_app_versions WHERE table_id=? AND record_key=?')
        .get(noteTable, JSON.stringify([day]))?.token,
    });
    try {
      const before = capture(reader);
      expect(before.rows).toEqual([{ DAY: day, TEXT: 'delete me' }]);
      expect(before.version).toEqual(expect.any(String));
      const run = new ScriptExecution(
        view,
        f.document,
        session,
        f.fn.id,
        { TENANT: '2026', CODE: 'A' },
        () => {},
        () => {},
        undefined,
        undefined,
        undefined,
        true,
      );
      const waiting = await run.start();
      expect(waiting, waiting.error).toMatchObject({
        status: 'waiting',
        commits: 0,
        pending: { dialog: { kind: 'aggregate' } },
      });
      expect(run.runtimeIdleAggregate).toBe(false); // parkAggregate cannot drop a real pending write.
      const pending = coordinator.manual(borrow.owner, capture);
      expect(pending.rows).toEqual([]);
      expect(pending.version).toEqual(expect.any(String));
      expect(pending.version).not.toBe(before.version);
      expect(pending.history).toEqual([
        ...before.history,
        expect.objectContaining({ operation: 'operator-delete' }),
      ]);
      expect(JSON.parse(String(pending.history.at(-1)!.before_json))).toMatchObject({
        table: noteTable,
        rows: [{ DAY: day, TEXT: 'delete me' }],
      });
      expect(capture(reader)).toEqual(before);
      const reply: ExecutionReply =
        mode === 'rollback'
          ? { stepId: waiting.pending!.stepId, cancel: true, values: {} }
          : {
              stepId: waiting.pending!.stepId,
              cancel: false,
              values: {},
              action: 'save',
              aggregate: f.input(waiting, 'resumed'),
            };
      const completed = await run.reply(reply);
      expect(completed, completed.error).toMatchObject({
        status: 'completed',
        commits: mode === 'rollback' ? 0 : 1,
      });
      if (mode === 'commit') {
        expect(completed.errorDiagnostics).toEqual([
          expect.stringContaining('Close after the explicit checkpoint'),
        ]);
        expect(capture(reader)).toEqual(pending);
      } else if (mode === 'rollback') expect(capture(reader)).toEqual(before);
      else {
        const after = capture(reader);
        expect(after.rows).toEqual([]);
        expect(after.version).toBe(pending.version);
        expect(after.history.slice(0, pending.history.length)).toEqual(pending.history);
        expect(after.history.filter((row) => row.operation === 'operator-delete')).toHaveLength(1);
      }
      expect(await run.reply(reply)).toEqual(completed);
      expect(effects).toEqual([{ operation: 'delete', count: 1, tables: [noteTable], lane: view }]);
      expect(diagnosticStore.read(record.id)).toEqual([]);
    } finally {
      detach();
      coordinator.retire(borrow.owner);
      diagnosticStore.close();
      reader.close();
      view.close();
    }
  },
);

test('parking XF310 is not a DB checkpoint: ordinary cancel retains read-rule Session memory without SQL writes', async () => {
  const f = aggregateSetup('ParkSession', (definition) =>
    definition.documents[0]!.functions.find((fn) => fn.type === 'XF310')!.scripts.push(
      script(`session.setAttribute('pending','read effect');`, 'AR', 'AR()'),
    ),
  );
  const before = f.raw();
  const state = await f.start(f.fn.id);
  expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
  expect(f.session().pending).toBeUndefined();
  const done = await f.reply(state, { cancel: true });
  expect(done.status, done.error).toBe('completed');
  expect(done.result!.RETURN_CODE).toBe('21');
  expect(f.session().pending).toBe('read effect');
  expect(f.raw()).toEqual(before);
  expect(await f.reply(state, { cancel: true })).toEqual(done);
});

test('XF310 save is a shared checkpoint: parent cancel retains parent/aggregate business, history, revisions and session only before save', async () => {
  for (const prefix of ['SaveCheckpoint', 'DifferentKeys']) {
    const f = aggregateSetup(
      prefix,
      (definition) =>
        definition.documents[0]!.functions.find((fn) => fn.type === 'XF310')!.scripts.push(
          script(`session.setAttribute('saved','yes');`, 'AU'),
        ),
      `${note(prefix, 1)} instance.callFunction('${prefix}_BATCH'); ${note(prefix, 3)} session.setAttribute('later','discard'); var d=session.getOptionDialog();d.addOption('cancel');d.request('Parent wait');`,
    );
    const before = f.raw();
    const state = await f.start();
    expect(f.raw()).toEqual(before);
    const saved = await f.reply(state, { action: 'save', aggregate: f.input(state) });
    expect(saved.pending!.dialog.kind).toBe('option');
    expect(saved.commits).toBe(1);
    const checkpoint = f.raw();
    expect(checkpoint.tables[0]![0]!.TITLE).toBe('after');
    expect(checkpoint.tables[2]).toMatchObject([{ TEXT: 'note 1' }]);
    expect(checkpoint.history.length).toBe(before.history.length + 3);
    expect(f.session()).toMatchObject({ saved: 'yes' });
    expect(() => f.store.cancelExecution(f.id, state.id, 'other')).toThrow();
    expect(() => f.reply(saved, { cancel: true }, 'other')).toThrow();
    await f.store.cancelExecution(f.id, saved.id, 'owner');
    expect(f.raw()).toEqual(checkpoint);
    expect(f.session().later).toBe('discard');
    expect(f.session('other').saved).toBeUndefined();
  }
});

test('XF310 explicit commit then BU failure closes and restores its checkpoint', async () => {
  const prefix = 'RuleCheckpoint';
  const f = aggregateSetup(
    prefix,
    (definition) =>
      definition.documents[0]!.functions.find((fn) => fn.type === 'XF310')!.scripts.push(
        script(
          `if(${prefix}_PROJECT_TITLE.value==='checkpoint') { ${note(prefix, 2)} session.setAttribute('mark','kept');instance.commit(); ${note(prefix, 3)} session.setAttribute('mark','discard');throw Error('after checkpoint'); }`,
          'BU',
          'AR()',
        ),
      ),
    `${note(prefix, 1)} instance.callFunction('${prefix}_BATCH');`,
  );
  const before = f.raw();
  const state = await f.start();
  const failed = await f.reply(state, { action: 'save', aggregate: f.input(state, 'checkpoint') });
  expect(failed.status, failed.error).toBe('completed');
  expect(failed.result?.RETURN_CODE).toBe('20');
  expect(failed.errorDiagnostics).toEqual(
    expect.arrayContaining([expect.stringContaining('after checkpoint')]),
  );
  expect(failed.commits).toBe(1);
  const checkpoint = f.raw();
  expect(checkpoint.tables[0]).toEqual(before.tables[0]);
  expect(checkpoint.tables[1]).toEqual(before.tables[1]);
  expect(checkpoint.tables[2]).toMatchObject([{ TEXT: 'note 1' }, { TEXT: 'note 2' }]);
  expect(checkpoint.history.length).toBe(before.history.length + 2);
  // Session attributes are live memory, not part of the JDBC rollback.
  expect(f.session().mark).toBe('discard');
  expect(failed.pending).toBeUndefined();
  expect(f.raw()).toEqual(checkpoint);
});

test('XF310 generated detail constraint returns 20 and discards the whole uncommitted write', async () => {
  const prefix = 'WriteFault';
  const f = aggregateSetup(
    prefix,
    () => {},
    `
    ${note(prefix, 1)}instance.commit();${note(prefix, 2)}
    instance.callFunction('${prefix}_BATCH');
    instance.returnMap.put('RESUMED','yes');
    instance.commit();
  `,
  );
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  try {
    const detail = quote(physicalTable(db, f.document.id, prefix + '_TASK'));
    db.exec(
      `CREATE TRIGGER fail_detail_update BEFORE UPDATE ON ${detail} BEGIN SELECT RAISE(ABORT, 'storage refused detail'); END`,
    );
  } finally {
    db.close();
  }
  try {
    const state = await f.start();
    const checkpoint = f.raw();
    const input = f.input(state, 'edited');
    input.rows[0]!.values.LABEL = 'edited';
    const failed = await f.reply(state, { action: 'save', aggregate: input });
    expect(failed.status, failed.error).toBe('completed');
    expect(failed.result).toMatchObject({ RETURN_CODE: '20', RESUMED: 'yes' });
    expect(failed.errorDiagnostics).toEqual(
      expect.arrayContaining([expect.stringContaining('storage refused detail')]),
    );
    expect(f.raw()).toEqual(checkpoint);
  } finally {
    await f.store.closeExecutions();
  }
});

test('XF310 explicit rollback discards shared parent/rule work but not an earlier commit', async () => {
  const prefix = 'RuleRollback';
  const f = aggregateSetup(
    prefix,
    (definition) =>
      definition.documents[0]!.functions.find((fn) => fn.type === 'XF310')!.scripts.push(
        script(
          `${note(prefix, 3)} session.setAttribute('pending','rule');instance.rollback();`,
          'BU',
          'AR()',
        ),
      ),
    `${note(prefix, 1)} session.setAttribute('mark','kept');instance.commit();${note(prefix, 2)} session.setAttribute('pending','parent');instance.callFunction('${prefix}_BATCH');`,
  );
  const state = await f.start();
  const saved = await f.reply(state, { action: 'save', aggregate: f.input(state) });
  expect(saved.status, saved.error).toBe('completed');
  expect(f.raw().tables[2]).toMatchObject([{ TEXT: 'note 1' }]);
  expect(f.session().mark).toBe('kept');
  expect(f.session().pending).toBe('rule');
});

test('XF310 CHECK child commit and rollback affect the shared Session; later save checkpoints normally', async () => {
  for (const operation of ['commit', 'rollback']) {
    const prefix = operation === 'commit' ? 'CheckCommit' : 'CheckRollback';
    const f = aggregateSetup(
      prefix,
      (definition) => {
        const document = definition.documents[0]!;
        const child = newFunction(prefix + '_Child', document.tables[2]!, 'XF000');
        child.table = '';
        child.scripts = [
          script(
            `${note(prefix, 2)} session.setAttribute('child','saved');instance.${operation}();`,
          ),
        ];
        document.functions.push(child);
        document.functions
          .find((fn) => fn.type === 'XF310')!
          .scripts.push(
            script(
              `if(${prefix}_PROJECT_TITLE.value==='child') instance.callFunction('${child.id}');`,
              'BU',
              'AR()',
            ),
          );
      },
      '',
      true,
    );
    const state = await f.start();
    const checkInput = f.input(state, 'child');
    checkInput.offerRevision = f.dialog(state).snapshot.offerRevision;
    const checked = await f.reply(state, { action: 'check', aggregate: checkInput });
    expect(f.dialog(checked).message).toBe('入力内容を確認しました。まだ保存していません。');
    expect(checked.commits).toBe(operation === 'commit' ? 2 : 1);
    expect(f.raw().tables[2]).toHaveLength(operation === 'commit' ? 1 : 0);
    expect(f.session().child).toBe('saved');
    const saved = await f.reply(checked, { action: 'save', aggregate: f.input(checked) });
    expect(saved.status, saved.error).toBe('completed');
    expect(f.raw().tables[2]).toHaveLength(operation === 'commit' ? 1 : 0);
    expect(f.session().child).toBe('saved');
  }
});

test('XF310 CHECK roots-OFF retains the legacy child settlement behavior until save', async () => {
  for (const operation of ['commit', 'rollback']) {
    const prefix = operation === 'commit' ? 'CheckCommit' : 'CheckRollback';
    const f = aggregateSetup(prefix, (definition) => {
      const document = definition.documents[0]!;
      const child = newFunction(prefix + '_Child', document.tables[2]!, 'XF000');
      child.table = '';
      child.scripts = [
        script(`${note(prefix, 2)} session.setAttribute('child','saved');instance.${operation}();`),
      ];
      document.functions.push(child);
      document.functions
        .find((fn) => fn.type === 'XF310')!
        .scripts.push(
          script(
            `if(${prefix}_PROJECT_TITLE.value==='child') instance.callFunction('${child.id}');`,
            'BU',
            'AR()',
          ),
        );
    });
    const before = f.raw();
    const state = await f.start();
    const checked = await f.reply(state, { action: 'check', aggregate: f.input(state, 'child') });
    expect(f.dialog(checked).message).toContain('入力確認中');
    expect(f.raw()).toEqual(before);
    expect(f.session().child).toBeUndefined();
    const saved = await f.reply(checked, { action: 'save', aggregate: f.input(checked, 'child') });
    expect(saved.status, saved.error).toBe('completed');
    expect(f.raw().tables[2]).toHaveLength(operation === 'commit' ? 1 : 0);
    expect(f.session().child).toBe('saved');
  }
});

test('XF310 CHECK roots-OFF keeps the legacy membership freshness fence', async () => {
  const prefix = 'CheckRootsOffMembership';
  const f = aggregateSetup(prefix, (definition) => {
    definition.documents[0]!.functions.find((fn) => fn.type === 'XF310')!.scripts.push(
      script(
        `if(${prefix}_PROJECT_TITLE.value==='child' && session.getAttribute('checkInsertForOff')!=='done'){
            session.setAttribute('checkInsertForOff','done');
            var op=instance.createTableOperator('Insert','${prefix}_TASK');
            op.setValueOf('YEAR','2026'); op.setValueOf('OWNER','A'); op.setValueOf('SEQ','2');
            op.setValueOf('LABEL','CHECK inserted detail');
            if(op.execute()!==1) throw Error('CHECK detail insert failed');
          }`,
        'BU',
        'AR()',
      ),
    );
  });
  try {
    const before = f.raw();
    const state = await f.start();
    const checked = await f.reply(state, { action: 'check', aggregate: f.input(state, 'child') });
    expect(checked.status, checked.error).toBe('waiting');
    expect(checked.pending?.dialog.message).toContain('変更されています');
    expect(f.raw()).toEqual(before);
  } finally {
    await f.store.closeExecutions();
    rmSync(f.store.root, { recursive: true, force: true });
  }
});

test('retained XF310 CHECK self-writes advance the save baseline but later external edits stay stale', async () => {
  const prefix = 'CheckSelfWriteSave';
  const f = aggregateSetup(
    prefix,
    (definition) => {
      definition.documents[0]!.functions.find((fn) => fn.type === 'XF310')!.scripts.push(
        script(
          `if(${prefix}_PROJECT_TITLE.value==='child' && session.getAttribute('checkSelfWrite')!=='done'){
              session.setAttribute('checkSelfWrite','done');
              var op=instance.createTableOperator('Update','${prefix}_PROJECT');
              op.addKeyValue('TENANT','2026'); op.addKeyValue('CODE','A');
              op.setValueOf('TITLE','CHECK self-write');
              if(op.execute()!==1) throw Error('CHECK header update failed');
            }`,
          'BU',
          'AR()',
        ),
      );
    },
    '',
    true,
  );
  try {
    const state = await f.start();
    const headerRevisionBeforeCheck = f.dialog(state).snapshot.header.revision;
    const checkInput = f.input(state, 'child');
    checkInput.offerRevision = f.dialog(state).snapshot.offerRevision;
    const checked = await f.reply(state, { action: 'check', aggregate: checkInput });
    expect(f.dialog(checked).message).toBe('入力内容を確認しました。まだ保存していません。');
    const checkedHeader = f.store.applicationRecord(f.id, prefix + '_PROJECT_EDIT', {
      TENANT: '2026',
      CODE: 'A',
    });
    expect(checkedHeader.values[prefix + '_PROJECT.TITLE']).toBe('CHECK self-write');
    expect(checkedHeader.revision).not.toBe(headerRevisionBeforeCheck);
    expect(f.dialog(checked).snapshot.header.revision).toBe(checkedHeader.revision);

    const saved = await f.reply(checked, {
      action: 'save',
      aggregate: f.input(checked, 'saved after CHECK'),
    });
    expect(saved.status, saved.error).toBe('completed');
    expect(
      f.store.applicationRecord(f.id, prefix + '_PROJECT_EDIT', checkedHeader.key).values[
        prefix + '_PROJECT.TITLE'
      ],
    ).toBe('saved after CHECK');
  } finally {
    await f.store.closeExecutions();
    rmSync(f.store.root, { recursive: true, force: true });
  }
});

test('retained XF310 CHECK detail self-writes rebase the client draft before save', async () => {
  const prefix = 'CheckDetailSelfWriteSave';
  const f = aggregateSetup(
    prefix,
    (definition) => {
      definition.documents[0]!.functions.find((fn) => fn.type === 'XF310')!.scripts.push(
        script(
          `if(${prefix}_PROJECT_TITLE.value==='child' && session.getAttribute('checkDetailWrite')!=='done'){
              session.setAttribute('checkDetailWrite','done');
              var op=instance.createTableOperator('Update','${prefix}_TASK');
              op.addKeyValue('YEAR','2026'); op.addKeyValue('OWNER','A'); op.addKeyValue('SEQ','1');
              op.setValueOf('LABEL','CHECK detail write');
              if(op.execute()!==1) throw Error('CHECK detail update failed');
            }`,
          'BU',
          'AR()',
        ),
      );
    },
    '',
    true,
  );
  try {
    const state = await f.start();
    const before = f.dialog(state);
    const input = f.input(state, 'child');
    input.offerRevision = before.snapshot.offerRevision;
    input.rows[0]!.values = { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'user draft' };
    const checked = await f.reply(state, { action: 'check', aggregate: input });
    const checkedDialog = f.dialog(checked);
    const row = checkedDialog.snapshot.rows[0]!;
    expect(row.revision).not.toBe(before.snapshot.rows[0]!.revision);
    expect(checkedDialog.input?.rows[0]?.revision).toBe(row.revision);
    expect(checkedDialog.input?.rows[0]?.values.LABEL).toBe('user draft');
    expect(f.raw().tables[1]).toMatchObject([{ LABEL: 'CHECK detail write' }]);

    const clientDraft = checkedDialog.input!;
    const saved = await f.reply(checked, {
      action: 'save',
      aggregate: {
        ...clientDraft,
        offerRevision: checkedDialog.snapshot.offerRevision,
        revision: checkedDialog.snapshot.revision,
        header: { ...clientDraft.header, TITLE: 'saved after CHECK' },
      },
    });
    expect(saved.status, saved.error).toBe('completed');
    expect(
      f.store.applicationRecord(f.id, prefix + '_TASK_EDIT', row.key).values[
        prefix + '_TASK.LABEL'
      ],
    ).toBe('user draft');
  } finally {
    await f.store.closeExecutions();
    rmSync(f.store.root, { recursive: true, force: true });
  }
});

test.each([
  'header self-write',
  'reference field update excludes offered row',
  'reference lookup update excludes offered row',
  'reference lookup update includes hidden row',
  'reference default key fallback',
  'reference range update keeps the offered row',
  'local SQL range update keeps the offered row',
  'local SQL range update excludes the offered row',
  'unrelated header AR rule',
  'unrelated reference-target AR rule',
] as const)(
  'retained XF310 CHECK keeps the original offered rows and draft after a %s',
  async (writeCase) => {
    const prefix = 'CheckFilteredSelfWrite';
    const f = aggregateSetup(
      prefix,
      (definition) => {
        const document = definition.documents[0]!;
        const detail = document.tables.find((table) => table.id === prefix + '_TASK')!;
        const lookup = document.tables.find((table) => table.id === prefix + '_NOTE')!;
        if (writeCase === 'unrelated reference-target AR rule')
          lookup.scripts.push(script("session.setAttribute('unrelatedLookupAR','ran')", 'AR'));
        if (writeCase === 'reference range update keeps the offered row') {
          lookup.fields.push({ ...newField('RANK', '順位'), type: 'INTEGER', size: 4 });
          document.functions
            .find((fn) => fn.id === prefix + '_NOTE_EDIT')!
            .fields.push({
              source: lookup.id + '.RANK',
              caption: '',
              options: '',
              visible: true,
            });
        }
        detail.fields.push({ ...newField('LOOKUP', '分類日'), type: 'DATE', size: 10 });
        detail.references.push({
          id: 'lookup',
          alias: 'lookup',
          target: lookup.id,
          fields: ['LOOKUP'],
          targetFields: writeCase === 'reference default key fallback' ? [] : ['DAY'],
          displayFields: ['TEXT'],
          enforce: false,
          attributes: {},
        });
        const lookupField = {
          source: detail.id + '.LOOKUP',
          caption: '',
          options: '',
          visible: true,
        };
        document.functions.find((fn) => fn.id === prefix + '_TASK_EDIT')!.fields.push(lookupField);
        const owner = document.functions.find((fn) => fn.type === 'XF310')!;
        owner.details[0]!.columns.push(lookupField, {
          source: 'lookup.TEXT',
          caption: '',
          options: '',
          visible: true,
        });
        owner.details[0]!.filters =
          writeCase === 'reference range update keeps the offered row'
            ? [{ source: 'lookup.RANK', caption: '', options: 'GE,VALUE(1)', visible: true }]
            : [
                  'local SQL range update keeps the offered row',
                  'local SQL range update excludes the offered row',
                ].includes(writeCase)
              ? [
                  {
                    source: detail.id + '.COST',
                    caption: '',
                    options: 'GE,VALUE(1)',
                    visible: true,
                  },
                ]
              : [
                  {
                    source: 'lookup.TEXT',
                    caption: '',
                    options: 'EQ,VALUE(visible)',
                    visible: true,
                  },
                ];
        const write =
          writeCase === 'header self-write' ||
          writeCase === 'reference default key fallback' ||
          writeCase === 'unrelated header AR rule' ||
          writeCase === 'unrelated reference-target AR rule'
            ? `var op=instance.createTableOperator('Update','${prefix}_PROJECT');
              op.addKeyValue('TENANT','2026'); op.addKeyValue('CODE','A');
              op.setValueOf('TITLE','CHECK self-write');`
            : writeCase === 'reference field update excludes offered row'
              ? `var op=instance.createTableOperator('Update','${prefix}_TASK');
              op.addKeyValue('YEAR','2026'); op.addKeyValue('OWNER','A'); op.addKeyValue('SEQ','1');
              op.setValueOf('LOOKUP','2026-10-02');`
              : writeCase === 'reference range update keeps the offered row'
                ? `var op=instance.createTableOperator('Update','${prefix}_NOTE');
              op.addKeyValue('DAY','2026-10-01'); op.addKeyValue('REF','A');
              op.setValueOf('RANK',3);`
                : writeCase === 'local SQL range update keeps the offered row' ||
                    writeCase === 'local SQL range update excludes the offered row'
                  ? `var op=instance.createTableOperator('Update','${prefix}_TASK');
              op.addKeyValue('YEAR','2026'); op.addKeyValue('OWNER','A'); op.addKeyValue('SEQ','1');
              op.setValueOf('COST',${writeCase === 'local SQL range update excludes the offered row' ? 0 : 3});`
                  : `var op=instance.createTableOperator('Update','${prefix}_NOTE');
              op.addKeyValue('DAY','${writeCase === 'reference lookup update includes hidden row' ? '2026-10-02' : '2026-10-01'}'); op.addKeyValue('REF','A');
              op.setValueOf('TEXT','${writeCase === 'reference lookup update includes hidden row' ? 'visible' : 'hidden'}');`;
        if (writeCase === 'unrelated header AR rule') {
          const unrelated = newFunction(prefix + '_UNRELATED_HEADER', document.tables[0]!, 'XF100');
          unrelated.scripts.push(
            script("throw Error('unrelated header reader ran')", 'AR'),
            script("throw Error('unrelated header reader ran')", 'BR'),
          );
          document.functions.push(unrelated);
        }
        owner.scripts.push(
          script(
            `if(${prefix}_PROJECT_TITLE.value==='child' && session.getAttribute('checkSelfWrite')!=='done'){
              session.setAttribute('checkSelfWrite','done');
              ${write}
              if(op.execute()!==1) throw Error('CHECK header update failed');
            }`,
            'BU',
            'AR()',
          ),
        );
      },
      '',
      true,
    );
    try {
      const visibleDay = '2026-10-01';
      const hiddenDay = '2026-10-02';
      for (const [day, text] of [
        [visibleDay, 'visible'],
        [hiddenDay, 'hidden'],
      ] as const)
        f.store.writeApplicationRecord(f.id, prefix + '_NOTE_EDIT', 'create', {
          definitionRevision: 1,
          values: {
            DAY: day,
            REF: 'A',
            TEXT: text,
            ...(writeCase === 'reference range update keeps the offered row'
              ? { RANK: day === visibleDay ? '2' : '0' }
              : {}),
          },
        });
      const task = f.store.applicationRecord(f.id, prefix + '_TASK_EDIT', {
        YEAR: '2026',
        OWNER: 'A',
        SEQ: '1',
      });
      f.store.writeApplicationRecord(f.id, prefix + '_TASK_EDIT', 'update', {
        definitionRevision: 1,
        key: task.key,
        revision: task.revision,
        values: {
          LOOKUP: visibleDay,
          ...([
            'local SQL range update keeps the offered row',
            'local SQL range update excludes the offered row',
          ].includes(writeCase)
            ? { COST: '2' }
            : {}),
        },
      });
      f.store.writeApplicationRecord(f.id, prefix + '_TASK_EDIT', 'create', {
        definitionRevision: 1,
        values: {
          YEAR: '2026',
          OWNER: 'A',
          SEQ: '2',
          LABEL: 'hidden detail',
          LOOKUP: hiddenDay,
          ...([
            'local SQL range update keeps the offered row',
            'local SQL range update excludes the offered row',
          ].includes(writeCase)
            ? { COST: '0' }
            : {}),
        },
      });

      delete f.session().unrelatedLookupAR;
      const state = await f.start();
      if (writeCase === 'unrelated reference-target AR rule')
        expect(f.session().unrelatedLookupAR).toBeUndefined();
      expect(f.dialog(state).snapshot.rows.map((row) => row.key.SEQ)).toEqual(['1']);
      const checkInput = f.input(state, 'child');
      checkInput.offerRevision = f.dialog(state).snapshot.offerRevision;
      checkInput.rows[0]!.values = {
        ...checkInput.rows[0]!.values,
        LABEL: 'CHECK draft',
      };
      const checked = await f.reply(state, { action: 'check', aggregate: checkInput });
      const checkedDialog = f.dialog(checked);
      expect(checkedDialog.message).toBe('入力内容を確認しました。まだ保存していません。');
      if (writeCase === 'unrelated reference-target AR rule')
        expect(f.session().unrelatedLookupAR).toBeUndefined();
      expect(checkedDialog.snapshot.rows.map((row) => row.key.SEQ)).toEqual(['1']);
      expect(checkedDialog.input?.rows.map((row) => row.key?.SEQ)).toEqual(['1']);
      expect(checkedDialog.input?.rows[0]?.values.LABEL).toBe('CHECK draft');
      expect(f.raw().tables[1]).toHaveLength(2);

      const draft = checkedDialog.input!;
      const saved = await f.reply(checked, {
        action: 'save',
        aggregate: {
          ...draft,
          offerRevision: checkedDialog.snapshot.offerRevision,
          revision: checkedDialog.snapshot.revision,
          header: { ...draft.header, TITLE: 'saved after CHECK' },
        },
      });
      expect(saved.status, saved.error).toBe('completed');
      const savedRows = f.raw().tables[1];
      expect(savedRows).toHaveLength(2);
      expect(savedRows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ SEQ: 1, LABEL: 'CHECK draft' }),
          expect.objectContaining({ SEQ: 2, LABEL: 'hidden detail' }),
        ]),
      );
      expect(
        f.store.applicationRecord(f.id, prefix + '_PROJECT_EDIT', {
          TENANT: '2026',
          CODE: 'A',
        }).values[prefix + '_PROJECT.TITLE'],
      ).toBe('saved after CHECK');
    } finally {
      await f.store.closeExecutions();
      rmSync(f.store.root, { recursive: true, force: true });
    }
  },
);

// Pinned XeadDriver 6c077773b74c6d7dbcc253835cf8d347e4ffb1ef, XF310.java:1681–1723,
// 8768–8827: SAVE updates current displayed rows with key/update-counter predicates; absent rows are not deleted.
test.each(['insert', 'delete'] as const)(
  'retained XF310 CHECK keeps the original offered rows after a self detail %s',
  async (operation) => {
    const prefix = operation === 'insert' ? 'CheckDetailInsert' : 'CheckDetailDelete';
    const write =
      operation === 'insert'
        ? `var op=instance.createTableOperator('Insert','${prefix}_TASK');
           op.setValueOf('YEAR','2026'); op.setValueOf('OWNER','A'); op.setValueOf('SEQ','2');
           op.setValueOf('LABEL','CHECK inserted detail');`
        : `var op=instance.createTableOperator('Delete','${prefix}_TASK');
           op.addKeyValue('YEAR','2026'); op.addKeyValue('OWNER','A'); op.addKeyValue('SEQ','1');`;
    const f = aggregateSetup(
      prefix,
      (definition) => {
        definition.documents[0]!.functions.find((fn) => fn.type === 'XF310')!.scripts.push(
          script(
            `if(${prefix}_PROJECT_TITLE.value==='child' && session.getAttribute('checkMembershipWrite')!=='done'){
                session.setAttribute('checkMembershipWrite','done');
                ${write}
                if(op.execute()!==1) throw Error('CHECK detail membership write failed');
              }`,
            'BU',
            'AR()',
          ),
        );
      },
      '',
      true,
    );
    try {
      const state = await f.start();
      const snapshot = f.dialog(state).snapshot;
      const input = f.input(state, 'child');
      input.offerRevision = snapshot.offerRevision;
      input.rows[0]!.values = {
        YEAR: '2026',
        OWNER: 'A',
        SEQ: '1',
        LABEL: 'draft before CHECK',
      };
      const checked = await f.reply(state, { action: 'check', aggregate: input });
      const dialog = f.dialog(checked);
      expect(dialog.message).toBe('入力内容を確認しました。まだ保存していません。');
      expect(f.raw().tables[1]).toHaveLength(operation === 'insert' ? 2 : 0);
      expect(dialog.snapshot.rows).toHaveLength(1);
      if (operation === 'insert') {
        const saved = await f.reply(checked, {
          action: 'save',
          aggregate: {
            ...dialog.input!,
            offerRevision: dialog.snapshot.offerRevision,
            revision: dialog.snapshot.revision,
          },
        });
        expect(saved.status, saved.error).toBe('completed');
        const rows = f.raw().tables[1];
        expect(rows).toHaveLength(2);
        expect(rows).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ SEQ: 1, LABEL: 'draft before CHECK' }),
            expect.objectContaining({ SEQ: 2, LABEL: 'CHECK inserted detail' }),
          ]),
        );
      } else {
        const refused = await f.reply(checked, {
          action: 'save',
          aggregate: {
            ...dialog.input!,
            offerRevision: dialog.snapshot.offerRevision,
            revision: dialog.snapshot.revision,
          },
        });
        expect(refused.status, refused.error).toBe('waiting');
        expect(f.dialog(refused).message).toBe(
          '見出しまたは明細が別の画面で変更されています。入力は保持しています。最新版を確認してください。',
        );
        expect(f.raw().tables[1]).toHaveLength(0);
        const reloaded = await f.reply(refused, { action: 'aggregateReload' });
        expect(f.dialog(reloaded).snapshot.rows).toHaveLength(0);
        expect(f.dialog(reloaded).operations?.save).toBe(true);
      }
    } finally {
      await f.store.closeExecutions();
      rmSync(f.store.root, { recursive: true, force: true });
    }
  },
);

// Pinned XeadDriver 6c077773b74c6d7dbcc253835cf8d347e4ffb1ef, XF310.java:1894–1935,
// 2161–2195, 2269–2271: header DELETE consumes only explicitly removed rows before deleting the header.
test('retained XF310 CHECK self-insert follows header DELETE queue semantics without an enforced reference', async () => {
  const prefix = 'CheckDeleteAfterSelfInsert';
  const f = aggregateSetup(
    prefix,
    (definition) => {
      definition.documents[0]!.tables.find(
        (table) => table.id === prefix + '_TASK',
      )!.references[0]!.enforce = false;
      const edit = definition.documents[0]!.functions.find((fn) => fn.type === 'XF310')!;
      edit.buttons.push({ caption: '削除', action: 'DELETE' });
      edit.scripts.push(
        script(
          `if(${prefix}_PROJECT_TITLE.value==='child' && session.getAttribute('checkInsertForDelete')!=='done'){
              session.setAttribute('checkInsertForDelete','done');
              var op=instance.createTableOperator('Insert','${prefix}_TASK');
              op.setValueOf('YEAR','2026'); op.setValueOf('OWNER','A'); op.setValueOf('SEQ','2');
              op.setValueOf('LABEL','CHECK inserted detail');
              if(op.execute()!==1) throw Error('CHECK detail insert failed');
            }`,
          'BU',
          'AR()',
        ),
      );
    },
    '',
    true,
  );
  try {
    const state = await f.start();
    const checkInput = f.input(state, 'child');
    checkInput.offerRevision = f.dialog(state).snapshot.offerRevision;
    const checked = await f.reply(state, { action: 'check', aggregate: checkInput });
    const checkedDialog = f.dialog(checked);
    expect(checkedDialog.snapshot.rows).toHaveLength(1);
    expect(f.raw().tables[1]).toHaveLength(2);

    const deletion = f.input(checked, 'delete');
    const confirmation = await f.reply(checked, { action: 'delete', aggregate: deletion });
    expect(confirmation.pending!.dialog.title).toBe('見出し削除の確認');
    const deleted = await f.reply(confirmation, { choice: 0 });
    expect(deleted.status, deleted.error).toBe('completed');
    expect(f.raw().tables[0]).toHaveLength(0);
    expect(f.raw().tables[1]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ SEQ: 1, LABEL: 'before' }),
        expect.objectContaining({ SEQ: 2, LABEL: 'CHECK inserted detail' }),
      ]),
    );
  } finally {
    await f.store.closeExecutions();
    rmSync(f.store.root, { recursive: true, force: true });
  }
});

test.each(['insert', 'delete'] as const)(
  'retained XF310 CHECK %s rolled back by a child keeps the original aggregate usable',
  async (operation) => {
    const prefix = operation === 'insert' ? 'CheckRolledBackInsert' : 'CheckRolledBackDelete';
    const f = aggregateSetup(
      prefix,
      (definition) => {
        const document = definition.documents[0]!;
        const child = newFunction(prefix + '_Child', document.tables[2]!, 'XF000');
        child.table = '';
        child.scripts = [script('instance.rollback();')];
        document.functions.push(child);
        const write =
          operation === 'insert'
            ? `var op=instance.createTableOperator('Insert','${prefix}_TASK');
               op.setValueOf('YEAR','2026'); op.setValueOf('OWNER','A'); op.setValueOf('SEQ','2');
               op.setValueOf('LABEL','rolled back');`
            : `var op=instance.createTableOperator('Delete','${prefix}_TASK');
               op.addKeyValue('YEAR','2026'); op.addKeyValue('OWNER','A'); op.addKeyValue('SEQ','1');`;
        document.functions
          .find((fn) => fn.type === 'XF310')!
          .scripts.push(
            script(
              `if(${prefix}_PROJECT_TITLE.value==='child'){
                ${write}
                if(op.execute()!==1) throw Error('CHECK detail write failed');
                instance.callFunction('${child.id}');
              }`,
              'BU',
              'AR()',
            ),
          );
      },
      '',
      true,
    );
    try {
      const state = await f.start();
      const before = f.dialog(state).snapshot;
      const input = f.input(state, 'child');
      input.offerRevision = before.offerRevision;
      input.rows[0]!.values = { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before' };
      const checked = await f.reply(state, { action: 'check', aggregate: input });
      const dialog = f.dialog(checked);
      expect(dialog.message).toBe('入力内容を確認しました。まだ保存していません。');
      expect(dialog.snapshot.rows.map((row) => row.key)).toEqual(before.rows.map((row) => row.key));
      expect(f.raw().tables[1]).toHaveLength(1);
      const saved = await f.reply(checked, {
        action: 'save',
        aggregate: {
          ...dialog.input!,
          offerRevision: dialog.snapshot.offerRevision,
          revision: dialog.snapshot.revision,
        },
      });
      expect(saved.status, saved.error).toBe('completed');
      expect(f.raw().tables[1]).toHaveLength(1);
    } finally {
      await f.store.closeExecutions();
      rmSync(f.store.root, { recursive: true, force: true });
    }
  },
);

test('retained XF310 CHECK rejects an independent header edit made before its rules', async () => {
  const prefix = 'CheckSelfWriteBeforeConcurrent';
  const f = aggregateSetup(
    prefix,
    (definition) => {
      definition.documents[0]!.functions.find((fn) => fn.type === 'XF310')!.scripts.push(
        script(
          `if(${prefix}_PROJECT_TITLE.value==='child'){
              session.setAttribute('checkRuleRan','yes');
              var op=instance.createTableOperator('Update','${prefix}_PROJECT');
              op.addKeyValue('TENANT','2026'); op.addKeyValue('CODE','A');
              op.setValueOf('TITLE','owner CHECK write');
              if(op.execute()!==1) throw Error('CHECK header update failed');
            }`,
          'BU',
          'AR()',
        ),
      );
    },
    '',
    true,
  );
  try {
    const state = await f.start();
    const offered = f.store.applicationRecord(f.id, prefix + '_PROJECT_EDIT', {
      TENANT: '2026',
      CODE: 'A',
    });
    f.store.writeApplicationRecord(
      f.id,
      prefix + '_PROJECT_EDIT',
      'update',
      {
        definitionRevision: 1,
        key: offered.key,
        revision: offered.revision,
        values: { TITLE: 'independent before CHECK' },
      },
      'concurrent-tab',
    );
    const checkInput = f.input(state, 'child');
    checkInput.offerRevision = f.dialog(state).snapshot.offerRevision;
    const rejected = await f.reply(state, { action: 'check', aggregate: checkInput });
    expect(rejected.status).toBe('waiting');
    expect(rejected.checkpointConflict?.message).toContain('Not committed; pending work retained');
    expect(f.raw().tables[0]).toMatchObject([{ TITLE: 'independent before CHECK' }]);
  } finally {
    await f.store.closeExecutions();
    rmSync(f.store.root, { recursive: true, force: true });
  }
});

test('retained XF310 CHECK keeps a suspended child writer conflict instead of rebasing it', async () => {
  const prefix = 'CheckSelfWriteSuspendedConcurrent';
  const f = aggregateSetup(
    prefix,
    (definition) => {
      const document = definition.documents[0]!;
      const child = newFunction(prefix + '_Child', document.tables[2]!, 'XF000');
      child.table = '';
      child.scripts = [
        script(
          `var d=session.getOptionDialog();d.addOption('Continue');d.request('CHECK suspended');`,
        ),
      ];
      document.functions.push(child);
      document.functions
        .find((fn) => fn.type === 'XF310')!
        .scripts.push(
          script(
            `if(${prefix}_PROJECT_TITLE.value==='child'){
              session.setAttribute('checkSuspended','yes');
              instance.callFunction('${child.id}');
              var op=instance.createTableOperator('Update','${prefix}_PROJECT');
              op.addKeyValue('TENANT','2026'); op.addKeyValue('CODE','A');
              op.setValueOf('TITLE','owner after child');
              if(op.execute()!==1) throw Error('CHECK header update failed');
            }`,
            'BU',
            'AR()',
          ),
        );
    },
    '',
    true,
  );
  try {
    const state = await f.start();
    const checkInput = f.input(state, 'child');
    checkInput.offerRevision = f.dialog(state).snapshot.offerRevision;
    const paused = await f.reply(state, { action: 'check', aggregate: checkInput });
    expect(paused.status).toBe('waiting');
    expect(paused.pending?.dialog.kind).toBe('option');
    const independent = f.store.applicationRecord(
      f.id,
      prefix + '_PROJECT_EDIT',
      { TENANT: '2026', CODE: 'A' },
      'concurrent-tab',
    );
    f.store.writeApplicationRecord(
      f.id,
      prefix + '_PROJECT_EDIT',
      'update',
      {
        definitionRevision: 1,
        key: independent.key,
        revision: independent.revision,
        values: { TITLE: 'independent during CHECK' },
      },
      'concurrent-tab',
    );
    const conflicted = await f.reply(paused, { choice: 0 });
    expect(conflicted.status).toBe('waiting');
    expect(conflicted.checkpointConflict?.message).toContain(
      'Not committed; pending work retained',
    );
    expect(f.raw().tables[0]).toMatchObject([{ TITLE: 'independent during CHECK' }]);
  } finally {
    await f.store.closeExecutions();
    rmSync(f.store.root, { recursive: true, force: true });
  }
});

test('retained XF310 CHECK save still rejects a concurrent header update', async () => {
  const prefix = 'CheckSelfWriteConcurrent';
  const f = aggregateSetup(
    prefix,
    (definition) => {
      definition.documents[0]!.functions.find((fn) => fn.type === 'XF310')!.scripts.push(
        script(
          `if(${prefix}_PROJECT_TITLE.value==='child' && session.getAttribute('checkSelfWrite')!=='done'){
              session.setAttribute('checkSelfWrite','done');
              var op=instance.createTableOperator('Update','${prefix}_PROJECT');
              op.addKeyValue('TENANT','2026'); op.addKeyValue('CODE','A');
              op.setValueOf('TITLE','CHECK self-write');
              if(op.execute()!==1) throw Error('CHECK header update failed');
            }`,
          'BU',
          'AR()',
        ),
      );
    },
    '',
    true,
  );
  try {
    const state = await f.start();
    const checkInput = f.input(state, 'child');
    checkInput.offerRevision = f.dialog(state).snapshot.offerRevision;
    const checked = await f.reply(state, { action: 'check', aggregate: checkInput });
    expect(f.dialog(checked).message).toBe('入力内容を確認しました。まだ保存していません。');
    const ownerWrite = f.store.applicationRecord(f.id, prefix + '_PROJECT_EDIT', {
      TENANT: '2026',
      CODE: 'A',
    });
    expect(ownerWrite.values[prefix + '_PROJECT.TITLE']).toBe('CHECK self-write');
    f.store.writeApplicationRecord(
      f.id,
      prefix + '_PROJECT_EDIT',
      'update',
      {
        definitionRevision: 1,
        key: ownerWrite.key,
        revision: ownerWrite.revision,
        values: { TITLE: 'concurrent edit' },
      },
      'concurrent-tab',
    );
    const concurrent = f.store.applicationRecord(
      f.id,
      prefix + '_PROJECT_EDIT',
      ownerWrite.key,
      'concurrent-tab',
    );
    expect(concurrent.values[prefix + '_PROJECT.TITLE']).toBe('concurrent edit');
    expect(f.raw().tables[0]).toMatchObject([{ TITLE: 'concurrent edit' }]);
    const rejected = await f.reply(checked, {
      action: 'save',
      aggregate: f.input(checked, 'save after concurrent edit'),
    });
    expect(rejected.status, rejected.error).toBe('waiting');
    expect(rejected.checkpointConflict?.message).toContain('Not committed; pending work retained');
    expect(f.raw().tables[0]).toMatchObject([{ TITLE: 'concurrent edit' }]);
    expect(
      f.store.applicationRecord(f.id, prefix + '_PROJECT_EDIT', ownerWrite.key, 'concurrent-tab')
        .revision,
    ).toBe(concurrent.revision);
  } finally {
    await f.store.closeExecutions();
    rmSync(f.store.root, { recursive: true, force: true });
  }
});

test.each([false, true])(
  'retained XF310 CHECK keeps real owner writes across readback and child rollback (child rollback=%s)',
  async (childRollback) => {
    const prefix = 'CheckPreviewChild' + (childRollback ? 'Rollback' : 'Normal');
    const rollbackId = prefix + '_Rollback';
    const f = aggregateSetup(
      prefix,
      (definition) => {
        const document = definition.documents[0]!;
        if (childRollback) {
          const rollback = newFunction(rollbackId, document.tables[0]!, 'XF000');
          rollback.table = '';
          rollback.scripts = [
            script("session.rollback(); instance.getReturnMap().put('RETURN_CODE','99');"),
          ];
          document.functions.push(rollback);
        }
        const writer = newFunction(prefix + '_Writer', document.tables[0]!, 'XF000');
        writer.table = '';
        writer.scripts = [script(`${note(prefix, 2)}session.setAttribute('child','saved');`)];
        document.functions.push(writer);
        document.functions
          .find((fn) => fn.type === 'XF310')!
          .scripts.push(
            script(
              `if (${prefix}_PROJECT_TITLE.value==='child') {
                ${childRollback ? `${note(prefix, 1)} session.executeFunction('${rollbackId}',instance.getParmMap());` : ''}
                ${note(prefix, 3)}
                var ownerRead=instance.createTableOperator("SELECT TEXT FROM ${prefix}_NOTE WHERE DAY='2026-10-03' AND REF='A'");
                if(!ownerRead.next() || ownerRead.getValueOf('TEXT')!=='note 3') throw Error('owner insert not visible');
                var ev=instance.createTableEvaluator('${prefix}_NOTE');
                ev.setValueOf('${prefix}_NOTE_DAY','2026-10-04');
                ev.setValueOf('${prefix}_NOTE_REF','A');
                ev.setValueOf('${prefix}_NOTE_TEXT','evaluator write');
                if(ev.insert()!==1) throw Error('evaluator insert failed');
                var evaluatorRead=instance.createTableOperator("SELECT TEXT FROM ${prefix}_NOTE WHERE DAY='2026-10-04' AND REF='A'");
                if(!evaluatorRead.next() || evaluatorRead.getValueOf('TEXT')!=='evaluator write') throw Error('evaluator write not visible');
                session.executeFunction('${writer.id}',instance.getParmMap());
              }`,
              'BU',
              'AR()',
            ),
          );
      },
      '',
      true,
    );
    try {
      const before = f.raw();
      const state = await f.start();
      const aggregate = f.input(state, 'child');
      aggregate.offerRevision = f.dialog(state).snapshot.offerRevision;
      const checked = await f.reply(state, { action: 'check', aggregate });
      expect(f.dialog(checked).message).toBe('入力内容を確認しました。まだ保存していません。');
      expect(checked.commits).toBe(1);
      const after = f.raw();
      expect(after.tables[0]).toEqual(before.tables[0]);
      expect(after.tables[1]).toEqual(before.tables[1]);
      expect(after.tables[2]).toHaveLength(3);
      expect(after.tables[2]).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ TEXT: 'note 2' }),
          expect.objectContaining({ TEXT: 'note 3' }),
          expect.objectContaining({ TEXT: 'evaluator write' }),
        ]),
      );
      expect(after.tables[2]).not.toContainEqual(expect.objectContaining({ TEXT: 'note 1' }));
      expect(f.session().child).toBe('saved');
    } finally {
      await f.store.closeExecutions();
      rmSync(f.store.root, { recursive: true, force: true });
    }
  },
);

test.each([
  [false, 'syntax'],
  [true, 'syntax'],
  [false, 'unique'],
  [true, 'unique'],
] as const)('3b r1 registered XF310 Evaluator: imported=%s %s', async (imported, mode) => {
  const prefix = 'EVREGISTERED';
  const note = prefix + '_NOTE',
    aggregate = prefix + '_BATCH',
    rootId = prefix + '_Root';
  const fault = mode === 'syntax';
  const statement = (day: string, value: string) =>
    `instance.createTableOperator("INSERT INTO ${note} (DAY,REF,TEXT) VALUES ('2026-10-${day}','A','${value}')").execute()`;
  let definition = headerDetailFixture(prefix);
  let document = definition.documents[0]!;
  const root = newFunction(rootId, document.tables[0]!, 'XF000');
  root.scripts = [
    script(`
    if(${statement('01', 'P')}!==1) throw Error('prefix'); instance.commit();
    if(${statement('02', 'A')}!==1) throw Error('A');
    const result=session.executeFunction('${aggregate}',null);
    instance.returnMap.put('COUNT',result.get('COUNT'));
    instance.returnMap.put('MARKER',result.get('MARKER'));
    if(${statement('04', 'B')}!==1) throw Error('B'); instance.commit();
  `),
  ];
  document.functions.push(root);
  document.tables.find(({ id }) => id === note)!.scripts = [
    ...(fault ? [script("ev.evalScript('dynamic BC','var x = ;');", 'BC', 'BR()')] : []),
    script("instance.returnMap.put('AC','unexpected');", 'AC'),
  ];
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: prefix,
      files: [
        {
          name: 'evaluator.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
        },
      ],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map(({ document, tree }) => [document.id, tree])),
    );
    document = definition.documents[0]!;
  }
  const dir = mkdtempSync(join(tmpdir(), 'xtea-xf310-evaluator-r1-'));
  const store = new ProjectStore(dir);
  try {
    const projectId = store.create({ name: prefix }).id;
    store.saveApplication(projectId, 0, definition);
    store.applyApplication(projectId, 1, document.id);
    const path = join(dir, projectId, 'data.sqlite3');
    using db = openDatabase(path);
    using observer = new DatabaseSync(path, { readOnly: true });
    const table = quote(physicalTable(db, document.id, note));
    db.exec(`CREATE UNIQUE INDEX ev_registered_unique ON ${table} (TEXT)`);
    const session = newRuntimeSession(db, document, 1);
    bindSession(db, session, document);
    const identity = {
      projectId,
      sessionId: session.id,
      definitionId: document.id,
      definitionRevision: 1,
    };
    const workspace = testApplicationWorkspacePort(db, identity);
    const tx = new ApplicationTransactionCoordinator(workspace.port, identity);
    const notices: string[] = [];
    const unbind = bindRuntimeOperatorStatements(db, (message) => notices.push(message));
    const image = (view: DatabaseSync) => ({
      rows: view.prepare(`SELECT DAY,TEXT FROM ${table} ORDER BY DAY`).all(),
      audit: view
        .prepare(
          'SELECT function_id,operation,before_json,after_json FROM xtea_app_history ORDER BY rowid',
        )
        .all(),
      versions: view
        .prepare('SELECT record_key,token FROM xtea_app_versions ORDER BY record_key')
        .all(),
    });
    let prior: ReturnType<typeof image> | undefined;
    let closeSignals = 0;
    try {
      const run = new BorrowedXf000Execution(
        {
          document,
          coordinator: tx,
          classifyOperator: classifyTableOperatorConstruction,
          authorize: () => {},
          childAdapters: {
            XF310: (fn, { owner }, _input, _transfer, register) => {
              prior = image(observer);
              const before = tx.manual(owner, image);
              expect(before.rows).toEqual([...prior.rows, { DAY: '2026-10-02', TEXT: 'A' }]);
              const receiver = new OwnerClose(
                'XF310',
                (signal) => {
                  closeSignals++;
                  expect(signal).toMatchObject({
                    origin: 'native-catch',
                    error: { message: expect.stringContaining('dynamic BC: Unexpected token') },
                  });
                  expect(tx.manual(owner, image)).toEqual(prior);
                },
                { coordinator: tx, owner },
              );
              const { rules } = register(receiver);
              rules.run(
                [
                  script(`
            var ev=instance.createTableEvaluator('${note}');
            ev.setValueOf('${note}_DAY','2026-10-03');
            ev.setValueOf('${note}_REF','A'); ev.setValueOf('${note}_TEXT','A');
            instance.returnMap.put('COUNT',ev.insert());
            instance.returnMap.put('MARKER',true);
          `),
                ],
                'registered XF310 Evaluator',
              );
              const maps = rules.snapshotMaps(true);
              expect(maps.returnMap).toEqual({
                RETURN_CODE: fault ? '99' : '00',
                COUNT: fault ? 0 : -1,
                MARKER: true,
              });
              expect(tx.manual(owner, image)).toEqual(fault ? prior : before);
              expect(image(observer)).toEqual(prior);
              expect(fn.id).toBe(aggregate);
              return { ...maps, normalErrorReturn: fault };
            },
          },
        },
        rootId,
      );
      const result = await run.start();
      expect(result, result.kind === 'failed' ? result.error.message : '').toMatchObject({
        kind: 'returned',
        diagnostics: [],
        result: { returnMap: { COUNT: fault ? 0 : -1, MARKER: true } },
        logs: fault ? [] : [expect.stringContaining('unique')],
      });
      expect(notices).toEqual([]);
      expect(closeSignals).toBe(fault ? 1 : 0);
      expect(workspace.calls).toEqual([
        'commit',
        'rebase',
        ...(fault ? ['rewind'] : []),
        'commit',
        'rebase',
      ]);
      expect(result.receipts).toEqual(workspace.receipts);
      expect(result.receipts.map(({ auditRows }) => auditRows)).toEqual([1, fault ? 1 : 2]);
      const final = image(observer);
      expect(final.rows).toEqual([
        { DAY: '2026-10-01', TEXT: 'P' },
        ...(!fault ? [{ DAY: '2026-10-02', TEXT: 'A' }] : []),
        { DAY: '2026-10-04', TEXT: 'B' },
      ]);
      expect(final.audit.slice(0, 1)).toEqual(prior!.audit);
      expect(
        final.audit.slice(1).map(({ function_id, operation, before_json, after_json }) => ({
          function_id,
          operation,
          before: JSON.parse(String(before_json)),
          after: JSON.parse(String(after_json)),
        })),
      ).toEqual(
        (fault
          ? [['04', 'B']]
          : [
              ['02', 'A'],
              ['04', 'B'],
            ]
        ).map(([day, text]) => ({
          function_id: rootId,
          operation: 'operator-insert',
          before: { table: note, rows: [] },
          after: {
            table: note,
            rows: [{ DAY: `2026-10-${day}`, REF: 'A       ', TEXT: text, UPDCOUNTER: '0' }],
          },
        })),
      );
      expect(final.versions).toEqual([
        ...prior!.versions,
        ...(!fault ? [{ record_key: '["2026-10-02"]', token: expect.any(String) }] : []),
        { record_key: '["2026-10-04"]', token: expect.any(String) },
      ]);
      expect(image(db)).toEqual(final);
      expect(await run.start()).toBe(result);
    } finally {
      unbind();
    }
  } finally {
    await store.closeExecutions();
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const imported of [false, true])
  for (const ending of [
    'open',
    'closing',
    'field error open',
    'field error closing',
    'explicit child',
    'automatic conflict',
    'wrong CHECK callback child',
    'input refusal',
    'recovery',
    'rule fault',
    'rule fault + ordinary getter',
    'rule fault + terminal getter',
    'terminal getter',
  ] as const)
    test(`4c retained XF310 CHECK ${ending}, imported=${imported}`, async () => {
      const prefix = 'CheckTail';
      let definition = headerDetailFixture(prefix);
      let document = definition.documents[0]!;
      const fnId = prefix + '_BATCH';
      const headerId = prefix + '_PROJECT';
      const detailId = prefix + '_TASK';
      const noteId = prefix + '_NOTE';
      const rootId = prefix + '_Root';
      const childId = prefix + '_Rewind';
      const commitId = prefix + '_Commit';
      const key = { TENANT: '2026', CODE: 'A' };
      const fieldError = ending.startsWith('field error');
      const inputRefusal = ending === 'input refusal';
      const nativeClose = ending.endsWith('closing');
      const bodyFault = ending.startsWith('rule fault');
      const terminalGetter = ending.endsWith('terminal getter');
      const recoveryGetter = ending.startsWith('rule fault +');
      const start = (id: string, text: string) => {
        const fn = newFunction(id, document.tables[0]!, 'XF000');
        fn.scripts = [script(text)];
        document.functions.push(fn);
      };
      start(
        rootId,
        `const result=session.executeFunction('${fnId}',instance.getParmMap());
        instance.getReturnMap().put('CHECK_CODE',result.get('RETURN_CODE'));
        if (result.containsKey('RECOVERY_SAW_B')) instance.getReturnMap().put('RECOVERY_SAW_B',result.get('RECOVERY_SAW_B'));
        session.setAttribute('caller','resumed');`,
      );
      start(
        childId,
        `${ending === 'explicit child' ? "session.rollback(); instance.getReturnMap().put('RETURN_CODE','99');" : 'instance.setErrorAndCloseFunction();'}
        instance.getReturnMap().put('AFTER_REWIND',true);`,
      );
      start(commitId, `instance.commit(); session.setAttribute('explicit','resumed');`);
      document.tables[0]!.scripts = [
        script(
          `
        if (${headerId}_TITLE.getValue()==='checked') {
          instance.getReturnMap().put('RETURN_CODE',instance.setStatusMessage('child'));
          ${nativeClose ? "instance.setErrorAndCloseFunction(); instance.getReturnMap().put('RETURN_CODE','00');" : ''}
          instance.getReturnMap().put('HEADER_DONE',true);
        }`,
          'BU',
          'AR()',
        ),
        script(
          `
        if (${headerId}_TITLE.getValue()==='checked') {
          instance.setStatusMessage('summary');
          instance.getReturnMap().put('SUMMARY_DONE',true);
          ${
            recoveryGetter || terminalGetter
              ? `Object.defineProperty(${headerId}_TITLE,'warning',{get(){
            ${
              recoveryGetter
                ? `const read=instance.createTableOperator('Select','${noteId}');
              read.addKeyValue('DAY','2026-10-02');
              instance.getReturnMap().put('RECOVERY_SAW_B',read.next());`
                : ''
            }
            ${terminalGetter ? "try { instance.commit(); } catch(e) {} return '';" : "throw Error('ordinary CHECK recovery getter');"}
          }});`
              : ''
          }
          ${bodyFault ? "throw Error('native CHECK rule fault');" : ''}
        }`,
          'BU',
          'AS()',
        ),
      ];
      document.tables[1]!.scripts = [
        script(
          `
        if (${headerId}_TITLE.getValue()==='checked') {
          instance.setStatusMessage('detail');
          ${fieldError ? `${detailId}_LABEL.setError('native CHECK field error');` : ''}
        }`,
          'BU',
          'AR()',
        ),
      ];
      if (imported) {
        const { bundle, sources } = importLegacyFiles({
          name: prefix,
          files: [
            {
              name: 'check.xeaf',
              base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
            },
          ],
        });
        definition = applicationFromLegacy(
          bundle,
          Object.fromEntries(sources.map(({ document, tree }) => [document.id, tree])),
        );
        document = definition.documents[0]!;
      }
      const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-check-tail-')));
      let cleanup: (() => void) | undefined;
      try {
        const id = store.create({ name: prefix }).id;
        store.saveApplication(id, 0, definition);
        store.applyApplication(id, 1, document.id);
        store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
          definitionRevision: 1,
          values: { ...key, TITLE: 'before' },
        });
        store.writeApplicationRecord(id, prefix + '_TASK_EDIT', 'create', {
          definitionRevision: 1,
          values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before' },
        });
        const path = join(store.root, id, 'data.sqlite3');
        const db = openDatabase(path);
        const observer = new DatabaseSync(path, { readOnly: true });
        cleanup = () => {
          observer.close();
          db.close();
        };
        const session = newRuntimeSession(db, document, 1);
        bindSession(db, session, document);
        const identity = {
          sessionId: session.id,
          projectId: id,
          definitionId: document.id,
          definitionRevision: 1,
        };
        const snapshot = (view: DatabaseSync) => ({
          tables: [headerId, detailId, noteId].map((table) =>
            view
              .prepare(
                'SELECT * FROM ' + quote(physicalTable(view, document.id, table)) + ' ORDER BY 1,2',
              )
              .all(),
          ),
          audit: view.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
          versions: view
            .prepare(
              'SELECT table_id,record_key,token FROM xtea_app_versions ORDER BY table_id,record_key',
            )
            .all(),
        });
        const durable = snapshot(observer);
        let trialRows: ReturnType<typeof snapshot> | undefined;
        const workspace = testApplicationWorkspacePort(db, identity, (scratch) => {
          trialRows = snapshot(scratch);
        });
        const tx = new ApplicationTransactionCoordinator(workspace.port, identity);
        const trace: string[] = [];
        let projected = 0;
        let caughtBody: string | undefined;
        let pendingB: ReturnType<typeof snapshot> | undefined;
        const run = new BorrowedXf000Execution(
          {
            document,
            coordinator: tx,
            classifyOperator: classifyTableOperatorConstruction,
            authorize: () => {},
            childAdapters: {
              XF310: async (fn, { owner }, _parameters, _transfer, registerCheck) => {
                let closing = false;
                const receiver = new OwnerClose(
                  'XF310',
                  (signal) => {
                    closing = true;
                    if (signal.origin === 'native-catch') {
                      caughtBody = signal.error.message;
                      expect(tx.manual(owner, snapshot)).toEqual(durable);
                    }
                  },
                  { coordinator: tx, owner },
                );
                const { rules, run: check, close } = registerCheck(receiver);
                const live = () => tx.manual(owner, snapshot);
                const insert = (day: string, text: string) =>
                  tx.manual(owner, (view) =>
                    expect(
                      executeTableOperator(
                        view,
                        document,
                        {
                          operation: 'insert',
                          table: noteId,
                          keys: [],
                          order: '',
                          fields: '',
                          distinct: false,
                          sqlConstructor: true,
                          sqlText: `INSERT INTO ${noteId} (DAY,REF,TEXT) VALUES ('2026-10-${day}','A','${text}')`,
                        },
                        fn.id,
                      ),
                    ).toBe(1),
                  );
                const writeB = () => {
                  expect(live()).toEqual(durable);
                  insert('02', 'B');
                  pendingB = live();
                };
                let control: Parameters<Parameters<typeof check>[0]['validate']>[0] | undefined;
                try {
                  // 4c registers the retained tail, not new table-rule VM dispatch.
                  // A fixture hook calls the real 2c child from the original BU turn.
                  await rules.enableAsync(async ({ action, args }) => {
                    expect(action).toBe('status');
                    const phase = String(args[0]);
                    trace.push(phase);
                    const dispatch = control!;
                    if (phase === 'child') {
                      expect(live().tables[2]).toMatchObject([{ TEXT: 'A' }]);
                      const before = tx.activeEpoch(owner);
                      const child = await dispatch.callXf000(childId);
                      expect(child.returnMap).toMatchObject({
                        RETURN_CODE: '99',
                        AFTER_REWIND: true,
                      });
                      expect(tx.activeEpoch(owner)).not.toBe(before);
                      expect(live()).toEqual(durable);
                      expect(snapshot(observer)).toEqual(durable);
                      if (inputRefusal) writeB(); // Header BU ran before the missing-row preflight.
                      // 2c tests the actual adoption/alias wire. Leave its code in
                      // the parent CHECK's real Map without setting the parent's flag.
                      return child.returnMap.RETURN_CODE;
                    }
                    if (phase === 'detail') {
                      writeB();
                      return null;
                    }
                    expect(phase).toBe('summary');
                    expect(live()).toEqual(pendingB);
                    expect(snapshot(observer)).toEqual(durable);
                    if (ending === 'explicit child') await dispatch.callXf000(commitId);
                    if (ending === 'automatic conflict') workspace.conflicts.remaining = 1;
                    if (ending === 'wrong CHECK callback child')
                      await dispatch.callXf000(prefix + '_NOTE_EDIT');
                    return null;
                  });
                  const loaded = await loadAggregateAsync(db, rules, fn.id, key);
                  const retained = new AggregateFrame(db, fn.id, key, { rules, snapshot: loaded });
                  insert('01', 'A');
                  const input: AggregateWrite = {
                    definitionRevision: loaded.definitionRevision,
                    revision: loaded.revision,
                    key,
                    header: { TITLE: 'checked' },
                    rows: inputRefusal
                      ? []
                      : loaded.rows.map((row) => ({
                          operation: 'update',
                          key: row.key,
                          revision: row.revision,
                          values: { LABEL: 'draft label' },
                        })),
                  };
                  const checked = await check({
                    isClosing: () => closing,
                    validate: async (controls) => {
                      control = controls;
                      await controls.validateAggregate(retained, input);
                      if (ending !== 'open') return;
                      // Exercise the optional physical probe before the native tail,
                      // with detached edits against the post-rewind borrowed view.
                      const header: PreparedWrite = {
                        table: document.tables[0]!,
                        fn,
                        operation: 'update',
                        event: 'U',
                        before: { ...loaded.header, values: { ...key, TITLE: 'before' } },
                        values: { ...key, TITLE: 'checked' },
                        scope: {},
                        scopeWrites: {},
                      };
                      expect(
                        planApplicationAggregateTrial(
                          tx,
                          owner,
                          document,
                          header,
                          [],
                        ).probeConstraints(),
                      ).toEqual({ kind: 'validated' });
                      expect(trialRows!.tables[0]).toMatchObject([{ TITLE: 'checked' }]);
                      expect(trialRows!.tables[2]).toEqual(live().tables[2]);
                      expect(live()).toEqual(pendingB);
                    },
                    offer: () => {
                      projected++;
                      if (ending === 'recovery')
                        throw new StorageError('ordinary recovery refusal', 422);
                      return retained.restore();
                    },
                  });
                  expect(checked.kind).toBe(
                    nativeClose || bodyFault
                      ? 'closed'
                      : fieldError || inputRefusal || ending === 'recovery'
                        ? 'refused'
                        : 'checked',
                  );
                  if (checked.kind === 'closed') return checked.result;
                  if (checked.kind === 'checked') {
                    expect(checked.offer.header.values[headerId + '.TITLE']).toBe('checked');
                    expect(checked.offer.rows[0]!.values[detailId + '.LABEL']).toBe('draft label');
                  } else
                    expect(checked.error.message).toBe(
                      fieldError
                        ? 'native CHECK field error'
                        : inputRefusal
                          ? '読み込んだ明細が不足しています。削除する行は削除として指定してください。'
                          : 'ordinary recovery refusal',
                    );
                  return { ...rules.snapshotMaps(true), normalErrorReturn: true };
                } finally {
                  close();
                }
              },
            },
          },
          rootId,
        );
        let outcome = await run.start();
        if (ending === 'automatic conflict') {
          expect(outcome.kind).toBe('merge-conflict');
          if (outcome.kind !== 'merge-conflict') throw Error('missing conflict');
          expect(outcome.receipts).toEqual([]);
          expect(snapshot(db)).toEqual(pendingB);
          expect(snapshot(observer)).toEqual(durable);
          expect(session.attributes.caller).toBeUndefined();
          expect(await run.start()).toBe(outcome);
          outcome = await run.retryCheckpoint('CHECK retry', outcome.conflict);
        }
        const failed = ending === 'wrong CHECK callback child' || terminalGetter;
        const diagnostics = bodyFault ? [expect.stringContaining('native CHECK rule fault')] : [];
        expect(outcome.diagnostics).toEqual(diagnostics);
        if (bodyFault) expect(caughtBody).toContain('native CHECK rule fault');
        else expect(caughtBody).toBeUndefined();
        if (failed) {
          expect(outcome.kind).toBe('failed');
          if (outcome.kind !== 'failed') throw Error('expected terminal CHECK');
          expect(isTerminalHostError(outcome.error)).toBe(true);
          if (ending === 'wrong CHECK callback child')
            expect(outcome.error.message).toContain(
              'Retained CHECK host callback requires an XF000 child',
            );
          if (terminalGetter) expect(outcome.error.message).toContain('commit');
          if (recoveryGetter)
            expect(workspace.calls.slice(-3)).toEqual(['rewind', 'trial', 'discard']);
          expect(session.attributes.caller).toBeUndefined();
        } else {
          if (outcome.kind === 'failed') throw outcome.error;
          expect(outcome).toMatchObject({
            kind: 'returned',
            result: { returnMap: { CHECK_CODE: nativeClose ? '00' : '99' } },
          });
          if (recoveryGetter) {
            expect(outcome.kind === 'returned' && outcome.result.returnMap.RECOVERY_SAW_B).toBe(
              false,
            );
            expect(workspace.calls.slice(-2)).toEqual(['rewind', 'trial']);
          }
          expect(session.attributes.caller).toBe('resumed');
        }
        expect(trace).toEqual(inputRefusal ? ['child'] : ['child', 'detail', 'summary']);
        const commits =
          ending === 'explicit child'
            ? 2
            : ['open', 'field error open', 'automatic conflict'].includes(ending)
              ? 1
              : 0;
        expect(outcome.receipts).toEqual(workspace.receipts);
        expect(outcome.receipts).toHaveLength(commits);
        expect(session.attributes.explicit).toBe(
          ending === 'explicit child' ? 'resumed' : undefined,
        );
        for (const [index, receipt] of outcome.receipts.entries()) {
          const request = workspace.commits.at(index - commits)!;
          expect(receipt).toMatchObject({
            session: tx.session,
            checkpointId: request.checkpointId,
            ownerId: request.ownerId,
            epoch: request.use.epoch,
            id: `sql-receipt-${index + 1}`,
          });
        }
        expect(
          outcome.receipts.map(({ reason, auditRows, outputIds }) => ({
            reason,
            auditRows,
            outputIds,
          })),
        ).toEqual([
          ...(ending === 'explicit child'
            ? [{ reason: 'explicit', auditRows: 1, outputIds: [] }]
            : []),
          ...(commits
            ? [
                {
                  reason: 'native-automatic',
                  auditRows: ending === 'explicit child' ? 0 : 1,
                  outputIds: [],
                },
              ]
            : []),
        ]);
        const liveB = pendingB!;
        expect(liveB.tables).toMatchObject([durable.tables[0], durable.tables[1], [{ TEXT: 'B' }]]);
        expect(liveB.audit.slice(durable.audit.length)).toEqual([
          expect.objectContaining({
            operation: 'operator-insert',
            before_json: JSON.stringify({ table: noteId, rows: [] }),
            after_json: JSON.stringify({
              table: noteId,
              rows: [{ DAY: '2026-10-02', REF: 'A       ', TEXT: 'B', UPDCOUNTER: '0' }],
            }),
          }),
        ]);
        expect(liveB.versions.filter((row) => row.table_id !== noteId)).toEqual(durable.versions);
        expect(liveB.versions.filter((row) => row.table_id === noteId)).toEqual([
          expect.objectContaining({ record_key: '["2026-10-02"]', token: expect.any(String) }),
        ]);
        expect(snapshot(observer)).toEqual(commits ? liveB : durable);
        expect(snapshot(db)).toEqual(
          commits || inputRefusal || ending === 'recovery' ? liveB : durable,
        );
        expect(workspace.calls.filter((call) => call === 'rewind')).toHaveLength(
          nativeClose || bodyFault ? 3 : 2,
        );
        expect(workspace.calls.filter((call) => call === 'discard')).toHaveLength(failed ? 1 : 0);
        expect(projected).toBe(
          nativeClose || bodyFault || fieldError || inputRefusal || failed ? 0 : 1,
        );
      } finally {
        cleanup?.();
        await store.closeExecutions();
        rmSync(store.root, { recursive: true, force: true });
      }
    });

test.each(['record', 'SubList error', 'main closing', 'field count'] as const)(
  '4c %s reaches only the owner-specific CHECK tail',
  async (scenario) => {
    const record = scenario === 'record';
    const target = record ? 'BORROWED_Edit' : borrowedIds.child;
    const f = borrowedXf000Fixture(
      'authored',
      `
      ${insertBorrowed(3, 'real CHECK SQL')}
      const r=session.executeFunction('${target}',null);
      instance.getReturnMap().put('CHECK_TAIL',r.get('CHECK_TAIL'));
    `,
      '',
      '',
      'XF110',
    );
    type Adapter = NonNullable<
      NonNullable<ConstructorParameters<typeof BorrowedXf000Execution>[0]['childAdapters']>['XF110']
    >;
    let pending: ReturnType<typeof f.pending> | undefined;
    let offerCalls = 0;
    let mainError = false;
    const adapter: Adapter = async (fn, { owner }, _parameters, _transfer, register) => {
      pending = f.tx.manual(owner, f.pending);
      const binding = { coordinator: f.tx, owner };
      const main = new OwnerClose(
        fn.type,
        (signal) => {
          expect(signal.origin).toBe('sublist-error');
          expect(f.committed()).toEqual(pending); // NEXT happens after the CHECK commit.
          expect(f.workspace.receipts).toHaveLength(1);
          mainError = true;
        },
        binding,
      );
      let sublistError = false;
      const sublist = record
        ? undefined
        : new OwnerClose(
            'XF110_SubList',
            () => {
              sublistError = true;
            },
            binding,
          );
      const { rules, run } = register(main, sublist);
      await rules.enableAsync(async () => {
        throw Error('unexpected control');
      });
      rules.setBatchEditing(!record);
      const result = await run({
        isClosing: () => scenario === 'main closing',
        validate: async () => {
          await rules.evaluateAsync(
            f.document.tables[0]!,
            {
              ...fn,
              scripts: [
                script(
                  scenario === 'SubList error' ? 'instance.setErrorAndCloseFunction();' : '',
                  'BU',
                  'AR()',
                ),
              ],
            },
            {},
            'BU',
            'AR()',
          );
          expect(f.tx.manual(owner, f.pending)).toEqual(pending);
          expect(f.committed()).toEqual(f.seed);
          expect(sublistError).toBe(scenario === 'SubList error');
          if (scenario === 'field count') throw new FieldValidationError('ordinary field error');
        },
        offer: () => {
          offerCalls++;
          return { checked: true };
        },
      });
      expect(result.kind).toBe(
        scenario === 'main closing' || scenario === 'SubList error'
          ? 'closed'
          : scenario === 'field count'
            ? 'refused'
            : 'checked',
      );
      if (scenario === 'SubList error')
        expect(result).toMatchObject({
          kind: 'closed',
          result: { normalErrorReturn: true, returnMap: { RETURN_CODE: '99' } },
        });
      if (result.kind === 'closed') return result.result;
      if (result.kind === 'refused') expect(result.error.message).toBe('ordinary field error');
      rules.mergeReturnMap({ CHECK_TAIL: result.kind });
      return { ...rules.snapshotMaps(true), normalErrorReturn: false };
    };
    try {
      const run = new BorrowedXf000Execution(
        {
          document: f.document,
          coordinator: f.tx,
          classifyOperator: classifyTableOperatorConstruction,
          authorize: () => {},
          childAdapters: { [record ? 'XF200' : 'XF110']: adapter },
        },
        borrowedIds.root,
      );
      const outcome = await run.start();
      if (outcome.kind === 'failed') throw outcome.error;
      expect(outcome.kind).toBe('returned');
      expect(offerCalls).toBe(record ? 1 : 0);
      expect(mainError).toBe(scenario === 'SubList error');
      const committed = !record && scenario !== 'main closing';
      expect(f.workspace.calls).toEqual(
        record ? [] : committed ? ['commit', 'rebase'] : ['rewind'],
      );
      expect(outcome.receipts).toEqual(f.workspace.receipts);
      expect(outcome.receipts.map(({ reason, auditRows }) => ({ reason, auditRows }))).toEqual(
        committed ? [{ reason: 'native-automatic', auditRows: 1 }] : [],
      );
      expect(f.committed()).toEqual(committed ? pending : f.seed);
      expect(f.pending()).toEqual(scenario === 'main closing' ? f.seed : pending);
    } finally {
      await f.close();
    }
  },
);

test('XF310 after-event commit keeps every persisted row/audit/revision when the owner closes on a fault', async () => {
  const prefix = 'AfterCheckpoint';
  const f = aggregateSetup(prefix, (definition) =>
    definition.documents[0]!.functions.find((fn) => fn.type === 'XF310')!.scripts.push(
      script(
        `if(${prefix}_PROJECT_TITLE.value==='after') { session.setAttribute('after','kept');instance.commit();${note(prefix, 3)}session.setAttribute('pending','discard');throw Error('after persisted checkpoint'); }`,
        'AU',
      ),
    ),
  );
  const before = f.raw();
  const state = await f.start();
  const failed = await f.reply(state, { action: 'save', aggregate: f.input(state) });
  expect(failed.status, failed.error).toBe('completed');
  expect(failed.result?.RETURN_CODE).toBe('99');
  expect(failed.errorDiagnostics).toEqual(
    expect.arrayContaining([expect.stringContaining('after persisted checkpoint')]),
  );
  expect(failed.commits).toBe(1);
  const checkpoint = f.raw();
  expect(checkpoint.tables[0]![0]!.TITLE).toBe('after');
  expect(checkpoint.tables[2]).toEqual([]);
  expect(checkpoint.history.length).toBe(before.history.length + 2);
  expect(checkpoint.versions).not.toEqual(before.versions);
  expect(f.session().after).toBe('kept');
  expect(f.session().pending).toBe('discard');
  expect(failed.pending).toBeUndefined();
  expect(f.raw()).toEqual(checkpoint);
  expect(f.session().after).toBe('kept');
});

test('XF310 CHECK rejects an ordinary child form save without publishing parent, child or session changes', async () => {
  const prefix = 'CheckForm';
  const f = aggregateSetup(
    prefix,
    (definition) => {
      const document = definition.documents[0]!;
      document.functions
        .find((fn) => fn.type === 'XF310')!
        .scripts.push(
          script(
            `if(${prefix}_PROJECT_TITLE.value==='child') instance.callFunction('${prefix}_NOTE_EDIT');`,
            'BU',
            'AR()',
          ),
        );
      document.tables[2]!.scripts.push(script(`session.setAttribute('child','pending');`, 'AC'));
    },
    `${note(prefix, 1)}instance.callFunction('${prefix}_BATCH');`,
  );
  const before = f.raw();
  const state = await f.start();
  const child = await f.reply(state, { action: 'check', aggregate: f.input(state, 'child') });
  expect(child.pending!.dialog.kind).toBe('record');
  const rejected = await f.reply(child, {
    action: 'save',
    values: {
      [prefix + '_NOTE.DAY']: '2026-10-02',
      [prefix + '_NOTE.REF']: 'A',
      [prefix + '_NOTE.TEXT']: 'child',
    },
  });
  expect(f.dialog(rejected).message).toContain('入力確認中');
  expect(rejected.commits).toBe(0);
  expect(f.raw()).toEqual(before);
  expect(f.session().child).toBeUndefined();
  await f.reply(rejected, { cancel: true });
  expect(f.raw()).toEqual(before);
});

test('XF310 CHECK does not reserve numbers; real child checkpoint and later parent cancel retain independent reservations', async () => {
  const prefix = 'FrameNumbers';
  const numbers = numberingFixture(prefix);
  const f = aggregateSetup(
    prefix,
    (definition) => {
      const document = definition.documents[0]!;
      document.tables.push(numbers.numbers);
      document.attributes.NumberingTable = numbers.numbers.id;
      document.functions.push(newFunction('ControlEdit', numbers.numbers, 'XF200'));
      document.functions
        .find((fn) => fn.type === 'XF310')!
        .scripts.push(
          script(
            `if(${prefix}_PROJECT_TITLE.value==='after') session.setAttribute('number',session.getNextNumber('PLAIN'));`,
            'BU',
            'AR()',
          ),
        );
    },
    `instance.callFunction('${prefix}_BATCH');session.getNextNumber('PLAIN');var d=session.getOptionDialog();d.addOption('cancel');d.request('number parent');`,
  );
  f.store.writeApplicationRecord(f.id, 'ControlEdit', 'create', {
    definitionRevision: 1,
    values: { IDNUMBER: 'PLAIN', NRCURRENT: '8', NRNUMDIGIT: '4', TXPREFIX: 'P', FGWITHCD: 'F' },
  });
  const journal = () => {
    const db = new DatabaseSync(join(f.store.root, f.id, 'data.sqlite3.numbers'), {
      readOnly: true,
    });
    try {
      return db.prepare('SELECT * FROM events ORDER BY sequence').all();
    } finally {
      db.close();
    }
  };
  const state = await f.start();
  const before = journal();
  const checked = await f.reply(state, { action: 'check', aggregate: f.input(state) });
  expect(journal()).toEqual(before);
  expect(f.session().number).toBeUndefined();
  const saved = await f.reply(checked, { action: 'save', aggregate: f.input(checked) });
  expect(saved.pending!.dialog.kind).toBe('option');
  const reserved = journal();
  expect(reserved.length).toBe(before.length + 2);
  const committedNumber = f.session().number;
  await f.store.cancelExecution(f.id, saved.id, 'owner');
  expect(journal()).toEqual(reserved);
  expect(f.session().number).toBe(committedNumber);
  expect(f.raw().tables[0]![0]!.TITLE).toBe('after');
  const control = f.store.applicationRecord(f.id, 'ControlEdit', { IDNUMBER: 'PLAIN' });
  expect(control.values[numbers.numbers.id + '.NRCURRENT']).toBe('10');
});

function checkScratchNumbering(rejectAt: 'insert' | 'check' | 'abort' | 'rollback') {
  const xml = `<System Name="TrialFrames" NumberingTable="N">
    <Table ID="H" Name="H"><Field ID="ID" Type="INTEGER" Size="4" Nullable="F"/><Field ID="TITLE" Type="VARCHAR" Size="32"/><Key Type="PK" Fields="ID"/>
      <Script Name="Prepare" EventP="BU" EventR="AS()" Text="session.setAttribute('BU',String(Number(session.getAttribute('BU') || 0)+1));H_TITLE.value='trial title';"/>
      <Script Name="After" EventP="AU" Text="session.setAttribute('AU','unexpected');"/>
    </Table>
    <Table ID="D" Name="D" DetailRowNumberAuto="T"><Field ID="PARENT" Type="INTEGER" Size="4" Nullable="F"/><Field ID="POS" Type="INTEGER" Size="4" Nullable="F"/><Field ID="SERIAL" Type="CHAR" Size="8" Nullable="F" TypeOptions="AUTO_NUMBER(PLAIN)"/><Key Type="PK" Fields="PARENT;POS"/></Table>
    <Table ID="N" Name="N"><Field ID="IDNUMBER" Type="CHAR" Size="16" Nullable="F"/><Field ID="NRCURRENT" Type="INTEGER" Size="10" Nullable="F"/><Field ID="NRNUMDIGIT" Type="INTEGER" Size="10" Nullable="F"/><Field ID="TXPREFIX" Type="VARCHAR" Size="8" Nullable="F"/><Field ID="FGWITHCD" Type="CHAR" Size="1" Nullable="F"/><Key Type="PK" Fields="IDNUMBER"/></Table>
    <Function ID="Editor" Type="XF310" HeaderTable="H" HeaderKeyFields="ID" DetailTable="D" DetailKeyFields="PARENT;POS"><Field DataSource="H.ID"/><Field DataSource="H.TITLE"/><Column DataSource="D.PARENT"/><Column DataSource="D.POS"/><Column DataSource="D.SERIAL"/></Function>
    <Function ID="SeedHeader" Type="XF200" PrimaryTable="H"><Field DataSource="H.ID"/><Field DataSource="H.TITLE"/></Function>
    <Function ID="SeedControl" Type="XF200" PrimaryTable="N"><Field DataSource="N.IDNUMBER"/><Field DataSource="N.NRCURRENT"/><Field DataSource="N.NRNUMDIGIT"/><Field DataSource="N.TXPREFIX"/><Field DataSource="N.FGWITHCD"/></Function>
  </System>`;
  const { bundle, sources } = importLegacyFiles({
    name: 'trials',
    files: [{ name: 'trials.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const definition = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
  const document = definition.documents[0]!;
  const [h, d, n] = document.tables;
  const fn = document.functions.find((item) => item.id === 'Editor')!;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-trial-frame-')));
  const id = store.create({ name: document.id }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  const key = { ID: '1' };
  store.writeApplicationRecord(id, 'SeedHeader', 'create', {
    definitionRevision: 1,
    values: { ...key, TITLE: 'P' },
  });
  store.writeApplicationRecord(id, 'SeedControl', 'create', {
    definitionRevision: 1,
    values: { IDNUMBER: 'PLAIN', NRCURRENT: '8', NRNUMDIGIT: '4', TXPREFIX: 'P', FGWITHCD: 'F' },
  });
  const path = join(store.root, id, 'data.sqlite3');
  const db = openDatabase(path);
  const observer = new DatabaseSync(path, { readOnly: true });
  const log = new DatabaseSync(path + '.numbers', { readOnly: true });
  const journal = () => log.prepare('SELECT * FROM events ORDER BY sequence').all();
  const session = newRuntimeSession(db, document, 1);
  bindSession(db, session, document);
  const rules = new RuleExecution(db, document, fn.id);
  const [header, detail, control] = [h!, d!, n!].map((t) =>
    quote(physicalTable(db, document.id, t.id)),
  );
  const snapshot = (view: DatabaseSync) => ({
    header: view.prepare(`SELECT * FROM ${header}`).all(),
    detail: view.prepare(`SELECT * FROM ${detail} ORDER BY POS`).all(),
    control: view.prepare(`SELECT * FROM ${control}`).all(),
    audit: view.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
    versions: view.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
  });
  try {
    const controlRefusal = 'trial numbering control UPDATE refused';
    if (rejectAt === 'insert') {
      db.exec(`CREATE TRIGGER number_probe BEFORE INSERT ON ${detail}
        WHEN NEW.POS=3 AND rtrim(NEW.SERIAL)='P0009' BEGIN
          SELECT RAISE(ABORT,'trial constraint after two provisional allocations');
        END;`);
    } else if (rejectAt === 'check') {
      db.exec(`ALTER TABLE ${control} ADD COLUMN TRIAL_LIMIT INTEGER CHECK (NRCURRENT < 10)`);
    } else {
      db.exec(`CREATE TRIGGER number_probe BEFORE UPDATE OF NRCURRENT ON ${control}
        WHEN NEW.NRCURRENT=10 BEGIN
          SELECT RAISE(${rejectAt === 'abort' ? 'ABORT' : 'ROLLBACK'},'${controlRefusal}');
        END;`);
    }
    const prefix = snapshot(observer);
    const events = journal();
    const identity = {
      sessionId: session.id,
      projectId: id,
      definitionId: document.id,
      definitionRevision: 1,
    };
    const scratchImages: ReturnType<typeof snapshot>[] = [];
    const { port, calls, receipts } = testApplicationWorkspacePort(db, identity, (scratch) => {
      scratchImages.push(snapshot(scratch));
    });
    const tx = new ApplicationTransactionCoordinator(port, identity);
    const borrowed = tx.borrow(fn.id);
    if (borrowed.kind !== 'owned') throw new Error('Expected test owner.');
    const { owner } = borrowed;
    const real = () => tx.manual(owner, snapshot);
    const manual = (text: string) => tx.manual(owner, () => rules.run([script(text)], 'real'));
    const update = (title: string) =>
      `if(instance.createTableOperator("UPDATE H SET TITLE='${title}' WHERE ID=1").execute()!==1) throw Error('real update');`;
    const insert = (pos: number, serial: string) =>
      `if(instance.createTableOperator("INSERT INTO D(PARENT,POS,SERIAL) VALUES (1,${pos},'${serial}')").execute()!==1) throw Error('real insert');`;
    manual(update('A') + insert(1, 'real A'));
    const headerWrite = (values: PreparedWrite['values'], title: string): PreparedWrite => ({
      table: h!,
      fn,
      values,
      operation: 'update',
      event: 'U',
      scope: {},
      scopeWrites: {},
      before: {
        key,
        values: { ...key, TITLE: title },
        revision: tx.manual(owner, (view) => currentApplicationRevision(view, 'SeedHeader', key)!),
      },
    });
    const create = (position: string): PreparedWrite => ({
      table: d!,
      fn,
      values: { PARENT: '1', POS: position, SERIAL: null },
      operation: 'create',
      event: 'C',
      scope: {},
      scopeWrites: {},
      before: null,
    });
    const before = { ...key, TITLE: 'A' };
    const entry = headerWrite(
      tx.manual(owner, () => rules.evaluate(h!, fn, before, 'BU', 'AS()', before)),
      'A',
    );
    const draft = planApplicationAggregateTrial(tx, owner, document, entry, [
      create('2'),
      create('3'),
    ]);
    const pending = real();
    expect(draft.validate()).toEqual({ kind: 'validated' });
    expect(calls).toEqual([]);
    expect(pending.header).toMatchObject([{ TITLE: 'A' }]);
    expect(pending.detail.map((row) => [row.POS, String(row.SERIAL).trimEnd()])).toEqual([
      [1, 'real A'],
    ]);
    expect(pending.versions.find((row) => row.table_id === 'H')!.token).not.toBe(
      prefix.versions.find((row) => row.table_id === 'H')!.token,
    );
    const result = draft.probeConstraints();
    const checkpoint = () =>
      tx.checkpoint(owner, 'explicit', { kind: 'explicit', permitted: true });
    if (rejectAt === 'rollback') {
      expect(result).toMatchObject({
        kind: 'terminal',
        fault: { kind: 'failed', cause: { message: controlRefusal } },
      });
      expect(checkpoint()).toEqual({ kind: 'refused', reason: 'stale' });
      expect(calls).toEqual(['trial', 'discard']);
      expect(receipts).toEqual([]);
      expect(snapshot(db)).toEqual(prefix);
      expect(snapshot(observer)).toEqual(prefix);
      expect(journal()).toEqual(events);
      return;
    }
    expect(result).toMatchObject({
      kind: 'rejected',
      error: {
        status: 422,
        message: expect.stringContaining(
          rejectAt === 'insert'
            ? 'trial constraint after two provisional allocations'
            : rejectAt === 'check'
              ? 'CHECK constraint failed'
              : controlRefusal,
        ),
      },
    });
    expect(scratchImages[0]!.header).toMatchObject([{ TITLE: 'trial title' }]);
    expect(scratchImages[0]!.detail.map((row) => [row.POS, String(row.SERIAL).trimEnd()])).toEqual([
      [1, 'real A'],
      [2, 'P0008'],
    ]);
    expect(scratchImages[0]!.control).toMatchObject([
      { NRCURRENT: rejectAt === 'insert' ? 10 : 9 },
    ]);
    expect(real()).toEqual(pending);
    expect(snapshot(observer)).toEqual(prefix);
    expect(journal()).toEqual(events);
    expect(receipts).toEqual([]);
    expect(session.attributes).toEqual({ BU: '1' });

    const withB = rejectAt === 'insert';
    if (withB) manual(insert(2, 'real B') + update('B'));
    // For both ordinary numbering-UPDATE refusals the first explicit commit
    // must contain only A, with its exact pending audit and version tokens.
    const expected = withB ? real() : pending;
    expect(expected.audit.slice(prefix.audit.length).map((row) => row.operation)).toEqual([
      'operator-update',
      'operator-insert',
      ...(withB ? ['operator-insert', 'operator-update'] : []),
    ]);
    expect(expected.control).toEqual(prefix.control);
    expect(expected.versions.filter((v) => v.table_id === 'D').map((v) => v.record_key)).toEqual(
      withB ? ['["1","1"]', '["1","2"]'] : ['["1","1"]'],
    );
    expect(checkpoint()).toEqual({
      kind: 'committed',
      receipt: expect.objectContaining({
        epoch: borrowed.epoch,
        reason: 'explicit',
        auditRows: withB ? 4 : 2,
        outputIds: [],
      }),
    });
    expect(snapshot(observer)).toEqual(expected);
    expect(journal()).toEqual(events);
    const beforeRewind = planApplicationAggregateTrial(
      tx,
      owner,
      document,
      headerWrite({ ...key, TITLE: 'not saved' }, withB ? 'B' : 'A'),
      [],
    );
    expect(beforeRewind.validate()).toEqual({ kind: 'validated' });
    manual(update('rewound tail'));
    expect(real().header).toMatchObject([{ TITLE: 'rewound tail' }]);
    expect(snapshot(observer)).toEqual(expected);
    expect(tx.rewind(owner).kind).toBe('rewound');
    expect(beforeRewind.probeConstraints()).toEqual({ kind: 'refused', reason: 'stale' });
    expect(calls).toEqual(['trial', 'commit', 'rebase', 'rewind']);
    expect(real()).toEqual(expected);
    expect(snapshot(observer)).toEqual(expected);
    expect(session.attributes).toEqual({ BU: '1' });
  } finally {
    rules.close();
    log.close();
    observer.close();
    db.close();
  }
}

test.each(['insert', 'check', 'abort', 'rollback'] as const)(
  '4a XML-imported scratch numbering and next explicit checkpoint (%s)',
  checkScratchNumbering,
);

for (const type of ['XF110', 'XF310'] as const)
  test(`${type} imported and Web-edited definitions checkpoint composite-key business/history/version state through the same frame`, async () => {
    const xml = `<System Name="ImportedFrames">
      <Table ID="H" Name="H"><Field ID="TENANT" Type="INTEGER" Size="4" Nullable="F"/><Field ID="ID" Type="CHAR" Size="8" Nullable="F"/><Field ID="VALUE" Type="VARCHAR" Size="32"/><Key Type="PK" Fields="TENANT;ID"/></Table>
      <Table ID="D" Name="D"><Field ID="YEAR" Type="INTEGER" Size="4" Nullable="F"/><Field ID="OWNER" Type="CHAR" Size="8" Nullable="F"/><Field ID="SEQ" Type="INTEGER" Size="4" Nullable="F"/><Field ID="TEXT" Type="VARCHAR" Size="32"/><Key Type="PK" Fields="YEAR;OWNER;SEQ"/></Table>
      <Function ID="ImportedChild" Type="${type}" ${type === 'XF110' ? 'PrimaryTable="H" InitialListing="T"' : 'HeaderTable="H" HeaderKeyFields="TENANT;ID" DetailTable="D" DetailKeyFields="YEAR;OWNER;SEQ"'}>
        ${type === 'XF110' ? '<Column DataSource="H.TENANT"/><Column DataSource="H.ID"/><Column DataSource="H.VALUE"/><Button Action="NEXT" Caption="Next"/><Button Action="UPDATE" Caption="Update"/>' : '<Field DataSource="H.TENANT"/><Field DataSource="H.ID"/><Field DataSource="H.VALUE"/><Column DataSource="D.YEAR"/><Column DataSource="D.OWNER"/><Column DataSource="D.SEQ"/><Column DataSource="D.TEXT"/>'}
      </Function><Function ID="ImportedRoot" Type="XF000"/>
    </System>`;
    const { bundle, sources } = importLegacyFiles({
      name: 'frames',
      files: [{ name: 'frames.xeaf', base64: Buffer.from(xml).toString('base64') }],
    });
    const definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    );
    const document = definition.documents[0]!;
    document.functions.find((fn) => fn.id === 'ImportedRoot')!.scripts = [
      script(`instance.callFunction('ImportedChild');throw Error('parent after imported save');`),
    ];
    const seed = newFunction('WebAddedSeed', document.tables[0]!, 'XF000');
    seed.table = '';
    seed.scripts = [
      script(
        `var h=instance.createTableOperator('Insert','H');h.setValueOf('TENANT',2026);h.setValueOf('ID','A');h.setValueOf('VALUE','before');h.execute();var d=instance.createTableOperator('Insert','D');d.setValueOf('YEAR',2026);d.setValueOf('OWNER','A');d.setValueOf('SEQ',1);d.setValueOf('TEXT','before');d.execute();instance.commit();`,
      ),
    ];
    document.functions.push(seed);
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-import-frame-')));
    const id = store.create({ name: type }).id;
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, document.id);
    const start = (functionId: string) =>
      store.startExecution(
        id,
        functionId,
        { requestId: randomUUID(), definitionRevision: 1, parameters: { TENANT: '2026', ID: 'A' } },
        'owner',
      );
    const send = (state: ExecutionState, input: Partial<ExecutionReply>) =>
      store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
        'owner',
      );
    const observe = () => {
      const db = openDatabase(join(store.root, id, 'data.sqlite3'));
      try {
        return {
          rows: db.prepare('SELECT * FROM ' + quote(physicalTable(db, document.id, 'H'))).all(),
          history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
          versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
        };
      } finally {
        db.close();
      }
    };
    expect((await start(seed.id)).status).toBe('completed');
    const before = observe();
    let state = await start('ImportedRoot');
    if (type === 'XF110') {
      const main = state.pending!.dialog as BatchDialog;
      state = await send(state, {
        action: 'batchButton',
        source: main.buttons.find((button) => button.action === 'NEXT')!.id,
        selections: main.page!.records.map(({ key, revision }) => ({ key, revision })),
      });
      const edit = state.pending!.dialog as BatchDialog;
      const checked = await send(state, {
        action: 'batchCheck',
        edits: edit.rows.map((row) => ({
          key: row.key,
          revision: row.revision,
          values: { 'H.VALUE': 'imported checkpoint' },
        })),
      });
      expect(observe()).toEqual(before);
      state = await send(checked, {
        action: 'batchButton',
        source: (checked.pending!.dialog as BatchDialog).buttons.find(
          (button) => button.action === 'UPDATE',
        )!.id,
      });
    } else {
      const snapshot = (state.pending!.dialog as AggregateDialog).snapshot;
      const input: AggregateWrite = {
        definitionRevision: 1,
        key: snapshot.header.key,
        revision: snapshot.revision,
        header: { VALUE: 'imported checkpoint' },
        rows: snapshot.rows.map((row) => ({
          operation: 'update',
          key: row.key,
          revision: row.revision,
          values: {},
        })),
      };
      const checked = await send(state, { action: 'check', aggregate: input });
      expect(observe()).toEqual(before);
      state = await send(checked, { action: 'save', aggregate: input });
    }
    expect(state.status, state.error).toBe('completed');
    expect(state.result?.RETURN_CODE).toBe('99');
    expect(state.logs.join('\n')).toContain('parent after imported save');
    expect(state.commits).toBe(type === 'XF110' ? 2 : 1); // XF110 CHECK + UPDATE
    const after = observe();
    expect(after.rows[0]!.VALUE).toBe('imported checkpoint');
    expect(after.history.length).toBe(before.history.length + (type === 'XF110' ? 1 : 2));
    expect(after.versions).not.toEqual(before.versions);
  });

test('XF110 ordinary close never commits, but UPDATE checkpoints the parent and child before parent error', async () => {
  for (const update of [false, true]) {
    const prefix = update ? 'BatchCheckpoint' : 'BatchPending';
    const f = batchFixture(prefix);
    f.batch.filters = [];
    f.batch.attributes.InitialListing = 'T';
    f.batch.scripts = [script(`session.setAttribute('batch','saved');`, 'AU')];
    f.root.scripts = [
      script(
        `var op=instance.createTableOperator('Update','${f.groups.id}');op.addKeyValue('TENANT','2026');op.addKeyValue('CODE','1');op.setValueOf('NAME','parent write');op.execute();instance.callFunction('${f.batch.id}');throw Error('parent error');`,
      ),
    ];
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-batch-tx-')));
    const id = store.create({ name: prefix }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const start = (functionId: string) =>
      store.startExecution(
        id,
        functionId,
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        'owner',
      );
    const send = (state: ExecutionState, input: Partial<ExecutionReply>) =>
      store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
        'owner',
      );
    const observe = () => {
      const db = openDatabase(join(store.root, id, 'data.sqlite3'));
      try {
        return {
          rows: db
            .prepare(
              'SELECT ID,COUNT FROM ' +
                quote(physicalTable(db, f.document.id, f.table.id)) +
                ' ORDER BY ID',
            )
            .all(),
          groups: db
            .prepare(
              'SELECT NAME FROM ' +
                quote(physicalTable(db, f.document.id, f.groups.id)) +
                ' ORDER BY CODE',
            )
            .all(),
          history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
          versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
        };
      } finally {
        db.close();
      }
    };
    await start(f.seed.id);
    const before = observe();
    let state = await start(f.root.id);
    const batch = () => state.pending!.dialog as BatchDialog;
    expect(observe()).toEqual(before);
    if (update) {
      state = await send(state, {
        action: 'batchButton',
        source: batch().buttons.find((button) => button.action === 'NEXT')!.id,
        selections: batch()
          .page!.records.slice(0, 1)
          .map(({ key, revision }) => ({ key, revision })),
      });
      state = await send(state, {
        action: 'batchCheck',
        edits: batch().rows.map((row) => ({
          key: row.key,
          revision: row.revision,
          values: { [f.table.id + '.COUNT']: '12' },
        })),
      });
      // Native XF110 CHECK checkpoints pending caller work, not the edited
      // detail draft. UPDATE then checkpoints only the saved detail change.
      const checked = observe();
      expect(checked.groups[0]!.NAME).toBe('parent write');
      expect(checked.rows).toEqual(before.rows);
      expect(checked.history.length).toBe(before.history.length + 1);
      expect(checked.versions).not.toEqual(before.versions);
      state = await send(state, {
        action: 'batchButton',
        source: batch().buttons.find((button) => button.action === 'UPDATE')!.id,
      });
    } else state = await send(state, { cancel: true });
    expect(state.status).toBe('completed');
    expect(state.result?.RETURN_CODE).toBe('99');
    expect(state.logs.join('\n')).toContain('parent error');
    const after = observe();
    if (update) {
      expect(after.groups[0]!.NAME).toBe('parent write');
      expect(after.rows.at(-1)!.COUNT).toBe(12);
      expect(after.history.length).toBe(before.history.length + 2);
      expect(store.activeApplication(id, 'owner').session.attributes.batch).toBe('saved');
    } else expect(after).toEqual(before);
  }
});

for (const definition of borrowedXf000Routes) {
  for (const target of [borrowedIds.root, 'MENU', 'OTHER'] as const)
    for (const prior of [false, true])
      test(`2c ${definition}: child99 routes ${target} with prior latch=${prior} before final close`, async () => {
        const f = borrowedXf000Fixture(
          definition,
          `
          ${updateBorrowed(1, 'P')} instance.commit();
          ${prior ? "instance.cancelWithMessage('prior latch');" : ''}
          ${updateBorrowed(1, 'A')} ${deleteBorrowed(2)}
          const old=instance.returnMap, childMap=session.executeFunction('${borrowedIds.child}',null);
          instance.parmMap.put('CHILD_MAP',childMap); instance.parmMap.put('NULL_VALUE',null);
          instance.callFunction('${borrowedIds.child}');
          if (old===instance.returnMap || childMap!==instance.returnMap) throw Error('did not adopt the actual child Map');
          session.setAttribute('atRoute',note(1)+':'+note(2));
          session.setAttribute('childCode',instance.returnMap.get('RETURN_CODE'));
          instance.executeScript("instance.returnMap.put('DYNAMIC',dynamicTail());");
          ${insertBorrowed(3, 'B')} session.commit();
          ${insertBorrowed(4, 'C')}
          childMap.put('RETURN_CODE','00');
          childMap.put('TAIL',childMap.get('NULL_VALUE')===null && !old.containsKey('DYNAMIC'));
          ${borrowedRead}
        `,
          `
          if(instance.parmMap.containsKey('CHILD_MAP')) {
            instance.returnMap=instance.parmMap.get('CHILD_MAP');
            instance.returnMap.put('NULL_VALUE',instance.parmMap.get('NULL_VALUE'));
            instance.returnMap.put('RETURN_CODE','99');
            instance.returnMap.put('RETURN_TO','${target}');
          }
        `,
          '\nfunction dynamicTail(){ return true; }',
          'XF110',
        );
        try {
          const run = f.run();
          const outcome = await run.start();
          if (outcome.kind === 'failed') console.error('BORROWED_OUTCOME', outcome.error);
          expect(outcome).toMatchObject({
            kind: 'returned',
            diagnostics: [],
            result: {
              normalErrorReturn: true,
              returnMap: { RETURN_CODE: '99', NULL_VALUE: null, DYNAMIC: true, TAIL: true },
            },
          });
          if (outcome.kind !== 'returned') throw Error('Expected returned Map');
          expect(outcome.result.graph.parametersMapId).toBeDefined();
          expect(outcome.result.returnMap.RETURN_TO).toBe(
            target === borrowedIds.root ? undefined : target,
          );
          expect(outcome.result.parameters.CHILD_MAP).toEqual(outcome.result.returnMap);
          if (target === borrowedIds.root)
            expect(outcome.result.returnMap).not.toHaveProperty('RETURN_TO');
          const routedRewind = prior && target !== borrowedIds.root;
          expect(f.session.attributes).toMatchObject({
            atRoute: routedRewind ? 'P:seed 2' : 'A:missing',
            childCode: '99',
          });
          expect(f.workspace.calls).toEqual([
            'commit',
            'rebase',
            ...(routedRewind ? ['rewind'] : []),
            'commit',
            'rebase',
            'rewind',
          ]);
          const [prefix, checkpoint] = f.images.filter(({ kind }) => kind === 'commit');
          const [childReturn] = f.images.filter(({ kind }) => kind === 'returnBorrow');
          expect(borrowedAuditDelta(f.seed, prefix!.durable)).toEqual([
            borrowedAuditEntry('update', 1, 'seed 1', 'P'),
          ]);
          const seedVersions = borrowedVersionTokens(f.seed);
          const prefixVersions = borrowedVersionTokens(prefix!.durable);
          expect(prefixVersions).toEqual({ ...seedVersions, '["1"]': expect.any(String) });
          expect(prefixVersions['["1"]']).not.toBe(seedVersions['["1"]']);
          expect(childReturn!.before.rows).toEqual([{ ID: 1, NOTE: 'A' }]);
          expect(borrowedAuditDelta(prefix!.durable, childReturn!.before)).toEqual([
            borrowedAuditEntry('update', 1, 'P', 'A'),
            borrowedAuditEntry('delete', 2, 'seed 2', null),
          ]);
          const aVersions = borrowedVersionTokens(childReturn!.before);
          expect(aVersions).toEqual({ '["1"]': expect.any(String), '["2"]': expect.any(String) });
          expect(aVersions['["1"]']).not.toBe(prefixVersions['["1"]']);
          expect(aVersions['["2"]']).not.toBe(prefixVersions['["2"]']);
          expect(childReturn!.durable).toEqual(prefix!.durable);
          if (routedRewind) {
            const rewind = f.images.find(({ kind }) => kind === 'rewind')!;
            expect(rewind.before).toEqual(childReturn!.before);
            expect(rewind.after).toEqual(prefix!.durable);
          }
          expect(checkpoint!.durable.rows).toEqual(
            routedRewind
              ? [
                  { ID: 1, NOTE: 'P' },
                  { ID: 2, NOTE: 'seed 2' },
                  { ID: 3, NOTE: 'B' },
                ]
              : [
                  { ID: 1, NOTE: 'A' },
                  { ID: 3, NOTE: 'B' },
                ],
          );
          const base = routedRewind ? prefix!.durable : childReturn!.before;
          expect(checkpoint!.before).toEqual(checkpoint!.durable);
          expect(checkpoint!.durable.audit.slice(0, base.audit.length)).toEqual(base.audit);
          expect(borrowedAuditDelta(base, checkpoint!.durable)).toEqual([
            borrowedAuditEntry('insert', 3, null, 'B'),
          ]);
          const bVersions = borrowedVersionTokens(checkpoint!.durable);
          expect(bVersions).toEqual({
            ...(routedRewind ? prefixVersions : aVersions),
            '["3"]': expect.any(String),
          });
          const final = f.images.filter(({ kind }) => kind === 'rewind').at(-1)!;
          expect(final.before.rows).toEqual([...checkpoint!.durable.rows, { ID: 4, NOTE: 'C' }]);
          expect(final.before.audit.slice(0, checkpoint!.durable.audit.length)).toEqual(
            checkpoint!.durable.audit,
          );
          expect(borrowedAuditDelta(checkpoint!.durable, final.before)).toEqual([
            borrowedAuditEntry('insert', 4, null, 'C'),
          ]);
          expect(borrowedVersionTokens(final.before)).toEqual({
            ...bVersions,
            '["4"]': expect.any(String),
          });
          expect(final.after).toEqual(checkpoint!.durable);
          expect(f.committed()).toEqual(checkpoint!.durable);
          expect(f.pending()).toEqual(f.committed());
          expect(await run.start()).toBe(outcome);
          expect(f.workspace.receipts).toHaveLength(2);
          expect(outcome.receipts).toEqual(f.workspace.receipts);
        } finally {
          await f.close();
        }
      });

  test(`2c ${definition}: child Map adoption and final rewind do not use guest defineProperty`, async () => {
    const f = borrowedXf000Fixture(
      definition,
      `
      ${updateBorrowed(1, 'A')}
      const original=Object.defineProperty, old=instance.returnMap;
      var hooks=0;
      Object.defineProperty=function(target,key,descriptor){
        if(target===instance && key==='returnMap'){hooks++;return target;}
        return original(target,key,descriptor);
      };
      instance.callFunction('${borrowedIds.child}');
      Object.defineProperty=original;
      instance.returnMap.put('HOOKS',hooks);
      instance.returnMap.put('ADOPTED',instance.returnMap!==old);
      session.setAttribute('AT_ROUTE',note(1));
      ${insertBorrowed(3, 'tail')}
      ${borrowedRead}
    `,
      `instance.returnMap.put('RETURN_CODE','99');instance.returnMap.put('RETURN_TO','MENU');instance.returnMap.put('CHILD_MARKER',true);`,
      '',
      'XF110',
    );
    try {
      expect(await f.run().start()).toMatchObject({
        kind: 'returned',
        result: {
          returnMap: {
            RETURN_CODE: '99',
            RETURN_TO: 'MENU',
            CHILD_MARKER: true,
            HOOKS: 0,
            ADOPTED: true,
          },
        },
        receipts: [],
      });
      expect(f.session.attributes).toEqual({ AT_ROUTE: 'A' }); // no prior latch at routing
      expect(f.workspace.calls).toEqual(['rewind']);
      const rewind = f.images.find(({ kind }) => kind === 'rewind')!;
      expect(borrowedAuditDelta(f.seed, rewind.before)).toEqual([
        borrowedAuditEntry('update', 1, 'seed 1', 'A'),
        borrowedAuditEntry('insert', 3, null, 'tail'),
      ]);
      expect(f.pending()).toEqual(f.seed);
      expect(f.committed()).toEqual(f.seed);
    } finally {
      await f.close();
    }
  });

  test(`2c ${definition}: after a setter, healthy child00 is live until sticky final close`, async () => {
    const f = borrowedXf000Fixture(
      definition,
      `
      ${updateBorrowed(1, 'A')} instance.setErrorAndCloseFunction();
      if(instance.returnMap.get('RETURN_CODE')!=='99') throw Error('setter not immediate');
      ${insertBorrowed(3, 'before routed child00')}
      instance.callFunction('${borrowedIds.child}');
      instance.returnMap.put('ROUTED_CODE', instance.returnMap.get('RETURN_CODE'));
      instance.returnMap.put('AT_ROUTE',note(3));
      ${insertBorrowed(3, 'B')} instance.commit(); ${insertBorrowed(4, 'C')}
      instance.callFunction('${borrowedIds.child}');
      instance.returnMap.put('LIVE_CODE',instance.returnMap.get('RETURN_CODE'));
      ${borrowedRead}
    `,
      `instance.returnMap.put('HEALTHY',true); if(!instance.parmMap.get('ONCE')) { instance.returnMap.put('RETURN_TO','MENU');instance.parmMap.put('ONCE',true); }`,
    );
    try {
      expect(await f.run().start()).toMatchObject({
        kind: 'returned',
        result: {
          returnMap: { RETURN_CODE: '99', HEALTHY: true, LIVE_CODE: '00' },
        },
      });
      const [initial, routing, final] = f.images.filter(({ kind }) => kind === 'rewind');
      expect(initial!.before.rows[0]!.NOTE).toBe('A');
      expect(initial!.after).toEqual(f.seed);
      expect(routing!.before.rows.at(-1)).toEqual({ ID: 3, NOTE: 'before routed child00' });
      expect(routing!.after).toEqual(f.seed);
      expect(final!.before.rows.at(-1)).toEqual({ ID: 4, NOTE: 'C' });
      expect(final!.after).toEqual(f.committed());
      expect(f.committed().rows).toEqual([...f.seed.rows, { ID: 3, NOTE: 'B' }]);
      expect(f.workspace.calls).toEqual(['rewind', 'rewind', 'commit', 'rebase', 'rewind']);
    } finally {
      await f.close();
    }
  });

  test(`2c ${definition}: Session child99 is not adopted; the next owner can commit the returned borrow's pending epoch`, async () => {
    const f = borrowedXf000Fixture(
      definition,
      `
      if(instance.parmMap.get('PROBE')) {
        instance.returnMap.put('VISIBLE',note(1)+':'+note(2));instance.commit();
      } else {
        ${updateBorrowed(1, 'A')} ${deleteBorrowed(2)}
        const old=instance.returnMap; old.put('RETURN_TO','owner stays');
        const reply=session.executeFunction('${borrowedIds.child}',instance.parmMap);
        instance.returnMap.put('SAME',old===instance.returnMap && old!==reply);
        instance.returnMap.put('CHILD_CODE',reply.get('RETURN_CODE'));
        instance.returnMap.put('CHILD_ROUTE',reply.get('RETURN_TO'));
        instance.returnMap.put('PENDING',note(1)+':'+note(2));
      }
      ${borrowedRead}
    `,
      `instance.returnMap.put('RETURN_CODE','99');instance.returnMap.put('RETURN_TO','${borrowedIds.root}');instance.parmMap.put('SHARED',null);`,
      '',
      'XF110',
    );
    try {
      expect(await f.run().start()).toMatchObject({
        kind: 'returned',
        result: {
          parameters: { SHARED: null },
          normalErrorReturn: false,
          returnMap: {
            RETURN_CODE: '00',
            RETURN_TO: 'owner stays',
            SAME: true,
            CHILD_CODE: '99',
            CHILD_ROUTE: borrowedIds.root,
            PENDING: 'A:missing',
          },
        },
      });
      const pending = f.pending();
      expect(f.committed()).toEqual(f.seed);
      expect(f.workspace.turns).toEqual(['borrow', 'borrow', 'return', 'return']);
      expect(f.workspace.calls).toEqual([]);
      expect(pending.rows).toEqual([{ ID: 1, NOTE: 'A' }]);
      expect(pending.audit.slice(f.seed.audit.length).map(({ operation }) => operation)).toEqual([
        'operator-update',
        'operator-delete',
      ]);
      expect(pending.versions[0]).not.toEqual(f.seed.versions[0]);
      expect(pending.versions[1]).not.toEqual(f.seed.versions[1]);
      expect(await f.run(undefined, borrowedIds.root, { PROBE: true }).start()).toMatchObject({
        kind: 'returned',
        result: { returnMap: { VISIBLE: 'A:missing' } },
        receipts: [{ reason: 'explicit' }],
      });
      expect(f.committed()).toEqual(pending);
      expect(f.pending()).toEqual(pending);
    } finally {
      await f.close();
    }
  });

  test(`2c ${definition}: XF000 latches script-assigned 99 at runScript return, not at assignment`, async () => {
    const f = borrowedXf000Fixture(
      definition,
      `
      ${updateBorrowed(1, 'A')}
      instance.returnMap.put('RETURN_CODE','99');
      instance.returnMap.put('VISIBLE',note(1));
      ${borrowedRead}
    `,
    );
    try {
      expect(await f.run().start()).toMatchObject({
        kind: 'returned',
        result: { returnMap: { RETURN_CODE: '99', VISIBLE: 'A' } },
      });
      expect(f.workspace.calls).toEqual(['rewind']);
      expect(f.images[0]!.before.rows[0]!.NOTE).toBe('A');
      expect(f.pending()).toEqual(f.seed);
      expect(f.committed()).toEqual(f.seed);
    } finally {
      await f.close();
    }
  });

  test(`2c ${definition}: a native XF000 child rewinds the shared epoch; Session does not latch its normal 99`, async () => {
    const f = borrowedXf000Fixture(
      definition,
      `
      ${updateBorrowed(1, 'A')} ${deleteBorrowed(2)}
      const first=session.executeFunction('${borrowedIds.child}',instance.parmMap);
      const after=note(1)+':'+note(2);
      ${insertBorrowed(3, 'B')}
      const second=session.executeFunction('${borrowedIds.child}',instance.parmMap);
      instance.returnMap.put('TRACE',first.get('RETURN_CODE')+':'+after+':'+second.get('RETURN_CODE'));
      instance.commit();
      ${insertBorrowed(4, 'C')}
      ${borrowedRead}
    `,
      `
      if(!instance.parmMap.get('ENTERED')) {
        instance.parmMap.put('ENTERED',true);
        if(instance.createTableOperator('Select','MISSING')!==null) throw Error('not null');
        instance.returnMap.put('AFTER_SIGNAL',true);
      }
    `,
    );
    try {
      const done = await f.run().start();
      expect(done).toMatchObject({
        kind: 'returned',
        diagnostics: [expect.stringContaining('MISSING')],
        result: {
          returnMap: { RETURN_CODE: '00', TRACE: '99:seed 1:seed 2:00' },
          parameters: { ENTERED: true },
        },
      });
      const [immediate, close, explicit] = f.images.filter(({ kind }) => kind !== 'returnBorrow');
      expect(immediate!.before.rows).toEqual([{ ID: 1, NOTE: 'A' }]);
      expect(immediate!.after).toEqual(f.seed);
      expect(close!.after).toEqual(f.seed);
      expect(explicit!.durable.rows).toEqual([...f.seed.rows, { ID: 3, NOTE: 'B' }]);
      expect(f.committed()).toEqual(explicit!.durable);
      expect(f.pending().rows.at(-1)).toEqual({ ID: 4, NOTE: 'C' });
      expect(f.workspace.calls).toEqual(['rewind', 'rewind', 'commit', 'rebase']);
    } finally {
      await f.close();
    }
  });

  test(`2c ${definition}: native instance dispatch catch routes its old Map; Session exposes the dispatch exception`, async () => {
    const f = borrowedXf000Fixture(
      definition,
      `
      ${updateBorrowed(1, 'A')}
      try { session.executeFunction('MISSING',null); } catch (e) { instance.returnMap.put('SESSION_CATCH',true); }
      const held=instance.returnMap; held.put('RETURN_TO','${borrowedIds.root}');
      instance.callFunction('MISSING');
      instance.returnMap.put('INSTANCE_AFTER',held===instance.returnMap && !held.containsKey('RETURN_TO'));
      instance.returnMap.put('VISIBLE',note(1));
      ${borrowedRead}
    `,
    );
    try {
      expect(await f.run().start()).toMatchObject({
        kind: 'returned',
        diagnostics: [expect.stringContaining('MISSING')],
        result: {
          returnMap: {
            RETURN_CODE: '99',
            SESSION_CATCH: true,
            INSTANCE_AFTER: true,
            VISIBLE: 'seed 1',
          },
        },
      });
      expect(f.workspace.calls).toEqual(['rewind', 'rewind']);
      expect(f.committed()).toEqual(f.seed);
    } finally {
      await f.close();
    }
  });

  for (const receiver of ['instance', 'session'] as const)
    test(`2c ${definition}: ${receiver} child parks explicit commit with no catches and retries only the checkpoint`, async () => {
      const call =
        receiver === 'instance'
          ? `instance.callFunction('${borrowedIds.child}')`
          : `session.executeFunction('${borrowedIds.child}',instance.parmMap)`;
      const f = borrowedXf000Fixture(
        definition,
        `
        ${updateBorrowed(1, 'A')} ${deleteBorrowed(2)}
        try { ${call}; session.setAttribute('PARENT_AFTER','1'); }
        catch(e) { session.setAttribute('PARENT_CATCH','1'); }
        finally { session.setAttribute('PARENT_FINALLY','1'); }
        ${insertBorrowed(4, 'C')}
      `,
        `
        ${insertBorrowed(3, 'B')}
        session.setAttribute('ENTER',String(Number(session.getAttribute('ENTER')||0)+1));
        try { ${receiver}.commit(); session.setAttribute('CHILD_AFTER','1'); }
        catch (e) { session.setAttribute('CHILD_CATCH','1'); }
        finally { session.setAttribute('CHILD_FINALLY','1'); }
      `,
      );
      let permitRetry = false;
      const authority: string[] = [];
      const run = f.run((phase, id, conflict) => {
        if (phase === 'retry') {
          if (
            !permitRetry ||
            id !== borrowedIds.child ||
            conflict?.checkpoint.session !== f.tx.session
          )
            throw Error('retry not authorized');
          authority.push(conflict.checkpoint.checkpointId);
        }
      });
      try {
        f.workspace.conflicts.remaining = 1;
        const blocked = await run.start();
        expect(blocked).toMatchObject({
          kind: 'merge-conflict',
          message: expect.stringContaining('Not committed; pending work retained'),
          diagnostics: [],
          receipts: [],
        });
        if (blocked.kind !== 'merge-conflict') throw Error('Expected conflict');
        const pending = f.pending();
        expect(blocked).not.toHaveProperty('result');
        expect(f.session.attributes).toEqual({ ENTER: '1' });
        expect(pending.rows).toEqual([
          { ID: 1, NOTE: 'A' },
          { ID: 3, NOTE: 'B' },
        ]);
        expect(pending.audit.slice(0, f.seed.audit.length)).toEqual(f.seed.audit);
        expect(borrowedAuditDelta(f.seed, pending)).toEqual([
          borrowedAuditEntry('update', 1, 'seed 1', 'A'),
          borrowedAuditEntry('delete', 2, 'seed 2', null),
          borrowedAuditEntry('insert', 3, null, 'B', borrowedIds.child),
        ]);
        const versions = borrowedVersionTokens(pending);
        const seedVersions = borrowedVersionTokens(f.seed);
        expect(versions).toEqual({
          '["1"]': expect.any(String),
          '["2"]': expect.any(String),
          '["3"]': expect.any(String),
        });
        expect(versions['["1"]']).not.toBe(seedVersions['["1"]']);
        expect(versions['["2"]']).not.toBe(seedVersions['["2"]']);
        expect(f.committed()).toEqual(f.seed);
        expect(f.workspace.calls).toEqual(['commit', 'wait']);
        expect(f.workspace.turns).toEqual(['borrow', 'borrow', 'wait']);
        expect(await run.start()).toBe(blocked);
        expect(() => run.retryCheckpoint('denied', blocked.conflict)).toThrow(
          'retry not authorized',
        );
        expect(() => run.retryCheckpoint('forged', { ...blocked.conflict })).toThrow('Stale');
        expect(f.workspace.calls).toEqual(['commit', 'wait']);
        permitRetry = true;
        // The host has resolution authority but the reacquired view denies commit.
        // The next port commit would succeed if the connection guard were omitted.
        const connectionChecks: string[] = [];
        bindTransactionGuard(f.db, () => {
          connectionChecks.push(f.workspace.calls.at(-1)!);
          throw new StorageError('connection grant lost during conflict', 401);
        });
        expect(() => run.retryCheckpoint('connection-denied', blocked.conflict)).toThrow(
          'unauthorized',
        );
        expect(connectionChecks).toEqual(['resume']);
        expect(f.workspace.calls).toEqual(['commit', 'wait', 'resume', 'wait']);
        expect(f.workspace.commits).toHaveLength(1);
        expect(f.workspace.receipts).toEqual([]);
        expect(f.pending()).toEqual(pending);
        expect(f.committed()).toEqual(f.seed);
        expect(f.session.attributes).toEqual({ ENTER: '1' });
        expect(await run.start()).toBe(blocked);
        bindTransactionGuard(f.db);
        f.workspace.conflicts.remaining = 1;
        const again = await run.retryCheckpoint('retry-1', blocked.conflict);
        expect(again).toMatchObject({ kind: 'merge-conflict', diagnostics: [], receipts: [] });
        if (again.kind !== 'merge-conflict') throw Error('Expected repeated conflict');
        expect(await run.retryCheckpoint('retry-1', blocked.conflict)).toBe(again);
        expect(f.pending()).toEqual(pending);
        expect(f.committed()).toEqual(f.seed);
        expect(f.session.attributes).toEqual({ ENTER: '1' });
        const done = await run.retryCheckpoint('retry-2', again.conflict);
        expect(done).toMatchObject({
          kind: 'returned',
          diagnostics: [],
          receipts: [
            {
              checkpointId: blocked.conflict.checkpoint.checkpointId,
              reason: 'explicit',
              auditRows: 3,
              epoch: blocked.conflict.epoch,
            },
          ],
          result: { returnMap: { RETURN_CODE: '00' } },
        });
        expect(await run.start()).toBe(blocked);
        expect(await run.retryCheckpoint('retry-2', again.conflict)).toBe(done);
        expect(() => run.retryCheckpoint('stale', again.conflict)).toThrow('Stale');
        expect(authority).toEqual(Array(3).fill(blocked.conflict.checkpoint.checkpointId));
        expect(done.receipts).toHaveLength(1);
        expect(done.receipts[0]).toBe(f.workspace.receipts[0]);
        expect(f.session.attributes).toEqual({
          ENTER: '1',
          CHILD_AFTER: '1',
          CHILD_FINALLY: '1',
          PARENT_AFTER: '1',
          PARENT_FINALLY: '1',
        });
        expect(f.committed()).toEqual(pending);
        const tail = f.pending();
        expect(tail.rows).toEqual([...pending.rows, { ID: 4, NOTE: 'C' }]);
        expect(tail.audit.slice(0, pending.audit.length)).toEqual(pending.audit);
        expect(borrowedAuditDelta(pending, tail)).toEqual([
          borrowedAuditEntry('insert', 4, null, 'C'),
        ]);
        expect(borrowedVersionTokens(tail)).toEqual({ ...versions, '["4"]': expect.any(String) });
        expect(f.workspace.calls).toEqual([
          'commit',
          'wait',
          'resume',
          'wait',
          'resume',
          'commit',
          'wait',
          'resume',
          'commit',
          'rebase',
        ]);
        expect(f.workspace.turns).toEqual([
          'borrow',
          'borrow',
          'wait',
          'resume',
          'wait',
          'resume',
          'wait',
          'resume',
          'return',
          'return',
        ]);
      } finally {
        await f.close();
      }
    });
}
