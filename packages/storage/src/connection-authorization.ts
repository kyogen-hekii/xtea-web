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
