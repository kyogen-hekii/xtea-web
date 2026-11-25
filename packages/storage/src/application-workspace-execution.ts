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
import { StorageError } from './errors';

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
  readonly disposalFailure = undefined;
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
  #conflict = false;
  #cancelled?: string;

  constructor(
    options: Pick<
      BorrowedXf000Options,
      'document' | 'coordinator' | 'bindRoot' | 'classifyOperator' | 'authorize'
    >,
    functionId: string,
    input: ScriptParameters,
    private readonly finished: (state: ExecutionState) => void,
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
        frameObserver: {
          enter: (frame) => {
            this.observer?.enter(frame);
            this.#frames.push(frame);
          },
          leave: (frame) => {
            this.#frames.pop();
            this.observer?.leave(frame);
          },
        },
        record: ({ stepId, dialog }) =>
          this.#present(stepId, dialog, (reply) => {
            if (!reply.cancel) unavailable(); // W1a only admits passive record exit.
            return reply;
          }),
        header: ({ stepId, dialog }) =>
          this.#present(stepId, headerPresentation(dialog), (reply) => {
            if (reply.cancel) return reply;
            if (dialog.kind === 'input' && !reply.action) return reply;
            if (dialog.kind === 'headerRead' && !reply.action) return reply;
            if (dialog.kind === 'header' || dialog.kind === 'unloaded-after-catch') {
              if (
                reply.action === 'headerTab' &&
                dialog.tabs.some((tab) => tab.id === reply.source && tab.enabled)
              )
                return reply;
              if (reply.action === 'headerQuery' && reply.query && dialog.kind === 'header')
                return reply;
              if (
                reply.action === 'headerButton' &&
                dialog.buttons.some(
                  (button) =>
                    button.id === reply.source && button.enabled && button.action === 'EXIT',
                )
              )
                return reply;
            }
            return unavailable(); // No row/approval transport before W1b.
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
      (outcome) => this.#settle(outcome),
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
    this.#reply = { reject: pending.reject, send: (input) => pending.resolve(validate(input)) };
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
      this.#conflict = true;
      this.#set({ ...metadata, status: 'waiting', pending: undefined, error: outcome.message });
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
    this.#set({ ...state, pending: undefined }, false);
    try {
      this.finished(this.state);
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

  async cancel(message = '処理を中止しました。') {
    while (this.state.status === 'running') await this.nextState();
    if (this.state.status !== 'waiting') return this.snapshot();
    this.#cancelled = message;
    const conflict = this.#conflict;
    this.#conflict = false;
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
