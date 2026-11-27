import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  newDocument,
  newFunction,
  type ModelDocument,
  type AggregateDialog,
  type AggregateWrite,
} from '@xtea/model';
import {
  applicationFromLegacy,
  importLegacyFiles,
  exportRuntimeFunctionsXml,
} from '@xtea/legacy-import';
import reference from '../../../docs/inventory/driver-mixed-write-endings-1118-reference.json';
import summary from '../../../docs/inventory/driver-write-summary-endings-1118-reference.json';
import jdbc from '../../../docs/inventory/driver-jdbc-write-endings-1118-reference.json';
import check from '../../../docs/inventory/driver-check-summary-endings-1118-reference.json';
import removal from '../../../docs/inventory/driver-removal-endings-1118-reference.json';
import { provenanceErrors } from '../../../tools/o09-comparison';
import { borrowedRemovalFixture } from '../../../tests/fixtures/borrowed-aggregate-removal';
import { numberingFixture } from '../../../tests/fixtures/numbering';
import { o09PublicHost } from '../../../tests/fixtures/o09-public-host';
import { ProjectStore } from './index';
import { BorrowedXf000Execution, ScriptExecution } from './application-execution';
import { bindSession, newRuntimeSession } from './application-session';
import { AggregateFrame, loadBorrowedAggregateAsync } from './application-runtime';
import { OwnerClose } from './application-owner-close';
import { ApplicationTransactionCoordinator } from './application-transaction-coordinator';
import {
  classifyTableOperatorConstruction,
  executeTableOperator,
} from './application-table-operator';
import { testApplicationWorkspacePort } from '../../../tests/fixtures/application-workspace-test-port';
import { onTransactionRollback, openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';
type Case = (
  | typeof reference.binary.mixedWriteEndings
  | typeof summary.binary.writeSummaryEndings
  | typeof jdbc.binary.jdbcWriteEndings
  | typeof check.binary.checkSummaryEndings
)[number];
type Removal = (typeof removal.binary.removalEndings)[number];
const fault = (phase: string) =>
  phase === 'header-update'
    ? { table: 'RE_HEAD', event: 'UPDATE', label: 'edited-header' }
    : phase === 'detail-update'
      ? { table: 'RE_ROWS', event: 'UPDATE', label: 'edited' }
      : phase === 'detail-insert'
        ? { table: 'RE_ROWS', event: 'INSERT', label: 'new' }
        : undefined;
const clean = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(clean)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.entries(v)
            .filter(
              ([k]) => !['sourceTree', 'sourceId', 'sourceFileId', 'sourceNodeId'].includes(k),
            )
            .map(([k, x]) => [k, clean(x)]),
        )
      : v;
function parse(xml: string) {
  const { bundle, sources } = importLegacyFiles({
    name: 'Mixed writes',
    files: [{ name: 'mixed.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
}
function model(
  imported: boolean,
  item: Pick<Case, 'definitionXml' | 'rootScript'>,
  offerNativeRemoval = false,
) {
  let document = Object.assign(
    newDocument('runtime', 'MixedWrites', 'Mixed writes'),
    clean(parse(item.definitionXml)),
  ) as ModelDocument;
  const root = newFunction('MW_ROOT', document.tables[0]!, 'XF000');
  root.table = '';
  root.fields = [];
  root.columns = [];
  root.filters = [];
  root.scripts = [
    {
      id: 'execute',
      name: 'execute',
      event: 'execute',
      phase: '',
      attributes: {},
      text: item.rootScript,
    },
  ];
  if (offerNativeRemoval) {
    // The original probe invokes REMOVE_ROW directly instead of pressing a definition button.
    // Give only the HTTP fixture that action; leave the captured rules and caller intact.
    const edit = document.functions.find(({ type }) => type === 'XF310')!;
    edit.buttons.push({ action: 'REMOVE_ROW', caption: 'Remove row' });
  }
  document.functions.push(root);
  document.menus = [{ id: 'MAIN', name: 'Main', functions: document.functions.map((f) => f.id) }];
  if (imported) document = parse(exportRuntimeFunctionsXml(document));
  return {
    document,
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
  };
}
const roles = {
  RE_HEAD: 'header',
  RE_LOOK: 'lookup',
  RE_ROWS: 'rows',
  RE_NOTES: 'notes',
  MW_PENDING: 'pending',
  MW_AUDIT: 'audit',
  MixedCounter_Control: 'numbers',
} as const;
test('W03 XF310 actual generated write and automatic phase endings qualify', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  const semantic = (cases: typeof reference.binary.mixedWriteEndings) =>
    cases.map(({ exceptionTrace, notificationStacks, ...v }) => {
      expect(typeof exceptionTrace).toBe('string');
      expect(Array.isArray(notificationStacks)).toBe(true);
      return v;
    });
  expect(semantic(reference.binary.mixedWriteEndings)).toEqual(
    semantic(reference.pinned.mixedWriteEndings),
  );
  const expected = [
    'normal-update',
    'normal-insert',
    'header-BU',
    'detail-BU',
    'detail-AU',
    'header-AU',
    'detail-BC',
    'detail-AC',
  ].flatMap((phase) =>
    (phase.startsWith('normal') ? ['normal'] : ['script-error', 'cancel', 'return99']).flatMap(
      (action) => ['pending', 'prefix'].map((state) => phase + '-' + action + '-' + state),
    ),
  );
  const actual = reference.binary.mixedWriteEndings.map((c) => c.case);
  expect(new Set(actual).size).toBe(40);
  expect([...actual].sort()).toEqual([...expected].sort());
  for (const c of reference.binary.mixedWriteEndings) {
    expect(c.callerReturn.CALLER_AFTER).toBe('yes');
    if (!c.phase.startsWith('normal')) expect(c.childReturn.WRITE_BEFORE).toBe('yes');
    if (c.action === 'script-error') expect(c.notifications).toBeGreaterThan(0);
  }
});
async function observe(
  imported: boolean,
  item: Case | Removal,
  checkOnly = false,
  rewind: boolean | 'commit' | 'external' = false,
  numbered = false,
  lane: 'legacy' | 'public-removal' = 'legacy',
) {
  const publicRemoval = lane === 'public-removal';
  let host: ReturnType<typeof o09PublicHost> | undefined;
  const competing = typeof rewind === 'string';
  let execution: ScriptExecution | undefined;
  let relockWrites = 0;
  const removing = !('phase' in item);
  if (publicRemoval && (!removing || item.action !== 'script-error' || rewind || numbered))
    throw new Error('The public lane is the captured BD/AS exception comparison');
  const f = model(
      imported,
      rewind || numbered
        ? {
            ...item,
            rootScript: item.rootScript.replace(
              "instance.callFunction('RE_EDIT');",
              competing
                ? "try { instance.callFunction('RE_EDIT'); } catch(e) { try { instance.commit(); } catch(e) {} }"
                : numbered
                  ? "var reserved = session.getNextNumber('PLAIN'); instance.callFunction('RE_EDIT'); instance.returnMap.put('RESERVED',reserved);"
                  : `
      var pending = instance.createTableOperator('UPDATE','RE_ROWS');
      pending.addKeyValue('OWNER','head'); pending.addKeyValue('SEQ','2');
      pending.setValueOf('LABEL','caller pending edit');
      if(pending.execute()!==1) throw Error('rewind fixture failed to edit row B');
      instance.callFunction('RE_EDIT');
    `,
            ),
          }
        : item,
      publicRemoval,
    ),
    path = mkdtempSync(join(tmpdir(), 'o09-mixed-write-')),
    store = new ProjectStore(path),
    id = store.create({ name: 'Mixed write endings' }).id;
  try {
    if (rewind) {
      const detail = f.document.tables.find((t) => t.id === 'RE_ROWS')!;
      detail.scripts.push({
        id: 'rewind-observer',
        name: 'rewind-observer',
        event: 'AU',
        phase: '',
        attributes: {},
        text: competing
          ? `
          var seq=RE_ROWS_SEQ.value.trim(); instance.setProcessLog('detail AU '+seq);
          ${
            rewind === 'commit'
              ? `if(seq==='1') {
            var commitEdit=instance.createTableOperator('UPDATE','RE_ROWS');
            commitEdit.addKeyValue('OWNER','head'); commitEdit.addKeyValue('SEQ','3');
            commitEdit.setValueOf('LABEL','same-connection winner');
            if(commitEdit.execute()!==1) throw Error('fixture did not update C');
            instance.commit();
          }`
              : ''
          }`
          : `instance.getReturnMap().put('LATER_AU', RE_ROWS_SEQ.value.trim() + ':' + RE_ROWS_LABEL.oldValue.trim());
          instance.createTableOperator('INSERT INTO MW_AUDIT (ID) VALUES(8)').execute();`,
      });
    }
    if (numbered) {
      const { numbers } = numberingFixture('MixedCounter');
      f.document.tables.push(numbers);
      f.document.attributes.NumberingTable = numbers.id;
    }
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const db = new DatabaseSync(join(path, id, 'data.sqlite3'));
    try {
      for (const table of f.document.tables) {
        const key = roles[table.id as keyof typeof roles];
        const rows: Record<string, string | number | null>[] =
          key === 'numbers'
            ? [
                {
                  IDNUMBER: 'PLAIN           ',
                  NRCURRENT: 1,
                  NRNUMDIGIT: 3,
                  TXPREFIX: 'N',
                  FGWITHCD: 'F',
                },
              ]
            : [...item.before[key]];
        if (key === 'rows' && (rewind || numbered))
          rows.push({
            OWNER: 'head    ',
            SEQ: '2       ',
            LOOK_ID: 'known   ',
            LABEL: 'committed B',
          });
        if (key === 'rows' && competing)
          rows.push({
            OWNER: 'head    ',
            SEQ: '3       ',
            LOOK_ID: 'known   ',
            LABEL: 'committed C',
          });
        for (const row of rows) {
          const fields = Object.keys(row);
          db.prepare(
            `INSERT INTO ${q(physicalTable(db, f.document.id, table.id))}(${fields.map(q).join(',')}) VALUES(${fields.map(() => '?').join(',')})`,
          ).run(...Object.values(row));
        }
      }
      const reject = removing ? undefined : fault(item.phase);
      if (reject) {
        const actual = q(physicalTable(db, f.document.id, reject.table));
        db.exec(
          `CREATE TRIGGER o09_mw_reject BEFORE ${reject.event} ON ${actual} WHEN NEW.LABEL = '${reject.label}' BEGIN SELECT RAISE(ABORT, 'MW_REJECT'); END`,
        );
      }
    } finally {
      db.close();
    }
    const snapshot = () => {
      const db = new DatabaseSync(join(path, id, 'data.sqlite3'));
      try {
        return Object.fromEntries(
          f.document.tables.map((table) => {
            const fields = table.fields.filter((f) => !f.virtual).map((f) => f.id);
            return [
              roles[table.id as keyof typeof roles],
              db
                .prepare(
                  `SELECT ${fields.map(q).join(',')} FROM ${q(physicalTable(db, f.document.id, table.id))} ORDER BY ${table.keys[0]!.fields.map(q).join(',')}`,
                )
                .all(),
            ];
          }),
        );
      } finally {
        db.close();
      }
    };
    const metadata = () => {
      const db = new DatabaseSync(join(path, id, 'data.sqlite3'));
      try {
        return {
          versions: db
            .prepare('SELECT * FROM xtea_app_versions ORDER BY table_id, record_key')
            .all(),
          history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        };
      } finally {
        db.close();
      }
    };
    const initialData = snapshot();
    if (!rewind && !numbered) expect(initialData).toEqual(item.before);
    const baseline = metadata();
    const pathToDb = join(path, id, 'data.sqlite3');
    if (rewind === 'external') {
      const connection = openDatabase(pathToDb);
      execution = new ScriptExecution(
        connection,
        f.document,
        newRuntimeSession(connection, f.document, 1),
        'MW_ROOT',
        item.parameters,
        () => {},
        () => {},
        undefined,
        undefined,
        undefined,
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        {
          enter(frame) {
            if (frame.functionId !== 'RE_EDIT') return;
            // Actual ROLLBACK has released the writer lock; before the runtime
            // reacquires it, commit an independent writer on the same database.
            onTransactionRollback(connection, () => {
              const writer = openDatabase(pathToDb);
              try {
                const table = physicalTable(writer, f.document.id, 'RE_ROWS');
                writer.exec('BEGIN IMMEDIATE');
                const result = writer
                  .prepare(`UPDATE ${q(table)} SET LABEL=? WHERE TRIM(OWNER)=? AND TRIM(SEQ)=?`)
                  .run('external winner', 'head', '3');
                if (result.changes !== 1) throw Error('relock fixture did not update C');
                writer.exec('COMMIT');
                relockWrites++;
              } finally {
                writer.close();
              }
            });
          },
          leave() {},
        },
      );
    }
    if (publicRemoval) host = o09PublicHost(store, id);
    let state = host
      ? await host.start('MW_ROOT', item.parameters)
      : execution
        ? await execution.start()
        : await store.startExecution(
            id,
            'MW_ROOT',
            { requestId: randomUUID(), definitionRevision: 1, parameters: item.parameters },
            'owner',
          );
    expect(state, JSON.stringify(state)).toMatchObject({
      status: 'waiting',
      pending: { dialog: { kind: 'aggregate' } },
    });
    const dialog = state.pending!.dialog as AggregateDialog;
    expect(dialog.snapshot.rows).toHaveLength(
      competing ? 3 : removing || rewind || numbered ? 2 : 1,
    );
    const initial = item.stages[0];
    expect(initial?.stage).toBe('read');
    expect(initial?.state).toBeDefined();
    if (!rewind && !numbered)
      expect(dialog.snapshot.header.values['RE_HEAD.TRACE']).toBe(initial!.state!.trace);
    const committedPrefix = metadata();
    const editedValues: Record<string, string | null> = removing ? {} : { LABEL: 'edited' };
    const request: AggregateWrite = {
      definitionRevision: 1,
      key: dialog.snapshot.header.key,
      revision: dialog.snapshot.revision,
      header: removing ? {} : { LABEL: 'edited-header' },
      rows: dialog.snapshot.rows.map<AggregateWrite['rows'][number]>((row, index) => ({
        operation: removing && !publicRemoval && index === 0 ? 'delete' : 'update',
        key: row.key,
        revision: row.revision,
        values: competing
          ? { LABEL: ['first update', 'edited', 'stale C update'][index]! }
          : (rewind || numbered) && index === 1
            ? { LABEL: 'later update' }
            : { ...editedValues },
      })),
    };
    if (removing) {
      expect(dialog.snapshot.rows[0]!.values['RE_ROWS.LABEL']).toBe('remove');
      expect(dialog.snapshot.rows[1]!.values['RE_ROWS.LABEL']).toBe('keep');
    }
    if (!removing && item.insert && !competing) {
      const rowId = randomUUID(),
        values = { SEQ: '3', LOOK_ID: 'known', LABEL: 'new' };
      request.rows.push({ operation: 'create', rowId, values });
      state = await store.replyExecution(
        id,
        state.id,
        {
          stepId: state.pending!.stepId,
          cancel: false,
          values: {},
          action: 'aggregateRow',
          aggregate: request,
          row: { rowId, version: 1, values, header: request.header },
        },
        'owner',
      );
    }
    if (host) {
      const button = dialog.buttons?.find(
        ({ action, enabled }) => action === 'REMOVE_ROW' && enabled,
      );
      if (!button) throw new Error('Expected offered native REMOVE_ROW');
      const removal = await host.reply(state, {
        action: 'aggregateRemove',
        source: button.id,
        rowIndex: 0,
        aggregate: { ...request, offerRevision: dialog.snapshot.offerRevision },
      });
      expect(removal.id).toBe(state.id);
      expect(removal.status, JSON.stringify(removal)).toBe('waiting');
      const approval = removal.pending?.dialog;
      if (approval?.kind !== 'aggregateRemovalApproval')
        throw new Error('Expected native REMOVE_ROW approval');
      expect(approval).toMatchObject({ rowNumber: 1, rowKind: 'current' });
      expect(removal.commits).toBe(item.checkpoint ? 1 : 0);
      expect(snapshot()).toEqual(item.durable);
      expect(metadata()).toEqual(committedPrefix);
      const input = {
        approvalId: approval.approvalId,
        revision: approval.revision,
        approve: true,
      };
      state = await host.reply(removal, input);
      expect(state.status, JSON.stringify(state)).toBe('completed');
      expect(state.pending).toBeUndefined();
      expect(state.error).toBeUndefined();
      expect(state.errorDiagnostics).toEqual([expect.stringContaining('removal BD AS failure')]);
      expect(await host.reply(removal, input)).toEqual(state);
    } else if (
      state.status === 'waiting' &&
      !(!removing && item.phase === 'detail-BC' && item.action === 'script-error')
    ) {
      const submission = {
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        action: checkOnly ? ('check' as const) : ('save' as const),
        aggregate: request,
      };
      state = execution
        ? await execution.reply(submission)
        : await store.replyExecution(id, state.id, submission, 'owner');
    }
    const observed = structuredClone(state),
      beforeCleanup = snapshot(),
      beforeCleanupMetadata = metadata();
    if (state.status === 'waiting') {
      if (checkOnly)
        state = await store.replyExecution(
          id,
          state.id,
          { stepId: state.pending!.stepId, cancel: true, values: {} },
          'owner',
        );
      else if (execution) await execution.cancel('test cleanup');
      else await store.cancelExecution(id, state.id, 'owner');
    }
    const after = snapshot();
    return {
      state: observed,
      final: state,
      beforeCleanup,
      after,
      initialData,
      baseline,
      committedPrefix,
      beforeCleanupMetadata,
      finalMetadata: metadata(),
      relockWrites,
      metadataBefore: baseline,
      metadataAtOutcome: beforeCleanupMetadata,
      metadataAfter: metadata(),
    };
  } finally {
    try {
      if (execution?.state.status === 'waiting') await execution.cancel('test cleanup');
      await store.closeExecutions();
    } finally {
      host?.closeRecovery();
      rmSync(path, { recursive: true, force: true });
    }
  }
}
type Observation = Awaited<ReturnType<typeof observe>>;
function nativeCompletion(item: Case, result: Observation) {
  expect(result.state.status, JSON.stringify(result.state)).toBe('completed');
  expect(result.state.pending).toBeUndefined();
  expect(result.state.error).toBeUndefined();
  expect(result.state.result).toEqual(item.callerReturn); // TRACE is ordered, not a set.
  expect(result.beforeCleanup).toEqual(item.durable);
  expect(result.after).toEqual(item.durable);
  expect(result.metadataAfter).toEqual(result.metadataAtOutcome);
}
function rolledBack(item: Case | Removal, result: Observation) {
  // No Derby analogue for application metadata. Assert that only the real Web
  // caller checkpoint can leave a version/history entry, with the exact key and row.
  const { metadataBefore, metadataAtOutcome, metadataAfter } = result;
  expect(metadataAfter).toEqual(metadataAtOutcome);
  if (!item.checkpoint) {
    expect(metadataAtOutcome).toEqual(metadataBefore);
  } else {
    const { versions, history } = metadataAtOutcome;
    expect(versions).toHaveLength(metadataBefore.versions.length + 1);
    expect(versions.filter((row) => row.table_id !== 'MW_PENDING')).toEqual(
      metadataBefore.versions,
    );
    expect(versions.filter((row) => row.table_id === 'MW_PENDING')).toEqual([
      expect.objectContaining({ record_key: '["7"]', token: expect.any(String) }),
    ]);
    expect(history.slice(0, -1)).toEqual(metadataBefore.history);
    expect(history.at(-1)).toMatchObject({ operation: 'operator-insert', function_id: 'MW_ROOT' });
    expect(JSON.parse(String(history.at(-1)!.before_json))).toEqual({
      table: 'MW_PENDING',
      rows: [],
    });
    expect(JSON.parse(String(history.at(-1)!.after_json))).toEqual({
      table: 'MW_PENDING',
      rows: [{ ID: '7' }],
    });
  }
  expect(result.state.commits).toBe(item.checkpoint ? 1 : 0);
}
function phaseDiagnostic(item: Case, result: Observation) {
  expect(result.state.logs).toEqual([
    expect.stringContaining(
      `[${item.phase === 'detail-BC-AS' ? 'BC' : 'BU'}/AS()]: actual mixed write ${item.phase}`,
    ),
  ]);
}
test('W03 actual XF310 write AS product qualifies in both originals', () => {
  expect(provenanceErrors('.', summary)).toEqual([]);
  expect(summary.originalFilesUnchanged).toBe(true);
  const expected = ['header-BU-AS', 'detail-BU-AS', 'detail-BC-AS'].flatMap((phase) =>
    ['normal', 'script-error', 'cancel', 'return99'].flatMap((action) =>
      ['pending', 'prefix'].map((prefix) => `${phase}-${action}-${prefix}`),
    ),
  );
  const semantic = (items: typeof summary.binary.writeSummaryEndings) =>
    items.map(({ exceptionTrace, notificationStacks, ...item }) => {
      expect(item.definitionXml).toContain('EventR="AS()"');
      expect(item.callerReturn.CALLER_AFTER).toBe('yes');
      expect(item.childReturn.WRITE_BEFORE).toBe('yes');
      expect(notificationStacks).toHaveLength(item.notifications);
      if (item.action === 'script-error')
        expect(exceptionTrace).toContain(`actual mixed write ${item.phase}`);
      else expect(exceptionTrace).toBe('');
      return item;
    });
  expect(summary.binary.writeSummaryEndings.map((item) => item.case)).toEqual(expected);
  expect(semantic(summary.binary.writeSummaryEndings)).toEqual(
    semantic(summary.pinned.writeSummaryEndings),
  );
});
for (const item of summary.binary.writeSummaryEndings) {
  test.each([false, true])(
    `W03 XF310 write AS common controls ${item.case} imported=%s`,
    async (imported) => {
      const result = await observed(imported, item);
      nativeCompletion(item, result);
      if (item.action === 'script-error') phaseDiagnostic(item, result);
      if (item.action === 'script-error' || item.action === 'cancel') rolledBack(item, result);
    },
  );
  if (item.action === 'script-error')
    test.each([false, true])(
      `O09-1113B-51 original write AS error closes and caller resumes ${item.case} imported=%s`,
      async (imported) => {
        const { state } = await observed(imported, item);
        expect(state.status).toBe('completed');
        expect(state.result).toEqual(item.callerReturn);
      },
    );
  if (item.action === 'cancel')
    test.each([false, true])(
      `O09-1113B-53 original cancelled write AS reports20 ${item.case} imported=%s`,
      async (imported) => {
        expect((await observed(imported, item)).state.result!.RETURN_CODE).toBe(
          item.callerReturn.RETURN_CODE,
        );
      },
    );
}
test('W03 XF310 generated JDBC write outcomes qualify in both originals', () => {
  expect(provenanceErrors('.', jdbc)).toEqual([]);
  expect(jdbc.originalFilesUnchanged).toBe(true);
  const expected = ['control', 'header-update', 'detail-update', 'detail-insert'].flatMap((phase) =>
    ['pending', 'prefix'].map((prefix) => `${phase}-normal-${prefix}`),
  );
  const semantic = (items: typeof jdbc.binary.jdbcWriteEndings) =>
    items.map(({ notificationStacks, ...item }) => {
      expect(notificationStacks).toHaveLength(item.notifications);
      expect(item.callerReturn.CALLER_AFTER).toBe('yes');
      if (fault(item.phase)) {
        expect(item.notifications).toBe(1);
        expect(item.closed[0]!.operations).toContain('MW_REJECT');
        expect(item.closed[0]!.returnCode).toBe('99');
        expect(item.callerReturn.RETURN_CODE).toBe(item.phase === 'header-update' ? '99' : '20');
        expect(item.durable).toEqual({
          ...item.before,
          pending: item.checkpoint ? [{ ID: 7 }] : [],
        });
      } else expect(item.notifications).toBe(0);
      return item;
    });
  expect(jdbc.binary.jdbcWriteEndings.map((item) => item.case)).toEqual(expected);
  expect(semantic(jdbc.binary.jdbcWriteEndings)).toEqual(semantic(jdbc.pinned.jdbcWriteEndings));
});
for (const item of jdbc.binary.jdbcWriteEndings) {
  test.each([false, true])(
    `W03 generated JDBC write common controls ${item.case} imported=%s`,
    async (imported) => {
      const { state, after, beforeCleanup } = await observed(imported, item);
      expect(beforeCleanup).toEqual(item.durable);
      expect(after).toEqual(item.durable);
      if (fault(item.phase)) {
        expect(state.logs).toContain('MW_REJECT');
      } else {
        expect(state.status).toBe('completed');
        expect(state.result).toEqual(item.callerReturn);
      }
    },
  );
  if (item.phase === 'header-update')
    test.each([false, true])(
      `O09-1113B-56 original header write constraint returns99 to caller ${item.case} imported=%s`,
      async (imported) => nativeCompletion(item, await observed(imported, item)),
    );
  if (fault(item.phase))
    test.each([false, true])(
      `O09-1113B-56 generated write constraint returns to caller ${item.case} imported=%s`,
      async (imported) => {
        const r = await observed(imported, item);
        expect(r.state.status).toBe('completed');
        expect(r.state.result).toEqual(item.callerReturn);
        expectPrefix(item.checkpoint, r);
        expect(r.beforeCleanupMetadata).toEqual(r.committedPrefix);
        expect(r.finalMetadata).toEqual(r.committedPrefix);
      },
    );
}

function expectPrefix(checkpoint: boolean, r: Awaited<ReturnType<typeof observe>>) {
  expect(r.baseline).toEqual({ history: [], versions: [] });
  expect(r.committedPrefix.history.map((row) => JSON.parse(String(row.after_json)))).toEqual(
    checkpoint ? [{ table: 'MW_PENDING', rows: [{ ID: '7' }] }] : [],
  );
  expect(r.committedPrefix.versions.map((row) => [row.table_id, row.record_key])).toEqual(
    checkpoint ? [['MW_PENDING', '["7"]']] : [],
  );
}

function expectCheckMetadata(
  item: Case | Removal,
  r: Awaited<ReturnType<typeof observe>>,
  publishes: boolean,
) {
  expectPrefix(item.checkpoint, r);
  const committed = r.beforeCleanupMetadata;
  expect(r.finalMetadata).toEqual(committed);
  expect(committed.history.slice(0, r.committedPrefix.history.length)).toEqual(
    r.committedPrefix.history,
  );
  expect(
    committed.history
      .slice(r.committedPrefix.history.length)
      .map((row) => [row.operation, JSON.parse(String(row.after_json))]),
  ).toEqual(
    publishes
      ? [
          ...(item.checkpoint
            ? []
            : [['operator-insert', { table: 'MW_PENDING', rows: [{ ID: '7' }] }]]),
          ['operator-insert', { table: 'MW_AUDIT', rows: [{ ID: '2' }] }],
        ]
      : [],
  );
  expect(committed.versions.map((row) => [row.table_id, row.record_key])).toEqual(
    publishes
      ? [
          ['MW_AUDIT', '["2"]'],
          ['MW_PENDING', '["7"]'],
        ]
      : item.checkpoint
        ? [['MW_PENDING', '["7"]']]
        : [],
  );
  for (const prefix of r.committedPrefix.versions)
    expect(committed.versions).toContainEqual(prefix);
}

test.each([false, true])(
  'FIX-1118d RV-02 rolls back caller edits before later generated SQL imported=%s',
  async (imported) => {
    const item = jdbc.binary.jdbcWriteEndings.find(
      (c) => c.phase === 'detail-update' && c.checkpoint,
    )!;
    const r = await observe(imported, item, false, true);
    expect(r.state.status, r.state.error).toBe('completed');
    expect(r.state.logs).toContain('MW_REJECT');
    expect(r.state.result, JSON.stringify(r.state)).toMatchObject({
      RETURN_CODE: '20',
      CALLER_AFTER: 'yes',
      LATER_AU: '2:caller pending edit',
    });
    expect(r.after).toEqual({ ...r.initialData, pending: [{ ID: 7 }] });
    expectPrefix(true, r);
    expect(r.finalMetadata).toEqual(r.committedPrefix);
  },
);

for (const mode of ['commit', 'external'] as const)
  test.each([false, true])(
    `FIX-1118d RV-02 rejects a ${mode} winner after detail rejection imported=%s`,
    async (imported) => {
      const item = jdbc.binary.jdbcWriteEndings.find(
        (c) => c.phase === 'detail-update' && c.checkpoint,
      )!;
      const r = await observe(imported, item, false, mode);
      expect(r.state.status, JSON.stringify(r.state)).toBe('failed');
      expect(r.state.error).toContain('明細が別の処理で変更されました');
      expect(r.state.logs).toContain('MW_REJECT');
      expect(r.state.logs.filter((x) => x.startsWith('detail AU '))).toEqual(['detail AU 1']);
      expect(r.state.result).toBeUndefined();
      expect(r.relockWrites).toBe(mode === 'external' ? 1 : 0);
      expect(r.state.commits).toBe(mode === 'external' ? 1 : 2);
      expect(r.after).toEqual({
        ...r.initialData,
        pending: [{ ID: 7 }],
        header: r.initialData.header!.map((row) =>
          mode === 'commit' ? { ...row, LABEL: 'edited-header' } : row,
        ),
        rows: r.initialData.rows!.map((row) =>
          String(row.OWNER).trim() !== 'head'
            ? row
            : String(row.SEQ).trim() === '3'
              ? { ...row, LABEL: mode === 'commit' ? 'same-connection winner' : 'external winner' }
              : mode === 'commit' && String(row.SEQ).trim() === '1'
                ? { ...row, LABEL: 'first update' }
                : row,
        ),
      });
      expectPrefix(true, r);
      expect(r.finalMetadata.history.slice(0, 1)).toEqual(r.committedPrefix.history);
      expect(r.finalMetadata.history.slice(1).map((row) => row.operation)).toEqual(
        mode === 'commit' ? ['update', 'update', 'operator-update'] : [],
      );
      expect(r.finalMetadata.versions.map((row) => row.record_key)).toEqual(
        mode === 'commit' ? ['["7"]', '["head"]', '["head","1"]', '["head","3"]'] : ['["7"]'],
      );
    },
  );

for (const reject of [false, true]) {
  test.each([false, true])(
    `FIX-1118d RV-02 Save or rejected detail after journal-ahead reservation reject=${reject} imported=%s`,
    async (imported) => {
      const item = jdbc.binary.jdbcWriteEndings.find(
        (c) => c.phase === (reject ? 'detail-update' : 'control') && c.checkpoint,
      )!;
      const r = await observe(imported, item, false, false, true);
      expect(r.state.status, JSON.stringify(r.state)).toBe('completed');
      expect(r.state.result).toMatchObject({
        RETURN_CODE: '20',
        CALLER_AFTER: 'yes',
        RESERVED: 'N001',
      });
      expect(r.state.logs.includes('MW_REJECT')).toBe(reject);
      expect(r.after.numbers).toEqual(
        r.initialData.numbers!.map((row) => ({ ...row, NRCURRENT: 2 })),
      );
      expect(r.after.pending).toEqual([{ ID: 7 }]);
      expect(r.after.header).toEqual(reject ? r.initialData.header : item.durable.header);
      expect(r.after.rows).toEqual(
        reject
          ? r.initialData.rows
          : [
              item.durable.rows[0],
              { ...r.initialData.rows![1], LABEL: 'later update' },
              ...item.durable.rows.slice(1),
            ],
      );
      expect(r.finalMetadata.history.slice(0, r.committedPrefix.history.length)).toEqual(
        r.committedPrefix.history,
      );
      const tail = r.finalMetadata.history
        .slice(r.committedPrefix.history.length)
        .map((row) => row.operation);
      expect(tail).toEqual(
        reject
          ? ['number-reservation']
          : ['number-reservation', 'update', 'update', 'update', 'create'],
      );
      expect(
        r.finalMetadata.versions
          .filter((row) => row.table_id !== 'MixedCounter_Control')
          .map((row) => row.record_key),
      ).toEqual(
        reject ? ['["7"]'] : ['["7"]', '["head"]', '["head","1"]', '["head","2"]', '["head","3"]'],
      );
    },
  );
}

test('W03 XF310 CHECK AS product qualifies in both originals', () => {
  expect(provenanceErrors('.', check)).toEqual([]);
  expect(check.originalFilesUnchanged).toBe(true);
  const expected = ['header-BU-AS', 'detail-BU-AS', 'detail-BC-AS'].flatMap((phase) =>
    ['normal', 'script-error', 'cancel', 'return99'].flatMap((action) =>
      ['pending', 'prefix'].map((p) => `${phase}-${action}-${p}`),
    ),
  );
  const semantic = (items: typeof check.binary.checkSummaryEndings) =>
    items.map(({ exceptionTrace, notificationStacks, ...item }) => {
      const stage = item.stages.find((s) => s.stage === 'after-check')!;
      expect(stage.closed).toBe(['script-error', 'cancel'].includes(item.action));
      expect(stage.manual).toEqual(stage.durable);
      expect(stage.durable).toEqual(item.durable);
      expect(item.durable.header).toEqual(item.before.header);
      expect(item.durable.rows).toEqual(item.before.rows);
      expect(item.callerReturn.CALLER_AFTER).toBe('yes');
      expect(item.childReturn.WRITE_BEFORE).toBe('yes');
      expect(notificationStacks).toHaveLength(item.notifications);
      if (item.action === 'script-error')
        expect(exceptionTrace).toContain(`actual mixed write ${item.phase}`);
      else expect(exceptionTrace).toBe('');
      return item;
    });
  expect(check.binary.checkSummaryEndings.map((item) => item.case)).toEqual(expected);
  expect(semantic(check.binary.checkSummaryEndings)).toEqual(
    semantic(check.pinned.checkSummaryEndings),
  );
});
const checks = new Map<string, ReturnType<typeof observe>>();
function checked(imported: boolean, item: Case) {
  const key = item.case + imported;
  if (!checks.has(key)) checks.set(key, observe(imported, item, true));
  return checks.get(key)!;
}
for (const item of check.binary.checkSummaryEndings) {
  const publishes = ['normal', 'return99'].includes(item.action);
  test.each([false, true])(
    `W03 XF310 CHECK AS common controls ${item.case} imported=%s`,
    async (imported) => {
      const r = await checked(imported, item);
      const native = item.callerReturn;
      const fault = item.action === 'script-error';
      expect(r.state.status).toBe(publishes ? 'waiting' : 'completed');
      if (publishes) {
        const d = r.state.pending!.dialog as AggregateDialog;
        expect(d.kind).toBe('aggregate');
        expect(d.snapshot.header.values['RE_HEAD.TRACE']).toBe(native.TRACE);
        expect(d.message).toContain('まだ保存していません');
      }
      if (fault) phaseDiagnostic(item, r);
      expect(r.final.status, r.final.error).toBe('completed');
      expect(r.final.result).toEqual(native);
      expect(r.beforeCleanup).toEqual(item.durable);
      expect(r.after).toEqual(item.durable);
      expectCheckMetadata(item, r, publishes);
      if (publishes) {
        expect(item.durable.audit).toEqual([{ ID: 2 }]);
        expect(item.durable.pending).toEqual([{ ID: 7 }]);
      }
    },
  );
  if (publishes)
    test.each([false, true])(
      `O09-1113B-57 original CHECK AS commits pending and audit ${item.case} imported=%s`,
      async (imported) => {
        const { beforeCleanup } = await checked(imported, item);
        expect(beforeCleanup).toEqual(item.durable);
      },
    );
  if (item.action === 'script-error')
    test.each([false, true])(
      `O09-1113B-51 original CHECK AS exception returns99 to caller ${item.case} imported=%s`,
      async (imported) => {
        const { state } = await checked(imported, item);
        expect(state.status).toBe('completed');
        expect(state.result).toEqual(item.callerReturn);
      },
    );
}
test('W03 XF310 removal BD AS qualifies in both originals', () => {
  expect(provenanceErrors('.', removal)).toEqual([]);
  expect(removal.originalFilesUnchanged).toBe(true);
  const expected = ['normal', 'script-error', 'cancel', 'return99'].flatMap((action) =>
    ['pending', 'prefix'].map((p) => `${action}-${p}`),
  );
  const semantic = (items: typeof removal.binary.removalEndings) =>
    items.map(({ exceptionTrace, choiceStack, ...item }) => {
      expect(choiceStack).toContain('XF310.removeRow');
      expect(item.stages[1]!.rows).toBe(1);
      expect(item.durable.rows).toEqual(item.before.rows);
      expect(item.callerReturn.CALLER_AFTER).toBe('yes');
      expect(item.callerReturn.REMOVAL_BEFORE).toBe('yes');
      if (item.action === 'script-error') expect(exceptionTrace).toContain('removal BD AS failure');
      else expect(exceptionTrace).toBe('');
      return {
        ...item,
        stages: item.stages.map((s) => ({
          ...s,
          state: { ...s.state, scriptedChoice: { ...s.state.scriptedChoice, stack: null } },
        })),
      };
    });
  expect(removal.binary.removalEndings.map((item) => item.case)).toEqual(expected);
  expect(semantic(removal.binary.removalEndings)).toEqual(semantic(removal.pinned.removalEndings));
});
// Private host injection: the one SQL effect in the captured BD/AS body
// is enlisted at that exact phase, without enabling unported guest operators.
async function observeBorrowedRemoval(imported: boolean, item: Removal) {
  const f = model(imported, {
    ...item,
    definitionXml: item.definitionXml.replace(
      'instance.createTableOperator(&quot;INSERT INTO MW_AUDIT (ID) VALUES(2)&quot;).execute();',
      "instance.setStatusMessage(String(instance.getVariant('trace')));",
    ),
  });
  const path = mkdtempSync(join(tmpdir(), 'o09-borrowed-removal-'));
  const store = new ProjectStore(path);
  try {
    const id = store.create({ name: 'Borrowed removal' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const filename = join(path, id, 'data.sqlite3');
    using db = openDatabase(filename);
    using observer = new DatabaseSync(filename, { readOnly: true });
    for (const table of f.document.tables)
      for (const row of item.before[
        roles[table.id as keyof typeof roles] as keyof typeof item.before
      ]) {
        const columns = Object.keys(row);
        db.prepare(
          `INSERT INTO ${q(physicalTable(db, f.document.id, table.id))}(${columns.map(q).join(',')}) VALUES(${columns.map(() => '?').join(',')})`,
        ).run(...Object.values(row));
      }
    const read = (view: DatabaseSync) => ({
      data: Object.fromEntries(
        f.document.tables.map((table) => [
          roles[table.id as keyof typeof roles],
          view
            .prepare(
              `SELECT ${table.fields
                .filter((field) => !field.virtual)
                .map(({ id }) => q(id))
                .join(
                  ',',
                )} FROM ${q(physicalTable(view, f.document.id, table.id))} ORDER BY ${table.keys[0]!.fields.map(q).join(',')}`,
            )
            .all(),
        ]),
      ),
      audit: view.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
      versions: view.prepare('SELECT * FROM xtea_app_versions ORDER BY table_id,record_key').all(),
    });
    const session = newRuntimeSession(db, f.document, 1);
    bindSession(db, session, f.document);
    const identity = {
      sessionId: session.id,
      projectId: id,
      definitionId: f.document.id,
      definitionRevision: 1,
    };
    const workspace = testApplicationWorkspacePort(db, identity);
    const tx = new ApplicationTransactionCoordinator(workspace.port, identity);
    let prefix!: ReturnType<typeof read>;
    let traceBeforeChoice = '';
    let delivered = false;
    const run = new BorrowedXf000Execution(
      {
        document: f.document,
        coordinator: tx,
        classifyOperator: classifyTableOperatorConstruction,
        authorize: () => {},
        childAdapters: {
          XF310: async (fn, { owner }, parameters, _transfer, register) => {
            let closing = false;
            prefix = read(observer);
            const { rules, retainAggregate } = register(
              new OwnerClose(
                'XF310',
                () => {
                  closing = true;
                },
                { coordinator: tx, owner },
              ),
            );
            await rules.enableAsync(
              async ({ action, args }) => {
                expect(action).toBe('status');
                expect(
                  tx.manual(owner, (view) =>
                    executeTableOperator(
                      view,
                      f.document,
                      {
                        operation: 'insert',
                        table: '',
                        sqlConstructor: true,
                        sqlText: 'INSERT INTO MW_AUDIT (ID) VALUES(2)',
                        keys: [],
                        fields: '',
                        order: '',
                        distinct: false,
                      },
                      fn.id,
                    ),
                  ),
                ).toBe(1);
                traceBeforeChoice = String(args[0]);
                return null;
              },
              undefined,
              undefined,
              () => {
                closing = true;
              },
            );
            rules.mergeReturnMap({ RETURN_CODE: '21' });
            const key = { ID: String(parameters.ID) };
            const load = await loadBorrowedAggregateAsync(db, rules, fn.id, key, {
              isClosing: () => closing,
              onFault: (e) => {
                throw e;
              },
            });
            if (load.kind !== 'loaded') throw Error('Expected retained XF310 load');
            const frame = new AggregateFrame(db, fn.id, key, { rules, snapshot: load.snapshot });
            const snapshot = frame.restore();
            const act = retainAggregate(frame, () => closing);
            const result = await act({
              kind: 'remove',
              input: () => ({
                rowIndex: 0,
                aggregate: {
                  key,
                  definitionRevision: 1,
                  revision: snapshot.revision,
                  offerRevision: snapshot.offerRevision,
                  header: {},
                  rows: snapshot.rows.map(({ key, revision }) => ({
                    key,
                    revision,
                    operation: 'update',
                    values: {},
                  })),
                },
              }),
            });
            delivered = true;
            if (result.kind === 'closed') return result.result;
            expect(result).toMatchObject({ kind: 'removal', approved: true });
            const exited = await act({ kind: 'exit' });
            if (exited.kind !== 'closed') throw Error('Expected XF310 exit');
            return exited.result;
          },
        },
      },
      'MW_ROOT',
      item.parameters,
    );
    const pending = await run.start();
    if (pending.kind === 'failed') throw pending.error;
    if (pending.kind !== 'removal-approval')
      throw Error('Expected native removal approval: ' + pending.kind);
    expect(delivered).toBe(false);
    expect(pending.pending.dialog).toMatchObject({ rowNumber: 1, rowKind: 'current' });
    const parts = item.callerReturn.TRACE.split('H/BD/AS()|');
    expect(traceBeforeChoice).toBe(parts[0] + 'H/BD/AS()|');
    const atChoice = read(db);
    expect(atChoice.data.audit).toEqual([{ ID: 2 }]);
    expect(read(observer)).toEqual(prefix);
    expect(pending.receipts.map(({ reason }) => reason)).toEqual(
      item.checkpoint ? ['explicit'] : [],
    );
    const {
      stepId,
      dialog: { approvalId, revision },
    } = pending.pending;
    const final = await run.replyRemovalApproval({ stepId, approvalId, revision, approve: true });
    if (final.kind === 'failed') throw final.error;
    if (final.kind !== 'returned') throw Error('Expected caller return: ' + final.kind);
    return {
      final,
      prefix,
      atChoice,
      durable: read(observer),
      writer: read(db),
      reads: workspace.calls,
    };
  } finally {
    await store.closeExecutions();
    rmSync(path, { recursive: true, force: true });
  }
}

for (const item of removal.binary.removalEndings)
  test.each([false, true])(
    `11a borrowed U3 native approval CHECK ${item.case} imported=%s`,
    async (imported) => {
      const r = await observeBorrowedRemoval(imported, item);
      const publishes = item.action === 'normal' || item.action === 'return99';
      expect(r.final.result.returnMap).toEqual(item.callerReturn);
      expect(r.durable.data).toEqual(item.durable);
      expect(r.writer).toEqual(r.durable);
      expect(r.final.receipts.map(({ reason, auditRows }) => [reason, auditRows])).toEqual([
        ...(item.checkpoint ? [['explicit', 1]] : []),
        ...(publishes ? [['native-automatic', item.checkpoint ? 1 : 2]] : []),
      ]);
      expect(r.durable.audit).toEqual(publishes ? r.atChoice.audit : r.prefix.audit);
      expect(r.durable.versions).toEqual(publishes ? r.atChoice.versions : r.prefix.versions);
      const callerRewinds = item.callerReturn.RETURN_CODE === '99' ? 2 : 1; // Explicit rollback plus XF000's own error close.
      expect(r.reads.filter((call) => call === 'rewind')).toHaveLength(
        callerRewinds + (publishes ? 0 : 1),
      );
    },
  );

const bdPhases = ['detail BD', 'detail BD AR', 'header BD AS'];
function removalChoice(
  outcome: Awaited<ReturnType<ReturnType<typeof borrowedRemovalFixture>['remove']>>,
  rowKind: 'current' | 'new',
  rowNumber: number,
) {
  if (outcome.kind === 'failed') throw outcome.error;
  if (outcome.kind !== 'removal-approval')
    throw Error('Expected removal approval: ' + outcome.kind);
  expect(outcome.pending.dialog).toMatchObject({ rowKind, rowNumber });
  const {
    stepId,
    dialog: { approvalId, revision },
  } = outcome.pending;
  return { stepId, approvalId, revision };
}

for (const imported of [false, true]) {
  test.each(['batch-fatal', 'batch'] as const)(
    '11b retained CHECK %s imported=' + imported,
    async (scenario) => {
      const fatal = scenario === 'batch-fatal';
      const f = borrowedRemovalFixture(scenario, imported);
      try {
        const state = await f.start();
        const { stepId, dialog } = state.pending!;
        if (dialog.kind !== 'aggregate') throw Error('Missing editor');
        const { snapshot } = dialog;
        const current = snapshot.rows.map(({ key, revision }) => ({
          operation: 'delete' as const,
          key,
          revision,
          values: {},
        }));
        const added = { operation: 'create' as const, values: { SEQ: '3', LABEL: 'new draft' } };
        const P = f.prefix();
        const A = f.live();
        const first = removalChoice(
          await f.remove({
            stepId,
            action: 'check',
            values: {},
            aggregate: {
              key: snapshot.header.key,
              definitionRevision: snapshot.definitionRevision,
              revision: snapshot.revision,
              offerRevision: snapshot.offerRevision,
              header: {},
              rows: fatal ? current : [added, ...current],
            },
            ...(fatal ? {} : { removeNewRows: [0] }),
          }),
          fatal ? 'current' : 'new',
          1,
        );
        const B = f.live();
        expect(B.rows).toEqual(P.rows);
        expect(B.audit).toEqual([
          ...A.audit,
          {
            operation: 'operator-update',
            before_json: '{"table":"U3_MARK","rows":[{"ID":"3","TEXT":"before","UPDCOUNTER":"0"}]}',
            after_json:
              '{"table":"U3_MARK","rows":[{"ID":"3","TEXT":"summary B","UPDCOUNTER":"0"}]}',
          },
        ]);
        expect(
          B.versions.filter((row) => row.table_id !== 'U3_MARK' || row.record_key !== '["3"]'),
        ).toEqual(A.versions);
        expect(
          B.versions.find((row) => row.table_id === 'U3_MARK' && row.record_key === '["3"]')?.token,
        ).toEqual(expect.any(String));
        expect(f.read()).toEqual(P);
        expect(f.phases).toEqual(bdPhases);
        const second = removalChoice(
          await f.run.replyRemovalApproval({ ...first, approve: true }),
          'current',
          1,
        );
        expect(f.read()).toEqual(B);
        const later = f.live();
        expect(later.rows).toEqual(B.rows);
        expect(later.audit).toEqual([
          ...B.audit,
          {
            operation: 'operator-update',
            before_json: '{"table":"U3_MARK","rows":[{"ID":"5","TEXT":"before","UPDCOUNTER":"0"}]}',
            after_json: '{"table":"U3_MARK","rows":[{"ID":"5","TEXT":"later B","UPDCOUNTER":"0"}]}',
          },
        ]);
        expect(
          later.versions.filter((row) => row.table_id !== 'U3_MARK' || row.record_key !== '["5"]'),
        ).toEqual(B.versions);
        expect(
          later.versions.find((row) => row.table_id === 'U3_MARK' && row.record_key === '["5"]')
            ?.token,
        ).toEqual(expect.any(String));
        const expected = [
          ...bdPhases,
          'CHECK header',
          ...(!fatal ? ['CHECK detail 1:row 1'] : []),
          'CHECK detail 2:row 2',
          'CHECK AS',
          ...bdPhases,
        ];
        expect(f.phases).toEqual(expected);
        const refused = { ...second, approve: true };
        for (const forged of [
          { ...first, approve: true },
          { ...refused, revision: first.revision },
          { ...refused, approvalId: first.approvalId },
        ])
          expect(() => f.run.replyRemovalApproval(forged)).toThrow(
            expect.objectContaining({ status: 409 }),
          );
        expect(f.phases).toEqual(expected);
        expect(f.access.inputReads).toBe(1);
        expect(f.live()).toEqual(later);
        expect(f.read()).toEqual(B);
        const afterSecond = await f.run.replyRemovalApproval({ ...second, approve: fatal });
        const final = fatal
          ? afterSecond
          : await f.run.replyRemovalApproval({
              ...removalChoice(afterSecond, 'current', 2),
              approve: true,
            });
        if (final.kind === 'failed') throw final.error;
        expect(final).toMatchObject({
          kind: 'returned',
          result: { returnMap: { CHILD: fatal ? '99' : '21', CHECK: 'summary' } },
        });
        expect(f.phases).toEqual([
          ...expected,
          ...(!fatal ? bdPhases : []),
          'CHECK header',
          ...(!fatal ? ['CHECK detail 1:row 1'] : []),
          'CHECK AS',
        ]);
        expect(final.receipts.map(({ reason, auditRows }) => [reason, auditRows])).toEqual([
          ['explicit', 1],
          ['native-automatic', 3],
          ...(!fatal ? [['native-automatic', 2]] : []),
        ]);
        if (fatal) {
          expect(final.diagnostics).toEqual([expect.stringContaining('later BD summary fault')]);
          expect(f.rewinds).toEqual([{ before: later, after: B }]);
          expect(f.read()).toEqual(B);
        } else {
          expect(f.rowResult()).toMatchObject({
            queued: 1,
            rows: [{ operation: 'update' }, { operation: 'delete' }],
          });
          expect(f.read()).toEqual(f.beforeReturn());
          expect(f.read().rows).toEqual(P.rows);
          expect(f.read().audit.slice(0, later.audit.length)).toEqual(later.audit);
          expect(f.read().audit.at(-1)?.before_json).toBe(later.audit.at(-1)?.after_json);
          expect(
            f
              .read()
              .versions.find((row) => row.table_id === 'U3_MARK' && row.record_key === '["5"]')
              ?.token,
          ).not.toBe(
            later.versions.find((row) => row.table_id === 'U3_MARK' && row.record_key === '["5"]')
              ?.token,
          );
        }
      } finally {
        await f.dispose();
      }
    },
  );

  test('11b preapproved CURRENT skips BD on embedded CHECK imported=' + imported, async () => {
    const f = borrowedRemovalFixture('batch-reuse', imported);
    try {
      const { stepId, dialog } = (await f.start()).pending!;
      if (dialog.kind !== 'aggregate') throw Error('Missing editor');
      const { snapshot } = dialog;
      const reply = removalChoice(
        await f.remove({
          stepId,
          action: 'aggregateRemove',
          rowIndex: 0,
          aggregate: {
            key: snapshot.header.key,
            revision: snapshot.revision,
            definitionRevision: snapshot.definitionRevision,
            offerRevision: snapshot.offerRevision,
            header: {},
            rows: snapshot.rows.map(({ key, revision }) => ({
              key,
              revision,
              operation: 'update',
              values: {},
            })),
          },
        }),
        'current',
        1,
      );
      const B = f.live();
      const final = await f.run.replyRemovalApproval({ ...reply, approve: true });
      if (final.kind === 'failed') throw final.error;
      expect(final.kind).toBe('returned');
      const tail = ['CHECK header', 'CHECK detail 2:row 2', 'CHECK AS'];
      expect(f.phases).toEqual([...bdPhases, ...tail, ...tail]);
      expect(f.rowResult()).toMatchObject({
        queued: 1,
        rows: [{ operation: 'delete' }, { operation: 'update' }],
      });
      expect(f.read()).toEqual(B);
      expect(final.receipts.map(({ reason, auditRows }) => [reason, auditRows])).toEqual([
        ['explicit', 1],
        ['native-automatic', 3],
        ['native-automatic', 0],
      ]);
    } finally {
      await f.dispose();
    }
  });
}

test.each(['revision', 'field'] as const)(
  '11b refuses a later invalid %s before the first BD or wait',
  async (invalid) => {
    const f = borrowedRemovalFixture('batch');
    try {
      const { stepId, dialog } = (await f.start()).pending!;
      if (dialog.kind !== 'aggregate') throw Error('Missing editor');
      const { snapshot } = dialog;
      const pending = f.live();
      const waits = f.workspace.calls.filter((call) => call === 'wait').length;
      const result = await f.remove({
        stepId,
        action: 'check',
        values: {},
        aggregate: {
          key: snapshot.header.key,
          definitionRevision: snapshot.definitionRevision,
          revision: snapshot.revision,
          offerRevision: snapshot.offerRevision,
          header: {},
          rows: snapshot.rows.map(({ key, revision }, index): AggregateWrite['rows'][number] => ({
            key,
            revision: index && invalid === 'revision' ? '0'.repeat(64) : revision,
            operation: 'delete',
            values: index && invalid === 'field' ? { UNKNOWN: 'injected' } : {},
          })),
        },
      });
      expect(result.kind).toBe('returned');
      expect(f.rowResult()).toMatchObject({
        queued: 0,
        diagnostic: expect.stringContaining(invalid === 'field' ? 'UNKNOWN' : '明細'),
      });
      expect(f.workspace.calls.filter((call) => call === 'wait')).toHaveLength(waits);
      expect(f.phases).toEqual([]);
      expect(f.live()).toEqual(pending);
      expect(f.read()).toEqual(f.prefix());
      expect(f.workspace.receipts).toHaveLength(1);
    } finally {
      await f.dispose();
    }
  },
);

test.each([true, false])(
  '11b second approval refuses external row change before consuming choice %s',
  async (approve) => {
    const f = borrowedRemovalFixture('batch-external');
    try {
      const { stepId, dialog } = (await f.start()).pending!;
      if (dialog.kind !== 'aggregate') throw Error('Missing editor');
      const { snapshot } = dialog;
      const first = removalChoice(
        await f.remove({
          stepId,
          action: 'check',
          values: {},
          aggregate: {
            key: snapshot.header.key,
            definitionRevision: snapshot.definitionRevision,
            revision: snapshot.revision,
            offerRevision: snapshot.offerRevision,
            header: {},
            rows: snapshot.rows.map(({ key, revision }) => ({
              key,
              revision,
              operation: 'delete',
              values: {},
            })),
          },
        }),
        'current',
        1,
      );
      const A = f.live();
      const second = removalChoice(
        await f.run.replyRemovalApproval({ ...first, approve: true }),
        'current',
        1,
      );
      expect(f.live()).toEqual(A);
      expect(f.read()).toEqual(A);
      expect(A.audit.at(-1)?.after_json).toContain('summary B');
      expect(A.versions).toContainEqual({
        table_id: 'U3_MARK',
        record_key: '["3"]',
        token: expect.any(String),
      });
      const phases = [...f.phases];
      const receipts = [...f.workspace.receipts];
      f.externalChange();
      const changed = f.read();
      expect(changed.rows[1]!.LABEL).toBe('external SQL');
      expect(changed.audit).toEqual(A.audit);
      expect(changed.marks).toEqual(A.marks);
      expect(changed.versions).toEqual(
        A.versions.map((row) =>
          row.table_id === 'U3_TASK' && row.record_key === '["2026","A","2"]'
            ? { ...row, token: 'external-token' }
            : row,
        ),
      );
      expect(() => f.run.replyRemovalApproval({ ...second, approve })).toThrow(
        '明細が別の処理で変更されました',
      );
      // Still the exact waiting token, not the stale-token/replay branch.
      expect(() => f.run.replyRemovalApproval({ ...second, approve })).toThrow(
        '明細が別の処理で変更されました',
      );
      expect(f.phases).toEqual(phases);
      expect(f.access.inputReads).toBe(1);
      expect(f.workspace.receipts).toEqual(receipts);
      expect(f.live()).toEqual(changed);
      expect(f.read()).toEqual(changed);
    } finally {
      await f.dispose();
    }
  },
);

const removals = new Map<string, ReturnType<typeof observe>>();
function removedInLegacyLane(imported: boolean, item: Removal) {
  const key = item.case + imported;
  if (!removals.has(key)) removals.set(key, observe(imported, item, true));
  return removals.get(key)!;
}
for (const item of removal.binary.removalEndings) {
  const publishes = ['normal', 'return99'].includes(item.action);
  const fatal = item.action === 'script-error';
  test.each([false, true])(
    `W03 removal BD AS common controls ${item.case} imported=%s`,
    async (imported) => {
      const r = await removedInLegacyLane(imported, item);
      const expected = item.callerReturn;
      const [before, tail] = expected.TRACE.split('D/BD/BR()|');
      expect(tail).toBeDefined();
      const removalTrace = 'D/BD/BR()|D/BD/BR(DR)|D/BD/AR(DR)|D/BD/AR()|H/BD/AS()|';
      const readAfter = 'H/BU/BR()|H/BU/BR(HR)|H/BU/AR(HR)|H/BU/AR()|';
      const checkedDetail = 'D/BU/BR()|D/BU/BR(DR)|D/BU/AR(DR)|D/BU/AR()|H/BU/AS()|D/BU/AS()|';
      expect(expected.TRACE).toBe(before + removalTrace + readAfter + checkedDetail);
      const webTrace = fatal ? before + removalTrace : expected.TRACE;
      expect(r.state.status).toBe(publishes ? 'waiting' : 'completed');
      if (fatal)
        expect(r.state.logs).toEqual([expect.stringContaining('[BD/AS()]: removal BD AS failure')]);
      if (r.state.status === 'waiting') {
        expect(r.state.pending!.dialog.kind).toBe('aggregate');
        const d = r.state.pending!.dialog as AggregateDialog;
        expect(d.snapshot.header.values['RE_HEAD.TRACE']).toBe(webTrace);
        expect(d.message).toContain(
          fatal ? '[BD/AS()]: removal BD AS failure' : 'まだ保存していません',
        );
      }
      expect(r.final.status).toBe('completed');
      expect(r.final.result).toEqual({
        ...expected,
        TRACE: webTrace,
        AUDIT_COUNT: expected.AUDIT_COUNT,
        RETURN_CODE: expected.RETURN_CODE,
      });
      const durable = { ...item.before, pending: item.checkpoint ? [{ ID: 7 }] : [], audit: [] };
      expect(r.beforeCleanup).toEqual(item.durable);
      expect(r.after).toEqual(item.durable);
      expectCheckMetadata(item, r, publishes);
      expect(item.durable).toEqual(
        publishes ? { ...durable, pending: [{ ID: 7 }], audit: [{ ID: 2 }] } : durable,
      );
    },
  );
  if (fatal)
    test.each([false, true])(
      `O09-1113B-35 original removal BD AS continues CHECK after exception ${item.case} imported=%s`,
      async (imported) => {
        const r = await observe(imported, item, true, false, false, 'public-removal');
        // The full Map includes exact event order, the caller's live audit count and Map99.
        expect(r.final.result).toEqual(item.callerReturn);
        expect(r.beforeCleanup).toEqual(item.durable);
        expect(r.after).toEqual(item.durable);
        expect(r.final.commits).toBe(item.checkpoint ? 1 : 0);
        expectCheckMetadata(item, r, false);
      },
    );
  else
    test.each([false, true])(
      `O09-1113B-35 original removal BD AS precedes follow-up CHECK ${item.case} imported=%s`,
      async (imported) => {
        expect((await removedInLegacyLane(imported, item)).final.result!.TRACE).toBe(
          item.callerReturn.TRACE,
        );
      },
    );
  if (publishes)
    test.each([false, true])(
      `O09-1113B-57 original removal follow-up CHECK publishes audit ${item.case} imported=%s`,
      async (imported) => {
        const r = await removedInLegacyLane(imported, item);
        expect({ data: r.beforeCleanup, count: r.final.result!.AUDIT_COUNT }).toEqual({
          data: item.durable,
          count: item.callerReturn.AUDIT_COUNT,
        });
      },
    );
  if (fatal)
    test.each([false, true])(
      `O09-1113B-51 original removal BD AS error returns to caller ${item.case} imported=%s`,
      async (imported) => {
        const r = await removedInLegacyLane(imported, item);
        expect(r.state.status).toBe('completed');
        expect(r.state.result!.RETURN_CODE).toBe(item.callerReturn.RETURN_CODE);
      },
    );
}
function cancelCode(item: Case) {
  return item.action === 'cancel' && item.phase !== 'detail-BC';
}
function bcData(item: Case) {
  return item.action === 'return99' && item.phase === 'detail-BC';
}
const observations = new Map<string, ReturnType<typeof observe>>();
function observed(imported: boolean, item: Case) {
  const key = imported + item.case;
  if (!observations.has(key)) observations.set(key, observe(imported, item));
  return observations.get(key)!;
}
for (const item of reference.binary.mixedWriteEndings) {
  test.each([false, true])(
    `W03 generated mixed write common controls ${item.case} imported=%s`,
    async (imported) => {
      nativeCompletion(item, await observed(imported, item));
    },
  );
  if (item.action === 'script-error')
    test.each([false, true])(
      `O09-1113B-51 original write error closes and caller resumes ${item.case} imported=%s`,
      async (imported) => {
        const result = await observed(imported, item);
        expect(result.state.status).toBe('completed');
        expect(result.state.result).toEqual(item.callerReturn);
      },
    );
  if (bcData(item))
    test.each([false, true])(
      `O09-1113B-52 original new-row BC SQL survives preparation ${item.case} imported=%s`,
      async (imported) => {
        expect((await observed(imported, item)).after.audit).toEqual(item.durable.audit);
      },
    );
  if (cancelCode(item))
    test.each([false, true])(
      `O09-1113B-53 original cancelled write reports20 ${item.case} imported=%s`,
      async (imported) => {
        expect((await observed(imported, item)).state.result!.RETURN_CODE).toBe(
          item.callerReturn.RETURN_CODE,
        );
      },
    );
}
