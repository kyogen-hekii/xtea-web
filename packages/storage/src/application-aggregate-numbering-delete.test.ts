import { expect, test, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  newTable,
  newField,
  newFunction,
  executionReplySchema,
  type AggregateDialog,
  type AppAggregate,
  type AggregateWrite,
  type ExecutionState,
  type ModelScript,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { aggregateNumberingDeleteFixture } from '../../../tests/fixtures/aggregate-numbering-delete';
import { numberingFixture } from '../../../tests/fixtures/numbering';
import { systemVariantsFixture } from '../../../tests/fixtures/system-variants';
import { testApplicationWorkspacePort } from '../../../tests/fixtures/application-workspace-test-port';
import { RuleExecution } from './application-rule-execution';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import {
  AggregateFrame,
  currentApplicationRevision,
  loadBorrowedAggregateAsync,
  planApplicationAggregateTrial,
  stageAggregateAddition,
  type PreparedWrite,
} from './application-runtime';
import { ApplicationTransactionCoordinator } from './application-transaction-coordinator';
import {
  classifyTableOperatorConstruction,
  executeTableOperator,
} from './application-table-operator';
import { BorrowedXf000Execution } from './application-execution';
import { OwnerClose } from './application-owner-close';
import { bindSession, newRuntimeSession } from './application-session';
import { isTerminalHostError } from './errors';
import { numberingJournalPath } from './numbering-journal';
const script = (id: string, event: string, phase: string, text: string): ModelScript => ({
  id,
  name: id,
  event,
  phase,
  text,
  attributes: {},
});
function setup(schedule = false, count = 2, sessionWorkspaceRoots = false) {
  const f = aggregateNumberingDeleteFixture(schedule);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'r22-')));
  const id = store.create({ name: f.document.id }).id;
  if (sessionWorkspaceRoots) store.enableSessionWorkspaceRoots();
  const apply = () => {
    const revision = store.application(id).revision;
    store.saveApplication(id, revision, f.definition);
    store.applyApplication(id, revision + 1, f.document.id);
    return revision + 1;
  };
  apply();
  for (const key of [f.key, f.otherKey]) {
    store.writeApplicationRecord(id, 'HeaderEdit', 'create', {
      definitionRevision: 1,
      values: { ...key, TITLE: 'original' },
    });
    for (let i = 0; i < count; i++)
      store.writeApplicationRecord(id, 'LineEdit', 'create', {
        definitionRevision: 1,
        values: { ...f.rowLinks(key), TEXT: 'row ' + (i + 1) },
      });
  }
  const start = (key = f.key, parameters = {}, functionId = 'Aggregate') =>
    store.startExecution(
      id,
      functionId,
      {
        requestId: randomUUID(),
        definitionRevision: store.application(id).activeRevision!,
        parameters: { ...key, ...parameters },
      },
      'owner',
    );
  const reply = (state: ExecutionState, payload: object) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, values: {}, cancel: false, ...payload },
      'owner',
    );
  const raw = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        header: db
          .prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.header.id)))
          .all(),
        rows: db
          .prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.line.id)))
          .all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      db.close();
    }
  };
  return { ...f, store, id, apply, start, reply, raw };
}
function dialog(state: ExecutionState) {
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending!.dialog.kind, state.error).toBe('aggregate');
  return state.pending!.dialog as AggregateDialog;
}
function input(state: ExecutionState): AggregateWrite {
  return draftFromSnapshot(dialog(state).snapshot);
}
function draftFromSnapshot(snapshot: AppAggregate): AggregateWrite {
  return {
    key: snapshot.header.key,
    revision: snapshot.revision,
    definitionRevision: snapshot.definitionRevision,
    offerRevision: snapshot.offerRevision,
    header: {},
    rows: snapshot.rows.map((row) => ({
      operation: 'update',
      key: row.key,
      revision: row.revision,
      values: {},
    })),
  };
}

for (const imported of [false, true])
  test.each([
    'save open',
    'save conflict',
    'save closing',
    'save BU catch',
    'save NEW BC catch',
    'save validation open',
    'save validation closing',
    'save invalid queue',
    'save AU throw',
    'save oversized wire',
    'save header count',
    'save detail update count',
    'save detail insert count',
    'save generated duplicate',
    'save insert metadata fault',
    'save transaction lost',
    'delete No',
    'delete AD close',
    'delete header count',
    'delete AD throw',
    'delete conflict',
    'delete invalid wire',
    'delete oversized wire',
    'veto open',
    'veto retry',
    'veto EXIT',
    'veto MENU',
    'veto DELETE',
    'veto UPDATE',
    'veto CHECK',
    'veto CHECK owner',
    'veto REMOVE_ROW',
  ] as const)('10b retained XF310 %s, imported=' + imported, async (scenario) => {
    const f = aggregateNumberingDeleteFixture();
    const deleting = !scenario.startsWith('save');
    const veto = scenario.startsWith('veto');
    const retryVeto = scenario === 'veto retry';
    const closeOnly = veto && scenario !== 'veto open' && !retryVeto;
    const localBC = scenario === 'save NEW BC catch';
    const validation = scenario.startsWith('save validation');
    const validationClosing = scenario === 'save validation closing';
    const invalidQueue = scenario === 'save invalid queue';
    const declined = scenario === 'delete No';
    const rejectDelete = scenario === 'delete header count';
    const duplicate = scenario === 'save generated duplicate';
    const metadata = scenario === 'save insert metadata fault';
    const oversized = scenario.endsWith('oversized wire');
    const saveConflict = scenario === 'save conflict';
    const reverseQueue = scenario === 'delete conflict';
    const conflictExpected = saveConflict || reverseQueue;
    const largeReturn = `var shared={text:'x'.repeat(512)};
      for(var i=0;i<18;i++) shared={left:shared,right:shared};
      instance.getReturnMap().put('HUGE',shared);`;
    const rejectDetailUpdate = scenario === 'save detail update count';
    const rejectDetailInsert = scenario === 'save detail insert count';
    const rejectHeader = scenario === 'save header count';
    const localBU = scenario === 'save BU catch';
    const loseTransaction = scenario === 'save transaction lost';
    const invalidWire = scenario === 'delete invalid wire';
    const tail = newTable('WRITE_TAIL', 'Borrowed write marks');
    tail.fields = [{ ...newField('ID', 'ID'), type: 'INTEGER', size: 6, nullable: false }];
    tail.keys = [{ type: 'PK', fields: ['ID'] }];
    const root = newFunction('WriteParent', f.header, 'XF000');
    root.scripts = [
      script(
        'call',
        'execute',
        '',
        `
      instance.createTableOperator('INSERT INTO WRITE_TAIL (ID) VALUES (1)').execute(); instance.commit();
      instance.createTableOperator('INSERT INTO WRITE_TAIL (ID) VALUES (2)').execute();
      session.setAttribute('write turn','entered');
      const returned=session.executeFunction('Aggregate',instance.getParmMap());
      instance.getReturnMap().put('CODE',returned.get('RETURN_CODE'));
      instance.getReturnMap().put('END',returned.get('END'));
      instance.getReturnMap().put('ROUTE',returned.get('RETURN_TO'));
      ${localBC ? "instance.getReturnMap().put('BC',returned.get('BC'));" : ''}
      ${
        scenario === 'delete conflict'
          ? `var alias=instance.getParmMap().get('child alias');
        instance.getReturnMap().put('ALIAS_OK',alias===returned && alias.get('RETURN_CODE')==='30');`
          : ''
      }`,
      ),
    ];
    f.document.tables.push(tail);
    f.document.functions.push(root);
    f.header.scripts = [
      script(
        'before-update',
        'BU',
        'BR()',
        `if(Documents_TITLE.value==='draft') {
        instance.setStatusMessage('H/BU');
        ${scenario === 'save closing' ? "instance.setErrorAndCloseFunction(); instance.getReturnMap().put('RETURN_CODE','00');" : ''}
        ${localBU ? "throw Error('local BU fault');" : ''}
        ${validation ? "Documents_TITLE.setError('validation veto');" : ''}
        ${validationClosing ? 'instance.setErrorAndCloseFunction();' : ''}
      }`,
      ),
      ...(validation
        ? [
            script(
              'summary-validation',
              'BU',
              'AS()',
              `if(Documents_TITLE.value==='draft') {
        instance.setStatusMessage('H/AS'); instance.getReturnMap().put('END','after validation');
      }`,
            ),
          ]
        : []),
      script(
        'after-update',
        'AU',
        '',
        `
        instance.setStatusMessage('H/AU'); instance.getReturnMap().put('END','after AU');
        Documents_TITLE.setError('AU count ignored');
        ${scenario === 'save AU throw' ? "throw Error('outer AU fault');" : "instance.getReturnMap().put('RETURN_CODE','99');"}
        ${saveConflict ? "instance.getReturnMap().remove('RETURN_CODE');" : ''}
        ${!deleting && oversized ? largeReturn : ''}`,
      ),
      script(
        'before-delete',
        'BD',
        '',
        `
        instance.setStatusMessage('H/BD'); instance.getReturnMap().put('END','header BD');
        ${veto ? `${retryVeto ? "if(Documents_TITLE.value!=='retry') " : ''} Documents_TITLE.setError('header veto');` : ''}`,
      ),
      script(
        'after-delete',
        'AD',
        '',
        `
        instance.setStatusMessage('H/AD'); instance.getReturnMap().put('END','after AD');
        Documents_TITLE.setError('AD count ignored');
        ${scenario === 'delete AD close' ? 'instance.setErrorAndCloseFunction();' : ''}
        ${scenario === 'delete AD throw' ? "throw Error('outer AD fault');" : ''}
        ${deleting && oversized ? largeReturn : ''}
        ${scenario === 'delete conflict' ? "instance.getParmMap().put('child alias',instance.getReturnMap());" : ''}
        ${
          invalidWire
            ? `Object.defineProperty(instance.getReturnMap().data, 'ILLEGAL', {
          enumerable:true, configurable:true,
          get() { session.setAttribute('illegal getter', 'ran'); return 'unsupported'; },
        });`
            : ''
        }`,
      ),
    ];
    f.line.scripts = [
      script(
        'detail-update',
        'AU',
        '',
        `
        instance.setStatusMessage('D/AU'+String(Entries_POS.value));
        Entries_TEXT.setError('AU count ignored');`,
      ),
      ...(localBC
        ? [
            script(
              'new-bc-fault',
              'BC',
              'BR()',
              `if (Entries_TEXT.value==='bc fault') {
          instance.setStatusMessage('D/BC'); instance.getReturnMap().put('BC','kept');
          Entries_TEXT.value='BC edited'; throw Error('local NEW BC fault');
        }`,
            ),
            script(
              'new-bc-unreached',
              'BC',
              'AR()',
              `if(Entries_TEXT.value==='BC edited') instance.setStatusMessage('D/BC AR');`,
            ),
          ]
        : []),
      script(
        'detail-create',
        'AC',
        '',
        `
        if(Entries_TEXT.value==='new detail' || Entries_TEXT.value==='BC edited')
          instance.setStatusMessage('D/AC '+Entries_TEXT.value);`,
      ),
      script('queued-only', 'BD', 'BR()', "throw Error('replayed removal admission');"),
      script(
        'detail-delete',
        'AD',
        '',
        `
        instance.setStatusMessage('D/AD'+String(Entries_POS.value)); Entries_TEXT.setError('AD count ignored');
        ${closeOnly ? "instance.cancelWithMessage('');" : ''}`,
      ),
    ];
    const definition = (() => {
      if (!imported) return f.definition;
      const { bundle, sources } = importLegacyFiles({
        name: 'Retained write',
        files: [
          {
            name: 'write.xeaf',
            base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
          },
        ],
      });
      return applicationFromLegacy(
        bundle,
        Object.fromEntries(sources.map(({ document, tree }) => [document.id, tree])),
      );
    })();
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-borrowed-write-')));
    try {
      const document = definition.documents[0]!;
      const id = store.create({ name: 'Borrowed write' }).id;
      store.saveApplication(id, 0, definition);
      store.applyApplication(id, 1, document.id);
      for (const key of [f.key, f.otherKey]) {
        store.writeApplicationRecord(id, 'HeaderEdit', 'create', {
          definitionRevision: 1,
          values: { ...key, TITLE: 'before' },
        });
        for (const POS of ['1', '2'])
          store.writeApplicationRecord(id, 'LineEdit', 'create', {
            definitionRevision: 1,
            values: { ...f.rowLinks(key), POS, TEXT: 'before ' + POS },
          });
      }
      const path = join(store.root, id, 'data.sqlite3');
      using db = openDatabase(path);
      using observer = new DatabaseSync(path, { readOnly: true });
      const session = newRuntimeSession(db, document, 1);
      bindSession(db, session, document);
      const table = (name: string) => quote(physicalTable(db, document.id, name));
      if (rejectHeader || loseTransaction)
        db.exec(`CREATE TRIGGER skip_h BEFORE UPDATE ON ${table('Documents')}
        WHEN NEW.TITLE='draft' BEGIN SELECT RAISE(${loseTransaction ? "ROLLBACK,'write lost its transaction'" : 'IGNORE'}); END;`);
      if (rejectDetailUpdate || rejectDetailInsert)
        db.exec(`CREATE TRIGGER skip_d BEFORE ${rejectDetailUpdate ? 'UPDATE' : 'INSERT'} ON ${table('Entries')}
        WHEN NEW.TEXT='${rejectDetailUpdate ? 'draft 1' : 'new detail'}' BEGIN SELECT RAISE(ABORT,'native count rejection'); END;`);
      if (rejectDelete)
        db.exec(`CREATE TRIGGER skip_delete BEFORE DELETE ON ${table('Documents')}
        WHEN OLD.REGION='north' BEGIN SELECT RAISE(IGNORE); END;`);
      if (metadata)
        db.exec(`CREATE TRIGGER fail_version BEFORE INSERT ON xtea_app_versions
        WHEN NEW.table_id='Entries' AND NEW.record_key='["north","A","3"]'
        BEGIN SELECT RAISE(ABORT,'version write failed'); END;`);
      const read = (view: DatabaseSync) => ({
        rows: ['Documents', 'Entries', 'WRITE_TAIL'].map((name) =>
          view
            .prepare(`SELECT * FROM ${table(name)} ORDER BY 1,2${name === 'Entries' ? ',3' : ''}`)
            .all(),
        ),
        audit: view.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: view
          .prepare(
            'SELECT table_id,record_key,token FROM xtea_app_versions ORDER BY table_id,record_key',
          )
          .all(),
      });
      const initial = read(observer);
      const identity = {
        sessionId: session.id,
        projectId: id,
        definitionId: document.id,
        definitionRevision: 1,
      };
      const workspace = testApplicationWorkspacePort(db, identity);
      const rewinds: ReturnType<typeof read>[] = [];
      const replacements: ReturnType<typeof read>[] = [];
      const tx = new ApplicationTransactionCoordinator(
        {
          ...workspace.port,
          rewind: (use) => {
            rewinds.push(read(db));
            const outcome = workspace.port.rewind(use);
            if (outcome.kind === 'borrowed') replacements.push(read(db));
            return outcome;
          },
        },
        identity,
      );
      const phases: string[] = [];
      let durable!: ReturnType<typeof read>;
      const admissions: string[] = [];
      let refusedInput = 0;
      let actionDelivered = false;
      let projectionCount = () => 0;
      let conflictedView: ReturnType<typeof read> | undefined;
      const deleteOrder = reverseQueue ? [2, 1] : [1, 2];
      const run = new BorrowedXf000Execution(
        {
          document,
          coordinator: tx,
          classifyOperator: classifyTableOperatorConstruction,
          authorize: () => {},
          childAdapters: {
            XF310: async (fn, { owner }, _parameters, _transfer, register) => {
              let closing = false;
              const receiver = new OwnerClose(
                'XF310',
                () => {
                  closing = true;
                },
                { coordinator: tx, owner },
              );
              const { rules, run: check, retainAggregate } = register(receiver);
              const live = () => tx.manual(owner, read);
              durable = read(observer);
              const projectionSpy = vi.spyOn(rules, 'projectOffer');
              projectionCount = () => projectionSpy.mock.calls.length;
              expect(durable.rows[2]).toEqual([{ ID: 1, UPDCOUNTER: 0 }]);
              expect(live().rows[2]!.map((row) => row.ID)).toEqual([1, 2]);
              await rules.enableAsync(
                async ({ action, args }) => {
                  if (action !== 'status') throw Error('Unexpected retained write control');
                  const phase = String(args[0]);
                  phases.push(phase);
                  expect(read(observer)).toEqual(durable);
                  const insert = (sqlText: string) =>
                    expect(
                      tx.manual(owner, (view) =>
                        executeTableOperator(
                          view,
                          document,
                          {
                            operation: 'insert',
                            table: '',
                            keys: [],
                            fields: '',
                            order: '',
                            distinct: false,
                            sqlConstructor: true,
                            sqlText,
                          },
                          fn.id,
                        ),
                      ),
                    ).toBe(1);
                  if ((phase === 'H/AD' && reverseQueue) || (phase === 'H/AU' && saveConflict))
                    workspace.conflicts.remaining = 1;
                  if (phase === 'D/AU1' && duplicate)
                    insert(
                      `INSERT INTO "Entries" (AREA,BOOK,POS,TEXT) VALUES ('north','A',3,'from AU')`,
                    );
                  if (phase === 'D/AU2' && duplicate) {
                    expect(live().rows[2]).toEqual(durable.rows[2]);
                    expect(live().rows[1]!.some((row) => row.TEXT === 'from AU')).toBe(false);
                  }
                  if (phase === 'H/BD' || phase === 'H/AU' || phase === 'H/AS')
                    insert('INSERT INTO WRITE_TAIL(ID) VALUES (3)');
                  return null;
                },
                undefined,
                undefined,
                () => {
                  closing = true;
                },
              );
              rules.mergeReturnMap({ RETURN_CODE: '21' });
              const loaded = await loadBorrowedAggregateAsync(db, rules, fn.id, f.key, {
                isClosing: () => closing,
                onFault: (error) => {
                  throw error;
                },
              });
              if (loaded.kind !== 'loaded') throw Error('expected editable aggregate');
              const frame = new AggregateFrame(db, fn.id, f.key, {
                rules,
                snapshot: loaded.snapshot,
              });
              const act = retainAggregate(frame, () => closing);
              const draft = draftFromSnapshot(frame.restore());
              if (deleting || invalidQueue) {
                const entries = [...frame.snapshot.rows.entries()];
                if (reverseQueue) entries.reverse();
                for (const [index, row] of invalidQueue ? entries.slice(0, 1) : entries) {
                  // Trusted existing CURRENT queue: stage 11 owns its admission.
                  // DELETE must consume it without rerunning its BD references/AS.
                  const table = document.tables.find(({ id }) => id === 'Entries')!;
                  const values = Object.fromEntries(
                    table.fields.map(({ id }) => [id, row.values['Entries.' + id] ?? null]),
                  );
                  const key = JSON.stringify([row.key.AREA, row.key.BOOK, row.key.POS]);
                  frame.removedRows.set(key, {
                    signature: JSON.stringify([row.revision, values]),
                    entry: {
                      table,
                      fn,
                      operation: 'delete',
                      event: 'D',
                      before: row,
                      values,
                      scope: row.values,
                      scopeWrites: {},
                    },
                  });
                  if (deleting) draft.rows[index]!.operation = 'delete';
                }
              }
              if (!deleting) {
                draft.header.TITLE = 'draft';
                for (const [index, row] of draft.rows.entries())
                  row.values.TEXT = 'draft ' + (index + 1);
                if (rejectDetailInsert || localBC)
                  draft.rows.unshift({
                    operation: 'create',
                    values: { TEXT: localBC ? 'bc fault' : 'new detail' },
                  });
                if (duplicate || metadata)
                  draft.rows.splice(1, 0, { operation: 'create', values: { TEXT: 'new detail' } });
                if (invalidQueue) draft.rows[1]!.operation = 'delete';
              }
              const before = live();
              const queue = structuredClone([...frame.removedRows]);
              const submit = (current: AggregateWrite) => {
                const readInput = () => {
                  admissions.push('input');
                  return () => current;
                };
                return deleting
                  ? act({
                      // Preserve the lazy input slot even when confirming No.
                      get input() {
                        return readInput();
                      },
                      kind: 'delete',
                      confirm: async () => {
                        admissions.push('confirm');
                        const step = {
                          stepId: 'confirm-delete-' + admissions.length,
                          revision: frame.snapshot.revision,
                        };
                        const parked = tx.wait(owner, step);
                        if (parked.kind !== 'waiting') throw Error('could not park DELETE');
                        expect(read(observer)).toEqual(durable);
                        expect(
                          tx.resume(owner, { ...step, epoch: parked.retained.epoch }).kind,
                        ).toBe('resumed');
                        return !declined;
                      },
                    })
                  : act({
                      kind: 'save',
                      get input() {
                        return readInput();
                      },
                    });
              };
              let result = await submit(draft);
              actionDelivered = true;
              if (declined || invalidQueue || (validation && !validationClosing)) {
                if (declined) expect(result).toEqual({ kind: 'declined' });
                else
                  expect(result).toMatchObject({
                    kind: 'refused',
                    error: {
                      message: invalidQueue
                        ? '明細削除には現在の行の承認が必要です。'
                        : 'validation veto',
                    },
                  });
                expect([...frame.removedRows]).toEqual(queue);
                if (!validation) expect(live()).toEqual(before);
                else expect(live()).toEqual(read(observer));
                result = await act({ kind: 'exit' });
              }
              if (veto) {
                expect(result).toMatchObject({
                  kind: 'vetoed',
                  error: { message: 'header veto' },
                  closeOnly,
                });
                expect(live()).toEqual(durable);
                expect(read(observer)).toEqual(durable);
                expect(workspace.receipts).toHaveLength(1);
                expect([...frame.removedRows]).toEqual(queue);
                if (retryVeto) {
                  if (result.kind !== 'vetoed') throw Error('expected a retryable offer');
                  const corrected = draftFromSnapshot(result.offer);
                  corrected.header.TITLE = 'retry';
                  for (const row of corrected.rows) row.operation = 'delete';
                  const saved = await submit(corrected);
                  if (saved.kind !== 'closed')
                    throw Error('expected successful retry, got ' + saved.kind);
                  return saved.result;
                }
                if (scenario === 'veto DELETE') {
                  await act({
                    kind: 'delete',
                    get input(): never {
                      refusedInput++;
                      throw Error('post-veto draft inspected');
                    },
                    get confirm(): never {
                      refusedInput++;
                      throw Error('post-veto confirmation requested');
                    },
                  });
                }
                if (scenario === 'veto UPDATE')
                  await act({
                    kind: 'save',
                    get input(): never {
                      refusedInput++;
                      throw Error('post-veto UPDATE inspected');
                    },
                  });
                if (scenario === 'veto REMOVE_ROW')
                  await act({
                    kind: 'remove',
                    get source(): never {
                      refusedInput++;
                      throw Error('post-veto button inspected');
                    },
                    get input(): never {
                      refusedInput++;
                      throw Error('post-veto removal input inspected');
                    },
                  });
                if (scenario === 'veto CHECK')
                  await act({
                    kind: 'check',
                    get input(): never {
                      refusedInput++;
                      throw Error('post-veto embedded removal draft inspected');
                    },
                  });
                if (scenario === 'veto CHECK owner')
                  await check({
                    isClosing: () => closing,
                    validate: async () => {
                      refusedInput++;
                    },
                    offer: () => {
                      throw Error('post-veto offer');
                    },
                  });
                const exit = await act({ kind: scenario === 'veto MENU' ? 'menu' : 'exit' });
                if (exit.kind !== 'closed') throw Error('expected passive exit');
                return exit.result;
              }
              if (result.kind !== 'closed')
                throw Error('expected closed write, got ' + result.kind);
              return result.result;
            },
          },
        },
        root.id,
        f.key,
      );
      let result = await run.start();
      if (conflictExpected) {
        if (result.kind !== 'merge-conflict')
          throw Error('Expected write conflict, got ' + result.kind);
        expect(actionDelivered).toBe(false);
        expect(workspace.receipts).toHaveLength(1);
        expect(read(observer)).toEqual(durable);
        conflictedView = read(db);
        expect(
          conflictedView.rows[0]!.filter(({ REGION }) => REGION === 'north').map(
            ({ TITLE }) => TITLE,
          ),
        ).toEqual(saveConflict ? ['draft'] : []);
        const serialized = projectionCount();
        expect(await run.start()).toBe(result);
        const conflict = result.conflict;
        result = await run.retryCheckpoint('retry write', conflict);
        expect(await run.retryCheckpoint('retry write', conflict)).toBe(result);
        expect(projectionCount()).toBe(serialized);
        expect(workspace.commits.map(({ checkpointId }) => checkpointId).slice(1)).toEqual([
          conflict.checkpoint.checkpointId,
          conflict.checkpoint.checkpointId,
        ]);
      }
      const refused = [
        'veto DELETE',
        'veto UPDATE',
        'veto CHECK',
        'veto CHECK owner',
        'veto REMOVE_ROW',
      ].includes(scenario);
      if (refused || loseTransaction || invalidWire || oversized || metadata) {
        expect(result.kind).toBe('failed');
        if (result.kind !== 'failed') throw Error('expected refusal');
        expect(isTerminalHostError(result.error)).toBe(true);
        if (scenario === 'veto REMOVE_ROW') expect(result.error.message).toContain('REMOVE_ROW');
        if (oversized) {
          expect(result.error.message).toMatch(/memory|interrupt|上限|中断/i);
          expect(workspace.commits).toHaveLength(1); // No merge request after failed preflight.
        } else
          expect(result.error.message).toContain(
            refused
              ? '終了待ち状態'
              : loseTransaction
                ? 'write lost its transaction'
                : metadata
                  ? 'version write failed'
                  : 'property ILLEGAL',
          );
      } else {
        if (result.kind === 'failed') throw result.error;
        const code =
          rejectHeader ||
          rejectDelete ||
          validationClosing ||
          ['save AU throw', 'delete AD close', 'delete AD throw'].includes(scenario)
            ? '99'
            : (veto && !retryVeto) || declined || validation || invalidQueue
              ? '21'
              : deleting
                ? '30'
                : '20';
        const end = validation
          ? 'after validation'
          : declined || rejectHeader || invalidQueue
            ? null
            : (veto && !retryVeto) || rejectDelete
              ? 'header BD'
              : deleting
                ? 'after AD'
                : 'after AU';
        expect(result, JSON.stringify(result.diagnostics)).toMatchObject({
          kind: 'returned',
          result: {
            returnMap: {
              CODE: code,
              ROUTE: scenario === 'veto MENU' ? 'MENU' : null,
              END: end,
              ...(reverseQueue ? { ALIAS_OK: true } : {}),
              ...(localBC ? { BC: 'kept' } : {}),
            },
          },
        });
      }
      expect(refusedInput).toBe(0);
      expect(session.attributes['write turn']).toBe('entered');
      expect(session.attributes).not.toHaveProperty('illegal getter');
      expect(admissions).toEqual(
        deleting
          ? declined
            ? ['confirm']
            : retryVeto
              ? ['confirm', 'input', 'confirm', 'input']
              : ['confirm', 'input']
          : ['input'],
      );
      const deletePrefix = [...deleteOrder.map((pos) => 'D/AD' + pos), 'H/BD'];
      expect(phases).toEqual(
        deleting
          ? declined
            ? []
            : retryVeto
              ? [...deletePrefix, ...deletePrefix, 'H/AD']
              : [...deletePrefix, ...(veto || rejectDelete ? [] : ['H/AD'])]
          : invalidQueue
            ? []
            : [
                'H/BU',
                ...(validation
                  ? ['H/AS']
                  : [
                      ...(localBC ? ['D/BC', 'D/AC BC edited'] : []),
                      ...(rejectHeader || loseTransaction
                        ? []
                        : [
                            ...(rejectDetailUpdate ? [] : ['D/AU1']),
                            ...(metadata ? [] : ['D/AU2', 'H/AU']),
                          ]),
                    ]),
              ],
      );
      const committed = [
        'save open',
        'save conflict',
        'save validation open',
        'delete AD close',
        'delete conflict',
        'veto retry',
      ].includes(scenario);
      const actual = read(observer);
      if (!declined && !invalidQueue) expect(read(db)).toEqual(actual);
      if (conflictedView) expect(actual).toEqual(conflictedView);
      expect(result.receipts).toEqual(workspace.receipts);
      expect(result.receipts.map(({ reason, auditRows }) => [reason, auditRows])).toEqual([
        ['explicit', 1],
        ...(committed ? [['native-automatic', validation ? 2 : retryVeto ? 4 : 5]] : []),
      ]);
      expect(durable.audit.slice(0, initial.audit.length)).toEqual(initial.audit);
      expect(durable.audit.at(-1)).toMatchObject({
        operation: 'operator-insert',
        after_json: '{"table":"WRITE_TAIL","rows":[{"ID":"1","UPDCOUNTER":"0"}]}',
      });
      if (!committed) expect(actual).toEqual(durable);
      const assertTail = (
        written: ReturnType<typeof read>,
        marks: number[],
        header: boolean,
        detail: number[],
        created?: 'from AU' | 'BC edited',
      ) => {
        const operation = deleting ? 'delete' : 'update';
        const key3 = { ...f.rowLinks(f.key), POS: '3' };
        const row3 = { ...key3, TEXT: created, UPDCOUNTER: '0' };
        const newAudit =
          created === 'BC edited'
            ? ['create', undefined, expect.objectContaining({ ...key3, TEXT: created })]
            : [
                'operator-insert',
                { table: f.line.id, rows: [] },
                { table: f.line.id, rows: [row3] },
              ];
        const details = durable.rows[1]!.flatMap((row) => {
          if (row.AREA !== 'north' || !detail.includes(Number(row.POS))) return [row];
          return deleting
            ? []
            : [{ ...row, TEXT: 'draft ' + row.POS, UPDCOUNTER: Number(row.UPDCOUNTER) + 1 }];
        });
        if (created) details.splice(2, 0, { ...row3, TEXT: created, POS: 3, UPDCOUNTER: 0 });
        expect(written.rows).toEqual([
          durable.rows[0]!.flatMap((row) => {
            if (!header || row.REGION !== 'north') return [row];
            return deleting
              ? []
              : [{ ...row, TITLE: 'draft', UPDCOUNTER: Number(row.UPDCOUNTER) + 1 }];
          }),
          details,
          [...durable.rows[2]!, ...marks.map((ID) => ({ ID, UPDCOUNTER: 0 }))],
        ]);
        const mark = (ID: number) => [
          'operator-insert',
          { table: tail.id, rows: [] },
          {
            table: tail.id,
            rows: [{ ID: String(ID), UPDCOUNTER: '0' }],
          },
        ];
        const title = [
          operation,
          f.key,
          deleting ? null : expect.objectContaining({ ...f.key, TITLE: 'draft' }),
        ];
        const rows = detail.map((pos) => {
          const key = { ...f.rowLinks(f.key), POS: String(pos) };
          return [
            operation,
            key,
            deleting ? null : expect.objectContaining({ ...key, TEXT: 'draft ' + pos }),
          ];
        });
        expect(written.audit.slice(0, durable.audit.length)).toEqual(durable.audit);
        expect(
          written.audit
            .slice(durable.audit.length)
            .map(({ operation, before_json, after_json }) => {
              const before = before_json === null ? null : JSON.parse(String(before_json));
              const after = after_json === null ? null : JSON.parse(String(after_json));
              return operation === 'operator-insert'
                ? [operation, before, after]
                : [operation, before?.key, after?.values ?? null];
            }),
        ).toEqual([
          ...(marks.includes(2) ? [mark(2)] : []),
          ...(!deleting && header ? [title] : []),
          ...(created === 'BC edited' ? [newAudit] : []),
          ...rows,
          ...(created === 'from AU' ? [newAudit] : []),
          ...(marks.includes(3) ? [mark(3)] : []),
          ...(deleting && header ? [title] : []),
        ]);
        expect(written.versions).toHaveLength(
          durable.versions.length + marks.length + (created ? 1 : 0),
        );
        if (created)
          expect(written.versions).toContainEqual({
            table_id: f.line.id,
            record_key: '["north","A","3"]',
            token: expect.any(String),
          });
        for (const ID of marks)
          expect(written.versions).toContainEqual({
            table_id: tail.id,
            record_key: JSON.stringify([String(ID)]),
            token: expect.any(String),
          });
        for (const previous of durable.versions) {
          const current = written.versions.find(
            ({ table_id, record_key }) =>
              table_id === previous.table_id && record_key === previous.record_key,
          );
          const key = JSON.parse(String(previous.record_key));
          const changed =
            key[0] === 'north' &&
            (previous.table_id === f.header.id ? header : detail.includes(Number(key[2])));
          if (changed) {
            expect(current?.token).toEqual(expect.any(String));
            expect(current?.token).not.toBe(previous.token);
          } else expect(current).toEqual(previous);
        }
      };
      const twoRewinds =
        localBU || localBC || rejectHeader || rejectDetailUpdate || rejectDetailInsert || duplicate;
      const pending = declined || invalidQueue;
      const terminal = invalidWire || loseTransaction || oversized || metadata;
      expect(rewinds).toHaveLength(
        (committed && !retryVeto) || pending || terminal ? 0 : twoRewinds ? 2 : 1,
      );
      expect(replacements).toEqual(rewinds.map(() => durable));
      if (twoRewinds)
        assertTail(
          rewinds[0]!,
          [2],
          rejectDetailUpdate || rejectDetailInsert || duplicate,
          duplicate ? [1] : [],
          duplicate ? 'from AU' : undefined,
        );
      if (retryVeto) assertTail(rewinds[0]!, [2, 3], false, deleteOrder);
      if (pending) assertTail(read(db), [2], false, []);
      else if (!terminal)
        assertTail(
          committed ? actual : rewinds.at(-1)!,
          rejectHeader ? [] : twoRewinds || retryVeto ? [3] : [2, 3],
          (!veto || retryVeto) &&
            !rejectHeader &&
            !rejectDelete &&
            !rejectDetailUpdate &&
            !rejectDetailInsert &&
            !duplicate &&
            !validation,
          deleting
            ? deleteOrder
            : rejectHeader || validation
              ? []
              : rejectDetailUpdate || duplicate
                ? [2]
                : [1, 2],
          localBC ? 'BC edited' : undefined,
        );
    } finally {
      await store.closeExecutions();
      rmSync(store.root, { recursive: true, force: true });
    }
  });

test.each([false, true])(
  'RV-11 explicit CHECK publishes with an already queued removal (sync=%s)',
  async (sync) => {
    const f = setup();
    const audit = newTable('CheckAudit', 'Check audit');
    audit.fields = [{ ...newField('ID', 'ID'), type: 'INTEGER', size: 8, nullable: false }];
    audit.keys = [{ type: 'PK', fields: ['ID'] }];
    f.document.tables.push(audit);
    f.aggregate.details[0]!.scripts.push(
      script(
        'bd-audit',
        'BD',
        'BR()',
        `
    if(instance.createTableOperator('INSERT INTO ${audit.id} (ID) VALUES (1)').execute()!==1)
      throw Error('BD replayed');`,
      ),
    );
    f.aggregate.scripts.push(
      script(
        'check-audit',
        'BU',
        'AS()',
        `
    if(${f.header.id}_TITLE.value==='checked' &&
        instance.createTableOperator('INSERT INTO ${audit.id} (ID) VALUES (2)').execute()!==1)
      throw Error('CHECK write rejected');`,
      ),
    );
    const revision = f.apply();
    const before = f.raw();
    const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'), !sync);
    let frame: AggregateFrame | undefined;
    try {
      const rows = () =>
        db
          .prepare(
            'SELECT ID FROM ' + quote(physicalTable(db, f.document.id, audit.id)) + ' ORDER BY ID',
          )
          .all();
      let state: ExecutionState | undefined;
      let draft: AggregateWrite;
      let syncCommits = 0;
      if (sync) {
        bindSession(db, newRuntimeSession(db, f.document, revision), f.document);
        frame = new AggregateFrame(db, f.aggregate.id, f.key);
        draft = draftFromSnapshot(frame.offer);
      } else {
        state = await f.start();
        draft = input(state);
      }
      draft.rows[0]!.operation = 'delete';
      const check = async (count: number) => {
        if (frame) {
          frame.write(draft, true, () => syncCommits++);
          expect(syncCommits).toBe(count);
        } else {
          state = await f.reply(state!, { action: 'check', aggregate: draft });
          const offer = dialog(state);
          expect(offer.message).toContain('まだ保存');
          draft.offerRevision = offer.snapshot.offerRevision;
          expect(state.commits).toBe(count);
        }
      };
      await check(1);
      expect(rows()).toEqual([{ ID: 1 }]);
      draft.header = { TITLE: 'checked' };
      await check(2);
      expect(rows()).toEqual([{ ID: 1 }, { ID: 2 }]);
      if (state) {
        const done = await f.reply(state, { cancel: true });
        expect(done.status).toBe('completed');
      }
      expect(rows()).toEqual([{ ID: 1 }, { ID: 2 }]);
      const after = f.raw();
      expect(after.header).toEqual(before.header);
      expect(after.rows).toEqual(before.rows);
      expect(after.history.slice(0, before.history.length)).toEqual(before.history);
      expect(after.history.slice(before.history.length).map((row) => row.operation)).toEqual([
        'operator-insert',
        'operator-insert',
      ]);
      expect(after.versions.filter((row) => row.table_id === audit.id)).toHaveLength(2);
    } finally {
      if (frame) frame.close();
      else db.close();
      await f.store.closeExecutions();
    }
  },
);

test('aggregate sub-DB header or changed detail refuses save and delete before events or audit', async () => {
  for (const target of ['header', 'detail'] as const) {
    const f = setup(false, 1);
    const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
    const session = newRuntimeSession(db, f.document, 1);
    bindSession(db, session, f.document);
    const frame = new AggregateFrame(db, f.aggregate.id, f.key);
    try {
      const snapshot = frame.snapshot;
      const input: AggregateWrite = {
        key: snapshot.header.key,
        revision: snapshot.revision,
        definitionRevision: snapshot.definitionRevision,
        offerRevision: snapshot.offerRevision,
        header: {},
        rows: snapshot.rows.map((row) => ({
          operation: 'update',
          key: row.key,
          revision: row.revision,
          values: {},
        })),
      };
      const before = f.raw();
      const table = target === 'header' ? f.header : f.line;
      table.scripts.push(
        script('must-not-run', 'BU', 'BR()', "session.setAttribute('R2_LEAK','yes');"),
      );
      table.attributes.DB = 'AggregateDB';
      const error = new RegExp('AggregateDB.*' + table.id);
      expect(() => frame.write(input)).toThrow(error);
      expect(f.raw()).toEqual(before);
      expect(session.attributes.R2_LEAK).toBeUndefined();
      const deletion = {
        ...input,
        rows: input.rows.map((row) => ({ ...row, operation: 'delete' as const })),
      };
      db.exec('BEGIN IMMEDIATE');
      await expect(frame.deleteAsync(deletion, () => {})).rejects.toThrow(error);
      db.exec('ROLLBACK');
      expect(f.raw()).toEqual(before);
      expect(session.attributes.R2_LEAK).toBeUndefined();
      delete table.attributes.DB;
    } finally {
      if (db.isTransaction) db.exec('ROLLBACK');
      frame.close();
    }
  }
});

test('aggregate write and delete preflight unbound incoming graphs before header BU or detail/header BD', async () => {
  const f = setup(false, 1);
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  const session = newRuntimeSession(db, f.document, 1);
  bindSession(db, session, f.document);
  const frame = new AggregateFrame(db, f.aggregate.id, f.key);
  try {
    const snapshot = frame.snapshot;
    const input: AggregateWrite = {
      key: snapshot.header.key,
      revision: snapshot.revision,
      definitionRevision: snapshot.definitionRevision,
      offerRevision: snapshot.offerRevision,
      header: {},
      rows: snapshot.rows.map((row) => ({
        operation: 'delete',
        key: row.key,
        revision: row.revision,
        values: {},
      })),
    };
    const before = f.raw();
    f.header.scripts.push(script('forbid-bu', 'BU', 'BR()', "throw Error('HEADER BU RAN');"));
    f.header.scripts.push(script('forbid-bd', 'BD', 'BR()', "throw Error('HEADER BD RAN');"));
    f.line.scripts.push(script('forbid-bd', 'BD', 'BR()', "throw Error('DETAIL BD RAN');"));
    const incoming = newTable('IncomingGuard', 'Incoming');
    incoming.attributes.DB = 'MISSING';
    incoming.references = [
      {
        id: 'incoming',
        target: f.line.id,
        alias: 'line',
        fields: [],
        targetFields: [],
        displayFields: [],
        enforce: true,
        attributes: {},
      },
    ];
    f.document.tables.push(incoming);
    f.document.editorSystem!.subDBs.push({ id: 'MISSING', attributes: { ID: 'MISSING' } });
    expect(() => frame.write(input)).toThrow(/MISSING/);
    expect(f.raw()).toEqual(before);
    incoming.references[0]!.target = f.header.id;
    db.exec('BEGIN IMMEDIATE');
    await expect(frame.deleteAsync(input, () => {})).rejects.toThrow(/MISSING/);
    db.exec('ROLLBACK');
    expect(f.raw()).toEqual(before);
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
    frame.close();
  }
});

test('4a validates an immutable XF310 draft on real pending rows and never commits overlapping trial writes', () => {
  const f = setup();
  f.line.keys.push({ type: 'SK', fields: ['AREA', 'TEXT'] });
  f.aggregate.scripts.push(
    script(
      'once',
      'BU',
      'AS()',
      `
      session.setAttribute('BU',String(Number(session.getAttribute('BU') || 0)+1));
      Documents_TITLE.value='trial from BU';`,
    ),
    script('no-after', 'AU', '', `session.setAttribute('AU','unexpected');`),
  );
  const definitionRevision = f.apply();
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  const session = newRuntimeSession(db, f.document, definitionRevision);
  bindSession(db, session, f.document);
  const rules = new RuleExecution(db, f.document, f.aggregate.id);
  const headerTable = quote(physicalTable(db, f.document.id, f.header.id));
  const lines = quote(physicalTable(db, f.document.id, f.line.id));
  const snapshot = (view: DatabaseSync) => ({
    header: view.prepare(`SELECT * FROM ${headerTable}`).all(),
    rows: view.prepare(`SELECT * FROM ${lines}`).all(),
    history: view.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
    versions: view.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
  });
  const prefix = f.raw();
  const identity = {
    sessionId: session.id,
    projectId: f.id,
    definitionId: f.document.id,
    definitionRevision,
  };
  const scratchImages: ReturnType<typeof snapshot>[] = [];
  const { port, calls, receipts } = testApplicationWorkspacePort(db, identity, (scratch) => {
    scratchImages.push(snapshot(scratch));
  });
  const publish = vi.fn();
  const tx = new ApplicationTransactionCoordinator(port, identity, { publish });
  const borrow = tx.borrow(f.aggregate.id);
  if (borrow.kind !== 'owned') throw new Error('Expected test owner.');
  const { owner, epoch } = borrow;
  const real = () => tx.manual(owner, snapshot);
  const write = (operation: string, table: string, sqlText: string) =>
    tx.manual(owner, (view) =>
      expect(
        executeTableOperator(view, f.document, {
          operation,
          table,
          sqlText,
          sqlConstructor: true,
          keys: [],
          order: '',
          fields: '',
          distinct: false,
        }),
      ).toBe(1),
    );
  const entry = (
    operation: PreparedWrite['operation'],
    values: PreparedWrite['values'],
    edit: 'HeaderEdit' | 'LineEdit',
    beforeKey?: PreparedWrite['values'],
    beforeValues = values,
  ): PreparedWrite => ({
    table: edit === 'HeaderEdit' ? f.header : f.line,
    fn: f.aggregate,
    operation,
    values,
    event: '',
    scope: {},
    scopeWrites: {},
    before: beforeKey
      ? {
          key: beforeKey,
          values: beforeValues,
          revision: tx.manual(owner, (view) => currentApplicationRevision(view, edit, beforeKey)!),
        }
      : null,
  });
  try {
    // Even if physical DML performs audit/version side effects, they can only
    // land in its own image. Use the very same keys as the caller's real tail.
    tx.manual(owner, (view) =>
      view.exec(`CREATE TRIGGER trial_audit AFTER UPDATE ON ${headerTable}
      WHEN NEW.TITLE='trial from BU' BEGIN
        INSERT INTO xtea_app_history VALUES ('trial-audit','Invoices','Aggregate','trial-update','now',
          json_object('TITLE',OLD.TITLE),json_object('TITLE',NEW.TITLE));
        UPDATE xtea_app_versions SET token='trial-token'
          WHERE document='Invoices' AND table_id='Documents' AND record_key='["north","A"]';
      END;`),
    );
    write(
      'update',
      f.header.id,
      "UPDATE Documents SET TITLE='pending A' WHERE REGION='north' AND DOC='A'",
    );
    const before = { ...f.key, TITLE: 'pending A' };
    const header = entry(
      'update',
      tx.manual(owner, () => rules.evaluate(f.header, f.aggregate, before, 'BU', 'AS()', before)),
      'HeaderEdit',
      f.key,
      before,
    );
    const links = f.rowLinks(f.key);
    const update = entry('update', { ...links, POS: '1', TEXT: 'trial row' }, 'LineEdit', {
      ...links,
      POS: '1',
    });
    const remove = entry('delete', { ...links, POS: '2', TEXT: 'row 2' }, 'LineEdit', {
      ...links,
      POS: '2',
    });
    const insert = entry('create', { ...links, POS: '3', TEXT: 'reserved by draft' }, 'LineEdit');
    const draft = planApplicationAggregateTrial(tx, owner, f.document, header, [
      update,
      remove,
      insert,
    ]);
    header.values.TITLE = 'mutated after capture';
    insert.values.TEXT = 'mutated after capture';
    expect(draft.validate()).toEqual({ kind: 'validated' });
    expect(calls).toEqual([]);

    write(
      'insert',
      f.line.id,
      "INSERT INTO Entries(AREA,BOOK,POS,TEXT) VALUES ('north','A',4,'reserved by draft')",
    );
    const withCollision = real();
    expect(draft.probeConstraints()).toMatchObject({
      kind: 'rejected',
      error: { message: 'キーが重複しています。' },
    });
    expect(calls).toEqual([]);
    expect(real()).toEqual(withCollision);
    expect(f.raw()).toEqual(prefix);
    write('delete', f.line.id, "DELETE FROM Entries WHERE AREA='north' AND BOOK='A' AND POS=4");
    const pending = real();
    expect(draft.probeConstraints()).toEqual({ kind: 'validated' });
    expect(calls).toEqual(['trial']);
    expect(scratchImages[0]!.header.find((row) => row.REGION === 'north')!.TITLE).toBe(
      'trial from BU',
    );
    expect(
      scratchImages[0]!.rows
        .filter((row) => row.AREA === 'north')
        .map(({ POS, TEXT }) => [POS, TEXT]),
    ).toEqual([
      [1, 'trial row'],
      [3, 'reserved by draft'],
    ]);
    expect(scratchImages[0]!.history.at(-1)).toMatchObject({
      id: 'trial-audit',
      before_json: '{"TITLE":"pending A"}',
      after_json: '{"TITLE":"trial from BU"}',
    });
    expect(scratchImages[0]!.versions).toContainEqual({
      document: f.document.id,
      table_id: f.header.id,
      record_key: '["north","A"]',
      token: 'trial-token',
    });
    expect(real()).toEqual(pending);
    expect(f.raw()).toEqual(prefix);
    expect(publish).not.toHaveBeenCalled();
    expect(receipts).toEqual([]);
    expect(session.attributes).toEqual({ BU: '1' });

    write(
      'update',
      f.header.id,
      "UPDATE Documents SET TITLE='real B' WHERE REGION='north' AND DOC='A'",
    );
    const expected = real();
    expect(draft.probeConstraints()).toMatchObject({ kind: 'rejected', error: { status: 409 } });
    expect(calls).toEqual(['trial']);
    expect(expected.history.slice(prefix.history.length).map((row) => row.operation)).toEqual([
      'operator-update',
      'operator-insert',
      'operator-delete',
      'operator-update',
    ]);
    expect(tx.checkpoint(owner, 'explicit-B', { kind: 'explicit', permitted: true })).toEqual({
      kind: 'committed',
      receipt: expect.objectContaining({
        epoch,
        reason: 'explicit',
        auditRows: 4,
        outputIds: [],
      }),
    });
    expect(f.raw()).toEqual(expected);
    expect(publish).toHaveBeenCalledExactlyOnceWith(receipts[0]);
    expect(draft.probeConstraints()).toEqual({ kind: 'refused', reason: 'stale' });
    expect(calls).toEqual(['trial', 'commit', 'rebase']);
    expect(session.attributes).toEqual({ BU: '1' });
  } finally {
    rules.close();
    db.close();
  }
});

test('native numbers are visible before BC, parent/composite scoped, hidden, retained across CHECK/retry and never reallocated at persistence', async () => {
  for (const schedule of [false, true]) {
    const f = setup(schedule);
    const n = f.line.id + '_' + f.number;
    f.aggregate.details[0]!.scripts.push(
      script(
        'number',
        'BC',
        'BR()',
        `if(${n}.value!==3) throw Error('number missing before BC: '+${n}.value); ${f.line.id}_TEXT.value='number '+${n}.value;`,
      ),
    );
    f.aggregate.details[0]!.scripts.push(
      script(
        'late',
        'AC',
        '',
        `if(!instance.getVariant('retry')) { instance.setVariant('retry',true); ${f.line.id}_TEXT.setError('late create veto'); }`,
      ),
    );
    f.apply();
    let state = await f.start();
    const before = f.raw();
    const request = input(state);
    const rowId = randomUUID();
    request.rows.push({ operation: 'create', values: { TEXT: 'new' }, rowId });
    state = await f.reply(state, {
      action: 'aggregateRow',
      aggregate: request,
      row: { rowId, version: 1, values: { TEXT: 'new' } },
    });
    expect(dialog(state).previews[rowId]!.values[f.line.id + '.' + f.number]).toBe('3');
    request.rows.at(-1)!.values = { TEXT: 'number 3', [f.number]: '3' };
    request.offerRevision = dialog(state).snapshot.offerRevision;
    state = await f.reply(state, { action: 'check', aggregate: request });
    expect(dialog(state).message).toContain('まだ保存');
    expect(f.raw()).toEqual(before);
    state = await f.reply(state, { action: 'save', aggregate: request });
    expect(dialog(state).message).toContain('late create veto');
    expect(f.raw()).toEqual(before);
    state = await f.reply(state, { action: 'save', aggregate: request });
    expect(state.status, state.error).toBe('completed');
    expect(state.result!.RETURN_CODE).toBe('20');
    const persisted = f.store.applicationRecord(f.id, 'LineEdit', {
      ...f.rowLinks(f.key),
      [f.number]: '3',
    });
    expect(persisted.values[f.line.id + '.TEXT']).toBe('number 3');
    const other = await f.start(f.otherKey);
    const otherInput = input(other);
    otherInput.rows.push({ operation: 'create', values: { TEXT: 'different parent' } });
    const checked = await f.reply(other, { action: 'check', aggregate: otherInput });
    expect(dialog(checked).message).toContain('まだ保存');
    await f.reply(checked, { cancel: true });
  }
});

test.each(['direct', 'child'] as const)(
  'RV-05 %s rule previews get/set only during retained CHECK',
  async (caller) => {
    const f = setup(false, 2, true);
    const numbers = numberingFixture('ChildPreview').numbers;
    f.document.tables.push(numbers);
    f.document.attributes.NumberingTable = numbers.id;
    f.document.functions.push(newFunction('ChildPreviewControl', numbers, 'XF200'));
    const child = newFunction('ChildPreviewNumber', f.header, 'XF000');
    child.table = '';
    const numbering =
      "var next=session.getNextNumber('PLAIN');if(next!=='N001')throw Error('number preview mismatch: '+next);session.setNextNumber('PLAIN',42);var reset=session.getNextNumber('PLAIN');if(reset!=='N042')throw Error('number reset preview mismatch: '+reset);";
    child.scripts = [script('number', 'execute', '', numbering)];
    f.document.functions.push(child);
    f.header.scripts.push(
      script(
        'preview-number',
        'BU',
        'AS()',
        `if (${f.header.id}_TITLE.value==='checked') { ${caller === 'direct' ? numbering : `instance.callFunction('${child.id}');if(instance.returnMap.get('RETURN_CODE')!=='00')throw Error('number child did not complete');`} }`,
      ),
    );
    const revision = f.apply();
    f.store.writeApplicationRecord(f.id, 'ChildPreviewControl', 'create', {
      definitionRevision: revision,
      values: { IDNUMBER: 'PLAIN', NRCURRENT: '1', NRNUMDIGIT: '3', TXPREFIX: 'N', FGWITHCD: 'F' },
    });
    const journal = new DatabaseSync(join(f.store.root, f.id, 'data.sqlite3.numbers'), {
      readOnly: true,
    });
    const events = () => journal.prepare('SELECT * FROM events ORDER BY sequence').all();
    const counter = () => {
      using db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'), true);
      return db
        .prepare(
          'SELECT NRCURRENT, UPDCOUNTER FROM ' +
            quote(physicalTable(db, f.document.id, numbers.id)),
        )
        .get();
    };
    try {
      const before = events();
      const original = counter();
      const business = f.raw();
      expect(original).toEqual({ NRCURRENT: 1, UPDCOUNTER: 0 });
      const check = async () => {
        const initial = await f.start();
        const request = input(initial);
        request.header = { TITLE: 'checked' };
        const checked = await f.reply(initial, { action: 'check', aggregate: request });
        expect(dialog(checked).message).toContain('まだ保存');
        expect(counter()).toEqual(original);
        expect(events()).toEqual(before);
        expect(f.raw()).toEqual(business);
        return checked;
      };
      const closed = await f.reply(await check(), { cancel: true });
      expect(closed.status, closed.error).toBe('completed');
      expect(counter()).toEqual(original);
      expect(events()).toEqual(before);
      expect(f.raw()).toEqual(business);
      const checked = await check();
      const draft = dialog(checked).input ?? input(checked);
      const saved = await f.reply(checked, {
        action: 'save',
        aggregate: { ...draft, header: { TITLE: 'checked' } },
      });
      expect(saved.status, saved.error).toBe('completed');
      expect(saved.result?.RETURN_CODE).toBe('20');
      expect(counter()).toEqual({ NRCURRENT: 43, UPDCOUNTER: 3 });
      const entries = events();
      expect(entries.slice(0, before.length)).toEqual(before);
      expect(
        entries.slice(before.length).map(({ before_state, after_state }) =>
          [before_state, after_state].map((state) => {
            const parsed = JSON.parse(String(state));
            return [parsed.NRCURRENT, parsed.UPDCOUNTER];
          }),
        ),
      ).toEqual([
        [
          ['1', '0'],
          ['2', '1'],
        ],
        [
          ['2', '1'],
          ['42', '2'],
        ],
        [
          ['42', '2'],
          ['43', '3'],
        ],
      ]);
      expect(f.raw().header).toEqual(
        expect.arrayContaining([expect.objectContaining({ TITLE: 'checked' })]),
      );
    } finally {
      journal.close();
    }
  },
);

test('retained CHECK child XF000 previews numbering locally; the actual save consumes it once', async () => {
  const f = setup(false, 2, true);
  const numbers = numberingFixture('ChildPreview').numbers;
  f.document.tables.push(numbers);
  f.document.attributes.NumberingTable = numbers.id;
  f.document.functions.push(newFunction('ChildPreviewControl', numbers, 'XF200'));
  const child = newFunction('ChildPreviewNumber', f.header, 'XF000');
  child.table = '';
  child.scripts = [
    script(
      'number',
      'execute',
      '',
      "var next=session.getNextNumber('PLAIN');if(next!=='N001')throw Error('number preview mismatch: '+next);",
    ),
  ];
  f.document.functions.push(child);
  f.header.scripts.push(
    script(
      'preview-number',
      'BU',
      'AS()',
      `if (${f.header.id}_TITLE.value==='checked') instance.callFunction('${child.id}');`,
    ),
  );
  const revision = f.apply();
  f.store.writeApplicationRecord(f.id, 'ChildPreviewControl', 'create', {
    definitionRevision: revision,
    values: { IDNUMBER: 'PLAIN', NRCURRENT: '1', NRNUMDIGIT: '3', TXPREFIX: 'N', FGWITHCD: 'F' },
  });
  const journalPath = join(f.store.root, f.id, 'data.sqlite3.numbers');
  const journalEvents = () => {
    const journal = new DatabaseSync(journalPath, { readOnly: true });
    try {
      return Number(journal.prepare('SELECT count(*) AS n FROM events').get()!.n);
    } finally {
      journal.close();
    }
  };
  const before = journalEvents();
  let state = await f.start();
  const request = input(state);
  request.header = { TITLE: 'checked' };
  state = await f.reply(state, { action: 'check', aggregate: request });
  expect(state.status, state.error).toBe('waiting');
  expect(dialog(state).message).toContain('まだ保存');
  expect(journalEvents()).toBe(before);
  state = await f.reply(state, { action: 'save', aggregate: request });
  expect(state.status, state.error).toBe('completed');
  expect(journalEvents()).toBe(before + 1);
});

test('native draft keys roll back while independent AUTO_NUMBER remains consumed after a late create failure', async () => {
  const f = setup();
  const numbers = numberingFixture('Ledger').numbers;
  f.document.tables.push(numbers);
  f.document.attributes.NumberingTable = numbers.id;
  f.document.functions.push(newFunction('Control', numbers, 'XF200'));
  f.line.fields.push({
    ...newField('SERIAL', 'Serial'),
    attributes: { TypeOptions: 'AUTO_NUMBER(PLAIN)' },
  });
  f.aggregate.details[0]!.scripts.push(
    script(
      'late',
      'AC',
      '',
      "if(!instance.getVariant('once')) { instance.setVariant('once',true); Entries_TEXT.setError('rollback create'); }",
    ),
  );
  const revision = f.apply();
  f.store.writeApplicationRecord(f.id, 'Control', 'create', {
    definitionRevision: revision,
    values: { IDNUMBER: 'PLAIN', NRCURRENT: '1', NRNUMDIGIT: '3', TXPREFIX: 'N', FGWITHCD: 'F' },
  });
  const control = () =>
    f.store.applicationRecord(f.id, 'Control', { IDNUMBER: 'PLAIN' }).values[
      'Ledger_Control.NRCURRENT'
    ];
  let state = await f.start();
  const request = input(state);
  request.rows.push({ operation: 'create', values: { TEXT: 'new' } });
  const before = f.raw();
  state = await f.reply(state, { action: 'check', aggregate: request });
  expect(dialog(state).message).toContain('まだ保存');
  expect(f.raw()).toEqual(before);
  expect(control()).toBe('1');
  state = await f.reply(state, { action: 'save', aggregate: request });
  expect(dialog(state).message).toContain('rollback create');
  expect(f.raw().rows).toEqual(before.rows);
  const history = f.raw().history;
  expect(history.filter((row) => row.operation !== 'number-reservation')).toEqual(before.history);
  expect(history.filter((row) => row.operation === 'number-reservation')).toHaveLength(1);
  expect(control()).toBe('2');
  state = await f.reply(state, { action: 'save', aggregate: request });
  expect(state.status, state.error).toBe('completed');
  expect(
    f.store.applicationRecord(f.id, 'LineEdit', { ...f.rowLinks(f.key), POS: '3' }).values[
      'Entries.SERIAL'
    ],
  ).toBe('N002');
  expect(control()).toBe('3');
});

for (const route of ['sync', 'retained', 'nested'] as const)
  for (const scenario of route === 'nested'
    ? ['conflict', 'field-conflict']
    : ['normal', 'conflict', 'field-conflict'])
    test(`FIX-1118d RV-03 CHECK restores its referenced control before freshness (${route}, ${scenario})`, async () => {
      const refusal = scenario !== 'normal';
      const f = setup(false, 1);
      const control = numberingFixture('SummarySequence').numbers;
      const audit = newTable('SummaryAudit', 'Summary audit');
      audit.fields = [{ ...newField('ID', 'ID'), type: 'VARCHAR', size: 30, nullable: false }];
      audit.keys = [{ type: 'PK', fields: ['ID'] }];
      audit.attributes.UpdateCounter = '*NONE';
      f.document.tables.push(control, audit);
      f.document.attributes.NumberingTable = control.id;
      f.document.functions.push(newFunction('SummaryControl', control, 'XF200'));
      f.line.references.push({
        id: 'numbers',
        target: control.id,
        alias: 'numbers',
        fields: ['BOOK'],
        targetFields: ['IDNUMBER'],
        displayFields: ['NRCURRENT'],
        enforce: false,
        attributes: {},
      });
      f.aggregate.details[0]!.columns.push({
        source: 'numbers.NRCURRENT',
        visible: true,
        caption: 'Counter',
        options: '',
      });
      f.header.scripts.push(
        script(
          'check-effects',
          'BU',
          'AS()',
          `
        if (${f.header.id}_TITLE.value === 'checked') {
          var n = session.getNextNumber('A');
          var op = instance.createTableOperator('Insert', '${audit.id}');
          op.setValueOf('ID',n); op.execute();
          ${
            refusal
              ? `var changed=instance.createTableOperator("UPDATE ${control.id} SET NRCURRENT=29 WHERE NRCURRENT=2").execute();
            if(changed!==1) throw Error('expected visible provisional counter update');
            ${scenario === 'field-conflict' ? `${f.header.id}_TITLE.setError('ordinary AS field veto');` : ''}
            var cell=${f.header.id}_TITLE, original=cell.toJSON, warning=cell.warning, reading=false, consumed=false;
            cell.toJSON=function(){reading=arguments.length===0;try{return Reflect.apply(original,this,arguments);}finally{reading=false;}};
            Object.defineProperty(cell,'warning',{get:function(){if(reading&&!consumed){consumed=true;throw Error('recovery must not replace restore');}return warning;},set:function(v){warning=v;}});`
              : ''
          }
        }`,
        ),
      );
      const root = newFunction('SummaryRoot', f.header, 'XF000');
      root.table = '';
      root.scripts = [
        script(
          'root',
          'execute',
          '',
          `
        var op=instance.createTableOperator('Insert','${audit.id}'); op.setValueOf('ID','prefix'); op.execute(); instance.commit();
        op=instance.createTableOperator('Insert','${audit.id}'); op.setValueOf('ID','pending'); op.execute();
        try { instance.callFunction('${f.aggregate.id}'); } catch(e) { try { instance.commit(); } catch(e) {} }`,
        ),
      ];
      f.document.functions.push(root);
      const revision = f.apply();
      f.store.writeApplicationRecord(f.id, 'SummaryControl', 'create', {
        definitionRevision: revision,
        values: { IDNUMBER: 'A', NRCURRENT: '1', NRNUMDIGIT: '3', TXPREFIX: 'N', FGWITHCD: 'F' },
      });
      function snapshot() {
        const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
        try {
          const rows = (table: string) =>
            db.prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, table))).all();
          return { control: rows(control.id), audit: rows(audit.id), ...f.raw() };
        } finally {
          db.close();
        }
      }
      const before = snapshot();
      try {
        if (route === 'sync') {
          const offered = f.store.applicationAggregate(f.id, f.aggregate.id, f.key, 'owner');
          const draft: AggregateWrite = {
            definitionRevision: revision,
            key: f.key,
            revision: offered.revision,
            header: { TITLE: 'checked' },
            rows: offered.rows.map((row) => ({
              operation: 'update',
              key: row.key,
              revision: row.revision,
              values: {},
            })),
          };
          const check = () =>
            f.store.writeApplicationAggregate(f.id, f.aggregate.id, draft, 'owner', true);
          if (refusal) expect(check).toThrow('確認中に仮採番の制御行が変更されました');
          else expect(check()).toEqual({ checked: true });
        } else {
          let state = await f.start(f.key, {}, route === 'nested' ? root.id : f.aggregate.id);
          const draft = input(state);
          draft.header.TITLE = 'checked';
          state = await f.reply(state, { action: 'check', aggregate: draft });
          if (refusal) {
            expect(state.status, JSON.stringify(state)).toBe('failed');
            expect(state.error).toContain('確認中に仮採番の制御行が変更されました');
            expect(state.result).toBeUndefined();
          } else {
            expect(dialog(state).message).toContain('まだ保存');
            expect(snapshot().audit).toEqual([{ ID: 'N001' }]);
            await f.reply(state, { cancel: true });
          }
        }
        const after = snapshot();
        expect(after.control).toEqual(before.control);
        expect(after.header).toEqual(before.header);
        expect(after.rows).toEqual(before.rows);
        const effects = route === 'nested' ? [{ ID: 'prefix' }] : refusal ? [] : [{ ID: 'N001' }];
        expect(after.audit).toEqual(effects);
        expect(after.history.slice(0, before.history.length)).toEqual(before.history);
        expect(
          after.history
            .slice(before.history.length)
            .map((row) => [row.operation, JSON.parse(String(row.after_json))]),
        ).toEqual(effects.map((row) => ['operator-insert', { table: audit.id, rows: [row] }]));
        expect(after.versions.slice(0, before.versions.length)).toEqual(before.versions);
        expect(
          after.versions.slice(before.versions.length).map((row) => [row.table_id, row.record_key]),
        ).toEqual(effects.map((row) => [audit.id, JSON.stringify([row.ID])]));
      } finally {
        await f.store.closeExecutions();
      }
    });

test('active-grid numbering excludes removed maxima and discarded previews', async () => {
  const f = setup();
  let state = await f.start();
  const request = input(state);
  request.rows[1]!.operation = 'delete';
  const rowId = randomUUID();
  request.rows.push({ operation: 'create', values: { TEXT: 'replacement' }, rowId });
  state = await f.reply(state, {
    action: 'aggregateRow',
    aggregate: request,
    row: { rowId, version: 1, values: { TEXT: 'replacement' } },
  });
  expect(dialog(state).previews[rowId]!.values['Entries.POS']).toBe('2');
  const nextId = randomUUID();
  // Discard the unsaved row; its retained VM is not part of the active grid.
  request.rows.pop();
  request.rows.push({ operation: 'create', values: { TEXT: 'second replacement' }, rowId: nextId });
  state = await f.reply(state, {
    action: 'aggregateRow',
    aggregate: request,
    row: { rowId: nextId, version: 1, values: { TEXT: 'second replacement' } },
  });
  expect(dialog(state).previews[nextId]!.values['Entries.POS']).toBe('2');
  request.rows.at(-1)!.values = { TEXT: 'second replacement', POS: '2' };
  state = await f.reply(state, { action: 'save', aggregate: request });
  expect(state.status, state.error).toBe('completed');
  expect(
    f.store.applicationRecord(f.id, 'LineEdit', { ...f.rowLinks(f.key), POS: '2' }).values[
      'Entries.TEXT'
    ],
  ).toBe('second replacement');
});

test('DELETE confirms/cancels before rules; removed detail BD/header AS then detail AD precede wildcard header BD/AD, async wait/replay and parent return 30', async () => {
  for (const schedule of [false, true]) {
    const f = setup(schedule);
    const row = f.line.id + '_' + f.number;
    const log = (value: string) =>
      `instance.setVariant('log',(instance.getVariant('log')||'')+${value}+'|');`;
    f.aggregate.details[0]!.scripts.push(
      script('bd', 'BD', 'BR()', log(`'dBD'+${row}.value`)),
      script('ad', 'AD', '', log(`'dAD'+${row}.value`)),
    );
    f.aggregate.scripts.push(script('selected', 'BD', 'AS()', log(`'hAS'+${row}.value`)));
    f.aggregate.scripts.push(
      script(
        'wild',
        'BD',
        'BR(unknown)',
        `${log("'hBD'")} var option=session.getOptionDialog(); option.addOption('Continue'); if(option.request('Header rule wait')!==0) ${f.header.id}_TITLE.setError('declined');`,
      ),
    );
    f.aggregate.scripts.push(
      script(
        'ad',
        'AD',
        'anything',
        `${log("'hAD'")} instance.returnMap.put('LOG',instance.getVariant('log'));`,
      ),
    );
    const root = newFunction('Root', f.header, 'XF000');
    root.scripts = [
      script(
        'call',
        'execute',
        '',
        `var result=session.executeFunction('Aggregate',instance.parmMap); instance.returnMap.put('CHILD_CODE',result.get('RETURN_CODE')); instance.returnMap.put('LOG',result.get('LOG'));`,
      ),
    ];
    f.document.functions.push(root);
    f.apply();
    let state = await f.start(f.key, {}, 'Root');
    const before = f.raw();
    const request = input(state);
    request.rows.forEach((row) => (row.operation = 'delete'));
    state = await f.reply(state, { action: 'delete', aggregate: request });
    expect(state.pending!.dialog.title).toBe('見出し削除の確認');
    state = await f.reply(state, { choice: 1 });
    expect(dialog(state).message).toContain('取り消し');
    expect(f.raw()).toEqual(before);
    state = await f.reply(state, { action: 'delete', aggregate: request });
    state = await f.reply(state, { choice: 0 });
    expect(state.pending!.dialog.kind, JSON.stringify(state.pending!.dialog)).toBe('option');
    expect(state.pending!.dialog.title).toBe('Header rule wait');
    expect(() => f.store.executionState(f.id, state.id, 'other')).toThrow('見つかりません');
    const waiting = state;
    state = await f.reply(state, { choice: 0 });
    expect(state.status, state.error).toBe('completed');
    expect(state.result!.CHILD_CODE).toBe('30');
    expect(state.result!.LOG).toBe('dBD1|hAS1|dBD2|hAS2|dAD1|dAD2|hAS2|hBD|hAD|');
    expect(await f.reply(waiting, { choice: 0 })).toEqual(state);
    expect(f.raw().header).toHaveLength(1);
    expect(f.raw().rows).toHaveLength(2);
    expect(f.raw().history.length - before.history.length).toBe(3);
  }
});

test.each(
  (['manual', 'candidate', 'call'] as const).flatMap((mode) =>
    (['save', 'cancel', 'variant', 'getNumber', 'setNumber', 'childNumber'] as const).map(
      (ending) => [mode, ending] as const,
    ),
  ),
)('RV-05/06 %s admission versus offer projection: %s', async (mode, ending) => {
  const f = setup(false, 0);
  const numbers = numberingFixture('Admission').numbers;
  const audit = newTable('AdmissionAudit', 'BC audit');
  audit.fields = [{ ...newField('ID', 'Issued'), nullable: false }];
  audit.keys = [{ type: 'PK', fields: ['ID'] }];
  const variants = systemVariantsFixture('AdmissionVariants');
  f.document.tables.push(numbers, audit, variants.table);
  f.document.attributes.NumberingTable = numbers.id;
  f.document.attributes.VariantsTable = variants.table.id;
  f.document.functions.push(
    newFunction('AdmissionControl', numbers, 'XF200'),
    ...variants.document.functions,
  );
  const put = (key: string) =>
    `var op=instance.createTableOperator('Insert','${audit.id}');op.setValueOf('ID','${key}');op.execute();`;
  const parent = newFunction('AdmissionParent', f.header, 'XF000');
  parent.scripts = [
    script(
      'parent',
      'execute',
      '',
      `
      ${put('checkpoint')} instance.commit();
      ${put('pending-parent')}
      try { instance.callFunction('${f.aggregate.id}'); } catch(e) {}
      if (${ending === 'cancel'}) instance.rollback();
      else { try { instance.commit(); } catch(e) {} }
    `,
    ),
  ];
  f.document.functions.push(parent);
  const persistent =
    ending === 'variant'
      ? "session.setSystemVariant('PROJECTION_KEY','forbidden');"
      : ending === 'getNumber'
        ? "session.getNextNumber('PLAIN');"
        : ending === 'setNumber'
          ? "session.setNextNumber('PLAIN',30);"
          : ending === 'childNumber'
            ? "instance.callFunction('AdmissionReserve');"
            : '';
  const child = newFunction('AdmissionChild', f.header, 'XF000');
  child.scripts = [
    script(
      'return',
      'execute',
      '',
      "instance.returnMap.put('LABEL','from action');instance.returnMap.put('RETURN_CODE','10');",
    ),
  ];
  f.document.functions.push(child);
  const real = newFunction('AdmissionReserve', f.header, 'XF000');
  real.scripts = [
    script('get', 'execute', '', "instance.returnMap.put('NEXT',session.getNextNumber('PLAIN'));"),
  ];
  f.document.functions.push(real);
  const button = f.aggregate.buttons.length;
  f.aggregate.buttons.push({
    caption: 'Add',
    action: `CALL_TO_ADD(${child.id}) GET_FROM(LABEL) GET_TO(${f.line.id}.TEXT)`,
    position: 4,
  });
  f.aggregate.addRowList = {
    table: f.header.id,
    columns: [{ source: f.header.id + '.TITLE', caption: 'Candidate', options: '', visible: true }],
    filters: [],
    buttons: [{ action: 'ADD_SELECTED', caption: 'Add', attributes: {} }],
    mapping: [{ from: f.header.id + '.TITLE', to: f.line.id + '.TEXT' }],
    headerMapping: [],
    fixedWhere: '',
    orderBy: '',
    attributes: {},
  };
  f.aggregate.details[0]!.scripts.push(
    script(
      'bc',
      'BC',
      'AR()',
      `
      if(!instance.getVariant('once')) {
        instance.setVariant('once',true);
        var first=session.getNextNumber('PLAIN');
        var second=session.getNextNumber('PLAIN');
        if(first!=='N007' || second!=='N008') throw Error('provisional sequence');
        var control=instance.createTableOperator('Select','${numbers.id}');
        if(!control.next() || String(control.getValueOf('NRCURRENT'))!=='9' ||
          String(control.getValueOf('UPDCOUNTER'))!=='2') throw Error('SQL cannot see provisional numbering');
        ${put('N007')}
        var text=${f.line.id}_TEXT, warning=text.warning, readOnce=false;
        Object.defineProperty(text,'warning',{
          configurable:true,
          get:function(){
            if (!readOnce) {
              readOnce=true;
              instance.setProcessLog('first offer getter ran');
              ${put('getter')}
              try { ${persistent} } catch(e) { try { instance.commit(); } catch(e) {} }
            }
            return warning;
          },
          set:function(value){warning=value;}
        });
      }
    `,
    ),
  );
  const revision = f.apply();
  f.store.writeApplicationRecord(f.id, 'AdmissionControl', 'create', {
    definitionRevision: revision,
    values: { IDNUMBER: 'PLAIN', NRCURRENT: '7', NRNUMDIGIT: '3', TXPREFIX: 'N', FGWITHCD: 'F' },
  });
  f.store.writeApplicationRecord(f.id, variants.document.functions[0]!.id, 'create', {
    definitionRevision: revision,
    values: {
      IDVARIANT: 'PROJECTION_KEY',
      TXNAME: 'Projection',
      TXTYPE: 'STRING',
      TXVALUE: 'before',
    },
  });
  const snapshot = (live?: DatabaseSync) => {
    const db = live ?? openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
    try {
      return {
        control: db
          .prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, numbers.id)))
          .all(),
        audit: db
          .prepare('SELECT ID FROM ' + quote(physicalTable(db, f.document.id, audit.id)))
          .all(),
        variant: db
          .prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, variants.table.id)))
          .all(),
        header: db
          .prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.header.id)))
          .all(),
        rows: db
          .prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.line.id)))
          .all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      if (!live) db.close();
    }
  };
  const journal = () => readFileSync(join(f.store.root, f.id, 'data.sqlite3.numbers'));
  const originalJournal = journal();
  const before = snapshot();
  let live: DatabaseSync | undefined;
  const states = RuleExecution.prototype.states;
  const probe = vi.spyOn(RuleExecution.prototype, 'states').mockImplementation(function (
    this: RuleExecution,
    ...args
  ) {
    live = (this as unknown as { db: DatabaseSync }).db;
    return states.apply(this, args);
  });
  try {
    let state = await f.start(f.key, {}, ending === 'save' ? f.aggregate.id : parent.id);
    const checkpoint = snapshot();
    if (ending !== 'save') {
      expect(state.commits).toBe(1);
      expect(checkpoint.audit).toEqual([{ ID: 'checkpoint' }]);
      expect(checkpoint.history).toHaveLength(before.history.length + 1);
      expect(checkpoint.versions).toHaveLength(before.versions.length + 1);
    }
    const offered = dialog(state).snapshot;
    const addition = { key: offered.header.key, revision: offered.revision };
    const request = input(state);
    if (mode === 'manual') {
      const rowId = randomUUID(),
        values = { TEXT: 'manual' };
      request.rows.push({ operation: 'create', rowId, values });
      state = await f.reply(state, {
        action: 'aggregateRow',
        aggregate: request,
        row: { rowId, version: 1, values },
      });
    } else if (mode === 'candidate') {
      state = await f.reply(state, {
        action: 'aggregateAddition',
        aggregateAddition: {
          ...addition,
          action: 'list',
          draft: { header: {}, rows: [] },
          query: {},
        },
      });
      const list = dialog(state).snapshot.rowAddition!;
      const candidate = list.candidates![0]!;
      state = await f.reply(state, {
        action: 'aggregateAddition',
        aggregateAddition: {
          ...addition,
          action: 'select',
          offerId: list.offerId,
          selections: [{ key: candidate.key, revision: candidate.revision }],
        },
      });
    } else {
      state = await f.reply(state, {
        action: 'aggregateAddition',
        aggregateAddition: {
          ...addition,
          action: 'call',
          button,
          draft: { header: {}, rows: [] },
        },
      });
    }
    expect(state.logs.filter((log) => log === 'first offer getter ran')).toHaveLength(1);
    if (persistent) {
      expect(state.status).toBe('failed');
      expect(state.error).toContain('Webの画面表示中');
      expect(state.pending).toBeUndefined();
      expect(state.commits).toBe(1);
      expect(snapshot()).toEqual(checkpoint);
      expect(journal()).toEqual(originalJournal);
      expect(f.apply()).toBe(revision + 1);
      return;
    }
    expect(dialog(state).message).toBe('');
    expect(snapshot()).toEqual(checkpoint);
    const pending = snapshot(live!);
    const business = ending === 'save' ? ['N007'] : ['N007', 'checkpoint', 'pending-parent'];
    expect(pending.audit.map(({ ID }) => ID).sort()).toEqual(business);
    expect(pending.control).toEqual(checkpoint.control);
    expect(pending.variant).toEqual(checkpoint.variant);
    expect(pending.history.slice(0, checkpoint.history.length)).toEqual(checkpoint.history);
    expect(
      pending.history
        .slice(checkpoint.history.length)
        .map((row) => JSON.parse(String(row.after_json)).rows[0].ID)
        .sort(),
    ).toEqual(ending === 'save' ? ['N007'] : ['N007', 'pending-parent']);
    expect(pending.versions.slice(0, checkpoint.versions.length)).toEqual(checkpoint.versions);
    expect(
      pending.versions
        .slice(checkpoint.versions.length)
        .map((row) => row.record_key)
        .sort(),
    ).toEqual(ending === 'save' ? ['["N007"]'] : ['["N007"]', '["pending-parent"]']);
    expect(journal()).toEqual(originalJournal);
    if (ending === 'cancel') {
      state = await f.reply(state, { cancel: true });
      expect(state.status, state.error).toBe('completed');
      expect(state.commits).toBe(1);
      expect(snapshot()).toEqual(checkpoint);
      expect(journal()).toEqual(originalJournal);
      return;
    }
    state = await f.reply(state, { action: 'check', aggregate: dialog(state).input ?? request });
    expect(dialog(state).message).toContain('まだ保存');
    expect(snapshot()).toEqual(before);
    state = await f.reply(state, { action: 'save', aggregate: dialog(state).input });
    expect(state.status, state.error).toBe('completed');
    const after = snapshot();
    expect(after.rows).toHaveLength(before.rows.length + 1);
    expect(after.audit).toEqual([{ ID: 'N007' }]);
    expect(after.control).toEqual(before.control);
    expect(after.variant).toEqual(before.variant);
    expect(after.history).toHaveLength(before.history.length + 3);
    expect(after.versions).toHaveLength(before.versions.length + 2);
    const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
    try {
      const key = [f.document.id, audit.id, '["N007"]'];
      const version = db
        .prepare(
          'SELECT token FROM xtea_app_versions WHERE document=? AND table_id=? AND record_key=?',
        )
        .get(...key);
      expect(version?.token).toBeDefined();
      expect(
        after.history.some((row) => String(row.after_json ?? JSON.stringify(row)).includes('N007')),
      ).toBe(true);
    } finally {
      db.close();
    }
    expect(journal()).toEqual(originalJournal);
    const reserved = await f.start(f.key, {}, real.id);
    expect(reserved.result?.NEXT).toBe('N007');
    expect(snapshot().control).toMatchObject([{ NRCURRENT: 8, UPDCOUNTER: 1 }]);
    expect(journal()).not.toEqual(originalJournal);
  } finally {
    probe.mockRestore();
    await f.store.closeExecutions();
  }
});

test('RV-FIX-1118c-1111A-02 conflicting provisional counter fails atomically through guest catch', async () => {
  const f = setup(false, 0);
  const numbers = numberingFixture('Conflict').numbers;
  const audit = newTable('ConflictAudit', 'BC audit');
  audit.fields = [{ ...newField('ID', 'ID'), nullable: false }];
  audit.keys = [{ type: 'PK', fields: ['ID'] }];
  f.document.tables.push(numbers, audit);
  f.document.attributes.NumberingTable = numbers.id;
  f.document.functions.push(newFunction('ConflictControl', numbers, 'XF200'));
  const root = newFunction('ConflictParent', f.header, 'XF000');
  root.scripts = [
    script(
      'caller',
      'execute',
      '',
      `try { instance.callFunction('${f.aggregate.id}'); } catch(error) {} try { instance.commit(); } catch(error) {}`,
    ),
  ];
  f.document.functions.push(root);
  f.aggregate.details[0]!.scripts.push(
    script(
      'bc',
      'BC',
      'BR()',
      `
    session.getNextNumber('PLAIN');
    var change=instance.createTableOperator('Update','${numbers.id}');change.addKeyValue('IDNUMBER','PLAIN');change.setValueOf('NRCURRENT',99);change.execute();
    try { session.getNextNumber('PLAIN'); } catch(error) {}
    var put=instance.createTableOperator('Insert','${audit.id}');put.setValueOf('ID','tail');put.execute();`,
    ),
  );
  const revision = f.apply();
  f.store.writeApplicationRecord(f.id, 'ConflictControl', 'create', {
    definitionRevision: revision,
    values: { IDNUMBER: 'PLAIN', NRCURRENT: '7', NRNUMDIGIT: '3', TXPREFIX: 'N', FGWITHCD: 'F' },
  });
  const before = f.raw(),
    path = join(f.store.root, f.id, 'data.sqlite3');
  const journal = readFileSync(path + '.numbers');
  try {
    let state = await f.start(f.key, {}, root.id);
    const request = input(state),
      rowId = randomUUID(),
      values = { TEXT: 'refused' };
    request.rows.push({ operation: 'create', rowId, values });
    state = await f.reply(state, {
      action: 'aggregateRow',
      aggregate: request,
      row: { rowId, version: 1, values },
    });
    expect(state.status).toBe('failed');
    expect(state.error).toContain('仮採番');
    expect(state.commits).toBe(0);
    expect(f.raw()).toEqual(before);
    expect(readFileSync(path + '.numbers')).toEqual(journal);
    const db = openDatabase(path);
    try {
      expect(
        db
          .prepare(
            'SELECT NRCURRENT,UPDCOUNTER FROM ' +
              quote(physicalTable(db, f.document.id, numbers.id)),
          )
          .all(),
      ).toEqual([{ NRCURRENT: 7, UPDCOUNTER: 0 }]);
      expect(
        db.prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, audit.id))).all(),
      ).toEqual([]);
    } finally {
      db.close();
    }
  } finally {
    await f.store.closeExecutions();
  }
});

test.each([
  ['root', false],
  ['nested', false],
  ['root', true],
  ['nested', true],
] as const)(
  'RV-FIX-1118c-1111A-02 CALL_TO_ADD restore constraint is terminal for a %s editor (throwing getter=%s)',
  async (owner, throwingGetter) => {
    const f = setup(false, 0);
    const numbers = numberingFixture('Restore').numbers;
    numbers.keys.push({ type: 'SK', fields: ['NRCURRENT'] });
    const audit = newTable('RestoreAudit', 'BC audit');
    audit.fields = [{ ...newField('ID', 'ID'), nullable: false }];
    audit.keys = [{ type: 'PK', fields: ['ID'] }];
    f.document.tables.push(numbers, audit);
    f.document.attributes.NumberingTable = numbers.id;
    const control = newFunction('RestoreControl', numbers, 'XF200');
    const child = newFunction('RestoreChild', f.header, 'XF000');
    child.scripts = [
      script(
        'return',
        'execute',
        '',
        "instance.returnMap.put('LABEL','mapped');instance.returnMap.put('RETURN_CODE','10');",
      ),
    ];
    const put = (key: string) =>
      `var put=instance.createTableOperator('Insert','${audit.id}');put.setValueOf('ID','${key}');put.execute();`;
    const root = newFunction('RestoreParent', f.header, 'XF000');
    root.scripts = [
      script(
        'caller',
        'execute',
        '',
        `
        ${put('pending-parent')}
        try { instance.callFunction('${f.aggregate.id}'); } catch(error) {}
        try { instance.commit(); } catch(error) {}
      `,
      ),
    ];
    f.document.functions.push(control, child, root);
    const button = f.aggregate.buttons.length;
    f.aggregate.buttons.push({
      caption: 'Add',
      action: `CALL_TO_ADD(${child.id}) GET_FROM(LABEL) GET_TO(${f.line.id}.TEXT)`,
      position: 4,
    });
    f.aggregate.details[0]!.scripts.push(
      script(
        'bc',
        'BC',
        'AR()',
        `
        if (Entries_TEXT.value === 'first draft') {
          ${put('pending-editor')}
          instance.setProcessLog('pending editor write');
        } else {
          var issued=session.getNextNumber('PLAIN');
          if (issued!=='N007') throw Error('wrong provisional value');
          var row=instance.createTableOperator('Insert','${numbers.id}');
          row.setValueOf('IDNUMBER','OTHER');row.setValueOf('NRCURRENT',7);
          row.setValueOf('NRNUMDIGIT',3);row.setValueOf('TXPREFIX','B');row.setValueOf('FGWITHCD','F');
          row.execute();
          ${put('pending-mapped')}
          instance.setProcessLog('BC inserted the competing control row');
          ${
            throwingGetter
              ? `
          // The explicit value-origin read is done by refreshOffer, not normal BC serialization.
          var text=Entries_TEXT, assigned=text.ruleAssigned, reads=0;
          Object.defineProperty(text,'ruleAssigned',{
            configurable:true,
            get:function(){
              if (++reads===1) instance.setProcessLog('first offer refresh succeeded');
              if (reads===2) throw Error('one-shot recovery getter failure');
              return assigned;
            },
            set:function(value){assigned=value;}
          });`
              : ''
          }
        }
      `,
      ),
    );
    const definitionRevision = f.apply();
    f.store.writeApplicationRecord(f.id, control.id, 'create', {
      definitionRevision,
      values: { IDNUMBER: 'PLAIN', NRCURRENT: '7', NRNUMDIGIT: '3', TXPREFIX: 'N', FGWITHCD: 'F' },
    });
    const path = join(f.store.root, f.id, 'data.sqlite3');
    const journal = readFileSync(path + '.numbers');
    const snapshot = () => {
      const db = openDatabase(path);
      try {
        const read = (table: string) =>
          db.prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, table))).all();
        return { ...f.raw(), control: read(numbers.id), audit: read(audit.id) };
      } finally {
        db.close();
      }
    };
    const before = snapshot();
    try {
      let state = await f.start(f.key, {}, owner === 'nested' ? root.id : f.aggregate.id);
      const request = input(state),
        rowId = randomUUID(),
        values = { TEXT: 'first draft' };
      request.rows.push({ operation: 'create', rowId, values });
      state = await f.reply(state, {
        action: 'aggregateRow',
        aggregate: request,
        row: { rowId, version: 1, values },
      });
      expect(dialog(state).message).toBe('');
      expect(state.logs).toContain('pending editor write');
      const offered = dialog(state).snapshot;
      state = await f.reply(state, {
        action: 'aggregateAddition',
        aggregateAddition: {
          key: offered.header.key,
          revision: offered.revision,
          action: 'call',
          button,
          draft: {
            header: {},
            rows: [{ operation: 'create', rowId, values: { ...f.rowLinks(f.key), ...values } }],
          },
        },
      });
      expect(state.status, state.error ?? state.pending?.dialog.message).toBe('failed');
      expect(state.logs).toContain('BC inserted the competing control row');
      if (throwingGetter) expect(state.logs).toContain('first offer refresh succeeded');
      expect(state.error).toContain('確認用の仮採番を安全に反映できません。');
      expect(state.pending).toBeUndefined();
      expect(state.commits).toBe(0);
      expect(snapshot()).toEqual(before);
      expect(readFileSync(path + '.numbers')).toEqual(journal);
    } finally {
      await f.store.closeExecutions();
    }
  },
);

test.each(['window', 'MENU'] as const)(
  'RV-FIX-1118c-1111A-01 %s close preserves the nested read and checkpoint but not BC SQL',
  async (source) => {
    const f = setup(false, 0);
    const log = newTable('CancelAudit', 'cancel audit');
    log.fields = [{ ...newField('ID', 'ID'), nullable: false }];
    log.keys = [{ type: 'PK', fields: ['ID'] }];
    f.document.tables.push(log);
    const insert = (key: string) =>
      `var w=instance.createTableOperator('Insert','${log.id}');w.setValueOf('ID','${key}');w.execute();`;
    const root = newFunction('CancelParent', f.header, 'XF000');
    root.scripts = [
      script(
        'call',
        'execute',
        '',
        `${insert('checkpoint')}instance.commit();instance.callFunction('${f.aggregate.id}');instance.commit();`,
      ),
    ];
    f.document.functions.push(root);
    f.aggregate.scripts.push(script('read', 'AR', 'BR()', insert('read')));
    f.aggregate.details[0]!.scripts.push(script('bc', 'BC', 'BR()', insert('bc')));
    f.apply();
    const before = f.raw();
    try {
      let state = await f.start(f.key, {}, root.id);
      const request = input(state),
        rowId = randomUUID(),
        values = { TEXT: 'unsaved' };
      request.rows.push({ operation: 'create', rowId, values });
      state = await f.reply(state, {
        action: 'aggregateRow',
        aggregate: request,
        row: { rowId, version: 1, values },
      });
      expect(dialog(state).message).toBe('');
      state = await f.reply(state, { cancel: true, ...(source === 'MENU' ? { source } : {}) });
      expect(state.status, state.error).toBe('completed');
      expect(state.result?.RETURN_CODE).toBe('21');
      expect(state.commits).toBe(2);
      const after = f.raw();
      expect(after.header).toEqual(before.header);
      expect(after.rows).toEqual(before.rows);
      const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
      try {
        expect(
          db
            .prepare(
              'SELECT ID FROM ' + quote(physicalTable(db, f.document.id, log.id)) + ' ORDER BY ID',
            )
            .all(),
        ).toEqual([{ ID: 'checkpoint' }, { ID: 'read' }]);
        expect(
          db
            .prepare(
              'SELECT record_key FROM xtea_app_versions WHERE document=? AND table_id=? ORDER BY record_key',
            )
            .all(f.document.id, log.id),
        ).toEqual([{ record_key: '["checkpoint"]' }, { record_key: '["read"]' }]);
      } finally {
        db.close();
      }
      expect(after.history).toHaveLength(before.history.length + 2);
      expect(after.versions).toHaveLength(before.versions.length + 2);
    } finally {
      await f.store.closeExecutions();
    }
  },
);

test.each([
  'header BD',
  'header AD',
  'detail AD',
  'header AD error',
  'header AD error and cancel',
  'detail AD error',
  'detail AD error and cancel',
  'detail AD exception',
  'detail AD error and header BD veto',
  'detail AD header error without header BD',
  'detail AD header error with held header BD',
  'detail AD header error and active header BD',
  'detail AD header error, cancel and active header BD',
] as const)('RV-FIX-1118c-1111A-03 confirmed DELETE: %s', async (phase) => {
  const f = setup();
  const cancel = "instance.cancelWithMessage('');";
  // XF310:1028–1037 binds the shared header in detail AD; :8219–8240 counts header
  // errors only when a header BD rule is selected (none or Hold only returns 0).
  const headerMark = phase.startsWith('detail AD header error');
  const headerBd = phase !== 'detail AD header error without header BD';
  const heldBd = phase === 'detail AD header error with held header BD';
  f.aggregate.details[0]!.scripts.push(
    script(
      'detailAfter',
      'AD',
      '',
      `
        instance.setProcessLog('detail AD '+Entries_POS.value);
        ${phase === 'detail AD' ? `if(String(Entries_POS.value)==='1') ${cancel}` : ''}
        if (String(Entries_POS.value)==='2') {
          ${phase.startsWith('detail AD error') ? "Entries_TEXT.setError('second detail AD diagnostic');" : ''}
          ${phase === 'detail AD error and cancel' ? cancel : ''}
          ${phase === 'detail AD exception' ? "throw Error('second detail AD exception');" : ''}
          ${headerMark ? "Documents_TITLE.setError('detail AD header diagnostic');" : ''}
          ${phase === 'detail AD header error, cancel and active header BD' ? cancel : ''}
        }
      `,
    ),
  );
  const headerBefore = script(
    'headerBefore',
    'BD',
    '',
    `
        instance.setProcessLog('header BD');
        ${phase === 'header BD' ? cancel : ''}
        ${phase === 'detail AD error and header BD veto' ? "Documents_TITLE.setError('header BD veto');" : ''}
      `,
  );
  if (heldBd) headerBefore.attributes.Hold = 'T';
  if (headerBd) f.aggregate.scripts.push(headerBefore);
  f.aggregate.scripts.push(
    script(
      'headerAfter',
      'AD',
      '',
      `
        instance.setProcessLog('header AD');
        ${phase.startsWith('header AD error') ? "Documents_TITLE.setError('header AD diagnostic');" : ''}
        ${phase === 'header AD' || phase === 'header AD error and cancel' ? cancel : ''}
      `,
    ),
  );
  f.apply();
  const before = f.raw();
  try {
    let state = await f.start();
    const request = input(state);
    request.rows.forEach((row) => (row.operation = 'delete'));
    state = await f.reply(state, { action: 'delete', aggregate: request });
    state = await f.reply(state, { choice: 0 });
    const events = state.logs.filter((line) => /^(detail|header) (BD|AD)/.test(line));
    if (phase === 'detail AD exception') {
      expect(events).toEqual(['detail AD 1', 'detail AD 2']);
      expect(state.status, state.error).toBe('completed');
      expect(state.result?.RETURN_CODE).toBe('99');
      expect(state.pending).toBeUndefined();
      expect(state.logs.join('\n')).toContain('second detail AD exception');
      expect(state.commits).toBe(0);
      expect(f.raw()).toEqual(before);
      return;
    }
    if (
      phase === 'detail AD error and header BD veto' ||
      phase === 'detail AD header error and active header BD' ||
      // XF310:1086–1092, 1919–1947, 2269–2277: cancel only marks closing; the BD veto
      // rolls back and keeps the editor open, so the caller must not resume yet.
      phase === 'detail AD header error, cancel and active header BD'
    ) {
      expect(events).toEqual(['detail AD 1', 'detail AD 2', 'header BD']);
      expect(dialog(state).message).toContain(
        headerMark ? 'detail AD header diagnostic' : 'header BD veto',
      );
      expect(state.result).toBeUndefined();
      expect(state.commits).toBe(0);
      expect(f.raw()).toEqual(before);
      state = await f.reply(state, { cancel: true });
      expect(state.result?.RETURN_CODE).toBe('21');
      expect(f.raw()).toEqual(before);
      return;
    }
    expect(state.status, state.error).toBe('completed');
    expect(state.result?.RETURN_CODE).toBe('30');
    expect(state.commits).toBe(1);
    // Only the no-rule and Hold-only header BD cases reach here with a header mark.
    expect(events).toEqual(
      headerMark
        ? ['detail AD 1', 'detail AD 2', 'header AD']
        : ['detail AD 1', 'detail AD 2', 'header BD', 'header AD'],
    );
    const after = f.raw();
    expect(after.header).toEqual(before.header.filter((row) => row.REGION === f.otherKey.REGION));
    expect(after.rows).toEqual(before.rows.filter((row) => row.AREA === f.otherKey.REGION));
    const audit = after.history.slice(before.history.length);
    expect(after.history.slice(0, before.history.length)).toEqual(before.history);
    expect(audit.map((row) => [row.operation, JSON.parse(String(row.before_json)).key])).toEqual([
      ['delete', { ...f.rowLinks(f.key), POS: '1' }],
      ['delete', { ...f.rowLinks(f.key), POS: '2' }],
      ['delete', f.key],
    ]);
    expect(after.versions).toHaveLength(before.versions.length);
    const changed = after.versions.filter(
      (row) => !before.versions.some((prior) => prior.token === row.token),
    );
    expect(changed.map((row) => JSON.parse(String(row.record_key)))).toEqual([
      [f.key.REGION, f.key.DOC],
      [f.key.REGION, f.key.DOC, '1'],
      [f.key.REGION, f.key.DOC, '2'],
    ]);
  } finally {
    await f.store.closeExecutions();
  }
});

test.each([
  'delete retry',
  'stale delete retry',
  'delete with declined choice',
  'delete with confirmed choice',
  'window',
  'MENU',
  'add',
  'execute add',
  'update',
  'implicit update',
  'check',
  'call',
  'remove',
  'output',
  'output reply',
  'reload',
  'discard',
  'row refresh',
  'candidate list',
  'candidate select',
  'candidate prompt',
  'candidate cancel',
  'candidate finish',
  'prompt',
  'other action',
  'tampered delete',
] as const)(
  'RV-FIX-1118c-1111A-03 retained closing mark after a DELETE veto: %s',
  async (action) => {
    const refusing = action !== 'window' && action !== 'MENU';
    const f = setup();
    f.aggregate.details[0]!.scripts.push(
      script('bc', 'BC', 'BR()', "instance.setProcessLog('BC ran');"),
      script(
        'ad',
        'AD',
        '',
        `
        instance.setProcessLog('detail AD '+Entries_POS.value);
        if (String(Entries_POS.value)==='2') {
          instance.setVariant('didVeto', true);
          Documents_TITLE.setError('marked by detail AD');
          instance.cancelWithMessage('');
        }
      `,
      ),
      script('au', 'AU', '', "instance.setProcessLog('detail AU '+Entries_POS.value);"),
    );
    f.aggregate.scripts.push(
      script('bd', 'BD', '', "instance.setProcessLog('header BD');"),
      script('ad', 'AD', '', "instance.setProcessLog('header AD');"),
      script(
        'bu',
        'BU',
        'BR()',
        "if (instance.getVariant('didVeto')) { instance.setProcessLog('BU ran'); instance.commit(); }",
      ),
      script('ar', 'AR', 'BR()', "instance.setProcessLog('header read');"),
    );
    const child = newFunction('VetoAddChild', f.header, 'XF000');
    child.scripts.push(
      script(
        'return',
        'execute',
        '',
        "instance.setProcessLog('add child');instance.commit();instance.returnMap.put('RETURN_CODE','21');",
      ),
    );
    f.document.functions.push(child);
    const button = f.aggregate.buttons.length;
    f.aggregate.buttons.push({
      action: `CALL_TO_ADD(${child.id}) GET_FROM(LABEL) GET_TO(Entries.TEXT)`,
      position: 4,
      caption: 'add',
    });
    f.aggregate.fields.find((field) => field.source === 'Documents.TITLE')!.options =
      `PROMPT_CALL(${child.id})`;
    const parent = newFunction('DeleteVetoParent', f.header, 'XF000');
    parent.scripts.push(
      script(
        'parent',
        'execute',
        '',
        `
      ${
        refusing
          ? `
        var saved=instance.createTableOperator('Update','Documents'); saved.addKeyValue('REGION','south'); saved.addKeyValue('DOC','A'); saved.setValueOf('TITLE','checkpoint'); saved.execute(); instance.commit();
      `
          : ''
      }
      try {
        var returned=session.executeFunction('${f.aggregate.id}',instance.parmMap);
        instance.setProcessLog('parent resumed');
        instance.returnMap.put('CHILD_CODE',returned.get('RETURN_CODE'));
        instance.returnMap.put('CHILD_ROUTE',returned.get('RETURN_TO'));
      } catch (error) {}
      try { instance.commit(); } catch (error) {}
    `,
      ),
    );
    f.document.functions.push(parent);
    f.apply();
    const initial = f.raw();
    const deletionEvents = ['detail AD 1', 'detail AD 2', 'header BD'];
    try {
      let state = await f.start(f.key, {}, parent.id);
      if (action === 'row refresh') {
        const rowId = randomUUID();
        const values = { TEXT: 'existing preview' };
        const aggregate = input(state);
        aggregate.rows.push({ operation: 'create', rowId, values });
        state = await f.reply(state, {
          action: 'aggregateRow',
          aggregate,
          row: { rowId, version: 1, values },
        });
        expect(dialog(state).previews[rowId]).toBeDefined();
      }
      const before = f.raw();
      if (refusing) {
        expect(before.header.find((row) => row.REGION === 'south')?.TITLE).toBe('checkpoint');
        expect(before.history).toHaveLength(initial.history.length + 1);
        expect(before.versions).toHaveLength(initial.versions.length);
      }
      const priorLogs = [...state.logs];
      const deletion = input(state);
      deletion.rows.slice(0, 2).forEach((row) => (row.operation = 'delete'));
      state = await f.reply(state, { action: 'delete', aggregate: deletion });
      state = await f.reply(state, { choice: 0 });
      expect(dialog(state).message).toContain('marked by detail AD');
      expect(state.logs).toEqual([...priorLogs, ...deletionEvents]);
      expect(state.commits).toBe(refusing ? 1 : 0);
      expect(f.raw()).toEqual(before);
      if (refusing) {
        // Every rejected action carries an altered queue and draft. In particular,
        // an ADD_ROW request must not accept this replacement before refusing.
        const aggregate = structuredClone(deletion);
        if (action === 'stale delete retry') aggregate.revision = '0'.repeat(64);
        else if (!action.startsWith('delete')) {
          aggregate.rows[0]!.operation = 'update';
          aggregate.header.TITLE = 'tampered draft';
        }
        const addition = { key: aggregate.key, revision: aggregate.revision };
        const additionDraft = { header: aggregate.header, rows: aggregate.rows };
        const row = {
          rowId: Object.keys(dialog(state).previews)[0] ?? randomUUID(),
          version: 2,
          values: {},
        };
        const requests = {
          add: { action: 'aggregateRowPrepare', row },
          'execute add': { action: 'aggregateRow', row },
          update: { action: 'save' },
          'implicit update': {},
          check: { action: 'check' },
          call: {
            action: 'aggregateAddition',
            aggregateAddition: { ...addition, action: 'call', button, draft: additionDraft },
          },
          remove: { action: 'aggregateRemove' },
          'output reply': { action: 'aggregateOutput' },
          reload: { action: 'aggregateReload' },
          discard: { action: 'aggregateRowDiscard', row },
          'row refresh': { action: 'aggregateRow', row },
          'candidate list': {
            action: 'aggregateAddition',
            aggregateAddition: { ...addition, action: 'list', draft: additionDraft, query: {} },
          },
          'candidate select': {
            action: 'aggregateAddition',
            aggregateAddition: {
              ...addition,
              action: 'select',
              offerId: randomUUID(),
              selections: [{ key: aggregate.key, revision: aggregate.revision }],
            },
          },
          'candidate prompt': {
            action: 'aggregateAddition',
            aggregateAddition: {
              ...addition,
              action: 'prompt',
              source: 'TITLE',
              draft: additionDraft,
            },
          },
          'candidate cancel': {
            action: 'aggregateAddition',
            aggregateAddition: { ...addition, action: 'cancel', offerId: randomUUID() },
          },
          'candidate finish': {
            action: 'aggregateAddition',
            aggregateAddition: { ...addition, action: 'finish', executionId: randomUUID() },
          },
          prompt: { action: 'prompt', source: 'Documents.TITLE' },
          'other action': { action: 'batchButton' },
          'tampered delete': { action: 'delete' },
          'delete retry': { action: 'delete' },
          'stale delete retry': { action: 'delete' },
          'delete with declined choice': { action: 'delete', choice: 1 },
          'delete with confirmed choice': { action: 'delete', choice: 0 },
        };
        if (action === 'output') {
          expect(() =>
            f.store.outputExecutionExcel(
              f.id,
              state.id,
              { stepId: state.pending!.stepId, source: '0', values: {}, aggregate },
              'owner',
            ),
          ).toThrow('OUTPUT');
          await expect
            .poll(() => f.store.executionState(f.id, state.id, 'owner').status)
            .toBe('failed');
          state = f.store.executionState(f.id, state.id, 'owner');
        } else {
          const offered = state;
          const payload = executionReplySchema.parse({
            stepId: offered.pending!.stepId,
            values: {},
            cancel: false,
            aggregate,
            ...requests[action as keyof typeof requests],
          });
          state = await f.reply(state, payload);
          expect(await f.reply(offered, payload)).toEqual(state);
        }
        expect(state.status, state.error).toBe('failed');
        expect(state.error).toContain('終了待ち状態');
        if (action.includes('delete')) expect(state.error).toContain('DELETE');
        expect(state.logs).toEqual([...priorLogs, ...deletionEvents]);
        expect(state.pending).toBeUndefined();
        expect(state.commits).toBe(1);
        expect(f.raw()).toEqual(before);
        return;
      }
      expect(state.commits).toBe(0);
      expect(f.raw()).toEqual(before);
      const beforeClose = [...state.logs];
      state = await f.reply(state, {
        cancel: true,
        ...(action === 'MENU' ? { source: 'MENU' } : {}),
      });
      expect(state.status, state.error).toBe('completed');
      expect(state.pending).toBeUndefined();
      expect(state.result?.CHILD_CODE).toBe('21');
      expect(state.result?.CHILD_ROUTE).toBe(action === 'MENU' ? 'MENU' : null);
      expect(state.logs).toEqual([...beforeClose, 'parent resumed']);
      expect(state.commits).toBe(1);
      expect(f.raw()).toEqual(before);
    } finally {
      await f.store.closeExecutions();
    }
  },
);

test('DELETE has no implicit cascade and rolls back rows/audit/versions on BD veto or header AD exception', async () => {
  for (const failure of ['remaining-reference', 'BD', 'AD exception', 'detail-BD'] as const) {
    const f = setup();
    if (failure === 'BD')
      f.aggregate.scripts.push(
        script('veto', 'BD', 'BR(any)', "Documents_TITLE.setError('late header veto');"),
      );
    if (failure === 'AD exception')
      f.aggregate.scripts.push(
        script(
          'fault',
          'AD',
          '',
          "Documents_TITLE.setError('not a veto'); throw Error('header AD exception');",
        ),
      );
    if (failure === 'detail-BD')
      f.aggregate.details[0]!.scripts.push(
        script('veto', 'BD', 'BR()', `Entries_TEXT.setError('early veto');`),
        script('clear', 'BD', 'AR()', `Entries_TEXT.setError('');`),
      );
    f.apply();
    let state = await f.start();
    const before = f.raw();
    const request = input(state);
    if (failure !== 'remaining-reference')
      request.rows.forEach((row) => (row.operation = 'delete'));
    state = await f.reply(state, { action: 'delete', aggregate: request });
    state = await f.reply(state, { choice: 0 });
    if (failure === 'AD exception') {
      expect(state.status, state.error).toBe('completed');
      expect(state.result?.RETURN_CODE).toBe('99');
      expect(state.pending).toBeUndefined();
      expect(state.logs.join('\n')).toContain('header AD exception');
      expect(state.commits).toBe(0);
      expect(f.raw()).toEqual(before);
    } else {
      expect(dialog(state).message).toContain(
        failure === 'remaining-reference'
          ? '参照され'
          : failure === 'detail-BD'
            ? 'early veto'
            : 'late header veto',
      );
      expect(f.raw()).toEqual(before);
      await f.reply(state, { cancel: true });
    }
  }
  const f = setup();
  const state = await f.start(f.key, { DISABLED_BUTTON_LIST: '3' });
  expect(dialog(state).operations!.delete).toBe(false);
  await expect(
    Promise.resolve().then(() => f.reply(state, { action: 'delete', aggregate: input(state) })),
  ).rejects.toThrow('DELETE');
  await f.reply(state, { cancel: true });
});

test('parked DELETE rejects phantom additions and same-value delete/recreate revisions without destructive effects', async () => {
  for (const phantom of [true, false]) {
    const f = setup();
    let state = await f.start();
    const request = input(state);
    request.rows.forEach((row) => (row.operation = 'delete'));
    if (phantom)
      f.store.writeApplicationRecord(f.id, 'LineEdit', 'create', {
        definitionRevision: 1,
        values: { ...f.rowLinks(f.key), TEXT: 'phantom' },
      });
    else {
      const old = f.store.applicationRecord(f.id, 'LineEdit', request.rows[0]!.key!);
      f.store.writeApplicationRecord(f.id, 'LineEdit', 'delete', {
        definitionRevision: 1,
        key: old.key,
        revision: old.revision,
        values: {},
      });
      f.store.writeApplicationRecord(f.id, 'LineEdit', 'create', {
        definitionRevision: 1,
        values: { ...f.rowLinks(f.key), TEXT: 'row 1' },
      });
    }
    const before = f.raw();
    state = await f.reply(state, { action: 'delete', aggregate: request });
    state = await f.reply(state, { choice: 0 });
    expect(dialog(state).message).toContain('別の画面');
    expect(f.raw()).toEqual(before);
    await f.reply(state, { cancel: true });
  }
});

test('mapped groups assign consecutive native keys before BC without reserving or writing', () => {
  const f = setup(false, 0);
  f.aggregate.details[0]!.scripts.push(
    script('number', 'BC', 'BR()', "Entries_TEXT.value='mapped '+Entries_POS.value;"),
  );
  f.apply();
  const before = f.raw();
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  bindSession(db, newRuntimeSession(db, f.document, 2), f.document);
  const frame = new AggregateFrame(db, 'Aggregate', f.key);
  try {
    const added = frame.preview(() =>
      stageAggregateAddition(frame, { header: {}, rows: [] }, [
        { TEXT: 'first' },
        { TEXT: 'second' },
      ]),
    );
    expect(added.map((row) => [row.values.POS, row.values.TEXT])).toEqual([
      ['1', 'mapped 1'],
      ['2', 'mapped 2'],
    ]);
    expect(f.raw()).toEqual(before);
  } finally {
    frame.close();
  }
});

test('DELETE uses shared child checkpoints: cancellation/late veto discard only uncommitted effects', async () => {
  for (const saveChild of [true, false]) {
    const f = setup();
    const childTable = newTable('Notes', 'Notes');
    childTable.fields = [{ ...newField('ID', 'ID'), nullable: false }, newField('TEXT', 'TEXT')];
    childTable.keys = [{ type: 'PK', fields: ['ID'] }];
    f.document.tables.push(childTable);
    f.document.functions.push(newFunction('Child', childTable, 'XF200'));
    f.aggregate.scripts.push(
      script(
        'child',
        'BD',
        '',
        "instance.callFunction('Child'); Documents_TITLE.setError('after child veto');",
      ),
    );
    f.apply();
    let state = await f.start();
    const before = f.raw();
    const request = input(state);
    request.rows.forEach((row) => (row.operation = 'delete'));
    state = await f.reply(state, { action: 'delete', aggregate: request });
    state = await f.reply(state, { choice: 0 });
    expect(state.pending!.dialog.kind).toBe('record');
    state = await f.reply(
      state,
      saveChild
        ? { action: 'save', values: { 'Notes.ID': 'saved', 'Notes.TEXT': 'checkpoint' } }
        : { cancel: true },
    );
    expect(dialog(state).message).toContain('after child veto');
    const after = f.raw();
    if (saveChild) {
      expect(after.rows).toHaveLength(2); // detail deletions were committed by the shared child save.
      expect(after.header).toEqual(before.header);
      expect(after.history.length - before.history.length).toBe(3);
      const notes = f.store.applicationRecord(f.id, 'Child', { ID: 'saved' });
      expect(notes.values['Notes.TEXT']).toBe('checkpoint');
    } else expect(after).toEqual(before);
    await f.reply(state, { cancel: true });
    expect(f.raw()).toEqual(after);
  }
});

test('RV01 edited removed-row values reach BD for retained CHECK/save/DELETE and compatibility CHECK/save', async () => {
  for (const action of ['check', 'save', 'delete', 'sync-check', 'sync-save'] as const) {
    const f = setup(false, 1);
    f.aggregate.details[0]!.scripts.push(
      script(
        'protect',
        'BD',
        'BR()',
        "if(Entries_TEXT.value==='protected') Entries_TEXT.setError('edited row protected');",
      ),
      script(
        'after',
        'AD',
        '',
        "if(Entries_TEXT.value!=='allowed' || Entries_TEXT.oldValue!=='row 1') throw Error('removed row edit/oldValue lost');",
      ),
    );
    f.apply();
    const before = f.raw();
    if (action.startsWith('sync')) {
      const snapshot = f.store.applicationAggregate(f.id, 'Aggregate', f.key);
      const request: AggregateWrite = {
        key: snapshot.header.key,
        revision: snapshot.revision,
        definitionRevision: snapshot.definitionRevision,
        offerRevision: snapshot.offerRevision,
        header: {},
        rows: snapshot.rows.map((row) => ({
          operation: 'delete',
          values: { TEXT: 'protected' },
          key: row.key,
          revision: row.revision,
        })),
      };
      const run = () =>
        action === 'sync-check'
          ? f.store.writeApplicationAggregate(f.id, 'Aggregate', request, undefined, true)
          : f.store.writeApplicationAggregate(f.id, 'Aggregate', request);
      expect(run).toThrow('edited row protected');
      expect(f.raw()).toEqual(before);
      request.rows[0]!.values.TEXT = 'allowed';
      expect(run).not.toThrow();
      if (action === 'sync-check') expect(f.raw()).toEqual(before);
    } else {
      let state = await f.start();
      const request = input(state);
      request.rows[0]!.operation = 'delete';
      request.rows[0]!.values.TEXT = 'protected';
      state = await f.reply(state, { action, aggregate: request });
      if (action === 'delete') state = await f.reply(state, { choice: 0 });
      expect(dialog(state).message).toContain('edited row protected');
      expect(dialog(state).input!.rows[0]!.values.TEXT).toBe('protected');
      expect(f.raw()).toEqual(before);
      request.offerRevision = dialog(state).snapshot.offerRevision;
      request.rows[0]!.values.TEXT = 'allowed';
      state = await f.reply(state, { action, aggregate: request });
      if (action === 'delete') state = await f.reply(state, { choice: 0 });
      if (action === 'check') {
        expect(dialog(state).message).toContain('まだ保存');
        expect(state.pending?.dialog.kind).toBe('aggregate');
        expect(state.pending?.dialog).not.toHaveProperty('removalApproval');
        expect(state.pending?.dialog).not.toHaveProperty('approvalId');
        expect(f.raw()).toEqual(before);
        await f.reply(state, { cancel: true });
      } else expect(state.status, state.error).toBe('completed');
    }
  }
});

test('RV01 DELETE retains static/dynamic/protected-key offer guards before applying removed-row edits', async () => {
  for (const protection of ['static', 'dynamic', 'key'] as const) {
    const f = setup(false, 1);
    if (protection === 'static')
      f.aggregate.details[0]!.columns.find((column) => column.source === 'Entries.TEXT')!.options =
        'NON_EDITABLE';
    if (protection === 'dynamic')
      f.aggregate.details[0]!.scripts.push(
        script('disable', 'AR', 'AR()', 'Entries_TEXT.setEnabled(false);'),
      );
    f.aggregate.details[0]!.scripts.push(
      script('probe', 'BD', 'BR()', "instance.returnMap.put('BD_RAN',true);"),
    );
    f.apply();
    let state = await f.start();
    const request = input(state);
    request.rows[0]!.operation = 'delete';
    request.rows[0]!.values = protection === 'key' ? { POS: '99' } : { TEXT: 'forged' };
    const before = f.raw();
    state = await f.reply(state, { action: 'delete', aggregate: request });
    state = await f.reply(state, { choice: 0 });
    expect(dialog(state).message).toContain('変更できない');
    expect(f.raw()).toEqual(before);
    state = await f.reply(state, { cancel: true });
    expect(state.result?.BD_RAN).toBeUndefined();
  }
});

test('RV02 header BD/AS cannot clear an accumulated detail veto; AS runs but no AD or persistence follows', async () => {
  for (const clearing of ['cross-phase', 'same-phase', 'empty-string-noop'] as const) {
    const f = setup(false, 1);
    f.aggregate.details[0]!.scripts.push(
      script('early', 'BD', 'BR()', "Entries_TEXT.setError('latched detail veto');"),
    );
    if (clearing === 'same-phase')
      f.aggregate.details[0]!.scripts.push(
        script('same-group', 'BD', 'BR()', 'Entries_TEXT.setError(false);'),
      );
    f.aggregate.details[0]!.scripts.push(
      script('AD-probe', 'AD', '', "instance.returnMap.put('AD_RAN',true);"),
    );
    f.aggregate.scripts.push(
      script(
        'clear',
        'BD',
        'AS()',
        `Entries_TEXT.setError(${clearing === 'empty-string-noop' ? "''" : 'false'}); instance.returnMap.put('AS_RAN',true);`,
      ),
    );
    f.apply();
    const before = f.raw();
    let state = await f.start();
    const request = input(state);
    request.rows[0]!.operation = 'delete';
    state = await f.reply(state, { action: 'delete', aggregate: request });
    state = await f.reply(state, { choice: 0 });
    if (clearing === 'same-phase') {
      expect(state.status, JSON.stringify(state)).toBe('completed');
      expect(state.result).toMatchObject({ RETURN_CODE: '30', AS_RAN: true, AD_RAN: true });
    } else {
      expect(dialog(state).message).toContain('latched detail veto');
      expect(f.raw()).toEqual(before);
      state = await f.reply(state, { cancel: true });
      expect(state.result).toMatchObject({ AS_RAN: true });
      expect(state.result?.AD_RAN).toBeUndefined();
    }
  }
});

test('RV03 nonempty detail/empty delete queue retains active read, CHECK and preview bindings, aliases and old values', async () => {
  for (const phase of ['read', 'check', 'preview'] as const) {
    const f = setup();
    f.line.fields.push({ ...newField('SORT', 'Sort'), type: 'INTEGER', virtual: true });
    f.aggregate.details[0]!.attributes.OrderBy = 'Entries.SORT';
    const remember =
      "instance.setVariant('numberField',Entries_POS);instance.setVariant('aliasField',parent_TITLE);instance.setVariant('numberValue',String(Entries_POS.value));instance.setVariant('numberOld',String(Entries_POS.oldValue));instance.setVariant('aliasValue',String(parent_TITLE.value));";
    f.aggregate.details[0]!.scripts.push(
      script('sort', 'AR', 'AR()', 'Entries_SORT.value=-Entries_POS.value;'),
    );
    f.aggregate.scripts.push(script('remember-read', 'AR', 'AS()', remember));
    f.aggregate.details[0]!.scripts.push(
      script('remember-action', 'BU,BC', 'AS()', remember),
      script('remember-preview', 'BC', 'AR()', remember),
    );
    f.aggregate.scripts.push(
      script(
        'check-binding',
        'BD',
        'BR(native-wildcard)',
        "if(instance.getVariant('numberField')!==Entries_POS || instance.getVariant('aliasField')!==parent_TITLE || instance.getVariant('numberValue')!==String(Entries_POS.value) || instance.getVariant('numberOld')!==String(Entries_POS.oldValue) || instance.getVariant('aliasValue')!==String(parent_TITLE.value)) throw Error('active detail binding lost');instance.returnMap.put('BD_NUMBER',String(Entries_POS.value));",
      ),
    );
    f.apply();
    let state = await f.start();
    let request = input(state);
    expect(request.rows.map((row) => row.key!.POS)).toEqual(['2', '1']);
    if (phase === 'check') {
      state = await f.reply(state, { action: 'check', aggregate: request });
      expect(dialog(state).message).toContain('まだ保存');
    } else if (phase === 'preview') {
      const rowId = randomUUID();
      request.rows.push({ operation: 'create', rowId, values: { TEXT: 'draft' } });
      state = await f.reply(state, {
        action: 'aggregateRow',
        aggregate: request,
        row: { rowId, version: 1, values: { TEXT: 'draft' } },
      });
    }
    request = dialog(state).input ?? request;
    const before = f.raw();
    state = await f.reply(state, { action: 'delete', aggregate: request });
    state = await f.reply(state, { choice: 0 });
    expect(dialog(state).message).toContain('参照され');
    expect(f.raw()).toEqual(before);
    state = await f.reply(state, { cancel: true });
    expect(state.result?.BD_NUMBER).toBe(phase === 'read' ? '2' : phase === 'check' ? '1' : '3');
  }
});

test('RV03 reload to a genuinely empty collection discards the previous active detail context', async () => {
  const f = setup(false, 1);
  f.aggregate.scripts.push(
    script(
      'empty-after-reload',
      'BD',
      '',
      "if(String(Entries_POS.value)!=='0' || String(parent_TITLE.value)!=='') throw Error('previous read tail leaked');",
    ),
  );
  f.apply();
  let state = await f.start();
  const row = dialog(state).snapshot.rows[0]!;
  f.store.writeApplicationRecord(f.id, 'LineEdit', 'delete', {
    definitionRevision: 2,
    key: row.key,
    revision: row.revision,
    values: {},
  });
  state = await f.reply(state, { action: 'aggregateReload' });
  expect(dialog(state).snapshot.rows).toHaveLength(0);
  state = await f.reply(state, { action: 'delete', aggregate: input(state) });
  state = await f.reply(state, { choice: 0 });
  expect(state.status, JSON.stringify(state)).toBe('completed');
  expect(state.result?.RETURN_CODE).toBe('30');
});

test('RV04 mapped groups advance their native draft counter independently of explicit returned keys', () => {
  const f = setup();
  f.aggregate.details[0]!.scripts.push(
    script('number', 'BC', 'BR()', "Entries_TEXT.value='mapped '+Entries_POS.value;"),
  );
  f.apply();
  const before = f.raw();
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  bindSession(db, newRuntimeSession(db, f.document, 2), f.document);
  const frame = new AggregateFrame(db, 'Aggregate', f.key);
  try {
    const rows: AggregateWrite['rows'] = frame.snapshot.rows.map((row) => ({
      operation: 'update',
      values: {},
      key: row.key,
      revision: row.revision,
    }));
    const added = frame.preview(() =>
      stageAggregateAddition(frame, { header: {}, rows }, [
        { POS: '10', TEXT: 'explicit' },
        { TEXT: 'default' },
      ]),
    );
    expect(added.map((row) => [row.values.POS, row.values.TEXT])).toEqual([
      ['10', 'mapped 10'],
      ['4', 'mapped 4'],
    ]);
    expect(f.raw()).toEqual(before);
  } finally {
    frame.close();
  }
});

test('RV04 CALL_TO_ADD trusted explicit native key overrides the draft default before BC, CHECK and persistence without reservations', async () => {
  const f = setup();
  const numbers = numberingFixture('Mapped').numbers;
  f.document.tables.push(numbers);
  f.document.attributes.NumberingTable = numbers.id;
  f.document.functions.push(newFunction('Control', numbers, 'XF200'));
  f.line.fields.find((field) => field.id === 'POS')!.attributes.TypeOptions = 'AUTO_NUMBER(PLAIN)';
  const child = newFunction('ReturnNumber', f.header, 'XF000');
  child.scripts = [
    script(
      'return',
      'execute',
      '',
      "instance.returnMap.put('NATIVE','10');instance.returnMap.put('LABEL','from child');instance.returnMap.put('RETURN_CODE','10');",
    ),
  ];
  f.document.functions.push(child);
  const button = f.aggregate.buttons.length;
  f.aggregate.buttons.push({
    caption: 'Return native number',
    action: 'CALL_TO_ADD(ReturnNumber) GET_FROM(NATIVE;LABEL) GET_TO(Entries.POS;Entries.TEXT)',
    position: 3,
  });
  f.aggregate.details[0]!.scripts.push(
    script(
      'see-key',
      'BC',
      'BR()',
      "if(String(Entries_POS.value)!=='10') throw Error('trusted mapped key overwritten');Entries_TEXT.value='BC '+Entries_POS.value;",
    ),
  );
  const revision = f.apply();
  f.store.writeApplicationRecord(f.id, 'Control', 'create', {
    definitionRevision: revision,
    values: { IDNUMBER: 'PLAIN', NRCURRENT: '1', NRNUMDIGIT: '0', TXPREFIX: 'M', FGWITHCD: 'F' },
  });
  const journalPath = join(f.store.root, f.id, 'data.sqlite3.numbers');
  const journalBefore = readFileSync(journalPath);
  const before = f.raw();
  let state = await f.start();
  state = await f.reply(state, {
    action: 'aggregateAddition',
    aggregateAddition: {
      key: f.key,
      revision: dialog(state).snapshot.revision,
      action: 'call',
      button,
      draft: { header: {}, rows: input(state).rows },
    },
  });
  expect(dialog(state).message).toBe('');
  const added = dialog(state).snapshot.rowAddition!.added!;
  expect(added).toHaveLength(1);
  expect(added[0]!.values).toMatchObject({ POS: '10', TEXT: 'BC 10' });
  expect(f.raw()).toEqual(before);
  expect(readFileSync(journalPath)).toEqual(journalBefore);
  const request = dialog(state).input!;
  state = await f.reply(state, { action: 'check', aggregate: request });
  expect(dialog(state).message).toContain('まだ保存');
  expect(f.raw()).toEqual(before);
  expect(readFileSync(journalPath)).toEqual(journalBefore);
  state = await f.reply(state, { action: 'save', aggregate: dialog(state).input });
  expect(state.status, state.error).toBe('completed');
  expect(
    f.store.applicationRecord(f.id, 'LineEdit', { ...f.rowLinks(f.key), POS: '10' }).values[
      'Entries.TEXT'
    ],
  ).toBe('BC 10');
  expect(readFileSync(journalPath)).toEqual(journalBefore);
  expect(
    f.store.applicationRecord(f.id, 'Control', { IDNUMBER: 'PLAIN' }).values[
      'Mapped_Control.NRCURRENT'
    ],
  ).toBe('1');
});

test('empty header DELETE supplies initialized detail/alias bindings and wildcard script without row events', async () => {
  const f = setup(false, 0);
  f.aggregate.details[0]!.scripts.push(
    script('unexpected', 'BD,AD', '', "throw Error('empty row event');"),
  );
  f.aggregate.scripts.push(
    script(
      'empty',
      'BD',
      'AS()',
      "if(String(Entries_POS.value)!=='0' || String(parent_TITLE.value)!=='') throw Error('empty bindings: '+Entries_POS.value+'/'+parent_TITLE.value);",
    ),
  );
  f.apply();
  let state = await f.start();
  state = await f.reply(state, { action: 'delete', aggregate: input(state) });
  state = await f.reply(state, { choice: 0 });
  expect(state.status, JSON.stringify(state)).toBe('completed');
  expect(state.result!.RETURN_CODE).toBe('30');
});

test('removed-row admission survives repeated CHECK/save, but edited input and undo revalidate without stale vetoes', async () => {
  const f = setup(false, 2);
  f.aggregate.details[0]!.scripts.push(
    script(
      'count-removal',
      'BD',
      'BR()',
      `
    instance.returnMap.put('BD_COUNT',Number(instance.returnMap.get('BD_COUNT')||0)+1);
    if(Entries_TEXT.value==='protected') Entries_TEXT.setError('changed removal veto');`,
    ),
  );
  f.aggregate.scripts.push(
    script(
      'count-at-check',
      'BU',
      'AS()',
      `
    instance.getFieldObjectByID('${f.header.id}','TITLE').setWarning(String(instance.returnMap.get('BD_COUNT')||0));`,
    ),
  );
  f.apply();
  let state = await f.start();
  const request = input(state);
  const beforeRows = f.raw().rows.length;
  request.rows[0]!.operation = 'delete';
  const check = async () => {
    state = await f.reply(state, { action: 'check', aggregate: request });
    request.offerRevision = dialog(state).snapshot.offerRevision;
    return dialog(state);
  };
  for (let i = 0; i < 2; i++) {
    const d = await check();
    expect(d.message).toContain('まだ保存');
    expect(d.snapshot.header.fieldStates![f.header.id + '.TITLE']!.warning).toBe('1');
  }
  request.rows[0]!.values.TEXT = 'protected';
  expect((await check()).message).toContain('changed removal veto');
  request.rows[0]!.values.TEXT = 'allowed';
  expect((await check()).message).toContain('まだ保存');
  expect(dialog(state).snapshot.header.fieldStates![f.header.id + '.TITLE']!.warning).toBe('3');
  request.rows[0]!.operation = 'update';
  request.rows[1]!.operation = 'delete';
  expect((await check()).message).toContain('まだ保存');
  expect(dialog(state).snapshot.header.fieldStates![f.header.id + '.TITLE']!.warning).toBe('4');
  state = await f.reply(state, { action: 'save', aggregate: request });
  expect(state.status, JSON.stringify(state)).toBe('completed');
  expect(state.result!.BD_COUNT).toBe(4);
  expect(f.raw().rows).toHaveLength(beforeRows - 1);
});

for (const route of [
  'save',
  'cancel',
  'check-retry',
  'save-retry',
  'commit-retry',
  'sync-save',
] as const)
  test(`RV-FIX-1118b-1111A-01 effectful row removal ${route}: checkpoint or invalidate together`, async () => {
    const f = setup(false, 2);
    const log = newTable('RemovalEffects', 'Removal effects');
    log.fields = [{ ...newField('ID', 'ID'), type: 'INTEGER', size: 9, nullable: false }];
    log.keys = [{ type: 'PK', fields: ['ID'] }];
    log.attributes.UpdateCounter = '*NONE';
    f.document.tables.push(log);
    const insert = (id: number) =>
      `instance.createTableOperator('INSERT INTO ${log.id} VALUES (${id})').execute();`;
    f.aggregate.details[0]!.scripts.push(
      script(
        'remove-effect',
        'BD',
        'BR()',
        `
      ${insert(1)}
      ${route === 'commit-retry' ? 'instance.commit();' : ''}
      instance.setVariant('removed',true);
      instance.returnMap.put('BD_RUNS',Number(instance.returnMap.get('BD_RUNS')||0)+1);`,
      ),
    );
    f.aggregate.scripts.push(
      script(
        'tail-effect',
        'BU',
        'AS()',
        `
      if(instance.getVariant('removed') && !instance.getVariant('tail')) {
        ${insert(2)}
        instance.setVariant('tail',true);
      }
      if(instance.getVariant('removed') && ${route.endsWith('-retry')} && ${f.header.id}_TITLE.value==='original')
        ${f.header.id}_TITLE.setError('correct header to retry');`,
      ),
    );
    const revision = f.apply();
    const readEffects = () => {
      const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'), true);
      try {
        return db
          .prepare(
            'SELECT ID FROM ' + quote(physicalTable(db, f.document.id, log.id)) + ' ORDER BY ID',
          )
          .all();
      } finally {
        db.close();
      }
    };
    const initial = f.raw();
    if (route === 'sync-save') {
      const snapshot = f.store.applicationAggregate(f.id, 'Aggregate', f.key, 'owner');
      const draft: AggregateWrite = {
        key: snapshot.header.key,
        revision: snapshot.revision,
        definitionRevision: revision,
        offerRevision: snapshot.offerRevision,
        header: {},
        rows: snapshot.rows.map((row, i) => ({
          operation: i === 0 ? 'delete' : 'update',
          key: row.key,
          revision: row.revision,
          values: {},
        })),
      };
      expect(f.store.writeApplicationAggregate(f.id, 'Aggregate', draft, 'owner', true)).toEqual({
        checked: true,
      });
      expect(readEffects()).toEqual([{ ID: 1 }, { ID: 2 }]);
      expect(f.raw().header).toEqual(initial.header);
      expect(f.raw().rows).toEqual(initial.rows);
      expect(f.raw().history).toHaveLength(initial.history.length + 2);
      expect(f.raw().versions.filter((row) => row.table_id === log.id)).toHaveLength(2);
      expect(f.store.writeApplicationAggregate(f.id, 'Aggregate', draft, 'owner').updated).toBe(
        true,
      );
      expect(readEffects()).toEqual([{ ID: 1 }, { ID: 2 }]);
      expect(f.raw().rows).toHaveLength(initial.rows.length - 1);
      return;
    }
    let state = await f.start();
    const draft = input(state);
    draft.definitionRevision = revision;
    draft.rows[0]!.operation = 'delete';
    const turn = async (action: 'check' | 'save') => {
      state = await f.reply(state, { action, aggregate: draft });
      if (state.pending?.dialog.kind === 'aggregate')
        draft.offerRevision = state.pending.dialog.snapshot.offerRevision;
    };
    const first = route === 'save-retry' || route === 'commit-retry' ? 'save' : 'check';
    await turn(first);
    if (route.endsWith('-retry')) {
      expect(dialog(state).message).toContain('correct header to retry');
      expect(readEffects()).toEqual(
        route === 'save-retry'
          ? []
          : route === 'check-retry'
            ? [{ ID: 1 }, { ID: 2 }]
            : [{ ID: 1 }],
      );
      expect(state.commits).toBe(route === 'save-retry' ? 0 : 1);
      expect(f.raw().header).toEqual(initial.header);
      expect(f.raw().rows).toEqual(initial.rows);
      draft.header = { TITLE: 'corrected' };
      await turn(first);
    }
    if (first === 'check') {
      expect(dialog(state).message).toContain('まだ保存');
      expect(state.commits).toBe(1);
      expect(readEffects()).toEqual([{ ID: 1 }, { ID: 2 }]);
      expect(f.raw().header).toEqual(initial.header);
      expect(f.raw().rows).toEqual(initial.rows);
      expect(f.raw().history).toHaveLength(initial.history.length + 2);
      expect(f.raw().versions.filter((row) => row.table_id === log.id)).toHaveLength(2);
      if (route === 'cancel') state = await f.reply(state, { cancel: true });
      else {
        // Rechecking and then saving must both leave the durable BD untouched.
        await turn('check');
        expect(state.commits).toBe(1);
        expect(readEffects()).toEqual([{ ID: 1 }, { ID: 2 }]);
        await turn('save');
      }
    }
    expect(state.status, JSON.stringify(state)).toBe('completed');
    expect(state.result?.BD_RUNS).toBe(route === 'save-retry' ? 2 : 1);
    expect(readEffects()).toEqual(first === 'check' ? [{ ID: 1 }, { ID: 2 }] : [{ ID: 1 }]);
    expect(f.raw().rows).toHaveLength(initial.rows.length - (route === 'cancel' ? 0 : 1));
  });

for (const sync of [false, true])
  for (const refuse of [0, 1, 2])
    test(`RV-01 per-row SQL, audit and versions: sync=${sync}, refuse=${refuse}`, async () => {
      const f = setup(false, 2);
      const log = newTable('RemovalLog', 'Removal log');
      log.fields = [{ ...newField('ID', 'ID'), type: 'INTEGER', size: 9, nullable: false }];
      log.keys = [{ type: 'PK', fields: ['ID'] }];
      log.attributes.UpdateCounter = '*NONE';
      f.document.tables.push(log);
      f.aggregate.details[0]!.scripts.push(
        script(
          'bd-write',
          'BD',
          'BR()',
          `
        var n=Number(Entries_POS.value);
        instance.createTableOperator('INSERT INTO ${log.id} VALUES ('+n+')').execute();
        instance.returnMap.put('runs'+n,Number(instance.returnMap.get('runs'+n)||0)+1);
        if(n===${refuse} && Entries_TEXT.value!=='corrected') Entries_TEXT.setError('refuse '+n);
      `,
        ),
      );
      const revision = f.apply(),
        initial = f.raw();
      const observe = () => {
        const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'), true);
        try {
          return db
            .prepare(
              'SELECT ID FROM ' + quote(physicalTable(db, f.document.id, log.id)) + ' ORDER BY ID',
            )
            .all();
        } finally {
          db.close();
        }
      };
      let state = sync ? undefined : await f.start();
      const snapshot = sync
        ? f.store.applicationAggregate(f.id, 'Aggregate', f.key, 'owner')
        : dialog(state!).snapshot;
      const draft: AggregateWrite = {
        key: snapshot.header.key,
        revision: snapshot.revision,
        definitionRevision: revision,
        offerRevision: snapshot.offerRevision,
        header: {},
        rows: snapshot.rows.map((row) => ({
          operation: 'delete',
          key: row.key,
          revision: row.revision,
          values: {},
        })),
      };
      const turn = async (action: 'check' | 'save', refusal?: string) => {
        if (sync) {
          const run = () =>
            action === 'check'
              ? f.store.writeApplicationAggregate(f.id, 'Aggregate', draft, 'owner', true)
              : f.store.writeApplicationAggregate(f.id, 'Aggregate', draft, 'owner');
          if (refusal) expect(run).toThrow(refusal);
          else
            expect(run()).toMatchObject(action === 'check' ? { checked: true } : { updated: true });
        } else {
          state = await f.reply(state!, { action, aggregate: draft });
          if (action === 'check') {
            expect(dialog(state!).message).toContain(refusal ?? 'まだ保存');
            draft.offerRevision = dialog(state!).snapshot.offerRevision;
          } else expect(state!.status, JSON.stringify(state)).toBe('completed');
        }
      };
      const afterCheck = (ids: number[]) => {
        const database = f.raw();
        expect(observe()).toEqual(ids.map((ID) => ({ ID })));
        expect(database.header).toEqual(initial.header);
        expect(database.rows).toEqual(initial.rows);
        expect(database.history.slice(0, initial.history.length)).toEqual(initial.history);
        expect(
          database.history
            .slice(initial.history.length)
            .map((row) => JSON.parse(String(row.after_json)).rows[0].ID)
            .map(Number),
        ).toEqual(ids);
        expect(database.versions.filter((row) => row.table_id !== log.id)).toEqual(
          initial.versions,
        );
        expect(database.versions.filter((row) => row.table_id === log.id)).toHaveLength(ids.length);
        return database;
      };
      await turn('check', refuse ? 'refuse ' + refuse : undefined);
      const prefix = afterCheck(refuse === 0 ? [1, 2] : refuse === 2 ? [1] : []);
      if (!sync) expect(state!.commits).toBe(refuse === 0 ? 2 : refuse === 2 ? 1 : 0);
      if (refuse) {
        draft.rows[refuse - 1]!.values.TEXT = 'corrected';
        await turn('check');
      }
      const admitted = afterCheck([1, 2]);
      if (!sync) expect(state!.commits).toBe(2);
      expect(admitted.history.slice(0, prefix.history.length)).toEqual(prefix.history);
      expect(
        admitted.versions.filter((row) => row.table_id === log.id).slice(0, refuse === 2 ? 1 : 0),
      ).toEqual(
        prefix.versions.filter((row) => row.table_id === log.id).slice(0, refuse === 2 ? 1 : 0),
      );
      await turn('save');
      expect(observe()).toEqual([{ ID: 1 }, { ID: 2 }]);
      expect(f.raw().rows).toHaveLength(initial.rows.length - 2);
      expect(f.raw().history.slice(0, admitted.history.length)).toEqual(admitted.history);
      if (!sync)
        expect(state!.result).toMatchObject({
          runs1: refuse === 1 ? 2 : 1,
          runs2: refuse === 2 ? 2 : 1,
        });
      await f.store.closeExecutions();
    });

for (const sync of [false, true])
  test(`RV-01 automatic BU exception rolls back only its pending removal sync=${sync}`, async () => {
    const f = setup(false, 2),
      log = newTable('RemovalAutoCheck', 'Removal auto CHECK');
    const { numbers } = numberingFixture('RemovalDry');
    f.document.tables.push(numbers);
    f.document.attributes.NumberingTable = numbers.id;
    f.document.functions.push(newFunction('RemovalControl', numbers, 'XF200'));
    log.fields = [{ ...newField('ID', 'ID'), type: 'INTEGER', size: 9, nullable: false }];
    log.keys = [{ type: 'PK', fields: ['ID'] }];
    log.attributes.UpdateCounter = '*NONE';
    f.document.tables.push(log);
    f.aggregate.details[0]!.scripts.push(
      script(
        'bd-write',
        'BD',
        'BR()',
        `
      var id=Number(Entries_POS.value);
      instance.createTableOperator('INSERT INTO ${log.id} VALUES ('+id+')').execute();
      instance.setVariant('pendingRemoval',id);
      instance.setVariant('handledAutomatic',false);
    `,
      ),
    );
    f.aggregate.scripts.push(
      script(
        'check-error',
        'BU',
        'BR()',
        `
      var id=instance.getVariant('pendingRemoval');
      if(id && !instance.getVariant('handledAutomatic')) {
        instance.setVariant('handledAutomatic',true);
        var controlSql="SELECT NRCURRENT,UPDCOUNTER FROM ${numbers.id} WHERE IDNUMBER='PLAIN'";
        var baseline=instance.createTableOperator(controlSql);
        if(!baseline.next()) throw Error('missing control row');
        var before=Number(baseline.getValueOf('UPDCOUNTER'));
        var first=session.getNextNumber('PLAIN');
        var control=instance.createTableOperator(controlSql);
        if(!control.next() || Number(control.getValueOf('NRCURRENT'))!==2)
          throw Error('raw SELECT missed provisional numbering');
        var seen=Number(control.getValueOf('NRCURRENT'));
        var counter=Number(control.getValueOf('UPDCOUNTER'));
        if(counter!==before+1) throw Error('raw SELECT missed provisional update counter');
        var second=session.getNextNumber('PLAIN');
        var named=instance.createTableOperator('Select','${numbers.id}');
        named.addKeyValue('IDNUMBER','PLAIN');
        if(!named.next() || Number(named.getValueOf('NRCURRENT'))!==3 || Number(named.getValueOf('UPDCOUNTER'))!==counter+1)
          throw Error('named SELECT missed provisional numbering');
        if(first!=='N001' || second!=='N002') throw Error('incorrect dry allocations');
        instance.createTableOperator('INSERT INTO ${log.id} VALUES ('+(seen*5+id)+')').execute();
        ${f.header.id}_TITLE.value='unsaved BU value';
        if(id===2 && !instance.getVariant('failed')) {
          instance.setVariant('failed',true);throw Error('second automatic CHECK failed');
        }
      }
    `,
      ),
    );
    const revision = f.apply();
    f.store.writeApplicationRecord(f.id, 'RemovalControl', 'create', {
      definitionRevision: revision,
      values: { IDNUMBER: 'PLAIN', NRCURRENT: '1', NRNUMDIGIT: '3', TXPREFIX: 'N', FGWITHCD: 'F' },
    });
    const counter = () =>
      f.store.applicationRecord(f.id, 'RemovalControl', { IDNUMBER: 'PLAIN' }).values[
        numbers.id + '.NRCURRENT'
      ];
    const baseline = f.raw();
    const controlValues = () => {
      const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'), true);
      try {
        return db
          .prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, numbers.id)))
          .get();
      } finally {
        db.close();
      }
    };
    const initialControl = controlValues();
    let state = sync ? undefined : await f.start();
    const snapshot = sync
      ? f.store.applicationAggregate(f.id, 'Aggregate', f.key, 'owner')
      : dialog(state!).snapshot;
    const draft: AggregateWrite = {
      key: snapshot.header.key,
      revision: snapshot.revision,
      definitionRevision: revision,
      offerRevision: snapshot.offerRevision,
      header: {},
      rows: snapshot.rows.map((row) => ({
        operation: 'delete',
        key: row.key,
        revision: row.revision,
        values: {},
      })),
    };
    const check = () => f.store.writeApplicationAggregate(f.id, 'Aggregate', draft, 'owner', true);
    if (sync) expect(check).toThrow('second automatic CHECK failed');
    else {
      state = await f.reply(state!, { action: 'check', aggregate: draft });
      expect(state.commits, JSON.stringify(state)).toBe(1);
      expect(JSON.stringify(state)).toContain('second automatic CHECK failed');
    }
    const after = f.raw();
    expect(after.rows).toEqual(baseline.rows);
    expect(after.header).toEqual(baseline.header);
    expect(
      after.history
        .slice(baseline.history.length)
        .map((row) => JSON.parse(String(row.after_json)).rows[0]!.ID),
    ).toEqual(['1', '11']);
    expect(after.versions.filter((row) => row.table_id === log.id)).toHaveLength(2);
    expect(counter()).toBe('1');
    expect(controlValues()).toEqual(initialControl);
    expect(after.versions.filter((row) => row.table_id === numbers.id)).toEqual(
      baseline.versions.filter((row) => row.table_id === numbers.id),
    );
    const physicalIds = () => {
      const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'), true);
      try {
        return db
          .prepare(
            'SELECT ID FROM ' + quote(physicalTable(db, f.document.id, log.id)) + ' ORDER BY ID',
          )
          .all();
      } finally {
        db.close();
      }
    };
    expect(physicalIds()).toEqual([{ ID: 1 }, { ID: 11 }]);
    // In either owner, row 1's unique insert must not replay on retry.
    if (sync) expect(check()).toEqual({ checked: true });
    else {
      expect(dialog(state!).message).toContain('second automatic CHECK failed');
      state = await f.reply(state!, { action: 'check', aggregate: draft });
      expect(dialog(state).message).toContain('まだ保存');
      expect(state.commits).toBe(2);
      await f.reply(state, { cancel: true });
    }
    expect(physicalIds()).toEqual([{ ID: 1 }, { ID: 2 }, { ID: 11 }, { ID: 12 }]);
    expect(counter()).toBe('1');
    expect(controlValues()).toEqual(initialControl);
    expect(f.raw().versions.filter((row) => row.table_id === numbers.id)).toEqual(
      baseline.versions.filter((row) => row.table_id === numbers.id),
    );
    expect(f.raw().history).toHaveLength(baseline.history.length + 4);
    expect(f.raw().header).toEqual(baseline.header);
    expect(f.raw().history.slice(0, after.history.length)).toEqual(after.history);
    const finalVersions = f.raw().versions.filter((row) => row.table_id === log.id);
    expect(finalVersions).toHaveLength(4);
    expect(finalVersions).toEqual(
      expect.arrayContaining(after.versions.filter((row) => row.table_id === log.id)),
    );
    await f.store.closeExecutions();
  });

test.each(['retained', 'sync', 'nested'] as const)(
  'RV-01 restore conflict is terminal after a normal BU return (%s)',
  async (owner) => {
    const f = setup(false, 2);
    const { numbers } = numberingFixture('RestoreControl');
    const log = newTable('RestoreEffects', 'Restore effects');
    log.fields = [{ ...newField('ID', 'ID'), type: 'INTEGER', size: 9, nullable: false }];
    log.keys = [{ type: 'PK', fields: ['ID'] }];
    log.attributes.UpdateCounter = '*NONE';
    f.document.tables.push(numbers, log);
    f.document.attributes.NumberingTable = numbers.id;
    f.document.functions.push(newFunction('RestoreNumbers', numbers, 'XF200'));
    const insert = (id: number | string) =>
      `instance.createTableOperator('INSERT INTO ${log.id} VALUES ('+(${id})+')').execute()`;
    const diagnostic = '確認中に仮採番の制御行が変更されました。';
    f.aggregate.details[0]!.scripts.push(
      script(
        'capture-row',
        'BD',
        'BR()',
        `
      var id=Number(Entries_POS.value); ${insert('id')}; instance.setVariant('pending',id);
    `,
      ),
    );
    f.aggregate.scripts.push(
      script(
        'restore-conflict',
        'BU',
        'BR()',
        `
      var pending=instance.getVariant('pending');
      if(pending) {
        instance.setVariant('pending',0);
        if(session.getNextNumber('PLAIN')!=='N001') throw Error('expected first provisional number');
        if(pending===2) {
          var changed=instance.createTableOperator("UPDATE ${numbers.id} SET NRCURRENT=29 WHERE NRCURRENT=2").execute();
          if(changed!==1) throw Error('expected visible provisional counter update');
        }
        ${insert('10+pending')};
        if(pending===2) {
          var cell=${f.header.id}_TITLE, original=cell.toJSON, recoveryWarning=cell.warning;
          var readingRecovery=false, consumed=false;
          cell.toJSON=function(key) {
            readingRecovery=arguments.length===0;
            try { return Reflect.apply(original,this,arguments); }
            finally { readingRecovery=false; }
          };
          Object.defineProperty(cell,'warning',{
            get:function(){
              if(readingRecovery && !consumed) { consumed=true; throw Error('one-shot recovery getter'); }
              return recoveryWarning;
            },
            set:function(value){ recoveryWarning=value; }
          });
        }
      }
    `,
      ),
    );
    if (owner === 'nested') {
      const parent = newFunction('RestoreParent', f.header, 'XF000');
      parent.scripts = [
        script(
          'catch-commit',
          'execute',
          '',
          `
        ${insert(99)};
        try {instance.callFunction('Aggregate',instance.parmMap);} catch(e) {}
        try {instance.commit();} catch(e) {}
      `,
        ),
      ];
      f.document.functions.push(parent);
    }
    const revision = f.apply();
    f.store.writeApplicationRecord(f.id, 'RestoreNumbers', 'create', {
      definitionRevision: revision,
      values: { IDNUMBER: 'PLAIN', NRCURRENT: '1', NRNUMDIGIT: '3', TXPREFIX: 'N', FGWITHCD: 'F' },
    });
    const capture = () => {
      const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'), true);
      const journal = new DatabaseSync(numberingJournalPath(db), { readOnly: true });
      try {
        const rows = (table: string) =>
          db
            .prepare(
              'SELECT * FROM ' + quote(physicalTable(db, f.document.id, table)) + ' ORDER BY rowid',
            )
            .all();
        return {
          counters: rows(numbers.id),
          effects: rows(log.id),
          events: journal.prepare('SELECT * FROM events ORDER BY sequence').all(),
        };
      } finally {
        journal.close();
        db.close();
      }
    };
    const before = f.raw(),
      counters = capture();
    try {
      if (owner === 'sync') {
        const snapshot = f.store.applicationAggregate(f.id, 'Aggregate', f.key, 'owner');
        const aggregate: AggregateWrite = {
          key: snapshot.header.key,
          revision: snapshot.revision,
          definitionRevision: revision,
          offerRevision: snapshot.offerRevision,
          header: {},
          rows: snapshot.rows.map((row) => ({
            key: row.key,
            revision: row.revision,
            operation: 'delete',
            values: {},
          })),
        };
        const error = (() => {
          try {
            f.store.writeApplicationAggregate(f.id, 'Aggregate', aggregate, 'owner', true);
          } catch (err) {
            return err;
          }
          return undefined;
        })();
        expect(isTerminalHostError(error)).toBe(true);
        expect(error).toMatchObject({ status: 409, message: expect.stringContaining(diagnostic) });
      } else {
        const state = await f.start(f.key, {}, owner === 'nested' ? 'RestoreParent' : 'Aggregate');
        const draft = input(state);
        if (owner === 'retained') draft.rows[0]!.operation = 'delete';
        draft.rows[1]!.operation = 'delete';
        const result = await f.reply(state, { action: 'check', aggregate: draft });
        expect(result).toMatchObject({
          status: 'failed',
          error: expect.stringContaining(diagnostic),
          commits: owner === 'nested' ? 0 : 1,
        });
        expect(result.pending).toBeUndefined();
        expect(result.error).not.toContain('one-shot recovery getter');
      }
      const after = f.raw();
      expect(after.rows).toEqual(before.rows);
      expect(after.header).toEqual(before.header);
      expect(after.versions.filter((row) => row.table_id !== log.id)).toEqual(before.versions);
      expect(
        after.versions.filter((row) => row.table_id === log.id).map((row) => row.record_key),
      ).toEqual(owner === 'nested' ? [] : ['["1"]', '["11"]']);
      expect(after.history.slice(0, before.history.length)).toEqual(before.history);
      expect(
        after.history
          .slice(before.history.length)
          .map((row) => JSON.parse(String(row.after_json)).rows[0].ID),
      ).toEqual(owner === 'nested' ? [] : ['1', '11']);
      expect(capture()).toEqual({
        ...counters,
        effects: owner === 'nested' ? [] : [{ ID: 1 }, { ID: 11 }],
      });
    } finally {
      await f.store.closeExecutions();
    }
  },
);

for (const kind of ['root', 'retained', 'ordinary', 'SELECT', 'UPDATE', 'DELETE'] as const)
  test(`RV-02/RV-03 JSON and typed SQL preserve the commit boundary (${kind})`, async () => {
    const f = setup(false, 1),
      routine = newFunction('JsonRoot', f.header, 'XF000');
    const log = newTable('JsonEffects', 'JSON effects');
    log.fields = [{ ...newField('ID', 'ID'), type: 'INTEGER', size: 9, nullable: false }];
    log.keys = [{ type: 'PK', fields: ['ID'] }];
    log.attributes.UpdateCounter = '*NONE';
    f.document.tables.push(log);
    const predicate = `(SELECT 'a ' FROM ${f.header.id} UNION ALL SELECT NULL FROM ${f.header.id})='a'`;
    const query = {
      SELECT: `SELECT TITLE FROM ${f.header.id} WHERE ${predicate}`,
      UPDATE: `UPDATE ${f.header.id} SET TITLE='must not write' WHERE ${predicate}`,
      DELETE: `DELETE FROM ${f.header.id} WHERE ${predicate}`,
    };
    const sql =
      kind === 'SELECT' || kind === 'UPDATE' || kind === 'DELETE' ? query[kind] : undefined;
    const body = `
      instance.createTableOperator('INSERT INTO ${log.id} VALUES (1)').execute();
      try {
        ${
          sql
            ? `instance.returnMap.put('SQL_COUNT',instance.createTableOperator(${JSON.stringify(sql)}).execute());`
            : kind === 'ordinary'
              ? 'JSON.stringify({n:1n},["n"]);'
              : `var actual=JSON.stringify({n:${kind === 'root' ? 'instance.parmMap.get("EXACT")' : '{toJSON:function(){return instance.parmMap.get("EXACT");}}'}},["n"]);
                 if(actual!=='{"n":9007199254740993}') throw Error('expected exact Long, got '+actual);`
        }
      } catch(e) { ${
        sql
          ? ''
          : kind === 'ordinary'
            ? `if(!(e instanceof TypeError)) throw e;
        instance.createTableOperator('INSERT INTO ${log.id} VALUES (2)').execute();`
            : 'throw e;'
      } }
      ${kind === 'retained' ? '' : 'try {instance.commit();} catch(e) {}'}
    `;
    if (kind === 'retained')
      f.aggregate.details[0]!.scripts.push(script('json', 'BD', 'BR()', body));
    else {
      routine.scripts = [script('json', 'execute', '', body)];
      f.document.functions.push(routine);
    }
    f.apply();
    const baseline = f.raw();
    let state = await f.start(
      f.key,
      { EXACT: { $xteaLong: '9007199254740993' } },
      kind === 'retained' ? 'Aggregate' : 'JsonRoot',
    );
    if (kind === 'retained') {
      const draft = input(state);
      draft.rows[0]!.operation = 'delete';
      state = await f.reply(state, { action: 'check', aggregate: draft });
    }
    if (!sql || kind === 'SELECT') {
      if (kind === 'retained') {
        expect(dialog(state).message).toContain('まだ保存');
        await f.reply(state, { cancel: true });
      } else expect(state.status, state.error).toBe('completed');
      const after = f.raw();
      if (kind === 'SELECT') {
        expect(state).toMatchObject({
          commits: 1,
          result: { SQL_COUNT: -1 },
          logs: [expect.stringContaining('scalar-cardinality')],
        });
        expect(after.header).toEqual(baseline.header);
        expect(after.rows).toEqual(baseline.rows);
      }
      expect(after.versions.filter((row) => row.table_id === log.id)).toHaveLength(
        kind === 'ordinary' ? 2 : 1,
      );
      expect(
        after.history
          .slice(baseline.history.length)
          .map((row) => JSON.parse(String(row.after_json)).rows[0]!.ID),
      ).toEqual(kind === 'ordinary' ? ['1', '2'] : ['1']);
    } else {
      expect(state).toMatchObject({
        status: 'failed',
        commits: 0,
        error: expect.stringContaining('単一表'),
      });
      expect(f.raw()).toEqual(baseline);
    }
    await f.store.closeExecutions();
  });
