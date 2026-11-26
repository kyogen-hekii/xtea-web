import { randomUUID } from 'node:crypto';
import type { IndependentOperators } from './application-independent-operators';
import type { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import {
  DEFAULT_LIST_PAGE_SIZE,
  type AppPage,
  type ModelDocument,
  type ScriptParameters,
} from '@xtea/model';
import {
  applicationBorrowedListAsync,
  applicationList,
  orderApplicationRows,
  type BorrowedListCursor,
} from './application-runtime';
import type { RuntimeQuery } from './application-query';
import { ListReadSnapshot } from './application-list-read-snapshot';
import {
  isOrdinaryScriptFault,
  ListReferReadError,
  RuleExecution,
} from './application-rule-execution';
import { isTerminalHostError, StorageError, terminalHostError, webLimitRefusal } from './errors';
import { closeDatabase, transaction } from './sqlite';
import {
  type TransactionOwner,
  type ApplicationTransactionCoordinator,
} from './application-transaction-coordinator';
import type {
  WorkspaceCommitReceipt,
  WorkspaceEpoch,
  WorkspaceFault,
  WorkspaceMergeConflict,
} from './application-workspace-port';
import { runtimeApplication, runtimeSession } from './application-session';
import { authorizeConnection } from './connection-authorization';
import { OwnerClose } from './application-owner-close';
import { isOfferProjection, RegisteredOfferProjection } from './application-offer-projection';
import {
  assertTransactionCheckpointAllowed,
  isTransactionCheckpointProhibited,
} from './application-transaction-preview';
import { TableEvaluators } from './application-table-evaluator';
import {
  classifyTableOperatorConstruction,
  operatorStatementTurn,
} from './application-table-operator';
import { validateReturnMap } from './application-argument-contracts';
import { BorrowedXf000Execution, NativeFunctionDispatchError } from './application-execution';
import type { MapTransfer } from './application-map-transfer';
import { functionStartIssues } from './application-script-source';
import { withWorkspaceFilterHistory } from './application-filter-history';
import { IndependentNativeException, type SqliteWorkspaceView } from './sqlite-workspace-image';
import type { RecordValues } from '@xtea/model';

/** Standalone HTTP adapter for the same accepted-row cursor used by native lists.
 * Retains the real VM/connection, not a replayable list of prior rule inputs.
 * No SQL transaction/lock is held while the browser waits between requests. */
export class ListInvocation {
  private readonly rules: RuleExecution;
  private all?: AppPage;
  private lastInput?: RuntimeQuery;
  private displayed?: AppPage;
  private readSnapshot = new ListReadSnapshot();
  private closed = false;
  private closeFailure?: unknown;
  // Initial validation can fail before a SQL turn; an unstarted owner is not reusable.
  failed = true;
  constructor(
    private db: DatabaseSync,
    document: ModelDocument,
    private functionId: string,
  ) {
    this.rules = new RuleExecution(db, document, functionId);
  }
  query(input: RuntimeQuery): AppPage {
    const more = input.more === true;
    const readAll = input.readAll === true || input.readAll === 'true';
    if (this.displayed && isDeepStrictEqual(input, this.lastInput)) return this.displayed;
    if (input.more === false) {
      if (!this.all?.hasMore || Number(input.offset) !== this.all.readCount)
        throw new StorageError('続きの読取位置が変わりました。再検索してください。', 409);
      return this.displayed!;
    }
    if (this.all && ((!more && !readAll) || (!this.all.hasMore && readAll))) {
      const offset = readAll ? 0 : Number(input.offset ?? 0);
      if (this.all.hasMore && offset > 0 && offset >= this.all.records.length)
        throw new StorageError('未読のページです。次のページまたは全件読取を選んでください。', 409);
      return this.present(input, offset);
    }
    if (more && (!this.all?.hasMore || Number(input.offset) !== this.all.readCount))
      throw new StorageError('続きの読取位置が変わりました。再検索してください。', 409);
    if (!this.all && !readAll && Number(input.offset ?? 0) !== 0)
      throw new StorageError('読取状態がありません。最初から再検索してください。', 409);
    const previous = this.all;
    const cursor = previous?.readCount ?? 0;
    try {
      const all = transaction(
        this.db,
        () => {
          const next = applicationList(
            this.db,
            this.functionId,
            {
              ...input,
              offset: cursor,
              more: !!previous,
              pagedRead: true,
              readSnapshot: this.readSnapshot,
            },
            this.rules,
            true,
          );
          const records = orderApplicationRows(
            this.db,
            this.functionId,
            input,
            [...(previous?.records ?? []), ...next.records],
            true,
          );
          return {
            ...next,
            records,
            offset: 0,
            limit: DEFAULT_LIST_PAGE_SIZE,
            total: next.hasMore ? next.total : records.length,
            loadedCount: records.length,
            readCount: cursor + (next.readCount ?? 0),
          };
        },
        'DEFERRED',
      );
      this.all = all;
      this.failed = false;
      // A completed HTTP listing only needs its immutable presentation cache.
      // Do not keep a guest VM, key snapshot or Windows SQLite handle until expiry.
      if (!all.hasMore) this.close();
      const offset =
        previous && !readAll
          ? Math.min(
              previous.records.length,
              Math.max(
                0,
                Math.floor((all.records.length - 1) / DEFAULT_LIST_PAGE_SIZE) *
                  DEFAULT_LIST_PAGE_SIZE,
              ),
            )
          : 0;
      return this.present(input, offset);
    } catch (error) {
      // SQL can roll back a window; guest globals cannot. Never reuse/replay it.
      this.failed = true;
      throw error;
    }
  }
  private present(input: RuntimeQuery, offset: number) {
    this.lastInput = { ...input };
    return (this.displayed = {
      ...this.all!,
      offset,
      limit: DEFAULT_LIST_PAGE_SIZE,
      records: this.all!.records.slice(offset, offset + DEFAULT_LIST_PAGE_SIZE),
    });
  }
  close() {
    if (this.closed) {
      if (this.closeFailure) throw this.closeFailure;
      return;
    }
    this.closed = true;
    this.readSnapshot.clear();
    const errors: unknown[] = [];
    try {
      this.rules.close();
    } catch (error) {
      errors.push(error);
    }
    try {
      closeDatabase(this.db);
    } catch (error) {
      errors.push(error);
    }
    if (errors.length) {
      this.closeFailure = new AggregateError(errors, 'List reader disposal failed.');
      throw this.closeFailure;
    }
  }
}

export type CachedListOwner = Readonly<{
  coordinator: ApplicationTransactionCoordinator<DatabaseSync>;
  authorize: (functionId: string) => void;
  /** Trusted Session binding lookup, not a SQL borrow. It must not open a DB or execute SQL. */
  currentView: () => DatabaseSync;
}>;
export type WorkspaceListControls = Readonly<{
  bindView: (view: DatabaseSync) => void;
  authorizeRetry: (conflict: WorkspaceMergeConflict) => void;
  onReceipt: (receipt: WorkspaceCommitReceipt) => void;
  onDiagnostic: (message: string) => void;
  onNativeClose?: (returnCode: string) => void;
  history: (owner: TransactionOwner, values?: RecordValues) => RecordValues;
}>;
export type WorkspaceListConflict = Readonly<{ kind: 'checkpoint-conflict'; checkpointId: string }>;
export type WorkspaceListReply = CachedListReply | WorkspaceListConflict;
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
export type BypassListControls = Readonly<{
  /** The host owns the dialog transport. Only this exact wait may resume the VM. */
  dialog?: (offer: { stepId: string; dialog: unknown }) => Promise<unknown>;
  /** Explicit grant for child dispatch, including its transitive contributors. */
  authorizeChild?: (functionId: string) => void;
}>;
export type CachedListRequest = Readonly<{
  functionId: string;
  searchId: string;
  operationId: string;
  query: Omit<
    RuntimeQuery,
    'pagedRead' | 'readSnapshot' | 'initialFilters' | 'remember' | 'refresh'
  >;
}>;
export type CachedListReply =
  | { kind: 'page'; page: AppPage; diagnostics: string[] }
  | ({ kind: 'closed'; diagnostics: string[] } & ReturnType<RuleExecution['snapshotMaps']>);

type ListWindow = {
  id: string;
  input: CachedListRequest['query'];
  result: Promise<CachedListReply>;
  next: ReturnType<typeof deferred<WorkspaceListConflict>>;
  original?: WorkspaceListConflict;
  blocked?: { conflict: WorkspaceMergeConflict; resume: (fault?: Error) => void };
};

const listPosition = ({ offset, more, readAll, ...conditions }: CachedListRequest['query']) => ({
  offset: Number(offset ?? 0),
  more,
  readAll: readAll === true || readAll === 'true',
  conditions,
});
const staleList = () => new StorageError('続きの読取位置が変わりました。再検索してください。', 409);

/** 7a: a private cached reader. Window boundaries park the use-right, not
 * the VM or relation. Disposal returns the borrow; it is not a native EXIT. */
export class OwnedListInvocation {
  #owner?: TransactionOwner;
  #wait?: { stepId: string; epoch: WorkspaceEpoch };
  #rules?: RuleExecution;
  #document?: ModelDocument;
  readonly #cursor: BorrowedListCursor = { image: new ListReadSnapshot() };
  #all?: AppPage;
  #closed?: CachedListReply & { kind: 'closed' };
  #signal = false;
  #closing = false;
  #shown = false;
  #dispatchError?: NativeFunctionDispatchError;
  #authorizeDelivery?: () => void;
  #operations = new Set<string>();
  #last?: { id: string; input: CachedListRequest['query']; result: CachedListReply };
  #diagnostics: string[] = [];
  #busy = false;
  #window?: ListWindow;
  #history: RecordValues = {};
  #conflictedOperations = new Map<
    string,
    { input: CachedListRequest['query']; delivery: WorkspaceListReply }
  >();
  #retries = new Map<
    string,
    {
      operationId: string;
      input: CachedListRequest['query'];
      conflict: WorkspaceMergeConflict;
      result: Promise<WorkspaceListReply>;
    }
  >();
  failed = false;

  readonly #conditions: ReturnType<typeof listPosition>['conditions'];

  constructor(
    readonly coordinator: CachedListOwner['coordinator'],
    readonly functionId: string,
    query: CachedListRequest['query'],
    private readonly bypass?: BypassListControls,
    private readonly independentOperators?: IndependentOperators,
    private readonly workspace?: WorkspaceListControls,
  ) {
    this.#conditions = this.#position(query).conditions;
  }

  #position(query: CachedListRequest['query']) {
    if (!this.bypass || query.sort !== '') return listPosition(query);
    // The standalone browser omits empty sort initially but includes it in read-more.
    const { sort: _sort, ...rest } = query;
    return listPosition(rest);
  }

  #view<T>(authorize: CachedListOwner['authorize'], read: (db: DatabaseSync) => T) {
    try {
      authorize(this.functionId);
    } catch (error) {
      throw terminalHostError(error);
    }
    const owner = this.#owner;
    if (!owner || !this.coordinator.activeEpoch(owner))
      throw terminalHostError(new Error('Cached list lost its active owner.'));
    return this.coordinator.manual(owner, (db) => {
      const { session } = this.coordinator;
      const live = runtimeSession(db);
      if (
        !db.isOpen ||
        !db.isTransaction ||
        live.id !== session.sessionId ||
        live.document !== session.definitionId ||
        live.revision !== session.definitionRevision ||
        (this.#document && runtimeApplication(db).document !== this.#document) ||
        TableEvaluators.inOperation(db) ||
        isOfferProjection(db) ||
        isTransactionCheckpointProhibited(db) ||
        operatorStatementTurn(db)
      )
        throw terminalHostError(new Error('Cached list has an invalid workspace view.'));
      authorizeConnection(db);
      return this.workspace
        ? withWorkspaceFilterHistory(
            db,
            () => this.#history,
            () => read(db),
          )
        : read(db);
    });
  }

  #assertCachedDelivery(currentView: CachedListOwner['currentView']) {
    if (this.workspace) return; // the host revalidates the Session binding without a SQL use-right
    const db = currentView();
    if (!db.isOpen) throw staleList();
    const live = runtimeSession(db);
    const { session } = this.coordinator;
    if (
      live.id !== session.sessionId ||
      live.document !== session.definitionId ||
      live.revision !== session.definitionRevision ||
      runtimeApplication(db).document !== this.#document
    )
      throw staleList();
    authorizeConnection(db);
  }

  get needsReturn() {
    return !!this.#owner;
  }

  #log(text: string) {
    if (text) this.#diagnostics.push(text.slice(0, 16_384));
    if (this.#diagnostics.length > 200) this.#diagnostics.shift();
  }

  get workspacePending() {
    return !!this.#window;
  }

  async workspaceQuery(
    input: CachedListRequest['query'],
    id: string,
    ownership: CachedListOwner,
    retry?: { id: string; checkpointId: string },
    remember = false,
  ): Promise<WorkspaceListReply> {
    ownership.authorize(this.functionId);
    const window = this.#window;
    const matches = window?.id === id && isDeepStrictEqual(input, window.input);
    const deliver = async (result: Promise<WorkspaceListReply>) => {
      const value = await result;
      ownership.authorize(this.functionId);
      return structuredClone(value);
    };
    if (retry) {
      // A retry ID is a separate request identity, never permission to retry.
      const prior = this.#retries.get(retry.id);
      if (prior) {
        if (
          prior.operationId !== id ||
          prior.conflict.checkpoint.checkpointId !== retry.checkpointId ||
          !isDeepStrictEqual(prior.input, input)
        )
          throw staleList();
        this.workspace!.authorizeRetry(prior.conflict);
        return deliver(prior.result);
      }
      const blocked = window?.blocked;
      if (
        !window ||
        !matches ||
        blocked?.conflict.checkpoint.checkpointId !== retry.checkpointId ||
        this.#retries.size >= 10_000
      )
        throw staleList();
      this.workspace!.authorizeRetry(blocked.conflict);
      const next = deferred<WorkspaceListConflict>();
      const outcome = this.coordinator.retryCheckpoint(
        this.#owner!,
        retry.id,
        blocked.conflict,
        () => {
          ownership.authorize(this.functionId);
          return true;
        },
      );
      if (outcome.kind === 'refused') throw staleList();
      window.next = next;
      const result = Promise.race([window.result, next.promise]);
      this.#retries.set(retry.id, { operationId: id, input, conflict: blocked.conflict, result });
      if (outcome.kind === 'merge-conflict') this.#publishConflict(window, outcome, blocked.resume);
      else {
        window.blocked = undefined;
        this.#resumeCheckpoint(outcome, blocked.resume);
      }
      return deliver(result);
    }
    const prior = this.#conflictedOperations.get(id);
    if (prior) {
      if (!isDeepStrictEqual(prior.input, input)) throw staleList();
      return deliver(Promise.resolve(prior.delivery));
    }
    if (window) throw staleList();
    const next = deferred<WorkspaceListConflict>();
    // A retained VM can reach the checkpoint before query() yields. Install
    // the window before admitting any guest work.
    const result = Promise.resolve()
      .then(() => this.query(input, id, ownership, undefined, remember))
      .then((delivery) => {
        if (this.#conflictedOperations.has(id))
          this.#conflictedOperations.set(id, { input, delivery });
        return delivery;
      })
      .finally(() => {
        this.#window = undefined;
      });
    this.#window = { id, input, next, result };
    return deliver(Promise.race([result, next.promise]));
  }

  #publishConflict(
    window: ListWindow,
    conflict: WorkspaceMergeConflict,
    resume: (fault?: Error) => void,
  ) {
    window.blocked = { conflict, resume };
    const delivery = {
      kind: 'checkpoint-conflict',
      checkpointId: conflict.checkpoint.checkpointId,
    } as const;
    if (!window.original) {
      window.original = delivery;
      this.#conflictedOperations.set(window.id, { input: window.input, delivery });
    }
    window.next.resolve(delivery);
  }

  #resumeCheckpoint(outcome: Parameters<typeof listOutcome>[1], resume: (fault?: Error) => void) {
    try {
      if (outcome.receipt) this.workspace!.onReceipt(outcome.receipt);
      if (outcome.kind !== 'committed') throw listOutcome('explicit checkpoint', outcome);
      resume();
    } catch (cause) {
      resume(terminalHostError(cause));
    }
  }

  async disposeWorkspace() {
    const window = this.#window;
    if (window?.blocked) {
      this.#returnBorrow();
      window.blocked.resume(terminalHostError(staleList()));
    }
    await window?.result.catch(() => {});
    this.close();
  }

  async query(
    input: CachedListRequest['query'],
    operationId: string,
    { authorize, currentView }: CachedListOwner,
    authorizeDelivery?: () => void,
    remember = false,
  ): Promise<CachedListReply> {
    authorize(this.functionId);
    if (this.#busy || this.failed) throw staleList();
    if (
      ['pagedRead', 'readSnapshot', 'initialFilters', 'remember', 'refresh', 'borrowedCursor'].some(
        (key) => key in input,
      )
    )
      throw new StorageError('同期一覧に保持済み読取設定は指定できません。', 422);
    const position = this.#position(input);
    if (!isDeepStrictEqual(position.conditions, this.#conditions)) throw staleList();
    if (this.#last?.id === operationId) {
      if (!isDeepStrictEqual(this.#last.input, input)) throw staleList();
      this.#assertCachedDelivery(currentView);
      return structuredClone(this.#last.result);
    }
    if (this.#closed || this.#operations.has(operationId)) throw staleList();
    if (this.#operations.size >= 10_000) throw webLimitRefusal('一覧の操作数が上限を超えました。');
    const save = (result: CachedListReply) => {
      this.#operations.add(operationId);
      this.#last = { id: operationId, input: { ...input }, result };
      return structuredClone(result);
    };
    const page = (offset: number): CachedListReply => ({
      kind: 'page',
      diagnostics: [...this.#diagnostics],
      page: {
        ...this.#all!,
        offset,
        limit: DEFAULT_LIST_PAGE_SIZE,
        records: this.#all!.records.slice(offset, offset + DEFAULT_LIST_PAGE_SIZE),
      },
    });
    const previous = this.#all;
    const { more, readAll, offset } = position;
    const cursor = previous?.readCount ?? 0;
    if (this.bypass && (previous ? more !== true || readAll : readAll)) throw staleList();
    if (!previous && (more !== undefined || offset !== 0)) throw staleList();
    if (more !== undefined && (!previous?.hasMore || offset !== cursor)) throw staleList();
    if (more === false) {
      this.#assertCachedDelivery(currentView);
      if (this.bypass) throw staleList();
      return save(page(this.#last?.result.kind === 'page' ? this.#last.result.page.offset : 0));
    }
    if (previous && ((more !== true && !readAll) || (!previous.hasMore && readAll))) {
      if (this.bypass) throw staleList(); // only exact delivery replay, no cached-page navigation
      if (previous.hasMore && offset > 0 && offset >= previous.records.length) throw staleList();
      this.#assertCachedDelivery(currentView);
      return save(page(readAll ? 0 : offset));
    }
    this.#busy = true;
    this.#authorize = authorize;
    this.#authorizeDelivery = this.bypass
      ? () => {
          authorizeDelivery?.();
          authorize(this.functionId);
          this.#assertCachedDelivery(currentView);
        }
      : undefined;
    const view = <T>(read: (db: DatabaseSync) => T) => this.#view(this.#authorize!, read);
    const tx = this.coordinator;
    let busyRefusal = false;
    try {
      if (this.#wait) {
        const outcome = tx.resume(this.#owner!, this.#wait);
        if (outcome.kind === 'refused' && outcome.reason === 'busy') {
          busyRefusal = true;
          throw staleList();
        }
        if (outcome.kind !== 'resumed') throw listOutcome('resume', outcome);
        this.#wait = undefined;
      } else {
        const loan = tx.borrow(randomUUID());
        if (loan.kind === 'refused' && loan.reason === 'busy') {
          busyRefusal = true;
          throw staleList();
        }
        if (loan.kind !== 'owned') throw listOutcome('borrow', loan);
        this.#owner = loan.owner;
      }
      const owner = this.#owner!;
      if (this.workspace) {
        tx.manual(owner, (db) => this.workspace!.bindView(db));
        this.#history = this.workspace.history(owner);
        this.#cursor.liveKeys = true;
      }
      const rewind = () => {
        view(assertTransactionCheckpointAllowed);
        const outcome = tx.rewind(owner);
        if (outcome.kind !== 'rewound') throw listOutcome('rewind', outcome);
      };
      const maps = () => {
        const result = this.#rules!.snapshotMaps(true);
        validateReturnMap(result.returnMap, this.functionId);
        return result;
      };
      if (!this.#rules) {
        const { document, fn } = view((db) => {
          const { document } = runtimeApplication(db);
          const fn = document.functions.find(({ id }) => id === this.functionId);
          if (
            !fn ||
            (fn.type !== 'XF100' && fn.type !== 'XF110') ||
            (this.bypass
              ? !(Number(fn.attributes.InitialReadCount) > 0)
              : Number(fn.attributes.InitialReadCount ?? 0) !== 0)
          )
            throw new StorageError('保持可能な一覧機能を指定してください。', 422);
          const issues = functionStartIssues(fn, document);
          if (issues.length)
            throw new StorageError(issues.map(({ message }) => message).join('\n'), 422);
          orderApplicationRows(db, fn.id, input, []); // preflight before any rule writes
          return { document, fn };
        });
        this.#document = document;
        const receiver = new OwnerClose(
          fn.type,
          (signal) => {
            if (signal.origin === 'operator-constructor') this.#log(signal.diagnostic);
            if (signal.origin === 'native-catch') this.#log(signal.error.message);
            if (fn.type === 'XF100') rewind();
            this.#signal = true;
            if (fn.type === 'XF110') this.workspace?.onNativeClose?.('99');
          },
          { coordinator: tx, owner },
        );
        this.#receiver = receiver;
        this.#rules = new RuleExecution(
          undefined,
          document,
          fn.id,
          {},
          undefined,
          fn.type === 'XF110' ? { put: { RETURN_CODE: '21' }, remove: [] } : undefined,
          { main: receiver },
          new RegisteredOfferProjection(tx, owner, document),
          {
            withView: (read) => this.#view(this.#authorize!, read),
            classify: (db, request) => classifyTableOperatorConstruction(db, document, request),
            execute: this.workspace
              ? (request) =>
                  view((db) => {
                    try {
                      return (db as SqliteWorkspaceView).execute({
                        input: request,
                        functionId: fn.id,
                        statement: { notice: this.workspace!.onDiagnostic },
                      });
                    } catch (error) {
                      if (error instanceof IndependentNativeException) throw error.error;
                      throw terminalHostError(error);
                    }
                  })
              : undefined,
            notice: this.workspace?.onDiagnostic,
            independent: this.independentOperators?.(
              () => owner,
              () => this.#authorize!(this.functionId),
            ),
            takeDispatchError: () => {
              const error = this.#dispatchError;
              this.#dispatchError = undefined;
              return error;
            },
          },
        );
        this.#rules.onGeneratedReadFailure = (text) => this.#log(text);
        await this.#rules.enableAsync(async ({ action, args }) => {
          view(() => {});
          if (action === 'rollback') rewind();
          else if (action === 'commit') {
            maps();
            view(assertTransactionCheckpointAllowed);
            const outcome = tx.checkpoint(owner, randomUUID(), {
              kind: 'explicit',
              permitted: true,
            });
            if (this.workspace) {
              const settled = deferred<Error | undefined>();
              if (outcome.kind === 'merge-conflict')
                this.#publishConflict(this.#window!, outcome, settled.resolve);
              else this.#resumeCheckpoint(outcome, settled.resolve);
              const fault = await settled.promise;
              if (fault) throw fault;
            } else {
              if (outcome.kind === 'merge-conflict') this.#returnBorrow();
              if (outcome.kind !== 'committed') throw listOutcome('explicit checkpoint', outcome);
            }
          } else if (action === 'cancel' && this.bypass && args[0] === '') {
            if (fn.type === 'XF110') this.#closing = true;
          } else if (action === 'log' || action === 'status') this.#log(String(args[0] ?? ''));
          else if ((action === 'call' || action === 'sessionCall') && this.bypass?.authorizeChild) {
            const authorizeChild = this.bypass.authorizeChild;
            const child = new BorrowedXf000Execution(
              {
                coordinator: tx,
                document,
                independentOperators: this.independentOperators,
                authorize: (_, id) => {
                  this.#authorizeDelivery!();
                  authorizeChild(id);
                },
                classifyOperator: classifyTableOperatorConstruction,
              },
              String(args[0]),
              args[1] as ScriptParameters,
            );
            try {
              const result = await child.startFromList(owner, fn.id, args[2] as MapTransfer);
              view(() => {});
              return result;
            } catch (error) {
              if (
                action !== 'call' ||
                !(error instanceof NativeFunctionDispatchError) ||
                isTerminalHostError(error)
              )
                throw error;
              this.#dispatchError = error;
              return null;
            }
          } else if (action === 'dialog' && this.bypass?.dialog) {
            const stepId = randomUUID();
            const waiting = tx.wait(owner, { stepId });
            if (waiting.kind !== 'waiting') throw listOutcome('dialog wait', waiting);
            const step = { stepId, epoch: waiting.retained.epoch };
            return this.#resumeDialog(owner, step, () =>
              this.bypass!.dialog!({
                stepId,
                dialog: structuredClone(args[0]),
              }),
            );
          } else
            throw terminalHostError(
              new Error(
                (this.bypass
                  ? 'Unported standalone list control: '
                  : 'Unported cached list control: ') + action,
              ),
            );
          return null;
        });
      }
      const rules = this.#rules;
      let next: AppPage | undefined;
      try {
        next = await applicationBorrowedListAsync(
          this.functionId,
          {
            ...input,
            offset: cursor,
            more: Boolean(previous),
            pagedRead: !this.bypass,
          },
          rules,
          this.#cursor,
        );
        if (!this.bypass && this.#receiver?.kind === 'XF100' && this.#signal && next.hasMore) {
          // A close from inside a row does not stop the native count-zero
          // scan. Drain the existing frozen relation, without another offer
          // or a new query of the replacement epoch's primary rows.
          await applicationBorrowedListAsync(
            this.functionId,
            {
              ...input,
              offset: cursor + (next.readCount ?? 0),
              more: true,
              readAll: true,
              pagedRead: true,
            },
            rules,
            this.#cursor,
          );
        }
      } catch (error) {
        if (
          isTerminalHostError(error) ||
          !(isOrdinaryScriptFault(error) || error instanceof ListReferReadError)
        )
          throw error;
        rewind();
        rules.signalOwnerClose(this.#receiver!, { origin: 'native-catch', error });
      }
      view(() => {});
      const snapshot = maps();
      this.#authorizeDelivery?.();
      const closed = !this.bypass
        ? this.#signal || snapshot.returnMap.RETURN_CODE === '99'
        : this.#receiver?.kind === 'XF100'
          ? this.#signal
          : this.#closing || (this.#shown ? this.#signal : snapshot.returnMap.RETURN_CODE === '99');
      if (closed) {
        this.#closed = { kind: 'closed', ...snapshot, diagnostics: [...this.#diagnostics] };
        this.#all = undefined;
        this.close();
        return save(this.#closed);
      }
      if (!next) throw terminalHostError(new Error('Cached list finished without an outcome.'));
      const records =
        previous && !this.bypass
          ? view((db) =>
              orderApplicationRows(
                db,
                this.functionId,
                input,
                [...previous.records, ...next.records],
                true,
              ),
            )
          : next.records;
      if (this.workspace && !previous && remember) {
        authorize(this.functionId);
        this.workspace.history(owner, {
          ...next.filterDefaults,
          ...JSON.parse(input.filters ?? '{}'),
        });
      }
      this.#all = {
        ...next,
        records: this.bypass ? [] : records,
        offset: 0,
        limit: DEFAULT_LIST_PAGE_SIZE,
        total: next.hasMore ? next.total : records.length,
        loadedCount: records.length,
        readCount: cursor + (next.readCount ?? 0),
      };
      if (next.hasMore) {
        const stepId = randomUUID();
        const wait = tx.wait(owner, { stepId });
        if (wait.kind !== 'waiting') throw listOutcome('wait', wait);
        this.#wait = { stepId, epoch: wait.retained.epoch };
      } else this.close();
      if (this.bypass) {
        if (!this.#shown) this.#signal = false; // XF110 may recover before its first display
        this.#shown = true;
        return save({ kind: 'page', page: next, diagnostics: [...this.#diagnostics] });
      }
      return save(
        page(
          previous && !readAll
            ? Math.min(
                previous.records.length,
                Math.max(
                  0,
                  Math.floor((records.length - 1) / DEFAULT_LIST_PAGE_SIZE) *
                    DEFAULT_LIST_PAGE_SIZE,
                ),
              )
            : 0,
        ),
      );
    } catch (error) {
      if (busyRefusal) throw error;
      this.failed = true;
      // Before a VM exists there are no rule effects to discard. On a live
      // terminal fault discard only the currently admitted right, not a successor.
      try {
        const owner = this.#owner;
        if (this.#rules && owner && tx.activeEpoch(owner)) {
          const failed = tx.failOwner(owner, { kind: 'failed', cause: error });
          this.#owner = undefined;
          if (failed.kind === 'terminal' && failed.cleanup !== undefined)
            throw listOutcome('discard', failed);
        }
      } finally {
        this.close();
      }
      throw error;
    } finally {
      this.#authorize = undefined;
      this.#authorizeDelivery = undefined;
      this.#busy = false;
    }
  }

  async #resumeDialog(
    owner: TransactionOwner,
    step: { stepId: string; epoch: WorkspaceEpoch },
    present: () => Promise<unknown>,
  ) {
    // During a native wait, revocation must cut off the VM even if the host
    // dialog never answers. This check inspects registration/guard, not SQL.
    const check = this.#authorizeDelivery!;
    let poll: ReturnType<typeof setInterval> | undefined;
    let result: { reply: unknown } | { fault: Error };
    try {
      check();
      const revoked = new Promise<never>((_, reject) => {
        poll = setInterval(() => {
          try {
            check();
          } catch (error) {
            reject(error);
          }
        }, 25);
      });
      result = { reply: await Promise.race([present(), revoked]) };
    } catch (cause) {
      result = { fault: terminalHostError(cause) };
    } finally {
      clearInterval(poll);
    }
    for (;;) {
      if ('reply' in result) {
        try {
          check();
        } catch (cause) {
          result = { fault: terminalHostError(cause) };
        }
      }
      const resumed = this.coordinator.resume(owner, step);
      if (resumed.kind === 'refused' && resumed.reason === 'busy') {
        // Retain the exact step/epoch and reply, without another presentation.
        await new Promise<void>((resolve) => setTimeout(resolve, 20));
        continue;
      }
      if (resumed.kind === 'refused' && resumed.reason === 'stale')
        throw terminalHostError(staleList());
      if (resumed.kind !== 'resumed') throw listOutcome('dialog resume', resumed);
      if ('fault' in result) throw result.fault; // discard only this admitted epoch
      return result.reply;
    }
  }

  #receiver?: OwnerClose;
  #authorize?: CachedListOwner['authorize'];

  #returnBorrow() {
    const owner = this.#owner;
    if (!owner) return;
    const outcome = this.coordinator.retire(owner);
    if (outcome.kind !== 'refused' || outcome.reason === 'stale') {
      this.#owner = undefined;
      this.#wait = undefined;
    }
    if (outcome.kind !== 'returned' && !(outcome.kind === 'refused' && outcome.reason === 'stale'))
      throw listOutcome('return', outcome);
  }

  close() {
    try {
      // A busy return (including its internal resume) has not relinquished
      // ownership. Keep the existing VM and frozen image intact until release.
      this.#returnBorrow();
    } finally {
      if (!this.#owner) this.#disposeReader();
    }
  }

  #disposeReader() {
    const rules = this.#rules;
    this.#rules = undefined;
    this.#receiver = undefined;
    this.#cursor.image.clear();
    this.#cursor.fields = undefined;
    rules?.close();
  }
}

function listOutcome(
  action: string,
  outcome: {
    kind: string;
    reason?: string;
    fault?: WorkspaceFault;
    cleanup?: unknown;
    receipt?: WorkspaceCommitReceipt;
  },
) {
  const cause = outcome.fault && 'cause' in outcome.fault ? outcome.fault.cause : undefined;
  const error =
    cause ??
    new Error(
      'Cached list ' + action + ': ' + (outcome.reason ?? outcome.fault?.kind ?? outcome.kind),
    );
  const failure = terminalHostError(
    outcome.cleanup === undefined
      ? error
      : new AggregateError([error, outcome.cleanup], 'Cached list cleanup failed.'),
  );
  return outcome.receipt ? Object.assign(failure, { receipt: outcome.receipt }) : failure;
}
