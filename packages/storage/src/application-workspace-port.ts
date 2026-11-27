/** Host-only FIX-1124b §4 port. Identities and permissions are resolved by the host,
 * never from guest handles or request claims. The adapter issues and checks opaque rights. */
declare const useRight: unique symbol;
declare const waitRight: unique symbol;
declare const epochId: unique symbol;

export type WorkspaceUseRight = { readonly [useRight]: true };
export type WorkspaceWaitRight = { readonly [waitRight]: true };
/** Compare for identity only, within its Session. Not a committed project revision. */
export type WorkspaceEpoch = { readonly [epochId]: true };

export type WorkspaceSession = Readonly<{
  /** Authenticated runtime Session lifetime, not a user/account ID. */
  sessionId: string;
  projectId: string;
  definitionId: string;
  definitionRevision: number;
}>;

export type WorkspaceUse = Readonly<{ right: WorkspaceUseRight; epoch: WorkspaceEpoch }>;
/** A view can be used only while this use-right and epoch are active. It cannot
 * be captured by guest state, used off-turn or reused after a settlement. */
export type WorkspaceBorrow<View> = WorkspaceUse & Readonly<{ view: View }>;
export type WorkspaceOwner = Readonly<{ session: WorkspaceSession; ownerId: string }>;
export type WorkspaceStep = Readonly<{ stepId: string; approvalId?: string; revision?: string }>;
/** Retained admission, not a use-right. Invalidating its epoch expires this registration. */
export type WorkspaceWait = Readonly<{ wait: WorkspaceWaitRight; epoch: WorkspaceEpoch }>;
export type WorkspaceResume = WorkspaceOwner & WorkspaceStep & WorkspaceWait;

export type WorkspaceRefusal = Readonly<{
  kind: 'refused';
  reason: 'busy' | 'missing' | 'ending' | 'foreign' | 'stale';
}>;
export type WorkspaceFault =
  | Readonly<{ kind: 'failed'; cause: unknown }>
  | Readonly<{ kind: 'ownership-lost' }>;
export type WorkspaceAdmission<View> =
  | Readonly<{ kind: 'borrowed'; borrow: WorkspaceBorrow<View> }>
  | WorkspaceRefusal
  | WorkspaceFault;

export type WorkspaceCheckpoint = WorkspaceOwner &
  Readonly<{
    /** Stable checkpoint identity, including across separately authorized merge retries. */
    checkpointId: string;
    reason: 'explicit' | 'native-automatic' | 'explicit-end';
  }>;
export type WorkspaceCommitRequest = WorkspaceCheckpoint &
  Readonly<{
    use: WorkspaceUse;
    /** Preflighted output publications belonging to this pending epoch (not already published). */
    outputIds: readonly string[];
  }>;

export type WorkspaceCommitEffects = Readonly<{
  changedRows: number;
  auditRows: number;
  /** Opaque committed revision; no relationship to WorkspaceEpoch is implied. */
  revision: string;
  outputIds: readonly string[];
}>;
export type WorkspaceCommitReceipt = WorkspaceCheckpoint &
  WorkspaceCommitEffects &
  Readonly<{ id: string; epoch: WorkspaceEpoch }>;
export type WorkspaceMergeConflict = Readonly<{
  kind: 'merge-conflict';
  checkpoint: WorkspaceCheckpoint;
  epoch: WorkspaceEpoch;
  reason: string;
}>;
export type WorkspaceCommitOutcome =
  | Readonly<{ kind: 'committed'; receipt: WorkspaceCommitReceipt }>
  | WorkspaceMergeConflict
  | WorkspaceFault;

export type WorkspaceIndependentOrigin =
  | Readonly<{ kind: 'owner'; ownerId: string; use: WorkspaceUse }>
  | Readonly<{ kind: 'startup' }>;
export type WorkspaceIndependentRequest<Command> = Readonly<{
  session: WorkspaceSession;
  /** Stable across delivery retries; not the manual checkpoint ID. */
  statementId: string;
  origin: WorkspaceIndependentOrigin;
  command: Command;
}>;
export type WorkspaceIndependentReceipt = WorkspaceCommitEffects &
  Readonly<{ id: string; session: WorkspaceSession; statementId: string }>;
/** An executed read has no receipt. Successful DML must include its durable receipt,
 * even for a zero-row statement (zero row/audit counts and no change to the data revision).
 * Refusals, ownership loss and failures before durability never carry a receipt. */
export type WorkspaceIndependentOutcome<Result> =
  | Readonly<{ kind: 'executed'; result: Result; receipt?: WorkspaceIndependentReceipt }>
  | Readonly<{ kind: 'native-exception'; error: Error }>
  | WorkspaceRefusal
  | WorkspaceFault;

export type WorkspaceDiscard = Readonly<
  | { kind: 'lifecycle'; reason: 'expiry' | 'revocation' | 'recovery' | 'process-loss' }
  | { kind: 'fault'; use: WorkspaceUse }
>;

export interface SessionWorkspacePort<View, Command = never, Result = never, TrialView = View> {
  /** §4 Borrow / wait / resume / return. A child borrows from the current active parent,
   * temporarily suspending its use without starting another transaction or waiting for itself.
   * A root can borrow the same Session's pending view after an earlier root returned it. */
  borrow(owner: WorkspaceOwner, parent?: WorkspaceUse): WorkspaceAdmission<View>;

  /** §4 Borrow / wait / resume / return. Yield the whole active turn to serial admission,
   * fencing its prior use-rights. The caller retains continuation state, not a usable view. */
  wait(
    use: WorkspaceUse,
    step: WorkspaceStep,
  ): Readonly<{ kind: 'waiting'; retained: WorkspaceWait }> | WorkspaceFault;

  /** §4 Borrow / wait / resume / return. For a reply/approval, the host caller revalidates
   * the offered revision against the current authoritative row/offer in the same admission,
   * before calling resume. The port matches Session, owner, step/approval, epoch and the
   * retained revision before consuming the right. An invalid, stale or foreign input is
   * a refusal: it neither consumes a live registration nor changes pending work. External
   * commits alone do not advance the local epoch; success issues a fresh use-right.
   *
   * A returned `failed` is only for a validated, admitted resume. It guarantees that the
   * port discarded that pending epoch and expired its waits before returning, even if it
   * never issued a use-right. The caller discards its host-owned effects for that epoch.
   * Preserve durable receipts and unrelated/newer work. Ordinary Sessions may borrow again
   * at a fresh epoch. If discard cannot be confirmed, fence
   * admission to the affected workspace and throw; do not claim this `failed` guarantee.
   * `ownership-lost` grants no discard authority. */
  resume(request: WorkspaceResume): WorkspaceAdmission<View>;

  /** §4 Borrow / wait / resume / return. No settlement on owner retirement. An active child
   * returns control (with a current-epoch borrow) to its parent; retiring an off-turn wait
   * disposes that parked turn, never another active turn. Returning a consumed or expired
   * wait is an idempotent `returned` with no parent and no effect on the current Session.
   * A stale active use still reports ownership loss. Neither operation ends the Session;
   * an explicit ending turn instead uses finishEnd or authorized discard. */
  returnBorrow(
    use: WorkspaceUse | WorkspaceWait,
  ): Readonly<{ kind: 'returned'; parent?: WorkspaceBorrow<View> }> | WorkspaceFault;

  /** §4 Epoch, rewind and rebase. Discard the entire expected pending epoch, not a scope,
   * and supply a replacement view/epoch. Expire waits of the discarded epoch. The caller
   * quiesces and rebinds live logical scopes; Session attributes and durable receipts are
   * outside rewind. A stale right cannot settle. */
  rewind(
    use: WorkspaceUse,
  ): Readonly<{ kind: 'borrowed'; borrow: WorkspaceBorrow<View> }> | WorkspaceFault;

  /** §4 Commit / validated merge. A receipt records only the effects of an acknowledged commit.
   * Validate dependencies of reads as well as write targets, including when a read informed
   * a write to a different key. Merge row, audit and version effects together: DELETE advances
   * the key's version even though the row no longer exists. A conflict preserves the pending
   * epoch. An authorized caller may retry this checkpoint separately; action/attempt replay is
   * receipt/conflict delivery, not another call to this method. Success fences the old view,
   * expires waits in its epoch and returns the receipt even if rebase or delivery fails. */
  commit(request: WorkspaceCommitRequest): WorkspaceCommitOutcome;

  /** §4 Epoch, rewind and rebase and Commit / validated merge. After acknowledging the
   * receipt, exchange its fenced use for the replacement view, including committed versions
   * of deleted keys. Never redo the merge. */
  rebase(
    request: Readonly<{ use: WorkspaceUse; receipt: WorkspaceCommitReceipt }>,
  ): Readonly<{ kind: 'borrowed'; borrow: WorkspaceBorrow<View> }> | WorkspaceFault;

  /** §3 Trial DML; §4 Epoch, rewind and rebase. Host-only synchronous constraint/projection
   * probe, private to the callback and derived from the current manual view. No real writes,
   * guest dispatch, independent side effects or publication. Its data is disposable. */
  trial<T>(
    use: WorkspaceUse,
    probe: (view: TrialView) => T,
  ): Readonly<{ kind: 'probed'; result: T }> | WorkspaceFault;

  /** §4 Independent Session operator. Execute an already classified/authorized command
   * against committed data (including from ownerless startup and the authorized closing turn).
   * Return actual statement results. Reads and refused/uncommitted statements have no
   * receipt; every successful DML has its own durable receipt without settling or dirtying
   * the manual lane. Never report an acknowledged DML as uncommitted on delivery failure.
   * Re-delivery by statement ID does not execute again. Existing authorization and read-only
   * sub-DB rules still apply. */
  executeIndependent(
    request: WorkspaceIndependentRequest<Command>,
  ): WorkspaceIndependentOutcome<Result>;

  /** Probe the current borrow before an explicit editor refresh. No state is settled. */
  isClean?(use: WorkspaceUse): boolean;

  /** §4 Explicit end vs forced discard. Acquire an exclusive ending turn for an existing
   * Session, without starting one or settling an active ordinary turn. Block new ordinary
   * turns. Commit with explicit-end reason; conflict keeps this turn eligible for an authorized
   * checkpoint retry, not a second end attempt. Only after the receipt may the caller run the
   * closing LoginScript with its existing state and independent operator semantics. */
  beginEnd(owner: WorkspaceOwner): WorkspaceAdmission<View>;

  /** §4 Explicit end vs forced discard. Close the ending turn after the closing script
   * (which may report a post-commit diagnostic). Discard any new manual tail, no second merge. */
  finishEnd(use: WorkspaceUse): Readonly<{ kind: 'ended' }> | WorkspaceFault;

  /** §4 Explicit end vs forced discard; §3 permanent faults. Never commit or run a closing
   * script. A host-authorized lifecycle discard fences all rights for only the selected
   * lifetime. Fault cleanup retires the affected turn and its pending work, conditional on
   * the current use (including a committed use still awaiting rebase); a stale fault must
   * not discard a newer or foreign turn. Successful discard expires waits in the discarded
   * epoch; ordinary fault discard permits a new borrow at a fresh epoch. Durable receipts
   * always survive. A validated resume failure before a new use-right is covered by resume. */
  forceDiscard(
    session: WorkspaceSession,
    discard: WorkspaceDiscard,
  ): Readonly<{ kind: 'discarded' }> | WorkspaceFault;
}
