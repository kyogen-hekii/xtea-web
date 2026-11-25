import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { closeDatabase, transaction } from '../../packages/storage/src/sqlite';
import { bindSqlNativeFunctions } from '../../packages/storage/src/sql-native-functions';
import type {
  SessionWorkspacePort,
  WorkspaceAdmission,
  WorkspaceBorrow,
  WorkspaceCommitEffects,
  WorkspaceCommitOutcome,
  WorkspaceCommitReceipt,
  WorkspaceCommitRequest,
  WorkspaceDiscard,
  WorkspaceEpoch,
  WorkspaceIndependentOutcome,
  WorkspaceIndependentReceipt,
  WorkspaceIndependentRequest,
  WorkspaceOwner,
  WorkspaceResume,
  WorkspaceSession,
  WorkspaceStep,
  WorkspaceUse,
  WorkspaceUseRight,
  WorkspaceWait,
  WorkspaceWaitRight,
} from '../../packages/storage/src/application-workspace-port';

type Row = { id: string; value: string };
type Audit = { token: number; id: string; before: string | null; after: string | null };
type Version = { id: string; token: number };
export type TestWorkspaceSnapshot = { rows: Row[]; audit: Audit[]; versions: Version[] };
export type TestWorkspaceCommand =
  | { op: 'put'; id: string; value: string }
  | { op: 'delete'; id: string }
  | { op: 'read' };
type StatementResult = TestWorkspaceSnapshot | { count: number };
export type TestWorkspaceView = {
  snapshot(): TestWorkspaceSnapshot;
  run(command: TestWorkspaceCommand): StatementResult;
  /** Trusted test scope callbacks only (SAVEPOINT, RELEASE, ROLLBACK TO). */
  scope(sql: string): void;
};

type Turn = { owners: string[]; right: WorkspaceUseRight; receipt?: WorkspaceCommitReceipt };
type Session = {
  identity: WorkspaceSession;
  epoch: WorkspaceEpoch;
  db?: DatabaseSync;
  base?: TestWorkspaceSnapshot;
  active?: Turn;
  ending: boolean;
  settledEnd: boolean;
  independent: Map<string, WorkspaceIndependentOutcome<StatementResult>>;
};
type Waiting = { state: Session; epoch: WorkspaceEpoch; owners: string[]; step: WorkspaceStep };

const lost = { kind: 'ownership-lost' } as const;
const dependencyConflict = new Error('fixture dependency conflict');
const fresh = <T>() => Object.freeze({}) as T;

/** SQL integration variant for 2c/3a/4a/4b: one test Session/project and no competing writer.
 * Pending application data stays under a SQLite transaction; a separate connection
 * can observe commits. This does not model production workspace merge or admission. */
export function testApplicationWorkspacePort(
  db: DatabaseSync,
  identity: WorkspaceSession,
  observeScratch?: (scratch: DatabaseSync) => void,
) {
  const calls: string[] = [];
  const turns: string[] = [];
  const commits: WorkspaceCommitRequest[] = [];
  const receipts: WorkspaceCommitReceipt[] = [];
  const conflicts = { remaining: 0 };
  let epoch = fresh<WorkspaceEpoch>();
  let active:
    | { owners: string[]; right: WorkspaceUseRight; receipt?: WorkspaceCommitReceipt }
    | undefined;
  let parked: { owners: string[]; step: WorkspaceStep; retained: WorkspaceWait } | undefined;
  let discarded = false;
  let resumeFailure: Error | undefined;
  let rebaseFailure: Error | undefined;
  let fenced = false;
  const auditCount = () =>
    Number(db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n);
  let baseAudit = auditCount();
  db.exec('BEGIN IMMEDIATE');
  const sameSession = (session: WorkspaceSession) =>
    session.sessionId === identity.sessionId &&
    session.projectId === identity.projectId &&
    session.definitionId === identity.definitionId &&
    session.definitionRevision === identity.definitionRevision;
  const owned = (use: WorkspaceUse) => active?.right === use.right && epoch === use.epoch;
  const admit = (owners: string[]) => {
    const right = fresh<WorkspaceUseRight>();
    active = { right, owners };
    return { kind: 'borrowed', borrow: { right, epoch, view: db } } as const;
  };
  const replace = (owners: string[]) => {
    db.exec('BEGIN IMMEDIATE');
    baseAudit = auditCount();
    epoch = fresh<WorkspaceEpoch>();
    return admit(owners);
  };
  const port: SessionWorkspacePort<DatabaseSync> = {
    borrow(owner, parent) {
      if (fenced) return lost;
      if (!sameSession(owner.session)) return { kind: 'refused', reason: 'foreign' };
      if (discarded) return { kind: 'refused', reason: 'stale' };
      // This fixture resumes the parked turn; it does not cover handing off
      // to another same-Session root during the wait. Later stages own that evidence.
      if (parked || (parent ? !owned(parent) || active?.receipt : active))
        return { kind: 'refused', reason: 'busy' };
      const owners = [...(parent ? active!.owners : []), owner.ownerId];
      const result = !parent && !db.isTransaction ? replace(owners) : admit(owners);
      turns.push('borrow');
      return result;
    },
    wait(use, step) {
      if (!owned(use) || active?.receipt || parked) return lost;
      turns.push('wait');
      calls.push('wait');
      const retained = { wait: fresh<WorkspaceWaitRight>(), epoch };
      parked = { owners: active!.owners, step: { ...step }, retained };
      active = undefined;
      return { kind: 'waiting', retained };
    },
    resume(request) {
      if (fenced) return lost;
      if (!sameSession(request.session)) return { kind: 'refused', reason: 'foreign' };
      if (active) return { kind: 'refused', reason: 'busy' };
      if (
        !parked ||
        request.epoch !== epoch ||
        request.wait !== parked.retained.wait ||
        request.stepId !== parked.step.stepId ||
        request.approvalId !== parked.step.approvalId ||
        request.revision !== parked.step.revision
      )
        return { kind: 'refused', reason: 'stale' };
      if (request.ownerId !== parked.owners.at(-1)) return { kind: 'refused', reason: 'foreign' };
      turns.push('resume');
      calls.push('resume');
      if (resumeFailure) {
        const cause = resumeFailure;
        resumeFailure = undefined;
        // An admitted resume failure confirms old-epoch disposal before it
        // reports `failed`; without that confirmation the fixture stays fenced.
        fenced = true;
        db.exec('ROLLBACK');
        parked = undefined;
        epoch = fresh<WorkspaceEpoch>();
        db.exec('BEGIN IMMEDIATE');
        baseAudit = auditCount();
        fenced = false;
        return { kind: 'failed', cause };
      }
      const owners = parked.owners;
      parked = undefined;
      return admit(owners);
    },
    returnBorrow(use) {
      if ('wait' in use) {
        if (parked?.retained.wait === use.wait && parked.retained.epoch === use.epoch) {
          turns.push('return');
          parked = undefined;
        }
        return { kind: 'returned' };
      }
      if (!owned(use) || active?.receipt) return lost;
      turns.push('return');
      const owners = active!.owners.slice(0, -1);
      active = undefined;
      return { kind: 'returned', parent: owners.length ? admit(owners).borrow : undefined };
    },
    rewind(use) {
      calls.push('rewind');
      if (!owned(use) || active?.receipt) return lost;
      db.exec('ROLLBACK');
      return replace(active!.owners);
    },
    commit({ use, outputIds, ...checkpoint }) {
      calls.push('commit');
      commits.push({ ...checkpoint, use, outputIds });
      if (
        !owned(use) ||
        active?.receipt ||
        active?.owners.at(-1) !== checkpoint.ownerId ||
        !sameSession(checkpoint.session)
      )
        return lost;
      if (conflicts.remaining > 0) {
        conflicts.remaining--;
        return { kind: 'merge-conflict', checkpoint, epoch, reason: 'fixture dependency conflict' };
      }
      const auditRows = auditCount() - baseAudit;
      db.exec('COMMIT');
      const receipt = Object.freeze({
        ...checkpoint,
        epoch,
        id: `sql-receipt-${receipts.length + 1}`,
        auditRows,
        changedRows: auditRows, // Fixture placeholder, not an independent row count.
        revision: String(baseAudit + auditRows),
        outputIds,
      });
      receipts.push(receipt);
      active.receipt = receipt;
      return { kind: 'committed', receipt };
    },
    rebase({ use, receipt }) {
      calls.push('rebase');
      if (!owned(use) || active?.receipt !== receipt) return lost;
      if (rebaseFailure) {
        const cause = rebaseFailure;
        rebaseFailure = undefined;
        // COMMIT was acknowledged. Only the replacement view failed; leave
        // the committed use for the coordinator's conditional fault cleanup.
        return { kind: 'failed', cause };
      }
      return replace(active.owners);
    },
    trial(use, probe) {
      calls.push('trial');
      if (!owned(use) || active?.receipt) return lost;
      // serialize() sees this use-right's pending pages (including DDL). A
      // WAL-mode file header needs a rollback-mode copy to be self-contained.
      const image = Buffer.from((db as DatabaseSync & { serialize(): Uint8Array }).serialize());
      if (image[18] === 2 && image[19] === 2) image[18] = image[19] = 1;
      const scratch = new DatabaseSync(':memory:') as DatabaseSync & {
        deserialize(image: Uint8Array): void;
      };
      try {
        scratch.deserialize(image);
        bindSqlNativeFunctions(scratch);
        scratch.exec('BEGIN');
        const result = probe(scratch);
        if (result instanceof Promise) throw new Error('Asynchronous application trial probe.');
        observeScratch?.(scratch);
        return { kind: 'probed', result };
      } finally {
        closeDatabase(scratch);
      }
    },
    forceDiscard(session, discard) {
      if (!sameSession(session) || (discard.kind === 'fault' && !owned(discard.use))) return lost;
      calls.push('discard');
      if (db.isTransaction) db.exec('ROLLBACK');
      active = parked = undefined;
      if (discard.kind === 'lifecycle') discarded = true;
      epoch = fresh<WorkspaceEpoch>();
      return { kind: 'discarded' };
    },
    executeIndependent: () => lost,
    beginEnd: () => lost,
    finishEnd: () => lost,
  };
  return {
    port,
    calls,
    turns,
    commits,
    receipts,
    conflicts,
    expireWait({ discard = false } = {}) {
      if (!parked) throw new Error('Expected a parked fixture turn.');
      if (discard) {
        db.exec('ROLLBACK');
        parked = undefined;
      }
      epoch = fresh<WorkspaceEpoch>();
    },
    failNextResume(cause: Error) {
      resumeFailure = cause;
    },
    failNextRebase(cause: Error) {
      rebaseFailure = cause;
    },
    borrowers() {
      return { active: [...(active?.owners ?? [])], parked: [...(parked?.owners ?? [])] };
    },
  };
}

const schema = `
  CREATE TABLE item(id TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  CREATE TABLE xtea_app_audit(token INTEGER PRIMARY KEY, id TEXT NOT NULL, before TEXT, after TEXT) STRICT;
  CREATE TABLE xtea_app_versions(id TEXT PRIMARY KEY, token INTEGER NOT NULL) STRICT;
  CREATE TABLE constraint_parent (id INTEGER PRIMARY KEY);
  CREATE TABLE deferred_failure (id INTEGER REFERENCES constraint_parent(id) DEFERRABLE INITIALLY DEFERRED);
`;

function snapshot(db: DatabaseSync): TestWorkspaceSnapshot {
  return {
    rows: db.prepare('SELECT id, value FROM item ORDER BY id').all() as Row[],
    audit: db
      .prepare('SELECT token, id, before, after FROM xtea_app_audit ORDER BY token')
      .all() as Audit[],
    versions: db.prepare('SELECT id, token FROM xtea_app_versions ORDER BY id').all() as Version[],
  };
}
function setRow(db: DatabaseSync, id: string, value: string | undefined) {
  if (value === undefined) db.prepare('DELETE FROM item WHERE id = ?').run(id);
  else db.prepare('INSERT OR REPLACE INTO item VALUES (?, ?)').run(id, value);
}
function setVersion(db: DatabaseSync, id: string, token: number) {
  db.prepare('INSERT OR REPLACE INTO xtea_app_versions VALUES (?, ?)').run(id, token);
}
function addAudit(db: DatabaseSync, audit: Audit) {
  db.prepare('INSERT INTO xtea_app_audit VALUES (?, ?, ?, ?)').run(
    audit.token,
    audit.id,
    audit.before,
    audit.after,
  );
}
function image(source: TestWorkspaceSnapshot) {
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  for (const row of source.rows) setRow(db, row.id, row.value);
  for (const version of source.versions) setVersion(db, version.id, version.token);
  for (const audit of source.audit) addAudit(db, audit);
  db.exec('BEGIN');
  return db;
}
function execute(
  db: DatabaseSync,
  command: TestWorkspaceCommand,
  token: () => number,
): StatementResult {
  if (command.op === 'read') return snapshot(db);
  const before = db.prepare('SELECT value FROM item WHERE id = ?').get(command.id)?.value as
    | string
    | undefined;
  const after = command.op === 'put' ? command.value : undefined;
  if (before === undefined && after === undefined) return { count: 0 };
  const version = token();
  setRow(db, command.id, after);
  // DELETE advances the key's version even though no business row survives.
  setVersion(db, command.id, version);
  addAudit(db, { token: version, id: command.id, before: before ?? null, after: after ?? null });
  return { count: 1 };
}

/** Test-only adapter for a single fixture table, not a workspace engine. It
 * matches presented wait identities/revisions and validates touched write keys;
 * it does not revalidate current offers or track read dependencies. A read of P
 * followed by a write to B can merge even if a different Session changed P.
 * Rows, audits and versions are observed from a separate committed connection. */
export class TestSessionWorkspacePort implements SessionWorkspacePort<
  TestWorkspaceView,
  TestWorkspaceCommand,
  StatementResult
> {
  #dir = mkdtempSync(join(tmpdir(), 'xtea-workspace-test-'));
  #main = new DatabaseSync(join(this.#dir, 'committed.db'));
  #observer = new DatabaseSync(join(this.#dir, 'committed.db'), { readOnly: true });
  #sessions = new Map<string, Session>();
  #rights = new WeakMap<WorkspaceUseRight, Session>();
  #waiting = new Map<WorkspaceWaitRight, Waiting>();
  #token = 0;
  #receipt = 0;
  readonly calls: string[] = [];
  readonly commits: WorkspaceCommitRequest[] = [];
  readonly receipts: (WorkspaceCommitReceipt | WorkspaceIndependentReceipt)[] = [];
  forcedConflicts = 0;
  failCommit = false;
  failRebase = false;
  failRewind = false;
  failResume = false;

  constructor() {
    this.#main.exec(schema);
  }

  create(identity: WorkspaceSession) {
    if (this.#sessions.has(identity.sessionId)) throw new Error('Duplicate fixture Session.');
    this.#sessions.set(identity.sessionId, {
      identity: { ...identity },
      epoch: fresh<WorkspaceEpoch>(),
      ending: false,
      settledEnd: false,
      independent: new Map(),
    });
  }

  close() {
    for (const state of this.#sessions.values()) if (state.db) closeDatabase(state.db);
    this.#observer.close();
    this.#main.close();
    rmSync(this.#dir, { recursive: true, force: true });
  }

  committed() {
    return snapshot(this.#observer);
  }

  /** Harness evidence only: never an application data path or admission bypass. */
  pending(identity: WorkspaceSession) {
    const db = this.#session(identity)?.db;
    return db && snapshot(db);
  }

  borrow(owner: WorkspaceOwner, parent?: WorkspaceUse): WorkspaceAdmission<TestWorkspaceView> {
    this.calls.push('borrow');
    const state = this.#session(owner.session);
    if (!state) return { kind: 'refused', reason: 'missing' };
    if (parent) {
      if (this.#owned(parent) !== state) return lost;
      return this.#admit(state, [...state.active!.owners, owner.ownerId]);
    }
    if (state.ending) return { kind: 'refused', reason: 'ending' };
    if (state.active) return { kind: 'refused', reason: 'busy' };
    return this.#admit(state, [owner.ownerId]);
  }

  wait(use: WorkspaceUse, step: WorkspaceStep) {
    this.calls.push('wait');
    const state = this.#owned(use);
    if (!state) return lost;
    const wait = fresh<WorkspaceWaitRight>();
    this.#waiting.set(wait, {
      state,
      step: { ...step },
      epoch: state.epoch,
      owners: state.active!.owners,
    });
    state.active = undefined;
    return { kind: 'waiting', retained: { wait, epoch: state.epoch } } as const;
  }

  resume(request: WorkspaceResume): WorkspaceAdmission<TestWorkspaceView> {
    this.calls.push('resume');
    const parked = this.#waiting.get(request.wait);
    if (!parked) return { kind: 'refused', reason: 'stale' };
    const { state, owners, epoch, step } = parked;
    if (this.#session(request.session) !== state || owners.at(-1) !== request.ownerId)
      return { kind: 'refused', reason: 'foreign' };
    if (
      request.epoch !== epoch ||
      state.epoch !== epoch ||
      request.stepId !== step.stepId ||
      request.approvalId !== step.approvalId ||
      request.revision !== step.revision
    )
      return { kind: 'refused', reason: 'stale' };
    if (state.active) return { kind: 'refused', reason: 'busy' };
    if (this.failResume) {
      this.failResume = false;
      // Fault after validation, before issuing a use-right. A returned failure
      // confirms that this epoch and all of its waits have already been discarded.
      this.#discard(state, state.ending);
      return { kind: 'failed', cause: new Error('injected resume failure') };
    }
    this.#waiting.delete(request.wait);
    return this.#admit(state, owners);
  }

  returnBorrow(use: WorkspaceUse | WorkspaceWait) {
    this.calls.push('return');
    if ('wait' in use) {
      const parked = this.#waiting.get(use.wait);
      if (!parked) return { kind: 'returned' } as const; // consumed or expired
      if (parked.epoch !== use.epoch || parked.state.ending) return lost;
      this.#waiting.delete(use.wait);
      return { kind: 'returned' } as const;
    }
    const state = this.#owned(use);
    if (!state) return lost;
    const owners = state.active!.owners.slice(0, -1);
    if (!owners.length && state.ending) return lost;
    state.active = undefined;
    return {
      kind: 'returned',
      parent: owners.length ? this.#issue(state, owners) : undefined,
    } as const;
  }

  rewind(use: WorkspaceUse) {
    this.calls.push('rewind');
    const state = this.#owned(use);
    if (!state) return lost;
    if (this.failRewind)
      return { kind: 'failed', cause: new Error('injected rewind failure') } as const;
    return this.#replace(state);
  }

  commit(request: WorkspaceCommitRequest): WorkspaceCommitOutcome {
    this.calls.push('commit');
    this.commits.push(request);
    const { use, outputIds, ...checkpoint } = request;
    const state = this.#owned(use);
    if (
      !state ||
      state !== this.#session(checkpoint.session) ||
      state.active!.owners.at(-1) !== checkpoint.ownerId
    )
      return lost;
    if ((state.ending && !state.settledEnd) !== (checkpoint.reason === 'explicit-end')) return lost;
    const base = state.base!;
    const local = snapshot(state.db!);
    const baseTokens = new Set(base.audit.map((entry) => entry.token));
    const delta = local.audit.filter((entry) => !baseTokens.has(entry.token));
    const touched = new Set(delta.map((entry) => entry.id));
    try {
      const effects = transaction(this.#main, () => {
        const main = snapshot(this.#main);
        const version = (view: TestWorkspaceSnapshot, id: string) =>
          view.versions.find((row) => row.id === id)?.token;
        if (
          this.forcedConflicts > 0 ||
          [...touched].some((id) => version(base, id) !== version(main, id))
        ) {
          if (this.forcedConflicts) this.forcedConflicts--;
          throw dependencyConflict;
        }
        for (const id of touched) {
          setRow(this.#main, id, local.rows.find((row) => row.id === id)?.value);
          setVersion(this.#main, id, version(local, id)!);
        }
        for (const row of delta) addAudit(this.#main, row);
        if (this.failCommit) {
          this.failCommit = false;
          this.#main.exec('INSERT INTO deferred_failure VALUES (1)');
        }
        return this.#effects(delta.length, outputIds);
      });
      const receipt = Object.freeze({
        ...checkpoint,
        ...effects,
        id: this.#id(),
        epoch: use.epoch,
      });
      this.receipts.push(receipt);
      state.active!.receipt = receipt;
      this.#expireWaits(state);
      if (checkpoint.reason === 'explicit-end') state.settledEnd = true;
      return { kind: 'committed', receipt };
    } catch (cause) {
      if (cause === dependencyConflict)
        return {
          kind: 'merge-conflict',
          checkpoint,
          epoch: use.epoch,
          reason: dependencyConflict.message,
        };
      return { kind: 'failed', cause };
    }
  }

  rebase({ use, receipt }: { use: WorkspaceUse; receipt: WorkspaceCommitReceipt }) {
    this.calls.push('rebase');
    const state = this.#owned(use, true);
    if (!state || state.active!.receipt !== receipt) return lost;
    if (this.failRebase)
      return { kind: 'failed', cause: new Error('injected rebase failure') } as const;
    return this.#replace(state);
  }

  trial<T>(use: WorkspaceUse, probe: (view: TestWorkspaceView) => T) {
    this.calls.push('trial');
    const state = this.#owned(use);
    if (!state) return lost;
    const db = image(snapshot(state.db!));
    let token = this.#token;
    try {
      const result = probe(
        this.#view(
          () => db,
          () => ++token,
        ),
      );
      if (result instanceof Promise) throw new Error('Asynchronous trial probe.');
      return { kind: 'probed', result } as const;
    } catch (cause) {
      return { kind: 'failed', cause } as const;
    } finally {
      closeDatabase(db);
    }
  }

  executeIndependent(
    request: WorkspaceIndependentRequest<TestWorkspaceCommand>,
  ): WorkspaceIndependentOutcome<StatementResult> {
    this.calls.push('independent');
    const { session, origin, command, statementId } = request;
    const state = this.#session(session);
    if (!state) return { kind: 'refused', reason: 'missing' };
    if (origin.kind === 'owner') {
      if (state !== this.#owned(origin.use) || state.active!.owners.at(-1) !== origin.ownerId)
        return lost;
      if (state.ending && !state.settledEnd) return { kind: 'refused', reason: 'ending' };
    } else if (state.ending || state.active)
      return { kind: 'refused', reason: state.ending ? 'ending' : 'busy' };
    const previous = state.independent.get(statementId);
    if (previous) return previous;
    try {
      let execution: WorkspaceIndependentOutcome<StatementResult>;
      if (command.op === 'read') execution = { kind: 'executed', result: this.committed() };
      else {
        const { result, effects } = transaction(this.#main, () => {
          const result = execute(this.#main, command, () => ++this.#token) as { count: number };
          return { result, effects: this.#effects(result.count, []) };
        });
        const receipt = Object.freeze({ ...effects, session, statementId, id: this.#id() });
        this.receipts.push(receipt);
        execution = { kind: 'executed', result, receipt };
      }
      state.independent.set(statementId, execution);
      return execution;
    } catch (cause) {
      return { kind: 'failed', cause };
    }
  }

  beginEnd(owner: WorkspaceOwner): WorkspaceAdmission<TestWorkspaceView> {
    this.calls.push('begin-end');
    const state = this.#session(owner.session);
    if (!state) return { kind: 'refused', reason: 'missing' };
    if (state.ending) return { kind: 'refused', reason: 'ending' };
    if (state.active || [...this.#waiting.values()].some((wait) => wait.state === state))
      return { kind: 'refused', reason: 'busy' };
    state.ending = true;
    return this.#admit(state, [owner.ownerId]);
  }

  finishEnd(use: WorkspaceUse) {
    this.calls.push('finish-end');
    const state = this.#owned(use);
    if (!state?.ending || !state.settledEnd || state.active!.owners.length !== 1) return lost;
    this.#discard(state, true);
    return { kind: 'ended' } as const;
  }

  forceDiscard(identity: WorkspaceSession, discard: WorkspaceDiscard) {
    this.calls.push(discard.kind === 'fault' ? 'discard-fault' : 'discard-lifecycle');
    const state = this.#session(identity);
    if (discard.kind === 'fault' && (!state || state !== this.#owned(discard.use, true)))
      return lost;
    if (state) this.#discard(state, discard.kind !== 'fault' || state.ending);
    return { kind: 'discarded' } as const;
  }

  #session(identity: WorkspaceSession) {
    const state = this.#sessions.get(identity.sessionId);
    if (
      state?.identity.projectId === identity.projectId &&
      state.identity.definitionId === identity.definitionId &&
      state.identity.definitionRevision === identity.definitionRevision
    )
      return state;
  }

  #owned(use: WorkspaceUse, includeCommitted = false) {
    const state = this.#rights.get(use.right);
    if (
      state?.active?.right === use.right &&
      state.epoch === use.epoch &&
      (includeCommitted || !state.active.receipt)
    )
      return state;
  }

  #admit(state: Session, owners: string[]) {
    return { kind: 'borrowed', borrow: this.#issue(state, owners) } as const;
  }

  #issue(state: Session, owners: string[]): WorkspaceBorrow<TestWorkspaceView> {
    if (!state.db) {
      state.base = this.committed();
      state.db = image(state.base);
    }
    const right = fresh<WorkspaceUseRight>();
    const use = { right, epoch: state.epoch };
    state.active = { right, owners };
    this.#rights.set(right, state);
    return {
      ...use,
      view: this.#view(
        () => {
          if (!this.#owned(use)) throw new Error('Stale fixture workspace view.');
          return state.db!;
        },
        () => ++this.#token,
      ),
    };
  }

  #view(db: () => DatabaseSync, token: () => number): TestWorkspaceView {
    return {
      snapshot: () => snapshot(db()),
      run: (command) => execute(db(), command, token),
      scope: (sql) => db().exec(sql),
    };
  }

  #replace(state: Session) {
    const owners = state.active!.owners;
    closeDatabase(state.db!);
    state.db = undefined;
    state.epoch = fresh<WorkspaceEpoch>();
    this.#expireWaits(state);
    return this.#admit(state, owners);
  }

  #discard(state: Session, remove: boolean) {
    const db = state.db;
    state.db = state.active = state.base = undefined;
    state.epoch = fresh<WorkspaceEpoch>();
    this.#expireWaits(state);
    try {
      if (db) closeDatabase(db);
    } catch (cause) {
      // An unconfirmed discard cannot make this workspace borrowable again.
      this.#sessions.delete(state.identity.sessionId);
      throw cause;
    }
    if (remove) this.#sessions.delete(state.identity.sessionId);
  }

  #expireWaits(state: Session) {
    for (const [right, pending] of this.#waiting)
      if (pending.state === state) this.#waiting.delete(right);
  }

  #id() {
    return `receipt-${++this.#receipt}`;
  }

  #effects(count: number, outputIds: readonly string[]): WorkspaceCommitEffects {
    return {
      changedRows: count,
      auditRows: count,
      revision: String(
        this.#main.prepare('SELECT COUNT(*) AS count FROM xtea_app_audit').get()!.count,
      ),
      outputIds: Object.freeze([...outputIds]),
    };
  }
}
