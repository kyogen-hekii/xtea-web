import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import {
  assertOperatorDefinitionRoot,
  compileDerbyOperatorRead,
  compileOperatorRead,
  inspectGuestOperatorConstruction,
  preflightOperatorOrder,
  withOperatorReadAuthorization,
  type OperatorRemoteRead,
} from './application-operator-sql';
import { runBoundedOperatorRead } from './application-operator-isolate';
import { nativeFieldWriteValue } from './application-physical-values';
import {
  abortOperatorWriteOnConflict,
  compileOperatorWrite,
  isOperatorDml,
  iterateOperatorWrite,
  prepareRuntimeOperatorDelete,
  resolveOperatorWriteConstruction,
  withOperatorBusinessWrite,
} from './application-operator-write-sql';
import { resolveSubDbTable, subDbSchema } from './subdb';
import { externalDialect, externalTarget } from './external-database';
import { readExternalOperator } from './external-operator';
import { sqliteIdentifierKey, subDbPhysicalColumn } from './subdb-column-mapping';
import { probeCredentialRead } from './connection-sql-policy';
import {
  driverPromptTrim,
  editorSystemOf,
  unpadChar,
  newField,
  primaryKey,
  nativeBinaryType,
  sqlTypeBinary,
  type ModelDocument,
  type ModelTable,
} from '@xtea/model';
import { assertMainWrite, physicalTable, quoteIdentifier as quote } from './application-store';
import { workspaceAccounting, withWorkspaceHistoryAppend } from './sqlite-workspace-view';
import {
  runtimeReadProjection,
  runtimeTableFields,
  ProtectedFieldReadError,
  assertRuntimeReadFields,
} from './application-reference-table';
import {
  bindQueryValue,
  characterDeduplicationExpression,
  characterDeduplicationType,
  decimalField,
  orderedExpression,
  operatorComparisonRefusal,
  derbyCharacterOrder,
  derbyNullOrder,
  registerQueryFunctions,
} from './application-sql';
import { isTerminalHostError, terminalHostError } from './errors';
import {
  formatStatementDiagnostic,
  type StatementDiagnostic,
  type StatementDiagnosticRecord,
} from './application-statement-diagnostics';
import type {
  OperatorLayoutDiagnostic,
  OperatorReadDiagnostic,
} from './application-operator-layout';
import {
  operatorInputLimit,
  operatorRefusalKind,
  operatorStatementRefusal,
  markOperatorStatementRefusal,
  sourceIllegal,
  type OperatorRefusalKind,
  operatorRefusal,
  type SqlInput,
  type StatementLocation,
  type StatementRefusal,
} from './application-operator-input';

import { executionActivityScope, recordActivityLine } from './execution-activity';

function scriptOperatorValue(value: string, type?: string) {
  if (type === 'DECIMAL' || type === 'NUMERIC') return { $xteaDecimal: driverPromptTrim(value) };
  if (type === 'CLOB') return { $xteaNativeClob: value };
  if (nativeBinaryType(type ?? ''))
    return { $xteaNativeBytes: value, kind: type === 'BLOB' ? 'blob' : 'bytes' };
  return driverPromptTrim(value);
}

export type OperatorRequest = {
  operation: string;
  table: string;
  keys: { field: string; value: string | number | null; prefix: string; postfix: string }[];
  order: string;
  fields: string;
  distinct: boolean;
  sqlText?: string;
  sqlConstructor?: boolean;
  resolveTable?: boolean;
  renderSql?: boolean;
  additionalWhere?: string;
  values?: Record<string, string | number | boolean | null>;
};

function compileAdditionalWhere<T>(
  fragment: string,
  prefix: string,
  write: boolean,
  compile: (sql: string, input: SqlInput) => T,
): T {
  const body = fragment.replace(/^\s*AND\s+/i, '');
  return compile(prefix + body + ')', {
    kind: 'where',
    text: fragment,
    write,
    statementOffset: prefix.length - (fragment.length - body.length),
  });
}

type OperatorWritePlan = ReturnType<typeof compileOperatorWrite>;
export type OperatorReplay =
  | {
      operation: 'select' | 'count';
      table: string;
      query: ReturnType<typeof compileOperatorRead>;
      params: SQLInputValue[];
    }
  | {
      operation: 'select' | 'count';
      table: string;
      deferredNamed: Readonly<OperatorRequest>;
    }
  | {
      operation: 'insert' | 'update' | 'delete';
      table: string;
      write: OperatorWritePlan;
      concatenates: boolean;
    };

/** Host-only statement policy, tied to a connection and carried by the plans it captures. */
export type PrivateOperatorStatementPolicy = Readonly<{
  lowerDecimalReal?: true;
  derbyRead?: Readonly<{ verifyAll: boolean }>;
  derbyLayoutOutcome?: (diagnostic: OperatorLayoutDiagnostic) => -1;
}>;
const policyConnections = new WeakMap<PrivateOperatorStatementPolicy, DatabaseSync>();
const replayPolicies = new WeakMap<OperatorReplay, PrivateOperatorStatementPolicy>();
const replayReadTurns = new WeakMap<OperatorReplay, OperatorStatementTurn>();
export function privateOperatorStatementPolicy(
  db: DatabaseSync,
  verifyAll = true,
): PrivateOperatorStatementPolicy {
  // The shipped 1c turn enables general verification. The host-only
  // isolation oracle enables layout/extrema without that additional policy.
  const policy = Object.freeze({
    lowerDecimalReal: true,
    derbyRead: Object.freeze({ verifyAll }),
  } as const);
  policyConnections.set(policy, db);
  return policy;
}

/** Turn 3 harness only. No public bridge installs this policy; stage 1c owns
 * the real authorized statement outcome and cursor/diagnostic handling. */
export function privateDerbyLayoutPolicy(
  db: DatabaseSync,
  outcome: NonNullable<PrivateOperatorStatementPolicy['derbyLayoutOutcome']>,
): PrivateOperatorStatementPolicy {
  const policy = Object.freeze({ derbyLayoutOutcome: outcome });
  policyConnections.set(policy, db);
  return policy;
}

export function evaluatorReadReplay(
  sql: { query: ReturnType<typeof compileOperatorRead> | null },
  turn?: OperatorStatementTurn,
): OperatorReplay {
  const query = sql.query;
  if (!query) throw new Error('TableOperator SQL: 診断SQLがありません。');
  const plan: OperatorReplay = {
    operation: 'select',
    table: query.sources[0] ?? '',
    query,
    params: [],
  };
  if (turn) {
    replayPolicies.set(plan, turn.policy);
    replayReadTurns.set(plan, turn);
  }
  return plan;
}

type WriteKind = 'insert' | 'update' | 'delete';
export type OperatorStatementEffect = Readonly<{
  operation: WriteKind;
  count: number;
  tables: readonly string[];
  lane: DatabaseSync;
}>;
export type OperatorStatementTurn = Readonly<{
  policy: PrivateOperatorStatementPolicy;
  record: Pick<StatementDiagnosticRecord, 'nextAttempt' | 'append'>;
  /** Shipped executions fall back to the existing host notice when they have no process log. */
  notice?: (message: string) => void;
  assertActive?: () => void;
  onDiagnostic?: (diagnostic: StatementDiagnostic) => void;
  onEffect?: (effect: OperatorStatementEffect) => void;
}>;
const statementTurns = new WeakMap<DatabaseSync, OperatorStatementTurn>();
const processLogs = new WeakMap<OperatorStatementTurn, (entry: StatementDiagnostic) => void>();
const statementFailures = new WeakMap<OperatorStatementTurn, Error>();
export function assertOperatorStatementTurn(db: DatabaseSync, turn: OperatorStatementTurn) {
  const failure = statementFailures.get(turn);
  if (failure) throw failure;
  if (operatorStatementTurn(db) !== turn || !db.isOpen)
    throw terminalHostError(new Error('TableOperator SQL: statement is not on its admitted turn.'));
  turn.assertActive?.();
}
export function bindOperatorStatementLog(
  turn: OperatorStatementTurn,
  log: (entry: StatementDiagnostic) => void,
) {
  if (processLogs.has(turn))
    throw terminalHostError(new Error('TableOperator SQL: statement log already bound.'));
  processLogs.set(turn, log);
  return () => {
    if (processLogs.get(turn) === log) processLogs.delete(turn);
  };
}
/** Bind the entire graph before admitting a VM. No
 * request, definition or guest input can select a statement contract. */
export function bindOperatorStatementTurn(db: DatabaseSync, turn: OperatorStatementTurn) {
  if (statementTurns.has(db) || policyConnections.get(turn.policy) !== db)
    throw terminalHostError(new Error('TableOperator SQL: invalid statement turn binding.'));
  statementTurns.set(db, turn);
  return () => {
    if (statementTurns.get(db) === turn) statementTurns.delete(db);
  };
}
export function operatorStatementTurn(db: DatabaseSync): OperatorStatementTurn | undefined {
  return statementTurns.get(db);
}

/** Runtime-only binding. The diagnostic is delivered to an existing sink, not stored here. */
export function bindRuntimeOperatorStatements(db: DatabaseSync, notice: (message: string) => void) {
  let attempt = 0;
  return bindOperatorStatementTurn(db, {
    policy: privateOperatorStatementPolicy(db),
    notice,
    record: {
      nextAttempt: () => ++attempt,
      append: (ordinal, refusal) => ({
        id: randomUUID(),
        attempt: ordinal,
        reason: refusal.reason,
        position: refusal.offset + 1,
        source: refusal.source,
      }),
    },
  });
}

/** A verified VM carrier may cross to the committed connection for the same
 * authorized definition. The caller admits that definition before rebinding;
 * the execution path still authorizes the actual targets, columns and query. */
export function independentOperatorReplay(plan: OperatorReplay, turn: OperatorStatementTurn) {
  const rebound = { ...plan };
  replayPolicies.set(rebound, turn.policy);
  if (!('write' in rebound)) replayReadTurns.set(rebound, turn);
  return rebound;
}

type OperatorOptions = {
  /** Storage-only read dependency for a compiled, single-table predicate. */
  observePredicate?: (table: ModelTable, where: string, params: SQLInputValue[]) => void;
  /** Exact SQLite parameters for an executable insert compiled from setValueOf inputs. */
  observeInsertValues?: (table: ModelTable, values: Record<string, SQLInputValue>) => void;
  /** On the independent lane only, report validated DML after its statement savepoint releases. */
  independentWrite?: (count: number) => void;
  literalValues?: boolean;
  /** Evaluator-generated writes retain their legacy error/rollback contract. */
  throwWriteFailure?: boolean;
  rawRows?: boolean;
  capture?: (plan: OperatorReplay) => void;
  replay?: OperatorReplay;
  replayInputs?: Readonly<{ addWhere: number; order: number; keys: number; values: number }>;
  statementPolicy?: PrivateOperatorStatementPolicy;
  selectPredicate?: { sql: string; params: SQLInputValue[] };
};
type OperatorValue = number | Record<string, ReturnType<typeof scriptOperatorValue> | null>[];
export type OperatorStatementResult =
  | { kind: 'success'; value: OperatorValue; effect?: OperatorStatementEffect }
  | { kind: 'rejected'; diagnostic: StatementDiagnostic }
  | { kind: 'native-exception' | 'failure'; error: Error };

type StatementAttempt = { publicRuntime: boolean; effect?: OperatorStatementEffect };
class NativeReadOnlyOperatorWrite extends Error {}

function mappedStatementRefusal(error: unknown) {
  const proof = operatorStatementRefusal(error);
  if (
    proof?.kind === 'source-illegal' ||
    proof?.kind === 'source-runtime' ||
    proof?.kind === 'business-constraint'
  )
    return proof;
}

function jdbcMethodRejection(
  reason: 'jdbc-query-requires-read' | 'jdbc-update-requires-write',
  text?: string,
): never {
  throw markOperatorStatementRefusal(
    new Error('TableOperator SQL: JDBC method and statement are incompatible.'),
    sourceIllegal(reason),
    text === undefined
      ? { source: 'verified-replay', offset: 0 }
      : { source: 'raw-sql', offset: text.length - text.trimStart().length },
  );
}

export function executeOperatorStatement(
  db: DatabaseSync,
  document: ModelDocument,
  input: OperatorRequest,
  functionId: string,
  turn: OperatorStatementTurn,
  options: OperatorOptions = {},
): OperatorStatementResult {
  const activity = executionActivityScope();
  const operation = input.operation.toUpperCase();
  const table = document.tables.find((candidate) => candidate.id === input.table)?.id;
  const trace = (outcome: string) => {
    if (activity && ['SELECT', 'COUNT', 'INSERT', 'UPDATE', 'DELETE'].includes(operation))
      recordActivityLine(activity, 'log', [
        `DB ${operation}${table ? ' ' + table : ''}: ${outcome}`,
      ]);
  };
  try {
    assertOperatorStatementTurn(db, turn);
    if (input.resolveTable || input.renderSql)
      throw new Error('Invalid statement execution request.');
    const ordinal = turn.record.nextAttempt();
    const attempt: StatementAttempt = { publicRuntime: !!turn.notice };
    const credential = { denied: false };
    try {
      const execute = () =>
        executeTableOperator(
          db,
          document,
          input,
          functionId,
          {
            ...options,
            statementPolicy: turn.policy,
          },
          attempt,
        );
      const value =
        options.independentWrite && !isOperatorDml(input.operation.toLowerCase())
          ? probeCredentialRead(db, credential, execute)
          : execute();
      if (value == null || typeof value === 'string') throw new Error('Invalid statement result.');
      trace('executed');
      return { kind: 'success', value, effect: attempt.effect };
    } catch (error) {
      trace('refused');
      const refusal = mappedStatementRefusal(error);
      if (refusal) {
        return statementRejection(turn, ordinal, refusal);
      }
      // Keep the public bridge's existing ordinary exceptions (e.g. a
      // cross-DB query); only positive statement evidence yields −1.
      if (
        turn.notice &&
        (!options.independentWrite ||
          credential.denied ||
          error instanceof ProtectedFieldReadError) &&
        error instanceof Error &&
        !isTerminalHostError(error)
      )
        return { kind: 'native-exception', error };
      throw error;
    }
  } catch (error) {
    if (error instanceof NativeReadOnlyOperatorWrite) return { kind: 'native-exception', error };
    const failure = terminalHostError(error);
    // The shipped VMs already fence terminal host errors. Do not poison an
    // idle direct XF310 frame that lent this connection to a finished child.
    if (!turn.notice && operatorStatementTurn(db) === turn) statementFailures.set(turn, failure);
    return { kind: 'failure', error: failure };
  }
}

function statementRejection(
  turn: OperatorStatementTurn,
  ordinal: number,
  refusal: StatementRefusal,
) {
  return { kind: 'rejected' as const, diagnostic: turn.record.append(ordinal, refusal) };
}

/** Generated values can prove a Derby rejection before there is SQLite DML to step. */
export function rejectGeneratedOperatorWrite(
  db: DatabaseSync,
  turn: OperatorStatementTurn,
  refusal: StatementRefusal,
): -1 {
  try {
    assertOperatorStatementTurn(db, turn);
    consumeOperatorStatement(
      statementRejection(turn, turn.record.nextAttempt(), refusal),
      turn,
      () => {},
    );
    return -1;
  } catch (error) {
    throw terminalHostError(error);
  }
}

/** Shared VM adapter: rejection is a value, never a VM exception or a write. */
export function consumeOperatorStatement(
  result: OperatorStatementResult,
  turn: OperatorStatementTurn,
  noteWrite: () => void,
): OperatorValue {
  if ('error' in result) throw result.error;
  try {
    if (result.kind === 'rejected') {
      const log = processLogs.get(turn);
      if (log) log(result.diagnostic);
      else turn.notice?.(formatStatementDiagnostic(result.diagnostic));
      turn.onDiagnostic?.(result.diagnostic);
      return -1;
    }
    if (result.effect) {
      turn.onEffect?.(result.effect);
      noteWrite();
    }
    return result.value;
  } catch (error) {
    const failure = terminalHostError(error);
    if (!turn.notice) statementFailures.set(turn, failure);
    throw failure;
  }
}

/** Shared raw/replay VM bridge. Construction/diagnostic rendering is not a
 * statement attempt and never appends a diagnostic or registers a write. */
export function dispatchTableOperator(
  db: DatabaseSync,
  document: ModelDocument,
  input: OperatorRequest,
  functionId: string,
  noteWrite: () => void,
  turn?: OperatorStatementTurn,
  replay?: OperatorReplay,
  replayInputs?: OperatorOptions['replayInputs'],
) {
  if (turn) {
    if (input.resolveTable) {
      assertOperatorStatementTurn(db, turn);
      const operation = input.operation.toLowerCase();
      if (!input.sqlConstructor || !input.sqlText || !isOperatorDml(operation))
        throw terminalHostError(new Error('TableOperator SQL: invalid statement bridge request.'));
      if (turn.notice) {
        // Keep malformed/public-policy constructor failures at construction.
        // Defer a positively proved source rejection to execute, without
        // granting the raw SQL any replay capability.
        try {
          return executeTableOperator(db, document, input, functionId, {
            statementPolicy: turn.policy,
          });
        } catch (error) {
          if (operatorStatementRefusal(error)?.kind !== 'source-illegal') throw error;
        }
      }
      return resolveOperatorWriteConstruction(db, document, input.sqlText, operation);
    }
    if (input.renderSql)
      throw terminalHostError(new Error('TableOperator SQL: invalid statement bridge request.'));
    return consumeOperatorStatement(
      executeOperatorStatement(db, document, input, functionId, turn, { replay, replayInputs }),
      turn,
      noteWrite,
    );
  }
  const result = executeTableOperator(db, document, input, functionId, { replay });
  if (
    (replay
      ? 'write' in replay
      : ['insert', 'update', 'delete'].includes(input.operation.toLowerCase())) &&
    typeof result === 'number' &&
    result > 0
  )
    noteWrite();
  return result;
}

export function executeTableOperator(
  db: DatabaseSync,
  document: ModelDocument,
  input: OperatorRequest,
  functionId = '',
  options: OperatorOptions = {},
  attempt?: StatementAttempt,
) {
  const { replay, statementPolicy } = options;
  const currentTurn = operatorStatementTurn(db);
  const replayTurn = replay && replayReadTurns.get(replay);
  if (
    (statementPolicy !== undefined && policyConnections.get(statementPolicy) !== db) ||
    (replay && replayPolicies.get(replay) !== statementPolicy) ||
    (replayTurn && (!attempt || replayTurn !== currentTurn))
  )
    throw terminalHostError(
      new Error('TableOperator SQL: statement policy does not match its execution scope.'),
    );
  const lowerDecimalReal = statementPolicy?.lowerDecimalReal ?? false;
  const derbyTurn =
    statementPolicy?.derbyRead &&
    (attempt || input.renderSql) &&
    currentTurn?.policy === statementPolicy
      ? currentTurn
      : undefined;
  const capture = (plan: OperatorReplay) => {
    if (statementPolicy) replayPolicies.set(plan, statementPolicy);
    if (derbyTurn && !('write' in plan)) replayReadTurns.set(plan, derbyTurn);
    options.capture?.(plan);
  };
  const declared = input.operation.toLowerCase();
  const writeOperation = isOperatorDml(declared);
  const text = input.sqlText || undefined;
  const hasReplacement = !!attempt && (text !== undefined || replay !== undefined);
  const externalTable =
    !input.sqlConstructor && document.tables.find((table) => table.id === input.table);
  if (externalTable && externalDialect(document, externalTable.attributes.DB ?? '')) {
    try {
      const target = externalTarget(db, document, externalTable);
      if (target) {
        if (replay || (writeOperation && options.independentWrite))
          throw new Error('TableOperator: PostgreSQLでは独立取引とSQL再実行は未対応です。');
        const result = readExternalOperator(db, document, target, input, !!options.literalValues);
        return typeof result === 'number' || options.rawRows
          ? result
          : result.map((row) =>
              Object.fromEntries(
                Object.entries(row).map(([id, value]) => [
                  id,
                  value === null
                    ? ''
                    : scriptOperatorValue(
                        value,
                        externalTable.fields.find((field) => field.id === id)?.type,
                      ),
                ]),
              ),
            );
      }
    } catch (error) {
      throw terminalHostError(error);
    }
  }
  if (attempt && (writeOperation || hasReplacement)) {
    // Check the original builder's limits before discarding stale controls.
    // Verified replay transports their lengths, never the discarded values.
    const sizes = options.replayInputs;
    operatorInputLimit('SQL', text?.length ?? 0);
    operatorInputLimit('addWhere', sizes?.addWhere ?? input.additionalWhere?.length ?? 0);
    operatorInputLimit('keys', sizes?.keys ?? input.keys.length);
    operatorInputLimit('values', sizes?.values ?? Object.keys(input.values ?? {}).length);
    operatorInputLimit('setOrderBy', sizes?.order ?? input.order.length);
  }
  // setSqlText overrides generation, not the state used when generation resumes.
  if (hasReplacement)
    input = {
      ...input,
      keys: [],
      order: '',
      fields: '',
      distinct: false,
      additionalWhere: undefined,
      values: undefined,
    };
  // Only call this after admission. A string copy never carries replay origin.
  const statementLocation = (): StatementLocation =>
    replay
      ? { source: 'verified-replay', offset: 0 }
      : text
        ? { source: 'raw-sql', offset: text.length - text.trimStart().length }
        : { source: 'generated-sql', offset: 0 };
  const readRows = (sql: string, params: SQLInputValue[], schemas: readonly string[]) =>
    runBoundedOperatorRead(db, sql, params, schemas, attempt ? statementLocation() : undefined);
  // A legacy raw read's display table comes from a guest-side regex. Only
  // the compiled (or verified replay) sources select its database.
  const rawRead =
    attempt?.publicRuntime && input.sqlConstructor && !writeOperation && hasReplacement;
  const constructorTable =
    attempt && !rawRead
      ? document.tables.find((table) =>
          input.sqlConstructor
            ? table.id.toUpperCase() === input.table.toUpperCase()
            : table.id === input.table,
        )
      : undefined;
  const compileRead = (
    sql: string,
    origin: SqlInput | undefined,
    lower: boolean,
    selected?: string,
  ) => {
    const compile = (admit: boolean | 'runtime') =>
      compileOperatorRead(db, document, sql, origin, lower, admit, selected);
    if (!attempt?.publicRuntime) return compile(!!attempt);
    if (writeOperation) return compile('runtime');
    // Keep existing read/authorization exceptions. A candidate for −1 must
    // additionally pass the admitted-tree check, including erased frame spans.
    try {
      return compile(false);
    } catch (error) {
      if (!mappedStatementRefusal(error)) throw error;
      return compile('runtime');
    }
  };
  if (attempt && writeOperation) {
    if (constructorTable?.attributes.DB) {
      if (attempt.publicRuntime && !options.independentWrite)
        assertMainWrite(db, document.id, constructorTable, 'TableOperator');
      throw new NativeReadOnlyOperatorWrite(
        options.independentWrite
          ? `TableOperator: サブDB ${constructorTable.attributes.DB} / ${constructorTable.id} への更新はできません。`
          : 'TableOperator SQL: 読み取り専用DBには更新できません。',
      );
    }
  }
  if (hasReplacement) {
    if (!writeOperation && declared !== 'select' && declared !== 'count')
      throw terminalHostError(
        new Error('TableOperatorの操作はまだ実装されていません: ' + input.operation),
      );
    if (!constructorTable && (!input.sqlConstructor || writeOperation))
      throw new Error('TableOperator SQL: 構築時のテーブルを確認できません。');
  }
  if (
    !attempt &&
    replay &&
    (declared !== replay.operation ||
      (!input.sqlConstructor &&
        (writeOperation || statementPolicy?.derbyLayoutOutcome) &&
        input.table.toUpperCase() !== replay.table.toUpperCase()))
  )
    throw new Error('TableOperator SQL: 操作種別またはテーブルが一致しません。');
  const layoutOutcome = statementPolicy?.derbyLayoutOutcome;
  const admittedRead = derbyTurn?.policy.derbyRead;
  const derbyRead = !!admittedRead || !!layoutOutcome;
  function rejectRead(diagnostic: OperatorReadDiagnostic) {
    if (!admittedRead && layoutOutcome && !('kind' in diagnostic)) return layoutOutcome(diagnostic);
    const reason =
      diagnostic.reason === 'LANG_COLUMN_OUT_OF_RANGE'
        ? 'order-column-position'
        : diagnostic.reason
            .replace(/^LANG_/, '')
            .toLowerCase()
            .replaceAll('_', '-');
    const { source, offset } = diagnostic.span;
    throw markOperatorStatementRefusal(
      new Error('TableOperator SQL: ' + reason),
      sourceIllegal(reason),
      { source, offset },
    );
  }
  if (replay && 'deferredNamed' in replay) {
    if (declared !== replay.operation || input.table.toUpperCase() !== replay.table.toUpperCase())
      throw new Error('TableOperator SQL: 操作種別またはテーブルが一致しません。');
    return executeTableOperator(
      db,
      document,
      replay.deferredNamed,
      functionId,
      { ...options, replay: undefined },
      attempt,
    );
  }
  // Lexing only selects which validated compiler to try. The parsed plan
  // proves kind and authorization; a token prefix cannot nominate −1.
  const dmlCandidate =
    hasReplacement && !replay && text !== undefined && /^\s*(INSERT|UPDATE|DELETE)\b/i.test(text);
  const queryCandidate =
    hasReplacement && !replay && text !== undefined && /^\s*(SELECT|WITH)\b/i.test(text);
  // A read-only named constructor has no main-DB update authority, even
  // when the replacement would fail typing before its JDBC-method check.
  if ((dmlCandidate || (replay && 'write' in replay)) && constructorTable?.attributes.DB)
    operatorRefusal('authorization', 'TableOperator SQL: 構築時のDBと更新対象DBが一致しません。');
  const explicitDml =
    replay && 'write' in replay
      ? replay.write
      : dmlCandidate
        ? compileOperatorWrite(
            db,
            document,
            text!,
            undefined,
            undefined,
            lowerDecimalReal,
            attempt.publicRuntime ? 'runtime' : true,
          )
        : undefined;
  if (attempt && explicitDml && !writeOperation) {
    assertMainWrite(db, document.id, explicitDml.table, 'TableOperator SQL');
    // Authorize the compiled target and its actual columns before giving a
    // method-mismatch result. Preparation alone has no statement effects.
    db.prepare(explicitDml.insertRows?.[0]?.sql ?? explicitDml.sql);
    jdbcMethodRejection('jdbc-query-requires-read', replay ? undefined : text);
  }
  if (
    (!explicitDml && text && (!writeOperation || queryCandidate)) ||
    (replay && 'query' in replay)
  ) {
    registerQueryFunctions(db);
    const layout =
      derbyRead && !replay
        ? compileDerbyOperatorRead(
            db,
            document,
            text!,
            undefined,
            undefined,
            admittedRead
              ? {
                  ...admittedRead,
                  lowerDecimalReal,
                  selectedDatabase: constructorTable
                    ? (constructorTable.attributes.DB ?? '')
                    : undefined,
                }
              : undefined,
          )
        : undefined;
    if (layout?.kind === 'source-illegal') return rejectRead(layout.diagnostic);
    const query =
      replay && 'query' in replay
        ? replay.query
        : (layout?.query ??
          compileRead(
            text!,
            undefined,
            lowerDecimalReal,
            constructorTable && (constructorTable.attributes.DB ?? ''),
          ));
    if (
      constructorTable &&
      query.sources.some(
        (id) =>
          (document.tables.find((table) => table.id === id)?.attributes.DB ?? '') !==
          (constructorTable.attributes.DB ?? ''),
      )
    )
      throw new Error('TableOperator SQL: 構築時のDBと参照先DBが一致しません。');

    if (options.independentWrite && replay && 'query' in replay) {
      for (const id of query.sources) {
        const table = document.tables.find((candidate) => candidate.id === id);
        if (!table) throw terminalHostError(new Error('Verified SQL source no longer exists.'));
        if (!table.attributes.DB) continue;
        const current = resolveSubDbTable(db, document, table);
        if (
          !query.remote.some(
            ({ schema, physical }) => schema === current.schema && physical === current.physical,
          )
        )
          throw terminalHostError(new Error('Verified SQL sub-DB source no longer matches.'));
      }
    }

    // Explicit SQL overrides the operation-name constructor's filters and projections.
    // Authorize the exact prepared statement before it leaves this connection.
    // Execution is isolated: a synchronous SQLite loop cannot be interrupted
    // by the guest VM's deadline or by a JS worker's terminate().
    const nativeColumns = new Map<string, string>();
    let outputColumns: {
      name: string;
      table: string | null;
      column: string | null;
      database: string | null;
    }[] = [];
    withOperatorReadAuthorization(
      db,
      document,
      () => {
        const statement = db.prepare(query.sql);
        outputColumns = statement.columns();
        if (new Set(outputColumns.map((c) => c.name.toLowerCase())).size !== outputColumns.length)
          throw new Error('TableOperator SQL: 同名の取得列には別名を指定してください。');
      },
      query.ctes,
      undefined,
      query.remote.length ? query.remote : undefined,
    );
    if (attempt && writeOperation)
      jdbcMethodRejection('jdbc-update-requires-write', replay ? undefined : text);
    // Resolve physical owners only after the read authorizer is removed; schema
    // inspection inside the authorized callback is intentionally prohibited.
    for (const [index, column] of outputColumns.entries()) {
      if (!column.table || !column.column) {
        if (
          (query.decimalByPosition?.length === outputColumns.length &&
            query.decimalByPosition[index]) ||
          query.decimalByName.has(column.name.toUpperCase())
        )
          nativeColumns.set(column.name, 'DECIMAL');
        continue;
      }
      const table = query.remote.length
        ? (query.remote.find(
            (item) => item.schema === column.database && item.physical === column.table,
          )?.table ??
          document.tables.find(
            (item) =>
              item.attributes.DB &&
              subDbSchema(document.id, item.attributes.DB) === column.database &&
              (item.attributes.ModuleID || item.id) === column.table,
          ))
        : document.tables.find(
            (item) =>
              !item.attributes.DB && physicalTable(db, document.id, item.id) === column.table,
          );
      const field = table?.fields.find(
        (item) =>
          !item.virtual &&
          (table.attributes.DB
            ? sqliteIdentifierKey(subDbPhysicalColumn(item)) === sqliteIdentifierKey(column.column!)
            : item.id === column.column),
      );
      if (field) nativeColumns.set(column.name, field.type);
      else if (query.decimalByName.has(column.name.toUpperCase()))
        nativeColumns.set(column.name, 'DECIMAL');
    }
    const rows = readRows(query.sql, replay && 'query' in replay ? replay.params : [], [
      ...new Set(query.remote.map((item) => item.schema)),
    ]);
    // Count performs one JDBC next(): no row leaves the initial value at −1,
    // unlike a row with zero (or NULL from getInt). Neither is a diagnostic.
    if (declared === 'count')
      return attempt && rows.length === 0 ? -1 : Number(Object.values(rows[0] ?? {})[0] ?? 0);
    return rows.map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([key, value]) => [
          key,
          value === null
            ? options.rawRows
              ? null
              : ''
            : options.rawRows
              ? value
              : scriptOperatorValue(value, nativeColumns.get(key)),
        ]),
      ),
    );
  }
  const operation = (attempt ? explicitDml?.operation : undefined) ?? declared;
  if (writeOperation && !attempt) {
    // Input limits precede table resolution: an oversized write operand must
    // refuse terminally before an ordinary missing-table error can be caught.
    operatorInputLimit('SQL', input.sqlText?.length ?? 0);
    operatorInputLimit('addWhere', input.additionalWhere?.length ?? 0);
    operatorInputLimit('keys', input.keys.length);
    operatorInputLimit('values', Object.keys(input.values ?? {}).length);
  }
  if (!['select', 'count', 'insert', 'update', 'delete'].includes(operation))
    throw terminalHostError(
      new Error('TableOperatorの操作はまだ実装されていません: ' + input.operation),
    );
  // The legacy constructor obtains its target from the typed plan. The
  // private constructor already resolved its binding without making a plan.
  const explicit =
    explicitDml ??
    (input.sqlText && writeOperation
      ? compileOperatorWrite(
          db,
          document,
          input.sqlText,
          operation,
          undefined,
          lowerDecimalReal,
          !!attempt,
        )
      : null);
  if (input.resolveTable && explicit) return explicit.table.id;
  if (
    !attempt &&
    explicit &&
    !input.sqlConstructor &&
    explicit.table.id.toUpperCase() !== input.table.toUpperCase()
  )
    throw new Error('TableOperator SQL: 操作対象テーブルが一致しません。');
  const table = explicit?.table ?? document.tables.find((item) => item.id === input.table);
  if (!table) throw new Error('テーブルがありません: ' + input.table);
  if (input.order) preflightOperatorOrder(db, document, table, input.order);
  let diagnostic: OperatorReadDiagnostic | undefined;
  const compiledExtra =
    input.additionalWhere && !writeOperation
      ? compileAdditionalWhere(
          input.additionalWhere,
          `SELECT 1 FROM ${quote(table.id)} WHERE (`,
          false,
          (sql, origin) => {
            if (!derbyRead) return compileRead(sql, origin, false, table.attributes.DB ?? '');
            const compiled = compileDerbyOperatorRead(
              db,
              document,
              sql,
              origin,
              undefined,
              admittedRead
                ? { ...admittedRead, selectedDatabase: table.attributes.DB ?? '' }
                : undefined,
            );
            if (compiled.kind === 'source-illegal') {
              diagnostic = compiled.diagnostic;
              return null;
            }
            return compiled.query;
          },
        )
      : null;
  const deferred = (operation: 'select' | 'count') => {
    if (!diagnostic) return undefined;
    if (!input.renderSql) return rejectRead(diagnostic);
    const request = structuredClone({ ...input, sqlText: undefined, renderSql: false });
    for (const entry of request.keys) Object.freeze(entry);
    Object.freeze(request.keys);
    if (request.values) Object.freeze(request.values);
    capture({ operation, table: table.id, deferredNamed: Object.freeze(request) });
    return null;
  };
  const extraWrite =
    input.additionalWhere && writeOperation && !explicit
      ? compileAdditionalWhere(
          input.additionalWhere,
          `DELETE FROM ${quote(table.id)} WHERE (`,
          true,
          (sql, origin) =>
            compileOperatorWrite(
              db,
              document,
              sql,
              'delete',
              origin,
              false,
              attempt?.publicRuntime ? 'runtime' : !!attempt,
            ),
        )
      : null;
  if (writeOperation) assertMainWrite(db, document.id, table, 'TableOperator');
  const remote =
    !writeOperation && table.attributes.DB ? resolveSubDbTable(db, document, table) : null;
  const from = remote
    ? remote.from + ' AS ' + quote(table.id)
    : quote(physicalTable(db, document.id, table.id));
  const physicalFields = table.fields.filter((item) => !item.virtual);
  const counter = table.attributes.UpdateCounter || 'UPDCOUNTER';
  if (
    counter !== '*NONE' &&
    !physicalFields.some((item) => item.id === counter) &&
    (remote
      ? remote.columns.includes(counter)
      : db
          .prepare('PRAGMA table_info(' + from + ')')
          .all()
          .some((column) => column.name === counter))
  )
    physicalFields.push({
      ...newField(counter, counter),
      type: 'INTEGER',
      size: 10,
      nullable: false,
    });
  const field = (id: string) => {
    const found = physicalFields.find((item) => item.id === id);
    if (!found) throw new Error('物理項目がありません: ' + id);
    return found;
  };
  registerQueryFunctions(db);
  const params: SQLInputValue[] = [];
  let expectingValue = true,
    depth = 0;
  function fragment(text: string) {
    if (!/^(?:\s|\(|\)|\bAND\b|\bOR\b)*$/i.test(text))
      throw new Error('TableOperatorの条件接続にはAND・OR・括弧だけを指定できます。');
    const tokens = text.toUpperCase().match(/AND|OR|[()]/g) ?? [];
    for (const token of tokens) {
      if (token === '(' && expectingValue) {
        depth++;
        continue;
      }
      if (token === ')' && !expectingValue && depth > 0) {
        depth--;
        continue;
      }
      if ((token === 'AND' || token === 'OR') && !expectingValue) {
        expectingValue = true;
        continue;
      }
      throw new Error('TableOperatorの条件式の順序・括弧を確認してください。');
    }
    return tokens.join(' ');
  }
  const renderedConditions: string[] = [];
  const sqlLiteral = (value: SQLInputValue | null) =>
    value === null
      ? 'NULL'
      : ArrayBuffer.isView(value)
        ? "X'" + Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('hex') + "'"
        : "'" + String(value).replaceAll("'", "''") + "'";
  const conditions = (input.sqlText && writeOperation ? [] : input.keys).map((key) => {
    const prefix = fragment(key.prefix);
    if (!expectingValue) throw new Error('TableOperatorの条件の間にANDまたはORが必要です。');
    const match = /^(.+?)\s*(<=|>=|<>|!=|=|<|>|\bLIKE)$/i.exec(key.field.trim());
    const column = field((match?.[1] ?? key.field).trim());
    if (derbyRead && !writeOperation) assertRuntimeReadFields(db, document, table, [column.id]);
    const operator = match?.[2]?.toUpperCase() ?? '=';
    const name = quote(column.id);
    let value = key.value === null ? null : String(key.value);
    // Legacy quoted literals are decoded as values, never forwarded as SQL expressions.
    if (!options.literalValues && value && /^'(?:[^']|'')*'$/.test(value))
      value = value.slice(1, -1).replaceAll("''", "'");
    if (['DATE', 'TIME', 'TIMESTAMP'].includes(column.type) && value?.trim() === '') value = null;
    let condition: string;
    if (value === null) {
      if (!['=', '!=', '<>'].includes(operator))
        throw new Error('NULLの比較は等号・不等号で指定してください。');
      condition = name + (operator === '=' ? ' IS NULL' : ' IS NOT NULL');
    } else if (operator === 'LIKE') {
      const refusal = operatorComparisonRefusal(column.type, operator);
      if (refusal) throw terminalHostError(new Error('TableOperator SQL: ' + refusal));
      if (!['CHAR', 'VARCHAR', 'TEXT'].includes(column.type))
        throw new Error('LIKEは文字項目で使用してください。');
      // GLOB keeps SQL-standard case-sensitive matching; escape its extra metacharacters.
      const pattern = [...value]
        .map((char) => ({ '%': '*', _: '?', '*': '[*]', '?': '[?]', '[': '[[]' })[char] ?? char)
        .join('');
      params.push(pattern);
      condition = name + ' GLOB ?';
    } else {
      const refusal = operatorComparisonRefusal(column.type, operator);
      if (refusal) throw terminalHostError(new Error('TableOperator SQL: ' + refusal));
      params.push(bindQueryValue(column, value));
      condition = sqlTypeBinary(column.type)
        ? `xtea_sql_binary_compare(${name}, ?) ${operator} 0`
        : characterDeduplicationType(column.type)
          ? `xtea_sql_compare('string', ${name}, ?) ${operator} 0`
          : orderedExpression(column, name) + ' ' + operator + ' ' + orderedExpression(column, '?');
    }
    expectingValue = false;
    const postfix = fragment(key.postfix);
    renderedConditions.push(
      prefix +
        ' ' +
        name +
        (value === null
          ? operator === '='
            ? ' IS NULL'
            : ' IS NOT NULL'
          : ' ' +
            (operator === 'LIKE' ? 'GLOB' : operator) +
            ' ' +
            sqlLiteral(params[params.length - 1]!)) +
        ' ' +
        postfix,
    );
    return prefix + ' ' + condition + ' ' + postfix;
  });
  if (depth || (conditions.length && expectingValue))
    throw new Error('TableOperatorの条件式が完結していません。');
  const extra = compiledExtra?.sql ?? '';
  const where =
    conditions.length || extra
      ? ' WHERE ' +
        [
          conditions.join(' '),
          extra && '(' + extra.slice(extra.toUpperCase().indexOf(' WHERE ') + 7) + ')',
        ]
          .filter(Boolean)
          .join(' AND ')
      : '';
  if (options.selectPredicate?.sql && operation !== 'select')
    throw new Error('追加条件は検索だけに指定できます。');
  const selectWhere = options.selectPredicate?.sql
    ? ' WHERE ' +
      (where ? '(' + where.slice(7) + ') AND ' : '') +
      '(' +
      options.selectPredicate.sql +
      ')'
    : where;
  const selectParams = options.selectPredicate?.sql
    ? [...params, ...options.selectPredicate.params]
    : params;
  if (!remote && !replay && !compiledExtra && !extraWrite && !options.selectPredicate) {
    if (!text) options.observePredicate?.(table, where, params);
    else if (explicit) options.observePredicate?.(table, explicit.where, explicit.whereParams);
  }
  if (operation === 'insert' || operation === 'update' || operation === 'delete') {
    if (!input.renderSql && !db.isTransaction)
      throw new Error('TableOperatorの更新には実行中のトランザクションが必要です。');
    if (input.fields || input.order || input.distinct)
      throw new Error('更新操作に取得列や並べ替えは指定できません。');
    const writeWhere = explicit
      ? explicit.where
      : extraWrite?.where
        ? where
          ? ' WHERE (' + where.slice(7) + ') AND (' + extraWrite.where.slice(7) + ')'
          : extraWrite.where
        : where;
    const entries = explicit ? [] : Object.entries(input.values ?? {});
    if (!explicit && operation === 'insert' && input.keys.length)
      throw new Error('Insertには検索キーではなくsetValueOfで値を指定してください。');
    if (!explicit && operation === 'delete' && entries.length)
      throw new Error('Deleteには更新値を指定できません。');
    if (!explicit && operation !== 'delete' && !entries.length)
      throw new Error('登録・更新する値を指定してください。');
    const bound = entries.map(([id, raw]) => {
      const column = field(id);
      let value = raw === null ? null : String(raw);
      if (!options.literalValues && value && /^'(?:[^']|'')*'$/.test(value))
        value = value.slice(1, -1).replaceAll("''", "'");
      else if (!options.literalValues && table.fields.some((field) => field.id === column.id))
        value = nativeFieldWriteValue(column, value);
      if (['DATE', 'TIME', 'TIMESTAMP'].includes(column.type) && value?.trim() === '') value = null;
      if (!options.literalValues && value === 'CURRENT_TIMESTAMP' && column.type === 'TIMESTAMP')
        value = new Date().toISOString().replace('T', ' ').replace('Z', '');
      return value === null ? null : bindQueryValue(column, value);
    });
    if (!input.renderSql && operation === 'insert' && !text && !explicit)
      options.observeInsertValues?.(
        table,
        Object.fromEntries(entries.map(([id], index) => [field(id).id, bound[index]!])),
      );
    const sql =
      explicit?.sql ??
      (operation === 'insert'
        ? `INSERT INTO ${from} (${entries.map(([id]) => quote(id)).join(',')}) VALUES (${entries.map(() => '?').join(',')})`
        : operation === 'update'
          ? `UPDATE ${from} SET ${entries.map(([id]) => quote(id) + ' = ?').join(',')}${writeWhere}`
          : 'DELETE FROM ' + from + writeWhere);
    if (input.renderSql) {
      if (options.capture)
        capture({
          operation,
          table: table.id,
          write: { table, operation, sql, params: bound, where: writeWhere, whereParams: params },
          concatenates: !!input.additionalWhere?.includes('||'),
        });
      const renderedWhere = [
        renderedConditions.join(' '),
        extraWrite ? input.additionalWhere!.replace(/^\s*AND\s+/i, '') : '',
      ]
        .filter(Boolean)
        .map((s) => '(' + s + ')')
        .join(' AND ');
      const suffix = renderedWhere ? ' WHERE ' + renderedWhere : '';
      const names = entries.map(([id]) => quote(field(id).id));
      const values = bound.map(sqlLiteral);
      return operation === 'insert'
        ? `INSERT INTO ${quote(table.id)} (${names.join(', ')}) VALUES (${values.join(', ')})`
        : operation === 'update'
          ? `UPDATE ${quote(table.id)} SET ${names.map((id, i) => id + ' = ' + values[i]).join(', ')}${suffix}`
          : `DELETE FROM ${quote(table.id)}${suffix}`;
    }
    const wire = (row: Record<string, unknown>) =>
      Object.fromEntries(
        Object.entries(row).map(([id, value]) => [
          id,
          value == null
            ? null
            : value instanceof Uint8Array
              ? Buffer.from(value).toString('base64')
              : String(value),
        ]),
      );
    const started = Date.now();
    const checkDeadline = () => {
      if (Date.now() - started > 5_000)
        throw terminalHostError(new Error('TableOperatorの更新実行時間が上限を超えました。'));
    };
    // SQLite's synchronous API has no progress handler. Bound the database
    // itself as well as checking time and bytes between iterator steps; never
    // call .all() before validating the transfer budget.
    const pages = Number(db.prepare('PRAGMA page_count').get()!.page_count);
    const pageSize = Number(db.prepare('PRAGMA page_size').get()!.page_size);
    if (pages * pageSize > 128_000_000)
      throw terminalHostError(new Error('TableOperatorのDBがリソース制限を超えました。'));
    const collect = (iterator: Iterable<Record<string, unknown>>, label: string) => {
      const rows: Record<string, string | null>[] = [];
      let bytes = 2; // JSON array brackets; each row adds one comma except the first.
      for (const raw of iterator) {
        checkDeadline();
        if (
          Object.values(raw).some(
            (value) =>
              (typeof value === 'string' &&
                value.length >
                  (label === '更新対象' &&
                  (input.sqlText?.includes('||') ||
                    (replay && 'write' in replay && replay.concatenates))
                    ? 4_000_000
                    : 16_000_000)) ||
              (value instanceof Uint8Array && value.byteLength > 12_000_000),
          )
        )
          throw terminalHostError(
            new Error('TableOperatorの' + label + 'がリソース制限を超えました。'),
          );
        const row = wire(raw) as Record<string, string | null>;
        bytes += JSON.stringify(row).length + (rows.length ? 1 : 0);
        if (rows.length >= 100_000 || bytes > 16_000_000)
          throw terminalHostError(
            new Error('TableOperatorの' + label + 'がリソース制限を超えました。'),
          );
        rows.push(row);
      }
      checkDeadline();
      return rows;
    };
    const rowidColumn = ['rowid', '_rowid_', 'oid'].find(
      (id) => !physicalFields.some((f) => f.id.toLowerCase() === id),
    );
    if (!rowidColumn) throw new Error('TableOperator: 行識別子を解決できません。');
    const rowidAlias = '__xtea_rowid_' + randomUUID().replaceAll('-', '');
    const rowids: SQLInputValue[] = [];
    const read =
      operation === 'insert'
        ? null
        : db.prepare(
            'SELECT ' +
              rowidColumn +
              ' AS ' +
              quote(rowidAlias) +
              ', ' +
              runtimeReadProjection(db, document, table) +
              ' FROM ' +
              from +
              writeWhere,
          );
    read?.setReadBigInts(true);
    const before = read
      ? collect(
          (function* () {
            for (const raw of read.iterate(...(explicit?.whereParams ?? params))) {
              const { [rowidAlias]: rowid, ...record } = raw;
              rowids.push(rowid as SQLInputValue);
              yield record;
            }
          })(),
          '更新対象',
        )
      : [];
    // The admitted logical statement includes all lowered tuples and metadata.
    const savepoint = attempt ? 'operator_' + randomUUID().replaceAll('-', '') : 'xtea_operator';
    db.exec('SAVEPOINT ' + savepoint);
    let businessComplete = false;
    try {
      // SQLite materializes the entire RETURNING result before yielding its first
      // row. Execute one selected row/VALUES tuple per step inside one SAVEPOINT;
      // no bulk DML can allocate an unbounded result before our budget check.
      const single =
        operation === 'insert'
          ? sql
          : sql.slice(0, writeWhere ? -writeWhere.length : undefined) +
            ' WHERE ' +
            rowidColumn +
            ' = ?';
      const returning = ' RETURNING ' + runtimeReadProjection(db, document, table);
      let checkDelete: ReturnType<typeof prepareRuntimeOperatorDelete>['check'];
      const prepareReturning = (sql: string) => {
        const finalSql =
          (attempt || options.independentWrite
            ? abortOperatorWriteOnConflict(operation, sql)
            : sql) + returning;
        const prepared =
          attempt?.publicRuntime && operation === 'delete' && rowids.length
            ? prepareRuntimeOperatorDelete(db, finalSql)
            : { statement: db.prepare(finalSql) };
        checkDelete = prepared.check;
        prepared.statement.setReadBigInts(true);
        return prepared.statement;
      };
      // Pair each before-image with its per-row RETURNING result. Public
      // retained triggers can contribute counted side effects to a write.
      const location = statementLocation();
      const changedBefore: typeof before = [];
      const changeCount =
        attempt || options.independentWrite ? db.prepare('SELECT total_changes() AS n') : undefined;
      changeCount?.setReadBigInts(true);
      const initialChanges = changeCount
        ? (changeCount.get()!.n as bigint) - workspaceAccounting(db)
        : undefined;
      const returned = function* () {
        if (explicit?.insertRows) {
          for (const tuple of explicit.insertRows) {
            checkDeadline();
            yield* iterateOperatorWrite(prepareReturning(tuple.sql), tuple.params, location);
          }
          return;
        }
        const statement = prepareReturning(single);
        if (operation === 'insert') {
          checkDeadline();
          yield* iterateOperatorWrite(statement, explicit?.params ?? bound, location);
          return;
        }
        for (const [index, rowid] of rowids.entries()) {
          checkDeadline();
          let matched = false;
          for (const row of iterateOperatorWrite(
            statement,
            [...(explicit?.params ?? bound), rowid],
            location,
          )) {
            if (attempt) {
              if (matched)
                throw terminalHostError(
                  new Error('TableOperator SQL: 更新行を一意に対応できません。'),
                );
              changedBefore.push(before[index]!);
              matched = true;
            }
            yield row;
          }
        }
      };
      const writeRows = () => collect(returned(), '更新結果');
      // Keep preparing even for an empty UPDATE/DELETE to validate the actual
      // target and columns under the installed authorizer. With no rowid to
      // step, a row trigger cannot run; don't apply the trigger write guard.
      const canStep = operation === 'insert' || rowids.length > 0;
      const rows =
        ((attempt && !attempt.publicRuntime) || options.independentWrite) && canStep
          ? withOperatorBusinessWrite(db, writeRows)
          : writeRows();
      if (changeCount) {
        const direct = BigInt(rows.length);
        const changed =
          (changeCount.get()!.n as bigint) - workspaceAccounting(db) - initialChanges!;
        checkDelete?.(direct, changed);
        if (
          changed < direct ||
          (changed !== direct && (options.independentWrite || !attempt?.publicRuntime || !direct))
        )
          throw terminalHostError(
            new Error('TableOperator SQL: 更新対象外の変更を記録できません。'),
          );
      }
      businessComplete = true;
      const auditBefore = attempt ? changedBefore : before;
      const after = operation === 'delete' ? [] : rows;
      for (const row of [...auditBefore, ...after]) {
        checkDeadline();
        const key = JSON.stringify(
          primaryKey(table).map((id) =>
            field(id).type === 'CHAR' && row[id] != null ? unpadChar(row[id]) : (row[id] ?? null),
          ),
        );
        db.prepare(
          'INSERT INTO xtea_app_versions VALUES (?, ?, ?, ?) ON CONFLICT(document,table_id,record_key) DO UPDATE SET token=excluded.token',
        ).run(document.id, table.id, key, randomUUID());
      }
      if (rows.length)
        withWorkspaceHistoryAppend(db, () =>
          db
            .prepare('INSERT INTO xtea_app_history VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(
              randomUUID(),
              document.id,
              functionId,
              'operator-' + operation,
              new Date().toISOString(),
              JSON.stringify({ table: table.id, rows: auditBefore }),
              JSON.stringify({ table: table.id, rows: after }),
            ),
        );
      checkDeadline();
      db.exec('RELEASE ' + savepoint);
      options.independentWrite?.(rows.length);
      if (attempt && rows.length)
        attempt.effect = { operation, count: rows.length, tables: [table.id], lane: db };
      return rows.length;
    } catch (error) {
      try {
        db.exec('ROLLBACK TO ' + savepoint + '; RELEASE ' + savepoint);
      } catch (cleanup) {
        if (!attempt) throw cleanup;
        throw terminalHostError(
          new Error('TableOperator SQL: 文の保存点を復旧できません。', { cause: cleanup }),
        );
      }
      // XFTableOperator.execute returns -1 for a rejected SQL write; it does not
      // cancel the owner. Restrict this to SQLite constraint failures: policy,
      // compilation, resource and transaction failures must remain visible errors.
      if (
        !attempt &&
        (!options.throwWriteFailure || (options.independentWrite && !businessComplete)) &&
        error instanceof Error &&
        'errcode' in error &&
        typeof error.errcode === 'number' &&
        (error.errcode & 0xff) === 19
      )
        return -1;
      // Enlisted metadata and RELEASE cannot nominate business rejection.
      if (attempt && businessComplete) throw terminalHostError(error);
      throw error;
    }
  }
  if (operation === 'count') {
    if (diagnostic) return deferred('count');
    const sql = 'SELECT COUNT(*) AS n FROM ' + from + where;
    const authorized = remote
      ? ({
          schema: remote.schema,
          physical: remote.physical,
          fields: remote.fields,
        } satisfies OperatorRemoteRead)
      : undefined;
    withOperatorReadAuthorization(
      db,
      document,
      () => db.prepare(sql),
      compiledExtra?.ctes ?? [],
      undefined,
      authorized,
    );
    if (options.capture) {
      capture({
        operation,
        table: table.id,
        query: {
          sql,
          ctes: compiledExtra?.ctes ?? [],
          sources: [table.id],
          remote: remote ? [{ ...authorized!, table }] : [],
          decimalByName: new Set(),
          decimalByPosition: [],
        },
        params,
      });
      return null;
    }
    const [row] = readRows(sql, params, remote ? [remote.schema] : []);
    return attempt && !row ? -1 : Number(row?.n ?? 0);
  }
  const readable = new Set(
    runtimeTableFields(db, document, { ...table, fields: physicalFields }).map((field) => field.id),
  );
  const selected = input.fields
    ? input.fields.split(',').map((id) => field(id.trim()))
    : physicalFields.filter((field) => readable.has(field.id));
  assertRuntimeReadFields(
    db,
    document,
    table,
    selected.map((field) => field.id),
  );
  if (new Set(selected.map((item) => item.id)).size !== selected.length)
    throw new Error('取得する項目が重複しています。');
  if (input.distinct)
    for (const column of selected) {
      const refusal = operatorComparisonRefusal(column.type, 'SELECT DISTINCT');
      if (refusal)
        throw terminalHostError(
          new Error(
            `TableOperator SQL: ${refusal}（位置 ${Math.max(0, input.fields.indexOf(column.id)) + 1}、DISTINCT取得項目）`,
          ),
        );
    }
  // The projected alias has RTRIM equality, not SQLChar order. Supply an
  // independent UTF-16, blank-padded key for explicit ordering and tie breaks.
  const orderValue = (column: (typeof selected)[number], descending = false) => {
    if (derbyRead) assertRuntimeReadFields(db, document, table, [column.id]);
    const refusal = operatorComparisonRefusal(column.type, 'ORDER BY');
    if (refusal)
      throw terminalHostError(
        new Error(
          `TableOperator SQL: ${refusal}（位置 ${Math.max(0, input.order?.indexOf(column.id) ?? 0) + 1}、ORDER BY）`,
        ),
      );
    const name = quote(column.id);
    const value = characterDeduplicationType(column.type)
      ? derbyCharacterOrder(
          name,
          (fn, kind, width, value) => `${fn}('${kind}', ${width}, ${value})`,
        )
      : orderedExpression(column, name);
    return value + (descending ? ' DESC' : ' ASC') + ' NULLS ' + derbyNullOrder(descending);
  };
  const order = input.order
    ? input.order.split(/[,;]/).map((entry) => {
        const match = /^(.*?)(?:\s+(ASC|DESC)|\((A|D)\))?$/i.exec(entry.trim())!;
        const id = match[1]!.trim();
        if (attempt) {
          assertRuntimeReadFields(db, document, table, [id]);
          // This named grammar has a single declared base table and no
          // output aliases. Do not infer absent columns from a PEG error.
          if (
            !remote &&
            /^[A-Za-z_][A-Za-z0-9_]*$/.test(id) &&
            !physicalFields.some((item) => item.id.toUpperCase() === id.toUpperCase()) &&
            !db
              .prepare('PRAGMA table_xinfo(' + from + ')')
              .all()
              .some((item) => String(item.name).toUpperCase() === id.toUpperCase())
          )
            throw markOperatorStatementRefusal(
              new Error('物理項目がありません: ' + id),
              sourceIllegal('order-column-not-found'),
              { source: 'generated-sql', offset: input.order.indexOf(id) },
            );
        }
        const column = field(id);
        if (input.distinct && !selected.some((item) => item.id === column.id))
          throw new Error('DISTINCTの並べ替えには取得項目を指定してください。');
        return orderValue(column, /^(DESC|D)$/i.test(match[2] ?? match[3] ?? ''));
      })
    : [];
  // Stable iteration for equal sort values; DISTINCT must not accidentally include primary keys.
  order.push(
    ...(input.distinct ? selected.map((item) => item.id) : primaryKey(table)).map((id) =>
      orderValue(field(id)),
    ),
  );
  if (diagnostic) return deferred('select');
  const sql =
    'SELECT ' +
    (input.distinct ? 'DISTINCT ' : '') +
    selected
      .map((item) => {
        const name = quote(item.id);
        if (!input.distinct) return name;
        if (characterDeduplicationType(item.type))
          return characterDeduplicationExpression(name) + ' AS ' + name;
        if (!decimalField(item)) return name;
        const zero = '0' + (item.scale ? '.' + '0'.repeat(item.scale) : '');
        return (
          'CASE WHEN ' +
          orderedExpression(item, name) +
          " = '1' THEN '" +
          zero +
          "' ELSE " +
          name +
          ' END AS ' +
          name
        );
      })
      .join(', ') +
    ' FROM ' +
    from +
    selectWhere +
    (order.length ? ' ORDER BY ' + order.join(', ') : '');
  const authorized = remote
    ? ({
        schema: remote.schema,
        physical: remote.physical,
        fields: remote.fields,
      } satisfies OperatorRemoteRead)
    : undefined;
  withOperatorReadAuthorization(
    db,
    document,
    () => db.prepare(sql),
    compiledExtra?.ctes ?? [],
    undefined,
    authorized,
  );
  if (options.capture) {
    capture({
      operation: 'select',
      table: table.id,
      query: {
        sql,
        ctes: compiledExtra?.ctes ?? [],
        sources: [table.id],
        remote: remote ? [{ ...authorized!, table }] : [],
        decimalByName: new Set(
          physicalFields
            .filter((field) => ['DECIMAL', 'NUMERIC'].includes(field.type))
            .map((field) => field.id.toUpperCase()),
        ),
        decimalByPosition: [],
      },
      params: selectParams,
    });
    return null;
  }
  const rows = readRows(sql, selectParams, remote ? [remote.schema] : []);
  return rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([key, value]) => [
        key,
        value === null
          ? options.rawRows
            ? null
            : ''
          : options.rawRows
            ? value
            : scriptOperatorValue(value, selected.find((item) => item.id === key)?.type),
      ]),
    ),
  );
}

// ---------------------------------------------------------------------------
// FIX-1124b stage 1a — private constructor/policy origin matrix.
//
// Decides, before a guest construction could be reported as successful, what
// the original XFTableOperator constructor would have done. PRIVATE in this
// stage: nothing in the shipped public path calls it (the public switch is
// stage 12), so the guest constructor in application-script-environment.ts and
// both factory spellings (instance/session) keep today's behavior.
//
// FIX-1124b §3: quota → authorization → native null → first public typed
// refusal (only positive D16) → constructed. No SQL execution here.
// ---------------------------------------------------------------------------

export type TableOperatorConstructionForm =
  /** Named overload createTableOperator(operation, tableID): the operation is merely stored. */
  | { kind: 'named'; operation: string; tableId: string }
  /** SQL-text overload createTableOperator(sqlText), including string copies of replay text. */
  | { kind: 'sql'; text: string }
  /** Verified replay carrier (application-sql-replay.ts bridge): keeps host provenance. */
  | { kind: 'replay'; operation: string; table: string };

export type TableOperatorConstructionReceiver = 'owner' | 'session';

export type TableOperatorConstructionRequest = {
  receiver: TableOperatorConstructionReceiver;
  form: TableOperatorConstructionForm;
  /** Neutral setOrderBy length preflight (UTF-16 units), applied to reads, writes
   *  and unresolved direct requests alike: 100,000 passes, 100,001 is terminal. */
  orderByLength?: number;
};

export type TableOperatorConstruction =
  | {
      outcome: 'refusal';
      receiver: TableOperatorConstructionReceiver;
      kind: OperatorRefusalKind;
      error: Error;
    }
  | {
      outcome: 'constructor-failure';
      receiver: TableOperatorConstructionReceiver;
      reason: 'unknown-table' | 'missing-db' | 'unrecognized-statement' | 'extraction-bounds';
      diagnostic: string;
    }
  | {
      outcome: 'constructed';
      receiver: TableOperatorConstructionReceiver;
      operation: string;
      tableId: string;
      moduleId: string;
      database: { kind: 'local' } | { kind: 'sub'; id: string };
    };

type SqlExtraction =
  | {
      kind: 'statement';
      operation: 'SELECT' | 'COUNT' | 'INSERT' | 'UPDATE' | 'DELETE';
      tableId: string;
    }
  | { kind: 'bounds' }
  | { kind: 'none' };

/** Java's purely textual extraction (XFTableOperator.java:116–171): prefix
 * recognition on the uppercased text (trailing space required, no trim), the
 * token bounded by the next space in the original text (end of text when
 * absent) and taken from the uppercased text — except the nested `FROM (`
 * fallback, which searches the next " FROM " from pos1+1 and reads the
 * original text without uppercasing. No quoting, no trimming and no AST
 * substitution: a successful parser's first relation never replaces this. */
function extractSqlTableOperatorForm(text: string): SqlExtraction {
  const upper = text.toUpperCase();
  const bound = (pos1: number) => {
    const pos2 = text.indexOf(' ', pos1);
    return pos2 < 0 ? text.length : pos2;
  };
  // Java String.substring throws when the range is inverted or past the end;
  // the factory catch turns that into the same null as any other failure.
  const cut = (source: string, pos1: number, pos2: number): string | null =>
    pos1 > pos2 || pos1 > source.length || pos2 > source.length
      ? null
      : source.substring(pos1, pos2);
  if (upper.startsWith('SELECT ')) {
    const operation = upper.startsWith('SELECT COUNT(*)') ? 'COUNT' : 'SELECT';
    const pos1 = upper.indexOf(' FROM ') + 6;
    let token = cut(upper, pos1, bound(pos1));
    if (token !== null && token.startsWith('(')) {
      const nested = upper.indexOf(' FROM ', pos1 + 1) + 6;
      token = cut(text, nested, bound(nested));
    }
    return token === null ? { kind: 'bounds' } : { kind: 'statement', operation, tableId: token };
  }
  for (const [operation, keyword] of [
    ['INSERT', 'INSERT INTO '],
    ['UPDATE', 'UPDATE '],
    ['DELETE', 'DELETE FROM '],
  ] as const) {
    if (!upper.startsWith(operation + ' ')) continue;
    const pos1 = upper.indexOf(keyword) + keyword.length;
    const token = cut(upper, pos1, bound(pos1));
    return token === null ? { kind: 'bounds' } : { kind: 'statement', operation, tableId: token };
  }
  return { kind: 'none' };
}

/** Session.getTableElement (Session.java:4343–4354): the first table whose ID
 * equals the request, case-sensitively. A physical ModuleID is not an ID. */
function resolveConstructionTable(document: ModelDocument, tableId: string) {
  return document.tables.find((table) => table.id === tableId);
}

/** XFTableOperator.java:98–109/173–186: after the ID hit, resolve ModuleID
 * (empty → ID) and the DB attribute (empty → local database; otherwise an exact
 * lookup in the definition's sub-DB list — Session.getSubDBName's indexOf/get
 * throws for a missing ID, which the factory catch also turns into null). */
function finishConstruction(
  receiver: TableOperatorConstructionReceiver,
  operation: string,
  table: NonNullable<ReturnType<typeof resolveConstructionTable>>,
  document: ModelDocument,
): TableOperatorConstruction {
  const moduleId = table.attributes.ModuleID || table.id;
  const dbId = table.attributes.DB;
  if (dbId) {
    const declared = editorSystemOf(document).subDBs.some(
      (entry) => (entry.attributes.ID ?? entry.id) === dbId,
    );
    if (!declared)
      return {
        outcome: 'constructor-failure',
        receiver,
        reason: 'missing-db',
        diagnostic: `'${dbId}' is invalid to get Table-Operator.`,
      };
    return {
      outcome: 'constructed',
      receiver,
      operation,
      tableId: table.id,
      moduleId,
      database: { kind: 'sub', id: dbId },
    };
  }
  return {
    outcome: 'constructed',
    receiver,
    operation,
    tableId: table.id,
    moduleId,
    database: { kind: 'local' },
  };
}

/** FIX-1124b stage 1a: private origin matrix for TableOperator construction.
 * Test-only entry point until stage 12; no production caller may exist yet. */
export function classifyTableOperatorConstruction(
  db: DatabaseSync,
  document: ModelDocument,
  request: TableOperatorConstructionRequest,
  options?: { logicalReadIds: true; logicalWriteIds?: true; publicRaw?: true },
): TableOperatorConstruction {
  const { receiver, form } = request;
  const construct = (withSource?: { table: string }): TableOperatorConstruction => {
    if (!withSource) return classifyNativeConstruction(document, receiver, form, options);
    const table = resolveConstructionTable(document, withSource.table);
    return table
      ? finishConstruction(receiver, 'SELECT', table, document)
      : {
          outcome: 'constructed',
          receiver,
          operation: 'SELECT',
          tableId: '',
          moduleId: '',
          database: { kind: 'local' },
        };
  };
  try {
    if (request.orderByLength !== undefined)
      operatorInputLimit('setOrderBy', request.orderByLength);
    if (form.kind === 'sql')
      return inspectGuestOperatorConstruction(
        db,
        document,
        form.text,
        construct,
        options?.publicRaw,
      );
    if (form.kind === 'named')
      assertOperatorDefinitionRoot(
        form.tableId,
        !!resolveConstructionTable(document, form.tableId),
      );
    return construct();
  } catch (error) {
    const kind = operatorRefusalKind(error);
    if (kind && error instanceof Error) return { outcome: 'refusal', receiver, kind, error };
    throw error; // Unexpected admission/auth failures aren't native constructor nulls.
  }
}

function classifyNativeConstruction(
  document: ModelDocument,
  receiver: TableOperatorConstructionReceiver,
  form: TableOperatorConstructionForm,
  options?: { logicalReadIds: true; logicalWriteIds?: true },
): TableOperatorConstruction {
  // The named operation is stored verbatim; a verified replay is never
  // reclassified from text. Java's extraction is used only for native binding.
  const binding: SqlExtraction | { kind: 'statement'; operation: string; tableId: string } =
    form.kind === 'sql'
      ? extractSqlTableOperatorForm(form.text)
      : {
          kind: 'statement',
          operation: form.operation,
          tableId: form.kind === 'named' ? form.tableId : form.table,
        };
  if (binding.kind === 'bounds')
    return {
      outcome: 'constructor-failure',
      receiver,
      reason: 'extraction-bounds',
      diagnostic: 'TableOperator SQL: テーブル位置が文字列の範囲外です。',
    };
  if (binding.kind === 'none')
    return {
      outcome: 'constructor-failure',
      receiver,
      reason: 'unrecognized-statement',
      diagnostic: `'null' is invalid to get Table-Operator.`,
    };
  // Use the public raw SQL compiler's folded logical lookup when the host
  // requests it. No physical alias, named or replay grant, and no fallback
  // for malformed extraction or ambiguous definition IDs.
  const folded =
    options?.logicalReadIds &&
    form.kind === 'sql' &&
    (binding.operation === 'SELECT' || binding.operation === 'COUNT' || options.logicalWriteIds)
      ? document.tables.filter(({ id }) => id.toUpperCase() === binding.tableId.toUpperCase())
      : [];
  const table =
    resolveConstructionTable(document, binding.tableId) ??
    (folded.length === 1 ? folded[0] : undefined);
  return table
    ? finishConstruction(receiver, binding.operation, table, document)
    : {
        outcome: 'constructor-failure',
        receiver,
        reason: 'unknown-table',
        diagnostic: `'${binding.tableId}' is invalid to get Table-Operator.`,
      };
}
