import { DatabaseSync, type StatementSync } from 'node:sqlite';

const accounting = new WeakMap<DatabaseSync, () => bigint>();
export function bindWorkspaceAccounting(db: DatabaseSync, count: () => bigint) {
  accounting.set(db, count);
}
export function hasWorkspaceAccounting(db: DatabaseSync) {
  return accounting.has(db);
}
export function workspaceAccounting(db: DatabaseSync) {
  return accounting.get(db)?.() ?? 0n;
}

type Authorizer = Parameters<DatabaseSync['setAuthorizer']>[0];
export type NativeAccess = <T>(
  policy: Authorizer,
  work: (db: DatabaseSync) => T,
  untracked: boolean,
  sql?: string,
) => T;
export const workspaceBoundedOperatorRead = Symbol('workspace bounded Operator read');
export type WorkspaceBoundedOperatorRead = <T>(sql: string, run: () => T) => T;
export const workspaceRecordVersionRead = Symbol('workspace record version read');
export type WorkspaceRecordVersionRead = <T>(tableId: string, key: string, run: () => T) => T;

// Exact host probes only. These inspect connection-local state, resource limits,
// or the binding catalog already checked at merge. Never infer metadata from a SQL prefix.
const fixedMetadata = new Set([
  'PRAGMA database_list',
  'PRAGMA function_list',
  'PRAGMA data_version',
  'PRAGMA page_count',
  'PRAGMA page_size',
  'SELECT table_id, physical FROM xtea_table_bindings WHERE document = ?',
  'SELECT physical,definition FROM xtea_table_bindings WHERE document = ? AND table_id = ?',
  "SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?",
]);

/** Trusted host SQL only. Statements and lazy iterators carry the borrow too. No method
 * hands out the backing connection or lets a borrower settle the physical transaction. */
export function borrowedDatabase<Extras extends object>(access: NativeAccess, extras: Extras) {
  let policy: Authorizer = null;
  const run = <T>(work: (db: DatabaseSync) => T, untracked = false, sql?: string) =>
    access(policy, work, untracked, sql);
  const wrapStatement = (statement: StatementSync) =>
    new Proxy(statement, {
      get(target, name) {
        if (name === 'iterate') {
          return (...args: Parameters<StatementSync['iterate']>) => {
            const iterator = run(() => target.iterate(...args));
            return (function* () {
              try {
                for (;;) {
                  const next = run(() => iterator.next());
                  if (next.done) break;
                  yield next.value;
                }
              } finally {
                iterator.return?.();
              }
            })();
          };
        }
        if (
          ![
            'sourceSQL',
            'expandedSQL',
            'all',
            'get',
            'run',
            'columns',
            'setReadBigInts',
            'setReturnArrays',
            'setAllowBareNamedParameters',
            'setAllowUnknownNamedParameters',
          ].includes(String(name))
        )
          throw new Error('Unsupported borrowed statement operation: ' + String(name));
        const value = run(() => Reflect.get(target, name, target));
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => run(() => Reflect.apply(value, target, args));
      },
    });
  // Explicitly enumerate capabilities: new Node methods must not accidentally acquire
  // opening/closing, file access, session-extension or transaction-control authority.
  return new Proxy(
    Object.freeze(Object.assign(Object.create(DatabaseSync.prototype), extras)) as DatabaseSync &
      Extras,
    {
      get(_target, name) {
        if (Object.hasOwn(extras, name)) return Reflect.get(extras, name);
        switch (name) {
          case 'prepare':
            return (sql: string) =>
              wrapStatement(run((db) => db.prepare(sql), !fixedMetadata.has(sql), sql));
          case 'exec':
            return (sql: string) => run((db) => db.exec(sql), true, sql);
          case 'isTransaction':
            return run((db) => db.isTransaction);
          case 'isOpen':
            return run((db) => db.isOpen);
          case 'location':
            return () => run(() => null);
          case 'setAuthorizer':
            return (next: Authorizer) => {
              run(() => {
                policy = next;
              });
            };
          case 'serialize':
            return (schema?: string) =>
              run(
                (db) =>
                  (db as DatabaseSync & { serialize(schema?: string): Uint8Array }).serialize(
                    schema,
                  ),
                true,
              );
          case 'function':
          case 'aggregate':
            return (id: string, ...args: unknown[]) =>
              run((db) => {
                if (id.toLowerCase().startsWith('xtea_workspace_'))
                  throw new Error('Reserved workspace function.');
                return Reflect.apply(db[name], db, [id, ...args]);
              });
          default:
            throw new Error('Unsupported borrowed database operation: ' + String(name));
        }
      },
    },
  );
}
