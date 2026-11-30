import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import {
  DatabaseSync,
  constants,
  type SQLInputValue,
  type SQLOutputValue,
  type StatementSync,
} from 'node:sqlite';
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
import { externalDialect, externalFailure, externalTarget } from './external-database';
import { ExternalOperatorEpoch } from './external-operator';
import { externalReceiptsTable } from './external-publication';
import { terminalHostError } from './errors';
import { boundValue, wire } from './application-record-values';
import { inheritQueryFunctions, registerQueryFunctions } from './application-sql';
import {
  bindCredentialSqlPolicy,
  isCurrentSqlPolicy,
  withSqlPolicy,
} from './connection-sql-policy';
import type { WorkspaceSession } from './application-workspace-port';
import {
  bindWorkspaceAccounting,
  bindWorkspaceHistoryAppend,
  borrowedDatabase,
  workspaceHistoryAppend,
  workspaceReadDependency,
} from './sqlite-workspace-view';
import { sqliteMemoryUri } from './sqlite-path';
import { bindSubDbImageDirectory, inheritSubDbImage } from './subdb';
import { orderChangesetInserts } from './sqlite-changeset-order';
import { workspaceNumberingCheckpointTable } from './numbering-journal';
import {
  externalTriggerTableId,
  hasRollbackConflict,
  WorkspaceTriggerEffects,
  type TriggerRelation,
} from './sqlite-workspace-triggers';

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
  literalValues?: true;
  rawRows?: true;
  /** Host Evaluator's optimistic snapshot; only at generated persistence. */
  externalExpected?: RecordValues;
  externalEvaluator?: true;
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
const generatedWrite = Symbol('workspace generated write');
const externalDetail = Symbol('workspace external detail number');

export function workspaceExternalDetail(db: DatabaseSync, table: ModelTable, values: RecordValues) {
  return (db as Partial<SqliteWorkspaceView>)[externalDetail]?.(table, values);
}
const generatedRecordWrite = Symbol('workspace generated record write');
type GeneratedRecord = {
  physical: string;
  functionId: string;
  key: string;
  operation: 'INSERT' | 'UPDATE' | 'DELETE';
};

export function withWorkspaceGeneratedRecord<T>(
  db: DatabaseSync,
  record: GeneratedRecord,
  run: (db: DatabaseSync) => T,
): T {
  const write = (db as Partial<SqliteWorkspaceView>)[generatedRecordWrite];
  return write ? write(record, run) : run(db);
}
const versionRead = Symbol('workspace version read');
const columnExists = Symbol('workspace column exists');

export function withWorkspaceGeneratedWrite<T>(db: DatabaseSync, target: string, run: () => T) {
  const bind = (db as Partial<SqliteWorkspaceView>)[generatedWrite];
  return bind ? bind(target, run) : run();
}

/** Host-only manual VM adapter. Undefined means no workspace capability; SQL
 * results (including native -1) and real faults must not fall back or rerun. */
export function executeWorkspaceOperator(db: DatabaseSync, command: WorkspaceOperator) {
  return (db as Partial<SqliteWorkspaceView>)[trackedOperator]?.(command);
}

export type SqliteWorkspaceView = DatabaseSync &
  Readonly<{
    execute: (command: WorkspaceOperator) => WorkspaceOperatorResult;
    [trackedOperator]: (command: WorkspaceOperator) => WorkspaceOperatorResult;
    [generatedWrite]: <T>(target: string, run: () => T) => T;
    [externalDetail]: (table: ModelTable, values: RecordValues) => string;
    [generatedRecordWrite]: <T>(record: GeneratedRecord, run: (db: DatabaseSync) => T) => T;
    [workspaceReadDependency]: <T>(
      table: ModelTable,
      where: string,
      params: SQLInputValue[],
      operation: () => T,
    ) => T;
    [versionRead]: (
      document: string,
      tableId: string,
      recordKey: string,
    ) => SQLOutputValue | undefined;
    [columnExists]: (physical: string, column: string) => boolean;
    withUncountedWorkspaceAccounting: <T>(operation: () => T) => T;
    scope: (
      operation: 'savepoint' | 'release' | 'rollback-to',
      name: string,
      rootExecution?: boolean,
    ) => void;
  }>;
export const receiptsTable = 'xtea_workspace_receipts';
export class DependencyConflict extends Error {}
type Predicate = { table: ModelTable; where: string; params: SQLInputValue[] };
type WorkspaceVersionDependency = {
  document: string;
  tableId: string;
  recordKey: string;
  token: SQLOutputValue | undefined;
};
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
  observeInsertValues?: (table: ModelTable, values: Record<string, SQLInputValue>) => void,
): WorkspaceOperatorResult {
  if (command.input.resolveTable || command.input.renderSql)
    throw new Error('Expected an executable workspace operator.');
  const write = isWorkspaceWrite(command);
  const options = {
    throwWriteFailure: true,
    observePredicate,
    independentWrite,
    observeInsertValues,
    literalValues: command.literalValues,
    rawRows: command.rawRows,
  };
  let result;
  if (command.statement) {
    const { replay, replayInputs, notice } = command.statement;
    const release = operatorStatementTurn(db)
      ? undefined
      : bindRuntimeOperatorStatements(db, notice);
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
      release?.();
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

export function readWorkspaceVersion(
  db: DatabaseSync,
  document: string,
  tableId: string,
  recordKey: string,
  tokenStatement?: StatementSync,
) {
  const read = (db as Partial<SqliteWorkspaceView>)[versionRead];
  return read
    ? read(document, tableId, recordKey)
    : (tokenStatement ?? db.prepare(versionSql)).get(document, tableId, recordKey)?.token;
}

export function workspaceColumnExists(db: DatabaseSync, physical: string, column: string) {
  const exists = (db as Partial<SqliteWorkspaceView>)[columnExists];
  return exists
    ? exists(physical, column)
    : db
        .prepare('PRAGMA table_info(' + q(physical) + ')')
        .all()
        .some((field) => field.name === column);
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
  return rows(
    db,
    'SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT IN (?,?) AND tbl_name NOT IN (?,?) ORDER BY type,name',
    [
      workspaceNumberingCheckpointTable,
      externalReceiptsTable,
      workspaceNumberingCheckpointTable,
      externalReceiptsTable,
    ],
  );
}

function checkMergeTable(
  db: DatabaseSync,
  physical: string,
  allowTriggers = false,
  allowRowid = false,
) {
  const columns = rows(db, 'PRAGMA main.table_xinfo(' + q(physical) + ')');
  const keys = columns.filter((c) => c.pk !== 0n);
  // The session extension silently skips tables without declared keys and rows with NULL keys.
  // Generated columns, allocator state and trigger programs require a different merge proof.
  const ddl = String(
    db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?").get(physical)?.sql,
  );
  if (
    (!allowRowid && !keys.length) ||
    (!allowRowid &&
      keys.some(
        (c) =>
          !c.notnull &&
          !(
            keys.length === 1 &&
            c.type === 'INTEGER' &&
            !rows(db, 'PRAGMA index_list(' + q(physical) + ')').some(
              (index) => index.origin === 'pk',
            )
          ),
      )) ||
    columns.some((c) => c.hidden !== 0n) ||
    /\bAUTOINCREMENT\b/i.test(ddl) ||
    (allowTriggers && hasRollbackConflict(ddl)) ||
    (!allowTriggers &&
      db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND tbl_name=?").get(physical))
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
  readonly #savepointScopes = new Map<
    string,
    {
      scope: { finish(): void; abort(): void };
      aborting: boolean;
      external: boolean;
      existing?: ReturnType<ExternalOperatorEpoch['scope']>;
    }
  >();
  readonly #scopes: {
    segments: number;
    changeset: Uint8Array;
    triggerDependency: boolean;
    versionReads: Map<string, WorkspaceVersionDependency>;
    restorers: (() => void)[];
  }[] = [];
  #predicates: Predicate[] = [];
  #full = false;
  #fullTables = new Set<string>();
  #versionReads = new Map<string, WorkspaceVersionDependency>();
  #trackedReadDepth = 0;
  #workspaceHistoryAppendDepth = 0;
  #checked = new Set<string>();
  #restrictedForeignTargets = new Set<string>();
  #triggers = new Set<string>();
  #counterTriggers = new Map<string, { table: string; keys: string[]; keyFunction: string }>();
  readonly #business: Set<string>;
  readonly #triggerTargets: Set<string>;
  #triggerEffects?: WorkspaceTriggerEffects;
  #triggerDependency = false;
  #external?: ExternalOperatorEpoch;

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
    bindWorkspaceHistoryAppend(this.local, (operation) =>
      this.#withWorkspaceHistoryAppend(operation),
    );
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
      this.#triggerTargets = new Set(
        rows(this.base, "SELECT tbl_name FROM sqlite_schema WHERE type='trigger'").map((row) =>
          String(row.tbl_name),
        ),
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
    const actionTargets = new Set<string>();
    for (const row of rows(this.base, "SELECT name FROM sqlite_schema WHERE type='table'")) {
      const table = String(row.name);
      for (const fk of rows(this.base, 'PRAGMA foreign_key_list(' + q(table) + ')')) {
        foreignTables.add(table.toLowerCase());
        foreignTables.add(String(fk.table).toLowerCase());
        if (
          [fk.on_update, fk.on_delete].some(
            (action) => action !== 'NO ACTION' && action !== 'RESTRICT',
          )
        )
          actionTargets.add(String(fk.table).toLowerCase());
      }
    }
    const relations: TriggerRelation[] = [];
    const tableList = rows(this.base, 'PRAGMA main.table_list');
    const hasBusinessTriggers = tableList.some(
      ({ name }) => this.#business.has(String(name)) && this.#triggerTargets.has(String(name)),
    );
    for (const name of ['xtea_app_history', 'xtea_app_versions', ...this.#business]) {
      const foreign = foreignTables.has(name.toLowerCase());
      if (foreign && (!this.#business.has(name) || actionTargets.has(name.toLowerCase()))) continue;
      let keys: string[];
      try {
        keys = checkMergeTable(this.base, name, this.#business.has(name) && !foreign);
      } catch {
        continue;
      }
      if (this.#business.has(name)) {
        const logical = this.base
          .prepare('SELECT table_id FROM xtea_table_bindings WHERE physical=?')
          .get(name)!.table_id;
        const model = this.document.tables.find((table) => table.id === logical);
        if (!model || model.attributes.DB || !isDeepStrictEqual(primaryKey(model), keys)) continue;
        const keyFunction =
          'xtea_workspace_key_' + (this.#checked.size + this.#restrictedForeignTargets.size);
        const char = keys.map(
          (id) => model.fields.find((field) => field.id === id)?.type === 'CHAR',
        );
        if (
          hasBusinessTriggers &&
          !foreign &&
          tableList.some((row) => row.name === name && row.type === 'table')
        ) {
          const columns = rows(this.base, 'PRAGMA main.table_xinfo(' + q(name) + ')').map((row) =>
            String(row.name),
          );
          relations.push({
            name,
            columns,
            business: {
              id: model.id,
              key: (row) =>
                JSON.stringify(keys.map((key, i) => wire(row[columns.indexOf(key)], char[i]))),
            },
          });
        }
        db.function(keyFunction, { varargs: true, useBigIntArguments: true }, (...args) =>
          JSON.stringify(args.map((v, i) => wire(v, char[i]))),
        );
        for (const op of ['INSERT', 'UPDATE', 'DELETE']) {
          const trigger = keyFunction + '_' + op;
          this.#triggers.add(trigger);
          this.#counterTriggers.set(trigger, { table: name, keys, keyFunction });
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
      }
      (foreign ? this.#restrictedForeignTargets : this.#checked).add(name);
    }
    if (!relations.some(({ name }) => this.#triggerTargets.has(name))) return;
    const bound = new Set(
      rows(this.base, 'SELECT physical FROM xtea_table_bindings').map((row) =>
        String(row.physical).toLowerCase(),
      ),
    );
    for (const table of tableList) {
      const name = String(table.name);
      const lower = name.toLowerCase();
      if (
        table.schema !== 'main' ||
        table.type !== 'table' ||
        table.wr !== 0n ||
        /^(xtea_|sqlite_|legacy_)/.test(lower) ||
        bound.has(lower) ||
        foreignTables.has(lower) ||
        this.document.tables.some(({ id }) => id === externalTriggerTableId(name))
      )
        continue;
      try {
        checkMergeTable(this.base, name, true, true);
      } catch {
        continue;
      }
      const columns = rows(this.base, 'PRAGMA main.table_xinfo(' + q(name) + ')').map((row) =>
        String(row.name),
      );
      const rowid = ['rowid', '_rowid_', 'oid'].find((alias) =>
        columns.every((column) => column.toLowerCase() !== alias),
      );
      if (rowid) relations.push({ name, columns, rowid });
    }
    this.#triggerEffects = new WorkspaceTriggerEffects(this.base, db, relations);
  }

  #writePolicy(
    code: number,
    table: string | null,
    schema: string | null,
    source: string | null,
    target?: string,
  ) {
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
      (table === 'xtea_app_history' && code !== constants.SQLITE_INSERT) ||
      (table === 'xtea_app_versions' && code === constants.SQLITE_DELETE)
    )
      return constants.SQLITE_DENY;
    if (
      this.#workspaceHistoryAppendDepth > 0 &&
      code === constants.SQLITE_INSERT &&
      table === 'xtea_app_history' &&
      schema === 'main' &&
      source === null
    )
      return constants.SQLITE_OK;
    return !source &&
      schema === 'main' &&
      table &&
      !this.#triggerTargets.has(table) &&
      (this.#checked.has(table) || (table === target && this.#restrictedForeignTargets.has(table)))
      ? constants.SQLITE_OK
      : constants.SQLITE_DENY;
  }

  #withWorkspaceHistoryAppend<T>(operation: () => T) {
    this.#assertTransaction();
    this.#workspaceHistoryAppendDepth++;
    try {
      return operation();
    } finally {
      this.#workspaceHistoryAppendDepth--;
    }
  }

  view(assertActive: () => void, root = () => false): SqliteWorkspaceView {
    this.#assertTransaction();
    let initialized = false;
    let target: string | undefined;
    const check = () => {
      assertActive();
      this.#assertTransaction();
    };
    const execute = (command: WorkspaceOperator) => {
      check();
      return this.execute(command, target, root());
    };
    const withUncountedWorkspaceAccounting = <T>(operation: () => T) => {
      check();
      const mark = this.local
        .prepare('SELECT coalesce(max(rowid),0) AS n FROM workspace_counts')
        .get()!.n!;
      try {
        return operation();
      } finally {
        this.local.prepare('DELETE FROM workspace_counts WHERE rowid>?').run(mark);
      }
    };
    type Authorizer = NonNullable<Parameters<DatabaseSync['setAuthorizer']>[0]>;
    const viewPolicy =
      (policy: Authorizer | null, target?: string): Authorizer =>
      (code, a, b, schema, source) => {
        const { SQLITE_OK: ok, SQLITE_DENY: deny } = constants;
        if (code === constants.SQLITE_PRAGMA) {
          if (
            ![
              'table_info',
              'table_xinfo',
              'index_list',
              'index_info',
              'index_xinfo', // verified legacy sub-DB key metadata (read-only)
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
            ['page_count', 'page_size', 'database_list', 'table_list', 'data_version'].includes(a!)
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
          a === externalReceiptsTable ||
          (schema === 'temp' && (!source || !this.#triggers.has(source)))
        )
          return deny;
        if (this.#writePolicy(code, a, schema, source, target) !== ok) return deny;
        const counter = source ? this.#counterTriggers.get(source) : undefined;
        if (
          counter &&
          ((code === constants.SQLITE_INSERT && schema === 'temp' && a === 'workspace_counts') ||
            (code === constants.SQLITE_FUNCTION && b === counter.keyFunction) ||
            (code === constants.SQLITE_READ &&
              schema === 'main' &&
              a === counter.table &&
              counter.keys.includes(b ?? '')))
        )
          return ok;
        return policy?.(code, a, b, schema, source) ?? ok;
      };
    const defaultPolicy = viewPolicy(null);
    const view = borrowedDatabase(
      (policy, operation, untracked, sql) => {
        if (initialized) {
          check();
          if (untracked && !this.#trackedReadDepth) this.#full = true;
        }
        const readTurn =
          !policy &&
          target === undefined &&
          this.#workspaceHistoryAppendDepth === 0 &&
          isCurrentSqlPolicy(this.local, defaultPolicy);
        if (!sql || readTurn) return operation(this.local);
        return withSqlPolicy(this.local, viewPolicy(policy, target), () => operation(this.local));
      },
      {
        execute,
        [trackedOperator]: execute,
        [generatedWrite]: <T>(physical: string, run: () => T) => {
          check();
          if (target || !this.#scopes.length)
            throw new Error('Workspace generated write requires an active scope.');
          target = physical;
          try {
            return run();
          } finally {
            target = undefined;
          }
        },
        [generatedRecordWrite]: <T>(
          { physical, functionId, key, operation }: GeneratedRecord,
          run: (db: DatabaseSync) => T,
        ) => {
          check();
          if (!this.#triggerTargets.has(physical)) return run(view);
          if (
            !this.#triggerEffects ||
            !this.#checked.has(physical) ||
            !this.#checked.has('xtea_app_history') ||
            !this.#checked.has('xtea_app_versions')
          )
            throw new Error('Unsupported workspace trigger schema for ' + physical);
          this.#triggerDependency = this.#full = true;
          return this.#triggerEffects.run(
            physical,
            this.identity.definitionId,
            functionId,
            key,
            operation,
            run,
            (source) => this.#triggers.has(source),
          );
        },
        [workspaceHistoryAppend]: <T>(operation: () => T) => {
          check();
          return this.#withWorkspaceHistoryAppend(operation);
        },
        [workspaceReadDependency]: <T>(
          table: ModelTable,
          where: string,
          params: SQLInputValue[],
          operation: () => T,
        ) => {
          check();
          this.#predicates.push({ table, where, params: [...params] });
          this.#trackedReadDepth++;
          try {
            return operation();
          } finally {
            this.#trackedReadDepth--;
          }
        },
        [versionRead]: (document: string, tableId: string, recordKey: string) => {
          check();
          if (document !== this.identity.definitionId)
            throw new Error('Workspace version read application does not match.');
          const key = JSON.stringify([document, tableId, recordKey]);
          const token = this.local.prepare(versionSql).get(document, tableId, recordKey)?.token;
          const baseline = this.base.prepare(versionSql).get(document, tableId, recordKey)?.token;
          this.#versionReads.set(key, { document, tableId, recordKey, token: baseline });
          return token;
        },
        [externalDetail]: (table: ModelTable, values: RecordValues) => {
          check();
          try {
            const target = externalTarget(this.local, this.document, table);
            if (!target) return externalFailure('TableEvaluator: PostgreSQLの明細表がありません。');
            return this.#externalWriter(false).nextDetail(target, values);
          } catch (error) {
            throw terminalHostError(error);
          }
        },
        [columnExists]: (physical: string, column: string) => {
          check();
          if (!this.#business.has(physical))
            throw new Error('Workspace column probe requires a business table.');
          return this.local
            .prepare('PRAGMA table_info(' + q(physical) + ')')
            .all()
            .some((field) => field.name === column);
        },
        withUncountedWorkspaceAccounting,
        scope: (
          op: 'savepoint' | 'release' | 'rollback-to',
          name: string,
          rootExecution?: boolean,
        ) => {
          check();
          this.scope(op, name, rootExecution);
        },
      },
      (work) => {
        check();
        const run = () => {
          const result = work();
          if (result instanceof Promise) throw new Error('Workspace SQL turn must be synchronous.');
          return result;
        };
        // sqlite3_set_authorizer expires every prepared statement on this connection.
        // Keep this exact policy through synchronous host work, including statement lookup
        // and stepping. Stricter nested scopes are still installed and restored normally.
        return isCurrentSqlPolicy(this.local, defaultPolicy)
          ? run()
          : withSqlPolicy(this.local, defaultPolicy, run);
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

  #uniqueInsertDependencies(
    table: ModelTable,
    values: Record<string, SQLInputValue> | undefined,
  ): Predicate[] | undefined {
    if (!values) return;
    const physical = physicalTable(this.local, this.identity.definitionId, table.id);
    const dependencies: Predicate[] = [];
    for (const index of rows(this.local, 'PRAGMA index_list(' + q(physical) + ')')) {
      if (Number(index.unique) !== 1) continue;
      if (Number(index.partial) !== 0 || typeof index.name !== 'string') return;
      const columns = rows(this.local, 'PRAGMA index_xinfo(' + q(index.name) + ')')
        .filter(({ key }) => Number(key) === 1)
        .sort((left, right) => Number(left.seqno) - Number(right.seqno));
      if (
        !columns.length ||
        columns.some(({ name, coll }) => typeof name !== 'string' || coll !== 'BINARY')
      )
        return;
      const fields = columns.map(({ name }) => table.fields.find((field) => field.id === name));
      if (fields.some((field) => !field || field.virtual || !Object.hasOwn(values, field.id)))
        return;
      const params = fields.map((field) => values[field!.id]!);
      if (params.some((value) => value === null)) continue;
      const where = columns
        .map(({ name }) => q(String(name)) + ' COLLATE BINARY = ?')
        .join(' AND ');
      if (
        this.local
          .prepare('SELECT 1 FROM ' + q(physical) + ' WHERE ' + where + ' LIMIT 1')
          .get(...params)
      )
        dependencies.push({ table, where: ' WHERE ' + where, params });
    }
    return dependencies.length ? dependencies : undefined;
  }

  #externalWriter(root: boolean) {
    if (
      (!root && !this.#savepointScopes.size) ||
      this.#scopes.length !== this.#savepointScopes.size ||
      [...this.#savepointScopes.values()].some((scope) => !scope.external)
    )
      return externalFailure(
        'TableOperator: PostgreSQL更新には対応する実行の共有取引が必要です（未対応の保存点）。',
      );
    this.#full = true;
    return (this.#external ??= new ExternalOperatorEpoch(this.local, this.document));
  }

  execute(command: WorkspaceOperator, generatedTarget?: string, root = false) {
    const external =
      isWorkspaceWrite(command) &&
      this.document.tables.find(
        ({ id, attributes }) =>
          id === command.input.table &&
          externalDialect(this.document, attributes.DB ?? '') === 'postgresql',
      );
    if (external) {
      try {
        const target = externalTarget(this.local, this.document, external);
        if (target) {
          if (command.statement?.replay || generatedTarget)
            externalFailure('TableOperator: PostgreSQL更新の再実行または生成SQLは未対応です。');
          return this.#externalWriter(root).write(
            target,
            command.input,
            command.functionId,
            !!command.literalValues,
            command.externalExpected,
            !!command.externalEvaluator,
          );
        }
      } catch (error) {
        throw terminalHostError(error);
      }
    }
    let observed = false;
    const observedTables = new Set<string>();
    let insertValues: Record<string, SQLInputValue> | undefined;
    const write = isWorkspaceWrite(command);
    try {
      const execute = () =>
        runOperator(
          this.local,
          this.document,
          command,
          (table, where, params) => {
            observed = true;
            observedTables.add(table.id);
            // INSERT has no scan predicate. The version target and changeset still validate its key.
            if (command.input.operation.toLowerCase() !== 'insert')
              this.#predicates.push({ table, where, params: [...params] });
          },
          undefined,
          (table, values) => {
            if (table.id === command.input.table) insertValues = values;
          },
        );
      // Read compilers authorize their own sources, including managed, immutable
      // sub-DB attachments. A workspace write additionally needs a mergeable target.
      const result = write
        ? withSqlPolicy(
            this.local,
            (code, table, _column, schema, trigger) =>
              this.#writePolicy(code, table, schema, trigger, generatedTarget),
            execute,
          )
        : execute();
      if (result === -1)
        for (const id of observedTables) {
          const table = this.document.tables.find(({ id: tableId }) => tableId === id);
          const dependencies =
            id === command.input.table &&
            command.input.operation.toLowerCase() === 'insert' &&
            table
              ? this.#uniqueInsertDependencies(table, insertValues)
              : undefined;
          if (dependencies) this.#predicates.push(...dependencies);
          else this.#fullTables.add(id);
        }
      return result;
    } catch (error) {
      this.#full = true;
      throw error;
    } finally {
      // Raw SQL, subqueries and other multi-source operations may observe a missing row or
      // a predicate in another table, including through the bounded child reader.
      if (!observed) this.#full = true;
    }
  }

  scope(operation: 'savepoint' | 'release' | 'rollback-to', name: string, external = false) {
    const key = 'scope_' + name;
    if (operation === 'savepoint') {
      const existing = external
        ? this.#external?.scope('scope_' + randomUUID().replaceAll('-', ''))
        : undefined;
      const scope = this.openScope();
      try {
        this.local.exec('SAVEPOINT ' + q(key));
        this.#savepointScopes.set(name, { scope, aborting: false, external, existing });
      } catch (error) {
        scope.abort();
        existing?.release();
        throw error;
      }
      return;
    }
    const scope = this.#savepointScopes.get(name);
    if (operation === 'rollback-to') {
      this.local.exec('ROLLBACK TO ' + q(key));
      if (scope) scope.aborting = true;
      if (scope?.external) {
        if (scope.existing) scope.existing.rewind();
        else {
          // First enlistment was inside this scope; there is no earlier PG work.
          this.#external?.close();
          this.#external = undefined;
        }
      }
      return;
    }
    this.local.exec('RELEASE ' + q(key));
    if (scope) {
      scope.existing?.release();
      this.#savepointScopes.delete(name);
      if (scope.aborting) scope.scope.abort();
      else scope.scope.finish();
    }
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
    if (this.#triggerDependency) {
      const conflict = this.#triggerEffects?.validate(main);
      if (conflict)
        throw new DependencyConflict('Workspace trigger dependency changed: ' + conflict);
    }
    const metadata = rows(this.base, "SELECT name FROM sqlite_schema WHERE type='table'");
    for (const { name } of metadata) {
      const table = String(name);
      if (
        table === receiptsTable ||
        table === externalReceiptsTable ||
        table === workspaceNumberingCheckpointTable
      )
        continue;
      // Editor saves append draft versions and move the draft pointer. A
      // runtime graph is bound only to the applied revision and document.
      if (table === 'xtea_application' || table === 'xtea_definition_versions') {
        const applied = (db: DatabaseSync) =>
          table === 'xtea_application'
            ? db.prepare('SELECT id,active,document FROM xtea_application ORDER BY id').all()
            : db
                .prepare('SELECT * FROM xtea_definition_versions WHERE revision=?')
                .all(this.identity.definitionRevision);
        same(applied(this.base), applied(main), 'Workspace applied definition changed.');
        continue;
      }
      const logicalTable = this.document.tables.find(
        ({ id, attributes }) =>
          !attributes.DB && physicalTable(this.base, this.identity.definitionId, id) === table,
      )?.id;
      if (!this.#full) {
        if (
          (this.#business.has(table) && (!logicalTable || !this.#fullTables.has(logicalTable))) ||
          (!logicalTable && ['xtea_app_history', 'xtea_app_versions'].includes(table))
        )
          continue;
      }
      const before = scan(this.base, table);
      const current = scan(main, table);
      same(before, current, 'Workspace dependency changed in ' + table);
    }
    for (const predicate of this.#predicates) {
      same(
        selection(this.base, this.identity.definitionId, predicate),
        selection(main, this.identity.definitionId, predicate),
        'Workspace predicate changed in ' + predicate.table.id,
      );
    }
    const liveReadVersion = main.prepare(versionSql);
    for (const dependency of this.#versionReads.values())
      same(
        dependency.token,
        liveReadVersion.get(dependency.document, dependency.tableId, dependency.recordKey)?.token,
        'Workspace version dependency changed.',
      );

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
      !this.#checked.has(physical) ||
      this.#triggerTargets.has(physical)
    )
      throw new Error('Unsupported workspace numbering schema for ' + physical);
  }

  /** Keep autonomous journal effects out of the manual changeset and counts.
   * The caller owns the main writer lease and supplies only its new events. */
  openScope() {
    const scope = {
      segments: this.#segments.length,
      changeset: orderChangesetInserts(this.local, this.#changes.changeset()),
      triggerDependency: this.#triggerDependency,
      predicates: this.#predicates.length,
      full: this.#full,
      fullTables: new Set(this.#fullTables),
      versionReads: new Map(this.#versionReads),
      restorers: [] as (() => void)[],
    };
    this.#scopes.push(scope);
    let settled = false;
    const close = (abort: boolean) => {
      if (settled) return;
      if (this.#scopes.at(-1) !== scope) throw new Error('Workspace scopes closed out of order.');
      this.#scopes.pop();
      settled = true;
      if (!abort) return;
      this.#predicates.length = scope.predicates;
      this.#full = scope.full;
      this.#triggerDependency = scope.triggerDependency;
      this.#fullTables = new Set(scope.fullTables);
      this.#versionReads = new Map(scope.versionReads);
      if (!scope.restorers.length) return;
      this.#segments.length = scope.segments;
      if (scope.changeset.length) this.#segments.push(scope.changeset);
      for (const restore of scope.restorers) {
        const mark = this.local
          .prepare('SELECT coalesce(max(rowid),0) AS n FROM workspace_counts')
          .get()!.n!;
        restore();
        this.local.prepare('DELETE FROM workspace_counts WHERE rowid>?').run(mark);
      }
      this.#changes.close();
      this.#changes = this.local.createSession();
    };
    return { finish: () => close(false), abort: () => close(true) };
  }

  mirrorReservation(replay: (copies: readonly DatabaseSync[]) => void, restore?: () => void) {
    this.#assertTransaction();
    const beforeVersions = new Map<
      string,
      { dependency: WorkspaceVersionDependency; token: SQLOutputValue | undefined }
    >();
    const rememberVersions = (reads: Map<string, WorkspaceVersionDependency>) => {
      for (const dependency of reads.values()) {
        const key = JSON.stringify([dependency.document, dependency.tableId, dependency.recordKey]);
        if (!beforeVersions.has(key))
          beforeVersions.set(key, {
            dependency,
            token: this.base
              .prepare(versionSql)
              .get(dependency.document, dependency.tableId, dependency.recordKey)?.token,
          });
      }
    };
    rememberVersions(this.#versionReads);
    for (const scope of this.#scopes) rememberVersions(scope.versionReads);
    const delta = orderChangesetInserts(this.local, this.#changes.changeset());
    this.#changes.close();
    if (delta.length) this.#segments.push(delta);
    const mark = this.local
      .prepare('SELECT coalesce(max(rowid),0) AS n FROM workspace_counts')
      .get()!.n!;
    try {
      replay([this.base, this.local]);
      const advanceVersions = (reads: Map<string, WorkspaceVersionDependency>) => {
        for (const [key, dependency] of reads) {
          const before = beforeVersions.get(key);
          if (!before || dependency.token !== before.token) continue;
          const token = this.base
            .prepare(versionSql)
            .get(dependency.document, dependency.tableId, dependency.recordKey)?.token;
          const localToken = this.local
            .prepare(versionSql)
            .get(dependency.document, dependency.tableId, dependency.recordKey)?.token;
          if (token !== before.token && token === localToken)
            reads.set(key, { ...dependency, token });
        }
      };
      advanceVersions(this.#versionReads);
      for (const scope of this.#scopes) advanceVersions(scope.versionReads);
      this.local.prepare('DELETE FROM workspace_counts WHERE rowid>?').run(mark);
      if (restore)
        for (const scope of this.#scopes) {
          let restored = false;
          scope.restorers.push(() => {
            if (restored) return;
            restore();
            restored = true;
          });
        }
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
    const triggers = this.#triggerEffects?.prepare();
    for (const { relation, before: oldRow, after: newRow } of triggers?.external ?? []) {
      for (const row of [oldRow, newRow]) {
        if (!row) continue;
        const key = [
          this.identity.definitionId,
          externalTriggerTableId(relation.name),
          JSON.stringify([String(row[0])]),
        ];
        if (!after.get(...key) || before.get(...key)?.token === after.get(...key)?.token)
          throw new Error('Workspace trigger write is missing its key version.');
      }
    }
    return {
      deltas: [...this.#segments, orderChangesetInserts(this.local, this.#changes.changeset())],
      effects: {
        changedRows:
          changedRows + (triggers?.external.length ?? 0) + (this.#external?.changed ?? 0),
        auditRows,
      },
      applyTriggers: triggers?.apply,
      triggerExternalTables: triggers?.externalTables,
    };
  }

  prepareExternal(main: DatabaseSync) {
    this.#external?.prepare(main);
  }

  abortExternalPreparation(main: DatabaseSync) {
    this.#external?.abortPreparation(main);
  }

  get externalPrepared() {
    return this.#external?.prepared ?? false;
  }

  close() {
    try {
      this.#external?.close();
      this.local.close();
    } finally {
      this.base.close();
    }
  }
}
