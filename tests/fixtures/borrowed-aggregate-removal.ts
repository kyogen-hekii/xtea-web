import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  aggregateButtons,
  newField,
  newFunction,
  newTable,
  type AggregateWrite,
  type ExecutionState,
  type ModelScript,
  type RetainedAggregateCheckRequest,
  type RetainedAggregateRemovalRequest,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { ProjectStore, StorageError } from '@xtea/storage';
import {
  BorrowedXf000Execution,
  type BorrowedXf000Outcome,
} from '../../packages/storage/src/application-execution';
import {
  AggregateFrame,
  loadBorrowedAggregateAsync,
} from '../../packages/storage/src/application-runtime';
import { OwnerClose } from '../../packages/storage/src/application-owner-close';
import { bindSession, newRuntimeSession } from '../../packages/storage/src/application-session';
import {
  physicalTable,
  quoteIdentifier as quote,
} from '../../packages/storage/src/application-store';
import {
  classifyTableOperatorConstruction,
  executeTableOperator,
} from '../../packages/storage/src/application-table-operator';
import { ApplicationTransactionCoordinator } from '../../packages/storage/src/application-transaction-coordinator';
import { openDatabase } from '../../packages/storage/src/sqlite';
import { headerDetailFixture } from './header-detail';
import { testApplicationWorkspacePort } from './application-workspace-test-port';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((reply) => {
    resolve = reply;
  });
  return { promise, resolve };
}
const script = (event: string, phase: string, text: string): ModelScript => ({
  id: event + phase,
  name: '',
  event,
  phase,
  text,
  attributes: {},
});
export type RemovalScenario =
  | 'summary-no'
  | 'summary-yes'
  | 'reference-no'
  | 'reference-yes'
  | 'check-throw'
  | 'current-count'
  | 'current-count-fault'
  | 'new-count'
  | 'healthy'
  | 'detail-sets-header'
  | 'header-sets-detail'
  | 'closing-removed-key'
  | 'own-detail-sql'
  | 'external-detail-sql'
  | 'read-only'
  | 'batch'
  | 'batch-fatal'
  | 'batch-reuse'
  | 'batch-external'
  | 'batch-correct';

/** Actual rules/workspace on an isolated DB. Only status requests are injected
 * for test DML; there is no new production VM or HTTP command. */
export function borrowedRemovalFixture(scenario: RemovalScenario, imported = false) {
  let definition = headerDetailFixture('U3');
  const authored = definition.documents[0]!;
  const [header, detail] = authored.tables;
  const fn = authored.functions.find(({ type }) => type === 'XF310')!;
  fn.buttons.push({ action: 'REMOVE_ROW', caption: '選択した行を削除', position: 4, number: '4' });
  const marker = newTable('U3_MARK', 'Shared writes');
  marker.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 6, nullable: false },
    newField('TEXT', 'Text'),
  ];
  marker.keys = [{ type: 'PK', fields: ['ID'] }];
  const root = newFunction('U3_ROOT', header!, 'XF000');
  root.name = 'U3 private host';
  const reference = scenario.startsWith('reference');
  const count = scenario.includes('count');
  const closing =
    reference ||
    [
      'summary-no',
      'summary-yes',
      'check-throw',
      'current-count-fault',
      'closing-removed-key',
    ].includes(scenario);
  const batch = scenario.startsWith('batch');
  const readonly = scenario === 'read-only';
  const external = scenario === 'external-detail-sql';
  const externalSecond = scenario === 'batch-external';
  const correctable = scenario === 'batch-correct';
  if (correctable) {
    detail!.fields.push({ ...newField('PAYLOAD', 'Attachment'), type: 'BLOB' });
    fn.details[0]!.columns.push({
      source: 'U3_TASK.PAYLOAD',
      caption: 'Attachment',
      options: '',
      visible: true,
    });
  }
  if (readonly) detail!.attributes.NoUpdate = 'T';
  root.scripts = [
    script(
      'execute',
      '',
      `
    instance.createTableOperator("UPDATE U3_MARK SET TEXT='checkpoint' WHERE ID=1").execute(); instance.commit();
    ${
      external
        ? ''
        : `instance.createTableOperator("UPDATE U3_MARK SET TEXT='caller A' WHERE ID=2").execute();
    instance.createTableOperator("DELETE FROM U3_MARK WHERE ID=4").execute();`
    }
    ${reference ? `instance.createTableOperator("UPDATE U3_TASK SET LABEL='pending detail' WHERE YEAR=2026 AND OWNER='A' AND SEQ=2").execute();` : ''}
    var returned=session.executeFunction('${fn.id}', instance.getParmMap());
    instance.getReturnMap().put('CHILD',returned.get('RETURN_CODE'));
    instance.getReturnMap().put('BD',returned.get('BD'));
    instance.getReturnMap().put('CHECK',returned.get('CHECK'));
    ${scenario.endsWith('-no') ? 'instance.commit();' : ''}
  `,
    ),
  ];
  authored.tables.push(marker);
  authored.functions.push(root);
  authored.menus = [{ id: 'MAIN', name: 'Main', functions: [root.id] }];
  detail!.scripts = [
    script(
      'BD',
      'BR()',
      `
      instance.setVariant('removing',true); instance.setStatusMessage('detail BD');
      ${count ? "U3_TASK_LABEL.setError('count from BD');" : ''}
      ${scenario === 'detail-sets-header' ? "U3_PROJECT_TITLE.setError('cross from detail');" : ''}
      ${scenario === 'closing-removed-key' ? 'U3_TASK_SEQ.value=77;' : ''}
      ${reference ? "throw Error('detail BD reference fault');" : ''}
    `,
    ),
    script(
      'BD',
      'AR()',
      `instance.setStatusMessage('detail BD AR');
      ${count ? 'U3_TASK_LABEL.setError(false);' : ''}`,
    ),
    script(
      'BU',
      'BR()',
      `if(instance.getVariant('removing'))
      instance.setStatusMessage('CHECK detail '+U3_TASK_SEQ.value+':'+U3_TASK_LABEL.oldValue);`,
    ),
    ...(correctable
      ? [
          script(
            'BU',
            'AS()',
            `if(instance.getVariant('removing') && U3_TASK_SEQ.value==2) U3_TASK_PAYLOAD.setEnabled(false);`,
          ),
        ]
      : []),
    script('AD', '', "throw Error('REMOVE_ROW generated DELETE');"),
  ];
  header!.scripts = [
    script(
      'BD',
      'AS()',
      `
      instance.setStatusMessage('header BD AS'); instance.getReturnMap().put('BD','once');
      U3_PROJECT_TITLE.value='changed in BD AS';
      ${scenario === 'detail-sets-header' ? 'U3_PROJECT_TITLE.setError(false);' : ''}
      ${scenario === 'header-sets-detail' ? "U3_TASK_LABEL.setError('cross from header');" : ''}
      ${closing && !reference ? "throw Error('header BD summary fault');" : ''}
      ${scenario === 'batch-fatal' ? "if(instance.getVariant('seenBD')) throw Error('later BD summary fault'); instance.setVariant('seenBD',true);" : ''}
    `,
    ),
    script(
      'BU',
      'BR()',
      `if(instance.getVariant('removing')) {
      instance.setStatusMessage('CHECK header'); instance.getReturnMap().put('CHECK','entered');
      if(U3_PROJECT_TITLE.value!=='changed in BD AS') throw Error('stale header at automatic CHECK');
    }`,
    ),
    script(
      'BU',
      'AS()',
      `if(instance.getVariant('removing')) {
      instance.setStatusMessage('CHECK AS'); instance.getReturnMap().put('CHECK','summary');
      ${scenario === 'check-throw' ? "throw Error('later CHECK summary fault');" : ''}
    }`,
    ),
  ];
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: 'Borrowed removal',
      files: [
        {
          name: 'remove.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(authored)).toString('base64'),
        },
      ],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map(({ document, tree }) => [document.id, tree])),
    );
  }
  const document = definition.documents[0]!;
  const path = mkdtempSync(join(tmpdir(), 'xtea-retained-removal-'));
  const store = new ProjectStore(path);
  const id = store.create({ name: 'Retained removal' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  const key = { TENANT: '2026', CODE: 'A' };
  store.writeApplicationRecord(id, 'U3_PROJECT_EDIT', 'create', {
    definitionRevision: 1,
    values: { ...key, TITLE: 'before' },
  });
  for (const seq of readonly ? [] : ['1', '2'])
    store.writeApplicationRecord(id, 'U3_TASK_EDIT', 'create', {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: seq, LABEL: 'row ' + seq },
    });
  const filename = join(path, id, 'data.sqlite3');
  const db = openDatabase(filename);
  const observer = new DatabaseSync(filename, { readOnly: true });
  const table = (id: string) => quote(physicalTable(db, document.id, id));
  if (readonly) {
    // Copy the physical (including CHAR-padded) link values from the header.
    db.exec(`INSERT INTO ${table(detail!.id)} (YEAR,OWNER,SEQ,LABEL)
      SELECT TENANT,CODE,1,'row 1' FROM ${table(header!.id)}`);
    db.prepare('INSERT INTO xtea_app_versions VALUES (?,?,?,?)').run(
      document.id,
      detail!.id,
      '["2026","A","1"]',
      'seed-token',
    );
  }
  for (const id of batch ? [1, 2, 3, 4, 5] : [1, 2, 3, 4])
    db.prepare(`INSERT INTO ${table(marker.id)} (ID,TEXT) VALUES (?,'before')`).run(id);
  const read = (view: DatabaseSync) => ({
    marks: view.prepare(`SELECT * FROM ${table(marker.id)} ORDER BY ID`).all(),
    headers: view.prepare(`SELECT * FROM ${table(header!.id)} ORDER BY 1,2`).all(),
    rows: view.prepare(`SELECT * FROM ${table(detail!.id)} ORDER BY SEQ`).all(),
    audit: view
      .prepare('SELECT operation, before_json, after_json FROM xtea_app_history ORDER BY rowid')
      .all(),
    versions: view
      .prepare(
        'SELECT table_id,record_key,token FROM xtea_app_versions ORDER BY table_id,record_key',
      )
      .all(),
  });
  const initial = read(observer);
  const session = newRuntimeSession(db, document, 1);
  bindSession(db, session, document);
  const identity = {
    sessionId: session.id,
    projectId: id,
    definitionId: document.id,
    definitionRevision: 1,
  };
  const workspace = testApplicationWorkspacePort(db, identity);
  // These peer-write probes use a single-pager test port, unlike the real
  // workspace. When the fixture replaces its clean pager while parked,
  // recreate the cancellation savepoints that still belong to that turn.
  const pagerScopes: string[] = [];
  if (external || externalSecond) {
    Object.assign(db, {
      scope(operation: 'savepoint' | 'release' | 'rollback-to', name: string) {
        if (operation !== 'savepoint' && pagerScopes.at(-1) !== name)
          throw new Error('Fixture scope order changed');
        db.exec(
          (operation === 'rollback-to' ? 'ROLLBACK TO' : operation.toUpperCase()) +
            ' ' +
            quote(name),
        );
        if (operation === 'savepoint') pagerScopes.push(name);
        if (operation === 'release') pagerScopes.pop();
      },
    });
  }
  const rewinds: { before: ReturnType<typeof read>; after: ReturnType<typeof read> }[] = [];
  const tx = new ApplicationTransactionCoordinator(
    {
      ...workspace.port,
      rewind: (use) => {
        const before = read(db);
        const result = workspace.port.rewind(use);
        if (result.kind === 'borrowed') pagerScopes.length = 0;
        rewinds.push({ before, after: read(db) });
        return result;
      },
      rebase: (request) => {
        const result = workspace.port.rebase(request);
        if (result.kind === 'borrowed') pagerScopes.length = 0;
        return result;
      },
    },
    identity,
  );
  const ready = deferred<ExecutionState>();
  const action = deferred<
    RetainedAggregateRemovalRequest | RetainedAggregateCheckRequest | undefined
  >();
  const launchId = randomUUID(),
    step = { stepId: randomUUID() };
  const phases: string[] = [];
  const editor = deferred<ExecutionState>();
  const followUp = deferred<RetainedAggregateCheckRequest | undefined>();
  const newRowId = randomUUID();
  let retryStep: string | undefined;
  let saveError: string | undefined;
  const access = { allowApproval: true, inputReads: 0 };
  let prefix!: ReturnType<typeof read>;
  let beforeSummary!: ReturnType<typeof read>;
  let beforeReturn!: ReturnType<typeof read>;
  let rowResult: { queued: number; rows?: AggregateWrite['rows']; diagnostic?: string } | undefined;
  let epoch: ReturnType<typeof tx.activeEpoch>;
  let owner: Parameters<typeof tx.wait>[0];
  let started = false;
  let continuation: Promise<BorrowedXf000Outcome> | undefined;
  const run = new BorrowedXf000Execution(
    {
      document,
      coordinator: tx,
      classifyOperator: classifyTableOperatorConstruction,
      authorize: (phase) => {
        if (phase === 'approval' && !access.allowApproval)
          throw new StorageError('foreign approval', 401);
      },
      childAdapters: {
        XF310: async (fn, active, _parameters, _transfer, register) => {
          owner = active.owner;
          let closing = false;
          const { rules, retainAggregate } = register(
            new OwnerClose(
              'XF310',
              () => {
                closing = true;
              },
              { coordinator: tx, owner },
            ),
          );
          prefix = read(observer);
          let summary = 0;
          await rules.enableAsync(async ({ action, args }) => {
            if (action !== 'status') throw Error('Unexpected borrowed rule control: ' + action);
            const phase = String(args[0]);
            phases.push(phase);
            if (phase === 'header BD AS') {
              beforeSummary = read(db);
              summary++;
            }
            const statements =
              phase === 'header BD AS' && !external && !(externalSecond && summary > 1)
                ? [
                    batch && summary > 1
                      ? "UPDATE U3_MARK SET TEXT='later B' WHERE ID=5"
                      : "UPDATE U3_MARK SET TEXT='summary B' WHERE ID=3",
                    ...(['summary-yes', 'own-detail-sql'].includes(scenario)
                      ? [
                          "UPDATE U3_TASK SET LABEL='summary SQL' WHERE YEAR=2026 AND OWNER='A' AND SEQ=2",
                        ]
                      : []),
                  ]
                : phase === 'CHECK AS' && scenario === 'check-throw'
                  ? ["INSERT INTO U3_MARK(ID,TEXT) VALUES(5,'check C')"]
                  : phase === 'CHECK AS' && scenario === 'own-detail-sql'
                    ? [
                        "UPDATE U3_TASK SET LABEL='check SQL' WHERE YEAR=2026 AND OWNER='A' AND SEQ=2",
                      ]
                    : [];
            for (const sql of statements)
              if (
                tx.manual(owner, (view) =>
                  executeTableOperator(
                    view,
                    document,
                    {
                      operation: sql.startsWith('UPDATE') ? 'update' : 'insert',
                      table: '',
                      sqlConstructor: true,
                      sqlText: sql,
                      keys: [],
                      fields: '',
                      order: '',
                      distinct: false,
                    },
                    fn.id,
                  ),
                ) !== 1
              )
                throw Error('fixture write did not affect one row');
            return null;
          });
          rules.mergeReturnMap({ RETURN_CODE: '21' });
          const load = await loadBorrowedAggregateAsync(db, rules, fn.id, key, {
            isClosing: () => closing,
            onFault: (error) => {
              throw error;
            },
          });
          if (load.kind !== 'loaded') throw Error('Expected loaded fixture');
          const frame = new AggregateFrame(db, fn.id, key, { rules, snapshot: load.snapshot });
          const act = retainAggregate(frame, () => closing);
          if (correctable)
            await frame.previewRowAsync(newRowId, 1, { SEQ: '3', LABEL: 'new draft' });
          const snapshot = frame.restore();
          if (readonly && snapshot.rows.length !== 1) throw Error('Expected one read-only detail');
          const wait = tx.wait(owner, step);
          if (wait.kind !== 'waiting') throw Error('fixture initial wait failed');
          epoch = wait.retained.epoch;
          const initialEditor: ExecutionState = {
            id: launchId,
            functionId: root.id,
            status: 'waiting',
            commits: 1,
            logs: [],
            pending: {
              stepId: step.stepId,
              dialog: {
                kind: 'aggregate',
                functionId: fn.id,
                title: fn.name,
                message: '',
                options: [],
                fields: [],
                snapshot,
                previews: snapshot.previews ?? {},
                choices: { header: {}, details: {} },
                buttons: aggregateButtons(document, fn),
                removalApproval: true,
              },
            },
          };
          ready.resolve(initialEditor);
          const input = await action.promise;
          if (input) {
            const readInput = () => {
              access.inputReads++;
              return input;
            };
            let result = await act(
              input.action === 'check'
                ? { kind: 'check', input: readInput }
                : {
                    kind: 'remove',
                    source: input.source,
                    input: () => {
                      readInput();
                      return { aggregate: input.aggregate, rowIndex: input.rowIndex };
                    },
                  },
            );
            if (scenario === 'batch-reuse' && result.kind === 'removal') {
              const reused = result.input;
              result = await act({ kind: 'check', input: () => ({ aggregate: reused }) });
            }
            rowResult = {
              queued: frame.removedRows.size,
              ...(result.kind === 'removal'
                ? { rows: result.input.rows, diagnostic: result.error?.message }
                : {}),
            };
            beforeReturn = read(db);
            if (result.kind === 'closed') return result.result;
            if (readonly) {
              if (result.kind !== 'refused')
                throw Error('Expected readonly refusal: ' + result.kind);
              rowResult.diagnostic = result.error.message;
              const saved = await act({
                kind: 'save',
                input: () => ({
                  ...input.aggregate,
                  rows: input.aggregate.rows.map((row) => ({ ...row, operation: 'delete' })),
                }),
              });
              if (saved.kind !== 'refused')
                throw Error(
                  'Expected readonly save refusal: ' +
                    JSON.stringify(saved.kind === 'closed' ? saved.result.returnMap : saved.kind),
                );
              saveError = saved.error.message;
            } else if (result.kind === 'refused' && (external || batch)) {
              rowResult.diagnostic = result.error.message;
            } else if (result.kind !== 'removal')
              throw Error('Unexpected removal result: ' + result.kind);
            if ((scenario === 'healthy' || correctable) && result.kind === 'removal') {
              const dialog = initialEditor.pending!.dialog;
              if (dialog.kind !== 'aggregate') throw Error('Missing aggregate editor');
              retryStep = randomUUID();
              editor.resolve({
                ...initialEditor,
                pending: {
                  stepId: retryStep,
                  dialog: {
                    ...dialog,
                    snapshot: result.offer,
                    previews: result.offer.previews ?? {},
                    input: result.input,
                    message: result.error?.message ?? '',
                  },
                },
              });
              const retry = await followUp.promise;
              if (retry) {
                const retried = await act({ kind: 'check', input: () => retry });
                if (retried.kind === 'closed') return retried.result;
                if (retried.kind !== 'removal' || retried.error)
                  throw retried.kind === 'refused'
                    ? retried.error
                    : Error('Retry did not complete CHECK: ' + retried.kind);
                rowResult = { queued: frame.removedRows.size, rows: retried.input.rows };
                beforeReturn = read(db);
              }
            }
          }
          const exit = await act({ kind: 'exit' });
          if (exit.kind !== 'closed') throw Error('fixture could not exit');
          return exit.result;
        },
      },
    },
    root.id,
    key,
  );
  const start = () => {
    started = true;
    continuation = run.start();
    return Promise.race([
      ready.promise,
      continuation.then((result) => {
        throw result.kind === 'failed' ? result.error : Error('Missing initial dialog');
      }),
    ]);
  };
  const remove = (input?: RetainedAggregateRemovalRequest | RetainedAggregateCheckRequest) => {
    if (input && input.stepId !== step.stepId) throw new StorageError('stale editor', 409);
    if (!epoch || tx.resume(owner, { ...step, epoch }).kind !== 'resumed')
      throw new StorageError('not active', 409);
    epoch = undefined;
    action.resolve(input);
    return continuation!;
  };
  return {
    definition,
    document,
    root,
    id,
    key,
    initial,
    read: () => read(observer),
    live: () => read(db),
    prefix: () => prefix,
    beforeSummary: () => beforeSummary,
    beforeReturn: () => beforeReturn,
    rowResult: () => rowResult,
    phases,
    access,
    rewinds,
    workspace,
    run,
    start,
    remove,
    launchId,
    saveError: () => saveError,
    editor: editor.promise,
    newRowId,
    retry(input: RetainedAggregateCheckRequest) {
      if (retryStep !== input.stepId) throw new StorageError('stale editor', 409);
      retryStep = undefined;
      followUp.resolve(input);
    },
    externalChange() {
      if ((!external && !externalSecond) || !workspace.borrowers().parked.length)
        throw Error('Expected external conflict wait');
      // This parked epoch has no pending SQL. Release the fixture's
      // single-pager writer lock so a real second connection can commit.
      db.exec('ROLLBACK');
      try {
        const writer = new DatabaseSync(filename);
        try {
          writer.exec(`BEGIN; UPDATE ${table(detail!.id)} SET LABEL='external SQL' WHERE SEQ=2;
            UPDATE xtea_app_versions SET token='external-token' WHERE table_id='U3_TASK' AND record_key='["2026","A","2"]'; COMMIT`);
        } finally {
          writer.close();
        }
      } finally {
        db.exec('BEGIN IMMEDIATE');
        for (const name of pagerScopes) db.exec('SAVEPOINT ' + quote(name));
      }
    },
    async dispose() {
      followUp.resolve(undefined);
      try {
        if (started && epoch) remove();
        if (continuation) {
          let outcome = await continuation;
          while (outcome.kind === 'removal-approval') {
            const {
              stepId,
              dialog: { approvalId, revision },
            } = outcome.pending;
            access.allowApproval = true;
            try {
              outcome = await run.replyRemovalApproval({
                stepId,
                approvalId,
                revision,
                approve: false,
              });
            } catch (e) {
              if (!(e instanceof StorageError && e.status === 409)) throw e;
              break;
            }
          }
        }
        await store.closeExecutions();
      } finally {
        observer.close();
        db.close();
        rmSync(path, { recursive: true, force: true });
      }
    },
  };
}

export function borrowedRemovalState(
  runId: string,
  functionId: string,
  outcome: BorrowedXf000Outcome,
): ExecutionState {
  const base = {
    id: runId,
    functionId,
    commits: outcome.receipts.length,
    logs: [...outcome.logs, ...outcome.diagnostics],
  };
  if (outcome.kind === 'removal-approval')
    return { ...base, status: 'waiting', pending: outcome.pending };
  if (outcome.kind === 'returned')
    return { ...base, status: 'completed', result: outcome.result.returnMap };
  if (outcome.kind === 'failed') return { ...base, status: 'failed', error: outcome.error.message };
  throw Error('Unexpected removal outcome: ' + outcome.kind);
}
