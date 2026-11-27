import type { DatabaseSync } from 'node:sqlite';
import { beginNumberingPreview, withTrialNumbering } from './numbering-journal';
import { StorageError, isTerminalHostError, terminalHostError } from './errors';
import { authorizeConnection } from './connection-authorization';
import { credentialSqlDecision, credentialSqlRules, withSqlPolicy } from './connection-sql-policy';
import type {
  ApplicationTransactionCoordinator,
  TransactionOwner,
} from './application-transaction-coordinator';

/** Shared by every VM borrowing this connection, including synchronous guest
 * getters evaluated while an async frame is reconciling failed work. */
const previews = new WeakMap<DatabaseSync, number>();
const provisionalRowAdmissions = new WeakSet<DatabaseSync>();

/** The initial retained BC is a real rule turn, not serialization or a trial.
 * It can mutate its own SQL scope but cannot settle the shared transaction. */
export function isProvisionalRowAdmission(db: DatabaseSync) {
  return provisionalRowAdmissions.has(db) && previews.get(db) === 1;
}
const rejectedWriteTails = new WeakSet<DatabaseSync>();

export function isTransactionCheckpointProhibited(db: DatabaseSync) {
  return previews.has(db);
}

export function assertTransactionCheckpointAllowed(db: DatabaseSync) {
  if (rejectedWriteTails.has(db))
    throw terminalHostError(
      new Error('データベースで拒否された更新の途中では取引を確定・取消できません。'),
    );
  if (isTransactionCheckpointProhibited(db))
    throw new Error('入力確認中・失敗回復中は共有取引を確定できません。取消もできません。');
}

/** Checkpoints cannot originate in synchronous host serialization, even when
 * a normal turn permits other getter side effects. This also encloses fatal
 * recovery/map export in record/header frames, not just aggregate retry. */
export function beginCheckpointProhibition(db: DatabaseSync) {
  previews.set(db, (previews.get(db) ?? 0) + 1);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const depth = previews.get(db)! - 1;
    if (depth) previews.set(db, depth);
    else previews.delete(db);
  };
}

/** The post-rejection tail remains rollback-owned even if a rule catches the refusal. */
export function beginRejectedWriteTail(db: DatabaseSync) {
  const end = beginCheckpointProhibition(db);
  rejectedWriteTails.add(db);
  return () => {
    rejectedWriteTails.delete(db);
    end();
  };
}

/** Speculative rule/recovery work owns both dry numbering and checkpoint
 * prohibition. The disposer must enclose serialization as well as rule execution. */
export function beginTransactionPreview(
  db: DatabaseSync,
  numbering: 'mirror' | 'reversible' | 'row-admission' = 'mirror',
) {
  const endNumbering = beginNumberingPreview(
    db,
    numbering === 'row-admission' ? 'reversible' : numbering,
  );
  const endCheckpoints = beginCheckpointProhibition(db);
  const admission = numbering === 'row-admission' && previews.get(db) === 1;
  if (admission) provisionalRowAdmissions.add(db);
  let active = true;
  return (restore?: boolean) => {
    if (!active) return;
    active = false;
    try {
      endNumbering(restore);
    } finally {
      if (admission) provisionalRowAdmissions.delete(db);
      endCheckpoints();
    }
  };
}

/** A real retained CHECK does not enter the legacy transaction preview. Its
 * recovery/offer work alone is synchronous and uses the registered projection. */
export function projectRetainedCheck<T>(
  db: DatabaseSync,
  projection: { run: <Value>(work: () => Value) => Value },
  work: () => T,
): T {
  const end = beginCheckpointProhibition(db);
  try {
    return projection.run(work);
  } finally {
    end();
  }
}

const staleTrial = Object.freeze({ kind: 'refused', reason: 'stale' } as const);
const validatedTrial = Object.freeze({ kind: 'validated' } as const);
const trialRejection = (error: unknown) =>
  !isTerminalHostError(error) &&
  error instanceof StorageError &&
  (error.status === 409 || error.status === 422)
    ? ({ kind: 'rejected', error } as const)
    : undefined;

/** Private, synchronous pre-dispatch lane. Callbacks are host validators/SQL generators
 * over detached data, never RuleExecution, guest continuations or publication callbacks. */
export function bindTransactionTrial<Command, Result, Validated>(
  tx: ApplicationTransactionCoordinator<DatabaseSync, Command, Result>,
  owner: TransactionOwner,
  validate: (db: DatabaseSync) => Validated,
  probe: (scratch: DatabaseSync, data: Validated) => void,
) {
  const epoch = tx.activeEpoch(owner);
  if (!epoch) throw new Error('No active owner for transaction trial.');
  const { definitionId, definitionRevision } = tx.session;
  const run = (probeConstraints: boolean) => {
    if (tx.activeEpoch(owner) !== epoch) return staleTrial;
    let source: DatabaseSync | undefined;
    try {
      const validation = tx.manual(owner, (db) => {
        source = db;
        authorizeConnection(db);
        const active = db.prepare('SELECT active, document FROM xtea_application WHERE id=1').get();
        if (active?.document !== definitionId || active.active !== definitionRevision)
          return staleTrial;
        let data: Validated;
        try {
          data = validate(db);
        } catch (error) {
          const rejection = trialRejection(error);
          if (rejection) return rejection;
          throw error;
        }
        if (data instanceof Promise) throw new Error('Asynchronous draft validation.');
        return {
          kind: 'current',
          data,
          file: db.location(),
          credentials: credentialSqlRules(db),
        } as const;
      });
      if (validation.kind !== 'current') return validation;
      if (!probeConstraints) return validatedTrial;
      // Only a real SQLite constraint probe needs a scratch image. Never run
      // generated statements under a savepoint in the manual transaction.
      const outcome = tx.trial(owner, (scratch) => {
        if (
          scratch === source ||
          (validation.file !== null && validation.file === scratch.location())
        )
          throw new Error('The trial port returned the manual database.');
        const end = beginCheckpointProhibition(scratch);
        try {
          withSqlPolicy(
            scratch,
            (code, table, column, schema) =>
              credentialSqlDecision(validation.credentials, code, table, column, schema),
            () => withTrialNumbering(scratch, () => probe(scratch, validation.data)),
          );
          return validatedTrial;
        } catch (error) {
          const rejection = trialRejection(error);
          if (rejection) return rejection;
          throw error;
        } finally {
          end();
        }
      });
      return outcome.kind === 'probed' ? outcome.result : outcome;
    } catch (error) {
      return tx.failOwner(owner, { kind: 'failed', cause: error });
    }
  };
  return Object.freeze({ validate: () => run(false), probeConstraints: () => run(true) });
}
