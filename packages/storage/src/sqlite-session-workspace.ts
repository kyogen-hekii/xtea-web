import { randomUUID } from 'node:crypto';
import { DatabaseSync, constants } from 'node:sqlite';
import { sqlitePath } from './sqlite-path';
import {
  automaticNumbers,
  automaticNumberTargets,
  getNextNumber as reserveSessionNumber,
  numberingTarget,
  setNextNumber as setSessionNumber,
} from './application-numbering';
import { bindTransactionGuard } from './connection-authorization';
import {
  mirrorWorkspaceReservation,
  recoverNumbering,
  preflightWorkspaceReservation,
  preflightWorkspaceSystemVariant,
  workspaceReservationCheckpoint,
} from './numbering-journal';
import { StorageError } from './errors';
import {
  assertExternalPublicationSettled,
  recoverExternalPublication,
} from './external-publication';
import { externalDialect, externalTarget } from './external-database';
import { ExternalOperatorEpoch } from './external-operator';
import { assertMainWrite, physicalTable } from './application-store';
import { setSystemVariant } from './application-system-variants';
import { registerQueryFunctions } from './application-sql';
import { readSqlContext } from './sql-compatibility-context';
import { bindCredentialSqlPolicy } from './connection-sql-policy';
import { batchConfiguration, type ModelDocument } from '@xtea/model';
import {
  WorkspaceImage,
  DependencyConflict,
  IndependentNativeException,
  applicationFor,
  isWorkspaceWrite,
  receiptsTable,
  runOperator,
  type SqliteWorkspaceView,
  type WorkspaceOperator,
  type WorkspaceOperatorResult,
} from './sqlite-workspace-image';
import type {
  SessionWorkspacePort,
  WorkspaceAdmission,
  WorkspaceCommitOutcome,
  WorkspaceCommitReceipt,
  WorkspaceCommitRequest,
  WorkspaceDiscard,
  WorkspaceEpoch,
  WorkspaceIndependentOrigin,
  WorkspaceIndependentOutcome,
  WorkspaceIndependentRequest,
  WorkspaceIndependentReceipt,
  WorkspaceOwner,
  WorkspaceRefusal,
  WorkspaceResume,
  WorkspaceSession,
  WorkspaceStep,
  WorkspaceUse,
  WorkspaceUseRight,
  WorkspaceWait,
  WorkspaceWaitRight,
} from './application-workspace-port';

type Turn = { owners: string[]; use: WorkspaceUse; receipt?: WorkspaceCommitReceipt };
type State = {
  identity: WorkspaceSession;
  runtime: boolean;
  bindView?: (view: SqliteWorkspaceView) => void;
  epoch: WorkspaceEpoch;
  epochId: string;
  image?: WorkspaceImage;
  active?: Turn;
  ending: boolean;
  endCommitted: boolean;
  results: Map<string, WorkspaceOperatorResult>;
  statementNamespace: string;
  issued: number;
  consumed: number;
  legacyIds: Set<string>;
};
type Waiting = { state: State; epoch: WorkspaceEpoch; owners: string[]; step: WorkspaceStep };
const lost = { kind: 'ownership-lost' } as const;
const refused = (reason: WorkspaceRefusal['reason']) => ({ kind: 'refused', reason }) as const;
const failed = (cause: unknown) => ({ kind: 'failed', cause }) as const;
const token = <T>() => Object.freeze({}) as T;
const sessionKey = (s: WorkspaceSession) =>
  JSON.stringify([s.projectId, s.sessionId, s.definitionId, s.definitionRevision]);

/** A dedicated host connection. Never use the application's transaction helper here:
 * numbering recovery and non-SQL rollback callbacks belong to their original connection. */
function transaction<T>(db: DatabaseSync, writer: boolean, run: () => T) {
  db.exec(writer ? 'BEGIN IMMEDIATE' : 'BEGIN');
  try {
    const value = run();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

/** One registry per live project host. Only a host-proven Session lifetime is registered.
 * Nothing in this module installs a production entry point or creates an auth Session. */
export class SqliteSessionWorkspacePort implements SessionWorkspacePort<
  SqliteWorkspaceView,
  WorkspaceOperator,
  WorkspaceOperatorResult,
  DatabaseSync
> {
  readonly #main: DatabaseSync;
  readonly #states = new Map<string, State>();
  readonly #rights = new WeakMap<WorkspaceUseRight, State>();
  readonly #waits = new Map<WorkspaceWaitRight, Waiting>();

  constructor(
    private readonly path: string,
    private readonly projectId: string,
  ) {
    this.#main = new DatabaseSync(sqlitePath(path), { timeout: 5000 });
    try {
      registerQueryFunctions(this.#main);
      this.#main.exec(
        'CREATE TABLE IF NOT EXISTS ' +
          receiptsTable +
          '(id TEXT PRIMARY KEY, lifetime TEXT NOT NULL, statement TEXT, changed INTEGER NOT NULL, body TEXT NOT NULL, UNIQUE(lifetime,statement)) STRICT',
      );
    } catch (error) {
      this.#main.close();
      throw error;
    }
  }

  register(session: WorkspaceSession, runtime: boolean, bindView?: State['bindView']) {
    if (
      !this.#main.isOpen ||
      session.projectId !== this.projectId ||
      this.#states.has(session.sessionId)
    )
      throw new Error('Invalid or duplicate workspace Session.');
    applicationFor(this.#main, session);
    this.#states.set(session.sessionId, {
      identity: Object.freeze({ ...session }),
      runtime,
      bindView,
      epoch: token(),
      epochId: randomUUID(),
      results: new Map(),
      statementNamespace: randomUUID(),
      issued: 0,
      consumed: 0,
      legacyIds: new Set(),
      ending: false,
      endCommitted: false,
    });
  }

  #state(session: WorkspaceSession) {
    const state = this.#states.get(session.sessionId);
    if (state && sessionKey(state.identity) === sessionKey(session)) return state;
  }

  #owned(use: WorkspaceUse, committed = false) {
    const state = this.#rights.get(use.right);
    if (
      state?.active?.use.right === use.right &&
      state.epoch === use.epoch &&
      (committed || !state.active.receipt)
    )
      return state;
  }

  #issue(state: State, owners: string[], replacement?: WorkspaceImage) {
    const image =
      replacement ??
      (state.image ??= new WorkspaceImage(this.#main, state.identity, state.runtime));
    const epoch = replacement ? token<WorkspaceEpoch>() : state.epoch;
    const use = Object.freeze({ right: token<WorkspaceUseRight>(), epoch });
    const view = image.view(
      () => {
        if (!this.#owned(use)) throw new Error('Expired workspace use-right.');
      },
      () => owners.length === 1,
    );
    // Bind host metadata (not SQL) before publishing the new use-right.
    state.bindView?.(view);
    if (replacement) {
      state.image!.close();
      this.#expire(state);
      state.image = replacement;
      state.epoch = epoch;
      state.epochId = randomUUID();
    }
    state.active = { owners, use };
    this.#rights.set(use.right, state);
    return { kind: 'borrowed', borrow: { ...use, view } } as const;
  }

  #reconcileWorkspaceJournal(db: DatabaseSync, image: WorkspaceImage) {
    const before = workspaceReservationCheckpoint(image.base);
    const through = workspaceReservationCheckpoint(db);
    if (through === before) return;
    if (through < before) throw new StorageError('独立確定: 採番の基準が変更されました。', 409);
    registerQueryFunctions(db);
    try {
      image.validate(db);
    } catch (error) {
      if (error instanceof DependencyConflict)
        throw new StorageError('独立確定: 採番の基準が変更されました。', 409);
      throw error;
    }
    let replayedThrough: number | undefined;
    image.mirrorReservation(
      (copies) => {
        replayedThrough = mirrorWorkspaceReservation(db, copies, before);
      },
      () => {
        if (replayedThrough === undefined)
          throw new Error('Workspace journal reconciliation was not mirrored.');
        mirrorWorkspaceReservation(this.#main, [image.local], before, undefined, replayedThrough);
      },
    );
  }

  borrow(owner: WorkspaceOwner, parent?: WorkspaceUse): WorkspaceAdmission<SqliteWorkspaceView> {
    const state = this.#state(owner.session);
    if (!state) return refused('missing');
    if (parent && this.#owned(parent) !== state) return lost;
    if (state.ending && (!parent || !state.endCommitted)) return refused('ending');
    if (!parent && state.active) return refused('busy');
    try {
      return this.#issue(state, [...(state.active?.owners ?? []), owner.ownerId]);
    } catch (error) {
      return failed(error);
    }
  }

  wait(use: WorkspaceUse, step: WorkspaceStep) {
    const state = this.#owned(use);
    if (!state) return lost;
    const wait = token<WorkspaceWaitRight>();
    this.#waits.set(wait, {
      state,
      epoch: state.epoch,
      owners: state.active!.owners,
      step: { ...step },
    });
    state.active = undefined;
    return { kind: 'waiting', retained: { wait, epoch: state.epoch } } as const;
  }

  resume(request: WorkspaceResume): WorkspaceAdmission<SqliteWorkspaceView> {
    const parked = this.#waits.get(request.wait);
    if (!parked) return refused('stale');
    const { state, epoch, owners, step } = parked;
    if (state !== this.#state(request.session) || request.ownerId !== owners.at(-1))
      return refused('foreign');
    if (
      request.epoch !== epoch ||
      epoch !== state.epoch ||
      step.stepId !== request.stepId ||
      step.approvalId !== request.approvalId ||
      step.revision !== request.revision
    )
      return refused('stale');
    if (state.active) return refused('busy');
    this.#waits.delete(request.wait);
    try {
      return this.#issue(state, owners);
    } catch (error) {
      this.#discard(state, state.ending);
      return failed(error);
    }
  }

  returnBorrow(use: WorkspaceUse | WorkspaceWait) {
    if ('wait' in use) {
      const parked = this.#waits.get(use.wait);
      if (parked && (parked.state.ending || parked.epoch !== use.epoch)) return lost;
      this.#waits.delete(use.wait);
      return { kind: 'returned' } as const;
    }
    const state = this.#owned(use);
    if (!state) return lost;
    const parents = state.active!.owners.slice(0, -1);
    if (!parents.length && state.ending) return lost;
    if (parents.length) {
      try {
        return { kind: 'returned', parent: this.#issue(state, parents).borrow } as const;
      } catch (error) {
        return failed(error);
      }
    }
    state.active = undefined;
    return { kind: 'returned' } as const;
  }

  #expire(state: State) {
    for (const [right, wait] of this.#waits) if (wait.state === state) this.#waits.delete(right);
  }

  #replace(state: State) {
    const owners = state.active!.owners;
    try {
      // Build the replacement before dropping conditional cleanup authority on an old use.
      const next = new WorkspaceImage(this.#main, state.identity, state.runtime);
      try {
        return this.#issue(state, owners, next);
      } catch (error) {
        next.close();
        throw error;
      }
    } catch (error) {
      return failed(error);
    }
  }

  rewind(use: WorkspaceUse) {
    const state = this.#owned(use);
    return state ? this.#replace(state) : lost;
  }

  isClean(use: WorkspaceUse) {
    const state = this.#owned(use);
    if (!state || state.ending) return false;
    const { effects, deltas } = state.image!.prepareMerge();
    return !effects.changedRows && !effects.auditRows && !deltas.some((delta) => delta.byteLength);
  }

  /** Called only at a fresh root boundary, with no coordinator-staged outputs. */
  refreshIdleSqlContext(session: WorkspaceSession) {
    const state = this.#state(session);
    const image = state?.image;
    if (
      !state ||
      !image ||
      state.active ||
      state.ending ||
      [...this.#waits.values()].some((wait) => wait.state === state) ||
      readSqlContext(image.base).revision === readSqlContext(this.#main).revision
    )
      return;
    const { deltas, effects } = image.prepareMerge();
    if (effects.changedRows || effects.auditRows || deltas.some((delta) => delta.byteLength))
      return;
    const next = new WorkspaceImage(this.#main, state.identity, state.runtime);
    try {
      image.close();
    } catch (error) {
      next.close();
      throw error;
    }
    state.image = next;
    state.epoch = token();
    state.epochId = randomUUID();
  }

  #revision(db: DatabaseSync, changed: number, id: string) {
    if (changed) return id;
    return String(
      db
        .prepare('SELECT id FROM ' + receiptsTable + ' WHERE changed>0 ORDER BY rowid DESC LIMIT 1')
        .get()?.id ?? '0',
    );
  }

  #record(
    db: DatabaseSync,
    receipt: WorkspaceCommitReceipt | WorkspaceIndependentReceipt,
    details: object,
    statement: string | null,
  ) {
    db.prepare('INSERT INTO ' + receiptsTable + ' VALUES (?,?,?,?,?)').run(
      receipt.id,
      sessionKey(receipt.session),
      statement,
      receipt.changedRows,
      JSON.stringify({ ...receipt, ...details }),
    );
  }

  setSystemVariant(use: WorkspaceUse, id: unknown, value: unknown, authorize: () => void) {
    const state = this.#owned(use);
    if (!state) throw new Error('System variant requires a current workspace use-right.');
    if (
      typeof id !== 'string' ||
      !id.length ||
      typeof value !== 'string' ||
      id.includes('\0') ||
      value.includes('\0')
    )
      throw new Error('システム変数のIDと値は文字列で指定してください。');
    const image = state.image!;
    using db = new DatabaseSync(sqlitePath(this.path), { timeout: 5000 });
    bindTransactionGuard(db, authorize);
    return transaction(db, true, () => {
      authorize();
      recoverNumbering(db);
      const document = applicationFor(db, state.identity);
      bindCredentialSqlPolicy(db, document, state.runtime);
      const table = document.attributes.VariantsTable ?? '';
      const tableDefinition = document.tables.find((item) => item.id === table);
      if (tableDefinition)
        for (const connection of [db, image.base, image.local])
          assertMainWrite(connection, document.id, tableDefinition, 'VariantsTable');
      image.assertReservationTarget(db, table);
      this.#reconcileWorkspaceJournal(db, image);
      const before = preflightWorkspaceSystemVariant(db, [image.base, image.local], {
        kind: 'system-variant',
        document: document.id,
        table,
        physical: physicalTable(db, document.id, table),
        key: id,
      });
      const result = setSystemVariant(db, document, id, value);
      let through: number | undefined;
      image.mirrorReservation(
        (copies) => {
          through = mirrorWorkspaceReservation(db, copies, before, 'system-variant');
        },
        () => {
          if (through === undefined)
            throw new Error('System-variant reservation was not mirrored.');
          mirrorWorkspaceReservation(this.#main, [image.local], before, 'system-variant', through);
        },
      );
      return result;
    });
  }

  /** Use the same independent numbering boundary for XF200 and the defined XF110 group target. */
  getNextNumber(use: WorkspaceUse, numberId: unknown, authorize: () => void) {
    return this.#sessionNumber(use, numberId, authorize, reserveSessionNumber);
  }

  setNextNumber(use: WorkspaceUse, numberId: unknown, value: unknown, authorize: () => void) {
    return this.#sessionNumber(use, numberId, authorize, (db, document, id) =>
      setSessionNumber(db, document, id, value),
    );
  }

  #sessionNumber<T>(
    use: WorkspaceUse,
    numberId: unknown,
    authorize: () => void,
    operation: (db: DatabaseSync, document: ModelDocument, numberId: unknown) => T,
  ): T {
    const state = this.#owned(use);
    if (!state) throw new Error('Numbering requires a current workspace use-right.');
    const image = state.image!;
    using db = new DatabaseSync(sqlitePath(this.path), { timeout: 5000 });
    bindTransactionGuard(db, authorize);
    return transaction(db, true, () => {
      authorize();
      recoverNumbering(db);
      const document = applicationFor(db, state.identity);
      bindCredentialSqlPolicy(db, document, state.runtime);
      image.assertReservationTarget(db, document.attributes.NumberingTable ?? '');
      this.#reconcileWorkspaceJournal(db, image);
      const before = preflightWorkspaceReservation(
        db,
        [image.base, image.local],
        [numberingTarget(db, document, numberId)],
      );
      const result = operation(db, document, numberId);
      let through: number | undefined;
      image.mirrorReservation(
        (copies) => {
          through = mirrorWorkspaceReservation(db, copies, before, 'number');
        },
        () => {
          if (through === undefined) throw new Error('Numbering reservation was not mirrored.');
          mirrorWorkspaceReservation(this.#main, [image.local], before, 'number', through);
        },
      );
      return result;
    });
  }

  reserveRecordNumbers(use: WorkspaceUse, functionId: string, authorize: () => void) {
    return this.#reserveNumbers(use, { functionId, type: 'XF200' }, authorize);
  }

  reserveBatchNumbers(use: WorkspaceUse, functionId: string, authorize: () => void) {
    return this.#reserveNumbers(use, { functionId, type: 'XF110' }, authorize);
  }

  reserveEvaluatorNumbers(use: WorkspaceUse, tableId: string, authorize: () => void) {
    return this.#reserveNumbers(use, { tableId }, authorize);
  }

  #reserveNumbers(
    use: WorkspaceUse,
    target: { tableId: string } | { functionId: string; type: 'XF200' | 'XF110' },
    authorize: () => void,
  ) {
    const state = this.#owned(use);
    if (!state) throw new Error('Numbering requires a current workspace use-right.');
    const image = state.image!;
    using db = new DatabaseSync(sqlitePath(this.path), { timeout: 5000 });
    bindTransactionGuard(db, authorize);
    return transaction(db, true, () => {
      authorize();
      recoverNumbering(db);
      const document = applicationFor(db, state.identity);
      bindCredentialSqlPolicy(db, document, state.runtime);
      const fn =
        'functionId' in target
          ? document.functions.find(
              (item) => item.id === target.functionId && item.type === target.type,
            )
          : undefined;
      const table =
        'tableId' in target
          ? document.tables.find((item) => item.id === target.tableId)
          : fn &&
            (target.type === 'XF110'
              ? batchConfiguration(document, fn)?.table
              : document.tables.find((item) => fn.table === item.id));
      if (!table) throw new Error('Invalid workspace numbering owner.');
      const targets = automaticNumberTargets(db, document, table);
      if ('type' in target && target.type === 'XF110' && !targets.length) return {};
      image.assertReservationTarget(db, document.attributes.NumberingTable ?? '');
      this.#reconcileWorkspaceJournal(db, image);
      const before = preflightWorkspaceReservation(db, [image.base, image.local], targets);
      const values = automaticNumbers(db, document, table);
      let through: number | undefined;
      image.mirrorReservation(
        (copies) => {
          through = mirrorWorkspaceReservation(db, copies, before, 'number');
        },
        () => {
          if (through === undefined) throw new Error('Numbering reservation was not mirrored.');
          mirrorWorkspaceReservation(this.#main, [image.local], before, 'number', through);
        },
      );
      return values;
    });
  }

  commit(request: WorkspaceCommitRequest): WorkspaceCommitOutcome {
    const { use, outputIds, ...checkpoint } = request;
    const state = this.#owned(use);
    if (
      !state ||
      state !== this.#state(request.session) ||
      state.active!.owners.at(-1) !== request.ownerId ||
      (state.ending && !state.endCommitted) !== (request.reason === 'explicit-end')
    )
      return lost;
    try {
      const image = state.image!;
      const { deltas, effects, applyTriggers, triggerExternalTables } = image.prepareMerge();
      const dataVersion = () => this.#main.prepare('PRAGMA data_version').get()!.data_version;
      // Validate one committed snapshot without a writer lease. No concurrent writer can
      // slip between validation and application: SQLite checks the generation again
      // after BEGIN IMMEDIATE, on the same dedicated connection.
      const validated = transaction(this.#main, false, () => {
        const version = dataVersion();
        image.validate(this.#main);
        return version;
      });
      const receipt = transaction(this.#main, true, () => {
        assertExternalPublicationSettled(this.#main);
        if (validated !== dataVersion())
          throw new DependencyConflict('Committed data changed during validation.');
        const applyChangesets = () => {
          for (const delta of deltas)
            if (
              delta.length &&
              !this.#main.applyChangeset(delta, {
                // External rows replay with their explicit physical identity, even if the
                // SQLite session also recorded them using a declared key.
                ...(triggerExternalTables?.size && {
                  filter: (table: string) => !triggerExternalTables.has(table),
                }),
                onConflict: () => constants.SQLITE_CHANGESET_ABORT,
              })
            )
              throw new DependencyConflict('SQLite row or constraint conflict.');
        };
        if (applyTriggers) applyTriggers(this.#main, applyChangesets);
        else applyChangesets();
        const id = randomUUID();
        const receipt = Object.freeze({
          ...checkpoint,
          session: state.identity,
          ...effects,
          id,
          epoch: use.epoch,
          revision: this.#revision(this.#main, effects.changedRows, id),
          outputIds: Object.freeze([...outputIds]),
        });
        this.#record(this.#main, receipt, { epoch: state.epochId }, null);
        image.prepareExternal(this.#main);
        return receipt;
      });
      state.active!.receipt = receipt;
      this.#expire(state);
      if (request.reason === 'explicit-end') state.endCommitted = true;
      return { kind: 'committed', receipt };
    } catch (error) {
      if (error instanceof DependencyConflict)
        return { kind: 'merge-conflict', checkpoint, epoch: use.epoch, reason: error.message };
      try {
        state.image!.abortExternalPreparation(this.#main);
      } catch (recoveryError) {
        return failed(recoveryError);
      }
      return failed(error);
    }
  }

  rebase({ use, receipt }: { use: WorkspaceUse; receipt: WorkspaceCommitReceipt }) {
    const state = this.#owned(use, true);
    if (!state || state.active!.receipt !== receipt) return lost;
    try {
      if (state.image!.externalPrepared)
        recoverExternalPublication(this.#main, state.image!.document);
      return this.#replace(state);
    } catch (error) {
      // The coordinator carries the already durable receipt into the terminal outcome.
      return failed(error);
    }
  }

  trial<T>(use: WorkspaceUse, probe: (db: DatabaseSync) => T) {
    const state = this.#owned(use);
    if (!state) return lost;
    try {
      return { kind: 'probed', result: state.image!.trial(probe) } as const;
    } catch (error) {
      return failed(error);
    }
  }

  #independentState(session: WorkspaceSession, origin: WorkspaceIndependentOrigin) {
    const state = this.#state(session);
    if (!state) return refused('missing');
    if (origin.kind === 'owner') {
      if (this.#owned(origin.use) !== state || state.active!.owners.at(-1) !== origin.ownerId)
        return lost;
      if (state.ending && !state.endCommitted) return refused('ending');
    } else if (state.ending || state.active) return refused(state.ending ? 'ending' : 'busy');
    return state;
  }

  assertCurrentOffer(
    use: WorkspaceUse,
    rows: readonly { table: string; key: import('@xtea/model').RecordValues }[],
  ) {
    const state = this.#owned(use);
    if (!state) return false;
    return transaction(this.#main, false, () =>
      rows.every(({ table, key }) => state.image!.currentOffer(this.#main, table, key)),
    );
  }

  /** Metadata/diagnostic rendering is not a statement attempt and never gets a writer lease. */
  inspectIndependent<T>(
    session: WorkspaceSession,
    origin: WorkspaceIndependentOrigin,
    authorize: () => void,
    inspect: (db: DatabaseSync, document: ModelDocument) => T,
  ) {
    authorize();
    const state = this.#independentState(session, origin);
    if ('kind' in state) return state;
    const db = new DatabaseSync(sqlitePath(this.path), { readOnly: true, timeout: 5000 });
    try {
      registerQueryFunctions(db);
      return transaction(db, false, () => {
        const document = applicationFor(db, session);
        bindCredentialSqlPolicy(db, document, state.runtime);
        bindTransactionGuard(db, authorize);
        return { kind: 'inspected', value: inspect(db, document) } as const;
      });
    } finally {
      db.close();
    }
  }

  /** Synchronous host issue/execute, in lifetime order. The high-water mark
   * fences retired attempts even when their results have been collected. */
  issueIndependentStatement(session: WorkspaceSession) {
    const state = this.#state(session);
    if (!state || state.issued >= Number.MAX_SAFE_INTEGER)
      throw new Error('Independent statement admission unavailable.');
    return `w4:${state.statementNamespace}:${++state.issued}`;
  }

  executeIndependent(
    request: WorkspaceIndependentRequest<WorkspaceOperator>,
  ): WorkspaceIndependentOutcome<WorkspaceOperatorResult> {
    const { session, origin, command, statementId } = request;
    command.authorize?.();
    const state = this.#independentState(session, origin);
    if ('kind' in state) return state;
    const remembered = state.results.get(statementId);
    if (remembered !== undefined) return { kind: 'executed', result: structuredClone(remembered) };
    const write = isWorkspaceWrite(command);
    // This connection owns its transaction and authorization for exactly this statement.
    let db: DatabaseSync | undefined;
    let external: ExternalOperatorEpoch | undefined;
    let committed = false;
    try {
      db = new DatabaseSync(sqlitePath(this.path), { timeout: 5000 });
      const connection = db;
      registerQueryFunctions(connection);
      const execution = transaction(connection, write, () => {
        assertExternalPublicationSettled(connection);
        const previous = connection
          .prepare('SELECT body FROM ' + receiptsTable + ' WHERE lifetime=? AND statement=?')
          .get(sessionKey(session), statementId);
        if (previous) {
          const receipt = JSON.parse(String(previous.body)) as WorkspaceIndependentReceipt;
          return { kind: 'executed', receipt, result: receipt.changedRows } as const;
        }
        if (statementId.startsWith('w4:')) {
          const [prefix, namespace, ordinal] = statementId.split(':');
          const sequence = Number(ordinal);
          if (
            `${prefix}:${namespace}:${sequence}` !== statementId ||
            namespace !== state.statementNamespace ||
            !Number.isSafeInteger(sequence) ||
            sequence <= state.consumed ||
            sequence > state.issued
          )
            return refused('stale');
          state.consumed = sequence;
        } else {
          // Older trusted callers supply opaque IDs. Keep a bounded exact fence
          // for them; when full they must switch to issued statement IDs.
          if (
            state.legacyIds.has(statementId) ||
            state.legacyIds.size >= 256 ||
            statementId.length > 128
          )
            return refused('stale');
          state.legacyIds.add(statementId);
        }
        const document = applicationFor(connection, session);
        bindCredentialSqlPolicy(connection, document, state.runtime);
        bindTransactionGuard(connection, command.authorize);
        const countAudit = () =>
          Number(connection.prepare('SELECT count(*) AS n FROM xtea_app_history').get()!.n);
        const before = write ? countAudit() : 0;
        let changedRows: number | undefined;
        const candidate =
          !command.statement?.replay &&
          document.tables.find(
            (table) =>
              table.id === command.input.table &&
              externalDialect(document, table.attributes.DB ?? '') === 'postgresql',
          );
        const remote =
          write && candidate ? externalTarget(connection, document, candidate) : undefined;
        const result = remote
          ? (changedRows = (external = new ExternalOperatorEpoch(connection, document)).write(
              remote,
              command.input,
              command.functionId,
              !!command.literalValues,
            ))
          : runOperator(connection, document, command, undefined, (count) => {
              if (!write) throw new Error('Independent write requires the writer lease.');
              changedRows = count;
            });
        command.authorize?.();
        if (changedRows === undefined) return { kind: 'executed', result } as const;
        const id = randomUUID();
        const receipt = Object.freeze({
          session: state.identity,
          statementId,
          id,
          changedRows,
          auditRows: countAudit() - before,
          revision: this.#revision(connection, changedRows, id),
          outputIds: [],
        });
        this.#record(connection, receipt, {}, statementId);
        command.authorizePersistence?.();
        external?.prepare(connection);
        if (external) command.authorizePersistence?.();
        return { kind: 'executed', result, receipt } as const;
      });
      committed = true;
      if (external?.prepared) recoverExternalPublication(connection);
      if (
        execution.kind === 'executed' &&
        !execution.receipt &&
        command.retainResult !== false &&
        JSON.stringify(execution.result).length <= 256_000
      ) {
        if (state.results.size >= 8) state.results.delete(state.results.keys().next().value!);
        state.results.set(statementId, structuredClone(execution.result));
      }
      return execution;
    } catch (error) {
      if (external && db && !committed) {
        try {
          external.abortPreparation(db);
        } catch (recoveryError) {
          return failed(recoveryError);
        }
      }
      if (error instanceof IndependentNativeException)
        return { kind: 'native-exception', error: error.error };
      return failed(error);
    } finally {
      external?.close();
      db?.close();
    }
  }

  beginEnd(owner: WorkspaceOwner): WorkspaceAdmission<SqliteWorkspaceView> {
    const state = this.#state(owner.session);
    if (!state) return refused('missing');
    if (state.ending) return refused('ending');
    if (state.active || [...this.#waits.values()].some((wait) => wait.state === state))
      return refused('busy');
    try {
      const result = this.#issue(state, [owner.ownerId]);
      state.ending = true;
      return result;
    } catch (error) {
      return failed(error);
    }
  }

  #discard(state: State, remove: boolean) {
    this.#expire(state);
    state.active = undefined;
    this.#states.delete(state.identity.sessionId);
    state.image?.close(); // Admission stays fenced if disposal cannot be confirmed.
    state.image = undefined;
    state.results.clear();
    if (!remove) {
      state.epoch = token();
      state.epochId = randomUUID();
      this.#states.set(state.identity.sessionId, state);
    }
  }

  finishEnd(use: WorkspaceUse) {
    const state = this.#owned(use);
    if (!state?.endCommitted || state.active!.owners.length !== 1) return lost;
    try {
      this.#discard(state, true);
      return { kind: 'ended' } as const;
    } catch (error) {
      return failed(error);
    }
  }

  forceDiscard(session: WorkspaceSession, discard: WorkspaceDiscard) {
    const state = this.#state(session);
    if (discard.kind === 'fault' && (!state || state !== this.#owned(discard.use, true)))
      return lost;
    try {
      if (state) this.#discard(state, discard.kind === 'lifecycle' || state.ending);
      return { kind: 'discarded' } as const;
    } catch (error) {
      return failed(error);
    }
  }

  close() {
    if (!this.#main.isOpen) return;
    const failures: unknown[] = [];
    for (const state of this.#states.values()) {
      try {
        this.#discard(state, true);
      } catch (error) {
        failures.push(error);
      }
    }
    try {
      this.#main.close();
    } catch (error) {
      failures.push(error);
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, 'SQLite workspace disposal failed.');
  }
}
