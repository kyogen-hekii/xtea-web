import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { ExecutionReply, ExecutionState, ScriptParameters } from '@xtea/model';
import {
  BorrowedXf000Execution,
  retireBorrowedWait,
  type BorrowedXf000Options,
  type BorrowedXf000Outcome,
  type ExecutionFrame,
  type ExecutionFrameObserver,
} from './application-execution';
import { isTerminalHostError, StorageError, terminalHostError } from './errors';
import type { WorkspaceCommitReceipt } from './application-workspace-port';
import type { WorkspaceMergeConflict } from './application-workspace-port';

const unavailable = (..._args: unknown[]): never => {
  throw new StorageError('このワークスペース実行では使用できない操作です。', 422);
};
function response<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

type Pending = NonNullable<ExecutionState['pending']>;

function headerPresentation(
  dialog: NonNullable<Parameters<NonNullable<BorrowedXf000Options['header']>>[0]['dialog']>,
): Pending['dialog'] {
  if (dialog.kind !== 'unloaded-after-catch') return dialog;
  const { parameters: _privateMap, ...display } = dialog;
  return { ...display, buttons: display.buttons.filter(({ action }) => action === 'EXIT') };
}

/** Host-only transport from retained HTTP steps to the borrowed owner graph. */
export class WorkspaceExecution {
  state: ExecutionState;
  readonly runtimeIdleAggregate = false;
  #deliveryFailure?: Error;
  get disposalFailure() {
    return this.#deliveryFailure ?? this.#run.disposalFailure;
  }
  readonly outputExcel = unavailable;
  readonly output = unavailable;
  readonly query = unavailable; // synchronous read endpoint is W1b
  readonly hostChooserField = unavailable;
  readonly rememberHostChoice = unavailable;
  readonly stopTimer = unavailable;
  readonly renewTimer = unavailable;
  readonly hostActor = '';
  observer?: ExecutionFrameObserver;
  readonly #frames: ExecutionFrame[] = [];
  readonly #run: BorrowedXf000Execution;
  readonly #authorize: BorrowedXf000Options['authorize'];
  #next = response<ExecutionState>();
  #reply?: { reject: (error: unknown) => void; send: (input: ExecutionReply) => void };
  readonly #replies = new Map<string, { input: ExecutionReply; result: Promise<ExecutionState> }>();
  #conflict?: WorkspaceMergeConflict;
  #originalConflict?: ExecutionState;
  readonly #retryAttempts = new Map<
    string,
    { checkpointId: string; result: Promise<ExecutionState> }
  >();
  #cancelled?: string;

  constructor(
    options: Pick<
      BorrowedXf000Options,
      'document' | 'coordinator' | 'bindRoot' | 'classifyOperator' | 'authorize'
    >,
    functionId: string,
    input: ScriptParameters,
    private readonly finished: (state: ExecutionState) => void,
    receiptAccepted: (receipt: WorkspaceCommitReceipt) => void,
  ) {
    this.#authorize = options.authorize;
    this.state = {
      id: randomUUID(),
      functionId,
      status: 'running',
      commits: 0,
      logs: [],
      sequence: 0,
    };
    this.#run = new BorrowedXf000Execution(
      {
        ...options,
        receiptAccepted: (receipt) => {
          this.#set({ commits: this.state.commits + 1 }, false);
          try {
            receiptAccepted(receipt);
          } catch (error) {
            throw (this.#deliveryFailure = terminalHostError(error));
          }
        },
        frameObserver: {
          enter: (frame) => {
            this.#frames.push(frame);
            try {
              this.observer?.enter(frame);
            } catch (error) {
              this.#frames.pop();
              throw error;
            }
          },
          leave: (frame) => {
            this.#frames.pop();
            this.observer?.leave(frame);
          },
        },
        record: ({ stepId, dialog }) =>
          this.#present(stepId, dialog, (reply) => {
            if (
              !reply.cancel &&
              !(
                dialog.kind === 'record' &&
                dialog.mode === 'EDIT' &&
                (reply.action ?? 'save') === 'save' &&
                dialog.actions.includes('save')
              )
            )
              unavailable();
            return reply;
          }),
        header: ({ stepId, dialog, admit }) =>
          this.#present(stepId, headerPresentation(dialog), (reply) => {
            if (
              reply.cancel ||
              ((dialog.kind === 'input' || dialog.kind === 'headerRead') && !reply.action)
            )
              return admit(reply);
            if (dialog.kind === 'header' || dialog.kind === 'unloaded-after-catch') {
              if (
                reply.action === 'headerTab' &&
                dialog.kind === 'header' &&
                dialog.tabs.some((tab) => tab.id === reply.source && tab.enabled)
              )
                return admit(reply);
              if (reply.action === 'headerQuery' && reply.query && dialog.kind === 'header')
                return admit(reply);
              if (
                reply.action === 'headerButton' &&
                dialog.buttons.some(
                  (button) =>
                    button.id === reply.source && button.enabled && button.action === 'EXIT',
                )
              )
                return admit(reply);
            }
            return unavailable(); // Unloaded supports only EXIT or cancel.
          }),
        selection: ({ stepId, functionId: id, metadata, page, diagnostic, message }) =>
          this.#present(
            stepId,
            {
              kind: 'selection',
              functionId: id,
              title: options.document.functions.find((fn) => fn.id === id)!.name,
              message: diagnostic ?? message ?? '',
              metadata,
              page,
              fields: [],
              options: [],
              parameters: {},
            },
            (reply) => {
              if (reply.cancel) return { action: 'close' } as const;
              if (reply.action === 'selectionQuery' && reply.query)
                return { action: 'search', operationId: stepId, query: reply.query } as const;
              return unavailable();
            },
          ),
      },
      functionId,
      input,
    );
  }

  start() {
    const initial = this.#next.promise;
    void this.#run.start().then(
      (outcome) => {
        this.#settle(outcome);
        if (outcome.kind === 'merge-conflict' && !this.#replies.size)
          this.#originalConflict = this.snapshot();
      },
      (error: unknown) => this.#fail(error),
    );
    return initial;
  }

  #set(state: Partial<ExecutionState>, notify = true) {
    this.state = { ...this.state, ...state, sequence: this.state.sequence! + 1 };
    if (notify) this.#next.resolve(this.snapshot());
  }

  #present<T>(stepId: string, dialog: Pending['dialog'], validate: (reply: ExecutionReply) => T) {
    const pending = response<T>();
    this.#reply = {
      reject: pending.reject,
      send: (input) => {
        try {
          pending.resolve(validate(input));
        } catch (error) {
          if (error instanceof StorageError && !isTerminalHostError(error)) throw error;
          if (!isTerminalHostError(error))
            throw new StorageError(
              error instanceof Error ? error.message : '入力を確認してください。',
              422,
            );
          pending.reject(error);
        }
      },
    };
    this.#set({ status: 'waiting', pending: { stepId, dialog } });
    return pending.promise;
  }

  #settle(outcome: BorrowedXf000Outcome) {
    const metadata = {
      commits: outcome.receipts.length,
      logs: [...outcome.logs],
      errorDiagnostics: [...outcome.diagnostics],
    };
    if (outcome.kind === 'merge-conflict' && !this.#cancelled) {
      this.#conflict = outcome.conflict;
      // Do not serialize the port's internal dependency reason, identity or epoch.
      const message = 'Not committed; pending work retained.';
      this.#set({
        ...metadata,
        status: 'waiting',
        pending: undefined,
        error: message,
        checkpointConflict: { checkpointId: outcome.conflict.checkpoint.checkpointId, message },
      });
      return;
    }
    if (outcome.kind === 'returned') {
      this.#terminal({ ...metadata, status: 'completed', result: outcome.result.returnMap });
    } else
      this.#fail(
        outcome.kind === 'failed' ? outcome.error : new Error('Unsupported workspace outcome.'),
        metadata,
      );
  }

  #fail(error: unknown, metadata: Partial<ExecutionState> = {}) {
    this.#terminal({
      ...metadata,
      status: this.#cancelled ? 'cancelled' : 'failed',
      error: this.#cancelled ?? (error instanceof Error ? error.message : String(error)),
    });
  }

  #terminal(state: Partial<ExecutionState>) {
    this.#reply = undefined;
    this.#set({ ...state, pending: undefined, checkpointConflict: undefined }, false);
    try {
      this.finished(this.state);
    } catch (error) {
      this.#deliveryFailure ??= terminalHostError(error);
      this.#set(
        { status: 'failed', result: undefined, error: this.#deliveryFailure.message },
        false,
      );
    } finally {
      this.#next.resolve(this.snapshot());
    }
  }

  reply(input: ExecutionReply) {
    this.assertPresentation();
    const replay = this.#replies.get(input.stepId);
    if (replay) {
      if (!isDeepStrictEqual(replay.input, input))
        throw new StorageError('同じ入力IDで異なる内容は送信できません。', 409);
      return replay.result;
    }
    if (!this.#reply || this.state.pending?.stepId !== input.stepId)
      throw new StorageError('この入力要求は終了しています。', 409);
    if (this.#replies.size >= 10_000) throw new StorageError('入力回数が上限を超えました。', 422);
    this.#reply.send(input); // Throws before any reply is consumed if the operation isn't admitted.
    this.#reply = undefined;
    this.#next = response<ExecutionState>();
    this.#set({ status: 'running', pending: undefined }, false);
    this.#replies.set(input.stepId, { input: structuredClone(input), result: this.#next.promise });
    return this.#next.promise;
  }

  retryCheckpoint(checkpointId: string, retryId: string) {
    this.assertPresentation();
    const prior = this.#retryAttempts.get(retryId);
    if (prior) {
      if (prior.checkpointId !== checkpointId)
        throw new StorageError('同じ再試行IDは使用できません。', 409);
      return prior.result;
    }
    const conflict = this.#conflict;
    if (
      !conflict ||
      conflict.checkpoint.checkpointId !== checkpointId ||
      this.#retryAttempts.size >= 128
    )
      throw new StorageError('この確定要求は終了しています。', 409);
    // Admission/authorization may refuse synchronously. Do not consume any local
    // state or record a retry until the graph actually accepts it.
    const delivery = this.#run.retryCheckpoint(retryId, conflict);
    this.#conflict = undefined;
    const next = (this.#next = response<ExecutionState>());
    this.#set({ status: 'running', error: undefined, checkpointConflict: undefined }, false);
    this.#retryAttempts.set(retryId, { checkpointId, result: next.promise });
    void delivery.then(
      (outcome) => this.#settle(outcome),
      (error: unknown) => this.#fail(error),
    );
    return next.promise;
  }

  replayStart() {
    this.assertPresentation();
    return this.#originalConflict
      ? Promise.resolve(structuredClone(this.#originalConflict))
      : this.nextState();
  }

  async cancel(message = '処理を中止しました。') {
    while (this.state.status === 'running') await this.nextState();
    if (this.state.status !== 'waiting') return this.snapshot();
    this.#cancelled = message;
    const conflict = this.#conflict;
    this.#conflict = undefined;
    this.#next = response<ExecutionState>();
    this.#set({ status: 'running', pending: undefined }, false);
    if (conflict) {
      // The checkpoint already delivered to the previous waiter. Await graph cleanup.
      void this.#run.whenFinished().then((outcome) => this.#settle(outcome));
      this.#run.retireCheckpoint();
    } else this.#reply?.reject(retireBorrowedWait);
    return this.#next.promise;
  }

  assertPresentation() {
    this.#authorize('replay', this.#frames.at(-1)?.functionId ?? this.state.functionId);
  }

  nextState() {
    return this.state.status === 'running' ? this.#next.promise : Promise.resolve(this.snapshot());
  }
  snapshot() {
    return structuredClone(this.state);
  }
  authorizationFrames() {
    return [...this.#frames];
  }
}
