import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { DatabaseSync, constants, type SQLInputValue, type SQLOutputValue } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { primaryKey, type ModelDocument, type ModelTable, type RecordValues } from '@xtea/model';
import { activeApplication, physicalTable, quoteIdentifier as q } from './application-store';
import {
  bindRuntimeOperatorStatements,
  consumeOperatorStatement,
  executeOperatorStatement,
  executeTableOperator,
  independentOperatorReplay,
  operatorStatementTurn,
  type OperatorReplay,
  type OperatorRequest,
} from './application-table-operator';
import { isOperatorDml } from './application-operator-write-sql';
import { boundValue, wire } from './application-record-values';
import { inheritQueryFunctions, registerQueryFunctions } from './application-sql';
import { bindCredentialSqlPolicy, withSqlPolicy } from './connection-sql-policy';
import type { WorkspaceSession } from './application-workspace-port';
import {
  bindWorkspaceAccounting,
  borrowedDatabase,
  workspaceBoundedOperatorRead,
  workspaceRecordVersionRead,
  type WorkspaceBoundedOperatorRead,
  type WorkspaceRecordVersionRead,
} from './sqlite-workspace-view';
import { sqliteMemoryUri } from './sqlite-path';
import { bindSubDbImageDirectory, inheritSubDbImage } from './subdb';
import { orderChangesetInserts } from './sqlite-changeset-order';

export type WorkspaceOperator = Readonly<{
  input: OperatorRequest;
  functionId: string;
  /** Host-only VM statement bridge. Not supplied by a definition or guest. */
  statement?: Readonly<{
    notice: (message: string) => void;
    replay?: OperatorReplay;
    replayInputs?: { addWhere: number; order: number; keys: number; values: number };
  }>;
  authorize?: () => void;
  authorizePersistence?: () => void;
  retainResult?: boolean;
}>;

export class IndependentNativeException extends Error {
  constructor(readonly error: Error) {
    super(error.message, { cause: error });
  }
}
export type WorkspaceOperatorResult = Exclude<
  ReturnType<typeof executeTableOperator>,
  null | string
>;
const trackedOperator = Symbol('workspace tracked TableOperator');
const generatedEvaluatorWrite = Symbol('workspace generated Evaluator write');
type GeneratedEvaluatorWrite = <T>(tableId: string, run: () => T) => T;

/** Host-only manual VM adapter. Undefined means no workspace capability; SQL
 * results (including native -1) and real faults must not fall back or rerun. */
export function executeWorkspaceOperator(db: DatabaseSync, command: WorkspaceOperator) {
  return (db as Partial<SqliteWorkspaceView>)[trackedOperator]?.(command);
}

export function executeWorkspaceEvaluatorWrite<T>(
  db: DatabaseSync,
  tableId: string,
  run: () => T,
): { handled: true; value: T } | { handled: false } {
  const execute = (db as Partial<SqliteWorkspaceView>)[generatedEvaluatorWrite];
  return execute ? { handled: true, value: execute(tableId, run) } : { handled: false };
}

export function withWorkspaceRecordVersionRead<T>(
  db: DatabaseSync,
  tableId: string,
  key: string,
  run: () => T,
) {
  const read = (db as Partial<SqliteWorkspaceView>)[workspaceRecordVersionRead];
  return read ? read(tableId, key, run) : run();
}

export type SqliteWorkspaceView = DatabaseSync &
  Readonly<{
    execute: (command: WorkspaceOperator) => WorkspaceOperatorResult;
    [trackedOperator]: (command: WorkspaceOperator) => WorkspaceOperatorResult;
    [generatedEvaluatorWrite]: GeneratedEvaluatorWrite;
    [workspaceBoundedOperatorRead]: WorkspaceBoundedOperatorRead;
    [workspaceRecordVersionRead]: WorkspaceRecordVersionRead;
    scope: (operation: 'savepoint' | 'release' | 'rollback-to', name: string) => void;
  }>;
export const receiptsTable = 'xtea_workspace_receipts';
export class DependencyConflict extends Error {}
type Predicate = { table: ModelTable; where: string; params: SQLInputValue[] };
type Rows = Record<string, SQLOutputValue>[];

function rows(db: DatabaseSync, sql: string, params: SQLInputValue[] = []): Rows {
  const statement = db.prepare(sql);
  statement.setReadBigInts(true);
  return statement.all(...params);
}

// serialize/deserialize are present in Node 24.19 before their @types declarations.
type ImageDatabase = DatabaseSync & {
  serialize(): Uint8Array;
  deserialize(bytes: Uint8Array): void;
};
function clone(db: DatabaseSync) {
  const bytes = Buffer.from((db as ImageDatabase).serialize());
  if (bytes[18] === 2 && bytes[19] === 2) bytes[18] = bytes[19] = 1;
  const copy = new DatabaseSync(':memory:') as ImageDatabase;
  try {
    copy.deserialize(bytes);
    registerQueryFunctions(copy);
    return copy;
  } catch (error) {
    copy.close();
    throw error;
  }
}

export function applicationFor(db: DatabaseSync, identity: WorkspaceSession) {
  const { document, revision } = activeApplication(db);
  if (document.id !== identity.definitionId || revision !== identity.definitionRevision)
    throw new Error('Workspace application definition changed.');
  return document;
}

export function isWorkspaceWrite(command: WorkspaceOperator) {
  return isOperatorDml(command.input.operation.toLowerCase());
}

/** TableOperator already enlists business rows, history and version tombstones together.
 * Keep its compiler, credential rules, actual row count and binary/value conversions. */
export function runOperator(
  db: DatabaseSync,
  document: ModelDocument,
  command: WorkspaceOperator,
  observePredicate?: (table: ModelTable, where: string, params: SQLInputValue[]) => void,
  independentWrite?: (count: number) => void,
): WorkspaceOperatorResult {
  if (command.input.resolveTable || command.input.renderSql)
    throw new Error('Expected an executable workspace operator.');
  const write = isWorkspaceWrite(command);
  const options = { throwWriteFailure: true, observePredicate, independentWrite };
  let result;
  if (command.statement) {
    const { replay, replayInputs, notice } = command.statement;
    const release = bindRuntimeOperatorStatements(db, notice);
    try {
      const turn = operatorStatementTurn(db)!;
      const outcome = executeOperatorStatement(
        db,
        document,
        command.input,
        command.functionId,
        turn,
        {
          ...options,
          replay: replay && independentOperatorReplay(replay, turn),
          replayInputs,
        },
      );
      if (outcome.kind === 'native-exception') throw new IndependentNativeException(outcome.error);
      result = consumeOperatorStatement(outcome, turn, () => {});
    } finally {
      release();
    }
  } else result = executeTableOperator(db, document, command.input, command.functionId, options);
  if (result == null || typeof result === 'string' || (write && typeof result !== 'number'))
    throw new Error('Workspace operator did not execute.');
  return result;
}

function same(a: unknown, b: unknown, reason: string) {
  if (!isDeepStrictEqual(a, b)) throw new DependencyConflict(reason);
}
function scan(db: DatabaseSync, table: string) {
  // Stable across VACUUM and different query plans, including tables without a primary key.
  const sql = 'SELECT * FROM ' + q(table);
  const columns = db.prepare(sql).columns();
  return rows(db, sql + ' ORDER BY ' + columns.map((_, i) => i + 1 + ' COLLATE BINARY').join(','));
}
const versionSql =
  'SELECT token FROM xtea_app_versions WHERE document=? AND table_id=? AND record_key=?';
function isValuesInsert(sql?: string) {
  return (
    !!sql && /^\s*INSERT\s+INTO\b/i.test(sql) && /\bVALUES\b/i.test(sql) && !/\bSELECT\b/i.test(sql)
  );
}

function selection(db: DatabaseSync, document: string, { table, where, params }: Predicate) {
  const keys = primaryKey(table);
  const selected = rows(
    db,
    'SELECT * FROM ' +
      q(physicalTable(db, document, table.id)) +
      where +
      ' ORDER BY ' +
      keys.map(q).join(','),
    params,
  );
  const version = db.prepare(versionSql);
  return selected.map((row) => {
    const key = JSON.stringify(
      keys.map((id) =>
        wire(row[id], table.fields.find((field) => field.id === id)?.type === 'CHAR'),
      ),
    );
    return [row, version.get(document, table.id, key)?.token];
  });
}

function schema(db: DatabaseSync) {
  return rows(db, 'SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name');
}

function checkMergeTable(db: DatabaseSync, physical: string) {
  const columns = rows(db, 'PRAGMA main.table_xinfo(' + q(physical) + ')');
  const keys = columns.filter((c) => c.pk !== 0n);
  // The session extension silently skips tables without declared keys and rows with NULL keys.
  // Generated columns, allocator state and trigger programs require a different merge proof.
  const ddl = String(
    db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?").get(physical)?.sql,
  );
  if (
    !keys.length ||
    keys.some(
      (c) =>
        !c.notnull &&
        !(
          keys.length === 1 &&
          c.type === 'INTEGER' &&
          !rows(db, 'PRAGMA index_list(' + q(physical) + ')').some((index) => index.origin === 'pk')
        ),
    ) ||
    columns.some((c) => c.hidden !== 0n) ||
    /\bAUTOINCREMENT\b/i.test(ddl) ||
    db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND tbl_name=?").get(physical)
  )
    throw new Error('Unsupported workspace merge schema for ' + physical);
  return keys.sort((a, b) => Number(a.pk) - Number(b.pk)).map((column) => String(column.name));
}

export class WorkspaceImage {
  readonly base: DatabaseSync;
  readonly local: DatabaseSync;
  readonly document: ModelDocument;
  #changes: ReturnType<DatabaseSync['createSession']>;
  readonly #segments: Uint8Array[] = [];
  #predicates: Predicate[] = [];
  #full = false;
  #trackingUntrackedSql = false;
  #currentUntrackedSql?: string;
  #trackingVersionRead = false;
  #trackingBoundedRead = false;
  #untrackedReadTables = new Set<string>();
  #versionReads = new Map<string, { tableId: string; key: string }>();
  #checked = new Set<string>();
  #evaluatorChecked = new Set<string>();
  #triggers = new Set<string>();
  #counterTables = new Map<string, string>();
  #generatedEvaluatorTarget?: string;
  readonly #business: Set<string>;

  constructor(
    main: DatabaseSync,
    readonly identity: WorkspaceSession,
    readonly runtime: boolean,
  ) {
    this.base = clone(main);
    // A regular in-memory pager serializes uncommitted pages for the bounded operator reader.
    // sqlite3_serialize on a deserialized pager can return the unmodified backing buffer.
    const name = 'xtea-workspace-' + randomUUID();
    this.local = new DatabaseSync(sqliteMemoryUri(name));
    try {
      this.document = applicationFor(this.base, identity);
      this.base.exec("VACUUM INTO '" + sqliteMemoryUri(name) + "'");
      bindSubDbImageDirectory(this.local, dirname(main.location()!));
      registerQueryFunctions(this.local);
      this.#business = new Set(
        rows(this.base, 'SELECT physical FROM xtea_table_bindings WHERE document=?', [
          identity.definitionId,
        ]).map((row) => String(row.physical)),
      );
      bindCredentialSqlPolicy(this.local, this.document, runtime);
      this.local.exec(
        'PRAGMA temp_store=MEMORY; PRAGMA recursive_triggers=ON; CREATE TEMP TABLE workspace_counts(t TEXT,k TEXT,n INTEGER); BEGIN',
      );
      this.#installCounters();
      this.#changes = this.local.createSession();
    } catch (error) {
      this.local.close();
      this.base.close();
      throw error;
    }
  }

  #installCounters() {
    const db = this.local;
    const foreignTables = new Set<string>();
    for (const row of rows(this.base, "SELECT name FROM sqlite_schema WHERE type='table'")) {
      const table = String(row.name);
      for (const fk of rows(this.base, 'PRAGMA foreign_key_list(' + q(table) + ')')) {
        foreignTables.add(table.toLowerCase());
        foreignTables.add(String(fk.table).toLowerCase());
      }
    }
    let counterIndex = 0;
    for (const name of ['xtea_app_history', 'xtea_app_versions', ...this.#business]) {
      let keys: string[];
      try {
        keys = checkMergeTable(this.base, name);
      } catch {
        continue;
      }
      if (this.#business.has(name)) {
        const logical = this.base
          .prepare('SELECT table_id FROM xtea_table_bindings WHERE physical=?')
          .get(name)!.table_id;
        const model = this.document.tables.find((table) => table.id === logical);
        if (!model || model.attributes.DB || !isDeepStrictEqual(primaryKey(model), keys)) continue;
        this.#evaluatorChecked.add(name);
        const related = foreignTables.has(name.toLowerCase());
        if (!related) this.#checked.add(name);
        const keyFunction = 'xtea_workspace_key_' + counterIndex++;
        const char = keys.map(
          (id) => model.fields.find((field) => field.id === id)?.type === 'CHAR',
        );
        db.function(keyFunction, { varargs: true, useBigIntArguments: true }, (...args) =>
          JSON.stringify(args.map((v, i) => wire(v, char[i]))),
        );
        for (const op of ['INSERT', 'UPDATE', 'DELETE']) {
          const trigger = keyFunction + '_' + op;
          this.#triggers.add(trigger);
          if (this.#business.has(name)) this.#counterTables.set(trigger, name);
          const log = (source: string, count: number) =>
            'INSERT INTO workspace_counts VALUES (' +
            "'" +
            model.id.replaceAll("'", "''") +
            "'," +
            keyFunction +
            '(' +
            keys.map((k) => source + '.' + q(k)).join(',') +
            '),' +
            count +
            ');';
          db.exec(
            'CREATE TEMP TRIGGER ' +
              q(trigger) +
              ' AFTER ' +
              op +
              ' ON main.' +
              q(name) +
              ' BEGIN ' +
              (op === 'UPDATE' ? log('old', 0) : '') +
              log(op === 'DELETE' ? 'old' : 'new', 1) +
              ' END',
          );
        }
      } else if (!foreignTables.has(name.toLowerCase())) {
        this.#checked.add(name);
      }
    }
  }

  #writePolicy(code: number, table: string | null, schema: string | null, source: string | null) {
    if (![constants.SQLITE_INSERT, constants.SQLITE_UPDATE, constants.SQLITE_DELETE].includes(code))
      return constants.SQLITE_OK;
    if (
      code === constants.SQLITE_INSERT &&
      source &&
      this.#triggers.has(source) &&
      schema === 'temp' &&
      table === 'workspace_counts'
    )
      return constants.SQLITE_OK;
    if (
      !source &&
      schema === 'main' &&
      table === this.#generatedEvaluatorTarget &&
      table &&
      this.#evaluatorChecked.has(table)
    )
      return constants.SQLITE_OK;
    // The host's append must reach the audit trigger. The trigger itself
    // does not inherit this write permission.
    if (
      code === constants.SQLITE_INSERT &&
      schema === 'main' &&
      table === 'xtea_app_history' &&
      !source
    )
      return constants.SQLITE_OK;
    if (
      (table === 'xtea_app_history' && code !== constants.SQLITE_INSERT) ||
      (table === 'xtea_app_versions' && code === constants.SQLITE_DELETE)
    )
      return constants.SQLITE_DENY;
    return !source && schema === 'main' && table && this.#checked.has(table)
      ? constants.SQLITE_OK
      : constants.SQLITE_DENY;
  }

  #runGeneratedEvaluatorWrite<T>(tableId: string, run: () => T): T {
    this.#assertTransaction();
    if (this.#generatedEvaluatorTarget)
      throw new Error('Nested generated workspace Evaluator writes are not supported.');
    const physical = physicalTable(this.local, this.identity.definitionId, tableId);
    if (!this.#evaluatorChecked.has(physical))
      throw new Error('Unsupported generated workspace Evaluator write for ' + physical);
    const previousFull = this.#full;
    this.#full = true;
    this.#generatedEvaluatorTarget = physical;
    try {
      const result = run();
      if (result === -1) this.#full = previousFull;
      return result;
    } finally {
      this.#generatedEvaluatorTarget = undefined;
    }
  }

  view(assertActive: () => void): SqliteWorkspaceView {
    this.#assertTransaction();
    let initialized = false;
    const check = () => {
      assertActive();
      this.#assertTransaction();
    };
    const execute = (command: WorkspaceOperator) => {
      check();
      return this.execute(command);
    };
    let view!: SqliteWorkspaceView;
    const boundedOperatorRead: WorkspaceBoundedOperatorRead = (sql, run) => {
      check();
      const previous = this.#trackingBoundedRead;
      this.#trackingBoundedRead = true;
      try {
        view.prepare(sql);
        return run();
      } finally {
        this.#trackingBoundedRead = previous;
      }
    };
    const recordVersionRead: WorkspaceRecordVersionRead = (tableId, key, run) => {
      check();
      this.#versionReads.set(JSON.stringify([tableId, key]), { tableId, key });
      const previous = this.#trackingVersionRead;
      this.#trackingVersionRead = true;
      try {
        return run();
      } finally {
        this.#trackingVersionRead = previous;
      }
    };
    view = borrowedDatabase(
      (policy, operation, untracked, sql) => {
        if (initialized) {
          check();
          if (
            untracked &&
            (sql === undefined || /^\s*PRAGMA\s+(?:page_count|page_size)\b/i.test(sql)) &&
            !this.#trackingBoundedRead
          ) {
            this.#full = true;
          }
        }
        const previousTracking = this.#trackingUntrackedSql;
        const previousSql = this.#currentUntrackedSql;
        this.#trackingUntrackedSql = initialized && untracked && sql !== undefined;
        this.#currentUntrackedSql = sql;
        try {
          return withSqlPolicy(
            this.local,
            (code, a, b, schema, source) => {
              const { SQLITE_OK: ok, SQLITE_DENY: deny } = constants;
              if (this.#trackingUntrackedSql && code === constants.SQLITE_READ) {
                const counterRowRead = !!source && this.#counterTables.get(source) === a;
                if (!(isValuesInsert(this.#currentUntrackedSql) && (!source || counterRowRead))) {
                  if (a === 'xtea_app_versions') {
                    if (!this.#trackingVersionRead) this.#full = true;
                  } else if ((schema === 'main' || schema === null) && a)
                    this.#untrackedReadTables.add(a);
                  else if (schema !== 'temp') this.#full = true;
                }
              }
              if (code === constants.SQLITE_PRAGMA) {
                if (
                  ![
                    'table_info',
                    'table_xinfo',
                    'index_list',
                    'index_info',
                    'database_list',
                    'function_list', // fixed TableOperator construction metadata probe
                    'page_count',
                    'page_size',
                    'table_list',
                    'data_version',
                  ].includes(a ?? '')
                )
                  return deny;
                if (
                  b !== null &&
                  [
                    'page_count',
                    'page_size',
                    'database_list',
                    'table_list',
                    'data_version',
                  ].includes(a!)
                )
                  return deny;
              } else if (
                ![
                  constants.SQLITE_SELECT,
                  constants.SQLITE_READ,
                  constants.SQLITE_FUNCTION,
                  constants.SQLITE_SAVEPOINT,
                  constants.SQLITE_INSERT,
                  constants.SQLITE_UPDATE,
                  constants.SQLITE_DELETE,
                  constants.SQLITE_RECURSIVE,
                ].includes(code)
              )
                return deny;
              if (
                a === receiptsTable ||
                (schema === 'temp' && (!source || !this.#triggers.has(source)))
              )
                return deny;
              if (this.#writePolicy(code, a, schema, source) !== ok) return deny;
              // The port already verified this exact internal counter trigger.
              // It is not a business-side trigger write subject to guest SQL policy.
              if (
                code === constants.SQLITE_INSERT &&
                schema === 'temp' &&
                a === 'workspace_counts' &&
                source &&
                this.#triggers.has(source)
              )
                return ok;
              return policy?.(code, a, b, schema, source) ?? ok;
            },
            () => operation(this.local),
          );
        } finally {
          this.#trackingUntrackedSql = previousTracking;
          this.#currentUntrackedSql = previousSql;
        }
      },
      {
        execute,
        [trackedOperator]: execute,
        [generatedEvaluatorWrite]: <T>(tableId: string, run: () => T): T => {
          check();
          return this.#runGeneratedEvaluatorWrite(tableId, run);
        },
        [workspaceBoundedOperatorRead]: boundedOperatorRead,
        [workspaceRecordVersionRead]: recordVersionRead,
        scope: (op: 'savepoint' | 'release' | 'rollback-to', name: string) => {
          check();
          this.scope(op, name);
        },
      },
    );
    bindCredentialSqlPolicy(view, this.document, this.runtime);
    inheritQueryFunctions(view, this.local);
    inheritSubDbImage(view, this.local, check);
    bindWorkspaceAccounting(view, () => {
      check();
      const count = this.local.prepare('SELECT count(*) AS n FROM workspace_counts');
      count.setReadBigInts(true);
      return count.get()!.n as bigint;
    });
    initialized = true;
    return view;
  }

  #assertTransaction() {
    if (!this.local.isTransaction)
      throw new Error('SQLite rolled back the private workspace transaction.');
  }

  execute(command: WorkspaceOperator) {
    let observed = false;
    const write = isWorkspaceWrite(command);
    try {
      const execute = () =>
        runOperator(this.local, this.document, command, (table, where, params) => {
          observed = true;
          // INSERT has no scan predicate. The version target and changeset still validate its key.
          if (command.input.operation.toLowerCase() !== 'insert')
            this.#predicates.push({ table, where, params: [...params] });
        });
      // Read compilers authorize their own sources, including managed, immutable
      // sub-DB attachments. A workspace write additionally needs a mergeable target.
      const result = write
        ? withSqlPolicy(
            this.local,
            (code, table, _column, schema, trigger) =>
              this.#writePolicy(code, table, schema, trigger),
            execute,
          )
        : execute();
      // A rejection can depend on a row outside the authored predicate (e.g.
      // a uniqueness collision). Do not claim single-table predicate evidence.
      if (result === -1) {
        this.#full = true;
      }
      return result;
    } catch (error) {
      this.#full = true;
      throw error;
    } finally {
      // Raw SQL, subqueries and other multi-source operations may observe a missing row or
      // a predicate in another table, including through the bounded child reader.
      if (!observed) {
        this.#full = true;
      }
    }
  }

  scope(operation: 'savepoint' | 'release' | 'rollback-to', name: string) {
    const keyword = { savepoint: 'SAVEPOINT', release: 'RELEASE', 'rollback-to': 'ROLLBACK TO' }[
      operation
    ];
    this.local.exec(keyword + ' ' + q('scope_' + name));
  }

  trial<T>(probe: (db: DatabaseSync) => T) {
    this.#assertTransaction();
    this.#full = true;
    const scratch = clone(this.local);
    try {
      bindCredentialSqlPolicy(scratch, this.document, this.runtime);
      scratch.exec('BEGIN');
      const value = withSqlPolicy(
        scratch,
        (code) =>
          [constants.SQLITE_ATTACH, constants.SQLITE_DETACH, constants.SQLITE_TRANSACTION].includes(
            code,
          )
            ? constants.SQLITE_DENY
            : constants.SQLITE_OK,
        () => probe(scratch),
      );
      if (value instanceof Promise) throw new Error('Workspace trial must be synchronous.');
      return value;
    } finally {
      scratch.close();
    }
  }

  validate(main: DatabaseSync) {
    same(schema(this.base), schema(main), 'Project schema changed.');
    const metadata = rows(this.base, "SELECT name FROM sqlite_schema WHERE type='table'");
    for (const { name } of metadata) {
      const table = String(name);
      if (table === receiptsTable) continue;
      if (
        !this.#full &&
        (this.#business.has(table) || ['xtea_app_history', 'xtea_app_versions'].includes(table))
      )
        continue;
      same(scan(this.base, table), scan(main, table), 'Workspace dependency changed in ' + table);
    }
    if (!this.#full)
      for (const table of this.#untrackedReadTables)
        if (this.#business.has(table) || table === 'xtea_app_history')
          same(
            scan(this.base, table),
            scan(main, table),
            'Workspace dependency changed in ' + table,
          );
    for (const predicate of this.#predicates) {
      same(
        selection(this.base, this.identity.definitionId, predicate),
        selection(main, this.identity.definitionId, predicate),
        'Workspace predicate changed in ' + predicate.table.id,
      );
    }

    // Includes INSERT, DELETE, changed keys and write/delete/reinsert ABA, even when
    // the data changeset coalesced an intermediate write away.
    const baseVersion = this.base.prepare(versionSql);
    const liveVersion = main.prepare(versionSql);
    for (const row of rows(this.local, 'SELECT * FROM xtea_app_versions')) {
      const key = [row.document!, row.table_id!, row.record_key!];
      const before = baseVersion.get(...key)?.token;
      if (before !== row.token)
        same(before, liveVersion.get(...key)?.token, 'Workspace write target changed.');
    }
    for (const { tableId, key } of this.#versionReads.values())
      same(
        baseVersion.get(this.identity.definitionId, tableId, key)?.token,
        liveVersion.get(this.identity.definitionId, tableId, key)?.token,
        'Workspace version dependency changed.',
      );
  }

  currentOffer(main: DatabaseSync, tableId: string, key: RecordValues) {
    const table = this.document.tables.find(({ id }) => id === tableId);
    if (!table || table.attributes.DB) return false;
    const keys = primaryKey(table);
    if (!keys.length || keys.some((id) => !Object.hasOwn(key, id))) return false;
    const predicate = {
      table,
      where: ' WHERE ' + keys.map((id) => q(id) + '=?').join(' AND '),
      params: keys.map((id) => boundValue(table, id, key[id] ?? null)),
    };
    return isDeepStrictEqual(
      selection(this.base, this.identity.definitionId, predicate),
      selection(main, this.identity.definitionId, predicate),
    );
  }

  assertReservationTarget(main: DatabaseSync, table: string) {
    // Numbering replay can neither mask a changed physical binding nor import
    // trigger/FK/generated side effects into the baseline as a reservation.
    same(schema(this.base), schema(main), 'Project schema changed before numbering.');
    const physical = physicalTable(this.base, this.identity.definitionId, table);
    if (
      physicalTable(main, this.identity.definitionId, table) !== physical ||
      !this.#checked.has(physical)
    )
      throw new Error('Unsupported workspace numbering schema for ' + physical);
  }

  /** Keep committed autonomous effects out of the manual changeset and counts. */
  mirrorCommittedChanges(replay: (copies: readonly DatabaseSync[]) => void) {
    this.#assertTransaction();
    if (this.#full)
      throw new DependencyConflict('Independent workspace write changed an untracked dependency.');
    const readTables = [...this.#untrackedReadTables].map((table) => ({
      table,
      rows: scan(this.base, table),
    }));
    const predicates = this.#predicates.map((predicate) => ({
      predicate,
      rows: selection(this.base, this.identity.definitionId, predicate),
    }));
    const beforeVersion = this.base.prepare(versionSql);
    const versions = [...this.#versionReads.values()].map(({ tableId, key }) => ({
      tableId,
      key,
      token: beforeVersion.get(this.identity.definitionId, tableId, key)?.token,
    }));
    const delta = orderChangesetInserts(this.local, this.#changes.changeset());
    this.#changes.close();
    if (delta.length) this.#segments.push(delta);
    const mark = this.local
      .prepare('SELECT coalesce(max(rowid),0) AS n FROM workspace_counts')
      .get()!.n!;
    const savepoint = 'workspace_mirror_' + randomUUID().replaceAll('-', '');
    const copies = [this.base, this.local] as const;
    const opened: DatabaseSync[] = [];
    try {
      for (const copy of copies) {
        copy.exec('SAVEPOINT ' + q(savepoint));
        opened.push(copy);
      }
      replay(copies);
      if (
        readTables.some(
          ({ table, rows: previous }) => !isDeepStrictEqual(previous, scan(this.base, table)),
        )
      )
        throw new DependencyConflict('Independent workspace write changed a SQL dependency.');
      if (
        predicates.some(
          ({ predicate, rows: previous }) =>
            !isDeepStrictEqual(
              previous,
              selection(this.base, this.identity.definitionId, predicate),
            ),
        )
      )
        throw new DependencyConflict('Independent workspace write changed a predicate dependency.');
      const afterVersion = this.base.prepare(versionSql);
      if (
        versions.some(
          ({ tableId, key, token }) =>
            token !== afterVersion.get(this.identity.definitionId, tableId, key)?.token,
        )
      )
        throw new DependencyConflict('Independent workspace write changed a version dependency.');
      for (const copy of copies) copy.exec('RELEASE ' + q(savepoint));
      this.local.prepare('DELETE FROM workspace_counts WHERE rowid>?').run(mark);
    } catch (error) {
      for (const copy of opened.reverse()) {
        try {
          copy.exec('ROLLBACK TO ' + q(savepoint) + '; RELEASE ' + q(savepoint));
        } catch {}
      }
      if (!(error instanceof DependencyConflict)) this.#full = true;
      throw error;
    } finally {
      this.#changes = this.local.createSession();
    }
  }

  prepareMerge() {
    this.#assertTransaction();
    const before = this.base.prepare(versionSql);
    const after = this.local.prepare(versionSql);
    for (const { t, k } of rows(this.local, 'SELECT DISTINCT t,k FROM workspace_counts')) {
      const key = [this.identity.definitionId, t!, k!];
      if (!after.get(...key) || before.get(...key)?.token === after.get(...key)?.token)
        throw new Error('Workspace write is missing its key version.');
    }
    const changedRows = Number(
      this.local.prepare('SELECT coalesce(sum(n),0) AS n FROM workspace_counts').get()!.n,
    );
    const audits = (db: DatabaseSync) =>
      Number(db.prepare('SELECT count(*) AS n FROM xtea_app_history').get()!.n);
    const auditRows = audits(this.local) - audits(this.base);
    if (auditRows && !this.#checked.has('xtea_app_history'))
      throw new Error('Unsupported workspace merge schema for xtea_app_history');
    if (changedRows && auditRows <= 0) throw new Error('Workspace write is missing its audit.');
    return {
      deltas: [...this.#segments, orderChangesetInserts(this.local, this.#changes.changeset())],
      effects: { changedRows, auditRows },
    };
  }

  close() {
    try {
      this.local.close();
    } finally {
      this.base.close();
    }
  }
}
