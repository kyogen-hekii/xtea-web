import type { DatabaseSync } from 'node:sqlite';

/** Host-only connection barrier, shared by ordinary commits and the independent
 * durable numbering journal. Definitions and request data never install it. */
const guards = new WeakMap<DatabaseSync, () => void>();
export function bindTransactionGuard(db: DatabaseSync, guard?: () => void) {
  if (guard) guards.set(db, guard);
  else guards.delete(db);
}
export function extendTransactionGuard(db: DatabaseSync, guard: () => void) {
  const previous = guards.get(db);
  const combined = () => {
    previous?.();
    guard();
  };
  guards.set(db, combined);
  return () => {
    if (guards.get(db) === combined) bindTransactionGuard(db, previous);
  };
}
export function authorizeConnection(db: DatabaseSync) {
  guards.get(db)?.();
}

// Trusted generated read/serialization only. A scope ends before the engine
// calls or awaits a rule body. Dispatch, effects and publication keep the
// ordinary fresh authorizeConnection path even inside one of these scopes.
let generatedReadChecks: Set<() => void> | undefined;
export function withGeneratedReadAuthorization<T>(work: () => T): T {
  if (generatedReadChecks) return work();
  generatedReadChecks = new Set();
  try {
    return work();
  } finally {
    generatedReadChecks = undefined;
  }
}
export function authorizeGeneratedRead(guard: () => void) {
  const checks = generatedReadChecks;
  if (checks?.has(guard)) return;
  guard();
  checks?.add(guard);
}
export function authorizeGeneratedConnectionRead(db: DatabaseSync) {
  const guard = guards.get(db);
  if (guard) authorizeGeneratedRead(guard);
}
