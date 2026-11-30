import type {
  SessionWorkspacePort,
  WorkspaceBorrow,
  WorkspaceCheckpoint,
  WorkspaceCommitReceipt,
  WorkspaceDiscard,
  WorkspaceEpoch,
  WorkspaceFault,
  WorkspaceIndependentOrigin,
  WorkspaceMergeConflict,
  WorkspaceRefusal,
  WorkspaceSession,
  WorkspaceStep,
  WorkspaceWait,
} from './application-workspace-port';

declare const ownerBrand: unique symbol;
declare const scopeBrand: unique symbol;
export type TransactionOwner = { readonly [ownerBrand]: true };
export type TransactionScope = { readonly [scopeBrand]: true };

export type TransactionFault = Readonly<{
  kind: 'terminal';
  fault: WorkspaceFault;
  /** Acknowledged even when rebase, publication or new-epoch cleanup failed. */
  receipt?: WorkspaceCommitReceipt;
  cleanup?: unknown;
  /** Required scope work finished; only the final borrow disposal failed. */
  retirementScopesCompleted?: true;
}>;
type Refusal = WorkspaceRefusal | Readonly<{ kind: 'refused'; reason: 'unauthorized' }>;
export type TransactionCheckpointOutcome =
  | Readonly<{ kind: 'committed'; receipt: WorkspaceCommitReceipt }>
  | WorkspaceMergeConflict
  | Readonly<{ kind: 'rewound'; epoch: WorkspaceEpoch }>
  | Readonly<{ kind: 'skipped' }>
  | TransactionFault
  | Refusal;

/** The bridge authorizes explicit calls; the native owner/phase nominates automatic decisions.
 * Neither may derive authority from a child return code, a dirty flag, or a previous rewind. */
export type TransactionCheckpointAuthority =
  | Readonly<{ kind: 'explicit'; permitted: boolean }>
  | Readonly<{ kind: 'native-automatic'; decision: 'commit' | 'rewind' | 'skip' }>
  | Readonly<{ kind: 'explicit-end' }>;

export type TransactionScopeBinding<View> = Readonly<{
  /** Optional physical setup after logical rebind, in enclosing-to-enclosed order. */
  activate?: (view: View) => void;
  /** Materialize cursor state if necessary; never rerun an old query. */
  quiesce?: (view: View) => void;
  finish: (view: View) => void;
  abort: (view: View) => void;
  /** The host may abandon this cancellable edit without dispatching the guest. */
  abortOnRetire?: true;
  /** Trial writes must not be published, including by a descendant owner. */
  checkpointProhibited?: true;
}>;
/** Binding callbacks use the view supplied at invocation, not the use-right at registration. */
type BindScope<View> = (view: View, epoch: WorkspaceEpoch) => TransactionScopeBinding<View>;

/** Only epoch-owned host effects belong here. Do not capture/restore live guest maps,
 * Session attributes, or independent numbering. The port accounts for SQL/audit/versions. */
export type TransactionEffect = Readonly<{
  outputId?: string;
  prepare?: () => void;
  discard: () => void;
}>;

/** Scoped host capability for a pre-merge serializer. Only detached work may
 * leave its callbacks. It carries no authority for guest SQL or checkpoints. */
export type CheckpointPreparation<View, TrialView = View> = Readonly<{
  epoch: WorkspaceEpoch;
  isFor: (coordinator: object, owner: TransactionOwner) => boolean;
  read: <T>(inspect: (view: View) => T) => T;
  trial: <T>(
    probe: (view: TrialView) => T,
  ) => Readonly<{ kind: 'probed'; result: T }> | WorkspaceFault;
  fail: (cause: unknown) => void;
}>;

type Scope<View> = {
  owner: TransactionOwner;
  token: TransactionScope;
  bind: BindScope<View>;
  binding: TransactionScopeBinding<View>;
  effects: number;
};
type Frame = { token: TransactionOwner; id: string; retirementBoundary?: true };
type BlockedCheckpoint = {
  conflict: WorkspaceMergeConflict;
  checkpoint: WorkspaceCheckpoint;
  outputIds: readonly string[];
};
type Turn<View> = {
  frames: Frame[];
  scopes: Scope<View>[];
  /** An ending turn blocks ordinary admissions until finished or discarded. */
  ending: boolean;
  endReceipt?: WorkspaceCommitReceipt;
  use?: WorkspaceBorrow<View>;
  retained?: WorkspaceWait & WorkspaceStep;
  blocked?: BlockedCheckpoint;
};
type RecordedAttempt = { outcome: TransactionCheckpointOutcome; retryOf?: WorkspaceMergeConflict };

function refuse<R extends Refusal['reason']>(reason: R) {
  return { kind: 'refused', reason } as const;
}

/** Private host coordinator, one per live Session, not per function invocation. Guest execution
 * and retained reply/VM state belong to callers. This class is not wired to any public entry. */
export class ApplicationTransactionCoordinator<
  View,
  Command = unknown,
  Result = unknown,
  TrialView = View,
> {
  readonly session: WorkspaceSession;
  #active?: Turn<View>;
  #parked = new Map<TransactionOwner, Turn<View>>();
  #scopeOwners = new WeakMap<TransactionScope, { owner: TransactionOwner; turn: Turn<View> }>();
  #attempts = new WeakMap<TransactionOwner, Map<string, RecordedAttempt>>();
  #epoch?: WorkspaceEpoch;
  #effects: TransactionEffect[] = [];
  #busy = false;
  #fenced = false;
  #revoking = false;

  /** Cut off new work synchronously, but let host retirement return live scopes
   * before the lifecycle discard destroys the image. No guest resume or merge. */
  fenceForRevocation() {
    this.#revoking = true;
  }

  constructor(
    private readonly port: SessionWorkspacePort<View, Command, Result, TrialView>,
    session: WorkspaceSession,
    private readonly hooks: Readonly<{
      /** Map/numbering/serialization preflight, before the first merge attempt only. */
      prepare?: (
        checkpoint: WorkspaceCheckpoint,
        borrow: CheckpointPreparation<View, TrialView>,
      ) => void;
      /** Receipt delivery and publication only after replacement view and scopes are usable. */
      publish?: (receipt: WorkspaceCommitReceipt) => void;
    }> = {},
  ) {
    this.session = Object.freeze({ ...session });
  }

  /** Nested calls take the current parent's turn, not a fresh Session transaction. */
  borrow(ownerId: string, parent?: TransactionOwner, retirementBoundary?: true) {
    return this.#borrow(ownerId, parent, false, retirementBoundary);
  }

  beginEnd(ownerId: string) {
    return this.#borrow(ownerId, undefined, true);
  }

  #borrow(
    ownerId: string,
    parent: TransactionOwner | undefined,
    ending: boolean,
    retirementBoundary?: true,
  ) {
    if (this.#fenced || this.#revoking) return refuse('stale');
    const current = parent && this.#current(parent);
    if (parent && !current) return refuse('stale');
    // Physical scope adapters retain their stack across a wait. Do not admit
    // another root into that stack; waits without scopes can hand off the epoch.
    if (
      !current &&
      (this.#active ||
        [...this.#parked.values()].some(
          (turn) => ending || turn.ending || turn.blocked || turn.scopes.length,
        ))
    )
      return refuse('busy');
    const turn: Turn<View> = current?.turn ?? { frames: [], scopes: [], ending };
    return this.#run(turn, () => {
      const owner = { session: this.session, ownerId };
      const admission = ending ? this.port.beginEnd(owner) : this.port.borrow(owner, current?.use);
      if (admission.kind === 'refused') return admission;
      if (admission.kind !== 'borrowed') return this.#fail(turn, admission);
      turn.use = admission.borrow;
      this.#active = turn;
      this.#enterEpoch(admission.borrow.epoch);
      const token = Object.freeze({}) as TransactionOwner;
      turn.frames.push({ id: ownerId, token, retirementBoundary });
      this.#attempts.set(token, new Map());
      return { kind: 'owned', owner: token, epoch: admission.borrow.epoch } as const;
    });
  }

  wait(owner: TransactionOwner, step: WorkspaceStep) {
    const current = this.#current(owner);
    if (!current) return refuse('stale');
    return this.#run(current.turn, () => {
      this.#quiesce(current.turn);
      return this.#park(current.turn, current.frame, step);
    });
  }

  resume(owner: TransactionOwner, step: WorkspaceStep & { epoch: WorkspaceEpoch }) {
    const turn = this.#parked.get(owner);
    if (!turn || turn.blocked || this.#fenced || this.#revoking) return refuse('stale');
    if (
      this.#active ||
      [...this.#parked.values()].some(
        (other) => other !== turn && (other.blocked || other.ending || other.scopes.length),
      )
    )
      return refuse('busy');
    return this.#run(turn, () => this.#resume(turn, step));
  }

  #park(turn: Turn<View>, frame: Frame, step: WorkspaceStep) {
    const result = this.port.wait(turn.use!, step);
    if (result.kind !== 'waiting') return this.#fail(turn, result);
    turn.use = undefined;
    turn.retained = { ...step, ...result.retained };
    this.#active = undefined;
    this.#parked.set(frame.token, turn);
    return result;
  }

  #resume(turn: Turn<View>, step: WorkspaceStep & { epoch: WorkspaceEpoch }) {
    const frame = turn.frames.at(-1)!;
    const retained = turn.retained!;
    const result = this.port.resume({
      ...step,
      session: this.session,
      ownerId: frame.id,
      wait: retained.wait,
    });
    if (result.kind === 'refused') return result;
    if (result.kind !== 'borrowed')
      // Only a returned `failed` from resume confirms that its epoch was discarded.
      return this.#fail(
        turn,
        result,
        undefined,
        result.kind === 'failed' ? retained.epoch : undefined,
      );
    turn.retained = undefined;
    this.#parked.delete(frame.token);
    turn.use = result.borrow;
    this.#active = turn;
    this.#enterEpoch(result.borrow.epoch);
    return { kind: 'resumed', epoch: result.borrow.epoch } as const;
  }

  /** Retire the active leaf or the parked execution segment, without settling pending work. */
  retire(owner: TransactionOwner, abandoned = false) {
    return this.#retire(owner, abandoned, false);
  }

  /** Abandon the execution that owns this leaf, not an attached execution's lender. */
  abandonExecution(owner: TransactionOwner) {
    return this.#retire(owner, true, true);
  }

  /** An already published presentation identifies the exact parked leaf. */
  abandonPresentation(stepId: string) {
    for (const [owner, turn] of this.#parked)
      if (turn.retained?.stepId === stepId && !turn.blocked) return this.abandonExecution(owner);
    return refuse('stale');
  }

  #retire(owner: TransactionOwner, abandoned: boolean, wholeExecution: boolean) {
    if (this.#fenced) return refuse('stale');
    const current = this.#current(owner);
    const turn = current?.turn ?? this.#parked.get(owner);
    if (!turn || turn.ending) return refuse('stale');
    let scopesCompleted = false;
    const outcome = this.#run(turn, () => {
      const first =
        current && !wholeExecution
          ? turn.frames.length - 1
          : Math.max(
              0,
              turn.frames.findLastIndex((frame) => frame.retirementBoundary),
            );
      if (!current && (turn.scopes.length || first > 0)) {
        // Dispose physical handles under the current right, never under the one
        // fenced by wait. This is host cleanup; no reply input or guest dispatch.
        if (this.#active) return refuse('busy');
        const resumed = this.#resume(turn, turn.retained!);
        if (resumed.kind !== 'resumed') {
          if (resumed.kind !== 'refused' || resumed.reason !== 'stale') return resumed;
          // An invalidated epoch has no usable physical handles to dispose.
        }
      }
      if (turn.use) {
        this.#quiesce(turn);
        // A separately cancellable child returns the use-right to its host
        // parent, even from a nested wait. Do not unwind the parent's scopes.
        for (;;) {
          const leaf = turn.frames.at(-1)!;
          const view = turn.use.view;
          while (turn.scopes.at(-1)?.owner === leaf.token) {
            const scope = turn.scopes.pop()!;
            if (abandoned && scope.binding.abortOnRetire) {
              scope.binding.abort(view);
              this.#discardEffects(scope.effects);
            } else scope.binding.finish(view);
          }
          if (turn.frames.length === first + 1) break;
          const returned = this.port.returnBorrow(turn.use);
          if (returned.kind !== 'returned') return this.#fail(turn, returned);
          turn.frames.pop();
          turn.use = returned.parent;
          if (!turn.use) throw new Error('Missing parent borrow while retiring a child.');
        }
      }
      // Intermediate returns are part of scope work: they restore the right
      // to unwind the next owner. An attached execution must also return the
      // lender's right. Only the final root disposal has no more scope work.
      scopesCompleted = first === 0;
      const result = this.port.returnBorrow(turn.use ?? turn.retained!);
      if (!turn.use && result.kind === 'ownership-lost') {
        // A parked registration has no settlement authority. Its disappearance
        // must not fence another turn, even if the adapter discovers expiry first.
        this.#forget(turn);
        return { kind: 'returned' } as const;
      }
      if (result.kind !== 'returned') return this.#fail(turn, result);
      if (result.parent) {
        turn.frames.pop();
        turn.use = result.parent;
        turn.blocked = undefined;
      } else this.#forget(turn);
      return { kind: 'returned' } as const;
    });
    return outcome.kind === 'terminal' && scopesCompleted
      ? { ...outcome, retirementScopesCompleted: true as const }
      : outcome;
  }

  /** Retire a currently active owner on a classified terminal SQL/policy fault.
   * Callers must not treat an ordinary statement rejection as such a fault. */
  failOwner(owner: TransactionOwner, fault: WorkspaceFault) {
    const current = this.#current(owner);
    if (!current) return refuse('stale');
    return this.#run(current.turn, () => this.#fail(current.turn, fault));
  }

  /** Stamp a host draft with the active owner's epoch without exposing its use-right or view. */
  activeEpoch(owner: TransactionOwner): WorkspaceEpoch | undefined {
    return this.#current(owner)?.use.epoch;
  }

  /** For a single synchronous host SQL operation, not guest rule dispatch; the view may
   * not escape. A terminal failure classified by that adapter must call failOwner. */
  manual<T>(owner: TransactionOwner, execute: (view: View) => T): T {
    const current = this.#current(owner);
    if (!current) throw new Error('No active manual transaction use-right.');
    // The statement adapter, not this accessor, classifies business rejection vs terminal fault.
    this.#busy = true;
    try {
      return execute(current.use.view);
    } finally {
      this.#busy = false;
    }
  }

  trial<T>(owner: TransactionOwner, probe: (view: TrialView) => T) {
    const current = this.#current(owner);
    if (!current) return refuse('stale');
    return this.#run(current.turn, () => {
      const result = this.port.trial(current.use, probe);
      return result.kind === 'probed' ? result : this.#fail(current.turn, result);
    });
  }

  independent(owner: TransactionOwner | 'startup', statementId: string, command: Command) {
    return this.independentTurn(owner, (origin) =>
      this.port.executeIndependent({ session: this.session, statementId, command, origin }),
    );
  }

  /** Host-only synchronous admission, also used to inspect committed SQL metadata. */
  independentTurn<T extends { kind: string }>(
    owner: TransactionOwner | 'startup',
    run: (origin: WorkspaceIndependentOrigin) => T | WorkspaceFault,
  ) {
    const current = owner === 'startup' ? undefined : this.#current(owner);
    if (this.#fenced || this.#revoking || (owner !== 'startup' && !current)) return refuse('stale');
    const origin: WorkspaceIndependentOrigin = current
      ? { kind: 'owner', ownerId: current.frame.id, use: current.use }
      : { kind: 'startup' };
    return this.#run(current?.turn, () => {
      const result = run(origin);
      if (result.kind === 'failed' || result.kind === 'ownership-lost')
        return this.#fail(current?.turn, result as WorkspaceFault);
      return result as T;
    });
  }

  openScope(owner: TransactionOwner, bind: BindScope<View>) {
    const current = this.#current(owner);
    if (!current) return refuse('stale');
    return this.#run(current.turn, () => {
      const token = Object.freeze({}) as TransactionScope;
      const binding = bind(current.use.view, current.use.epoch);
      binding.activate?.(current.use.view);
      current.turn.scopes.push({ owner, token, bind, binding, effects: this.#effects.length });
      this.#scopeOwners.set(token, { owner, turn: current.turn });
      return { kind: 'opened', scope: token } as const;
    });
  }

  activeScopeDepth(owner: TransactionOwner) {
    return this.#current(owner)?.turn.scopes.length;
  }

  /** Host adapters must distinguish an expired token from a live scope covered
   * by a child/parked turn. Off-turn cleanup must not lose the live registration. */
  scopeState(owner: TransactionOwner, token: TransactionScope) {
    const registered = this.#scopeOwners.get(token);
    if (!registered) return 'ended';
    if (registered.owner !== owner) return 'foreign';
    if (!registered.turn.scopes.some((scope) => scope.token === token)) return 'ended';
    return this.#current(owner)?.turn.scopes.at(-1)?.token === token ? 'active' : 'busy';
  }

  finishScope(owner: TransactionOwner, scope: TransactionScope) {
    return this.#closeScope(owner, scope, false);
  }

  abortScope(owner: TransactionOwner, scope: TransactionScope) {
    return this.#closeScope(owner, scope, true);
  }

  #closeScope(owner: TransactionOwner, token: TransactionScope, abort: boolean) {
    const registered = this.#scopeOwners.get(token);
    if (registered?.owner !== owner) return refuse(registered ? 'foreign' : 'stale');
    const current = this.#current(owner);
    const scope = current?.turn.scopes.find((record) => record.token === token);
    if (!current || !scope) return abort ? ({ kind: 'ignored' } as const) : refuse('stale');
    if (scope !== current.turn.scopes.at(-1)) return refuse('busy');
    return this.#run(current.turn, () => {
      if (abort) {
        scope.binding.abort(current.use.view);
        this.#discardEffects(scope.effects);
      } else scope.binding.finish(current.use.view);
      current.turn.scopes.pop();
      return { kind: 'closed' } as const;
    });
  }

  stage(owner: TransactionOwner, effect: TransactionEffect) {
    if (!this.#current(owner)) return refuse('stale');
    if (
      effect.outputId !== undefined &&
      this.#effects.some((item) => item.outputId === effect.outputId)
    )
      throw new Error('Duplicate output ID in pending epoch.');
    this.#effects.push(effect);
    return { kind: 'staged' } as const;
  }

  /** An idle snapshot may be replaced, but not while a graph or staged output
   * still depends on its epoch. The caller must separately establish clean SQL. */
  get idleSnapshot() {
    return (
      !this.#fenced && !this.#busy && !this.#active && !this.#parked.size && !this.#effects.length
    );
  }

  /** Test the authoritative pending SQL/audit state without settling the borrow. */
  cleanManualRoot(owner: TransactionOwner) {
    const current = this.#current(owner);
    return (
      !!current &&
      current.turn.frames.length === 1 &&
      !this.#effects.length &&
      this.port.isClean?.(current.use) === true
    );
  }

  /** Refresh a clean standalone editor after explicit reload. No receipt, no
   * owner retirement, and never a rewind of pending caller SQL or outputs. */
  refreshCleanRoot(owner: TransactionOwner) {
    const current = this.#current(owner);
    if (!current || current.turn.frames.length !== 1 || this.#parked.size || this.#effects.length)
      return { kind: 'skipped' } as const;
    return this.#run(current.turn, () =>
      this.port.isClean?.(current.use)
        ? this.#rewind(current.turn)
        : ({ kind: 'skipped' } as const),
    );
  }

  /** Primitive for a source-backed native rewind or a separately authorized explicit rollback. */
  rewind(owner: TransactionOwner) {
    const current = this.#current(owner);
    if (!current) return refuse('stale');
    return this.#run(current.turn, () => this.#rewind(current.turn));
  }

  #rewind(turn: Turn<View>) {
    this.#quiesce(turn);
    const use = turn.use!;
    const result = this.port.rewind(use);
    if (result.kind !== 'borrowed') return this.#fail(turn, result);
    this.#invalidateEpoch(use.epoch);
    turn.use = result.borrow;
    this.#epoch = result.borrow.epoch;
    this.#discardEffects();
    this.#rebind(turn);
    return { kind: 'rewound', epoch: result.borrow.epoch } as const;
  }

  /** Original attempt replay is a lookup before any port call, even after retirement. */
  checkpoint(
    owner: TransactionOwner,
    attemptId: string,
    authority: TransactionCheckpointAuthority,
    discardOnConflict = false,
  ): TransactionCheckpointOutcome {
    if (this.#revoking) return refuse('stale');
    if (authority.kind === 'explicit' && !authority.permitted) return refuse('unauthorized');
    const attempts = this.#attempts.get(owner);
    const recorded = attempts?.get(attemptId);
    if (recorded) return recorded.retryOf ? refuse('stale') : recorded.outcome;
    const current = this.#current(owner, true);
    if (!current) return refuse('stale');
    const { turn, frame } = current;
    if (
      authority.kind === 'explicit-end' &&
      (!turn.ending || turn.frames.length !== 1 || turn.endReceipt)
    )
      return refuse('unauthorized');
    if (turn.ending && !turn.endReceipt && authority.kind !== 'explicit-end')
      return refuse('unauthorized');
    if (
      (authority.kind !== 'native-automatic' || authority.decision === 'commit') &&
      turn.scopes.some(({ binding }) => binding.checkpointProhibited)
    )
      return refuse('unauthorized');
    const outcome = this.#run(turn, () => {
      if (authority.kind === 'native-automatic') {
        if (authority.decision === 'skip') return { kind: 'skipped' } as const;
        if (authority.decision === 'rewind') return this.#rewind(turn);
      }
      const checkpoint: WorkspaceCheckpoint = {
        session: this.session,
        ownerId: frame.id,
        checkpointId: attemptId,
        reason: authority.kind,
      };
      this.#quiesce(turn);
      const preflightFault = this.#prepare(turn, frame, checkpoint);
      if (preflightFault) return this.#fail(turn, preflightFault);
      for (const effect of this.#effects) effect.prepare?.();
      const outputIds = this.#effects.flatMap((effect) =>
        effect.outputId === undefined ? [] : [effect.outputId],
      );
      return this.#merge(turn, checkpoint, outputIds, discardOnConflict);
    });
    attempts!.set(attemptId, { outcome });
    return outcome;
  }

  #prepare(turn: Turn<View>, frame: Frame, checkpoint: WorkspaceCheckpoint) {
    const prepare = this.hooks.prepare;
    if (!prepare) return;
    const use = turn.use!;
    let active = true;
    let insideCallback = false;
    let fault: WorkspaceFault | undefined;
    const fail = (cause: unknown) => {
      fault ??= { kind: 'failed', cause };
    };
    const check = () => {
      if (!active || insideCallback) throw new Error('No active checkpoint preparation borrow.');
    };
    const inspect = <T>(work: () => T) => {
      check();
      insideCallback = true;
      try {
        const value = work();
        if (value instanceof Promise)
          throw new Error('Checkpoint preparation must be synchronous.');
        return value;
      } catch (cause) {
        fail(cause);
        throw cause;
      } finally {
        insideCallback = false;
      }
    };
    const borrow: CheckpointPreparation<View, TrialView> = Object.freeze({
      epoch: use.epoch,
      isFor: (coordinator, owner) => active && coordinator === this && owner === frame.token,
      read: (read) => inspect(() => read(use.view)),
      trial: (probe) =>
        inspect(() => {
          const result = this.port.trial(use, probe);
          if (result.kind !== 'probed') fault ??= result;
          return result;
        }),
      fail: (cause) => {
        check();
        fail(cause);
      },
    });
    // Keep #busy set throughout; only the exact, lexical capability can read
    // this view/probe, including when a nested guest call attempts a checkpoint.
    try {
      const result: unknown = prepare(checkpoint, borrow);
      if (result instanceof Promise) throw new Error('Checkpoint preparation must be synchronous.');
    } catch (cause) {
      fail(cause);
    } finally {
      active = false;
    }
    return fault;
  }

  /** Called only after host resolution/revalidation. Normal replies and original
   * actions cannot use the conflict. A host connection guard is checked on the
   * reacquired view, within this serialized operation and before any merge. */
  retryCheckpoint(
    owner: TransactionOwner,
    retryId: string,
    conflict: WorkspaceMergeConflict,
    authorizeMerge?: (view: View) => boolean,
  ): TransactionCheckpointOutcome {
    const attempts = this.#attempts.get(owner);
    const recorded = attempts?.get(retryId);
    if (recorded) return recorded.retryOf === conflict ? recorded.outcome : refuse('stale');
    const turn = this.#parked.get(owner);
    const blocked = turn?.blocked;
    if (!turn || !blocked || blocked.conflict !== conflict || this.#fenced || this.#revoking)
      return refuse('stale');
    if (this.#active) return refuse('busy');
    const outcome = this.#run(turn, () => {
      const resume = this.#resume(turn, turn.retained!);
      if (resume.kind !== 'resumed') return resume;
      if (authorizeMerge) {
        let permitted = false;
        try {
          permitted = authorizeMerge(turn.use!.view) === true;
        } catch {
          // A live authority denial is not a fault in the pending epoch.
        }
        if (!permitted) {
          const wait = this.#park(turn, turn.frames.at(-1)!, {
            stepId: blocked.checkpoint.checkpointId,
          });
          // Retain the exact checkpoint and continuation for an authorized retry.
          return wait.kind === 'waiting' ? refuse('unauthorized') : wait;
        }
      }
      turn.blocked = undefined;
      return this.#merge(turn, blocked.checkpoint, blocked.outputIds);
    });
    if (outcome.kind !== 'refused') attempts!.set(retryId, { outcome, retryOf: conflict });
    return outcome;
  }

  #merge(
    turn: Turn<View>,
    checkpoint: WorkspaceCheckpoint,
    outputIds: readonly string[],
    discardOnConflict = false,
  ) {
    // Host preflight/authorization may have synchronously detected revocation.
    if (this.#revoking) return refuse('stale');
    const use = turn.use!;
    const result = this.port.commit({ ...checkpoint, use, outputIds });
    if (result.kind === 'merge-conflict') {
      if (discardOnConflict)
        return this.#fail(turn, {
          kind: 'failed',
          cause: new Error('確定が競合したため、外部実行の未確定変更を取り消しました。'),
        });
      turn.blocked = { conflict: result, checkpoint, outputIds };
      const wait = this.#park(turn, turn.frames.at(-1)!, { stepId: checkpoint.checkpointId });
      return wait.kind === 'waiting' ? result : wait;
    }
    if (result.kind !== 'committed') return this.#fail(turn, result);

    // An acknowledged merge is already durable. Nothing below (including cleanup) may
    // restore its effects or conflate this outcome with a pre-commit failure.
    const { receipt } = result;
    this.#invalidateEpoch(use.epoch);
    this.#effects = [];
    if (checkpoint.reason === 'explicit-end') turn.endReceipt = receipt;
    try {
      const rebase = this.port.rebase({ use, receipt });
      if (rebase.kind !== 'borrowed') return this.#fail(turn, rebase, receipt);
      turn.use = rebase.borrow;
      this.#epoch = rebase.borrow.epoch;
      this.#rebind(turn);
      this.hooks.publish?.(receipt);
      return result;
    } catch (cause) {
      return this.#fail(turn, { kind: 'failed', cause }, receipt);
    }
  }

  /** W5 runs its existing LoginScript after receiving the end receipt and before calling here.
   * Any close-script diagnostics are separate; no implicit merge of its new manual tail. */
  finishEnd(owner: TransactionOwner) {
    const current = this.#current(owner);
    const receipt = current?.turn.endReceipt;
    if (!current || !receipt || current.turn.frames.length !== 1) return refuse('stale');
    const { turn, use } = current;
    return this.#run(turn, () => {
      try {
        const result = this.port.finishEnd(use);
        if (result.kind !== 'ended') return this.#fail(turn, result, receipt);
        this.#fenced = true;
        this.#forget(turn);
        this.#discardEffects();
        return { ...result, receipt };
      } catch (cause) {
        return this.#fail(turn, { kind: 'failed', cause }, receipt);
      }
    });
  }

  forceDiscard(reason: Extract<WorkspaceDiscard, { kind: 'lifecycle' }>['reason']) {
    return this.#run(undefined, () => {
      this.#fenced = true;
      try {
        const result = this.port.forceDiscard(this.session, { kind: 'lifecycle', reason });
        if (result.kind !== 'discarded') return this.#fail(undefined, result);
        this.#discardEffects();
        return result;
      } finally {
        if (this.#active) this.#forget(this.#active);
        for (const turn of this.#parked.values()) this.#forget(turn);
      }
    });
  }

  #current(owner: TransactionOwner, allowUnsettledEnd = false) {
    const turn = this.#active;
    const frame = turn?.frames.at(-1);
    if (this.#busy || this.#fenced || !turn?.use || frame?.token !== owner) return undefined;
    if (turn.ending && !turn.endReceipt && !allowUnsettledEnd) return undefined;
    return { turn, use: turn.use, frame };
  }

  #enterEpoch(epoch: WorkspaceEpoch) {
    const previous = this.#epoch;
    if (previous === epoch) return;
    if (previous) this.#invalidateEpoch(previous);
    this.#epoch = epoch;
    if (this.#effects.length) throw new Error('Unobserved workspace epoch change.');
  }

  #invalidateEpoch(epoch: WorkspaceEpoch) {
    // Forget only host registrations. The port already invalidated their rights;
    // there is no physical scope or SQL cleanup to run under a stale registration.
    for (const parked of this.#parked.values()) {
      if (parked.retained?.epoch === epoch) this.#forget(parked);
    }
    if (this.#epoch === epoch) this.#epoch = undefined;
  }

  #quiesce(turn: Turn<View>) {
    for (const scope of turn.scopes.toReversed()) scope.binding.quiesce?.(turn.use!.view);
  }

  #rebind(turn: Turn<View>) {
    const use = turn.use!;
    for (const scope of turn.scopes.toReversed()) {
      scope.effects = 0;
      scope.binding = scope.bind(use.view, use.epoch);
    }
    for (const scope of turn.scopes) scope.binding.activate?.(use.view);
  }

  #discardEffects(from = 0) {
    const errors: unknown[] = [];
    for (const effect of this.#effects.splice(from).reverse()) {
      try {
        effect.discard();
      } catch (cause) {
        errors.push(cause);
      }
    }
    if (errors.length) throw new AggregateError(errors, 'Pending effect cleanup failed.');
  }

  #forget(turn: Turn<View>) {
    if (this.#active === turn) this.#active = undefined;
    const frame = turn.frames.at(-1);
    if (frame) this.#parked.delete(frame.token);
    turn.frames.length = turn.scopes.length = 0;
    turn.use = turn.retained = turn.blocked = undefined;
  }

  #run<T>(turn: Turn<View> | undefined, operation: () => T): T | TransactionFault | Refusal {
    if (this.#busy) return refuse('busy');
    this.#busy = true;
    try {
      return operation();
    } catch (cause) {
      return this.#fail(turn, { kind: 'failed', cause });
    } finally {
      this.#busy = false;
    }
  }

  #fail(
    turn: Turn<View> | undefined,
    fault: WorkspaceFault,
    receipt?: WorkspaceCommitReceipt,
    discardedOnResume?: WorkspaceEpoch,
  ): TransactionFault {
    const use = turn?.use;
    const retained = turn?.retained;
    if (turn) this.#forget(turn);
    let reusable = false;
    let cleanup: unknown;
    let discardedEpoch = discardedOnResume;
    try {
      // A failed resume already discarded its epoch. Only an active use can
      // request fault discard, and never on lost ownership.
      if (fault.kind === 'failed' && use) {
        const result = this.port.forceDiscard(this.session, { kind: 'fault', use });
        if (result.kind !== 'discarded') cleanup = result;
        else discardedEpoch = use.epoch;
      }
      if (discardedEpoch) {
        const ownsEffects = this.#epoch === discardedEpoch;
        this.#invalidateEpoch(discardedEpoch);
        if (ownsEffects) this.#discardEffects();
        reusable = !turn?.ending;
      }
    } catch (cause) {
      cleanup = cause;
    }
    // An off-turn retirement fault must not fence a separate currently admitted turn.
    if (!reusable && (!retained || !this.#active)) this.#fenced = true;
    return {
      kind: 'terminal',
      fault,
      ...(receipt && { receipt }),
      ...(cleanup !== undefined && { cleanup }),
    };
  }
}
