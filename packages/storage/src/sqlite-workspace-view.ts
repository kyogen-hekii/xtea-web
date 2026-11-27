import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import type { ModelTable } from '@xtea/model';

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
  sql?: boolean,
) => T;

const workspaceSqlTurn = Symbol('synchronous workspace SQL turn');
const workspaceReadOne = Symbol('reusable workspace point read');
type ReadOne = (
  sql: string,
  params: SQLInputValue[],
  bigints: boolean,
) => ReturnType<StatementSync['get']>;

/** A generated one-row read can reuse its statement, but never its result or
 * the authorizer that admitted it. No cursor crosses this call. */
export function readOne(
  db: DatabaseSync,
  sql: string,
  params: SQLInputValue[] = [],
  bigints = false,
) {
  const cached = (db as DatabaseSync & { [workspaceReadOne]?: ReadOne })[workspaceReadOne];
  if (cached) return cached(sql, params, bigints);
  const statement = db.prepare(sql);
  if (bigints) statement.setReadBigInts(true);
  return statement.get(...params);
}
export function withWorkspaceSqlTurn<T>(db: DatabaseSync, work: () => T): T {
  const run = (db as DatabaseSync & { [workspaceSqlTurn]?: <R>(work: () => R) => R })[
    workspaceSqlTurn
  ];
  return run ? run(work) : work();
}

export const workspaceReadDependency = Symbol('workspace read dependency');
export const workspaceHistoryAppend = Symbol('workspace host history append');
type WorkspaceRead = <T>(
  table: ModelTable,
  where: string,
  params: SQLInputValue[],
  operation: () => T,
) => T;

export function withWorkspaceReadDependency<T>(
  db: DatabaseSync,
  table: ModelTable,
  where: string,
  params: SQLInputValue[],
  operation: () => T,
) {
  const track = (db as DatabaseSync & { [workspaceReadDependency]?: WorkspaceRead })[
    workspaceReadDependency
  ];
  return track ? track(table, where, params, operation) : operation();
}

type WorkspaceHistoryAppend = <T>(operation: () => T) => T;
const workspaceHistoryAppends = new WeakMap<DatabaseSync, WorkspaceHistoryAppend>();
export function bindWorkspaceHistoryAppend(db: DatabaseSync, append: WorkspaceHistoryAppend) {
  workspaceHistoryAppends.set(db, append);
}

export function withWorkspaceHistoryAppend<T>(db: DatabaseSync, operation: () => T) {
  const append =
    workspaceHistoryAppends.get(db) ??
    (db as DatabaseSync & { [workspaceHistoryAppend]?: WorkspaceHistoryAppend })[
      workspaceHistoryAppend
    ];
  return append ? append(operation) : operation();
}

// Exact host writes only. Version rows are validated per key; history is append-only.
const fixedMetadata = new Set([
  'PRAGMA database_list',
  'PRAGMA function_list',
  'PRAGMA data_version',
  'PRAGMA page_count',
  'PRAGMA page_size',
  'SELECT total_changes() AS n',
  'SELECT table_id, physical FROM xtea_table_bindings WHERE document = ?',
  'SELECT physical,definition FROM xtea_table_bindings WHERE document = ? AND table_id = ?',
  'SELECT definition FROM xtea_table_bindings WHERE document=? AND table_id=?',
  "SELECT 1 FROM sqlite_schema WHERE name='xtea_sql_context_versions'",
  "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?",
  "SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?",
  'INSERT INTO xtea_app_versions VALUES (?, ?, ?, ?) ON CONFLICT(document,table_id,record_key) DO UPDATE SET token=excluded.token',
  'INSERT INTO xtea_app_history VALUES (?, ?, ?, ?, ?, ?, ?)',
]);

/** Trusted host SQL only. Statements and lazy iterators carry the borrow too. No method
 * hands out the backing connection or lets a borrower settle the physical transaction. */
export function borrowedDatabase<Extras extends object>(
  access: NativeAccess,
  extras: Extras,
  hold: <T>(work: () => T) => T,
) {
  let policy: Authorizer = null;
  const run = <T>(work: (db: DatabaseSync) => T, untracked = false, sql = true) =>
    access(policy, work, untracked, sql);
  const pointReads = new Map<string, StatementSync>();
  const readOne: ReadOne = (sql, params, bigints) =>
    run((db) => {
      const key = (bigints ? '1' : '0') + sql;
      let statement = pointReads.get(key);
      pointReads.delete(key); // A nested call (e.g. a SQL function) cannot reuse a live statement.
      if (!statement) {
        statement = db.prepare(sql);
        if (bigints) statement.setReadBigInts(true);
      }
      try {
        return statement.get(...params);
      } finally {
        if (pointReads.size >= 32) pointReads.delete(pointReads.keys().next().value!);
        pointReads.set(key, statement);
      }
    }, !fixedMetadata.has(sql));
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
        const value = run(() => Reflect.get(target, name, target), false, false);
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
        if (name === workspaceSqlTurn) return hold;
        if (name === workspaceReadOne) return readOne;
        if (Object.hasOwn(extras, name)) return Reflect.get(extras, name);
        switch (name) {
          case 'prepare':
            return (sql: string) => {
              const untracked = !fixedMetadata.has(sql);
              return wrapStatement(run((db) => db.prepare(sql), untracked));
            };
          case 'exec':
            return (sql: string) => run((db) => db.exec(sql), true);
          case 'isTransaction':
            return run((db) => db.isTransaction, false, false);
          case 'isOpen':
            return run((db) => db.isOpen, false, false);
          case 'location':
            return () => run(() => null, false, false);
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
